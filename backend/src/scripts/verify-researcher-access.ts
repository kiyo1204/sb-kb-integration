import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";
import { publishRunDeletionMaterials, snapshotRunDeletionData } from "./run-deletion-fixtures.js";
import { codeDigest } from "../researcher-identity.js";

const url = process.env.DATABASE_URL;
const owner = process.env.RESEARCHER_API_TOKEN;
assert.ok(url && owner?.startsWith("mock-only-"));
assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
assert.match(new URL(url).pathname, /^\/stage1_mock_run_delete_[a-f0-9]{8}$/);
await verifyMockTestUrl(url);
const pool = new Pool({ connectionString: url });
const migrate = (count: number, direction: "up" | "down" = "up", databaseUrl = url) => runner({
  databaseUrl, dir: resolve("migrations"), migrationsTable: "pgmigrations", direction,
  count, timestamp: direction === "up", singleTransaction: true, log: () => undefined,
});
const upgrade = process.env.RESEARCHER_ACCESS_TEST_MODE === "upgrade";
const migration = 1791385900000;
const listener = createServer().listen(0, "127.0.0.1");
await once(listener, "listening");
const address = listener.address();
assert.ok(address && typeof address !== "string");
await new Promise<void>((done) => listener.close(() => done()));
const port = address.port;
const origin = "http://localhost:" + port;
const team = "/api/research/researchers";
const runs = "/api/research/experiment-runs";
const enroll = "/api/researcher-enrollment";
const generation = randomUUID();
let child: ReturnType<typeof spawn> | undefined;

async function start(restrictedUrl?: string) {
  if (restrictedUrl) {
    // Test the ordinary API, without the development-only legacy creation fixture
    // (its dedicated login is the synthetic DB owner, not an app login).
    await verifyMockTestUrl(url!);
    const target = new URL(restrictedUrl);
    assert.equal(target.username, "mock_team_api");
    target.username = new URL(url!).username;
    target.password = new URL(url!).password;
    assert.ok(target.href === url);
  }
  child = spawn(process.execPath, ["dist/index.js"], {
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PORT: String(port),
      STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1", STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1",
      STAGE1_EXPERIMENT_LEARNER_ENABLED: "0", RUN_DELETION_PASSKEYS: "1",
      RUN_DELETION_PASSKEY_MODE: "synthetic", RUN_DELETION_PASSKEY_DATABASE_URL: url,
      RUN_DELETION_PASSKEY_ORIGIN: origin, RUN_DELETION_PASSKEY_RP_ID: "localhost",
      RUN_DELETION_GENERATION: generation,
      ...(restrictedUrl ? {
        NODE_ENV: "test", DATABASE_URL: restrictedUrl, STAGE1_EXPERIMENT_LEARNER_PREVIEW: "0",
        RUN_DELETION_PASSKEYS: "0", RUN_DELETION_PASSKEY_DATABASE_URL: "",
      } : {}),
    },
  });
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await fetch(origin + "/api/health").then((r) => r.ok, () => false)) return;
    await delay(100);
  }
  assert.fail("artificial API unavailable");
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  child.kill();
  await exit;
}

function request(path: string, method: string, token?: string, body?: object, expectedState?: string) {
  return fetch(origin + path, {
    method, redirect: "error",
    headers: { ...(expectedState ? {"X-Researcher-State":expectedState} : {}), Origin: origin, ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json",
        ...(path.startsWith("/api/research/run-deletion-auth/") || path === enroll
          ? {} : { "Idempotency-Key": randomUUID() }) } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30000),
  });
}
async function check(status: number, path: string, method = "GET", token?: string, body?: object) {
  const response = await request(path, method, token, body);
  assert.equal(response.status, status, method + " " + path);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  return response;
}
async function add(displayName: string) {
  return (await (await check(201, team, "POST", owner, { displayName })).json()).researcher.id as string;
}
async function invite(id: string, replaceCredential = false) {
  return (await check(201, team + "/" + id + "/invitations", "POST", owner, { replaceCredential })).json();
}
async function signUp(invitationCode: string) {
  return (await check(201, enroll, "POST", undefined, { invitationCode })).json();
}

// Only reachable after the container identity, synthetic marker and empty DB checks.
// Never give the ordinary app connection any of the migration/deletion roles.
async function isolatedRole(role: "mock_team_api" | "mock_team_migrator") {
  const connection = new URL(url!);
  connection.username = role;
  connection.password = randomBytes(32).toString("hex");
  await pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${connection.password}'`)
    .catch(() => { throw new Error("mock role setup failed"); });
  return connection.href;
}

