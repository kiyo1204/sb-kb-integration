
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parse } from "csv-parse/sync";
import { recordAudit } from "../server-audit.js";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";
import { assertWorkbookApiConsistency, unzip } from "./research-workbook-api-checks.js";

const base = process.env.API_BASE_URL!;
const researcher = process.env.RESEARCHER_API_TOKEN!;
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
await verifyMockTestUrl(process.env.DATABASE_URL!);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const root = "/research/experiment-runs";
type Kind = "normal" | "rehearsal";

async function request(path: string, method = "GET", body?: unknown, token = researcher) {
  return fetch(base + "/api" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
}
async function json(path: string, method = "GET", body?: unknown, status = 200, credential = researcher) {
  const response = await request(path, method, body, credential);
  assert.equal(response.status, status, method + " " + path);
  return response.json();
}
const visibility = (id: string, hidden = true, expectedRevision = 0, status = 200, credential = researcher) =>
  json(root + "/" + id + "/visibility", "PUT", { hidden, expectedRevision }, status, credential);
const register = (id: string, status = 201) =>
  json(root + "/" + id + "/participants", "POST", { participantLabel: "TEST ONLY visibility participant" }, status);
const start = (id: string, status = 200) => json(root + "/" + id + "/start", "POST", {}, status);
const inspect = (id: string) => json(root + "/" + id);

async function snapshot(id: string) {
  return (await pool.query(
    `SELECT to_jsonb(r) run,to_jsonb(x) catalog,to_jsonb(v) material,to_jsonb(k) kit,to_jsonb(g) goal,
        (SELECT count(*)::int FROM experiment_run_sessions WHERE run_id=r.id) members,
        (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM experiment_run_sessions m
          JOIN sessions s ON s.id=m.session_id WHERE m.run_id=r.id) sessions,
        (SELECT count(*)::int FROM experiment_start_receipts WHERE run_id=r.id) starts,
        (SELECT count(*)::int FROM experiment_end_receipts WHERE run_id=r.id) ends
      FROM experiment_runs r JOIN experiment_run_catalog x ON x.run_id=r.id
      JOIN experiment_material_versions v ON v.id=r.material_version_id
      JOIN kit_definitions k ON k.id=v.kit_id JOIN maps g ON g.id=k.goal_map_id WHERE r.id=$1`,
    [id],
  )).rows[0];
}
async function output(id: string, kind: Kind) {
  const path = root + "/" + id;
  const data = await json(path + "/research.json");
  assert.equal(data.run.registeredSessions, 0);
  assert.deepEqual(data.sessions, []);
  const csv = await request(path + "/research.csv");
  assert.equal(csv.status, 200);
  const workbook = await request(path + "/research.xlsx");
  assert.equal(workbook.status, 200);
  await assertWorkbookApiConsistency(Buffer.from(await workbook.arrayBuffer()), id, []);
  const readable = await request(path + "/operation-log.xlsx");
  assert.equal(readable.status, 200);
  const disposition = readable.headers.get("content-disposition");
  assert.ok(disposition);
  assert.ok(disposition.includes(kind === "rehearsal" ? "-rehearsal-operation-log.xlsx" : "-operation-log.xlsx"));
  if (kind === "normal") assert.ok(!disposition.includes("-rehearsal-operation-log.xlsx"));
  const readableXml = await unzip(Buffer.from(await readable.arrayBuffer()));
  return { data, csv: await csv.text(), sheets: [...readableXml].filter(([name]) => name.startsWith("xl/worksheets/")) };
}

async function race(id: string, steps: ReadonlyArray<{ query: string; work: () => Promise<unknown> }>) {
  const gate = await pool.connect();
  const queued: Promise<unknown>[] = [];
  try {
    await gate.query("BEGIN");
    await gate.query("SELECT id FROM experiment_runs WHERE id=$1 FOR UPDATE", [id]);
    for (const step of steps) {
      const promise = step.work();
      queued.push(promise);
      void promise.catch(() => undefined);
      let blocked = false;
      for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
        blocked = Boolean((await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND cardinality(pg_blocking_pids(pid))>0 AND query LIKE $1",
          [step.query + "%"],
        )).rowCount);
        if (!blocked) await delay(25);
      }
      assert.ok(blocked, "real API must wait for the run row lock: " + step.query);
    }
    await gate.query("COMMIT");
    await Promise.all(queued);
  } finally {
    await gate.query("ROLLBACK").catch(() => undefined);
    gate.release();
    await Promise.allSettled(queued);
  }
}

