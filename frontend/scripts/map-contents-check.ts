import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { expect } from "playwright/test";
import { isPracticeStepComplete, isValidIntegrationPracticeProgress, photosynthesisKitConcepts, photosynthesisKitLinks } from "../src/practice-progress";

const contentsName = "マップの内容一覧";
const mapId = "00000000-0000-4000-8000-000000000619";
const sessionId = "00000000-0000-4000-8000-000000000617";
const stageId = "00000000-0000-4000-8000-000000000618";
const stamp = "2026-12-14T00:00:01.000Z";
const longRelation = "根から吸収された水分が茎の内部を通って葉へ移動し、葉の表面から大気中に放出される一連の働きを、光の強さと空気の湿度の違いに着目しながら説明する";
const longConcept = "葉の内部にある気孔と周囲の組織が光の強さや湿度の変化に応じて水分と二酸化炭素の移動を調節する仕組みを説明するための概念";

function denseGraph(dataset: "a" | "c") {
  const cards: [string, number, number][] = dataset === "a"
    ? [["水",42,42],["根",346,42],["葉",650,42],["空気",42,162],["気孔",346,162],["水蒸気",650,162]]
    : [["水",34,70],["水",181,76],["水",335,86],[longConcept,150,167],
      ["植物が得るエネルギーの変化",407,185],["空気",35,337]];
  const connectors: [number, number, string, number | null, number | null][] = dataset === "a"
    ? [[0,1,"根から吸収される",289,86],[1,2,"道管の中を通って葉まで運ばれる",593,86],
      [3,4,"蒸散によって水分を外に放出する",246,206],[4,5,"空気中で水蒸気となる",593,206],
      [1,4,"つながっている",441,146],[0,3,"植物のまわりに存在している",137,146]]
    : [[0,1,longRelation,215,120],[0,1,"同じ始点と終点でも異なる向きから経路を比較する",220,136],
      [2,5,longRelation.slice(0,66),269,226],[5,4,"条件によって観測される範囲が変わり何が起きるかを考える",283,233],
      [2,2,"同じ概念を起点と終点にする関係",null,null],[3,4,"保存座標のない別の関係",null,null],
      [1,4,"交差する別の関係を残す",382,184]];
  const concepts = cards.map(([label, positionX, positionY], index) => ({
    id: "internal-example-concept-" + index, mapId, label, positionX, positionY,
    createdAt: stamp, updatedAt: stamp, provenance: [{ sourceConceptId: "hidden-source-example" }],
  }));
  const links = connectors.map(([from, to, label, labelPositionX, labelPositionY], index) => ({
    id: "internal-example-link-" + index, mapId, label, labelPositionX, labelPositionY,
    sourceConceptId: concepts[from].id, targetConceptId: concepts[to].id, from, to,
  }));
  return { concepts, links };
}

