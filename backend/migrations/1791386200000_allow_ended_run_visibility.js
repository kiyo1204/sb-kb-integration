export const up = (pgm) => pgm.sql(`
CREATE OR REPLACE FUNCTION public.experiment_guard_run_visibility_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE run public.experiment_runs%ROWTYPE;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='run_visibility_requires_read_committed';
  END IF;
  IF (TG_OP='INSERT' AND (NEW.revision<>1 OR NEW.hidden_at IS NULL))
     OR (TG_OP='UPDATE' AND (NEW.run_id<>OLD.run_id OR NEW.revision<>OLD.revision+1
                              OR (NEW.hidden_at IS NULL)=(OLD.hidden_at IS NULL))) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='run_visibility_conflict';
  END IF;
  SELECT * INTO run FROM public.experiment_runs WHERE id=NEW.run_id FOR UPDATE;
  IF NEW.hidden_at IS NOT NULL AND NOT (CASE
       WHEN run.state='ENDED' THEN true
       WHEN run.state='PREPARING' AND run.started_at IS NULL AND run.ended_at IS NULL
         THEN public.experiment_run_has_no_usage(NEW.run_id)
       ELSE false
     END) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='run_visibility_ineligible';
  END IF;
  RETURN NEW;
END;
$$;
`);

export const down = () => {
  throw new Error("Retain ended run visibility and its audit history; use a forward migration");
};
