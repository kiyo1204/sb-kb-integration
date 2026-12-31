import { URL, URLSearchParams } from "node:url";
import { TextDecoder } from "node:util";
// Uses the guarded artificial cluster from verify-run-deletion-passkeys.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "../../../frontend/node_modules/playwright/index.mjs";
import { expect } from "../../../frontend/node_modules/playwright/test.mjs";
import { build, preview } from "../../../frontend/node_modules/vite/dist/node/index.js";
import { verifyEnrollmentUi } from "./run-deletion-enrollment-ui-checks.mjs";
import { snapshotRunDeletionData } from "./run-deletion-fixtures.ts";
import { assertWorkbookApiConsistency, unzip } from "./research-workbook-api-checks.ts";

const runPath = "/research/experiment-runs";
const api = "/api" + runPath;
const authPath = "/api/research/run-deletion-auth/";
const widths = [320, 390, 768, 1024, 1366, 1440, 1920];
const factors = [1, 1.25, 1.5, 2];
const sameName = "人工検証用・同名の実施";
const phase = /本人確認が完了しました/;
const unknown = /削除結果を確認できません/;
const mismatch = /現在の操作IDと一致しない受付/;
const reserveRoute = "**" + authPath + "reserve";
const confirmRoute = "**" + authPath + "confirm";
const lookupRoute = "**" + authPath + "lookup";

