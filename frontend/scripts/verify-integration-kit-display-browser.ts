// TEST ONLY. Uses the built app and browser-routed synthetic responses. No API server or DB.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Browser, type Request } from "playwright";
import { expect } from "playwright/test";
import { preview } from "vite";
import { dragKitPart } from "./kit-drawer-drop-check";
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

function dataset(index: number, settings: IntegrationDisplaySettings | typeof legacy, skipped = false, failKb = false) {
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
    ...settings, id: sessionId, status: "IN_PROGRESS", startedAt: now, protocolKey: "SBKB_INTEGRATION_V1",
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
      sessionProtocolKey: "SBKB_INTEGRATION_V1", concepts, links, kitConcepts, kitLinks, availableKitDefinitions: [],
    },
  };
}

let browser: Browser | undefined;
const results: Record<string, unknown>[] = [];
try {
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
  let index = 0;
  const matrix = cases.flatMap((settings) => [320, 390, 768, 1366, 1920].map((width) => ({
    settings, width, skipped: false, failKb: false,
  }))).concat([
    { settings: legacy, width: 1366, skipped: true, failKb: false },
    { settings: cases[0], width: 390, skipped: true, failKb: false },
    { settings: cases[2], width: 390, skipped: true, failKb: false },
    { settings: cases[0], width: 1366, skipped: false, failKb: true },
  ]);
  for (const { settings, width, skipped, failKb } of matrix) {
    const fixture = dataset(++index, settings, skipped, failKb);
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      await context.addInitScript((token) => {
        if (!sessionStorage.getItem("stage1-access-token")) sessionStorage.setItem("stage1-access-token", token);
      }, fixture.token);
      const page = await context.newPage();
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
        })).toEqual({ completed: expected, unsettled: 0 });
        assert.ok(owner.kbAborted <= expected, "At most one reference cancellation per expected display.");
      };
      const editor = page.locator(".map-editor-page.is-integration");
      const materials = editor.getByRole("region", { name: "統合に使う資料" });
      const tabs = materials.getByRole("group", { name: "表示する資料" });
      const palette = materials.getByRole("region", { name: "キット一覧" });
      const reference = materials.getByRole("region", { name: "KB参照マップ" });
      const referenceButton = materials.getByRole("button", { name: "KBマップを参照", exact: true });
      const openMaterials = async () => {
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
        return route.fulfill({ json: {} });
      });
      const go = () => page.goto(origin + "maps/" + active.map.id);
      const kitOnly = settings.integrationKitDisplayMode === "kit_only";
      const assertKitOnly = async () => {
        await expect(palette).toBeVisible();
        await expect(tabs).toHaveCount(0);
        await expect(reference).toHaveCount(0);
        await expect(referenceButton).toHaveCount(0);
      };

      await go();
      await expect(editor).toBeVisible();
      await openMaterials();
      if (kitOnly) {
        await assertKitOnly();
      } else {
        await expect(referenceButton).toBeVisible();
        await expect(reference.getByText(skipped
          ? "Kit-Buildをスキップしたため、参照マップはありません。"
          : failKb ? "Kit-Buildマップを取得できませんでした。接続を確認してください。" : "本人の人工KB",
        { exact: true })).toBeVisible();
        await expectKbReads(fixture, skipped ? 0 : 1);
        await page.screenshot({ path: join(output, "reference-" + index + ".png"), fullPage: true });
        await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
        await expect(reference).toHaveCount(0);
      }

      const search = palette.getByRole("searchbox", { name: "キット一覧を検索" });
      await search.fill("人工のキット概念");
      await expect(palette.locator(".kit-palette-part.is-link")).toHaveCount(0);
      await search.press("Escape");
      await expect(palette.locator(".kit-palette-part.is-link")).toHaveCount(1);
      const size = materials.getByRole("slider", { name: "資料の表示サイズ" });
      if (width > 720) {
        await expect(size).toBeVisible();
        await size.press("ArrowRight");
        await expect(size).toHaveValue("3");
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
        await dragKitPart(page, part, { x: frame.x + frame.width - 95, y: frame.y + 118 });
        await expect(part).toBeDisabled();
        const linkPart = palette.locator(".kit-palette-part.is-link");
        await linkPart.scrollIntoViewIfNeeded();
        const linkFrame = (await viewport.boundingBox())!;
        await dragKitPart(page, linkPart, { x: linkFrame.x + linkFrame.width - 95, y: linkFrame.y + 180 });
        const draft = viewport.locator(".link-connector.is-temporary");
        const nodes = viewport.locator(".concept-node");
        await draft.locator(".is-source").dragTo(nodes.first(), { targetPosition: { x: 20, y: 20 } });
        await draft.locator(".is-target").dragTo(nodes.nth(1), { targetPosition: { x: 20, y: 20 } });
        await expect(linkPart).toBeDisabled();
      }

      await page.reload();
      await expect(editor).toBeVisible();
      await openMaterials();
      if (kitOnly) {
        await assertKitOnly();
        assert.equal(fixture.kb, 0);
        if (width === 1366 && !skipped) {
          await expect(palette.locator(".kit-palette-part.is-concept")).toBeDisabled();
          await expect(palette.locator(".kit-palette-part.is-link")).toBeDisabled();
          const savedLink = editor.locator(".link-connector:not(.is-temporary)");
          await expect(savedLink).toContainText("人工の関係語");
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
        await expect(reference.getByText(skipped
          ? "Kit-Buildをスキップしたため、参照マップはありません。"
          : failKb ? "Kit-Buildマップを取得できませんでした。接続を確認してください。" : "本人の人工KB",
        { exact: true })).toBeVisible();
        await expectKbReads(fixture, skipped ? 0 : 2);
      }
      assert.equal(fixture.sb, 0);
      results.push({ index, width, settings, skipped, failKb, kb: fixture.kb, sb: fixture.sb,
        kbCompleted: fixture.kbCompleted, kbAborted: fixture.kbAborted,
        canvas: { width: dimensions.width, height: dimensions.height }, savedLink: fixture.map.links.length === 1,
        history: fixture.linkHistory.actions });

      if (kitOnly && width === 1920) {
        // A different participant/run is loaded in the same browser tab.
        active = dataset(101, cases[0]);
        await page.evaluate((token) => sessionStorage.setItem("stage1-access-token", token), active.token);
        await go();
        await expect(reference.getByText("本人の人工KB", { exact: true })).toBeVisible();
        await expectKbReads(active, 1);
        assert.equal(active.sb, 0);
        assert.equal(fixture.kb, 0);
      }
    } finally {
      await context.close();
    }
  }
  console.log("Integration kit display: " + results.length + " conditions PASS");
} finally {
  await browser?.close();
  await new Promise<void>((done, fail) => site.httpServer.close((error) => error ? fail(error) : done()));
  await writeFile(join(output, "results.json"), JSON.stringify(results, null, 2));
}
