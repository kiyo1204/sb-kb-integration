// Runs only against a guarded, dedicated synthetic database.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Pool, type PoolClient } from "pg";
import {
  createRunDeletionIssuer,
  createRunDeletionStore,
  type RunDeletionPurpose,
} from "../experiment-run-deletion.js";
import { verifyMockTestUrl } from "./mock-db.js";
import { requireDisposableRunDeletionState } from "./run-deletion-mock-contract.js";
import {
  prepareRunDeletionFixtures,
  publishRunDeletionMaterials,
  snapshotRunDeletionData,
  type Run,
} from "./run-deletion-fixtures.js";

const url = process.env.DATABASE_URL!;
const database = new URL(url).pathname.slice(1);
assert.match(database, /^stage1_mock_run_delete_[a-f0-9]{8}$/);
assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
assert.equal(process.env.NODE_ENV, "development");
await verifyMockTestUrl(url);
let material = process.env.RUN_DELETION_CATALOG_VERSION;
let legacyMaterial = process.env.RUN_DELETION_LEGACY_VERSION;
const out = process.env.RUN_DELETION_OUTPUT ?? "";
assert.ok(out, "A dedicated output directory is required");
const pool = new Pool({
  connectionString: url,
  max: 10,
  connectionTimeoutMillis: 5000,
});

const roles = {
  DELETE: "sbkb_run_deletion_operator",
  LOOKUP: "sbkb_run_deletion_reader",
  TERMINATE: "sbkb_run_deletion_terminator",
  ISSUE: "sbkb_run_deletion_issuer",
};
const scoped =
  (scope: keyof typeof roles) =>
  async (statement: string, parameters: unknown[]) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      await client.query("SET LOCAL ROLE " + roles[scope]);
      await client.query("SET LOCAL statement_timeout = '12s'");
      const result = await client.query(statement, parameters);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
const generation = randomUUID();
const issuerId = randomUUID();
const issuer = createRunDeletionIssuer(scoped("ISSUE"), generation);
let operator = createRunDeletionStore(scoped("DELETE"), generation);
const reader = createRunDeletionStore(scoped("LOOKUP"), generation);
const terminator = createRunDeletionStore(scoped("TERMINATE"), generation);
const store = { DELETE: operator, LOOKUP: reader, TERMINATE: terminator };
const hash = (v: string) =>
  createHash("sha256").update(v, "utf8").digest("hex");
const privateValue = () => randomBytes(32).toString("hex");
const researcher = "mock-only-" + privateValue();
const report: string[] = [];
function pass(note: string) {
  report.push(note);
  console.log(note);
}

