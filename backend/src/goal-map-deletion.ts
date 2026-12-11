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
  if (!map.draft) return { kind: "protected" } as const;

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
    return { kind: "protected" } as const;
  }

  // Receipts and polymorphic event IDs can refer to graph IDs without a foreign key.
  if (deleting) await client.query("LOCK TABLE operation_receipts, research_events, research_proposition_evaluations, research_reflection_notes IN SHARE MODE NOWAIT");
  const { rows: [references] } = await client.query<{ blocked: boolean }>(
    BLOCKED_GOAL_MAP_DELETE,
    [mapId, conceptIds, linkIds, [mapId, ...conceptIds, ...linkIds]],
  );
  if (references?.blocked) return { kind: "protected" } as const;

  const signature = createHash("sha256").update(JSON.stringify([
    "goal-map-delete", map.title, savedGoalMapSignature(mapId, concepts, links),
  ])).digest("hex");
  return { kind: "ready", preview: {
    id: mapId,
    title: map.title ?? "ゴールマップ",
    conceptCount: concepts.length,
    linkCount: links.length,
    signature,
  } } as const;
}

const BLOCKED_GOAL_MAP_DELETE = `
  SELECT
    EXISTS(SELECT 1 FROM kit_definitions WHERE goal_map_id=$1::uuid)
    OR EXISTS(SELECT 1 FROM maps WHERE based_on_map_id=$1::uuid)
    OR EXISTS(SELECT 1 FROM map_operation_logs WHERE map_id=$1::uuid)
    OR EXISTS(SELECT 1 FROM map_initial_snapshots WHERE map_id=$1::uuid)
    OR EXISTS(SELECT 1 FROM map_history_boundaries WHERE map_id=$1::uuid)
    OR EXISTS(SELECT 1 FROM research_events WHERE map_id=$1::uuid OR target_id=ANY($4::uuid[]))
    OR EXISTS(SELECT 1 FROM research_proposition_evaluations WHERE map_id=$1::uuid OR link_id=ANY($3::uuid[]))
    OR EXISTS(SELECT 1 FROM research_reflection_notes WHERE map_id=$1::uuid OR link_id=ANY($3::uuid[]))
    OR EXISTS(SELECT 1 FROM experiment_rehearsal_kb_skips WHERE draft_map_id=$1::uuid)
    OR EXISTS(SELECT 1 FROM links WHERE map_id<>$1::uuid AND
      (source_concept_id=ANY($2::uuid[]) OR target_concept_id=ANY($2::uuid[])))
    OR EXISTS(SELECT 1 FROM kit_concept_items WHERE source_concept_id=ANY($2::uuid[]))
    OR EXISTS(SELECT 1 FROM kit_link_items WHERE source_link_id=ANY($3::uuid[]))
    OR EXISTS(SELECT 1 FROM seeded_map_concepts WHERE concept_id=ANY($2::uuid[]))
    OR EXISTS(SELECT 1 FROM concept_provenance
      WHERE source_concept_id=ANY($2::uuid[]) OR target_concept_id=ANY($2::uuid[]))
    OR EXISTS(SELECT 1 FROM link_provenance
      WHERE source_link_id=ANY($3::uuid[]) OR target_link_id=ANY($3::uuid[]))
    OR EXISTS(SELECT 1 FROM operation_receipts r WHERE EXISTS(
      SELECT 1 FROM unnest($4::text[]) AS item(id)
      WHERE strpos(lower(r.result::text),item.id)>0 OR strpos(lower(r.principal_scope),item.id)>0
    )) AS blocked
`;

export function registerGoalMapDeletionRoutes(app: Express, pool: Pool) {
  async function handle(request: Request, response: Response) {
    const id = request.params.mapId;
    if (principalOf(response).role !== "researcher" || !isUuid(id)) {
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
          message: "キット登録・参照・履歴があるか、削除できる下書きの状態ではありません。一覧を再読み込みしてください。",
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