async function upgradeWithRecovery() {
  const roleUrl = await isolatedRole("mock_team_migrator");
  const database = new URL(url!).pathname.slice(1);
  assert.match(database, /^stage1_mock_run_delete_[a-f0-9]{8}$/);
  await pool.query(`
    GRANT SELECT, INSERT, DELETE ON public.pgmigrations TO mock_team_migrator;
    GRANT CREATE ON DATABASE ${database} TO mock_team_migrator;
  `);
  const before = await snapshotRunDeletionData(pool);
  try {
    // The DDL succeeds, but writing migration 65's history must fail atomically.
    await assert.rejects(migrate(migration, "up", roleUrl), /permission denied for sequence pgmigrations_id_seq/);
    const failed = await pool.query(`SELECT count(*)::int n,
      to_regnamespace('researcher_access') IS NULL absent FROM public.pgmigrations`);
    assert.deepEqual(failed.rows, [{ n: 64, absent: true }]);
    assert.deepEqual(await snapshotRunDeletionData(pool), before);
    await pool.query("GRANT USAGE ON SEQUENCE public.pgmigrations_id_seq TO mock_team_migrator");
    assert.equal((await migrate(migration, "up", roleUrl)).length, 1);
    assert.deepEqual(await snapshotRunDeletionData(pool), before);
    assert.equal((await migrate(1, "down", roleUrl)).length, 1);
    assert.deepEqual(await snapshotRunDeletionData(pool), before);
    assert.equal((await migrate(migration, "up", roleUrl)).length, 1);
  } finally {
    await pool.query(`REVOKE CREATE ON DATABASE ${database} FROM mock_team_migrator`);
  }
  assert.deepEqual(await snapshotRunDeletionData(pool), before);
  const state = await pool.query(`SELECT pg_get_userbyid(nspowner) AS owner,
    has_database_privilege('mock_team_migrator',current_database(),'CREATE') AS can_create
    FROM pg_namespace WHERE nspname='researcher_access'`);
  assert.deepEqual(state.rows, [{ owner: "mock_team_migrator", can_create: false }]);
  console.log("PASS failed history write rolled back, restricted migration, revoked CREATE, retained",
    Object.keys(before.data).length, "tables and", before.foreignKeys.length, "foreign keys");
}

