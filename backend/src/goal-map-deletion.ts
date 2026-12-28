import { createHash } from "node:crypto";
import type { Express, Request, Response } from "express";
import type { Pool, PoolClient } from "pg";
import { principalOf } from "./access-control.js";
import { isUuid } from "./delivery-reliability.js";

type SavedConcept = { id: string; label: string; x: number; y: number };
type SavedLink = {
  id: string;
  label: string;
  sourceConceptId: string;
  targetConceptId: string;
  x: number | null;
  y: number | null;
};

export function savedGoalMapSignature(mapId: string, concepts: SavedConcept[], links: SavedLink[]) {
  // Keep the tuple format in sync with the editor's saved-goal signature.
  return createHash("sha256").update(JSON.stringify([
    mapId,
    concepts.map(({ id, label, x, y }) => [id, label, x, y]),
    links.map(({ id, label, sourceConceptId, targetConceptId, x, y }) =>
      [id, label, sourceConceptId, targetConceptId, x, y]),
  ])).digest("hex");
}

async function readDeletionState(client: PoolClient, mapId: string, deleting: boolean) {
  // Unlike the editor's NO KEY UPDATE, this blocks new FK references, including SET NULL sources.
  const rowLock = deleting ? "FOR UPDATE NOWAIT" : "";
  const { rows: [map] } = await client.query<{ title: string | null; draft: boolean }>(
    "SELECT title, (status='DRAFT' AND session_stage_id IS NULL AND kit_definition_id IS NULL " +
    "AND submitted_at IS NULL AND auto_submitted_at IS NULL AND based_on_map_id IS NULL) AS draft " +
    "FROM maps WHERE id=$1 AND type='GOAL' " + rowLock,
    [mapId],
  );
  if (!map) return { kind: "missing" } as const;
  if (!map.draft) return { kind: "protected", blocker: "map_state" } as const;

  const { rows: concepts } = await client.query<SavedConcept & { merged: boolean }>(
    "SELECT id,label,position_x AS x,position_y AS y,merged_into_concept_id IS NOT NULL AS merged " +
    "FROM concepts WHERE map_id=$1 ORDER BY id " + rowLock,
    [mapId],
  );
  const { rows: links } = await client.query<SavedLink>(
    'SELECT id,label,source_concept_id AS "sourceConceptId",target_concept_id AS "targetConceptId",' +
    "label_position_x AS x,label_position_y AS y FROM links WHERE map_id=$1 ORDER BY id " + rowLock,
    [mapId],
  );
  const conceptIds = concepts.map(({ id }) => id);
  const linkIds = links.map(({ id }) => id);
  const ownConcepts = new Set(conceptIds);
  if (concepts.some(({ merged }) => merged) ||
      links.some(({ sourceConceptId, targetConceptId }) =>
        !ownConcepts.has(sourceConceptId) || !ownConcepts.has(targetConceptId))) {
    return { kind: "protected", blocker: "graph_reference" } as const;
  }

  // Receipts and polymorphic event IDs can refer to graph IDs without a foreign key.
  if (deleting) {
    await client.query("LOCK TABLE map_operation_logs IN SHARE ROW EXCLUSIVE MODE NOWAIT");
    await client.query("LOCK TABLE operation_receipts IN SHARE ROW EXCLUSIVE MODE NOWAIT");
    await client.query("LOCK TABLE research_events, research_proposition_evaluations, research_reflection_notes IN SHARE MODE NOWAIT");
  }
  const { rows: [history] } = await client.query<{ count: number; stamp: string; target_ids: string[] }>(
    "SELECT count(*)::int AS count, md5(COALESCE(string_agg(id::text || ':' || xmin::text, ',' ORDER BY id),'')) AS stamp, COALESCE(array_agg(DISTINCT target_id) FILTER (WHERE target_id IS NOT NULL),'{}') AS target_ids FROM map_operation_logs WHERE map_id=$1",
    [mapId],
  );
  const { rows: [references] } = await client.query<{
    kit: boolean; experiment: boolean; research: boolean; blocked: boolean;
    receipts: { scope: string; key: string }[]; receipt_stamp: string;
  }>(
    BLOCKED_GOAL_MAP_DELETE,
    [mapId, conceptIds, linkIds, [mapId, ...conceptIds, ...linkIds, ...history.target_ids]],
  );
  if (!references) throw new Error("goal_map_references_unavailable");
  const blocker = references.experiment ? "experiment_reference"
    : references.kit ? "kit_registered"
    : references.research ? "research_reference"
    : references.blocked ? "graph_reference"
    : null;
  if (blocker) return { kind: "protected", blocker } as const;

  const signature = createHash("sha256").update(JSON.stringify([
    "goal-map-delete", map.title, savedGoalMapSignature(mapId, concepts, links), history.stamp, references.receipt_stamp,
  ])).digest("hex");
  return { kind: "ready", receipts: references.receipts, preview: {
    id: mapId,
    title: map.title ?? "ゴールマップ",
    conceptCount: concepts.length,
    linkCount: links.length,
    historyCount: history.count,
    signature,
  } } as const;
}

