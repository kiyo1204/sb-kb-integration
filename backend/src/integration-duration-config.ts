import type { PoolClient } from "pg";

export const independentIntegrationDurationWritesEnabled = () =>
  process.env.STAGE1_NULL_INTEGRATION_SECONDS_WRITES === "1";

// Signal support for NULL material writes inside a transaction, regardless
// of whether new publications are temporarily paused. This is not authorization.
export async function markIntegrationDurationWriter(client: Pick<PoolClient, "query">) {
  await client.query("SET LOCAL stage1.integration_duration_contract = '1'");
}
