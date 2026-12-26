import { integrationLayout, setIntegrationMaterialsOpen, verifyIntegrationBoardPanelLayout } from "./integration-panel-resize-check";
// Synthetic display fixtures only. These checks do not connect to an API or DB.
import assert from "node:assert/strict";
import { checkReadabilityGraph, readabilityGraph } from "./map-readability-check";
import { checkMapContentsCases } from "./map-contents-check";
import { checkKitPalette, checkMixedKitSearch } from "./kit-palette-check";
import { duplicateConceptWarning, verifyDuplicateConceptWarning } from "./duplicate-concept-warning-check";
import { checkIntegrationCanvas, checkIntegrationCanvasBoundaries, readIntegrationCanvas } from "./integration-canvas-check";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";

const sessionId = "00000000-0000-4000-8000-000000000101";
const stageIds = {
  lesson: "00000000-0000-4000-8000-000000000201",
  prior: "00000000-0000-4000-8000-000000000202",
  kb: "00000000-0000-4000-8000-000000000203",
  integration: "00000000-0000-4000-8000-000000000204",
} as const;
const mapIds = {
  prior: "00000000-0000-4000-8000-000000000301",
  kb: "00000000-0000-4000-8000-000000000302",
  integration: "00000000-0000-4000-8000-000000000303",
} as const;
type Screen = keyof typeof stageIds;
const now = new Date().toISOString();
const startedAt = new Date(Date.now() - 60_000).toISOString();
const stages = (["lesson", "prior", "kb", "integration"] as const).map(
  (screen, orderIndex) => ({
    id: stageIds[screen],
    sessionId,
    stageType: {
      lesson: "LESSON",
      prior: "PRIOR_MAP",
      kb: "KB_MAP",
      integration: "INTEGRATION_MAP",
    }[screen],
    orderIndex,
    status: "IN_PROGRESS",
    startedAt,
    completedAt: null,
    mapId: screen === "lesson" ? null : mapIds[screen],
  }),
);

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
const directory = process.env.SBKB_BROWSER_SCREENSHOTS ?? join(tmpdir(), "sbkb-learner-layout-20261114");
const captureSuffix = process.env.LEARNER_LAYOUT_CAPTURE_SUFFIX ?? "after";

