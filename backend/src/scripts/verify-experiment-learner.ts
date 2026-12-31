import { legacyOwner } from "../researcher-identity.js";
import { extractionQuery } from "../event-export-query.js";
import { digest } from "../delivery-reliability.js";
import { tokenHash } from "../access-control.js";
import { parseFilters } from "../event-export-contract.js";
import { checkRehearsalOperationWorkbook } from "./rehearsal-operation-workbook-checks.js";
import {checkMapReadEndOrdering} from "./experiment-map-read-checks.js";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {checkExperimentEnd,checkBackgroundEndOrder} from "./experiment-end-checks.js";
import {checkStartPool} from "./experiment-start-pool-checks.js";
import { checkExperimentWithdrawalRaces } from "./experiment-withdrawal-race-checks.js";
import {checkExperimentResearch,checkMapStateCsv} from "./experiment-research-checks.js";
import type { Request, Response } from "express";
import {
  initializeExperimentPreview,
  validateExperimentRequest,
} from "../experiment-execution.js";
// TEST ONLY. Own API process and verified disposable mock DB; no real participant use.
import assert from "node:assert/strict";
import { createHash, randomUUID, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { Pool } from "pg";
import { writeFile } from "node:fs/promises";
import { verifyMockTestUrl, verificationReportPath } from "./mock-db.js";
import { createExperimentRunInTransaction } from "../experiment-foundation.js";
import { parse } from "csv-parse/sync";
import type { SessionRawExport } from "../research-export.js";
import { assertPracticeLabelsAbsentFromWorkbook, assertWorkbookApiConsistency, unzip } from "./research-workbook-api-checks.js";
import { verifyMarkerlessRehearsalSkip } from "./rehearsal-kb-production-parity.js";
import { legacySixFixture } from "./legacy-session-fixture.js";
await verifyMockTestUrl(process.env.DATABASE_URL!);
const pool = new Pool({ connectionString: process.env.DATABASE_URL }),
  researcher = process.env.RESEARCHER_API_TOKEN!,
  root = "/research/experiment-runs";
const listener = createServer();
await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
const port = (listener.address() as { port: number }).port;
await new Promise<void>((r) => listener.close(() => r()));
const readGateDir=await mkdtemp(join(tmpdir(),"sbkb-end-read-"));
const enabledVerification = process.env.VERIFY_EXPERIMENT_ENABLED === "1";
const base = "http://127.0.0.1:" + port;
function spawnApi() {
  return spawn(process.execPath, ["--import",pathToFileURL(resolve("src/scripts/experiment-map-read-response-gate.js")).href,"dist/index.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      EXPERIMENT_READ_TEST_GATE_DIR: readGateDir,
      STAGE1_EXPERIMENT_LEARNER_PREVIEW: enabledVerification ? "0" : "1",
      STAGE1_EXPERIMENT_LEARNER_ENABLED: enabledVerification ? "1" : "0",
    },
    stdio: "ignore",
    windowsHide: true,
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let server = spawnApi();
async function waitForApi() {
  for (let i = 0; i < 150 && server.exitCode === null; i++) {
    try {
      if ((await fetch(base + "/api/health")).ok) return;
    } catch {
      // API process is starting.
    }
    await sleep(100);
  }
  assert.fail("mock preview API ready");
}
async function stopApi() {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, "exit");
  server.kill();
  await exited;
}
async function restartApi() {
  await stopApi();
  server = spawnApi();
  await waitForApi();
}
let auth = researcher,
  extra: Record<string, string> = {};
const clients = new Map<string, string>();
async function call(
  path: string,
  method = "GET",
  body?: unknown,
  status: number | readonly number[] = 200,
  key: string = randomUUID(),
  token = auth,
) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => null);
  const expected = typeof status === "number" ? [status] : status;
  assert.ok(expected.includes(r.status),
    `${method} ${path} returned ${r.status}, expected ${expected.join("/")}: ${data?.error ?? ""}`,
  );
  return { data, response: r };
}
// Exercise the real endpoint on a matched KB or editable integration map.
async function submitWithReceiptRecovery(mapId: string, stageId: string, type: "KB" | "INTEGRATION") {
  const path = `/maps/${mapId}/submit`;
  const map = (await call(`/maps/${mapId}`)).data;
  const concept = map.concepts[0];
  const writeKey = randomUUID();
  await call(`/concepts/${concept.id}/position`, "PATCH", {
    positionX: concept.positionX + 1, positionY: concept.positionY,
  }, 200, writeKey);

  const state = async () => (await pool.query(
    `SELECT m.status AS map_status, st.status AS stage_status,
       (SELECT count(*)::int FROM research_events e
        WHERE e.map_id=m.id AND e.event_type='MAP_SUBMIT' AND e.outcome='SUCCESS') AS successes
     FROM maps m JOIN session_stages st ON st.id=m.session_stage_id
     WHERE m.id=$1 AND st.id=$2`,
    [mapId, stageId],
  )).rows[0];
  const conflict = (await call(path, "POST", {}, 409, writeKey)).data;
  assert.equal(conflict.error, "idempotency_conflict");
  assert.equal(conflict.operationCommitted, false);
  assert.deepEqual(await state(), { map_status: "DRAFT", stage_status: "IN_PROGRESS", successes: 0 });

  const submitKey = randomUUID();
  const received = await fetch(base + "/api" + path, {
    method: "POST",
    headers: { ...extra, Authorization: "Bearer " + auth, "Content-Type": "application/json", "Idempotency-Key": submitKey },
    body: "{}",
  });
  assert.equal(received.status, 200);
  // Deliberately discard the successful response body; recover with the same key.
  await received.body?.cancel();
  const recovered = (await call(path, "POST", {}, 409, submitKey)).data;
  assert.equal(recovered.error, "operation_already_committed");
  assert.equal(recovered.operationCommitted, true);
  assert.equal(recovered.operationOutcome, "SUCCESS");
  // Integration advances only after the learner confirms the next activity.
  assert.deepEqual(await state(), {
    map_status: "SUBMITTED",
    stage_status: type === "INTEGRATION" ? "IN_PROGRESS" : "COMPLETED",
    successes: 1,
  });
  console.log(`Submission ${type}: conflict retained draft; discarded response recovered from receipt; one successful MAP_SUBMIT`);
}

const research = (
  path: string,
  method = "GET",
  body?: unknown,
  status = 200,
  key: string = randomUUID(),
) => call(path, method, body, status, key, researcher);
async function claim(token: string) {
  auth = token;
  extra = {
    "X-Experiment-Client":
      clients.get(token) ?? randomBytes(32).toString("base64url"),
  };
  clients.set(token, extra["X-Experiment-Client"]);
  const c = (await call("/experiment-client/claim", "POST", {})).data;
  extra["X-Experiment-Generation"] = String(c.deviceGeneration);
  extra["X-Experiment-Origin-Client"] = c.clientId;
  extra["X-Experiment-Origin-Generation"] = String(c.deviceGeneration);
  return c;
}
async function undo(id: string, action = "UNDO") {
  const h = (await call(`/maps/${id}/undo-redo`)).data;
  return call(`/maps/${id}/undo-redo`, "POST", {
    action,
    expectedSequenceNumber: h.sequenceNumber,
    idempotencyKey: randomUUID(),
  });
}
// The pre-change writer omitted the mode. Use the same insert shape on the
// verified synthetic DB to exercise the timed default and late registration.
async function createTimedRunFixture(catalogVersionId: string, kbFeedbackMode = "kit_feedback_v2") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const material = (await client.query(
      "SELECT foundation_version_id FROM material_catalog_versions WHERE id=$1",
      [catalogVersionId],
    )).rows[0];
    const runId = await createExperimentRunInTransaction(client, legacyOwner, {
      requestKey: randomUUID(), materialVersionId: material.foundation_version_id, plannedParticipants: 0,
    });
    await client.query(
      "INSERT INTO experiment_run_catalog(run_id,catalog_version_id,name,request_hash,kb_link_feedback_mode) VALUES($1,$2,$3,$4,$5)",
      [runId, catalogVersionId, "TEST ONLY pre-change timed run", "a".repeat(64), kbFeedbackMode],
    );
    await client.query("COMMIT");
    return runId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function waitPastOldIntegrationDeadline(stageId: string) {
  const deadline = await pool.query<{ until: number }>(
    `SELECT (1000 * extract(epoch FROM (st.started_at + s.group_activity_seconds * interval '1 second' -
      clock_timestamp())))::float8 AS until FROM session_stages st JOIN sessions s ON s.id=st.session_id
      WHERE st.id=$1 AND st.status='IN_PROGRESS'`, [stageId],
  );
  assert.equal(deadline.rowCount, 1);
  await sleep(Math.max(0, deadline.rows[0]!.until) + 2200);
}

async function verifyStageCompletionClock(materialVersionId: string, kitId: string) {
  const run = (await research(root, "POST", {
    name: "TEST ONLY stage completion clock", catalogVersionId: materialVersionId, plannedParticipants: 0,
  }, 201)).data;
  const participants = await Promise.all(["natural", "equal", "rollback"].map(async label =>
    (await research(`${root}/${run.id}/participants`, "POST", { participantLabel: "TEST ONLY " + label }, 201)).data));
  await research(`${root}/${run.id}/start`, "POST", {});
  async function startLesson(participant: { sessionId: string; issuedCode: string }) {
    await claim(participant.issuedCode);
    await call(`/sessions/${participant.sessionId}/start`, "POST", {});
    const { currentStage } = (await call(`/sessions/${participant.sessionId}/flow`)).data;
    assert.equal(currentStage.stageType, "LESSON");
    const stageId = currentStage.id as string;
    await call(`/session-stages/${stageId}/start`, "POST", {});
    return stageId;
  }
  const gate = join(readGateDir, "gate.json");
  const constraintTrace = join(readGateDir, "completion-clock-error");
  const setSample = (stageId: string, offsetUs: number, mode = "completion_clock") =>
    writeFile(gate, JSON.stringify({ mode, stageId, offsetUs }));
  const clearSample = () => rm(gate, { force: true });
  const complete = (stageId: string) => `/session-stages/${stageId}/complete`;
  const sendComplete = (stageId: string, key: string) => fetch(base + "/api" + complete(stageId), {
    method: "POST", headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json",
      "Idempotency-Key": key, ...extra }, body: "{}",
  });
  const stageEvidence = async (stageId: string, key: string) =>
    (await pool.query<{
      status: string; completed: boolean; elapsed_us: number | null;
      successes: number; receipt: number; ordered_events: boolean;
    }>(`SELECT st.status, st.completed_at IS NOT NULL AS completed,
             (EXTRACT(EPOCH FROM (st.completed_at-st.started_at))*1000000)::float8 AS elapsed_us,
             (SELECT count(*)::int FROM research_events e WHERE e.stage_id=st.id
                AND e.event_type='STAGE_COMPLETE' AND e.outcome='SUCCESS') AS successes,
             (SELECT count(*)::int FROM operation_receipts r
                WHERE r.principal_scope='LEARNER:' || st.session_id::text AND r.operation_key=$2) AS receipt,
             NOT EXISTS (SELECT 1 FROM research_events e WHERE e.stage_id=st.id
                AND e.event_type='STAGE_COMPLETE' AND e.outcome='SUCCESS'
                AND e.server_timestamp<st.completed_at) AS ordered_events
           FROM session_stages st WHERE id=$1`, [stageId, key])).rows[0]!;
  async function exportStage(sessionId: string, stageId: string) {
    const output = (await research(`${root}/${run.id}/research.json`)).data;
    const raw = (output.sessions as SessionRawExport[]).find(entry => entry.session.id === sessionId);
    const stage = raw?.stages.find(item => item.id === stageId);
    assert.ok(stage);
    return { status: stage.status, startedAt: stage.startedAt, completedAt: stage.completedAt };
  }
  const healthy = await startLesson(participants[0]);
  const healthyKey = randomUUID();
  await call(complete(healthy), "POST", {}, 200, healthyKey);
  const healthyState = await stageEvidence(healthy, healthyKey);
  assert.equal(healthyState.status, "COMPLETED");
  assert.ok(healthyState.elapsed_us !== null && healthyState.elapsed_us >= 0);
  assert.equal(healthyState.ordered_events, true);

  const equal = await startLesson(participants[1]);
  const equalKey = randomUUID();
  await setSample(equal, 0);
  try {
    await call(complete(equal), "POST", {}, 200, equalKey);
    assert.deepEqual(await stageEvidence(equal, equalKey), {
      status: "COMPLETED", completed: true, elapsed_us: 0, successes: 1, receipt: 1, ordered_events: true,
    });
  } finally { await clearSample(); }

  const stageId = await startLesson(participants[2]);
  const key = randomUUID();
  const exportedBefore = await exportStage(participants[2].sessionId, stageId);
  const beforeConstraintFailure = await stageEvidence(stageId, key);
  const orderConstraintTrace = join(readGateDir, "completion-order-error");
  await writeFile(gate, JSON.stringify({ mode: "completion_order_constraint", stageId }));
  try {
    const response = await sendComplete(stageId, key);
    const failure = await response.json();
    assert.equal(response.status, 500);
    assert.equal(failure.error, "session_stage_complete_failed");
    assert.equal(response.headers.get("X-Operation-Recorded"), null);
    assert.equal(await readFile(orderConstraintTrace, "utf8"), "experiment_stage_transition_invalid");
    assert.deepEqual(await stageEvidence(stageId, key), beforeConstraintFailure);
    assert.deepEqual(await exportStage(participants[2].sessionId, stageId), exportedBefore);
  } finally { await clearSample(); }

  const rejected = [];
  try {
    // Keep the same key across all rejected requests and eventual recovery.
    for (const offsetUs of [-323323, -1, -1000, -100000, -1100000, 60000000]) {
      await setSample(stageId, offsetUs);
      const response = await sendComplete(stageId, key);
      const failure = await response.json();
      const stage = await stageEvidence(stageId, key);
      const constraint = await readFile(constraintTrace, "utf8").catch(() => null);
      console.log(JSON.stringify({ check: "stage-completion-clock", offsetUs, status: response.status,
        error: failure.error, sqlstate: constraint ? "23514" : null, constraint, stage }));
      assert.equal(response.status, 409);
      assert.equal(failure.error, "session_stage_cannot_complete");
      assert.equal(failure.status, "IN_PROGRESS");
      assert.equal(response.headers.get("X-Operation-Recorded"), null);
      assert.equal(constraint, null);
      assert.deepEqual(stage, {
        status: "IN_PROGRESS", completed: false, elapsed_us: null, successes: 0, receipt: 0, ordered_events: true,
      });
      assert.deepEqual(await exportStage(participants[2].sessionId, stageId), exportedBefore);
      const { data: flow } = await call(`/sessions/${participants[2].sessionId}/flow`);
      assert.equal(flow.currentStage.id, stageId);
      rejected.push({ offsetUs, status: response.status });
    }
  } finally { await clearSample(); }

  const path = complete(stageId);
  const lostResponse = async () => {
    const response = await sendComplete(stageId, key);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Operation-Recorded"), "true");
    await response.body?.cancel();
  };
  const blocker = await pool.connect();
  await blocker.query("BEGIN");
  try {
    const { rows: [holder] } = await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      ["LEARNER:" + participants[2].sessionId + ":" + key]);
    await setSample(stageId, -323323);
    const recovery = Promise.all([lostResponse(), call(path, "POST", {}, 200, key)]);
    void recovery.catch(() => undefined);
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const lock = await pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND wait_event='advisory'",
        [holder!.pid],
      );
      if (lock.rowCount) { waiting = true; break; }
      await sleep(20);
    }
    assert.ok(waiting, "the recovery request is waiting before sampling the clock");
    await clearSample();
    await blocker.query("COMMIT");
    const [, concurrent] = await recovery;
    const replay = await call(path, "POST", {}, 200, key);
    assert.equal(replay.response.headers.get("X-Operation-Replayed"), "true");
    assert.deepEqual(replay.data, concurrent.data);
  } finally {
    await clearSample();
    await blocker.query("ROLLBACK").catch(() => undefined);
    blocker.release();
  }
  const replay = await call(path, "POST", {}, 200, key);
  await call(path, "POST", {}, 409, randomUUID());
  const recovered = await stageEvidence(stageId, key);
  assert.ok(recovered.completed && recovered.ordered_events && recovered.elapsed_us !== null && recovered.elapsed_us >= 0);
  assert.equal(recovered.successes, 1);
  assert.equal(recovered.receipt, 1);
  const exportedAfter = await exportStage(participants[2].sessionId, stageId);
  assert.equal(exportedAfter.status, "COMPLETED");
  assert.equal(exportedAfter.startedAt, exportedBefore.startedAt);
  assert.equal(exportedAfter.completedAt, replay.data.completedAt);
  const deadlineChecks = [];
  for (const offsetUs of [-1, 0, 1]) {
    const { rows: [legacy] } = await pool.query<{ stage_id: string }>(
      `WITH owner AS (
          INSERT INTO sessions (status,started_at,protocol_key,participant_code,lesson_video_url,research_kit_definition_id,study_group,group_activity_seconds)
          VALUES ('IN_PROGRESS',clock_timestamp()-interval '2 minutes','STAGE1_6',$1,'/test.mp4',$2,'EXPERIMENTAL',1)
          RETURNING id
        ), stage AS (
          INSERT INTO session_stages (session_id,stage_type,order_index,status,started_at)
          SELECT id,'INTEGRATION_MAP',0,'IN_PROGRESS',clock_timestamp()-interval '1 minute' FROM owner
          RETURNING id
        )
        INSERT INTO maps (type,status,submitted_at,auto_submitted_at,session_stage_id,kit_definition_id)
        SELECT 'INTEGRATION','SUBMITTED',statement_timestamp()-interval '30 seconds',statement_timestamp()-interval '30 seconds',id,$2 FROM stage
        RETURNING session_stage_id AS stage_id`, ["TEST ONLY deadline " + randomUUID(), kitId],
    );
    const stage = legacy!.stage_id;
    await setSample(stage, offsetUs, "completion_deadline");
    try {
      const expected = offsetUs < 0 ? 409 : 200;
      const response = await research(complete(stage), "POST", {}, expected);
      if (expected === 409) assert.equal(response.data.error, "timed_incomplete");
      else assert.equal(response.data.status, "COMPLETED");
      const state = await stageEvidence(stage, randomUUID());
      assert.equal(state.completed, expected === 200);
      assert.equal(state.successes, expected === 200 ? 1 : 0);
      deadlineChecks.push({ offsetUs, status: response.response.status });
    } finally { await clearSample(); }
  }
  const report = {
    healthy: healthyState, equalityAccepted: true, rejected, recovered, replayed: true,
    exportConsistent: true, deadlineChecks,
    unrelatedConstraint: { status: 500, sqlstate: "23514", guard: "experiment_stage_transition_invalid" },
  };
  const output = verificationReportPath("invariants").replace(/invariants\.json$/, "stage-completion-clock.json");
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  console.log("Stage completion clock: exact offsets, event rollback, concurrent recovery, replay and research export PASS");
}

