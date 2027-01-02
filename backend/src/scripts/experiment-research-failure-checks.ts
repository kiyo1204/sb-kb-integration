// Route failure unit check. This pool never opens a database connection.
import assert from "node:assert/strict";
import express from "express";
import type { Pool, PoolClient } from "pg";
import { buildSessionRawExport } from "../research-export.js";
import { registerStage1AnalysisRoutes } from "../stage1-analysis.js";
import { registerExperimentResearchRoutes } from "../experiment-research.js";
export async function checkResearchConnectionFailure() {
  const app = express();
  app.use((_q, r, next) => {
    r.locals.principal = { role: "researcher" };
    next();
  });
  const marker = "TEST ONLY private connection failure";
  const fakePool = {
    connect: async () => {
      throw new Error(marker);
    },
  } as unknown as Pool;
  registerStage1AnalysisRoutes(app, fakePool);
  registerExperimentResearchRoutes(app, fakePool);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const original = console.error,
    logs: string[] = [];
  console.error = (...args: unknown[]) => {
    logs.push(args.join(" "));
  };
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    for (const [path, status, code] of [
      [
        `/api/research/stage1/sessions/${id}/maps/${id}/history?sequenceNumber=0`,
        500,
        "stage1_map_history_failed",
      ],
      [
        `/api/research/experiment-runs/${id}/research.csv`,
        503,
        "research_unavailable",
      ],
      [
        `/api/research/experiment-runs/${id}/research.xlsx`,
        503,
        "research_unavailable",
      ],
      [
        `/api/research/experiment-runs/${id}/research.json`,
        503,
        "research_unavailable",
      ],
    ] as const) {
      const response: Response = await fetch(`http://127.0.0.1:${address.port}` + path);
      assert.equal(response.status, status);
      assert.ok(
        response.headers.get("content-type")?.includes("application/json"),
      );
      assert.equal(response.headers.get("content-disposition"), null);
      const body = await response.text();
      assert.ok(!body.includes(marker));
      assert.equal(JSON.parse(body).error, code);
    }
    assert.ok(!logs.join(" ").includes(marker));
  } finally {
    console.error = original;
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
  }
}

export async function checkResearchDisplayInconsistency() {
  const id = "11111111-1111-4111-8111-111111111111";
  const pairs = [[null, "uniform"], ["kit_only", null], ["invalid-sensitive-value", "uniform"], ["kit_only", "unknown"]];
  const missing = { id, displayCatalogMatches: false, displayKit: null, displayColor: null };
  const runRows = [missing, ...pairs.map(([displayKit, displayColor]) => ({
    id, displayCatalogMatches: true, displayKit, displayColor,
  }))];
  let row = runRows[0];
  const writes: unknown[][] = [];
  let confirmAudit = true;
  const query = async (statement: string, parameters: unknown[] = []) => {
    if (statement.startsWith("INSERT INTO experiment_run_audit(")) {
      writes.push(parameters);
      return { rows: [], rowCount: confirmAudit ? 1 : 0 };
    }
    return { rows: statement.includes("FROM experiment_runs r LEFT JOIN") ? [row] : [] };
  };
  const fakePool = {
    connect: async () => ({ query, release() {} }),
    query,
  } as unknown as Pool;
  const app = express();
  app.use((_q, r, next) => {
    r.locals.principal = { role: "researcher" };
    next();
  });
  registerExperimentResearchRoutes(app, fakePool);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", done));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    for (const invalid of runRows) {
      row = invalid;
      for (const suffix of ["research", "research.json", "research.xlsx"]) {
        const response: Response = await fetch("http://127.0.0.1:" + address.port + "/api/research/experiment-runs/" + id + "/" + suffix);
        assert.equal(response.status, 409);
        assert.equal(response.headers.get("content-disposition"), null);
        const body = await response.text();
        assert.equal(JSON.parse(body).error, "research_data_inconsistent");
        assert.doesNotMatch(body, /invalid-sensitive-value|unknown/);
        assert.deepEqual(writes.splice(0), [
          ["READ", id, 409, "REJECTED", "CONFLICT", "research_data_inconsistent"],
        ]);
      }
    }
    confirmAudit = false;
    const unconfirmed = await fetch("http://127.0.0.1:" + address.port + "/api/research/experiment-runs/" + id + "/research.json");
    assert.equal(unconfirmed.status, 503);
    assert.equal(unconfirmed.headers.get("x-experiment-read-audit-saved"), "false");
    assert.equal(unconfirmed.headers.get("content-disposition"), null);
    assert.equal(JSON.parse(await unconfirmed.text()).error, "research_unavailable");
    assert.deepEqual(writes, [
      ["READ", id, 409, "REJECTED", "CONFLICT", "research_data_inconsistent"],
    ]);

    for (const [integrationKitDisplayMode, integrationNodeColorMode] of pairs) {
      const sessionClient = {
        query: async (statement: string) => ({
          rows: statement.includes('FROM sessions WHERE id =')
            ? [{ protocolKey: "SBKB_INTEGRATION_V1" }]
            : [{ integrationKitDisplayMode, integrationNodeColorMode }],
        }),
      } as unknown as PoolClient;
      const result = await buildSessionRawExport(sessionClient, id, { includeDisplaySettings: true });
      assert.equal(result.kind, "inconsistent");
    }
  } finally {
    await new Promise<void>((done, fail) => server.close((error) => error ? fail(error) : done()));
  }
}