// Recognize only the server's researcher graph-edit replies for this draft.
// A successful reconnect wraps the link reply; deletes return an id alone.
// Other receipts mentioning the draft or its graph continue to block deletion.
const BLOCKED_GOAL_MAP_DELETE = `
  WITH own_edit_receipts AS (
    SELECT r.principal_scope, r.operation_key, r.xmin::text AS version
    FROM operation_receipts r
    CROSS JOIN LATERAL (
      SELECT CASE WHEN jsonb_typeof(r.result) = 'object' THEN
        CASE WHEN r.result->>'kind' = 'updated' AND jsonb_typeof(r.result->'link') = 'object'
            AND r.result - ARRAY['kind','link'] = '{}'::jsonb
          THEN r.result->'link' ELSE r.result END
        ELSE '{}'::jsonb END AS graph
    ) payload
    WHERE (r.principal_scope = 'RESEARCHER' OR r.principal_scope ~ '^RESEARCHER:[0-9a-f-]{36}:[0-9]+$') AND r.request_hash ~ '^[a-f0-9]{64}$'
      AND jsonb_typeof(payload.graph) = 'object'
      AND payload.graph->>'id' = ANY($4::text[]) AND payload.graph->>'id' <> $1::text
      AND (
        (payload.graph->>'mapId' = $1::text
         AND payload.graph - ARRAY['id','mapId','label','positionX','positionY','labelPositionX',
           'labelPositionY','createdAt','updatedAt','sourceConceptId','targetConceptId','mergedIntoConceptId'] = '{}'::jsonb
         AND NOT jsonb_path_exists(payload.graph, '$.* ? (@.type() == "object" || @.type() == "array")')
         AND payload.graph->>'mergedIntoConceptId' IS NULL
         AND (NOT payload.graph ? 'sourceConceptId'
              OR payload.graph->>'sourceConceptId' = ANY($4::text[]))
         AND (NOT payload.graph ? 'targetConceptId'
              OR payload.graph->>'targetConceptId' = ANY($4::text[])))
        OR (r.result = jsonb_build_object('id', payload.graph->>'id')
            AND EXISTS (SELECT 1 FROM map_operation_logs l WHERE l.map_id=$1::uuid
              AND l.target_id::text=payload.graph->>'id' AND l.operation_type IN ('DELETE_CONCEPT','DELETE_LINK')))
      )
  )
  SELECT
    EXISTS(SELECT 1 FROM kit_definitions WHERE goal_map_id=$1::uuid) AS kit,
    (EXISTS(SELECT 1 FROM kit_definitions k WHERE k.goal_map_id=$1::uuid AND
      (EXISTS(SELECT 1 FROM experiment_material_versions v JOIN experiment_runs r
        ON r.material_version_id=v.id WHERE v.kit_id=k.id)
       OR EXISTS(SELECT 1 FROM sessions s WHERE s.research_kit_definition_id=k.id)
       OR EXISTS(SELECT 1 FROM maps m WHERE m.kit_definition_id=k.id)))
     OR EXISTS(SELECT 1 FROM experiment_rehearsal_kb_skips WHERE draft_map_id=$1::uuid)) AS experiment,
    (EXISTS(SELECT 1 FROM map_initial_snapshots WHERE map_id=$1::uuid)
     OR EXISTS(SELECT 1 FROM map_history_boundaries WHERE map_id=$1::uuid)
     OR EXISTS(SELECT 1 FROM research_events e WHERE e.map_id=$1::uuid OR e.target_id=ANY($4::uuid[])
       OR EXISTS(SELECT 1 FROM map_operation_logs l WHERE l.id=e.related_legacy_operation_log_id AND l.map_id=$1::uuid))
     OR EXISTS(SELECT 1 FROM research_proposition_evaluations e WHERE e.map_id=$1::uuid OR e.link_id=ANY($3::uuid[])
       OR EXISTS(SELECT 1 FROM map_operation_logs l WHERE l.id=e.operation_log_id AND l.map_id=$1::uuid))
     OR EXISTS(SELECT 1 FROM research_reflection_notes n WHERE n.map_id=$1::uuid OR n.link_id=ANY($3::uuid[])
       OR EXISTS(SELECT 1 FROM map_operation_logs l WHERE l.id=n.operation_log_id AND l.map_id=$1::uuid))) AS research,
    (EXISTS(SELECT 1 FROM maps WHERE based_on_map_id=$1::uuid)
    OR EXISTS(SELECT 1 FROM map_operation_logs other JOIN map_operation_logs own
      ON own.id=other.related_operation_log_id WHERE own.map_id=$1::uuid AND other.map_id<>$1::uuid)
    OR EXISTS(SELECT 1 FROM links WHERE map_id<>$1::uuid AND
      (source_concept_id=ANY($2::uuid[]) OR target_concept_id=ANY($2::uuid[])))
    OR EXISTS(SELECT 1 FROM kit_concept_items WHERE source_concept_id=ANY($2::uuid[]))
    OR EXISTS(SELECT 1 FROM kit_link_items WHERE source_link_id=ANY($3::uuid[]))
    OR EXISTS(SELECT 1 FROM seeded_map_concepts WHERE concept_id=ANY($2::uuid[]))
    OR EXISTS(SELECT 1 FROM concept_provenance
      WHERE source_concept_id=ANY($2::uuid[]) OR target_concept_id=ANY($2::uuid[]))
    OR EXISTS(SELECT 1 FROM link_provenance
      WHERE source_link_id=ANY($3::uuid[]) OR target_link_id=ANY($3::uuid[]))
    OR EXISTS(SELECT 1 FROM operation_receipts r WHERE NOT EXISTS (
      SELECT 1 FROM own_edit_receipts own WHERE r.principal_scope=own.principal_scope AND r.operation_key=own.operation_key
    ) AND EXISTS(
      SELECT 1 FROM unnest($4::text[]) AS item(id)
      WHERE strpos(lower(r.result::text),item.id)>0 OR strpos(lower(r.principal_scope),item.id)>0
    ))) AS blocked,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('scope',principal_scope,'key',operation_key)
      ORDER BY principal_scope,operation_key),'[]'::jsonb) FROM own_edit_receipts) AS receipts,
    (SELECT COALESCE(string_agg(principal_scope || ':' || operation_key::text || ':' || version, ',' ORDER BY principal_scope,operation_key),'') FROM own_edit_receipts) AS receipt_stamp
`;

