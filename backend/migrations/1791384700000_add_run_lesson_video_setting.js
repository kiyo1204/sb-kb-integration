// Existing runs keep the default video stage. New run configuration is immutable.
export const up = (pgm) => pgm.sql(`
ALTER TABLE experiment_run_catalog ADD COLUMN lesson_video_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE experiment_material_versions DROP CONSTRAINT experiment_material_versions_video_ref_check;
ALTER TABLE experiment_material_versions ADD CONSTRAINT experiment_material_versions_video_ref_check
 CHECK(video_ref = '' OR (length(video_ref) BETWEEN 1 AND 2048 AND
   (video_ref ~ '^https?://' OR (video_ref LIKE '/%' AND video_ref NOT LIKE '//%'))));

CREATE FUNCTION experiment_check_missing_video() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM experiment_material_versions v WHERE v.id=NEW.material_version_id AND v.video_ref='')
 AND NOT EXISTS (SELECT 1 FROM experiment_run_catalog x WHERE x.run_id=NEW.id AND NOT x.lesson_video_enabled)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_lesson_video_required';
 END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER experiment_check_missing_video
 AFTER INSERT ON experiment_runs DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION experiment_check_missing_video();

CREATE OR REPLACE FUNCTION experiment_check_session() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;expected text[];actual text[];video_enabled boolean;BEGIN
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
 SELECT COALESCE(x.lesson_video_enabled,true) INTO video_enabled
 FROM experiment_run_sessions p LEFT JOIN experiment_run_catalog x ON x.run_id=p.run_id
 WHERE p.session_id=target;
 expected := CASE WHEN video_enabled THEN ARRAY['LESSON','PRIOR_MAP','KB_MAP','INTEGRATION_MAP']
                  ELSE ARRAY['PRIOR_MAP','KB_MAP','INTEGRATION_MAP'] END;
 SELECT array_agg(stage_type ORDER BY order_index) INTO actual FROM session_stages WHERE session_id=target;
 IF actual IS DISTINCT FROM expected OR
 EXISTS(SELECT 1 FROM session_stages WHERE session_id=target AND order_index NOT BETWEEN 0 AND cardinality(expected)-1) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_stages_mismatch';END IF;
 SELECT array_agg(x::text ORDER BY x::text) INTO expected FROM (SELECT seed.kit_concept_item_id x FROM experiment_run_sessions p JOIN experiment_runs r ON r.id=p.run_id JOIN experiment_material_seeds seed ON seed.version_id=r.material_version_id WHERE p.session_id=target) t;
 SELECT array_agg(kit_concept_item_id::text ORDER BY kit_concept_item_id::text) INTO actual FROM session_seed_concepts WHERE session_id=target;
 IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_seeds_mismatch';END IF;
 RETURN NULL;
END $$;

`);
export const down = () => {
  throw new Error("Preserve existing run settings and stage membership. Roll forward.");
};
