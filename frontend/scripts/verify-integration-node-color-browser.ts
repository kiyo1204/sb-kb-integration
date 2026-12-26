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
  mergedResults: string[];
  submitted: boolean;
}[];
const browserMode = process.env.NODE_COLOR_BROWSER_MODE ?? "preservation";
assert.ok(browserMode === "preservation" || browserMode === "merge-interaction");
const interactionOnly = browserMode === "merge-interaction";
if (interactionOnly) assert.ok(fixtures.length === 1 && fixtures[0]?.caseId === "N-A" && !fixtures[0]?.submitted,
  "The separate interaction must run against the N-A editable fixture");
const site = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: base } } },
});
try {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
  try {
    const evidence: unknown[] = [];
    for (const fixture of fixtures) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        ... (interactionOnly && process.env.NODE_COLOR_RECORD_VIDEO === "1"
          ? { recordVideo: { dir: join(output, "video"), size: { width: 1440, height: 1000 } } } : {}),
      });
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
          const plain = node(fixture.plain.find(id => !fixture.mergedResults.includes(id))!);
          await expect(plain).toHaveCSS("background-color", "rgb(255, 255, 255)");
          const normalStyle = await plain.evaluate((element) => {
            const style = getComputedStyle(element);
            return { border: style.borderTopColor, shadow: style.boxShadow, ink: getComputedStyle(element.querySelector("h3")!).color };
          });
          assert.equal(fixture.mergedResults.length, 2);
          for (const id of fixture.plain) {
            const purple = byOrigin && fixture.mergedResults.includes(id);
            await expect(node(id)).toHaveCSS("background-color", purple ? "rgb(237, 233, 254)" : "rgb(255, 255, 255)");
            await expect(node(id)).toHaveCSS("border-top-color", purple ? "rgb(139, 92, 246)" : normalStyle.border);
            await expect(node(id)).toHaveCSS("box-shadow", normalStyle.shadow);
            await expect(node(id).locator("h3")).toHaveCSS("color", normalStyle.ink);
          }
          for (const id of fixture.colored) {
            const purple = byOrigin && fixture.mergedResults.includes(id);
            await expect(node(id)).toHaveCSS("background-color", purple ? "rgb(237, 233, 254)" : byOrigin ? "rgb(255, 237, 213)" : "rgb(255, 255, 255)");
            await expect(node(id)).toHaveCSS("border-top-color", purple ? "rgb(139, 92, 246)" : byOrigin ? "rgb(234, 88, 12)" : normalStyle.border);
            await expect(node(id)).toHaveCSS("box-shadow", normalStyle.shadow);
            await expect(node(id).locator("h3")).toHaveCSS("color", normalStyle.ink);
            const ink = luminance(normalStyle.ink);
            const fill = luminance(purple ? "rgb(237, 233, 254)" : byOrigin ? "rgb(255, 237, 213)" : "rgb(255, 255, 255)");
            const contrast = (Math.max(ink, fill) + 0.05) / (Math.min(ink, fill) + 0.05);
            assert.ok(contrast >= 4.5, "Concept label contrast " + contrast);
          }
        }
        // Wait for the map before choosing the layout. The route may still be loading.
        await verifyColors();
        const board = page.locator(".learner-board:visible");
        const boardMode = await board.count() > 0;
        const openPanel = async (panel: "materials" | "merge") => {
          if (!boardMode) return;
          const toggle = board.locator('[data-opens="' + panel + '"]');
          if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
          await expect(toggle).toHaveAttribute("aria-expanded", "true");
        };
        const closePanel = async () => {
          if (!boardMode) return;
          const toggle = board.locator("[data-opens][aria-expanded=true]");
          if (await toggle.count()) await toggle.click();
        };
        if (interactionOnly) {
          await openPanel("merge");
          const merge = page.getByRole("region", { name: "概念をマージ" });
          const graphForCancellation = () => page.locator(".has-integration-sources > .concept-canvas-viewport .concept-node")
            .evaluateAll(nodes => nodes.map(node => [node.getAttribute("data-concept-id"), (node as HTMLElement).style.left, (node as HTMLElement).style.top]));
          await merge.getByLabel("概念A").selectOption(fixture.mergedResults[1]!);
          await merge.getByLabel("概念B").selectOption(fixture.colored[2]!);
          await merge.getByLabel("統合後の名前").fill("再マージ表示確認");
          await page.screenshot({ path: join(output, "ui-candidates.png"), fullPage: true });
          // Declining confirmation must preserve the current graph and every color.
          const beforeCancel = await graphForCancellation();
          const graphWrites: Array<{ method: string; path: string }> = [];
          page.on("request", request => {
            const path = new URL(request.url()).pathname;
            if (request.method() !== "GET" && /^\/api\/(maps|concepts|links)\//.test(path) &&
                !path.includes("/operation-cancellations/")) graphWrites.push({ method: request.method(), path });
          });
          const cancelled = page.waitForResponse(response => new URL(response.url()).pathname ===
            "/api" + fixture.path + "/operation-cancellations/MERGE_CONCEPT");
          const cancel = page.waitForEvent("dialog");
          const cancelClick = merge.getByRole("button", { name: "マージ", exact: true }).click();
          await (await cancel).dismiss();
          await cancelClick;
          assert.ok((await cancelled).ok(), "Merge cancellation was recorded");
          assert.deepEqual(graphWrites, [], "Cancellation must not change the graph");
          assert.deepEqual(await graphForCancellation(), beforeCancel);
          await verifyColors();
          page.once("dialog", dialog => dialog.accept());
          await merge.getByRole("button", { name: "マージ", exact: true }).click();
          const mergedUi=page.locator(".concept-node").filter({has: page.getByRole("heading", {name:"再マージ表示確認",exact:true})});
          await expect(mergedUi).toHaveCSS("background-color", "rgb(237, 233, 254)");
          const resultId = await mergedUi.getAttribute("data-concept-id");
          assert.ok(resultId);
          assert.deepEqual(graphWrites, [{ method: "POST", path: "/api" + fixture.path + "/concepts/merge" }]);
          await expect(merge.getByRole("status")).toContainText("概念をマージしました");
          await page.screenshot({ path: join(output, "ui-remerged.png"), fullPage: true });
          await mergedUi.focus();
          await page.keyboard.press("Enter");
          await expect(mergedUi).toHaveCSS("background-color", "rgb(239, 246, 255)");
          await page.locator(".map-editor-drawer").getByRole("button", { name: "マージを解除", exact: true }).click();
          await page.getByRole("dialog", { name: "マージを解除", exact: true })
            .getByRole("button", { name: "解除を確定", exact: true }).click();
          await expect(mergedUi).toHaveCount(0);
          // Release renders the restored nodes before the history refresh unlocks the editor.
          // Do not sample the temporary read-only border as the editable reference color.
          const saveStatus = page.locator(".map-editor-save-status");
          await expect(saveStatus).toHaveAttribute("role", "status");
          await expect(saveStatus).toHaveText(/^保存済み$/);
          await expect(page.locator(".has-integration-sources > .concept-canvas-viewport .concept-canvas:not(.is-read-only)")).toHaveCount(1);
          await verifyColors();
          assert.deepEqual(graphWrites, [
            { method: "POST", path: "/api" + fixture.path + "/concepts/merge" },
            { method: "DELETE", path: "/api/concepts/" + resultId },
          ]);
          assert.deepEqual((await graphForCancellation()).sort(), beforeCancel.sort(),
            "Release restores each visible concept and its position");
          await page.screenshot({ path: join(output, "ui-released.png"), fullPage: true });
          evidence.push({ caseId: fixture.caseId, phase: "merge-interaction", ...requests, observedRequests, graphWrites });
          continue;
        }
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
          const beforeWidth = boardMode ? 0 : (await materials.boundingBox())!.width;
          const writes: string[] = [];
          const trackWrite = (request: import("playwright").Request) => {
            if (request.method() !== "GET" && /^\/api\/(maps|concepts|links)\//.test(new URL(request.url()).pathname)) {
              writes.push(request.method());
            }
          };
          page.on("request", trackWrite);
          // The real API matrix already compares persisted graph, history and
          // research events. Exercise the moved primary zoom before resizing.
          const primaryZoom = page.getByRole("group", { name: "マップの表示倍率", exact: true });
          await expect(page.locator(".learner-map-zoom-host > .concept-canvas-view-controls")).toHaveCount(1);
          await expect(primaryZoom.getByLabel("現在の倍率")).toHaveText("100%");
          await primaryZoom.getByRole("button", { name: "マップを縮小", exact: true }).click();
          await expect(primaryZoom.getByLabel("現在の倍率")).toHaveText("90%");
          await primaryZoom.getByRole("button", { name: "マップを拡大", exact: true }).click();
          await expect(primaryZoom.getByLabel("現在の倍率")).toHaveText("100%");
          assert.deepEqual(await graph(), before);
          assert.deepEqual(writes, []);
          if (boardMode) {
            await expect(resizeHandle).toHaveCount(0);
            await openPanel("materials");
            await expect(materials).toBeVisible();
            await verifyColors();
            await closePanel();
          } else {
            await resizeHandle.press("End");
            await expect.poll(async () => (await materials.boundingBox())!.width).toBeGreaterThan(beforeWidth);
            await verifyColors();
            await resizeHandle.press("Home");
            await expect.poll(async () => (await materials.boundingBox())!.width).toBeLessThan(beforeWidth);
          }
          assert.deepEqual(await graph(), before);
          assert.deepEqual(writes, []);
          page.off("request", trackWrite);
        }
        if (!fixture.submitted) {
          const selected = node(fixture.colored[0]!);
          await selected.focus();
          // Use keyboard navigation to test the visible keyboard focus indicator.
          await page.keyboard.press("Tab");
          await page.keyboard.press("Shift+Tab");
          await expect(selected).toBeFocused();
          await expect(selected).not.toHaveCSS("outline-style", "none");
          await page.keyboard.press("Enter");
          await expect(selected).toHaveCSS("background-color", "rgb(239, 246, 255)");
          await expect(selected).toHaveCSS("border-top-color", "rgb(29, 78, 216)");
          await expect(selected).not.toHaveCSS("box-shadow", "none");
          await page.getByRole("button", { name: "編集欄を閉じる" }).click();
          await expect(selected).not.toHaveClass(/is-editing/);
          await verifyColors();
          await page.reload();
          await verifyColors();

          await openPanel("merge");
          const merge = page.getByRole("region", { name: "概念をマージ" });
          await merge.getByLabel("概念A").selectOption(fixture.colored[0]!);
          await merge.getByLabel("概念B").selectOption(fixture.plain[1]!);
          await expect(merge.getByLabel("概念A")).toHaveValue(fixture.colored[0]!);
          await expect(merge.getByLabel("概念B")).toHaveValue(fixture.plain[1]!);
          await verifyColors();
          await page.reload();
          await verifyColors();


          if (boardMode) await closePanel();
          else await resizeHandle.press("End");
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
          await page.keyboard.press("Control+Alt+k");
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
          await expect(page).toHaveURL(new URL("/", site.resolvedUrls!.local[0]).href);
          await accessCode.fill(fixture.code);
          await accessCode.press("Enter");
          // Switching clears the old map URL. Reopen only after sign-in completes.
          await expect(accessCode).toHaveCount(0);
          await page.goto(new URL(fixture.path, site.resolvedUrls!.local[0]).href);
          await verifyColors();
        }
        if (!fixture.submitted) {
          await openPanel("materials");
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
              await expect(reference.locator(".is-merged-origin, .is-kb-kit-origin")).toHaveCount(0);
              const zoom = reference.locator(".map-study-controls");
              await expect(zoom).toBeVisible();
              await zoom.getByRole("button", { name: "全体表示", exact: true }).click();
              await expect(zoom.getByText("100%", { exact: true })).toBeVisible();
            }
          }
          await page.setViewportSize({ width: 390, height: 844 });
          if (boardMode) {
            await expect(materials).toBeVisible();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
            await closePanel();
            await openPanel("materials");
          } else {
          const show = materials.getByRole("button", { name: "資料を開く", exact: true });
          await show.click();
          await expect(materials.getByRole("button", { name: "資料を閉じる", exact: true })).toBeVisible();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
          await materials.getByRole("button", { name: "資料を閉じる", exact: true }).click();
          }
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
    console.log(interactionOnly
      ? "Merge interaction: one N-A cancellation, merge, release and restoration PASS"
      : "Computed color, border, shadow, label, focus, selection, refresh and reference requests: " + fixtures.length + " views PASS");
  } finally {
    await browser.close();
  }
} finally {
  await new Promise<void>((done, fail) => site.httpServer.close((error) => error ? fail(error) : done()));
}
