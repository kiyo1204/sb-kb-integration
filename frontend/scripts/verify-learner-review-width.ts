import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, expect } from "playwright/test";
import { createServer, preview } from "vite";

process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const profile = await mkdtemp(join(tmpdir(), "sbkb-review-width-"));
const site = process.env.REVIEW_DIST;
const server = site
  ? await preview({ build: { outDir: site }, preview: { host: "127.0.0.1", port: 0 } })
  : await createServer({ cacheDir: join(profile, "vite"), server: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launchPersistentContext(profile, { channel: process.env.BROWSER_CHANNEL ?? "chromium" });
const sid = "00000000-0000-4000-8000-000000000101";
const protocolKey = "SBKB_INTEGRATION_V1";
const types = ["PRIOR", "KB", "INTEGRATION"];
const concepts = ["水蒸気", "水滴", "雲", "雨", "川", "海"].map((label, i) => ({
  id: "node" + i, mapId: sid, label, positionX: 60 + (i % 3) * 395,
  positionY: 85 + Math.floor(i / 3) * 370, mergedIntoConceptId: null,
}));
const links = ["冷えると", "集まると", "降らせる", "集まって", "流れ込む"].map((label, i) => ({
  id: "link" + i, label, mapId: sid, sourceConceptId: "node" + i, targetConceptId: "node" + (i + 1),
}));
try {
  if ("listen" in server) await server.listen();
  const base = server.resolvedUrls!.local[0]!;
  const settings = browser.pages()[0]!;
  await settings.goto("chrome://settings/appearance");
  await settings.waitForFunction(() => typeof (globalThis as any).chrome?.settingsPrivate?.setDefaultZoom === "function");
  const measured = process.env.REVIEW_MEASURE_BASELINE === "1";
  const widths = [320, 390, 768, 1024, 1280, 1366, 1440, 1920];
  for (const { width, zoom } of widths.flatMap(width => [1, 1.25, 1.5, 2].map(zoom => ({ width, zoom })))) {
    const page = await browser.newPage();
    await page.addInitScript("globalThis.__name = fn => fn");
    await page.setViewportSize({ width, height: width === 1920 ? 920 : 768 });
    await settings.evaluate(z => (globalThis as any).chrome.settingsPrivate.setDefaultZoom(z), zoom);
    await page.bringToFront();
    page.setDefaultNavigationTimeout(45000);
    page.on("pageerror", e => console.log(e.message));
    let completed = false;
    let useLargeKitMap = false;
    const writes: string[] = [];

    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      const ok = (json: unknown) => route.fulfill({ json });
      if (route.request().method() !== "GET" && /\/(concepts|links|maps|completed-maps)\b/.test(path)) writes.push(path);
      if (path === "/api/me" && !route.request().headers().authorization) return route.fulfill({status:401,json:{}});
      if (path === "/api/me") return ok({ role: "learner", sessionId: sid, protocolKey, flowAvailable: true, runState: "RUNNING" });
      if (path.endsWith("/claim")) return ok({ clientId: sid, ownership: "OWNED", deviceGeneration: 1 });
      if (path.endsWith("/experiment-material")) return ok({ sbInstructions: "教材", kbInstructions: "教材", integrationInstructions: "教材" });
      if (path.endsWith("/flow")) return ok({
        session: { id: sid, protocolKey, status: completed ? "COMPLETED" : "NOT_STARTED", groupActivitySeconds: 900, integrationDeadlineMode: "manual_only", studyGroup: null },
        stages: [{ id: "00000000-0000-4000-8000-000000000201", sessionId: sid, stageType: "INTEGRATION_MAP", orderIndex: 3, status: completed ? "COMPLETED" : "IN_PROGRESS", startedAt: new Date().toISOString(), completedAt: completed ? new Date().toISOString() : null, mapId: "00000000-0000-4000-8000-000000000301" }],
        currentStage: null, nextStage: null, currentMapSubmitted: false, currentIntegrationMapExists: !completed, currentMapAutoSubmittedAt: null, serverNow: new Date().toISOString(),
      });
      if (path.endsWith("/completed-maps")) return ok({ maps: types.map(mapType => ({ mapType, status: "submitted" })) });
      if (path.includes("/completed-maps/")) {
        const mapType = path.split("/").pop();
        const mapConcepts = useLargeKitMap && mapType === "KB"
          ? concepts.map(item => item.id === "node5" ? { ...item, positionX: 1478, positionY: 1179 } : item)
          : concepts;
        return ok({ mapType, mapId: sid, concepts: mapConcepts, links });
      }
      return ok({ database: true, logSaved: true });
    });
    let lastHistory: unknown[] = [];
    async function stableLayout(name: string) {
      // Sample in the browser so that the assertion uses the exact frame that settled.
      const probe = await page.evaluateHandle(({ submitted, count }) => {
        const start = performance.now();
        let previous = "";
        let frames = 0;
        let fontsReady = false;
        void document.fonts.ready.then(() => { fontsReady = true; });
        const history: unknown[] = [];
        const visible = (element?: HTMLElement | null) => !!element &&
          element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          element.offsetWidth > 0 && element.offsetHeight > 0;
        function sample() {
          const card = document.querySelector<HTMLElement>(".session-card");
          const view = document.querySelector<HTMLElement>(".map-study-preview .concept-canvas-viewport");
          const canvas = view?.querySelector<HTMLElement>(".concept-canvas");
          const nodes = Array.from(canvas?.querySelectorAll<HTMLElement>(".concept-node") ?? []);
          const rect = (element?: HTMLElement | null) => {
            const box = element?.getBoundingClientRect();
            return box ? { width: box.width, height: box.height } : null;
          };
          const choices = Array.from(document.querySelectorAll(".completed-map-list > ul > li"),
            item => item.getBoundingClientRect().top);
          // These fixtures have no saved link positions. ConceptCanvas initially
          // reserves 150px per node until ResizeObserver reports its border box.
          // offsetHeight rounds to integer CSS pixels, unlike the inline height.
          const measuredHeight = Math.max(560, ...nodes.map(node =>
            parseFloat(node.style.top) + node.offsetHeight + 100));
          const height = parseFloat(canvas?.style.height ?? "");
          const scale = Number(canvas?.style.getPropertyValue("--reference-fit-zoom"));
          const ready = visible(card) && fontsReady && document.fonts.status === "loaded" &&
            (!submitted || (visible(view) && visible(canvas) && nodes.length === count &&
              nodes.every(visible) && scale > 0 && Math.abs(height - measuredHeight) < 1));
          const geometry = {
            effective: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth,
            card: rect(card), view: rect(view), canvas: rect(canvas), scale, height, measuredHeight,
            nodes: nodes.map(rect), row: Math.max(0, ...choices) - (choices[0] ?? 0),
          };
          const key = JSON.stringify(geometry);
          frames = ready ? (key === previous ? frames + 1 : 1) : 0;
          const ms = Math.round(performance.now() - start);
          if (previous !== key || frames === 1 || frames === 3) {
            if (history.length >= 24) history.splice(1, 1);
            history.push({ ms, ready, ...geometry });
          }
          previous = key;
          if (frames < 3) return false;
          const rounded = (box: ReturnType<typeof rect>) => box &&
            ({ width: Math.round(box.width), height: Math.round(box.height) });
          return {
            effective: geometry.effective, overflow: geometry.overflow, card: rounded(geometry.card),
            view: rounded(geometry.view), node: rounded(geometry.nodes[0]), row: geometry.row,
            settledMs: ms, scale, canvas: geometry.canvas, history,
          };
        }
        return { sample, history };
      }, { submitted: name.startsWith("submitted-"), count: concepts.length });
      try {
        const result = await page.waitForFunction(p => p.sample(), probe, { polling: "raf", timeout: 5000 });
        const stats = await result.jsonValue();
        assert.ok(stats);
        const { history, ...measurement } = stats;
        lastHistory = history;
        return { ...measurement, first: history[0] };
      } catch (error) {
        lastHistory = await probe.evaluate(p => p.history);
        console.error("Layout did not settle:", name);
        throw error;
      } finally {
        await probe.dispose();
      }
    }
    async function snapshot(name: string) {
      const stats = await stableLayout(name);
      console.log(JSON.stringify({name, width, zoom, ...stats}));
      if (!measured) {
        assert.ok(stats.overflow <= 1, `${name}: ${width}/${zoom} horizontal overflow ${stats.overflow}`);
        assert.ok(stats.card);
        if (name === "intro" && stats.effective >= 1200) assert.equal(stats.card.width, 1120);
        if (name !== "intro" && stats.effective >= 960) assert.ok(stats.card.width >= stats.effective * 0.85 || stats.card.width === 1640);
        if (name === "complete" && stats.effective >= 960) assert.ok(stats.row <= 1, "desktop map choices form a single row");
        if (name.startsWith("submitted-")) {
          assert.ok(stats.view && stats.node && stats.view.width >= stats.card.width - 54);
          if (width === 1920 && zoom === 1) assert.ok(stats.node.width >= 180);
        }
      }
      if (process.env.REVIEW_CAPTURE && [320, 390, 1366, 1920].includes(width) && [1, 2].includes(zoom))
        await page.screenshot({ path: `${process.env.REVIEW_CAPTURE}-${name}-${width}-${zoom * 100}.png`, fullPage: true });
    }
    async function review() {
      await page.goto(base);
      await page.evaluate(() => sessionStorage.setItem("stage1-access-token", "TEST_ONLY_SYNTHETIC_CODE_1234567890"));
      await page.goto(new URL("sessions/" + sid, base).href);
      await page.getByText("活動の案内", { exact: true }).waitFor({timeout:6500}).catch(async e=>{console.log(await page.locator("body").innerText());throw e});
      await page.waitForFunction(([physical, factor]) => Math.abs(devicePixelRatio - factor) < 0.03 && Math.abs(innerWidth - physical / factor) < 1.1, [width, zoom]);
      await snapshot("intro");
      completed = true;
      await page.reload();
      await page.getByRole("button", { name: "Scratch-Buildを開く" }).waitFor();
      await expect(page.getByRole("heading", { name: "活動が完了しました。", exact: true })).toBeVisible();
      await expect(page.getByText("研究者の指示をお待ちください。", { exact: true })).toBeVisible();
      await snapshot("complete");
      await page.getByRole("button", { name: "Scratch-Buildを開く" }).click();
      const preview = page.locator(".map-study-preview");
      await snapshot("submitted-PRIOR");
      await preview.locator(".concept-node").first().waitFor();
      await preview.getByRole("button", { name: /を拡大/ }).click();
      await expect(preview.getByText("110%")).toBeVisible();
      await preview.getByText("全体表示").click();
      await expect(preview.getByText("100%")).toBeVisible();
      for (const [name, type] of [["Kit-Build", "KB"], ["統合マップ", "INTEGRATION"]]) {
        await page.getByRole("button", { name: name + "を開く" }).click();
        await expect(page.getByRole("region", { name: name + "（読み取り専用）" })).toBeVisible();
        await expect(preview.locator(".concept-node")).toHaveCount(6);
        await expect(preview.getByRole("button", { name: /追加|編集|削除|提出/ })).toHaveCount(0);
        await snapshot("submitted-" + type);
      }
      if (!measured && width === 1366 && zoom === 1) {
        useLargeKitMap = true;
        await page.getByRole("button", { name: "Kit-Buildを開く" }).click();
        await expect(page.getByRole("region", { name: "Kit-Build（読み取り専用）" })).toBeVisible();
        const viewport = preview.locator(".concept-canvas-viewport");
        const handle = preview.locator(".link-connector-handle.is-source").first();
        await expect(preview.locator(".concept-node").last()).toHaveCSS("left", "1478px");
        await stableLayout("submitted-large-KB");
        const height = await viewport.evaluate(node => node.getBoundingClientRect().height);
        const initial = await handle.evaluate(node => node.getBoundingClientRect().width);
        await preview.getByRole("button", { name: /を拡大/ }).click();
        assert.ok(await handle.evaluate(node => node.getBoundingClientRect().width) > initial * 1.05);
        await preview.getByRole("button", { name: /を縮小/ }).click();
        await preview.getByRole("button", { name: /を縮小/ }).click();
        assert.ok(await handle.evaluate(node => node.getBoundingClientRect().width) < initial * 0.95);
        await preview.getByRole("button", { name: "全体表示", exact: true }).click();
        const restored = await handle.evaluate(node => node.getBoundingClientRect().width);
        assert.ok(Math.abs(restored - initial) < 0.5, "Fit reset restores the initial endpoint size");
        assert.ok(Math.abs(await viewport.evaluate(node => node.getBoundingClientRect().height) - height) < 0.5,
          "Map zoom leaves the submitted map viewport height unchanged");
      }
      assert.deepEqual(writes, []);
    }
    try {
      await review();
    } catch (error) {
      console.error("Layout history:", width, zoom, JSON.stringify(lastHistory));
      const dir = await mkdtemp(join(process.env.RUNNER_TEMP ?? tmpdir(), "review-failure-"));
      const path = join(dir, 'width-' + width + '-' + zoom + '.png');
      await page.screenshot({ path, timeout: 5000 }).catch(e => console.error(e));
      console.error("Failure screenshot:", path);
      throw error;
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
  await rm(profile, { recursive: true, force: true });
}
