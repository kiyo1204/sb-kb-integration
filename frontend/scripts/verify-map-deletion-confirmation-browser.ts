// Artificial API fixture for the map-element confirmation. Use the shared browser lock.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";

const output = process.env.MAP_DELETION_OUTPUT;
assert.ok(output);
await mkdir(output);
const before = process.env.MAP_DELETION_BASELINE === "1";
const channel = process.env.BROWSER_CHANNEL ?? "chrome";
const site = await createServer({
  root: process.env.MAP_DELETION_FRONTEND,
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0 },
});
await site.listen();

const uuid = (index: number) => "00000000-0000-4000-8000-" + String(index).padStart(12, "0");
const [sid, mapId, stageId, a, b, c, isolated, ab, ac, kitId] = Array.from({ length: 10 }, (_, i) => uuid(i + 1));
const protocolKey = "SBKB_INTEGRATION_V1";
const now = new Date().toISOString();
const concept = (id: string, label: string, positionX: number, positionY: number) => ({ id, label, mapId, positionX, positionY });
const link = (id: string, sourceConceptId: string, targetConceptId: string, label: string) =>
  ({ id, sourceConceptId, targetConceptId, label, mapId, labelPositionX: null, labelPositionY: null });
const initial = () => ({
  concepts: [concept(a, "光合成", 60, 100), concept(b, "光", 380, 130), concept(c, "水", 380, 320),
    concept(isolated, "独立した概念", 350, 525)],
  links: [link(ab, a, b, "必要とする"), link(ac, a, c, "取り込む")],
});

