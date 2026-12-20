import { chromium } from "playwright";
import { createServer } from "vite";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const output = process.env.PRACTICE_SKIP_ZOOM_OUTPUT!;
await mkdir(output, { recursive: true });
const sid = "00000000-0000-4000-8000-000000000101";
const token = "TEST_ONLY_29B_ZOOM_TEST_01234567890123456";
const vite = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0, proxy: {} },
});
await vite.listen();
const base = vite.resolvedUrls!.local[0];
const records: object[] = [];
try {
  const context = await chromium.launchPersistentContext(
    join(output, "chrome-profile"),
    {
      channel: process.env.BROWSER_CHANNEL ?? "chrome",
      headless: true,
      viewport: { width: 1366, height: 900 },
    },
  );
  try {
    await context.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/experiment-status")
        return route.fulfill({ json: { state: "RUNNING" } });
      if (path === "/api/me")
        return route.fulfill({
          json: {
            role: "learner",
            sessionId: sid,
            protocolKey: "SBKB_INTEGRATION_V1",
            flowAvailable: true,
            runState: "RUNNING",
          },
        });
      if (path === "/api/experiment-client/claim")
        return route.fulfill({
          json: { clientId: sid, ownership: "OWNED", deviceGeneration: 1 },
        });
      if (path === "/api/experiment-material")
        return route.fulfill({
          json: {
            sbInstructions: "人工教材",
            kbInstructions: "人工教材",
            integrationInstructions: "人工教材",
          },
        });
      if (path.endsWith("/flow"))
        return route.fulfill({
          json: {
            session: {
              id: sid,
              status: "NOT_STARTED",
              protocolKey: "SBKB_INTEGRATION_V1",
              groupActivitySeconds: 900,
              integrationDeadlineMode: "manual_only",
              studyGroup: null,
            },
            practiceSkipAllowed: true,
            stages: [],
            currentStage: null,
            nextStage: null,
            currentMapSubmitted: false,
            currentIntegrationMapExists: false,
            currentMapAutoSubmittedAt: null,
            serverNow: new Date().toISOString(),
          },
        });
      if (path.endsWith("/delivery-status")) return route.fulfill({ json: {} });
      return route.fulfill({ status: 403, json: {} });
    });
    const settings = await context.newPage();
    await settings.goto(
      process.env.BROWSER_CHANNEL === "msedge"
        ? "edge://settings/appearance"
        : "chrome://settings/appearance",
    );
    await settings.waitForFunction(
      () =>
        typeof (globalThis as unknown as { chrome?: { settingsPrivate?: { setDefaultZoom?: (value: number) => void } } }).chrome?.settingsPrivate?.setDefaultZoom ===
        "function",
      {},
      { timeout: 10000 },
    );
    const page = await context.newPage();
    await page.goto(base);
    await page.evaluate(
      (t) => sessionStorage.setItem("stage1-access-token", t),
      token,
    );
    await page.goto(new URL("sessions/" + sid, base).href);
    await page
      .getByRole("button", { name: "セッションを開始", exact: true })
      .waitFor();
    for (const width of [320, 390, 768, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const zoom of [1, 1.25, 1.5, 2]) {
        await settings.evaluate(
          (value) =>
            (globalThis as unknown as { chrome: { settingsPrivate: { setDefaultZoom: (value: number) => void } } }).chrome.settingsPrivate.setDefaultZoom(value),
          zoom,
        );
        await page.bringToFront();
        await page.waitForFunction(
          (z) => Math.abs(devicePixelRatio - z) < 0.03,
          zoom,
          { timeout: 5000 },
        );
        const command = page.getByLabel("操作コード", { exact: true });
        assert.equal(await command.count(), 0);
        const menu = page.getByRole("button", {name:"操作メニュー",exact:true});
        assert.equal(await menu.count(),1);
        await page.evaluate(()=>window.scrollTo(0,0));
        const menuGeometry = await menu.evaluate(el=>{
          const r=el.getBoundingClientRect();
          return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,viewport:innerWidth,viewportHeight:innerHeight};
        });
        assert.ok(menuGeometry.left >= 0 && menuGeometry.right <= menuGeometry.viewport + 1, "Menu is outside initial viewport");
        await menu.click();
        await page.getByRole("button",{name:"コマンド入力",exact:true}).click();
        await command.waitFor();
        const form = await page
          .locator(".learner-commands form")
          .evaluate((el) => ({
            width: innerWidth,
            scroll: document.documentElement.scrollWidth,
            formWidth: el.getBoundingClientRect().width,
            dpr: devicePixelRatio,
            focused: el.querySelector("input") === document.activeElement,
          }));
        await command.fill("skip-practice");
        await command.press("Enter");
        const dlg = page.getByRole("dialog", {
          name: "操作練習をスキップしますか？",
        });
        await dlg.waitFor();
        const dialog = await dlg.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            viewport: innerWidth,
            viewportHeight: innerHeight,
            focused: document.activeElement?.textContent,
          };
        });
        await page.screenshot({
          path: join(
            output,
            "zoom-" + width + "-" + Math.round(zoom * 100) + ".png",
          ),
          fullPage: true,
        });
        await page.keyboard.press("Escape");
        await dlg.waitFor({ state: "hidden" });
        records.push({
          width,
          zoom,
          menuGeometry,
          form,
          dialog,
          overflow: form.scroll > form.width + 1,
          dialogFits:
            dialog.left >= 0 &&
            dialog.right <= dialog.viewport + 1 &&
            dialog.top >= 0 &&
            dialog.bottom <= dialog.viewportHeight + 1,
        });
        await writeFile(
          join(output, "zoom-results.json"),
          JSON.stringify(records, null, 2),
        );
      }
    }
  } finally {
    await context.close();
  }
} finally {
  await vite.close();
}
