import {
  json,
  Router,
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { Pool } from "pg";
import { principalOf } from "./access-control.js";
import { createRunDeletionPasskeyService } from "./run-deletion-passkey-service.js";
import { runDeletionPasskeySettings } from "./run-deletion-passkey-settings.js";

export const runDeletionPasskeyPath = "/api/research/run-deletion-auth";
const jsonBody = json({ limit: "48kb", inflate: false });

export function parseRunDeletionPasskeyJson(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  jsonBody(request, response, (error?: { status?: number }) => {
    if (!error) return next();
    response
      .status(error.status === 413 ? 413 : 400)
      .set("Cache-Control", "no-store")
      .json({ error: "run_delete_invalid" });
  });
}

const publicErrors: Record<string, number> = {
  run_delete_invalid: 400,
  run_delete_auth_denied: 403,
  run_delete_permission_required: 403,
  not_found: 404,
  run_delete_disabled: 404,
  run_delete_pending: 409,
  run_delete_stale: 409,
  run_delete_evidence_mismatch: 409,
  run_delete_records_protected: 409,
  run_delete_started: 409,
  run_delete_has_registration: 409,
  run_delete_has_visibility: 409,
  run_delete_auth_rate_limited: 429,
};

export async function registerRunDeletionPasskeyRoutes(
  app: Express,
  invalidateExports: (runId: string, sessionIds: string[]) => Promise<void>,
) {
  const settings = runDeletionPasskeySettings(process.env);
  if (!settings) return;

  if (settings.mode === "synthetic") {
    const { verifyMockTestUrl } = await import("./scripts/mock-db.js");
    await verifyMockTestUrl(settings.ordinaryConnection);
  }
  const pool = new Pool({
    connectionString: settings.connectionString,
    max: 4,
    connectionTimeoutMillis: 3000,
  });
  pool.on("error", () => {
    console.warn("Run deletion authorization database connection lost");
  });
  if (settings.mode === "production") {
    let safe = false;
    try {
      const result = await pool.query<{ allowed: boolean }>(`
        SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
          AND NOT pg_has_role(current_user,'sbkb_run_deletion_owner','MEMBER')
          AND NOT pg_has_role(current_user,'sbkb_run_deletion_auth_admin','MEMBER')
          AND NOT has_table_privilege(current_user,'public.experiment_runs','DELETE')
          AND NOT has_table_privilege(current_user,'public.experiment_run_catalog','DELETE')
          AND NOT has_schema_privilege(current_user,'public','CREATE')
          AND pg_has_role(current_user,'sbkb_run_deletion_auth_api','SET')
          AND pg_has_role(current_user,'sbkb_run_deletion_issuer','SET')
          AND pg_has_role(current_user,'sbkb_run_deletion_operator','SET')
          AND pg_has_role(current_user,'sbkb_run_deletion_reader','SET')
          AND pg_has_role(current_user,'sbkb_run_deletion_terminator','SET') AS allowed
        FROM pg_roles WHERE rolname=current_user`);
      if (result.rows[0]?.allowed) {
        const check = await pool.connect();
        try {
          await check.query("BEGIN; SET LOCAL ROLE sbkb_run_deletion_auth_api");
          await check.query(
            "SELECT run_deletion_auth.check_generation($1,false)",
            [settings.generation],
          );
          const ready = await check.query(
            "SELECT 1 FROM run_deletion_auth.issuers WHERE id=$1 AND stopped_at IS NULL",
            [settings.initialIssuer],
          );
          safe = ready.rowCount === 1;
        } finally {
          await check.query("ROLLBACK").catch(() => undefined);
          check.release();
        }
      }
    } catch {
      // Never emit credentials, connection strings, or database diagnostics.
    }
    if (!safe) {
      await pool.end();
      console.warn("Run deletion authorization unavailable");
      return;
    }
  }

  const service = createRunDeletionPasskeyService(pool, settings);
  const router = Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const actor = principalOf(res);
    if (actor?.role !== "researcher")
      return res.status(404).json({ error: "not_found" });
    if (actor.researcherRole !== "OWNER") return res.status(403).json({ error: "forbidden" });
    if (
      req.method !== "POST" ||
      req.header("Origin") !== settings.origin ||
      !req.is("application/json") ||
      Object.keys(req.query).length > 0 ||
      req.header("X-Operation-Key") ||
      req.header("Idempotency-Key")
    ) {
      return res.status(403).json({ error: "run_delete_auth_denied" });
    }
    next();
  });
  const operations = {
    "/availability": service.availability,
    "/challenge": service.challengeStart,
    "/verify": service.finish,
    "/exchange": service.exchange,
    "/logout": service.logout,
    "/preview": (data: unknown) => service.perform("preview", data),
    "/reserve": (data: unknown) => service.perform("reserve", data),
    "/confirm": async (data: unknown) => {
      const outcome = await service.perform("confirm", data);
      if (outcome && typeof outcome === "object" && "state" in outcome && outcome.state === "CONFIRMED") {
        if ("purgedSessions" in outcome) {
          const { purgedSessions, ...receipt } = outcome;
          await invalidateExports(outcome.id, Array.isArray(purgedSessions) ? purgedSessions : []);
          return receipt;
        }
        await invalidateExports(outcome.id, []);
      }
      return outcome;
    },
    "/lookup": (data: unknown) => service.perform("lookup", data),
    "/terminate": (data: unknown) => service.perform("terminate", data),
    "/history": (data: unknown) => service.perform("history", data),
  };
  for (const [path, handle] of Object.entries(operations)) {
    router.post(path, async (req, res) => {
      try {
        res.json(await handle(req.body));
      } catch (error) {
        const code =
          error instanceof Error && Object.hasOwn(publicErrors, error.message)
            ? error.message
            : "run_delete_unavailable";
        res.status(publicErrors[code] ?? 503).json({ error: code });
      }
    });
  }
  app.use(runDeletionPasskeyPath, router);
  return pool;
}
