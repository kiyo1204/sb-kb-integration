import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { verifyMockTestUrl, verificationReportPath } from "./mock-db.js";
import { planResearchSuite, executeResearchSuite, suiteCommand, type SuiteExecutionTest } from "./research-event-suite-plan.js";
import { validateSuiteTargetEnv } from "./research-suite-mock-target.js";

const plan = planResearchSuite(process.env);
const url = process.env.DATABASE_URL;
assert.ok(url, "Missing guarded mock database URL");
validateSuiteTargetEnv(new URL(url).pathname.slice(1), process.env);
await verifyMockTestUrl(url);
process.env.RESEARCH_VERIFICATION_OUTPUT = verificationReportPath("invariants");
console.log("Research suite selection:", JSON.stringify({ group: plan.group, tests: plan.expected }));

const results: { test: string; exitCode: number; elapsedMs: number }[] = [];
type ChildState = {
  child: ChildProcess;
  exited: boolean;
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null; spawnFailed: boolean }>;
};
function track(child: ChildProcess): ChildState {
  let finish!: (outcome: { code: number | null; signal: NodeJS.Signals | null; spawnFailed: boolean }) => void;
  const state: ChildState = {
    child, exited: false,
    done: new Promise(resolve => { finish = resolve; }),
  };
  const settle = (code: number | null, signal: NodeJS.Signals | null, spawnFailed: boolean) => {
    if (state.exited) return;
    state.exited = true;
    finish({ code, signal, spawnFailed });
  };
  child.once("error", () => settle(1, null, true));
  child.once("exit", (code, signal) => settle(code, signal, false));
  return state;
}
let api: ChildState | undefined;
let activeTest: ChildState | undefined;
let interrupted = false;
const interrupt = () => {
  interrupted = true;
  if (activeTest && !activeTest.exited) activeTest.child.kill();
  if (api && !api.exited) api.child.kill();
};
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

async function stop() {
  if (!api) return;
  const current = api;
  const wasRunning = !current.exited;
  if (wasRunning) current.child.kill();
  await current.done;
  api = undefined;
  if (!wasRunning && !interrupted) {
    throw new Error("isolated_api_exited_unexpectedly");
  }
}
async function start(mode: "shared" | "preview") {
  assert.ok(!interrupted && !api, "Invalid suite API state");
  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const addr = listener.address();
  assert.ok(addr && typeof addr !== "string");
  const port = addr.port;
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  const base = "http://127.0.0.1:" + port;
  process.env.API_BASE_URL = base;
  const env = mode === "preview" ? {
    STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1",
    STAGE1_EXPERIMENT_LEARNER_ENABLED: "0",
  } : {};
  const state = track(spawn(process.execPath, ["dist/index.js"], {
    env: { ...process.env, ...env, API_BIND_ADDRESS: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  }));
  api = state;
  // Wait for this child to confirm its own listener before checking health.
  // Never accept an unrelated loopback service that won the port handoff race.
  let listening = false;
  assert.ok(state.child.stdout);
  const lines = createInterface({ input: state.child.stdout });
  lines.on("line", line => {
    if (line === "API listening on port " + port) listening = true;
  });
  for (let i = 0; i < 150 && !state.exited && !interrupted; i++) {
    try {
      if (listening && (await fetch(base + "/api/health")).ok && !state.exited) return;
    } catch {
      /* API is starting */
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("isolated_api_not_ready");
}
async function run(test: SuiteExecutionTest) {
  assert.ok(!interrupted && !activeTest, "Research suite interrupted or child still active");
  if (api) assert.ok(!api.exited, "Isolated suite API stopped before test");
  const cli = process.env.npm_execpath;
  assert.ok(cli);
  const started = Date.now();
  const command = suiteCommand(test, process.cwd(), process.execPath, cli);
  const child = track(spawn(command.file, command.args, {
    cwd: command.cwd,
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  }));
  activeTest = child;
  const outcome = await child.done;
  activeTest = undefined;
  const exitCode = outcome.code ?? 1;
  results.push({ test: test.name, exitCode, elapsedMs: Date.now() - started });
  await writeFile(verificationReportPath("suite-results"), JSON.stringify(results, null, 2) + "\n");
  if (outcome.spawnFailed) console.error(JSON.stringify({ test: test.name, spawnFailed: true }));
  assert.equal(exitCode, 0, test.name);
  assert.ok(!interrupted, "Research suite interrupted");
  if (api) assert.ok(!api.exited, "Isolated suite API stopped during test");
}
try {
  // Split targets never inherit a stale API address from another execution.
  // Real-API browser tests use the own API address or explicitly configured proxy.
  if (plan.group !== "all") {
    delete process.env.API_BASE_URL;
    process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
  }
  // The first test snapshots the entire DB before fixtures can leave expired
  // stages for background submission workers. Each existing phase stays ordered.
  await executeResearchSuite(plan, {
    start,
    stop: async () => {
      await stop();
      if (plan.group !== "all") delete process.env.API_BASE_URL;
    },
    run,
  });
  assert.deepEqual(results.map(result => result.test), plan.expected, "Research suite execution order/count");
  assert.ok(results.every(result => result.exitCode === 0) && !interrupted, "Research suite did not complete successfully");
  console.log("Isolated research event suite: PASS");
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
  try {
    await stop();
  } finally {
    await mkdir("../docs", { recursive: true });
    await writeFile(verificationReportPath("suite-results"), JSON.stringify(results, null, 2) + "\n");
  }
}
