import type { Express, Request, Response } from "express";
import type { Pool } from "pg";
import { principalOf } from "./access-control.js";
import { isUuid } from "./delivery-reliability.js";
import { withExperimentMapRead } from "./experiment-map-read.js";
import { ParticipantAccessError } from "./experiment-participant-access.js";
import { kbKitOriginCte } from "./integration-node-color.js";

type MapType = "PRIOR" | "KB" | "INTEGRATION";

export function registerCompletedSessionMapRoutes(app: Express, pool: Pool) {
  async function readCompletedMaps(request: Request, response: Response, mapType?: MapType) {
    const sessionId = request.params.sessionId;
    const actor = principalOf(response);
    const notFound = () => response.status(404).json({ error: "not_found" });
    if (!isUuid(sessionId) || actor.role !== "learner" || !actor.experiment ||
        actor.sessionId !== sessionId) return notFound();

    try {
      await withExperimentMapRead(pool, request, response, async (db) => {
        const maps = await db.query<{ mapType: MapType; mapId: string | null; skipped: boolean }>(
          `SELECT kind.map_type AS "mapType", m.id AS "mapId", skip.stage_id IS NOT NULL AS skipped
           FROM sessions s
           CROSS JOIN (VALUES ('PRIOR', 'PRIOR_MAP'), ('KB', 'KB_MAP'),
                              ('INTEGRATION', 'INTEGRATION_MAP')) kind(map_type, stage_type)
           LEFT JOIN session_stages st ON st.session_id = s.id AND st.status = 'COMPLETED'
             AND st.stage_type::text = kind.stage_type
           LEFT JOIN experiment_rehearsal_kb_skips skip ON skip.stage_id = st.id AND kind.map_type = 'KB'
           LEFT JOIN maps m ON m.session_stage_id = st.id AND m.type::text = kind.map_type
             AND m.status = 'SUBMITTED' AND m.submitted_at IS NOT NULL AND skip.stage_id IS NULL
           WHERE s.id = $1 AND s.protocol_key = 'SBKB_INTEGRATION_V1' AND s.status = 'COMPLETED'
             AND ($2::text IS NULL OR kind.map_type = $2)`,
          [sessionId, mapType ?? null],
        );
        if (!maps.rowCount) return notFound();

        if (!mapType) {
          return response.json({ maps: maps.rows.map((row) => ({
            mapType: row.mapType,
            status: row.skipped ? "skipped" : row.mapId ? "submitted" : "missing",
          })) });
        }

        const mapId = maps.rows[0]?.mapId;
        if (maps.rowCount !== 1 || !mapId) return notFound();
        const snapshot = await db.query(
          `${kbKitOriginCte}
           SELECT m.id AS "mapId", m.type AS "mapType",
             (SELECT coalesce(json_agg(jsonb_build_object(
               'id', c.id, 'mapId', m.id, 'label', c.label, 'positionX', c.position_x,
               'positionY', c.position_y, 'mergedIntoConceptId', NULL
             ) || CASE WHEN EXISTS (SELECT 1 FROM color_scope)
               THEN jsonb_build_object(
                 'hasKbKitOrigin', origin.id IS NOT NULL,
                 'isMergeResult', EXISTS (
                   SELECT 1 FROM concepts AS merged_source
                   WHERE merged_source.map_id = m.id
                     AND merged_source.merged_into_concept_id = c.id
                 )
               )
               ELSE '{}'::jsonb END ORDER BY c.id), '[]'::json) FROM concepts c
               LEFT JOIN kb_origin origin ON origin.id = c.id
               WHERE c.map_id = m.id AND c.merged_into_concept_id IS NULL) AS concepts,
             (SELECT coalesce(json_agg(json_strip_nulls(json_build_object(
               'id', l.id, 'mapId', m.id, 'sourceConceptId', l.source_concept_id,
               'targetConceptId', l.target_concept_id, 'label', l.label,
               'labelPositionX', l.label_position_x, 'labelPositionY', l.label_position_y
             )) ORDER BY l.id), '[]'::json) FROM links l WHERE l.map_id = m.id) AS links
           FROM maps m WHERE m.id = $1 AND m.status = 'SUBMITTED'`,
          [mapId, mapType === "INTEGRATION"],
        );
        if (!snapshot.rowCount) return notFound();
        return response.json(snapshot.rows[0]);
      });
    } catch (error) {
      if (response.destroyed || response.headersSent) return;
      if (error instanceof ParticipantAccessError)
        return response.status(error.status).json({ error: error.code });
      return response.status(503).json({ error: "completed_map_unavailable" });
    }
  }

  app.get("/api/sessions/:sessionId/completed-maps", (request, response) =>
    readCompletedMaps(request, response));
  app.get("/api/sessions/:sessionId/completed-maps/:mapType", (request, response) => {
    const { mapType } = request.params;
    if (mapType !== "PRIOR" && mapType !== "KB" && mapType !== "INTEGRATION")
      return response.status(404).json({ error: "not_found" });
    return readCompletedMaps(request, response, mapType);
  });
}