async function verifyAppRole() {
  const roleUrl = await isolatedRole("mock_team_api");
  const auditGrant = "GRANT INSERT(actor_id,target_id,action,resource,method) ON researcher_access.audit TO mock_team_api";
  await pool.query(`
    GRANT USAGE ON SCHEMA researcher_access TO mock_team_api;
    GRANT SELECT ON researcher_access.accounts, researcher_access.invitations, researcher_access.audit TO mock_team_api;
    GRANT INSERT(role,display_name),UPDATE(status,credential_hash,credential_generation,last_used_at)
      ON researcher_access.accounts TO mock_team_api;
    GRANT INSERT(researcher_id,generation,code_hash,expires_at),UPDATE(consumed_at,revoked_at)
      ON researcher_access.invitations TO mock_team_api;
    ${auditGrant};
    -- Existing safety lookups and startup deadline scanner.
    GRANT USAGE ON SCHEMA research_identity TO mock_team_api;
    GRANT SELECT(token_hash) ON research_identity.revocations, public.experiment_retired_credentials TO mock_team_api;
    GRANT SELECT(code_hash) ON public.experiment_participant_access TO mock_team_api;
    GRANT SELECT(client_hash) ON public.experiment_client_candidates TO mock_team_api;
    GRANT SELECT ON public.maps,public.sessions,public.session_stages,
      public.experiment_runs,public.experiment_run_sessions,public.experiment_run_catalog TO mock_team_api;
  `);
  const api = new Pool({ connectionString: roleUrl });
  try {
    const result = await api.query(`SELECT current_user AS login,
      rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls
      OR has_schema_privilege('researcher_access','CREATE')
      OR has_schema_privilege('run_deletion_auth','USAGE')
      OR has_schema_privilege('run_deletion','USAGE')
      OR has_any_column_privilege('researcher_access.audit','UPDATE')
      OR has_table_privilege('researcher_access.audit','DELETE')
      OR has_sequence_privilege('researcher_access.audit_sequence_seq','USAGE')
      OR has_column_privilege('researcher_access.accounts','role','UPDATE')
      OR has_column_privilege('researcher_access.invitations','code_hash','UPDATE')
      OR has_table_privilege('public.experiment_runs','DELETE') AS unsafe
      FROM pg_roles WHERE rolname=current_user`);
    assert.deepEqual(result.rows, [{ login: "mock_team_api", unsafe: false }]);
    for (const sql of [
      "DELETE FROM researcher_access.accounts WHERE false",
      "UPDATE researcher_access.accounts SET role='OWNER' WHERE false",
      "UPDATE researcher_access.audit SET action='CREATE' WHERE false",
      "SELECT * FROM run_deletion_auth.keys LIMIT 0",
      "SELECT * FROM run_deletion.control LIMIT 0",
    ]) await assert.rejects(api.query(sql), { code: "42501" });
    await assert.rejects(api.query("INSERT INTO researcher_access.accounts(role,display_name) VALUES ('OWNER','TEST ONLY extra owner')"), { code: "23514" });
    await assert.rejects(api.query(
      "INSERT INTO researcher_access.audit(actor_id,action) VALUES ($1,'CREATE')", [randomUUID()]), { code: "23503" });
  } finally {
    await api.end();
  }

  const snapshot = await snapshotRunDeletionData(pool);
  await start(roleUrl);
  const me = await (await check(200, "/api/me", "GET", owner)).json();
  assert.equal(me.researcherRole, "OWNER");
  await check(404, team + "/" + me.researcherId + "/status", "PATCH", owner, { status: "SUSPENDED" });
  await check(404, team + "/" + me.researcherId + "/invitations", "POST", owner, { replaceCredential: true });
  const id = await add("TEST ONLY restricted");
  const canceled = await invite(id);
  await check(204, team + "/" + id + "/invitations/" + canceled.invitationId, "DELETE", owner);
  const first = await invite(id);
  // An enrollment without its durable audit record must leave the invitation usable.
  await pool.query("REVOKE INSERT(actor_id,target_id,action,resource,method) ON researcher_access.audit FROM mock_team_api");
  await check(503, enroll, "POST", undefined, { invitationCode: first.invitationCode });
  await check(503, "/api/me", "GET", owner);
  await pool.query(auditGrant);
  const initial = await signUp(first.invitationCode);
  await check(200, "/api/me", "GET", initial.accessCode);
  await check(403, team, "GET", initial.accessCode);
  const renewed = await invite(id, true);
  await check(401, "/api/me", "GET", initial.accessCode);
  const next = await signUp(renewed.invitationCode);
  await check(200, team + "/" + id + "/status", "PATCH", owner, { status: "SUSPENDED" });
  await check(401, "/api/me", "GET", next.accessCode);
  await check(200, team + "/" + id + "/status", "PATCH", owner, { status: "ACTIVE" });
  await check(401, "/api/me", "GET", next.accessCode);
  await check(200, team, "GET", owner);
  await check(200, team + "/audit", "GET", owner);
  await stop();
  assert.deepEqual(await snapshotRunDeletionData(pool), snapshot);
  console.log("PASS restricted API lifecycle, audit failure rollback, immutable role, owner protection, research data unchanged");
}

