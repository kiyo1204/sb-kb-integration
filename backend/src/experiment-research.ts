import { researchSessionEligible } from "./research-session-scope.js";
import type { Express } from "express";
import type { Pool, PoolClient } from "pg";
import { principalOf } from "./access-control.js";
import { readableOperationSheets } from "./readable-operation-workbook.js";
import { buildWorkbook, buildResearchWorkbook, loadWorkbookEvents, ResearchWorkbookLimitError } from "./research-workbook.js";
import {
  buildSessionRawExport,
  type SessionRawExport,
} from "./research-export.js";
import { readStoredIntegrationDisplaySettings } from "./integration-display-settings.js";
import { savedMapState } from "./experiment-research-states.js";
import { csvCell } from "./csv.js";
import {
  respondResearchSafetyError,
  redactResearchOutput,
} from "./research-output-safety.js";
import { writeRunAudit } from "./experiment-run-management.js";

export const EXPERIMENT_RESEARCH_CONTRACT = "sbkb-integration-research-v1";
import { isUuid as uuid } from "./delivery-reliability.js";
export function experimentStateRows(raw: SessionRawExport) {
  const base = {
    outputContract: EXPERIMENT_RESEARCH_CONTRACT,
    protocolKey: raw.session.protocolKey,
    runId: raw.experiment?.runId,
    materialVersionId: raw.experiment?.materialVersionId,
    sessionId: raw.session.id,
    pseudonym: raw.session.participantCode,
    sessionStatus: raw.session.status,
    exportedAt: raw.exportedAt,
  };
  const rows: Array<Record<string, unknown>> = raw.maps.map((map) => ({
    ...base,
    mapId: map.id,
    mapType: map.type,
    point: "SAVED_AT_READ",
    status: "AVAILABLE",
    reason: map.type === "KB" && raw.experiment?.kbSkipped ? "KB_SKIPPED" : null,
    recordedAt: raw.exportedAt,
    submissionEventId: null,
    state: savedMapState(map),
    mapStatus: map.status,
    mapSubmittedAt: map.submittedAt,
  }));
  if (!rows.length)
    rows.push({
      ...base,
      mapId: null,
      mapType: null,
      point: "SAVED_AT_READ",
      status: "UNAVAILABLE",
      reason: "MAP_NOT_CREATED",
      recordedAt: raw.exportedAt,
      state: null,
      mapStatus: null,
      mapSubmittedAt: null,
    });
  if (raw.integrationStates)
    for (const point of ["start", "submission"] as const) {
      const value = raw.integrationStates[point];
      // These are current saved Map metadata, not the historical snapshot status.
      const map = raw.maps.find((m) => m.id === raw.integrationStates?.mapId);
      rows.push({
        ...base,
        mapId: raw.integrationStates.mapId,
        mapType: "INTEGRATION",
        point: point === "start" ? "INTEGRATION_START" : "ACCEPTED_SUBMISSION",
        status: value.status,
        reason: value.reason,
        recordedAt:
          "capturedAt" in value ? value.capturedAt : value.submittedAt,
        submissionEventId: "eventId" in value ? value.eventId : null,
        state: value.state,
        mapStatus: map?.status ?? null,
        mapSubmittedAt: map?.submittedAt ?? null,
      });
    }
  return rows;
}
export function experimentStatesCsv(rows: Array<Record<string, unknown>>) {
  const columns = [
    "outputContract",
    "protocolKey",
    "runId",
    "materialVersionId",
    "sessionId",
    "pseudonym",
    "sessionStatus",
    "exportedAt",
    "mapId",
    "mapType",
    "point",
    "status",
    "reason",
    "recordedAt",
    "submissionEventId",
    "state",
    "mapStatus",
    "mapSubmittedAt",
  ];
  return (
    "\uFEFF" +
    [
      columns.join(","),
      ...rows.map((row) => columns.map((key) => csvCell(row[key])).join(",")),
    ].join("\r\n") +
    "\r\n"
  );
}

