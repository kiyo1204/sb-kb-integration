export const up = (pgm) => pgm.sql(`
  ALTER TABLE experiment_run_catalog
    ADD COLUMN integration_deadline_mode text NOT NULL DEFAULT 'timed'
    CHECK (integration_deadline_mode IN ('timed', 'manual_only'));

  CREATE FUNCTION integration_is_manual_only(session_id uuid) RETURNS boolean
    LANGUAGE sql STABLE AS $$
      SELECT EXISTS (
        SELECT 1 FROM sessions s
        JOIN experiment_run_sessions participant ON participant.session_id = s.id
        JOIN experiment_run_catalog run ON run.run_id = participant.run_id
        WHERE s.id = $1 AND s.protocol_key = 'SBKB_INTEGRATION_V1'
          AND run.integration_deadline_mode = 'manual_only'
      );
    $$;
`);

export const down = (pgm) => pgm.sql(`
  LOCK TABLE experiment_run_catalog IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM experiment_run_catalog WHERE integration_deadline_mode = 'manual_only') THEN
      RAISE EXCEPTION 'manual_only integration runs must retain their deadline mode';
    END IF;
  END $$;
  DROP FUNCTION integration_is_manual_only(uuid);
  ALTER TABLE experiment_run_catalog DROP COLUMN integration_deadline_mode;
`);
