// Synthetic learner and practice fixtures. No database or production API.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture, type Mode } from "./link-label-placement-fixture";

const output = process.env.MAP_VIEW_CONTROLS_OUTPUT;
assert.ok(output && isAbsolute(output), "Supply a new absolute MAP_VIEW_CONTROLS_OUTPUT");
await mkdir(output);
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: Number(process.env.BOARD_TEST_PORT ?? 0), strictPort: !!process.env.BOARD_TEST_PORT },
});
const results: { mode: Mode; width: number; touch: boolean; passed: boolean; writes?: number; error?: string }[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const modes: Mode[] = ["PRIOR", "KB", "INTEGRATION", "practice-SB", "practice-KB", "practice-INTEGRATION"];
try {
  await server.listen();
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium", headless: true });
  selectFixture("focused");
  for (const mode of modes) {
    for (const width of [390, 1366]) {
      const touch = width === 390;
      const context = await browser.newContext({
        viewport: { width, height: touch ? 844 : 900 },
        hasTouch: touch,
        isMobile: touch,
        deviceScaleFactor: 1,
      });
      const row = { mode, width, touch, passed: false } as typeof results[number];
      results.push(row);
      let releaseHistory = () => {};
      try {
        const page = await context.newPage();
        const fixture = await setup(page, server.resolvedUrls!.local[0]!, mode, 5);
        let historyRequested: Promise<unknown> | undefined;
        if (!fixture.practice) {
          const held = new Promise<void>(resolve => { releaseHistory = resolve; });
          historyRequested = page.waitForRequest(request =>
            request.method() === "GET" && new URL(request.url()).pathname.endsWith("/undo-redo"));
          // Observe a rejection even if setup fails before this promise is awaited.
          void historyRequested.catch(() => {});
          await page.route("**/undo-redo", async route => {
            await held;
            const mapId = new URL(route.request().url()).pathname.split("/")[3];
            await route.fulfill({ json: {
              mapId, status: "AVAILABLE", sequenceNumber: 1, canUndo: true, canRedo: false,
              undoOperation: { id: "synthetic-move", operationType: "MOVE_CONCEPT" },
              redoOperation: null, reason: null,
            } });
          });
        }
        const canvas = await fixture.open();
        const editor = canvas.locator("xpath=ancestor::*[contains(concat(' ',normalize-space(@class),' '),' map-editor-page ')][1]");
        const controls = editor.getByRole("group", { name: "マップの表示倍率", exact: true });
        const history = editor.locator(".map-editor-history-actions");
        await expect(controls).toHaveCount(1);
        await expect(editor.locator(".learner-map-zoom-host > .concept-canvas-view-controls")).toHaveCount(1);
        await expect(editor.locator(".map-editor-canvas-column > .concept-canvas-section > .concept-canvas-view-controls")).toHaveCount(0);
        if (fixture.practice) await expect(history).toHaveCount(0);
        else {
          await historyRequested;
          await expect(history).toBeVisible();
          const undo = history.getByRole("button", { name: "元に戻す", exact: true });
          const redo = history.getByRole("button", { name: "やり直す", exact: true });
          await expect(undo).toBeDisabled();
          await expect(redo).toBeDisabled();
          const target = canvas.locator(".concept-node").first();
          await target.scrollIntoViewIfNeeded();
          const bounds = await target.boundingBox();
          assert.ok(bounds);
          await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          await page.mouse.down();
          try {
            const before = await canvas.boundingBox();
            releaseHistory();
            await expect(undo).toHaveAttribute("title", "概念の移動");
            assert.deepEqual(await canvas.boundingBox(), before,
              "A delayed history response must not shift the canvas during a drag");
            await expect(redo).toBeDisabled();
          } finally {
            await page.mouse.up();
          }
          const close = editor.getByRole("button", { name: /編集欄を閉じる|編集を閉じる/ });
          if (await close.count()) await close.click();
          const h = await history.boundingBox(), z = await controls.boundingBox();
          assert.ok(h && z && h.y + h.height <= z.y, "History row precedes zoom row");
        }
        const minus = controls.getByRole("button", { name: "マップを縮小", exact: true });
        const plus = controls.getByRole("button", { name: "マップを拡大", exact: true });
        const fit = controls.getByRole("button", { name: "全体表示", exact: true });
        const percentage = controls.getByLabel("現在の倍率");
        for (const button of [minus, plus, fit]) {
          const rect = await button.boundingBox();
          assert.ok(rect && rect.width >= 44 && rect.height >= 44);
        }
        const saved = JSON.stringify(fixture.map);
        const practice = await page.evaluate(key => sessionStorage.getItem(key), fixture.practiceKey);
        const coordinates = () => canvas.locator(".concept-node").evaluateAll(nodes => nodes.map(node => {
          const element = node as HTMLElement;
          return [element.dataset.conceptId, element.style.left, element.style.top, element.querySelector("h3")?.textContent];
        }));
        const before = await coordinates();
        const requestStart = fixture.requests.length;
        await expect(percentage).toHaveText("100%");
        for (let i = 0; i < 5; i++) {
          if (touch) await minus.tap();
          else await minus.click();
        }
        await expect(percentage).toHaveText("50%");
        await expect(minus).toBeDisabled();
        for (let i = 0; i < 10; i++) {
          if (touch) await plus.tap();
          else await plus.click();
        }
        await expect(percentage).toHaveText("150%");
        await expect(plus).toBeDisabled();
        const viewport = canvas.locator("..");
        await viewport.evaluate(el => el.scrollTo(60, 40));
        assert.ok((await viewport.evaluate(el => el.scrollLeft + el.scrollTop)) > 0);
        if (touch) await fit.tap();
        else await fit.click();
        await expect.poll(() => viewport.evaluate(el => [el.scrollLeft, el.scrollTop])).toEqual([0, 0]);
        // Fit may choose less than 50%, so return to an interior zoom for Tab.
        for (let i = 0; i < 15 && parseInt(await percentage.innerText()) < 100; i++)
          await plus.click();
        await expect(percentage).toHaveText("100%");
        await minus.focus();
        await page.keyboard.press("Tab");
        await expect(plus).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(percentage).toHaveText("110%");
        await page.keyboard.press("Tab");
        await expect(fit).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await expect(plus).toBeFocused();
        assert.deepEqual(await coordinates(), before);
        assert.equal(JSON.stringify(fixture.map), saved);
        assert.equal(await page.evaluate(key => sessionStorage.getItem(key), fixture.practiceKey), practice);
        const writes = fixture.requests.slice(requestStart).filter(request =>
          /\/api\/(maps|concepts|links)\//.test(request.path) && !request.path.endsWith("/events"));
        assert.deepEqual(writes, []);
        row.writes = writes.length;
        await page.screenshot({ path: join(output, mode + "-" + width + ".png") });
        row.passed = true;
      } catch (error) {
        row.error = String(error);
      } finally {
        releaseHistory();
        await context.close();
      }
      console.log(mode, width, row.passed ? "PASS" : row.error);
    }
  }
  assert.equal(results.length, 12);
  assert.equal(new Set(results.map(r => r.mode + ":" + r.width)).size, 12);
  assert.ok(results.every(row => row.passed), "Every map view controls case must pass");
} finally {
  await browser?.close();
  await server.close();
  await writeFile(join(output, "results.json"), JSON.stringify(results, null, 2));
}