/** Bulk reads share one DB snapshot and the existing request safety budget. No R05 joins. */
export function registerExperimentResearchRoutes(app: Express, pool: Pool) {
  for (const suffix of ["research", "research.json", "research.csv", "research.xlsx", "operation-log.xlsx"])
    app.get(
      `/api/research/experiment-runs/:runId/${suffix}`,
      async (req, res) => {
        if (principalOf(res).role !== "researcher")
          return res.status(403).json({ error: "forbidden" });
        const suppliedRunId = req.params.runId;
        if (!uuid(suppliedRunId))
          return res.status(400).json({ error: "invalid_run_id" });
        const runId=suppliedRunId.toLowerCase();
        const readable = suffix === "operation-log.xlsx";
        const includeDisplaySettings = !readable && suffix !== "research.csv";
        let client: PoolClient | null = null;
        const rollbackAndRelease=async()=>{
          if(!client)return;
          const held=client;client=null;
          try {await held.query("ROLLBACK");held.release();}
          catch {held.release(true);}
        };
        const inconsistent = async () => {
          await rollbackAndRelease();
          await writeRunAudit(pool, "READ", runId, 409, "research_data_inconsistent");
          return res.status(409).json({
            error: "research_data_inconsistent",
            message: "所属または保存データに不整合があります。対象Sessionを確認してください。",
          });
        };
        try {
          client = await pool.connect();
          await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
          const runRow = (
            await client.query(
              `SELECT r.id,r.state,r.ended_at AS "endedAt",r.material_version_id AS "materialVersionId",
                      r.planned_participants AS "plannedParticipants",r.created_at AS "createdAt",
                      COALESCE(c.integration_deadline_mode, 'timed') AS "integrationDeadlineMode",
                      c.run_kind AS "runKind"
                      ${includeDisplaySettings ? `, c.integration_kit_display_mode AS "displayKit",
                        c.integration_node_color_mode AS "displayColor",
                        EXISTS (SELECT 1 FROM material_catalog_versions cv
                          WHERE cv.id=c.catalog_version_id AND cv.foundation_version_id=r.material_version_id)
                          AS "displayCatalogMatches"` : ""}
               FROM experiment_runs r LEFT JOIN experiment_run_catalog c ON c.run_id=r.id WHERE r.id=$1`,
              [runId],
            )
          ).rows[0];
          if (!runRow) {
            await rollbackAndRelease();
            await writeRunAudit(pool, "READ", runId, 404, "not_found");
            return res.status(404).json({ error: "not_found" });
          }
          const { displayKit, displayColor, displayCatalogMatches, ...run } = runRow;
          const displaySettings = includeDisplaySettings && displayCatalogMatches === true
            ? readStoredIntegrationDisplaySettings(displayKit, displayColor)
            : undefined;
          if (includeDisplaySettings && !displaySettings) return await inconsistent();
          const rehearsalWorkbook = readable && run.runKind === "rehearsal";
          const ids = (
            await client.query(
              `SELECT p.session_id FROM experiment_run_sessions p
               WHERE p.run_id=$1 AND ${researchSessionEligible("p.session_id", true)}
               ORDER BY p.registered_at,p.session_id`,
              [runId],
            )
          ).rows;
          const sessions: SessionRawExport[] = [];
          // Check membership and pinned material before serving either workbook.
          for (const row of ids) {
            const result = await buildSessionRawExport(client, row.session_id, { expectedRunId: runId });
            if (
              result.kind !== "exported" ||
              result.value.session.protocolKey !== "SBKB_INTEGRATION_V1" ||
              result.value.session.id !== row.session_id ||
              result.value.experiment?.runId !== runId ||
              result.value.experiment.runKind !== run.runKind
            ) {
              return await inconsistent();
            }
            if (!readable) sessions.push(result.value);
          }
          const data = await redactResearchOutput(
            {
              outputContract: EXPERIMENT_RESEARCH_CONTRACT,
              protocolKey: "SBKB_INTEGRATION_V1",
              run: { ...run, registeredSessions: ids.length, ...displaySettings },
              sessions,
            },
            client,
          );
          let operationWorkbook: Buffer | undefined;
          if (readable) {
            const sessionIds = ids.map((row) => String(row.session_id));
            const labels = await redactResearchOutput((await client.query<{ id: string; label: string | null }>(
              "SELECT id, participant_code AS label FROM sessions WHERE id=ANY($1::uuid[])",
              [sessionIds],
            )).rows, client);
            const events = await loadWorkbookEvents(client, sessionIds, runId);
            operationWorkbook = await buildWorkbook(readableOperationSheets(
              events, new Map(labels.map(({ id, label }) => [id, label])),
            ));
          }
          const body = operationWorkbook ?? (suffix.endsWith(".xlsx")
            ? await buildResearchWorkbook({
                run: data.run,
                displaySettings,
                sessions: data.sessions,
                stateRows: data.sessions.flatMap(experimentStateRows),
                events: await loadWorkbookEvents(client, ids.map((row) => String(row.session_id)), runId),
                sampledAt: (await client.query<{ snapshotAt: Date }>(
                  'SELECT transaction_timestamp() AS "snapshotAt"',
                )).rows[0]!.snapshotAt.toISOString(),
              })
            : suffix.endsWith(".csv")
              ? experimentStatesCsv(data.sessions.flatMap(experimentStateRows))
              : data);
          await client.query("COMMIT");
          client.release();
          client = null;
          await writeRunAudit(pool, "READ", runId, 200, "ok");
          if (suffix.endsWith(".csv"))
            res
              .set("Content-Type", "text/csv; charset=utf-8")
              .set(
                "Content-Disposition",
                `attachment; filename="run-${runId}-map-states.csv"`,
              );
          if (suffix.endsWith(".json"))
            res.set(
              "Content-Disposition",
              `attachment; filename="run-${runId}-research.json"`,
            );
          if (suffix.endsWith(".xlsx")) {
            const filename = `run-${runId}-${readable ? "operation-log" : "research"}.xlsx`;
            const disposition = rehearsalWorkbook
              ? `attachment; filename="run-${runId}-rehearsal-operation-log.xlsx"; filename*=UTF-8''${encodeURIComponent(`run-${runId}-リハーサル-operation-log.xlsx`)}`
              : `attachment; filename="${filename}"`;
            res
              .set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
              .set("Content-Disposition", disposition)
              .set("Cache-Control", "no-store");
          }
          return Buffer.isBuffer(body) ? res.send(body) : typeof body === "string" ? res.send(body) : res.json(body);
        } catch (error) {
          await rollbackAndRelease();
          // Response and audit use the same fixed safety classification.
          const code = (error as { code?: string })?.code;
          const workbookLimit = error instanceof ResearchWorkbookLimitError;
          const safety =
            code === "safety_budget_exceeded" ||
            code === "safety_lookup_unavailable";
          const status = workbookLimit ? 413 : code === "safety_budget_exceeded" ? 422 : 503;
          await writeRunAudit(
            pool,
            "READ",
            runId,
            status,
            workbookLimit ? "research_workbook_limit" : safety ? code! : "research_unavailable",
          ).catch(() => undefined);
          if (respondResearchSafetyError(res, error)) return;
          if (workbookLimit) return res.status(413).json({error: "research_workbook_limit"});
          return res
            .status(status)
            .json({
              error: "research_unavailable",
              message:
                "研究用データを取得できませんでした。時間をおいて再試行してください。",
            });
        } finally {
          client?.release();
        }
      },
    );
}