type ResponseBody = {
  id?: string;
  error?: string;
  sessionId?: string;
  credentialGeneration?: number;
  issuedCode?: string;
  registeredSessions?: number;
};
let api: ChildProcess | undefined;
let base: string;
const path = "/api/research/experiment-runs";
async function startApi() {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  base = "http://127.0.0.1:" + port;
  api = spawn(process.execPath, ["dist/index.js"], {
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      RESEARCHER_API_TOKEN: researcher,
      API_BIND_ADDRESS: "127.0.0.1",
      PORT: String(port),
      STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1",
      STAGE1_EXPERIMENT_LEARNER_ENABLED: "0",
      STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1",
      STAGE1_EXPORT_CACHE_ROOT: join(out, "exports"),
    },
  });
  for (let i = 0; i < 120 && api.exitCode === null; i++) {
    if (
      await fetch(base + "/api/health").then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await delay(100);
  }
  throw new Error("guarded API readiness");
}
async function stopApi() {
  if (api?.exitCode === null && api.signalCode === null) {
    const exited = once(api, "close");
    api.kill();
    await exited;
  }
  api = undefined;
}
async function call(
  suffix: string,
  method = "GET",
  data?: object,
  key: string = randomUUID(),
  token = researcher,
) {
  const response = await fetch(base + path + suffix, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Idempotency-Key": key,
      "Content-Type": "application/json",
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  // The application intentionally has no deletion handler in phase 1.
  const body = response.headers
    .get("content-type")
    ?.includes("application/json")
    ? ((await response.json()) as ResponseBody)
    : {};
  return { status: response.status, body };
}
async function create(
  label: string,
  kind = "normal",
  catalogVersionId = material,
): Promise<Run> {
  const name = "TEST ONLY " + label + " " + randomUUID().slice(0, 8);
  const input = {
    name,
    catalogVersionId,
    plannedParticipants: 3,
    runKind: kind,
  };
  const key = randomUUID();
  const response = await call("", "POST", input, key);
  assert.equal(response.status, 201, response.body.error);
  assert.ok(response.body.id);
  return { id: response.body.id, name, input, key };
}
const register = (run: Run) =>
  call("/" + run.id + "/participants", "POST", {
    participantLabel: "TEST ONLY synthetic",
  });
const start = (run: Run) => call("/" + run.id + "/start", "POST", {});
const end = (run: Run) =>
  call("/" + run.id + "/end", "POST", { confirmed: true });
const visible = (run: Run, hidden = true, expectedRevision = 0) =>
  call("/" + run.id + "/visibility", "PUT", { hidden, expectedRevision });

async function credential(
  run: Run,
  purpose: RunDeletionPurpose = "DELETE",
  service = store[purpose],
  authorizer = issuer,
) {
  const tabProof = privateValue();
  const requested = await service.requestApproval(run.id, purpose, tabProof);
  await authorizer.approve(requested, issuerId);
  return {
    ...(await service.exchange(requested, tabProof)),
    tabProof,
    requested,
  };
}
async function prepare(run: Run) {
  const auth = await credential(run);
  const preview = await operator.preview(run.id, auth);
  assert.equal(preview.target.id, run.id);
  assert.equal(preview.target.name, run.name);
  const proof = JSON.parse(
    Buffer.from(preview.confirmation.split(".")[0], "base64url").toString(),
  );
  assert.equal(proof.createdAt, preview.target.createdAt);
  assert.equal(proof.deadlineMode, preview.target.deadlineMode);
  assert.equal(proof.issuanceId, auth.requested);
  const input = {
    confirmation: preview.confirmation,
    name: run.name,
    reason: "created_by_mistake" as const,
  };
  const receipt = await operator.reserve(run.id, randomUUID(), auth, input);
  assert.equal(receipt.state, "PENDING");
  return { auth, input, receipt, fingerprint: proof.fingerprint as string };
}
type Preparation = Awaited<ReturnType<typeof prepare>>;
function confirm(p: Preparation) {
  return operator.confirm(p.receipt, p.auth, p.input);
}
async function blocked(action: () => Promise<unknown>, code: string) {
  await assert.rejects(async () => action(), { message: code });
}
async function denied(run: Run, code: string) {
  const auth = await credential(run);
  await blocked(() => operator.preview(run.id, auth), code);
  // Exercise the database boundary directly with a valid scoped grant, even
  // when an earlier check prevented the service from issuing a confirmation.
  await blocked(
    () =>
      scoped("DELETE")(
        "SELECT run_deletion.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          generation,
          run.id,
          randomUUID(),
          hash(auth.credential),
          hash(auth.tabProof),
          auth.requested,
          "0".repeat(64),
          run.name,
          "created_by_mistake",
          auth.expiresAt,
        ],
      ),
    code,
  );
}
async function state(run: Run) {
  const result = await pool.query(
    `
    SELECT
      (SELECT state FROM experiment_runs WHERE id = $1) AS state,
      EXISTS(SELECT 1 FROM experiment_run_catalog WHERE run_id = $1) catalog,
      EXISTS(SELECT 1 FROM run_deletion.receipts WHERE run_id = $1) receipt,
      (SELECT count(*)::int FROM experiment_run_audit WHERE target_id = $1 AND action = 'DELETE' AND outcome = 'SUCCESS') audits
  `,
    [run.id],
  );
  return result.rows[0];
}
async function committed(run: Run) {
  assert.deepEqual(await state(run), {
    state: null,
    catalog: false,
    receipt: true,
    audits: 1,
  });
  const result = await reader.lookup(run.id, await credential(run, "LOOKUP"));
  assert.equal(result.state, "CONFIRMED");
  assert.equal(result.id, run.id);
  assert.ok(result.state === "CONFIRMED" && result.deletedAt);
}
async function waitBlocked(fragment: string) {
  const expiry = Date.now() + 5000;
  while (Date.now() < expiry) {
    const waiting = await pool.query(
      `
      SELECT 1 FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
        AND query LIKE $1 AND wait_event_type = 'Lock'
    `,
      [fragment],
    );
    if (waiting.rowCount) return;
    await delay(25);
  }
  throw new Error(
    "expected both requests to queue at database locks: " + fragment,
  );
}
async function ordering(
  run: Run,
  ...actions: Array<[string, () => Promise<unknown>]>
) {
  const lock = await pool.connect();
  const inFlight: Promise<unknown>[] = [];
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT id FROM experiment_runs WHERE id=$1 FOR UPDATE", [
      run.id,
    ]);
    for (const [query, action] of actions) {
      const pending = action();
      void pending.catch(() => undefined);
      inFlight.push(pending);
      await waitBlocked(query);
    }
    await lock.query("COMMIT");
    return await Promise.all(inFlight);
  } finally {
    await lock.query("ROLLBACK").catch(() => undefined);
    lock.release();
    await Promise.allSettled(inFlight);
  }
}
const confirmSql = "SELECT run_deletion.confirm(%";
const registerSql =
  "SELECT 1 FROM experiment_runs r JOIN experiment_run_catalog%";
const lifecycleSql =
  "SELECT r.* FROM experiment_runs r JOIN experiment_run_catalog%";
const visibilitySql =
  "SELECT r.id FROM experiment_runs r JOIN experiment_run_catalog%";

async function assertSchemaRejects(
  alter: string,
  cleanup: string,
  code = "unexpected_run_deletion_mock_contract",
) {
  await pool.query(alter);
  try {
    await blocked(() => verifyMockTestUrl(url), code);
  } finally {
    await pool.query(cleanup);
  }
  await verifyMockTestUrl(url);
}

