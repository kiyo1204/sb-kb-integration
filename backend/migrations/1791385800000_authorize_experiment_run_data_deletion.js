// Extends the existing passkey-confirmed deletion transaction to its scoped dependents.
export const up = (pgm) => pgm.sql(`

ALTER TABLE run_deletion.control ADD COLUMN used_runs_enabled boolean NOT NULL DEFAULT true;

CREATE FUNCTION public.experiment_run_used_deletion_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $f$
 SELECT enabled AND used_runs_enabled FROM run_deletion.control WHERE singleton
$f$;
-- This boolean exposes availability only. All deletion authorization remains in confirm.

CREATE TABLE run_deletion.purge_scope (
  tx bigint PRIMARY KEY, run_id uuid NOT NULL, sessions uuid[] NOT NULL,
  stages uuid[] NOT NULL, maps uuid[] NOT NULL
);
ALTER TABLE run_deletion.purge_scope OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON run_deletion.purge_scope FROM PUBLIC;

CREATE FUNCTION run_deletion.in_purge_scope(kind text, target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $f$
 SELECT current_user='sbkb_run_deletion_owner' AND EXISTS (
   SELECT 1 FROM run_deletion.purge_scope s
   JOIN run_deletion.receipts r ON r.run_id=s.run_id AND r.deletion_tx=s.tx
   WHERE s.tx=txid_current() AND CASE kind
     WHEN 'run' THEN target=s.run_id
     WHEN 'session' THEN target=ANY(s.sessions)
     WHEN 'stage' THEN target=ANY(s.stages)
     WHEN 'map' THEN target=ANY(s.maps)
     ELSE false END)
$f$;
ALTER FUNCTION run_deletion.in_purge_scope(text,uuid) OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.in_purge_scope(text,uuid) FROM PUBLIC;

CREATE FUNCTION run_deletion.dependent_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $f$
BEGIN
 IF TG_OP='DELETE' AND current_user='sbkb_run_deletion_owner' THEN
   IF run_deletion.in_purge_scope(TG_ARGV[0],(to_jsonb(OLD)->>TG_ARGV[1])::uuid) THEN RETURN OLD; END IF;
 END IF;
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_record_immutable';
END
$f$;
ALTER FUNCTION run_deletion.dependent_guard() OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.dependent_guard() FROM PUBLIC;

CREATE FUNCTION run_deletion.dependent_scope(target uuid) RETURNS run_deletion.purge_scope
LANGUAGE sql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $f$
 WITH ss AS (SELECT session_id FROM public.experiment_run_sessions WHERE run_id=target),
      st AS (SELECT id FROM public.session_stages WHERE session_id IN (SELECT session_id FROM ss))
 SELECT ROW(txid_current(),target,ARRAY(SELECT session_id FROM ss ORDER BY session_id),
   ARRAY(SELECT id FROM st ORDER BY id),
   ARRAY(SELECT id FROM public.maps WHERE session_stage_id IN (SELECT id FROM st) ORDER BY id))::run_deletion.purge_scope
$f$;
ALTER FUNCTION run_deletion.dependent_scope(uuid) OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.dependent_scope(uuid) FROM PUBLIC;

CREATE FUNCTION run_deletion.protect_external_links(s run_deletion.purge_scope) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $f$
DECLARE concepts uuid[]; links uuid[]; refs uuid[];
BEGIN
 SELECT ARRAY(SELECT id FROM public.concepts WHERE map_id=ANY(s.maps)) INTO concepts;
 SELECT ARRAY(SELECT id FROM public.links WHERE map_id=ANY(s.maps)) INTO links;
 refs := s.sessions || s.stages || s.maps || concepts || links || ARRAY(
   SELECT id FROM public.map_operation_logs WHERE map_id=ANY(s.maps)
   UNION SELECT event_id FROM public.research_events WHERE session_id=ANY(s.sessions));
 IF EXISTS (SELECT 1 FROM public.maps WHERE based_on_map_id=ANY(s.maps) AND NOT id=ANY(s.maps))
 OR EXISTS (SELECT 1 FROM public.links l WHERE NOT l.map_id=ANY(s.maps) AND
       (l.source_concept_id=ANY(concepts) OR l.target_concept_id=ANY(concepts)))
 OR EXISTS (SELECT 1 FROM public.concept_provenance WHERE source_concept_id=ANY(concepts) AND NOT target_concept_id=ANY(concepts))
 OR EXISTS (SELECT 1 FROM public.link_provenance WHERE source_link_id=ANY(links) AND NOT target_link_id=ANY(links))
 OR EXISTS (SELECT 1 FROM public.kit_concept_items WHERE source_concept_id=ANY(concepts))
 OR EXISTS (SELECT 1 FROM public.kit_link_items WHERE source_link_id=ANY(links))
 OR EXISTS (SELECT 1 FROM public.kit_definitions WHERE goal_map_id=ANY(s.maps))
 OR EXISTS (SELECT 1 FROM public.research_events e WHERE
       (e.target_id=ANY(refs) OR e.map_id=ANY(s.maps) OR e.stage_id=ANY(s.stages))
       AND NOT e.session_id=ANY(s.sessions))
 OR EXISTS (SELECT 1 FROM public.research_proposition_evaluations e WHERE e.link_id=ANY(links) AND NOT e.session_id=ANY(s.sessions))
 OR EXISTS (SELECT 1 FROM public.research_reflection_notes e WHERE e.link_id=ANY(links) AND NOT e.session_id=ANY(s.sessions))
 OR EXISTS (SELECT 1 FROM public.operation_receipts o WHERE
       o.principal_scope LIKE 'LEARNER:%'
       AND NOT split_part(o.principal_scope,':',2)=ANY(s.sessions::text[])
       AND EXISTS (SELECT 1 FROM unnest(refs) id WHERE strpos(lower(o.result::text),id::text)>0))
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='run_delete_records_protected'; END IF;
END
$f$;
ALTER FUNCTION run_deletion.protect_external_links(run_deletion.purge_scope) OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.protect_external_links(run_deletion.purge_scope) FROM PUBLIC;


GRANT SELECT, DELETE ON public.assessment_answers,
  public.assessment_questions,
  public.client_delivery_reports,
  public.client_event_receipts,
  public.concept_provenance,
  public.concepts,
  public.experiment_access_audit,
  public.experiment_access_operations,
  public.experiment_client_candidates,
  public.experiment_end_receipts,
  public.experiment_participant_access,
  public.experiment_rehearsal_kb_skips,
  public.experiment_retired_credentials,
  public.experiment_run_sessions,
  public.experiment_run_visibility,
  public.experiment_session_withdrawal_audit,
  public.experiment_session_withdrawals,
  public.experiment_start_receipts,
  public.explanation_responses,
  public.link_provenance,
  public.links,
  public.map_history_boundaries,
  public.map_operation_logs,
  public.maps,
  public.operation_receipts,
  public.research_event_counters,
  public.research_events,
  public.research_proposition_evaluations,
  public.research_reflection_notes,
  public.seeded_map_concepts,
  public.session_seed_concepts,
  public.session_stages,
  public.sessions,
  public.survey_answers,
  public.survey_questions,
  research_identity.membership,
  research_identity.participants TO sbkb_run_deletion_owner;
GRANT USAGE ON SCHEMA research_identity TO sbkb_run_deletion_owner;
GRANT SELECT ON public.map_initial_snapshots,public.kit_concept_items,public.kit_link_items TO sbkb_run_deletion_owner;
GRANT SELECT, INSERT, DELETE ON research_identity.deletion_authorizations TO sbkb_run_deletion_owner;
GRANT EXECUTE ON FUNCTION public.lock_map_initial_snapshots_for_deletion() TO sbkb_run_deletion_owner;
DROP TRIGGER experiment_membership_immutable ON public.experiment_run_sessions;
CREATE TRIGGER experiment_membership_immutable BEFORE UPDATE OR DELETE ON public.experiment_run_sessions
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('session','session_id');
DROP TRIGGER experiment_withdrawal_immutable ON public.experiment_session_withdrawals;
CREATE TRIGGER experiment_withdrawal_immutable BEFORE UPDATE OR DELETE ON public.experiment_session_withdrawals
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('session','session_id');
DROP TRIGGER experiment_access_no_delete ON public.experiment_participant_access;
CREATE TRIGGER experiment_access_no_delete BEFORE DELETE ON public.experiment_participant_access
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('session','session_id');
DROP TRIGGER experiment_access_immutable ON public.experiment_client_candidates;
CREATE TRIGGER experiment_access_immutable BEFORE UPDATE OR DELETE ON public.experiment_client_candidates
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('session','session_id');
DROP TRIGGER experiment_access_immutable ON public.experiment_retired_credentials;
CREATE TRIGGER experiment_access_immutable BEFORE UPDATE OR DELETE ON public.experiment_retired_credentials
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('session','session_id');
DROP TRIGGER experiment_access_immutable ON public.experiment_access_operations;
CREATE TRIGGER experiment_access_immutable BEFORE UPDATE OR DELETE ON public.experiment_access_operations
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('run','run_id');
DROP TRIGGER experiment_access_immutable ON public.experiment_access_audit;
CREATE TRIGGER experiment_access_immutable BEFORE UPDATE OR DELETE ON public.experiment_access_audit
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('run','run_id');
DROP TRIGGER experiment_withdrawal_audit_immutable ON public.experiment_session_withdrawal_audit;
CREATE TRIGGER experiment_withdrawal_audit_immutable BEFORE UPDATE OR DELETE ON public.experiment_session_withdrawal_audit
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('run','run_id');
DROP TRIGGER experiment_start_receipt_immutable ON public.experiment_start_receipts;
CREATE TRIGGER experiment_start_receipt_immutable BEFORE UPDATE OR DELETE ON public.experiment_start_receipts
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('run','run_id');
DROP TRIGGER experiment_end_receipt_immutable ON public.experiment_end_receipts;
CREATE TRIGGER experiment_end_receipt_immutable BEFORE UPDATE OR DELETE ON public.experiment_end_receipts
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('run','run_id');
DROP TRIGGER experiment_run_visibility_no_delete ON public.experiment_run_visibility;
CREATE TRIGGER experiment_run_visibility_no_delete BEFORE DELETE ON public.experiment_run_visibility
 FOR EACH ROW EXECUTE FUNCTION run_deletion.dependent_guard('run','run_id');
CREATE OR REPLACE FUNCTION experiment_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' AND current_user='sbkb_run_deletion_owner' THEN
   IF run_deletion.in_purge_scope('session',OLD.id) THEN RETURN OLD; END IF;
 END IF;

 IF TG_OP='DELETE' AND OLD.protocol_key='SBKB_INTEGRATION_V1' THEN RAISE EXCEPTION 'experiment_storage_only';END IF;
 IF TG_OP='UPDATE' AND (OLD.protocol_key='SBKB_INTEGRATION_V1' OR NEW.protocol_key='SBKB_INTEGRATION_V1') THEN
  IF (to_jsonb(OLD)-ARRAY['status','started_at','completed_at']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['status','started_at','completed_at']) OR
   NOT EXISTS(SELECT 1 FROM experiment_run_sessions p JOIN experiment_runs r ON r.id=p.run_id WHERE p.session_id=OLD.id AND r.state='RUNNING') OR
   NOT ((OLD.status='NOT_STARTED' AND NEW.status='IN_PROGRESS' AND NEW.started_at IS NOT NULL AND NEW.completed_at IS NULL) OR
        (OLD.status='IN_PROGRESS' AND NEW.status='COMPLETED' AND NEW.started_at=OLD.started_at AND NEW.completed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM session_stages WHERE session_id=OLD.id AND status<>'COMPLETED'))) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_session_transition_invalid';END IF;
 END IF;IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;END $$;
CREATE OR REPLACE FUNCTION experiment_stage_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' AND current_user='sbkb_run_deletion_owner' THEN
   IF run_deletion.in_purge_scope('session',OLD.session_id) THEN RETURN OLD; END IF;
 END IF;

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
CREATE OR REPLACE FUNCTION experiment_session_seed_guard() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE target uuid;BEGIN
 IF TG_OP='DELETE' AND current_user='sbkb_run_deletion_owner' THEN
   IF run_deletion.in_purge_scope('session',OLD.session_id) THEN RETURN OLD; END IF;
 END IF;

 target=CASE WHEN TG_OP='DELETE' THEN OLD.session_id ELSE NEW.session_id END;
 IF (TG_OP<>'INSERT' AND experiment_session_is_foundation(OLD.session_id)) OR (experiment_session_is_foundation(target) AND (TG_OP<>'INSERT' OR NOT EXISTS(SELECT 1 FROM experiment_run_sessions WHERE session_id=target AND creation_tx=txid_current()))) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='experiment_storage_only'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION experiment_rehearsal_kb_skip_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' AND current_user='sbkb_run_deletion_owner' THEN
   IF run_deletion.in_purge_scope('stage',OLD.stage_id) THEN RETURN OLD; END IF;
 END IF;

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
CREATE OR REPLACE FUNCTION experiment_end_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE mid uuid;sid uuid; BEGIN
 IF TG_OP='DELETE' AND current_user='sbkb_run_deletion_owner' THEN
   IF run_deletion.in_purge_scope('map',(to_jsonb(OLD)->>CASE WHEN TG_TABLE_NAME='maps' THEN 'id' ELSE 'map_id' END)::uuid) THEN RETURN OLD; END IF;
 END IF;

 IF TG_TABLE_NAME='research_events' THEN
  IF NEW.actor_type='LEARNER' THEN PERFORM experiment_assert_running(NEW.session_id);END IF;
 ELSIF TG_TABLE_NAME='maps' THEN
  SELECT session_id INTO sid FROM session_stages WHERE id=coalesce(NEW.session_stage_id,OLD.session_stage_id);PERFORM experiment_assert_running(sid);
 ELSE
  mid=CASE WHEN TG_OP='DELETE' THEN OLD.map_id ELSE NEW.map_id END;
  SELECT st.session_id INTO sid FROM maps m JOIN session_stages st ON st.id=m.session_stage_id WHERE m.id=mid;PERFORM experiment_assert_running(sid);
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;END $$;

-- The private confirm routine keeps its restricted search path. Existing
-- public triggers resolve their original application objects explicitly.
ALTER FUNCTION public.experiment_protect_asset() SET search_path=pg_catalog,public,pg_temp;
ALTER FUNCTION public.experiment_lock_row_guard() SET search_path=pg_catalog,public,pg_temp;
ALTER FUNCTION public.protect_seeded_concept() SET search_path=pg_catalog,public,pg_temp;
ALTER FUNCTION public.experiment_check_session() SET search_path=pg_catalog,public,pg_temp;
ALTER FUNCTION public.experiment_stage_guard() SET search_path=pg_catalog,public,pg_temp;
ALTER FUNCTION public.experiment_end_write_guard() SET search_path=pg_catalog,public,pg_temp;

-- The deferred validator reads NEW.session_id; DELETE previously queued a
-- no-op that tried to read sessions at COMMIT under the receipt operator.
-- BEFORE DELETE guards still enforce the transaction's authorized scope.
DROP TRIGGER experiment_stage_complete ON public.session_stages;
CREATE CONSTRAINT TRIGGER experiment_stage_complete
 AFTER INSERT OR UPDATE ON public.session_stages DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION public.experiment_check_session();
DROP TRIGGER experiment_session_seed_complete ON public.session_seed_concepts;
CREATE CONSTRAINT TRIGGER experiment_session_seed_complete
 AFTER INSERT OR UPDATE ON public.session_seed_concepts DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION public.experiment_check_session();

CREATE FUNCTION run_deletion.dependent_facts(s run_deletion.purge_scope) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $f$
DECLARE facts jsonb := '{}'::jsonb; signatures jsonb := '{}'::jsonb;
DECLARE n bigint; stamp text;
BEGIN
 PERFORM run_deletion.protect_external_links(s);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.research_proposition_evaluations q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('research_proposition_evaluations',n);
 signatures := signatures || jsonb_build_object('research_proposition_evaluations',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.research_reflection_notes q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('research_reflection_notes',n);
 signatures := signatures || jsonb_build_object('research_reflection_notes',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.client_event_receipts q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('client_event_receipts',n);
 signatures := signatures || jsonb_build_object('client_event_receipts',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.client_delivery_reports q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('client_delivery_reports',n);
 signatures := signatures || jsonb_build_object('client_delivery_reports',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.survey_answers q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('survey_answers',n);
 signatures := signatures || jsonb_build_object('survey_answers',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.survey_questions q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('survey_questions',n);
 signatures := signatures || jsonb_build_object('survey_questions',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.assessment_answers q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('assessment_answers',n);
 signatures := signatures || jsonb_build_object('assessment_answers',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.assessment_questions q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('assessment_questions',n);
 signatures := signatures || jsonb_build_object('assessment_questions',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.research_events q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('research_events',n);
 signatures := signatures || jsonb_build_object('research_events',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.research_event_counters q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('research_event_counters',n);
 signatures := signatures || jsonb_build_object('research_event_counters',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_rehearsal_kb_skips q WHERE q.stage_id=ANY(s.stages)) contents;
 facts := facts || jsonb_build_object('experiment_rehearsal_kb_skips',n);
 signatures := signatures || jsonb_build_object('experiment_rehearsal_kb_skips',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.seeded_map_concepts q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('seeded_map_concepts',n);
 signatures := signatures || jsonb_build_object('seeded_map_concepts',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.session_seed_concepts q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('session_seed_concepts',n);
 signatures := signatures || jsonb_build_object('session_seed_concepts',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.map_history_boundaries q WHERE q.map_id=ANY(s.maps)) contents;
 facts := facts || jsonb_build_object('map_history_boundaries',n);
 signatures := signatures || jsonb_build_object('map_history_boundaries',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.map_operation_logs q WHERE q.map_id=ANY(s.maps)) contents;
 facts := facts || jsonb_build_object('map_operation_logs',n);
 signatures := signatures || jsonb_build_object('map_operation_logs',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.concept_provenance q WHERE q.target_concept_id IN(SELECT id FROM public.concepts WHERE map_id=ANY(s.maps))) contents;
 facts := facts || jsonb_build_object('concept_provenance',n);
 signatures := signatures || jsonb_build_object('concept_provenance',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.link_provenance q WHERE q.target_link_id IN(SELECT id FROM public.links WHERE map_id=ANY(s.maps))) contents;
 facts := facts || jsonb_build_object('link_provenance',n);
 signatures := signatures || jsonb_build_object('link_provenance',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.maps q WHERE q.id=ANY(s.maps)) contents;
 facts := facts || jsonb_build_object('maps',n);
 signatures := signatures || jsonb_build_object('maps',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.explanation_responses q WHERE q.session_stage_id=ANY(s.stages)) contents;
 facts := facts || jsonb_build_object('explanation_responses',n);
 signatures := signatures || jsonb_build_object('explanation_responses',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.session_stages q WHERE q.id=ANY(s.stages)) contents;
 facts := facts || jsonb_build_object('session_stages',n);
 signatures := signatures || jsonb_build_object('session_stages',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.operation_receipts q WHERE (split_part(q.principal_scope,':',1)='LEARNER'
  AND split_part(q.principal_scope,':',2)=ANY(s.sessions::text[]))) contents;
 facts := facts || jsonb_build_object('operation_receipts',n);
 signatures := signatures || jsonb_build_object('operation_receipts',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_access_operations q WHERE q.run_id=s.run_id AND q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('experiment_access_operations',n);
 signatures := signatures || jsonb_build_object('experiment_access_operations',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_access_audit q WHERE q.run_id=s.run_id AND (q.session_id IS NULL OR q.session_id=ANY(s.sessions))) contents;
 facts := facts || jsonb_build_object('experiment_access_audit',n);
 signatures := signatures || jsonb_build_object('experiment_access_audit',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_session_withdrawal_audit q WHERE q.run_id=s.run_id AND (q.session_id IS NULL OR q.session_id=ANY(s.sessions))) contents;
 facts := facts || jsonb_build_object('experiment_session_withdrawal_audit',n);
 signatures := signatures || jsonb_build_object('experiment_session_withdrawal_audit',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_retired_credentials q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('experiment_retired_credentials',n);
 signatures := signatures || jsonb_build_object('experiment_retired_credentials',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_session_withdrawals q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('experiment_session_withdrawals',n);
 signatures := signatures || jsonb_build_object('experiment_session_withdrawals',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_run_sessions q WHERE q.run_id=s.run_id AND q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('experiment_run_sessions',n);
 signatures := signatures || jsonb_build_object('experiment_run_sessions',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.sessions q WHERE q.id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('sessions',n);
 signatures := signatures || jsonb_build_object('sessions',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_start_receipts q WHERE q.run_id=s.run_id) contents;
 facts := facts || jsonb_build_object('experiment_start_receipts',n);
 signatures := signatures || jsonb_build_object('experiment_start_receipts',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_end_receipts q WHERE q.run_id=s.run_id) contents;
 facts := facts || jsonb_build_object('experiment_end_receipts',n);
 signatures := signatures || jsonb_build_object('experiment_end_receipts',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_run_visibility q WHERE q.run_id=s.run_id) contents;
 facts := facts || jsonb_build_object('experiment_run_visibility',n);
 signatures := signatures || jsonb_build_object('experiment_run_visibility',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_client_candidates q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('experiment_client_candidates',n);
 signatures := signatures || jsonb_build_object('experiment_client_candidates',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.experiment_participant_access q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('experiment_participant_access',n);
 signatures := signatures || jsonb_build_object('experiment_participant_access',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM research_identity.membership q WHERE q.session_id=ANY(s.sessions)) contents;
 facts := facts || jsonb_build_object('membership',n);
 signatures := signatures || jsonb_build_object('membership',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM research_identity.participants q WHERE q.id IN (SELECT m.participant_id FROM research_identity.membership m WHERE m.session_id=ANY(s.sessions))
    AND NOT EXISTS (SELECT 1 FROM research_identity.membership m WHERE m.participant_id=q.id AND NOT m.session_id=ANY(s.sessions))) contents;
 facts := facts || jsonb_build_object('participants',n);
 signatures := signatures || jsonb_build_object('participants',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.concepts q WHERE q.map_id=ANY(s.maps)) contents;
 facts := facts || jsonb_build_object('concepts',n);
 signatures := signatures || jsonb_build_object('concepts',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.links q WHERE q.map_id=ANY(s.maps)) contents;
 facts := facts || jsonb_build_object('links',n);
 signatures := signatures || jsonb_build_object('links',stamp);
 SELECT count(*),encode(sha256(convert_to(COALESCE(string_agg(d,',' ORDER BY d),''),'UTF8')),'hex')
  INTO n,stamp FROM (SELECT encode(sha256(convert_to(to_jsonb(q)::text,'UTF8')),'hex') d FROM public.map_initial_snapshots q WHERE q.map_id=ANY(s.maps)) contents;
 facts := facts || jsonb_build_object('map_initial_snapshots',n);
 signatures := signatures || jsonb_build_object('map_initial_snapshots',stamp);
 RETURN jsonb_build_object('counts',facts,'scopeSignature',encode(sha256(convert_to(signatures::text,'UTF8')),'hex'));
END
$f$;
ALTER FUNCTION run_deletion.dependent_facts(run_deletion.purge_scope) OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.dependent_facts(run_deletion.purge_scope) FROM PUBLIC;
CREATE FUNCTION run_deletion.lock_dependents() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $f$
BEGIN
 -- The generic research export/deletion path uses the same advisory lock.
 PERFORM set_config('lock_timeout','2s',true);
 IF NOT pg_try_advisory_xact_lock(111011) THEN
  RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='run_delete_stale';
 END IF;
 LOCK TABLE public.assessment_answers,
  public.assessment_questions,
  public.client_delivery_reports,
  public.client_event_receipts,
  public.concept_provenance,
  public.concepts,
  public.experiment_access_audit,
  public.experiment_access_operations,
  public.experiment_client_candidates,
  public.experiment_end_receipts,
  public.experiment_participant_access,
  public.experiment_rehearsal_kb_skips,
  public.experiment_retired_credentials,
  public.experiment_run_sessions,
  public.experiment_run_visibility,
  public.experiment_session_withdrawal_audit,
  public.experiment_session_withdrawals,
  public.experiment_start_receipts,
  public.explanation_responses,
  public.link_provenance,
  public.links,
  public.map_history_boundaries,
  public.map_operation_logs,
  public.maps,
  public.operation_receipts,
  public.research_event_counters,
  public.research_events,
  public.research_proposition_evaluations,
  public.research_reflection_notes,
  public.seeded_map_concepts,
  public.session_seed_concepts,
  public.session_stages,
  public.sessions,
  public.survey_answers,
  public.survey_questions,
  research_identity.membership,
  research_identity.participants IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 PERFORM public.lock_map_initial_snapshots_for_deletion();
END
$f$;
ALTER FUNCTION run_deletion.lock_dependents() OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.lock_dependents() FROM PUBLIC;
CREATE FUNCTION run_deletion.purge_dependents(s run_deletion.purge_scope) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $f$
DECLARE participants uuid[];
BEGIN
 IF current_user<>'sbkb_run_deletion_owner' OR NOT EXISTS (
   SELECT 1 FROM run_deletion.receipts r WHERE r.run_id=s.run_id AND r.deletion_tx=txid_current()
 ) OR s IS DISTINCT FROM run_deletion.dependent_scope(s.run_id) THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='run_delete_records_protected';
 END IF;
 -- A new cascading FK must be explicitly reviewed before deleting through it.
 IF EXISTS (
   SELECT 1 FROM pg_constraint fk WHERE fk.contype='f'
   AND fk.confrelid IN (
     'public.sessions'::regclass,'public.session_stages'::regclass,'public.maps'::regclass,
     'public.concepts'::regclass,'public.links'::regclass,'public.research_events'::regclass,
     'public.map_operation_logs'::regclass,'public.experiment_run_sessions'::regclass,
     'public.experiment_participant_access'::regclass,'public.experiment_client_candidates'::regclass,
     'research_identity.participants'::regclass)
   AND fk.confdeltype NOT IN ('a','r')
   AND NOT (fk.conrelid,fk.confrelid,fk.conname) IN (
     ('public.maps'::regclass,'public.maps'::regclass,'maps_based_on_map_id_fkey'),
     ('public.concepts'::regclass,'public.maps'::regclass,'concepts_map_id_fkey'),
     ('public.links'::regclass,'public.maps'::regclass,'links_map_id_fkey'),
     ('public.links'::regclass,'public.concepts'::regclass,'links_source_concept_id_fkey'),
     ('public.links'::regclass,'public.concepts'::regclass,'links_target_concept_id_fkey'),
     ('public.concept_provenance'::regclass,'public.concepts'::regclass,'concept_provenance_target_concept_id_fkey'),
     ('public.link_provenance'::regclass,'public.links'::regclass,'link_provenance_target_link_id_fkey'),
     ('public.map_initial_snapshots'::regclass,'public.maps'::regclass,'map_initial_snapshots_map_id_fkey'),
     ('public.experiment_asset_locks'::regclass,'public.maps'::regclass,'experiment_asset_locks_map_id_fkey')
   )
 ) THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='run_delete_records_protected'; END IF;
 PERFORM run_deletion.protect_external_links(s);
 INSERT INTO run_deletion.purge_scope VALUES(s.tx,s.run_id,s.sessions,s.stages,s.maps);
 INSERT INTO research_identity.deletion_authorizations
 SELECT txid_current(),id FROM unnest(s.maps) id;
 SELECT ARRAY(SELECT participant_id FROM research_identity.membership WHERE session_id=ANY(s.sessions)) INTO participants;
 DELETE FROM public.research_proposition_evaluations q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.research_reflection_notes q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.client_event_receipts q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.client_delivery_reports q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.survey_answers q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.survey_questions q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.assessment_answers q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.assessment_questions q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.research_events q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.research_event_counters q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.experiment_rehearsal_kb_skips q WHERE q.stage_id=ANY(s.stages);
 DELETE FROM public.seeded_map_concepts q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.session_seed_concepts q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.map_history_boundaries q WHERE q.map_id=ANY(s.maps);
 DELETE FROM public.map_operation_logs q WHERE q.map_id=ANY(s.maps);
 DELETE FROM public.concept_provenance q WHERE q.target_concept_id IN(SELECT id FROM public.concepts WHERE map_id=ANY(s.maps));
 DELETE FROM public.link_provenance q WHERE q.target_link_id IN(SELECT id FROM public.links WHERE map_id=ANY(s.maps));
 DELETE FROM public.maps q WHERE q.id=ANY(s.maps);
 DELETE FROM public.explanation_responses q WHERE q.session_stage_id=ANY(s.stages);
 DELETE FROM public.session_stages q WHERE q.id=ANY(s.stages);
 DELETE FROM public.operation_receipts q WHERE (split_part(q.principal_scope,':',1)='LEARNER'
  AND split_part(q.principal_scope,':',2)=ANY(s.sessions::text[]));
 DELETE FROM public.experiment_access_operations q WHERE q.run_id=s.run_id AND q.session_id=ANY(s.sessions);
 DELETE FROM public.experiment_access_audit q WHERE q.run_id=s.run_id AND (q.session_id IS NULL OR q.session_id=ANY(s.sessions));
 DELETE FROM public.experiment_session_withdrawal_audit q WHERE q.run_id=s.run_id AND (q.session_id IS NULL OR q.session_id=ANY(s.sessions));
 DELETE FROM public.experiment_retired_credentials q WHERE q.session_id=ANY(s.sessions);
 DELETE FROM public.experiment_session_withdrawals q WHERE q.session_id=ANY(s.sessions);

 -- Both sides of the active-client reference are deleted in a single statement.
 WITH clients AS (DELETE FROM public.experiment_client_candidates WHERE session_id=ANY(s.sessions))
 DELETE FROM public.experiment_participant_access WHERE session_id=ANY(s.sessions);
 DELETE FROM research_identity.membership WHERE session_id=ANY(s.sessions);
 DELETE FROM public.experiment_run_sessions q WHERE q.run_id=s.run_id AND q.session_id=ANY(s.sessions);
 DELETE FROM public.sessions q WHERE q.id=ANY(s.sessions);
 DELETE FROM public.experiment_start_receipts q WHERE q.run_id=s.run_id;
 DELETE FROM public.experiment_end_receipts q WHERE q.run_id=s.run_id;
 DELETE FROM public.experiment_run_visibility q WHERE q.run_id=s.run_id;
 DELETE FROM research_identity.participants q WHERE q.id=ANY(participants)
   AND NOT EXISTS(SELECT 1 FROM research_identity.membership WHERE participant_id=q.id);
 DELETE FROM research_identity.deletion_authorizations WHERE transaction_id=txid_current();
 DELETE FROM run_deletion.purge_scope WHERE tx=txid_current();
END
$f$;
ALTER FUNCTION run_deletion.purge_dependents(run_deletion.purge_scope) OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.purge_dependents(run_deletion.purge_scope) FROM PUBLIC;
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
        OR EXISTS (SELECT 1 FROM public.experiment_run_visibility h WHERE h.run_id = r.id)
        OR EXISTS (SELECT 1 FROM public.experiment_run_audit a WHERE a.target_id = r.id
          AND a.outcome = 'SUCCESS' AND a.action = 'DELETE')
        THEN 'run_delete_records_protected'
      END
  )
  FROM public.experiment_runs r
  JOIN public.experiment_run_catalog x ON x.run_id = r.id
  LEFT JOIN public.material_catalog_versions m ON m.id = x.catalog_version_id
  LEFT JOIN public.experiment_material_versions v ON v.id = r.material_version_id
  LEFT JOIN public.kit_definitions k ON k.id = v.kit_id
  LEFT JOIN public.maps g ON g.id = k.goal_map_id
  WHERE r.id = target;
$body$;
ALTER FUNCTION run_deletion.used_candidate(uuid) OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.used_candidate(uuid) FROM PUBLIC;
ALTER FUNCTION run_deletion.candidate(uuid) RENAME TO unused_candidate;
CREATE FUNCTION run_deletion.candidate(target uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE STRICT SET search_path=pg_catalog,pg_temp AS $f$
DECLARE facts jsonb;
BEGIN
 IF NOT public.experiment_run_used_deletion_enabled() THEN RETURN run_deletion.unused_candidate(target); END IF;
 facts := run_deletion.used_candidate(target);
 IF facts IS NULL OR facts->>'blocker' IS NOT NULL THEN RETURN facts; END IF;
 RETURN facts || run_deletion.dependent_facts(run_deletion.dependent_scope(target));
END
$f$;
ALTER FUNCTION run_deletion.candidate(uuid) OWNER TO sbkb_run_deletion_owner;
REVOKE ALL ON FUNCTION run_deletion.candidate(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION run_deletion.require_candidate(target uuid, fingerprint text, entered_name text, expires timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE facts jsonb;
BEGIN
  facts := run_deletion.candidate(target);
  IF facts IS NULL THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'not_found'; END IF;
  IF facts->>'blocker' IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = facts->>'blocker';
  END IF;
  IF expires IS NULL OR expires <= clock_timestamp()
    OR fingerprint IS DISTINCT FROM encode(sha256(convert_to(facts::text, 'UTF8')), 'hex')
    OR convert_to(entered_name, 'UTF8') IS DISTINCT FROM convert_to(facts->>'name', 'UTF8') THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_stale';
  END IF;
END
$body$;
CREATE OR REPLACE FUNCTION run_deletion.preview(expected uuid, target uuid, credential text, tab text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE qualification run_deletion.grants%ROWTYPE;
DECLARE facts jsonb;
BEGIN
  PERFORM run_deletion.lock_target(target);
  qualification := run_deletion.authorized(expected, target, credential, tab, 'DELETE');
  IF EXISTS (SELECT 1 FROM run_deletion.attempts WHERE run_id = target
      AND (state = 'CONFIRMED' OR (state = 'PENDING' AND grant_id <> qualification.id))) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_pending';
  END IF;
  facts := run_deletion.candidate(target);
  IF facts IS NULL THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'not_found'; END IF;
  IF facts->>'blocker' IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = facts->>'blocker';
  END IF;
  RETURN jsonb_build_object(
    'target', (facts - 'blocker' - 'scopeSignature') ||
      CASE WHEN facts ? 'counts' THEN '{}'::jsonb ELSE jsonb_build_object('counts','{}'::jsonb) END, 'issuanceId', qualification.approval_id,
    'fingerprint', encode(sha256(convert_to(facts::text, 'UTF8')), 'hex'),
    'expiresAt', least(qualification.expires_at, clock_timestamp() + interval '5 minutes')
  );
END
$body$;
CREATE OR REPLACE FUNCTION run_deletion.confirm(expected uuid, target uuid, receipt_ref uuid, operation uuid,
  credential text, tab text, issuance uuid, proof_fingerprint text, entered_name text,
  deletion_reason text, expires timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE qualification run_deletion.grants%ROWTYPE;
DECLARE attempt run_deletion.attempts%ROWTYPE;
DECLARE receipt run_deletion.receipts%ROWTYPE;
DECLARE creation_key uuid;
DECLARE affected integer;
DECLARE scope run_deletion.purge_scope;
DECLARE used boolean;
BEGIN
  creation_key := run_deletion.lock_target(target);
  qualification := run_deletion.authorized(expected, target, credential, tab, 'DELETE');
  IF issuance IS DISTINCT FROM qualification.approval_id OR expires > qualification.expires_at THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_stale';
  END IF;
  SELECT * INTO attempt FROM run_deletion.attempts a WHERE a.id = receipt_ref AND a.operation_id = operation
    AND a.run_id = target AND a.generation = expected AND a.state = 'PENDING' AND a.grant_id = qualification.id
    AND a.reason = deletion_reason AND a.fingerprint = proof_fingerprint;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_pending'; END IF;
  used := public.experiment_run_used_deletion_enabled();
  IF used THEN
    PERFORM run_deletion.lock_dependents();
    scope := run_deletion.dependent_scope(target);
  END IF;
  PERFORM run_deletion.require_candidate(target, proof_fingerprint, entered_name, expires);

  -- Do not allow a future referencing FK to silently delete or detach rows.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f'
    AND confrelid IN ('public.experiment_runs'::regclass, 'public.experiment_run_catalog'::regclass)
    AND confdeltype NOT IN ('a', 'r')) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_records_protected';
  END IF;
  INSERT INTO run_deletion.receipts(attempt_id, run_id, create_key, audit_id)
    VALUES(attempt.id, target, creation_key, gen_random_uuid()) RETURNING * INTO receipt;

  IF used THEN PERFORM run_deletion.purge_dependents(scope); END IF;

  DELETE FROM public.experiment_run_catalog WHERE run_id = target;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_unavailable'; END IF;
  DELETE FROM public.experiment_runs WHERE id = target;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'run_delete_unavailable'; END IF;

  INSERT INTO public.experiment_run_audit(id, action, target_id, http_status, outcome, reason_code)
    VALUES(receipt.audit_id, 'DELETE', target, 200, 'SUCCESS', 'run_delete_' || attempt.reason);
  UPDATE run_deletion.attempts SET state = 'CONFIRMED' WHERE id = attempt.id;
  RETURN jsonb_build_object('state', 'CONFIRMED', 'id', target, 'receiptId', receipt.attempt_id,
    'operationId', operation, 'generation', expected, 'deletedAt', receipt.deleted_at)
    || CASE WHEN used THEN jsonb_build_object('purgedSessions',scope.sessions) ELSE '{}'::jsonb END;
END
$body$;
`);
export const down = () => {
  throw new Error("Preserve deletion receipts. Disable used-run deletion and roll forward.");
};
