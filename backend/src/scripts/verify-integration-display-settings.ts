import { legacyOwner } from "../researcher-identity.js";
// TEST ONLY. Run on a newly created mock-db container with no migrations applied.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runner } from "node-pg-migrate";
import { Pool, type PoolClient } from "pg";
import { digest } from "../delivery-reliability.js";
import { verifyMockTestUrl } from "./mock-db.js";

const databaseUrl = process.env.DATABASE_URL!;
await verifyMockTestUrl(databaseUrl);
const pool = new Pool({ connectionString: databaseUrl });
const output = process.env.INTEGRATION_DISPLAY_TEST_OUTPUT;
assert.ok(output, "Set INTEGRATION_DISPLAY_TEST_OUTPUT for this attempt");
await mkdir(output);
const exportCache = resolve(output, "export-cache");
const token = "mock-only-" + randomBytes(32).toString("hex");
process.env.RESEARCHER_API_TOKEN = token;
const { createExperimentRunInTransaction } = await import("../experiment-foundation.js");
const root = "/research/experiment-runs";
const migration = "1791370000000_add_integration_display_settings.js";
const migrations = { databaseUrl, dir: "migrations", migrationsTable: "pgmigrations" };
let server: ChildProcess | undefined;
let base = "";

async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const closed = once(server, "exit");
  server.kill();
  await closed;
}

async function start(writes?: "1" | "0") {
  await stop();
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, fail) => listener.close((error) => error ? fail(error) : done()));
  const env = {
    ...process.env,
    PORT: String(address.port),
    API_BIND_ADDRESS: "127.0.0.1",
    RESEARCHER_API_TOKEN: token,
    STAGE1_EXPERIMENT_LEARNER_ENABLED: "1",
    STAGE1_EXPERIMENT_LEARNER_PREVIEW: "0",
    STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1",
    STAGE1_EXPORT_CACHE_ROOT: exportCache,
  };
  delete (env as NodeJS.ProcessEnv).STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES;
  if (writes !== undefined) (env as NodeJS.ProcessEnv).STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES = writes;
  server = spawn(process.execPath, ["dist/index.js"], { env, stdio: "ignore" });
  base = "http://127.0.0.1:" + address.port;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && server.exitCode === null) {
    try {
      if ((await fetch(base + "/api/health")).ok) return;
    } catch {
      // Wait for the isolated API to listen.
    }
    await new Promise<void>((done) => setTimeout(done, 50));
  }
  assert.fail("Dedicated API did not become ready");
}

