// TEST ONLY. Uses the built app and browser-routed synthetic responses. No API server or DB.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Request } from "playwright";
import { expect } from "playwright/test";
import { preview } from "vite";
import { dragKitPart } from "./kit-drawer-drop-check";

import { dropReachableIntegrationCanvas, dropConceptAfterResize, verifyIntegrationPanelResize, integrationLayout, setIntegrationMaterialsOpen, verifyIntegrationBoardPanelLayout } from "./integration-panel-resize-check";
import type { IntegrationDisplaySettings } from "../src/integration-display-settings";

const output = process.env.INTEGRATION_KIT_DISPLAY_OUTPUT;
assert.ok(output && isAbsolute(output), "Provide a new absolute INTEGRATION_KIT_DISPLAY_OUTPUT");
await mkdir(output);
const site = await preview({ configFile: false, preview: { host: "127.0.0.1", port: 0 } });
const origin = site.resolvedUrls!.local[0]!;
const mockId = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const now = new Date().toISOString();
const legacy = { integrationKitDisplayMode: null, integrationNodeColorMode: null };
const cases = [
  { integrationKitDisplayMode: "kb_and_kit", integrationNodeColorMode: "by_origin" },
  { integrationKitDisplayMode: "kb_and_kit", integrationNodeColorMode: "uniform" },
  { integrationKitDisplayMode: "kit_only", integrationNodeColorMode: "by_origin" },
  { integrationKitDisplayMode: "kit_only", integrationNodeColorMode: "uniform" },
  legacy,
] as const satisfies ReadonlyArray<IntegrationDisplaySettings | typeof legacy>;

function dataset(index: number, settings: IntegrationDisplaySettings | typeof legacy, skipped = false, failKb = false,
  protocol = "SBKB_INTEGRATION_V1") {
  const sessionId = mockId(index * 100 + 1);
  const mapId = mockId(index * 100 + 2);
  const stage = {
    id: mockId(index * 100 + 3), sessionId, mapId, stageType: "INTEGRATION_MAP",
    status: "IN_PROGRESS", orderIndex: 3, startedAt: now, completedAt: null,
  };
  const concepts = [
    { id: mockId(index * 100 + 4), label: "人工概念A", positionX: 120, positionY: 92, createdAt: now, updatedAt: now },
    { id: mockId(index * 100 + 5), label: "人工概念B", positionX: 390, positionY: 260, createdAt: now, updatedAt: now },
  ];
  const links: Record<string, unknown>[] = [];
  const kitConcepts = [{ kitConceptItemId: mockId(index * 100 + 6), label: "人工のキット概念", imported: false }];
  const kitLinks = [{ kitLinkItemId: mockId(index * 100 + 7), label: "人工の関係語", used: false }];
  const session = {
    ...settings, id: sessionId, status: "IN_PROGRESS", startedAt: now, protocolKey: protocol,
    groupActivitySeconds: null, integrationDeadlineMode: "manual_only",
  };
  return {
    session, stage, skipped, failKb, token: "TEST_ONLY_KIT_DISPLAY_" + index,
    kb: 0, kbCompleted: 0, kbAborted: 0, sb: 0,
    linkHistory: { last: null as Record<string, unknown> | null, actions: [] as string[] },
    map: {
      id: mapId, type: "INTEGRATION", status: "DRAFT", title: null, submittedAt: null, createdAt: now,
      basedOnMapId: null, kitDefinitionId: mockId(9009), kitDefinitionName: "人工教材キット",
      sessionStageId: stage.id, sessionId, sessionStageStatus: "IN_PROGRESS",
      sessionProtocolKey: protocol, concepts, links, kitConcepts, kitLinks, availableKitDefinitions: [],
    },
  };
}