try {
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL ?? "msedge",
    headless: true,
  });
  const activeBrowser = browser;
  if (process.env.LEARNER_SUBMISSION_ONLY === "1") {
    await mkdir(directory, { recursive: true });
    await verifySubmissionRecovery(activeBrowser, vite.resolvedUrls!.local[0]!, directory);
  } else {
  await mkdir(directory, { recursive: true });
  const screens = (Object.keys(stageIds) as Screen[]).filter(
    (screen) =>
      !process.env.LEARNER_LAYOUT_SCREEN ||
      process.env.LEARNER_LAYOUT_SCREEN === screen,
  );
  for (const width of [1366, 1440, 390].filter(value => !process.env.LEARNER_LAYOUT_WIDTH || String(value) === process.env.LEARNER_LAYOUT_WIDTH)) {
    const screensAtWidth = width === 390 ? (["prior", "kb", "integration"] as const) : screens;
    for (const screen of screensAtWidth) {
      const context = await activeBrowser.newContext({
        viewport: { width, height: 768 },
      });
      await context.addInitScript(() =>
        sessionStorage.setItem(
          "stage1-access-token",
          "TEST_ONLY_SYNTHETIC_TOKEN",
        ),
      );
      const page = await context.newPage();
      await page.addInitScript("globalThis.__name = (fn) => fn;");
      let useReadabilityGraph = false;
      let submittedIntegration = false;
      let mixedKit = false;
      let priorReferenceRequests = 0;
      let importedKitConceptId: string | null = null;
      await page.route("**/api/**", async (route) => {
        const { pathname } = new URL(route.request().url());
        const kitConceptImport = pathname.match(
          /^\/api\/maps\/([^/]+)\/kit-concepts\/([^/]+)\/import$/,
        );
        if (kitConceptImport && route.request().method() === "POST") {
          const mapId = decodeURIComponent(kitConceptImport[1]);
          importedKitConceptId = decodeURIComponent(kitConceptImport[2]);
          const label = "合成部品9・折り返し確認用の長い名称";
          return route.fulfill({
            status: 201,
            json: {
              id: `${mapId}-imported-concept`,
              mapId,
              kitConceptItemId: importedKitConceptId,
              label,
              positionX: 240,
              positionY: 220,
              createdAt: now,
              updatedAt: now,
            },
          });
        }
        if (pathname.endsWith("/kit-feedback"))
          return route.fulfill({ status: 422, json: { logSaved: false, message: "合成記録エラー" } });
        let body: unknown = {};
        if (pathname === "/api/me") {
          body = {
            role: "learner",
            sessionId,
            protocolKey: "SBKB_INTEGRATION_V1",
            flowAvailable: true,
            runState: "RUNNING",
          };
        } else if (pathname === "/api/experiment-client/claim") {
          body = {
            clientId: "00000000-0000-4000-8000-000000000401",
            ownership: "OWNED",
            deviceGeneration: 1,
          };
        } else if (pathname === "/api/experiment-material") {
          body = {
            sbInstructions: "合成のSB説明",
            kbInstructions: "合成のKB説明",
            integrationInstructions: "合成の統合説明",
          };
        } else if (pathname === `/api/sessions/${sessionId}/flow`) {
          const currentStage = stages.find(
            (stage) => stage.id === stageIds[screen],
          )!;
          body = {
            session: {
              id: sessionId,
              status: "IN_PROGRESS",
              startedAt,
              completedAt: null,
              protocolKey: "SBKB_INTEGRATION_V1",
              lessonVideoUrl: "https://example.test/synthetic-video.mp4",
              researchKitDefinitionId: "00000000-0000-4000-8000-000000000501",
              studyGroup: null,
              groupActivitySeconds: 900,
            },
            serverNow: now,
            currentMapSubmitted: submittedIntegration,
            currentIntegrationMapExists: screen === "integration",
            currentMapAutoSubmittedAt: null,
            stages,
            currentStage,
            nextStage: stages[stages.indexOf(currentStage) + 1] ?? null,
          };
        } else if (
          pathname.startsWith("/api/maps/") &&
          !pathname.endsWith("/undo-redo") &&
          !pathname.endsWith("/access")
        ) {
          const id = pathname.split("/")[3];
          const mapType =
            id === mapIds.prior
              ? "PRIOR"
              : id === mapIds.kb
                ? "KB"
                : "INTEGRATION";
          const stageId =
            id === mapIds.prior
              ? stageIds.prior
              : id === mapIds.kb
                ? stageIds.kb
                : stageIds.integration;
          body = {
            id,
            type: mapType,
            status: submittedIntegration ? "SUBMITTED" : "DRAFT",
            title: null,
            createdAt: now,
            submittedAt: submittedIntegration ? now : null,
            basedOnMapId: null,
            kitDefinitionId:
              mapType === "PRIOR"
                ? null
                : "00000000-0000-4000-8000-000000000501",
            kitDefinitionName: mapType === "PRIOR" ? null : "合成Kit",
            sessionStageId: stageId,
            sessionId,
            sessionStageStatus: "IN_PROGRESS",
            sessionProtocolKey: "SBKB_INTEGRATION_V1",
            concepts: [
              {
                id: `${id}-concept-1`,
                label: "合成概念A",
                positionX: 170,
                positionY: 150,
                createdAt: now,
                updatedAt: now,
                isSeed: mapType === "PRIOR",
              },
              {
                id: `${id}-concept-2`,
                label: "合成概念B",
                positionX: 500,
                positionY: 280,
                createdAt: now,
                updatedAt: now,
                isSeed: false,
              },
            ],
            links: [],
            ...(useReadabilityGraph ? readabilityGraph(id) : {}),
            kitLinks:
              mapType !== "PRIOR"
                ? Array.from({ length: 9 }, (_, index) => ({
                    kitLinkItemId: `synthetic-link-${index + 1}`,
                    label: index === 8
                      ? "合成関係9・折り返し確認用の長い名称"
                      : `合成関係${index + 1}`,
                    used: false,
                  }))
                : [],
            kitConcepts:
              mapType !== "PRIOR"
                ? Array.from({ length: 9 }, (_, index) => ({
                    kitConceptItemId: `synthetic-part-${index + 1}`,
                    label: mixedKit && index < 2 ? "同名教材" :
                      mixedKit && index === 2 ? "長い日本語教材".repeat(10) :
                      index === 8
                      ? "合成部品9・折り返し確認用の長い名称"
                      : `合成部品${index + 1}`,
                    imported: mixedKit && index === 0,
                  }))
                : [],
            availableKitDefinitions: [],
          };
        } else if (pathname.endsWith("/integration-prior-reference") || pathname.endsWith("/integration-kb-reference")) {
          const type = pathname.endsWith("/integration-prior-reference") ? "PRIOR" : "KB";
          if (type === "PRIOR") ++priorReferenceRequests;
          const mapId = type === "PRIOR" ? mapIds.prior : mapIds.kb;
          body = {
            mapType: type,
            mapId,
            concepts: [{ id: mapId + "-concept-reference", mapId, label: "参照用の合成概念", positionX: 170, positionY: 150, mergedIntoConceptId: null }],
            links: [],
          };
        } else if (pathname.endsWith("/undo-redo")) {
          const id = pathname.split("/")[3];
          body = {
            mapId: id,
            status: "AVAILABLE",
            sequenceNumber: 0,
            canUndo: false,
            canRedo: false,
            undoOperation: screen === "prior" ? { id: "fixture-undo", operationType: "ADD_LINK" } : null,
            redoOperation: screen === "prior" ? { id: "fixture-redo", operationType: "EDIT_CONCEPT" } : null,
            reason: null,
          };
        } else if (pathname.endsWith("/access")) {
          body = { access: "ALLOWED" };
        } else if (pathname.endsWith("/kit-graph-signature")) {
          body = { mapSignature: "synthetic" };
        } else if (pathname.endsWith("/events")) {
          body = {
            logSaved: true,
            eventId: "00000000-0000-4000-8000-000000000601",
            sequenceNumber: "1",
          };
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      });
      await page.route("https://example.test/synthetic-video.mp4", (route) =>
        route.fulfill({
          status: 200,
          contentType: "video/mp4",
          body: Buffer.alloc(0),
        }),
      );

      const path =
        screen === "lesson"
          ? `/sessions/${sessionId}`
          : `/maps/${mapIds[screen]}`;
      await page.goto(new URL(path, vite.resolvedUrls!.local[0]!).toString());
      const expectedHeading = {
        lesson: "授業動画",
        prior: "Scratch-Build",
        kb: "Kit-Build",
        integration: "統合マップ",
      }[screen];
      await page
        .getByRole("heading", { name: expectedHeading, exact: true })
        .waitFor();
      if (screen !== "lesson") {
        try {
          await page
            .locator(screen === "integration" ? ".has-integration-sources > .concept-canvas-viewport" : ".concept-canvas-viewport")
            .waitFor({ timeout: 5000 });
        } catch (error) {
          console.error(
            `fixture state for ${screen}: ${(await page.locator("body").innerText()).slice(0, 600)}`,
          );
          await page.screenshot({
            path: join(directory, `${screen}-fixture-failure.png`),
            fullPage: true,
          });
          throw error;
        }
        const firstNode = page.locator(".map-editor-canvas-column > .is-map-editor-canvas > .concept-canvas-viewport .concept-node").first();
        await expect(firstNode).toHaveCSS("width", "168px");
        // The narrower full-screen node fits the SB label below its seed badge.
        await expect(firstNode.locator("h3")).toHaveCSS("font-size", screen === "prior" ? "17px" : "21px");
        const saveStatus = page.locator(".map-editor-save-status");
        await saveStatus.filter({ hasText: /^保存済み$/ }).waitFor();
        await expect(saveStatus).toHaveAttribute("role", "status");
        assert.equal(
          await page.locator(".map-editor-operation-hint").count(),
          screen === "prior" || screen === "kb" ? 0 : 1,
          "Scratch-Build and Kit-Build hide the redundant operation paragraph; integration retains guidance",
        );
      }
      if (screen === "prior" || screen === "integration") {
        const drawer = page.locator(".map-editor-drawer");
        if (screen === "prior") {
          const undo = page.getByRole("button", { name: "元に戻す", exact: true });
          const redo = page.getByRole("button", { name: "やり直す", exact: true });
          await expect(undo).toHaveAttribute("title", "リンクの追加");
          await expect(redo).toHaveAttribute("title", "概念名の変更");
        }
        await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
        if (screen === "prior") {
          await verifyDuplicateConceptWarning(drawer, "合成概念A", "概念を追加", directory, "sb-main-duplicate");
        } else {
          await drawer.getByLabel("概念名", { exact: true }).fill("合成概念A");
          assert.equal(await drawer.getByText(duplicateConceptWarning, { exact: true }).count(), 0);
        }
        await drawer.getByRole("button", { name: "キャンセル", exact: true }).press("Enter");
        await drawer.waitFor({ state: "hidden" });
      }
      if (screen === "integration") {
        const materials = page.getByRole("region", { name: "統合に使う資料" });
        const tabs = materials.getByRole("group", { name: "表示する資料" });
        const canvas = page.locator(".has-integration-sources > .concept-canvas-viewport");
        const layout = integrationLayout({ learner: true, protocol: "SBKB_INTEGRATION_V1",
          status: "DRAFT", deadlineRestore: false, submittedGraphUnverified: false });
        if (layout === "board") {
          await setIntegrationMaterialsOpen(page, materials, layout, true);
          await tabs.waitFor();
        } else if (width === 390) {
          assert.equal(await tabs.isVisible(), false);
          const open = materials.getByRole("button", { name: "資料を開く" });
          await open.focus();
          await open.press("Enter");
          await tabs.waitFor();
        }
        const kbReference = materials.getByRole("region", { name: "本人が提出したKit-Buildマップ" });
        await expect(kbReference.locator(".concept-canvas.is-read-only")).toBeVisible();
        await expect(materials.locator(".map-study-preview")).toHaveCount(1);
        await expect(materials.getByRole("button", { name: /Scratch-Build|^SB|^参照マップ$/ })).toHaveCount(0);
        assert.equal(priorReferenceRequests, 0);
        await expect(materials.locator("input[type=range]")).toHaveCount(0);
        if (layout === "board") {
          await verifyIntegrationBoardPanelLayout(page, materials);
          await expect(materials.getByRole("button", { name: "KBマップを参照" })).toBeVisible();
        } else if (width !== 390) {
          const materialBounds = await materials.boundingBox();
          const canvasBounds = await canvas.boundingBox();
          assert.ok(materialBounds && canvasBounds && materialBounds.x + materialBounds.width <= canvasBounds.x);
          assert.ok(canvasBounds.width > materialBounds.width);
          const size = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
          await size.press("End");
          const expanded = await materials.boundingBox();
          const remaining = await canvas.boundingBox();
          assert.ok(expanded && remaining && expanded.width > materialBounds.width);
          assert.ok(expanded.x + expanded.width <= remaining.x);
          assert.ok(remaining.width > 0);
          const section = page.locator(".has-integration-sources");
          await section.locator(".integration-reference-maps .concept-canvas.is-read-only").waitFor();
          await checkIntegrationCanvas(section, "main-reference-max", directory);
          await size.press("Home");
          await checkIntegrationCanvas(section, "main-reference-min");
          for (let step = 0; step < 16; step++) await size.press("ArrowRight");
          await expect(size).toHaveAttribute("aria-valuenow", "41");
          await checkIntegrationCanvas(section, "main-reference-standard", directory);
        }
        if (width === 1366) {
            const section = page.locator(".has-integration-sources");
            await checkIntegrationCanvasBoundaries(page, section, "main-boundary");
            const zoomControls = page.getByRole("group", { name: "マップの表示倍率", exact: true });
            if (layout === "board") {
              const zoomIn = zoomControls.getByRole("button", { name: "マップを拡大", exact: true });
              for (let step = 0; step < 5; step++) await zoomIn.click();
              await expect(zoomControls.getByText("150%", { exact: true })).toBeVisible();
            } else {
              const zoomOut = zoomControls.getByRole("button", { name: "マップを縮小", exact: true });
              await zoomOut.click();
              await zoomOut.click();
            }
            await canvas.evaluate((element) => { element.scrollLeft = 160; });
            const beforeLock = await checkIntegrationCanvas(section, "main-before-offline");
            assert.ok(beforeLock.scroll[0] > 0, "offline check starts with the editor scrolled");
            await context.setOffline(true);
            try {
              await section.locator(":scope > .concept-canvas-viewport > .concept-canvas.is-read-only").waitFor();
              const locked = await checkIntegrationCanvas(section, "main-offline");
              assert.equal(locked.zoom, beforeLock.zoom);
              assert.deepEqual(locked.logical, beforeLock.logical);
              assert.deepEqual(locked.scroll, beforeLock.scroll);
              assert.ok(Math.abs(locked.frame.height - beforeLock.frame.height) <= 1);
              assert.ok(Math.abs((locked.frame.y - locked.materials.y) -
                (beforeLock.frame.y - beforeLock.materials.y)) <= 1);
              assert.ok(await page.getByRole("button", { name: "KBマップを参照", exact: true }).isDisabled());
            } finally {
              await context.setOffline(false);
            }
            await section.locator(".integration-reference-maps .concept-canvas.is-read-only").waitFor();
            await page.getByRole("group", { name: "マップの表示倍率", exact: true }).getByRole("button", { name: "全体表示", exact: true }).click();
            await checkIntegrationCanvas(section, "main-fit");
            await page.getByRole("group", { name: "マップの表示倍率", exact: true }).getByRole("button", { name: "マップを拡大", exact: true }).click();
            await checkIntegrationCanvas(section, "main-zoom-in");
            await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
            const drawer = page.getByRole("complementary", { name: "マップ編集" });
            await drawer.waitFor();
            if (layout === "board") {
              await expect(materials).toBeHidden();
              await expect(page.locator(".learner-board")).toHaveAttribute("data-panel", "materials");
            }
            await checkIntegrationCanvasBoundaries(page, section, "main-drawer-boundary", [760, 761]);
            await drawer.getByRole("button", { name: "キャンセル", exact: true }).click();
            await drawer.waitFor({ state: "hidden" });
            if (layout === "board") await expect(materials).toBeVisible();

            const submitPath = "**/api/maps/" + mapIds.integration + "/submit";
            let submitCount = 0;
            let draftReads = 0;
            const mapPath = "**/api/maps/" + mapIds.integration;
            await page.route(mapPath, async (route) => {
              assert.equal(route.request().method(), "GET");
              ++draftReads;
              await route.fallback();
            });
            let finishSubmit!: () => void;
            const responseGate = new Promise<void>((resolve) => { finishSubmit = resolve; });
            await page.route(submitPath, async (route) => {
              ++submitCount;
              await responseGate;
              await route.fulfill({ status: 503, json: { error: "TEST_ONLY_SUBMIT_FAILURE" } });
            });
            const submit = page.getByRole("button", { name: "最終提出", exact: true });
            await submit.scrollIntoViewIfNeeded();
            const beforeSubmit = await checkIntegrationCanvas(section, "main-before-submit");
            page.once("dialog", (dialog) => dialog.accept());
            try {
              await Promise.all([page.waitForRequest(submitPath), submit.click()]);
              await section.locator(":scope > .concept-canvas-viewport > .concept-canvas.is-read-only").waitFor();
              const pending = await checkIntegrationCanvas(section, "main-submit-pending");
              assert.deepEqual(pending.logical, beforeSubmit.logical);
              assert.deepEqual(pending.scroll, beforeSubmit.scroll);
              assert.equal(pending.zoom, beforeSubmit.zoom);
              assert.ok(Math.abs(pending.frame.height - beforeSubmit.frame.height) <= 1);
              assert.equal(draftReads, 0);
            } finally {
              finishSubmit();
            }
            await page.locator(".map-editor-submit-feedback")
              .filter({ hasText: "未提出です。内容を確認して再度提出してください。" }).waitFor();
            assert.deepEqual([submitCount, draftReads, submittedIntegration], [1, 1, false]);
            assert.ok(await submit.isEnabled());
            await page.unroute(submitPath);
            await page.unroute(mapPath);
            await section.locator(":scope > .concept-canvas-viewport > .concept-canvas:not(.is-read-only)").waitFor();
            await section.locator(".integration-reference-maps .concept-canvas.is-read-only").waitFor();
            const recovered = await checkIntegrationCanvas(section, "main-submit-failed-recovered");
            assert.deepEqual(recovered.logical, beforeSubmit.logical);
            assert.deepEqual(recovered.scroll, beforeSubmit.scroll);
            assert.equal(recovered.zoom, beforeSubmit.zoom);
            assert.ok(Math.abs(recovered.frame.height - beforeSubmit.frame.height) <= 1);
            await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
            await drawer.getByLabel("概念名", { exact: true }).fill("未提出確認後の入力");
            await drawer.getByRole("button", { name: "キャンセル", exact: true }).click();
            await drawer.waitFor({ state: "hidden" });
            console.log(JSON.stringify({check:"draft-after-503", submitCount, draftReads, recovered}));
        }
        if (layout === "legacy" && width !== 390)
          await materials.getByRole("separator", { name: "統合マップの資料幅を調整" }).press("Home");
        const kit = tabs.getByRole("button", { name: "キット一覧", exact: true });
        await kit.focus();
        await kit.press("Space");
        assert.equal(await kit.getAttribute("aria-pressed"), "true");
        const section = page.locator(".has-integration-sources");
        await checkIntegrationCanvas(section, "main-kit", directory);
        const palette = materials.locator(".learner-kit-palette");
        await checkKitPalette(palette);
        if (layout === "board") {
          await verifyIntegrationBoardPanelLayout(page, materials);
        } else if (width === 1366 || width === 1440) {
          await expect(materials.getByRole("slider", { name: "資料の表示サイズ" })).toHaveCount(0);
          const handle = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
          await handle.press("End");
          if (width === 1440) {
            await page.setViewportSize({ width, height: 900 });
            const maximum = await checkIntegrationCanvas(section, "kit-maximum");
            // The former 44px zoom row and its 8px spacing now belong to the viewport.
            await expect(page.locator(".learner-map-zoom-host > .concept-canvas-view-controls")).toHaveCount(1);
            await expect(section.locator(":scope > .concept-canvas-view-controls")).toHaveCount(0);
            assert.ok(Math.abs(maximum.frame.height - (478 + 52)) <= 1, "the editor gains the relocated zoom row without losing its former height");
            await page.setViewportSize({ width, height: 768 });
          }
          await checkKitPalette(palette, width === 1366);
          if (width === 1366) {
            for (const boundary of [721, 760, 761]) {
              await page.setViewportSize({ width: boundary, height: 768 });
              for (const key of ["Home", "ArrowRight", "ArrowRight", "End"]) {
                await handle.press(key);
                await checkKitPalette(palette);
              }
            }
            await page.setViewportSize({ width, height: 768 });
          }
          await handle.press("Home");
        }
        assert.equal((await readIntegrationCanvas(section)).windowWidth, width);
        if (layout === "board") {
          await setIntegrationMaterialsOpen(page, materials, layout, false);
          assert.equal(await tabs.isVisible(), false);
        } else if (width === 390) {
          await materials.getByRole("button", { name: "資料を閉じる" }).click();
          assert.equal(await tabs.isVisible(), false);
        }
      }
      // Delivery status reflow is measured at desktop widths.
      if (screen !== "lesson" && width !== 390) {
        // Synthetic outbox only: control the actual delivery component without
        // changing the production sender, acknowledgements, or log definitions.
        const setSyntheticDelivery = async (state: "empty" | "pending" | "lost") => {
          await page.evaluate(async ({ sessionId, stageId, state }) => {
            const { changeState, enqueue } = await import("/src/observation-outbox.ts");
            await changeState(sessionId, (s) => {
              s.items = [];
              s.capacityLost = s.expiredLost = s.rejectedLost = 0;
              s.storageLost = state === "lost" ? 1 : 0;
            });
            if (state === "pending") await enqueue(sessionId, { schemaVersion: 1, eventType: "SCREEN_ENTER", targetType: "SCREEN", stageId, outcome: "SUCCESS", clientTimestamp: new Date().toISOString(), clientTimeQuality: "OBSERVED" });
            window.dispatchEvent(new Event("stage1-delivery-change"));
          }, { sessionId, stageId: stageIds[screen], state });
          await page.waitForFunction((state) => {
            const notices = Array.from(
              document.querySelectorAll(".map-editor-header-actions p, .map-editor-deadline-notices p"),
              (p) => p.textContent ?? "",
            );
            const pending = notices.some((text) => text.includes("操作記録：送信待ち 1件"));
            const lost = notices.some((text) => text.includes("復旧できない記録 1件"));
            return pending === (state === "pending") && lost === (state === "lost");
          }, state);
        };
        const geometry = () => page.evaluate(() => {
          const header = document.querySelector(".map-editor-header")!.getBoundingClientRect();
          const toolbar = document.querySelector(".map-editor-header-actions")!.getBoundingClientRect();
          const canvas = document.querySelector(".concept-canvas")!.getBoundingClientRect();
          return { headerHeight: header.height, toolbarHeight: toolbar.height, canvasY: canvas.y };
        });
        await setSyntheticDelivery("empty");
        const empty = await geometry();
        await setSyntheticDelivery("pending");
        const visible = await geometry();
        await setSyntheticDelivery("empty");
        const cleared = await geometry();
        console.log(JSON.stringify({ check: "delivery-layout", width, screen, empty, visible, cleared }));
        assert.deepEqual(visible, empty, "delivery notice must not move the canvas");
        assert.deepEqual(cleared, empty, "clearing delivery notice must not move the canvas");
        await setSyntheticDelivery("lost");
        await page
          .locator(".map-editor-header-actions p, .map-editor-deadline-notices p")
          .filter({ hasText: "復旧できない記録 1件" })
          .waitFor({ state: "visible" });
        assert.deepEqual(await geometry(), empty, "delivery loss notice must retain its space");
        await setSyntheticDelivery("empty");
        if (screen === "kb") {
          await page.getByRole("button", { name: "一時提出", exact: true }).click();
          const warning = page.getByText("一部の操作記録の保存を確認できていません。送信状態を確認してください。", { exact: true });
          await warning.waitFor();
          await setSyntheticDelivery("empty");
          assert.equal(await warning.isVisible(), true, "empty outbox must not clear separate logSaved:false");
          await page.getByRole("alert").filter({ hasText: "一致状況の確認が受け付けられませんでした" }).waitFor();
        }
      }
      const metrics = await page.evaluate(() => {
        const rect = (selector: string) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const r = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            right: r.right,
            bottom: r.bottom,
            display: style.display,
            visible:
              r.width > 0 && r.height > 0 && style.visibility !== "hidden",
          };
        };
        return {
          viewportWidth: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          documentHeight: document.documentElement.scrollHeight,
          title: rect(screenSelector(".map-editor-title")),
          toolbar: rect(screenSelector(".map-editor-header-actions")),
          palette: rect(screenSelector(".kit-palette")),
          guidance: rect(screenSelector(".experiment-state-guidance")),
          operationHint: rect(screenSelector(".map-editor-operation-hint")),
          canvas: rect(screenSelector(".concept-canvas-viewport")),
          saveStatus: rect(screenSelector(".map-editor-save-status")),
          palettePartLists: Array.from(
            document.querySelectorAll(".kit-palette-list"),
            (element) => {
              const style = getComputedStyle(element);
              const list = element as HTMLElement;
              const bounds = list.getBoundingClientRect();
              const items = Array.from(list.children, (child) => {
                const item = child.getBoundingClientRect();
                return {
                  x: item.x,
                  right: item.right,
                  y: item.y,
                };
              });
              return {
                overflowX: style.overflowX,
                overflowY: style.overflowY,
                flexWrap: style.flexWrap,
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
                scrollHeight: element.scrollHeight,
                clientHeight: element.clientHeight,
                x: bounds.x,
                right: bounds.right,
                itemCount: element.children.length,
                items,
              };
            },
          ),
          paletteScroll: (() => {
            const element = document.querySelector<HTMLElement>(".is-kb-palette .kit-palette-groups");
            if (!element) return null;
            const style = getComputedStyle(element);
            return {
              overflowY: style.overflowY,
              scrollHeight: element.scrollHeight,
              clientHeight: element.clientHeight,
              scrollTop: element.scrollTop,
            };
          })(),
          lessonVideo: rect(screenSelector(".stage1-video-player")),
          buttons: Array.from(
            document.querySelectorAll(".map-editor-header-actions button"),
            (e) => {
              const r = e.getBoundingClientRect();
              return {
                text: e.textContent?.trim(),
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
                right: r.right,
                bottom: r.bottom,
                visible: r.width > 0 && r.height > 0,
                textFits: e.scrollWidth <= e.clientWidth + 1,
              };
            },
          ),
          links: Array.from(
            document.querySelectorAll(".map-editor-header-actions a"),
            (e) => {
              const r = e.getBoundingClientRect();
              return {
                text: e.textContent?.trim(),
                x: r.x,
                y: r.y,
                width: r.width,
                height: r.height,
                right: r.right,
                bottom: r.bottom,
                visible: r.width > 0 && r.height > 0,
                textFits: e.scrollWidth <= e.clientWidth + 1,
              };
            },
          ),
        };
        function screenSelector(selector: string) {
          return selector;
        }
      });
      assert.ok(
        metrics.documentWidth <= width,
        `${screen} at ${width}: horizontal overflow`,
      );
      if (screen !== "lesson") {
        assert.ok(
          metrics.canvas?.visible,
          `${screen} at ${width}: canvas must be visible`,
        );
        assert.ok(
          metrics.toolbar?.visible,
          `${screen} at ${width}: toolbar must be visible`,
        );
        assert.ok(
          metrics.buttons.every(
            (button) => !button.visible || button.right <= width,
          ),
          `${screen} at ${width}: toolbar button clipped`,
        );
        assert.ok(
          metrics.buttons.every((button) => !button.visible || button.textFits),
          `${screen} at ${width}: toolbar button text clipped`,
        );
        assert.ok(
          metrics.links.every(
            (link) => !link.visible || (link.right <= width && link.textFits),
          ),
          `${screen} at ${width}: toolbar link clipped`,
        );
        assert.ok(metrics.buttons.filter((button) => button.visible).every((button) => button.height >= 44),
          `${screen} at ${width}: learner toolbar buttons must have a 44px target`);
        assert.ok(
          metrics.saveStatus?.visible,
          `${screen} at ${width}: save state must be visible`,
        );
        assert.ok(
          metrics.buttons.every((button, index) =>
            metrics.buttons
              .slice(index + 1)
              .every(
                (other) =>
                  !button.visible ||
                  !other.visible ||
                  button.right <= other.x ||
                  other.right <= button.x ||
                  button.bottom <= other.y ||
                  other.bottom <= button.y,
              ),
          ),
          `${screen} at ${width}: toolbar buttons overlap`,
        );
        if (screen === "kb") {
          assert.ok(
            metrics.palette?.visible,
            `KB at ${width}: palette must be visible`,
          );
          // Fullscreen renders the palette over the fixed canvas.
          const kbBoardLayout = integrationLayout({ learner: true, protocol: "SBKB_INTEGRATION_V1", status: "DRAFT", deadlineRestore: false, submittedGraphUnverified: false });
          if (kbBoardLayout === "board") {
            await expect(page.locator(".learner-board .is-kb-palette")).toBeVisible();
            assert.equal(metrics.canvas.height, page.viewportSize()!.height, "KB fullscreen canvas fills viewport");
          } else {
            assert.ok(metrics.palette.bottom < metrics.canvas.y, "KB legacy palette and canvas must not overlap");
          }
          const kbPalette = page.locator(".is-kb-palette");
          await checkKitPalette(kbPalette, width === 1366);
          if (width === 1366) {
            const groups = kbPalette.locator(".kit-palette-groups");
            if (kbBoardLayout === "board") {
              const parts = groups.locator(".kit-palette-part");
              assert.equal(await parts.count(), 18);
              for (const part of await parts.all()) {
                await part.scrollIntoViewIfNeeded();
                await expect(part).toBeVisible();
                assert.ok(await part.evaluate(element => {
                  const bounds = element.getBoundingClientRect();
                  const scrollport = element.closest(".kit-palette-groups")!.getBoundingClientRect();
                  return bounds.top >= scrollport.top && bounds.bottom <= scrollport.bottom;
                }), "each KB part is reachable inside the palette scrollport");
              }
            } else {
              assert.ok(await groups.evaluate((element) =>
                element.scrollHeight <= element.clientHeight &&
                Array.from(element.querySelectorAll("button")).every((part) =>
                  part.getBoundingClientRect().bottom <= element.getBoundingClientRect().bottom + 1)),
                "all 9 concepts and 9 links fit at 1366px");
            }
          }
          assert.equal(metrics.palettePartLists.length, 2);
          assert.ok(
            metrics.palettePartLists.every((list) => list.itemCount === 9),
            `KB at ${width}: synthetic palette must contain enough items to exercise scrolling`,
          );
          assert.ok(
            metrics.palettePartLists.every(
              (list) =>
                list.flexWrap !== "nowrap" &&
                list.scrollWidth <= list.clientWidth + 1 &&
            new Set(list.items.map((item) => item.y)).size > 1 &&
                list.items.every(
                  (item) => item.x >= list.x - 1 && item.right <= list.right + 1,
                ),
            ),
            `KB at ${width}: parts must wrap without horizontal overflow`,
          );
          assert.ok(
            metrics.palettePartLists.every((list) => list.itemCount === 9),
            `KB at ${width}: synthetic palette must contain enough items to exercise wrapping`,
          );
          if (width === 390) {
            assert.ok(
              metrics.paletteScroll &&
                metrics.paletteScroll.scrollHeight > metrics.paletteScroll.clientHeight &&
                metrics.paletteScroll.overflowY === "auto",
              "KB at 390: palette must scroll vertically to reach every part",
            );
            const palette = page.locator(".is-kb-palette");
            const lastConcept = palette.locator(
              ".kit-palette-part.is-concept:not(:disabled)",
            ).last();
            const lastLink = palette.locator(
              ".kit-palette-part.is-link:not(:disabled)",
            ).last();
            await palette.getByRole("heading", { name: screen === "kb" ? "パレット" : "キット一覧", exact: true }).waitFor();
            for (const part of [lastConcept, lastLink]) {
              const label = await part.locator("span").evaluate((element) => ({
                wraps: getComputedStyle(element).whiteSpace === "normal",
                fits: element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
              }));
              assert.ok(label.wraps && label.fits, "the entire long label is visible without a tooltip");
            }
            const search = page.getByRole("searchbox", { name: screen === "kb" ? "パレットを検索" : "キット一覧を検索" });
            const counts = palette.locator(".kit-group-count");
            assert.deepEqual(await counts.allTextContents(), ["9", "9"]);
            await search.fill("合成部品9");
            assert.deepEqual(await counts.allTextContents(), ["1/9", "0/9"]);
            assert.equal(await palette.locator(".kit-palette-part.is-concept").count(), 1);
            assert.equal(await palette.locator(".kit-palette-part.is-link").count(), 0);
            await search.clear();
            assert.equal(
              await lastConcept.locator("span").getAttribute("title"),
              "合成部品9・折り返し確認用の長い名称",
            );
            assert.equal(
              await lastLink.locator("span").getAttribute("title"),
              "合成関係9・折り返し確認用の長い名称",
            );
            for (let i = 0; i < 18; i++) await page.keyboard.press("Tab");
            assert.ok(await lastLink.evaluate((part) => part === document.activeElement));
            assert.ok(await search.evaluate((input) => {
              const panel = input.closest(".is-kb-palette")!.getBoundingClientRect();
              return input.getBoundingClientRect().top >= panel.top;
            }), "search stays above the shared scrollport");
            await lastConcept.scrollIntoViewIfNeeded();
            await lastConcept.waitFor({ state: "visible" });
            const conceptReachability = await lastConcept.evaluate((element) => {
              const paletteBounds = element.closest(".kit-palette-groups")!.getBoundingClientRect();
              const partBounds = element.getBoundingClientRect();
              const palette = element.closest(".kit-palette-groups") as HTMLElement;
              return {
                reachable: partBounds.top >= paletteBounds.top && partBounds.bottom <= paletteBounds.bottom,
                scrollTop: palette.scrollTop,
              };
            });
            assert.ok(
              conceptReachability.reachable && conceptReachability.scrollTop > 0,
              `KB at 390: last concept is reachable by vertical scrolling ${JSON.stringify(conceptReachability)}`,
            );

            const importedConcept = page.waitForResponse(
              (response) =>
                response.request().method() === "POST" &&
                response.url().includes("/kit-concepts/") &&
                response.url().endsWith("/import"),
            );
            await page.evaluate(() => {
              const part = document.querySelector<HTMLButtonElement>(
                ".is-kb-palette .kit-palette-concepts li:last-child > .kit-palette-part.is-concept:not(:disabled)",
              );
              const canvas = document.querySelector<HTMLElement>(".concept-canvas");
              if (!part || !canvas) throw new Error("lower KB part or map canvas is missing");
              const dataTransfer = new DataTransfer();
              part.dispatchEvent(new DragEvent("dragstart", {
                bubbles: true,
                cancelable: true,
                dataTransfer,
              }));
              const bounds = canvas.getBoundingClientRect();
              const x = bounds.left + bounds.width / 2;
              const y = bounds.top + bounds.height / 2;
              canvas.dispatchEvent(new DragEvent("dragover", {
                bubbles: true,
                cancelable: true,
                dataTransfer,
                clientX: x,
                clientY: y,
              }));
              canvas.dispatchEvent(new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                dataTransfer,
                clientX: x,
                clientY: y,
              }));
            });
            assert.equal((await importedConcept).status(), 201);
            await page
              .locator(".concept-node")
              .filter({ hasText: "合成部品9・折り返し確認用の長い名称" })
              .waitFor();
            assert.equal(importedKitConceptId, "synthetic-part-9", "the lower concept part is imported");

            await lastLink.scrollIntoViewIfNeeded();
            const linkReachability = await lastLink.evaluate((element) => {
              const paletteBounds = element.closest(".kit-palette-groups")!.getBoundingClientRect();
              const partBounds = element.getBoundingClientRect();
              return partBounds.top >= paletteBounds.top && partBounds.bottom <= paletteBounds.bottom;
            });
            assert.ok(linkReachability, "KB at 390: last link is reachable by vertical scrolling");
          }
        }
        if (screen === "prior") {
          // The fullscreen learner board fills the viewport; legacy P05 retains its height constraint.
          const boardLayout = integrationLayout({ learner: true, protocol: "SBKB_INTEGRATION_V1", status: "DRAFT", deadlineRestore: false, submittedGraphUnverified: false });
          if (boardLayout === "board") {
            assert.equal(metrics.canvas.height, page.viewportSize()!.height, "SB fullscreen canvas fills viewport");
          } else {
            assert.ok(metrics.canvas.height <= 576, "SB viewport should match P05 height");
          }
        }
      } else {
        assert.ok(
          metrics.lessonVideo?.visible,
          `lesson at ${width}: video area must be visible`,
        );
      }
      await page.screenshot({
        path: join(directory, `${screen}-${width}-${captureSuffix}.png`),
      });
      await page.screenshot({
        path: join(directory, `${screen}-${width}-full-${captureSuffix}.png`),
        fullPage: true,
      });
      // The lesson and Scratch activity dashboard should not show the legacy
      // page heading or STEP numbers. Preserve the Map page's separate title.
      if (screen === "lesson" || screen === "prior") {
        if (screen === "prior") {
          await page.goto(
            new URL(`/sessions/${sessionId}`, vite.resolvedUrls!.local[0]!).toString(),
          );
          await page.getByText("現在の活動", { exact: true }).waitFor();
        }
        const activity = screen === "lesson" ? "授業動画" : "Scratch-Build";
        assert.equal(
          await page.locator(".session-current-panel h2").innerText(),
          activity, "current activity uses a concise label without STEP",
        );
        assert.equal(
          await page.getByRole("heading", { name: "学習・再構成フロー" }).count(),
          0, "legacy flow heading is absent for the four-activity learner",
        );
        assert.equal(
          await page.locator(".session-card").getAttribute("aria-label"),
          "学習活動", "the session section retains an accessible name",
        );
      }
      if (screen === "kb" && width === 1366) {
        mixedKit = true;
        await page.reload();
        await checkMixedKitSearch(page.locator(".is-kb-palette"));
      }
      if (screen === "integration" && width !== 390) {
        await expect(page.getByRole("button", { name: "マップの内容一覧", exact: true })).toHaveCount(0);
        if (width === 1440) await page.setViewportSize({ width, height: 900 });
        if (width === 1366) {
          const url = page.url();
          useReadabilityGraph = true;
          await page.goto(url);
          try {
            await expect(page.getByRole("button", { name: "最終提出", exact: true })).toBeVisible();
          } catch (error) {
            console.error("submission fixture unavailable", page.url(), await page.locator("body").innerText());
            await page.screenshot({ path: join(directory, "submission-fixture-unavailable.png") });
            throw error;
          }
          const submitPath = "**/api/maps/" + mapIds.integration + "/submit";
          const mapPath = "**/api/maps/" + mapIds.integration;
          let submits = 0;
          let reads = 0;
          let commits = 0;
          const caseAWrites: string[] = [];
          const caseAObserver = (request: import("playwright").Request) => {
            const pathname = new URL(request.url()).pathname;
            if (pathname.startsWith("/api/maps/") && !pathname.endsWith("/submit") && request.method() !== "GET")
              caseAWrites.push(request.method() + " " + pathname);
          };
          page.on("request", caseAObserver);
          const keys = new Set<string>();
          await page.route(submitPath, async (route) => {
            keys.add(route.request().headers()["idempotency-key"] ?? "");
            if (++submits === 1) {
              submittedIntegration = true;
              ++commits;
              return route.abort("connectionreset");
            }
            await route.fulfill({ status: 503, json: { error: "operation_receipt_unavailable", operationOutcome: "FAILURE" } });
          });
          await page.route(mapPath, async (route) => {
            assert.equal(route.request().method(), "GET");
            ++reads;
            await route.fulfill({ status: 503, json: { error: "map_read_failed" } });
          });
          page.once("dialog", (dialog) => dialog.accept());
          const submit = page.getByRole("button", { name: "最終提出", exact: true });
          await submit.click();
          const notice = page.locator(".map-editor-submit-feedback").filter({ hasText: "提出結果を確認できませんでした。" });
          await notice.waitFor();
          await expect(page.getByRole("button", { name: "マップの内容一覧", exact: true })).toHaveCount(0);
          assert.doesNotMatch(await notice.innerText(), /提出済み|未提出|再度提出/);
          assert.ok(await submit.isDisabled());
          // Case A: no receipt establishes submission. Preserve the original keyboard guard check.
          await expect(page.getByRole("button", { name: "＋ 概念", exact: true })).toBeDisabled();
          const lockedPalette = page.locator(".learner-kit-palette");
          await expect(lockedPalette.locator(".kit-palette-part").first()).toBeAttached();
          await expect(lockedPalette.locator(
            '.kit-palette-part:not(:disabled), .kit-palette-part[draggable="true"]',
          )).toHaveCount(0);
          const node = page.locator(".has-integration-sources > .concept-canvas-viewport [data-concept-id]").first();
          await node.press("Enter");
          assert.equal(await page.locator(".map-editor-drawer").count(), 0);
          const existingLink = page.locator(".concept-edge-hit-target").first();
          await expect(existingLink).toBeAttached();
          await existingLink.press("Enter");
          assert.equal(await page.locator(".map-editor-drawer").count(), 0);
          await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
          await expect(page.getByRole("button", { name: "やり直す", exact: true })).toBeDisabled();
          const beforePosition = await node.getAttribute("style");
          const nodeBox = await node.boundingBox();
          assert.ok(nodeBox);
          await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2);
          await page.mouse.down();
          await page.mouse.move(nodeBox.x + nodeBox.width / 2 + 35, nodeBox.y + nodeBox.height / 2 + 25, { steps: 4 });
          await page.mouse.up();
          assert.equal(await node.getAttribute("style"), beforePosition);
          await page.screenshot({ path: join(directory, "submission-unknown-1366.png") });
          assert.equal(await page.locator(".map-editor-drawer").count(), 0);
          await submit.scrollIntoViewIfNeeded();
          const box = await submit.boundingBox();
          assert.ok(box);
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await page.getByRole("link", { name: "セッション画面へ戻る", exact: true }).click();
          await page.getByRole("button", { name: "活動を終了する", exact: true }).waitFor();
          assert.deepEqual([submits, keys.size, keys.has(""), commits, reads], [2, 1, false, 1, 1]);
          assert.deepEqual(caseAWrites, [], "uncertain submission must not generate graph writes");
          page.off("request", caseAObserver);
          console.log(JSON.stringify({check:"blocked-after-503", submits, keyCount:keys.size, commits, reads}));
          await page.unroute(submitPath);
          await page.unroute(mapPath);
          submittedIntegration = false;
          useReadabilityGraph = true;
          await page.goto(url);
          // Case B: the receipt confirms submission, but the submitted graph cannot be read.
          let receiptPosts = 0;
          let failedGraphReads = 0;
          const extraWrites: string[] = [];
          const observeWrites = (request: import("playwright").Request) => {
            const pathname = new URL(request.url()).pathname;
            if (pathname.startsWith("/api/maps/") && !pathname.endsWith("/submit") && request.method() !== "GET")
              extraWrites.push(request.method() + " " + pathname);
          };
          await expect(page.locator(".has-integration-sources > .concept-canvas-viewport [data-concept-id]").first()).toBeVisible();
          page.on("request", observeWrites);
          await page.route(submitPath, async route => {
            ++receiptPosts;
            submittedIntegration = true;
            return route.fulfill({ status: 409, json: { error: "operation_already_committed", operationCommitted: true, operationOutcome: "SUCCESS" } });
          });
          await page.route(mapPath, async route => {
            assert.equal(route.request().method(), "GET");
            ++failedGraphReads;
            return route.fulfill({ status: 503, json: { error: "map_read_failed" } });
          });
          page.once("dialog", dialog => dialog.accept());
          await page.getByRole("button", { name: "最終提出", exact: true }).click();
          await expect(page.getByRole("status").filter({ hasText: "最新の提出内容を取得できないため、マップを非表示" })).toBeVisible();
          await expect(page.locator(".map-editor-workspace")).toBeHidden();
          const oldConcepts = page.locator(".map-editor-workspace [data-concept-id]");
          assert.ok(await oldConcepts.count() > 0, "the old graph fixture exists for the hidden-state check");
          for (const oldConcept of await oldConcepts.all()) await expect(oldConcept).toBeHidden();
          const oldLinks = page.locator(".map-editor-workspace .concept-edge-hit-target");
          assert.ok(await oldLinks.count() > 0, "the old link fixture exists for the hidden-state check");
          for (const oldLink of await oldLinks.all()) await expect(oldLink).toBeHidden();
          await expect(page.getByRole("button", { name: "最終提出", exact: true })).toBeDisabled();
          await expect(page.locator(".map-editor-drawer")).toHaveCount(0);
          await page.screenshot({ path: join(directory, "submission-confirmed-graph-unavailable-1366.png") });
          await page.getByRole("link", { name: "セッション画面へ戻る", exact: true }).click();
          await page.getByRole("button", { name: "活動を終了する", exact: true }).waitFor();
          assert.deepEqual([receiptPosts, failedGraphReads], [1, 1]);
          assert.deepEqual(extraWrites, [], "confirmed unavailable graph must not generate edits");
          page.off("request", observeWrites);
          await page.unroute(submitPath);
          await page.unroute(mapPath);
          console.log(JSON.stringify({check:"submitted-graph-unavailable", receiptPosts, failedGraphReads, extraWrites}));
          await verifySubmissionRecovery(activeBrowser, vite.resolvedUrls!.local[0]!, directory);
          useReadabilityGraph = false;
          await page.goto(url);
        }
        submittedIntegration = true;
        await page.reload();
        const section = page.locator(".has-integration-sources");
        await section.locator(":scope > .concept-canvas-viewport > .concept-canvas.is-read-only").waitFor();
        await expect(section).not.toHaveClass(/align-integration-canvas/);
        await expect(page.getByRole("button", { name: "マップの内容一覧", exact: true })).toHaveCount(0);
        await expect(section.locator(":scope > .concept-canvas-viewport .concept-node h3").first()).toHaveCSS("font-size", "21px");
        const direct = await readIntegrationCanvas(section);
        assert.equal(direct.zoom, 1);
        assert.deepEqual(direct.scroll, [0, 0]);
        console.log(JSON.stringify({ check: "submitted-direct", width, ...direct }));
        await page.screenshot({ path: join(directory, `submitted-direct-${width}.png`), fullPage: true });
      }
      if (screen === "prior" && width === 1366) {
        useReadabilityGraph = true;
        const canvas = page.locator(".map-editor-canvas-column .concept-canvas");
        for (const w of [1366, 320]) {
          await page.setViewportSize({ width: w, height: 768 });
          await page.goto(new URL(path, vite.resolvedUrls!.local[0]!).toString());
          const first = await checkReadabilityGraph(canvas);
          await page.reload();
          assert.deepEqual(await checkReadabilityGraph(canvas), first);
          console.log(JSON.stringify({ check: "map-readability", w, ...first }));
        }
      }
      await context.close();
      console.log(JSON.stringify({ screen, width, metrics }));
    }
  }
  await checkMapContentsCases(activeBrowser, vite.resolvedUrls!.local[0]!, directory);
  console.log(
    `Learner lesson/SB/KB/integration synthetic browser layout: PASS; screenshots: ${directory}`,
  );
  }
} finally {
  await browser?.close();
  await vite.close();
}