export async function setupSubmittedContents(
  page: Page,
  dataset: "a" | "c",
  type: "PRIOR" | "KB" | "INTEGRATION" = "INTEGRATION",
  protocolKey = "SBKB_INTEGRATION_V1",
) {
  const graph = denseGraph(dataset);
  const requests: string[] = [];
  await page.addInitScript(() => sessionStorage.setItem("stage1-access-token", "TEST_ONLY_MAP_CONTENTS"));
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (method !== "GET") requests.push(method + " " + path);
    const stage = { id: stageId, sessionId, stageType: type + "_MAP", mapId,
      status: "COMPLETED", startedAt: stamp, completedAt: stamp };
    let body: unknown;
    if (path === "/api/me") body = { role: "learner", sessionId, protocolKey, flowAvailable: true, runState: "RUNNING" };
    else if (path.endsWith("/claim")) body = { clientId: "00000000-0000-4000-8000-000000000620", ownership: "OWNED", deviceGeneration: 1 };
    else if (path.endsWith("-reference")) return route.fulfill({ status: 404, json: {} });
    else if (path.endsWith("/flow")) body = {
      session: { id: sessionId, status: "COMPLETED", protocolKey, integrationDeadlineMode: "manual_only" },
      stages: [stage], currentStage: null, nextStage: null, currentMapSubmitted: true, serverNow: stamp,
    };
    else if (path === "/api/maps/" + mapId) body = {
      ...graph, id: mapId, type, status: "SUBMITTED", submittedAt: stamp,
      sessionId, sessionStageId: stageId, sessionProtocolKey: protocolKey, kitDefinitionName: "検証用キット",
      kitLinks: [{ kitLinkItemId: "unplaced-link", label: "未配置の関係語", used: false }],
      kitConcepts: [{ kitConceptItemId: "unplaced-concept", label: "未配置の概念", imported: false }],
    };
    else if (path.endsWith("/undo-redo")) body = { canUndo: false, canRedo: false };
    else if (path.endsWith("/access")) body = { access: "ALLOWED" };
    else if (path === "/api/experiment-material") body = { sbInstructions: "", kbInstructions: "", integrationInstructions: "" };
    else if (path.endsWith("/events")) body = {
      logSaved: true, eventId: "00000000-0000-4000-8000-000000000621", sequenceNumber: "1",
    };
    else if (path.endsWith("/delivery-status")) body = { clientReported: [], serverVerified: [] };
    else body = {};
    await route.fulfill({ json: body });
  });
  return { path: "/maps/" + mapId, graph, requests };
}

async function setupPracticeContents(page: Page, dataset: "a" | "c", settings: {
  integrationKitDisplayMode: "kit_only" | "kb_and_kit" | null;
  integrationNodeColorMode: "by_origin" | "uniform" | null;
}) {
  const token = "TEST_ONLY_MAP_CONTENTS";
  const digest = createHash("sha256").update(token).digest("hex");
  const graph = denseGraph(dataset);
  const practiceMap = {
    taskSetVersion: 4,
    concepts: graph.concepts.map(({ id, label, positionX, positionY, createdAt, updatedAt }, i) => ({
      id: "practice-" + id, label, positionX, positionY, createdAt, updatedAt,
      ...(i === 1 ? { practiceOrigin: "KIT", kitConceptItemId: photosynthesisKitConcepts[0].kitConceptItemId }
        : i === 2 ? { practiceOrigin: "MERGED", isMergeResult: true,
            mergedSourceIds: ["practice-source-a", "practice-source-b"],
            mergedKitConceptItemIds: [photosynthesisKitConcepts[1].kitConceptItemId] }
        : { practiceOrigin: "SB_COPY" }),
    })),
    links: graph.links.map(({ id, sourceConceptId, targetConceptId, label, labelPositionX, labelPositionY }) => ({
      id: "practice-" + id, mapId: "practice-integration", label,
      sourceConceptId: "practice-" + sourceConceptId, targetConceptId: "practice-" + targetConceptId,
      ...(labelPositionX === null ? {} : { labelPositionX, labelPositionY }),
    })),
    completed: ["kit.import", "merge"], submitted: false, linkCreation: null,
  };
  const placedConcepts = photosynthesisKitConcepts.slice(0, 3).map(({ kitConceptItemId, label }, index) => ({
    kitConceptItemId, concept: { id: "practice-kb-" + index, label,
      positionX: 40 + index * 200, positionY: 80, createdAt: stamp, updatedAt: stamp },
  }));
  const records = {
    PRIOR: { taskSetVersion: 3, concepts: [], links: [], linkCreation: null,
      completedTasks: ["concept.add", "concept.move", "concept.rename", "link.add", "link.reconnect", "element.delete"] },
    KB: { placedConcepts,
      placedLinks: photosynthesisKitLinks.slice(0, 2).map(({ kitLinkItemId, label }, index) => ({
        kitLinkItemId, link: { id: "practice-kb-link-" + index, mapId: "tutorial-photosynthesis-kb", label,
          sourceConceptId: placedConcepts[index].concept.id, targetConceptId: placedConcepts[index + 1].concept.id },
      })),
      completedTasks: ["kit.place", "kit.judge", "kit.correct", "kit.rejudge"],
      hasFullPlacementMismatch: true, correctedAfterMismatch: true, successfulRejudge: true, lastResult: null },
    INTEGRATION: practiceMap,
    navigation: { mode: "INTEGRATION" },
  };
  assert.ok(isPracticeStepComplete("PRIOR", records.PRIOR), "fixture opens after a completed SB practice");
  assert.ok(isPracticeStepComplete("KB", records.KB), "fixture opens after a completed KB practice");
  assert.ok(isValidIntegrationPracticeProgress(practiceMap), "fixture is a valid saved integration practice");
  const requests: string[] = [];
  await page.addInitScript(({ token, digest, sessionId, records }) => {
    sessionStorage.setItem("stage1-access-token", token);
    for (const [step, value] of Object.entries(records)) {
      sessionStorage.setItem(`sbkb-practice-progress-v1:${sessionId}:${digest}:${step}`,
        JSON.stringify({ version: 1, sessionId, step, value }));
    }
  }, { token, digest, sessionId, records });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (method !== "GET") requests.push(method + " " + path);
    if (path === "/api/me") return route.fulfill({ json: {
      role: "learner", sessionId, protocolKey: "SBKB_INTEGRATION_V1", flowAvailable: true, runState: "RUNNING",
    } });
    if (path.endsWith("/claim")) return route.fulfill({ json: {
      clientId: "00000000-0000-4000-8000-000000000620", ownership: "OWNED", deviceGeneration: 1,
    } });
    if (path === "/api/experiment-material") return route.fulfill({ json: {
      sbInstructions: "", kbInstructions: "", integrationInstructions: "",
    } });
    if (path.endsWith("/flow")) return route.fulfill({ json: {
      session: { id: sessionId, status: "NOT_STARTED", protocolKey: "SBKB_INTEGRATION_V1",
        studyGroup: null, integrationDeadlineMode: "manual_only", ...settings },
      stages: [], currentStage: null, nextStage: null, currentMapSubmitted: false, serverNow: stamp,
    } });
    return route.fulfill({ json: {} });
  });
  return { graph, requests };
}

