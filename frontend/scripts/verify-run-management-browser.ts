// TEST ONLY fixtures. Real disposable DB/API, except stated UI failure/gate cases.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import {
  verifyMockTestUrl,
  verificationReportPath,
} from "../../backend/src/scripts/mock-db.js";
await verifyMockTestUrl(process.env.DATABASE_URL!);
const base = process.env.API_BASE_URL!,
  token = process.env.RESEARCHER_API_TOKEN!;
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
async function api(path: string, method = "GET", body?: unknown) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(r.ok, method + " " + path);
  return r.json();
}
const asset = await api("/research/goal-maps/import", "POST", {
  format: "sb-kb-goal-map",
  schemaVersion: 1,
  goalMap: {
    title: "TEST ONLY browser run asset " + randomUUID(),
    concepts: [
      { id: "a", label: "TEST ONLY browser seed", position: { x: 0, y: 0 } },
    ],
    links: [],
  },
});
const assets = await api("/research/materials/assets"),
  part = assets.assets.find(
    (a: { kitId: string }) => a.kitId === asset.kitDefinitionId,
  ).concepts[0].id;
const draft = await api("/research/materials", "POST", {});
const body = {
  title: "TEST ONLY browser run material",
  researcherDescription: "TEST ONLY description",
  videoRef: "/test-only.mp4",
  sbInstructions: "TEST ONLY SB",
  kbInstructions: "TEST ONLY KB",
  integrationInstructions: "TEST ONLY integration",
  kitId: asset.kitDefinitionId,
  seedConceptItemIds: [part],
  integrationSeconds: null,
};
const saved = await api(`/research/materials/${draft.id}`, "PUT", {
  expectedRevision: draft.editRevision,
  body,
});
const material = await api(`/research/materials/${draft.id}/publish`, "POST", {
  expectedRevision: saved.editRevision,
});
const unpublished = await api("/research/materials", "POST", {});
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? "msedge",
  headless: true,
});
const screenshots =
  process.env.RUN_SCREENSHOT_DIR ?? join(tmpdir(), "sbkb-runs-preview");
