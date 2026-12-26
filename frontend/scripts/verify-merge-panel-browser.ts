// Synthetic API fixture. Run with the shared browser lock and an isolated proxy target.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";

const out = process.env.MERGE_TEST_OUTPUT;
assert.ok(out);
await mkdir(out, { recursive: true });
const baseline = process.env.MERGE_LAYOUT_BASELINE === "1";
const checkNames = process.env.MERGE_LAYOUT_CHECK_NAMES === "1";
const site = await createServer({ cacheDir: join(out, "vite-cache"), server: { host: "127.0.0.1", port: 0 } });
await site.listen();
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const [sid, mapId, stageId, a, b, linkId] = [1, 2, 3, 4, 5, 6].map(uuid);
  const protocolKey = "SBKB_INTEGRATION_V1";
  const now = new Date().toISOString();
  const stage = { id: stageId, sessionId: sid, mapId, stageType: "INTEGRATION_MAP", status: "IN_PROGRESS", startedAt: now, orderIndex: 3 };
  const concepts = [
    { id: a, mapId, label: "CO₂", positionX: 140, positionY: 200, hasKbKitOrigin: false },
    { id: b, mapId, label: "二酸化炭素", positionX: 530, positionY: 370, hasKbKitOrigin: true },
  ];
  const links = [{ id: linkId, mapId, label: "同じ意味", sourceConceptId: a, targetConceptId: b, labelPositionX: 390, labelPositionY: 310 }];
  await page.addInitScript(() => sessionStorage.setItem("stage1-access-token", "TEST_ONLY_MERGE_LAYOUT"));
  const graphWrites: string[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && /^\/api\/(?:maps|concepts|links)\//.test(path) &&
      !path.includes("/operation-cancellations/") && !path.endsWith("/events")) graphWrites.push(request.method() + " " + path);
    const json = path === "/api/me" ? { role: "learner", sessionId: sid, kitId: uuid(7) }
      : path.endsWith("/flow") ? { session: { id: sid, protocolKey, status: "IN_PROGRESS", integrationDeadlineMode: "manual_only" },
        serverNow: now, currentStage: stage, stages: [stage], currentMapSubmitted: false, currentIntegrationMapExists: true }
      : path.endsWith("/access") ? { allowed: true, serverNow: now, expiresAt: null }
      : path.endsWith("/undo-redo") ? { status: "AVAILABLE", canUndo: false, canRedo: false, sequenceNumber: 0 }
      : path === "/api/maps/" + mapId ? { id: mapId, type: "INTEGRATION", status: "DRAFT", submittedAt: null, createdAt: now,
        sessionId: sid, sessionStageId: stageId, sessionStageStatus: "IN_PROGRESS", sessionProtocolKey: protocolKey, kitDefinitionId: uuid(7), basedOnMapId: null,
        concepts, links, kitConcepts: [], kitLinks: [], integrationNodeColorMode: "by_origin" }
      : { logSaved: true };
    return route.fulfill({ json });
  });
  const openMap = () => page.goto(new URL("/maps/" + mapId, site.resolvedUrls!.local[0]!).href);
  await openMap();
  const board = page.locator(".learner-board");
  const toggle = board.locator("[data-opens=merge]");
  const merge = page.getByRole("region", { name: "概念をマージ", exact: true });
  const editor = page.locator(".map-editor-drawer");
  const add = page.getByRole("button", { name: "＋ 概念", exact: true });
  const viewport = board.locator(".has-integration-sources > .concept-canvas-viewport");
  const canvasState = () => viewport.evaluate((element) => ({
    rect: element.getBoundingClientRect().toJSON(),
    zoom: getComputedStyle(element.querySelector(".concept-canvas")!).zoom,
    scroll: [element.scrollLeft, element.scrollTop],
    positions: Array.from(element.querySelectorAll<HTMLElement>(".concept-node, .link-connector"),
      (node) => [node.style.left, node.style.top]),
  }));
  await toggle.click();
  await expect(merge).toBeVisible();
  await merge.getByLabel("概念A").selectOption(a);
  await merge.getByLabel("概念B").selectOption(b);
  const label = merge.getByLabel("統合後の名前");
  if (checkNames) await expect(label).toHaveValue(baseline ? "" : "CO₂");
  await page.screenshot({ path: join(out, "merge-name.png") });
  if (baseline) {
    await add.click();
    await editor.getByLabel("概念名").fill("未保存の入力");
    await toggle.click();
    await expect(editor).toBeVisible();
    await expect(merge).toBeHidden();
    await page.screenshot({ path: join(out, "merge-switch.png") });
  } else {
    await openMap();
    await toggle.click();
    await merge.getByLabel("概念B").selectOption(b);
    await merge.getByLabel("概念A").selectOption(a);
    if (checkNames) await expect(label).toHaveValue("二酸化炭素");
    await label.fill("編集した名前");
    await expect(label).toHaveValue("編集した名前");
    assert.deepEqual(graphWrites, []);

    for (const [name, show, input] of [
      ["add-concept", () => add.click(), "概念名"],
      ["add-link", () => page.getByRole("button", { name: "＋ リンク", exact: true }).click(), "リンク名"],
      ["edit-concept", () => board.locator("[data-concept-id='" + a + "']").press("Enter"), "概念名"],
      ["edit-link", () => board.locator(".concept-edge-hit-target").first().press("Enter"), "リンク名"],
    ] as const) {
      await show();
      await expect(editor).toBeVisible();
      await editor.getByLabel(input, { exact: true }).fill("未保存の入力");
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      const before = await canvasState();
      let prompt = "";
      page.once("dialog", async (dialog) => { prompt = dialog.message(); await dialog.dismiss(); });
      await toggle.click();
      assert.match(prompt, /未保存の入力/);
      await expect(editor.getByLabel(input, { exact: true })).toHaveValue("未保存の入力");
      await expect(merge).toBeHidden();
      page.once("dialog", (dialog) => dialog.accept());
      await toggle.click();
      await expect(editor).toBeHidden();
      await expect(merge).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      assert.deepEqual(await canvasState(), before);
      await page.screenshot({ path: join(out, "merge-switch-" + name + ".png") });
    }
    assert.deepEqual(graphWrites, []);
    console.log("Four drawer transitions (cancel/confirm, geometry and graph writes): PASS");
    if (checkNames) console.log("Merge name selection order: PASS");
  }
} finally {
  await browser.close();
  await site.close();
}
