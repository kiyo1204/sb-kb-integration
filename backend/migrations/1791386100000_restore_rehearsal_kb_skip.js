// Preserve the used-run purge branch and all live rehearsal eligibility checks.
export const up = (pgm) => pgm.sql(`
CREATE OR REPLACE FUNCTION public.experiment_rehearsal_kb_skip_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' AND current_user='sbkb_run_deletion_owner' THEN
   IF run_deletion.in_purge_scope('stage',OLD.stage_id) THEN RETURN OLD; END IF;
 END IF;

  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='rehearsal_skip_immutable';
  END IF;
  PERFORM 1 FROM public.session_stages kb
    JOIN public.sessions s ON s.id=kb.session_id
    JOIN public.experiment_run_sessions rs ON rs.session_id=s.id
    JOIN public.experiment_runs r ON r.id=rs.run_id
    JOIN public.experiment_run_catalog run ON run.run_id=r.id AND run.run_kind='rehearsal'
    JOIN public.maps draft ON draft.id=NEW.draft_map_id AND draft.session_stage_id=kb.id
      AND draft.type='KB' AND draft.status='DRAFT' AND draft.submitted_at IS NULL
    JOIN public.experiment_material_versions v ON v.id=r.material_version_id AND v.kit_id=s.research_kit_definition_id
    WHERE kb.id=NEW.stage_id AND kb.stage_type='KB_MAP' AND kb.status='IN_PROGRESS' AND kb.started_at IS NOT NULL
      AND s.protocol_key='SBKB_INTEGRATION_V1' AND s.status='IN_PROGRESS' AND r.state='RUNNING'
      AND kb.id=(SELECT id FROM public.session_stages WHERE session_id=s.id AND status<>'COMPLETED'
                 ORDER BY order_index LIMIT 1)
      AND EXISTS (
        SELECT 1 FROM public.session_stages sb JOIN public.maps m ON m.session_stage_id=sb.id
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
`);

export const down = () => {
  throw new Error("Preserve rehearsal skip records and roll forward.");
};