async function verifyRehearsalKbSkip(materialVersionId: string, kitId: string) {
  async function fixtureRun(label: string, rehearsal = true) {
    return (await research(root, "POST", {
      name: "TEST ONLY " + label, catalogVersionId: materialVersionId, plannedParticipants: 0,
      ...(rehearsal ? { runKind: "rehearsal" } : {}),
    }, 201)).data.id as string;
  }
  async function fixtureParticipant(runId: string, label: string) {
    return (await research(`${root}/${runId}/participants`, "POST", {
      participantLabel: "TEST ONLY " + label,
    }, 201)).data as { sessionId: string; issuedCode: string };
  }
  const skipRun = await fixtureRun("skip API");
  const skipped = await fixtureParticipant(skipRun, "skipped");
  const started = await fixtureParticipant(skipRun, "Kit-Build started");
  const normalRun = await fixtureRun("normal run", false);
  const ordinary = await fixtureParticipant(normalRun, "normal");
  const legacy = await fixtureParticipant(normalRun, "legacy skip");
  const racing = await fixtureParticipant(skipRun, "final submit race");
  assert.equal((await research(`${root}/${normalRun}`)).data.runKind, "normal");
  assert.equal((await research(`${root}/${skipRun}`)).data.runKind, "rehearsal");
  await assert.rejects(pool.query("UPDATE experiment_run_catalog SET run_kind='normal' WHERE run_id=$1", [skipRun]));
  await research(`${root}/${normalRun}/start`, "POST", {});


  await research(`${root}/${skipRun}/start`, "POST", {});
  async function verifyReissueDuringSave(runId: string, participant: typeof skipped, mapId: string, conceptId: string) {
    const before = (await call(`/maps/${mapId}`)).data;
    const blocker = await pool.connect();
    await blocker.query("BEGIN");
    await blocker.query(
      "SELECT * FROM experiment_participant_access WHERE session_id=$1 FOR UPDATE",
      [participant.sessionId],
    );
    const reissuePath = `${root}/${runId}/participants/${participant.sessionId}/code/reissue`;
    const requestKey = randomUUID();
    const body = { expectedCredentialGeneration: 1 };
    const rotation = research(reissuePath, "POST", body, 200, requestKey);
    const waiters = async () =>
      Number(
        (
          await pool.query(
            "SELECT count(*) n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%experiment_participant_access%' AND pid<>pg_backend_pid()",
          )
        ).rows[0].n,
      );
    try {
      for (let i = 0; i < 100 && (await waiters()) < 1; i++) await sleep(20);
      assert.ok((await waiters()) >= 1);
      const stale = call(
        `/concepts/${conceptId}/label`,
        "PATCH",
        { label: "TEST ONLY must not commit" },
        401,
      );
      for (let i = 0; i < 100 && (await waiters()) < 2; i++) await sleep(20);
      assert.ok((await waiters()) >= 2);
      await blocker.query("COMMIT");
      const re = (await rotation).data;
      await stale;
      assert.equal(re.sessionId, participant.sessionId);
      assert.equal(re.credentialGeneration, 2);
      const replay = (await research(reissuePath, "POST", body, 200, requestKey)).data;
      assert.equal(replay.sessionId, participant.sessionId);
      assert.equal(replay.credentialGeneration, 2);
      assert.equal(replay.codeDelivery, "NOT_REPLAYED");
      assert.equal(replay.issuedCode, null);
      const evidence = (await pool.query(
        `SELECT (SELECT count(*)::int FROM experiment_access_audit WHERE session_id=$1 AND action='REISSUE' AND outcome='SUCCESS') AS audits,
                (SELECT count(*)::int FROM experiment_access_operations WHERE session_id=$1 AND action='REISSUE') AS receipts,
                (SELECT count(*)::int FROM experiment_retired_credentials WHERE session_id=$1) AS retired`,
        [participant.sessionId],
      )).rows[0];
      assert.deepEqual(evidence, { audits: 1, receipts: 1, retired: 1 });
      await call("/me", "GET", undefined, 401, randomUUID(), participant.issuedCode);
      participant.issuedCode = re.issuedCode;
      assert.equal((await call("/me", "GET", undefined, 200, randomUUID(), participant.issuedCode)).data.sessionId,
        participant.sessionId);
      await call(`/maps/${mapId}`, "GET", undefined, 409, randomUUID(), participant.issuedCode);
      await claim(participant.issuedCode);
      const after = (await call(`/maps/${mapId}`)).data;
      assert.equal(after.id, mapId);
      assert.deepEqual(after.concepts, before.concepts);
      assert.deepEqual(after.links, before.links);
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
    }
  }
  async function verifyLessonCompletionAfterLockWait(sessionId: string, stageId: string) {
    const path = `/session-stages/${stageId}`;
    const key = randomUUID();
    const blocker = await pool.connect();
    try {
      // TEST ONLY: hold the receipt lock for one request on the guarded mock DB.
      // Publish a stage start with a later transaction timestamp while it waits.
      await blocker.query("BEGIN");
      const { rows: [owner] } = await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["LEARNER:" + sessionId + ":" + key]);
      const completion = call(path + "/complete", "POST", {}, 200, key).then(
        result => ({ result }),
        error => ({ error: error as Error }),
      );
      const waitingTransaction = async () =>
        (await pool.query<{ started: string }>(
          `SELECT xact_start::text AS started FROM pg_stat_activity
           WHERE $1 = ANY(pg_blocking_pids(pid)) AND wait_event = 'advisory'`,
          [owner!.pid],
        )).rows[0]?.started;
      let transactionStarted: string | undefined;
      for (let attempt = 0; attempt < 100; attempt++) {
        transactionStarted = await waitingTransaction();
        if (transactionStarted) break;
        await sleep(20);
      }
      assert.ok(transactionStarted, "completion transaction is waiting on its receipt lock");
      const started = await pool.query(
        "UPDATE session_stages SET status='IN_PROGRESS', started_at=now() WHERE id=$1 AND status='PENDING'",
        [stageId],
      );
      assert.equal(started.rowCount, 1);
      const { rows: [before] } = await pool.query<{ transaction_precedes_start: boolean; offset_ms: string }>(
        `SELECT $2::timestamptz < started_at AS transaction_precedes_start,
                 EXTRACT(EPOCH FROM (started_at - $2::timestamptz)) * 1000 AS offset_ms
           FROM session_stages WHERE id=$1 AND status='IN_PROGRESS'`,
        [stageId, transactionStarted],
      );
      assert.equal(before?.transaction_precedes_start, true);
      console.log("Lesson completion lock wait: transaction began " + before.offset_ms + " ms before stage start");
      await blocker.query("COMMIT");
      const outcome = await completion;
      if ("error" in outcome) throw outcome.error;
      assert.equal(outcome.result.data.status, "COMPLETED");
      assert.equal(outcome.result.data.logSaved, true);
      const { rows: [after] } = await pool.query<{ valid: boolean; events: number }>(
        `SELECT completed_at >= started_at AS valid,
                 (SELECT count(*)::int FROM research_events e
                  WHERE e.stage_id=st.id AND e.event_type='STAGE_COMPLETE' AND e.outcome='SUCCESS') AS events
           FROM session_stages st WHERE id=$1 AND status='COMPLETED'`,
        [stageId],
      );
      assert.deepEqual(after, { valid: true, events: 1 });
      console.log("Lesson completion lock wait: ordered timestamps, one successful STAGE_COMPLETE");
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
    }
  }
  async function prepareScratch(participant: typeof skipped, rotateInRun?: string) {
    await claim(participant.issuedCode);
    const path = `/sessions/${participant.sessionId}/flow`;
    const before = (await call(path)).data;
    const stage = (type: string) => before.stages.find((entry: { stageType: string }) => entry.stageType === type).id as string;
    await call(`/sessions/${participant.sessionId}/start`, "POST", {});
    if (participant === skipped) {
      await verifyLessonCompletionAfterLockWait(participant.sessionId, stage("LESSON"));
    } else {
      await call(`/session-stages/${stage("LESSON")}/start`, "POST", {});
      await call(`/session-stages/${stage("LESSON")}/complete`, "POST", {});
    }
    await call(`/session-stages/${stage("PRIOR_MAP")}/start`, "POST", {});
    const sb = (await call(`/session-stages/${stage("PRIOR_MAP")}/prior-map`, "POST", {}, 201)).data.id as string;
    const first = (await call(`/maps/${sb}/concepts`, "POST", {
      label: "TEST ONLY parity source", positionX: 100, positionY: 100,
    }, 201)).data.id as string;
    const second = (await call(`/maps/${sb}/concepts`, "POST", {
      label: "TEST ONLY parity target", positionX: 350, positionY: 100,
    }, 201)).data.id as string;
    await call(`/maps/${sb}/links`, "POST", {
      sourceConceptId: first, targetConceptId: second, label: "TEST ONLY parity relation",
    }, 201);
    if (rotateInRun) await verifyReissueDuringSave(rotateInRun, participant, sb, first);
    await call(`/maps/${sb}/submit`, "POST", {});
    const { rows: [submission] } = await pool.query<{ valid: boolean }>(
      `SELECT st.completed_at = m.submitted_at AND st.started_at <= m.submitted_at AS valid
         FROM maps m JOIN session_stages st ON st.id=m.session_stage_id
         WHERE m.id=$1 AND m.status='SUBMITTED' AND st.status='COMPLETED'`,
      [sb],
    );
    assert.equal(submission?.valid, true);
    return { path, sb, kb: stage("KB_MAP"), integration: stage("INTEGRATION_MAP") };
  }
  async function openDraft(kb: string) {
    await call(`/session-stages/${kb}/start`, "POST", {});
    return (await call(`/kits/${kitId}/kb-map`, "POST", { sessionStageId: kb }, 201)).data.id as string;
  }
  const normal = await prepareScratch(ordinary, normalRun);
  const normalKbMap = await openDraft(normal.kb);
  const normalHeaders = { ...extra, Authorization: "Bearer " + auth, "Content-Type": "application/json" };
  assert.equal((await call(normal.path)).data.canSkipKitBuild, false);
  await call(`/session-stages/${normal.kb}/skip-rehearsal-kb`, "POST", { requestKey: randomUUID() }, 404);

  // Reproduce a record written by the previous migration on a normal run.
  // Restore current function definitions before committing the synthetic fixture.
  const old = await prepareScratch(legacy);
  const previousMigration = await readFile("migrations/1791270000000_add_rehearsal_kb_skips.js", "utf8");
  const legacyDb = await pool.connect();
  try {
    await legacyDb.query("BEGIN");
    const names = ["experiment_rehearsal_kb_skip_insert_guard", "experiment_rehearsal_kb_skip_commit_guard", "experiment_stage_guard"];
    const current = [];
    for (const name of names) {
      current.push((await legacyDb.query("SELECT pg_get_functiondef($1::regprocedure) AS definition", [name + "()"])).rows[0].definition);
      const definition = previousMigration.match(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION ${name}\\(\\)[\\s\\S]*?END \\$\\$;`))?.[0];
      assert.ok(definition);
      await legacyDb.query(definition.replace(/^CREATE (?!OR REPLACE )/, "CREATE OR REPLACE "));
    }
    await legacyDb.query(
      "INSERT INTO experiment_rehearsal_kb_skips(stage_id,request_key) VALUES($1,$2)", [old.kb, randomUUID()],
    );
    await legacyDb.query(
      `UPDATE session_stages SET status='COMPLETED', started_at=k.skipped_at, completed_at=k.skipped_at
       FROM experiment_rehearsal_kb_skips k WHERE session_stages.id=k.stage_id AND k.stage_id=$1`, [old.kb],
    );
    await legacyDb.query("SET CONSTRAINTS experiment_rehearsal_kb_skip_commit IMMEDIATE");
    for (const definition of current) await legacyDb.query(definition);
    await legacyDb.query("COMMIT");
  } finally {
    await legacyDb.query("ROLLBACK");
    legacyDb.release();
  }

  const alreadyStarted = await prepareScratch(started, skipRun);
  assert.equal((await call(alreadyStarted.path)).data.canSkipKitBuild, false);
  await call(`/session-stages/${alreadyStarted.kb}/skip-rehearsal-kb`, "POST", { requestKey: randomUUID() }, 409);
  await call(`/session-stages/${alreadyStarted.kb}/start`, "POST", {});
  await call(`/session-stages/${alreadyStarted.kb}/skip-rehearsal-kb`, "POST", { requestKey: randomUUID() }, 409);
  await call(`/session-stages/${alreadyStarted.kb}/complete`, "POST", {}, 409);
  const submittedKbMap = await openDraft(alreadyStarted.kb);
  assert.equal((await pool.query(
    "SELECT 1 FROM experiment_rehearsal_kb_skips WHERE stage_id=$1", [alreadyStarted.kb],
  )).rowCount, 0);

  async function placeMatchingKit(mapId: string) {
    const nodes = new Map<string, string>();
    for (const part of (await pool.query(
      "SELECT id,source_concept_id AS source FROM kit_concept_items WHERE kit_definition_id=$1 ORDER BY id", [kitId],
    )).rows) {
      const node = (await call(`/maps/${mapId}/kit-concepts/${part.id}/import`, "POST", {
        positionX: 100 + nodes.size * 250, positionY: 100,
      }, 201)).data;
      nodes.set(part.source, node.id);
    }
    const link = (await pool.query(
      `SELECT i.id,l.source_concept_id AS source,l.target_concept_id AS target
       FROM kit_link_items i JOIN links l ON l.id=i.source_link_id WHERE i.kit_definition_id=$1`, [kitId],
    )).rows[0];
    await call(`/maps/${mapId}/kit-links/${link.id}`, "POST", {
      sourceConceptId: nodes.get(link.source), targetConceptId: nodes.get(link.target),
    }, 201);
    assert.equal((await call(`/maps/${mapId}/kit-feedback`)).data.matched, true);
  }
  async function finishMatchingPath(participant: typeof ordinary, flow: typeof normal, kbMapId: string) {
    await claim(participant.issuedCode);
    await placeMatchingKit(kbMapId);
    await call(`/maps/${kbMapId}/submit`, "POST", {});
    await call(`/session-stages/${flow.integration}/start`, "POST", {});
    const integration = (await call(
      `/session-stages/${flow.integration}/integration-map`, "POST", undefined, 201,
    )).data.id as string;
    const integrationMap = (await call(`/maps/${integration}`)).data;
    if (!integrationMap.kitDefinitionId)
      await call(`/maps/${integration}/kit-definition`, "PATCH", { kitDefinitionId: kitId });
    assert.equal((await call(`/sessions/${participant.sessionId}/integration-kb-reference`)).data.mapId, kbMapId);
    await call(`/maps/${integration}/concepts`, "POST", {
      label: "TEST ONLY integrated parity", positionX: 150, positionY: 150,
    }, 201);
    await call(`/maps/${integration}/submit`, "POST", {});
    await call(`/session-stages/${flow.integration}/complete`, "POST", {});
    assert.equal((await call(flow.path)).data.session.status, "COMPLETED");
    const maps = (await call(`/sessions/${participant.sessionId}/completed-maps`)).data.maps;
    assert.deepEqual(Object.fromEntries(maps.map(
      (map: { mapType: string; status: string }) => [map.mapType, map.status],
    )), { PRIOR: "submitted", KB: "submitted", INTEGRATION: "submitted" });
    return integration;
  }
  const rehearsalIntegration = await finishMatchingPath(started, alreadyStarted, submittedKbMap);
  const normalIntegration = await finishMatchingPath(ordinary, normal, normalKbMap);
  const race = await prepareScratch(racing);
  const raceMap = await openDraft(race.kb);
  await placeMatchingKit(raceMap);
  const movable = (await call(`/maps/${raceMap}`)).data.concepts[0];
  const newX = movable.positionX + 17;
  const [submitRace, skipRace, saveRace] = await Promise.all([
    call(`/maps/${raceMap}/submit`, "POST", {}, [200, 409, 404]),
    call(`/session-stages/${race.kb}/skip-rehearsal-kb`, "POST", { requestKey: randomUUID() }, [200, 409]),
    call(`/concepts/${movable.id}/position`, "PATCH", {
      positionX: newX, positionY: movable.positionY,
    }, [200, 404, 409]),
  ]);
  assert.equal([submitRace, skipRace].filter(({ response }) => response.ok).length, 1);
  const position = (await pool.query(
    "SELECT position_x, position_y FROM concepts WHERE id=$1", [movable.id],
  )).rows[0];
  assert.deepEqual(position, {
    position_x: saveRace.response.ok ? newX : movable.positionX,
    position_y: movable.positionY,
  });
  const finalWon = submitRace.response.ok;
  const raceState = (await pool.query(
    `SELECT m.status, EXISTS(SELECT 1 FROM experiment_rehearsal_kb_skips WHERE draft_map_id=m.id) AS skipped
     FROM maps m WHERE m.id=$1`, [raceMap],
  )).rows[0];
  assert.deepEqual(raceState, {status: finalWon ? "SUBMITTED" : "DRAFT", skipped: !finalWon});

  const target = await prepareScratch(skipped);
  const draftId = await openDraft(target.kb);
  const part = (await pool.query<{ id: string }>(
    "SELECT id FROM kit_concept_items WHERE kit_definition_id=$1 ORDER BY id LIMIT 1", [kitId],
  )).rows[0]!;
  const draftConcept = (await call(`/maps/${draftId}/kit-concepts/${part.id}/import`, "POST", {
    positionX: 230, positionY: 170,
  }, 201)).data.id as string;
  assert.equal((await call(target.path)).data.canSkipKitBuild, true);
  await call(`/session-stages/${normal.kb}/skip-rehearsal-kb`, "POST", { requestKey: randomUUID() }, 404);
  await assert.rejects(pool.query(
    "INSERT INTO experiment_rehearsal_kb_skips (stage_id, request_key, draft_map_id) VALUES ($1,$2,$3)",
    [target.kb, randomUUID(), draftId],
  ), /rehearsal_skip_progress_mismatch/);
  await assert.rejects(pool.query(
    "UPDATE session_stages SET status='COMPLETED', completed_at=now() WHERE id=$1", [target.kb],
  ), /experiment_stage_transition_invalid/);
  if (process.env.VERIFY_MARKERLESS_REHEARSAL_KB === "1") {
    await verifyMarkerlessRehearsalSkip({
      session: skipped.sessionId, stage: target.kb, draft: draftId, normalStage: normal.kb, normalHeaders,
      headers: { ...extra, Authorization: "Bearer " + auth, "Content-Type": "application/json" },
    });
  }
  const skip = `/session-stages/${target.kb}/skip-rehearsal-kb`;
  const key = randomUUID();
  const [discarded, sameKey, otherKey] = await Promise.all([
    fetch(base + "/api" + skip, {
      method: "POST",
      headers: { ...extra, Authorization: "Bearer " + auth, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
      body: JSON.stringify({ requestKey: key }),
    }),
    call(skip, "POST", { requestKey: key }),
    call(skip, "POST", { requestKey: randomUUID() }),
  ]);
  assert.equal(discarded.status, 200);
  await discarded.body?.cancel();
  assert.deepEqual(sameKey.data, { kitBuildSkipped: true });
  assert.deepEqual(otherKey.data, sameKey.data);
  assert.deepEqual((await call(skip, "POST", { requestKey: key })).data, sameKey.data);
  const skipDevice = extra;
  extra = { ...skipDevice, "X-Experiment-Generation": String(Number(skipDevice["X-Experiment-Generation"]) - 1) };
  try {
    assert.equal((await call(skip, "POST", { requestKey: key }, 409)).data.error, "experiment_client_stale");
  } finally {
    extra = skipDevice;
  }
  await claim(ordinary.issuedCode);
  await call(skip, "POST", { requestKey: key }, 404);
  await call(`/session-stages/${normal.kb}/skip-rehearsal-kb`, "POST", { requestKey: key }, 404);
  await claim(skipped.issuedCode);
  console.log("KB skip replay: discarded response, same and different keys, stale generation, foreign Session, and save/submit collision PASS");
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") {
    const selectedPath = process.env.VERIFY_REHEARSAL_BROWSER_PATH;
    assert.ok(!selectedPath || !process.env.GITHUB_ACTIONS, "CI verifies both rehearsal browser paths");
    const paths = ["submit", "skip"].filter(path => !selectedPath || selectedPath === path);
    assert.ok(paths.length, "Unknown rehearsal browser path");
    const browserResults: { path: string; code: unknown }[] = [];
    for (const path of paths) {
      const child = spawn(process.execPath, [process.env.npm_execpath!, "run", "test:experiment-learner-browser"], {
        cwd: "../frontend",
        env: { ...process.env, API_BASE_URL: base,
          VERIFY_REHEARSAL_KB_SUBMIT_BROWSER: path === "submit" ? "1" : "0",
          VERIFY_REHEARSAL_KB_SKIP_BROWSER: path === "skip" ? "1" : "0",
          EXPERIMENT_BROWSER_MATERIAL: materialVersionId,
          EXPERIMENT_PRACTICE_OBSERVATION_TIMESTAMP: new Date().toISOString() },
        stdio: "inherit", windowsHide: true,
      });
      browserResults.push({ path, code: (await once(child, "exit"))[0] });
    }
    console.log("Rehearsal integration browser exits:", JSON.stringify(browserResults));
    assert.deepEqual(browserResults, paths.map(path => ({ path, code: 0 })));
  }

  await restartApi();
  await claim(legacy.issuedCode);
  const legacyFlow = (await call(old.path)).data;
  assert.equal(legacyFlow.kitBuildSkipped, true);
  assert.equal(legacyFlow.currentStage.id, old.integration);
  await call(`/session-stages/${old.integration}/start`, "POST", {});
  await call(`/session-stages/${old.integration}/integration-map`, "POST", undefined, 201);
  await research(`/research/sessions/${legacy.sessionId}/export`, "GET", undefined, 404);
  await claim(skipped.issuedCode);
  const resumed = (await call(target.path)).data;
  assert.equal(resumed.kitBuildSkipped, true);
  assert.equal(resumed.currentStage.id, target.integration);
  await call(skip, "POST", { requestKey: key });
  await call(`/session-stages/${target.integration}/start`, "POST", {});
  const completedMapsPath = `/sessions/${skipped.sessionId}/completed-maps`;
  await call(completedMapsPath, "GET", undefined, 404);
  await call(completedMapsPath + "/PRIOR", "GET", undefined, 404);
  const integrationPath = `/session-stages/${target.integration}/integration-map`;
  const repeated = await Promise.all([
    call(integrationPath, "POST", undefined, [200, 201]),
    call(integrationPath, "POST", undefined, [200, 201]),
  ]);
  assert.equal(repeated.filter(({ response }) => response.status === 201).length, 1);
  const created = repeated[0].data;
  assert.ok(repeated.every(({ data }) => data.id === created.id));
  await waitPastOldIntegrationDeadline(target.integration);
  await call(`/session-stages/${target.integration}/start`, "POST", {});
  assert.equal((await call(target.path)).data.currentMapAutoSubmittedAt, null);
  assert.equal((await call(`/maps/${created.id}`)).data.kitDefinitionId, kitId);
  const reference = `/sessions/${skipped.sessionId}/integration-`;
  assert.equal((await call(reference + "prior-reference")).data.mapId, target.sb);
  assert.equal((await call(reference + "kb-reference", "GET", undefined, 404)).data.error, "integration_kb_reference_skipped");
  await call(`/maps/${created.id}/concepts`, "POST", {
    label: "TEST ONLY after skip", positionX: 150, positionY: 150,
  }, 201);
  await undo(created.id);
  await undo(created.id, "REDO");
  await call(`/maps/${created.id}/submit`, "POST", {});
  await call(`/session-stages/${target.integration}/complete`, "POST", {});
  assert.equal((await call(target.path)).data.session.status, "COMPLETED");
  const completedMaps = await call(completedMapsPath);
  assert.equal(completedMaps.response.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.fromEntries(completedMaps.data.maps.map(
    (map: { mapType: string; status: string }) => [map.mapType, map.status],
  )), { PRIOR: "submitted", KB: "skipped", INTEGRATION: "submitted" });
  assert.ok(!JSON.stringify(completedMaps.data).includes(draftId));
  await call(completedMapsPath + "/KB", "GET", undefined, 404);
  await call(completedMapsPath + "/GOAL", "GET", undefined, 404);
  assert.equal((await call(completedMapsPath + "/PRIOR")).data.mapId, target.sb);
  const completedIntegrationPath = completedMapsPath + "/INTEGRATION";
  const submittedIntegration = (await call(completedIntegrationPath)).data;
  assert.equal(submittedIntegration.mapId, created.id);
  await call(`/maps/${created.id}/concepts`, "POST", { label: "TEST ONLY disallowed edit", positionX: 0, positionY: 0 }, 404);
  await call(`/maps/${created.id}/submit`, "POST", {}, 404);
  assert.deepEqual((await call(completedIntegrationPath)).data, submittedIntegration);

  const owningHeaders = extra;
  extra = { ...owningHeaders, "X-Experiment-Client": randomBytes(32).toString("base64url") };
  assert.equal((await call(completedIntegrationPath, "GET", undefined, 409)).data.error, "experiment_client_stale");
  extra = { ...owningHeaders, "X-Experiment-Generation": String(Number(owningHeaders["X-Experiment-Generation"]) - 1) };
  assert.equal((await call(completedIntegrationPath, "GET", undefined, 409)).data.error, "experiment_client_stale");
  await claim(started.issuedCode);
  await call(completedMapsPath, "GET", undefined, 404);
  await call(completedIntegrationPath, "GET", undefined, 404);
  await claim(skipped.issuedCode);
  console.log("Completed map API: submitted scope, skip draft, writes, other learner, device and generation PASS");

  const counts = (await pool.query(
    `SELECT
       (SELECT count(*)::int FROM experiment_rehearsal_kb_skips WHERE stage_id=$1) AS skips,
       (SELECT count(*)::int FROM maps WHERE id=$4 AND session_stage_id=$1 AND status='DRAFT' AND submitted_at IS NULL) AS kb_maps,
       (SELECT count(*)::int FROM maps WHERE session_stage_id=$2 AND status='SUBMITTED') AS integrations,
       (SELECT count(*)::int FROM research_events WHERE stage_id=$1 AND event_type='STAGE_COMPLETE') AS kb_events,
       (SELECT count(*)::int FROM research_events WHERE session_id=$3) AS retained_events`,
    [target.kb, target.integration, skipped.sessionId, draftId],
  )).rows[0];
  assert.deepEqual({ ...counts, retained_events: counts.retained_events > 0 },
    { skips: 1, kb_maps: 1, integrations: 1, kb_events: 0, retained_events: true });
  const output = (await research(`${root}/${skipRun}/research.json`)).data;
  const rehearsalIds = [skipped.sessionId, started.sessionId, racing.sessionId].sort();
  const selectedIds = [...rehearsalIds, ordinary.sessionId].sort();
  const sessions: SessionRawExport[] = output.sessions;
  assert.equal(output.run.integrationDeadlineMode, "manual_only");
  assert.equal(output.run.runKind, "rehearsal");
  assert.equal(output.run.registeredSessions, 3);
  assert.deepEqual(sessions.map((entry) => entry.session.id).sort(), rehearsalIds);
  for (const entry of sessions) {
    assert.equal(entry.experiment?.runKind, "rehearsal");
    assert.equal(entry.experiment?.runId, skipRun);
    const wasSkipped = entry.session.id === skipped.sessionId ||
      (entry.session.id === racing.sessionId && !finalWon);
    assert.equal(entry.experiment?.kbSkipped, wasSkipped);
    const kbMap = entry.maps.find((map) => map.type === "KB");
    assert.equal(kbMap?.status, wasSkipped ? "DRAFT" : "SUBMITTED");
    assert.equal(kbMap?.submittedAt === null, wasSkipped);
  }
  const normalOutput = (await research(`${root}/${normalRun}/research.json`)).data;
  assert.deepEqual(normalOutput.sessions.map((entry: SessionRawExport) => entry.session.id),
    [ordinary.sessionId]);
  assert.equal(normalOutput.run.runKind, "normal");
  assert.equal(normalOutput.run.registeredSessions, 1);
  assert.equal(normalOutput.sessions[0].experiment.kbSkipped, false);
  const matchingNormal: SessionRawExport = normalOutput.sessions[0];
  const matchingRehearsal = sessions.find((session) => session.session.id === started.sessionId)!;
  const skippedSession = sessions.find((session) => session.session.id === skipped.sessionId)!;
  const skippedKbMap = skippedSession.maps.find((map) => map.id === draftId)!;
  const savedDraftConcept = (skippedKbMap.concepts as Array<Record<string, unknown>>)
    .find((concept) => concept.id === draftConcept);
  assert.equal(savedDraftConcept?.positionX, 230);
  assert.equal(savedDraftConcept?.positionY, 170);
  type ExportElement = Record<string, unknown> & { provenance: { relationType: string }[] };
  function savedShape(map: Record<string, unknown>) {
    const concepts = new Map((map.concepts as ExportElement[]).map((concept) => [
      concept.id,
      [concept.label, concept.positionX, concept.positionY, concept.provenance.map((p) => p.relationType).sort()],
    ]));
    return {
      concepts: [...concepts.values()].map((entry) => JSON.stringify(entry)).sort(),
      links: (map.links as ExportElement[]).map((link) => JSON.stringify([
        link.label, concepts.get(link.sourceConceptId), concepts.get(link.targetConceptId),
        link.labelPositionX, link.labelPositionY, link.provenance.map((p) => p.relationType).sort(),
      ])).sort(),
    };
  }
  for (const kind of ["PRIOR", "KB", "INTEGRATION"]) {
    const ordinaryMap = matchingNormal.maps.find((map) => map.type === kind)!;
    const rehearsalMap = matchingRehearsal.maps.find((map) => map.type === kind)!;
    assert.deepEqual(savedShape(ordinaryMap), savedShape(rehearsalMap), kind + " graph and provenance parity");
    assert.equal(ordinaryMap.status, "SUBMITTED");
    assert.equal(rehearsalMap.status, "SUBMITTED");
  }
  assert.deepEqual(
    savedShape(skippedSession.maps.find((map) => map.type === "PRIOR")!),
    savedShape(matchingNormal.maps.find((map) => map.type === "PRIOR")!),
  );
  const parityCases = [
    { route: "N", runId: normalRun, entry: matchingNormal, kb: normalKbMap, integration: normalIntegration },
    { route: "R1", runId: skipRun, entry: matchingRehearsal, kb: submittedKbMap, integration: rehearsalIntegration },
    { route: "R2", runId: skipRun, entry: skippedSession, kb: draftId, integration: created.id as string },
  ];
  const submissionEvidence = [];
  for (const { route, runId, entry, kb, integration } of parityCases) {
    const state = entry.integrationStates!;
    const result = state.submission;
    const map = entry.maps.find((item) => item.id === integration)!;
    assert.equal(entry.experiment?.runId, runId);
    assert.equal(entry.experiment?.materialVersionId, matchingNormal.experiment?.materialVersionId);
    assert.equal(entry.session.status, "COMPLETED");
    assert.deepEqual(entry.stages.map((stage) => [stage.stageType, stage.status]), [
      ["LESSON", "COMPLETED"], ["PRIOR_MAP", "COMPLETED"],
      ["KB_MAP", "COMPLETED"], ["INTEGRATION_MAP", "COMPLETED"],
    ]);
    assert.equal(state.mapId, integration);
    assert.equal(result.state?.mapId, integration);
    assert.equal(result.status, "AVAILABLE");
    assert.equal(result.eventType, "MAP_SUBMIT");
    assert.equal(result.submittedAt, map.submittedAt);
    assert.equal(map.autoSubmittedAt, null);
    const event = (await pool.query(
      `SELECT event_id AS "id", server_timestamp AS "timestamp" FROM research_events
       WHERE session_id=$1 AND map_id=$2 AND event_type='MAP_SUBMIT' AND outcome='SUCCESS'`,
      [entry.session.id, integration],
    )).rows;
    assert.equal(event.length, 1);
    assert.equal(result.eventId, event[0].id);
    assert.equal(result.serverTimestamp, event[0].timestamp.toISOString());
    assert.ok(Date.parse(result.submittedAt!) <= Date.parse(result.serverTimestamp!));
    submissionEvidence.push({
      route, runId, sessionId: entry.session.id, kbMapId: kb, integrationMapId: integration,
      sbMapId: entry.maps.find((item) => item.type === "PRIOR")!.id,
      kbStatus: entry.maps.find((item) => item.id === kb)!.status,
      kbSkipped: entry.experiment?.kbSkipped,
      submittedAt: result.submittedAt, eventId: result.eventId, eventType: result.eventType,
    });
  }
  for (const sessionId of [skipped.sessionId, started.sessionId, ordinary.sessionId]) {
    const raw: SessionRawExport = (await research(`/research/sessions/${sessionId}/export`)).data;
    const path = `/research/stage1/sessions/${sessionId}`;
    const analysis = (await research(path + "/analysis")).data;
    assert.equal(raw.session.id, sessionId);
    assert.equal(raw.experiment?.kbSkipped, sessionId === skipped.sessionId);
    assert.deepEqual(analysis.integrationStates, raw.integrationStates);
    if (sessionId === skipped.sessionId) {
      assert.equal(raw.integrationStates?.submission.status, "AVAILABLE");
      const integration = raw.maps.find((map) => map.id === created.id);
      assert.ok(integration && Array.isArray(integration.operationLogs));
      const history = (await research(
        `${path}/maps/${created.id}/history?sequenceNumber=${integration.operationLogs.length}`,
      )).data;
      assert.equal(history.status, "REPLAYABLE");
      assert.deepEqual(history.afterState, raw.integrationStates.submission.state);
    }
    for (const suffix of ["map-states.csv", "operations.csv"]) {
      const response = await fetch(base + "/api" + path + "/" + suffix, { headers: { Authorization: "Bearer " + researcher } });
      assert.equal(response.status, 200);
      const rows = parse(await response.text(), { columns: true, bom: true }) as Record<string, string>[];
      assert.ok(rows.length > 0 && rows.every(row => row.sessionId === sessionId));
    }
    // Both run kinds retain the same existing protocol restrictions.
    await research(`/research/sessions/${sessionId}/events`, "GET", undefined, 404);
    await research(path + "/survey-answers.csv", "GET", undefined, 409);
  }
  const listIds = async (scope = ""): Promise<string[]> =>
    (await research("/research/stage1/sessions" + scope)).data.sessions
      .map((entry: { id: string }) => entry.id).sort();
  const included = await listIds();
  assert.ok(included.includes(ordinary.sessionId));
  assert.ok([skipped, started, racing, legacy].every(({sessionId}) => !included.includes(sessionId)));
  assert.deepEqual(await listIds(`?runId=${skipRun}`), rehearsalIds);
  assert.deepEqual(await listIds(`?runId=${normalRun}`), [ordinary.sessionId]);
  assert.deepEqual(await listIds(`?runId=${normalRun}&runId=${skipRun}`), selectedIds);
  const headers = { Authorization: "Bearer " + researcher };
  const csv = await fetch(base + `/api${root}/${skipRun}/research.csv`, { headers });
  assert.equal(csv.status, 200);
  const csvRows = parse(await csv.text(), { columns: true, bom: true }) as Record<string, string>[];
  assert.deepEqual([...new Set(csvRows.map(row => row.sessionId))].sort(), rehearsalIds);
  const skippedKb = csvRows.find(row => row.mapId === draftId && row.point === "SAVED_AT_READ");
  assert.equal(skippedKb?.mapStatus, "DRAFT");
  assert.equal(skippedKb?.reason, "KB_SKIPPED");
  assert.equal(skippedKb?.mapSubmittedAt, "");
  assert.equal(csvRows.find(row => row.mapId === submittedKbMap)?.mapStatus, "SUBMITTED");
  const submission = csvRows.find(row => row.mapId === created.id && row.point === "ACCEPTED_SUBMISSION");
  assert.equal(submission?.status, "AVAILABLE");
  assert.deepEqual(JSON.parse(submission.state!), sessions.find(entry =>
    entry.session.id === skipped.sessionId)?.integrationStates?.submission.state);
  const xlsx = await fetch(base + `/api${root}/${skipRun}/research.xlsx`, { headers });
  assert.equal(xlsx.status, 200);
  const workbook = Buffer.from(await xlsx.arrayBuffer());
  await assertWorkbookApiConsistency(workbook, skipRun, sessions);
  await assertPracticeLabelsAbsentFromWorkbook(workbook, [ordinary.sessionId, legacy.sessionId, skipped.issuedCode]);
  await checkRehearsalOperationWorkbook({
    pool, base, researcher, runId: skipRun, learner: skipped.issuedCode,
    submittedSessionId: started.sessionId, skippedSessionId: skipped.sessionId,
    submittedMapId: submittedKbMap,
  });
  const sessionIds = [...selectedIds, legacy.sessionId];
  const eventSessions = (rows: { session_id: string }[]) =>
    [...new Set(rows.map(event => event.session_id))].sort();
  const filters = parseFilters({ sessionIds });
  assert.ok(filters);
  const exportedEvents = await pool.query(extractionQuery(filters));
  assert.deepEqual(eventSessions(exportedEvents.rows), selectedIds);
  assert.equal(parseFilters({ runIds: [] }), null);
  assert.equal(parseFilters({ runIds: [skipRun, "not-a-run"] }), null);
  const defaults = parseFilters({});
  assert.ok(defaults);
  const unscoped = extractionQuery(defaults);
  const defaultIds = await pool.query(
    `SELECT DISTINCT session_id FROM (${unscoped.text}) e WHERE session_id = ANY($1::uuid[])`,
    [sessionIds],
  );
  assert.deepEqual(eventSessions(defaultIds.rows), [ordinary.sessionId]);
  for (const query of ["runId=invalid", "runId=", `runIds=${skipRun}`, `runId[]=${skipRun}`]) {
    await research("/research/stage1/sessions?" + query, "GET", undefined, 400);
  }
  for (const [selection, expected] of [
    [{ sessionIds }, selectedIds],
    [{ runIds: [skipRun] }, rehearsalIds],
    [{ runIds: [normalRun, skipRun] }, selectedIds],
    [{ runIds: [normalRun], sessionIds }, [ordinary.sessionId]],
  ] as const) {
    const job = (await research("/research/event-exports", "POST", { filters: selection }, 201)).data;
    const eventPath = `/research/event-exports/${job.exportId}`;
    try {
      const { events, event_count } = (await research(eventPath + "/events.json")).data;
      assert.equal(event_count, exportedEvents.rows.filter(row =>
        (expected as readonly string[]).includes(row.session_id)).length);
      assert.deepEqual(eventSessions(events), expected);
      const zip = await fetch(base + "/api" + eventPath + "/bundle.zip", { headers });
      assert.equal(zip.status, 200);
      const archive = await unzip(Buffer.from(await zip.arrayBuffer()));
      const eventCsv = archive.get("events.csv");
      assert.ok(eventCsv);
      const records = parse(eventCsv, { columns: true, bom: true }) as { session_id: string }[];
      assert.equal(records.length, event_count);
      assert.deepEqual(eventSessions(records), expected);
    } finally {
      await research(eventPath, "DELETE", undefined, 200);
    }
  }
  for (const [runId, participant] of [[normalRun, ordinary], [skipRun, started]] as const) {
    const reissue = `${root}/${runId}/participants/${participant.sessionId}/code/reissue`;
    const exportPath = `/research/sessions/${participant.sessionId}/export`;
    const before = (await research(exportPath)).data as SessionRawExport;
    const reissues = await Promise.all([randomUUID(), randomUUID()].map((key) =>
      call(reissue, "POST", { expectedCredentialGeneration: 2 }, [200, 409], key, researcher),
    ));
    assert.deepEqual(reissues.map(({ response }) => response.status).sort(), [200, 409]);
    const rotated = reissues.find(({ response }) => response.ok)!.data;
    assert.equal(rotated.sessionId, participant.sessionId);
    assert.equal(rotated.credentialGeneration, 3);
    assert.equal(reissues.find(({ response }) => !response.ok)!.data.issuedCode, undefined);
    await call("/me", "GET", undefined, 401, randomUUID(), participant.issuedCode);
    await claim(rotated.issuedCode);
    await call(`/sessions/${participant.sessionId}/completed-maps/INTEGRATION`);
    const after = (await research(exportPath)).data as SessionRawExport;
    assert.deepEqual(after.session, before.session);
    assert.deepEqual(after.stages, before.stages);
    assert.deepEqual(after.maps, before.maps);
    assert.deepEqual(after.integrationStates, before.integrationStates);
    assert.ok(!JSON.stringify(after).includes(rotated.issuedCode));
    await research(`${root}/${runId}/end`, "POST", { confirmed: true });
    assert.equal((await research(`${root}/${runId}`)).data.state, "ENDED");
    await research(reissue, "POST", { expectedCredentialGeneration: 3 }, 404);
    assert.deepEqual((await research(exportPath)).data.integrationStates, after.integrationStates);
  }
  await writeFile(verificationReportPath("invariants").replace(/invariants\.json$/, "three-route-submission.json"),
    JSON.stringify({ syntheticOnly: true, routes: submissionEvidence }, null, 2) + "\n");
  const record = (await pool.query(
    "SELECT stage_id, skipped_at, actor_type FROM experiment_rehearsal_kb_skips WHERE stage_id=$1", [target.kb],
  )).rows[0];
  console.log(JSON.stringify({ check: "rehearsal-kb-skip", syntheticOnly: true, record, ...counts }));
}

learnerVerification: try {
  await waitForApi();
  process.env.STAGE1_EXPERIMENT_LEARNER_PREVIEW = enabledVerification ? "0" : "1";
  process.env.STAGE1_EXPERIMENT_LEARNER_ENABLED = enabledVerification ? "1" : "0";
  await initializeExperimentPreview(pool);
  let failedStatus = 200,
    failedBody: unknown;
  const proof = {
    sessionId: randomUUID(),
    runId: randomUUID(),
    kitId: randomUUID(),
    credentialHash: "0".repeat(64),
    credentialGeneration: 1,
  };
  const response = {
    locals: {
      principal: {
        role: "learner",
        sessionId: proof.sessionId,
        kitId: proof.kitId,
        experiment: proof,
      },
    },
    status(value: number) {
      failedStatus = value;
      return this;
    },
    json(value: unknown) {
      failedBody = value;
      return this;
    },
  };
  const failedPool = {
    connect: async () => ({
      query: async () => {
        throw new Error("TEST ONLY private DB lookup fault");
      },
      release() {
        /* fake DB resource */
      },
    }),
  };
  assert.equal(
    await validateExperimentRequest(
      failedPool as unknown as Pool,
      {
        header: () => undefined,
        path: "/maps/test",
        method: "PATCH",
      } as unknown as Request,
      response as unknown as Response,
    ),
    false,
  );
  assert.equal(failedStatus, 503);
  assert.equal(
    (failedBody as { error: string }).error,
    "experiment_access_unavailable",
  );
  assert.ok(!JSON.stringify(failedBody).includes("private DB lookup fault"));

  const goal = (
    await call(
      "/research/goal-maps/import",
      "POST",
      {
        format: "sb-kb-goal-map",
        schemaVersion: 1,
        goalMap: {
          title: "TEST ONLY access " + randomUUID(),
          concepts: [
            { id: "a", label: "TEST ONLY seed", position: { x: 0, y: 0 } },
            { id: "b", label: "TEST ONLY second", position: { x: 250, y: 0 } },
          ],
          links: [
            {
              id: "ab",
              label: "TEST ONLY relation",
              sourceId: "a",
              targetId: "b",
              labelPosition: null,
            },
          ],
        },
      },
      201,
    )
  ).data;
  const part = (
    await pool.query(
      "SELECT id FROM kit_concept_items WHERE kit_definition_id=$1",
      [goal.kitDefinitionId],
    )
  ).rows[0].id;
  const body = {
    title: "TEST ONLY access material",
    researcherDescription: "",
    videoRef: "/test-only.mp4",
    sbInstructions: "TEST ONLY SB",
    kbInstructions: "TEST ONLY KB",
    integrationInstructions: "TEST ONLY integration",
    kitId: goal.kitDefinitionId,
    seedConceptItemIds: [part],
    integrationSeconds: 8,
  };
  // A historically valued draft, in the dedicated mock DB only. The normal
  // catalog intake no longer sets seconds. Keep the existing timed comparison.
  const d = (await pool.query(
    "WITH series AS (INSERT INTO material_catalog_series DEFAULT VALUES RETURNING id) " +
    "INSERT INTO material_catalog_versions(series_id,version_number,body) SELECT id,1,$1 FROM series RETURNING id,edit_revision",
    [body],
  )).rows[0];
  const mat = (
    await call(`/research/materials/${d.id}/publish`, "POST", {
      expectedRevision: d.edit_revision,
    })
  ).data;
  if (process.env.VERIFY_REHEARSAL_KB_SKIP_ONLY === "1") {

    await verifyRehearsalKbSkip(mat.id, goal.kitDefinitionId);
    break learnerVerification;
  }

  if (enabledVerification) {
    await verifyStageCompletionClock(mat.id, goal.kitDefinitionId);
    if (process.env.VERIFY_STAGE_COMPLETION_CLOCK_ONLY === "1" && !process.env.GITHUB_ACTIONS)
      break learnerVerification;
  }
  if (enabledVerification)
    await checkExperimentWithdrawalRaces({
      pool, base, token: researcher, materialVersionId: mat.id,
    });
  await checkMapReadEndOrdering(pool,base,mat.id,readGateDir);
  await checkStartPool(base, mat.id);
  await restartApi();
  const requestKey = randomUUID();
  const runRequest = {
    name: "TEST ONLY learner flow",
    catalogVersionId: mat.id,
    plannedParticipants: 1,
  };
  const run = (await research(root, "POST", runRequest, 201, requestKey)).data;
  assert.equal(run.integrationDeadlineMode, "manual_only");
  await assert.rejects(pool.query("UPDATE experiment_run_catalog SET integration_deadline_mode='timed' WHERE run_id=$1", [run.id]));
  await research(root, "POST", { ...runRequest, integrationDeadlineMode: "timed" }, 400);
  await research(root, "POST", { ...runRequest, kbLinkFeedbackMode: "summary_only" }, 400);

  if(process.env.EXPERIMENT_RESEARCH_CHECKS==="1") {
    const empty=(await research(`${root}/${run.id}/research.json`)).data;
    assert.equal(empty.sessions.length,0);
  }
  await research(`${root}/${run.id}/start`, "POST", {}, 409);
  const p = (
    await research(
      `${root}/${run.id}/participants`,
      "POST",
      { participantLabel: "TEST ONLY learner P1" },
      201,
    )
  ).data;
  const preparedMe = (
    await call("/me", "GET", undefined, 200, randomUUID(), p.issuedCode)
  ).data;
  assert.equal(preparedMe.sessionId, p.sessionId);
  const preparedClaim = await claim(p.issuedCode);
  assert.equal(
    preparedClaim.ownership,
    "OWNED",
    "PREPARING permits client registration",
  );
  const preparedStage = (
    await pool.query(
      "SELECT id FROM session_stages WHERE session_id=$1 ORDER BY order_index LIMIT 1",
      [p.sessionId],
    )
  ).rows[0].id;
  const preparedSnapshot = async () =>
    (
      await pool.query(
        `SELECT s.status,
    (SELECT jsonb_agg(to_jsonb(st) ORDER BY st.order_index) FROM session_stages st WHERE st.session_id=s.id) stages,
    (SELECT count(*) FROM maps m JOIN session_stages st ON st.id=m.session_stage_id WHERE st.session_id=s.id)::int maps,
    (SELECT count(*) FROM operation_receipts WHERE principal_scope=$2)::int receipts
    FROM sessions s WHERE s.id=$1`,
        [p.sessionId, "LEARNER:" + p.sessionId],
      )
    ).rows[0];
  const beforeLearning = await preparedSnapshot();
  if(process.env.EXPERIMENT_RESEARCH_CHECKS==="1") {
    const preparing=(await research(`/research/stage1/sessions/${p.sessionId}/analysis`)).data;
    assert.equal(preparing.session.status,"NOT_STARTED");assert.equal(preparing.maps.length,0);
    assert.equal(preparing.integrationStates.submission.state,null);
    await checkMapStateCsv({pool,base,token:researcher,runId:run.id,sessionId:p.sessionId});
  }
  const absentMap = randomUUID(); // No learner Map can exist before Stage start.
  for (const [path, method, body] of [
    [`/sessions/${p.sessionId}/flow`, "GET", undefined],
    [`/sessions/${p.sessionId}/start`, "POST", {}],
    [`/session-stages/${preparedStage}/start`, "POST", {}],
    ["/maps", "POST", { sessionStageId: preparedStage, type: "PRIOR" }],
    [`/maps/${absentMap}`, "GET", undefined],
    [`/maps/${absentMap}`, "PATCH", { title: "TEST ONLY refused" }],
    [`/maps/${absentMap}/submit`, "POST", {}],
  ] as const) {
    assert.equal(
      (await call(path, method, body, 409)).data.error,
      "experiment_not_running",
    );
  }
  assert.deepEqual(
    await preparedSnapshot(),
    beforeLearning,
    "PREPARING denies learning without partial writes/receipts",
  );
  const failedStartKey = randomUUID();
  await pool.query(
    "CREATE FUNCTION mock_learner_start_fault() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.outcome='SUCCESS' THEN RAISE EXCEPTION 'TEST ONLY start audit fault';END IF;RETURN NEW;END$$;CREATE TRIGGER mock_learner_start_fault BEFORE INSERT ON experiment_start_audit FOR EACH ROW EXECUTE FUNCTION mock_learner_start_fault()",
  );
  try {
    await research(`${root}/${run.id}/start`, "POST", {}, 503, failedStartKey);
    assert.equal(
      (
        await pool.query("SELECT state FROM experiment_runs WHERE id=$1", [
          run.id,
        ])
      ).rows[0].state,
      "PREPARING",
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int n FROM experiment_start_receipts WHERE request_key=$1",
          [failedStartKey],
        )
      ).rows[0].n,
      0,
    );
  } finally {
    await pool.query(
      "DROP TRIGGER mock_learner_start_fault ON experiment_start_audit;DROP FUNCTION mock_learner_start_fault()",
    );
  }
  const startKey = randomUUID();
  const started = (
    await research(`${root}/${run.id}/start`, "POST", {}, 200, startKey)
  ).data;
  assert.deepEqual(
    (await research(`${root}/${run.id}/start`, "POST", {}, 200, startKey)).data,
    started,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM experiment_start_audit WHERE run_id=$1 AND outcome='SUCCESS'",
        [run.id],
      )
    ).rows[0].n,
    1,
  );
  assert.equal(run.kbLinkFeedbackMode, "kit_feedback_v2");
  if (enabledVerification) {
    await restartApi();
    const replay = (await research(root, "POST", runRequest, 201, requestKey)).data;
    assert.equal(replay.id, run.id);
    assert.equal(replay.kbLinkFeedbackMode, "kit_feedback_v2");
    await research(root, "POST", { ...runRequest, plannedParticipants: 2 }, 409, requestKey);
  }
  const late = (
    await research(
      `${root}/${run.id}/participants`,
      "POST",
      { participantLabel: "TEST ONLY late P2" },
      201,
    )
  ).data;
  const flow = (await call(`/sessions/${p.sessionId}/flow`)).data;
  assert.deepEqual(
    flow.stages.map((s: { stageType: string }) => s.stageType),
    ["LESSON", "PRIOR_MAP", "KB_MAP", "INTEGRATION_MAP"],
  );
  await call(`/sessions/${late.sessionId}/flow`, "GET", undefined, 404);
  await call(`/sessions/${late.sessionId}/integration-kb-reference`, "GET", undefined, 404);
  await call(`${root}/${run.id}/participants`, "GET", undefined, 403);

  let firstParticipantToken = p.issuedCode;
  let participantAddedAfterGoalCopy = false;
  async function buildParticipant(
    sessionId: string,
    token: string,
    manual: boolean,
    endAfterAutomatic = false,
    checkAfterDeadline = false,
  ) {
    await claim(token);
    const csvRunId = process.env.EXPERIMENT_RESEARCH_CHECKS==="1" ? (await pool.query("SELECT run_id FROM experiment_run_sessions WHERE session_id=$1",[sessionId])).rows[0].run_id : undefined;
    const fs = (await call(`/sessions/${sessionId}/flow`)).data;
    const st = (kind: string) =>
      fs.stages.find((s: { stageType: string }) => s.stageType === kind).id;
    await call(`/sessions/${sessionId}/start`, "POST", {});
    await call(`/session-stages/${st("KB_MAP")}/start`, "POST", {}, 409);
    await call(`/session-stages/${st("LESSON")}/start`, "POST", {});
    extra["X-Client-Stream-Id"] = randomUUID();
    extra["X-Client-Sequence"] = "1";
    await call(
      `/sessions/${sessionId}/events`,
      "POST",
      {
        schemaVersion: 1,
        eventType: "VIDEO_COMPLETE",
        targetType: "VIDEO",
        stageId: st("LESSON"),
        outcome: "SUCCESS",
        clientTimeQuality: "NOT_APPLICABLE",
      },
      201,
    );
    const origin = extra["X-Experiment-Origin-Generation"];
    extra["X-Experiment-Origin-Generation"] = "0";
    await call(
      `/sessions/${sessionId}/events`,
      "POST",
      {
        schemaVersion: 1,
        eventType: "VIDEO_COMPLETE",
        targetType: "VIDEO",
        stageId: st("LESSON"),
        outcome: "SUCCESS",
        clientTimeQuality: "NOT_APPLICABLE",
      },
      409,
    );
    extra["X-Experiment-Origin-Generation"] = origin;
    delete extra["X-Client-Stream-Id"];
    delete extra["X-Client-Sequence"];
    await call(`/session-stages/${st("LESSON")}/complete`, "POST", {});
    await call(`/session-stages/${st("PRIOR_MAP")}/start`, "POST", {});
    const sb = (
      await call(
        `/session-stages/${st("PRIOR_MAP")}/prior-map`,
        "POST",
        {},
        201,
      )
    ).data;
    const initial = (await call(`/maps/${sb.id}`)).data;
    assert.equal(initial.concepts.length, 1);
    assert.equal(initial.status, "DRAFT");
    assert.ok(initial.concepts[0].isSeed);
    if(process.env.EXPERIMENT_RESEARCH_CHECKS==="1") await checkMapStateCsv({pool,base,token:researcher,runId:csvRunId,sessionId});
    await call(
      `/concepts/${initial.concepts[0].id}/label`,
      "PATCH",
      { label: "TEST ONLY denied" },
      409,
    );
    await call(`/concepts/${initial.concepts[0].id}`, "DELETE", {}, 409);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int n FROM concept_provenance WHERE target_concept_id=$1",
          [initial.concepts[0].id],
        )
      ).rows[0].n,
      1,
    );
    const key = randomUUID();
    const a = (
      await call(
        `/maps/${sb.id}/concepts`,
        "POST",
        { label: "TEST ONLY ordinary", positionX: 100, positionY: 100 },
        201,
        key,
      )
    ).data;
    assert.equal(
      (
        await call(
          `/maps/${sb.id}/concepts`,
          "POST",
          { label: "TEST ONLY ordinary", positionX: 100, positionY: 100 },
          201,
          key,
        )
      ).data.id,
      a.id,
    );
    await call(`/maps/${sb.id}/links`, "POST", {
      sourceConceptId: a.id, targetConceptId: a.id.toUpperCase(), label: "TEST ONLY rejected",
    }, 422);
    await undo(sb.id);
    await undo(sb.id, "REDO");
    if (manual && !checkAfterDeadline) {
      const faultKey = randomUUID(),
        before = (
          await pool.query(
            "SELECT count(*)::int n FROM concepts WHERE map_id=$1",
            [sb.id],
          )
        ).rows[0].n;
      await pool.query(
        "CREATE FUNCTION mock_learner_fault() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.label='TEST ONLY atomic-fault' THEN RAISE EXCEPTION 'TEST ONLY injected write fault';END IF;RETURN NEW;END$$;CREATE TRIGGER mock_learner_fault BEFORE INSERT ON concepts FOR EACH ROW EXECUTE FUNCTION mock_learner_fault()",
      );
      try {
        await call(
          `/maps/${sb.id}/concepts`,
          "POST",
          { label: "TEST ONLY atomic-fault", positionX: 400, positionY: 100 },
          500,
          faultKey,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int n FROM concepts WHERE map_id=$1",
              [sb.id],
            )
          ).rows[0].n,
          before,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int n FROM operation_receipts WHERE principal_scope=$1 AND operation_key=$2",
              ["LEARNER:" + sessionId, faultKey],
            )
          ).rows[0].n,
          0,
        );
      } finally {
        await pool.query(
          "DROP TRIGGER mock_learner_fault ON concepts;DROP FUNCTION mock_learner_fault()",
        );
      }
      await call(
        `/maps/${sb.id}/concepts`,
        "POST",
        { label: "TEST ONLY atomic-fault", positionX: 400, positionY: 100 },
        201,
        faultKey,
      );
      const reissuePath = `${root}/${run.id}/participants/${sessionId}/code/reissue`;
      const request = { expectedCredentialGeneration: 1 };
      const replayKey = randomUUID();
      // A historical success can be replayed, but its secret must not be redisplayed.
      await pool.query(
        `INSERT INTO experiment_access_operations(request_key,action,run_id,session_id,request_hash,result)
         SELECT $1,'REISSUE',$2,$3,$4,jsonb_build_object(
           'sessionId',$3::uuid,'runId',$2::uuid,'credentialGeneration',credential_generation,
           'deviceGeneration',device_generation,'activeClientId',active_client_id)
         FROM experiment_participant_access WHERE session_id=$3`,
        [replayKey, run.id, sessionId, digest({ action: "REISSUE", run: run.id, session: sessionId, input: request })],
      );
      const approvedHeaders = extra;
      extra = { ...extra, "X-Experiment-Client": randomBytes(32).toString("base64url") };
      const pending = (await call("/experiment-client/claim", "POST", {}, 409)).data;
      assert.equal(pending.ownership, "PENDING");
      extra = approvedHeaders;
      const snapshot = async () => (await pool.query(
        `SELECT code_hash=$2 AS same_code, credential_generation, device_generation, active_client_id,
          (SELECT array_agg(id ORDER BY id) FROM experiment_client_candidates WHERE session_id=$1) AS candidates,
          (SELECT count(*)::int FROM experiment_retired_credentials WHERE session_id=$1) AS retired,
          (SELECT count(*)::int FROM experiment_access_operations WHERE session_id=$1) AS receipts,
          (SELECT count(*)::int FROM experiment_access_audit
           WHERE session_id=$1 AND action='REISSUE' AND outcome='SUCCESS') AS successes
         FROM experiment_participant_access WHERE session_id=$1`,
        [sessionId, tokenHash(token)],
      )).rows[0];
      const beforeReissue = await snapshot();
      const savedMap = (await call(`/maps/${sb.id}`)).data;
      assert.ok(beforeReissue.same_code && beforeReissue.candidates.includes(pending.clientId));
      const historical = (await research(reissuePath, "POST", request, 200, replayKey)).data;
      assert.equal(historical.issuedCode, null);
      assert.equal(historical.codeDelivery, "NOT_REPLAYED");
      assert.deepEqual(await snapshot(), beforeReissue);
      const rotateKey = randomUUID();
      const rotated = (await research(reissuePath, "POST", request, 200, rotateKey)).data;
      assert.equal(rotated.sessionId, sessionId);
      assert.equal(rotated.credentialGeneration, 2);
      assert.equal(rotated.deviceGeneration, beforeReissue.device_generation + 1);
      assert.equal(rotated.activeClientId, null);
      assert.ok(rotated.issuedCode && rotated.issuedCode !== token);
      const afterReissue = await snapshot();
      assert.equal(afterReissue.same_code, false);
      assert.equal(afterReissue.retired, beforeReissue.retired + 1);
      assert.equal(afterReissue.receipts, beforeReissue.receipts + 1);
      assert.equal(afterReissue.successes, beforeReissue.successes + 1);
      const duplicate = (await research(reissuePath, "POST", request, 200, rotateKey)).data;
      assert.equal(duplicate.issuedCode, null);
      assert.equal(duplicate.codeDelivery, "NOT_REPLAYED");
      await research(reissuePath, "POST", request, 409);
      assert.deepEqual(await snapshot(), afterReissue);
      await call("/me", "GET", undefined, 401);
      await call(`/maps/${sb.id}`, "GET", undefined, 409, randomUUID(), rotated.issuedCode);
      token = rotated.issuedCode;
      const resumedClient = await claim(token);
      assert.notEqual(resumedClient.clientId, beforeReissue.active_client_id);
      assert.equal(resumedClient.deviceGeneration, rotated.deviceGeneration);
      assert.equal((await call("/me")).data.sessionId, sessionId);
      assert.equal((await call(`/sessions/${sessionId}/flow`)).data.currentStage.id, st("PRIOR_MAP"));
      const resumedMap = (await call(`/maps/${sb.id}`)).data;
      assert.equal(resumedMap.id, savedMap.id);
      assert.deepEqual(resumedMap.concepts, savedMap.concepts);
      assert.deepEqual(resumedMap.links, savedMap.links);
      await call(`/concepts/${a.id}/label`, "PATCH", { label: "TEST ONLY saved after reissue" });
      assert.ok((await call(`/maps/${sb.id}`)).data.concepts.some(
        (concept: { id: string; label: string }) => concept.id === a.id && concept.label === "TEST ONLY saved after reissue",
      ));
      console.log("Normal run reissue: single rotation, replay without code, old credentials refused, resume/save PASS");
    }

    await call(`/maps/${sb.id}/submit`, "POST", {});
    await call(
      `/concepts/${a.id}/position`,
      "PATCH",
      { positionX: 500, positionY: 100 },
      404,
    );
    await call(`/session-stages/${st("KB_MAP")}/start`, "POST", {});
    const kb = (
      await call(
        `/kits/${goal.kitDefinitionId}/kb-map`,
        "POST",
        { sessionStageId: st("KB_MAP") },
        201,
      )
    ).data;
    const emptyFeedback = (await call(`/maps/${kb.id}/kit-feedback`)).data;
    assert.equal(emptyFeedback.matched, false);
    assert.deepEqual(emptyFeedback.linkResults, []);
    assert.equal(emptyFeedback.missingPairs.length, emptyFeedback.relations.total);
    await call(`/maps/${kb.id}/submit`, "POST", {}, 409);
    const parts = (
      await pool.query(
        "SELECT id,source_concept_id AS source FROM kit_concept_items WHERE kit_definition_id=$1 ORDER BY id",
        [goal.kitDefinitionId],
      )
    ).rows;
    const nodes = new Map<string, string>();
    for (const part of parts) {
      const c = (
        await call(
          `/maps/${kb.id}/kit-concepts/${part.id}/import`,
          "POST",
          { positionX: 100 + nodes.size * 250, positionY: 100 },
          201,
        )
      ).data;
      nodes.set(part.source, c.id);
    }
    const part = (
      await pool.query(
        "SELECT i.id,l.source_concept_id AS source,l.target_concept_id AS target FROM kit_link_items i JOIN links l ON l.id=i.source_link_id WHERE i.kit_definition_id=$1",
        [goal.kitDefinitionId],
      )
    ).rows[0];
    await call(`/maps/${kb.id}/kit-links/${part.id}`, "POST", {
      sourceConceptId: nodes.get(part.source),
      targetConceptId: nodes.get(part.source),
    }, 422);
    const l = (
      await call(
        `/maps/${kb.id}/kit-links/${part.id}`,
        "POST",
        {
          sourceConceptId: nodes.get(part.source),
          targetConceptId: nodes.get(part.target),
        },
        201,
      )
    ).data;
    await call(`/links/${l.id}/reconnect`, "PATCH", {
      sourceConceptId: nodes.get(part.source),
      targetConceptId: nodes.get(part.source),
    }, 422);
    const returnId = nodes.get(part.source);
    await call(`/concepts/${returnId}`, "DELETE", { returnToPalette: true }, 409);
    await call(`/links/${l.id}`, "DELETE", {});
    assert.equal((await call(`/maps/${kb.id}`)).data.kitLinks.filter(
      (item: { kitLinkItemId: string; used: boolean }) => item.kitLinkItemId === part.id && !item.used,
    ).length, 1);
    await call(`/concepts/${returnId}`, "DELETE", { returnToPalette: true });
    const returnedPart = parts.find((item) => item.source === part.source);
    assert.ok(returnedPart);
    const afterReturn = (await call(`/maps/${kb.id}`)).data;
    assert.equal(afterReturn.kitConcepts.filter(
      (item: { kitConceptItemId: string; imported: boolean }) => item.kitConceptItemId === returnedPart.id && !item.imported,
    ).length, 1);
    assert.equal((await call(`/maps/${kb.id}/kit-feedback`)).data.matched, false);
    await undo(kb.id);
    assert.ok((await call(`/maps/${kb.id}`)).data.concepts.some(
      (concept: { id: string }) => concept.id === returnId,
    ));
    await undo(kb.id, "REDO");
    assert.ok(!(await call(`/maps/${kb.id}`)).data.concepts.some(
      (concept: { id: string }) => concept.id === returnId,
    ));
    const replacement = (await call(`/maps/${kb.id}/kit-concepts/${returnedPart.id}/import`, "POST", {}, 201)).data;
    nodes.set(part.source, replacement.id);
    const replacementLink = (await call(`/maps/${kb.id}/kit-links/${part.id}`, "POST", {
      sourceConceptId: replacement.id,
      targetConceptId: nodes.get(part.target),
    }, 201)).data;
    l.id = replacementLink.id;
    const good = (await call(`/maps/${kb.id}/kit-feedback`)).data;
    assert.equal(good.matched, true);
    assert.deepEqual(good.linkResults, [{ linkId: l.id, matched: true }]);
    if (sessionId === p.sessionId && !enabledVerification && process.env.EXPERIMENT_RESEARCH_CHECKS !== "1") {
      const oldReferences = async () => (await pool.query(
        `SELECT to_jsonb(k) AS kit, to_jsonb(g) AS goal, to_jsonb(v) AS material,
          r.material_version_id, x.catalog_version_id, s.research_kit_definition_id, kb.kit_definition_id,
          (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM concepts c WHERE c.map_id=g.id) AS concepts,
          (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM links l WHERE l.map_id=g.id) AS links,
          (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM kit_concept_items i WHERE i.kit_definition_id=k.id) AS kit_concepts,
          (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM kit_link_items i WHERE i.kit_definition_id=k.id) AS kit_links,
          (SELECT array_agg(kit_concept_item_id ORDER BY kit_concept_item_id)
             FROM session_seed_concepts sc WHERE sc.session_id=s.id) AS seeds
        FROM experiment_runs r JOIN experiment_run_catalog x ON x.run_id=r.id
        JOIN experiment_material_versions v ON v.id=r.material_version_id
        JOIN kit_definitions k ON k.id=v.kit_id JOIN maps g ON g.id=k.goal_map_id
        JOIN experiment_run_sessions rs ON rs.run_id=r.id JOIN sessions s ON s.id=rs.session_id
        JOIN maps kb ON kb.id=$2 WHERE s.id=$1`, [sessionId, kb.id],
      )).rows[0];
      const before = await oldReferences();
      assert.equal(before.research_kit_definition_id, goal.kitDefinitionId);
      assert.equal(before.kit_definition_id, goal.kitDefinitionId);

      const { data: discardedCopy } = await research("/research/goal-maps/" + goal.id + "/copy", "POST", {
        title: "TEST ONLY discarded copy " + randomUUID(),
      }, 201);
      const discardPath = "/research/goal-maps/" + discardedCopy.id;
      const { data: discardPreview } = await research(discardPath + "/deletion-preview");
      assert.equal(discardPreview.id, discardedCopy.id);
      assert.equal(discardPreview.conceptCount, before.concepts.length);
      assert.equal(discardPreview.linkCount, before.links.length);
      await research(discardPath, "DELETE", { confirmed: true, signature: discardPreview.signature }, 204);
      assert.equal((await pool.query("SELECT 1 FROM maps WHERE id=$1", [discardedCopy.id])).rowCount, 0);
      assert.deepEqual(await oldReferences(), before);
      console.log("Unused goal copy deletion: original, old kit, fixed material and existing run preserved PASS");

      const { data: copy } = await research(`/research/goal-maps/${goal.id}/copy`, "POST", {
        title: "TEST ONLY copied direction " + randomUUID(),
      }, 201);
      const originalDirection = (await research(`/maps/${copy.id}`)).data.links[0];
      await research(`/links/${originalDirection.id}/reconnect`, "PATCH", {
        sourceConceptId: originalDirection.targetConceptId,
        targetConceptId: originalDirection.sourceConceptId,
      });
      const saved = (await research(`/maps/${copy.id}`)).data;
      const savedConcepts = (await pool.query<{ id: string; label: string; x: number; y: number }>(
        "SELECT id,label,position_x AS x,position_y AS y FROM concepts WHERE map_id=$1 ORDER BY id",
        [copy.id],
      )).rows;
      const reversedLink = saved.links[0];
      const signature = createHash("sha256").update(JSON.stringify([
        copy.id,
        savedConcepts.map(({ id, label, x, y }) => [id, label, x, y]),
        [[reversedLink.id, reversedLink.label, reversedLink.sourceConceptId, reversedLink.targetConceptId,
          reversedLink.labelPositionX ?? null, reversedLink.labelPositionY ?? null]],
      ])).digest("hex");
      const { data: newKit } = await research(`/maps/${copy.id}/kits`, "POST", {
        name: "TEST ONLY copied kit", conceptIds: savedConcepts.map(({ id }) => id),
        linkIds: [reversedLink.id], expectedGoalMapSignature: signature,
      }, 201);
      const { rows: newParts } = await pool.query<{ id: string; source: string }>(
        "SELECT id,source_concept_id AS source FROM kit_concept_items WHERE kit_definition_id=$1 ORDER BY id",
        [newKit.id],
      );
      const { data: next } = await research(`/research/materials/${mat.id}/next-draft`, "POST", {}, 201);
      const { data: nextSaved } = await research(`/research/materials/${next.id}`, "PUT", {
        expectedRevision: next.editRevision, body: { ...body, kitId: newKit.id, seedConceptItemIds: [newParts[0].id] },
      });
      const { data: newVersion } = await research(`/research/materials/${next.id}/publish`, "POST", {
        expectedRevision: nextSaved.editRevision,
      });
      const { data: lateOld } = await research(`${root}/${run.id}/participants`, "POST", {
        participantLabel: "TEST ONLY after copy in old run",
      }, 201);
      participantAddedAfterGoalCopy = true;
      const { data: newRun } = await research(root, "POST", {
        name: "TEST ONLY run with copied kit", catalogVersionId: newVersion.id, plannedParticipants: 1,
      }, 201);
      const { data: newcomer } = await research(`${root}/${newRun.id}/participants`, "POST", {
        participantLabel: "TEST ONLY copied kit participant",
      }, 201);
      const assignment = async (session: string) => (await pool.query(
        `SELECT research_kit_definition_id AS kit, ARRAY(SELECT kit_concept_item_id
          FROM session_seed_concepts WHERE session_id=s.id ORDER BY kit_concept_item_id) AS seeds
          FROM sessions s WHERE id=$1`, [session],
      )).rows[0];
      assert.deepEqual(await assignment(lateOld.sessionId), { kit: goal.kitDefinitionId, seeds: [body.seedConceptItemIds[0]] });
      assert.deepEqual(await assignment(newcomer.sessionId), { kit: newKit.id, seeds: [newParts[0].id] });
      assert.equal(newRun.integrationSeconds, null);
      assert.equal(newRun.integrationDeadlineMode, "manual_only");
      assert.deepEqual(await oldReferences(), before);
      const after = (await call(`/maps/${kb.id}/kit-feedback`)).data;
      const comparable = ({ concepts, relations, linkResults, missingPairs, matched, configurationComplete, mapSignature }: typeof good) =>
        ({ concepts, relations, linkResults, missingPairs, matched, configurationComplete, mapSignature });
      assert.deepEqual(comparable(after), comparable(good));

      await research(`${root}/${newRun.id}/start`, "POST", {});
      await claim(newcomer.issuedCode);
      const copiedFlow = (await call(`/sessions/${newcomer.sessionId}/flow`)).data;
      const newStage = (type: string) => copiedFlow.stages.find((stage: { stageType: string }) => stage.stageType === type).id;
      await call(`/sessions/${newcomer.sessionId}/start`, "POST", {});
      await call(`/session-stages/${newStage("LESSON")}/start`, "POST", {});
      await call(`/session-stages/${newStage("LESSON")}/complete`, "POST", {});
      await call(`/session-stages/${newStage("PRIOR_MAP")}/start`, "POST", {});
      const { data: newSb } = await call(`/session-stages/${newStage("PRIOR_MAP")}/prior-map`, "POST", {}, 201);
      await call(`/maps/${newSb.id}/submit`, "POST", {});
      await call(`/session-stages/${newStage("KB_MAP")}/start`, "POST", {});
      const { data: newKb } = await call(`/kits/${newKit.id}/kb-map`, "POST", { sessionStageId: newStage("KB_MAP") }, 201);
      const copiedNodes = new Map<string, string>();
      for (const item of newParts) {
        const { data: node } = await call(`/maps/${newKb.id}/kit-concepts/${item.id}/import`, "POST", {
          positionX: 100 + 250 * copiedNodes.size, positionY: 100,
        }, 201);
        copiedNodes.set(item.source, node.id);
      }
      const linkItem = (await pool.query("SELECT id FROM kit_link_items WHERE kit_definition_id=$1", [newKit.id])).rows[0].id;
      const { data: newAnswerLink } = await call(`/maps/${newKb.id}/kit-links/${linkItem}`, "POST", {
        sourceConceptId: copiedNodes.get(originalDirection.sourceConceptId),
        targetConceptId: copiedNodes.get(originalDirection.targetConceptId),
      }, 201);
      assert.deepEqual((await call(`/maps/${newKb.id}/kit-feedback`)).data.relations, { matched: 0, total: 1 });
      await call(`/maps/${newKb.id}/submit`, "POST", {}, 409);
      await call(`/links/${newAnswerLink.id}/reconnect`, "PATCH", {
        sourceConceptId: copiedNodes.get(reversedLink.sourceConceptId),
        targetConceptId: copiedNodes.get(reversedLink.targetConceptId),
      });
      const newGrade = (await call(`/maps/${newKb.id}/kit-feedback`)).data;
      assert.deepEqual(newGrade.relations, { matched: 1, total: 1 });
      assert.deepEqual(newGrade.linkResults, [{ linkId: newAnswerLink.id, matched: true }]);
      await call(`/maps/${newKb.id}/submit`, "POST", {});
      await claim(token);
      console.log("Goal map editable copy: old run and saved KB grade unchanged; new run grades the reversed direction PASS");
    }
    assert.deepEqual(
      Object.keys(good).sort(),
      [
        "concepts",
        "configurationComplete",
        "logSaved",
        "linkResults",
        "missingPairs",
        "mapSignature",
        "matched",
        "message",
        "relations",
      ].sort(),
    );
    assert.deepEqual(good.missingPairs, []);
    const countChecks = async () => (await pool.query(
      "SELECT count(*)::int AS total FROM research_events WHERE map_id=$1 AND event_type IN ('FEEDBACK_CHECK','FEEDBACK_DISPLAY')",
      [kb.id],
    )).rows[0].total;
    const beforePreview = await countChecks();
    const preview = (await call(`/maps/${kb.id}/kit-feedback?preview=1&excludedLinkId=${l.id}`)).data;
    assert.equal(preview.matched, false);
    assert.deepEqual(preview.linkResults, []);
    assert.equal(preview.missingPairs.length, 1);
    assert.equal(preview.mapSignature, good.mapSignature);
    assert.equal(await countChecks(), beforePreview);
    assert.deepEqual((await call(`/maps/${kb.id}/kit-feedback`)).data.linkResults, good.linkResults);
    await call(`/concepts/${nodes.get(part.source)}/position`, "PATCH", {
      positionX: 400,
      positionY: 200,
    });
    assert.equal(
      (await call(`/maps/${kb.id}/kit-graph-signature`)).data.mapSignature,
      good.mapSignature,
    );
    await call(`/links/${l.id}/reconnect`, "PATCH", {
      sourceConceptId: nodes.get(part.target),
      targetConceptId: nodes.get(part.source),
    });
    const reversed = (await call(`/maps/${kb.id}/kit-feedback`)).data;
    assert.equal(reversed.matched, false);
    assert.deepEqual(reversed.linkResults, [{ linkId: l.id, matched: false }]);
    const rejected = (await call(`/maps/${kb.id}/submit`, "POST", {}, 409)).data;
    assert.ok(!JSON.stringify(rejected).includes("linkResults"));
    await undo(kb.id);
    assert.equal(
      (await call(`/maps/${kb.id}/kit-feedback`)).data.matched,
      true,
    );
    await submitWithReceiptRecovery(kb.id, st("KB_MAP"), "KB");
    const kbReferencePath = `/sessions/${sessionId}/integration-kb-reference`;
    const sbReferencePath = `/sessions/${sessionId}/integration-prior-reference`;
    await call(sbReferencePath, "GET", undefined, 404);
    await call(kbReferencePath, "GET", undefined, 404);
    await call(`/session-stages/${st("INTEGRATION_MAP")}/start`, "POST", {});
    const int = (
      await call(
        `/session-stages/${st("INTEGRATION_MAP")}/integration-map`,
        "POST",
        {},
        201,
      )
    ).data;
    if(endAfterAutomatic){
      await checkBackgroundEndOrder(pool,base,sessionId,int.id);
      return {sb:sb.id,kb:kb.id,int:int.id};
    }
    if (checkAfterDeadline) {
      const stageId = st("INTEGRATION_MAP");
      await waitPastOldIntegrationDeadline(stageId);
      const flow = (await call(`/sessions/${sessionId}/flow`)).data;
      assert.equal(flow.session.integrationDeadlineMode, "manual_only");
      assert.equal(flow.currentStage.mapId, int.id);
      assert.equal(flow.currentMapAutoSubmittedAt, null);
      await call(`/session-stages/${stageId}/complete`, "POST", {}, 409);
      await call(`/session-stages/${stageId}/start`, "POST", {});
      const resumed = await call(`/session-stages/${stageId}/integration-map`, "POST", {});
      assert.equal(resumed.data.id, int.id);
      const previous = extra;
      extra = { ...extra, "X-Experiment-Client": randomBytes(32).toString("base64url") };
      try {
        await call(`/maps/${int.id}`, "GET", undefined, 409);
      } finally {
        extra = previous;
      }
      await claim(firstParticipantToken);
      try {
        await call(`/maps/${int.id}`, "GET", undefined, 404);
      } finally {
        await claim(token);
      }
    }
    if(process.env.EXPERIMENT_RESEARCH_CHECKS==="1" && manual) await checkMapStateCsv({pool,base,token:researcher,runId:csvRunId,sessionId});
    let m = (await call(`/maps/${int.id}`)).data;
    if (!m.kitDefinitionId) {
      await call(`/maps/${int.id}/kit-definition`, "PATCH", {
        kitDefinitionId: goal.kitDefinitionId,
      });
      m = (await call(`/maps/${int.id}`)).data;
    }
    assert.equal(m.type, "INTEGRATION");
    const sbReference = (await call(sbReferencePath)).data;
    assert.equal(sbReference.mapId, sb.id);
    assert.equal(sbReference.mapType, "PRIOR");
    assert.ok(sbReference.concepts.some((concept: { id: string }) => concept.id === a.id));
    await call(`/sessions/${randomUUID()}/integration-prior-reference`, "GET", undefined, 404);
    await call(`/maps/${sb.id}`, "GET", undefined, 404);
    const kbReference = (await call(kbReferencePath)).data;
    assert.equal(kbReference.mapId, kb.id);
    assert.equal(kbReference.mapType, "KB");
    assert.deepEqual(kbReference.concepts.map((concept: { id: string }) => concept.id).sort(), [...nodes.values()].sort());
    assert.ok(kbReference.links.some((link: { id: string; sourceConceptId: string; targetConceptId: string }) =>
      link.id === l.id && link.sourceConceptId === nodes.get(part.source) &&
      link.targetConceptId === nodes.get(part.target)));
    await call(`/maps/${kb.id}`, "GET", undefined, 404);
    await call(`/maps/${int.id}/kit-feedback`, "GET", undefined, 404);
    // The old timed fixture has an eight-second window. Exercise the full graph
    // history in the manual fixtures, then let the separate timed draft expire.
    if (manual) {
      const ids = m.concepts
        .filter(
          (c: { mergedIntoConceptId: string | null }) => !c.mergedIntoConceptId,
        )
        .map((c: { id: string }) => c.id);
      const conceptIds = ids.slice(0, 2);
      const bridge = (await call(`/maps/${int.id}/links`, "POST", {
        sourceConceptId: conceptIds[0], targetConceptId: conceptIds[1], label: "TEST ONLY bridge",
      }, 201)).data;
      const beforeMerge = (await call(`/maps/${int.id}`)).data;
      await call(`/maps/${int.id}/concepts/merge`, "POST", { conceptIds, label: "blocked" }, 422);
      const afterMerge = (await call(`/maps/${int.id}`)).data;
      assert.deepEqual(afterMerge.concepts, beforeMerge.concepts);
      assert.deepEqual(afterMerge.links, beforeMerge.links);
      await undo(int.id);
      assert.ok(!(await call(`/maps/${int.id}`)).data.links.some((link: { id: string }) => link.id === bridge.id));
      const merged = (
        await call(
          `/maps/${int.id}/concepts/merge`,
          "POST",
          { conceptIds: ids.slice(0, 2), label: "TEST ONLY merge" },
          201,
        )
      ).data;
      const outerSource = (
        await call(
          `/maps/${int.id}/concepts`,
          "POST",
          { label: "TEST ONLY outer source", positionX: 700, positionY: 300 },
          201,
        )
      ).data;
      const outer = (
        await call(
          `/maps/${int.id}/concepts/merge`,
          "POST",
          {
            conceptIds: [merged.concept.id, outerSource.id],
            label: "TEST ONLY outer merge",
          },
          201,
        )
      ).data;
      await call(`/concepts/${outer.concept.id}`, "DELETE", {});
      const oneLevel = (await call(`/maps/${int.id}`)).data;
      assert.ok(
        oneLevel.concepts.some(
          (c: { id: string; isMergeResult: boolean }) =>
            c.id === merged.concept.id && c.isMergeResult,
        ),
      );
      assert.ok(
        ids
          .slice(0, 2)
          .every(
            (id: string) =>
              !oneLevel.concepts.some((c: { id: string }) => c.id === id),
          ),
        "inner merge stays hidden",
      );
      await call(`/concepts/${merged.concept.id}`, "DELETE", {});
      await undo(int.id);
      await undo(int.id, "REDO");
    }
    if(process.env.EXPERIMENT_RESEARCH_CHECKS==="1" && manual) {
      const editing=(await research(`/research/stage1/sessions/${sessionId}/analysis`)).data;
      assert.equal(editing.integrationStates.start.status,"AVAILABLE");
      assert.equal(editing.integrationStates.submission.reason,"NOT_SUBMITTED");
      assert.equal(editing.integrationStates.submission.state,null);
    }
    if (manual) {
      await submitWithReceiptRecovery(int.id, st("INTEGRATION_MAP"), "INTEGRATION");
      if (checkAfterDeadline) {
        const row = (await pool.query(
          `SELECT m.status, m.auto_submitted_at,
             m.submitted_at > st.started_at + s.group_activity_seconds * interval '1 second' AS submitted_after_deadline,
             EXISTS(SELECT 1 FROM research_events WHERE map_id=m.id AND event_type='MAP_AUTO_SUBMIT') AS auto_event
           FROM maps m JOIN session_stages st ON st.id=m.session_stage_id
           JOIN sessions s ON s.id=st.session_id WHERE m.id=$1`, [int.id],
        )).rows[0];
        assert.deepEqual(row, { status: "SUBMITTED", auto_submitted_at: null, submitted_after_deadline: true, auto_event: false });
        await call(`/maps/${int.id}/concepts`, "POST", { label: "blocked", positionX: 20, positionY: 20 }, 404);
      }
    }
    else {
      let done = false;
      for (let i = 0; i < 150; i++) {
        const row = (
          await pool.query(
            "SELECT status,auto_submitted_at FROM maps WHERE id=$1",
            [int.id],
          )
        ).rows[0];
        if (row.status === "SUBMITTED") {
          assert.ok(row.auto_submitted_at);
          await call(`/maps/${int.id}`, "GET", undefined, 404);
          await call(`/session-stages/${st("INTEGRATION_MAP")}/start`, "POST", {}, 409);
          done = true;
          break;
        }
        await sleep(100);
      }
      assert.ok(done, "automatic submission accepted");
    }
    await call(kbReferencePath, "GET", undefined, 404);
    await call(sbReferencePath, "GET", undefined, 404);
    assert.equal(
      (await call(`/sessions/${sessionId}/flow`)).data.session.status,
      "IN_PROGRESS",
    );
    const replay = (
      await research(
        `/research/sessions/${sessionId}/maps/${int.id}/mixed-history`,
      )
    ).data;
    assert.equal(replay.status, "REPLAYABLE");
    await call(`/session-stages/${st("INTEGRATION_MAP")}/complete`, "POST", {});
    const end = (await call(`/sessions/${sessionId}/flow`)).data;
    assert.equal(end.session.status, "COMPLETED");
    assert.equal(end.stages.length, 4);
    if (sessionId === p.sessionId) firstParticipantToken = token;
    return { sb: sb.id, kb: kb.id, int: int.id };
  }
  const maps = await buildParticipant(p.sessionId, p.issuedCode, true);
  await buildParticipant(late.sessionId, late.issuedCode, true, false, true);
  const timedRunId = await createTimedRunFixture(mat.id);
  const automaticEndRun = (await research(`${root}/${timedRunId}`)).data;
  assert.equal(automaticEndRun.integrationDeadlineMode, "timed");
  assert.equal(automaticEndRun.materialVersionId, run.materialVersionId);
  if (enabledVerification) {
    await research(root, "POST", { name: "TEST ONLY closed intake", catalogVersionId: mat.id, plannedParticipants: 0, kbLinkFeedbackMode: "link_colors_v1" }, 400);
  }
  const automaticEndParticipant=(await research(`${root}/${automaticEndRun.id}/participants`,"POST",{participantLabel:"TEST ONLY auto end"},201)).data;
  const timedParticipant = (await research(`${root}/${timedRunId}/participants`,"POST",{participantLabel:"TEST ONLY timed"},201)).data;
  await research(`${root}/${automaticEndRun.id}/start`,"POST",{});
  await buildParticipant(timedParticipant.sessionId, timedParticipant.issuedCode, false);
  const timedOutput = (await research(`${root}/${timedRunId}/research.json`)).data;
  assert.equal(timedOutput.run.integrationDeadlineMode, "timed");
  assert.equal(timedOutput.sessions.find((entry: { session: { id: string } }) => entry.session.id === timedParticipant.sessionId)?.experiment.integrationDeadlineMode, "timed");
  await buildParticipant(automaticEndParticipant.sessionId,automaticEndParticipant.issuedCode,false,true);
  console.log("Integration deadlines: same material, manual-only past cutoff and timed auto-submit PASS");

  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM survey_questions WHERE session_id=ANY($1::uuid[])",
        [[p.sessionId, late.sessionId]],
      )
    ).rows[0].n,
    0,
  );
  const manualOutput = (await research(`${root}/${run.id}/research.json`)).data;
  assert.equal(manualOutput.run.integrationDeadlineMode, "manual_only");
  assert.equal(manualOutput.sessions.length, participantAddedAfterGoalCopy ? 3 : 2);
  assert.ok(manualOutput.sessions.every((entry: { experiment: { integrationDeadlineMode: string } }) => entry.experiment.integrationDeadlineMode === "manual_only"));
  if(process.env.EXPERIMENT_RESEARCH_CHECKS==="1") {
    const result=await checkExperimentResearch({pool,base,token:researcher,learner:late.issuedCode,runId:run.id,timedRunId,timedSessionId:timedParticipant.sessionId,versionId:mat.id,sessionIds:[p.sessionId,late.sessionId]});
    await writeFile(verificationReportPath("invariants").replace(/invariants\.json$/,"experiment-research.json"),JSON.stringify(result,null,2)+"\n");
    if (process.env.VERIFY_RESEARCH_SPLIT_PARTS === "1") {
      const { checkExperimentResearchSplit } = await import("./experiment-research-split-checks.js");
      await checkExperimentResearchSplit({ pool, base, token: researcher, runId: run.id, otherRunId: timedRunId });
    }
    if(process.env.RESEARCH_BROWSER_CHECKS==="1") {
      // TEST ONLY: verified disposable DB, remove only this fixture's initial row.
      const missingId=maps.int;
      const savedInitial=(await pool.query("SELECT * FROM map_initial_snapshots WHERE map_id=$1",[missingId])).rows[0];
      assert.ok(savedInitial);
      await pool.query("DELETE FROM map_initial_snapshots WHERE map_id=$1",[missingId]);
      const missing=(await research(`/research/stage1/sessions/${p.sessionId}/analysis`)).data;
      assert.equal(missing.integrationStates.start.reason,"INITIAL_SNAPSHOT_MISSING_OR_INVALID");
      assert.equal(missing.integrationStates.start.state,null);assert.equal(missing.integrationStates.submission.state,null);
      const child=spawn(process.execPath,[process.env.npm_execpath!,"run","test:experiment-research-browser"],{cwd:"../frontend",env:{...process.env,API_BASE_URL:base,EXPERIMENT_RESEARCH_RUN:run.id,EXPERIMENT_RESEARCH_SESSION:p.sessionId,EXPERIMENT_MISSING_SNAPSHOT:"1"},stdio:"inherit",windowsHide:true});
      assert.equal((await once(child,"exit"))[0],0,"research browser");
    }
  }
  // Separate browser Session, never use completed data as an editable fixture.
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") {
    await restartApi();
    const browserRun = (
      await research(
        root,
        "POST",
        {
          name: "TEST ONLY waiting browser",
          catalogVersionId: mat.id,
          plannedParticipants: 1,
        },
        201,
      )
    ).data;
    const bp = (
      await research(
        `${root}/${browserRun.id}/participants`,
        "POST",
        { participantLabel: "TEST ONLY browser flow" },
        201,
      )
    ).data;
    const cli = process.env.npm_execpath!;
    const practiceObservationTimestamp = new Date().toISOString();
    const kitMergeEvidencePath = join(readGateDir, "integration-kit-merge.json");
    const study = await legacySixFixture(pool, {
      participantCode: "mock-contents-" + randomUUID(),
      videoUrl: "/mock.mp4",
      kitDefinitionId: "66666666-6666-4666-8666-666666666662",
      studyGroup: "CONTROL",
    });
    const selfStudy = study.stages.find(({ stageType }) => stageType === "SELF_STUDY")!;
    const directMaps = await pool.connect();
    let studyPriorId: string, studyKitId: string;
    try {
      await directMaps.query("BEGIN");
      await directMaps.query("UPDATE sessions SET status='IN_PROGRESS', started_at=now(), group_activity_seconds=600 WHERE id=$1", [study.id]);
      await directMaps.query("UPDATE session_stages SET status='COMPLETED', started_at=now(), completed_at=now() WHERE session_id=$1 AND order_index<$2",
        [study.id, selfStudy.orderIndex]);
      await directMaps.query("UPDATE session_stages SET status='IN_PROGRESS', started_at=now() WHERE id=$1", [selfStudy.id]);
      const map = async (type: "PRIOR" | "KB") => {
        const stage = study.stages.find(({ stageType }) => stageType === type + "_MAP")!;
        const result = await directMaps.query<{ id: string }>(
          "INSERT INTO maps(type,status,submitted_at,session_stage_id) VALUES ($1,'SUBMITTED',now(),$2) RETURNING id",
          [type, stage.id],
        );
        return result.rows[0].id;
      };
      studyPriorId = await map("PRIOR");
      studyKitId = await map("KB");
      const cards = await directMaps.query<{ id: string }>(
        "INSERT INTO concepts(map_id,label,position_x,position_y) VALUES ($1,'人工の始点',40,70),($1,'人工の終点',460,70) RETURNING id",
        [studyPriorId],
      );
      await directMaps.query("INSERT INTO links(map_id,label,source_concept_id,target_concept_id) VALUES ($1,'人工の直接閲覧',$2,$3)",
        [studyPriorId, cards.rows[0].id, cards.rows[1].id]);
      await directMaps.query("COMMIT");
    } catch (error) {
      await directMaps.query("ROLLBACK");
      throw error;
    } finally {
      directMaps.release();
    }
    const child = spawn(
      process.execPath,
      [cli, "run", "test:experiment-learner-browser"],
      {
        cwd: "../frontend",
        env: {
          ...process.env,
          API_BASE_URL: base,
          EXPERIMENT_BROWSER_TOKEN: bp.issuedCode,
          EXPERIMENT_BROWSER_SESSION: bp.sessionId,
          EXPERIMENT_BROWSER_RUN: browserRun.id,
          EXPERIMENT_BROWSER_KIT_MERGE_EVIDENCE: kitMergeEvidencePath,
          EXPERIMENT_PRACTICE_OBSERVATION_TIMESTAMP: practiceObservationTimestamp,
          STUDY_CONTENTS_TOKEN: study.learnerAccessToken,
          STUDY_CONTENTS_PRIOR: studyPriorId,
          STUDY_CONTENTS_KB: studyKitId,
          // Diagnostic scope is this synthetic browser child, not the suite/API.
          EXPERIMENT_SCROLL_DIAGNOSTICS: "1",
        },
        stdio: "inherit",
        windowsHide: true,
      },
    );
    const browserExit = (await once(child, "exit"))[0];
    {
      try {
        const positions = await pool.query("SELECT c.id, c.position_x, c.position_y FROM concepts c JOIN maps m ON m.id=c.map_id JOIN session_stages st ON st.id=m.session_stage_id WHERE st.session_id=$1 AND m.type='PRIOR' ORDER BY c.id LIMIT 5", [bp.sessionId]);
        console.log(JSON.stringify({ check: "scroll-coordinate-db", positions: positions.rows }));
      } catch { console.log("scroll-coordinate-db diagnostic unavailable; browser exit retained"); }
    }
    assert.equal(browserExit, 0, "learner browser");
    const kitMergeEvidence = JSON.parse(await readFile(kitMergeEvidencePath, "utf8")) as {
      sbConceptId: string;
      submittedKitPlacement: string;
      submittedMergeId: string;
      kitItemId: string;
    };
    const mergeLineage = await pool.query(
      `SELECT merged.id AS "mergeId", source.id AS "placedConceptId",
              origin.relation_type AS "originType", original_map.type AS "originalMapType",
              kit_item.id AS "kitConceptItemId", original.label AS "originalLabel",
              source.label AS "placedLabel", source.merged_into_concept_id AS "hiddenBy"
       FROM maps map
       JOIN session_stages stage ON stage.id = map.session_stage_id
       JOIN concepts merged ON merged.map_id = map.id
       JOIN concept_provenance input ON input.target_concept_id = merged.id AND input.relation_type = 'MERGED_FROM'
       JOIN concepts source ON source.id = input.source_concept_id
       JOIN concept_provenance origin ON origin.target_concept_id = source.id
       JOIN concepts original ON original.id = origin.source_concept_id
       JOIN maps original_map ON original_map.id = original.map_id
       LEFT JOIN kit_concept_items kit_item
         ON kit_item.kit_definition_id = map.kit_definition_id AND kit_item.source_concept_id = original.id
       WHERE stage.session_id = $1 AND map.type = 'INTEGRATION' AND map.status = 'SUBMITTED'
         AND merged.id = $2::uuid
       ORDER BY origin.relation_type`,
      [bp.sessionId, kitMergeEvidence.submittedMergeId],
    );
    assert.equal(mergeLineage.rowCount, 2);
    const [sbOrigin, kitOrigin] = mergeLineage.rows;
    assert.equal(sbOrigin.originType, "CLONED_FROM");
    assert.equal(sbOrigin.originalMapType, "PRIOR");
    assert.equal(sbOrigin.placedConceptId, kitMergeEvidence.sbConceptId);
    assert.equal(kitOrigin.originType, "IMPORTED_FROM");
    assert.equal(kitOrigin.originalMapType, "GOAL");
    assert.equal(kitOrigin.placedConceptId, kitMergeEvidence.submittedKitPlacement);
    assert.equal(kitOrigin.kitConceptItemId, kitMergeEvidence.kitItemId);
    assert.equal(kitOrigin.placedLabel, kitOrigin.originalLabel);
    assert.equal(sbOrigin.placedLabel, kitOrigin.placedLabel);
    assert.equal(sbOrigin.mergeId, kitOrigin.mergeId);
    assert.ok(mergeLineage.rows.every((row) => row.hiddenBy === row.mergeId));
    console.log(JSON.stringify({ check: "submitted-integration-kit-lineage", sources: mergeLineage.rows }));
    const importedRelations = await pool.query(
      `SELECT link.id, provenance.relation_type, EXISTS (
         SELECT 1 FROM kit_link_items item
         JOIN links kit_source ON kit_source.id = item.source_link_id
         WHERE item.kit_definition_id = map.kit_definition_id
           AND item.source_link_id = provenance.source_link_id
           AND kit_source.label = link.label
       ) AS source_matches_kit
       FROM maps map
       JOIN session_stages stage ON stage.id = map.session_stage_id
       JOIN links link ON link.map_id = map.id
       JOIN link_provenance provenance ON provenance.target_link_id = link.id
       WHERE stage.session_id = $1 AND map.type = 'INTEGRATION' AND map.status = 'SUBMITTED'
         AND provenance.relation_type = 'IMPORTED_FROM'`,
      [bp.sessionId],
    );
    assert.equal(importedRelations.rowCount, 1, "the participant's submitted map retains one kit relation");
    assert.equal(importedRelations.rows[0].relation_type, "IMPORTED_FROM");
    assert.equal(importedRelations.rows[0].source_matches_kit, true);
    console.log("PASS integration kit relation provenance in the submitted map");

    // This exact text was entered into local rehearsal Map/Link controls.
    // The real browser continues into normal learning afterwards; only this
    // practice-only marker must be absent from persisted research records.
    const practiceMarker = "TEST ONLY practice";
    const counts = (await pool.query(
      `SELECT
        (SELECT count(*)::int FROM concepts c
         JOIN maps m ON m.id=c.map_id JOIN session_stages st ON st.id=m.session_stage_id
         WHERE st.session_id=$1 AND c.label LIKE $2) AS concepts,
        (SELECT count(*)::int FROM links l
         JOIN maps m ON m.id=l.map_id JOIN session_stages st ON st.id=m.session_stage_id
         WHERE st.session_id=$1 AND l.label LIKE $2) AS links,
        (SELECT count(*)::int FROM map_operation_logs o
         JOIN maps m ON m.id=o.map_id JOIN session_stages st ON st.id=m.session_stage_id
         WHERE st.session_id=$1 AND to_jsonb(o)::text LIKE $2) AS legacy_logs,
        (SELECT count(*)::int FROM map_initial_snapshots s
         JOIN maps m ON m.id=s.map_id JOIN session_stages st ON st.id=m.session_stage_id
         WHERE st.session_id=$1 AND to_jsonb(s)::text LIKE $2) AS snapshots,
        (SELECT count(*)::int FROM map_history_boundaries b
         JOIN maps m ON m.id=b.map_id JOIN session_stages st ON st.id=m.session_stage_id
         WHERE st.session_id=$1 AND to_jsonb(b)::text LIKE $2) AS boundaries,
        (SELECT count(*)::int FROM research_events e
         WHERE e.session_id=$1 AND to_jsonb(e)::text LIKE $2) AS events`,
      [bp.sessionId, `%${practiceMarker}%`],
    )).rows[0];
    assert.deepEqual(counts, {
      concepts: 0, links: 0, legacy_logs: 0,
      snapshots: 0, boundaries: 0, events: 0,
    }, "practice-only text must not enter stored Session/Map/research records");

    const researchPath = `/api/research/experiment-runs/${browserRun.id}/research`;
    const exportHeaders = { Authorization: `Bearer ${researcher}` };
    for (const suffix of ["json", "csv"] as const) {
      const response = await fetch(base + `${researchPath}.${suffix}`, { headers: exportHeaders });
      assert.equal(response.status, 200, `practice non-leak ${suffix} export`);
      assert.equal((await response.text()).includes(practiceMarker), false, `practice-only text in ${suffix}`);
    }
    const workbookResponse = await fetch(base + `${researchPath}.xlsx`, { headers: exportHeaders });
    assert.equal(workbookResponse.status, 200, "practice non-leak XLSX export");
    await assertPracticeLabelsAbsentFromWorkbook(
      Buffer.from(await workbookResponse.arrayBuffer()),
      [practiceMarker],
    );
    console.log(JSON.stringify({check: "practice-no-persistence", ...counts, json: true, csv: true, xlsx: true}));

    const practiceDelivery = await pool.query(
      `SELECT count(*)::int AS events, count(r.event_id)::int AS receipts
       FROM research_events e
       LEFT JOIN client_event_receipts r ON r.session_id=e.session_id AND r.event_id=e.event_id
       WHERE e.session_id=$1 AND e.event_type='SCREEN_ENTER' AND e.client_timestamp=$2::timestamptz`,
      [bp.sessionId, practiceObservationTimestamp],
    );
    assert.deepEqual(practiceDelivery.rows[0], {events:1,receipts:1}, "exact pre-practice observation has one saved event and receipt");
    const practiceReport = await pool.query("SELECT count(*)::int AS reports FROM client_delivery_reports WHERE session_id=$1", [bp.sessionId]);
    assert.ok(practiceReport.rows[0].reports > 0, "own Session delivery metadata persisted");
    console.log(JSON.stringify({check:"practice-delivery-db",events:1,receipts:1,ownSessionReportPresent:true}));
    const endParticipant=(await research(`${root}/${browserRun.id}/participants`,"POST",{participantLabel:"TEST ONLY end browser"},201)).data;
    const bRun=(await research(root,"POST",{name:"TEST ONLY delayed identity",catalogVersionId:mat.id,plannedParticipants:0},201)).data;
    const bParticipant=(await research(`${root}/${bRun.id}/participants`,"POST",{participantLabel:"TEST ONLY identity B"},201)).data;
    await research(`${root}/${bRun.id}/start`,"POST",{});
    const endingBrowser=spawn(process.execPath,[cli,"run","test:experiment-end-browser"],{cwd:"../frontend",env:{...process.env,API_BASE_URL:base,EXPERIMENT_BROWSER_TOKEN:endParticipant.issuedCode,EXPERIMENT_BROWSER_SESSION:endParticipant.sessionId,EXPERIMENT_BROWSER_RUN:browserRun.id,EXPERIMENT_BROWSER_B_TOKEN:bParticipant.issuedCode,EXPERIMENT_BROWSER_B_RUN:bRun.id},stdio:"inherit",windowsHide:true});
    assert.equal((await once(endingBrowser,"exit"))[0],0,"end browser");

    const summaryRunId = await createTimedRunFixture(mat.id, "summary_only");
    const summaryRun = (await research(`${root}/${summaryRunId}`)).data;
    assert.equal(summaryRun.kbLinkFeedbackMode, "summary_only");
    assert.equal(summaryRun.integrationDeadlineMode, "timed");
    const summaryParticipant = (await research(`${root}/${summaryRun.id}/participants`, "POST", {
      participantLabel: "TEST ONLY summary feedback",
    }, 201)).data;
    const summaryBrowser = spawn(process.execPath, [cli, "run", "test:experiment-learner-browser"], {
      cwd: "../frontend",
      env: {
        ...process.env,
        API_BASE_URL: base,
        EXPERIMENT_BROWSER_TOKEN: summaryParticipant.issuedCode,
        EXPERIMENT_BROWSER_SESSION: summaryParticipant.sessionId,
        EXPERIMENT_BROWSER_RUN: summaryRun.id,
        VERIFY_TIMED_INTEGRATION_BROWSER: "1",
        EXPERIMENT_PRACTICE_OBSERVATION_TIMESTAMP: new Date().toISOString(),
      },
      stdio: "inherit",
      windowsHide: true,
    });
    assert.equal((await once(summaryBrowser, "exit"))[0], 0, "summary-only learner browser");

  }
  await checkExperimentEnd(pool,base,run.id);

  if (enabledVerification) {
    await verifyRehearsalKbSkip(mat.id, goal.kitDefinitionId);
  }
  await writeFile(
    verificationReportPath("invariants").replace(
      /invariants\.json$/,
      "learner-flow.json",
    ),
    JSON.stringify(
      {
        syntheticOnly: true,
        protocol: "SBKB_INTEGRATION_V1",
        flowMode: enabledVerification ? "enabled" : "preview",
        checks: [
          "start prerequisite/idempotency/late participant/fixed version",
          "separate Sessions and forbidden researcher access",
          "seed/provenance/replay/Undo/Redo",
          "KB mismatch/current match/position signature/structural invalidation/server submit",
          "integration merge/release/manual and automatic submit/explicit Next/completion",
          "legacy regression is separate full suite",
        ],
        maps,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`Experiment learner API flow: PASS (synthetic DB, ${enabledVerification ? "enabled" : "preview"})`);
} finally {
  await stopApi();
  await pool.end();
  await rm(readGateDir,{recursive:true,force:true});
}
