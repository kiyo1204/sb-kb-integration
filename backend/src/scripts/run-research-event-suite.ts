import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { once } from "node:events";
import { resolve } from "node:path";
import { createServer } from "node:net";
import { verifyMockTestUrl, verificationReportPath } from "./mock-db.js";
process.env.RESEARCH_VERIFICATION_OUTPUT = verificationReportPath("invariants");
const selected=(process.env.RESEARCH_SUITE_ONLY??"").split(",").filter(Boolean);
const url = process.env.DATABASE_URL!;
await verifyMockTestUrl(url);
const results: { test: string; exitCode: number | null; elapsedMs: number }[] =
  [];
let api: ChildProcess | undefined;
async function stop() {
  if (api && api.exitCode === null) {
    const done = once(api, "exit");
    api.kill();
    await done;
  }
  api = undefined;
}
async function start(env: NodeJS.ProcessEnv = {}) {
  const listener = createServer();
  await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
  const addr = listener.address();
  assert.ok(addr && typeof addr !== "string");
  const port = addr.port;
  await new Promise<void>((r) => listener.close(() => r()));
  process.env.API_BASE_URL = "http://127.0.0.1:" + port;
  api = spawn(process.execPath, ["dist/index.js"], {
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: "ignore",
    windowsHide: true,
  });
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(process.env.API_BASE_URL + "/api/health")).ok) return;
    } catch {
      /*wait*/
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("isolated_api_not_ready");
}
async function run(test: string, frontend = false) {
  if(selected.length&&!selected.includes(test))return;
  const started = Date.now();
  const cli = process.env.npm_execpath;
  assert.ok(cli);
  const child = spawn(process.execPath, [cli, "run", test], {
    cwd: frontend ? resolve("../frontend") : process.cwd(),
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  });
  const outcome = await new Promise<{
    exitCode: number;
    spawnFailed: boolean;
  }>((resolve) => {
    let settled = false;
    const finish = (result: {
      exitCode: number;
      spawnFailed: boolean;
    }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.once("error", () => finish({ exitCode: 1, spawnFailed: true }));
    child.once("exit", (code) =>
      finish({ exitCode: code ?? 1, spawnFailed: false }),
    );
  });
  results.push({
    test,
    exitCode: outcome.exitCode,
    elapsedMs: Date.now() - started,
  });
  await writeFile(
    verificationReportPath("suite-results"),
    JSON.stringify(results, null, 2) + "\n",
  );
  if (outcome.spawnFailed)
    console.error(JSON.stringify({ test, spawnFailed: true }));
  assert.equal(outcome.exitCode, 0, test);
}
try {
  // This invariant snapshots the entire DB; run it before fixtures can leave
  // expired Stages or Maps for background deadline/submission workers.
  await start();
  await run("test:tutorial-kit-practice-api");
  await stop();
  for (const test of [
    "test:experiment-flow-config",
    "test:test-target-guards",
    "test:legacy-creation-disabled",
    "test:event-catalog",
    "test:research-event-schema",
    "test:undo-redo:unit",
    "test:merge-release",
    "test:five-flow-features",
    "test:map-mixed-history",
    "test:research-events",
    "test:event-export-samples",
    "test:event-export",
    "test:data-management",
    "test:research-note-safety",
  ])
    await run(test);
  await start();
  for (const test of [
    "test:stage1:integration",
    "test:session-flow-survey",
    "test:session-cleanup",
    "test:five-flow-composite",
    "test:five-flow-feature-maps",
    "test:goal-map-transfer",
    "test:map-api-v2",
    "test:map-failure-retry",
    "test:parent-followup",
    "test:map-auto-submit-v2",
    "test:learning-activity-events",
    "test:assessment-events",
    "test:server-audit",
    "test:audit-routing",
    "test:integrated-streams",
    "test:integration-invariants",
    "test:safe-server-error",
  ])
    await run(test);
  // Recovery tests own and restart their server; no background API may auto-submit the fixture.
  await stop();
  await run("test:server-recovery");
  await start();
  await run("test:autosubmit-deadlock");
  await stop();
  await run("test:delivery-reliability");
  await run("test:observation-origin");
  await run("test:observation-receipt-lookup");
  await run("test:event-scale");
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") {
    await start();
    await run("test:stage1-analysis-layout-browser", true);
    await run("test:link-position-browser", true);
    await run("test:goal-map-editor-browser", true);
    await run("test:link-line-alignment-browser", true);
    await run("test:session-flow-survey-browser",true);
    await run("test:five-flow-feedback-browser",true);
    await run("test:five-flow-features-browser",true);
    await run("test:undo-role-browser", true);
    await run("test:delivery-browser", true);
    await run("test:observation-context-browser", true);
    await stop();
  }
  await start();
  await run("test:experiment-foundation");
  await run("test:material-catalog");
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:material-catalog-browser", true);
  await run("test:run-management");
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:run-management-browser", true);
  await run("test:r05-execution");
  await run("test:participant-access");
  await run("test:experiment-withdrawal-acceptance");
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:participant-access-browser", true);
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:r08-progress-display-browser", true);
  // CI runs these two synthetic-API checks in a separate required job.
  // Local suite runs retain their existing coverage by default.
  if (
    process.env.RESEARCH_BROWSER_CHECKS === "1" &&
    process.env.RESEARCH_SUITE_SKIP_SYNTHETIC_BROWSER !== "1"
  ) {
    await run("test:rehearsal-ui-browser", true);
    await run("test:learner-layout-browser", true);
  }
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:researcher-ui-layout-browser", true);
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:r05-analysis-ui-browser", true);
  await stop();
  if (!selected.length || selected.includes("test:run-visibility")) {
    await start({ STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1", STAGE1_EXPERIMENT_LEARNER_ENABLED: "0" });
    await run("test:run-visibility");
    await stop();
  }
  await run("test:experiment-learner");
  await run("test:experiment-enablement");
  await run("test:link-expected-connection");
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:link-reconnection-browser", true);
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") await run("test:link-direction-api");
  await run("test:experiment-research");
  await run("test:research-workbook");
  await run("test:readable-operation-workbook");
  await run("test:r05-storage");
  assert.ok(selected.every(name=>results.some(r=>r.test===name)),"unknown selected verification");
  console.log("Isolated research event suite: PASS");
} finally {
  await stop();
  await mkdir("../docs", { recursive: true });
  await writeFile(
    verificationReportPath("suite-results"),
    JSON.stringify(results, null, 2) + "\n",
  );
}
