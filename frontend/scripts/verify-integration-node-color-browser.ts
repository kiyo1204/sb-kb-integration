// TEST ONLY. The parent harness supplies a guarded mock API and an unused output path.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { preview } from "vite";

const base = process.env.API_BASE_URL!;
const output = process.env.NODE_COLOR_OUTPUT!;
assert.equal(new URL(base).hostname, "127.0.0.1");
assert.ok(output);
let input = "";
for await (const chunk of process.stdin) input += chunk;
function luminance(rgb: string) {
  const channels = rgb.match(/\d+/g)!.slice(0, 3).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}
const fixtures = JSON.parse(input) as {
  caseId: string;
  kitMode: string;
  colorMode: string | null;
  kbSkipped: boolean;
  code: string;
  headers: Record<string, string>;
  path: string;
  colored: string[];
  plain: string[];
  submitted: boolean;
}[];
const site = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: base } } },
});
try {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
  try {
    const evidence: unknown[] = [];
    for (const fixture of fixtures) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      try {
        const page = await context.newPage();
        const requests = { kb: 0, sb: 0 };
        const observedRequests: Array<{ keyHash: string; mapId: string; eventType: string; targetId?: string }> = [];
        // The existing test navigates/reloads and explicitly cancels editing.
        // Capture the request keys only, without recording credentials or event bodies.
        context.on("request", (request) => {
          if (request.method() !== "POST") return;
          const path = new URL(request.url()).pathname;
          const key = request.headers()["idempotency-key"];
          if (!key) return;
          const keyHash = createHash("sha256").update(key).digest("hex");
          if (path.endsWith("/events")) {
            const event = request.postDataJSON() as { mapId?: string; eventType: string };
            if (event.mapId) observedRequests.push({ keyHash, mapId: event.mapId, eventType: event.eventType });
          } else {
            const cancellation = path.match(/^\/api\/maps\/([^/]+)\/operation-cancellations\/([^/]+)(?:\/([^/]+))?$/);
            if (cancellation) observedRequests.push({ keyHash, mapId: cancellation[1]!, eventType: cancellation[2]!, targetId: cancellation[3] });
          }
        });

        page.on("request", (request) => {
          if (request.method() !== "GET") return;
          const path = new URL(request.url()).pathname;
          if (path.endsWith("/integration-kb-reference")) requests.kb++;
          if (path.endsWith("/integration-prior-reference")) requests.sb++;
        });
        await page.addInitScript((code) => {
          // Seed the first document only so logout and a full navigation can clear auth.
          if (sessionStorage.getItem("test-node-color-initialized")) return;
          sessionStorage.setItem("test-node-color-initialized", "1");
          sessionStorage.setItem("stage1-access-token", code);
        }, fixture.code);
        // Reuse the device registered by the real API fixture across browser reloads.
        await page.route("**/api/**", (route) => route.continue({
          headers: { ...route.request().headers(), ...fixture.headers },
        }));
        await page.goto(new URL(fixture.path, site.resolvedUrls!.local[0]).href);
        const node = (id: string) => page.locator(`[data-concept-id="${id}"]`);
        const byOrigin = fixture.colorMode === "by_origin";
        async function verifyColors() {
          const plain = node(fixture.plain[0]!);
          await expect(plain).toHaveCSS("background-color", "rgb(255, 255, 255)");
          const normalStyle = await plain.evaluate((element) => {
            const style = getComputedStyle(element);
            return { border: style.borderTopColor, shadow: style.boxShadow, ink: getComputedStyle(element.querySelector("h3")!).color };
          });
          for (const id of fixture.plain) {
            await expect(node(id)).toHaveCSS("background-color", "rgb(255, 255, 255)");
            await expect(node(id)).toHaveCSS("border-top-color", normalStyle.border);
          }
          for (const id of fixture.colored) {
            await expect(node(id)).toHaveCSS("background-color", byOrigin ? "rgb(255, 237, 213)" : "rgb(255, 255, 255)");
            await expect(node(id)).toHaveCSS("border-top-color", byOrigin ? "rgb(234, 88, 12)" : normalStyle.border);
            await expect(node(id)).toHaveCSS("box-shadow", normalStyle.shadow);
            await expect(node(id).locator("h3")).toHaveCSS("color", normalStyle.ink);
            const ink = luminance(normalStyle.ink);
            const fill = luminance(byOrigin ? "rgb(255, 237, 213)" : "rgb(255, 255, 255)");
            const contrast = (Math.max(ink, fill) + 0.05) / (Math.min(ink, fill) + 0.05);
            assert.ok(contrast >= 4.5, "Concept label contrast " + contrast);
          }
        }
        await verifyColors();
        const resizeHandle = page.getByRole("separator", { name: "統合マップの資料幅を調整" });
        if (fixture.submitted) {
          await expect(resizeHandle).toHaveCount(0);
        } else {
          const materials = page.getByRole("region", { name: "統合に使う資料" });
          const graph = () => page.locator(".has-integration-sources > .concept-canvas-viewport .concept-node")
            .evaluateAll(nodes => nodes.map(node => ({
              id: node.getAttribute("data-concept-id"),
              x: (node as HTMLElement).style.left,
              y: (node as HTMLElement).style.top,
            })));
          const before = await graph();
          const beforeWidth = (await materials.boundingBox())!.width;
          const writes: string[] = [];
          const trackWrite = (request: import("playwright").Request) => {
            if (request.method() !== "GET" && /^\/api\/(maps|concepts|links)\//.test(new URL(request.url()).pathname)) {
              writes.push(request.method());
            }
          };
          page.on("request", trackWrite);
          await resizeHandle.press("End");
          await expect.poll(async () => (await materials.boundingBox())!.width).toBeGreaterThan(beforeWidth);
          await verifyColors();
          await resizeHandle.press("Home");
          await expect.poll(async () => (await materials.boundingBox())!.width).toBeLessThan(beforeWidth);
          assert.deepEqual(await graph(), before);
          assert.deepEqual(writes, []);
          page.off("request", trackWrite);
        }
        if (!fixture.submitted) {
          const selected = node(fixture.colored[0]!);
          await selected.focus();
          await expect(selected).toBeFocused();
          await expect(selected).not.toHaveCSS("outline-style", "none");
          await page.keyboard.press("Enter");
          await expect(selected).toHaveCSS("background-color", "rgb(239, 246, 255)");
          await expect(selected).toHaveCSS("border-top-color", "rgb(29, 78, 216)");
          await page.getByRole("button", { name: "編集欄を閉じる" }).click();
          await expect(selected).not.toHaveClass(/is-editing/);
          await verifyColors();
          await page.reload();
          await verifyColors();

          const merge = page.getByRole("region", { name: "概念をマージ" });
          await merge.getByLabel("概念A").selectOption(fixture.colored[0]!);
          await merge.getByLabel("概念B").selectOption(fixture.plain[1]!);
          await expect(merge.getByLabel("概念A")).toHaveValue(fixture.colored[0]!);
          await expect(merge.getByLabel("概念B")).toHaveValue(fixture.plain[1]!);
          await verifyColors();
          await page.reload();
          await verifyColors();

          await resizeHandle.press("End");
          const id = fixture.colored[1]!;
          const dragged = node(id);
          const position = await dragged.evaluate((element) => (element as HTMLElement).style.left);
          await dragged.scrollIntoViewIfNeeded();
          const box = await dragged.boundingBox();
          assert.ok(box);
          const failedSave = "**/api/concepts/" + id + "/position";
          // Exercise the existing rejection UI without persisting the test drag.
          await page.route(failedSave, (route) => route.fulfill({ status: 400, json: { error: "invalid_position" } }));
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width / 2 - 28, box.y + box.height / 2 - 16, { steps: 4 });
          await expect(dragged).toHaveCSS("z-index", "2");
          await expect(dragged).toHaveCSS("background-color", byOrigin ? "rgb(255, 237, 213)" : "rgb(255, 255, 255)");
          await page.mouse.up();
          await expect(page.locator(".canvas-feedback")).toHaveAttribute("role", "alert");
          await expect(dragged).toHaveCSS("left", position);
          await page.unroute(failedSave);
          await page.reload();
          await verifyColors();
          const canvasZoom = page.getByRole("group", { name: "マップの表示倍率" });
          await canvasZoom.getByRole("button", { name: "全体表示", exact: true }).click();
          await page.keyboard.press("Alt+Shift+k");
          const command = page.getByRole("textbox", { name: "操作コード", exact: true });
          await command.fill("switch-code");
          const confirmation = page.waitForEvent("dialog");
          const requested = command.press("Enter");
          const dialog = await confirmation;
          assert.equal(dialog.type(), "confirm");
          assert.match(dialog.message(), /アクセスコードを切り替えますか/);
          await dialog.accept();
          await requested;
          const accessCode = page.locator("#home-access-code");
          await accessCode.fill(fixture.code);
          await accessCode.press("Enter");
          await page.getByRole("button", { name: "続ける", exact: true }).click();
          await page.waitForURL((url) => url.pathname === fixture.path);
          await verifyColors();
        }
        if (!fixture.submitted) {
          const materials = page.getByRole("region", { name: "統合に使う資料" });
          const kb = materials.getByRole("button", { name: "KBマップを参照", exact: true });
          const kit = materials.getByRole("button", { name: "キット一覧", exact: true });
          const kitOnly = fixture.kitMode === "kit_only";
          if (kitOnly) {
            await expect(kb).toHaveCount(0);
            await expect(materials.getByRole("group", { name: "表示する資料" })).toHaveCount(0);
            await expect(materials.locator(".kit-palette")).toBeVisible();
          } else {
            await expect(kb).toBeVisible();
            await kit.click();
            await expect(materials.locator(".kit-palette")).toBeVisible();
            await kb.click();
            if (fixture.kbSkipped) {
              await expect(materials.getByText("Kit-Buildをスキップしたため、参照マップはありません。", { exact: true })).toBeVisible();
              await expect(materials.locator(".map-study-preview")).toHaveCount(0);
            } else {
              const reference = materials.getByRole("region", { name: "本人が提出したKit-Buildマップ" });
              await expect(reference.locator(".is-read-only .concept-node")).toHaveCount(3);
              const zoom = reference.locator(".map-study-controls");
              await expect(zoom).toBeVisible();
              await zoom.getByRole("button", { name: "全体表示", exact: true }).click();
              await expect(zoom.getByText("100%", { exact: true })).toBeVisible();
            }
          }
          await page.setViewportSize({ width: 390, height: 844 });
          const show = materials.getByRole("button", { name: "資料を開く", exact: true });
          await show.click();
          await expect(materials.getByRole("button", { name: "資料を閉じる", exact: true })).toBeVisible();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
          await materials.getByRole("button", { name: "資料を閉じる", exact: true }).click();
          await page.setViewportSize({ width: 1440, height: 1000 });
        }
        assert.equal(requests.sb, 0);
        if (fixture.kitMode === "kit_only" || fixture.kbSkipped || fixture.submitted) assert.equal(requests.kb, 0);
        else assert.ok(requests.kb > 0);
        const phase = fixture.submitted ? "submitted" : "draft";
        evidence.push({ caseId: fixture.caseId, phase, ...requests, kitMode: fixture.kitMode, colorMode: fixture.colorMode, observedRequests });
        await page.screenshot({
          path: join(output, fixture.caseId + "-" + phase + ".png"),
          fullPage: true,
        });
      } finally {
        await context.close();
      }
    }
    await writeFile(join(output, (fixtures[0]?.submitted ? "submitted" : "draft") + "-browser.json"),
      JSON.stringify(evidence, null, 2), { flag: "wx" });
    console.log("Computed color, border, shadow, label, focus, selection, refresh and reference requests: " + fixtures.length + " views PASS");
  } finally {
    await browser.close();
  }
} finally {
  await new Promise<void>((done, fail) => site.httpServer.close((error) => error ? fail(error) : done()));
}
