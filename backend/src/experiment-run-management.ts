import type { Pool, PoolClient } from "pg";
import type { principalOf } from "./access-control.js";
import {
  createExperimentRunInTransaction,
  FoundationError,
} from "./experiment-foundation.js";
import { isMaterialId } from "./material-catalog.js";
import { digest } from "./delivery-reliability.js";
import { integrationDisplaySettingsWritesEnabled } from "./integration-display-settings.js";
import {
  loadResearchTextSafety,
  ResearchSafetyError,
} from "./research-output-safety.js";
type Actor = ReturnType<typeof principalOf>;
type DB = Pick<PoolClient, "query">;
export type RunAction = "CREATE" | "LIST" | "READ" | "MATERIALS" | "HIDE" | "RESTORE";
export class RunManagementError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}
const researcher = (actor: Actor) => {
  if (actor.role !== "researcher")
    throw new RunManagementError("not_found", 404);
};
export function runManagementFailure(error: unknown) {
  if (
    error instanceof ResearchSafetyError ||
    error instanceof RunManagementError
  )
    return error;
  if (
    error instanceof FoundationError &&
    error.code === "foundation_idempotency_conflict"
  )
    return new RunManagementError("run_request_conflict", 409);
  if ((error as { code?: string; message?: string })?.code === "23514" &&
      (error as Error).message === "run_visibility_ineligible") {
    return new RunManagementError("run_visibility_ineligible", 409);
  }
  if ((error as { code?: string; message?: string })?.code === "23514" &&
      (error as Error).message === "run_creation_key_retired") {
    return new RunManagementError("run_creation_key_retired", 409);
  }
  if (
    ["23505", "40001", "40P01"].includes(
      (error as { code?: string })?.code ?? "",
    )
  )
    return new RunManagementError("run_request_conflict", 409);
  return new RunManagementError("run_storage_unavailable", 503);
}
export async function writeRunAudit(
  c: DB,
  action: RunAction,
  id: string | null,
  status: number,
  code: string,
) {
  const result = await c.query(
    "INSERT INTO experiment_run_audit(action,target_id,http_status,outcome,reason,reason_code) VALUES($1,$2,$3,$4,$5,$6)",
    [
      action,
      id,
      status,
      status >= 500 ? "FAILURE" : status >= 400 ? "REJECTED" : "SUCCESS",
      status >= 500
        ? "SERVER"
        : status === 409
          ? "CONFLICT"
          : status >= 400
            ? "VALIDATION"
            : null,
      code,
    ],
  );
  return result.rowCount;
}
// Time is read via the immutable pinned-version FK, never via the latest catalog
// version or editable settings. No competing copy of its duration is maintained.
const select = `SELECT r.id,x.name,COALESCE((to_jsonb(x)->>'lesson_video_enabled')::boolean,true) AS "lessonVideoEnabled",x.run_kind AS "runKind",x.integration_deadline_mode AS "integrationDeadlineMode",x.kb_link_feedback_mode AS "kbLinkFeedbackMode",
       x.integration_kit_display_mode AS "integrationKitDisplayMode", x.integration_node_color_mode AS "integrationNodeColorMode",
       x.catalog_version_id AS "catalogVersionId",r.material_version_id AS "materialVersionId",c.series_id AS "seriesId",c.version_number AS "materialVersion",v.title AS "materialTitle",v.integration_seconds AS "integrationSeconds",r.planned_participants AS "plannedParticipants",(SELECT count(*)::int FROM experiment_run_sessions p WHERE p.run_id=r.id AND NOT EXISTS(SELECT 1 FROM experiment_session_withdrawals w WHERE w.session_id=p.session_id)) AS "registeredSessions",r.state,r.ended_at AS "endedAt",r.created_at AS "createdAt",
       (rv.hidden_at IS NOT NULL) AS hidden,rv.hidden_at AS "hiddenAt",COALESCE(rv.revision,0) AS "visibilityRevision",
       CASE
         WHEN rv.hidden_at IS NOT NULL THEN false
         WHEN r.state='ENDED' THEN true
         WHEN r.state='PREPARING' AND r.started_at IS NULL AND r.ended_at IS NULL THEN experiment_run_has_no_usage(r.id)
         ELSE false
       END AS "canHide"
FROM experiment_runs r JOIN experiment_run_catalog x ON x.run_id=r.id JOIN material_catalog_versions c ON c.id=x.catalog_version_id JOIN experiment_material_versions v ON v.id=r.material_version_id
LEFT JOIN experiment_run_visibility rv ON rv.run_id=r.id`;
async function read(c: DB, id: string) {
  return (await c.query(select + " WHERE r.id=$1", [id])).rows[0] ?? null;
}
export async function listManagedRuns(pool: Pool, actor: Actor, visibility: unknown = "visible") {
  researcher(actor);
  if (visibility !== "visible" && visibility !== "hidden")
    throw new RunManagementError("run_invalid_request", 400);
  const rows = (await pool.query(
    select + " WHERE (rv.hidden_at IS NOT NULL)=$1 ORDER BY r.created_at DESC,r.id",
    [visibility === "hidden"],
  )).rows;
  return (await loadResearchTextSafety(pool)).redact({ runs: rows });
}
export async function getManagedRun(pool: Pool, actor: Actor, id: unknown) {
  researcher(actor);
  if (!isMaterialId(id)) throw new RunManagementError("not_found", 404);
  const row = await read(pool, id);
  if (!row) throw new RunManagementError("not_found", 404);
  return (await loadResearchTextSafety(pool)).redact(row);
}

