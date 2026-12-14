/* Forward only. Existing material, run, session and R05 rows keep their values. */
export const up = (pgm) => pgm.sql(`
ALTER TABLE experiment_material_versions ALTER COLUMN integration_seconds DROP NOT NULL;

ALTER TABLE material_catalog_audit DROP CONSTRAINT material_catalog_audit_reason_code_check;
ALTER TABLE material_catalog_audit ADD CONSTRAINT material_catalog_audit_reason_code_check
 CHECK(reason_code IN ('ok','not_found','material_invalid_request','material_not_ready','material_sensitive_text',
   'material_revision_conflict','material_immutable','material_draft_exists','material_asset_conflict',
   'material_storage_unavailable','material_publication_paused','safety_budget_exceeded','safety_lookup_unavailable'));

ALTER TABLE sessions DROP CONSTRAINT experiment_fixed_fields;
ALTER TABLE sessions ADD CONSTRAINT experiment_fixed_fields CHECK (
 protocol_key <> 'SBKB_INTEGRATION_V1' OR (learner_access_token_hash IS NULL
 AND study_group IS NULL AND participant_code IS NOT NULL
 AND length(btrim(participant_code)) BETWEEN 1 AND 64
 AND research_kit_definition_id IS NOT NULL AND lesson_video_url IS NOT NULL
 AND (group_activity_seconds IS NULL OR group_activity_seconds > 0)));

-- The catalog is written after the run within the same transaction.
CREATE FUNCTION experiment_require_mode_for_untimed_material() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS (SELECT 1 FROM experiment_material_versions v WHERE v.id=NEW.material_version_id AND v.integration_seconds IS NULL) THEN
  IF NOT EXISTS (SELECT 1 FROM experiment_run_catalog x WHERE x.run_id=NEW.id AND x.integration_deadline_mode='manual_only') THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='experiment_manual_mode_required';
  END IF;
  IF current_setting('stage1.integration_duration_contract',true) IS DISTINCT FROM '1' THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='experiment_duration_writer_required';
  END IF;
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER experiment_require_mode_for_untimed_material
 AFTER INSERT OR UPDATE OF state ON experiment_runs DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION experiment_require_mode_for_untimed_material();

CREATE OR REPLACE FUNCTION experiment_check_session() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;expected text[];actual text[];BEGIN
 IF TG_TABLE_NAME='sessions' THEN target=NEW.id;ELSE target=NEW.session_id;END IF;
 IF NOT experiment_session_is_foundation(target) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM sessions s JOIN experiment_run_sessions p ON p.session_id=s.id JOIN experiment_runs r ON r.id=p.run_id JOIN experiment_material_versions v ON v.id=r.material_version_id
 LEFT JOIN experiment_run_catalog x ON x.run_id=r.id
 WHERE s.id=target AND s.research_kit_definition_id=v.kit_id AND s.lesson_video_url=v.video_ref AND s.group_activity_seconds IS NOT DISTINCT FROM v.integration_seconds AND (v.integration_seconds IS NOT NULL OR (s.protocol_key='SBKB_INTEGRATION_V1' AND x.integration_deadline_mode='manual_only'))) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_membership_mismatch';END IF;
 IF TG_TABLE_NAME IN ('sessions','experiment_run_sessions')
 AND EXISTS(SELECT 1 FROM sessions s WHERE s.id=target AND s.group_activity_seconds IS NULL)
 AND current_setting('stage1.integration_duration_contract',true) IS DISTINCT FROM '1' THEN
  RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='experiment_duration_writer_required';
 END IF;
 SELECT array_agg(stage_type ORDER BY order_index) INTO actual FROM session_stages WHERE session_id=target;
 IF actual IS DISTINCT FROM ARRAY['LESSON','PRIOR_MAP','KB_MAP','INTEGRATION_MAP']::text[] OR
 EXISTS(SELECT 1 FROM session_stages WHERE session_id=target AND order_index NOT BETWEEN 0 AND 3) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_stages_mismatch';END IF;
 SELECT array_agg(x::text ORDER BY x::text) INTO expected FROM (SELECT seed.kit_concept_item_id x FROM experiment_run_sessions p JOIN experiment_runs r ON r.id=p.run_id JOIN experiment_material_seeds seed ON seed.version_id=r.material_version_id WHERE p.session_id=target) t;
 SELECT array_agg(kit_concept_item_id::text ORDER BY kit_concept_item_id::text) INTO actual FROM session_seed_concepts WHERE session_id=target;
 IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_seeds_mismatch';END IF;
 RETURN NULL;
END $$;

-- Prevent a stale writer from replacing a usable code or device assignment.
CREATE FUNCTION experiment_require_untimed_access_writer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF current_setting('stage1.integration_duration_contract',true) IS DISTINCT FROM '1'
  AND EXISTS(SELECT 1 FROM sessions s WHERE s.id=NEW.session_id
    AND s.protocol_key='SBKB_INTEGRATION_V1' AND s.group_activity_seconds IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_duration_writer_required';
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER experiment_require_untimed_access_writer
 AFTER INSERT ON experiment_access_operations
 FOR EACH ROW EXECUTE FUNCTION experiment_require_untimed_access_writer();

-- Keep preset draft values even when a stale writer still sends the old field.
CREATE FUNCTION material_keep_legacy_duration() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.body->'integrationSeconds' IS DISTINCT FROM OLD.body->'integrationSeconds' THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='material_legacy_duration_immutable';
  END IF;
 ELSIF NEW.base_version_id IS NOT NULL AND NEW.body->'integrationSeconds' <> 'null'::jsonb THEN
  RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='material_next_duration_must_be_unset';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER material_keep_legacy_duration BEFORE INSERT OR UPDATE OF body
 ON material_catalog_versions FOR EACH ROW EXECUTE FUNCTION material_keep_legacy_duration();

ALTER TABLE r05_execution ADD COLUMN integration_seconds integer CHECK (integration_seconds > 0);
CREATE FUNCTION r05_keep_integration_duration() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='UPDATE' THEN
  IF OLD.integration_seconds IS NOT NULL AND current_setting('stage1.r05_duration_contract',true) IS DISTINCT FROM '1' THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='r05_duration_client_update_required';
  END IF;
  IF NEW.integration_seconds IS DISTINCT FROM OLD.integration_seconds THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='r05_duration_immutable';
  END IF;
 ELSIF NEW.integration_seconds IS NULL AND NOT EXISTS (
  SELECT 1 FROM r05_test_runs r JOIN material_catalog_versions v ON v.id=r.material_version_id
  JOIN experiment_material_versions f ON f.id=v.foundation_version_id
  WHERE r.id=NEW.test_run_id AND f.integration_seconds > 0
 ) THEN
  RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='r05_duration_required';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER r05_keep_integration_duration BEFORE INSERT OR UPDATE
 ON r05_execution FOR EACH ROW EXECUTE FUNCTION r05_keep_integration_duration();
`);
export const down = () => {
  throw new Error("Preserve materials and R05 executions; stop new writes and roll forward");
};