try {
  const goal = await json("/research/goal-maps/import", "POST", {
    format: "sb-kb-goal-map", schemaVersion: 1,
    goalMap: {
      title: "TEST ONLY visibility asset " + randomUUID(),
      concepts: [{ id: "a", label: "TEST ONLY seed", position: { x: 0, y: 0 } }], links: [],
    },
  }, 201);
  const part = (await pool.query("SELECT id FROM kit_concept_items WHERE kit_definition_id=$1",
    [goal.kitDefinitionId])).rows[0].id;
  const draft = await json("/research/materials", "POST", {}, 201);
  const saved = await json("/research/materials/" + draft.id, "PUT", {
    expectedRevision: draft.editRevision,
    body: {
      title: "TEST ONLY visibility material", researcherDescription: "", videoRef: "/test-only.mp4",
      sbInstructions: "TEST ONLY SB", kbInstructions: "TEST ONLY KB", integrationInstructions: "TEST ONLY integration",
      kitId: goal.kitDefinitionId, seedConceptItemIds: [part], integrationSeconds: 601,
    },
  });
  const material = await json("/research/materials/" + draft.id + "/publish", "POST",
    { expectedRevision: saved.editRevision });
  const create = (kind: Kind = "normal") => json(root, "POST", {
    name: "TEST ONLY visibility " + randomUUID(),
    catalogVersionId: material.id, plannedParticipants: 4, runKind: kind,
  }, 201);

  const runs = new Map<Kind, string>();
  for (const kind of ["normal", "rehearsal"] as const) {
    const run = await create(kind);
    const id = run.id as string;
    runs.set(kind, id);
    assert.equal(run.hidden, false);
    assert.equal(run.visibilityRevision, 0);
    assert.equal(run.canHide, true);
    const facts = await snapshot(id);
    const before = await output(id, kind);
    const hidden = await visibility(id);
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.visibilityRevision, 1);
    assert.ok(hidden.hiddenAt);
    assert.equal((await json(root)).runs.some((r: { id: string }) => r.id === id), false);
    assert.ok((await json(root + "?visibility=hidden")).runs.some((r: { id: string }) => r.id === id));
    assert.equal((await inspect(id)).hidden, true);
    assert.equal((await json(root + "/" + id + "/participants")).run.hidden, true);
    assert.equal((await register(id, 409)).error, "run_hidden");
    assert.equal((await start(id, 409)).error, "run_hidden");
    await assert.rejects(pool.query(
      "INSERT INTO experiment_run_sessions(session_id,run_id,request_key,request_hash) VALUES($1,$2,$3,'mock')",
      [randomUUID(), id, randomUUID()],
    ), { code: "23514", message: "run_hidden" });
    await assert.rejects(pool.query(
      "UPDATE experiment_runs SET state='RUNNING',started_at=clock_timestamp() WHERE id=$1", [id],
    ), { code: "23514", message: "run_hidden" });
    assert.deepEqual(await output(id, kind), before);
    assert.deepEqual(await snapshot(id), facts);
    assert.equal((await visibility(id, false, 0, 409)).error, "run_visibility_conflict");
    const restored = await visibility(id, false, 1);
    assert.equal(restored.hidden, false);
    assert.equal(restored.visibilityRevision, 2);
    assert.deepEqual(await snapshot(id), facts);
    assert.deepEqual(await output(id, kind), before);
    assert.deepEqual((await pool.query(
      "SELECT action,actor_type FROM experiment_run_audit WHERE target_id=$1 AND outcome='SUCCESS' AND action IN ('HIDE','RESTORE') ORDER BY server_timestamp",
      [id],
    )).rows, [{ action: "HIDE", actor_type: "RESEARCHER" }, { action: "RESTORE", actor_type: "RESEARCHER" }]);
  }

  const normal = runs.get("normal")!;
  const participant = await register(normal);
  await json(root + "/" + normal + "/participants/" + participant.sessionId + "/withdraw", "POST",
    { confirmed: true, expectedCredentialGeneration: participant.credentialGeneration });
  assert.equal((await inspect(normal)).registeredSessions, 0);
  assert.equal((await inspect(normal)).canHide, false);
  assert.equal((await visibility(normal, true, 2, 409)).error, "run_visibility_ineligible");
  assert.equal((await snapshot(normal)).members, 1);
  assert.equal((await json(root + "/" + normal + "/participants")).withdrawals[0].id, participant.sessionId);
  await assert.rejects(pool.query(
    "UPDATE experiment_run_visibility SET hidden_at=clock_timestamp(),revision=3 WHERE run_id=$1", [normal],
  ), { code: "23514", message: "run_visibility_ineligible" });

  const running = (await create()).id;
  const learner = await register(running);
  await start(running);
  assert.equal((await visibility(running, true, 0, 409)).error, "run_visibility_ineligible");
  assert.equal((await json("/me", "GET", undefined, 200, learner.issuedCode)).role, "learner");
  const authTarget = (await create()).id;
  await visibility(authTarget);
  for (const credential of ["", learner.issuedCode]) {
    const unauthorized = credential ? 403 : 401;
    await json(root + "?visibility=hidden", "GET", undefined, unauthorized, credential);
    await json(root + "/" + authTarget + "/participants", "GET", undefined, unauthorized, credential);
    await visibility(authTarget, true, 1, unauthorized, credential);
    await visibility(authTarget, false, 1, unauthorized, credential);
  }
  const hideSql = "SELECT r.id FROM experiment_runs r JOIN experiment_run_catalog";
  for (const kind of ["normal", "rehearsal"] as const) {
    const id = kind === "normal" ? running : (await create(kind)).id;
    const member = kind === "normal" ? learner : await register(id);
    if (kind === "rehearsal") await start(id);
    assert.equal((await inspect(id)).canHide, false);
    assert.equal((await visibility(id, true, 0, 409)).error, "run_visibility_ineligible");
    await assert.rejects(pool.query(
      "INSERT INTO experiment_run_visibility VALUES($1,clock_timestamp(),1)", [id],
    ), { code: "23514", message: "run_visibility_ineligible" });
    await json(root + "/" + id + "/end", "POST", { confirmed: true });
    const before = await snapshot(id);
    const detail = await inspect(id);
    assert.equal(detail.state, "ENDED");
    assert.equal(detail.canHide, true);

    // Two tabs using the same revision cannot both record a change.
    await race(id, [
      { query: hideSql, work: async () => assert.equal((await visibility(id)).visibilityRevision, 1) },
      { query: hideSql, work: async () =>
        assert.equal((await visibility(id, true, 0, 409)).error, "run_visibility_conflict") },
    ]);
    const hidden = await inspect(id);
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.state, "ENDED");
    assert.equal(hidden.registeredSessions, 1);
    assert.equal(hidden.endedAt, detail.endedAt);
    assert.ok(hidden.hiddenAt);
    assert.ok(!(await json(root)).runs.some((r: { id: string }) => r.id === id));
    assert.ok((await json(root + "?visibility=hidden")).runs.some((r: { id: string }) => r.id === id));
    assert.equal((await json("/me", "GET", undefined, 200, member.issuedCode)).role, "learner");
    assert.deepEqual(await snapshot(id), before);

    // A client that lost the response refreshes the revision before acting.
    assert.equal((await visibility(id, true, 1)).visibilityRevision, 1);
    assert.equal((await visibility(id, false, 1)).visibilityRevision, 2);
    assert.equal((await visibility(id, false, 1, 409)).error, "run_visibility_conflict");
    assert.equal((await visibility(id, true, 2)).visibilityRevision, 3);
    assert.equal((await visibility(id, false, 3)).visibilityRevision, 4);
    assert.equal((await inspect(id)).state, "ENDED");
    assert.deepEqual(await snapshot(id), before);
    assert.deepEqual((await pool.query(
      `SELECT action FROM experiment_run_audit WHERE target_id=$1 AND outcome='SUCCESS'
        AND action IN ('HIDE','RESTORE') ORDER BY server_timestamp`, [id],
    )).rows.map(({ action }) => action), ["HIDE", "RESTORE", "HIDE", "RESTORE"]);
  }
  console.log("Item 74: used ENDED normal/rehearsal, running rejection at API and DB, unchanged sessions, stale tab and repeated visibility PASS");

  const rehearsal = runs.get("rehearsal")!;
  const rehearsalParticipant = await register(rehearsal);
  assert.equal((await inspect(rehearsal)).registeredSessions, 1);
  const rehearsalOutput = await json(root + "/" + rehearsal + "/research.json");
  assert.equal(rehearsalOutput.run.runKind, "rehearsal");
  assert.equal(rehearsalOutput.run.registeredSessions, 1);
  assert.deepEqual(rehearsalOutput.sessions.map((entry: { session: { id: string } }) => entry.session.id),
    [rehearsalParticipant.sessionId]);
  await json(root + "/" + rehearsal + "/participants/" + rehearsalParticipant.sessionId + "/withdraw", "POST",
    { confirmed: true, expectedCredentialGeneration: rehearsalParticipant.credentialGeneration });
  await json("/research/sessions/" + rehearsalParticipant.sessionId + "/export", "GET", undefined, 404);
  assert.deepEqual((await json("/research/stage1/sessions?runId=" + rehearsal)).sessions, []);
  assert.deepEqual((await json(root + "/" + rehearsal + "/research.json")).sessions, []);

  const cohorts: { runId: string; runKind: Kind; sessionId: string; code: string }[] = [];
  for (const runKind of ["normal", "rehearsal", "normal", "rehearsal"] as const) {
    const named = await json(root, "POST", {
      name: "TEST ONLY same name", catalogVersionId: material.id, plannedParticipants: 1, runKind,
    }, 201);
    const member = await register(named.id);
    assert.equal(await recordAudit(pool, { eventType: "RESEARCH_EXPORT", sessionId: member.sessionId }, "RESEARCHER", "SUCCESS"), true);
    cohorts.push({ runId: named.id as string, runKind, sessionId: member.sessionId as string, code: member.issuedCode as string });
  }
  const withdrawnId = rehearsalParticipant.sessionId as string;
  assert.equal(await recordAudit(pool, { eventType: "RESEARCH_EXPORT", sessionId: withdrawnId }, "RESEARCHER", "SUCCESS"), true);
  const emptyId = (await create("rehearsal")).id as string;
  const exportRoot = "/research/event-exports";
  const runIds = cohorts.map((member) => member.runId);
  const cases = [
    [runIds[0]!], [runIds[1]!], [runIds[0]!, runIds[2]!], [runIds[1]!, runIds[3]!],
    runIds, [runIds[0]!, runIds[1]!, runIds[0]!], [emptyId, randomUUID()], [rehearsal],
  ];
  async function checkZip(filters: {runIds?: string[]; sessionIds?: string[]}, expected: string[]) {
    const job = await json(exportRoot, "POST", { filters: { ...filters, eventTypes: ["RESEARCH_EXPORT"] } }, 201);
    assert.equal(job.auditSaved, true);
    const path = exportRoot + "/" + job.exportId;
    try {
      const bundle = await request(path + "/bundle.zip");
      assert.equal(bundle.status, 200);
      const files = await unzip(Buffer.from(await bundle.arrayBuffer()));
      const csv = files.get("events.csv");
      assert.ok(csv);
      const rows = parse(csv, { columns: true, bom: true }) as { session_id: string }[];
      const ids = [...new Set(rows.map((row) => row.session_id))].sort();
      assert.deepEqual(filters.runIds ? ids : ids.filter((id) => cohorts.some((member) => member.sessionId === id)), expected);
      assert.ok(!ids.includes(withdrawnId));
      assert.equal(rows.length, job.eventCount);
      assert.ok(![...files.values()].some((contents) =>
        contents.includes(researcher) || cohorts.some((member) => contents.includes(member.code)),
      ));
    } finally {
      assert.equal((await json(path, "DELETE")).temporaryExportDeleted, true);
    }
  }
  for (const picks of cases) {
    const expected = cohorts.filter((member) => picks.includes(member.runId));
    const params = new URLSearchParams(picks.map((id) => ["runId", id]));
    const result = await json("/research/stage1/sessions?" + params);
    assert.deepEqual(
      result.sessions.map((row: { id: string; runId: string; runKind: Kind }) =>
        [row.id, row.runId, row.runKind].join()).sort(),
      expected.map((member) => [member.sessionId, member.runId, member.runKind].join()).sort(),
    );
    await checkZip({runIds: picks}, expected.map((member) => member.sessionId).sort());
  }
  await checkZip({runIds: [runIds[0]!], sessionIds: [cohorts[1]!.sessionId]}, []);
  const allSessions = (await json("/research/stage1/sessions")).sessions as { id: string }[];
  assert.ok(cohorts.every((member) =>
    allSessions.some((session) => session.id === member.sessionId) === (member.runKind === "normal"),
  ));
  await checkZip({}, cohorts.filter((member) => member.runKind === "normal").map((member) => member.sessionId).sort());
  await json(exportRoot, "POST", { filters: { runIds: ["invalid"] } }, 400);
  await json(exportRoot, "POST", { filters: { runIds: [] } }, 400);
  console.log("Run aggregation and repeat ZIP: both kinds, same names, explicit scopes, empty, duplicate, withdrawn, invalid and unscoped PASS");

  const registeredFirst = (await create()).id;
  const registerSql = "SELECT 1 FROM experiment_runs r JOIN experiment_run_catalog";
  const startSql = "SELECT r.* FROM experiment_runs r JOIN experiment_run_catalog";
  await race(registeredFirst, [
    { query: registerSql, work: () => register(registeredFirst) },
    { query: hideSql, work: async () =>
      assert.equal((await visibility(registeredFirst, true, 0, 409)).error, "run_visibility_ineligible") },
  ]);
  assert.equal((await snapshot(registeredFirst)).members, 1);

  const hiddenFirst = (await create("rehearsal")).id;
  await race(hiddenFirst, [
    { query: hideSql, work: () => visibility(hiddenFirst) },
    { query: registerSql, work: async () => assert.equal((await register(hiddenFirst, 409)).error, "run_hidden") },
    { query: startSql, work: async () => assert.equal((await start(hiddenFirst, 409)).error, "run_hidden") },
  ]);
  const pending = await snapshot(hiddenFirst);
  assert.deepEqual([pending.members, pending.starts, pending.run.state, pending.run.started_at], [0, 0, "PREPARING", null]);

  const refusedStart = (await create()).id;
  await json(root + "/" + refusedStart + "/end", "POST", { confirmed: true }, 409);
  await race(refusedStart, [
    { query: startSql, work: async () => assert.equal((await start(refusedStart, 409)).error, "participants_required") },
    { query: hideSql, work: async () => assert.equal((await visibility(refusedStart)).hidden, true) },
  ]);
  assert.equal((await pool.query(
    "SELECT 1 FROM experiment_start_audit WHERE run_id=$1 AND outcome='REJECTED' AND reason_code='participants_required'",
    [refusedStart],
  )).rowCount, 1);
  const auditFailure = (await create()).id;
  await pool.query(`
    CREATE FUNCTION stage1_mock_fail_visibility_audit() RETURNS trigger LANGUAGE plpgsql AS $mock$
    BEGIN
      IF NEW.action='HIDE' AND NEW.outcome='SUCCESS' THEN RAISE EXCEPTION 'MOCK audit failure'; END IF;
      RETURN NEW;
    END;
    $mock$;
    CREATE TRIGGER stage1_mock_fail_visibility_audit BEFORE INSERT ON experiment_run_audit
      FOR EACH ROW EXECUTE FUNCTION stage1_mock_fail_visibility_audit();
  `);
  try {
    assert.equal((await visibility(auditFailure, true, 0, 503)).error, "run_storage_unavailable");
    assert.equal((await inspect(auditFailure)).hidden, false);
    assert.equal((await inspect(auditFailure)).visibilityRevision, 0);
    assert.equal((await pool.query(
      "SELECT 1 FROM experiment_run_audit WHERE target_id=$1 AND action='HIDE' AND actor_type='RESEARCHER' AND outcome='FAILURE'",
      [auditFailure],
    )).rowCount, 1);
  } finally {
    await pool.query("DROP TRIGGER stage1_mock_fail_visibility_audit ON experiment_run_audit; DROP FUNCTION stage1_mock_fail_visibility_audit()");
  }
  console.log("Run visibility: PASS (normal/rehearsal, exports and pinned references, authorization, withdrawals, start/end, row-lock races, DB guards, audit rollback)");
} finally {
  await pool.end();
}