async function verifyPrivileges() {
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE ROLE mock_run_delete_regular NOLOGIN");
    await client.query(
      "GRANT SELECT ON experiment_runs TO mock_run_delete_regular",
    );
    await client.query("SET LOCAL ROLE mock_run_delete_regular");
    await assert.rejects(
      client.query("DELETE FROM experiment_runs WHERE false"),
      { code: "42501" },
    );
    await client.query("ROLLBACK");
    await client.query("BEGIN");
    await client.query("CREATE ROLE mock_run_delete_regular NOLOGIN");
    await client.query("SET LOCAL ROLE mock_run_delete_regular");
    await assert.rejects(
      client.query("SELECT run_deletion.request_approval(NULL,NULL,NULL,NULL)"),
      { code: "42501" },
    );
    await client.query("ROLLBACK");
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
  await assert.rejects(
    scoped("ISSUE")("SELECT run_deletion.lookup(NULL,NULL,NULL,NULL)", []),
    { code: "42501" },
  );
  await assert.rejects(
    scoped("LOOKUP")("SELECT run_deletion.approval_history(NULL,NULL)", []),
    { code: "42501" },
  );
  await assert.rejects(
    scoped("LOOKUP")(
      "SELECT run_deletion.terminate(NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
      [],
    ),
    { code: "42501" },
  );
  await assert.rejects(
    scoped("DELETE")("SELECT run_deletion.approve(NULL,NULL,NULL)", []),
    { code: "42501" },
  );
}

async function checkProductRoutes(run: Run) {
  assert.equal((await call("/" + run.id, "DELETE")).status, 404);
  assert.equal((await call("/" + run.id + "/deletion-preview")).status, 404);
  assert.equal(
    (await call("/" + run.id + "/deletion-exchange", "POST", {})).status,
    404,
  );
}