// Exercise the E-client boundary without persisting codes or following redirects.
async function registrationAndConflictChecks() {
  await check(400, team, "POST", owner, { displayName: " TEST ONLY\n" });
  await check(409, team, "POST", owner, { displayName: "主管理者" });
  const names = await Promise.all([" TEST ONLY 先生１ ", "TEST ONLY 先生1"].map(
    (displayName) => request(team, "POST", owner, { displayName }),
  ));
  assert.deepEqual(names.map(({ status }) => status).sort(), [201, 409]);
  assert.deepEqual(await names.find(({ ok }) => !ok)!.json(), { error: "display_name_conflict" });
  const { researcher } = await names.find(({ ok }) => ok)!.json();
  assert.equal(researcher.displayName, "TEST ONLY 先生1");
  const root = team + "/" + researcher.id;
  const issuePair = (state:string, replaceCredential:boolean) =>
    Promise.all([1, 2].map(() => request(root + "/invitations", "POST", owner, { replaceCredential }, state)));
  const first = await issuePair("0:-", false);
  assert.deepEqual(first.map(({ status }) => status).sort(), [201, 409]);
  const issued = await first.find(({ ok }) => ok)!.json();
  assert.ok(/^i67_[A-Za-z0-9_-]{43}$/.test(issued.invitationCode));
  const life = Date.parse(issued.expiresAt) - Date.now();
  assert.ok(life > 29 * 60_000 && life <= 30 * 60_000 + 1_000);
  const stale = await request(root + "/status", "PATCH", owner, { status: "SUSPENDED" }, "0:-");
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: "researcher_state_conflict" });
  const redeem = { invitationCode: issued.invitationCode };
  await check(400, enroll, "POST", undefined, { ...redeem, role: "OWNER" });
  await check(400, enroll + "?test=1", "POST", undefined, redeem);
  // The server commits while the client discards the entire successful response body.
  const lost = await check(201, enroll, "POST", undefined, redeem);
  await lost.body?.cancel();
  const consumed = await check(404, enroll, "POST", undefined, redeem);
  assert.deepEqual(await consumed.json(), { error: "invitation_unavailable" });
  const staleCancel = await request(root + "/invitations/" + issued.invitationId, "DELETE", owner,
    undefined, "0:" + issued.invitationId);
  assert.equal(staleCancel.status, 409);
  await check(409, root + "/invitations", "POST", owner, { replaceCredential:false });
  const replacements = await issuePair("1:-", true);
  assert.deepEqual(replacements.map(({ status }) => status).sort(), [201, 409]);
  const invitation = await replacements.find(({ ok }) => ok)!.json();
  const fresh = await signUp(invitation.invitationCode);
  assert.deepEqual(Object.keys(fresh).sort(), ["accessCode", "credentialGeneration", "researcherId"]);
  assert.ok(/^r67_[A-Za-z0-9_-]{43}$/.test(fresh.accessCode));
  assert.equal(fresh.researcherId, researcher.id);
  assert.equal(fresh.credentialGeneration, 3);
  await check(200, "/api/me", "GET", fresh.accessCode);
  const previous = (await invite(researcher.id, true)).invitationCode;
  await check(401, "/api/me", "GET", fresh.accessCode);
  await check(200, root + "/status", "PATCH", owner, { status:"SUSPENDED" });
  await check(404, enroll, "POST", undefined, { invitationCode: previous });
  await check(409, root + "/invitations", "POST", owner, { replaceCredential:true });
  await check(200, root + "/status", "PATCH", owner, { status:"ACTIVE" });
  await check(404, enroll, "POST", undefined, { invitationCode: previous });
  console.log("PASS duplicate normalized name, concurrent invitations and reissues, stale status/cancel, response loss and re-registration");
}

async function verifyDenials(learner: string, researcher: string, target: string) {
  const r05 = "/api/research/materials/" + randomUUID() + "/r05/" + randomUUID();
  const goal = "/api/research/goal-maps/" + randomUUID();
  const account = team + "/" + target;
  const passkeys = "/api/research/run-deletion-auth/";
  const denied: [string, string][] = [
    [team,"GET"],[team,"POST"],[team+"/audit","GET"],
    [account+"/status","PATCH"],[account+"/invitations","POST"],
    [account+"/invitations/"+randomUUID(),"DELETE"],
    [goal,"DELETE"],[goal+"/deletion-preview","GET"],
    [r05,"DELETE"],[r05+"/deletion-preview","GET"],
  ];
  for (const action of ["preview","cleanup","delete"]) denied.push(["/api/research/data-management/"+action,"POST"]);
  for (const action of ["availability","challenge","verify","exchange","logout","preview","reserve","confirm","lookup","terminate","history"]) {
    denied.push([passkeys+action,"POST"]);
  }
  // Ensure we are testing the role guard on configured passkey routes, not a
  // malformed Origin, an idempotency-header rejection or a disabled route.
  const availability = await check(200, passkeys+"availability", "POST", owner, {});
  assert.deepEqual(await availability.json(), { deletion:false });
  for (const [path, method] of denied) {
    for (const actor of [researcher, learner, undefined]) {
      const response = await check(actor ? 403 : 401, path, method, actor, method === "GET" ? undefined : {});
      if (path.startsWith(passkeys)) {
        assert.deepEqual(await response.json(), {error:actor ? "forbidden" : "authentication_required"});
      }
    }
  }
  console.log("PASS", denied.length, "owner-only endpoints denied to collaborator, learner and unauthenticated client");
}

