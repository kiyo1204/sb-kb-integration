// Synthetic fixtures only. In API mode forward just the tutorial check to the guarded local test server.
// Run under the shared heavy-regression.lock.
import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { chromium, expect } from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture, type Mode } from "./link-label-placement-fixture";

const realApi = process.env.BOARD_PRACTICE_API;
if (realApi) {
  assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
  assert.match(realApi, /^http:\/\/127\.0\.0\.1:\d+$/);
}
const root = process.env.BOARD_OUTPUT;
assert(root && isAbsolute(root));
const output = join(root, "screens-" + Date.now());
await mkdir(output);
console.log(output);
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({
  cacheDir: join(output, "cache"),
  server: { host: "127.0.0.1", port: Number(process.env.BOARD_TEST_PORT ?? 0), strictPort: true },
});
const cases: Array<Record<string, unknown>> = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chromium", headless: true });
  selectFixture("focused");
  const maps: Mode[] = ["PRIOR", "KB", "INTEGRATION", "practice-SB", "practice-KB", "practice-INTEGRATION"];
  if (!realApi) {
    for (const { run, mode } of [
      { run: "normal", mode: "practice-INTEGRATION" },
      { run: "normal", mode: "INTEGRATION" },
      { run: "rehearsal", mode: "INTEGRATION" },
    ] as const) {
      const extra = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      try {
        const fixture = await setup(extra, server.resolvedUrls!.local[0]!, mode, 5, false,
          { integrationKitDisplayMode: "kit_only", integrationNodeColorMode: "by_origin" }, false, false, run);
        const gets: string[] = [];
        extra.on("request", r => { if (r.url().includes("integration-kb-reference")) gets.push(r.method()); });
        await fixture.open();
        const board = extra.locator(".learner-board:visible");
        const toggle = board.locator("[data-opens=materials]");
        await expect(toggle).toHaveAccessibleName("キットを開く");
        await toggle.click();
        await expect(toggle).toHaveAccessibleName("キットを閉じる");
        await expect(board.locator(".kit-palette")).toBeVisible();
        await expect(board.locator(".integration-source-tabs, .integration-reference-maps")).toHaveCount(0);
        await expect(board.getByRole("button", { name: "KBマップを参照" })).toHaveCount(0);
        assert.deepEqual(gets, []);
        await extra.screenshot({ path: join(output, "kit-only-" + run + "-" + mode + ".png") });
        await toggle.click();
        await expect(toggle).toHaveAccessibleName("キットを開く");
        console.log("kit_only " + run + " " + mode + " / zero reference requests PASS");
      } finally { await extra.close(); }
    }
  }
  for (const run of ["normal", "rehearsal"] as const) {
    for (const mode of maps) {
      if (run === "rehearsal" && mode.startsWith("practice")) continue;
      if (realApi && mode !== "practice-KB") continue;
      const errors: string[] = [];
      const context = await browser.newContext({
        ...(process.env.BOARD_VIDEO === "1" ? { recordVideo: { dir: join(output, "video"), size: { width: 1440, height: 900 } } } : {}),
        viewport: { width: 1366, height: 768 }, locale: "ja-JP" });
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.setDefaultNavigationTimeout(45000);
      page.on("pageerror", (err) => errors.push(err.message));
      const row: Record<string, unknown> = { run, mode, errors };
      cases.push(row);
      const capture = async (label: string) =>
        page.screenshot({ path: join(output, run + "-" + mode + "-" + label + ".png") });
      try {
        const fixture = await setup(
          page,
          server.resolvedUrls!.local[0]!,
          mode,
          5,
          false,
          undefined,
          false,
          false,
          run,
        );
        if (mode === "INTEGRATION") fixture.map.concepts[2].isMergeResult = true;
        const canvas = await fixture.open();
        if (mode === "INTEGRATION") {
          const merged = canvas.locator(".concept-node.is-merged-origin");
          await expect(merged).toHaveCount(1);
          await expect(merged).toHaveCSS("background-color", "rgb(237, 233, 254)");
          await expect(merged).toHaveCSS("border-top-color", "rgb(139, 92, 246)");
          await expect(merged.and(canvas.locator(".is-kb-kit-origin"))).toHaveCount(0);
          row.mergedPurple = true;
        }
        const board = page.locator(".learner-board:visible");
        const port = canvas.locator("..");
        const btn = (name: string) => board.getByRole("button", { name, exact: true });
        await expect(board).toHaveCount(1);
        await expect(board.locator('input[type="range"], .session-timer, [role="timer"]')).toHaveCount(0);
        if (mode.startsWith("practice")) {
          await expect(board.locator(".map-contents")).toHaveCount(0);
          await expect(page.getByRole("button", { name: "操作練習に戻る" })).toHaveCount(0);
        }
        await expect(board.getByText(/残り時間|残り\s*\d/)).toHaveCount(0);
        const dims = [];
        for (const [width, height] of [
          [1366, 768],
          [390, 844],
          [768, 900],
          [1440, 900],
        ]) {
          await page.setViewportSize({ width, height });
          await expect.poll(async () => Math.round((await port.boundingBox())?.width ?? -1)).toBe(width);
          const rect = await port.boundingBox();
          assert(rect && rect.x === 0 && rect.y === 0 && rect.height === height, JSON.stringify(rect));
          // Item 33B removes the menu. A fixed map must not cover the keyboard-only command form.
          const commandInput = page.locator(".learner-commands input");
          await expect(page.getByRole("button", { name: "操作メニュー", exact: true })).toHaveCount(0);
          await port.focus();
          await page.keyboard.press("Alt+Shift+k");
          await expect(commandInput).toHaveCount(0);
          const viewportBefore = await port.evaluate(el => [el.scrollLeft, el.scrollTop]);
          await page.keyboard.press("Control+Alt+k");
          await expect(commandInput).toBeFocused();
          await expect(commandInput).toBeInViewport({ ratio: 1 });
          const covered = await page.locator(".learner-commands :is(input,button)").evaluateAll(elements =>
            elements.filter(el => {
              const r = el.getBoundingClientRect();
              return !r.width || !r.height || !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            }).map(el => el.tagName),
          );
          assert.deepEqual(covered, [], "Command input and actions must be in front of the board");
          if (width === 390 || width === 1366) await capture("shortcut-" + width);
          await page.keyboard.press("Escape");
          await expect(commandInput).toHaveCount(0);
          await expect(port).toBeFocused();
          assert.deepEqual(await port.evaluate(el => [el.scrollLeft, el.scrollTop]), viewportBefore);
          await capture(String(width));
          const data = await board.evaluate((root) => {
            const buttons = [
              ...root.querySelectorAll<HTMLElement>(
                ".board-tools button,.learner-map-view-actions button, .map-editor-header-actions > button,.kit-feedback-actions button",
              ),
            ];
            const hidden = buttons.filter((b) => {
              const r = b.getBoundingClientRect();
              if (!r.height) return true;
              return !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            });
            return {
              overflow: document.documentElement.scrollWidth - innerWidth,
              hidden: hidden.map((b) => b.textContent),
              sizes: buttons.map((b) => [b.textContent, b.offsetWidth, b.offsetHeight]),
            };
          });
          dims.push({ width, height, viewport: rect, commandFocusRestored: true, ...data });
          row.dims = dims;
        }
        const initial = JSON.stringify(fixture.map);
        const coords = () =>
          canvas
            .locator(".concept-node")
            .evaluateAll((ns) =>
              ns.map((n) => [(n as HTMLElement).style.left, (n as HTMLElement).style.top]),
            );
        const before = await coords();
        const origin = await canvas.boundingBox();
        if (mode.startsWith("practice")) {
          await btn("課題").click();
          await expect(board.locator(".tutorial-task-progress")).toBeHidden();
        }
        if (fixture.kind !== "PRIOR") {
          const toggle = board.locator("[data-opens=materials]");
          if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
          if (fixture.kind === "INTEGRATION") {
            await board.getByRole("button", { name: "キット一覧", exact: true }).click();
          }
          await expect(board.locator(".kit-palette")).toBeVisible();
          await capture("open");
          await toggle.click();
          if (fixture.kind === "INTEGRATION") {
            await board.locator("[data-opens=merge]").click();
            await expect(board.locator(".integration-concept-merge")).toBeVisible();
            await capture("merge");
            await board.locator("[data-opens=merge]").click();
          }
        }
        assert.deepEqual(await canvas.boundingBox(), origin, "panel shifted canvas");
        await btn("マップを拡大").click();
        await expect(board.getByLabel("現在の倍率")).toHaveText("110%");
        await expect(btn("移動")).toHaveCount(0);
        await expect(btn("選択")).toHaveCount(0);
        const background = await port.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          for (let y = bounds.top + 150; y < bounds.bottom - 60; y += 26) {
            for (let x = bounds.left + 150; x < bounds.right - 60; x += 26) {
              const hit = document.elementFromPoint(x, y);
              if (hit === el || (hit && el.contains(hit) && hit.matches(".concept-canvas,.concept-edges"))) {
                return { x, y };
              }
            }
          }
          return null;
        });
        assert(background, "The canvas must expose an empty drag point");
        const initialScroll = await port.evaluate(el => el.scrollLeft);
        await page.mouse.move(background.x, background.y);
        await page.mouse.down();
        await page.mouse.move(background.x - 85, background.y - 42, { steps: 6 });
        await page.mouse.up();
        await expect.poll(() => port.evaluate(el => el.scrollLeft)).toBeGreaterThan(initialScroll);
        await btn("全体表示").click();
        await expect.poll(() => port.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([0, 0]);
        assert.deepEqual(await coords(), before);
        assert.equal(JSON.stringify(fixture.map), initial);
        assert.equal(fixture.requests.filter((r) => /\/api\/(concepts|links|maps)\//.test(r.path)).length, 0);
        if (mode === "practice-KB") {
          await expect(board.getByText(/以前の課題/)).toBeVisible();
          await page.evaluate((key) => {
            const data = JSON.parse(sessionStorage.getItem(key)!);
            Object.assign(data.value, {
              hasFullPlacementMismatch: false,
              correctedAfterMismatch: false,
              successfulRejudge: false,
              completedTasks: ["kit.place"],
            });
            sessionStorage.setItem(key, JSON.stringify(data));
          }, fixture.practiceKey);
          await page.reload();
          await page.getByRole("button", { name: /練習を開く/ }).click();
          const final = btn("最終提出");
          await expect(final).toBeDisabled();
          const count = board.locator(".tutorial-task-progress progress");
          await expect(count).toHaveAttribute("max", "3");
          await expect(count).toHaveAttribute("value", "1");
          let matched = false;
          let realChecks = 0;
          await page.route("**/api/tutorial/kit-practice/check", async (route) => {
            if (realApi) {
              const response = await page.request.post(realApi + "/api/tutorial/kit-practice/check", {
                data: route.request().postDataJSON(),
                maxRedirects: 0,
              });
              assert.equal(response.status(), 200);
              assert.equal((await response.json()).matched, true);
              realChecks++;
              return route.fulfill({ response });
            }
            return route.fulfill({
              json: { matched, concepts: { matched: 3, total: 3 }, relations: { matched: matched ? 2 : 1, total: 2 } },
            });
          });
          if (!realApi) {
            await btn("一時提出").click();
            await expect(board.locator(".tutorial-kit-feedback")).toBeVisible();
            await expect(final).toBeDisabled();
            await expect(count).toHaveAttribute("value", "1");
          }
          matched = true;
          await btn("一時提出").click();
          await expect(final).toBeEnabled();
          await expect(count).toHaveAttribute("value", "2");
          await capture("match");
          await final.click();
          await page.getByRole("dialog").getByRole("button", { name: "キャンセル" }).click();
          await expect(count).toHaveAttribute("value", "2");
          if (!realApi) {
            // A newer mismatch supersedes a previous success, even for the same layout.
            matched = false;
            await btn("一時提出").click();
            await expect(count).toHaveAttribute("value", "1");
            await expect(final).toBeDisabled();
            matched = true;
            await btn("一時提出").click();
            await expect(count).toHaveAttribute("value", "2");
            await expect(final).toBeEnabled();
            row.latestResult = true;
          }
          // Fail just one synthetic write and ensure the actual step stays incomplete.
          await page.evaluate((key) => {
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
          await page.getByRole("dialog").getByRole("button", { name: "最終提出" }).click();
          await expect(btn("提出済み")).toHaveCount(0);
          await expect(final).toBeDisabled();
          await btn("保存を再確認").click();
          await expect(final).toBeEnabled();
          await final.click();
          await page.getByRole("dialog").getByRole("button", { name: "最終提出" }).click();
          await expect(btn("提出済み")).toBeVisible();
          await expect(count).toHaveAttribute("value", "3");
          const tasks = await page.evaluate(
            (key) => JSON.parse(sessionStorage.getItem(key)!).value.completedTasks,
            fixture.practiceKey,
          );
          assert.deepEqual(tasks, ["kit.place", "kit.judge", "kit.submit"]);
          assert(!fixture.requests.some((r) => /submit/.test(r.path)));
          await page.reload();
          await page.getByRole("button", { name: /練習を開く/ }).click();
          await expect(btn("提出済み")).toBeDisabled();
          await expect(btn("一時提出")).toBeDisabled();
          if (realApi) assert.equal(realChecks, 1);
          row.realChecks = realChecks;
          row.practiceSubmit = true;
          row.writeFailureRecovered = true;
        }
        assert(!errors.length);
        assert(
          dims.every((d) => !d.overflow && !d.hidden.length),
          "geometry: " + JSON.stringify(dims.map((d) => [d.width, d.hidden, d.overflow])),
        );
        row.passed = true;
      } catch (err) {
        row.error = String(err).slice(0, 850);
        await capture("error").catch(() => {});
        process.exitCode = 1;
      } finally {
        console.log(run, mode, row.error ?? "PASS", errors.slice(0, 1));
        await writeFile(join(output, "results.json"), JSON.stringify(cases, null, 2));
        await context.close();
        if (page.video()) {
          row.video = (await page.video()!.path()).split(/[\\/]/).at(-1);
          await writeFile(join(output, "results.json"), JSON.stringify(cases, null, 2));
        }
      }
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
