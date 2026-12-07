export const up = (pgm) => pgm.sql(`
DROP TRIGGER experiment_run_rehearsal_mock_guard ON experiment_run_catalog;
DROP FUNCTION experiment_require_mock_rehearsal();

CREATE OR REPLACE FUNCTION experiment_rehearsal_kb_skip_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_immutable';
  END IF;
  PERFORM 1 FROM session_stages kb
    JOIN sessions s ON s.id=kb.session_id
    JOIN experiment_run_sessions rs ON rs.session_id=s.id
    JOIN experiment_runs r ON r.id=rs.run_id
    JOIN experiment_run_catalog run ON run.run_id=r.id AND run.run_kind='rehearsal'
    JOIN maps draft ON draft.id=NEW.draft_map_id AND draft.session_stage_id=kb.id
      AND draft.type='KB' AND draft.status='DRAFT' AND draft.submitted_at IS NULL
    JOIN experiment_material_versions v ON v.id=r.material_version_id AND v.kit_id=s.research_kit_definition_id
    WHERE kb.id=NEW.stage_id AND kb.stage_type='KB_MAP' AND kb.status='IN_PROGRESS' AND kb.started_at IS NOT NULL
      AND s.protocol_key='SBKB_INTEGRATION_V1' AND s.status='IN_PROGRESS' AND r.state='RUNNING'
      AND kb.id=(SELECT id FROM session_stages WHERE session_id=s.id AND status<>'COMPLETED'
                 ORDER BY order_index LIMIT 1)
      AND EXISTS (
        SELECT 1 FROM session_stages sb JOIN maps m ON m.session_stage_id=sb.id
        WHERE sb.session_id=s.id AND sb.stage_type='PRIOR_MAP' AND sb.status='COMPLETED'
          AND m.type='PRIOR' AND m.status='SUBMITTED'
      )
    FOR NO KEY UPDATE OF s,kb,draft;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_stage_unavailable';
  END IF;
  NEW.skipped_at := clock_timestamp();
  RETURN NEW;
END $$;

-- NULL covers global events, which have no participant session.
CREATE FUNCTION research_session_excluded(session uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM experiment_run_sessions participant
    JOIN experiment_run_catalog run ON run.run_id = participant.run_id
    WHERE participant.session_id = session AND run.run_kind = 'rehearsal'
  ) OR EXISTS (
    SELECT 1 FROM session_stages stage
    JOIN experiment_rehearsal_kb_skips skip ON skip.stage_id = stage.id
    WHERE stage.session_id = session
  );
$$;
`);

export const down = () => {
  throw new Error("Preserve rehearsal records and research exclusions; roll forward");
};