try {
  const context = await chromium.launchPersistentContext(join(output, "profile"), {
    channel, headless: true, viewport: { width: 1366, height: 900 },
    ...(process.env.MAP_DELETION_RECORD === "1" ? { recordVideo: { dir: join(output, "video"), size: { width: 1366, height: 900 } } } : {}),
  });
  try {
    const settings = await context.newPage();
    await settings.goto(channel === "msedge" ? "edge://settings/appearance" : "chrome://settings/appearance");
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(45000);
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("map-deletion-test-started")) {
        sessionStorage.setItem("stage1-access-token", "TEST_ONLY_MAP_DELETION");
        sessionStorage.setItem("map-deletion-test-started", "1");
      }
    });
    let graph = initial();
    let submitted = false;
    let type: "PRIOR" | "INTEGRATION" = "INTEGRATION";
    let refuse = false;
    let release: (() => void) | undefined;
    let gate: Promise<void> | undefined;
    const deletes: string[] = [];
    const submissions: string[] = [];
    const cancelled: string[] = [];
    let checkpoint: ReturnType<typeof initial> | null = null;
    let redo: ReturnType<typeof initial> | null = null;
    const historyState = () => ({
      status: "AVAILABLE", canUndo: checkpoint !== null, canRedo: redo !== null, sequenceNumber: 1,
      undoOperation: checkpoint && { operationType: "DELETE_LINK" },
      redoOperation: redo && { operationType: "DELETE_LINK" },
    });
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/api/maps/" + mapId + "/submit" && request.method() === "POST") {
        submissions.push(path);
        return route.fulfill({ status: 409, json: { error: "unexpected_submit_during_deletion" } });
      }
      if (request.method() === "DELETE") {
        deletes.push(path);
        await gate;
        if (refuse) return route.fulfill({ status: 400, json: { message: "人工データの削除を拒否しました。" } });
        const id = path.split("/").at(-1);
        checkpoint = structuredClone(graph);
        redo = null;
        graph.concepts = graph.concepts.filter(item => item.id !== id);
        graph.links = graph.links.filter(item => item.id !== id && item.sourceConceptId !== id && item.targetConceptId !== id);
        return route.fulfill({ json: { id } });
      }
      if (path.includes("/operation-cancellations/")) cancelled.push(path);
      if (path.endsWith("/undo-redo") && request.method() === "POST") {
        const { action } = request.postDataJSON();
        if (action === "UNDO" && checkpoint) { redo = graph; graph = checkpoint; checkpoint = null; }
        else if (action === "REDO" && redo) { checkpoint = graph; graph = redo; redo = null; }
        return route.fulfill({ json: { state: historyState() } });
      }
      const stage = { id: stageId, sessionId: sid, mapId, stageType: type === "PRIOR" ? "PRIOR_MAP" : "INTEGRATION_MAP",
        status: "IN_PROGRESS", startedAt: now, orderIndex: 3 };
      return route.fulfill({ json: path === "/api/me" ? {
          role: "learner", sessionId: sid, kitId, protocolKey, flowAvailable: true, runState: "RUNNING", runKind: "normal",
        }
        : path.endsWith("/claim") ? { clientId: uuid(11), ownership: "OWNED", deviceGeneration: 1 }
        : path === "/api/experiment-material" ? {
          sbInstructions: "人工のSB課題", kbInstructions: "人工のKB課題", integrationInstructions: "人工の統合課題",
        }
        : path.endsWith("/delivery-status") ? { clientReported: [], serverVerified: [] }
        : path.endsWith("/events") ? { logSaved: true, eventId: uuid(12), sequenceNumber: "1" }
        : path.endsWith("/flow") ? { session: { id: sid, protocolKey, status: "IN_PROGRESS", integrationDeadlineMode: "manual_only" },
          serverNow: now, currentStage: stage, stages: [stage], currentMapSubmitted: submitted, currentIntegrationMapExists: true }
        : path.endsWith("/access") ? { allowed: true, serverNow: now, expiresAt: null }
        : path.endsWith("/undo-redo") ? historyState()
        : path === "/api/maps/" + mapId ? { id: mapId, type, status: submitted ? "SUBMITTED" : "DRAFT",
          submittedAt: submitted ? now : null, createdAt: now, sessionId: sid, sessionStageId: stageId,
          sessionStageStatus: "IN_PROGRESS", sessionProtocolKey: protocolKey, kitDefinitionId: kitId, basedOnMapId: null,
          ...graph, kitConcepts: [], kitLinks: [], integrationNodeColorMode: "by_origin" }
        : { logSaved: true } });
    });
    const url = new URL("/maps/" + mapId, site.resolvedUrls!.local[0]!).href;
    const node = (id: string) => page.locator('[data-concept-id="' + id + '"]');
    const drawer = page.locator(".map-editor-drawer");
    const submit = page.getByRole("button", { name: "最終提出", exact: true });
    const conceptButton = drawer.getByRole("button", { name: "削除", exact: true });
    const linkButton = drawer.getByRole("button", { name: "リンクを削除", exact: true });
    const dialog = (noun: string) => page.getByRole("dialog", { name: noun + "を削除しますか？", exact: true });
    const confirm = (noun: string) => dialog(noun).getByRole("button", { name: "削除する", exact: true });
    const cancel = (noun: string) => dialog(noun).getByRole("button", { name: "キャンセル", exact: true });
    const edge = (id: string) => page.getByRole("button", { name: new RegExp("^リンク " + id + ":") });
    const report: Array<Record<string, unknown>> = [];
    await page.goto(url);
    await expect(node(a)).toBeVisible({ timeout: 30_000 });
    if (before) {
      await node(a).press("Enter");
      await expect(conceptButton).toBeVisible();
      await page.screenshot({ path: join(output, "concept-editor.png") });
      const request = page.waitForEvent("dialog");
      const click = conceptButton.click();
      const oldDialog = await request;
      report.push({ concept: oldDialog.message(), type: oldDialog.type() });
      await oldDialog.dismiss();
      await click;
      await drawer.locator(".map-editor-drawer-heading button").click();
      await edge(ab).press("Enter");
      await expect(linkButton).toBeVisible();
      await page.screenshot({ path: join(output, "link-editor.png") });
      const linkRequest = page.waitForEvent("dialog");
      const linkClick = linkButton.click();
      const oldLink = await linkRequest;
      report.push({ link: oldLink.message(), type: oldLink.type() });
      await oldLink.dismiss();
      await linkClick;
      assert.deepEqual(deletes, []);
    } else {
      await expect(submit).toBeEnabled();
      for (const width of [1366, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        for (const zoom of [1, 1.5, 2]) {
          await settings.evaluate(value => {
            (globalThis as unknown as { chrome: { settingsPrivate: { setDefaultZoom(value: number): void } } }).chrome.settingsPrivate.setDefaultZoom(value);
          }, zoom);
          await page.bringToFront();
          await page.waitForFunction(value => Math.abs(devicePixelRatio - value) < 0.03, zoom);
          await node(a).press("Enter");
          await conceptButton.click();
          await expect(cancel("概念")).toBeFocused();
          await expect(submit).toBeDisabled();
          await submit.evaluate((button) => button.focus());
          await expect(cancel("概念")).toBeFocused();
          await page.keyboard.press("Control+Alt+k");
          await expect(page.locator(".learner-commands")).toHaveCount(0);
          await expect(cancel("概念")).toBeFocused();
          if (width === 1366 && zoom === 1) {
            const submitPosition = await submit.boundingBox();
            assert.ok(submitPosition);
            await page.mouse.click(submitPosition.x + submitPosition.width / 2, submitPosition.y + submitPosition.height / 2);
            await expect(dialog("概念")).toBeVisible();
          }
          assert.deepEqual(submissions, []);
          await expect(dialog("概念")).toContainText("『光合成』を削除します。");
          await expect(dialog("概念")).toContainText("2件のリンクも削除されます。");
          const dimensions = await dialog("概念").evaluate(element => {
            const box = element.getBoundingClientRect();
            const title = element.querySelector("h2")!.getBoundingClientRect();
            return { innerWidth, innerHeight, left: box.left, right: box.right, top: box.top,
              bottom: box.bottom, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
              scrollTop: element.scrollTop, titleTop: title.top, titleBottom: title.bottom };
          });
          assert.ok(dimensions.left >= 0 && dimensions.right <= dimensions.innerWidth);
          assert.ok(dimensions.top >= 0 && dimensions.bottom <= dimensions.innerHeight);
          assert.equal(dimensions.scrollWidth, dimensions.clientWidth);
          assert.equal(dimensions.scrollTop, 0);
          assert.ok(dimensions.titleTop >= dimensions.top && dimensions.titleBottom <= dimensions.bottom);
          assert.deepEqual(deletes, []);
          await page.screenshot({ path: join(output, "concept-" + width + "-" + zoom + ".png") });
          await page.keyboard.press("Escape");
          await expect(dialog("概念")).toHaveCount(0);
          await expect(conceptButton).toBeFocused();
          await page.keyboard.press("Control+Alt+k");
          await expect(page.getByRole("textbox", { name: "操作コード", exact: true })).toBeFocused();
          await page.keyboard.press("Escape");
          await expect(conceptButton).toBeFocused();
          await drawer.locator(".map-editor-drawer-heading button").click();
          report.push({ width, zoom, measuredZoom: await page.evaluate(() => devicePixelRatio), ...dimensions });
        }
      }
      await settings.evaluate(() => {
        (globalThis as unknown as { chrome: { settingsPrivate: { setDefaultZoom(value: number): void } } }).chrome.settingsPrivate.setDefaultZoom(1);
      });
      await page.setViewportSize({ width: 1366, height: 900 });
      await page.waitForFunction(() => devicePixelRatio === 1);
      await node(isolated).press("Enter");
      await conceptButton.click();
      await expect(dialog("概念")).not.toContainText("件のリンク");
      await expect(dialog("概念")).toContainText("接続されているリンクはありません（0件）。");
      await cancel("概念").click();
      await drawer.locator(".map-editor-drawer-heading button").click();
      await edge(ab).press("Enter");
      await linkButton.click();
      await expect(dialog("リンク")).toContainText("光合成 → 必要とする → 光");
      await page.screenshot({ path: join(output, "link-confirm.png") });
      await cancel("リンク").click();
      await expect(linkButton).toBeFocused();
      assert.deepEqual(graph, initial());
      refuse = true;
      await linkButton.click();
      await confirm("リンク").click();
      await expect(dialog("リンク").getByRole("alert")).toHaveText("人工データの削除を拒否しました。");
      await expect(cancel("リンク")).toBeFocused();
      assert.deepEqual(graph, initial());
      assert.equal(deletes.length, 1);
      refuse = false;
      gate = new Promise<void>(resolve => { release = resolve; });
      await confirm("リンク").dblclick();
      await expect(dialog("リンク").getByRole("status")).toHaveText("処理中…");
      await expect(cancel("リンク")).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(dialog("リンク")).toBeVisible();
      assert.equal(deletes.length, 2);
      release!();
      await expect(dialog("リンク")).toHaveCount(0);
      assert.deepEqual(graph.links.map(({ id }) => id), [ac]);
      const undo = page.getByRole("button", { name: "元に戻す", exact: true });
      const redoButton = page.getByRole("button", { name: "やり直す", exact: true });
      await undo.click();
      await expect(edge(ab)).toHaveCount(1);
      assert.deepEqual(graph, initial());
      await redoButton.click();
      await expect(edge(ab)).toHaveCount(0);
      assert.deepEqual(graph.links.map(({ id }) => id), [ac]);
      assert.equal(deletes.length, 2);
      type = "PRIOR";
      graph = initial();
      await page.reload();
      await node(a).press("Enter");
      await conceptButton.click();
      await expect(dialog("概念")).toContainText("2件のリンクも削除されます。");
      await confirm("概念").click();
      await expect(node(a)).toHaveCount(0);
      assert.deepEqual(graph.links, []);
      assert.equal(deletes.length, 3);
      submitted = true;
      await page.reload();
      await expect(node(b)).toBeVisible();
      await expect(conceptButton).toHaveCount(0);
      await expect(linkButton).toHaveCount(0);
      await expect(page.locator("dialog.map-deletion-dialog")).toHaveCount(0);
      assert.deepEqual(submissions, []);
      report.push({ cancelled: cancelled.length, deletes: deletes.length, rejected: 1, successful: 2,
        submitRequestsDuringDeletion: submissions.length, noEditAfterSubmission: true });
    }
    await settings.close();
    const video = page.video();
    await page.close();
    await video?.saveAs(join(output, "delete-cancel.webm"));
    await writeFile(join(output, "results.json"), JSON.stringify(report, null, 2), { flag: "wx" });
    console.log("Map element deletion confirmation: PASS");
  } finally { await context.close(); }
} finally { await site.close(); }