try {
  assert.equal((await pool.query("SELECT to_regclass('public.pgmigrations') IS NULL fresh")).rows[0].fresh, true);
  if (upgrade) {
    assert.equal((await migrate(migration - 1)).length, 64);
    await start();
    const goal = await (await check(201, "/api/research/goal-maps", "POST", owner, { title: "TEST ONLY retained" })).json();
    await stop();
    await pool.query("UPDATE run_deletion.control SET generation=$1", [generation]);
    const issuerId = randomUUID();
    await pool.query("INSERT INTO run_deletion_auth.issuers(id,scopes) VALUES ($1,ARRAY['DELETE','HISTORY'])", [issuerId]);
    for (const slot of ["PRIMARY", "BACKUP"]) {
      await pool.query(`INSERT INTO run_deletion_auth.keys(issuer_id,slot,webauthn_id,public_key,counter)
        VALUES ($1,$2,$3,$4,7)`, [issuerId, slot, randomUUID(), randomBytes(32)]);
    }
    const priorKeys = await pool.query("SELECT * FROM run_deletion_auth.keys ORDER BY slot");
    await upgradeWithRecovery();
    assert.deepEqual((await pool.query("SELECT * FROM run_deletion_auth.keys ORDER BY slot")).rows, priorKeys.rows);
    assert.deepEqual((await pool.query("SELECT generation,enabled FROM run_deletion.control")).rows, [{generation, enabled:false}]);
    assert.equal((await pool.query("SELECT title FROM maps WHERE id=$1", [goal.id])).rows[0].title, "TEST ONLY retained");

    console.log("PASS existing 64 migrations, populated upgrade, unused schema rollback and reapply");
  } else {
    assert.equal((await migrate(migration)).length, 65);
    console.log("PASS fresh 65 migrations");
  }
  await pool.query("UPDATE run_deletion.control SET generation=$1", [generation]);
  await start();
  assert.equal((await (await check(200, "/api/me", "GET", owner)).json()).researcherRole, "OWNER");
  await check(401, team);
  await check(400, team, "POST", owner, { displayName: "TEST ONLY", role: "OWNER" });
  const ids: string[] = [];
  const tokens: string[] = [];
  for (let i = 0; i < 10; i++) {
    const id = await add("TEST ONLY researcher " + i);
    const invitation = await invite(id);
    const results = await Promise.all([
      request(enroll, "POST", undefined, { invitationCode: invitation.invitationCode }),
      request(enroll, "POST", undefined, { invitationCode: invitation.invitationCode }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 404]);
    const { accessCode, researcherId, credentialGeneration } = await results.find((r) => r.ok)!.json();
    const me = await (await check(200, "/api/me", "GET", accessCode)).json();
    assert.equal(me.researcherId, id);
    assert.equal(researcherId, id);
    assert.equal(me.researcherRole, "RESEARCHER");
    assert.equal(me.credentialGeneration, credentialGeneration);
    ids.push(id);
    tokens.push(accessCode);
    if ([1, 3, 10].includes(ids.length)) {
      const { researchers } = await (await check(200, team, "GET", owner)).json();
      assert.equal(researchers.length, ids.length + 1);
      assert.equal(researchers.filter((p: { role: string }) => p.role === "OWNER").length, 1);
      await Promise.all(tokens.map((code) => check(200, "/api/me", "GET", code)));
      console.log("PASS individual researchers " + ids.length);
    }
  }
  assert.equal(new Set(tokens).size, 10);
  for (const [path, method] of [
    [team, "GET"], [team, "POST"], [team + "/audit", "GET"],
    [team + "/" + ids[1] + "/status", "PATCH"], [team + "/" + ids[1] + "/invitations", "POST"],
    [team + "/" + ids[1] + "/invitations/" + randomUUID(), "DELETE"],
    ["/api/research/data-management/delete", "POST"], ["/api/research/data-management/cleanup", "POST"],
    ["/api/research/run-deletion-auth/availability", "POST"],
    ["/api/research/run-deletion-auth/challenge", "POST"], ["/api/research/run-deletion-auth/exchange", "POST"],
    ["/api/research/run-deletion-auth/confirm", "POST"], ["/api/research/goal-maps/" + randomUUID(), "DELETE"],
  ]) await check(403, path, method, tokens[0], method === "GET" ? undefined : {});

  await registrationAndConflictChecks();
  const expiryId = ids[9];
  const expiring = await invite(expiryId, true);
  await pool.query("UPDATE researcher_access.invitations SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [expiring.invitationId]);
  await check(404, enroll, "POST", undefined, { invitationCode: expiring.invitationCode });
  const cancelled = await invite(expiryId);
  const listing = await (await check(200, team, "GET", owner)).json();
  const pending = listing.researchers.find(({ id }: { id: string }) => id === expiryId).pendingInvitation;
  assert.equal(pending.invitationId, cancelled.invitationId);
  assert.ok(!JSON.stringify(listing).includes(cancelled.invitationCode));
  await check(204, team + "/" + expiryId + "/invitations/" + cancelled.invitationId, "DELETE", owner);
  await check(404, enroll, "POST", undefined, { invitationCode: cancelled.invitationCode });
  await check(401, "/api/me", "GET", tokens[9]);
  const renewed = await signUp((await invite(expiryId, true)).invitationCode);
  await check(200, "/api/me", "GET", renewed.accessCode);
  await check(401, "/api/me", "GET", tokens[9]);

  const map = await (await check(201, "/api/research/goal-maps", "POST", tokens[0], { title: "TEST ONLY collaborative draft" })).json();
  const initial = { label: "TEST ONLY concept", positionX: 20, positionY: 30 };
  const added = await (await check(201, "/api/maps/" + map.id + "/concepts", "POST", tokens[1], initial)).json();
  const edited = await Promise.all([0, 1].map(i => request("/api/concepts/" + added.id + "/label",
    "PATCH", tokens[i], { label: "TEST ONLY update " + i, expectedGoalValue:initial.label })));
  assert.deepEqual(edited.map(r => r.status).sort(), [200, 409]);
  const conflict = await edited.find(r => !r.ok)!.json();
  assert.equal(conflict.error, "goal_edit_conflict");
  assert.equal(conflict.operationCommitted, false);
  const winner = edited.findIndex(r => r.ok);
  const committed = (await pool.query("SELECT label,position_x,position_y FROM concepts WHERE id=$1", [added.id])).rows;
  assert.deepEqual(committed, [{ label:"TEST ONLY update " + winner, position_x:20,position_y:30 }]);
  console.log("PASS simultaneous GOAL edit, 200/409 with one committed label and unchanged position");
  const mapPath = "/api/research/goal-maps/" + map.id;
  await check(403, mapPath + "/deletion-preview", "GET", tokens[1]);
  const preview = await (await check(200, mapPath + "/deletion-preview", "GET", owner)).json();
  await check(204, mapPath, "DELETE", owner, { confirmed: true, signature: preview.signature });

  // A separate GOAL: its concept deletion produces an existing researcher
  // audit event, so complete deletion of this draft is intentionally blocked.
  const other = await (await check(201, "/api/research/goal-maps", "POST", tokens[1],
    {title: "TEST ONLY retained audit"})).json();
  const removable = await (await check(201, "/api/maps/" + other.id + "/concepts", "POST", tokens[0], initial)).json();
  // Lost DELETE acknowledgements may only be replayed by the original identity.
  const operation = randomUUID();
  const removeConcept = (token:string) => fetch(origin + "/api/concepts/" + removable.id, {
    method:"DELETE", redirect:"error", signal:AbortSignal.timeout(30000),
    headers: {Authorization:"Bearer "+token, "Content-Type":"application/json", "Idempotency-Key":operation},
    body:JSON.stringify({expectedDeletion:{mapId:other.id, ...initial, incidentLinks:[]}}),
  });
  const deleted = await removeConcept(tokens[0]);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.headers.get("X-Operation-Replayed"),"false");
  await deleted.body?.cancel();
  const replayed = await removeConcept(tokens[0]);
  assert.equal(replayed.status,200);
  assert.equal(replayed.headers.get("X-Operation-Replayed"),"true");
  assert.deepEqual(await replayed.json(), {id:removable.id});
  assert.equal((await removeConcept(tokens[1])).status, 403);
  assert.equal((await pool.query("SELECT * FROM operation_receipts WHERE operation_key=$1",[operation])).rowCount,1);
  console.log("PASS lost GOAL concept DELETE response replays only to original actor");
  const protectedMap = await check(409, "/api/research/goal-maps/"+other.id+"/deletion-preview","GET",owner);
  assert.equal((await protectedMap.json()).blocker,"research_reference");
  const audits = await pool.query("SELECT event_type FROM research_events WHERE map_id=$1 AND target_id=$2 AND session_id IS NULL",
    [other.id,removable.id]);
  assert.deepEqual(audits.rows,[{event_type:"DELETE_CONCEPT"}]);

  const { material } = await publishRunDeletionMaterials(origin, tokens[0], pool);
  await check(200, "/api/research/materials/" + material, "GET", tokens[1]);
  const run = await (await check(201, runs, "POST", tokens[1], {
    catalogVersionId: material, name: "TEST ONLY team run", runKind: "normal", plannedParticipants: 3,
  })).json();
  const participant = await (await check(201, runs + "/" + run.id + "/participants", "POST", tokens[2], { participantLabel: "TEST ONLY" })).json();
  for (const path of [team, runs]) {
    const response = await request(path, "GET", participant.issuedCode);
    assert.equal(response.status, 403);
  }
  await verifyDenials(participant.issuedCode, tokens[0], ids[1]);
  await check(400, team, "POST", owner, {displayName: participant.issuedCode});
  const stage = (await pool.query("SELECT id FROM session_stages WHERE session_id=$1 ORDER BY order_index LIMIT 1", [participant.sessionId])).rows[0];
  const unchanged = await snapshotRunDeletionData(pool);
  await check(403, "/api/sessions/" + participant.sessionId + "/start", "POST", tokens[0], {});
  await check(403, "/api/session-stages/" + stage.id + "/start", "POST", tokens[0], {});
  await check(403, "/api/session-stages/" + stage.id + "/complete", "POST", tokens[0], {});
  assert.deepEqual(await snapshotRunDeletionData(pool), unchanged);
  console.log("PASS learner credential rejected as display name, team writes to participant sessions denied without changes");
  const exportRoot = runs + "/" + run.id;
  const initialPlan = await (await check(200, exportRoot + "/research-parts", "GET", tokens[0])).json();
  for (const suffix of ["research.json", "research.csv", "research.xlsx", "operation-log.xlsx", "research-parts"]) {
    const response = await check(200, exportRoot + "/" + suffix, "GET", tokens[0]);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }
  const zipped = await (await check(201, "/api/research/event-exports", "POST", tokens[0], {
    filters: { sessionIds: [participant.sessionId] },
  })).json();
  const zipPath = "/api/research/event-exports/" + zipped.exportId + "/bundle.zip";
  await check(200, zipPath, "GET", tokens[1]);

  // Single-session ZIP creation appends RESEARCH_EXPORT. Confirm that this
  // invalidates the prior revision, then pin the new one across suspension.
  assert.equal(zipped.auditSaved, true);
  const stale = await check(409, exportRoot + "/research.json/part", "POST", tokens[0],
    { revision:initialPlan.revision, first:1, last:1 });
  assert.equal((await stale.json()).error, "research_part_changed");
  const { revision } = await (await check(200, exportRoot + "/research-parts", "GET", tokens[0])).json();
  const part = {revision, first:1, last:1};
  const component = {revision, ordinal:1, section:"state", offset:0, limit:1};
  await check(200, exportRoot + "/research.json/part", "POST", tokens[0], part);
  await check(200, exportRoot + "/research-components", "POST", tokens[0], component);

  const barrier = await pool.connect();
  try {
    await barrier.query("BEGIN");
    await barrier.query("LOCK TABLE experiment_run_sessions IN ACCESS EXCLUSIVE MODE");
    const exporting = request(exportRoot + "/research-parts", "GET", tokens[0]);
    let waiting = false;
    for (let i = 0; i < 100; i++) {
      const result = await barrier.query("SELECT 1 FROM pg_locks WHERE NOT granted AND relation='experiment_run_sessions'::regclass");
      if (result.rowCount) { waiting = true; break; }
      await delay(30);
    }
    assert.equal(waiting, true);
    await check(200, team + "/" + ids[0] + "/status", "PATCH", owner, { status: "SUSPENDED" });
    await barrier.query("COMMIT");
    assert.equal((await exporting).status, 401);
  } finally {
    await barrier.query("ROLLBACK").catch(() => undefined);
    barrier.release();
  }
  await check(401, exportRoot + "/research.json/part", "POST", tokens[0], part);
  await check(401, exportRoot + "/research-components", "POST", tokens[0], component);
  await check(200, exportRoot + "/research.json/part", "POST", tokens[1], part);
  await check(200, exportRoot + "/research-components", "POST", tokens[1], component);
  await check(401, zipPath, "GET", tokens[0]);
  await check(401, exportRoot + "/research-parts", "GET", tokens[0]);
  await check(200, team + "/" + ids[0] + "/status", "PATCH", owner, { status: "ACTIVE" });
  await check(401, "/api/me", "GET", tokens[0]);
  await check(200, "/api/me", "GET", (await signUp((await invite(ids[0])).invitationCode)).accessCode);
  await check(200, zipPath, "GET", tokens[1]);
  await check(400, "/api/research/goal-maps", "POST", tokens[1], { title: tokens[2] });
  const malformed = await fetch(origin + "/api/research/goal-maps", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + tokens[1] },
    body: '{"title":"' + tokens[2],
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "invalid_request" });
  const { entries } = await (await check(200, team + "/audit", "GET", owner)).json();
  for (const action of ["ENROLL","REISSUE","CANCEL","SUSPEND","RESUME"]) {
    assert.ok(entries.some((entry: { action: string }) => entry.action === action));
  }
  const stored = await pool.query(
    "SELECT id,credential_hash FROM researcher_access.accounts WHERE id=$1", [ids[1]],
  );
  assert.ok(stored.rows[0].credential_hash === codeDigest(tokens[1]));
  assert.ok(!JSON.stringify(entries).includes(tokens[1]));
  const attribution = await pool.query(
    "SELECT DISTINCT actor_id FROM researcher_access.audit WHERE action='REQUEST' AND resource IN ('materials','experiment-runs') AND method='POST'",
  );
  for (const id of ids.slice(0, 3)) assert.ok(attribution.rows.some((row) => row.actor_id === id));
  await stop();
  await verifyAppRole();
  await assert.rejects(migrate(1, "down"), /researcher_access_has_records/);
  console.log("PASS expiry, cancellation, reissue, suspension, export in flight, ZIP, collaboration and audit");

  if (!upgrade) {
    await migrate(1791386100000);
    const before = await snapshotRunDeletionData(pool);
    const triggerIdentity = () => pool.query(`SELECT t.oid, t.tgfoid, t.tgenabled, p.proowner, p.proacl,
        p.prosecdef, pg_get_triggerdef(t.oid) AS definition
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgrelid='experiment_run_visibility'::regclass ORDER BY t.oid`);
    const triggers = (await triggerIdentity()).rows;
    assert.deepEqual((await migrate(1791386200000)).map(({ name }) => name),
      ["1791386200000_allow_ended_run_visibility"]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM pgmigrations")).rows[0].count, 68);
    assert.deepEqual(await snapshotRunDeletionData(pool), before);
    assert.deepEqual((await triggerIdentity()).rows, triggers);
    await start();

    const visibility = exportRoot + "/visibility";
    await check(200, exportRoot + "/start", "POST", owner, {});
    await check(200, exportRoot + "/end", "POST", owner, { confirmed: true });
    await check(401, visibility, "PUT", tokens[0], { hidden: true, expectedRevision: 0 });
    const hidden = await (await check(200, visibility, "PUT", tokens[1], { hidden: true, expectedRevision: 0 })).json();
    assert.deepEqual([hidden.state, hidden.hidden, hidden.visibilityRevision], ["ENDED", true, 1]);
    await check(200, exportRoot + "/research.json", "GET", tokens[1]);
    // The separate destructive route still rejects the active collaborator.
    await check(403, "/api/research/run-deletion-auth/preview", "POST", tokens[1], { runId: run.id });
    await check(200, team + "/" + ids[1] + "/status", "PATCH", owner, { status: "SUSPENDED" });
    await check(401, visibility, "PUT", tokens[1], { hidden: false, expectedRevision: 1 });
    await check(200, team + "/" + ids[1] + "/status", "PATCH", owner, { status: "ACTIVE" });
    const renewed = (await signUp((await invite(ids[1])).invitationCode)).accessCode;
    const restored = await (await check(200, visibility, "PUT", renewed, { hidden: false, expectedRevision: 1 })).json();
    assert.deepEqual([restored.state, restored.hidden, restored.visibilityRevision, restored.endedAt],
      ["ENDED", false, 2, hidden.endedAt]);
    console.log("Item 74: populated 67-to-68 migration preserves rows, trigger ACLs and identity; collaborator hide, suspension, sign-in and restore PASS");
  }
} finally {
  await stop();
  await pool.end();
}
