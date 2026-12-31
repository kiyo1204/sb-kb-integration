import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";

type SkipFixture = {
  session: string;
  stage: string;
  draft: string;
  normalStage: string;
  normalHeaders: Record<string, string>;
  headers: Record<string, string>;
};

// Use only the cluster already authenticated by the destructive-test guard.
// Its original DB and marker remain available to the suite and its cleanup.
export async function verifyMarkerlessRehearsalSkip(fixture: SkipFixture) {
  assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
  assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT);
  const source = new URL(process.env.DATABASE_URL!);
  await verifyMockTestUrl(source.toString());
  const sourceName = source.pathname.slice(1);
  const manifest = JSON.parse(await readFile("../.local/mock-reset/" + sourceName + ".json", "utf8"));
  assert.equal(manifest.name, sourceName);
  assert.match(manifest.containerId, /^[a-f0-9]{64}$/);
  const suffix = randomBytes(6).toString("hex");
  const db = "item73_parity_" + suffix;
  const role = "item73_api_" + suffix;
  const password = randomBytes(32).toString("hex");
  const docker = (args: string[], input?: Buffer) => execFileSync(
    "docker", ["exec", "-i", manifest.containerId, ...args],
    { input, maxBuffer: 64 * 1024 * 1024, timeout: 30000, stdio: ["pipe", "pipe", "pipe"] },
  );
  const sql = (statement: string) => docker(
    ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "stage1mock", "-d", db],
    Buffer.from(statement),
  );
  const adminUrl = new URL(source);
  adminUrl.pathname = "/" + db;
  const apiUrl = new URL(adminUrl);
  apiUrl.username = role;
  apiUrl.password = password;
  const pool = new Pool({ connectionString: adminUrl.toString(), max: 1 });
  const runtime = new Pool({ connectionString: apiUrl.toString(), max: 1 });

  docker(["createdb", "-U", "stage1mock", db]);
  try {
    const dump = docker(["pg_dump", "-U", "stage1mock", "--exclude-schema=stage1_mock_guard", sourceName]);
    docker(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "stage1mock", "-d", db], dump);
    sql(`
      CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
      GRANT CONNECT ON DATABASE ${db} TO ${role};
      GRANT USAGE ON SCHEMA public, research_identity TO ${role};
      GRANT SELECT (token_hash, queue_key) ON research_identity.revocations TO ${role};
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role};
      GRANT UPDATE (id) ON sessions, experiment_runs, maps TO ${role};
      GRANT UPDATE (session_id) ON experiment_participant_access TO ${role};
      GRANT UPDATE (status, completed_at) ON session_stages TO ${role};
      GRANT INSERT (stage_id, request_key, draft_map_id) ON experiment_rehearsal_kb_skips TO ${role};
    `);
    const identity = (await runtime.query(`
      SELECT current_user AS role, rolsuper, rolcreatedb, rolcreaterole,
             to_regclass('stage1_mock_guard.marker') IS NULL AS markerless
      FROM pg_roles WHERE rolname=current_user
    `)).rows[0];
    assert.deepEqual(identity, { role, rolsuper: false, rolcreatedb: false, rolcreaterole: false, markerless: true });
    const snapshot = async () => (await pool.query(`
      SELECT to_jsonb(m) AS draft, to_jsonb(st) AS stage, to_jsonb(s) AS session,
        (SELECT jsonb_agg(c ORDER BY c.id) FROM concepts c WHERE c.map_id=m.id) AS concepts,
        (SELECT jsonb_agg(l ORDER BY l.id) FROM links l WHERE l.map_id=m.id) AS links,
        (SELECT count(*)::int FROM experiment_rehearsal_kb_skips WHERE stage_id=st.id) AS skips,
        (SELECT count(*)::int FROM research_events WHERE session_id=s.id) AS events
      FROM maps m JOIN session_stages st ON st.id=m.session_stage_id
      JOIN sessions s ON s.id=st.session_id WHERE m.id=$1
    `, [fixture.draft])).rows[0];
    const definition = (await pool.query(
      "SELECT pg_get_functiondef('experiment_rehearsal_kb_skip_insert_guard()'::regprocedure) AS sql",
    )).rows[0].sql;
    const migration66 = await readFile("migrations/1791385800000_authorize_experiment_run_data_deletion.js", "utf8");
    const legacy = migration66.match(/CREATE OR REPLACE FUNCTION experiment_rehearsal_kb_skip_insert_guard\(\)[\s\S]*?END \$\$;/)?.[0];
    assert.ok(legacy);
    const before = await snapshot();
    assert.equal(before.draft.status, "DRAFT");
    assert.equal(before.stage.status, "IN_PROGRESS");
    assert.equal(before.skips, 0);
    const listener = createServer();
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const port = (listener.address() as { port: number }).port;
    await new Promise<void>(resolve => listener.close(() => resolve()));
    const base = `http://127.0.0.1:${port}/api`;
    // The production-shaped child is distinct from guarded mock tools.
    // It can reach only the private clone with its restricted login.
    const environment = { ...process.env };
    delete environment.STAGE1_MOCK_DATA;
    const server = spawn(process.execPath, ["dist/index.js"], {
      env: { ...environment, DATABASE_URL: apiUrl.toString(), PORT: String(port),
        API_BIND_ADDRESS: "127.0.0.1", STAGE1_EXPERIMENT_LEARNER_ENABLED: "1",
        STAGE1_EXPERIMENT_LEARNER_PREVIEW: "0" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    server.stderr.on("data", (chunk: Buffer) => {
      const hint = chunk.toString().match(/(?:Error: (?:[a-z_]{8,}|permission denied for (?:schema|relation|table|function) [a-z_]+)|code: '[A-Z0-9_]+')/g);
      if (hint) console.log("Restricted test API diagnostic", hint.join(", "));
    });
    const exited = once(server, "exit");
    const skip = (stage: string, headers = fixture.headers) => fetch(base + "/session-stages/" + stage + "/skip-rehearsal-kb", {
      method: "POST", headers,
      body: JSON.stringify({ requestKey: randomUUID() }), signal: AbortSignal.timeout(10000),
    });
    try {
      let ready = false;
      for (let i = 0; i < 100 && server.exitCode === null; i++) {
        ready = await fetch(base + "/health").then(r => r.ok, () => false);
        if (ready) break;
        await delay(100);
      }
      assert.ok(ready, "Restricted-role API reached readiness");
      await pool.query(legacy);
      await assert.rejects(runtime.query(
        "INSERT INTO experiment_rehearsal_kb_skips(stage_id,request_key,draft_map_id) VALUES($1,$2,$3)",
        [fixture.stage, randomUUID(), fixture.draft],
      ), { code: "23514", message: "rehearsal_skip_requires_mock" });
      const failed = await skip(fixture.stage);
      assert.equal(failed.status, 500);
      assert.deepEqual(await failed.json(), { error: "rehearsal_skip_failed" });
      assert.deepEqual(await snapshot(), before);

      const transaction = await pool.connect();
      try {
        await transaction.query("BEGIN");
        await transaction.query(definition);
        await assert.rejects(transaction.query("SELECT 1/0"), { code: "22012" });
      } finally {
        try { await transaction.query("ROLLBACK"); } finally { transaction.release(); }
      }
      assert.equal((await skip(fixture.stage)).status, 500);
      assert.deepEqual(await snapshot(), before);

      await pool.query(definition);
      assert.equal((await skip(fixture.normalStage)).status, 404);
      assert.equal((await skip(fixture.normalStage, fixture.normalHeaders)).status, 404);
      const succeeded = await skip(fixture.stage);
      const successBody = await succeeded.json();
      assert.equal(succeeded.status, 200, successBody.error);
      assert.deepEqual(successBody, { kitBuildSkipped: true });
      assert.equal((await skip(fixture.stage)).status, 200);
      const after = await snapshot();
      assert.deepEqual(after, { ...before, stage: { ...before.stage, status: "COMPLETED",
        completed_at: after.stage.completed_at }, skips: 1 });
      const flow = await fetch(base + "/sessions/" + fixture.session + "/flow", { headers: fixture.headers });
      assert.equal(flow.status, 200);
      const progress = await flow.json();
      assert.equal(progress.kitBuildSkipped, true);
      assert.equal(progress.currentStage.stageType, "INTEGRATION_MAP");
      assert.equal((await pool.query("SELECT research_session_excluded($1) AS excluded",
        [fixture.session])).rows[0].excluded, true);
      await assert.rejects(pool.query("DELETE FROM experiment_rehearsal_kb_skips WHERE stage_id=$1",
        [fixture.stage]), { code: "23514", message: "rehearsal_skip_immutable" });
      await assert.rejects(pool.query("UPDATE experiment_rehearsal_kb_skips SET skipped_at=now() WHERE stage_id=$1",
        [fixture.stage]), { code: "23514", message: "rehearsal_skip_immutable" });
      console.log("Item 73 markerless PostgreSQL: old SQLSTATE 23514 / HTTP 500 with rollback; new HTTP 200, one skip, draft unchanged, integration ready, restricted API role PASS");
    } finally {
      if (server.exitCode === null && server.signalCode === null) server.kill();
      await exited;
    }
  } finally {
    await runtime.end();
    await pool.end();
    docker(["dropdb", "-U", "stage1mock", db]);
    docker(["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "stage1mock", "-d", sourceName],
      Buffer.from("DROP ROLE IF EXISTS " + role));
  }
}