export function registerGoalMapDeletionRoutes(app: Express, pool: Pool) {
  async function handle(request: Request, response: Response) {
    const id = request.params.mapId;
    const actor = principalOf(response);
    if (actor.role === "researcher" && actor.researcherRole !== "OWNER") {
      return response.status(403).json({ error: "forbidden" });
    }
    if (actor.role !== "researcher" || !isUuid(id)) {
      return response.status(404).json({ error: "not_found", message: "ゴールマップが見つかりません。" });
    }
    const deleting = request.method === "DELETE";
    const body = request.body as { confirmed?: unknown; signature?: unknown } | undefined;
    if (deleting && (body?.confirmed !== true || typeof body.signature !== "string" ||
        !/^[a-f0-9]{64}$/.test(body.signature))) {
      return response.status(400).json({ error: "confirmation_required", message: "対象を確認してから削除してください。" });
    }

    const mapId = id.toLowerCase();
    let client: PoolClient | undefined;
    let transactionStarted = false;
    try {
      client = await pool.connect();
      await client.query(deleting ? "BEGIN ISOLATION LEVEL READ COMMITTED" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      transactionStarted = true;
      await client.query("SET LOCAL lock_timeout='2s'");
      await client.query("SET LOCAL statement_timeout='5s'");
      const state = await readDeletionState(client, mapId, deleting);
      const stale = state.kind === "ready" && deleting && state.preview.signature !== body?.signature;
      if (state.kind === "ready" && deleting && !stale) {
        // Prevent replay from returning the former graph after its deletion.
        await client.query(
          `DELETE FROM operation_receipts r USING jsonb_to_recordset($1::jsonb) AS captured(scope text,key uuid)
           WHERE r.principal_scope=captured.scope AND r.operation_key=captured.key`,
          [JSON.stringify(state.receipts)],
        );
        await client.query("DELETE FROM map_operation_logs WHERE map_id=$1", [mapId]);
        await client.query("DELETE FROM maps WHERE id=$1", [mapId]);
      }
      await client.query("COMMIT");
      transactionStarted = false;
      if (state.kind === "missing") {
        return response.status(404).json({ error: "not_found", message: "ゴールマップが見つかりません。一覧を再読み込みしてください。" });
      }
      if (state.kind === "protected") {
        return response.status(409).json({
          error: "goal_map_delete_protected",
          blocker: state.blocker,
          message: {
            experiment_reference: "既存実施で参照されているため、削除できません。",
            kit_registered: "キット登録済みのため、削除できません。",
            research_reference: "研究記録と関連しているため、削除できません。",
            graph_reference: "別のマップや保存処理から参照されているため、削除できません。",
            map_state: "使用中のマップ、提出済みのマップ、または参照元のあるマップは削除できません。",
          }[state.blocker],
        });
      }
      if (stale) {
        return response.status(409).json({ error: "goal_map_changed", message: "確認後に保存内容が変わりました。一覧を再読み込みして確認し直してください。" });
      }
      response.setHeader("Cache-Control", "no-store");
      return deleting ? response.status(204).end() : response.json(state.preview);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (["55P03", "40P01", "40001", "23503", "23514"].some(value => value === code)) {
        return response.status(409).json({
          error: "goal_map_delete_conflict",
          message: "ほかの保存や参照と競合しました。一覧を再読み込みして確認してください。",
        });
      }
      return response.status(503).json({
        error: "goal_map_delete_unavailable", message: "削除の状態を確認できませんでした。一覧を再読み込みしてください。",
      });
    } finally {
      if (client && transactionStarted) {
        const rolledBack = await client.query("ROLLBACK").then(() => true, () => false);
        client.release(!rolledBack);
      } else {
        client?.release();
      }
    }
  }

  app.get("/api/research/goal-maps/:mapId/deletion-preview", handle);
  app.delete("/api/research/goal-maps/:mapId", handle);
}
