import { createHash, randomBytes, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isUuid } from "./delivery-reliability.js";
import {
  createRunDeletionIssuer,
  createRunDeletionStore,
} from "./experiment-run-deletion.js";

const role = "sbkb_run_deletion_auth_api";
const roles = {
  DELETE: "sbkb_run_deletion_operator",
  LOOKUP: "sbkb_run_deletion_reader",
  TERMINATE: "sbkb_run_deletion_terminator",
  HISTORY: "sbkb_run_deletion_issuer",
  ISSUE: "sbkb_run_deletion_issuer",
} as const;
const algorithms = [-7, -257];
type Scope = Exclude<keyof typeof roles, "ISSUE">;
type Intent = {
  target: string | null;
  operationId?: string;
  nameDigest?: string;
  reason?: "created_by_mistake" | "no_longer_needed";
  receiptId?: string;
  receiptGeneration?: string;
};
type Challenge = {
  id: string;
  issuer_id: string;
  challenge: string;
  invite: string | null;
  scope: Scope | "ENROLL";
  target: string | null;
  selection: Intent;
};
type Credential = {
  id: string;
  webauthn_id: string;
  public_key: Buffer;
  counter: string;
};
type Binding = {
  id: string;
  approval_id: string | null;
  scope: Scope;
  issuer_id: string;
  selection: Intent;
  grant_digest: string | null;
};
type Selection = Parameters<
  ReturnType<typeof createRunDeletionStore>["terminate"]
>[0];
const denied = "run_delete_auth_denied";
const digest = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const secret = () => randomBytes(32).toString("hex");
const reject = (code = denied): never => {
  throw new Error(code);
};

function uuid(value: unknown): string {
  return isUuid(value) ? value.toLowerCase() : reject("run_delete_invalid");
}
function body(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return reject("run_delete_invalid");
  return value as Record<string, unknown>;
}
function proof(value: unknown): string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
    ? value
    : reject();
}
function decisionName(value: unknown): string {
  return typeof value === "string" && value.length > 0 && value.length <= 120
    ? value
    : reject("run_delete_invalid");
}
function decisionReason(value: unknown): NonNullable<Intent["reason"]> {
  return value === "created_by_mistake" || value === "no_longer_needed"
    ? value
    : reject("run_delete_invalid");
}
function readIntent(scope: Scope, input: Record<string, unknown>): Intent {
  if (scope === "HISTORY") return { target: null };
  const target = uuid(input.target);
  if (scope === "LOOKUP") return { target };
  const operationId = uuid(input.operationId);
  if (scope === "DELETE") {
    return {
      target,
      operationId,
      nameDigest: digest(decisionName(input.name)),
      reason: decisionReason(input.reason),
    };
  }
  return {
    target,
    operationId,
    receiptId: uuid(input.receiptId),
    receiptGeneration: uuid(input.receiptGeneration),
  };
}
function matchIntent(selected: Intent, requested: Intent) {
  return (Object.keys(requested) as (keyof Intent)[]).every(
    (key) => selected[key] === requested[key],
  );
}

function responseOf(value: unknown) {
  const raw = body(value);
  const response = body(raw.response);
  if (
    typeof raw.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,1400}$/.test(raw.id) ||
    raw.rawId !== raw.id ||
    raw.type !== "public-key" ||
    typeof response.clientDataJSON !== "string" ||
    response.clientDataJSON.length > 8192
  )
    return reject();
  // The library validates the signed client data. This API only supports the top-level origin.
  const metadata = body(
    JSON.parse(
      Buffer.from(response.clientDataJSON, "base64url").toString("utf8"),
    ) as unknown,
  );
  if (
    (metadata.crossOrigin !== undefined && metadata.crossOrigin !== false) ||
    metadata.topOrigin !== undefined
  )
    return reject();
  return raw as unknown as AuthenticationResponseJSON &
    RegistrationResponseJSON;
}