export async function verifyRunDeletionUi({ pool, output, researcher, before, origin, start, stop, http, admin, invite }) {
  const dir = join(output, "run-deletion-ui");
  const extension = join(dir, "zoom-extension");
  await mkdir(dir);
  await mkdir(extension);
  await writeFile(join(extension, "manifest.json"), JSON.stringify({
    manifest_version: 3,
    name: "Artificial run-deletion screen zoom",
    version: "1",
    permissions: ["tabs"],
    background: { service_worker: "zoom.js" },
  }));
  await writeFile(join(extension, "zoom.js"), "chrome.runtime.onInstalled.addListener(() => {});");

  function create(name, runKind = "normal") {
    return http(api, { name, runKind, catalogVersionId: before.material, plannedParticipants: 3 }, 201);
  }
  // Use the real creation route. Keep the fixed material and every unrelated run.
  const normalRun = await create(sameName);
  const peerRun = await create(sameName);
  const rehearsalRun = await create("人工検証用リハーサル", "rehearsal");
  const raceRun = await create("人工検証用登録競合");
  const auditRun = await create("人工検証用監査障害");
  const visibilityRun = await create("人工検証用非表示・復元");
  const departureRun = await create("人工検証用画面離脱");
  const lostRun = await create("人工検証用確定応答喪失");
  const withheldRun = await create("人工検証用未達");
  const withdrawnRun = await create("人工検証用登録取消済み");
  const registered = await http(api + "/" + withdrawnRun.id + "/participants", { participantLabel: "TEST ONLY" }, 201);
  await http(api + "/" + withdrawnRun.id + "/participants/" + registered.sessionId + "/withdraw", {
    confirmed: true, expectedCredentialGeneration: registered.credentialGeneration,
  }, 200);
  const frontend = resolve("../frontend");
  const dist = join(dir, "app");
  // A parallel local build can empty the shared dist while the browser is navigating.
  const previousNodeEnv = globalThis.process.env.NODE_ENV;
  try {
    globalThis.process.env.NODE_ENV = "production";
    await build({ root: frontend, build: { outDir: dist, emptyOutDir: false } });
  } finally {
    globalThis.process.env.NODE_ENV = previousNodeEnv;
  }
  const site = await preview({
    configFile: false,
    root: frontend,
    build: { outDir: dist },
    preview: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: origin } } },
  });
  const uiOrigin = "http://localhost:" + site.httpServer.address().port;
  let context;
  let handoffBrowser;
  const checks = [];
  const report = (check) => { checks.push(check); globalThis.console.log(check + ": PASS"); };
  const shots = [];

  async function restart(enabled) {
    await stop();
    await start(enabled, uiOrigin);
  }
  async function login(page) {
    await page.goto(uiOrigin + "/api/health");
    await page.evaluate((token) => globalThis.sessionStorage.setItem("stage1-access-token", token), researcher);
  }
  async function issuerFor(page, scopes) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    } });
    const issuer = randomUUID();
    await admin("SELECT run_deletion_auth.provision($1,$2)", [issuer, scopes]);
    const code = await invite(issuer, "PRIMARY");
    const tabProof = randomBytes(32).toString("hex");
    const challenge = await http(authPath + "challenge", {
      scope: "ENROLL", issuerId: issuer, enrollmentCode: code, tabProof,
    }, 200, { requestOrigin: uiOrigin });
    const registration = await page.evaluate(async (options) => {
      const api = globalThis.PublicKeyCredential;
      const credential = await globalThis.navigator.credentials.create({
        publicKey: api.parseCreationOptionsFromJSON(options),
      });
      return credential.toJSON();
    }, challenge.options);
    assert.deepEqual(await http(authPath + "verify", {
      challengeId: challenge.challengeId, tabProof, response: registration,
    }, 200, { requestOrigin: uiOrigin }), { registered: true });
    return { issuer, cdp, authenticatorId };
  }

  const detailHref = (run) => uiOrigin + runPath + "/" + run.id
    + "?state=preparing&page=2&from=list#q=" + encodeURIComponent(run.name);
  const deletionEntry = (page) => page.getByRole("button", { name: "完全削除の確認", exact: true });
  const finalButton = (page) => page.getByRole("button", { name: "完全に削除する", exact: true });
  const lookupEntry = (page) => page.getByRole("button", { name: "削除結果・発行履歴の照会", exact: true });
  const modal = (page) => page.getByRole("dialog");
  const issuerField = (page) => modal(page).getByRole("textbox", { name: /^発行者ID/ });
  async function detail(page, run) {
    // More than one authorized tab is open during recovery. Activate the tab being operated.
    await page.bringToFront();
    const href = detailHref(run);
    const [documentResponse, participants, availability] = await Promise.all([
      page.url() === href ? page.reload() : page.goto(href),
      page.waitForResponse((response) =>
        new URL(response.url()).pathname === api + "/" + run.id + "/participants"),
      page.waitForResponse((response) => new URL(response.url()).pathname === authPath + "availability"),
    ]);
    assert.equal(documentResponse?.status(), 200, "Run detail document");
    assert.equal(participants.status(), 200, "Run detail data");
    assert.equal((await participants.json()).run.id, run.id);
    await expect(page).toHaveURL(href);
    await expect(modal(page)).toHaveCount(0);
    assert.equal(availability.status(), 200, "Browser availability");
    assert.equal(typeof (await availability.json()).deletion, "boolean");
    await expect(lookupEntry(page)).toBeVisible();
  }
  async function enterDeletion(page, run, issuer) {
    await detail(page, run);
    await deletionEntry(page).click();
    await expect(modal(page).getByText(run.id, { exact: true })).toBeVisible();
    await modal(page).getByLabel("削除理由").selectOption("created_by_mistake");
    await modal(page).getByLabel("実施名を再入力").fill(run.name);
    await issuerField(page).fill(issuer);
    await expect(finalButton(page)).toBeDisabled();
  }
  async function prepare(page, run, issuer) {
    await enterDeletion(page, run, issuer);
    await modal(page).getByRole("button", { name: "パスキーで本人確認", exact: true }).click();
    await expect(modal(page).getByText(phase)).toBeVisible();
    await expect(finalButton(page)).toBeEnabled();
  }
  async function recovery(page, run, issuer) {
    await detail(page, run);
    await lookupEntry(page).click();
    await issuerField(page).fill(issuer);
  }
  async function capture(page, name) {
    await page.screenshot({ path: join(dir, name + ".png") });
    shots.push(name);
  }
  async function status(id) {
    return (await pool.query(`
      SELECT EXISTS(SELECT 1 FROM experiment_runs WHERE id=$1) AS present,
      EXISTS(SELECT 1 FROM experiment_run_catalog WHERE run_id=$1) AS catalog,
      EXISTS(SELECT 1 FROM run_deletion.receipts WHERE run_id=$1) AS receipt,
      (SELECT state FROM run_deletion.attempts WHERE run_id=$1 ORDER BY received_at DESC LIMIT 1) AS attempt
    `, [id])).rows[0];
  }
  async function exportsFor(run) {
    const answers = [];
    let data;
    for (const extension of ["research.json", "research.csv", "research.xlsx", "operation-log.xlsx"]) {
      const response = await globalThis.fetch(origin + api + "/" + run.id + "/" + extension, {
        headers: { Authorization: "Bearer " + researcher },
      });
      assert.equal(response.status, 200, extension);
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.ok(bytes.length > 32, extension);
      if (extension.endsWith(".xlsx")) assert.deepEqual([...bytes.slice(0, 2)], [80, 75]);
      if (extension === "research.json") {
        data = JSON.parse(new TextDecoder().decode(bytes));
        assert.equal(data.run.id, run.id);
        answers.push(data.sessions.map((saved) => ({ ...saved, exportedAt: undefined })));
      } else if (extension === "research.csv") {
        assert.match(new TextDecoder().decode(bytes), /^outputContract,protocolKey,runId,/);
      } else if (extension === "research.xlsx") {
        await assertWorkbookApiConsistency(Buffer.from(bytes), run.id, data.sessions);
      } else {
        const sheets = await unzip(Buffer.from(bytes));
        answers.push([...sheets].filter(([path]) => path.startsWith("xl/worksheets/")));
      }
    }
    return answers;
  }

  try {
    await restart(false);
    context = await chromium.launchPersistentContext("", {
      channel: "chromium", headless: true, deviceScaleFactor: 1,
      viewport: { width: 1366, height: 900 },
      args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    await restart(true);
    if (globalThis.process.env.RUN_DELETION_ENROLLMENT_EVIDENCE === "1") {
      await mkdir(join(dir, "enrollment"));
    }
    await verifyEnrollmentUi({
      context, uiOrigin, pool, admin, invite, login, before, report,
      evidence: globalThis.process.env.RUN_DELETION_ENROLLMENT_EVIDENCE === "1"
        ? join(dir, "enrollment") : undefined,
    });
    await restart(false);
    let page = context.pages()[0] ?? await context.newPage();
    await login(page);
    const availability = page.waitForResponse((response) => response.url().endsWith(authPath + "availability"));
    await page.goto(detailHref(normalRun));
    assert.equal((await availability).status(), 404);
    await expect(deletionEntry(page)).toHaveCount(0);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    async function setZoom(factor) {
      await page.bringToFront();
      await worker.evaluate(async (value) => {
        const [tab] = await globalThis.chrome.tabs.query({ active: true, currentWindow: true });
        await globalThis.chrome.tabs.setZoom(tab.id, value);
      }, factor);
      await page.waitForFunction((value) => Math.abs(globalThis.devicePixelRatio - value) < 0.02, factor);
    }
    const defaultOffRecovery = await page.goto(uiOrigin + runPath + "/deletion-results");
    assert.equal(defaultOffRecovery?.status(), 200);
    await expect(page.getByRole("heading", { name: "実施の削除結果・発行履歴の照会" })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 850 });
    await setZoom(2);
    assert.equal(await page.evaluate(() =>
      globalThis.document.documentElement.scrollWidth - globalThis.document.documentElement.clientWidth), 0);
    await expect(deletionEntry(page)).toHaveCount(0);
    await expect(lookupEntry(page)).toHaveCount(0);
    await setZoom(1);
    await page.setViewportSize({ width: 1366, height: 900 });
    report("Default-off detailed screen and narrow recovery route");

    await restart(true);
    assert.deepEqual(await http(authPath + "availability", {}, 200, { requestOrigin: uiOrigin }), { deletion: false });
    await detail(page, normalRun);
    await expect(deletionEntry(page)).toHaveCount(0);
    await expect(page.getByText("完全削除は現在停止しています。")).toBeVisible();
    await pool.query("UPDATE run_deletion.control SET enabled=true");



    await detail(page, normalRun);
    await expect(deletionEntry(page)).toBeVisible();
    const owner = await issuerFor(page, ["DELETE"]);
    await capture(page, "detail-1366");
    await deletionEntry(page).click();
    for (const factor of factors) {
      await setZoom(factor);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 850 });
        const size = await modal(page).evaluate((dialog) => ({
          horizontal: dialog.scrollWidth - dialog.clientWidth,
          box: dialog.getBoundingClientRect().width,
          viewport: globalThis.innerWidth,
        }));
        assert.ok(size.horizontal <= 1, "Dialog content overflows at " + width + " / " + factor);
        assert.ok(size.box <= size.viewport, "Dialog leaves the viewport");
        await capture(page, "dialog-" + width + "-" + Math.round(factor * 100));
      }
    }
    await setZoom(1);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.keyboard.press("Escape");
    await expect(deletionEntry(page)).toBeFocused();
    report("Seven viewport widths x four Chromium zoom levels, focus restoration");

    const protectedExports = await exportsFor(before.active);
    await prepare(page, normalRun, owner.issuer);
    for (const label of ["実施名", "実施ID", "実施区分", "固定教材版", "作成日時（日本時間）", "実施状態", "登録人数"]) {
      await expect(modal(page).getByText(label, { exact: true })).toBeVisible();
    }
    for (const value of [normalRun.name, "通常実施", "準備中", "0人"]) {
      await expect(modal(page).getByText(value, { exact: true })).toBeVisible();
    }
    await expect(modal(page).getByText(/完全削除は取り消せません/)).toBeVisible();
    await expect(modal(page).getByText(/他の実施や研究データは保持されます/)).toBeVisible();
    await expect(modal(page).getByRole("combobox", { name: "削除理由" })).toHaveValue("created_by_mistake");
    // Detail navigation has its own access audit. Take the snapshot after it.
    const unchanged = await snapshotRunDeletionData(pool, normalRun.id);
    assert.equal((await status(normalRun.id)).attempt, null, "Biometric authentication is not reservation or deletion");
    await expect(modal(page).getByText(normalRun.id, { exact: true })).toBeVisible();
    let reserves = 0;
    page.on("request", (request) => { if (request.url().endsWith(authPath + "reserve")) reserves++; });
    await finalButton(page).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(modal(page).getByText(/完全削除が成立しました/)).toBeVisible();
    assert.equal(reserves, 1);
    assert.deepEqual(await status(normalRun.id), { present: false, catalog: false, receipt: true, attempt: "CONFIRMED" });
    assert.equal((await status(peerRun.id)).present, true);
    assert.deepEqual(await snapshotRunDeletionData(pool, normalRun.id), unchanged);
    assert.deepEqual(await exportsFor(before.active), protectedExports);
    await capture(page, "confirmation-success");
    const listHref = new URL(await modal(page).getByRole("link", { name: "実施一覧へ戻る" }).getAttribute("href"), uiOrigin);
    assert.equal(listHref.searchParams.get("state"), "preparing");
    assert.equal(listHref.searchParams.get("page"), "2");
    assert.equal(new URLSearchParams(listHref.hash.slice(1)).get("q"), sameName);
    const [listData] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === api),
      modal(page).getByRole("link", { name: "実施一覧へ戻る" }).click(),
    ]);
    assert.equal(listData.status(), 200, "Refetch the run list after deletion");
    await expect(page.getByRole("searchbox", { name: "実施名・教材名・実施IDを検索" })).toHaveValue(sameName);
    await expect(page.locator("#run-state-filter")).toHaveValue("preparing");
    await expect(page.locator(".run-result-count")).toHaveText("1件");
    await expect(page.locator('[data-run-id="' + peerRun.id + '"]')).toBeVisible();
    await expect(page.locator('[data-run-id="' + normalRun.id + '"]')).toHaveCount(0);
    listHref.searchParams.delete("page");
    await expect(page).toHaveURL((url) =>
      url.pathname === listHref.pathname && url.search === listHref.search &&
      new URLSearchParams(url.hash.slice(1)).get("q") === sameName);
    report("Normal deletion, same-name isolation, double action, list return and four research exports");

    await detail(page, withdrawnRun);
    await expect(deletionEntry(page)).toHaveCount(0);
    assert.equal((await status(withdrawnRun.id)).present, true);

    await prepare(page, raceRun, owner.issuer);
    await http(api + "/" + raceRun.id + "/participants", { participantLabel: "TEST ONLY race" }, 201);
    await finalButton(page).click();
    await expect(modal(page).getByRole("alert")).toHaveText(/登録・取消履歴/);
    assert.equal((await status(raceRun.id)).attempt, null);
    report("Registration racing deletion, and previously withdrawn participation protection");

    const visibilityUrl = uiOrigin + runPath + "#q=" + encodeURIComponent(visibilityRun.id);
    const [visibilityDocument, visibilityData] = await Promise.all([
      page.goto(visibilityUrl),
      page.waitForResponse((response) => new URL(response.url()).pathname === api),
    ]);
    assert.equal(visibilityDocument?.status(), 200, "Run list document");
    assert.equal(visibilityData.status(), 200, "Run list data");
    await expect(page).toHaveURL(visibilityUrl);
    const hide = page.locator('[data-run-id="' + visibilityRun.id + '"]')
      .getByRole("button", { name: "非表示にする", exact: true });
    const warning = page.waitForEvent("dialog").then(async (dialog) => {
      const message = dialog.message();
      await dialog.accept();
      return message;
    });
    await hide.click();
    const message = await warning;
    assert.match(message, /参加者情報、提出済みマップ、研究データは保持されます/);
    assert.match(message, /「非表示の実施」から元の区分へ復元できます/);
    await expect(page.getByText("実施を非表示にしました。", { exact: true })).toBeVisible();
    await detail(page, visibilityRun);
    await expect(deletionEntry(page)).toHaveCount(0);
    await page.getByRole("button", { name: "元の実施区分へ復元" }).click();
    await expect(page.getByText("「通常実施」へ実施を復元しました。")).toBeVisible();
    await expect(deletionEntry(page)).toHaveCount(0);
    assert.equal((await status(visibilityRun.id)).present, true);
    report("Visibility warning and restored runs remain ineligible");

    // Emulate a browser cancel event; all other ceremonies use Chromium and the real API.
    const cancelPage = await context.newPage();
    await login(cancelPage);
    await enterDeletion(cancelPage, rehearsalRun, owner.issuer);
    await cancelPage.evaluate(() => {
      globalThis.navigator.credentials.get = async () => { throw new globalThis.DOMException("Canceled", "NotAllowedError"); };
    });
    await modal(cancelPage).getByRole("button", { name: "パスキーで本人確認", exact: true }).click();
    await expect(modal(cancelPage).getByRole("alert")).toHaveText(/本人確認を完了できませんでした/);
    assert.equal((await status(rehearsalRun.id)).attempt, null);
    await cancelPage.close();
    await prepare(page, rehearsalRun, owner.issuer);
    await modal(page).getByRole("button", { name: "このタブの資格を失効" }).click();
    await expect(modal(page).getByLabel("資格失効の結果")).toHaveText(/失効をサーバーで確認/);
    await expect(finalButton(page)).toBeDisabled();
    assert.equal((await status(rehearsalRun.id)).present, true);
    await prepare(page, rehearsalRun, owner.issuer);
    await finalButton(page).click();
    await expect(modal(page).getByText(/完全削除が成立しました/)).toBeVisible();
    report("Authentication cancel signal, revocation and rehearsal deletion");

    await prepare(page, auditRun, owner.issuer);
    await pool.query(`
      CREATE FUNCTION public.mock_run_deletion_ui_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'TEST ONLY audit failure'; END $$;
      CREATE TRIGGER mock_run_deletion_ui_audit_fault BEFORE INSERT ON experiment_run_audit
      FOR EACH ROW WHEN (NEW.action = 'DELETE') EXECUTE FUNCTION public.mock_run_deletion_ui_audit_fault();
    `);
    try {
      await finalButton(page).click();
      await expect(modal(page).getByText(unknown)).toBeVisible();
      assert.deepEqual(await status(auditRun.id), { present: true, catalog: true, receipt: false, attempt: "PENDING" });
    } finally {
      await pool.query("DROP TRIGGER mock_run_deletion_ui_audit_fault ON experiment_run_audit; DROP FUNCTION public.mock_run_deletion_ui_audit_fault()");
    }
    report("Audit failure leaves the run and its catalog entries intact");

    await prepare(page, lostRun, owner.issuer);
    await page.route(confirmRoute, async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort("internetdisconnected");
    });
    await finalButton(page).click();
    await expect(modal(page).getByText(unknown)).toBeVisible();
    await capture(page, "confirmation-response-lost");
    await page.unroute(confirmRoute);
    assert.equal((await status(lostRun.id)).attempt, "CONFIRMED");
    const missingDetail = page.waitForResponse((response) =>
      new URL(response.url()).pathname === api + "/" + lostRun.id + "/participants");
    await page.reload();
    assert.equal((await missingDetail).status(), 404);
    await expect(page.getByText(/参加者一覧を取得できませんでした/)).toBeVisible();
    await expect(lookupEntry(page)).toBeVisible();
    await expect(deletionEntry(page)).toHaveCount(0);

    await page.close();
    page = await context.newPage();
    await login(page);
    const nextOwner = await issuerFor(page, ["DELETE"]);

    handoffBrowser = await chromium.launch({ channel: "chromium", headless: true });
    const handoff = await handoffBrowser.newPage();
    await login(handoff);
    const successor = await issuerFor(handoff, ["LOOKUP", "HISTORY"]);
    await handoff.goto(uiOrigin + runPath + "#q=" + encodeURIComponent(lostRun.id));
    await expect(handoff.locator(".run-result-count")).toHaveText("0件");
    await handoff.getByRole("link", { name: "削除結果・発行履歴の照会", exact: true }).click();
    await expect(handoff.getByRole("heading", { name: "実施の削除結果・発行履歴の照会" })).toBeVisible();
    await expect(deletionEntry(handoff)).toHaveCount(0);
    await lookupEntry(handoff).click();
    await issuerField(handoff).fill(successor.issuer);
    await modal(handoff).getByRole("button", { name: "パスキーで発行履歴を照会", exact: true }).click();
    await modal(handoff).getByRole("link", { name: "実施 " + lostRun.id, exact: true }).click();
    await expect(handoff.getByLabel("照会する実施ID")).toHaveValue(lostRun.id);
    await expect(deletionEntry(handoff)).toHaveCount(0);
    await lookupEntry(handoff).click();
    await issuerField(handoff).fill(successor.issuer);
    await modal(handoff).getByRole("button", { name: "パスキーで受付を照会", exact: true }).click();
    await expect(modal(handoff).getByText(/完全削除が成立しました/)).toBeVisible();
    await capture(handoff, "independent-receipt");
    const deputy = await context.newPage();
    await login(deputy);
    const reader = await issuerFor(deputy, ["LOOKUP", "TERMINATE", "HISTORY"]);
    report("Lost response, reload, another tab and independent operator history/lookup");

    // The other fault occurs before the final request reaches the API.
    await prepare(page, withheldRun, nextOwner.issuer);
    await page.route(confirmRoute, (route) => route.abort("internetdisconnected"));
    await finalButton(page).click();
    await expect(modal(page).getByText(unknown)).toBeVisible();
    await page.unroute(confirmRoute);
    await detail(page, withheldRun);
    await expect(deletionEntry(page)).toHaveCount(0);
    await recovery(deputy, withheldRun, reader.issuer);
    const lookup = modal(deputy).getByRole("button", { name: "パスキーで受付を照会", exact: true });
    await deputy.route(lookupRoute, (route) =>
      route.fulfill({ status: 503, json: { error: "run_delete_unavailable" } }));
    await lookup.click();
    await expect(modal(deputy).getByRole("alert")).toHaveText(unknown);
    await expect(modal(deputy).getByText(/完全削除が成立しました/)).toHaveCount(0);
    await expect(deletionEntry(page)).toHaveCount(0);
    assert.equal((await status(withheldRun.id)).attempt, "PENDING");
    await deputy.unroute(lookupRoute);
    await lookup.click();
    await expect(modal(deputy).getByText(/受付は保留中/)).toBeVisible();
    await modal(deputy).getByRole("button", { name: "保留終端の本人確認", exact: true }).click();
    await modal(deputy).getByRole("button", { name: "この受付の保留を終端する", exact: true }).click();
    await expect(modal(deputy).getByText(/この受付は終端済み/)).toBeVisible();
    assert.deepEqual(await status(withheldRun.id), { present: true, catalog: true, receipt: false, attempt: "TERMINATED" });
    await capture(deputy, "terminated-receipt");
    report("Disconnected request, unavailable lookup, persistent hold and independent termination");

    // A terminated receipt belongs to the previous operation, even for the same run.
    const oldOperation = (await pool.query(
      "SELECT operation_id FROM run_deletion.attempts WHERE run_id=$1",
      [withheldRun.id],
    )).rows[0].operation_id;
    await prepare(page, withheldRun, nextOwner.issuer);
    let currentOperation;
    await page.route(reserveRoute, (route) => {
      currentOperation = route.request().postDataJSON().operationId;
      return route.abort("internetdisconnected");
    });
    await finalButton(page).click();
    await expect(modal(page).getByText(unknown)).toBeVisible();
    await page.unroute(reserveRoute);
    assert.ok(currentOperation);
    assert.notEqual(currentOperation, oldOperation);
    await page.reload();
    await expect(deletionEntry(page)).toHaveCount(0);
    await recovery(deputy, withheldRun, reader.issuer);
    const returned = deputy.waitForResponse((response) => response.url().endsWith(authPath + "lookup"));
    await lookup.click();
    const earlierReceipt = await (await returned).json();
    assert.equal(earlierReceipt.state, "TERMINATED");
    assert.equal(earlierReceipt.operationId, oldOperation);
    await expect(modal(deputy).getByRole("alert")).toHaveText(mismatch);
    await expect(modal(deputy).getByText(/この受付は終端済み|完全削除が成立しました/)).toHaveCount(0);
    await expect(modal(deputy).getByRole("button", { name: "保留終端の本人確認" })).toHaveCount(0);
    assert.equal(await deputy.evaluate((id) => globalThis.localStorage.getItem("run-deletion-pending:" + id), withheldRun.id), currentOperation);
    await expect(deletionEntry(page)).toHaveCount(0);
    await capture(deputy, "unmatched-receipt");
    report("Old terminated receipt cannot resolve the undelivered new reservation, across tabs");

    // A changed snapshot must never enable the final confirmation, even after authentication.
    await enterDeletion(page, peerRun, nextOwner.issuer);
    const previewRoute = "**" + authPath + "preview";
    await page.route(previewRoute, async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      const preview = await response.json();
      preview.target.materialVersion += 1;
      await route.fulfill({ response, json: preview });
    });
    await modal(page).getByRole("button", { name: "パスキーで本人確認", exact: true }).click();
    await expect(modal(page).getByRole("alert")).toHaveText(/実施の情報が更新されました/);
    await expect(finalButton(page)).toBeDisabled();
    await page.unroute(previewRoute);
    await modal(page).getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(deletionEntry(page)).toBeFocused();

    await prepare(page, peerRun, nextOwner.issuer);
    await modal(page).getByLabel("実施名を再入力").fill("異なる実施名");
    await expect(finalButton(page)).toBeDisabled();
    await modal(page).getByLabel("実施名を再入力").fill(peerRun.name);
    await expect(finalButton(page)).toBeDisabled();
    await prepare(page, peerRun, nextOwner.issuer);
    await modal(page).getByLabel("削除理由").selectOption("no_longer_needed");
    await expect(finalButton(page)).toBeDisabled();
    assert.equal((await status(peerRun.id)).attempt, null);
    report("Changing the displayed snapshot, re-entered name or reason requires a fresh authorization");

    // A failed storage write must stop before making a reservation.
    await prepare(page, peerRun, nextOwner.issuer);
    let unexpectedReserve = false;
    await page.route(reserveRoute, (route) => { unexpectedReserve = true; return route.abort(); });
    await page.evaluate(() => {
      globalThis.Storage.prototype.setItem = () => { throw new globalThis.DOMException("Storage disabled", "QuotaExceededError"); };
    });
    await finalButton(page).click();
    await expect(modal(page).getByRole("alert")).toHaveText(/受付確認用の情報を保持できない/);
    assert.equal(unexpectedReserve, false);
    await page.unroute(reserveRoute);
    await detail(page, peerRun);
    await page.evaluate((id) => globalThis.localStorage.setItem("run-deletion-pending:" + id, "invalid"), peerRun.id);
    await detail(page, peerRun);
    await expect(deletionEntry(page)).toHaveCount(0);
    await expect(page.getByText(/ブラウザーで受付を保持できない/)).toBeVisible();
    assert.equal((await status(peerRun.id)).attempt, null);
    report("Unavailable and malformed local hold data fail closed");

    await prepare(page, departureRun, nextOwner.issuer);
    let markReserved, failReservation;
    const committedReservation = new Promise((resolve, reject) => {
      markReserved = resolve;
      failReservation = reject;
    });
    let releaseReservation;
    const leave = new Promise((resolve) => { releaseReservation = resolve; });
    let confirmationSent = false;
    page.on("request", (request) => {
      if (request.url().endsWith(authPath + "confirm")) confirmationSent = true;
    });
    await page.route(reserveRoute, async (route) => {
      const response = await route.fetch().catch((error) => {
        failReservation(error);
        return null;
      });
      if (!response) return;
      markReserved(response.status());
      await leave;
      await route.fulfill({ response }).catch(() => undefined);
    });
    const departureRequest = page.waitForRequest((request) => request.url().endsWith(authPath + "reserve"));
    await finalButton(page).click();
    try {
      await departureRequest;
      assert.equal(await committedReservation, 200);
      await page.goto(uiOrigin + runPath);
    } finally {
      releaseReservation();
    }
    await page.unroute(reserveRoute);
    await detail(page, departureRun);
    await expect(deletionEntry(page)).toHaveCount(0);
    assert.equal(confirmationSent, false);
    assert.deepEqual(await status(departureRun.id), {
      present: true, catalog: true, receipt: false, attempt: "PENDING",
    });
    report("Navigation after reservation leaves a pending receipt and sends no automatic confirmation");

    await writeFile(join(dir, "comparison.html"), `<!doctype html><html lang="ja"><meta charset="utf-8">
<title>完全削除画面のローカル検証</title><style>body{font:16px system-ui;margin:1rem}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,27rem),1fr));gap:1rem}figure{margin:0}img{display:block;width:100%;height:auto;border:1px solid #767676}</style>
<h1>完全削除画面の実画面比較</h1><p>人工DBで取得した画面です。dialogの画像名は画面幅とChromium標準拡大率を示します。</p>
<main>${shots.map((name) => `<figure><figcaption>${name}</figcaption><a href="${name}.png"><img src="${name}.png" alt="${name} の実画面" loading="lazy"></a></figure>`).join("")}</main></html>`);
    await writeFile(join(dir, "results.json"), JSON.stringify({
      status: "PASS", checks, widths, chromiumZoom: factors, screenshots: shots.length,
    }, null, 2));
  } finally {
    await handoffBrowser?.close();
    await context?.close();
    await new Promise((done, fail) => site.httpServer.close((error) => error ? fail(error) : done()));
  }
}