export async function setManagedRunVisibility(pool: Pool, actor: Actor, id: unknown, value: unknown) {
  researcher(actor);
  if (!isMaterialId(id)) throw new RunManagementError("not_found", 404);
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join() !== "expectedRevision,hidden") {
    throw new RunManagementError("run_invalid_request", 400);
  }
  const { hidden, expectedRevision } = value as { hidden: unknown; expectedRevision: unknown };
  if (typeof hidden !== "boolean" || typeof expectedRevision !== "number" ||
      !Number.isInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= 2147483647) {
    throw new RunManagementError("run_invalid_request", 400);
  }
  const runId = id.toLowerCase();
  const c = await pool.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const locked = await c.query(
      "SELECT r.id FROM experiment_runs r JOIN experiment_run_catalog x ON x.run_id=r.id WHERE r.id=$1 FOR UPDATE OF r",
      [runId],
    );
    if (!locked.rowCount) throw new RunManagementError("not_found", 404);
    const current = await read(c, runId);
    if (current.visibilityRevision !== expectedRevision)
      throw new RunManagementError("run_visibility_conflict", 409);
    if (current.hidden !== hidden) {
      if (hidden && !current.canHide)
        throw new RunManagementError("run_visibility_ineligible", 409);
      if (expectedRevision === 0) {
        await c.query("INSERT INTO experiment_run_visibility VALUES($1,clock_timestamp(),1)", [runId]);
      } else {
        await c.query(
          "UPDATE experiment_run_visibility SET hidden_at=CASE WHEN $2 THEN clock_timestamp() ELSE NULL END,revision=revision+1 WHERE run_id=$1",
          [runId, hidden],
        );
      }
      await writeRunAudit(c, hidden ? "HIDE" : "RESTORE", runId, 200, "ok");
    }
    const out = (await loadResearchTextSafety(c)).redact(await read(c, runId));
    await c.query("COMMIT");
    return out;
  } catch (error) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw runManagementFailure(error);
  } finally {
    c.release();
  }
}

