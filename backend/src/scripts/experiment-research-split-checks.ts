import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";

export async function checkExperimentResearchSplit(input: {
  pool: Pool;
  base: string;
  token: string;
  runId: string;
  otherRunId: string;
}) {
  const started = performance.now();
  await verifyMockTestUrl(process.env.DATABASE_URL!);
  const { pool, base, token, runId, otherRunId } = input;
  const root = base + "/api/research/experiment-runs/";
  const request = (path: string, body?: object, authenticated = true) => fetch(root + path, {
    method: body ? "POST" : "GET",
    headers: {
      ...(authenticated ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const planResponse = await request(runId + "/research-parts");
  assert.equal(planResponse.status, 200);
  const plan = await planResponse.json() as { revision: string; sessionIds: string[] };
  assert.match(plan.revision, /^[a-f0-9]{64}$/);
  assert.ok(plan.sessionIds.length >= 2);
  assert.equal(new Set(plan.sessionIds).size, plan.sessionIds.length);

  const unchanged = () => pool.query(
    "SELECT e.* FROM research_events e WHERE session_id=ANY($1) ORDER BY event_id", [plan.sessionIds],
  ).then(({ rows }) => createHash("sha256").update(JSON.stringify(rows)).digest("hex"));
  const before = await unchanged();
  const read = { revision: plan.revision, first: 1, last: 1 };
  for (const [id, requestBody, authenticated, status] of [
    [runId, read, false, 401],
    [otherRunId, read, true, 409],
    [runId, { ...read, sessionIds: plan.sessionIds }, true, 400],
  ] as const) {
    const response = await request(id + "/research.json/part", requestBody, authenticated);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Content-Disposition"), null);
    await response.arrayBuffer();
  }
  for (const format of ["research.json", "research.csv", "research.xlsx", "operation-log.xlsx"]) {
    for (let i = 1; i <= plan.sessionIds.length; i++) {
      const response = await request(runId + "/" + format + "/part", { ...read, first: i, last: i });
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.ok(bytes.length > 0);
      assert.equal(response.headers.get("X-Research-Range"), i + "-" + i);
      assert.equal(response.headers.get("X-Research-Revision"), plan.revision);
      assert.equal(response.headers.get("X-Research-Sha256"), createHash("sha256").update(bytes).digest("hex"));
      if (format === "research.json") {
        const data = JSON.parse(bytes.toString("utf8"));
        assert.deepEqual(data.sessions.map((s: {session: {id: string}}) => s.session.id), [plan.sessionIds[i - 1]]);
        assert.equal(data.run.registeredSessions, plan.sessionIds.length);
      }
    }
  }
  const next = await request(runId + "/research-parts");
  assert.equal((await next.json()).revision, plan.revision);
  assert.equal(await unchanged(), before);

  // TEST ONLY: the verified artificial DB can hold a historical label that
  // exceeds the existing output safety budget. Restore the exact saved label.
  const target = (await pool.query<{ id: string; label: string; session_id: string }>(
    `SELECT c.id,c.label,s.session_id FROM concepts c
     JOIN maps m ON m.id=c.map_id
     JOIN session_stages s ON s.id=m.session_stage_id
     WHERE s.session_id=ANY($1) AND NOT EXISTS (SELECT 1 FROM seeded_map_concepts sc WHERE sc.concept_id=c.id)
     ORDER BY c.id LIMIT 1`, [plan.sessionIds],
  )).rows[0];
  assert.ok(target);
  const pos = plan.sessionIds.indexOf(target.session_id) + 1;
  try {
    await pool.query("UPDATE concepts SET label=$1 WHERE id=$2", ["X".repeat(1_000) + "synthetic", target.id]);
    const stale = await request(runId + "/research.json/part", { ...read, first: pos, last: pos });
    assert.equal(stale.status, 409);
    const changed = await request(runId + "/research-parts");
    assert.equal(changed.status, 200);
    const updatedPlan = await changed.json();
    assert.notEqual(updatedPlan.revision, plan.revision);
    for (const format of ["research.json", "research.csv", "research.xlsx", "operation-log.xlsx"]) {
      const response = await request(runId + "/" + format + "/part", {
        revision: updatedPlan.revision, first: pos, last: pos,
      });
      assert.equal(response.status, 422);
      assert.equal((await response.json()).error, "safety_budget_exceeded");
      assert.equal(response.headers.get("Content-Disposition"), null);
    }
  } finally {
    await pool.query("UPDATE concepts SET label=$1 WHERE id=$2", [target.label, target.id]);
  }
  assert.equal(await unchanged(), before);
  console.log("Research split export: auth, run scope, coverage, bytes, revision, singleton budget and source events PASS");
  const elapsedMs = Math.round(performance.now() - started);
  console.log(JSON.stringify({ test: "item64-participant-split", result: "PASS", ms: elapsedMs }));
  if (process.env.GITHUB_ACTIONS === "true")
    console.log(`::notice file=.github/workflows/stage1-prototype.yml,line=1,title=Participant split exports::PASS elapsed_ms=${elapsedMs}`);
}