try {
  let prior = process.env.RUN_DELETION_PREEXISTING
    ? (JSON.parse(process.env.RUN_DELETION_PREEXISTING) as {
        manual: Run;
        rehearsal: Run;
      })
    : undefined;
  if (!material && !legacyMaterial && !prior) {
    const fixture = await prepareRunDeletionFixtures(url, pool, async () => {
      await startApi();
      try {
        const materials = await publishRunDeletionMaterials(
          base,
          researcher,
          pool,
        );
        const manual = await create(
          "before migration normal",
          "normal",
          materials.material,
        );
        const rehearsal = await create(
          "before migration rehearsal",
          "rehearsal",
          materials.material,
        );
        const protectedRun = await create(
          "before migration protected",
          "normal",
          materials.material,
        );
        assert.equal((await register(protectedRun)).status, 201);
        assert.equal((await start(protectedRun)).status, 200);
        return { ...materials, manual, rehearsal };
      } finally {
        await stopApi();
      }
    });
    ({ material, legacyMaterial } = fixture);
    prior = fixture;
    pass(
      `Populated forward migration preserved ${Object.keys(fixture.baseline.data).length} existing tables and ${fixture.baseline.foreignKeys.length} foreign keys`,
    );
  }
  assert.ok(material && legacyMaterial, "Both synthetic editions are required");
  await verifyMockTestUrl(url);
  await verifyPrivileges();
  const requestTarget = { id: randomUUID(), name: "unavailable" };
  await blocked(
    () => operator.requestApproval(requestTarget.id, "DELETE", privateValue()),
    "run_delete_disabled",
  );
  assert.equal(
    (await pool.query("SELECT generation FROM run_deletion.control")).rows[0]
      .generation,
    null,
  );
  const uninitialized = await pool.connect();
  try {
    await requireDisposableRunDeletionState(uninitialized);
  } finally {
    uninitialized.release();
  }
  await assertSchemaRejects(
    "CREATE SCHEMA run_deletion_unexpected",
    "DROP SCHEMA run_deletion_unexpected",
    "unexpected_database_schema",
  );
  await assertSchemaRejects(
    "CREATE TABLE run_deletion.unexpected(test integer)",
    "DROP TABLE run_deletion.unexpected",
  );
  await assertSchemaRejects(
    "ALTER SCHEMA run_deletion OWNER TO stage1mock",
    "ALTER SCHEMA run_deletion OWNER TO sbkb_run_deletion_owner",
  );
  await assertSchemaRejects(
    "GRANT USAGE ON SCHEMA run_deletion TO PUBLIC",
    "REVOKE USAGE ON SCHEMA run_deletion FROM PUBLIC",
  );
  await assertSchemaRejects(
    "GRANT EXECUTE ON FUNCTION run_deletion.confirm(uuid,uuid,uuid,uuid,text,text,uuid,text,text,text,timestamptz) TO PUBLIC",
    "REVOKE EXECUTE ON FUNCTION run_deletion.confirm(uuid,uuid,uuid,uuid,text,text,uuid,text,text,text,timestamptz) FROM PUBLIC",
  );
  await assertSchemaRejects(
    "GRANT sbkb_run_deletion_owner TO sbkb_run_deletion_operator",
    "REVOKE sbkb_run_deletion_owner FROM sbkb_run_deletion_operator",
  );
  await startApi();
  const normal = prior?.manual ?? (await create("unused normal"));
  const rehearsal =
    prior?.rehearsal ?? (await create("unused rehearsal", "rehearsal"));
  await checkProductRoutes(normal);
  pass(
    "Default off, no product deletion routes, least privilege and structural/ownership/ACL rejection",
  );

  await pool.query(
    "UPDATE run_deletion.control SET generation=$1, enabled=true",
    [generation],
  );
  const resetGuard = await pool.connect();
  try {
    await blocked(
      () => requireDisposableRunDeletionState(resetGuard),
      "mock_reset_run_deletion_evidence",
    );
  } finally {
    resetGuard.release();
  }
  for (const run of [normal, rehearsal]) {
    assert.ok(
      run.key && run.input,
      "Original creation key and payload are required for replay",
    );
    const priorReplay = await call("", "POST", run.input, run.key);
    assert.equal(priorReplay.status, 201);
    assert.equal(priorReplay.body.id, run.id);
  }
  const historical = "TEST ONLY unused timed " + randomUUID().slice(0, 8);
  const legacy = (
    await pool.query(
      `
    WITH r AS (
      INSERT INTO experiment_runs(request_key, request_hash, material_version_id, planned_participants)
      SELECT gen_random_uuid(), repeat('1',64), foundation_version_id, 3
        FROM material_catalog_versions WHERE id = $1 RETURNING id
    ), x AS (
      INSERT INTO experiment_run_catalog(run_id, catalog_version_id, name, request_hash, run_kind, integration_deadline_mode)
      SELECT id, $1, $2, repeat('2',64), 'normal', 'timed' FROM r RETURNING run_id
    )
    INSERT INTO experiment_run_audit(action, target_id, http_status, outcome, reason_code)
      SELECT 'CREATE', run_id, 201, 'SUCCESS', 'ok' FROM x RETURNING target_id AS id
  `,
      [legacyMaterial, historical],
    )
  ).rows[0] as { id: string };
  assert.ok(legacy.id);
  const timed: Run = { ...legacy, name: historical };

  await checkProductRoutes(normal);
  await assert.rejects(
    pool.query("DELETE FROM experiment_runs WHERE id=$1", [normal.id]),
    { message: "experiment_record_immutable" },
  );
  await assert.rejects(
    pool.query("DELETE FROM experiment_run_catalog WHERE run_id=$1", [
      normal.id,
    ]),
    { message: "experiment_record_immutable" },
  );
  pass(
    "Product routes absent even with the synthetic control enabled. Direct row deletion refused",
  );

  const tab = privateValue();
  const issueRef = await operator.requestApproval(normal.id, "DELETE", tab);
  await blocked(
    () => operator.exchange(issueRef, tab),
    "run_delete_permission_required",
  );
  await issuer.approve(issueRef, issuerId);
  await blocked(
    () => operator.exchange(issueRef, privateValue()),
    "run_delete_permission_required",
  );
  const exchanges = await Promise.allSettled([
    operator.exchange(issueRef, tab),
    operator.exchange(issueRef, tab),
  ]);
  const exchange = exchanges.find((entry) => entry.status === "fulfilled");
  assert.equal(
    exchanges.filter((entry) => entry.status === "fulfilled").length,
    1,
  );
  assert.ok(exchange && exchange.status === "fulfilled");
  const auth = { ...exchange.value, tabProof: tab };
  await blocked(
    () => operator.preview(rehearsal.id, auth),
    "run_delete_permission_required",
  );
  await blocked(
    () => operator.preview(normal.id, { ...auth, tabProof: privateValue() }),
    "run_delete_permission_required",
  );
  await blocked(
    () => reader.lookup(normal.id, auth),
    "run_delete_permission_required",
  );
  const lookupOnly = await credential(normal, "LOOKUP");
  await blocked(
    () => operator.preview(normal.id, lookupOnly),
    "run_delete_permission_required",
  );
  const history = await issuer.history(new Date(Date.now() - 60000));
  assert.ok(
    history.some(
      (row) =>
        row.id === issueRef &&
        row.run_id === normal.id &&
        row.issuer_id === issuerId,
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(history),
    new RegExp(auth.credential + "|" + hash(tab) + "|" + tab),
  );

  const expired = await operator.requestApproval(normal.id, "DELETE", tab);
  await issuer.approve(expired, issuerId);
  await pool.query(
    "UPDATE run_deletion.approvals SET approved_at=clock_timestamp()-interval '11 minutes' WHERE id=$1",
    [expired],
  );
  await blocked(
    () => operator.exchange(expired, tab),
    "run_delete_permission_required",
  );
  const revokedBefore = await operator.requestApproval(
    normal.id,
    "DELETE",
    tab,
  );
  await issuer.approve(revokedBefore, issuerId);
  await issuer.revoke(revokedBefore);
  await blocked(
    () => operator.exchange(revokedBefore, tab),
    "run_delete_permission_required",
  );
  await pool.query(
    "UPDATE run_deletion.grants SET expires_at=clock_timestamp()-interval '1 second' WHERE approval_id=$1",
    [issueRef],
  );
  await blocked(
    () => operator.preview(normal.id, auth),
    "run_delete_permission_required",
  );
  assert.equal(
    (
      await reader
        .lookup(randomUUID(), await credential(requestTarget, "LOOKUP"))
        .catch((error) => error)
    ).message,
    "run_delete_permission_required",
  );
  assert.equal(
    (
      await reader.lookup(
        requestTarget.id,
        await credential(requestTarget, "LOOKUP"),
      )
    ).state,
    "UNKNOWN",
  );
  pass(
    "Tab binding, single exchange, target and purpose separation, expiry, revocation, and unknown lookup",
  );

  const used = await create("registered");
  const usedParticipant = await register(used);
  assert.equal(usedParticipant.status, 201, usedParticipant.body.error);
  await denied(used, "run_delete_has_registration");
  assert.equal(
    (
      await call(
        "/" +
          used.id +
          "/participants/" +
          usedParticipant.body.sessionId +
          "/withdraw",
        "POST",
        {
          confirmed: true,
          expectedCredentialGeneration:
            usedParticipant.body.credentialGeneration,
        },
      )
    ).status,
    200,
  );
  assert.equal((await call("/" + used.id)).body.registeredSessions, 0);
  await denied(used, "run_delete_has_registration");

  const hidden = await create("hidden");
  assert.equal((await visible(hidden)).status, 200);
  await denied(hidden, "run_delete_has_visibility");
  assert.equal((await visible(hidden, false, 1)).status, 200);
  await denied(hidden, "run_delete_has_visibility");

  const completed = await create("completed");
  assert.equal((await register(completed)).status, 201);
  assert.equal((await start(completed)).status, 200);
  await denied(completed, "run_delete_started");
  assert.equal((await end(completed)).status, 200);
  await denied(completed, "run_delete_started");

  const inconsistent = await create("inconsistent success record");
  await pool.query(
    "INSERT INTO experiment_start_audit(run_id,http_status,outcome,reason_code) VALUES($1,200,'SUCCESS','ok')",
    [inconsistent.id],
  );
  await denied(inconsistent, "run_delete_records_protected");
  const missingCatalog = (
    await pool.query(
      `
    INSERT INTO experiment_runs(request_key, request_hash, material_version_id, planned_participants)
      SELECT gen_random_uuid(), repeat('1',64), foundation_version_id, 0
      FROM material_catalog_versions WHERE id = $1 RETURNING id
  `,
      [legacyMaterial],
    )
  ).rows[0];
  await denied(
    { id: missingCatalog.id, name: "legacy standalone" },
    "not_found",
  );
  pass(
    "Registration including all withdrawn, hidden/restored, started/ended, inconsistent records, and standalone protected",
  );

  const wrongName = await operator.preview(normal.id, await credential(normal));
  const exactAuth = await credential(normal);
  const exact = await operator.preview(normal.id, exactAuth);
  await blocked(
    () =>
      operator.reserve(normal.id, randomUUID(), exactAuth, {
        confirmation: wrongName.confirmation,
        reason: "created_by_mistake",
        name: normal.name,
      }),
    "run_delete_stale",
  );
  await blocked(
    () =>
      operator.reserve(normal.id, randomUUID(), exactAuth, {
        confirmation: exact.confirmation,
        reason: "created_by_mistake",
        name: normal.name + " ",
      }),
    "run_delete_stale",
  );
  const protectedIds = [
    used.id,
    hidden.id,
    completed.id,
    inconsistent.id,
    missingCatalog.id,
  ];
  const preserve = async () =>
    (
      await pool.query(
        `
    SELECT
      (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM experiment_material_versions v) editions,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM material_catalog_versions c) materials,
      (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM kit_definitions k) kits,
      (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM maps m) maps,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM experiment_runs r WHERE r.id=ANY($1)) runs,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.session_id) FROM experiment_run_sessions p) memberships
  `,
        [protectedIds],
      )
    ).rows[0];
  const protectedBefore = await preserve();
  const replayTargets = [];
  for (const [run, kind, deadline] of [
    [normal, "normal", "manual_only"],
    [rehearsal, "rehearsal", "manual_only"],
    [timed, "normal", "timed"],
  ] as const) {
    const context = await prepare(run);
    const preview = await operator.preview(run.id, context.auth);
    assert.equal(preview.target.runKind, kind);
    assert.equal(preview.target.deadlineMode, deadline);
    if (deadline === "timed") assert.ok(preview.target.integrationSeconds! > 0);
    else assert.equal(preview.target.integrationSeconds, null);
    const unchanged = await snapshotRunDeletionData(pool, run.id);
    await confirm(context);
    await committed(run);
    assert.deepEqual(await snapshotRunDeletionData(pool, run.id), unchanged);
    if (run.key) {
      const replay = await call("", "POST", run.input, run.key);
      assert.deepEqual(
        [replay.status, replay.body.error],
        [409, "run_creation_key_retired"],
      );
      replayTargets.push(run);
    }
  }
  assert.deepEqual(await preserve(), protectedBefore);
  pass(
    "Three confirmed deletions changed only the two target rows and added a success audit in application tables. Creation keys retired",
  );

  const sameNameSource = await create("same name, different target");
  const sameNameResponse = await call("", "POST", sameNameSource.input);
  assert.equal(sameNameResponse.status, 201);
  assert.ok(sameNameResponse.body.id);
  const sameNamePeer = {
    id: sameNameResponse.body.id,
    name: sameNameSource.name,
  };
  assert.notEqual(sameNameSource.id, sameNamePeer.id);
  const sameNameProof = await prepare(sameNameSource);
  const peerQualification = await credential(sameNamePeer);
  assert.equal(
    (await operator.preview(sameNamePeer.id, peerQualification)).target.name,
    sameNameSource.name,
  );
  await blocked(
    () =>
      operator.reserve(
        sameNamePeer.id,
        randomUUID(),
        peerQualification,
        sameNameProof.input,
      ),
    "run_delete_stale",
  );
  await blocked(
    () =>
      scoped("DELETE")(
        "SELECT run_deletion.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          generation,
          sameNamePeer.id,
          randomUUID(),
          hash(peerQualification.credential),
          hash(peerQualification.tabProof),
          peerQualification.requested,
          sameNameProof.fingerprint,
          sameNamePeer.name,
          sameNameProof.input.reason,
          peerQualification.expiresAt,
        ],
      ),
    "run_delete_stale",
  );
  await blocked(
    () =>
      scoped("DELETE")(
        "SELECT run_deletion.confirm($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [
          generation,
          sameNamePeer.id,
          sameNameProof.receipt.receiptId,
          sameNameProof.receipt.operationId,
          hash(peerQualification.credential),
          hash(peerQualification.tabProof),
          peerQualification.requested,
          sameNameProof.fingerprint,
          sameNamePeer.name,
          sameNameProof.input.reason,
          peerQualification.expiresAt,
        ],
      ),
    "run_delete_pending",
  );
  const peerBefore = await state(sameNamePeer);
  await confirm(sameNameProof);
  await committed(sameNameSource);
  assert.deepEqual(await state(sameNamePeer), peerBefore);
  pass(
    "Identically named runs: a different target rejected in both boundaries, only the selected run removed",
  );

  const otherDelete = await create("concurrent confirmations");
  const double = await prepare(otherDelete);
  const another = await credential(otherDelete);
  await blocked(
    () => operator.preview(otherDelete.id, another),
    "run_delete_pending",
  );
  const duplicate = await Promise.allSettled([
    confirm(double),
    confirm(double),
  ]);
  assert.equal(
    duplicate.filter((item) => item.status === "fulfilled").length,
    1,
  );
  assert.equal(
    duplicate.filter((item) => item.status === "rejected").length,
    1,
  );
  await committed(otherDelete);
  pass("Duplicate confirmation, same operation. One success audit");

  const tabLost = await create("restart and response loss");
  const pending = await prepare(tabLost);
  const separateObserver = await credential(tabLost, "LOOKUP");
  assert.equal(
    (await reader.lookup(tabLost.id, separateObserver)).state,
    "PENDING",
  );
  await stopApi();
  await startApi();
  operator = createRunDeletionStore(scoped("DELETE"), generation);
  store.DELETE = operator;
  await blocked(async () => confirm(pending), "run_delete_stale");
  const renewed = await operator.preview(tabLost.id, pending.auth);
  pending.input.confirmation = renewed.confirmation;
  const replayPending = await operator.reserve(
    tabLost.id,
    pending.receipt.operationId,
    pending.auth,
    pending.input,
  );
  assert.equal(replayPending.receiptId, pending.receipt.receiptId);
  await confirm(pending); // Deliberately discard the response.
  assert.equal(
    (await reader.lookup(tabLost.id, separateObserver)).state,
    "CONFIRMED",
  );
  await committed(tabLost);
  pass(
    "API restart, old signature rejected. Same reservation recovered, discarded confirm response and independent lookup",
  );

  const lockRevoked = await create("revoked while waiting");
  const lockPreparation = await prepare(lockRevoked);
  const lockClient = await pool.connect();
  let waiter: Promise<unknown> | undefined;
  try {
    await lockClient.query("BEGIN");
    await lockClient.query(
      "SELECT id FROM experiment_runs WHERE id=$1 FOR UPDATE",
      [lockRevoked.id],
    );
    waiter = blocked(
      () => confirm(lockPreparation),
      "run_delete_permission_required",
    );
    void waiter.catch(() => undefined);
    await waitBlocked(confirmSql);
    await issuer.revoke(lockPreparation.auth.requested);
  } finally {
    await lockClient.query("ROLLBACK");
    lockClient.release();
    if (waiter) await waiter;
  }
  assert.deepEqual(await state(lockRevoked), {
    state: "PREPARING",
    catalog: true,
    receipt: false,
    audits: 0,
  });
  pass(
    "Revocation after preview and during a real lock wait. No partial deletion",
  );

  const retriedWhileDeleting = await create("creation retry while deleting");
  const retire = await prepare(retriedWhileDeleting);
  await ordering(
    retriedWhileDeleting,
    [confirmSql, () => confirm(retire)],
    [
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))%",
      async () => {
        const retry = await call(
          "",
          "POST",
          retriedWhileDeleting.input,
          retriedWhileDeleting.key,
        );
        assert.deepEqual(
          [retry.status, retry.body.error],
          [409, "run_creation_key_retired"],
        );
      },
    ],
  );
  await committed(retriedWhileDeleting);
  pass("In-flight retry of old creation waits for deletion and returns 409");

  const risk = await create("audit failure");
  const pendingAudit = await prepare(risk);
  await pool.query(`
    CREATE FUNCTION public.mock_run_deletion_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'TEST ONLY audit failure'; END $$;
    CREATE TRIGGER mock_run_deletion_audit_fault BEFORE INSERT ON experiment_run_audit
      FOR EACH ROW WHEN (NEW.action = 'DELETE') EXECUTE FUNCTION public.mock_run_deletion_audit_fault();
  `);
  try {
    await blocked(() => confirm(pendingAudit), "TEST ONLY audit failure");
    assert.deepEqual(await state(risk), {
      state: "PREPARING",
      catalog: true,
      receipt: false,
      audits: 0,
    });
    assert.equal(
      (await reader.lookup(risk.id, await credential(risk, "LOOKUP"))).state,
      "PENDING",
    );
  } finally {
    await pool.query(
      "DROP TRIGGER mock_run_deletion_audit_fault ON experiment_run_audit; DROP FUNCTION public.mock_run_deletion_audit_fault()",
    );
  }
  await confirm(pendingAudit);
  await committed(risk);
  pass(
    "Audit failure rolled back both physical deletes and creation-key retirement, retaining the pending attempt",
  );

  const orphan = await create("foreign key guard");
  const orphanProof = await prepare(orphan);
  await pool.query(
    "CREATE TABLE mock_run_deletion_reference (run_id uuid REFERENCES experiment_runs ON DELETE SET NULL)",
  );
  try {
    await pool.query("INSERT INTO mock_run_deletion_reference VALUES ($1)", [
      orphan.id,
    ]);
    await blocked(() => confirm(orphanProof), "run_delete_records_protected");
    assert.equal(
      (await pool.query("SELECT run_id FROM mock_run_deletion_reference"))
        .rows[0].run_id,
      orphan.id,
    );
  } finally {
    await pool.query("DROP TABLE mock_run_deletion_reference");
  }
  pass("Potential ON DELETE SET NULL reference blocked without data loss");

  const termRun = await create("terminal intent");
  const old = await prepare(termRun);
  const terminal = await credential(termRun, "TERMINATE");
  const look = await credential(termRun, "LOOKUP");
  for (const field of [
    "receiptId",
    "operationId",
    "generation",
    "id",
  ] as const) {
    await assert.rejects(
      terminator.terminate({ ...old.receipt, [field]: randomUUID() }, terminal),
    );
  }
  const terminalWinner = async () =>
    assert.equal(
      (await terminator.terminate(old.receipt, terminal)).state,
      "TERMINATED",
    );
  await ordering(
    termRun,
    ["SELECT run_deletion.terminate(%", terminalWinner],
    [
      confirmSql,
      () => blocked(() => confirm(old), "run_delete_permission_required"),
    ],
  );
  assert.equal((await reader.lookup(termRun.id, look)).state, "TERMINATED");
  const replacing = await prepare(termRun);
  await blocked(
    () => terminator.terminate(old.receipt, terminal),
    "run_delete_stale",
  );
  assert.equal(
    (await reader.lookup(termRun.id, look)).receiptId,
    replacing.receipt.receiptId,
  );
  await ordering(
    termRun,
    [
      confirmSql,
      async () => assert.equal((await confirm(replacing)).state, "CONFIRMED"),
    ],
    [
      "SELECT run_deletion.terminate(%",
      () =>
        blocked(
          () => terminator.terminate(replacing.receipt, terminal),
          "run_delete_stale",
        ),
    ],
  );
  await committed(termRun);
  pass(
    "Two lock orderings with termination. Old receipt cannot close a replacement",
  );

  for (const firstDelete of [false, true]) {
    const run = await create("registration race", "rehearsal");
    const p = await prepare(run);
    const registering: [string, () => Promise<unknown>] = [
      registerSql,
      async () =>
        assert.equal((await register(run)).status, firstDelete ? 404 : 201),
    ];
    const deleting: [string, () => Promise<unknown>] = [
      confirmSql,
      async () => {
        if (firstDelete) await confirm(p);
        else await blocked(() => confirm(p), "run_delete_has_registration");
      },
    ];
    await ordering(
      run,
      ...(firstDelete ? [deleting, registering] : [registering, deleting]),
    );
    if (firstDelete) await committed(run);
    else
      assert.deepEqual(await state(run), {
        state: "PREPARING",
        catalog: true,
        receipt: false,
        audits: 0,
      });
  }

  for (const move of [
    { name: "start", sql: lifecycleSql, trigger: start, stage: "start" },
    { name: "end", sql: lifecycleSql, trigger: end, stage: "end" },
    { name: "hide", sql: visibilitySql, trigger: visible, stage: "hide" },
  ] as const) {
    for (const firstDelete of [false, true]) {
      const run = await create(move.name + " race");
      const p = await prepare(run);
      if (!firstDelete && move.stage !== "hide") {
        assert.equal((await register(run)).status, 201);
        if (move.stage === "end") assert.equal((await start(run)).status, 200);
      }
      const lifecycle: [string, () => Promise<unknown>] = [
        move.sql,
        async () =>
          assert.equal(
            (await move.trigger(run)).status,
            firstDelete ? 404 : 200,
          ),
      ];
      const deleting: [string, () => Promise<unknown>] = [
        confirmSql,
        async () => {
          if (firstDelete) await confirm(p);
          else
            await blocked(
              () => confirm(p),
              move.stage === "hide"
                ? "run_delete_has_visibility"
                : "run_delete_started",
            );
        },
      ];
      await ordering(
        run,
        ...(firstDelete ? [deleting, lifecycle] : [lifecycle, deleting]),
      );
      if (firstDelete) await committed(run);
      else assert.equal((await state(run)).receipt, false);
    }
  }

  for (const firstDelete of [false, true]) {
    const run = await create("restore race");
    const p = await prepare(run);
    assert.equal((await visible(run)).status, 200);
    const restore: [string, () => Promise<unknown>] = [
      visibilitySql,
      async () => assert.equal((await visible(run, false, 1)).status, 200),
    ];
    const deleting: [string, () => Promise<unknown>] = [
      confirmSql,
      () => blocked(() => confirm(p), "run_delete_has_visibility"),
    ];
    await ordering(
      run,
      ...(firstDelete ? [deleting, restore] : [restore, deleting]),
    );
    assert.equal((await state(run)).receipt, false);
    assert.equal(
      (
        await pool.query(
          "SELECT revision FROM experiment_run_visibility WHERE run_id=$1",
          [run.id],
        )
      ).rows[0].revision,
      2,
    );
  }

  const failedLifecycle = await create("failed lifecycle only");
  const failed = await prepare(failedLifecycle);
  assert.equal((await start(failedLifecycle)).status, 409);
  assert.equal((await end(failedLifecycle)).status, 409);
  await confirm(failed);
  await committed(failedLifecycle);
  pass(
    "Database lock orderings for registration, start, end, hide and restore, with failed lifecycle audits kept",
  );

  const inconsistentReceipt = await create("inconsistent receipt");
  const pendingEvidence = await prepare(inconsistentReceipt);
  const observer = await credential(inconsistentReceipt, "LOOKUP");
  const mismatch = await pool.connect();
  try {
    await mismatch.query("BEGIN");
    await mismatch.query(
      "UPDATE run_deletion.attempts SET state='CONFIRMED' WHERE id=$1",
      [pendingEvidence.receipt.receiptId],
    );
    await mismatch.query("SET LOCAL ROLE sbkb_run_deletion_reader");
    await blocked(
      () =>
        mismatch.query("SELECT run_deletion.lookup($1,$2,$3,$4)", [
          generation,
          inconsistentReceipt.id,
          hash(observer.credential),
          hash(observer.tabProof),
        ]),
      "run_delete_evidence_mismatch",
    );
  } finally {
    await mismatch.query("ROLLBACK");
    mismatch.release();
  }
  await blocked(
    () =>
      createRunDeletionStore(scoped("LOOKUP"), randomUUID()).lookup(
        inconsistentReceipt.id,
        observer,
      ),
    "run_delete_unavailable",
  );
  assert.equal(
    (await reader.lookup(inconsistentReceipt.id, observer)).state,
    "PENDING",
  );
  pass(
    "Conflicting evidence, no evidence, and stale restore generation cannot report deletion",
  );

  const oldLookup = await credential(normal, "LOOKUP");
  const retained = await reader.lookup(normal.id, oldLookup);
  assert.equal(retained.state, "CONFIRMED");
  const recoveredGeneration = randomUUID();
  await pool.query(
    "UPDATE run_deletion.control SET enabled=false, generation=$1",
    [recoveredGeneration],
  );
  await blocked(
    () => reader.lookup(normal.id, oldLookup),
    "run_delete_unavailable",
  );
  const recoveredReader = createRunDeletionStore(
    scoped("LOOKUP"),
    recoveredGeneration,
  );
  const recoveredIssuer = createRunDeletionIssuer(
    scoped("ISSUE"),
    recoveredGeneration,
  );
  await blocked(
    () => recoveredReader.lookup(normal.id, oldLookup),
    "run_delete_permission_required",
  );
  const freshLookup = await credential(
    normal,
    "LOOKUP",
    recoveredReader,
    recoveredIssuer,
  );
  assert.deepEqual(
    await recoveredReader.lookup(normal.id, freshLookup),
    retained,
  );
  const recoveredOperator = createRunDeletionStore(
    scoped("DELETE"),
    recoveredGeneration,
  );
  await blocked(
    () => recoveredOperator.requestApproval(risk.id, "DELETE", privateValue()),
    "run_delete_disabled",
  );
  pass(
    "Recovery generation switched. Old grants rejected, confirmed receipt intact, deletion disabled",
  );

  await writeFile(
    join(out, "result.json"),
    JSON.stringify(
      {
        status: "PASS",
        report,
        replayTargets,
        generation,
        recoveredGeneration,
      },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
} finally {
  await stopApi();
  await pool.end();
}
