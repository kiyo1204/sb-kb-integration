export const up = (pgm) => pgm.sql(`
ALTER TABLE experiment_run_catalog
  ADD COLUMN kb_link_feedback_mode text NOT NULL DEFAULT 'summary_only',
  ADD CONSTRAINT experiment_run_catalog_kb_link_feedback_mode_check
    CHECK (kb_link_feedback_mode IN ('summary_only', 'link_colors_v1'));
`);

export const down = (pgm) => pgm.sql(`
LOCK TABLE experiment_run_catalog IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM experiment_run_catalog WHERE kb_link_feedback_mode = 'link_colors_v1') THEN
    RAISE EXCEPTION 'Preserve the feedback settings of existing runs';
  END IF;
END $$;
ALTER TABLE experiment_run_catalog DROP COLUMN kb_link_feedback_mode;
`);
