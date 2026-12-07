export const up = (pgm) => pgm.sql(`
ALTER TABLE experiment_run_catalog
  DROP CONSTRAINT experiment_run_catalog_kb_link_feedback_mode_check,
  ALTER COLUMN kb_link_feedback_mode SET DEFAULT 'kit_feedback_v2',
  ADD CONSTRAINT experiment_run_catalog_kb_link_feedback_mode_check
    CHECK (kb_link_feedback_mode IN ('summary_only', 'link_colors_v1', 'kit_feedback_v2'));
`);

export const down = () => {
  throw new Error("Preserve recorded feedback settings; roll forward");
};
