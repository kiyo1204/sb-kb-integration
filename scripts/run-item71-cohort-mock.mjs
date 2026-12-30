// Operates solely on the freshly created mock target named by the runner.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const target = process.cwd();
const backend = join(target, "backend");
const load = (name) => import(pathToFileURL(join(backend, name)).href);
const name = process.env.RUN_DELETION_MOCK_NAME;
assert.match(name, /^stage1_mock_run_delete_[a-f0-9]{8}$/);
assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
assert.equal(process.env.DATABASE_URL, undefined);
assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT, "Require the local Docker context");
const dockerHost = execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
}).trim();
assert.match(dockerHost, /^unix:\/\/\//);
const manifest = JSON.parse(await readFile(join(target, ".local/mock-reset", name + ".json"), "utf8"));
assert.equal(manifest.name, name);
assert.match(manifest.containerId, /^[a-f0-9]{64}$/);
const [container] = JSON.parse(execFileSync("docker", ["inspect", manifest.containerId], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
}));
assert.equal(container.Id, manifest.containerId);
assert.equal(container.Name, "/" + name);
assert.equal(container.Config.Image, "postgres:17-alpine");
assert.equal(container.Config.Labels["stage1.purpose"], "isolated-mock-reset");
assert.equal(container.Config.Labels["stage1.nonce"], manifest.nonce);
assert.ok(!container.HostConfig.Binds?.length && !container.HostConfig.Mounts?.length);
const [mapping] = container.NetworkSettings.Ports["5432/tcp"];
assert.equal(mapping.HostIp, "127.0.0.1");
assert.match(mapping.HostPort, /^[0-9]+$/);
assert.ok(container.Config.Env.includes("POSTGRES_DB=" + name));
assert.ok(container.Config.Env.includes("POSTGRES_USER=stage1mock"));
const password = container.Config.Env.find((x) => /^POSTGRES_PASSWORD=[a-f0-9]{64}$/.test(x))?.split("=")[1];
assert.ok(password);
const DATABASE_URL = "postgres://stage1mock:" + password + "@127.0.0.1:" + mapping.HostPort + "/" + name;
const { Pool } = (await load("node_modules/pg/lib/index.js")).default;
const pool = new Pool({ connectionString: DATABASE_URL });
let server;
try {
  const { rows: [marker] } = await pool.query("SELECT purpose,nonce,system_identifier=(SELECT system_identifier::text FROM pg_control_system()) valid FROM stage1_mock_guard.marker WHERE singleton");
  assert.equal(marker.purpose, "ONLY_SYNTHETIC");
  assert.equal(marker.nonce, manifest.nonce);
  assert.ok(marker.valid);


  const {verifyMockTestUrl}=await load("src/scripts/mock-db.ts");
  await verifyMockTestUrl(DATABASE_URL);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve,reject)=>reservation.close(error=>error?reject(error):resolve()));
  const base = "http://127.0.0.1:" + port;
  const token = "mock-only-" + randomBytes(32).toString("hex");
  server = spawn(process.execPath, ["dist/index.js"], { cwd: backend, env: {
    ...process.env, DATABASE_URL, RESEARCHER_API_TOKEN: token, PORT:String(port), API_BIND_ADDRESS:"127.0.0.1",
    API_BASE_URL:base, STAGE1_EXPERIMENT_LEARNER_PREVIEW:"1", STAGE1_EXPERIMENT_LEARNER_ENABLED:"0",
    STAGE1_NULL_INTEGRATION_SECONDS_WRITES:"1",
  }, stdio:"ignore"});
  for(let i=0;i<100;i++) {
    if (await fetch(base+"/api/health").then(r=>r.ok,()=>false)) break;
    if(server.exitCode!==null || i===99) throw new Error("synthetic API did not start");
    await delay(200);
  }
  Object.assign(process.env,{MOCK_COHORT_DATABASE_URL:DATABASE_URL,RESEARCHER_API_TOKEN:token,API_BASE_URL:base});
  await import(pathToFileURL(join(target, "scripts/verify-item71-cohort.mjs")).href);
} finally {
  if(server && server.exitCode===null) {
    const stopped=once(server,"exit");
    server.kill();
    await stopped;
  }
  await pool.end();
}
