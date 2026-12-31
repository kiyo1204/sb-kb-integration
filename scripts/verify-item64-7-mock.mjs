// Real passkey UI and export API. This runner accepts only a marked synthetic DB.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, readFile, stat, truncate, unlink, utimes, writeFile } from "node:fs/promises";
import { get as httpGet } from "node:http";
import { createServer } from "node:net";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "../frontend/node_modules/playwright/index.mjs";
import { expect } from "../frontend/node_modules/playwright/test.mjs";
import { preview } from "../frontend/node_modules/vite/dist/node/index.js";
import { verifyMockTestUrl } from "../backend/src/scripts/mock-db.ts";
import pg from "../backend/node_modules/pg/lib/index.js";

const task = process.cwd();
const name = process.env.RUN_DELETION_MOCK_NAME;
const output = resolve(process.env.RUN_DELETION_OUTPUT);
assert.match(name, /^stage1_mock_run_delete_[a-f0-9]{8}$/);
assert.equal(process.env.NODE_ENV, "development");
assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
assert.ok(!process.env.DATABASE_URL && !process.env.DOCKER_CONTEXT && !process.env.DOCKER_HOST);
assert.match(execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { encoding: "utf8" }), /^unix:\/\//);
const manifest = JSON.parse(await readFile(join(task, ".local/mock-reset", name + ".json")));
assert.equal(manifest.name, name);
assert.match(manifest.containerId, /^[a-f0-9]{64}$/);
const [container] = JSON.parse(execFileSync("docker", ["inspect", manifest.containerId], { stdio: ["ignore", "pipe", "pipe"] }));
const [binding] = container.NetworkSettings.Ports["5432/tcp"];
assert.equal(container.Name, "/" + name);
assert.equal(container.Config.Labels["stage1.nonce"], manifest.nonce);
assert.equal(binding.HostIp, "127.0.0.1");
const password = container.Config.Env.find((value) => /^POSTGRES_PASSWORD=[a-f0-9]{64}$/.test(value)).split("=")[1];
const url = "postgres://stage1mock:" + password + "@127.0.0.1:" + binding.HostPort + "/" + name;
await verifyMockTestUrl(url);
const pool = new pg.Pool({ connectionString: url });
const token = "mock-only-" + randomBytes(32).toString("hex");
process.env.RESEARCHER_API_TOKEN = token;
const { publishRunDeletionMaterials } = await import("../backend/src/scripts/run-deletion-fixtures.ts");
const { unzip } = await import("../backend/src/scripts/research-workbook-api-checks.ts");
const { verifyScale } = await import("./verify-item64-9-scale.mjs");
const generation = randomUUID();
const auth = "/api/research/run-deletion-auth/";
const runs = "/api/research/experiment-runs";
const exports = "/api/research/event-exports";
const headers = { Authorization: "Bearer " + token };
const processes = new Set();
const gateDir = join(output, "response-gate");
const capture = process.env.ITEM64_9_CAPTURE === "1";
let publishedMaterial;
const exitCode = (child) => child.exitCode ?? child.signalCode;

