export const up = (pgm) => pgm.sql(`
ALTER TABLE experiment_run_catalog
  ADD COLUMN run_kind text NOT NULL DEFAULT 'normal' CHECK (run_kind IN ('normal', 'rehearsal'));

CREATE FUNCTION experiment_require_mock_rehearsal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.run_kind = 'rehearsal' THEN
    IF to_regclass('stage1_mock_guard.marker') IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_run_requires_mock';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM stage1_mock_guard.marker WHERE singleton
      AND purpose='ONLY_SYNTHETIC' AND nonce ~ '^[a-f0-9]{64}$') THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_run_requires_mock';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER experiment_run_rehearsal_mock_guard
BEFORE INSERT ON experiment_run_catalog
FOR EACH ROW EXECUTE FUNCTION experiment_require_mock_rehearsal();

-- NULL identifies skips recorded before this migration.
ALTER TABLE experiment_rehearsal_kb_skips
  ADD COLUMN draft_map_id uuid UNIQUE REFERENCES maps(id) ON DELETE RESTRICT;

CREATE FUNCTION experiment_preserve_skipped_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM experiment_rehearsal_kb_skips WHERE draft_map_id=OLD.id) AND
     (NEW.id IS DISTINCT FROM OLD.id OR NEW.session_stage_id IS DISTINCT FROM OLD.session_stage_id OR
      NEW.type <> 'KB' OR NEW.status <> 'DRAFT' OR NEW.submitted_at IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skipped_draft_immutable';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER experiment_preserve_skipped_draft
BEFORE UPDATE ON maps FOR EACH ROW EXECUTE FUNCTION experiment_preserve_skipped_draft();

CREATE OR REPLACE FUNCTION experiment_rehearsal_kb_skip_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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


CREATE OR REPLACE FUNCTION experiment_rehearsal_kb_skip_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM session_stages WHERE id=NEW.stage_id AND status='COMPLETED'
      AND started_at<=NEW.skipped_at AND completed_at=NEW.skipped_at
  ) OR NOT EXISTS (SELECT 1 FROM maps WHERE id=NEW.draft_map_id
    AND session_stage_id=NEW.stage_id AND type='KB' AND status='DRAFT' AND submitted_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_progress_mismatch';
  END IF;
  RETURN NULL;
END $$;


CREATE OR REPLACE FUNCTION experiment_stage_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='INSERT' THEN
  IF experiment_session_is_foundation(NEW.session_id) AND (NEW.status<>'PENDING' OR NEW.started_at IS NOT NULL OR NEW.completed_at IS NOT NULL) THEN RAISE EXCEPTION 'experiment_stage_transition_invalid';END IF;
 ELSIF experiment_session_is_foundation(OLD.session_id) OR (TG_OP='UPDATE' AND experiment_session_is_foundation(NEW.session_id)) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'experiment_storage_only';END IF;
  IF (to_jsonb(OLD)-ARRAY['status','started_at','completed_at']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['status','started_at','completed_at']) OR
   NOT EXISTS(SELECT 1 FROM sessions s JOIN experiment_run_sessions p ON p.session_id=s.id JOIN experiment_runs r ON r.id=p.run_id WHERE s.id=NEW.session_id AND s.status='IN_PROGRESS' AND r.state='RUNNING') OR
   EXISTS(SELECT 1 FROM session_stages WHERE session_id=NEW.session_id AND order_index<NEW.order_index AND status<>'COMPLETED') OR
   NOT ((OLD.status='PENDING' AND NEW.status='IN_PROGRESS' AND NEW.started_at IS NOT NULL AND NEW.completed_at IS NULL) OR
        (OLD.status='IN_PROGRESS' AND NEW.status='COMPLETED' AND OLD.stage_type='KB_MAP'
          AND NEW.started_at=OLD.started_at
          AND EXISTS(SELECT 1 FROM experiment_rehearsal_kb_skips k JOIN maps m ON m.id=k.draft_map_id
            WHERE k.stage_id=OLD.id AND k.skipped_at=NEW.completed_at AND m.session_stage_id=OLD.id
              AND m.type='KB' AND m.status='DRAFT' AND m.submitted_at IS NULL)) OR
        (OLD.status='IN_PROGRESS' AND NEW.status='COMPLETED' AND NEW.started_at=OLD.started_at AND NEW.completed_at IS NOT NULL AND (NEW.stage_type='LESSON' OR EXISTS(SELECT 1 FROM maps WHERE session_stage_id=NEW.id AND status='SUBMITTED')))) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_stage_transition_invalid';END IF;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;END $$;
`);

export const down = () => {
  throw new Error("Preserve rehearsal runs and skipped drafts; roll forward");
};
