// Only the passkey-confirmed used-run path may include visibility history.
// Keep the existing owner, privileges, purge guards and both enable switches.
export const up = (pgm) => pgm.sql(`
CREATE OR REPLACE FUNCTION run_deletion.used_candidate(target uuid) RETURNS jsonb
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, pg_temp AS $body$
  SELECT jsonb_build_object(
    'id', r.id, 'name', x.name, 'runKind', x.run_kind,
    'createdAt', to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'deadlineMode', x.integration_deadline_mode, 'integrationSeconds', v.integration_seconds,
    'materialVersionId', r.material_version_id, 'catalogVersionId', x.catalog_version_id,
    'materialTitle', v.title, 'materialVersion', m.version_number,
    'kitId', k.id, 'goalMapId', g.id, 'state',r.state, 'endedAt',r.ended_at,
    'blocker', CASE
      WHEN r.state = 'RUNNING' THEN 'run_delete_started'
      WHEN r.state NOT IN ('PREPARING','ENDED') THEN 'run_delete_records_protected'
      WHEN m.state IS DISTINCT FROM 'PUBLISHED'
        OR m.foundation_version_id IS DISTINCT FROM r.material_version_id
        OR v.id IS NULL OR k.id IS NULL OR g.type IS DISTINCT FROM 'GOAL'
        OR x.run_kind NOT IN ('normal', 'rehearsal')
        OR x.integration_deadline_mode NOT IN ('timed', 'manual_only')
        OR (x.integration_deadline_mode = 'timed' AND coalesce(v.integration_seconds, 0) <= 0)
        OR r.request_hash !~ '^[0-9a-f]{64}$'
        OR (SELECT count(*) FROM public.experiment_run_audit a
          WHERE a.target_id = r.id AND a.outcome = 'SUCCESS' AND a.action = 'CREATE') <> 1
        OR NOT EXISTS (SELECT 1 FROM public.experiment_run_audit a WHERE a.target_id = r.id
          AND a.action = 'CREATE' AND a.outcome = 'SUCCESS' AND a.http_status = 201 AND a.reason_code = 'ok')
        OR EXISTS (SELECT 1 FROM public.experiment_run_audit a WHERE a.target_id = r.id
          AND a.outcome = 'SUCCESS' AND a.action = 'DELETE')
        THEN 'run_delete_records_protected'
      END
  ) || CASE WHEN h.run_id IS NULL THEN '{}'::jsonb
       ELSE jsonb_build_object('visibilityRevision', h.revision, 'hidden', h.hidden_at IS NOT NULL)
       END
  FROM public.experiment_runs r
  LEFT JOIN public.experiment_run_visibility h ON h.run_id = r.id
  JOIN public.experiment_run_catalog x ON x.run_id = r.id
  LEFT JOIN public.material_catalog_versions m ON m.id = x.catalog_version_id
  LEFT JOIN public.experiment_material_versions v ON v.id = r.material_version_id
  LEFT JOIN public.kit_definitions k ON k.id = v.kit_id
  LEFT JOIN public.maps g ON g.id = k.goal_map_id
  WHERE r.id = target;
$body$;
`);
export const down = () => {
  throw new Error("Preserve deletion receipts. Disable used-run deletion and roll forward.");
};
