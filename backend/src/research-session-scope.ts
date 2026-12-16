/**
 * Unscoped reports keep the historical cohort. A researcher must select a run
 * or session before a rehearsal can enter the result. Legacy skips in normal
 * runs predate run_kind and must never enter a normal research cohort.
 * Pass only the fixed SQL references below, never a value from a request.
 */
export function researchSessionEligible(
  id: "source.session_id" | "s.id" | "sessions.id" | "p.session_id" | "$1::uuid",
  selected: boolean,
) {
  const rehearsal = selected
    ? ` OR EXISTS (
        SELECT 1 FROM experiment_run_sessions chosen
        JOIN experiment_run_catalog catalog ON catalog.run_id = chosen.run_id
        WHERE chosen.session_id = ${id} AND catalog.run_kind = 'rehearsal'
      )`
    : "";
  return `(NOT EXISTS (
    SELECT 1 FROM experiment_session_withdrawals withdrawn
    WHERE withdrawn.session_id = ${id}
  ) AND (NOT research_session_excluded(${id})${rehearsal}))`;
}