export async function checkMapContentsCases(browser: Browser, base: string, directory: string, widths: readonly number[] = [1920, 1440, 1366, 768, 390, 320]) {
  const started = performance.now();
  for (const width of widths) {
    for (const dataset of ["a", "c"] as const) {
      const context = await browser.newContext({ viewport: { width, height: width === 1920 ? 1080 : width === 1440 ? 900 : width === 768 ? 1024 : width === 390 ? 844 : 768 } });
      try {
        const page = await context.newPage();
        const legacy = width === 320 || width === 1440;
        const kitOnly = !legacy && dataset === "c";
        const color = !legacy && (width === 1366 || width === 390);
        const { graph, requests } = await setupPracticeContents(page, dataset, {
          integrationKitDisplayMode: legacy ? null : kitOnly ? "kit_only" : "kb_and_kit",
          integrationNodeColorMode: legacy ? null : color ? "by_origin" : "uniform",
        });
        await page.goto(new URL("/sessions/" + sessionId, base).href);
        await page.getByRole("button", { name: /練習を開く/ }).click();
        // TutorialPage always mounts a practice MapBoard. Its materials toggle
        // is outside the overlay, and the overlay is hidden until opened.
        const board = page.locator('.tutorial-practice-panel:not([hidden]) .learner-board');
        await expect(board).toHaveCount(1);
        await expect(board).toHaveAttribute("data-kind", "INTEGRATION");
        await expect(board).toHaveAttribute("data-practice", "true");
        await expect(board).toHaveAttribute("data-panel", "tasks");
        const toggle = board.locator('[data-opens="materials"]');
        const materials = board.locator(".integration-materials");
        const viewport = board.locator(".concept-canvas-section.has-toolbar-zoom > .concept-canvas-viewport");
        const canvas = viewport.locator(":scope > .concept-canvas");
        await expect(toggle).toBeVisible();
        await expect(toggle).toBeEnabled();
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(materials).toHaveCount(1);
        await expect(materials).toBeHidden();
        await expect(viewport).toBeVisible();
        const boardState = () => viewport.evaluate((el) => ({
          rect: [el.getBoundingClientRect().x, el.getBoundingClientRect().y,
            el.getBoundingClientRect().width, el.getBoundingClientRect().height],
          scroll: [el.scrollLeft, el.scrollTop],
          positions: [...el.querySelectorAll<HTMLElement>(".concept-node, .link-connector")]
            .map(({ style }) => [style.left, style.top]),
        }));
        const beforeMaterials = await boardState();
        const requestStart = requests.length;
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
        await expect(board).toHaveAttribute("data-panel", "materials");
        await expect(materials).toBeVisible();
        await expect(materials).toHaveAttribute("aria-label", "統合に使う資料");
        await expect(materials.locator(".integration-materials-content")).toHaveAttribute("data-open", "true");
        await expect(board.locator(".integration-materials-resize-handle")).toBeHidden();
        if (dataset === "c" && (width === 1366 || width === 1440)) {
          await page.screenshot({ path: join(directory, "materials-open-" + width + ".png") });
        }
        const tabs = materials.getByRole("group", { name: "表示する資料" });
        await expect(tabs).toHaveCount(kitOnly ? 0 : 1);
        await expect(materials.locator("input[type=range]")).toHaveCount(0);
        if (!kitOnly) {
          await tabs.getByRole("button", { name: "KBマップを参照" }).click();
          await expect(materials.locator(".map-study-preview")).toBeVisible();
          await expect(materials.locator(".map-study-preview .concept-canvas-viewport"))
            .toHaveCSS("height", width > 720 ? "292px" : "240px");
          await expect(materials.locator("input[type=range]")).toHaveCount(0);
          await tabs.getByRole("button", { name: "キット一覧" }).click();
        }
        await expect(materials.locator(".map-study-preview")).toHaveCount(0);
        await expect(materials.locator(".learner-kit-palette")).toBeVisible();
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(board).toHaveAttribute("data-panel", "none");
        await expect(materials).toBeHidden();
        await expect(viewport).toBeVisible();
        assert.deepEqual(await boardState(), beforeMaterials, "materials do not move the canvas or change graph positions");
        if (dataset === "c" && (width === 1366 || width === 1440)) {
          await page.screenshot({ path: join(directory, "materials-closed-" + width + ".png") });
        }        const state = () => canvas.evaluate((el) => ({
          zoom: getComputedStyle(el).zoom,
          inner: [el.parentElement!.scrollLeft, el.parentElement!.scrollTop],
          locations: [...el.querySelectorAll<HTMLElement>(".concept-node, .link-connector")].map(({ style }) => [style.left, style.top]),
          arrows: [...el.querySelectorAll("path[marker-end]")].map((arrow) => arrow.getAttribute("d")),
        }));
        const nodes = canvas.locator(".concept-node");
        await expect(nodes).toHaveCount(graph.concepts.length);
        await expect(nodes.nth(0)).toHaveCSS("background-color", "rgb(255, 255, 255)");
        const kbColor = color ? "rgb(255, 237, 213)" : "rgb(255, 255, 255)";
        const mergedColor = color ? "rgb(237, 233, 254)" : "rgb(255, 255, 255)";
        await expect(nodes.nth(1)).toHaveCSS("background-color", kbColor);
        await expect(nodes.nth(2)).toHaveCSS("background-color", mergedColor);
        const borders = color
          ? ["rgb(101, 119, 139)", "rgb(234, 88, 12)", "rgb(139, 92, 246)"]
          : Array(3).fill("rgb(52, 92, 73)");
        for (const index of [0, 1, 2]) {
          await expect(nodes.nth(index)).toHaveCSS("border-top-color", borders[index]);
        }
        for (const index of [1, 2]) {
          await nodes.nth(index).press("Enter");
          await expect(nodes.nth(index)).toHaveCSS("background-color", "rgb(239, 246, 255)");
          await expect(nodes.nth(index)).toHaveCSS("border-top-color", "rgb(29, 78, 216)");
          await page.getByRole("button", { name: "編集を閉じる", exact: true }).click();
          await expect(nodes.nth(index)).toHaveCSS("background-color", index === 1 ? kbColor : mergedColor);
          await expect(nodes.nth(index)).toHaveCSS("border-top-color", borders[index]);
        }
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        for (const zoom of [1, .5, .75, 1.25, 1.5]) {
          await canvas.evaluate((el: HTMLElement, scale) => {
            el.style.zoom = String(scale);
            el.parentElement!.scrollTo(24, 33);
          }, zoom);
          await canvas.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          const oldPageY = await page.evaluate(() => scrollY);
          const original = await state();
          if (width === 390 && zoom === 1) {
            assert.deepEqual(original.inner, [24, 33], "exercise scroll preservation with both axes scrolled");
          }
          await expect(page.getByRole("button", { name: contentsName, exact: true })).toHaveCount(0);
          await expect(page.locator(".map-contents")).toHaveCount(0);
          await expect(page.getByRole("button", { name: "操作練習に戻る" })).toHaveCount(0);
          await expect(canvas.locator(".link-connector")).toHaveCount(graph.links.length);
          assert.equal(original.locations.length, graph.links.length + graph.concepts.length);
          assert.ok(original.arrows.length > 0);
          await expect(nodes.nth(2)).toHaveCSS("background-color", mergedColor);
          await expect.poll(() => page.evaluate(() => scrollY)).toBe(oldPageY);
          assert.deepEqual(await state(), original);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
          console.log("Map contents condition " + JSON.stringify({
            width, dataset, zoom, kitOnly, color, legacySettings: legacy,
            scrollLeft: original.inner[0], scrollTop: original.inner[1],
            elements: original.locations.length, arrows: original.arrows.length,
            pageOverflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
            result: "pass",
          }));
        }
        // Chromium's full-page capture can temporarily resize the viewport and
        // clamp the canvas scroll offset. Capture after all scroll assertions.
        if (dataset === "c") {
          await canvas.evaluate((el: HTMLElement) => { el.style.zoom = "1"; });
          await page.screenshot({ path: join(directory, "practice-integration-" + width + ".png"), fullPage: true });
        }
        assert.deepEqual(requests.slice(requestStart).filter((request) => !request.endsWith("/delivery-status")), []);
        console.log("Practice parity", dataset, width, { kitOnly, color, legacy }, "5 zooms PASS");
      } finally {
        await context.close();
      }
    }
  }
  for (const [type, protocol] of [
    ["PRIOR", "STAGE1_6"],
    ["KB", "STAGE1_4"],
    ["PRIOR", "SBKB_INTEGRATION_V1"],
    ["KB", "SBKB_INTEGRATION_V1"],
    ["INTEGRATION", "SBKB_INTEGRATION_V1"],
  ] as const) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    try {
      const page = await context.newPage();
      const { path } = await setupSubmittedContents(page, "a", type, protocol);
      await page.goto(new URL(path, base).href);
      await page.locator(".concept-canvas.is-read-only .concept-node").first().waitFor();
      await expect(page.getByRole("button", { name: contentsName, exact: true })).toHaveCount(0);
      console.log(`Map contents direct ${type}, ${protocol}: excluded PASS`);
    } finally {
      await context.close();
    }
  }
  console.log(`Map contents regressions: ${((performance.now() - started) / 1_000).toFixed(1)}s`);
}
