// Synthetic API only. Fixture data are generated locally; no database or real credentials.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";
import { installRunListFixture, listFixture } from "./experiment-run-list-fixture.js";

const output = process.env.RUN_LIST_SCREENSHOT_DIR;
assert.ok(output, "RUN_LIST_SCREENSHOT_DIR must name a new dedicated output directory");
await mkdir(output);

const vite = await createServer({ cacheDir: join(output, "vite-cache"), server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const origin = new URL(vite.resolvedUrls!.local[0]!).origin;
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? "msedge",
  headless: true,
});
const root = origin + "/research/experiment-runs";
const results: string[] = [];
const errors: string[] = [];
const search = (page: Page) => page.getByRole("searchbox", { name: "実施名・教材名・実施IDを検索" });
const state = (page: Page) => page.getByLabel("実施状態", { exact: true });
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "実施一覧の表示" }).getByRole("link", { name, exact: true });
const rows = (page: Page) => page.locator(".runs-table tbody tr");
const row = (page: Page, id: string) => page.locator(".runs-table [data-run-id='" + id + "']");
const count = (page: Page, value: number) => page.getByRole("status").filter({ hasText: new RegExp("^" + value + "件$") }).waitFor();
const shot = (page: Page, name: string) => page.screenshot({ path: join(output, name + ".png") });
const exactHref = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash;

async function open(width: number, height: number) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.name));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && url.searchParams.has("q")) errors.push("search sent to API");
  });
  const fixture = listFixture();
  await installRunListFixture(page, origin, fixture);
  await page.goto(root);
  await row(page, fixture.normal[0]!.id).waitFor();
  return { context, page, fixture };
}

