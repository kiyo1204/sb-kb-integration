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
    async function snapshot(name: string) {
      await page.evaluate(() => document.fonts.ready);
      const stats = await page.evaluate(() => {
        const box = (selector: string) => {
          const node = document.querySelector(selector);
          const rect = node?.getBoundingClientRect();
          return rect ? { width: Math.round(rect.width), height: Math.round(rect.height) } : null;
        };
        return {
          effective: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth,
          card: box(".session-card"), view: box(".concept-canvas-viewport"), node: box(".concept-node"),
          row: Math.max(0, ...Array.from(document.querySelectorAll(".completed-map-list > ul > li"),
            item => item.getBoundingClientRect().top)) - (document.querySelector(".completed-map-list > ul > li")?.getBoundingClientRect().top ?? 0),
        };
      });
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
    await page.goto(base);
    await page.evaluate(() => sessionStorage.setItem("stage1-access-token", "TEST_ONLY_SYNTHETIC_CODE_1234567890"));
    await page.goto(new URL("sessions/" + sid, base).href);
    await page.getByText("活動の案内", { exact: true }).waitFor({timeout:6500}).catch(async e=>{console.log(await page.locator("body").innerText());throw e});
    await page.waitForFunction(([physical, factor]) => Math.abs(devicePixelRatio - factor) < 0.03 && Math.abs(innerWidth - physical / factor) < 1.1, [width, zoom]);
    await snapshot("intro");
    completed = true;
    await page.reload();
    await page.getByRole("button", { name: "Scratch-Buildを開く" }).waitFor();
    await snapshot("complete");
    await page.getByRole("button", { name: "Scratch-Buildを開く" }).click();
    const preview = page.locator(".map-study-preview");
    await preview.locator(".concept-node").first().waitFor();
    await snapshot("submitted-PRIOR");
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
    await page.close();
  }
} finally {
  await browser.close();
  if ("close" in server) await server.close();
  else await new Promise<void>(resolve => server.httpServer.close(() => resolve()));
  await rm(profile, { recursive: true, force: true });
}
