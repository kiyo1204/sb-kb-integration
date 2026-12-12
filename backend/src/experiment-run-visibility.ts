import type { PoolClient } from "pg";

type DB = Pick<PoolClient, "query">;

// Call after locking the run in a separate statement, so a waiter sees the committed change.
export async function isExperimentRunHidden(c: DB, runId: string) {
  const result = await c.query(
    "SELECT 1 FROM experiment_run_visibility WHERE run_id=$1 AND hidden_at IS NOT NULL",
    [runId],
  );
  return result.rowCount !== 0;
}
