import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { isUuid } from "../delivery-reliability.js";
import { runDeletionAdministration } from "../run-deletion-passkey-settings.js";

type Recovery = {
  issuer: string;
  generation: string;
  permitDigest: string;
  lostKey?: string;
};

// Operator-only utility. The authenticated PostgreSQL login supplies the
// independent administrative authority. There is no HTTP recovery route.
export async function recoverIssuer(pool: Pool, { issuer, generation, permitDigest, lostKey }: Recovery) {
  if (!isUuid(issuer) || !isUuid(generation) || !/^[a-f0-9]{64}$/.test(permitDigest) ||
      (lostKey !== undefined && !isUuid(lostKey))) {
    throw new Error("invalid_recovery_request");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize recovery with the existing authorization-generation check.
    const control = await client.query(
      "SELECT 1 FROM run_deletion.control WHERE singleton AND generation=$1 FOR UPDATE",
      [generation],
    );
    if (control.rowCount !== 1) throw new Error("stale_recovery_request");

    const nextIssuer = lostKey ? issuer : randomUUID();
    const nextGeneration = lostKey ? generation : randomUUID();
    if (!lostKey) {
      await client.query(
        "UPDATE run_deletion.control SET generation=$1, enabled=false WHERE singleton",
        [nextGeneration],
      );
    }
    await client.query("SET LOCAL ROLE sbkb_run_deletion_auth_admin");
    const account = await client.query<{ scopes: string[] }>(
      "SELECT scopes FROM run_deletion_auth.issuers WHERE id=$1 AND stopped_at IS NULL",
      [issuer],
    );
    if (account.rowCount !== 1) throw new Error("inactive_issuer");
    let slot = "PRIMARY";
    if (lostKey) {
      const keys = await client.query<{ id: string; slot: string }>(
        "SELECT id, slot FROM run_deletion_auth.keys WHERE issuer_id=$1 AND revoked_at IS NULL",
        [issuer],
      );
      const lost = keys.rows.find((key) => key.id === lostKey.toLowerCase());
      if (!lost || !keys.rows.some((key) => key.slot !== lost.slot)) {
        throw new Error("replacement_requires_remaining_key");
      }
      slot = lost.slot;
      await client.query("SELECT run_deletion_auth.disable($1,$2)", [issuer, lostKey]);
    } else {
      await client.query("SELECT run_deletion_auth.disable($1,NULL)", [issuer]);
      await client.query("SELECT run_deletion_auth.provision($1,$2)", [nextIssuer, account.rows[0].scopes]);
    }
    await client.query("SELECT run_deletion_auth.invite($1,$2,$3,$4)", [
      nextIssuer, slot, permitDigest, nextGeneration,
    ]);
    await client.query("COMMIT");
    return { issuer: nextIssuer, generation: nextGeneration, slot };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  const [operation, generation, permitDigest, lostKey, ...extra] = process.argv.slice(2);
  const settings = runDeletionAdministration(process.env);
  const connectionString = process.env.RUN_DELETION_RECOVERY_DATABASE_URL;
  if (settings?.administration !== "single" || !connectionString ||
      process.env.NODE_ENV !== "production" || extra.length ||
      (operation !== "replace-key" && operation !== "recover-all") ||
      (operation === "replace-key" ? !isUuid(lostKey) : lostKey !== undefined) ||
      !isUuid(generation) || !/^[a-f0-9]{64}$/.test(permitDigest ?? "")) {
    throw new Error("invalid_recovery_environment");
  }
  const url = new URL(connectionString);
  const sslModes = url.searchParams.getAll("sslmode");
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      sslModes.length !== 1 || sslModes[0] !== "verify-full" ||
      url.searchParams.has("ssl")) {
    throw new Error("authenticated_tls_required");
  }
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  try {
    const result = await recoverIssuer(pool, { issuer: settings.issuerId, generation, permitDigest, lostKey });
    process.stdout.write(JSON.stringify(result) + "\n");
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    process.stderr.write("復旧結果を確定できません。操作の再実行前に監査と発行者の状態を確認してください。\n");
    process.exitCode = 1;
  });
}