let browser: Browser | undefined;
const results: Record<string, unknown>[] = [];
const resize = process.argv.includes("--panel-resize");
const baseline = process.argv.includes("--resize-baseline");
const browserZoom = process.argv.includes("--resize-browser-zoom");
try {
  if (!browserZoom) browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
  let index = 0;
  const matrix = cases.flatMap((settings) => [320, 390, 768, 1366, 1920].map((width) => ({
    settings, width, skipped: false, failKb: false,
  }))).concat([
    { settings: legacy, width: 1366, skipped: true, failKb: false },
    { settings: cases[0], width: 390, skipped: true, failKb: false },
    { settings: cases[2], width: 390, skipped: true, failKb: false },
    { settings: cases[0], width: 1366, skipped: false, failKb: true },
  ]);
  const scenarios = [
    ...matrix.map((item) => ({ ...item, protocol: "SBKB_INTEGRATION_V1" })),
    { settings: legacy, width: 1366, skipped: false, failKb: false, protocol: "STAGE1_5" },
  ];
  for (const { settings, width, skipped, failKb, protocol } of scenarios) {
    index++;
    if (baseline && index !== 4) continue;
    if (resize && width !== 1366) continue;
    if (browserZoom && index !== 4) continue;
    const fixture = dataset(index, settings, skipped, failKb, protocol);
    const contextOptions = {
      viewport: { width, height: 900 },
      ...(resize && index === 4 && process.env.INTEGRATION_RESIZE_VIDEO === "1"
        ? { recordVideo: { dir: join(output, "video"), size: { width, height: 900 } } } : {}),
    };
    let context: BrowserContext;
    if (browserZoom) {
      const extension = join(output, "zoom-extension");
      await mkdir(extension);
      await writeFile(join(extension, "manifest.json"), JSON.stringify({
        manifest_version: 3, name: "Local integration resize zoom", version: "1",
        permissions: ["tabs"], background: { service_worker: "zoom.js" },
      }));
      await writeFile(join(extension, "zoom.js"), "chrome.runtime.onInstalled.addListener(() => {});");
      context = await chromium.launchPersistentContext(join(output, "zoom-profile"), {
        ...contextOptions, channel: "chromium", headless: true,
        args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension, "--disable-background-networking"],
      });
    } else {
      context = await browser!.newContext(contextOptions);
    }
    try {
      await context.addInitScript((token) => {
        if (!sessionStorage.getItem("stage1-access-token")) sessionStorage.setItem("stage1-access-token", token);
      }, fixture.token);
      const page = browserZoom ? context.pages()[0] ?? await context.newPage() : await context.newPage();
      let active = fixture;
      const kbFixtures = new WeakMap<Request, typeof fixture>();
      page.on("requestfinished", (request) => {
        const owner = kbFixtures.get(request);
        if (owner) owner.kbCompleted++;
      });
      page.on("requestfailed", (request) => {
        const owner = kbFixtures.get(request);
        if (owner && request.failure()?.errorText === "net::ERR_ABORTED") owner.kbAborted++;
      });
      const expectKbReads = async (owner: typeof fixture, expected: number) => {
        if (expected === 0) {
          assert.equal(owner.kb, 0);
          return;
        }
        // Authentication can remount the reference pane during the first paint.
        // Count the completed response separately from the aborted fetch.
        await expect.poll(() => ({
          completed: owner.kbCompleted,
          unsettled: owner.kb - owner.kbCompleted - owner.kbAborted,
        }), { message: "KB reference reads for case " + index }).toEqual({ completed: expected, unsettled: 0 });
        assert.ok(owner.kbAborted <= expected, "At most one reference cancellation per expected display.");
      };
      const editor = page.locator(".map-editor-page.is-integration");
      const materials = editor.getByRole("region", { name: "統合に使う資料" });
      const tabs = materials.getByRole("group", { name: "表示する資料" });
      const palette = materials.getByRole("region", { name: "キット一覧" });
      const reference = materials.getByRole("region", { name: "KB参照マップ" });
      const referenceButton = materials.getByRole("button", { name: "KBマップを参照", exact: true });
      const mapWrites: string[] = [];
      page.on("request", (request) => {
        if (request.method() !== "GET" && /^\/api\/(maps|concepts|links)\//.test(new URL(request.url()).pathname)) {
          mapWrites.push(request.method() + " " + new URL(request.url()).pathname);
        }
      });
      let layout = integrationLayout({ learner: true, protocol: active.map.sessionProtocolKey,
        status: active.map.status, deadlineRestore: false, submittedGraphUnverified: false });
      const openMaterials = async () => {
        if (layout === "board") {
          const board = page.locator(".learner-board");
          await expect(board).toHaveAttribute("data-kind", "INTEGRATION");
          if (await board.getAttribute("data-panel") !== "materials")
            await setIntegrationMaterialsOpen(page, materials, layout, true);
          await expect(materials).toBeVisible();
          return;
        }
        const open = materials.getByRole("button", { name: "資料を開く", exact: true });
        if (await open.isVisible()) await open.click();
      };

      await page.route("**/api/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const { map, session, stage } = active;
        const request = route.request();
        if (path === "/api/me") {
          assert.equal(request.headers().authorization, "Bearer " + active.token);
          return route.fulfill({ json: {
            role: "learner", sessionId: session.id, protocolKey: session.protocolKey, flowAvailable: true, runState: "RUNNING",
          } });
        }
        if (path === "/api/experiment-client/claim") return route.fulfill({ json: {
          clientId: mockId(8001), ownership: "OWNED", deviceGeneration: 1,
        } });
        if (path === "/api/experiment-status") return route.fulfill({ json: { state: "RUNNING" } });
        if (path === "/api/experiment-material") return route.fulfill({ json: {
          sbInstructions: "人工のSB課題", kbInstructions: "人工のKB課題", integrationInstructions: "人工の統合課題",
        } });
        if (path === "/api/sessions/" + session.id + "/flow") return route.fulfill({ json: {
          session, stages: [stage], currentStage: stage, nextStage: null, serverNow: now,
          kitBuildSkipped: active.skipped, currentIntegrationMapExists: true, currentMapSubmitted: false,
          currentMapAutoSubmittedAt: null,
        } });
        if (active.map.sessionProtocolKey === "STAGE1_5" &&
          (path.endsWith("/integration-prior-reference") || path.endsWith("/integration-kb-reference"))) {
          return route.fulfill({ status: 404, json: {} });
        }
        if (path.endsWith("/integration-prior-reference")) {
          active.sb++;
          return route.fulfill({ status: 500, json: {} });
        }
        if (path.endsWith("/integration-kb-reference")) {
          kbFixtures.set(request, active);
          active.kb++;
          if (active.failKb) return route.fulfill({ status: 503, json: {} });
          return route.fulfill({ json: { mapType: "KB", mapId: mockId(8005),
            concepts: [{ id: mockId(8006), label: "本人の人工KB", positionX: 80, positionY: 80, mergedIntoConceptId: null }],
            links: [],
          } });
        }
        if (path === "/api/maps/" + map.id) return route.fulfill({ json: map });
        if (path === "/api/maps/" + map.id + "/access") return route.fulfill({ json: { access: "ALLOWED" } });
        if (path === "/api/maps/" + map.id + "/undo-redo") {
          const history = active.linkHistory;
          const link = map.kitLinks[0];
          const state = () => {
            const operation = history.last ? { id: history.last.id, operationType: "ADD_LINK" } : null;
            return { mapId: map.id, status: "AVAILABLE", sequenceNumber: history.actions.length,
              canUndo: Boolean(operation && link.used), canRedo: Boolean(operation && !link.used),
              undoOperation: link.used ? operation : null, redoOperation: link.used ? null : operation, reason: null };
          };
          if (request.method() === "GET") return route.fulfill({ json: state() });
          const { action, expectedSequenceNumber } = request.postDataJSON();
          assert.equal(expectedSequenceNumber, history.actions.length);
          assert.equal(action, link.used ? "UNDO" : "REDO");
          assert.ok(history.last);
          history.actions.push(action);
          link.used = action === "REDO";
          if (link.used) map.links.push(history.last);
          else map.links.pop();
          return route.fulfill({ json: { state: state() } });
        }
        const item = map.kitConcepts[0];
        if (path === "/api/maps/" + map.id + "/kit-concepts/" + item.kitConceptItemId + "/import") {
          assert.equal(request.method(), "POST");
          const { positionX, positionY } = request.postDataJSON();
          const concept = { id: mockId(8007), mapId: map.id, kitConceptItemId: item.kitConceptItemId,
            label: item.label, positionX, positionY, createdAt: now, updatedAt: now };
          item.imported = true;
          map.concepts.push(concept);
          return route.fulfill({ status: 201, json: concept });
        }
        const link = map.kitLinks[0];
        if (path === "/api/maps/" + map.id + "/kit-links/" + link.kitLinkItemId + "/import") {
          assert.equal(request.method(), "POST");
          const { sourceConceptId, targetConceptId } = request.postDataJSON();
          const created = { id: mockId(8008), mapId: map.id, kitLinkItemId: link.kitLinkItemId,
            label: link.label, sourceConceptId, targetConceptId, createdAt: now, updatedAt: now };
          link.used = true;
          active.linkHistory.last = created;
          map.links.push(created);
          return route.fulfill({ status: 201, json: created });
        }
        if (path === "/api/links/" + mockId(8008) + "/position") {
          assert.equal(request.method(), "PATCH");
          const { labelPositionX, labelPositionY } = request.postDataJSON();
          assert.ok(Number.isFinite(labelPositionX) && Number.isFinite(labelPositionY));
          const savedLink = map.links.find(link => link.id === mockId(8008));
          assert.ok(savedLink, "position update must refer to an imported link");
          Object.assign(savedLink, { labelPositionX, labelPositionY });
          return route.fulfill({ json: { id: savedLink.id, mapId: map.id, labelPositionX, labelPositionY } });
        }
        return route.fulfill({ json: {} });
      });
      const go = () => page.goto(origin + "maps/" + active.map.id);
      const kitOnly = settings.integrationKitDisplayMode === "kit_only";
      const expectedReferenceText = skipped
        ? "Kit-Buildをスキップしたため、参照マップはありません。"
        : failKb ? "Kit-Buildマップを取得できませんでした。接続を確認してください。" : "本人の人工KB";
      const assertKitOnly = async () => {
        await expect(palette).toBeVisible();
        await expect(tabs).toHaveCount(0);
        await expect(reference).toHaveCount(0);
        await expect(referenceButton).toHaveCount(0);
      };

      await go();
      await expect(editor).toBeVisible();
      await openMaterials();
      if (protocol === "STAGE1_5") {
        // The old editable protocol retains the actual width separator and its keyboard/pointer checks.
        assert.equal(layout, "legacy");
        await expect(materials.getByRole("button", { name: "参照マップ", exact: true })).toBeVisible();
        await expect(materials.getByText("参照できる提出済みScratch-Buildマップがありません。", { exact: true })).toBeVisible();
        await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
        await expect(palette).toBeVisible();
        const before = JSON.stringify(fixture.map);
        const measurements = await verifyIntegrationPanelResize(page, materials, output, "legacy-" + index, async () => {
          await expect(materials.getByText("参照できる提出済みScratch-Buildマップがありません。", { exact: true })).toBeVisible();
          await expect(materials.getByText("参照できる提出済みKit-Buildマップがありません。", { exact: true })).toBeVisible();
        }, layout, "参照マップ");
        assert.equal(JSON.stringify(fixture.map), before);
        assert.deepEqual(mapWrites, []);
        results.push({ index, width, protocol, resizeMeasurements: measurements });
        continue;
      }
      if (kitOnly) {
        await assertKitOnly();
      } else {
        await expect(referenceButton).toBeVisible();
        await expect(reference.getByText(expectedReferenceText, { exact: true })).toBeVisible();
        await expect(materials.locator("input[type=range]")).toHaveCount(0);
        if (!skipped && !failKb) {
          await expect(reference.locator(".map-study-preview .concept-canvas-viewport"))
            .toHaveCSS("height", width > 720 ? "292px" : "240px");
        }
        await expectKbReads(fixture, skipped ? 0 : 1);
        await page.screenshot({ path: join(output, "reference-" + index + ".png"), fullPage: true });
        await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
        await expect(reference).toHaveCount(0);
      }

      if (baseline) {
        await page.screenshot({ path: join(output, "resize-before.png"), fullPage: true });
        continue;
      }
      if (browserZoom) {
        const handle = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
        if (layout === "legacy") {
          await handle.press("ArrowRight");
          await expect(handle).toHaveAttribute("aria-valuenow", "42");
        } else await verifyIntegrationBoardPanelLayout(page, materials);
        const initialWidth = (await materials.boundingBox())!.width;
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
        const measurements = [];
        for (const factor of [1.25, 1.5, 2, 1]) {
          const actual = await worker.evaluate(async (scale) => {
            const { tabs } = (globalThis as unknown as { chrome: { tabs: {
              query: (query: { active: true }) => Promise<{ id: number }[]>;
              setZoom: (id: number, zoom: number) => Promise<void>;
              getZoom: (id: number) => Promise<number>;
            } } }).chrome;
            const [tab] = await tabs.query({ active: true });
            await tabs.setZoom(tab.id, scale);
            return tabs.getZoom(tab.id);
          }, factor);
          assert.equal(actual, factor);
          await page.waitForFunction((scale) => Math.abs(devicePixelRatio - scale) < 0.02, factor);
          const geometry = await page.evaluate(() => ({
            width: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth,
          }));
          if (layout === "board") {
            await expect(materials.locator(".integration-materials-resize-handle")).toBeHidden();
            await expect(page.locator(".learner-board")).toHaveAttribute("data-panel", "materials");
          } else if (geometry.width <= 720) await expect(handle).toBeHidden();
          else await expect(handle).toHaveAttribute("aria-valuenow", "42");
          assert.equal(geometry.overflow, 0);
          measurements.push({ factor, ...geometry });
          await page.screenshot({ path: join(output, "zoom-" + factor + ".png"), fullPage: true });
        }
        if (layout === "legacy")
          await expect.poll(async () => (await materials.boundingBox())!.width).toBe(initialWidth);
        else await verifyIntegrationBoardPanelLayout(page, materials, [width]);
        assert.equal(mapWrites.length, 0);
        results.push({ browserZoom: measurements });
        continue;
      }
      let resizeMeasurements: Record<string, unknown>[] | undefined;
      if (resize) {
        const state = JSON.stringify(fixture.map);
        const writes = mapWrites.length;
        const saved = editor.getByRole("status").filter({ hasText: /^保存済み$/ });
        await expect(saved).toBeVisible();
        await expect(editor.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
        resizeMeasurements = await verifyIntegrationPanelResize(page, materials, output, String(index), kitOnly ? null : async () => {
          await expect(reference).toBeVisible();
          await expect(reference.getByText(expectedReferenceText, { exact: true })).toBeVisible();
          await expectKbReads(fixture, skipped ? 0 : 2);
        }, layout);
        await expect(saved).toBeVisible();
        await expect(editor.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
        assert.equal(JSON.stringify(fixture.map), state, "resizing must not change the server-side map fixture");
        assert.equal(mapWrites.length, writes, "resizing must not write a map or history");
        if (kitOnly) assert.equal(fixture.kb, 0);
        assert.equal(fixture.sb, 0);
      }

      await expect(materials.locator(".integration-materials-size")).toHaveCount(0);
      const paletteLimit = await palette.evaluate((element) => ({
        limit: getComputedStyle(element).maxHeight, height: element.getBoundingClientRect().height, viewport: innerHeight,
      }));
      if (layout === "board") {
        assert.equal(paletteLimit.limit, "none");
        assert.ok(paletteLimit.height >= 280, "the board retains a usable kit panel");
      } else {
        assert.ok(Math.abs(parseFloat(paletteLimit.limit) - (Math.min(paletteLimit.viewport * 0.46, 390) + 52)) <= 1,
          "the kit list receives the space released by the size control");
      }
      const search = palette.getByRole("searchbox", { name: "キット一覧を検索" });
      await search.fill("人工のキット概念");
      await expect(palette.locator(".kit-palette-part.is-link")).toHaveCount(0);
      await search.press("Escape");
      await expect(palette.locator(".kit-palette-part.is-link")).toHaveCount(1);
      const size = materials.getByRole("slider", { name: "資料の表示サイズ" });
      await expect(size).toHaveCount(0);
      if (layout === "board") {
        await verifyIntegrationBoardPanelLayout(page, materials, [width]);
      } else if (width > 720) {
        const handle = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
        await expect(handle).toBeVisible();
        await handle.press("ArrowRight");
        await expect(handle).toHaveAttribute("aria-valuenow", "42");
      } else {
        await materials.getByRole("button", { name: "資料を閉じる", exact: true }).click();
        await expect(palette).toBeHidden();
        await openMaterials();
        await expect(palette).toBeVisible();
      }
      const dimensions = await editor.locator(".has-integration-sources > .concept-canvas-viewport").boundingBox();
      assert.ok(dimensions?.width && dimensions.height);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await page.screenshot({ path: join(output, "kit-" + index + ".png"), fullPage: true });

      if (kitOnly && width === 1366 && !skipped) {
        const viewport = editor.locator(".has-integration-sources > .concept-canvas-viewport");
        const part = palette.locator(".kit-palette-part.is-concept");
        await part.scrollIntoViewIfNeeded();
        const frame = (await viewport.boundingBox())!;
        if (resize) {
          if (layout === "legacy") {
            const handle = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
            await handle.press("ArrowLeft");
            await handle.press("ArrowLeft");
          } else await verifyIntegrationBoardPanelLayout(page, materials, [width]);
          const zoom = editor.getByRole("group", { name: "マップの表示倍率" });
          await zoom.getByRole("button", { name: "マップを縮小" }).click();
          await zoom.getByRole("button", { name: "マップを縮小" }).click();
          await expect(zoom.locator('[aria-label="現在の倍率"]')).toHaveText("80%");
          const expected = await dropConceptAfterResize(page, viewport, part, layout);
          await expect(part).toBeDisabled();
          // A busy part is disabled before its import has completed.
          await expect(part).toHaveAttribute("data-part-state", "使用済み");
          const imported = fixture.map.concepts.find(concept => concept.id === mockId(8007));
          assert.ok(imported, "the imported concept must exist in the server-side fixture");
          assert.deepEqual({ positionX: imported.positionX, positionY: imported.positionY }, expected);
        } else if (layout === "board") {
          await dropReachableIntegrationCanvas(page, part);
        } else {
          await dragKitPart(page, part, { x: frame.x + frame.width - 95, y: frame.y + 118 });
        }
        await expect(part).toBeDisabled();
        const linkPart = palette.locator(".kit-palette-part.is-link");
        await linkPart.scrollIntoViewIfNeeded();
        const linkFrame = (await viewport.boundingBox())!;
        if (layout === "board") await dropReachableIntegrationCanvas(page, linkPart);
        else await dragKitPart(page, linkPart, { x: linkFrame.x + linkFrame.width - 95, y: linkFrame.y + 180 });
        const draft = viewport.locator(".link-connector.is-temporary");
        const draftPosition = await draft.evaluate(el => ({
          labelPositionX: parseFloat((el as HTMLElement).style.left),
          labelPositionY: parseFloat((el as HTMLElement).style.top),
        }));
        const nodes = viewport.locator(".concept-node");
        await draft.locator(".is-source").dragTo(nodes.first(), { targetPosition: { x: 20, y: 20 } });
        await draft.locator(".is-target").dragTo(nodes.nth(1), { targetPosition: { x: 20, y: 20 } });
        await expect(linkPart).toBeDisabled();
        // The palette is disabled while the graph mutation is still saving.
        await expect(linkPart).toHaveAttribute("data-part-state", "使用済み");
        await expect(draft).toHaveCount(0);
        await expect(editor.locator(".map-editor-save-status")).toHaveText("保存済み");
        assert.equal(fixture.map.kitLinks[0].used, true);
        assert.equal(fixture.map.links.length, 1);
        const saved = fixture.map.links[0];
        assert.equal(saved.id, mockId(8008));
        assert.deepEqual({ labelPositionX: saved.labelPositionX, labelPositionY: saved.labelPositionY }, draftPosition);
      }

      await page.reload();
      await expect(editor).toBeVisible();
      await openMaterials();
      if (resize) {
        if (layout === "legacy")
          await expect(materials.getByRole("separator", { name: "統合マップの資料幅を調整" })).toHaveAttribute("aria-valuenow", "41");
        else await verifyIntegrationBoardPanelLayout(page, materials, [width]);
        await expect(materials.locator("input[type=range]")).toHaveCount(0);
      }
      if (kitOnly) {
        await assertKitOnly();
        assert.equal(fixture.kb, 0);
        if (width === 1366 && !skipped) {
          await expect(palette.locator(".kit-palette-part.is-concept")).toBeDisabled();
          await expect(palette.locator(".kit-palette-part.is-link")).toBeDisabled();
          const savedLink = editor.locator(".link-connector:not(.is-temporary)");
          await expect(savedLink).toContainText("人工の関係語");
          const savedPosition = await savedLink.evaluate(el => ({
            labelPositionX: parseFloat((el as HTMLElement).style.left),
            labelPositionY: parseFloat((el as HTMLElement).style.top),
          }));
          const saved = fixture.map.links[0];
          assert.deepEqual(savedPosition, { labelPositionX: saved.labelPositionX, labelPositionY: saved.labelPositionY });
          await editor.getByRole("button", { name: "元に戻す", exact: true }).click();
          await expect(savedLink).toHaveCount(0);
          await expect(palette.locator(".kit-palette-part.is-link")).toBeEnabled();
          await editor.getByRole("button", { name: "やり直す", exact: true }).click();
          await expect(savedLink).toContainText("人工の関係語");
          await expect(palette.locator(".kit-palette-part.is-link")).toBeDisabled();
          assert.deepEqual(fixture.linkHistory.actions, ["UNDO", "REDO"]);
        }
      } else {
        await expect(reference).toBeVisible();
        await expect(reference.getByText(expectedReferenceText, { exact: true })).toBeVisible();
        await expectKbReads(fixture, skipped ? 0 : resize ? 3 : 2);
      }
      assert.equal(fixture.sb, 0);
      results.push({ index, width, settings, skipped, failKb, kb: fixture.kb, sb: fixture.sb,
        kbCompleted: fixture.kbCompleted, kbAborted: fixture.kbAborted,
        canvas: { width: dimensions.width, height: dimensions.height }, savedLink: fixture.map.links.length === 1,
        history: fixture.linkHistory.actions, ...(resizeMeasurements ? { resizeMeasurements } : {}) });

      if (kitOnly && width === 1920) {
        // A different participant/run is loaded in the same browser tab.
        active = dataset(101, cases[0]);
        layout = integrationLayout({ learner: true, protocol: active.map.sessionProtocolKey,
          status: active.map.status, deadlineRestore: false, submittedGraphUnverified: false });
        await page.evaluate((token) => sessionStorage.setItem("stage1-access-token", token), active.token);
        await go();
        await openMaterials();
        await expect(reference.getByText("本人の人工KB", { exact: true })).toBeVisible();
        await expect(materials.locator("input[type=range]")).toHaveCount(0);
        if (layout === "board") await verifyIntegrationBoardPanelLayout(page, materials, [width]);
        else await expect(materials.getByRole("separator")).toHaveAttribute("aria-valuenow", "41");
        await expectKbReads(active, 1);
        assert.equal(active.sb, 0);
        assert.equal(fixture.kb, 0);
      }
    } finally {
      await context.close();
    }
  }
  console.log(browserZoom ? "Integration panel browser zoom: 125%, 150%, 200%, 100% PASS" :
    baseline ? "Integration panel baseline captured" :
    (resize ? "Integration panel resize: " : "Integration kit display: ") + results.length + " conditions PASS");
} finally {
  await browser?.close();
  await new Promise<void>((done, fail) => site.httpServer.close((error) => error ? fail(error) : done()));
  await writeFile(join(output, "results.json"), JSON.stringify(results, null, 2));
}
