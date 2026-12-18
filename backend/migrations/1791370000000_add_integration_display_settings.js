export const up = (pgm) => pgm.sql(`
  ALTER TABLE experiment_run_catalog
    ADD COLUMN integration_kit_display_mode text,
    ADD COLUMN integration_node_color_mode text,
    ADD CONSTRAINT experiment_run_integration_kit_display_check
      CHECK (integration_kit_display_mode IN ('kb_and_kit', 'kit_only')),
    ADD CONSTRAINT experiment_run_integration_node_color_check
      CHECK (integration_node_color_mode IN ('by_origin', 'uniform')),
    ADD CONSTRAINT experiment_run_integration_display_pair_check
      CHECK ((integration_kit_display_mode IS NULL) = (integration_node_color_mode IS NULL));
`);

export const down = (pgm) => pgm.sql(`
  LOCK TABLE experiment_run_catalog IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM experiment_run_catalog WHERE integration_kit_display_mode IS NOT NULL) THEN
      RAISE EXCEPTION 'integration_display_settings_in_use';
    END IF;
  END $$;
  ALTER TABLE experiment_run_catalog
    DROP COLUMN integration_kit_display_mode,
    DROP COLUMN integration_node_color_mode;
`);
