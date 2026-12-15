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

async function setupPracticeContents(page: Page, dataset: "a" | "c") {
  const token = "TEST_ONLY_MAP_CONTENTS";
  const digest = createHash("sha256").update(token).digest("hex");
  const graph = denseGraph(dataset);
  const practiceMap = {
    taskSetVersion: 4,
    concepts: graph.concepts.map(({ id, label, positionX, positionY, createdAt, updatedAt }) => ({
      id: "practice-" + id, label, positionX, positionY, createdAt, updatedAt, practiceOrigin: "SB_COPY",
    })),
    links: graph.links.map(({ id, sourceConceptId, targetConceptId, label, labelPositionX, labelPositionY }) => ({
      id: "practice-" + id, mapId: "practice-integration", label,
      sourceConceptId: "practice-" + sourceConceptId, targetConceptId: "practice-" + targetConceptId,
      ...(labelPositionX === null ? {} : { labelPositionX, labelPositionY }),
    })),
    completed: [], submitted: false, linkCreation: null,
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
        studyGroup: null, integrationDeadlineMode: "manual_only" },
      stages: [], currentStage: null, nextStage: null, currentMapSubmitted: false, serverNow: stamp,
    } });
    return route.fulfill({ json: {} });
  });
  return { graph, requests };
}

export async function checkMapContentsCases(browser: Browser, base: string, directory: string) {
  const started = performance.now();
  for (const width of [1920, 1440, 1366, 768, 390, 320]) {
    for (const dataset of ["a", "c"] as const) {
      const context = await browser.newContext({ viewport: { width, height: width === 1920 ? 1080 : width === 1440 ? 900 : width === 768 ? 1024 : width === 390 ? 844 : 768 } });
      try {
        const page = await context.newPage();
        const { graph, requests } = await setupPracticeContents(page, dataset);
        await page.goto(new URL("/sessions/" + sessionId, base).href);
        await page.getByRole("button", { name: /練習を開く/ }).click();
        const opener = page.getByRole("button", { name: contentsName, exact: true });
        await expect(opener).toHaveAttribute("aria-expanded", "false");
        const panel = page.getByRole("region", { name: contentsName, exact: true });
        const picker = panel.getByLabel("全文を読む対象");
        const canvas = page.locator(".tutorial-practice-panel:not([hidden]) .map-editor-canvas-column > .concept-canvas-section > .concept-canvas-viewport > .concept-canvas");
        const state = () => canvas.evaluate((el) => ({
          zoom: getComputedStyle(el).zoom,
          inner: [el.parentElement!.scrollLeft, el.parentElement!.scrollTop],
          locations: [...el.querySelectorAll<HTMLElement>(".concept-node, .link-connector")].map(({ style }) => [style.left, style.top]),
          arrows: [...el.querySelectorAll("path[marker-end]")].map((arrow) => arrow.getAttribute("d")),
        }));
        const requestStart = requests.length;
        for (const zoom of [1, .5, .75, 1.25, 1.5]) {
          await canvas.evaluate((el: HTMLElement, scale) => {
            el.style.zoom = String(scale);
            el.parentElement!.scrollTo(24, 33);
          }, zoom);
          await opener.scrollIntoViewIfNeeded();
          const oldPageY = await page.evaluate(() => scrollY);
          const original = await state();
          if (width === 390 && zoom === 1) {
            assert.deepEqual(original.inner, [24, 33], "exercise scroll preservation with both axes scrolled");
          }
          await opener.press("Enter");
          await expect(panel).toBeFocused();
          await page.keyboard.press("Tab");
          await expect(panel.getByRole("button", { name: "閉じる" })).toBeFocused();
          await page.keyboard.press("Shift+Tab");
          await expect(opener).toBeFocused();
          await expect(panel.getByText(`概念 6件・関係語 ${graph.links.length}件`, { exact: true })).toBeVisible();
          const labels = graph.concepts.map(({ label }, i) => dataset === "c" && i < 3 ? `水 (${i + 1})` : label);
          if (zoom === 1) {
            for (const [i, label] of labels.entries()) {
              await picker.selectOption(`concept:${i}`);
              await expect(panel.locator(".map-contents-full")).toHaveText(label, { useInnerText: true });
            }
            for (const [i, link] of graph.links.entries()) {
              await picker.selectOption(`link:${i}`);
              await expect(panel.locator("dd")).toHaveText([labels[link.from], link.label, labels[link.to]]);
              await expect(panel.getByText("自己ループ", { exact: true })).toHaveCount(link.from === link.to ? 1 : 0);
              await expect(panel.getByText("平行リンク", { exact: true })).toHaveCount(dataset === "c" && i < 2 ? 1 : 0);
            }
            assert.doesNotMatch(await panel.innerText(), /未配置|hidden-source-example|internal-example/);
          }
          await picker.selectOption("link:0");
          await panel.getByRole("button", { name: "マップで強調", exact: true }).press("Enter");
          await expect(canvas.locator(".link-connector.is-content-highlighted")).toHaveCount(1);
          await expect(canvas.locator(".link-connector.is-selected")).toHaveCount(0);
          assert.deepEqual(await state(), original);
          if (zoom === 1) {
            await panel.getByRole("button", { name: "強調を解除", exact: true }).press("Enter");
            await expect(canvas.locator(".is-content-highlighted")).toHaveCount(0);
            await expect(panel.getByRole("button", { name: "マップで強調", exact: true })).toBeFocused();
            await picker.press("Escape");
          } else await page.keyboard.press("Escape");
          await expect(panel).toHaveCount(0);
          await expect(opener).toBeFocused();
          await expect.poll(() => page.evaluate(() => scrollY)).toBe(oldPageY);
          assert.deepEqual(await state(), original);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
        }
        // Chromium's full-page capture can temporarily resize the viewport and
        // clamp the canvas scroll offset. Capture after all scroll assertions.
        if (dataset === "c") {
          await canvas.evaluate((el: HTMLElement) => { el.style.zoom = "1"; });
          await page.screenshot({ path: join(directory, `map-contents-closed-${width}.png`), fullPage: true });
          await opener.press("Enter");
          await picker.selectOption("link:0");
          await panel.getByRole("button", { name: "マップで強調", exact: true }).press("Enter");
          await expect(canvas.locator(".link-connector.is-content-highlighted")).toHaveCount(1);
          await page.screenshot({ path: join(directory, `map-contents-open-${width}.png`), fullPage: true });
        }
        assert.deepEqual(requests.slice(requestStart).filter((request) => !request.endsWith("/delivery-status")), []);
        console.log(`Map contents ${dataset}, ${width}px, both counts, all 5 zooms PASS`);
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