await mkdir(screenshots, { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  await page.addInitScript(
    (t) => sessionStorage.setItem("stage1-access-token", t),
    token,
  );
  let loseAck = true,
    failList = false,
    storedId = "";
  const keys: string[] = [],
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (
      failList &&
      url.pathname === "/api/research/experiment-runs" &&
      route.request().method() === "GET"
    ) {
      failList = false;
      return route.fulfill({
        status: 503,
        json: {
          error: "run_storage_unavailable",
          message: "一時的に取得できません。",
        },
      });
    }
    const response = await route.fetch({
      url: base + url.pathname + url.search,
    });
    if (
      url.pathname === "/api/research/experiment-runs" &&
      route.request().method() === "POST"
    ) {
      keys.push(route.request().headers()["idempotency-key"]!);
      if (loseAck) {
        loseAck = false;
        assert.equal(response.status(), 201);
        storedId = (await response.json()).id;
        return route.abort("failed");
      }
    }
    return route.fulfill({ response });
  });
  const origin = vite.resolvedUrls!.local[0]!;
  await page.goto(origin + "research/experiment-runs/new");
  await page.locator("#run-name").waitFor();
  assert.equal(await page.getByText(/研究者画面\s*\//).count(), 0);
  assert.equal(await page.locator("#run-name").inputValue(), "");
  assert.equal(await page.locator("#run-planned").inputValue(), "");
  assert.equal(await page.locator("#run-material").inputValue(), "");
  await page
    .locator(`#run-material option[value="${material.id}"]`)
    .waitFor({ state: "attached" });
  assert.equal(
    await page
      .locator(`#run-material option[value="${unpublished.id}"]`)
      .count(),
    0,
  );
  const name = "TEST ONLY browser run " + randomUUID().slice(0, 8);
  await page.locator("#run-name").fill(name);
  await page.locator("#run-material").selectOption(material.id);
  await page.locator("#run-planned").fill("2147483648");
  assert.equal(
    await page
      .getByRole("button", { name: "準備中の実施を作成", exact: true })
      .isDisabled(),
    true,
  );
  await page
    .getByRole("alert")
    .filter({ hasText: "保存形式は32ビット" })
    .waitFor();
  await page.locator("#run-planned").fill("2");
  await page
    .getByRole("complementary", { name: "固定する教材版" })
    .getByText("手動提出", { exact: true })
    .waitFor();
  await page.screenshot({
    path: join(screenshots, "r06-create-desktop.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "準備中の実施を作成", exact: true })
    .click();
  await page
    .getByRole("alert")
    .filter({ hasText: "保存状態を確認できません" })
    .waitFor();
  assert.equal(await page.locator("#run-name").inputValue(), name);
  assert.equal(await page.locator("#run-planned").inputValue(), "2");
  assert.ok(storedId);
  assert.equal(
    (await api("/research/experiment-runs")).runs.filter(
      (r: { name: string }) => r.name === name,
    ).length,
    1,
  );
  await page
    .getByRole("button", { name: "準備中の実施を作成", exact: true })
    .click();
  await page.waitForURL(
    (url) =>
      url.pathname === "/research/experiment-runs" &&
      url.searchParams.get("created") === storedId,
  );
  await page.getByRole("status").filter({ hasText: name }).waitFor();
  assert.equal(await page.getByRole("link", { name: "通常実施", exact: true }).getAttribute("aria-current"), "page");
  assert.equal(new URL(page.url()).searchParams.has("kind"), false);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  const auditPool = new (createRequire(new URL("../../backend/package.json", import.meta.url))("pg").Pool)({
    connectionString: process.env.DATABASE_URL,
  });
  try {
    const sentinel = "TEST-ONLY-RUN-SEARCH-" + randomUUID();
    const { rows: [start] } = await auditPool.query("SELECT clock_timestamp() AS time");
    await page.getByRole("searchbox").fill(sentinel + " 日本語 & #");
    const refreshed = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/research/experiment-runs" && res.ok());
    await page.getByRole("button", { name: "一覧を更新" }).click();
    const response = await refreshed;
    assert.ok(!new URL(response.url()).search.includes(sentinel));
    await page.getByText("条件に一致する実施はありません。検索・絞り込みを解除できます。", { exact: true }).waitFor();
    const { rows: [observed] } = await auditPool.query(
      "SELECT EXISTS(SELECT 1 FROM experiment_run_audit WHERE action='LIST' AND http_status=200 AND server_timestamp >= $2) AS listed, " +
      "EXISTS(SELECT 1 FROM experiment_run_audit a WHERE strpos(to_jsonb(a)::text,$1)>0) AS audit, " +
      "EXISTS(SELECT 1 FROM research_events e WHERE strpos(to_jsonb(e)::text,$1)>0) AS research, " +
      "EXISTS(SELECT 1 FROM map_operation_logs l WHERE strpos(to_jsonb(l)::text,$1)>0) AS legacy",
      [sentinel, start.time],
    );
    assert.deepEqual(observed, { listed: true, audit: false, research: false, legacy: false });
    await page.getByRole("button", { name: "検索・絞り込みを解除" }).click();
    console.log("Run list search privacy: real request and persisted management/research/operation records PASS");
  } finally {
    await auditPool.end();
  }
  let row = page.getByRole("row").filter({ hasText: name });
  await row.waitFor();
  assert.equal(await row.locator("td").nth(2).innerText(), "2");
  assert.equal(await row.locator("td").nth(3).innerText(), "0");
  assert.ok((await row.innerText()).includes("準備中"));
  await row.getByRole("cell").getByText("統合マップ：手動提出", { exact: true }).waitFor();
  assert.equal(
    await page
      .locator(".materials-page")
      .getByRole("button", { name: /開始|終了|コード|参加者登録/ })
      .count(),
    0,
  );
  assert.equal(await page.locator('a[href*="/participants"]').count(), 0);
  await page.screenshot({
    path: join(screenshots, "r07-list-desktop.png"),
    fullPage: true,
  });
  await page.reload();
  row = page.getByRole("row").filter({ hasText: name });
  await row.waitFor();
  failList = true;
  await page.getByRole("button", { name: "一覧を更新", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "前回取得時" }).waitFor();
  assert.equal(await row.count(), 1);
  await page.getByRole("button", { name: "一覧を更新", exact: true }).click();
  await page.waitForFunction(
    () =>
      !document.querySelector('[role="alert"]') &&
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent === "一覧を更新" && !b.disabled,
      ),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  );
  await page.screenshot({
    path: join(screenshots, "r07-mobile.png"),
    fullPage: true,
  });
  await page.goto(origin + "research/experiment-runs/new");
  await page.locator("#run-name").waitFor();
  await page.screenshot({
    path: join(screenshots, "r06-mobile.png"),
    fullPage: true,
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  );

  const other = await browser.newPage({ acceptDownloads: true });
  other.on("pageerror", (e) => errors.push(e.name));
  await other.addInitScript((t) => sessionStorage.setItem("stage1-access-token", t), token);
  await other.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ response: await route.fetch({ url: base + url.pathname + url.search }) });
  });
  const listUrl = origin + "research/experiment-runs";
  for (const runKind of ["normal", "rehearsal"]) {
    const runName = "TEST ONLY browser visibility " + runKind + " " + randomUUID().slice(0, 8);
    await page.goto(origin + "research/experiment-runs/new");
    await page.locator("#run-name").fill(runName);
    await page.locator("#run-material").selectOption(material.id);
    await page.locator("#run-planned").fill("2");
    await page.locator("#run-kind").selectOption(runKind);
    await page.getByRole("button", { name: "準備中の実施を作成", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/research/experiment-runs" &&
      url.searchParams.get("kind") === (runKind === "rehearsal" ? "rehearsal" : null) &&
      url.searchParams.has("created"));
    const createdId = new URL(page.url()).searchParams.get("created");
    assert.ok(createdId);
    const run = await api("/research/experiment-runs/" + createdId);
    assert.equal(run.runKind, runKind);
    assert.equal(run.integrationDeadlineMode, "manual_only");
    assert.equal(run.integrationSeconds, body.integrationSeconds);
    const kindListUrl = listUrl + (runKind === "rehearsal" ? "?kind=rehearsal" : "");
    const kindLabel = runKind === "normal" ? "通常実施" : "リハーサル実施";
    const visibleRow = page.getByRole("row").filter({ hasText: runName });
    await visibleRow.getByText("統合マップ：手動提出", { exact: true }).waitFor();
    const hide = visibleRow.getByRole("button", { name: "非表示にする", exact: true });
    await hide.waitFor();
    if (runKind === "normal") {
      page.once("dialog", (dialog) => dialog.dismiss());
      await hide.click();
      assert.equal((await api("/research/experiment-runs/" + run.id)).hidden, false);
    }
    const message = page.waitForEvent("dialog").then(async (dialog) => {
      const copy = dialog.message();
      await dialog.accept();
      return copy;
    });
    await hide.click();
    const hideMessage = await message;
    assert.match(hideMessage, /他の研究者の同じ実施区分の一覧からも外れます/);
    assert.match(hideMessage, /参加者情報、提出済みマップ、研究データは保持されます/);
    assert.match(hideMessage, /元の区分へ復元できます/);
    await page.getByRole("status").filter({ hasText: "実施を非表示にしました" }).waitFor();
    await visibleRow.waitFor({ state: "hidden" });

    await other.goto(kindListUrl);
    await other.locator(".run-result-count").waitFor();
    const discovered = other.getByRole("row").filter({ hasText: runName });
    assert.equal(await discovered.count(), 0);
    await other.getByRole("link", { name: "非表示の実施", exact: true }).click();
    await discovered.getByText(run.id, { exact: true }).waitFor();
    const detailUrl = listUrl + "/" + run.id;
    await other.goto(detailUrl);
    await other.getByRole("heading", { name: runName, exact: true }).waitFor();
    await other.getByText(/先に元の実施区分へ復元してください/).waitFor();
    assert.ok(await other.getByRole("button", { name: /^実施開始/ }).isDisabled());
    assert.ok(await other.getByRole("button", { name: /参加者セッション・.*コードを追加/ }).isDisabled());
    const rawExport = other.getByRole("button", { name: "実施の研究用JSON", exact: true });
    assert.ok(await rawExport.isEnabled());
    const [file] = await Promise.all([other.waitForEvent("download"), rawExport.click()]);
    assert.equal(file.suggestedFilename(), "research.json");
    const exported = JSON.parse(await readFile(await file.path(), "utf8"));
    assert.equal(exported.run.id, run.id);
    assert.equal(exported.run.runKind, runKind);
    assert.deepEqual(exported.sessions, []);
    if (runKind === "normal") {
      await other.goto(listUrl + "?visibility=hidden");
      await discovered.getByRole("button", { name: "元の実施区分へ復元", exact: true }).click();
    } else {
      const downloaded = other.waitForEvent("download");
      await other.getByRole("button", { name: "操作ログ（閲覧用）", exact: true }).click();
      assert.match((await downloaded).suggestedFilename(), /リハーサル-operation-log\.xlsx$/);
      await other.getByRole("button", { name: "元の実施区分へ復元", exact: true }).click();
    }
    await other.getByRole("status").filter({ hasText: "「" + kindLabel + "」へ実施を復元しました" }).waitFor();
    const restored = await api("/research/experiment-runs/" + run.id);
    assert.equal(restored.id, run.id);
    assert.equal(restored.runKind, runKind);
    assert.equal(restored.materialVersionId, run.materialVersionId);
    assert.equal(restored.state, run.state);
    assert.equal(restored.endedAt, run.endedAt);
    assert.equal(restored.registeredSessions, run.registeredSessions);
    assert.equal(restored.hidden, false);
    await other.goto(kindListUrl);
    await discovered.waitFor();
    await other.goto(detailUrl);
    await other.locator("#participant-label").fill("TEST ONLY restored participant");
    await other.getByRole("button", { name: /参加者セッション・.*コードを追加/ }).click();
    await other.getByRole("cell", { name: "TEST ONLY restored participant" }).waitFor();
  }
  for (const [runKind, width, zoom] of [
    ["normal", 1366, 1], ["rehearsal", 390, 1.5], ["normal", 320, 2], ["rehearsal", 1920, 1],
  ] as const) {
    const label = "TEST ONLY ended " + randomUUID().slice(0, 8);
    const run = await api("/research/experiment-runs", "POST", {
      name: label, catalogVersionId: material.id, plannedParticipants: 1, runKind,
    });
    const path = "/research/experiment-runs/" + run.id;
    await api(path + "/participants", "POST", { participantLabel: "TEST ONLY ended participant" });
    await api(path + "/start", "POST", {});
    await api(path + "/end", "POST", { confirmed: true });
    const revision = (await api(path)).visibilityRevision;
    const active = listUrl + "?state=ended" + (runKind === "rehearsal" ? "&kind=rehearsal" : "");
    await other.setViewportSize({ width: Math.floor(width / zoom), height: Math.floor(920 / zoom) });
    await other.goto(active);
    const row = other.getByRole("row").filter({ hasText: label });
    const hide = row.getByRole("button", { name: "非表示にする", exact: true });
    await hide.waitFor();
    if (width === 1366) {
      await other.screenshot({ path: join(screenshots, "item74-ended-visible.png"), fullPage: true });
      const route = "**" + path + "/visibility";
      await other.route(route, (request) => request.abort("internetdisconnected"), { times: 1 });
      other.once("dialog", (dialog) => dialog.accept());
      await hide.click();
      await other.getByRole("alert").waitFor();
      assert.equal((await api(path)).visibilityRevision, revision);
      await other.getByRole("button", { name: "一覧を更新", exact: true }).click();
    }
    other.once("dialog", (dialog) => dialog.accept());
    await hide.click();
    await row.waitFor({ state: "hidden" });
    await other.getByRole("link", { name: "非表示の実施", exact: true }).click();
    await row.getByText("終了済み", { exact: true }).waitFor();
    await row.getByText(runKind === "normal" ? "通常実施" : "リハーサル実施", { exact: true }).waitFor();
    await row.getByText("TEST ONLY browser run material / バージョン 1", { exact: true }).waitFor();
    const hidden = await api(path);
    assert.ok(hidden.hiddenAt);
    assert.equal(hidden.registeredSessions, 1);
    await other.screenshot({ path: join(screenshots, `item74-hidden-${width}-${zoom}.png`), fullPage: true });
    await row.getByRole("link", { name: "実施詳細", exact: true }).click();
    await other.getByText(/復元しても終了済みの状態と研究データは保持されます/).waitFor();
    const exported = other.getByRole("button", { name: "実施の研究用JSON", exact: true });
    const [download] = await Promise.all([other.waitForEvent("download"), exported.click()]);
    const data = JSON.parse(await readFile(await download.path(), "utf8"));
    assert.equal(data.run.id, run.id);
    assert.equal(data.sessions.length, 1);
    await other.getByRole("button", { name: "元の実施区分へ復元", exact: true }).click();
    await other.getByRole("status").filter({ hasText: /実施を復元しました/ }).waitFor();
    const restored = await api(path);
    assert.deepEqual([restored.hidden, restored.state, restored.endedAt, restored.registeredSessions],
      [false, "ENDED", hidden.endedAt, 1]);
    await other.goto(active);
    await hide.waitFor();
    console.log(`Item 74 browser: ${runKind} ${width}px at ${zoom * 100}% effective viewport, hide, export, restore PASS`);
  }
  await other.close();
  console.log("Run visibility browser: PASS (both run kinds, cancel, shared list, direct details/exports, restore, registration)");

  const empty = await browser.newPage();
  await empty.addInitScript(
    (t) => sessionStorage.setItem("stage1-access-token", t),
    token,
  );
  await empty.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/experiment-runs/material-versions"))
      return route.fulfill({ json: { versions: [] } });
    const response = await route.fetch({
      url: base + url.pathname + url.search,
    });
    return route.fulfill({ response });
  });
  await empty.goto(origin + "research/experiment-runs/new");
  await empty
    .getByRole("status")
    .filter({ hasText: "完成教材版がありません" })
    .waitFor();
  assert.equal(
    await empty
      .getByRole("button", { name: "準備中の実施を作成", exact: true })
      .isDisabled(),
    true,
  );
  const denied = await browser.newPage();
  let reads = 0;
  await denied.addInitScript(() =>
    sessionStorage.setItem(
      "stage1-access-token",
      "TEST_ONLY_learner_gate_00000000000000",
    ),
  );
  await denied.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me")
      return route.fulfill({
        json: {
          role: "learner",
          sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        },
      });
    if (path.includes("/experiment-runs")) reads++;
    return route.fulfill({ status: 403, json: { error: "forbidden" } });
  });
  for (const path of [
    "research/experiment-runs",
    "research/experiment-runs/new",
  ]) {
    await denied.goto(origin + path);
    await denied
      .getByRole("heading", { name: "ページが見つかりません" })
      .waitFor();
    assert.equal(await denied.locator("#run-name").count(), 0);
  }
  assert.equal(reads, 0);
  assert.deepEqual(errors, []);
  await writeFile(
    verificationReportPath("invariants").replace(
      /invariants\.json$/,
      "runs-browser.json",
    ),
    JSON.stringify(
      {
        syntheticOnly: true,
        realApi: true,
        checks: [
          "R06 no defaults/published-only/time pin/planned integer validation",
          "lost committed ACK retries same key, no duplicate and input retained",
          "R07 create/reload/counts/state/JST, no R08/start/register controls",
          "refresh failure keeps prior rows; desktop/mobile geometry",
          "normal/rehearsal visibility and restore across two real API browser contexts",
          "mock empty-selection and learner UI gates; backend real authorization checked separately",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "Run management browser: PASS (real API creation/lost ACK/retry/list; R06/R07 desktop/mobile, count/state/time and role gates)",
  );
} finally {
  await browser.close();
  await vite.close();
}