try {
  for (const [width, height] of [[1366, 768], [1440, 900], [768, 900], [390, 844], [320, 844]]) {
    const { context, page, fixture } = await open(width!, height!);
    try {
      assert.equal(await tab(page, "通常実施").getAttribute("aria-current"), "page");
      await count(page, 24);
      await row(page, fixture.normal[0]!.id).getByText("統合マップ：601秒（期限付き）", { exact: true }).waitFor();
      await row(page, fixture.normal[1]!.id).getByText("統合マップ：手動提出", { exact: true }).waitFor();
      assert.equal(await rows(page).count(), 20);
      assert.equal(await row(page, fixture.rehearsal[0]!.id).count(), 0);
      await page.evaluate(() => document.fonts.ready);
      assert.deepEqual(await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".run-list-scroll")!;
        const controls = document.querySelector<HTMLElement>(".run-list-controls")!;
        return {
          page: document.documentElement.scrollWidth <= innerWidth + 1,
          list: scroller.scrollWidth <= scroller.clientWidth + 1,
          controls: controls.scrollWidth <= controls.clientWidth + 1,
          actions: [...document.querySelectorAll<HTMLElement>(".run-action-buttons :is(a,button)")].every(
            (button) => button.scrollWidth <= button.clientWidth + 1,
          ),
        };
      }), { page: true, list: true, controls: true, actions: true });
      await shot(page, "after-normal-" + width);
      await tab(page, "通常実施").focus();
      await page.keyboard.press("Tab");
      assert.equal(await tab(page, "リハーサル実施").evaluate((element) =>
        element === document.activeElement && getComputedStyle(element).outlineStyle !== "none"), true);
      await page.keyboard.press("Enter");
      await count(page, 27);
      assert.equal(await state(page).inputValue(), "all");
      await row(page, fixture.rehearsal[4]!.id).waitFor();
      await state(page).selectOption("active");
      await count(page, 4);
      await page.getByText(/終了済みの実施は、実施状態を/).waitFor();
      await row(page, fixture.rehearsal[0]!.id).getByText("統合マップ：手動提出", { exact: true }).waitFor();
      assert.equal(await state(page).inputValue(), "active");
      assert.equal(await tab(page, "リハーサル実施").getAttribute("aria-current"), "page");
      assert.equal(await row(page, fixture.rehearsal[4]!.id).count(), 0);
      await state(page).selectOption("ended");
      await count(page, 23);
      await shot(page, "after-rehearsal-ended-" + width);
      await tab(page, "非表示の実施").click();
      await count(page, 2);
      assert.equal(new URL(page.url()).searchParams.get("visibility"), "hidden");
      assert.equal(await tab(page, "非表示の実施").getAttribute("aria-current"), "page");
      await row(page, fixture.hidden[0]!.id).getByText("通常実施", { exact: true }).waitFor();
      await row(page, fixture.hidden[0]!.id).getByText("統合マップ：601秒（期限付き）", { exact: true }).waitFor();
      await row(page, fixture.hidden[1]!.id).getByText("リハーサル実施", { exact: true }).waitFor();
      if (width === 390 || width === 320) await shot(page, "after-hidden-" + width);
      results.push("Viewport " + width + "×" + height + ": default, long labels, geometry, keyboard, rehearsal and hidden PASS");
    } finally {
      await context.close();
    }
  }

  const { page, context, fixture } = await open(1440, 900);
  try {
    const last = fixture.normal[23]!;
    // Keep two independent, same-name runs in the same filtered result.
    const sameName = fixture.normal[2]!;
    const originalName = sameName.name;
    sameName.name = last.name;
    await search(page).fill(last.name);
    await page.getByRole("button", { name: "一覧を更新" }).click();
    await count(page, 2);
    for (const run of [sameName, last]) {
      const details = row(page, run.id).getByRole("link", { name: "実施詳細" });
      assert.equal(new URL((await details.getAttribute("href"))!, origin).pathname, "/research/experiment-runs/" + run.id);
    }
    await row(page, fixture.normal[0]!.id).waitFor({ state: "hidden" });
    sameName.name = originalName;
    await page.getByRole("button", { name: "一覧を更新" }).click();
    await count(page, 1);
    await search(page).fill("最終ページ教材");
    await count(page, 1);
    await row(page, last.id).waitFor();
    await search(page).fill(last.id.toUpperCase());
    await count(page, 1);
    await row(page, last.id).waitFor();
    await search(page).fill("ＡＬＰＨＡ");
    await count(page, 1);
    await row(page, last.id).waitFor();
    await search(page).fill("該当しないテスト条件");
    await count(page, 0);
    await page.getByText(/条件に一致する実施はありません/).waitFor();
    await shot(page, "after-empty-search");
    await page.getByRole("button", { name: "検索・絞り込みを解除" }).click();
    await count(page, 24);
    assert.equal(await search(page).inputValue(), "");

    await search(page).fill("通常実施");
    await count(page, 24);
    await page.getByRole("button", { name: "次のページ" }).click();
    assert.equal(await rows(page).count(), 4);
    await row(page, last.id).waitFor();
    const saved = exactHref(page);
    assert.equal(new URL(page.url()).searchParams.get("page"), "2");
    await tab(page, "リハーサル実施").click();
    await count(page, 27);
    assert.equal(await search(page).inputValue(), "");
    await page.goBack();
    await row(page, last.id).waitFor();
    assert.equal(exactHref(page), saved);
    await page.goForward();
    await count(page, 27);
    assert.equal(await search(page).inputValue(), "");
    await page.goBack();
    await row(page, last.id).waitFor();
    assert.equal(exactHref(page), saved);
    await row(page, last.id).getByRole("link", { name: "実施詳細" }).click();
    await page.getByRole("heading", { name: last.name, exact: true }).waitFor();
    await page.goBack();
    await row(page, last.id).waitFor();
    assert.equal(exactHref(page), saved);
    await row(page, last.id).getByRole("link", { name: "実施詳細" }).click();
    await page.getByRole("heading", { name: last.name, exact: true }).waitFor();
    await page.getByRole("link", { name: "実施一覧へ戻る" }).click();
    await row(page, last.id).waitFor();
    assert.equal(exactHref(page), saved);

    let updated = page.waitForResponse((res) => res.url() === origin + "/api/research/experiment-runs" && res.ok());
    await page.getByRole("button", { name: "一覧を更新" }).click();
    await updated;
    await row(page, last.id).waitFor();
    assert.equal(exactHref(page), saved);
    fixture.visibleLimit = 20;
    updated = page.waitForResponse((res) => res.url() === origin + "/api/research/experiment-runs" && res.ok());
    await page.getByRole("button", { name: "一覧を更新" }).click();
    await updated;
    await count(page, 20);
    await row(page, fixture.normal[0]!.id).waitFor();
    assert.equal(new URL(page.url()).searchParams.has("page"), false);
    assert.equal(await search(page).inputValue(), "通常実施");
    results.push("Name/material/ID, same names, full data before paging, zero results/clear, tab reset, detail return, back/forward, refresh and page clamp PASS");

    // Expire the last page by changing a run state, with all run IDs retained.
    fixture.visibleLimit = Infinity;
    const ended = fixture.rehearsal.filter(({ state }) => state === "ENDED");
    for (const run of ended.slice(20)) run.state = "RUNNING";
    await page.goto(root + "?kind=rehearsal&state=ended");
    await count(page, 20);
    ended[20]!.state = "ENDED";
    await page.getByRole("button", { name: "一覧を更新" }).click();
    await count(page, 21);
    await page.getByRole("button", { name: "次のページ" }).click();
    await row(page, ended[20]!.id).waitFor();
    ended[20]!.state = "RUNNING";
    await page.getByRole("button", { name: "一覧を更新" }).click();
    await count(page, 20);
    assert.equal(new URL(page.url()).searchParams.has("page"), false);
    assert.equal(await state(page).inputValue(), "ended");

    await page.goto(root + "?kind=rehearsal&state=active");
    const ending = fixture.rehearsal[1]!;
    await row(page, ending.id).getByRole("link", { name: "実施詳細" }).click();
    await page.getByRole("heading", { name: ending.name, exact: true }).waitFor();
    ending.state = "ENDED";
    ending.endedAt = "2026-01-04T02:00:00Z";
    await page.getByRole("link", { name: "実施一覧へ戻る" }).click();
    await page.getByText(/終了済みの実施は、実施状態を/).waitFor();
    await row(page, ending.id).waitFor({ state: "hidden" });
    await state(page).selectOption("ended");
    await row(page, ending.id).waitFor();
    await row(page, ending.id).getByRole("link", { name: "実施詳細" }).click();
    await page.getByText("統合マップ：手動提出", { exact: false }).waitFor();
    await page.goto(root + "?visibility=hidden");
    await count(page, 2);
    await row(page, fixture.hidden[0]!.id).getByText("統合マップ：601秒（期限付き）", { exact: true }).waitFor();
    await row(page, fixture.hidden[1]!.id).getByText("統合マップ：手動提出", { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator(".run-list-scroll").innerText(), /(?:null|undefined|(?<!\d)0)秒/);
    results.push("Rehearsal end guidance, state-change page clamp, timed/manual/NULL and hidden direct URL PASS");
  } finally {
    await context.close();
  }

  const privacy = await open(1366, 768);
  try {
    const { page, fixture } = privacy;
    const sentinel = "TEST-ONLY-RUN-QUERY";
    const query = sentinel + " 日本語 # & + ? % " + "長".repeat(80);
    const match = fixture.normal[1]!;
    match.name = query;
    // No navigation, API address, or same-origin Referer may carry the sentinel.
    await page.evaluate((value) => { location.hash = new URLSearchParams({ q: value }).toString(); }, query);
    await page.waitForFunction((value) => document.querySelector<HTMLInputElement>("#run-search")?.value === value, query);
    assert.equal(await search(page).inputValue(), query);
    const refresh = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/research/experiment-runs");
    await page.getByRole("button", { name: "一覧を更新" }).click();
    const listRequest = await refresh;
    await count(page, 1);
    assert.equal(new URL(page.url()).searchParams.has("q"), false);
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("q"), query);
    const reloaded = exactHref(page);
    await page.reload();
    await row(page, match.id).waitFor();
    assert.equal(exactHref(page), reloaded);
    assert.equal(await search(page).inputValue(), query);
    const target = "/research/experiment-runs/" + match.id;
    const documentRequest = page.waitForRequest((req) => req.isNavigationRequest() && new URL(req.url()).pathname === target);
    const detailRequest = page.waitForRequest((req) => new URL(req.url()).pathname === "/api" + target + "/participants");
    await row(page, match.id).getByRole("link", { name: "実施詳細" }).click();
    await page.getByRole("heading", { name: query, exact: true }).waitFor();
    for (const request of [listRequest, await documentRequest, await detailRequest]) {
      // Playwright may retain a fragment in the navigation event; it is not in the HTTP request target.
      const { pathname, search } = new URL(request.url());
      assert.ok(!pathname.includes(sentinel) && !search.includes(sentinel));
      const referer = await request.headerValue("referer");
      assert.equal(new URL(referer!).origin, origin);
      assert.ok(!referer!.includes(sentinel));
    }
    await page.getByRole("link", { name: "実施一覧へ戻る" }).click();
    await row(page, match.id).waitFor();
    assert.equal(await search(page).inputValue(), query);
    await page.evaluate(() => { location.hash = ""; });
    await count(page, 24);
    assert.equal(await search(page).inputValue(), "");
    results.push("Japanese, spaces, symbols, long fragment, reload, hash change and private HTTP targets/Referers PASS");
  } finally {
    await privacy.context.close();
  }

  const aggregation = await open(390, 844);
  try {
    const { page, fixture } = aggregation;
    const selection = page.locator(".run-research-selection");
    const selected = [fixture.normal[1]!, fixture.rehearsal[1]!];
    let unexpectedScope = false;
    const exports = new Set<string>();
    const released: string[] = [];
    let nextExport = 0;
    const requests: string[][] = [];
    await page.route("**/api/research/stage1/sessions?*", route => {
      const ids = new URL(route.request().url()).searchParams.getAll("runId");
      requests.push(ids);
      const sessions = selected.filter(run => unexpectedScope || ids.includes(run.id))
        .map((run, index) => ({ runId: run.id, runKind: run.runKind, id: "test-" + index, status: index ? "IN_PROGRESS" : "COMPLETED" }));
      return route.fulfill({ json: { sessions } });
    });
    await page.route("**/api/research/event-exports", route => {
      const ids = route.request().postDataJSON().filters.runIds;
      requests.push(ids);
      if (exports.size === 4) return route.fulfill({ status: 413 });
      const exportId = "30000000-0000-4000-8000-" + String(++nextExport).padStart(12, "0");
      exports.add(exportId);
      return route.fulfill({ status: 201, json: { exportId, filters: { runIds: ids }, eventCount: 12, auditSaved: true } });
    });
    await page.route("**/api/research/event-exports/*", route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
      assert.equal(route.request().method(), "DELETE");
      assert.ok(exports.delete(id));
      released.push(id);
      return route.fulfill({ json: { temporaryExportDeleted: true } });
    });
    await page.route("**/api/research/event-exports/*/bundle.zip", route => {
      const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
      assert.ok(exports.has(id));
      return route.fulfill({ contentType: "application/zip", body: Buffer.from("504b0506" + "00".repeat(18), "hex") });
    });
    await selection.locator("summary").click();
    const preview = selection.getByRole("button", { name: "選択した実施を集計" });
    const download = selection.getByRole("button", { name: /ZIPで保存/ });
    const checkbox = (id: string) => selection.locator('input[value="' + id + '"]');
    assert.equal(await preview.isDisabled(), true);
    await checkbox(selected[1]!.id).check();
    await preview.click();
    await selection.getByText(/対象 1件の参加者Session/).waitFor();
    await checkbox(selected[0]!.id).check();
    await selection.getByText(/両方が集計と出力/).waitFor();
    assert.equal(await download.count(), 0);
    await preview.click();
    await selection.getByText(/対象 2件の参加者Session .*活動完了 1件/).waitFor();
    for (let attempt = 1; attempt <= 5; attempt++) {
      const exportId = "30000000-0000-4000-8000-" + String(attempt).padStart(12, "0");
      const [zip, cleanup] = await Promise.all([
        page.waitForEvent("download"),
        page.waitForResponse(response =>
          response.request().method() === "DELETE" &&
          new URL(response.url()).pathname === "/api/research/event-exports/" + exportId),
        download.click(),
      ]);
      assert.equal(zip.suggestedFilename(), "research-events-" + exportId + ".zip");
      assert.equal(await zip.failure(), null);
      assert.equal(cleanup.ok(), true);
    }
    assert.equal(exports.size, 0);
    assert.equal(new Set(released).size, 5);
    const both = selected.map(run => run.id).sort();
    assert.deepEqual(requests, [[selected[1]!.id], both, both, both, both, both, both]);
    await checkbox(selected[1]!.id).uncheck();
    assert.equal(await download.count(), 0);
    unexpectedScope = true;
    await preview.click();
    await selection.getByText(/選択した実施のデータを確認できません/).waitFor();
    assert.equal(await download.count(), 0);
    await selection.getByRole("button", { name: "選択を解除" }).click();
    assert.equal(await preview.isDisabled(), true);
    await page.setViewportSize({ width: 320, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await shot(page, "research-selection");
    results.push("Explicit run scope, mixed selection, five scoped ZIPs with cleanup, stale selection and foreign rows rejected PASS");
  } finally {
    await aggregation.context.close();
  }

  assert.deepEqual(errors, []);
  await writeFile(join(output, "result.json"), JSON.stringify({ status: "PASS", results }, null, 2) + "\n", { flag: "wx" });
  console.log("Experiment run list browser: PASS", results);
} finally {
  await browser.close();
  await vite.close();
}
