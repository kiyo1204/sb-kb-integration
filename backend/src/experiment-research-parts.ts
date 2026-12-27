import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { researchSessionEligible } from "./research-session-scope.js";

export async function researchRunSessions(client: PoolClient, runId: string) {
  return (await client.query<{ session_id: string }>(
    `SELECT p.session_id FROM experiment_run_sessions p
      WHERE p.run_id=$1 AND ${researchSessionEligible("p.session_id", true)}
      ORDER BY p.registered_at,p.session_id`,
    [runId],
  )).rows;
}

/**
 * Include the visible versions of the rows that feed the four export formats.
 * Tuple versions avoid reading or hashing text, credentials or large payloads.
 * A maintenance rewrite can invalidate a plan. Never treat this as a saved
 * snapshot. Call within the same read-only snapshot as the export itself.
 */
export async function researchPartsRevision(client: PoolClient, runId: string, ids: string[]) {
  const { rows: [row] } = await client.query<{ fingerprint: string }>(
    `WITH stages AS (
       SELECT id FROM session_stages WHERE session_id=ANY($2::uuid[])
     ), participant_maps AS (
       SELECT id,kit_definition_id FROM maps WHERE session_stage_id IN (SELECT id FROM stages)
     ), kits AS (
       SELECT kit_definition_id AS id FROM participant_maps UNION
       SELECT research_kit_definition_id FROM sessions WHERE id=ANY($2)
     ), selected_maps AS (
       SELECT id FROM participant_maps UNION
       SELECT goal_map_id FROM kit_definitions WHERE id IN (SELECT id FROM kits)
     ), versions AS (
       SELECT 'run',xmin,ctid FROM experiment_runs WHERE id=$1
       UNION ALL SELECT 'catalog',xmin,ctid FROM experiment_run_catalog WHERE run_id=$1
       UNION ALL SELECT 'material',xmin,ctid FROM experiment_material_versions
         WHERE id=(SELECT material_version_id FROM experiment_runs WHERE id=$1)
       UNION ALL SELECT 'catalog_version',xmin,ctid FROM material_catalog_versions
         WHERE id=(SELECT catalog_version_id FROM experiment_run_catalog WHERE run_id=$1)
       UNION ALL SELECT 'member',xmin,ctid FROM experiment_run_sessions WHERE run_id=$1 AND session_id=ANY($2)
       UNION ALL SELECT 'session',xmin,ctid FROM sessions WHERE id=ANY($2)
       UNION ALL SELECT 'stage',xmin,ctid FROM session_stages WHERE id IN (SELECT id FROM stages)
       UNION ALL SELECT 'skip',xmin,ctid FROM experiment_rehearsal_kb_skips WHERE stage_id IN (SELECT id FROM stages)
       UNION ALL SELECT 'map',xmin,ctid FROM maps WHERE id IN (SELECT id FROM selected_maps)
       UNION ALL SELECT 'concept',xmin,ctid FROM concepts WHERE map_id IN (SELECT id FROM selected_maps)
       UNION ALL SELECT 'link',xmin,ctid FROM links WHERE map_id IN (SELECT id FROM selected_maps)
       UNION ALL SELECT 'concept_origin',xmin,ctid FROM concept_provenance
         WHERE target_concept_id IN (SELECT id FROM concepts WHERE map_id IN (SELECT id FROM selected_maps))
       UNION ALL SELECT 'link_origin',xmin,ctid FROM link_provenance
         WHERE target_link_id IN (SELECT id FROM links WHERE map_id IN (SELECT id FROM selected_maps))
       UNION ALL SELECT 'history',xmin,ctid FROM map_operation_logs WHERE map_id IN (SELECT id FROM selected_maps)
       UNION ALL SELECT 'boundary',xmin,ctid FROM map_history_boundaries WHERE map_id IN (SELECT id FROM selected_maps)
       UNION ALL SELECT 'initial',xmin,ctid FROM map_initial_snapshots WHERE map_id IN (SELECT id FROM selected_maps)
       UNION ALL SELECT 'event',xmin,ctid FROM research_events WHERE session_id=ANY($2)
       UNION ALL SELECT 'kit',xmin,ctid FROM kit_definitions WHERE id IN (SELECT id FROM kits)
       UNION ALL SELECT 'kit_concept',xmin,ctid FROM kit_concept_items WHERE kit_definition_id IN (SELECT id FROM kits)
       UNION ALL SELECT 'kit_link',xmin,ctid FROM kit_link_items WHERE kit_definition_id IN (SELECT id FROM kits)
       UNION ALL SELECT 'seed',xmin,ctid FROM session_seed_concepts WHERE session_id=ANY($2)
       UNION ALL SELECT 'placed',xmin,ctid FROM seeded_map_concepts WHERE session_id=ANY($2)
       UNION ALL SELECT 'delivery',xmin,ctid FROM client_delivery_reports WHERE session_id=ANY($2)
       UNION ALL SELECT 'receipt',xmin,ctid FROM client_event_receipts WHERE session_id=ANY($2)
     ), fingerprints AS (
       SELECT encode(sha256(convert_to(coalesce(string_agg(kind || ':' || xmin || ':' || ctid, ','
           ORDER BY kind,xmin::text,ctid),''),'UTF8')),'hex') AS value
         FROM versions AS v(kind,xmin,ctid)
       UNION ALL SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(i) ORDER BY session_id)::text,''),'UTF8')),'hex')
         FROM research_session_ids i WHERE session_id=ANY($2)
     )
     SELECT string_agg(value,',' ORDER BY value) AS fingerprint FROM fingerprints`,
    [runId, ids],
  );
  return createHash("sha256").update(JSON.stringify([runId, ids, row.fingerprint])).digest("hex");
}

export function parseResearchPart(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3)
    return null;
  const { revision, first, last } = value as Record<string, unknown>;
  return typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision) &&
    typeof first === "number" && Number.isSafeInteger(first) && first >= 1 &&
    typeof last === "number" && Number.isSafeInteger(last) && last >= first && last - first < 100
    ? { revision, first, last }
    : null;
}