async function call(
  path: string, method = "GET", body?: unknown, expected = 200,
  key = randomUUID(), code = token, headers: Record<string, string> = {},
) {
  const response = await fetch(base + "/api" + path, {
    method,
    headers: { Authorization: "Bearer " + code, "Idempotency-Key": key, "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json();
  assert.equal(response.status, expected, method + " " + path + " " + (data.error ?? ""));
  return data;
}

async function transaction<T>(work: (c: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await work(c);
    await c.query("COMMIT");
    return result;
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}

const readModes = (value: Record<string, unknown>) => [
  value.integrationKitDisplayMode, value.integrationNodeColorMode,
];
const participant = (id: string) => call(root + "/" + id + "/participants", "POST",
  { participantLabel: "TEST ONLY " + randomUUID() }, 201);
async function authenticate(code: string, clientKey = randomBytes(32).toString("base64url")) {
  const headers = { "X-Experiment-Client": clientKey };
  const claim = await call("/experiment-client/claim", "POST", {}, 200, randomUUID(), code, headers);
  return { ...headers, "X-Experiment-Generation": String(claim.deviceGeneration) };
}

try {
  assert.equal((await pool.query("SELECT to_regclass('public.pgmigrations') AS migrations")).rows[0].migrations, null);
  const files = await readdir("migrations");
  assert.ok(files.includes(migration));
  await runner({ ...migrations, direction: "up", count: files.filter((name) => /^\d.*\.js$/.test(name) && name < migration).length });
  assert.equal((await pool.query(
    "SELECT 1 FROM information_schema.columns WHERE table_name='experiment_run_catalog' AND column_name='integration_kit_display_mode'",
  )).rowCount, 0);

  await start();
  const asset = await call("/research/goal-maps/import", "POST", {
    format: "sb-kb-goal-map", schemaVersion: 1,
    goalMap: { title: "TEST ONLY display", concepts: [{ id: "seed", label: "TEST ONLY A", position: { x: 0, y: 0 } }], links: [] },
  }, 201);
  const seed = (await pool.query("SELECT id FROM kit_concept_items WHERE kit_definition_id=$1", [asset.kitDefinitionId])).rows[0].id;
  const draft = await call("/research/materials", "POST", {}, 201);
  const saved = await call("/research/materials/" + draft.id, "PUT", {
    expectedRevision: draft.editRevision,
    body: { title: "TEST ONLY display material", researcherDescription: "TEST ONLY",
      videoRef: "/test-only.mp4", sbInstructions: "TEST ONLY", kbInstructions: "TEST ONLY",
      integrationInstructions: "TEST ONLY", integrationSeconds: null,
      kitId: asset.kitDefinitionId, seedConceptItemIds: [seed] },
  });
  const published = await call("/research/materials/" + draft.id + "/publish", "POST", {
    expectedRevision: saved.editRevision,
  });
  const oldInput = { name: "TEST ONLY old display", catalogVersionId: published.id, plannedParticipants: 2 };
  const oldKey = randomUUID();
  const oldId = await transaction(async (c) => {
    const material = (await c.query("SELECT foundation_version_id FROM material_catalog_versions WHERE id=$1", [published.id])).rows[0];
    const id = await createExperimentRunInTransaction(c, legacyOwner, {
      requestKey: oldKey, materialVersionId: material.foundation_version_id, plannedParticipants: 2,
    });
    // Old writer shape and hash from before the new columns.
    await c.query(`INSERT INTO experiment_run_catalog
      (run_id,catalog_version_id,name,request_hash,run_kind,integration_deadline_mode)
      VALUES($1,$2,$3,$4,'normal','manual_only')`, [id, published.id, oldInput.name, digest(oldInput)]);
    return id;
  });
  await stop();
  assert.equal((await runner({ ...migrations, direction: "up", count: 1 }))[0]?.name + ".js", migration);
  console.log("Forward migration over a real pre-change catalog row: PASS");

  await start();
  const legacy = await call(root, "POST", oldInput, 201, oldKey);
  assert.equal(legacy.id, oldId);
  assert.deepEqual(readModes(legacy), [null, null]);
  const originalParticipant = await participant(oldId);
  await call(root + "/" + oldId + "/start", "POST", {});
  const originalHeaders = await authenticate(originalParticipant.issuedCode);
  const originalPath = "/sessions/" + originalParticipant.sessionId + "/flow";
  assert.deepEqual(readModes((await call(originalPath, "GET", undefined, 200, randomUUID(),
    originalParticipant.issuedCode, originalHeaders)).session), [null, null]);

  const combination = { ...oldInput, integrationKitDisplayMode: "kb_and_kit", integrationNodeColorMode: "uniform" };
  assert.equal((await call(root, "POST", combination, 503)).error, "run_integration_display_settings_unavailable");
  assert.equal((await call(root + "/material-versions")).integrationDisplaySettingsAvailable, false);
  await start("1");
  assert.equal((await call(root + "/material-versions")).integrationDisplaySettingsAvailable, true);
  for (const bad of [
    { ...oldInput, integrationKitDisplayMode: "kit_only" },
    { ...oldInput, integrationNodeColorMode: "by_origin" },
    { ...combination, integrationNodeColorMode: null },
    { ...combination, integrationKitDisplayMode: "other" },
  ]) assert.equal((await call(root, "POST", bad, 400)).error, "run_invalid_request");

  const runs = [];
  for (const runKind of ["normal", "rehearsal"]) {
    for (const integrationKitDisplayMode of ["kb_and_kit", "kit_only"]) {
      for (const integrationNodeColorMode of ["uniform", "by_origin"]) {
        const input = { ...oldInput, name: "TEST ONLY " + randomUUID(), runKind,
          integrationKitDisplayMode, integrationNodeColorMode };
        const key = randomUUID();
        const [first, replay] = await Promise.all([
          call(root, "POST", input, 201, key), call(root, "POST", input, 201, key),
        ]);
        const id: string = first.id;
        const expected = [integrationKitDisplayMode, integrationNodeColorMode];
        assert.equal(replay.id, id);
        assert.deepEqual(readModes(await call(root + "/" + id)), expected);
        assert.equal((await call(root, "POST", { ...input, integrationNodeColorMode:
          integrationNodeColorMode === "uniform" ? "by_origin" : "uniform" }, 409, key)).error, "run_request_conflict");
        const startPath = root + "/" + id + "/start";
        assert.equal((await call(startPath, "POST", {}, 409)).error, "participants_required");
        const firstParticipant = await participant(id);
        const view = await call(root + "/" + id + "/participants");
        assert.deepEqual(readModes(view.run), expected);
        assert.equal(view.integrationDisplayStartBlocked, false);
        const startKey = randomUUID();
        const started = await call(startPath, "POST", {}, 200, startKey);
        assert.equal(started.state, "RUNNING");
        assert.deepEqual(await call(startPath, "POST", {}, 200, startKey), started);
        assert.equal((await call(startPath, "POST", {}, 409)).error, "already_running");
        assert.equal((await call(root + "/" + id)).state, "RUNNING");
        runs.push({ id, input, expected, key, firstParticipant });
      }
    }
  }
  assert.equal(new Set(runs.map((run) => run.id)).size, 8);
  console.log("All four settings for both run kinds, separate IDs, concurrent replay and start guard: PASS");

  await assert.rejects(pool.query(`UPDATE experiment_run_catalog SET integration_kit_display_mode='kit_only'
    WHERE run_id=$1`, [runs[0]!.id]));
  for (const values of [["kit_only", null], ["other", "uniform"], ["kit_only", "other"]]) {
    await assert.rejects(transaction(async (c) => {
      const material = (await c.query("SELECT foundation_version_id FROM material_catalog_versions WHERE id=$1", [published.id])).rows[0];
      const id = await createExperimentRunInTransaction(c, legacyOwner, {
        requestKey: randomUUID(), materialVersionId: material.foundation_version_id, plannedParticipants: 0,
      });
      await c.query(`INSERT INTO experiment_run_catalog
        (run_id,catalog_version_id,name,request_hash,integration_deadline_mode,integration_kit_display_mode,integration_node_color_mode)
        VALUES($1,$2,'TEST ONLY invalid',$3,'manual_only',$4,$5)`, [id, published.id, "a".repeat(64), ...values]);
    }), { code: "23514" });
  }
  await assert.rejects(runner({ ...migrations, direction: "down", count: 1 }), /integration_display_settings_in_use/);
  assert.deepEqual(readModes(await call(root + "/" + runs[7]!.id)), runs[7]!.expected);

  const selected = [runs[0]!, runs[7]!];
  for (const current of selected) {
    const late = await participant(current.id);
    for (const p of [current.firstParticipant, late]) {
      const headers = await authenticate(p.issuedCode);
      const path = "/sessions/" + p.sessionId + "/flow";
      const flow = await call(path, "GET", undefined, 200, randomUUID(), p.issuedCode, headers);
      assert.deepEqual(readModes(flow.session), current.expected);
      const other = selected.find(({ id }) => id !== current.id)!;
      await call("/sessions/" + other.firstParticipant.sessionId + "/flow", "GET", undefined, 404, randomUUID(), p.issuedCode, headers);
      const resumed = await authenticate(p.issuedCode, headers["X-Experiment-Client"]);
      const resumedFlow = await call(path, "GET", undefined, 200, randomUUID(), p.issuedCode, resumed);
      assert.deepEqual(readModes(resumedFlow.session), current.expected);
    }
  }
  const web = resolve("../frontend");
  const browser = spawn(process.execPath, [
    "--import", pathToFileURL(resolve(web, "node_modules/tsx/dist/loader.mjs")).href,
    "scripts/verify-integration-display-settings-browser.ts",
  ], {
    cwd: web,
    env: { ...process.env, API_BASE_URL: base, RESEARCHER_API_TOKEN: token,
      INTEGRATION_DISPLAY_BROWSER_OUTPUT: resolve(output, "browser"),
      INTEGRATION_DISPLAY_BROWSER_MATERIAL: published.id },
    stdio: "inherit",
  });
  const [browserExit] = await once(browser, "exit");
  assert.equal(browserExit, 0);

  await start("0");
  assert.equal((await call(root, "POST", combination, 503)).error, "run_integration_display_settings_unavailable");
  const last = runs[7]!;
  assert.equal((await call(root, "POST", last.input, 201, last.key)).id, last.id);
  assert.deepEqual(readModes(await call(root + "/" + oldId)), [null, null]);
  console.log("DB constraints, old hash, late registration, reauthentication, cross-run protection, and write switch: PASS");
} finally {
  await stop();
  await pool.end();
}