export async function listRunMaterials(pool: Pool, actor: Actor) {
  researcher(actor);
  const rows = (
    await pool.query(
      `SELECT c.id,c.series_id AS "seriesId",c.version_number AS version,v.title,v.id AS "materialVersionId",v.integration_seconds AS "integrationSeconds",
              (v.video_ref<>'') AS "hasLessonVideo" FROM material_catalog_versions c JOIN experiment_material_versions v ON v.id=c.foundation_version_id WHERE c.state='PUBLISHED' ORDER BY c.completed_at DESC,c.id`,
    )
  ).rows;
  return (await loadResearchTextSafety(pool)).redact({
    versions: rows,
    canOmitLessonVideo: (await pool.query<{ present: boolean }>(
      "SELECT to_regprocedure('public.experiment_check_missing_video()') IS NOT NULL AS present",
    )).rows[0]?.present === true,
    integrationDisplaySettingsAvailable: integrationDisplaySettingsWritesEnabled(),
  });
}
export async function createManagedRun(
  pool: Pool,
  actor: Actor,
  key: unknown,
  value: unknown,
) {
  researcher(actor);
  if (
    !isMaterialId(key) ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  )
    throw new RunManagementError("run_invalid_request", 400);
  const input = value as Record<string, unknown>;
  const { integrationKitDisplayMode, integrationNodeColorMode } = input;
  const hasDisplaySettings = Object.hasOwn(input, "integrationKitDisplayMode") ||
    Object.hasOwn(input, "integrationNodeColorMode");
  if (hasDisplaySettings && (
    (integrationKitDisplayMode !== "kb_and_kit" && integrationKitDisplayMode !== "kit_only") ||
    (integrationNodeColorMode !== "by_origin" && integrationNodeColorMode !== "uniform")
  )) {
    throw new RunManagementError("run_invalid_request", 400);
  }
  if (
    Object.keys(input).some((field) =>
      ![
        "name", "catalogVersionId", "plannedParticipants", "runKind",
        "integrationKitDisplayMode", "integrationNodeColorMode", "lessonVideoEnabled",
      ].includes(field),
    ) ||
    ("lessonVideoEnabled" in input && typeof input.lessonVideoEnabled !== "boolean") ||
    ("runKind" in input && input.runKind !== "normal" && input.runKind !== "rehearsal") ||
    typeof input.name !== "string" ||
    !input.name.trim() ||
    input.name.length > 120 ||
    !isMaterialId(input.catalogVersionId) ||
    !Number.isInteger(input.plannedParticipants) ||
    Number(input.plannedParticipants) < 0 ||
    Number(input.plannedParticipants) > 2147483647
  )
    throw new RunManagementError("run_invalid_request", 400);
  const normal = {
      name: input.name.trim(),
      catalogVersionId: input.catalogVersionId.toLowerCase(),
      plannedParticipants: input.plannedParticipants as number,
    },
    runKind = input.runKind ?? "normal",
    lessonVideoEnabled = input.lessonVideoEnabled !== false,
    hash = digest({
      ...normal,
      ...(lessonVideoEnabled ? {} : { lessonVideoEnabled }),
      ...(runKind === "normal" ? {} : { runKind }),
      ...(hasDisplaySettings ? { integrationKitDisplayMode, integrationNodeColorMode } : {}),
    });

  const requestKey = key.toLowerCase();
  const c = await pool.connect();
  try {
    // The retired-key check must read the state after waiting for the key lock.
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    // Same lock as the existing service, also excluding adoption of an existing
    // standalone run if both creation paths receive the same key concurrently.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      "foundation:experiment_runs:" + requestKey,
    ]);
    const previous = (
      await c.query(
        "SELECT r.id,x.request_hash FROM experiment_runs r LEFT JOIN experiment_run_catalog x ON x.run_id=r.id WHERE r.request_key=$1",
        [requestKey],
      )
    ).rows[0];
    if (previous) {
      if (previous.request_hash !== hash)
        throw new RunManagementError("run_request_conflict", 409);
      const out = (await loadResearchTextSafety(c)).redact(
        await read(c, previous.id),
      );
      await c.query("COMMIT");
      return out;
    }
    if (hasDisplaySettings && !integrationDisplaySettingsWritesEnabled()) {
      throw new RunManagementError("run_integration_display_settings_unavailable", 503);
    }
    const safety = await loadResearchTextSafety(c);
    if (safety.containsSecret(normal.name))
      throw new RunManagementError("run_sensitive_text", 422);
    const material = (
      await c.query(
        `SELECT c.foundation_version_id,v.video_ref FROM material_catalog_versions c
         JOIN experiment_material_versions v ON v.id=c.foundation_version_id
         WHERE c.id=$1 AND c.state='PUBLISHED' FOR SHARE OF c`,
        [normal.catalogVersionId],
      )
    ).rows[0];
    if (!material || (lessonVideoEnabled && !material.video_ref))
      throw new RunManagementError("run_material_unavailable", 422);
    const id = await createExperimentRunInTransaction(c, actor, {
      requestKey,
      materialVersionId: material.foundation_version_id,
      plannedParticipants: normal.plannedParticipants,
    });
    if (!lessonVideoEnabled && !(await c.query<{ present: boolean }>(
      "SELECT to_regprocedure('public.experiment_check_missing_video()') IS NOT NULL AS present",
    )).rows[0]?.present) throw new RunManagementError("run_invalid_request", 400);
    await c.query(
      `INSERT INTO experiment_run_catalog(
        run_id,catalog_version_id,name,request_hash,run_kind,integration_deadline_mode,
        integration_kit_display_mode,integration_node_color_mode${lessonVideoEnabled ? "" : ",lesson_video_enabled"}
      ) VALUES($1,$2,$3,$4,$5,'manual_only',$6,$7${lessonVideoEnabled ? "" : ",false"})`,
      [id, normal.catalogVersionId, normal.name, hash, runKind,
        integrationKitDisplayMode ?? null, integrationNodeColorMode ?? null],
    );
    const out = safety.redact(await read(c, id));
    await writeRunAudit(c, "CREATE", id, 201, "ok");
    await c.query("COMMIT");
    return out;
  } catch (error) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw runManagementFailure(error);
  } finally {
    c.release();
  }
}