export function createRunDeletionPasskeyService(
  pool: Pool,
  config: { origin: string; rpID: string; generation: string },
) {
  const transaction = new AsyncLocalStorage<PoolClient>();
  const { origin, rpID, generation } = config;
  function asPhase1(capability: keyof typeof roles) {
    return async (sql: string, parameters: unknown[]) => {
      const client = transaction.getStore();
      if (!client) return reject("run_delete_unavailable");
      await client.query("SET LOCAL ROLE " + roles[capability]);
      // Restore the role on success. The outer transaction rolls back on a SQL error.
      const result = await client.query<{ result: unknown }>(sql, parameters);
      await client.query("SET LOCAL ROLE " + role);
      return result;
    };
  }
  const stores = {
    DELETE: createRunDeletionStore(asPhase1("DELETE"), generation),
    LOOKUP: createRunDeletionStore(asPhase1("LOOKUP"), generation),
    TERMINATE: createRunDeletionStore(asPhase1("TERMINATE"), generation),
  };
  const issuer = createRunDeletionIssuer(asPhase1("ISSUE"), generation);

  async function transact<T>(fn: (client: PoolClient) => Promise<T>) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query(
        "SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='10s'; SET LOCAL idle_in_transaction_session_timeout='10s'",
      );
      await client.query("SET LOCAL ROLE " + role);
      const answer = await transaction.run(client, () => fn(client));
      await client.query("COMMIT");
      return answer;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function epoch(client: PoolClient, enabled: boolean) {
    await client.query("SELECT run_deletion_auth.check_generation($1,$2)", [
      generation,
      enabled,
    ]);
  }

  async function activeTab(client: PoolClient, tab: string, create = false) {
    if (create)
      await client.query(
        "INSERT INTO run_deletion_auth.tabs(digest) VALUES($1) ON CONFLICT DO NOTHING",
        [tab],
      );
    const { rowCount } = await client.query(
      "SELECT 1 FROM run_deletion_auth.tabs WHERE digest=$1 AND revoked_at IS NULL FOR UPDATE",
      [tab],
    );
    if (rowCount !== 1) return reject();
  }

  async function account(client: PoolClient, id: string) {
    const { rows } = await client.query<{ scopes: Scope[] }>(
      "SELECT scopes FROM run_deletion_auth.issuers WHERE id=$1 AND stopped_at IS NULL FOR UPDATE",
      [id],
    );
    return rows[0] ?? reject();
  }

  async function audit(
    client: PoolClient,
    action: string,
    c: Pick<Challenge, "issuer_id" | "target">,
    success: boolean,
  ) {
    await client.query(
      "INSERT INTO run_deletion_auth.audit(issuer_id,target,action,outcome) VALUES($1,$2,$3,$4)",
      [c.issuer_id, c.target, action, success ? "SUCCESS" : "DENIED"],
    );
  }

  async function challengeStart(value: unknown) {
    const input = body(value);
    const tab = digest(proof(input.tabProof));
    const issuerId = uuid(input.issuerId);
    const scope = input.scope;
    if (
      scope !== "ENROLL" &&
      scope !== "DELETE" &&
      scope !== "LOOKUP" &&
      scope !== "TERMINATE" &&
      scope !== "HISTORY"
    )
      return reject("run_delete_invalid");
    const intent =
      scope === "ENROLL" ? { target: null } : readIntent(scope, input);
    const invite =
      scope === "ENROLL" ? digest(proof(input.enrollmentCode)) : null;
    return transact(async (client) => {
      await epoch(client, scope === "DELETE");
      await activeTab(client, tab, true);
      const actor = await account(client, issuerId);
      const limit = await client.query(
        "SELECT 1 FROM run_deletion_auth.challenges WHERE issuer_id=$1 AND expires_at > clock_timestamp()+interval '1 minute' OFFSET 9 LIMIT 1",
        [issuerId],
      );
      if (limit.rowCount) return reject("run_delete_auth_rate_limited");
      const keyList = await client.query<{ webauthn_id: string }>(
        "SELECT webauthn_id FROM run_deletion_auth.keys WHERE issuer_id=$1 AND revoked_at IS NULL ORDER BY slot",
        [issuerId],
      );
      const allowed = keyList.rows.map((key) => ({ id: key.webauthn_id }));
      if (scope === "ENROLL") {
        const pending = await client.query(
          `SELECT 1 FROM run_deletion_auth.invites i WHERE digest=$1 AND issuer_id=$2
            AND generation=$3 AND expires_at>clock_timestamp() AND consumed_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM run_deletion_auth.keys k WHERE k.issuer_id=i.issuer_id AND k.slot=i.slot AND k.revoked_at IS NULL)`,
          [invite, issuerId, generation],
        );
        if (!pending.rowCount) return reject();
      } else if (!actor.scopes.includes(scope) || !allowed.length)
        return reject();

      const options =
        scope === "ENROLL"
          ? await generateRegistrationOptions({
              rpName: "SB-KB 実施削除",
              rpID,
              userName: issuerId,
              userID: Buffer.from(issuerId),
              attestationType: "none",
              authenticatorSelection: { userVerification: "required" },
              supportedAlgorithmIDs: algorithms,
              excludeCredentials: allowed,
              timeout: 120000,
            })
          : await generateAuthenticationOptions({
              rpID,
              allowCredentials: allowed,
              userVerification: "required",
              timeout: 120000,
            });
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO run_deletion_auth.challenges(tab,issuer_id,generation,challenge,invite,scope,target,selection,expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+interval '2 minutes') RETURNING id`,
        [
          tab,
          issuerId,
          generation,
          options.challenge,
          invite,
          scope,
          intent.target,
          intent,
        ],
      );
      return { challengeId: rows[0].id, options };
    });
  }

  async function finish(value: unknown) {
    const input = body(value);
    const tab = digest(proof(input.tabProof));
    const id = uuid(input.challengeId);
    const result = await transact(async (client) => {
      await epoch(client, false);
      await activeTab(client, tab);
      const challenge =
        (
          await client.query<Challenge>(
            `UPDATE run_deletion_auth.challenges SET consumed_at=clock_timestamp()
         WHERE id=$1 AND tab=$2 AND generation=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING *`,
            [id, tab, generation],
          )
        ).rows[0] ?? reject();
      const actor = await account(client, challenge.issuer_id);
      const record = {
        expectedChallenge: challenge.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      };
      const response = (() => {
        try {
          return responseOf(input.response);
        } catch {
          return null;
        }
      })();
      if (challenge.scope === "ENROLL") {
        const verified =
          response &&
          (await verifyRegistrationResponse({
            response,
            ...record,
            supportedAlgorithmIDs: algorithms,
          }).catch(() => null));
        if (!verified?.verified || !verified.registrationInfo.userVerified) {
          await audit(client, "ENROLL", challenge, false);
          return null;
        }
        const invitation = await client.query<{ slot: string }>(
          `UPDATE run_deletion_auth.invites i SET consumed_at=clock_timestamp()
            WHERE digest=$1 AND issuer_id=$2 AND generation=$3 AND consumed_at IS NULL AND expires_at>clock_timestamp()
            AND NOT EXISTS(SELECT 1 FROM run_deletion_auth.keys k WHERE k.issuer_id=i.issuer_id AND k.slot=i.slot AND k.revoked_at IS NULL)
            RETURNING slot`,
          [challenge.invite, challenge.issuer_id, generation],
        );
        if (!invitation.rowCount) {
          await audit(client, "ENROLL", challenge, false);
          return null;
        }
        const { credential } = verified.registrationInfo;
        const inserted = await client.query(
          "INSERT INTO run_deletion_auth.keys(issuer_id,slot,webauthn_id,public_key,counter) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
          [
            challenge.issuer_id,
            invitation.rows[0].slot,
            credential.id,
            Buffer.from(credential.publicKey),
            credential.counter,
          ],
        );
        await audit(client, "ENROLL", challenge, inserted.rowCount === 1);
        return inserted.rowCount === 1 ? { registered: true } : null;
      }

      const key =
        response &&
        (
          await client.query<Credential>(
            `SELECT id,webauthn_id,public_key,counter FROM run_deletion_auth.keys
         WHERE issuer_id=$1 AND webauthn_id=$2 AND revoked_at IS NULL FOR UPDATE`,
            [challenge.issuer_id, response.id],
          )
        ).rows[0];
      const userHandle = response?.response.userHandle;
      const verified =
        response &&
        key &&
        actor.scopes.includes(challenge.scope) &&
        (!userHandle ||
          userHandle ===
            Buffer.from(challenge.issuer_id).toString("base64url")) &&
        (await verifyAuthenticationResponse({
          response,
          ...record,
          credential: {
            id: key.webauthn_id,
            publicKey: new Uint8Array(key.public_key),
            counter: Number(key.counter),
          },
        }).catch(() => null));
      if (
        !verified ||
        !verified.verified ||
        !verified.authenticationInfo.userVerified ||
        !key
      ) {
        await audit(client, "AUTHENTICATE", challenge, false);
        return null;
      }
      await client.query(
        "UPDATE run_deletion_auth.keys SET counter=$2 WHERE id=$1",
        [key.id, verified.authenticationInfo.newCounter],
      );
      let approval: string | null = null;
      if (challenge.scope !== "HISTORY") {
        approval = await stores[challenge.scope].requestApproval(
          uuid(challenge.target),
          challenge.scope,
          proof(input.tabProof),
        );
        await issuer.approve(approval, challenge.issuer_id);
      }
      const exchangeId = randomUUID();
      await client.query(
        "INSERT INTO run_deletion_auth.bindings(id,approval_id,issue_challenge,key_id) VALUES($1,$2,$3,$4)",
        [exchangeId, approval, challenge.id, key.id],
      );
      await audit(client, "AUTHENTICATE", challenge, true);
      return { exchangeId };
    });
    return result ?? reject();
  }

  const bindingQuery = `
    SELECT b.id,b.approval_id,b.grant_digest,c.scope,c.selection,c.issuer_id
    FROM run_deletion_auth.bindings b
    JOIN run_deletion_auth.challenges c ON c.id=b.issue_challenge
    JOIN run_deletion_auth.issuers i ON i.id=c.issuer_id
    JOIN run_deletion_auth.keys k ON k.id=b.key_id
    JOIN run_deletion_auth.tabs t ON t.digest=c.tab
    WHERE c.tab=$1 AND c.generation=$2 AND i.stopped_at IS NULL AND k.revoked_at IS NULL
      AND t.revoked_at IS NULL AND c.scope=ANY(i.scopes)`;

  async function exchange(value: unknown) {
    const input = body(value);
    const tabProof = proof(input.tabProof),
      tab = digest(tabProof);
    const exchangeId = uuid(input.exchangeId);
    return transact(async (client) => {
      await epoch(client, false);
      await activeTab(client, tab);
      const entry =
        (
          await client.query<Binding>(
            bindingQuery +
              " AND b.id=$3 AND c.consumed_at+interval '10 minutes'>clock_timestamp() FOR UPDATE OF b,i",
            [tab, generation, exchangeId],
          )
        ).rows[0] ?? reject();
      if (entry.grant_digest) return reject();
      const grant =
        entry.scope === "HISTORY"
          ? {
              credential: secret(),
              expiresAt: new Date(Date.now() + 5 * 60 * 1000),
            }
          : await stores[entry.scope].exchange(
              uuid(entry.approval_id),
              tabProof,
            );
      await client.query(
        "UPDATE run_deletion_auth.bindings SET grant_digest=$2,grant_expires_at=$3 WHERE id=$1",
        [entry.id, digest(grant.credential), grant.expiresAt],
      );
      await audit(
        client,
        "EXCHANGE",
        { issuer_id: entry.issuer_id, target: entry.selection.target },
        true,
      );
      return grant;
    });
  }

  return {
    async availability() {
      try {
        await transact((client) => epoch(client, true));
        const installed = await pool.query<{ present: boolean }>(
          "SELECT to_regprocedure('public.experiment_run_used_deletion_enabled()') IS NOT NULL AS present",
        );
        if (!installed.rows[0]?.present) return { deletion: true };
        const used = await pool.query<{ enabled: boolean }>(
          "SELECT public.experiment_run_used_deletion_enabled() AS enabled",
        );
        return used.rows[0]?.enabled ? { deletion: true, usedRuns: true } : { deletion: true };
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "run_delete_disabled")
          throw error;
        await transact((client) => epoch(client, false));
        return { deletion: false };
      }
    },
    challengeStart,
    finish,
    exchange,
    logout(value: unknown) {
      const tab = digest(proof(body(value).tabProof));
      return transact(async (client) => {
        await client.query("SELECT run_deletion_auth.revoke_tab($1)", [tab]);
        return { revoked: true };
      });
    },
    perform(
      action:
        "preview" | "reserve" | "confirm" | "lookup" | "terminate" | "history",
      value: unknown,
    ) {
      const input = body(value);
      const auth = {
        tabProof: proof(input.tabProof),
        credential: proof(input.credential),
      };
      const scope =
        action === "history"
          ? "HISTORY"
          : action === "lookup"
            ? "LOOKUP"
            : action === "terminate"
              ? "TERMINATE"
              : "DELETE";
      const requested = readIntent(scope, input);
      return transact(async (client) => {
        await epoch(client, scope === "DELETE");
        if (scope === "HISTORY") await activeTab(client, digest(auth.tabProof));
        const entry =
          (
            await client.query<Binding>(
              bindingQuery +
                " AND b.grant_digest=$3 AND c.scope=$4 AND b.grant_expires_at>clock_timestamp()" +
                (scope === "HISTORY" ? " FOR UPDATE OF i" : ""),
              [
                digest(auth.tabProof),
                generation,
                digest(auth.credential),
                scope,
              ],
            )
          ).rows[0] ?? reject();
        if (!matchIntent(entry.selection, requested)) return reject();
        const evidence = {
          issuer_id: entry.issuer_id,
          target: requested.target,
        };
        if (action === "history") {
          const records = await issuer.history(
            new Date(Date.now() - 30 * 86400000),
          );
          await audit(client, "HISTORY", evidence, true);
          return records;
        }
        const target = uuid(requested.target);
        if (action === "lookup") {
          const lookup = await stores.LOOKUP.lookup(target, auth);
          await audit(client, "LOOKUP", evidence, true);
          return lookup;
        }
        if (action === "preview") return stores.DELETE.preview(target, auth);
        const selection: Selection = {
          id: target,
          receiptId: action === "reserve" ? "" : uuid(input.receiptId),
          operationId: uuid(requested.operationId),
          generation:
            action === "terminate"
              ? uuid(requested.receiptGeneration)
              : action === "confirm"
                ? uuid(input.receiptGeneration)
                : generation,
        };
        if (action === "terminate") {
          const outcome = await stores.TERMINATE.terminate(selection, auth);
          await audit(client, "TERMINATE", evidence, true);
          return outcome;
        }
        if (typeof input.confirmation !== "string")
          return reject("run_delete_invalid");
        const decision = {
          confirmation: input.confirmation,
          name: decisionName(input.name),
          reason: decisionReason(input.reason),
        };
        return action === "reserve"
          ? stores.DELETE.reserve(target, selection.operationId, auth, decision)
          : stores.DELETE.confirm(selection, auth, decision);
      });
    },
  };
}
