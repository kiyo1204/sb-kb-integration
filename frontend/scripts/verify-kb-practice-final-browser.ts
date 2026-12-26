// Item 41B-1. Synthetic browser session and optional guarded real tutorial API.
// The session/flow routes are synthetic, so no real participant is accessed.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, expect, type Route, type Request } from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture } from "./link-label-placement-fixture";
import { dragKitPart } from "./kit-drawer-drop-check";
import type { KitPracticeProgress } from "../src/practice-progress";

const output = process.env.KB_PRACTICE_OUTPUT;
assert(output && isAbsolute(output));
await mkdir(output, { recursive: false });
const realApi = process.env.BOARD_PRACTICE_API;
if (realApi) {
  assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
  assert.match(realApi, /^http:\/\/127\.0\.0\.1:\d+$/);
}
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({ cacheDir: join(output, "node_modules", ".vite"),
  server: { host: "127.0.0.1", port: Number(process.env.KB_PRACTICE_PORT ?? 54151), strictPort: true } });
const results: { test: string; result: "PASS"; requestCount?: number }[] = [];
try {
  await server.listen();
  const base = server.resolvedUrls!.local[0]!;
  const context = await chromium.launchPersistentContext(join(output, "profile"), { channel: "chromium", headless: true,
    viewport: { width: 1366, height: 768 }, locale: "ja-JP",
    ...(process.env.KB_PRACTICE_VIDEO === "1" ? { recordVideo: { dir: join(output, "video"), size: { width: 1366, height: 768 } } } : {}),
  });
  try {
    selectFixture("focused");
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(45_000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    const fixture = await setup(page, base, "practice-KB", 5, false, undefined, false, false, "normal");
    // The synthetic session is ready when the board is visible. Waiting for
    // every Vite resource to finish loading can time out during a cold start.
    await page.goto(base + "sessions/00000000-0000-4000-8000-000000000001", { waitUntil: "commit" });
    try {
      await page.getByRole("button", { name: /練習を開く/ }).click({ timeout: 30_000 });
    } catch (error) {
      await writeFile(join(output, "startup-diagnostic.json"), JSON.stringify({
        url: page.url(), errors, text: (await page.locator("body").innerText()).slice(0, 4000)
      }, null, 2));
      await page.screenshot({ path: join(output, "startup-diagnostic.png") });
      throw error;
    }
    const canvas = page.locator(":where(.map-editor-page.is-learner.is-experiment:is(.is-prior,.is-kb,.is-integration)) .map-editor-canvas-column > .is-map-editor-canvas > .concept-canvas-viewport > .concept-canvas").filter({ visible: true });
    await expect(canvas).toHaveCount(1);
    await canvas.locator(".concept-node h3").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const board = page.locator(".learner-board:visible");
    const button = (name: string) => board.getByRole("button", { name, exact: true });
    const read = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).value as KitPracticeProgress, fixture.practiceKey);
    const stored = () => page.evaluate(key => sessionStorage.getItem(key), fixture.practiceKey);
    const initial = await read();
    const oldRecord = await stored();
    await expect(board.getByText(/以前の課題/)).toBeVisible();
    assert.equal(await stored(), oldRecord);
    assert(!initial.completedTasks.includes("kit.submit"));
    results.push({ test: "old-completed-record-unchanged", result: "PASS" });

    const seed = async (value: KitPracticeProgress) => {
      await page.evaluate(({ key, value }) => {
        const record = JSON.parse(sessionStorage.getItem(key)!);
        record.value = value;
        sessionStorage.setItem(key, JSON.stringify(record));
      }, { key: fixture.practiceKey, value });
      await page.reload({ waitUntil: "commit" });
      await page.getByRole("button", { name: /練習を開く/ }).click({ timeout: 30_000 });
    };
    const fresh: KitPracticeProgress = { ...structuredClone(initial), completedTasks: ["kit.place"],
      hasFullPlacementMismatch: false, correctedAfterMismatch: false, successfulRejudge: false, lastResult: null };
    const count = board.locator(".tutorial-task-progress progress");
    const final = button("最終提出");
    const check = button("一時提出");
    const feedback = board.locator(".tutorial-kit-feedback");
    const screenshot = (name: string) => page.screenshot({ path: join(output, name + ".png") });
    const assertStep = async (value: number) => {
      await expect(count).toHaveAttribute("max", "3");
      await expect(count).toHaveAttribute("value", String(value));
    };
    // Place the actual palette parts before exercising the seeded edge cases.
    const empty = structuredClone(fresh);
    empty.placedConcepts = [];
    empty.placedLinks = [];
    empty.completedTasks = [];
    await seed(empty);
    const nodes = board.locator(".concept-node");
    await expect(nodes).toHaveCount(0);
    const materials = board.locator("[data-opens=materials]");
    if (await materials.getAttribute("aria-expanded") !== "true") await materials.click();
    for (const [index, fraction] of [[0, [0.52, 0.24]], [1, [0.72, 0.50]], [2, [0.86, 0.76]]] as const) {
      const part = board.locator(".kit-palette-part.is-concept:not(:disabled)").first();
      await expect(part).toBeEnabled();
      await part.scrollIntoViewIfNeeded();
      const point = await board.locator(".concept-canvas-viewport").evaluate((viewport, fraction) => {
        const r = viewport.getBoundingClientRect();
        const left = Math.max(0, r.left), right = Math.min(innerWidth, r.right);
        const top = Math.max(0, r.top), bottom = Math.min(innerHeight, r.bottom);
        const candidates: {x: number; y: number; distance: number}[] = [];
        for (let y = top + 12; y < bottom - 12; y += 16) {
          for (let x = left + 12; x < right - 12; x += 16) {
            const hit = document.elementFromPoint(x, y);
            if (hit?.closest(".concept-canvas") && !hit.closest(".concept-node")) {
              candidates.push({ x, y, distance: Math.hypot(x - (r.left + r.width * fraction[0]),
                y - (r.top + r.height * fraction[1])) });
            }
          }
        }
        candidates.sort((a, b) => a.distance - b.distance);
        return candidates[0] ?? null;
      }, fraction);
      assert(point, "a visible empty canvas drop target is required");
      await dragKitPart(page, part, point);
      await expect(nodes).toHaveCount(index + 1);
      await expect.poll(async () => (await read()).placedConcepts.length).toBe(index + 1);
    }
    await assertStep(0);
    results.push({ test: "place-three-concepts-through-palette", result: "PASS" });
    let checks = 0;
    let next: "normal" | "failure" | "malformed" = "normal";
    let hold: Promise<void> | undefined;
    let delayedRequest: Request | undefined;
    const route = async (r: Route) => {
      checks++;
      const captured = next;
      const gate = hold;
      if (gate) delayedRequest = r.request();
      hold = undefined;
      const body = r.request().postDataJSON() as { concepts: Array<{ id: string; kitConceptItemId: string }>;
        links: Array<{ id: string; kitLinkItemId: string; sourceConceptId: string; targetConceptId: string }> };
      if (captured === "failure") return r.fulfill({ status: 503, json: { error: "synthetic_failure" } });
      if (captured === "malformed") return r.fulfill({ json: { matched: true, concepts: { matched: 3, total: 3 }, relations: { matched: 1, total: 2 } } });
      if (realApi) {
        const response = await page.request.post(realApi + "/api/tutorial/kit-practice/check", { data: body, maxRedirects: 0 });
        assert.equal(response.status(), 200);
        await gate;
        return r.fulfill({ response });
      }
      const relations = body.links.map(link => {
        const original = fresh.placedLinks.find(x => x.kitLinkItemId === link.kitLinkItemId)?.link;
        return { linkId: link.id, matched: !!original && original.sourceConceptId === link.sourceConceptId &&
          original.targetConceptId === link.targetConceptId };
      });
      const matched = relations.filter(x => x.matched).length;
      await gate;
      return r.fulfill({ json: {
        matched: body.concepts.length === 3 && matched === 2,
        concepts: { matched: body.concepts.length, total: 3 },
        relations: { matched, total: 2 }, linkResults: relations,
      } });
    };
    await page.route("**/api/tutorial/kit-practice/check", route);
    const wrong = structuredClone(fresh);
    const reversed = wrong.placedLinks[1]!.link;
    [reversed.sourceConceptId, reversed.targetConceptId] = [reversed.targetConceptId, reversed.sourceConceptId];
    await seed(wrong);
    await assertStep(1);
    await expect(final).toBeDisabled();
    await check.click();
    await expect(feedback.locator(".kit-feedback-counts")).toHaveText("関係 1/2");
    await assertStep(1);
    await expect(final).toBeDisabled();
    assert(!(await read()).completedTasks.includes("kit.judge"));
    assert(!(await read()).successfulRejudge);
    await screenshot("mismatch");
    results.push({ test: "reverse-and-mismatch-reject-final", result: "PASS", requestCount: checks });

    const repairedLink = board.locator(".link-connector-label").filter({ hasText: "必要とする" });
    await repairedLink.dblclick();
    const repair = board.locator(".link-connector.is-reconnecting");
    await expect(repair).toBeVisible();
    await expect(feedback).toBeHidden();
    await expect(final).toBeDisabled();
    const concept = (name: string) => board.locator(".concept-node").filter({
      has: page.getByRole("heading", { name, exact: true }),
    });
    await repair.locator(".is-source").dragTo(concept("光合成"), { targetPosition: { x: 16, y: 16 } });
    await repair.locator(".is-target").dragTo(concept("二酸化炭素"), { targetPosition: { x: 16, y: 16 } });
    await expect(repair).toHaveCount(0);
    await expect(final).toBeDisabled();
    await check.click();
    await expect(feedback.locator(".kit-feedback-counts")).toHaveText("関係 2/2");
    await expect(final).toBeEnabled();
    await final.click();
    await page.getByRole("dialog").getByRole("button", { name: "最終提出" }).click();
    await expect(board.getByText("実験者の合図があるまでお待ちください", { exact: true })).toBeVisible();
    await expect(page.locator(".learner-board[data-kind=INTEGRATION]:visible")).toHaveCount(0);
    assert((await read()).completedTasks.includes("kit.submit"));
    await screenshot("repaired-and-submitted");
    results.push({ test: "mismatch-repair-recheck-submit", result: "PASS", requestCount: checks });

    const partial = structuredClone(fresh);
    partial.placedLinks.pop();
    partial.completedTasks = [];
    await seed(partial);
    const partialBefore = await stored();
    await assertStep(0);
    let releasePartial!: () => void;
    hold = new Promise<void>(resolve => { releasePartial = resolve; });
    const partialCount = checks;
    try {
      await check.click();
      await expect.poll(() => checks).toBe(partialCount + 1);
      const materials = board.locator("[data-opens=materials]");
      if (await materials.getAttribute("aria-expanded") !== "true") await materials.click();
      const part = board.locator(".kit-palette-part.is-link").filter({ hasText: "必要とする" });
      await expect(part).toBeEnabled();
      // Use Playwright's native drag, with a visible point inside the canvas.
      await part.dragTo(board.locator(".concept-canvas"), { targetPosition: { x: 340, y: 260 } });
      const temporary = board.locator(".link-connector.is-temporary");
      await expect(temporary).toBeVisible();
      await expect(final).toBeDisabled();
      await expect(check).toBeEnabled();
      assert(delayedRequest);
      const response = page.waitForResponse(r => r.request() === delayedRequest);
      releasePartial();
      await (await response).finished();
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      assert.equal(await stored(), partialBefore, "old response must not write a new judgment while a temporary connector exists");
      await expect(feedback).toBeHidden();
      await expect(final).toBeDisabled();
      // Reload must restore only the previously saved graph.
      await page.reload({ waitUntil: "commit" });
      await page.getByRole("button", { name: /練習を開く/ }).click({ timeout: 30_000 });
      await expect(board.locator(".link-connector.is-temporary")).toHaveCount(0);
      assert.equal(await stored(), partialBefore);
    } finally { releasePartial(); }
    results.push({ test: "delayed-check-new-temporary-connector-reload", result: "PASS", requestCount: checks });

    await seed(fresh);
    await expect(final).toBeDisabled();
    await check.click();
    await expect(feedback.locator(".kit-feedback-counts")).toHaveText("関係 2/2");
    await expect(final).toBeEnabled();
    await final.click();
    await page.getByRole("dialog").getByRole("button", { name: "最終提出" }).click();
    await expect(board.getByText("実験者の合図があるまでお待ちください", { exact: true })).toBeVisible();
    await expect(page.locator(".learner-board[data-kind=INTEGRATION]:visible")).toHaveCount(0);
    assert.deepEqual((await read()).completedTasks, ["kit.place", "kit.judge", "kit.submit"]);
    results.push({ test: "first-match-direct-submit", result: "PASS", requestCount: checks });

    // Reset just the synthetic local fixture. First complete match must not
    // require an intentional mistake or a second judgment.
    await seed(fresh);
    await assertStep(1);
    const beforeCheck = await stored();
    await screenshot("before-check");
    let release!: () => void;
    hold = new Promise<void>(r => { release = r; });
    const beforeDelayed = checks;
    try {
      await check.click();
      await expect.poll(() => checks).toBe(beforeDelayed + 1);
      await expect(check).toBeDisabled();
      await expect(final).toBeDisabled();
      assert.equal(await stored(), beforeCheck);
      // Begin and cancel a real reconnect before the older response arrives.
      const link = board.locator(".link-connector-label").filter({ hasText: "必要とする" }).first();
      await link.dblclick();
      const draft = board.locator(".link-connector.is-reconnecting");
      await expect(draft).toBeVisible();
      await expect(final).toBeDisabled();
      await expect(check).toBeEnabled();
      await check.click();
      await expect(feedback.locator(".kit-feedback-counts")).toHaveText("関係 1/2");
      await expect(feedback.getByText(/接続編集中の確認/)).toBeVisible();
      assert.equal(await stored(), beforeCheck, "preview must not persist a judgment");
      await expect(final).toBeDisabled();
      await draft.getByRole("button", { name: /接続編集を取消/ }).click();
      await expect(draft).toHaveCount(0);
      assert.equal(await stored(), beforeCheck);
      await expect(check).toBeEnabled();
      // A newer valid result may arrive before the old one.
      await check.click();
      await expect(final).toBeEnabled();
      const newer = await stored();
      assert(delayedRequest);
      const delayedResponse = page.waitForResponse(r => r.request() === delayedRequest);
      release();
      await (await delayedResponse).finished();
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await expect(check).toBeEnabled();
      await expect(feedback.locator(".kit-feedback-counts")).toHaveText("関係 2/2");
      assert.equal(await stored(), newer);
      await assertStep(2);
    } finally { release(); }
    results.push({ test: "delayed-response-reconnect-cancel-newer-check", result: "PASS", requestCount: checks });
    await screenshot("matching");
    await expect(board.getByText(/逆につな|不一致を修正|再判定で一致/)).toHaveCount(0);
    await feedback.getByRole("button", { name: "フィードバックを消す" }).click();
    await expect(check).toBeFocused();
    await expect(final).toBeEnabled();
    results.push({ test: "clear-does-not-discard-current-match", result: "PASS" });

    next = "failure";
    await check.click();
    await expect(board.getByRole("alert").filter({ hasText: /判定/ })).toBeVisible();
    await expect(feedback).toBeHidden();
    await expect(final).toBeDisabled();
    next = "malformed";
    await check.click();
    await expect(board.getByRole("alert").filter({ hasText: /判定結果/ })).toBeVisible();
    await expect(final).toBeDisabled();
    next = "normal";
    await check.click();
    await expect(final).toBeEnabled();
    results.push({ test: "failed-malformed-recheck-block-and-recover", result: "PASS" });

    const narrowWidth = Number(process.env.KB_PRACTICE_WIDTH ?? 390);
    const narrowZoom = Number(process.env.KB_PRACTICE_ZOOM ?? 1);
    await page.setViewportSize({ width: narrowWidth, height: narrowWidth === 390 ? 844 : 900 });
    if (narrowZoom !== 1) {
      const settings = await context.newPage();
      try {
        await settings.goto("chrome://settings/appearance");
        await settings.waitForFunction(() => typeof (globalThis as unknown as { chrome?: { settingsPrivate?: { setDefaultZoom?: (value: number) => void } } }).chrome?.settingsPrivate?.setDefaultZoom === "function");
        await settings.evaluate(z => (globalThis as unknown as { chrome: { settingsPrivate: { setDefaultZoom: (value: number) => void } } }).chrome.settingsPrivate.setDefaultZoom(z), narrowZoom);
        await page.bringToFront();
        await page.waitForFunction(({ w, z }) => Math.abs(innerWidth - w / z) < 1 && Math.abs(devicePixelRatio - z) < 0.03,
          { w: narrowWidth, z: narrowZoom });
      } finally { await settings.close(); }
    }
    const dialog = page.getByRole("dialog");
    const beforeSubmit = await stored();
    await final.click();
    await expect(dialog).toBeVisible();
    await screenshot("confirm-390");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toBeHidden();
    assert.equal(await stored(), beforeSubmit);
    await expect(final).toBeFocused();
    await final.click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    assert.equal(await stored(), beforeSubmit);
    results.push({ test: "confirmation-cancel-escape-no-write", result: "PASS" });

    await page.evaluate(key => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === key && v.includes("kit.submit")) {
          Storage.prototype.setItem = original;
          throw new DOMException("synthetic quota", "QuotaExceededError");
        }
        return original.call(this, k, v);
      };
    }, fixture.practiceKey);
    await final.click();
    await dialog.getByRole("button", { name: "最終提出" }).click();
    await expect(dialog).toBeHidden();
    await expect(final).toBeDisabled();
    await expect(button("保存を再確認")).toBeFocused();
    await screenshot("storage-failure");
    assert.equal(await stored(), beforeSubmit);
    await button("保存を再確認").click();
    await screenshot("storage-recovered");
    await expect(final).toBeEnabled();
    await final.click();
    // Dispatch two activations in the same task to verify the synchronous
    // dialog/progress guard. No artificial retry or force click is used.
    await dialog.getByRole("button", { name: "最終提出" }).evaluate((el: HTMLButtonElement) => {
      el.click(); el.click();
    });
    await expect(button("提出済み")).toBeDisabled();
    await assertStep(3);
    await expect(board.getByText("実験者の合図があるまでお待ちください", { exact: true })).toBeVisible();
    await expect(page.locator(".learner-board[data-kind=INTEGRATION]:visible")).toHaveCount(0);
    const waiting = board.locator(".kb-practice-complete");
    const completeTextFits = () => waiting.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return element.scrollHeight <= element.clientHeight &&
        element.scrollWidth <= element.clientWidth &&
        bounds.top >= 0 && bounds.left >= 0 && bounds.bottom <= innerHeight && bounds.right <= innerWidth;
    });
    await expect.poll(completeTextFits).toBe(true);
    const submitted = await read();
    assert.deepEqual(submitted.completedTasks, ["kit.place", "kit.judge", "kit.submit"]);
    assert(!submitted.successfulRejudge);
    assert(!submitted.completedTasks.includes("kit.correct"));
    await screenshot("submitted-390");
    const finished = await stored();
    await page.reload({ waitUntil: "commit" });
    await page.getByRole("button", { name: /練習を開く/ }).click({ timeout: 30_000 });
    await expect(button("提出済み")).toBeDisabled();
    await expect(check).toBeDisabled();
    assert.equal(await stored(), finished);
    await expect(board.getByText("実験者の合図があるまでお待ちください", { exact: true })).toBeVisible();
    results.push({ test: "write-failure-retry-double-submit-reload", result: "PASS" });

    const sbPage = await context.newPage();
    try {
      const sb = await setup(sbPage, base, "practice-SB", 5, false, undefined, false, false, "normal");
      await sb.open();
      const sbBoard = sbPage.locator(".learner-board[data-kind=PRIOR]:visible");
      await expect(sbBoard.getByText("「光合成」に関係する概念を追加し", { exact: false })).toHaveCount(0);
      await expect(sbBoard.locator(".concept-node h3").filter({ hasText: /^光合成$/ })).toBeVisible();
    } finally { await sbPage.close(); }
    results.push({ test: "sb-seed-visible-without-redundant-copy", result: "PASS" });

    // A different tab has its own sessionStorage, including progress.
    const other = await context.newPage();
    try {
      const second = await setup(other, base, "practice-KB", 5, false,
        { integrationKitDisplayMode: "kit_only", integrationNodeColorMode: "uniform" }, false, false, "rehearsal");
      await second.open();
      const secondRecord = await other.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).value as KitPracticeProgress, second.practiceKey);
      assert(secondRecord.successfulRejudge && !secondRecord.completedTasks.includes("kit.submit"));
      assert.equal(await stored(), finished);
      assert(!second.requests.some(r => /\/submit|\/start|\/events|\/kit-feedback/.test(r.path)));
    } finally { await other.close(); }
    results.push({ test: "independent-tab-and-rehearsal-record", result: "PASS" });

    // Check the real progress storage functions with two synthetic credentials
    // in the same tab. A token change must not expose the previous record.
    const ownership = await page.evaluate(async () => {
      const authPath = "/src/auth-client.ts";
      const progressPath = "/src/practice-progress.ts";
      const auth = await import(/* @vite-ignore */ authPath) as typeof import("../src/auth-client");
      const progress = await import(/* @vite-ignore */ progressPath) as typeof import("../src/practice-progress");
      const sessionId = location.pathname.split("/").pop()!;
      const originalToken = auth.getAccessToken();
      if (!originalToken) throw new Error("Synthetic owner token missing");
      const read = () => progress.readPracticeRecord(sessionId, "KB",
        progress.createInitialKitPracticeProgress, progress.isValidKitPracticeProgress);
      const originalDigest = progress.getPracticeOwnerDigest();
      const original = read();
      try {
        await auth.setAccessToken("SYNTHETIC_SECOND_PARTICIPANT_41D2");
        const otherDigest = progress.getPracticeOwnerDigest();
        const otherBefore = read();
        const saved = progress.writePracticeRecord(sessionId, "KB", progress.createInitialKitPracticeProgress());
        const otherAfter = read();
        await auth.setAccessToken(originalToken);
        const restored = read();
        return { differentOwner: originalDigest !== otherDigest, originalStored: original.stored,
          originalComplete: original.value.completedTasks.includes("kit.submit"),
          otherInitiallyEmpty: !otherBefore.stored, saved, otherStored: otherAfter.stored,
          otherComplete: otherAfter.value.completedTasks.includes("kit.submit"),
          restoredComplete: restored.value.completedTasks.includes("kit.submit") };
      } finally {
        if (auth.getAccessToken() !== originalToken) await auth.setAccessToken(originalToken);
      }
    });
    assert.deepEqual(ownership, { differentOwner: true, originalStored: true, originalComplete: true,
      otherInitiallyEmpty: true, saved: true, otherStored: true, otherComplete: false, restoredComplete: true });
    assert.equal(await stored(), finished);
    results.push({ test: "synthetic-owner-change-and-restore", result: "PASS" });

    assert.deepEqual(fixture.requests.filter(r => /\/submit|\/start|\/events|\/kit-feedback|\/api\/(maps|concepts|links)\//.test(r.path)), []);
    assert.deepEqual(errors, []);
    results.push({ test: "no-production-submission-start-map-write-feedback-event", result: "PASS", requestCount: checks });
    await writeFile(join(output, "results.json"), JSON.stringify({ realTutorialApi: Boolean(realApi), results }, null, 2));
    console.log("KB practice final submission", results.length, "PASS");
  } finally { await context.close(); }
} finally {
  await server.close();
}
