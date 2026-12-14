/** Exercise the duration configuration against the real API with synthetic data only. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { verificationReportPath, verifyMockTestUrl } from "./mock-db.js";

const databaseUrl = process.env.DATABASE_URL;
const researcher = process.env.RESEARCHER_API_TOKEN;
assert.ok(databaseUrl && researcher?.startsWith("mock-only-"));
await verifyMockTestUrl(databaseUrl);
const pool = new Pool({ connectionString: databaseUrl });
const materials = "/research/materials", runs = "/research/experiment-runs";
type Mode = "unset" | "0" | "1";
type Options = { key?: string; token?: string; headers?: Record<string, string>; auditSaved?: boolean };
const r05Headers = { "X-R05-Duration-Contract": "1" };
type Api = { base: string; stop(): Promise<void> };
const processes = new Set<Api>();
const cases: Array<{ mode: Mode; checks: string[] }> = [];
const rejectedStarts: Array<{ label: string; status: number; reason: string }> = [];

async function start(mode: Mode): Promise<Api> {
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const addr = listener.address();
  assert.ok(addr && typeof addr !== "string");
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  const base = "http://127.0.0.1:" + addr.port;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    API_BIND_ADDRESS: "127.0.0.1",
    PORT: String(addr.port),
    STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1",
    STAGE1_EXPERIMENT_LEARNER_ENABLED: "0",
  };
  delete env.STAGE1_NULL_INTEGRATION_SECONDS_WRITES;
  if (mode !== "unset") env.STAGE1_NULL_INTEGRATION_SECONDS_WRITES = mode;
  const child = spawn(process.execPath, ["dist/index.js"], { env, stdio: "ignore", windowsHide: true });
  const exit = once(child, "exit");
  const api = {
    base,
    async stop() {
      processes.delete(api);
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill();
      await exit;
    },
  };
  processes.add(api);
  for (let i = 0; i < 150 && child.exitCode === null; ++i) {
    if (await fetch(base + "/api/health", { signal: AbortSignal.timeout(500) }).then(r => r.ok, () => false)) return api;
    await delay(100);
  }
  throw new Error("isolated duration verification API not ready");
}
async function call(api: Api, path: string, method = "GET", body?: unknown, status = 200, options?: Options) {
  const response = await fetch(api.base + "/api" + path, {
    method,
    headers: {
      Authorization: "Bearer " + (options?.token ?? researcher),
      "Content-Type": "application/json",
      "Idempotency-Key": options?.key ?? randomUUID(),
      ...options?.headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const value = await response.json();
  assert.equal(response.status, status, method + " " + path + (value?.error ? " " + value.error : ""));
  if (options?.auditSaved) assert.equal(response.headers.get("X-R05-Audit-Saved"), "true");
  return value;
}

async function snapshotR05(version: string, key: string) {
  return (await pool.query(
    "SELECT (SELECT to_jsonb(r) FROM r05_test_runs r WHERE r.material_version_id=$1) AS run, " +
    "(SELECT to_jsonb(e) FROM r05_execution e JOIN r05_test_runs r ON r.id=e.test_run_id WHERE r.material_version_id=$1) AS execution, " +
    "(SELECT to_jsonb(a) FROM r05_submission_acceptances a WHERE a.material_version_id=$1) AS acceptance, " +
    "(SELECT to_jsonb(q) FROM r05_storage_requests q WHERE q.request_key=$2) AS receipt, " +
    "(SELECT count(*)::int FROM r05_storage_audit a WHERE a.material_version_id=$1) AS stored_audits",
    [version, key],
  )).rows[0];
}
async function rejectStart(
  api: Api, version: string, label: string, body: unknown, status: number,
  reason: string, options: Options = { headers: r05Headers },
) {
  const key = options.key ?? randomUUID();
  const before = await snapshotR05(version, key);
  const priorAudits = (await pool.query<{ id: string }>(
    "SELECT id FROM r05_execution_audit WHERE action='POST' AND test_run_id IS NULL",
  )).rows.map(row => row.id);
  const value = await call(api, materials + "/" + version + "/r05", "POST", body, status,
    { ...options, key, auditSaved: true });
  assert.equal(value.error, reason, label);
  assert.deepEqual(await snapshotR05(version, key), before, label + ": run, phase, deadline, acceptance and receipts");
  const audit = await pool.query(
    "SELECT http_status,outcome,reason_code FROM r05_execution_audit " +
    "WHERE action='POST' AND test_run_id IS NULL AND NOT(id=ANY($1::uuid[]))",
    [priorAudits],
  );
  assert.deepEqual(audit.rows, [{ http_status: status, outcome: status >= 500 ? "FAILURE" : "REJECTED", reason_code: reason }], label);
  rejectedStarts.push({ label, status, reason });
}

async function claim(api: Api, participant: { sessionId: string; issuedCode: string }) {
  const client = randomBytes(32).toString("base64url");
  const proof = await call(api, "/experiment-client/claim", "POST", {}, 200, {
    token: participant.issuedCode,
    headers: { "X-Experiment-Client": client },
  });
  return {
    token: participant.issuedCode,
    headers: {
      "X-Experiment-Client": client,
      "X-Experiment-Generation": String(proof.deviceGeneration),
      "X-Experiment-Origin-Client": proof.clientId,
      "X-Experiment-Origin-Generation": String(proof.deviceGeneration),
    },
  };
}

try {
  const unset = await start("unset");
  const goal = await call(unset, "/research/goal-maps/import", "POST", {
    format: "sb-kb-goal-map", schemaVersion: 1,
    goalMap: {
      title: "TEST ONLY duration modes",
      concepts: [{ id: "seed", label: "TEST ONLY seed", position: { x: 80, y: 100 } }],
      links: [],
    },
  }, 201);
  const asset = (await call(unset, materials + "/assets")).assets.find((x: { kitId: string }) => x.kitId === goal.kitDefinitionId);
  assert.ok(asset?.concepts.length);
  const input = {
    title: "TEST ONLY duration modes", researcherDescription: "", videoRef: "/test-only.mp4",
    sbInstructions: "TEST ONLY SB", kbInstructions: "TEST ONLY KB", integrationInstructions: "TEST ONLY integration",
    kitId: asset.kitId, seedConceptItemIds: [asset.concepts[0].id], integrationSeconds: 73,
  };
  // Preserve an actual historical value in fixtures. New intake will discard the old field.
  async function publishLegacy(api: Api, title: string) {
    const historical = (await pool.query(
      "WITH series AS (INSERT INTO material_catalog_series DEFAULT VALUES RETURNING id) " +
      "INSERT INTO material_catalog_versions(series_id,version_number,body) SELECT id,1,$1 FROM series RETURNING id,edit_revision",
      [{ ...input, title }],
    )).rows[0];
    const result = await call(api, materials + "/" + historical.id + "/publish", "POST",
      { expectedRevision: historical.edit_revision });
    return result.id as string;
  }
  const legacy = { id: await publishLegacy(unset, input.title) };
  const boundaryLegacy = await publishLegacy(unset, "TEST ONLY duration bounds");
  assert.equal((await call(unset, materials + "/" + legacy.id)).body.integrationSeconds, 73);
  const legacyR05 = materials + "/" + legacy.id + "/r05";
  await rejectStart(unset, legacy.id, "unset/legacy/omitted", { executionId: randomUUID() }, 400, "r05_duration_required");
  await rejectStart(unset, legacy.id, "unset/legacy/valid", { executionId: randomUUID(), integrationSeconds: 120 }, 503, "r05_duration_disabled");
  const oldExecution = randomUUID(), legacyR05Key = randomUUID();
  const legacyR05Result = await call(unset, legacyR05, "POST", { executionId: oldExecution }, 200, { key: legacyR05Key });
  assert.equal((await call(unset, legacyR05)).run.integrationSeconds, 73);
  const draft = await call(unset, materials, "POST", {}, 201);
  const save = await call(unset, materials + "/" + draft.id, "PUT", { expectedRevision: draft.editRevision, body: input });
  const publication = { expectedRevision: save.editRevision }, publishKey = randomUUID();
  const publishPath = materials + "/" + draft.id + "/publish";
  assert.equal((await call(unset, materials + "/" + draft.id)).body.integrationSeconds, null);
  const draftPath = materials + "/" + draft.id;
  const unsetCheck = await call(unset, draftPath + "/check", "POST", {});
  assert.equal(unsetCheck.ready, true);
  assert.equal(unsetCheck.publicationPaused, true);
  assert.equal((await call(unset, publishPath, "POST", publication, 503, { key: publishKey })).error, "material_publication_paused");
  assert.equal((await call(unset, draftPath, "GET")).body.title, input.title);
  cases.push({ mode: "unset", checks: ["legacy publish and legacy R05 work", "new NULL publish and explicit R05 are blocked"] });
  await unset.stop();

  const zero = await start("0");
  await rejectStart(zero, boundaryLegacy, "0/legacy/omitted", { executionId: randomUUID() }, 400, "r05_duration_required");
  await rejectStart(zero, boundaryLegacy, "0/legacy/valid", { executionId: randomUUID(), integrationSeconds: 120 }, 503, "r05_duration_disabled");
  assert.equal((await call(zero, draftPath + "/check", "POST", {})).publicationPaused, true);
  assert.equal((await call(zero, publishPath, "POST", publication, 503, { key: publishKey })).error, "material_publication_paused");
  assert.deepEqual(await call(zero, legacyR05, "POST", { executionId: oldExecution }, 200, { key: legacyR05Key }), legacyR05Result);
  const legacyView = await call(zero, legacyR05);
  await call(zero, legacyR05 + "/" + legacyR05Result.id + "/operations", "POST", {
    executionId: oldExecution, expectedRevision: legacyView.run.revision, action: "LESSON_COMPLETE",
    data: { viewed: true },
  });
  assert.equal((await call(zero, legacyR05)).run.phase, "SB");
  cases.push({ mode: "0", checks: ["NULL publication remains blocked", "legacy R05 retry and operation after restart succeed"] });
  await zero.stop();

  const enabled = await start("1");
  assert.equal((await call(enabled, draftPath + "/check", "POST", {})).publicationPaused, false);
  const material = await call(enabled, publishPath, "POST", publication, 200, { key: publishKey });
  const emptyStart = { executionId: randomUUID() };
  await rejectStart(enabled, boundaryLegacy, "1/legacy/omitted", emptyStart, 400, "r05_duration_required");
  await rejectStart(enabled, material.id, "1/NULL/omitted", emptyStart, 400, "r05_duration_required");
  await rejectStart(enabled, material.id, "legacy client/NULL/omitted", emptyStart, 400, "r05_duration_required", {});
  for (const integrationSeconds of [null, 0, -1, 1.25, 2147483648, "73"]) {
    await rejectStart(enabled, boundaryLegacy, "1/legacy/invalid/" + integrationSeconds,
      { ...emptyStart, integrationSeconds }, 400, "invalid_request");
  }
  await rejectStart(enabled, boundaryLegacy, "legacy client/explicit seconds",
    { ...emptyStart, integrationSeconds: 73 }, 409, "r05_duration_client_update_required", {});
  const maxPath = materials + "/" + boundaryLegacy + "/r05";
  const maxKey = randomUUID();
  const maxBody = { ...emptyStart, integrationSeconds: 2147483647 };
  const maxRun = await call(enabled, maxPath, "POST", maxBody, 200, { key: maxKey, headers: r05Headers });
  const maxState = await snapshotR05(boundaryLegacy, maxKey);
  assert.equal(maxState.execution.integration_seconds, 2147483647);
  assert.equal(maxState.execution.phase, "LESSON");
  assert.equal(maxState.execution.integration_started_at, null);
  assert.equal(maxState.acceptance, null);
  assert.equal(maxState.stored_audits, 1);
  assert.equal(maxState.receipt.result.id, maxRun.id);
  assert.deepEqual(await call(enabled, maxPath, "POST", maxBody, 200, { key: maxKey, headers: r05Headers }), maxRun);
  await rejectStart(enabled, boundaryLegacy, "committed max/header with omitted seconds",
    emptyStart, 400, "r05_duration_required", { key: maxKey, headers: r05Headers });

  const run = await call(enabled, runs, "POST", { catalogVersionId: material.id, name: "TEST ONLY null material", plannedParticipants: 1 }, 201);
  assert.equal(run.integrationSeconds, null);
  assert.equal(run.integrationDeadlineMode, "manual_only");
  const participant = await call(enabled, runs + "/" + run.id + "/participants", "POST", { participantLabel: "TEST ONLY duration modes" }, 201);
  await call(enabled, runs + "/" + run.id + "/start", "POST", {});
  const options = await claim(enabled, participant);
  const session = "/sessions/" + participant.sessionId;
  const flow = await call(enabled, session + "/flow", "GET", undefined, 200, options);
  assert.equal(flow.session.groupActivitySeconds, null);
  const stage = (type: string) => "/session-stages/" + flow.stages.find((s: { stageType: string }) => s.stageType === type).id;
  await call(enabled, session + "/start", "POST", {}, 200, options);
  await call(enabled, stage("LESSON") + "/start", "POST", {}, 200, options);
  const independentPath = materials + "/" + material.id + "/r05";
  const r05Key = randomUUID(), r05Body = { executionId: randomUUID(), integrationSeconds: 120 };
  const r05 = await call(enabled, independentPath, "POST", r05Body, 200, { key: r05Key, headers: r05Headers });
  await rejectStart(enabled, material.id, "1/committed key/changed seconds",
    { ...r05Body, integrationSeconds: 121 }, 409, "request_conflict", { key: r05Key, headers: r05Headers });
  cases.push({ mode: "1", checks: ["NULL publication works", "explicit manual run and learner registration work", "R05 duration replay conflicts with a changed value"] });
  const pausedLegacy = await publishLegacy(enabled, "TEST ONLY duration paused");
  await enabled.stop();

  const paused = await start("0");
  await rejectStart(paused, pausedLegacy, "paused/legacy/omitted", emptyStart, 400, "r05_duration_required");
  await rejectStart(paused, pausedLegacy, "paused/legacy/valid", { ...emptyStart, integrationSeconds: 120 }, 503, "r05_duration_disabled");
  await rejectStart(paused, material.id, "paused/committed key/changed seconds",
    { ...r05Body, integrationSeconds: 121 }, 409, "request_conflict", { key: r05Key, headers: r05Headers });
  assert.deepEqual(await call(paused, publishPath, "POST", publication, 200, { key: publishKey }), material);
  assert.deepEqual(await call(paused, independentPath, "POST", r05Body, 200, { key: r05Key, headers: r05Headers }), r05);
  const me = await call(paused, "/me", "GET", undefined, 200, { token: participant.issuedCode });
  assert.equal(me.sessionId, participant.sessionId);
  await call(paused, stage("LESSON") + "/complete", "POST", {}, 200, options);
  await call(paused, stage("PRIOR_MAP") + "/start", "POST", {}, 200, options);
  await call(paused, stage("PRIOR_MAP") + "/prior-map", "POST", {}, 201, options);
  const independent = await call(paused, independentPath, "GET", undefined, 200, { headers: r05Headers });
  assert.equal(independent.independentStartEnabled, false);
  assert.equal(independent.run.integrationSeconds, 120);
  await call(paused, independentPath + "/" + r05.id + "/operations", "POST", {
    executionId: r05Body.executionId, expectedRevision: independent.run.revision, action: "LESSON_COMPLETE",
    data: { viewed: true },
  }, 200, { headers: r05Headers });
  assert.equal((await call(paused, independentPath, "GET", undefined, 200, { headers: r05Headers })).run.phase, "SB");
  cases.push({ mode: "0", checks: ["already committed receipts replay", "NULL learner code and device still work", "active R05 can continue after API restart"] });
  await writeFile(verificationReportPath("invariants").replace(/invariants\.json$/, "integration-duration-modes.json"),
    JSON.stringify({ status: "PASS", cases, rejectedStarts }, null, 2) + "\n");
  console.log("Integration duration settings: unset/0/1/paused-again PASS");
} finally {
  await Promise.all([...processes].map(api => api.stop()));
  await pool.end();
}