async function port() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const number = socket.address().port;
  await new Promise((done) => socket.close(done));
  return number;
}
async function startApi(label, uiOrigin, root = join(output, label), learnerEnabled = false) {
  const number = await port();
  const base = "http://127.0.0.1:" + number;
  const warnings = [];
  const child = spawn(process.execPath, [
    ...(label === "dual-A" ? ["--import", resolve("scripts/item64-9-response-gate.mjs")] : []),
    "dist/index.js",
  ], {
    cwd: join(task, "backend"), stdio: ["ignore", "ignore", "pipe"],
    env: {
      PATH: process.env.PATH, TMPDIR: output, NODE_ENV: "development",
      STAGE1_MOCK_DATA: "ONLY_SYNTHETIC", DATABASE_URL: url, RESEARCHER_API_TOKEN: token,
      ITEM64_9_GATE_DIR: gateDir, PORT: String(number), API_BIND_ADDRESS: "127.0.0.1", STAGE1_EXPORT_CACHE_ROOT: root,
      STAGE1_EXPERIMENT_LEARNER_ENABLED: learnerEnabled ? "1" : "0",
      STAGE1_EXPERIMENT_LEARNER_PREVIEW: learnerEnabled ? "0" : "1",
      STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1",
      RUN_DELETION_PASSKEYS: "1", RUN_DELETION_PASSKEY_MODE: "synthetic",
      RUN_DELETION_PASSKEY_ORIGIN: uiOrigin, RUN_DELETION_PASSKEY_RP_ID: "localhost",
      RUN_DELETION_GENERATION: generation, RUN_DELETION_PASSKEY_DATABASE_URL: url,
    },
  });
  processes.add(child);
  child.stderr.on("data", (message) => {
    for (const event of ["event_export_cleanup_failed", "event_export_scope_check_failed"]) {
      if (String(message).includes(event)) warnings.push(event);
    }
  });
  await until(async () => exitCode(child) === null && await fetch(base + "/api/health")
    .then((res) => res.ok, () => false), 15000, "API startup");
  return { base, root, child, warnings };
}
async function stop(child, signal = "SIGTERM") {
  if (exitCode(child) !== null) return;
  const ended = once(child, "exit");
  const watchdog = setTimeout(() => child.kill("SIGKILL"), 5000);
  child.kill(signal);
  try { await ended; } finally { clearTimeout(watchdog); processes.delete(child); }
}
async function until(predicate, timeout, description) {
  const end = Date.now() + timeout;
  do {
    if (await predicate()) return;
    await delay(50);
  } while (Date.now() < end);
  assert.fail(description);
}
async function http(api, path, status, data, extraHeaders = {}) {
  const response = await fetch(api.base + path, {
    method: data ? "POST" : "GET",
    headers: { ...headers, ...(data ? {
      "Content-Type": "application/json",
      ...(path.startsWith(auth) ? {} : { "Idempotency-Key": randomUUID() }),
    } : {}), ...extraHeaders },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (status !== undefined && response.status !== status) {
    const error = await response.json().catch(() => ({}));
    assert.equal(response.status, status, path.replace(/\b[0-9a-f-]{36}\b/g, "<id>") + " " + (error.error ?? ""));
  }
  return response;
}
const json = async (...params) => (await http(...params)).json();
const archivePath = (job, filename = "bundle.zip") => exports + "/" + job.exportId + "/" + filename;
const jobPath = (api, job) => join(api.root, job.exportId);
const exists = async (path) => stat(path).then(() => true, (error) => {
  if (error.code === "ENOENT") return false;
  throw error;
});
const createExport = (api, filters) => json(api, exports, 201, { filters });
const file = (api, job, status, filename) => http(api, archivePath(job, filename), status);
const bytes = async (response) => Buffer.from(await response.arrayBuffer());
async function release(api, job) {
  const response = await fetch(api.base + exports + "/" + job.exportId, { method: "DELETE", headers });
  assert.equal(response.status, 200);
}
async function admin(statement, parameters) {
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN; SET LOCAL ROLE sbkb_run_deletion_auth_admin");
    await connection.query(statement, parameters);
    await connection.query("COMMIT");
  } finally { await connection.query("ROLLBACK"); connection.release(); }
}
const hash = (value) => createHash("sha256").update(value).digest("hex");
async function count(runId) {
  return (await pool.query(`SELECT
    (SELECT COUNT(*)::int FROM experiment_runs WHERE id=$1) AS run,
    (SELECT COUNT(*)::int FROM experiment_run_audit WHERE target_id=$1 AND action='DELETE' AND outcome='SUCCESS') AS deleted,
    (SELECT COUNT(*)::int FROM experiment_run_sessions WHERE run_id=$1) AS members,
    (SELECT COUNT(*)::int FROM run_deletion.receipts WHERE run_id=$1) AS receipts`, [runId])).rows[0];
}
async function pauseDownload(api, job) {
  return new Promise((resolve, reject) => {
    const client = httpGet(api.base + archivePath(job), { headers }, (res) => {
      let length = 0;
      res.on("data", (chunk) => { length += chunk.length; });
      res.on("error", reject);
      const complete = once(res, "end").then(() => ({ length, complete: res.complete }));
      res.once("data", () => { res.pause(); resolve({ res, complete }); });
    });
    client.setTimeout(15000, () => client.destroy(new Error("Download timed out")));
    client.on("error", reject);
  });
}
async function testMode(browser, mode) {
  const uiPort = await port();
  const uiOrigin = "http://localhost:" + uiPort;
  const a = await startApi(mode + "-A", uiOrigin);
  const b = mode === "dual" ? await startApi(mode + "-B", uiOrigin) : a;
  const web = await preview({
    configFile: false, root: join(task, "frontend"),
    preview: { host: "127.0.0.1", port: uiPort, strictPort: true, proxy: { "/api": { target: b.base } } },
  });
  const context = await browser.newContext(capture && mode === "dual" ? {
    viewport: { width: 1200, height: 900 }, recordVideo: { dir: join(output, "video"), size: { width: 1200, height: 900 } },
  } : {});
  try {
    const page = await context.newPage();
    await page.goto(uiOrigin + "/api/health");
    await page.evaluate((key) => globalThis.sessionStorage.setItem("stage1-access-token", key), token);
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });
    const post = (part, status, data) => json(b, auth + part, status, data, { Origin: uiOrigin });
    async function enrollIssuer() {
      const issuerId = randomUUID(), enrollmentCode = randomBytes(32).toString("hex");
      await admin("SELECT run_deletion_auth.provision($1,$2)", [issuerId, ["DELETE"]]);
      await admin("SELECT run_deletion_auth.invite($1,$2,$3,$4)", [issuerId, "PRIMARY", hash(enrollmentCode), generation]);
      const tabProof = randomBytes(32).toString("hex");
      const challenge = await post("challenge", 200, { scope: "ENROLL", issuerId, tabProof, enrollmentCode });
      const credential = await page.evaluate(async (options) => {
        const publicKey = globalThis.PublicKeyCredential.parseCreationOptionsFromJSON(options);
        return (await globalThis.navigator.credentials.create({ publicKey })).toJSON();
      }, challenge.options);
      assert.deepEqual(await post("verify", 200, {
        challengeId: challenge.challengeId, tabProof, response: credential,
      }), { registered: true });
      return issuerId;
    }
    const issuer = await enrollIssuer();
    publishedMaterial ??= (await publishRunDeletionMaterials(a.base, token, pool)).material;
    const run = async (suffix, participant = false, limit = 2) => {
      const target = await json(a, runs, 201, {
        name: "TEST ONLY " + mode + " " + suffix, runKind: "normal", plannedParticipants: limit, catalogVersionId: publishedMaterial,
      });
      if (participant) {
        target.participant = await json(a, runs + "/" + target.id + "/participants", 201, { participantLabel: "TEST ONLY PRIVATE LABEL" });
        // The scoped legacy audit function creates a valid synthetic event for the Preparing run.
        const { recordAudit } = await import("../backend/src/server-audit.ts");
        assert.equal(await recordAudit(pool, { eventType: "RESEARCH_EXPORT", sessionId: target.participant.sessionId }, "RESEARCHER", "SUCCESS"), true);
      }
      return target;
    };
    const modal = page.getByRole("dialog");
    const final = modal.getByRole("button", { name: "完全に削除する", exact: true });
    async function prepare(target, issuerId = issuer) {
      await page.goto(uiOrigin + "/research/experiment-runs/" + target.id);
      await page.getByRole("button", { name: "完全削除の確認", exact: true }).click();
      await modal.getByLabel("削除理由").selectOption("no_longer_needed");
      await modal.getByLabel("実施名を再入力").fill(target.name);
      await modal.getByRole("textbox", { name: /^発行者ID/ }).fill(issuerId);
      await modal.getByRole("button", { name: "パスキーで本人確認", exact: true }).click();
      await expect(modal.getByText(/本人確認が完了しました/)).toBeVisible({ timeout: 15000 });
    }
    const completed = () => expect(modal.getByText(/完全削除が成立しました/)).toBeVisible({ timeout: 15000 });
    const scenarioStarted = performance.now();

    // Run the visibility-history acceptance tests on the migrated synthetic
    // cluster with browser passkeys and the real deletion and export APIs.
    if (mode === "single" && (await pool.query(
      "SELECT 1 FROM pgmigrations WHERE name=$1",
      ["1791386000000_allow_run_visibility_history_deletion"],
    )).rowCount === 1) {
      const changeVisibility = async (target, hidden, expectedRevision) => {
        const response = await fetch(a.base + runs + "/" + target.id + "/visibility", {
          method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ hidden, expectedRevision }), signal: AbortSignal.timeout(18000),
        });
        assert.equal(response.status, 200);
      };
      const restored = await run("restored then registered and ended");
      await changeVisibility(restored, true, 0);
      await changeVisibility(restored, false, 1);
      const member = await json(a, runs + "/" + restored.id + "/participants", 201,
        { participantLabel: "TEST ONLY restored" });
      await json(a, runs + "/" + restored.id + "/start", 200, {});
      await page.goto(uiOrigin + "/research/experiment-runs/" + restored.id);
      await expect(page.getByText("実施中は完全削除できません。")).toBeVisible();
      await expect(page.getByRole("button", { name: "完全削除の確認", exact: true })).toHaveCount(0);
      await json(a, runs + "/" + restored.id + "/end", 200, { confirmed: true });
      const endedVisibility = (await pool.query("SELECT 1 FROM pgmigrations WHERE name=$1",
        ["1791386200000_allow_ended_run_visibility"])).rowCount === 1;
      const archived = await createExport(a, { runIds: [restored.id] });
      const archivedBytes = await bytes(await file(a, archived, 200));
      assert.ok(archivedBytes.length > 0);
      if (endedVisibility) {
        await changeVisibility(restored, true, 2);
        await changeVisibility(restored, false, 3);
        assert.deepEqual(await bytes(await file(a, archived, 200)), archivedBytes);
      }
      await prepare(restored);
      await expect(modal.getByText("復元済み", { exact: true })).toBeVisible();
      await final.click();
      await completed();
      assert.deepEqual(await count(restored.id), { run: 0, deleted: 1, members: 0, receipts: 1 });
      assert.equal((await pool.query("SELECT 1 FROM sessions WHERE id=$1", [member.sessionId])).rowCount, 0);
      await file(a, archived, 404);

      const hidden = await run("hidden with stale proof");
      await changeVisibility(hidden, true, 0);
      await prepare(hidden);
      await expect(modal.getByText("非表示中", { exact: true })).toBeVisible();
      await changeVisibility(hidden, false, 1);
      await changeVisibility(hidden, true, 2);
      await final.click();
      await expect(modal.getByRole("alert")).toHaveText(/実施の情報が変わった/);
      assert.deepEqual(await count(hidden.id), { run: 1, deleted: 0, members: 0, receipts: 0 });
      await prepare(hidden);
      await final.click();
      await completed();
      assert.deepEqual(await count(hidden.id), { run: 0, deleted: 1, members: 0, receipts: 1 });
      for (const target of [restored, hidden]) {
        assert.equal((await pool.query("SELECT 1 FROM experiment_run_visibility WHERE run_id=$1", [target.id])).rowCount, 0);
      }
      console.log("70: restored registered ended purge and existing ZIP invalidation; hidden ABA rejection and fresh passkey purge PASS");
      if ((await pool.query("SELECT 1 FROM pgmigrations WHERE name=$1",
        ["1791386100000_restore_rehearsal_kb_skip"])).rowCount === 1) {
        const learnerApi = await startApi("item73-learner", uiOrigin, undefined, true);
        const target = await json(a, runs, 201, {
          name: "TEST ONLY skip then purge", runKind: "rehearsal", plannedParticipants: 1,
          catalogVersionId: publishedMaterial,
        });
        const participant = await json(a, runs + "/" + target.id + "/participants", 201,
          { participantLabel: "TEST ONLY skip then purge" });
        await json(a, runs + "/" + target.id + "/start", 200, {});
        const access = { Authorization: "Bearer " + participant.issuedCode,
          "X-Experiment-Client": randomBytes(32).toString("base64url") };
        const claim = await json(learnerApi, "/api/experiment-client/claim", 200, {}, access);
        access["X-Experiment-Generation"] = String(claim.deviceGeneration);
        const act = (path, status = 200, data = {}) => json(learnerApi, "/api" + path, status, data, access);
        const session = "/sessions/" + participant.sessionId;
        const flow = await json(learnerApi, "/api" + session + "/flow", 200, undefined, access);
        const stage = type => "/session-stages/" + flow.stages.find(entry => entry.stageType === type).id;
        await act(session + "/start");
        for (const type of ["LESSON", "PRIOR_MAP"]) {
          await act(stage(type) + "/start");
          if (type === "LESSON") await act(stage(type) + "/complete");
        }
        const sb = await act(stage("PRIOR_MAP") + "/prior-map", 201);
        await act("/maps/" + sb.id + "/concepts", 201, { label: "TEST ONLY SB", positionX: 100, positionY: 100 });
        await act("/maps/" + sb.id + "/submit");
        await act(stage("KB_MAP") + "/start");
        const kit = (await pool.query(
          "SELECT research_kit_definition_id AS kit FROM sessions WHERE id=$1", [participant.sessionId],
        )).rows[0].kit;
        const draft = await act("/kits/" + kit + "/kb-map", 201, {
          sessionStageId: flow.stages.find(entry => entry.stageType === "KB_MAP").id,
        });
        assert.deepEqual(await act(stage("KB_MAP") + "/skip-rehearsal-kb", 200, { requestKey: randomUUID() }),
          { kitBuildSkipped: true });
        assert.equal((await pool.query("SELECT 1 FROM experiment_rehearsal_kb_skips WHERE draft_map_id=$1", [draft.id])).rowCount, 1);
        await json(a, runs + "/" + target.id + "/end", 200, { confirmed: true });
        if (endedVisibility) {
          // Use a separate real synthetic issuer for the extra passkey
          // attempts so the existing per-issuer rate limit stays in force.
          const visibilityIssuer = await enrollIssuer();
          const zip = await createExport(a, { runIds: [target.id] });
          const before = await bytes(await file(a, zip, 200));
          await prepare(target, visibilityIssuer);
          await changeVisibility(target, true, 0);
          await final.click();
          await expect(modal.getByRole("alert")).toHaveText(/実施の情報が変わった/);

          await prepare(target, visibilityIssuer);
          await expect(modal.getByText("非表示中", { exact: true })).toBeVisible();
          await changeVisibility(target, false, 1);
          await changeVisibility(target, true, 2);
          await final.click();
          await expect(modal.getByRole("alert")).toHaveText(/実施の情報が変わった/);
          assert.deepEqual(await count(target.id), { run: 1, deleted: 0, members: 1, receipts: 0 });
          assert.deepEqual(await bytes(await file(a, zip, 200)), before);
          assert.equal((await pool.query("SELECT 1 FROM experiment_rehearsal_kb_skips WHERE draft_map_id=$1", [draft.id])).rowCount, 1);
          await prepare(target, visibilityIssuer);
          await pool.query(`CREATE FUNCTION item74_purge_fault() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'synthetic purge failure'; END $$;
            CREATE TRIGGER item74_purge_fault BEFORE DELETE ON sessions
              FOR EACH ROW EXECUTE FUNCTION item74_purge_fault()`);
          let confirmation;
          try {
            const pending = page.waitForResponse((response) => response.url().endsWith(auth + "confirm"));
            await final.click();
            const response = await pending;
            assert.equal(response.status(), 503);
            confirmation = response.request().postDataJSON();
            await expect(modal.getByText(/削除結果を確認できません/)).toBeVisible();
            assert.deepEqual(await count(target.id), { run: 1, deleted: 0, members: 1, receipts: 0 });
            assert.deepEqual((await pool.query(
              "SELECT revision, hidden_at IS NOT NULL AS hidden FROM experiment_run_visibility WHERE run_id=$1",
              [target.id],
            )).rows, [{ revision: 3, hidden: true }]);
            assert.deepEqual(await bytes(await file(a, zip, 200)), before);
          } finally {
            await pool.query("DROP TRIGGER item74_purge_fault ON sessions; DROP FUNCTION item74_purge_fault()");
          }
          assert.equal((await post("confirm", 200, confirmation)).state, "CONFIRMED");
          assert.equal((await post("confirm", 409, confirmation)).error, "run_delete_pending");
          await file(a, zip, 404);
          console.log("Item 74: hidden ended skipped rehearsal, stale proofs, rollback, one receipt and ZIP invalidation PASS");
        } else {
          await prepare(target);
          await final.click();
          await completed();
        }
        assert.deepEqual(await count(target.id), { run: 0, deleted: 1, members: 0, receipts: 1 });
        assert.equal((await pool.query("SELECT 1 FROM experiment_rehearsal_kb_skips WHERE draft_map_id=$1", [draft.id])).rowCount, 0);
        assert.equal((await pool.query("SELECT 1 FROM maps WHERE id=$1", [draft.id])).rowCount, 0);
        await stop(learnerApi.child);
        console.log("Item 73: passkey purge of a skipped rehearsal removes its skip record and KB draft PASS");
      }
    }

    if (mode === "dual") {
      const scenario = await run("split transfer", false, 12);
      const members = [];
      for (let i = 0; i < 12; i++) members.push(await json(a, runs + "/" + scenario.id + "/participants", 201,
        { participantLabel: "TEST ONLY split " + (i + 1) }));
      const unrelatedRun = await run("outside split", true);
      const planOnly = await run("plan only", true);
      const planPath = (item) => runs + "/" + item.id + "/research-parts";
      const partPath = (item) => runs + "/" + item.id + "/research.json/part";
      const plan = await json(a, planPath(scenario), 200);
      const abandonedPlan = await json(a, planPath(planOnly), 200);
      const requestPart = (api, status, item = scenario, chosen = plan) =>
        http(api, partPath(item), status, { revision: chosen.revision, first: 1, last: 1 });
      await prepare(planOnly);
      await final.click();
      await completed();
      const abandoned = await requestPart(a, 404, planOnly, abandonedPlan);
      assert.equal(abandoned.headers.get("Content-Disposition"), null);

      const login = async (contextToOpen) => {
        const tab = await contextToOpen.newPage();
        await tab.goto(uiOrigin + "/api/health");
        await tab.evaluate((secret) => globalThis.sessionStorage.setItem("stage1-access-token", secret), token);
        await tab.goto(uiOrigin + "/research/experiment-runs/" + scenario.id);
        await tab.getByText("分割出力", { exact: true }).click();
        return tab;
      };
      const downloads = await login(context);
      const peer = await login(context);
      const crossProfile = await browser.newContext();
      const route = "**" + partPath(scenario);
      const signal = (tab) => tab.waitForResponse((response) => response.url().endsWith(partPath(scenario)));
      const begin = (tab) => tab.getByRole("button", { name: "分割取得を開始" });
      const resume = (tab) => tab.getByRole("button", { name: "11番から取得・再試行" });
      const shown = (tab) => {
        const receivedCount = tab
          .locator('dl[aria-label="取得の進捗"] > div')
          .filter({ has: tab.locator("dt").filter({ hasText: /^受信・照合済み$/ }) })
          .locator("dd")
          .and(tab.getByText("10人", { exact: true }));
        return expect(receivedCount).toBeVisible({ timeout: 12000 });
      };
      let releaseRequest;
      const held = new Promise((resolve) => { releaseRequest = resolve; });
      let requestStarted;
      const started = new Promise((resolve) => { requestStarted = resolve; });
      await downloads.route(route, async (intercepted) => {
        requestStarted();
        await held;
        await intercepted.continue();
      }, { times: 1 });
      try {
        const firstFile = downloads.waitForEvent("download");
        await begin(downloads).click();
        await started;
        // The second tab may see the stored zero-progress plan before trying to acquire the lock.
        await peer.getByRole("button", { name: /分割取得を開始|1番から取得・再試行/ }).click();
        await expect(peer.getByText(/別のタブで分割出力を処理中/)).toBeVisible();
        releaseRequest();
        assert.match((await firstFile).suggestedFilename(), /-1-10-research\.json$/);
        await shown(downloads);
        await shown(peer);
        await begin(await login(crossProfile)).waitFor();

        await downloads.route(route, (intercepted) => intercepted.abort("internetdisconnected"), { times: 1 });
        await resume(downloads).click();
        await expect(downloads.getByText(/通信またはファイルの照合に失敗/)).toBeVisible();
        await shown(downloads);
        await downloads.evaluate((credential) => globalThis.sessionStorage.setItem("stage1-access-token", credential),
          members[0].issuedCode);
        const denied = signal(downloads);
        await resume(downloads).click();
        assert.equal((await denied).status(), 403);
        await expect(downloads.getByText(/研究者として再認証/)).toBeVisible();
        await shown(downloads);
        await downloads.evaluate((credential) => globalThis.sessionStorage.setItem("stage1-access-token", credential), token);
        await downloads.reload();
        await downloads.getByText("分割出力", { exact: true }).click();
        await shown(downloads);
        await expect(resume(downloads)).toBeEnabled();

        // A read waiting for admission on A survives deletion of another run on B.
        await writeFile(join(gateDir, scenario.id + ".arm"), "", { flag: "wx" });
        const admitted = requestPart(a, 200);
        void admitted.catch(() => undefined);
        const holding = join(gateDir, scenario.id + ".holding");
        await until(() => exists(holding), 5000, "Part waiting before admission");
        try {
          await prepare(unrelatedRun);
          await final.click();
          await completed();
        } finally {
          await unlink(holding);
        }
        const admittedResponse = await admitted;
        const received = await bytes(admittedResponse);
        assert.equal(admittedResponse.headers.get("X-Research-Sha256"), hash(received));
        assert.deepEqual(JSON.parse(received).sessions.map((item) => item.session.id), [members[0].sessionId]);

        const { recordAudit } = await import("../backend/src/server-audit.ts");
        assert.equal(await recordAudit(pool, {
          eventType: "RESEARCH_EXPORT", sessionId: members[11].sessionId,
        }, "RESEARCHER", "SUCCESS"), true);
        const changed = await requestPart(a, 409);
        assert.equal((await changed.json()).error, "research_part_changed");
        assert.equal(changed.headers.get("Content-Disposition"), null);

        // Start another part on current data but hold it before response admission.
        const fresh = await json(a, planPath(scenario), 200);
        await writeFile(join(gateDir, scenario.id + ".arm"), "", { flag: "wx" });
        const barred = requestPart(a, 404, scenario, fresh);
        void barred.catch(() => undefined);
        await until(() => exists(holding), 5000, "Part rendered before purge");
        try {
          if (capture) await downloads.screenshot({ path: join(output, "01-received-before-purge.png") });
          await prepare(scenario);
          await final.click();
          await completed();
          if (capture) await page.screenshot({ path: join(output, "02-purge-confirmed.png") });
        } finally {
          await unlink(holding);
        }
        assert.equal((await barred).headers.get("Content-Disposition"), null);
        const staleResponse = signal(downloads);
        await resume(downloads).click();
        assert.equal((await staleResponse).status(), 404);
        const refusal = downloads.getByText(/この取得計画からは再開できません/);
        await expect(refusal).toBeVisible();
        await shown(downloads);
        await expect(resume(downloads)).toBeDisabled();
        if (capture) {
          await refusal.scrollIntoViewIfNeeded();
          await downloads.screenshot({ path: join(output, "03-resume-after-purge.png") });
        }
        console.log(JSON.stringify({ composite: "PASS", elapsedMs: Math.round(performance.now() - scenarioStarted),
          planOnly: 404, tab: "excluded and synchronized", profiles: "local receipts isolated",
          interrupted: "range retained across browser reload", changedCredential: 403, changedData: 409,
          deletedOther: "200 and checksum unchanged", deletedTargetBeforeAdmission: 404,
          deletedAfterPartialReceipt: "404 and prior receipt retained" }));
      } finally {
        releaseRequest();
        await crossProfile.close();
      }

      if (process.env.ITEM64_9_SCALE === "1")
        await verifyScale({ a, pool, http, json, run, runs, exports, file, release });
    }

    const target = await run("events", true);
    const empty = await run("no events");
    const unrelated = await run("preserve", true);
    const owned = await createExport(a, { runIds: [target.id] });
    const emptyJob = await createExport(a, { runIds: [empty.id] });
    const mixed = await createExport(a, { runIds: [target.id, unrelated.id, empty.id, randomUUID()] });
    const safe = await createExport(a, { runIds: [unrelated.id] });
    assert.ok(owned.eventCount > 0);
    assert.ok(mixed.eventCount > owned.eventCount);
    assert.equal(emptyJob.eventCount, 0);
    const emptyArchive = await unzip(await bytes(await file(a, emptyJob, 200)));
    assert.deepEqual(JSON.parse(emptyArchive.get("events.json")).events, []);
    assert.deepEqual(JSON.parse(emptyArchive.get("manifest.json")).filters.runIds, [empty.id]);
    assert.deepEqual(JSON.parse(emptyArchive.get("events.json")).filters.runIds, [empty.id]);
    const areas = [...emptyArchive].filter(([, content]) => content.includes(empty.id)).map(([key]) => key).sort();
    assert.deepEqual(areas, ["events.json", "manifest.json"]);
    const raw = [...emptyArchive.values()].join("\n");
    for (const value of [empty.name, target.participant.sessionId, target.participant.issuedCode, token, "TEST ONLY PRIVATE LABEL"])
      assert.ok(!raw.includes(value));
    assert.ok([...emptyArchive].filter(([key]) => key.endsWith(".csv"))
      .every(([, value]) => value.trim().split(/\r?\n/).length === 1));
    const stable = await bytes(await file(a, safe, 200));
    // Cancel only the guarded synthetic GET's database query. Fail closed without deleting a healthy job.
    const scopeLock = await pool.connect();
    try {
      await scopeLock.query("BEGIN; LOCK TABLE experiment_runs IN ACCESS EXCLUSIVE MODE");
      const unavailable = file(a, safe, 503);
      void unavailable.catch(() => undefined);
      await until(async () => {
        const { rows } = await pool.query(`SELECT pg_cancel_backend(pid) AS cancelled
          FROM pg_stat_activity WHERE pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query LIKE '%FROM experiment_runs WHERE id = wanted.id%'`);
        return rows.some(({ cancelled }) => cancelled);
      }, 5000, "Synthetic availability query cancelled");
      assert.deepEqual(await (await unavailable).json(), { error: "event_export_unavailable" });
    } finally {
      await scopeLock.query("ROLLBACK");
      scopeLock.release();
    }
    assert.deepEqual(await bytes(await file(a, safe, 200)), stable);
    await http(a, archivePath(owned), 401, undefined, { Authorization: "" });
    await http(a, archivePath(owned), 403, undefined, { Authorization: "Bearer " + target.participant.issuedCode });
    if (mode === "dual") {
      await file(b, safe, 404);
      assert.equal((await fetch(b.base + exports + "/" + safe.exportId, { method: "DELETE", headers })).status, 404);
      assert.equal(await exists(jobPath(a, safe)), true);
    }

    await prepare(empty);
    await modal.getByRole("button", { name: "閉じる", exact: true }).click();
    assert.deepEqual(await count(empty.id), { run: 1, deleted: 0, members: 0, receipts: 0 });
    await file(a, emptyJob, 200);
    await file(a, mixed, 200, "manifest.json");
    await prepare(empty);
    // Force only temporary file unlink to fail. The confirmed DB result must remain successful.
    if (mode === "single") await chmod(jobPath(a, emptyJob), 0o500);
    try {
      await final.click();
      await completed();
      await file(a, emptyJob, 404, "events.json");
      await file(a, mixed, 404, "manifest.json");
      if (mode === "single") {
        assert.equal(await exists(jobPath(a, emptyJob)), true);
        assert.ok(a.warnings.includes("event_export_cleanup_failed"));
      }
    } finally {
      if (mode === "single" && await exists(jobPath(a, emptyJob))) await chmod(jobPath(a, emptyJob), 0o700);
    }
    assert.deepEqual(await count(empty.id), { run: 0, deleted: 1, members: 0, receipts: 1 });

    const padded = 32 * 1024 * 1024;
    await truncate(join(jobPath(a, owned), "bundle.zip"), padded);
    const delivery = await pauseDownload(a, owned);
    assert.equal(delivery.res.statusCode, 200);
    await prepare(target);
    let reserveCount = 0, confirm;
    const observe = (request) => {
      if (request.url().endsWith(auth + "reserve")) reserveCount++;
      if (request.url().endsWith(auth + "confirm")) confirm = request.postDataJSON();
    };
    page.on("request", observe);
    await final.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await completed();
    page.off("request", observe);
    assert.equal(reserveCount, 1);
    assert.ok(confirm);
    await post("confirm", 409, confirm);
    assert.deepEqual(await count(target.id), { run: 0, deleted: 1, members: 0, receipts: 1 });
    const session = target.participant.sessionId;
    assert.equal((await pool.query("SELECT COUNT(*)::int n FROM sessions WHERE id=$1", [session])).rows[0].n, 0);
    assert.equal((await pool.query("SELECT COUNT(*)::int n FROM research_events WHERE session_id=$1", [session])).rows[0].n, 0);
    await file(a, owned, 404);
    await file(a, mixed, 404, "manifest.json");
    assert.equal(await exists(jobPath(a, owned)), true);
    delivery.res.resume();
    assert.deepEqual(await delivery.complete, { length: padded, complete: true });
    await until(async () => !await exists(jobPath(a, owned)), 3000, "Transfer cleanup");
    assert.deepEqual(await bytes(await file(a, safe, 200)), stable);
    assert.deepEqual(await count(unrelated.id), { run: 1, deleted: 0, members: 1, receipts: 0 });
    for (const suffix of ["research.json", "research.csv", "research.xlsx", "operation-log.xlsx"])
      assert.ok((await bytes(await http(a, runs + "/" + unrelated.id + "/" + suffix, 200))).length > 32);
    await release(a, safe);
    let pendingSweep;
    if (mode === "dual") {
      const sweepRun = await run("sweep with no GET");
      pendingSweep = await createExport(a, { runIds: [sweepRun.id] });
      await prepare(sweepRun);
      await final.click();
      await completed();
      assert.equal(await exists(jobPath(a, pendingSweep)), true);
    }
    // The next create runs cleanup again without needing to wait for expiry.
    const fault = await run("rollback", true);
    const faultJob = await createExport(a, { runIds: [fault.id] });
    await until(async () => !await exists(jobPath(a, emptyJob)), 3000, "Retry cleans after permissions are restored");
    const faultSession = fault.participant.sessionId;
    if (pendingSweep) await until(async () => !await exists(jobPath(a, pendingSweep)), 70000, "Other API sweep cleaned an untouched ZIP");
    const emptyDate = { from: "2080-01-01T00:00:00Z" };
    const bySession = await createExport(a, { ...emptyDate, sessionIds: [faultSession] });
    const byLearner = await createExport(a, { ...emptyDate, learnerIds: ["L-" + faultSession] });
    for (const selector of [bySession, byLearner]) {
      assert.equal(selector.eventCount, 0);
      await file(a, selector, 200);
    }
    await prepare(fault);
    let retry;
    const captureConfirm = (request) => {
      if (request.url().endsWith(auth + "confirm")) retry = request.postDataJSON();
    };
    page.on("request", captureConfirm);
    await pool.query(`CREATE FUNCTION item64_7_purge_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic purge failure'; END $$;
      CREATE TRIGGER item64_7_purge_fault BEFORE DELETE ON sessions FOR EACH ROW EXECUTE FUNCTION item64_7_purge_fault()`);
    try {
      const response = page.waitForResponse((value) => value.url().endsWith(auth + "confirm"));
      await final.click();
      assert.equal((await response).status(), 503);
      await expect(modal.getByText(/削除結果を確認できません/)).toBeVisible();
      assert.ok(retry);
      assert.deepEqual(await count(fault.id), { run: 1, deleted: 0, members: 1, receipts: 0 });
      await file(a, faultJob, 200);
    } finally {
      page.off("request", captureConfirm);
      await pool.query("DROP TRIGGER item64_7_purge_fault ON sessions; DROP FUNCTION item64_7_purge_fault()");
    }
    const componentRoot = runs + "/" + fault.id;
    const componentPlan = await json(a, componentRoot + "/research-parts", 200);
    const component = { revision: componentPlan.revision, ordinal: 1, section: "events", offset: 0, limit: 1 };
    await http(a, componentRoot + "/research-components", 403, component, {
      Authorization: "Bearer " + fault.participant.issuedCode,
    });
    const componentFence = await pool.connect();
    let pageInFlight;
    try {
      await componentFence.query("BEGIN; LOCK TABLE research_events IN ACCESS EXCLUSIVE MODE");
      pageInFlight = http(a, componentRoot + "/research-components", 200, component);
      void pageInFlight.catch(() => undefined);
      await until(async () => (await pool.query(`SELECT EXISTS (
        SELECT FROM pg_stat_activity WHERE pid <> pg_backend_pid()
        AND query LIKE 'WITH stages AS (%' AND wait_event_type = 'Lock') AS blocked`)).rows[0].blocked,
        5000, "Component shared lock is held before the snapshot can finish");
      assert.equal((await post("confirm", 409, retry)).error, "run_delete_stale");
    } finally {
      await componentFence.query("ROLLBACK");
      componentFence.release();
    }
    const componentResponse = await pageInFlight;
    const componentBytes = await bytes(componentResponse);
    assert.equal(componentResponse.headers.get("X-Research-Sha256"), hash(componentBytes));
    assert.equal(JSON.parse(componentBytes).sessionId, fault.participant.sessionId);
    const lock = await pool.connect();
    let creating, generationStatus;
    try {
      await lock.query("BEGIN; LOCK TABLE research_events IN ACCESS EXCLUSIVE MODE");
      creating = createExport(a, { runIds: [fault.id], from: "2080-01-01T00:00:00Z" });
      void creating.catch(() => undefined);
      await until(async () => (await pool.query(`SELECT EXISTS (
        SELECT FROM pg_stat_activity WHERE pid <> pg_backend_pid()
        AND query LIKE 'DECLARE export_events%' AND wait_event_type = 'Lock') AS blocked`)).rows[0].blocked,
        5000, "An export holds the shared lock while generating");
      generationStatus = (await post("confirm", 409, retry)).error;
      assert.equal(generationStatus, "run_delete_stale");
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
    const generated = await creating;
    assert.equal(generated.eventCount, 0);
    await file(a, generated, 200);
    assert.deepEqual(await count(fault.id), { run: 1, deleted: 0, members: 1, receipts: 0 });
    assert.equal((await post("confirm", 200, retry)).state, "CONFIRMED");
    await file(a, generated, 404);
    assert.equal((await json(a, componentRoot + "/research-components", 404, component)).error, "not_found");
    await file(a, faultJob, 404);
    await file(a, bySession, 404);
    await file(a, byLearner, 404);
    assert.deepEqual(await count(fault.id), { run: 0, deleted: 1, members: 0, receipts: 1 });
    const orphan = await createExport(a, { runIds: [unrelated.id] });
    await stop(a.child, "SIGKILL");
    const restarted = await startApi(mode + "-restart", uiOrigin, a.root);
    await file(restarted, orphan, 404);
    assert.equal(await exists(jobPath(restarted, orphan)), true);
    const old = new Date(Date.now() - 21 * 60000);
    await utimes(jobPath(restarted, orphan), old, old);
    await createExport(restarted, { runIds: [unrelated.id] });
    assert.equal(await exists(jobPath(restarted, orphan)), false);
    await stop(restarted.child);
    console.log(JSON.stringify({ mode, emptyZipFiles: [...emptyArchive.keys()].sort(), runIdIn: areas,
      eventRowsInEmptyZip: 0, cancel: "preserved", deleted: "new GET denied", duplicate: "409",
      mixedExport: "invalidated by deletion of its only zero-event run",
      interruptedCleanup: mode === "single" ? "warning and retry" : "GET on owning API",
      transfer: "admitted transfer completed", generation: generationStatus, rollback: "preserved",
      componentInFlight: "purge fenced 409, admitted component checksum verified, post-purge 404; learner 403",
      sessionAndLearnerSelectors: "empty GET denied after purge",
      unknownDatabaseState: "503 and healthy export retained",
      periodicCrossProcessCleanup: mode === "dual" ? "physical cleanup without a GET" : null,
      unrelated: "bytes identical and four reports exported", restart: "orphan refused and swept" }));
  } finally {
    await context.close();
    await web.close();
    await Promise.all([...new Set([a.child, b.child])].map((child) => stop(child)));
  }
}
try {
  await mkdir(output, { recursive: true, mode: 0o700 });
  await mkdir(gateDir, { mode: 0o700 });
  await pool.query("UPDATE run_deletion.control SET generation=$1,enabled=true WHERE singleton", [generation]);
  const browser = await chromium.launch({
    executablePath: process.env.ITEM64_BROWSER || undefined,
    channel: process.env.ITEM64_BROWSER ? undefined : process.env.BROWSER_CHANNEL || "chromium",
  });
  try {
    for (const mode of ["single", "dual"]) await testMode(browser, mode);
  } finally { await browser.close(); }
} finally {
  await Promise.all([...processes].map((child) => stop(child)));
  await pool.end();
}