// Separate synthetic sessions exercise the real submit and completed-map routes.
// A confirmed receipt and a readable graph are deliberately independent.
async function verifySubmissionRecovery(
  activeBrowser: import("playwright").Browser,
  origin: string,
  output: string,
) {
  const { writeFile } = await import("node:fs/promises");
  const cases = ["C-normal", "D-rejected", "E-recovery"] as const;
  for (const scenario of cases) {
    const context = await activeBrowser.newContext({
      viewport: { width: 1366, height: 768 },
      ...(scenario === "D-rejected" || process.env.LEARNER_SUBMISSION_VIDEO !== "1" ? {} : {
        recordVideo: { dir: join(output, "video-raw"), size: { width: 1366, height: 768 } },
      }),
    });
    await context.addInitScript(() => sessionStorage.setItem("stage1-access-token", "TEST_ONLY_SYNTHETIC_TOKEN"));
    const page = await context.newPage();
    const video = page.video();
    const requests: { method: string; path: string; status: number; keyPresent: boolean }[] = [];
    const graphWrites: string[] = [];
    const cancellations: string[] = [];
    let draftRechecks = 0;
    let submitted = false;
    let completed = false;
    let attempts = 0;
    let commits = 0;
    let failedReads = 0;
    let completions = 0;
    const id = mapIds.integration;
    const labels = scenario === "E-recovery"
      ? ["旧下書きの概念", "旧下書きの接続先"]
      : ["提出対象の概念", "提出対象の接続先"];
    const makeGraph = (names: string[], x: number, suffix = "") => ({
      concepts: [
        { id: id + suffix + "-c1", mapId: id, label: names[0], positionX: x, positionY: 150, createdAt: now, updatedAt: now },
        { id: id + suffix + "-c2", mapId: id, label: names[1], positionX: 520, positionY: 290, createdAt: now, updatedAt: now },
      ],
      links: [{
        id: id + suffix + "-l1", mapId: id, label: names[0] + "からの関係",
        sourceConceptId: id + suffix + "-c1", targetConceptId: id + suffix + "-c2",
        labelPositionX: 440, labelPositionY: 260, createdAt: now, updatedAt: now,
      }],
    });
    const draft = makeGraph(labels, 170);
    const latest = scenario === "E-recovery"
      ? makeGraph(["提出確定の概念", "提出確定の接続先"], 238, "-submitted")
      : structuredClone(draft);
    function mapResponse() {
      return {
        id, type: "INTEGRATION", status: "DRAFT", title: null, createdAt: now,
        submittedAt: null, basedOnMapId: null, kitDefinitionId: "synthetic-kit",
        sessionStageId: stageIds.integration, sessionId, sessionStageStatus: "IN_PROGRESS",
        sessionProtocolKey: "SBKB_INTEGRATION_V1", ...draft,
        kitLinks: [], kitConcepts: [], availableKitDefinitions: [],
      };
    }
    function flowResponse() {
      const flowStages = stages.map((stage, index) => ({
        ...stage,
        status: completed || index < 3 ? "COMPLETED" : "IN_PROGRESS",
        completedAt: completed || index < 3 ? now : null,
        mapId: index === 3 && !submitted ? id : null,
      }));
      return {
        session: {
          id: sessionId, status: completed ? "COMPLETED" : "IN_PROGRESS",
          startedAt, completedAt: completed ? now : null, protocolKey: "SBKB_INTEGRATION_V1",
          integrationDeadlineMode: "manual_only", groupActivitySeconds: null,
        },
        serverNow: now, stages: flowStages,
        currentStage: completed ? null : flowStages[3], nextStage: null,
        currentMapSubmitted: submitted && !completed, currentIntegrationMapExists: !completed,
        currentMapAutoSubmittedAt: null, canSkipKitBuild: false, kitBuildSkipped: false,
      };
    }
    await context.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      const entry = { method, path, status: 0, keyPresent: !!request.headers()["idempotency-key"] };
      requests.push(entry);
      async function respond(body: unknown, status = 200) {
        entry.status = status;
        await route.fulfill({ status, json: body });
      }
      if (path === "/api/maps/" + id + "/submit" && method === "POST") {
        attempts++;
        assert.equal(attempts, 1, "no duplicate submission");
        assert.ok(entry.keyPresent, "submission carries an idempotency key");
        if (scenario === "D-rejected") return respond({ error: "submit_unavailable" }, 503);
        submitted = true;
        commits++;
        if (scenario === "E-recovery")
          return respond({ error: "operation_already_committed", operationCommitted: true, operationOutcome: "SUCCESS" }, 409);
        return respond({ id, type: "INTEGRATION", status: "SUBMITTED", submittedAt: now });
      }
      if (method === "POST" && path.startsWith("/api/maps/" + id + "/operation-cancellations/EDIT_CONCEPT/")) {
        cancellations.push(path);
        return respond({ logSaved: true });
      }
      if (method !== "GET" && /^\/api\/(maps|concepts|links)\//.test(path)) {
        graphWrites.push(method + " " + path);
        return respond({ error: "unexpected_graph_write" }, 409);
      }
      if (path === "/api/maps/" + id && method === "GET") {
        if (submitted) {
          if (scenario === "E-recovery" && !completed) {
            failedReads++;
            return respond({ error: "map_read_failed" }, 503);
          }
          return respond({ error: "not_found" }, 404);
        }
        if (attempts > 0) draftRechecks++;
        return respond(mapResponse());
      }
      if (path === "/api/experiment-status") return respond({ state: "RUNNING" });
      if (path === "/api/sessions/" + sessionId + "/delivery-status") return respond({ logSaved: true });
      if (path === "/api/me") return respond({ role: "learner", sessionId, protocolKey: "SBKB_INTEGRATION_V1", flowAvailable: true, runState: "RUNNING" });
      if (path === "/api/experiment-client/claim") return respond({ clientId: "00000000-0000-4000-8000-000000000401", ownership: "OWNED", deviceGeneration: 1 });
      if (path === "/api/experiment-material") return respond({ sbInstructions: "人工", kbInstructions: "人工", integrationInstructions: "人工" });
      if (path === "/api/sessions/" + sessionId + "/flow") return respond(flowResponse());
      if (path === "/api/session-stages/" + stageIds.integration + "/complete" && method === "POST") {
        assert.ok(submitted && !completed, "complete only the submitted activity");
        completions++;
        completed = true;
        return respond({ logSaved: true });
      }
      const completedUrl = "/api/sessions/" + sessionId + "/completed-maps";
      if (path === completedUrl) {
        assert.ok(completed, "completed maps require session completion");
        return respond({ maps: ["PRIOR", "KB", "INTEGRATION"].map(mapType => ({
          mapType, status: mapType === "INTEGRATION" ? "submitted" : "missing",
        })) });
      }
      if (path === completedUrl + "/INTEGRATION") {
        assert.ok(completed && submitted, "only the submitted snapshot is available");
        return respond({ mapId: id, mapType: "INTEGRATION", ...latest });
      }
      if (path.endsWith("/undo-redo"))
        return respond({ mapId: id, status: "AVAILABLE", sequenceNumber: 0, canUndo: false, canRedo: false, undoOperation: null, redoOperation: null, reason: null });
      if (path.endsWith("/access")) return respond({ access: "ALLOWED" });
      if (path.endsWith("/events")) return respond({ logSaved: true, eventId: "synthetic-event", sequenceNumber: "1" });
      if (path.endsWith("/kit-graph-signature")) return respond({ mapSignature: "synthetic" });
      if (path.endsWith("/integration-kb-reference") || path.endsWith("/integration-prior-reference"))
        return respond({ mapType: path.endsWith("kb-reference") ? "KB" : "PRIOR", mapId: "synthetic-reference", concepts: [], links: [] });
      return respond({ error: "unexpected_synthetic_request" }, 404);
    });
    async function checkGraph(root: import("playwright").Locator, graph: ReturnType<typeof makeGraph>) {
      const nodes = root.locator("[data-concept-id]");
      await expect(nodes).toHaveCount(graph.concepts.length);
      const actual = await nodes.evaluateAll(elements => elements.map(element => {
        const node = element as HTMLElement;
        return [node.dataset.conceptId, node.querySelector("h3")?.textContent, parseFloat(node.style.left), parseFloat(node.style.top)];
      }).sort());
      assert.deepEqual(actual, graph.concepts.map(c => [c.id, c.label, c.positionX, c.positionY]).sort());
      const edge = root.locator(".concept-edge-hit-target");
      await expect(edge).toHaveCount(1);
      const link = graph.links[0];
      const connector = root.locator('[data-connector-id="' + link.id + '"]');
      await expect(connector.locator(".link-connector-label")).toHaveText(link.label);
      assert.deepEqual(await connector.evaluate((el: HTMLElement) => [parseFloat(el.style.left), parseFloat(el.style.top)]),
        [link.labelPositionX, link.labelPositionY], "saved relationship position is preserved");
      assert.ok((await edge.getAttribute("aria-label"))?.endsWith(
        link.id + ": " + graph.concepts[0].label + " → " + link.label + " → " + graph.concepts[1].label,
      ), "direction and relationship label match the snapshot");
    }
    try {
      await page.goto(new URL("/maps/" + id, origin).href);
      const workspace = page.locator(".map-editor-workspace");
      await checkGraph(workspace, draft);
      const submit = page.getByRole("button", { name: "最終提出", exact: true });
      await expect(submit).toBeEnabled();
      await page.screenshot({ path: join(output, scenario + "-before.png") });
      let dialogs = 0;
      page.once("dialog", async dialog => {
        assert.equal(dialog.type(), "confirm");
        assert.match(dialog.message(), /提出しますか/);
        dialogs++;
        await dialog.accept();
      });
      await submit.click();
      if (scenario === "D-rejected") {
        await expect(page.getByText(/未提出です。/)).toBeVisible();
        await expect(submit).toBeEnabled();
        await checkGraph(workspace, draft);
        await workspace.locator("[data-concept-id]").first().press("Enter");
        const drawer = page.locator(".map-editor-drawer");
        await expect(drawer).toBeVisible();
        await drawer.getByRole("button", { name: "編集欄を閉じる", exact: true }).click();
        await expect.poll(() => cancellations.length).toBe(1);
        assert.equal(draftRechecks, 1);
        await page.screenshot({ path: join(output, scenario + "-restored.png") });
        assert.deepEqual([attempts, commits, failedReads, completions], [1, 0, 0, 0]);
      } else {
        if (scenario === "E-recovery") {
          await expect(page.getByRole("status").filter({ hasText: "最新の提出内容を取得できないため、マップを非表示" })).toBeVisible();
          await expect(workspace).toBeHidden();
          await expect(workspace.locator("[data-concept-id]")).toHaveCount(2);
          await expect(workspace.locator(".concept-edge-hit-target")).toHaveCount(1);
          for (const node of await workspace.locator("[data-concept-id], .concept-edge-hit-target").all())
            await expect(node).toBeHidden();
          await expect(submit).toBeDisabled();
          await page.screenshot({ path: join(output, scenario + "-hidden.png") });
          await page.getByRole("link", { name: "セッション画面へ戻る", exact: true }).click();
        }
        await page.waitForURL("**/sessions/" + sessionId);
        await expect(page.getByText("統合マップは提出済みです。", { exact: true })).toBeVisible();
        const end = page.getByRole("button", { name: "活動を終了する", exact: true });
        await expect(end).toBeEnabled();
        await page.screenshot({ path: join(output, scenario + "-session.png") });
        await end.click();
        await page.getByRole("region", { name: "P08 完了・待機" }).waitFor();
        await page.getByRole("button", { name: "統合マップを開く", exact: true }).click();
        const viewer = page.locator(".completed-map-list .map-study-preview");
        await expect(viewer.locator(".concept-canvas.is-read-only")).toBeVisible();
        await checkGraph(viewer, latest);
        await expect(page.getByRole("button", { name: "最終提出", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "＋ 概念", exact: true })).toHaveCount(0);
        await expect(viewer.locator(".map-editor-drawer")).toHaveCount(0);
        if (scenario === "E-recovery")
          await expect(viewer.getByText(labels[0], { exact: true })).toHaveCount(0);
        if (scenario === "E-recovery")
          await expect(viewer.locator('[data-concept-id="' + draft.concepts[0].id + '"]')).toHaveCount(0);
        const node = viewer.locator("[data-concept-id]").first();
        await node.scrollIntoViewIfNeeded();
        const box = await node.boundingBox();
        assert.ok(box);
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".concept-canvas.is-read-only"), point));
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await page.mouse.move(point.x + 30, point.y + 15, { steps: 4 });
        await page.mouse.up();
        await expect(page.locator(".map-editor-drawer")).toHaveCount(0);
        await checkGraph(viewer, latest);
        await page.screenshot({ path: join(output, scenario + "-completed.png"), fullPage: true });
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator(".completed-map-list .concept-canvas.is-read-only")).toBeVisible();
        await checkGraph(page.locator(".completed-map-list .map-study-preview"), latest);
        assert.deepEqual([attempts, commits, failedReads, completions], [1, 1, scenario === "E-recovery" ? 1 : 0, 1]);
        const completedReads = requests.filter(r => r.path.endsWith("/completed-maps/INTEGRATION") && r.status === 200);
        assert.ok(completedReads.length >= 2, "completed snapshot is fetched again after reload");
      }
      assert.equal(dialogs, 1);
      assert.deepEqual(requests.filter(r => r.status === 0 || r.status === 404), [], "all synthetic requests have an expected response");
      assert.deepEqual(graphWrites, []);
      console.log(JSON.stringify({ check: "submission-recovery", scenario, attempts, commits, failedReads, completions, graphWrites, cancellations: cancellations.length, draftRechecks }));
    } catch (error) {
      try {
        await page.screenshot({ path: join(output, scenario + "-failure.png") });
      } catch (screenshotError) {
        console.warn("Failure screenshot unavailable", screenshotError);
      }
      throw error;
    } finally {
      await writeFile(join(output, scenario + "-requests.json"), JSON.stringify(requests, null, 2));
      await context.close();
      if (video) await video.saveAs(join(output, scenario + ".webm"));
    }
  }
}
