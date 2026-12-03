export const up = (pgm) => pgm.sql(`
CREATE TABLE experiment_rehearsal_kb_skips (
  stage_id uuid PRIMARY KEY REFERENCES session_stages(id) ON DELETE RESTRICT,
  request_key uuid NOT NULL UNIQUE,
  skipped_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_type text NOT NULL DEFAULT 'LEARNER' CHECK (actor_type = 'LEARNER')
);

CREATE FUNCTION experiment_rehearsal_kb_skip_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_immutable';
  END IF;
  IF to_regclass('stage1_mock_guard.marker') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_requires_mock';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM stage1_mock_guard.marker WHERE singleton
      AND purpose='ONLY_SYNTHETIC' AND nonce ~ '^[a-f0-9]{64}$'
  ) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_requires_mock';
  END IF;
  PERFORM 1 FROM session_stages kb
    JOIN sessions s ON s.id=kb.session_id
    JOIN experiment_run_sessions rs ON rs.session_id=s.id
    JOIN experiment_runs r ON r.id=rs.run_id
    JOIN experiment_material_versions v ON v.id=r.material_version_id AND v.kit_id=s.research_kit_definition_id
    WHERE kb.id=NEW.stage_id AND kb.stage_type='KB_MAP' AND kb.status='PENDING'
      AND s.protocol_key='SBKB_INTEGRATION_V1' AND s.status='IN_PROGRESS' AND r.state='RUNNING'
      AND kb.id=(SELECT id FROM session_stages WHERE session_id=s.id AND status<>'COMPLETED'
                 ORDER BY order_index LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM maps WHERE session_stage_id=kb.id)
      AND EXISTS (
        SELECT 1 FROM session_stages sb JOIN maps m ON m.session_stage_id=sb.id
        WHERE sb.session_id=s.id AND sb.stage_type='PRIOR_MAP' AND sb.status='COMPLETED'
          AND m.type='PRIOR' AND m.status='SUBMITTED'
      )
    FOR NO KEY UPDATE OF s,kb;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_stage_unavailable';
  END IF;
  NEW.skipped_at := clock_timestamp();
  RETURN NEW;
END $$;

CREATE TRIGGER experiment_rehearsal_kb_skip_guard
BEFORE INSERT OR UPDATE OR DELETE ON experiment_rehearsal_kb_skips
FOR EACH ROW EXECUTE FUNCTION experiment_rehearsal_kb_skip_insert_guard();

CREATE FUNCTION experiment_rehearsal_kb_skip_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM session_stages WHERE id=NEW.stage_id AND status='COMPLETED'
      AND started_at=NEW.skipped_at AND completed_at=NEW.skipped_at
  ) OR EXISTS (SELECT 1 FROM maps WHERE session_stage_id=NEW.stage_id) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_progress_mismatch';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER experiment_rehearsal_kb_skip_commit
AFTER INSERT ON experiment_rehearsal_kb_skips DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION experiment_rehearsal_kb_skip_commit_guard();

CREATE OR REPLACE FUNCTION experiment_stage_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='INSERT' THEN
  IF experiment_session_is_foundation(NEW.session_id) AND (NEW.status<>'PENDING' OR NEW.started_at IS NOT NULL OR NEW.completed_at IS NOT NULL) THEN RAISE EXCEPTION 'experiment_stage_transition_invalid';END IF;
 ELSIF experiment_session_is_foundation(OLD.session_id) OR (TG_OP='UPDATE' AND experiment_session_is_foundation(NEW.session_id)) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'experiment_storage_only';END IF;
  IF (to_jsonb(OLD)-ARRAY['status','started_at','completed_at']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['status','started_at','completed_at']) OR
   NOT EXISTS(SELECT 1 FROM sessions s JOIN experiment_run_sessions p ON p.session_id=s.id JOIN experiment_runs r ON r.id=p.run_id WHERE s.id=NEW.session_id AND s.status='IN_PROGRESS' AND r.state='RUNNING') OR
   EXISTS(SELECT 1 FROM session_stages WHERE session_id=NEW.session_id AND order_index<NEW.order_index AND status<>'COMPLETED') OR
   NOT ((OLD.status='PENDING' AND NEW.status='IN_PROGRESS' AND NEW.started_at IS NOT NULL AND NEW.completed_at IS NULL) OR
        (OLD.status='PENDING' AND NEW.status='COMPLETED' AND OLD.stage_type='KB_MAP'
          AND NOT EXISTS(SELECT 1 FROM maps WHERE session_stage_id=OLD.id)
          AND EXISTS(SELECT 1 FROM experiment_rehearsal_kb_skips k WHERE k.stage_id=OLD.id
            AND k.skipped_at=NEW.started_at AND k.skipped_at=NEW.completed_at)) OR
        (OLD.status='IN_PROGRESS' AND NEW.status='COMPLETED' AND NEW.started_at=OLD.started_at AND NEW.completed_at IS NOT NULL AND (NEW.stage_type='LESSON' OR EXISTS(SELECT 1 FROM maps WHERE session_stage_id=NEW.id AND status='SUBMITTED')))) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_stage_transition_invalid';END IF;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;END $$;
`);

export const down = () => {
  throw new Error("Preserve rehearsal skips; disable intake and roll forward");
};
