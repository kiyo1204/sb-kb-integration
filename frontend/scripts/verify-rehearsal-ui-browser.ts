// Synthetic display fixtures only. No database, credentials or real participant data.
import assert from "node:assert/strict";
import { checkFeedbackHeading } from "./map-readability-check";
import { checkKitPalette } from "./kit-palette-check";
import { verifyKitDrawerDrop } from "./kit-drawer-drop-check";
import { checkIntegrationCanvas, checkIntegrationCanvasBoundaries, dropNearIntegrationEdge, readIntegrationCanvas } from "./integration-canvas-check";
import { duplicateConceptWarning, verifyDuplicateConceptWarning } from "./duplicate-concept-warning-check";
import { requestDigest } from "../src/client-identity";
import type { IntegrationPracticeProgress } from "../src/practice-progress";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { chromium, type Locator, type Page, type Request, type Route } from "playwright";
import { createServer } from "vite";
import { expect } from "playwright/test";

type Scenario =
  | "login"
  | "login-error"
  | "login-pending"
  | "unpublished"
  | "waiting"
  | "ended"
  | "p02"
  | "legacy-session"
  | "researcher-populated";

const productionIntegrationMapId = "00000000-0000-4000-8000-000000000099";
const productionDuplicateConceptIds = {
  kb: "00000000-0000-4000-8000-000000000092",
  sb: "00000000-0000-4000-8000-000000000091",
  plant: "00000000-0000-4000-8000-000000000093",
  merged: "00000000-0000-4000-8000-000000000094",
};

const syntheticAccessCode = "SYNTHETIC_UI_ACCESS_CODE_ONLY_0000000000000001";
const syntheticOtherAccessCode = "SYNTHETIC_UI_ACCESS_CODE_ONLY_0000000000000002";
const syntheticOtherP02SessionId = "00000000-0000-4000-8000-000000000002";
const tutorialKitConceptItems = {
  plant: "77777777-7777-4777-8777-777777777781",
  photosynthesis: "77777777-7777-4777-8777-777777777782",
  carbonDioxide: "77777777-7777-4777-8777-777777777783",
};
const tutorialKitLinkItems = {
  perform: "88888888-8888-4888-8888-888888888882",
  require: "88888888-8888-4888-8888-888888888883",
};

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function syntheticKitPracticeResult(body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const state = body as { concepts?: unknown; links?: unknown };
  if (!Array.isArray(state.concepts) || !Array.isArray(state.links)) return null;
  const concepts = state.concepts as Array<{ kitConceptItemId?: string; id?: string }>;
  const links = state.links as Array<{
    kitLinkItemId?: string;
    id?: string;
    sourceConceptId?: string;
    targetConceptId?: string;
  }>;
  const idByPart = new Map(concepts.map(({ kitConceptItemId, id }) => [kitConceptItemId, id]));
  const expected = [
    { part: tutorialKitLinkItems.perform, source: tutorialKitConceptItems.plant,
      target: tutorialKitConceptItems.photosynthesis, from: "植物", to: "光合成" },
    { part: tutorialKitLinkItems.require, source: tutorialKitConceptItems.photosynthesis,
      target: tutorialKitConceptItems.carbonDioxide, from: "光合成", to: "二酸化炭素" },
  ];
  const linkMatches = expected.map(({ part, source, target }) => {
    const link = links.find(({ kitLinkItemId }) => kitLinkItemId === part);
    return !!link && !!idByPart.get(source) && !!idByPart.get(target) &&
      link.sourceConceptId === idByPart.get(source) && link.targetConceptId === idByPart.get(target);
  });
  return {
    matched: concepts.length === 3 && linkMatches.every(Boolean),
    concepts: { matched: concepts.length, total: 3 },
    relations: { matched: linkMatches.filter(Boolean).length, total: 2 },
    linkResults: links.map(({ id, kitLinkItemId }) => ({
      linkId: id,
      matched: linkMatches[expected.findIndex(({ part }) => part === kitLinkItemId)],
    })),
    missingPairs: expected.flatMap(({ from, to }, index) => linkMatches[index] ? [] : [{ from, to }]),
  };
}

async function installTutorialKitPracticeFixture(page: Page) {
  await page.route("**/api/tutorial/kit-practice/check", async (route) => {
    const result = syntheticKitPracticeResult(route.request().postDataJSON());
    return result
      ? json(route, result)
      : json(route, { error: "invalid_tutorial_kit_practice" }, 400);
  });
}

function syntheticSessionFlow(
  sessionId: string,
  protocolKey: "SBKB_INTEGRATION_V1" | "STAGE1_6",
  started: boolean,
) {
  const lesson = {
    id: "00000000-0000-4000-8000-000000000021",
    sessionId,
    stageType: "LESSON",
    orderIndex: 0,
    status: "PENDING",
    startedAt: null,
    completedAt: null,
    mapId: null,
  };
  return {
    session: {
      id: sessionId,
      status: started ? "IN_PROGRESS" : "NOT_STARTED",
      startedAt: started ? "2026-11-15T01:00:00.000Z" : null,
      completedAt: null,
      protocolKey,
      lessonVideoUrl: null,
      researchKitDefinitionId: null,
      studyGroup: null,
      groupActivitySeconds: null,
    },
    serverNow: "2026-11-15T01:00:00.000Z",
    currentMapSubmitted: false,
    currentIntegrationMapExists: false,
    currentMapAutoSubmittedAt: null,
    stages: started ? [lesson] : [],
    currentStage: started ? lesson : null,
    nextStage: null,
  };
}

async function installApiFixture(
  page: Page,
  scenario: Scenario,
  onAccessRequest?: () => Promise<void>,
) {
  const p02StartedSessions = new Set<string>();
  const p02ActiveClients = new Map<string, string>();
  const p02SessionIdFor = (route: Route) =>
    route.request().headers().authorization === `Bearer ${syntheticOtherAccessCode}`
      ? syntheticOtherP02SessionId
      : "00000000-0000-4000-8000-000000000001";
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me") {
      if (scenario === "login-pending") await onAccessRequest?.();
      if (scenario === "login-error")
        return json(route, { error: "synthetic_invalid_code" }, 401);
      if (scenario === "p02")
        return json(route, {
          role: "learner",
          sessionId: p02SessionIdFor(route),
          protocolKey: "SBKB_INTEGRATION_V1",
          flowAvailable: true,
          runState: "RUNNING",
        });
      if (scenario === "legacy-session")
        return json(route, {
          role: "learner",
          sessionId: "00000000-0000-4000-8000-000000000003",
          protocolKey: "STAGE1_6",
          flowAvailable: true,
        });
      if (scenario.startsWith("researcher-") || scenario === "login" || scenario === "login-pending")
        return json(route, { role: "researcher" });
      return json(route, {
        role: "learner",
        sessionId: "00000000-0000-4000-8000-000000000001",
        protocolKey: "SBKB_INTEGRATION_V1",
        flowAvailable: scenario !== "unpublished",
        runState: scenario === "ended" ? "ENDED" : "PREPARING",
      });
    }
    if (scenario === "researcher-populated" && path === "/api/research/experiment-runs") {
      return json(route, {
        runs: [{
          id: "00000000-0000-4000-8000-000000000011",
          name: "人工の進行中実施",
          runKind: "normal",
          state: "RUNNING",
          createdAt: "2025-01-01T00:00:00Z",
          materialTitle: "人工教材",
          materialVersion: 1,
          registeredSessions: 2,
          plannedParticipants: 5,
        }],
      });
    }
    if (path === "/api/health") return json(route, { database: true });
    if (path === "/api/experiment-status")
      return json(route, {
        state: scenario === "ended" ? "ENDED" : scenario === "p02" ? "RUNNING" : "PREPARING",
      });
    if (path === "/api/experiment-client/claim") {
      if (scenario === "p02") {
        const sessionId = p02SessionIdFor(route);
        const candidate = route.request().headers()["x-experiment-client"] ?? "";
        const activeClient = p02ActiveClients.get(sessionId);
        if (activeClient === undefined) p02ActiveClients.set(sessionId, candidate);
        const ownsClient = candidate === p02ActiveClients.get(sessionId);
        return json(
          route,
          {
            clientId: sessionId === syntheticOtherP02SessionId
              ? "00000000-0000-4000-8000-000000000003"
              : "00000000-0000-4000-8000-000000000002",
            ownership: ownsClient ? "OWNED" : "PENDING",
            deviceGeneration: ownsClient ? 0 : null,
            ...(!ownsClient ? { error: "experiment_client_in_use" } : {}),
          },
          ownsClient ? 200 : 409,
        );
      }
      return json(route, {
        clientId: "00000000-0000-4000-8000-000000000002",
        ownership: "OWNED",
        deviceGeneration: 0,
      });
    }
    if (scenario === "p02" && path === "/api/experiment-material")
      return json(route, {
        sbInstructions: "合成SB案内",
        kbInstructions: "合成KB案内",
        integrationInstructions: "合成統合案内",
      });
    const p02FlowMatch = path.match(/^\/api\/sessions\/([a-f0-9-]{36})\/flow$/);
    if (scenario === "p02" && p02FlowMatch) {
      const sessionId = p02FlowMatch[1];
      return json(route, syntheticSessionFlow(
        sessionId,
        "SBKB_INTEGRATION_V1",
        p02StartedSessions.has(sessionId),
      ));
    }
    const p02StartMatch = path.match(/^\/api\/sessions\/([a-f0-9-]{36})\/start$/);
    if (scenario === "p02" && p02StartMatch && route.request().method() === "POST") {
      p02StartedSessions.add(p02StartMatch[1]);
      return json(route, { logSaved: true });
    }
    if (scenario === "legacy-session" && path === "/api/sessions/00000000-0000-4000-8000-000000000003/flow")
      return json(
        route,
        syntheticSessionFlow(
          "00000000-0000-4000-8000-000000000003",
          "STAGE1_6",
          false,
        ),
      );
    return json(
      route,
      { error: "experiment_not_running" },
      path === "/api/experiment-material" ? 409 : 200,
    );
  });
}

async function installProductionIntegrationMapFixture(
  page: Page,
  learnerSessionId?: string,
  mapType: "INTEGRATION" | "PRIOR" | "KB" = "INTEGRATION",
  readOnly = false,
  sessionStageId: string | null = null,
) {
  const { kb, sb, plant, merged } = productionDuplicateConceptIds;
  const mapId = productionIntegrationMapId;
  let currentMap = {
    id: mapId,
    type: mapType,
    status: readOnly ? "SUBMITTED" as const : "DRAFT" as const,
    title: "合成統合Map",
    createdAt: "2026-11-25T00:00:00.000Z",
    submittedAt: readOnly ? "2026-11-25T02:30:00.000Z" : null,
    basedOnMapId: null,
    kitDefinitionId: "00000000-0000-4000-8000-000000000090",
    kitDefinitionName: "合成Kit",
    sessionStageId,
    sessionId: learnerSessionId ?? null,
    sessionStageStatus: sessionStageId ? "IN_PROGRESS" : null,
    sessionProtocolKey: learnerSessionId ? "STAGE1_6" : null,
    concepts: [
      { id: kb, label: "光合成", positionX: 430, positionY: 180, createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
      { id: plant, label: "植物", positionX: 760, positionY: 260, createdAt: "2026-01-03T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z" },
      { id: sb, label: "光合成", positionX: 100, positionY: 100, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
    ],
    links: [
      { id: "00000000-0000-4000-8000-000000000095", mapId, sourceConceptId: sb, targetConceptId: plant, label: "SB由来" },
      { id: "00000000-0000-4000-8000-000000000096", mapId, sourceConceptId: plant, targetConceptId: kb, label: "KB由来" },
    ],
    kitLinks: [],
    kitConcepts: [],
    availableKitDefinitions: [],
  };
  const mergeRequests: unknown[] = [];
  const positionRequests: Array<{
    id: string;
    positionX: number;
    positionY: number;
  }> = [];
  let mapReadCount = 0;

  await page.route(`**/api/maps/${mapId}/concepts/merge`, async (route) => {
    if (route.request().method() !== "POST")
      return json(route, { error: "method_not_allowed" }, 405);
    const body = route.request().postDataJSON() as {
      conceptIds?: unknown;
      label?: unknown;
    };
    mergeRequests.push(body);
    if (
      !Array.isArray(body.conceptIds) ||
      body.conceptIds.length !== 2 ||
      !body.conceptIds.includes(sb) ||
      !body.conceptIds.includes(kb) ||
      body.label !== "光合成"
    ) {
      return json(route, { error: "unexpected_merge_request" }, 400);
    }

    const mergedConcept = {
      id: merged,
      mapId,
      label: body.label,
      positionX: 265,
      positionY: 140,
      createdAt: "2026-11-25T01:00:00.000Z",
      updatedAt: "2026-11-25T01:00:00.000Z",
      isMergeResult: true,
    };
    const sourceIds = new Set([sb, kb]);
    const incidentLinks = currentMap.links
      .filter((link) => sourceIds.has(link.sourceConceptId) || sourceIds.has(link.targetConceptId))
      .map((link) => ({
        ...link,
        sourceConceptId: sourceIds.has(link.sourceConceptId) ? merged : link.sourceConceptId,
        targetConceptId: sourceIds.has(link.targetConceptId) ? merged : link.targetConceptId,
      }));
    currentMap = {
      ...currentMap,
      concepts: [
        ...currentMap.concepts.filter((concept) => !sourceIds.has(concept.id)),
        mergedConcept,
      ],
      links: currentMap.links.map((link) =>
        incidentLinks.find((updated) => updated.id === link.id) ?? link,
      ),
    };
    return json(route, {
      concept: mergedConcept,
      mergedConceptIds: body.conceptIds,
      incidentLinks,
    }, 201);
  });
  await page.route(`**/api/maps/${mapId}`, async (route) => {
    if (route.request().method() === "GET") {
      const concepts = [...currentMap.concepts];
      mapReadCount += 1;
      if (mapReadCount > 1) {
        concepts.reverse();
      }
      return json(route, { ...currentMap, concepts });
    }
    return json(route, { error: "method_not_allowed" }, 405);
  });

  await page.route(`**/api/maps/${mapId}/undo-redo`, async (route) =>
    json(route, {
      status: "READY",
      sequenceNumber: 0,
      canUndo: false,
      canRedo: false,
      undoOperation: null,
      redoOperation: null,
    }),
  );
  await page.route("**/api/concepts/*/position", async (route) => {
    if (route.request().method() !== "PATCH")
      return json(route, { error: "method_not_allowed" }, 405);
    const pathParts = new URL(route.request().url()).pathname.split("/");
    const conceptId = pathParts.at(-2);
    const body = route.request().postDataJSON() as {
      positionX?: unknown;
      positionY?: unknown;
    };
    if (
      !conceptId ||
      typeof body.positionX !== "number" ||
      !Number.isFinite(body.positionX) ||
      typeof body.positionY !== "number" ||
      !Number.isFinite(body.positionY)
    ) return json(route, { error: "invalid_position" }, 400);
    const existing = currentMap.concepts.find((concept) => concept.id === conceptId);
    if (!existing) return json(route, { error: "concept_not_found" }, 404);
    const updated = {
      ...existing,
      positionX: body.positionX as number,
      positionY: body.positionY as number,
      updatedAt: "2026-11-25T02:00:00.000Z",
    };
    positionRequests.push({
      id: conceptId,
      positionX: updated.positionX,
      positionY: updated.positionY,
    });
    currentMap = {
      ...currentMap,
      concepts: currentMap.concepts.map((concept) =>
        concept.id === conceptId ? updated : concept,
      ),
    };
    return json(route, updated);
  });

  return {
    mergeRequests,
    positionRequests,
    get mapReadCount() { return mapReadCount; },
    snapshot: () => currentMap,
    markSubmitted: (submittedAt: string) => {
      currentMap = { ...currentMap, status: "SUBMITTED", submittedAt };
    },
  };
}

async function installIntegrationDeadlineFlowFixture(
  page: Page,
  sessionId: string,
  stageId: string,
  startedAt: string,
  durationSeconds: number,
  shouldSubmit: () => boolean,
  onSubmitted: (submittedAt: string) => void,
  serverNow: () => Date = () => new Date(),
) {
  let requestCount = 0;
  let autoSubmittedAt: string | null = null;
  const deadlineAt =
    Date.parse(startedAt) + durationSeconds * 1000;
  await page.route(
    "**/api/sessions/" + sessionId + "/flow",
    async (route) => {
      requestCount += 1;
      const now = serverNow();
      if (now.getTime() >= deadlineAt && shouldSubmit()) {
        autoSubmittedAt ??= now.toISOString();
        onSubmitted(autoSubmittedAt);
      }
      return json(route, {
        session: {
          id: sessionId,
          status: "IN_PROGRESS",
          protocolKey: "STAGE1_6",
          groupActivitySeconds: durationSeconds,
        },
        serverNow: now.toISOString(),
        currentMapSubmitted: autoSubmittedAt !== null,
        currentIntegrationMapExists: true,
        currentMapAutoSubmittedAt: autoSubmittedAt,
        stages: [
          {
            id: stageId,
            stageType: "INTEGRATION_MAP",
            status: "IN_PROGRESS",
            startedAt,
            mapId: productionIntegrationMapId,
          },
        ],
        currentStage: {
          id: stageId,
          stageType: "INTEGRATION_MAP",
          startedAt,
          mapId: productionIntegrationMapId,
        },
        nextStage: null,
      });
    },
  );
  return {
    requestCount: () => requestCount,
    deadlineAt,
  };
}

async function assertIntegrationTimerHidden(page: Page) {
  assert.equal(await page.locator('[role="timer"], .session-timer').count(), 0);
  assert.equal(await page.getByText(/残り時間|制限時間/).count(), 0);
}

async function openPracticeMerge(panel: Locator) {
  await closePracticeProgress(panel.page());
  const button = panel.locator("[data-opens=merge]");
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  await expect(panel.getByRole("region", { name: "概念をマージ" })).toBeVisible();
}

async function openPracticeMaterials(panel: Locator) {
  const button = panel.locator("[data-opens=materials]");
  await expect(button).toBeVisible();
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}

async function closePracticeProgress(page: Page) {
  const summary = page.locator("details.board-steps[open] summary");
  if (await summary.isVisible()) await summary.click();
  await expect(page.locator("details.board-steps[open]")).toHaveCount(0);
}

async function openPracticeProgress(page: Page) {
  const steps = page.locator("details.board-steps");
  await expect(steps).toBeVisible();
  if (!(await steps.evaluate((el) => el.hasAttribute("open")))) await steps.locator("summary").click();
  await expect(page.getByRole("heading", { name: "操作の練習", exact: true })).toBeVisible();
}

async function assertPracticeWireframe(panel: Locator, title: string, toolbarAction?: string) {
  const heading = panel.locator(".tutorial-map-heading");
  const toolbar = panel.locator(".map-editor-header-actions");
  const tasks = panel.locator(".tutorial-task-progress");
  assert.equal(await heading.locator("h1").innerText(), title);
  await expect(panel.getByRole("button", { name: "操作練習に戻る", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "マップの内容一覧", exact: true })).toHaveCount(0);
  await expect(panel.locator(".map-contents")).toHaveCount(0);
  const layout = await panel.evaluate((element) => {
    const probe = { bounds(selector: string) {
      const part = element.querySelector(selector)!;
      const { top, bottom, width, left, right, height } = part.getBoundingClientRect();
      return { top, bottom, width, height, left, right, background: getComputedStyle(part).backgroundColor };
    } };
    const { bounds } = probe;
    return { heading: bounds(".tutorial-map-heading"), toolbar: bounds(".map-editor-header-actions"),
      tasks: bounds(".tutorial-task-progress"), viewport: bounds(".concept-canvas-viewport"),
      width: innerWidth, height: innerHeight };
  });
  for (const item of [layout.heading, layout.tasks]) {
    assert.equal(item.background, "rgb(255, 255, 255)");
    assert.ok(item.left >= 0 && item.right <= layout.width && item.height > 0);
  }
  assert.equal(layout.viewport.width, layout.width);
  assert.equal(layout.viewport.height, layout.height);
  assert.equal(layout.viewport.left, 0);
  assert.equal(layout.viewport.top, 0);
  assert.ok(layout.toolbar.left >= 0 && layout.toolbar.right <= layout.width);
  if (layout.width <= 1150) assert.ok(layout.heading.bottom <= layout.toolbar.top);
  else assert.ok(layout.heading.right <= layout.toolbar.left);
  assert.ok(layout.tasks.top >= layout.toolbar.bottom && layout.tasks.bottom <= layout.height);
  await expect(panel.locator('input[type="range"]')).toHaveCount(0);
  await expect(panel.locator(".learner-board[data-practice=true]")).toHaveCount(1);
  await expect(panel.getByRole("button", { name: /^(Undo|Redo|元に戻す|やり直す)$/ })).toHaveCount(0);
  assert.ok(await tasks.isVisible());
  if (toolbarAction) await toolbar.getByRole("button", { name: toolbarAction, exact: true }).waitFor();
}

async function captureBeforeAfter(
  page: Page,
  name: string,
  width: number,
  directory: string,
) {
  for (const phase of ["before", "after"] as const) {
    const enabled = phase === "after";
    const count = await page.evaluate((isEnabled) => {
      const styles = document.querySelectorAll<HTMLStyleElement>(
        "style[data-vite-dev-id$='rehearsal-ui.css']",
      );
      for (const style of styles)
        if (style.sheet) style.sheet.disabled = !isEnabled;
      return styles.length;
    }, enabled);
    assert.ok(count > 0, "rehearsal-ui.css is present for comparison");
    await page.screenshot({
      path: join(
        directory,
        `${name}-${width}x${width === 1366 ? 768 : 900}-${phase}.png`,
      ),
      fullPage: true,
    });
    if (phase === "after") await assertNoHorizontalOverflow(page, name, width);
  }
}

async function assertNoHorizontalOverflow(page: Page, name: string, width: number) {
  const layout = await page.evaluate(() => {
    const viewportWidth = window.innerWidth;
    const scrollWidth = document.documentElement.scrollWidth;
    if (scrollWidth <= viewportWidth) return { viewportWidth, scrollWidth, suspects: [] };

    const suspects: Array<{
      element: string;
      left: number;
      right: number;
      width: number;
      scrollWidth: number;
      clientWidth: number;
      minWidth: string;
      overflowX: string;
      clippedBy: string | null;
    }> = [];
    for (const element of document.body.querySelectorAll<HTMLElement>("*")) {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (style.display === "none" || rect.width <= 0 || rect.right <= viewportWidth + 1) continue;
      let clippedBy: string | null = null;
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const ancestorStyle = getComputedStyle(ancestor);
        if (!/^(auto|scroll|hidden|clip)$/.test(ancestorStyle.overflowX)) continue;
        if (rect.right > ancestor.getBoundingClientRect().right + 1) {
          clippedBy = `${ancestor.tagName.toLowerCase()}${ancestor.id ? `#${ancestor.id}` : ""}.${Array.from(ancestor.classList).slice(0, 3).join(".")}`;
          break;
        }
      }
      suspects.push({
        element: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ""}.${Array.from(element.classList).slice(0, 3).join(".")}`,
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        minWidth: style.minWidth,
        overflowX: style.overflowX,
        clippedBy,
      });
    }
    suspects.sort((a, b) => Number(!!a.clippedBy) - Number(!!b.clippedBy) || b.right - a.right);
    return { viewportWidth, scrollWidth, suspects: suspects.slice(0, 16) };
  });
  assert.equal(
    layout.scrollWidth > layout.viewportWidth,
    false,
    `${name}: no horizontal overflow at ${width}px; layout=${JSON.stringify(layout)}`,
  );
}

async function assertReferenceMapFits(region: Locator, label: string) {
  await region.getByText("100%", { exact: true }).waitFor();
  const bounds = await region.evaluate(async (section) => {
    const viewport = section.querySelector<HTMLElement>(".concept-canvas-viewport");
    const canvas = viewport?.querySelector<HTMLElement>(".concept-canvas");
    if (!viewport || !canvas) return null;
    const probe = {
      measure() {
        const frame = viewport.getBoundingClientRect();
        const elements = canvas.querySelectorAll(".concept-node, .link-connector-label, .concept-edge-path");
        const content = [canvas, ...elements].map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            element: element.getAttribute("class"),
            width: rect.width,
            height: rect.height,
            left: frame.left - rect.left,
            right: rect.right - frame.right,
            top: frame.top - rect.top,
            bottom: rect.bottom - frame.bottom,
          };
        });
        const overflow = content.filter(({ left, right, top, bottom }) =>
          Math.max(left, right, top, bottom) > 2,
        );
        return {
          parts: elements.length,
          overflow,
          zoom: getComputedStyle(canvas).zoom,
          frame: { width: frame.width, height: frame.height },
        };
      },
    };
    // A viewport resize and the observer-driven fit can land in different frames.
    let result = probe.measure();
    const deadline = performance.now() + 1500;
    while ((!result.parts || result.overflow.length) && performance.now() < deadline) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      result = probe.measure();
    }
    return result;
  });
  assert.ok(bounds, label + ": reference canvas is mounted");
  assert.ok(bounds.parts > 0, label + ": map content is measured");
  assert.deepEqual(bounds.overflow, [], label + ": overflow at CSS zoom " + bounds.zoom + " in frame " + JSON.stringify(bounds.frame));
}

async function exerciseCanvasZoomControls(scope: Page | Locator, edgePlacement = false) {
  const controls = scope.locator(".concept-canvas-view-controls");
  assert.equal(await controls.count(), 1, "learner Canvas exposes one zoom control group");
  const percentage = controls.locator("span[aria-label='現在の倍率']");
  assert.equal(await percentage.innerText(), "100%", "initial Canvas zoom remains 100%");
  await controls.getByRole("button", { name: "マップを縮小" }).click();
  assert.equal(await percentage.innerText(), "90%");
  await controls.getByRole("button", { name: "マップを拡大" }).click();
  assert.equal(await percentage.innerText(), "100%");
  const expectedEdgeFit = edgePlacement ? await scope.locator(".concept-canvas-viewport").evaluate(frame => {
    const surface = frame.querySelector<HTMLElement>(".concept-canvas")!;
    const css = getComputedStyle(frame);
    const width = frame.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    const height = frame.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
    return Math.round(100 * Math.min(1, width / surface.offsetWidth, height / surface.offsetHeight));
  }) : null;
  await controls.getByRole("button", { name: "全体表示", exact: true }).click();
  const fitPercentage = Number((await percentage.innerText()).replace("%", ""));
  if (expectedEdgeFit !== null) {
    // A part placed at the 50% edge can require a smaller fit than manual zoom.
    assert.ok(expectedEdgeFit > 0 && expectedEdgeFit <= 100);
    assert.equal(fitPercentage, expectedEdgeFit, "Fit includes the farthest imported part and toolbar gutters");
    await expect(scope.locator(".concept-canvas-viewport")).toHaveJSProperty("scrollLeft", 0);
    await expect(scope.locator(".concept-canvas-viewport")).toHaveJSProperty("scrollTop", 0);
  } else assert.ok(fitPercentage >= 50 && fitPercentage <= 100, "Fit keeps the existing fit range");
  while (Number((await percentage.innerText()).replace("%", "")) < 150)
    await controls.getByRole("button", { name: "マップを拡大" }).click();
  assert.equal(await percentage.innerText(), "150%");
  const scroll = await scope.locator(".concept-canvas-viewport").evaluate((element) => {
    const viewport = element as HTMLElement;
    viewport.scrollLeft = Math.min(160, viewport.scrollWidth - viewport.clientWidth);
    viewport.scrollTop = Math.min(100, viewport.scrollHeight - viewport.clientHeight);
    return { left: viewport.scrollLeft, top: viewport.scrollTop };
  });
  assert.ok(scroll.left > 0 || scroll.top > 0, "zoomed Canvas can scroll");
  return { controls, percentage };
}

// Edge headless's Playwright dragTo emitted no HTML drag events for these
// draggable Kit buttons. Dispatch the real DOM events to exercise the shared
// palette and Canvas handlers, while keeping native pointer dragging as an
// explicitly unverified interaction.
async function dispatchSyntheticKitPartDrop(
  page: Page,
  kind: "concept" | "link",
  label: string,
  position: { x: number; y: number },
) {
  const { types, accepted, dropped, dropPrevented } = await page.evaluate(({ kind, label, position }) => {
    const part = Array.from(document.querySelectorAll<HTMLButtonElement>(
      `.tutorial-practice-panel:not([hidden]) .kit-palette-part.is-${kind}:not(:disabled)`,
    )).find((candidate) => candidate.textContent?.includes(label));
    const canvas = document.querySelector<HTMLElement>(
      '.tutorial-practice-panel:not([hidden]) .concept-canvas',
    );
    if (!part || !canvas) {
      throw new Error(`Kit ${kind}部品またはCanvasが見つかりません`);
    }

    const dataTransfer = new DataTransfer();
    part.dispatchEvent(
      new DragEvent("dragstart", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
      }),
    );

    const types = Array.from(dataTransfer.types);
    if (!types.includes("application/x-kbcm-kit-part")) {
      throw new Error(
        `ドラッグデータが生成されていません: ${JSON.stringify(types)}`,
      );
    }

    const rect = canvas.getBoundingClientRect();
    const x = rect.left + position.x * (rect.width / canvas.offsetWidth);
    const y = rect.top + position.y * (rect.height / canvas.offsetHeight);
    const dragOver = new DragEvent("dragover", {
      bubbles: true,
      cancelable: true,
      dataTransfer,
      clientX: x,
      clientY: y,
    });
    canvas.dispatchEvent(dragOver);
    const accepted = dragOver.defaultPrevented;

    let dropped = false;
    let dropPrevented = false;
    if (accepted) {
      const drop = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer,
        clientX: x,
        clientY: y,
      });
      canvas.dispatchEvent(drop);
      dropped = true;
      dropPrevented = drop.defaultPrevented;
    }
    part.dispatchEvent(
      new DragEvent("dragend", {
        bubbles: true,
        dataTransfer,
      }),
    );
    return { types, accepted, dropped, dropPrevented };
  }, { kind, label, position });

  assert.ok(
    types.includes("application/x-kbcm-kit-part"),
    "Kit palette dragstart provides its expected MIME type",
  );
  assert.equal(accepted, true, "Canvas accepts the synthetic Kit palette drop");
  assert.equal(dropped, true, "synthetic Kit drop is dispatched to Canvas");
  assert.equal(dropPrevented, true, "Canvas prevents the browser's default drop behavior");
}

const sbReconnectGuidance = "リンクのラベルをダブルクリックすると、両端の接続が外れます。";
const sbDragGuidance = "選択したリンクの端を接続する概念へドラッグしてください。";

async function readPracticeDrawerLayout(drawer: Locator) {
  await drawer.waitFor();
  return drawer.evaluate((element) => {
    const { left, top, width } = element.getBoundingClientRect();
    const heading = element.querySelector("h2")!.getBoundingClientRect();
    const field = element.querySelector("input")!.getBoundingClientRect();
    return {
      left: left + window.scrollX, top: top + window.scrollY, width,
      padding: getComputedStyle(element).padding,
      headingInset: [heading.left - left, heading.top - top],
      fieldInset: field.left - left,
    };
  });
}

async function assertSbGuidanceFits(guidance: Locator) {
  assert.ok(await guidance.isVisible());
  const fits = await guidance.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = Array.from(range.getClientRects());
    return lines.length > 0 && lines.every(({ left, right }) =>
      left >= 0 && right <= document.documentElement.clientWidth
    ) && element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight;
  });
  assert.ok(fits, "all SB guidance text fits at 390px");
}

async function dragSbLinkEnd(panel: Locator, handle: Locator, node: Locator, mobile = false) {
  const page = panel.page();
  await node.scrollIntoViewIfNeeded();
  await handle.scrollIntoViewIfNeeded();
  const start = await handle.boundingBox();
  const end = await node.boundingBox();
  assert.ok(start && end, "SB link handle and destination have bounding boxes");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 6 });
    const guidance = panel.locator(".canvas-connection-guidance p").filter({ hasText: /^選択したリンクの端/ });
    await guidance.waitFor();
    const text = await guidance.innerText();
    assert.ok(text.startsWith(sbDragGuidance), text);
    assert.ok(!text.includes("Concept"), text);
    if (mobile) await assertSbGuidanceFits(guidance);
  } finally {
    await page.mouse.up();
  }
}

// Delay frame callbacks scheduled by this click until after the next user action.
async function clickWithDeferredFrames(button: Locator) {
  const frames = await button.page().evaluateHandle(() => {
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const queued = new Map<number, FrameRequestCallback>();
    let nextId = -1;
    document.addEventListener("click", () => {
      window.requestAnimationFrame = (callback) => {
        const id = nextId--;
        queued.set(id, callback);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        if (!queued.delete(id)) cancel(id);
      };
    }, { capture: true, once: true });
    return {
      restore() {
        window.requestAnimationFrame = request;
        window.cancelAnimationFrame = cancel;
      },
      async release() {
        await new Promise<void>((resolve) => request((time) => {
          for (const callback of queued.values()) callback(time);
          queued.clear();
          resolve();
        }));
      },
    };
  });
  try {
    await button.click();
  } finally {
    await frames.evaluate((control) => control.restore());
  }
  return async () => {
    await frames.evaluate((control) => control.release());
    await frames.dispose();
  };
}

const directory = process.env.SBKB_BROWSER_SCREENSHOTS ?? join(tmpdir(), `sbkb-kb-practice-${Date.now()}-${process.pid}`);
const viteCacheDir = join(process.cwd(), `.kb-practice-vite-cache-${Date.now()}-${process.pid}`);
await mkdir(directory, { recursive: true });
const vite = await createServer({
  configLoader: "runner",
  cacheDir: viteCacheDir,
  server: { host: "127.0.0.1", port: 0 },
});
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

try {
  await vite.listen();
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL ?? "msedge",
  });

  for (const width of [1366, 1440]) {
    const height = width === 1366 ? 768 : 900;

    for (const state of ["login", "unpublished", "waiting", "ended"] as const) {
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
      });
      if (state !== "login")
        await context.addInitScript(() =>
          sessionStorage.setItem(
            "stage1-access-token",
            "SYNTHETIC_LEARNER_TOKEN_ONLY",
          ),
        );
      const page = await context.newPage();
      await installApiFixture(page, state);
      await page.goto(vite.resolvedUrls!.local[0]!);
      const heading =
        state === "login"
          ? "アクセスコードを入力"
          : state === "unpublished"
            ? "学習者フローはまだ利用できません"
            : state === "ended"
              ? "実施は終了しました"
              : "実施の開始を待っています";
      await page.getByRole("heading", { name: heading }).waitFor();
      await captureBeforeAfter(page, `learner-${state}`, width, directory);
      if (state === "login") {
        const input = page.getByLabel("アクセスコード", { exact: true });
        assert.equal(await input.getAttribute("placeholder"), "アクセスコードを入力");
        assert.equal(await page.locator(".home-practice-card").count(), 0);
        assert.equal(
          await page.locator('a[href="/tutorial"]').count(),
          0,
          "signed-out code entry has no practice entry",
        );
        await input.focus();
        assert.equal(
          await input.evaluate((element) => getComputedStyle(element).outlineStyle),
          "solid",
        );
        await input.fill(syntheticAccessCode);
        const accessRequestStarted = page.waitForRequest(
          (request) => new URL(request.url()).pathname === "/api/me",
        );
        await page.getByRole("button", { name: "続行" }).click();
        const accessRequest = await accessRequestStarted;
        assert.equal(accessRequest.method(), "GET");
        assert.ok(
          (await accessRequest.headerValue("authorization"))?.startsWith("Bearer "),
          "existing access-code request still uses the Bearer header",
        );
        await page.getByRole("heading", { name: "研究者トップ" }).waitFor();
      }
      if (state === "ended")
        assert.equal(await page.locator(".map-editor-page").count(), 0);
      await context.close();
    }

    const learnerToken = syntheticAccessCode;
    const p02Context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const p02Page = await p02Context.newPage();
    const p02ApiObservations: Array<{
      path: string;
      method: string;
      hasBearer: boolean;
    }> = [];
    const p02ClaimSecrets: string[] = [];
    p02Page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path === "/api/experiment-client/claim")
        p02ClaimSecrets.push(request.headers()["x-experiment-client"] ?? "");
      if (path.startsWith("/api/"))
        p02ApiObservations.push({
          path,
          method: request.method(),
          hasBearer: (request.headers().authorization ?? "").startsWith("Bearer "),
        });
    });
    await installApiFixture(p02Page, "p02");
    await p02Page.goto(vite.resolvedUrls!.local[0]!);
    await p02Page.getByLabel("アクセスコード", { exact: true }).fill(learnerToken);
    await p02Page.getByRole("button", { name: "続行", exact: true }).click();
    await p02Page.getByRole("heading", { name: "活動の案内" }).waitFor();
    const practiceCard = p02Page.locator(".session-practice-card");
    assert.equal(await practiceCard.count(), 1);
    const practiceLink = practiceCard.getByRole("button", { name: /練習を開く/ });
    assert.equal(
      await p02Page.getByRole("button", { name: "セッションを開始", exact: true }).isEnabled(),
      false,
      "session start stays disabled until all three practice modes are completed",
    );
    assert.equal(await p02Page.locator(".map-editor-page").count(), 0);
    await assertNoHorizontalOverflow(p02Page, "p02-practice-card", width);
    await captureBeforeAfter(p02Page, "learner-p02-practice-card", width, directory);
    let practiceLinkKeyboardFocused = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      await p02Page.keyboard.press("Tab");
      if (await practiceLink.evaluate((element) => element.matches(":focus-visible"))) {
        practiceLinkKeyboardFocused = true;
        break;
      }
    }
    assert.equal(practiceLinkKeyboardFocused, true);
    assert.equal(
      await practiceLink.evaluate((element) => getComputedStyle(element).outlineStyle),
      "solid",
      "P02 practice card link has visible keyboard focus",
    );
    const beforeTutorialRequestIndex = p02ApiObservations.length;
    const claimsBeforePractice = p02ApiObservations.filter(request => request.path === "/api/experiment-client/claim").length;
    await practiceLink.click();
    assert.equal(new URL(p02Page.url()).pathname, "/");
    await openPracticeProgress(p02Page);
    await p02Page.getByRole("button", { name: "練習を終了", exact: true }).waitFor();
    assert.equal(
      await p02Page.getByRole("button", { name: "練習を終了", exact: true }).isDisabled(),
      true,
      "incomplete practice cannot be marked finished",
    );
    assert.equal(
      await p02Page.evaluate(() => sessionStorage.getItem("stage1-access-token")),
      learnerToken,
      "learner authentication survives entry to tutorial",
    );
    await closePracticeProgress(p02Page);
    const seed = p02Page.locator('[data-concept-id="practice-sb-seed-photosynthesis"]');
    const priorPanel = p02Page.locator(".tutorial-practice-panel:not([hidden])");
    const priorCount = priorPanel.locator(".tutorial-task-progress [role=status]");
    assert.equal(await priorCount.innerText(), "0 / 6 件達成");
    await seed.locator(".concept-seed-tag").waitFor();
    await seed.click();
    await seed.press("Enter");
    await seed.press("Delete");
    assert.equal(await priorPanel.locator(".map-editor-drawer").count(), 0);
    assert.equal(await seed.locator("h3").innerText(), "光合成");
    const start = await seed.boundingBox();
    assert.ok(start);
    assert.ok(await seed.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x + 30, y + 30)), start), "drag begins on the seed");
    await p02Page.mouse.move(start.x + 30, start.y + 30);
    await p02Page.mouse.down();
    await p02Page.mouse.move(start.x + 90, start.y + 60, { steps: 6 });
    await p02Page.mouse.up();
    await expect(priorCount).toHaveText("1 / 6 件達成");
    await p02Page.getByRole("button", { name: "＋ 概念", exact: true }).click();
    await p02Page.getByLabel("概念名").fill("光合成");
    await priorPanel.getByText(duplicateConceptWarning, { exact: true }).waitFor();
    await p02Page.getByRole("button", { name: "概念を追加" }).click();
    assert.equal(await p02Page.locator(".concept-node").count(), 2);
    const own = priorPanel.locator(".concept-node").filter({ hasNot: p02Page.locator(".concept-seed-tag") });
    await own.press("Enter");
    await priorPanel.getByLabel("概念名").fill("合成練習概念");
    await priorPanel.getByRole("button", { name: "保存", exact: true }).click();
    await own.getByRole("heading", { name: "合成練習概念" }).waitFor();
    await priorPanel.getByRole("button", { name: "＋ リンク" }).click();
    await priorPanel.getByLabel("リンク名").fill("関係する");
    await priorPanel.getByRole("button", { name: "接続を開始" }).click();
    const handles = priorPanel.locator(".link-connector.is-temporary");
    await dragSbLinkEnd(priorPanel, handles.locator(".is-source"), seed);
    await dragSbLinkEnd(priorPanel, handles.locator(".is-target"), own);
    await handles.waitFor({ state: "detached" });
    assert.equal(await priorCount.innerText(), "4 / 6 件達成");
    await own.press("Enter");
    await priorPanel.getByLabel("概念名").fill("光合成");
    await priorPanel.getByRole("button", { name: "保存", exact: true }).click();
    await own.press("Enter");
    await priorPanel.getByRole("button", { name: "削除", exact: true }).click();
    await p02Page.getByRole("dialog", { name: "概念を削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
    assert.equal(await p02Page.locator(".concept-node").count(), 1);
    assert.equal(await seed.locator("h3").innerText(), "光合成");
    assert.equal(await priorCount.innerText(), "5 / 6 件達成");
    const tutorialRequests = p02ApiObservations.slice(beforeTutorialRequestIndex);

    const allowedPracticeReads = new Set([
      "/api/experiment-status",
      "/api/sessions/00000000-0000-4000-8000-000000000001/flow",
    ]);
    const unexpectedTutorialRequests = tutorialRequests.filter(
      (request) =>
        request.method !== "GET" ||
        !allowedPracticeReads.has(request.path),
    );

    assert.deepEqual(
      unexpectedTutorialRequests,
      [],
      "inline practice must not send mutations or unexpected API requests",
    );
    await openPracticeProgress(p02Page);
    await p02Page.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
    await p02Page.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.equal(await p02Page.locator(".session-practice-card").count(), 1);
    assert.equal(
      await p02Page.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(),
      true,
      "returning before finishing cannot unlock the session",
    );
    assert.equal(p02ApiObservations.filter(request => request.path === "/api/experiment-client/claim").length, claimsBeforePractice, "practice does not regenerate client registration (including StrictMode setup)");
    assert.equal(
      await p02Page.evaluate(() => sessionStorage.getItem("stage1-access-token")),
      learnerToken,
      "learner authentication and client registration survive inline return",
    );

    // F5 remains the same logical tab, and must use the same server-owned
    // client secret instead of registering a new (PENDING) device candidate.
    const originalClaimSecret = p02ClaimSecrets.at(-1);
    assert.ok(originalClaimSecret, "initial client claim contains a secret");
    const cacheKey = "sbkb-experiment-client-v1:00000000-0000-4000-8000-000000000001";
    const cachedIdentity = await p02Page.evaluate(key => sessionStorage.getItem(key), cacheKey);
    assert.ok(cachedIdentity, "F5 identity is cached in this tab");
    const claimsBeforeReload = p02ClaimSecrets.length;
    await p02Page.reload();
    await p02Page.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.ok(p02ClaimSecrets.length > claimsBeforeReload, "F5 rechecks the server binding");
    assert.equal(p02ClaimSecrets.at(-1), originalClaimSecret, "F5 reuses the existing client secret");
    assert.equal(await p02Page.evaluate(key => sessionStorage.getItem(key), cacheKey), cachedIdentity);

    // Duplicate-tab storage is copied, but it must never be treated as an
    // additional owner of the original secret (nor issue a claim request).
    const duplicatePage = await p02Context.newPage();
    await duplicatePage.addInitScript(({ token, key, value }) => {
      sessionStorage.setItem("stage1-access-token", token);
      sessionStorage.setItem(key, value);
    }, { token: learnerToken, key: cacheKey, value: cachedIdentity! });
    await installApiFixture(duplicatePage, "p02");
    let duplicateClaims = 0;
    duplicatePage.on("request", request => {
      if (new URL(request.url()).pathname === "/api/experiment-client/claim") duplicateClaims++;
    });
    await duplicatePage.goto(vite.resolvedUrls!.local[0]!);
    await duplicatePage.getByRole("heading", { name: "この画面は別タブで利用中です" }).waitFor();
    assert.equal(duplicateClaims, 0, "duplicate tab must not claim copied credentials");
    await duplicatePage.close();
    assert.equal(await p02Page.getByRole("heading", { name: "活動の案内" }).count(), 1);
    await p02Context.close();

    for (const failure of ["ended", "switched", "expired", "temporary-server", "temporary-network"] as const) {
      const guardContext = await browser.newContext({ viewport: { width, height } });
      await guardContext.addInitScript(token => sessionStorage.setItem("stage1-access-token", token), learnerToken);
      const guardPage = await guardContext.newPage();
      await installApiFixture(guardPage, "p02");
      await guardPage.goto(vite.resolvedUrls!.local[0]!);
      await guardPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(guardPage);
      const temporary = failure === "temporary-server" || failure === "temporary-network";
      await closePracticeProgress(guardPage);
      await guardPage.getByRole("button", { name: "＋ 概念", exact: true }).click();
      await guardPage.getByLabel("概念名").fill(`停止前の練習概念-${failure}`);
      await guardPage.getByRole("button", { name: "概念を追加" }).click();
      assert.equal(await guardPage.locator(".concept-node").count(), 2);
      const guardProgressKey = `sbkb-practice-progress-v1:00000000-0000-4000-8000-000000000001:${requestDigest(learnerToken)}:PRIOR`;
      const guardSavedProgress = await guardPage.evaluate((key) => sessionStorage.getItem(key), guardProgressKey);
      assert.ok(guardSavedProgress, `${failure} retains the last locally saved practice record`);
      let canRecover = false;
      await guardPage.route("**/api/sessions/*/flow", route => {
        if (temporary) {
          if (!canRecover) {
            return failure === "temporary-server"
              ? json(route, { error: "safety_lookup_unavailable" }, 503)
              : route.abort("failed");
          }
          return json(route, syntheticSessionFlow("00000000-0000-4000-8000-000000000001", "SBKB_INTEGRATION_V1", false));
        }
        return json(route, {
          error: failure === "ended" ? "experiment_ended" : failure === "switched" ? "experiment_client_stale" : "authentication_required",
        }, failure === "expired" ? 401 : 409);
      });
      await guardPage.evaluate(() => window.dispatchEvent(new Event("focus")));
      if (temporary) {
        await guardPage.getByRole("heading", { name: "接続を再確認しています", exact: true }).waitFor();
        assert.equal(await guardPage.locator(".concept-node").count(), 2);
        assert.equal(await guardPage.getByRole("heading", { name: "利用状態を確認できません" }).count(), 0);
        canRecover = true;
        await guardPage.getByRole("button", { name: "接続状態を再確認" }).click();
        await openPracticeProgress(guardPage);
        assert.equal(await guardPage.locator(".concept-node").count(), 2, "temporary outage preserves local practice state");
      } else {
        await guardPage.getByRole("heading", { name: failure === "ended" ? "実施は終了しました" : "利用状態を確認できません", exact: true }).waitFor();
        assert.equal(await guardPage.getByRole("heading", { name: "操作の練習", exact: true }).count(), 0);
        assert.equal(await guardPage.evaluate((key) => sessionStorage.getItem(key), guardProgressKey), guardSavedProgress, `${failure} stops practice without deleting its saved record`);
      }
      await guardContext.close();
    }

    const corruptPracticeContext = await browser.newContext({ viewport: { width, height } });
    const corruptPriorKey = `sbkb-practice-progress-v1:00000000-0000-4000-8000-000000000001:${requestDigest(learnerToken)}:PRIOR`;
    const legacyCompletionKey = `sbkb-practice-complete-v1:00000000-0000-4000-8000-000000000001:${requestDigest(learnerToken)}`;
    await corruptPracticeContext.addInitScript(({ token, progressKey, completionKey }) => {
      sessionStorage.setItem("stage1-access-token", token);
      sessionStorage.setItem(progressKey, "{broken-json");
      sessionStorage.setItem(completionKey, "1");
    }, { token: learnerToken, progressKey: corruptPriorKey, completionKey: legacyCompletionKey });
    const corruptPracticePage = await corruptPracticeContext.newPage();
    await installApiFixture(corruptPracticePage, "p02");
    await corruptPracticePage.goto(vite.resolvedUrls!.local[0]!);
    await corruptPracticePage.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.equal(await corruptPracticePage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(), true, "corrupt practice progress cannot use a stale completion marker to unlock start");
    await corruptPracticePage.getByRole("button", { name: /練習を開く/ }).click();
    await openPracticeProgress(corruptPracticePage);
    await corruptPracticePage.getByText("保存された練習データを読み取れないため、練習を再開できません。保存データを確認してください。", { exact: true }).waitFor();
    assert.equal(await corruptPracticePage.getByRole("button", { name: /やり直|初期化/ }).count(), 0, "corrupt progress has no reset action");
    assert.equal(await corruptPracticePage.evaluate(key => sessionStorage.getItem(key), corruptPriorKey), "{broken-json", "unreadable saved progress is preserved");
    assert.equal(await corruptPracticePage.evaluate(key => sessionStorage.getItem(key), legacyCompletionKey), "1", "the existing completion marker is not cleared");
    await corruptPracticeContext.close();

    const failedWriteContext = await browser.newContext({ viewport: { width, height } });
    await failedWriteContext.addInitScript(token => {
      sessionStorage.setItem("stage1-access-token", token);
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key: string, value: string) {
        if (key.startsWith("sbkb-practice-progress-v1:")) throw new DOMException("Synthetic quota failure", "QuotaExceededError");
        originalSetItem.call(this, key, value);
      };
    }, learnerToken);
    const failedWritePage = await failedWriteContext.newPage();
    await installApiFixture(failedWritePage, "p02");
    await failedWritePage.goto(vite.resolvedUrls!.local[0]!);
    await failedWritePage.getByRole("button", { name: /練習を開く/ }).click();
    await openPracticeProgress(failedWritePage);
    await closePracticeProgress(failedWritePage);
    await failedWritePage.getByRole("button", { name: "＋ 概念", exact: true }).click();
    await failedWritePage.getByLabel("概念名").fill("保存失敗してはいけない概念");
    await failedWritePage.getByRole("button", { name: "概念を追加" }).click();
    assert.equal(await failedWritePage.locator(".concept-node").count(), 1, "a failed local write does not commit the map change in React state");
    assert.equal(await failedWritePage.locator(".concept-node h3").innerText(), "光合成");
    assert.equal(await failedWritePage.locator('.tutorial-task-progress [role="status"]').innerText(), "0 / 6 件達成", "a failed write cannot award the add task");
    assert.match(await failedWritePage.getByRole("alert").innerText(), /保存できませんでした/);
    await openPracticeProgress(failedWritePage);
    await failedWritePage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
    await failedWritePage.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.equal(await failedWritePage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(), true, "a failed practice write cannot unlock P02");
    await failedWriteContext.close();

    const failedRenameContext = await browser.newContext({ viewport: { width, height } });
    const failedRenameKey = `sbkb-practice-progress-v1:00000000-0000-4000-8000-000000000001:${requestDigest(learnerToken)}:PRIOR`;
    const failedRenameProgress = {
      taskSetVersion: 2,
      concepts: [{ id: "practice-rename-failure", label: "保存前の名前", positionX: 80, positionY: 80, createdAt: "", updatedAt: "" }],
      links: [],
      completedTasks: ["concept.add"],
      linkCreation: null,
    };
    await failedRenameContext.addInitScript(({ token, progressKey, progress }) => {
      sessionStorage.setItem("stage1-access-token", token);
      sessionStorage.setItem(progressKey, JSON.stringify({ version: 1, sessionId: "00000000-0000-4000-8000-000000000001", step: "PRIOR", value: progress }));
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key: string, value: string) {
        if (key === progressKey) throw new DOMException("Synthetic quota failure", "QuotaExceededError");
        originalSetItem.call(this, key, value);
      };
    }, { token: learnerToken, progressKey: failedRenameKey, progress: failedRenameProgress });
    const failedRenamePage = await failedRenameContext.newPage();
    await installApiFixture(failedRenamePage, "p02");
    await failedRenamePage.goto(vite.resolvedUrls!.local[0]!);
    await failedRenamePage.getByRole("button", { name: /練習を開く/ }).click();
    await openPracticeProgress(failedRenamePage);
    const failedRenamePanel = failedRenamePage.locator(".tutorial-practice-panel:not([hidden])");
    await openPracticeProgress(failedRenamePage);
    await failedRenamePage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).click();
    await closePracticeProgress(failedRenamePage);
    await failedRenamePanel.locator(".concept-node").click();
    await failedRenamePanel.getByLabel("概念名").fill("保存されない名前");
    await failedRenamePanel.locator(".map-editor-drawer").getByRole("button", { name: "保存", exact: true }).click();
    assert.equal(await failedRenamePanel.locator(".concept-node h3").innerText(), "保存前の名前", "a failed rename write keeps the last persisted label visible");
    assert.equal(await failedRenamePanel.locator('.tutorial-task-progress [role="status"]').innerText(), "1 / 6 件達成", "a failed rename write cannot earn the rename task");
    assert.match(await failedRenamePage.getByRole("alert").innerText(), /保存できませんでした/);
    await failedRenameContext.close();

    const legacyPriorContext = await browser.newContext({ viewport: { width, height } });
    const legacyPriorSessionId = "00000000-0000-4000-8000-000000000001";
    const legacyPriorDigest = requestDigest(syntheticAccessCode);
    const legacyPriorKey = `sbkb-practice-progress-v1:${legacyPriorSessionId}:${legacyPriorDigest}:PRIOR`;
    const legacyPriorCompletionKey = `sbkb-practice-complete-v1:${legacyPriorSessionId}:${legacyPriorDigest}`;
    const legacyPriorProgress = {
      concepts: [
        { id: "practice-legacy-a", label: "以前の名前", positionX: 80, positionY: 80, createdAt: "", updatedAt: "" },
        { id: "practice-legacy-b", label: "既存概念", positionX: 280, positionY: 180, createdAt: "", updatedAt: "" },
      ],
      links: [{ id: "practice-legacy-link", mapId: "practice", sourceConceptId: "practice-legacy-a", targetConceptId: "practice-legacy-b", label: "関連" }],
      completedTasks: ["concept.add", "concept.move", "link.add"],
      linkCreation: null,
    };
    await legacyPriorContext.addInitScript(({ token, sessionId, progressKey, completionKey, progress }) => {
      sessionStorage.setItem("stage1-access-token", token);
      sessionStorage.setItem(progressKey, JSON.stringify({ version: 1, sessionId, step: "PRIOR", value: progress }));
      sessionStorage.setItem(completionKey, "1");
    }, { token: syntheticAccessCode, sessionId: legacyPriorSessionId, progressKey: legacyPriorKey, completionKey: legacyPriorCompletionKey, progress: legacyPriorProgress });
    const legacyPriorPage = await legacyPriorContext.newPage();
    await installApiFixture(legacyPriorPage, "p02");
    await legacyPriorPage.goto(vite.resolvedUrls!.local[0]!);
    await legacyPriorPage.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.equal(await legacyPriorPage.getByRole("button", { name: "セッションを開始", exact: true }).isEnabled(), false, "an SB-only legacy record does not bypass the existing all-practice start gate");
    await legacyPriorPage.getByRole("button", { name: /練習を開く/ }).click();
    await openPracticeProgress(legacyPriorPage);
    await legacyPriorPage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).click();
    assert.equal(await legacyPriorPage.locator(".tutorial-practice-panel:not([hidden]) .concept-node").count(), 2, "a legacy SB map remains readable");
    assert.equal(await legacyPriorPage.locator(".tutorial-practice-panel:not([hidden]) .concept-node h3").first().innerText(), "以前の名前");
    assert.equal(await legacyPriorPage.locator(".concept-seed-tag").count(), 0);
    assert.equal(await legacyPriorPage.evaluate((key) => sessionStorage.getItem(key), legacyPriorKey),
      JSON.stringify({ version: 1, sessionId: legacyPriorSessionId, step: "PRIOR", value: legacyPriorProgress }));
    assert.equal(await legacyPriorPage.locator('.tutorial-practice-panel:not([hidden]) .tutorial-task-progress [role="status"]').innerText(), "3 / 6 件達成", "legacy achievements are preserved in the six-task list");
    await legacyPriorContext.close();

    // Initial material fetch 503 is retryable; no new client owner is claimed.
    const retryContext = await browser.newContext({ viewport: { width, height } });
    await retryContext.addInitScript(token => sessionStorage.setItem("stage1-access-token", token), learnerToken);
    const retryPage = await retryContext.newPage();
    await installApiFixture(retryPage, "p02");
    let materialRequests = 0;
    let allowMaterial = false;
    await retryPage.route("**/api/experiment-material", route => {
      materialRequests++;
      return !allowMaterial
        ? json(route, { error: "safety_lookup_unavailable" }, 503)
        : json(route, { sbInstructions: "合成SB案内", kbInstructions: "合成KB案内", integrationInstructions: "合成統合案内" });
    });
    await retryPage.goto(vite.resolvedUrls!.local[0]!);
    await retryPage.getByRole("heading", { name: "接続状態を確認できません", exact: true }).waitFor();
    allowMaterial = true;
    await retryPage.getByRole("heading", { name: "活動の案内" }).waitFor({ timeout: 25000 });
    assert.ok(materialRequests >= 2, "transient material fetch recovers automatically");
    await retryContext.close();

    const startContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await startContext.addInitScript(({ token, completionKey }) => {
      sessionStorage.setItem("stage1-access-token", token);
      // Synthetic fixture: this separate start-flow scenario assumes practice
      // was already completed. Real completion is tested by tutorial gestures.
      sessionStorage.setItem(completionKey, "1");
    }, {
      token: learnerToken,
      completionKey: `sbkb-practice-complete-v1:00000000-0000-4000-8000-000000000001:${requestDigest(learnerToken)}`,
    });
    const startPage = await startContext.newPage();
    await installApiFixture(startPage, "p02");
    await startPage.goto(vite.resolvedUrls!.local[0]!);
    await startPage.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.equal(
      await startPage.getByRole("button", { name: "セッションを開始", exact: true }).isEnabled(),
      true,
      "previously completed practice unlocks session start",
    );
    await startPage.reload();
    await startPage.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.equal(
      await startPage.getByRole("button", { name: "セッションを開始", exact: true }).isEnabled(),
      true,
      "same-tab F5 restores the previously completed practice start gate",
    );
    const sessionStart = startPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/sessions/00000000-0000-4000-8000-000000000001/start" &&
        response.request().method() === "POST",
    );
    await startPage.getByRole("button", { name: "セッションを開始", exact: true }).click();
    await sessionStart;
    await startPage.getByRole("button", { name: "開始する", exact: true }).waitFor();
    assert.equal(await startPage.getByRole("heading", { name: "活動の案内" }).count(), 0);
    assert.equal(await startPage.locator(".map-editor-page").count(), 0);
    await startContext.close();

    const legacyContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await legacyContext.addInitScript((token) => {
      sessionStorage.setItem("stage1-access-token", token);
    }, learnerToken);
    const legacyPage = await legacyContext.newPage();
    await installApiFixture(legacyPage, "legacy-session");
    await legacyPage.goto(vite.resolvedUrls!.local[0]!);
    await legacyPage.getByRole("button", { name: "セッションを開始", exact: true }).waitFor();
    assert.equal(await legacyPage.locator(".session-practice-card").count(), 0);
    assert.equal(
      await legacyPage.getByRole("link", { name: "操作の練習", exact: true }).getAttribute("href"),
      "/tutorial",
      "legacy protocol keeps its existing practice link",
    );
    await assertNoHorizontalOverflow(legacyPage, "legacy-session-guide", width);
    await legacyContext.close();

    if (width === 1366) {
      const expired = await browser.newContext({ viewport: { width, height } });
      try {
        const page = await expired.newPage();
        await page.addInitScript(() => {
          if (location.pathname === "/tutorial") sessionStorage.setItem("stage1-access-token", "SYNTHETIC_EXPIRED_ONLY");
        });
        const requests: string[] = [];
        await page.route("**/api/**", route => {
          const path = new URL(route.request().url()).pathname;
          requests.push(route.request().method() + " " + path);
          return route.fulfill({ status: 401, json: {} });
        });
        await page.goto(new URL("/tutorial", vite.resolvedUrls!.local[0]!).href);
        await page.getByRole("heading", { name: "練習へのアクセスを確認できませんでした" }).waitFor();
        assert.equal(await page.locator(".tutorial-practice-panel, .map-editor-page").count(), 0);
        assert.ok(requests.length > 0 && requests.every(request => request === "GET /api/me"));
        const beforeReturn = requests.length;
        // Home checks connectivity separately from authentication.
        await page.route("**/api/health", route => {
          if (route.request().method() !== "GET") return route.fallback();
          return route.fulfill({ json: { database: true } });
        });
        const health = page.waitForResponse(response => new URL(response.url()).pathname === "/api/health" && response.ok());
        await page.getByRole("link", { name: "トップへ戻って再入力する" }).press("Enter");
        await health;
        await page.locator("#home-access-code").waitFor();
        assert.equal(await page.locator("#home-access-code").inputValue(), "");
        assert.equal(await page.locator(".tutorial-practice-panel, .map-editor-page").count(), 0);
        assert.ok(requests.length > beforeReturn && requests.every(request => request === "GET /api/me"));
      } finally {
        await expired.close();
      }
    }

    const tutorialContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const tutorialPage = await tutorialContext.newPage();
    // The 1440px run completes every practice task *inside* the P02 session,
    // then verifies the same-tab F5/start handoff. The 1366px run also checks
    // the Kit layout at 390px before/after the browser event-path gestures.
    const inlineP02 = width === 1440;
    const p02SessionId = "00000000-0000-4000-8000-000000000001";
    const p02FlowPath = `/api/sessions/${p02SessionId}/flow`;
    const tutorialApiRequests: Array<{ path: string; method: string; emptyRetryReport?: true }> = [];
    const tutorialPracticeBodies: unknown[] = [];
    const tutorialClaimSecrets: string[] = [];
    tutorialPage.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      const method = request.method();
      if (path.startsWith("/api/")) {
        const recorded: (typeof tutorialApiRequests)[number] = { path, method };
        if (path === `/api/sessions/${p02SessionId}/delivery-status` && method === "POST") {
          const body = request.postDataJSON();
          const counters = ["attempts", "pending", "retrying", "acknowledged", "capacityLost",
            "expiredLost", "rejectedLost", "storageLost"];
          if (body?.lastResponse === "NONE" && counters.every((key) => body[key] === 0)) {
            recorded.emptyRetryReport = true;
          }
        }
        tutorialApiRequests.push(recorded);
      }
      if (path === "/api/tutorial/kit-practice/check" && request.method() === "POST") {
        tutorialPracticeBodies.push(request.postDataJSON());
      }
      if (path === "/api/experiment-client/claim")
        tutorialClaimSecrets.push(request.headers()["x-experiment-client"] ?? "");
    });
    if (inlineP02) {
      await installApiFixture(tutorialPage, "p02");
      await tutorialPage.goto(vite.resolvedUrls!.local[0]!);
      await tutorialPage.getByLabel("アクセスコード", { exact: true }).fill(syntheticAccessCode);
      await tutorialPage.getByRole("button", { name: "続行", exact: true }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      const practiceCardText = await tutorialPage.locator(".session-practice-card").innerText();
      assert.ok(!practiceCardText.includes("練習内容はこのタブで再開できるよう保存されます"));
      assert.ok(!practiceCardText.includes("この操作案内は正式な研究説明・同意取得を代替しません"));
      assert.equal(await tutorialPage.getByText("この操作案内は正式な研究説明・同意取得を代替しません。", { exact: true }).count(), 0);
      assert.equal(
        await tutorialPage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(),
        true,
        "P02 start is gated before all actual practice operations",
      );
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
    } else {
      await tutorialPage.goto(`${vite.resolvedUrls!.local[0]}tutorial`);
    }
    await installTutorialKitPracticeFixture(tutorialPage);
    await openPracticeProgress(tutorialPage);
    let practiceRequestIndex = tutorialApiRequests.length;
    let tutorialClaimsBeforePractice = tutorialClaimSecrets.length;
    const activeTutorialPanel = tutorialPage.locator(".tutorial-practice-panel:not([hidden])");
    assert.equal(await activeTutorialPanel.locator(".tutorial-map-heading p").count(), 0);
    if (!inlineP02) assert.deepEqual(tutorialApiRequests, [], "standalone tutorial makes no request before KB assessment");
    assert.equal(
      await tutorialPage.getByRole("button", { name: "練習を終了" }).isDisabled(),
      true,
      "practice cannot end before all three modes are complete",
    );
    assert.equal(
      await tutorialPage.getByRole("button", { name: /やり直|初期化/ }).count(),
      0,
      "practice has no reset or restart action",
    );
    await assertPracticeWireframe(activeTutorialPanel, "Scratch-Build");
    const sbSeed = activeTutorialPanel.locator('[data-concept-id="practice-sb-seed-photosynthesis"]');
    const sbNodes = activeTutorialPanel.locator('.concept-node:not([data-concept-id="practice-sb-seed-photosynthesis"])');
    assert.equal(await activeTutorialPanel.locator(".concept-node").count(), 1);
    assert.equal(await sbSeed.locator("h3").innerText(), "光合成");
    assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress [role=status]").innerText(), "0 / 6 件達成");
    await tutorialPage.screenshot({ path: join(directory, `sb-seed-${width}.png`), fullPage: true });
    await expect(tutorialPage.getByRole("heading", { name: "操作の練習", exact: true })).toBeVisible();
    await activeTutorialPanel.locator(".tutorial-map-heading").scrollIntoViewIfNeeded();
    await captureBeforeAfter(tutorialPage, "tutorial-prior", width, directory);
    assert.equal(
      await tutorialPage
        .getByRole("button", { name: "Scratch-Buildの練習", exact: true })
        .getAttribute("aria-pressed"),
      "true",
      "初期状態ではScratch-Buildが選択されている",
    );
    assert.equal(await tutorialPage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).isDisabled(), true);
    assert.equal(await tutorialPage.getByRole("button", { name: "統合マップの練習", exact: true }).isDisabled(), true);
    assert.equal(await tutorialPage.getByRole("button", { name: "次へ：Kit-Buildの練習", exact: true }).isDisabled(), true);
    assert.deepEqual(
      await activeTutorialPanel.locator(".tutorial-task-progress ol").innerText(),
      `○ 概念を追加する\n○ 概念の名前を変更する\n○ 概念をドラッグで移動する\n○ リンクの両端をつないで作成する\n○ リンクの接続先を変更する。${sbReconnectGuidance}\n○ 概念またはリンクを削除する`,
      "new SB practice lists the six actions without repeating each status visually",
    );
    assert.equal(
      await activeTutorialPanel.locator(".tutorial-task-progress li").first().getAttribute("aria-label"),
      "概念を追加する：未完了",
    );
    assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress > p:not([role='status'])").count(), 0, "SB task helper copy is removed");
    assert.equal(await tutorialPage.locator("header .tutorial-practice-description[role='note']").count(), 0, "tutorial header omits the removed progress-storage note");
    let sbZoom = await exerciseCanvasZoomControls(activeTutorialPanel);
    let sbWritesBeforeActions = tutorialApiRequests.filter((request) => request.method !== "GET").length;
    await closePracticeProgress(tutorialPage);
    await tutorialPage.getByRole("button", { name: "＋ 概念", exact: true }).click();
    await tutorialPage.getByLabel("概念名").fill("合成A");
    await tutorialPage.getByRole("button", { name: "概念を追加" }).click();
    if (inlineP02) await activeTutorialPanel.getByText("保存済み", { exact: true }).waitFor();
    assert.equal(await sbNodes.count(), 1);
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "1 / 6 件達成",
      "adding a local SB concept completes only the add task",
    );
    const sbConceptNode = sbNodes.first();
    await sbConceptNode.click();
    const sbConceptName = activeTutorialPanel.getByLabel("概念名");
    const sbEditDrawer = activeTutorialPanel.locator(".map-editor-drawer");
    await sbConceptName.fill("合成A");
    await sbEditDrawer.getByRole("button", { name: "保存", exact: true }).click();
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "1 / 6 件達成", "saving an unchanged concept name does not earn the rename task");

    await sbConceptNode.click();
    await activeTutorialPanel.getByLabel("概念名").fill("   ");
    assert.equal(await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "保存", exact: true }).isDisabled(), true, "an empty concept name cannot be saved");
    await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "編集を閉じる" }).click();
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "1 / 6 件達成", "an empty name does not earn the rename task");

    await sbConceptNode.click();
    await activeTutorialPanel.getByLabel("概念名").fill("取消された名前");
    await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "編集を閉じる" }).click();
    assert.equal(await sbConceptNode.locator("h3").innerText(), "合成A", "closing the editor cancels the draft name");
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "1 / 6 件達成", "cancelled name changes do not earn the rename task");

    await sbConceptNode.click();
    await activeTutorialPanel.getByLabel("概念名").fill("合成A変更");
    await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "保存", exact: true }).click();
    assert.equal(await sbConceptNode.locator("h3").innerText(), "合成A変更");
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "2 / 6 件達成", "a changed and locally saved concept name earns the rename task");
    if (inlineP02) {
      const priorKey = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:PRIOR`;
      const initialStoredProgress = await tutorialPage.evaluate((key) => sessionStorage.getItem(key), priorKey);
      assert.ok(initialStoredProgress, "the active Session's SB practice map and task progress are saved in this tab");
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      assert.equal(await tutorialPage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(), true);
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await sbNodes.count(), 1, "reopening from P02 restores the unfinished SB map");
      assert.equal(await sbNodes.locator("h3").innerText(), "合成A変更");
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "2 / 6 件達成");

      await tutorialPage.reload();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await sbNodes.count(), 1, "same-tab reload restores the SB map");
      assert.equal(await sbNodes.locator("h3").innerText(), "合成A変更", "same-tab reload restores the renamed concept");
      assert.equal(await sbSeed.count(), 1, "resume does not duplicate the seed");
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "2 / 6 件達成");

      await tutorialPage.evaluate((token) => sessionStorage.setItem("stage1-access-token", token), syntheticOtherAccessCode);
      await tutorialPage.reload();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      assert.equal(await tutorialPage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(), true);
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await sbNodes.count(), 0, "another authorized Session does not inherit the first Session's map");
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "0 / 6 件達成");
      await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();

      await tutorialPage.evaluate((token) => sessionStorage.setItem("stage1-access-token", token), syntheticAccessCode);
      await tutorialPage.reload();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await sbNodes.count(), 1, "switching back restores only the original Session's saved map");
      assert.equal(await sbNodes.locator("h3").innerText(), "合成A変更");
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "2 / 6 件達成");
      const practiceStorage = await tutorialPage.evaluate(() => Object.entries(sessionStorage)
        .filter(([key]) => key.startsWith("sbkb-practice-progress-v1:")));
      assert.equal(practiceStorage.length, 1, "only the SB progress touched in this scenario has been saved");
      assert.ok(practiceStorage[0]?.[0].includes(p02SessionId), "the saved record is scoped to the original Session");
      assert.ok(practiceStorage.every(([key, value]) => !key.includes(syntheticAccessCode) && !key.includes(syntheticOtherAccessCode) && !value.includes(syntheticAccessCode) && !value.includes(syntheticOtherAccessCode)), "practice progress never stores an access code");
      practiceRequestIndex = tutorialApiRequests.length;
      tutorialClaimsBeforePractice = tutorialClaimSecrets.length;
      sbWritesBeforeActions = tutorialApiRequests.filter((request) => request.method !== "GET").length;
      sbZoom = await exerciseCanvasZoomControls(activeTutorialPanel);
    }
    // Keep the first concept and add two more without resetting the local map.
    for (const label of ["合成B", "合成C"]) {
      await closePracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "＋ 概念", exact: true }).click();
      await tutorialPage.getByLabel("概念名").fill(label);
      await tutorialPage.getByRole("button", { name: "概念を追加" }).click();
    }
    assert.equal(await sbNodes.count(), 3);
    await sbNodes.first().click();
    assert.equal(
      tutorialApiRequests.filter((request) => request.method !== "GET").length,
      sbWritesBeforeActions,
      "zooming and selecting an SB practice concept issue no write request",
    );
    await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "編集を閉じる" }).click();
    const movingNode = sbNodes.first();
    await movingNode.scrollIntoViewIfNeeded();
    const moving = await movingNode.boundingBox();
    assert.ok(moving, "first SB concept has a bounding box");
    await tutorialPage.mouse.move(moving.x + 30, moving.y + 30);
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(moving.x + 100, moving.y + 75, { steps: 6 });
    await tutorialPage.mouse.up();
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "3 / 6 件達成",
      "moving a concept completes the second task",
    );
    await sbNodes.nth(2).click();
    await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "削除" }).click();
    await tutorialPage.getByRole("dialog", { name: "概念を削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "4 / 6 件達成",
      "deleting a concept earns the deletion task",
    );
    await tutorialPage.getByRole("button", { name: "＋ リンク", exact: true }).click();
    await tutorialPage.getByLabel("リンク名").fill("合成リンク");
    await tutorialPage.getByRole("button", { name: "接続を開始" }).click();

    await activeTutorialPanel.getByText(/リンクの両端を対応する概念へドラッグしてください。/).waitFor();

    const connectTemporary = async (source: number, target: number, first: "source" | "target" = "source") => {
      const second = first === "source" ? "target" : "source";
      const nodesByEndpoint = { source, target };
      await activeTutorialPanel.locator(`.link-connector.is-temporary .link-connector-handle.is-${first}`)
        .first().dragTo(sbNodes.nth(nodesByEndpoint[first]));
      assert.equal(await activeTutorialPanel.locator(`.link-connector.is-temporary .link-connector-handle.is-${first}.is-connected`).count(), 1);
      await activeTutorialPanel.locator(`.link-connector.is-temporary .link-connector-handle.is-${second}`)
        .first().dragTo(sbNodes.nth(nodesByEndpoint[second]));
      await activeTutorialPanel.locator(".link-connector.is-temporary").first()
        .waitFor({ state: "detached" });
    };
    await dragSbLinkEnd(
      activeTutorialPanel,
      activeTutorialPanel.locator(".is-temporary .is-target"),
      sbNodes.nth(1),
    );
    await activeTutorialPanel.getByRole("button", { name: "合成リンクをキャンセル" }).click();
    await activeTutorialPanel.locator(".link-connector.is-temporary").waitFor({ state: "detached" });
    await tutorialPage.getByRole("button", { name: "＋ リンク", exact: true }).click();
    await tutorialPage.getByLabel("リンク名").fill("合成リンク");
    await tutorialPage.getByRole("button", { name: "接続を開始" }).click();
    await connectTemporary(0, 1, inlineP02 ? "target" : "source");
    assert.equal(await sbZoom.percentage.innerText(), "150%", "SB link handles work after zoom and scroll");
    assert.equal(await sbNodes.count(), 2);
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "5 / 6 件達成",
      "connecting both endpoints earns the link creation task",
    );
    const sbLink = activeTutorialPanel.locator(".link-connector:not(.is-temporary)").first();
    const sbLinkId = await sbLink.getAttribute("data-connector-id");
    assert.ok(sbLinkId, "the connected SB link has a stable ID");
    const assertDirection = async (linkId: string, source: string, label: string, target: string) => {
      const hit = activeTutorialPanel.locator(".concept-edge-hit-target")
        .and(activeTutorialPanel.getByRole("button", {
          name: `リンク ${linkId}: ${source} → ${label} → ${target}`,
          exact: true,
        }));
      // A horizontal SVG path has a zero-height box even when it is drawn.
      await hit.waitFor({ state: "attached", timeout: 5000 });
      const targetNode = activeTutorialPanel.locator(".concept-node").filter({
        has: tutorialPage.getByRole("heading", { name: target, exact: true }),
      });
      const targetId = await targetNode.getAttribute("data-concept-id");
      assert.ok(targetId);
      const geometry = await hit.locator("..").locator(".concept-edge-path[marker-end]").evaluate((element, targetId) => {
        const path = element as SVGPathElement;
        const node = path.closest(".concept-canvas")
          ?.querySelector<HTMLElement>(`.concept-node[data-concept-id="${CSS.escape(targetId)}"]`);
        if (!node) throw new Error("Arrow target concept is missing");
        const end = path.getPointAtLength(path.getTotalLength());
        const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = node;
        const dx = Math.max(left - end.x, end.x - left - width, 0);
        const dy = Math.max(top - end.y, end.y - top - height, 0);
        return { distance: Math.hypot(dx, dy), x: end.x, y: end.y, left, top, width, height };
      }, targetId);
      assert.ok(geometry.distance < 3, `arrow must end at ${target}: ${JSON.stringify(geometry)}`);
    };
    await assertDirection(sbLinkId, "合成A変更", "合成リンク", "合成B");
    const sbLabel = sbLink.getByRole("button", { name: /^リンク 合成リンクの中央/ });
    assert.equal(await sbLabel.innerText(), "合成リンク");
    const sbDrawer = activeTutorialPanel.getByRole("complementary", { name: "マップ編集", exact: true });
    const closeSbDrawer = sbDrawer.getByRole("button", { name: "編集を閉じる", exact: true });
    await sbNodes.first().press("Enter");
    await sbDrawer.getByRole("heading", { name: "概念を編集", exact: true }).waitFor();
    const conceptDrawerLayout = await readPracticeDrawerLayout(sbDrawer);
    await closeSbDrawer.click();
    const sbSavedPosition = await sbLink.getAttribute("style");
    await sbLabel.click();
    await sbDrawer.getByRole("heading", { name: "リンクを編集", exact: true }).waitFor();
    assert.deepEqual(await readPracticeDrawerLayout(sbDrawer), conceptDrawerLayout);
    await sbDrawer.getByRole("button", { name: "リンクを削除", exact: true }).waitFor();
    assert.equal(await sbDrawer.getByRole("button", { name: "接続を編集", exact: true }).count(), 0);
    await sbDrawer.getByRole("button", { name: "編集欄を閉じる", exact: true }).click();
    await sbDrawer.waitFor({ state: "detached" });
    await sbLabel.click();
    await sbDrawer.getByRole("button", { name: "接続を解除", exact: true }).click();
    const sbReconnect = activeTutorialPanel.locator(`.link-connector.is-reconnecting[data-connector-id="${sbLinkId}"]`);
    await sbReconnect.waitFor({ state: "visible" });
    assert.equal(await sbReconnect.getAttribute("style"), sbSavedPosition, "disconnect keeps the position of the selected link");
    assert.equal(await sbReconnect.locator(".link-connector-label").innerText(), "合成リンク", "disconnect preserves the SB link label");
    assert.equal(await sbReconnect.locator(".connection-handle-guide:visible").count(), 0, "disconnected SB endpoint guides are hidden while round handles remain available");
    assert.equal(await activeTutorialPanel.getByText(/端[AB]/).filter({ visible: true }).count(), 0, "endpoint names are not shown during reconnection");
    assert.equal(await sbReconnect.locator(".link-connector-handle").count(), 2, "both SB endpoint handles remain available");
    await sbDrawer.waitFor({ state: "detached" });
    assert.equal(await sbReconnect.locator(".link-connector-handle.is-connected").count(), 0, "the button disconnects both ends");
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "5 / 6 件達成");
    await sbReconnect.locator(".link-connector-label").dblclick();
    assert.equal(await sbReconnect.locator(".link-connector-handle.is-connected").count(), 0, "double-clicking an unconnected link leaves both ends disconnected");
    const sbLabelBounds = await sbReconnect.locator(".link-connector-label").boundingBox();
    assert.ok(sbLabelBounds);
    const sbPositionBeforeMove = await sbReconnect.getAttribute("style");
    await tutorialPage.mouse.move(sbLabelBounds.x + sbLabelBounds.width / 2, sbLabelBounds.y + sbLabelBounds.height / 2);
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(sbLabelBounds.x + sbLabelBounds.width / 2 + 55, sbLabelBounds.y + sbLabelBounds.height / 2 + 28, { steps: 5 });
    await tutorialPage.mouse.up();
    assert.notEqual(await sbReconnect.getAttribute("style"), sbPositionBeforeMove, "the disconnected SB link body can be moved");
    assert.equal(await sbReconnect.locator(".link-connector-label").innerText(), "合成リンク", "moving preserves the SB link label");
    await sbReconnect.locator(".link-connector-handle.is-source").dragTo(sbNodes.first());
    assert.equal(await sbReconnect.locator(".link-connector-handle.is-source.is-connected").count(), 1, "one SB endpoint can be reconnected independently");
    await sbReconnect.locator(".link-connector-label").dblclick();
    assert.equal(await sbReconnect.locator(".link-connector-handle.is-source.is-connected").count(), 0, "double-clicking a partially reconnected link disconnects its first end again");
    assert.equal(await sbReconnect.locator(".link-connector-handle.is-target.is-connected").count(), 0, "double-clicking a partially reconnected link leaves both ends disconnected");
    await sbReconnect.locator(".link-connector-handle.is-target").dragTo(sbNodes.nth(1));
    await sbReconnect.locator(".link-connector-handle.is-source").dragTo(sbNodes.nth(1));
    await sbReconnect.getByRole("alert").filter({ hasText: "同じ概念には両端を接続できません" }).waitFor();
    assert.equal(await sbReconnect.locator(".is-target.is-connected").count(), 1);
    assert.equal(await sbReconnect.locator(".is-source.is-connected").count(), 0);
    await sbReconnect.locator(".link-connector-handle.is-source").dragTo(sbNodes.first());
    await sbReconnect.waitFor({ state: "detached" });
    const sbRestoredLink = activeTutorialPanel.locator(`.link-connector:not(.is-temporary):not(.is-reconnecting)[data-connector-id="${sbLinkId}"]`);
    await sbRestoredLink.waitFor({ state: "visible" });
    assert.equal(await sbRestoredLink.locator(".link-connector-label").innerText(), "合成リンク", "reconnecting preserves the original SB link and label");
    await assertDirection(sbLinkId, "合成A変更", "合成リンク", "合成B");
    const sbMovedPosition = await sbRestoredLink.getAttribute("style");
    await sbRestoredLink.locator(".link-connector-label").dblclick();
    await sbReconnect.waitFor();
    assert.equal(await sbReconnect.getAttribute("style"), sbMovedPosition);
    assert.equal(await sbReconnect.locator(".link-connector-handle.is-connected").count(), 0, "double-click also disconnects a saved link");
    await sbReconnect.getByRole("button", { name: "合成リンクの接続編集を取消", exact: true }).click();
    await sbRestoredLink.waitFor();
    await assertDirection(sbLinkId, "合成A変更", "合成リンク", "合成B");
    await tutorialPage.getByRole("button", { name: "＋ 概念", exact: true }).click();
    await tutorialPage.getByLabel("概念名").fill("片端確認");
    await tutorialPage.getByRole("button", { name: "概念を追加" }).click();
    const sbThird = sbNodes.filter({ hasText: "片端確認" });
    await sbRestoredLink.locator(".is-source").dragTo(sbThird);
    await assertDirection(sbLinkId, "片端確認", "合成リンク", "合成B");
    await sbRestoredLink.locator(".is-target").dragTo(sbNodes.first(), { targetPosition: { x: 16, y: 16 } });
    await assertDirection(sbLinkId, "片端確認", "合成リンク", "合成A変更");
    await sbRestoredLink.locator(".is-target").dragTo(sbNodes.nth(1), {
      // The link label overlaps the center of this concept at 150%.
      targetPosition: { x: 16, y: 16 },
    });
    await assertDirection(sbLinkId, "片端確認", "合成リンク", "合成B");
    const sbTaskCount = activeTutorialPanel.locator('.tutorial-task-progress [role="status"]');
    assert.equal(await sbTaskCount.innerText(), "6 / 6 件達成");
    await activeTutorialPanel.getByRole("button", { name: "＋ 概念", exact: true }).click();
    if (!inlineP02) {
      await verifyDuplicateConceptWarning(sbDrawer, "合成B", "概念を追加", directory, "sb-practice-duplicate");
    }
    await activeTutorialPanel.getByLabel("概念名").fill("削除する概念");
    await activeTutorialPanel.getByRole("button", { name: "概念を追加", exact: true }).click();
    await activeTutorialPanel.getByRole("heading", { name: "削除する概念", exact: true }).click();
    await activeTutorialPanel.getByRole("button", { name: "削除", exact: true }).click();
    await tutorialPage.getByRole("dialog", { name: "概念を削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
    assert.equal(await sbTaskCount.innerText(), "6 / 6 件達成");
    assert.equal(await activeTutorialPanel.getByRole("heading", { name: "削除する概念", exact: true }).count(), 0);
    assert.equal(await tutorialPage.getByText("通常の学習Sessionとは別の練習", { exact: true }).count(), 0);
    const readNodes = (nodes: typeof sbNodes) => nodes.evaluateAll((elements) => elements.map((element) => ({
      label: element.querySelector("h3")?.textContent,
      position: [(element as HTMLElement).style.left, (element as HTMLElement).style.top],
    })));
    const sbSnapshot = await readNodes(sbNodes);
    const allSbNodes = await readNodes(activeTutorialPanel.locator(".concept-node"));
    const sbLinkPosition = await activeTutorialPanel.locator(`.link-connector[data-connector-id="${sbLinkId}"]`).getAttribute("style");
    if (inlineP02) {
      const priorKey = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:PRIOR`;
      const sourceId = await sbThird.getAttribute("data-concept-id");
      const targetId = await sbNodes.nth(1).getAttribute("data-concept-id");
      assert.ok(sourceId && targetId);
      const conceptById = (id: string) => activeTutorialPanel.locator(`[data-concept-id="${id}"]`);
      const ids = await sbNodes.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-concept-id")));
      await activeTutorialPanel.getByRole("button", { name: "＋ 概念", exact: true }).click();
      await verifyDuplicateConceptWarning(sbDrawer, "合成B", "概念を追加", directory, "sb-practice-duplicate");
      await sbDrawer.getByRole("button", { name: "概念を追加", exact: true }).press("Enter");
      await sbDrawer.waitFor({ state: "hidden" });
      const addedId = await sbNodes.evaluateAll((nodes, before) =>
        nodes.map((node) => node.getAttribute("data-concept-id")).find((id) => !before.includes(id)), ids);
      assert.ok(addedId);
      await conceptById(sourceId).press("Enter");
      await verifyDuplicateConceptWarning(sbDrawer, "合成B", "保存");
      await sbDrawer.getByRole("button", { name: "保存", exact: true }).press("Enter");
      await sbDrawer.waitFor({ state: "hidden" });
      const savedDirection = await tutorialPage.evaluate(({ key, id }) => {
        const value = JSON.parse(sessionStorage.getItem(key) ?? "null")?.value;
        const link = value?.links.find((candidate: { id: string }) => candidate.id === id);
        return [link?.sourceConceptId, link?.targetConceptId];
      }, { key: priorKey, id: sbLinkId });
      assert.deepEqual(savedDirection, [sourceId, targetId]);
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      await tutorialPage.reload();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      const releaseFrames = await clickWithDeferredFrames(
        tutorialPage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }),
      );
      await expect(activeTutorialPanel.getByRole("heading", { name: "Scratch-Buildの練習", exact: true })).toBeVisible();
      await closePracticeProgress(tutorialPage);
      const resumedSbLink = activeTutorialPanel.locator(`.link-connector:not(.is-temporary):not(.is-reconnecting)[data-connector-id="${sbLinkId}"]`);
      await resumedSbLink.waitFor({ state: "visible" });
      assert.equal(await resumedSbLink.locator(".link-connector-label").innerText(), "合成リンク", "same-tab practice resume restores the saved link ID and label");
      assert.equal(await resumedSbLink.getAttribute("style"), sbLinkPosition);
      assert.equal(await activeTutorialPanel.getByText(duplicateConceptWarning, { exact: true }).count(), 0);
      for (const id of [sourceId, targetId, addedId]) {
        assert.equal(await conceptById(id).locator("h3").innerText(), "合成B", "resume preserves each duplicate concept ID");
      }
      const resumedSource = conceptById(sourceId);
      await expect(resumedSource).toHaveCount(1);
      await expect(resumedSource).toBeVisible();
      await expect(resumedSource).toHaveAttribute("tabindex", "0");
      assert.notEqual(sourceId, "practice-sb-seed-photosynthesis");
      await resumedSource.focus();
      await expect(resumedSource).toBeFocused();
      const scrollBeforeFrames = await tutorialPage.evaluate(() => [window.scrollX, window.scrollY]);
      await releaseFrames();
      await expect(resumedSource).toBeFocused();
      assert.deepEqual(await tutorialPage.evaluate(() => [window.scrollX, window.scrollY]), scrollBeforeFrames);
      await tutorialPage.keyboard.press("Enter");
      await expect(resumedSource).toHaveClass(/\bis-editing\b/);
      await expect(sbDrawer.getByRole("heading", { name: "概念を編集", exact: true })).toBeVisible();
      const reopenedName = sbDrawer.getByLabel("概念名", { exact: true });
      await expect(reopenedName).toBeEditable();
      await expect(reopenedName).toHaveValue("合成B");
      await reopenedName.fill(" 合成B　");
      assert.equal(await sbDrawer.getByText(duplicateConceptWarning, { exact: true }).count(), 0, "unchanged name with whitespace stays quiet even with duplicates");
      await reopenedName.fill("片端確認");
      await sbDrawer.getByRole("button", { name: "保存", exact: true }).click();
      await conceptById(addedId).press("Enter");
      await sbDrawer.getByRole("button", { name: "削除", exact: true }).click();
      await tutorialPage.getByRole("dialog", { name: "概念を削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
      assert.deepEqual(await readNodes(sbNodes), sbSnapshot);
      await assertDirection(sbLinkId, "片端確認", "合成リンク", "合成B");
      console.log(`SB practice duplicate warning: keyboard, composition events, stable IDs and link after resume PASS (${width}px)`);
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).click();
      practiceRequestIndex = tutorialApiRequests.length;
      tutorialClaimsBeforePractice = tutorialClaimSecrets.length;
    }
    if (inlineP02) await expect(activeTutorialPanel.getByRole("heading", { name: "Kit-Buildの練習" })).toBeFocused();
    if (!inlineP02) {
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "次へ：Kit-Buildの練習", exact: true }).click();
    }
    await expect(activeTutorialPanel.getByRole("heading", { name: "Kit-Buildの練習", exact: true })).toBeFocused();
    await expect(tutorialPage.locator(".tutorial-practice-panel[hidden] :focus")).toHaveCount(0);
    await assertPracticeWireframe(activeTutorialPanel, "Kit-Build", "一時提出");
    const kbTasks = activeTutorialPanel.locator(".tutorial-task-progress");
    await expect(kbTasks.locator("li")).toHaveText([/部品を配置する/, /一時提出で完全一致を確認する/, /最終提出する/]);
    await activeTutorialPanel.locator("[data-opens=materials]").click();
    await openPracticeProgress(tutorialPage);
    await activeTutorialPanel.getByRole("region", { name: "パレット" }).getByRole("heading", { name: "パレット", exact: true }).waitFor();
    await activeTutorialPanel.getByRole("region", { name: "キットの一致確認" }).waitFor();
    assert.equal(
      await activeTutorialPanel.getByRole("searchbox", { name: "パレットを検索" }).count(),
      1,
      "KB practice reuses the production Kit palette",
    );
    assert.equal(await tutorialPage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).isDisabled(), false);
    assert.equal(await tutorialPage.getByRole("button", { name: "統合マップの練習", exact: true }).isDisabled(), true);
    assert.equal(
      await activeTutorialPanel.locator(".tutorial-task-progress [role='status']").innerText(),
      "0 / 3 件達成",
    );
    assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress > p:not([role='status'])").count(), 0, "KB task helper copy is removed");
    assert.equal(await activeTutorialPanel.locator(".concept-node").count(), 0, "new KB practice starts with an empty canvas");
    assert.equal(await activeTutorialPanel.locator(".link-connector:not(.is-temporary)").count(), 0, "new KB practice starts without placed links");
    assert.equal(await activeTutorialPanel.locator(".kit-palette-part.is-concept:not(:disabled)").count(), 3, "all three Kit concepts are available in the palette");
    assert.equal(await activeTutorialPanel.locator(".kit-palette-part.is-link:not(:disabled)").count(), 2, "both Kit links are available in the palette");
    await closePracticeProgress(tutorialPage);
    const kbPalette = activeTutorialPanel.locator(".is-kb-palette");
    await checkKitPalette(kbPalette, width === 1366);
    assert.equal(await kbPalette.getByText("未使用", { exact: true }).first().isVisible(), false);
    const kbCounts = kbPalette.locator(".kit-group-count");
    assert.deepEqual(await kbCounts.allTextContents(), ["3", "2"]);
    assert.equal(await kbPalette.locator('[data-part-state="未使用"]').count(), 5);
    const kbSearch = kbPalette.getByRole("searchbox");
    const kbConceptParts = kbPalette.getByRole("list", { name: "概念パレット" });
    const kbLinkParts = kbPalette.getByRole("list", { name: "リンクパレット" });
    await kbSearch.fill("必要とする");
    assert.deepEqual(await kbCounts.allTextContents(), ["0/3", "1/2"]);
    assert.equal(await kbConceptParts.getByRole("button").count(), 0);
    assert.equal(await kbLinkParts.getByRole("button", { name: /必要とする/ }).count(), 1);
    await kbSearch.clear();
    await captureBeforeAfter(tutorialPage, "tutorial-kit-build", width, directory);
    let kbZoom = await exerciseCanvasZoomControls(activeTutorialPanel);

    if (width === 1366) {
      await tutorialPage.setViewportSize({ width: 390, height: 844 });
      await assertNoHorizontalOverflow(tutorialPage, "mobile kit before gestures", 390);
      await tutorialPage.setViewportSize({ width, height });
    }
    assert.equal(await activeTutorialPanel.locator(".tutorial-tools form").count(), 0);
    const checkButton = activeTutorialPanel.getByRole("button", { name: "一時提出", exact: true });
    await expect(activeTutorialPanel.locator("[data-opens=materials]")).toHaveAttribute("aria-expanded", "true");
    await expect(kbTasks).toBeHidden();
    assert.equal(await activeTutorialPanel.locator(".tutorial-task-reference").count(), 0);
    const practiceCheckPath = "/api/tutorial/kit-practice/check";
    const checkResponse = () => tutorialPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === practiceCheckPath &&
        response.request().method() === "POST",
    );

    const practicePartSizes = () => kbPalette.locator(".kit-palette-part").evaluateAll((parts) =>
      parts.map((part) => [part.clientWidth, part.clientHeight]),
    );
    const availablePartSizes = await practicePartSizes();
    await dispatchSyntheticKitPartDrop(tutorialPage, "concept", "植物", { x: 160, y: 150 });
    await dispatchSyntheticKitPartDrop(tutorialPage, "concept", "光合成", { x: 430, y: 250 });
    const probeWidths = width === 1366 ? [1366, 390] : [1440];
    for (const probeWidth of probeWidths) {
      await tutorialPage.setViewportSize({ width: probeWidth, height: probeWidth === 390 ? 844 : height });
      const placed = await verifyKitDrawerDrop(tutorialPage, activeTutorialPanel, "practice", inlineP02 ? async () => {
        await openPracticeProgress(tutorialPage);
        await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
        await tutorialPage.reload();
        await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
        await tutorialPage.getByRole("heading", { name: "Kit-Buildの練習" }).waitFor();
      } : undefined);
      await placed.press("Enter");
      await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "パレットに戻す" }).click();
      await tutorialPage.getByRole("dialog", { name: "概念をパレットに戻しますか？", exact: true }).getByRole("button", { name: "パレットに戻す", exact: true }).click();
      await placed.waitFor({ state: "detached" });
    }
    await tutorialPage.setViewportSize({ width, height });
    while (parseInt(await kbZoom.percentage.innerText(), 10) < 150)
      await kbZoom.controls.getByRole("button", { name: "マップを拡大" }).click();
    const performLinkPart = activeTutorialPanel.locator(".kit-palette-part.is-link").filter({ hasText: "行う" });
    assert.equal(await performLinkPart.isEnabled(), true, "the first relation remains available until placed");
    await dispatchSyntheticKitPartDrop(tutorialPage, "link", "行う", { x: 290, y: 205 });
    const performTemporaryLink = activeTutorialPanel.locator(".link-connector.is-temporary");
    await performTemporaryLink.waitFor({ state: "visible" });
    await performLinkPart.getByText("接続中", { exact: true }).waitFor();
    assert.deepEqual(await practicePartSizes(), availablePartSizes, "used and connecting parts retain their size");
    await performTemporaryLink.locator(".is-target").dragTo(activeTutorialPanel.locator(".concept-node").nth(1));
    const kitFeedback = activeTutorialPanel.getByRole("region", { name: "キットのフィードバック" });
    async function assertFeedbackWithoutAnswers(count: string) {
      await kitFeedback.locator(".kit-feedback-counts").filter({ hasText: count }).waitFor();
      assert.equal(await kitFeedback.locator(".kit-feedback-counts").innerText(), count);
      assert.doesNotMatch(await kitFeedback.innerText(), /不足する関係|植物\s*→\s*光合成|光合成\s*→\s*二酸化炭素/);
    }
    const initialDraftCheck = checkResponse();
    await checkButton.click();
    const initialDraftResult = await (await initialDraftCheck).json();
    assert.deepEqual(initialDraftResult.relations, { matched: 0, total: 2 });
    assert.deepEqual(initialDraftResult.missingPairs, [
      { from: "植物", to: "光合成" }, { from: "光合成", to: "二酸化炭素" },
    ]);
    await assertFeedbackWithoutAnswers("関係 0/2");
    await kitFeedback.getByText("接続編集中の確認です。練習の達成状況には反映されません。").waitFor();
    assert.equal(await performTemporaryLink.locator(".kit-practice-feedback").count(), 0);
    await performTemporaryLink.getByRole("button", { name: "行うをキャンセル" }).click();
    await performTemporaryLink.waitFor({ state: "detached" });
    await dispatchSyntheticKitPartDrop(tutorialPage, "link", "行う", { x: 290, y: 205 });
    await connectTemporary(0, 1);
    await performTemporaryLink.waitFor({ state: "detached" });
    assert.equal(await activeTutorialPanel.locator(".concept-node").count(), 2, "palette placement adds both selected concepts");
    assert.equal(await activeTutorialPanel.locator(".link-connector:not(.is-temporary)").count(), 1, "palette placement adds the selected relation");

    await activeTutorialPanel.locator(".concept-node").nth(1).press("Enter");
    const conceptReturn = activeTutorialPanel.getByRole("complementary", { name: "概念の操作" });
    await conceptReturn.getByRole("button", { name: "パレットに戻す" }).click();
    await conceptReturn.getByRole("alert").filter({ hasText: "先にパレットに戻してください" }).waitFor();
    await activeTutorialPanel.locator(".concept-edge-hit-target").press("Enter");
    await activeTutorialPanel.getByRole("button", { name: "パレットに戻す", exact: true }).click();
    await tutorialPage.getByRole("dialog", { name: "リンクをパレットに戻しますか？", exact: true }).getByRole("button", { name: "パレットに戻す", exact: true }).click();
    await activeTutorialPanel.locator(".link-connector:not(.is-temporary)").waitFor({ state: "detached" });
    assert.equal(await activeTutorialPanel.locator('.kit-palette-part.is-link:not(:disabled) [title="行う"]').count(), 1);
    const returnedConcept = activeTutorialPanel.locator(".concept-node").nth(1);
    const returnedLabel = await returnedConcept.locator("h3").innerText();
    await returnedConcept.press("Enter");
    await conceptReturn.getByRole("button", { name: "パレットに戻す" }).click();
    await tutorialPage.getByRole("dialog", { name: "概念をパレットに戻しますか？", exact: true }).getByRole("button", { name: "パレットに戻す", exact: true }).click();
    await returnedConcept.waitFor({ state: "detached" });
    assert.equal(await activeTutorialPanel.locator(".kit-palette-part:not(:disabled)").filter({ hasText: returnedLabel }).count(), 1);
    await dispatchSyntheticKitPartDrop(tutorialPage, "concept", returnedLabel, { x: 420, y: 180 });
    await returnedConcept.waitFor();
    await dispatchSyntheticKitPartDrop(tutorialPage, "link", "行う", { x: 290, y: 205 });
    await connectTemporary(0, 1);
    await performTemporaryLink.waitFor({ state: "detached" });

    if (inlineP02) {
      const initialCheck = checkResponse();
      await checkButton.click();
      assert.equal((await initialCheck).status(), 200, "partial Kit check uses its synthetic fixture");
      assert.equal(await activeTutorialPanel.locator(".kit-feedback-result-heading").innerText(), "不一致");
      assert.equal(
        await activeTutorialPanel.locator(".kit-feedback-result-heading").getAttribute("class"),
        "kit-feedback-result-heading is-unmatched",
      );
      const feedback = activeTutorialPanel.getByRole("region", { name: "キットのフィードバック" });
      assert.equal(await feedback.locator(".kit-feedback-counts").innerText(), "関係 1/2");
      await checkFeedbackHeading(feedback, false);
      const [paletteBox, feedbackBox, canvasBox] = await Promise.all([
        kbPalette.boundingBox(),
        feedback.boundingBox(),
        activeTutorialPanel.locator(".concept-canvas-viewport").boundingBox(),
      ]);
      assert.ok(paletteBox && feedbackBox && canvasBox);
      assert.equal(canvasBox.x, 0);
      assert.equal(canvasBox.y, 0);
      assert.ok(feedbackBox.x + feedbackBox.width <= paletteBox.x);
      assert.ok(feedbackBox.y >= 0 && feedbackBox.y + feedbackBox.height <= canvasBox.height);
    }

    const performLinkId = await activeTutorialPanel.locator(".link-connector:not(.is-temporary)").getAttribute("data-connector-id");
    assert.ok(performLinkId);
    await activeTutorialPanel.locator(".concept-edge-hit-target").press("Enter");
    const kbDrawer = activeTutorialPanel.locator(".map-editor-workspace > .map-editor-drawer");
    await kbDrawer.getByRole("button", { name: "接続を編集" }).waitFor();
    assert.equal(await activeTutorialPanel.locator(".link-connector.is-selected").evaluate((element) =>
      getComputedStyle(element).borderTopColor), "rgb(29, 78, 216)");
    const labels = await activeTutorialPanel.locator(".concept-node h3").allInnerTexts();
    await expect(kbDrawer.locator(".link-label-fixed")).toHaveText("選択中のリンク：行う");
    await expect(kbDrawer.locator(".map-editor-drawer-hint")).toHaveText(labels.join(" → "));
    await expect(kbDrawer.locator(".kit-part-actions button")).toHaveText(["接続を編集", "向きを反転", "パレットに戻す"]);
    await tutorialPage.screenshot({ path: join(directory, `item35-practice-kb-link-drawer-${width}.png`), fullPage: true });
    const firstSavedPosition = await activeTutorialPanel.locator(`.link-connector[data-connector-id="${performLinkId}"]`).getAttribute("style");
    await kbDrawer.getByRole("button", { name: "接続を編集", exact: true }).click();
    const reconnectStatus = activeTutorialPanel.getByRole("region", { name: "保存済みリンクの接続編集" });
    await expect(activeTutorialPanel.getByText("接続編集中・未保存", { exact: true })).toBeVisible();
    await tutorialPage.screenshot({ path: join(directory, `item35-practice-kb-reconnect-${width}.png`), fullPage: true });
    const cancelStorageKey = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:KB`;
    const cancelBefore = inlineP02 ? await tutorialPage.evaluate(key => sessionStorage.getItem(key), cancelStorageKey) : null;
    if (inlineP02) {
      await tutorialPage.evaluate(key => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) {
            Storage.prototype.setItem = original;
            throw new DOMException("Synthetic quota failure", "QuotaExceededError");
          }
          return original.call(this, name, value);
        };
      }, cancelStorageKey);
      const draft = activeTutorialPanel.locator(`.link-connector.is-reconnecting[data-connector-id="${performLinkId}"]`);
      const draftLabel = draft.locator(".link-connector-label");
      const position = await draftLabel.boundingBox();
      assert.ok(position);
      await tutorialPage.mouse.move(position.x + position.width / 2, position.y + position.height / 2);
      await tutorialPage.mouse.down();
      await tutorialPage.mouse.move(position.x + position.width / 2 + 32, position.y + position.height / 2 + 18, { steps: 4 });
      await tutorialPage.mouse.up();
      await draft.locator(".is-source").dragTo(activeTutorialPanel.locator(".concept-node").nth(0));
      await draft.locator(".is-target").dragTo(activeTutorialPanel.locator(".concept-node").nth(1));
      await expect(reconnectStatus.getByRole("alert")).toHaveText("練習の変更を保存できませんでした。");
      assert.equal(await tutorialPage.evaluate(key => sessionStorage.getItem(key), cancelStorageKey), cancelBefore);
    }
    await reconnectStatus.getByRole("button", { name: "接続編集を取消", exact: true }).click();
    await expect(reconnectStatus).toHaveCount(0);
    await expect(activeTutorialPanel.locator(".link-connector-label")).toBeFocused();
    await expect(activeTutorialPanel.getByText("接続編集を取消し、保存済みの接続へ戻しました。", { exact: true })).toBeVisible();
    await expect(activeTutorialPanel.locator(".link-connector:not(.is-temporary)")).toHaveAttribute("data-connector-id", performLinkId);
    await expect(activeTutorialPanel.locator(`.link-connector[data-connector-id="${performLinkId}"]`)).toHaveAttribute("style", firstSavedPosition!);
    if (inlineP02) {
      assert.equal(await tutorialPage.evaluate(key => sessionStorage.getItem(key), cancelStorageKey), cancelBefore);
      await expect(activeTutorialPanel.getByText("保存済み", { exact: true })).toBeVisible();
    }
    await activeTutorialPanel.locator(".concept-edge-hit-target").press("Enter");
    await expect(kbDrawer.locator(".map-editor-drawer-hint")).toHaveText(labels.join(" → "));
    await kbDrawer.getByRole("button", { name: "編集欄を閉じる" }).click();
    await expect(activeTutorialPanel.locator(".link-connector-label")).toBeFocused();
    if (inlineP02) {
      const returnToGuide = async () => {
        await openPracticeProgress(tutorialPage);
        await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
        await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      };
      const reopenKit = async () => {
        await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
        await tutorialPage.getByRole("heading", { name: "Kit-Buildの練習" }).waitFor();
      };
      const kitKey = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:KB`;
      const assertPartialKitRestored = async (linkId: string) => {
        const saved = await tutorialPage.evaluate((key) => {
          const record = JSON.parse(sessionStorage.getItem(key) ?? "null") as {
            value?: {
              placedConcepts: Array<{ concept: { id: string; label: string } }>;
              placedLinks: Array<{ link: { id: string; label: string; sourceConceptId: string; targetConceptId: string } }>;
            };
          } | null;
          return record?.value;
        }, kitKey);
        assert.ok(saved, "Kit-Build progress is present in session storage");
        assert.deepEqual(saved.placedConcepts.map(({ concept }) => concept.label), ["植物", "光合成"]);
        assert.equal(saved.placedLinks.length, 1, "session storage has one saved Kit link");
        const [{ link }] = saved.placedLinks;
        assert.equal(link.id, linkId);
        assert.equal(link.label, "行う");
        assert.equal(link.sourceConceptId, saved.placedConcepts[0].concept.id);
        assert.equal(link.targetConceptId, saved.placedConcepts[1].concept.id);

        const links = activeTutorialPanel.locator(".link-connector:not(.is-temporary)");
        const restoredLink = links.and(activeTutorialPanel.locator(`[data-connector-id="${linkId}"]`));
        await restoredLink.waitFor();
        const restoredEdge = activeTutorialPanel.locator(".concept-edge-hit-target")
          .and(activeTutorialPanel.getByRole("button", { name: `リンク ${linkId}: 植物 → 行う → 光合成`, exact: true }));
        await restoredEdge.waitFor({ state: "attached" });
        assert.deepEqual(await activeTutorialPanel.locator(".concept-node h3").allTextContents(), ["植物", "光合成"]);
        assert.equal(await links.count(), 1);
        assert.equal(await restoredLink.locator(".link-connector-label").innerText(), link.label);
        assert.equal(await activeTutorialPanel.locator(".concept-edge-hit-target").count(), 1);
        assert.deepEqual(await activeTutorialPanel.locator(".kit-palette-part.is-concept:not(:disabled) > span").allTextContents(), ["二酸化炭素"]);
        assert.deepEqual(await activeTutorialPanel.locator(".kit-palette-part.is-link:not(:disabled) > span").allTextContents(), ["必要とする"]);
      };
      await returnToGuide();
      await reopenKit();
      await assertPartialKitRestored(performLinkId);
      await returnToGuide();
      await tutorialPage.evaluate(({ key, sessionId, conceptItems, linkItems }) => {
        const legacyProgress = {
          placedConcepts: [
            { kitConceptItemId: conceptItems.plant, concept: { id: "practice-kit-plant", label: "植物", positionX: 100, positionY: 120, createdAt: "", updatedAt: "" } },
            { kitConceptItemId: conceptItems.photosynthesis, concept: { id: "practice-kit-photosynthesis", label: "光合成", positionX: 420, positionY: 220, createdAt: "", updatedAt: "" } },
          ],
          placedLinks: [
            { kitLinkItemId: linkItems.perform, link: { id: "practice-kit-perform", mapId: "tutorial-photosynthesis-kb", sourceConceptId: "practice-kit-plant", targetConceptId: "practice-kit-photosynthesis", label: "行う" } },
          ],
          completedTasks: [],
          hasFullPlacementMismatch: false,
          correctedAfterMismatch: false,
          successfulRejudge: false,
          lastResult: null,
        };
        sessionStorage.setItem(key, JSON.stringify({ version: 1, sessionId, step: "KB", value: legacyProgress }));
      }, { key: kitKey, sessionId: p02SessionId, conceptItems: tutorialKitConceptItems, linkItems: tutorialKitLinkItems });
      await reopenKit();
      await assertPartialKitRestored("practice-kit-perform");
      practiceRequestIndex = tutorialApiRequests.length;
      tutorialClaimsBeforePractice = tutorialClaimSecrets.length;
    }

    const carbonDioxidePart = activeTutorialPanel
      .locator(".kit-palette-part.is-concept")
      .filter({ hasText: "二酸化炭素" });
    assert.equal(await carbonDioxidePart.isEnabled(), true);
    await dispatchSyntheticKitPartDrop(
      tutorialPage,
      "concept",
      "二酸化炭素",
      { x: 760, y: 350 },
    );
    await tutorialPage.waitForFunction(
      () => document.querySelectorAll(".tutorial-practice-panel:not([hidden]) .concept-node").length === 3,
    );
    assert.equal(
      await activeTutorialPanel.locator(".tutorial-task-progress [role='status']").innerText(),
      "0 / 3 件達成",
      "placement alone does not mark assessment or correction complete",
    );

    const neededLinkPart = activeTutorialPanel
      .locator(".kit-palette-part.is-link")
      .filter({ hasText: "必要とする" });
    assert.equal(await neededLinkPart.isEnabled(), true, "the relation palette item is available");
    await dispatchSyntheticKitPartDrop(
      tutorialPage,
      "link",
      "必要とする",
      { x: 760, y: 250 },
    );
    const temporaryLink = activeTutorialPanel.locator(".link-connector.is-temporary");
    await temporaryLink.waitFor({ state: "visible" });
    await connectTemporary(1, 2, "target");
    await temporaryLink.waitFor({ state: "detached" });
    assert.equal(await activeTutorialPanel.locator(".link-connector:not(.is-temporary)").count(), 2);
    assert.equal(await activeTutorialPanel.locator(".kit-palette-part:not(:disabled)").count(), 0, "all concepts and links are placed from the Kit palette");

    await expect(kbTasks.locator("progress")).toHaveAttribute("value", "1");
    const practiceFinal = activeTutorialPanel.getByRole("button", { name: "最終提出", exact: true });
    await expect(practiceFinal).toBeDisabled();
    const initialMatchedCheck = checkResponse();
    await checkButton.click();
    assert.equal((await initialMatchedCheck).status(), 200, "initially matched Kit check uses its synthetic fixture");
    assert.equal(
      await activeTutorialPanel.locator(".kit-feedback-result-heading").innerText(),
      "一致",
      "the first full placement can already match",
    );
    assert.equal(
      await activeTutorialPanel.locator(".kit-feedback-result-heading").getAttribute("class"),
      "kit-feedback-result-heading is-matched",
      "KB practice visually distinguishes a match",
    );
    assert.equal(
      await activeTutorialPanel.locator(".tutorial-task-progress [role='status']").innerText(),
      "2 / 3 件達成",
      "full placement and the first judgment complete even when it matches immediately",
    );
    assert.doesNotMatch(
      await activeTutorialPanel.locator(".kit-feedback-dialog-content").innerText(),
      /両端を一度逆に接続して判定/,
      "a first match permits submission without intentional mistakes",
    );
    assert.equal(await checkButton.isEnabled(), true);
    assert.equal(await activeTutorialPanel.locator(".kit-feedback-counts").innerText(), "関係 2/2");
    await checkFeedbackHeading(activeTutorialPanel, true);
    await openPracticeProgress(tutorialPage);
    assert.equal(await tutorialPage.getByRole("button", { name: "次へ：統合マップの練習", exact: true }).isDisabled(), true);
    await closePracticeProgress(tutorialPage);

    const requiredEdge = activeTutorialPanel
      .locator(".link-connector:not(.is-temporary)")
      .filter({ hasText: "必要とする" });
    await kbZoom.controls.getByRole("button", { name: "全体表示", exact: true }).click();
    const photosynthesisNode = activeTutorialPanel
      .locator(".concept-node")
      .filter({ hasText: "光合成" });
    const carbonDioxideNode = activeTutorialPanel
      .locator(".concept-node")
      .filter({ hasText: "二酸化炭素" });
    const requiredLinkId = await requiredEdge.getAttribute("data-connector-id");
    assert.ok(requiredLinkId, "the required relation has a stable Kit link ID");
    const requiredHitTarget = activeTutorialPanel.locator(".concept-edge-hit-target").filter({ visible: true })
      .and(activeTutorialPanel.getByRole("button", { name: new RegExp(requiredLinkId) }));
    const judgedLinks = activeTutorialPanel.locator("[data-practice-link-result]");
    async function assertRequiredLinkColor(status: "match" | "mismatch") {
      const label = status === "match" ? "一致" : "誤接続";
      const rgb = status === "match" ? "rgb(21, 128, 61)" : "rgb(185, 28, 28)";
      assert.equal(await requiredHitTarget.getAttribute("aria-description"), `判定：${label}`);
      const expected = {
        status,
        stroke: rgb,
        arrow: rgb,
      };
      const actual = await requiredHitTarget.evaluate((hitTarget) => {
        const group = hitTarget.parentElement!;
        const path = group.querySelector<SVGPathElement>(".concept-edge-path[marker-end]")!;
        const markerId = path.getAttribute("marker-end")!.slice(5, -1);
        return {
          status: group.dataset.practiceLinkResult,
          stroke: getComputedStyle(path).stroke,
          arrow: getComputedStyle(document.getElementById(markerId)!.querySelector("path")!).fill,
          width: Number.parseFloat(getComputedStyle(path).strokeWidth),
        };
      });
      const { width: strokeWidth, ...colors } = actual;
      assert.ok(strokeWidth >= 4, "judged links use a heavier stroke");
      assert.deepEqual(colors, expected);
      const symbol = requiredEdge.locator(`.kit-practice-feedback.is-${status}`);
      const [color, content] = await symbol.evaluate((element) => {
        const style = getComputedStyle(element, "::before");
        return [style.color, style.content];
      });
      assert.equal(color, rgb, "the judgment symbol keeps its color under selection");
      assert.ok(content.includes(status === "match" ? "✓" : "!"));
    }
    await activeTutorialPanel.getByText("✓ 一致（緑）").waitFor();
    await activeTutorialPanel.getByText("青い枠は選択中のリンクです。").waitFor();
    assert.equal(await judgedLinks.count(), 2);
    await requiredHitTarget.press("Enter");
    assert.equal(await requiredEdge.evaluate((element) =>
      getComputedStyle(element).borderTopColor), "rgb(29, 78, 216)");
    await assertRequiredLinkColor("match");
    await kbDrawer.getByRole("button", { name: "編集欄を閉じる" }).click();
    await assertDirection(requiredLinkId, "光合成", "必要とする", "二酸化炭素");
    const placedKitLabel = requiredEdge.locator(".link-connector-label");
    await placedKitLabel.hover();
    const placedKitLabelBounds = await placedKitLabel.boundingBox();
    assert.ok(placedKitLabelBounds);
    const dragStart = {
      x: placedKitLabelBounds.x + placedKitLabelBounds.width / 2,
      y: placedKitLabelBounds.y + placedKitLabelBounds.height / 2,
    };
    const dragHitsLabel = await placedKitLabel.evaluate(
      (label, point) => label.contains(document.elementFromPoint(point.x, point.y)),
      dragStart,
    );
    assert.ok(dragHitsLabel, "the drag starts on the placed Kit link label");
    const placedKitPositionBeforeMove = await requiredEdge.getAttribute("style");
    await tutorialPage.mouse.move(dragStart.x, dragStart.y);
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(placedKitLabelBounds.x + placedKitLabelBounds.width / 2 + 32, placedKitLabelBounds.y + placedKitLabelBounds.height / 2 + 18, { steps: 4 });
    await tutorialPage.mouse.up();
    assert.notEqual(await requiredEdge.getAttribute("style"), placedKitPositionBeforeMove, "a placed Kit link body can be dragged while connected");
    assert.equal(await requiredEdge.locator(".link-connector-label").innerText(), "必要とする", "dragging a placed Kit link preserves its label");
    const readKitLinkPosition = (connector: typeof requiredEdge) =>
      connector.evaluate((element) => {
        const { left, top } = (element as HTMLElement).style;
        return [parseFloat(left), parseFloat(top)];
      });
    async function assertSavedKitLinkPosition(expected: number[]) {
      if (!inlineP02) return;
      const key = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:KB`;
      const saved = await tutorialPage.evaluate(({ key, linkId }) => {
        const link = JSON.parse(sessionStorage.getItem(key) ?? "null")?.value?.placedLinks
          ?.find((item: { link: { id: string } }) => item.link.id === linkId)?.link;
        return [link?.labelPositionX ?? null, link?.labelPositionY ?? null];
      }, { key, linkId: requiredLinkId });
      assert.deepEqual(saved, expected, "KB saves the displayed link label position");
    }
    await assertSavedKitLinkPosition(await readKitLinkPosition(requiredEdge));
    await assertRequiredLinkColor("match");
    assert.equal(await activeTutorialPanel.locator(".kit-feedback-result-heading").innerText(), "一致", "moving the label keeps the current KB judgment");
    const plantTitle = activeTutorialPanel.getByRole("heading", { name: "植物", exact: true });
    await plantTitle.scrollIntoViewIfNeeded();
    const plantBounds = await plantTitle.boundingBox();
    assert.ok(plantBounds);
    const beforePlantMove = await plantTitle.locator("..").getAttribute("style");
    const plantX = plantBounds.x + plantBounds.width / 2;
    const plantY = plantBounds.y + plantBounds.height / 2;
    await tutorialPage.mouse.move(plantX, plantY);
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(plantX + 12, plantY - 12, { steps: 4 });
    await tutorialPage.mouse.up();
    assert.notEqual(await plantTitle.locator("..").getAttribute("style"), beforePlantMove);
    await assertRequiredLinkColor("match");
    while (Number((await kbZoom.percentage.innerText()).replace("%", "")) < 150)
      await kbZoom.controls.getByRole("button", { name: "マップを拡大" }).click();
    await activeTutorialPanel.locator(".concept-canvas-viewport").evaluate((element) => {
      const viewport = element as HTMLElement;
      viewport.scrollLeft = Math.min(160, viewport.scrollWidth - viewport.clientWidth);
      viewport.scrollTop = Math.min(100, viewport.scrollHeight - viewport.clientHeight);
    });
    await requiredEdge.locator(".link-connector-label").dblclick();
    const requiredReconnect = activeTutorialPanel.locator(`.link-connector.is-reconnecting[data-connector-id="${requiredLinkId}"]`);
    await requiredReconnect.waitFor({ state: "visible" });
    assert.equal(await requiredReconnect.locator(".connection-handle-guide:visible").count(), 0, "disconnected Kit endpoint guides are hidden while round handles remain available");
    assert.equal(await activeTutorialPanel.getByText(/端[AB]/).filter({ visible: true }).count(), 0, "endpoint names are not shown during reconnection");
    assert.equal(await requiredReconnect.locator(".link-connector-handle").count(), 2, "both Kit endpoint handles remain available");
    assert.equal(await judgedLinks.count(), 0, "no grading colors during a reconnection draft");
    assert.equal(await requiredReconnect.locator(".link-connector-handle.is-source.is-connected").count(), 0, "double-click disconnects a saved Kit link source");
    assert.equal(await requiredReconnect.locator(".link-connector-handle.is-target.is-connected").count(), 0, "double-click disconnects a saved Kit link target");
    async function checkDraftState() {
      const checked = checkResponse();
      const progressBefore = await activeTutorialPanel.locator(".tutorial-task-progress").innerText();
      await checkButton.click();
      const result = await (await checked).json();
      assert.deepEqual(result.relations, { matched: 1, total: 2 });
      assert.ok(!(tutorialPracticeBodies.at(-1) as { links: Array<{ id: string }> }).links.some((link: { id: string }) => link.id === requiredLinkId));
      assert.deepEqual(result.missingPairs, [{ from: "光合成", to: "二酸化炭素" }]);
      await assertFeedbackWithoutAnswers("関係 1/2");
      await kitFeedback.getByText("接続編集中の確認です。練習の達成状況には反映されません。").waitFor();
      assert.equal(await requiredReconnect.locator(".kit-practice-feedback").count(), 0);
      assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress").innerText(), progressBefore);
    }
    const checksBeforeReconnect = tutorialPracticeBodies.length;
    await checkDraftState();
    await activeTutorialPanel.getByRole("button", { name: "フィードバックを消す" }).click();
    await kitFeedback.waitFor({ state: "detached" });
    assert.equal(await judgedLinks.count(), 0);
    assert.equal(await activeTutorialPanel.locator(".kit-feedback-result-heading").count(), 0);
    await requiredReconnect.waitFor({ state: "visible" });
    await requiredReconnect.getByRole("button", { name: "必要とするの接続編集を取消" }).click();
    await requiredReconnect.waitFor({ state: "detached" });
    assert.equal(tutorialPracticeBodies.length, checksBeforeReconnect + 1);
    const canceledCheck = checkResponse();
    await checkButton.click();
    assert.equal((await (await canceledCheck).json()).matched, true);
    assert.deepEqual(tutorialPracticeBodies.at(-1), tutorialPracticeBodies[checksBeforeReconnect - 1],
      "canceling restores the same saved endpoints for judgment");
    let releaseJudgment!: () => void;
    let markJudgmentSeen!: () => void;
    const judgmentGate = new Promise<void>((resolve) => { releaseJudgment = resolve; });
    const judgmentSeen = new Promise<void>((resolve) => { markJudgmentSeen = resolve; });
    await tutorialPage.route(`**${practiceCheckPath}`, async (route) => {
      const original = syntheticKitPracticeResult(route.request().postDataJSON());
      markJudgmentSeen();
      await judgmentGate;
      await json(route, original);
    }, { times: 1 });
    await activeTutorialPanel.locator(".kit-feedback-result-heading").filter({ hasText: /^一致$/ }).waitFor();
    const heldJudgment = tutorialPage.waitForResponse((response) =>
      new URL(response.url()).pathname === practiceCheckPath && response.request().method() === "POST" &&
      response.request().postDataJSON().links.some((link: { id: string }) => link.id === requiredLinkId),
    );
    await checkButton.click();
    await judgmentSeen;
    await requiredEdge.locator(".link-connector-label").dblclick();
    await requiredReconnect.waitFor({ state: "visible" });

    await requiredReconnect.locator(".link-connector-handle.is-source").dragTo(carbonDioxideNode);
    assert.equal(await requiredReconnect.locator(".link-connector-handle.is-source.is-connected").count(), 1, "a partially reconnected Kit link keeps its first endpoint");
    await requiredReconnect.locator(".link-connector-handle.is-target").dragTo(carbonDioxideNode);
    await reconnectStatus.getByRole("alert").filter({ hasText: "同じ概念には両端を接続できません" }).waitFor();
    assert.equal(await requiredReconnect.locator(".is-source.is-connected").count(), 1);
    assert.equal(await requiredReconnect.locator(".is-target.is-connected").count(), 0);
    // The legacy record restored above owns a different ID than the initially placed link.
    const restoredPerformId = inlineP02 ? "practice-kit-perform" : performLinkId;
    const otherSavedLink = activeTutorialPanel.locator(`.link-connector:not(.is-temporary)[data-connector-id="${restoredPerformId}"]`);
    await expect(otherSavedLink).toHaveCount(1);
    await otherSavedLink.locator(".is-target").dragTo(carbonDioxideNode);
    await assertDirection(restoredPerformId, "植物", "行う", "光合成");
    await checkDraftState();
    await requiredReconnect.locator(".link-connector-label").dblclick();
    assert.equal(await requiredReconnect.locator(".link-connector-handle.is-source.is-connected").count(), 0, "repeating the action disconnects an already restored Kit end");
    assert.equal(await requiredReconnect.locator(".link-connector-handle.is-target.is-connected").count(), 0, "repeating the action clears both Kit ends");
    const kitLabelBounds = await requiredReconnect.locator(".link-connector-label").boundingBox();
    assert.ok(kitLabelBounds);
    const kitPositionBeforeMove = await requiredReconnect.getAttribute("style");
    await tutorialPage.mouse.move(kitLabelBounds.x + kitLabelBounds.width / 2, kitLabelBounds.y + kitLabelBounds.height / 2);
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(kitLabelBounds.x + kitLabelBounds.width / 2 + 45, kitLabelBounds.y + kitLabelBounds.height / 2 + 24, { steps: 5 });
    await tutorialPage.mouse.up();
    assert.notEqual(await requiredReconnect.getAttribute("style"), kitPositionBeforeMove, "the disconnected Kit link body can be moved");
    assert.equal(await requiredReconnect.locator(".link-connector-label").innerText(), "必要とする", "moving preserves the Kit link label");
    const kitPositionAfterReconnect = await readKitLinkPosition(requiredReconnect);
    const reconnectStorageKey = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:KB`;
    const savedBeforeFailure = inlineP02 ? await tutorialPage.evaluate((key) => sessionStorage.getItem(key), reconnectStorageKey) : null;
    if (inlineP02) {
      // Fail exactly one write of the KB progress record; no production API is used.
      await tutorialPage.evaluate((key) => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) {
            Storage.prototype.setItem = original;
            throw new DOMException("Synthetic quota failure", "QuotaExceededError");
          }
          return original.call(this, name, value);
        };
      }, reconnectStorageKey);
    }
    await requiredReconnect.locator(".link-connector-handle.is-target").dragTo(carbonDioxideNode);
    await requiredReconnect.locator(".link-connector-handle.is-source").dragTo(photosynthesisNode);
    if (inlineP02) {
      await expect(reconnectStatus.getByRole("alert")).toHaveText("練習の変更を保存できませんでした。");
      assert.equal(await tutorialPage.evaluate((key) => sessionStorage.getItem(key), reconnectStorageKey), savedBeforeFailure);
      await expect(activeTutorialPanel.getByText("接続編集中・未保存", { exact: true })).toBeVisible();
      await tutorialPage.screenshot({ path: join(directory, "item35-practice-kb-save-failure.png"), fullPage: true });
      await reconnectStatus.getByRole("button", { name: "接続の保存を再試行", exact: true }).click();
    }
    await requiredReconnect.waitFor({ state: "detached" });
    const restoredRequiredLink = activeTutorialPanel.locator(`.link-connector:not(.is-temporary):not(.is-reconnecting)[data-connector-id="${requiredLinkId}"]`);
    await restoredRequiredLink.waitFor({ state: "visible" });
    await assertSavedKitLinkPosition(kitPositionAfterReconnect);
    assert.equal(await restoredRequiredLink.locator(".link-connector-label").innerText(), "必要とする", "reconnecting preserves the original Kit link and label");
    const requiredLinkAccessibleLabels = await activeTutorialPanel.locator(".concept-edge-hit-target").evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("aria-label") ?? ""),
    );
    assert.match(requiredLinkAccessibleLabels.find((label) => label.includes(requiredLinkId)) ?? "", /光合成 → 必要とする → 二酸化炭素/, "reconnecting restores the intended Kit direction");
    if (inlineP02) {
      const kitKey = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:KB`;
      const savedKitLink = await tutorialPage.evaluate(({ key, linkId }) => {
        const record = JSON.parse(sessionStorage.getItem(key) ?? "null") as { value?: { placedLinks?: Array<{ link: { id: string; label: string; sourceConceptId: string; targetConceptId: string } }> } } | null;
        return record?.value?.placedLinks?.find(({ link }) => link.id === linkId)?.link ?? null;
      }, { key: kitKey, linkId: requiredLinkId });
      assert.equal(savedKitLink?.id, requiredLinkId, "the practice progress keeps the same Kit link ID");
      assert.equal(savedKitLink?.label, "必要とする", "the practice progress keeps the Kit link label");
      assert.equal(savedKitLink?.sourceConceptId, await photosynthesisNode.getAttribute("data-concept-id"));
      assert.equal(savedKitLink?.targetConceptId, await carbonDioxideNode.getAttribute("data-concept-id"));
    }
    await requiredEdge.locator(".link-connector-handle.is-source").scrollIntoViewIfNeeded();
    const plantNode = activeTutorialPanel.locator(".concept-node").filter({ hasText: "植物" });
    const conceptDropPoint = { targetPosition: { x: 16, y: 16 } };
    await requiredEdge
      .locator(".link-connector-handle.is-source")
      .dragTo(plantNode, conceptDropPoint);
    await assertDirection(requiredLinkId, "植物", "必要とする", "二酸化炭素");
    await requiredEdge
      .locator(".link-connector-handle.is-target")
      .dragTo(photosynthesisNode, conceptDropPoint);
    await assertDirection(requiredLinkId, "植物", "必要とする", "光合成");
    await requiredEdge.locator(".is-source").dragTo(carbonDioxideNode, conceptDropPoint);
    await assertDirection(requiredLinkId, "二酸化炭素", "必要とする", "光合成");
    releaseJudgment();
    const oldJudgment = await heldJudgment;
    assert.equal((await oldJudgment.json()).matched, true);
    await tutorialPage.evaluate(() => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await judgedLinks.count(), 0, "a delayed judgment cannot color a changed graph");

    const wrongDirectionCheck = checkResponse();
    await checkButton.click();
    assert.equal((await wrongDirectionCheck).status(), 200, "reversed Kit check uses its synthetic fixture");
    await assertFeedbackWithoutAnswers("関係 1/2");
    await kitFeedback.getByText("! 誤接続（赤）", { exact: true }).waitFor();
    assert.equal(await judgedLinks.locator(".concept-edge-hit-target[aria-description='判定：一致']").count(), 1);
    await assertRequiredLinkColor("mismatch");
    await requiredHitTarget.press("Enter");
    assert.equal(await requiredEdge.evaluate((element) => getComputedStyle(element).borderTopColor), "rgb(29, 78, 216)");
    await assertRequiredLinkColor("mismatch");
    await kbDrawer.getByRole("button", { name: "編集欄を閉じる" }).click();
    assert.equal(
      await activeTutorialPanel.locator(".kit-feedback-result-heading").innerText(),
      "不一致",
    );
    assert.match(
      await activeTutorialPanel.locator(".kit-feedback-dialog-content").innerText(),
      /関係 1\/2/,
      "the reversed relation keeps the visible relation count at 1/2",
    );
    assert.equal(
      await activeTutorialPanel.locator(".tutorial-task-progress [role='status']").innerText(),
      "1 / 3 件達成",
      "a mismatched assessment can be retried and does not complete the practice",
    );

    const retryCheck = checkResponse();
    await checkButton.click();
    assert.equal((await retryCheck).status(), 200, "mismatch can be retried against the synthetic fixture");
    assert.match(
      await activeTutorialPanel.locator(".kit-feedback-dialog-content").innerText(),
      /関係 1\/2/,
      "retry keeps the incorrect-direction result",
    );
    await assertFeedbackWithoutAnswers("関係 1/2");
    if (inlineP02) {
      await tutorialPage.setViewportSize({ width: 390, height: 844 });
      await assertNoHorizontalOverflow(tutorialPage, "KB practice feedback", 390);
      for (const item of [
        kitFeedback.locator(".kit-feedback-counts"),
        kitFeedback.getByText("✓ 一致（緑）", { exact: true }),
        kitFeedback.getByText("! 誤接続（赤）", { exact: true }),
        kitFeedback.getByText("青い枠は選択中のリンクです。", { exact: true }),
        kitFeedback.getByRole("button", { name: "フィードバックを消す" }),
        checkButton,
      ]) {
        const box = await item.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= 390, "KB feedback control fits at 390px");
      }
      await tutorialPage.setViewportSize({ width, height });
    }
    const progressBeforeClear = await activeTutorialPanel.locator(".tutorial-task-progress").innerText();
    const positionBeforeClear = await requiredEdge.getAttribute("style");
    const clear = kitFeedback.getByRole("button", { name: "フィードバックを消す" });
    await clear.press("Enter");
    await kitFeedback.waitFor({ state: "detached" });
    assert.equal(await checkButton.evaluate((button) => button === document.activeElement), true);
    assert.equal(await judgedLinks.count(), 0);
    assert.equal(await requiredEdge.getAttribute("style"), positionBeforeClear);
    assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress").innerText(), progressBeforeClear);
    await assertDirection(requiredLinkId, "二酸化炭素", "必要とする", "光合成");

    await requiredEdge.locator(".link-connector-label").dblclick();
    await requiredReconnect.waitFor({ state: "visible" });
    await requiredReconnect.locator(".is-source").dragTo(photosynthesisNode, conceptDropPoint);
    await requiredReconnect.locator(".is-target").dragTo(carbonDioxideNode, conceptDropPoint);
    await requiredReconnect.waitFor({ state: "detached" });
    assert.equal(
      await activeTutorialPanel.locator(".tutorial-task-progress [role='status']").innerText(),
      "1 / 3 件達成",
      "changing endpoints requires a fresh match before submission",
    );
    assert.equal(await activeTutorialPanel.locator(".kit-feedback-result-heading").count(), 0);

    const correctedCheck = checkResponse();
    await checkButton.click();
    assert.equal((await correctedCheck).status(), 200, "corrected Kit check uses its synthetic fixture");
    await activeTutorialPanel.locator(".kit-feedback-result-heading").filter({ hasText: /^一致$/ }).waitFor();
    await assertFeedbackWithoutAnswers("関係 2/2");
    await assertRequiredLinkColor("match");
    await assertDirection(requiredLinkId, "光合成", "必要とする", "二酸化炭素");
    const checkedDirection = (tutorialPracticeBodies.at(-1) as { links: Array<{ id: string; sourceConceptId: string; targetConceptId: string }> }).links.find(({ id }) => id === requiredLinkId);
    assert.equal(checkedDirection?.sourceConceptId, await photosynthesisNode.getAttribute("data-concept-id"));
    assert.equal(checkedDirection?.targetConceptId, await carbonDioxideNode.getAttribute("data-concept-id"));
    assert.equal(
      await activeTutorialPanel.locator(".kit-feedback-result-heading").innerText(),
      "一致",
    );
    assert.match(
      await activeTutorialPanel.locator(".kit-feedback-dialog-content").innerText(),
      /関係 2\/2/,
      "corrected direction matches all fixed Kit parts",
    );
    const checkCount = inlineP02 ? 10 : 9;
    assert.equal(tutorialPracticeBodies.length, checkCount, "all KB assessment and reconnect requests before race tests");
    // A submitted practice is read-only. Exercise switch/late HTTP failures before final submission.
    if (inlineP02) {
      await openPracticeProgress(tutorialPage);
      const practiceCheckPath = "/api/tutorial/kit-practice/check";
      const practiceRoute = `**${practiceCheckPath}`;
      const heldChecks = [0, 1].map(() => {
        let arrived!: () => void;
        let release!: () => void;
        const seen = new Promise<void>((resolve) => { arrived = resolve; });
        const gate = new Promise<void>((resolve) => { release = resolve; });
        return { arrived, release, seen, gate };
      });
      let checkIndex = 0;
      await tutorialPage.route(practiceRoute, async (route) => {
        const index = checkIndex++;
        const check = heldChecks[index];
        check.arrived();
        await check.gate;
        await json(route, index === 0
          ? { matched: false, concepts: { matched: 3, total: 3 }, relations: { matched: 1, total: 2 } }
          : { matched: true, concepts: { matched: 3, total: 3 }, relations: { matched: 2, total: 2 } });
      });
      try {
        await checkButton.click();
        await heldChecks[0].seen;
        await openPracticeProgress(tutorialPage);
        await tutorialPage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).click();
        await openPracticeProgress(tutorialPage);
        await tutorialPage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).click();
        assert.equal(await activeTutorialPanel.locator(".kit-feedback-check-button").isEnabled(), true, "returning to KB allows another check while the old response is held");
        await checkButton.click();
        await heldChecks[1].seen;
        const oldResponse = checkResponse();
        heldChecks[0].release();
        await (await oldResponse).finished();
        await tutorialPage.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        assert.equal(await checkButton.isDisabled(), true);
        assert.equal(await activeTutorialPanel.locator(".kit-feedback-result-heading").count(), 0);
        const newResponse = checkResponse();
        heldChecks[1].release();
        await newResponse;
        await activeTutorialPanel.locator(".kit-feedback-result-heading").filter({ hasText: /^一致$/ }).waitFor();
        console.log("KB practice switch: old response ignored and new check completed");
      } finally {
        for (const check of heldChecks) check.release();
        await tutorialPage.unroute(practiceRoute);
      }
      let releaseLateCheck!: () => void;
      let markLateRequest!: () => void;
      const lateCheckGate = new Promise<void>((resolve) => { releaseLateCheck = resolve; });
      const lateRequestSeen = new Promise<void>((resolve) => { markLateRequest = resolve; });
      await tutorialPage.route(`**${practiceCheckPath}`, async (route) => {
        markLateRequest();
        await lateCheckGate;
        await json(route, { error: "synthetic_delayed_failure" }, 503);
      });
      await checkButton.click();
      await lateRequestSeen;
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）", exact: true }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      const lateResponsePromise = tutorialPage.waitForResponse(
        (response) => new URL(response.url()).pathname === practiceCheckPath && response.status() === 503,
      );
      releaseLateCheck();
      const lateResponse = await lateResponsePromise;
      assert.equal(lateResponse.ok(), false);
      assert.equal(await tutorialPage.getByRole("heading", { name: "活動の案内" }).count(), 1);
      assert.equal(await tutorialPage.getByRole("alert").count(), 0, "late practice failure is not shown on P02");
      await tutorialPage.unroute(`**${practiceCheckPath}`);
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      await expect(activeTutorialPanel.getByRole("heading", { name: "Kit-Buildの練習" })).toBeVisible();
      kbZoom = await exerciseCanvasZoomControls(activeTutorialPanel);
    }
    assert.equal(tutorialPracticeBodies.length, checkCount + (inlineP02 ? 3 : 0));
    await expect(kbTasks.locator("progress")).toHaveAttribute("value", "2");
    await expect(practiceFinal).toBeEnabled();
    await openPracticeProgress(tutorialPage);
    await expect(tutorialPage.getByRole("button", { name: "統合マップの練習", exact: true })).toBeDisabled();
    await practiceFinal.click();
    const confirmation = tutorialPage.getByRole("dialog");
    await confirmation.getByRole("button", { name: "キャンセル" }).click();
    await expect(kbTasks.locator("progress")).toHaveAttribute("value", "2");
    await practiceFinal.click();
    await confirmation.getByRole("button", { name: "最終提出" }).click();
    await expect(activeTutorialPanel.getByRole("button", { name: "提出済み", exact: true })).toBeDisabled();
    await expect(checkButton).toBeDisabled();
    assert.equal(
      await activeTutorialPanel.locator(".tutorial-task-progress [role='status']").innerText(),
      "3 / 3 件達成",
    );
    if (inlineP02) {
      await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      assert.equal(await tutorialPage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(), true);
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await tutorialPage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).getAttribute("aria-pressed"), "true", "P02 resumes the last saved KB mode");
      assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress [role='status']").innerText(), "3 / 3 件達成", "KB achievements survive returning to P02");
      assert.equal(await activeTutorialPanel.locator(".concept-node").count(), 3, "KB placements survive returning to P02");
      assert.equal(await activeTutorialPanel.locator(".kit-palette-part:not(:disabled)").count(), 0, "all five placed parts remain absent from the palette after resume");
      await expect(activeTutorialPanel.locator(".kit-feedback-result-heading")).toHaveCount(0);
      await expect(activeTutorialPanel.getByRole("button", { name: "提出済み", exact: true })).toBeDisabled();
      const stored = await tutorialPage.evaluate(key => JSON.parse(sessionStorage.getItem(key)!).value,
        `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:KB`);
      assert.equal(stored.lastResult.result.matched, true);
      assert.ok(stored.completedTasks.includes("kit.submit"));
      const resumedKitLink = activeTutorialPanel.locator(`.link-connector:not(.is-temporary):not(.is-reconnecting)[data-connector-id="${requiredLinkId}"]`);
      await resumedKitLink.waitFor({ state: "visible" });
      assert.deepEqual(await readKitLinkPosition(resumedKitLink), kitPositionAfterReconnect, "KB resume restores the link label position");
      assert.equal(await resumedKitLink.locator(".link-connector-label").innerText(), "必要とする", "same-tab P02 resume restores the saved link label and ID");
      const resumedLinkAccessibleLabels = await activeTutorialPanel.locator(".concept-edge-hit-target").evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("aria-label") ?? ""),
      );
      assert.match(resumedLinkAccessibleLabels.find((label) => label.includes(requiredLinkId)) ?? "", /光合成 → 必要とする → 二酸化炭素/, "same-tab P02 resume restores both saved Kit endpoints");
      await assertDirection(requiredLinkId, "光合成", "必要とする", "二酸化炭素");
      kbZoom = await exerciseCanvasZoomControls(activeTutorialPanel);
    }
    assert.equal(await kbZoom.percentage.innerText(), "150%", "KB correction succeeds after zoom and scroll");
    assert.equal(tutorialPracticeBodies.length, checkCount + (inlineP02 ? 3 : 0),
      "two overlapping checks and one delayed failure only in P02, no check on final submission");
    for (const body of tutorialPracticeBodies) {
      assert.deepEqual(Object.keys(body as object).sort(), ["concepts", "links"]);
      const value = body as { concepts: Array<Record<string, unknown>>; links: Array<Record<string, unknown>> };
      assert.ok(value.concepts.every((item) => Object.keys(item).sort().join(",") === "id,kitConceptItemId"));
      assert.ok(value.links.every((item) => Object.keys(item).sort().join(",") === "id,kitLinkItemId,sourceConceptId,targetConceptId"));
      assert.ok(!JSON.stringify(body).includes("55555555-"), "client request contains no goal concept IDs");
      assert.ok(!JSON.stringify(body).includes("99999999-"), "client request contains no goal link IDs");
    }
    await openPracticeProgress(tutorialPage);
    await tutorialPage.getByRole("button", { name: "次へ：統合マップの練習", exact: true }).waitFor();
    const completedKbRecord = inlineP02 ? await tutorialPage.evaluate((key) => sessionStorage.getItem(key),
      `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:KB`) : null;
    if (width === 1366) {
      await tutorialPage.setViewportSize({ width: 390, height: 844 });
      await assertNoHorizontalOverflow(tutorialPage, "mobile kit after gestures", 390);
      await tutorialPage.setViewportSize({ width, height });
    }
    await tutorialPage.getByRole("button", { name: "次へ：統合マップの練習", exact: true }).click();
    await expect(activeTutorialPanel.getByRole("heading", { name: "統合マップの練習", exact: true })).toBeFocused();
    await expect(tutorialPage.locator(".tutorial-practice-panel[hidden] .map-contents")).toHaveCount(0);
    await assertPracticeWireframe(activeTutorialPanel, "統合マップ", "練習内で提出");
    await activeTutorialPanel.getByText("キット一覧から概念をマップにドラッグしてください。").waitFor();
    assert.equal(await activeTutorialPanel.getByRole("button", { name: /異なる名前の概念で練習する|必須練習へ戻る/ }).count(), 0);
    await activeTutorialPanel.locator("[data-opens=merge]").click();
    await activeTutorialPanel.getByText(/同じ名前でも、異なる名前でもマージできます/).waitFor();
    await activeTutorialPanel.locator("[data-opens=materials]").click();
    await tutorialPage.screenshot({ path: join(directory, `tutorial-integration-${width}x${height}.png`) });
    assert.equal(await activeTutorialPanel.getByRole("note").count(), 0);
    const practiceReference = activeTutorialPanel.getByRole("region", { name: "本人のKit-Build練習マップ" });
    const sbReference = activeTutorialPanel.getByRole("region", { name: "本人のScratch-Build練習マップ" });
    const sources = activeTutorialPanel.getByRole("region", { name: "統合に使う資料" });
    assert.equal(await sources.getByRole("heading", { name: "統合に使う資料", exact: true }).count(), 0,
      "the materials region retains its accessible name without a visible heading");
    const referencesButton = sources.getByRole("button", { name: "KBマップを参照", exact: true });
    assert.equal(await sources.getByRole("button", { name: "キット一覧", exact: true }).getAttribute("aria-pressed"), "true");
    await referencesButton.focus();
    await referencesButton.press("Enter");
    await expect(sbReference).toHaveCount(0);
    await expect(sources.getByRole("button", { name: /Scratch-Build|^SB|^参照マップ$/ })).toHaveCount(0);
    await practiceReference.waitFor();
    await expect(practiceReference.getByRole("button", { name: "マップの内容一覧", exact: true })).toHaveCount(0);
    await expect(practiceReference.locator(".concept-canvas.is-read-only")).toBeVisible();
    await assertReferenceMapFits(practiceReference, "practice Kit-Build reference at 100%");
    await expect(sources.locator(".map-study-preview")).toHaveCount(1);
    const integrationSection = activeTutorialPanel.locator(".has-integration-sources");
    const materialToggle = activeTutorialPanel.locator("[data-opens=materials]");
    const materialSize = sources.getByRole("separator", { name: "統合マップの資料幅を調整" });
    const graphState = () => integrationSection.locator(":scope > .concept-canvas-viewport").evaluate(frame => ({
      positions: Array.from(frame.querySelectorAll<HTMLElement>(".concept-node,.link-connector"), node =>
        [node.dataset.conceptId ?? node.dataset.connectorId, node.style.left, node.style.top]),
      saved: Object.entries(sessionStorage).filter(([k]) => k.startsWith("sbkb-practice-progress-v1:")).sort(),
    }));
    const assertFloatingMaterials = async (name: string) => {
      const before = await checkIntegrationCanvas(integrationSection, name, directory);
      const original = await graphState();
      assert.ok(original.positions.length > 0);
      assert.equal(original.saved.some(([key]) => key.endsWith(":INTEGRATION")), inlineP02,
        "P02 persists integration progress and standalone practice must not create it");
      assert.ok(before.materials.width > 0 && before.materials.width < before.frame.width);
      await expect(materialSize).toHaveCount(0);
      await expect(sources.locator("input[type=range]")).toHaveCount(0);
      await materialToggle.press("Enter");
      await expect(sources).toBeHidden();
      const closed = await readIntegrationCanvas(integrationSection);
      assert.deepEqual(closed.frame, before.frame);
      assert.deepEqual(closed.scroll, before.scroll);
      assert.deepEqual(await graphState(), original);
      await materialToggle.press("Space");
      await expect(sources).toBeVisible();
      await checkIntegrationCanvasBoundaries(tutorialPage, integrationSection, name, undefined, async () => {
        assert.deepEqual(await graphState(), original, name + " displayed and saved positions across widths");
      });
      // The viewport box updates before ResizeObserver reports the new logical surface.
      await expect.poll(async () => (await readIntegrationCanvas(integrationSection)).logical,
        { message: name + " restored logical dimensions after resize" }).toEqual(before.logical);
      const restored = await checkIntegrationCanvas(integrationSection, name + "-restored");
      assert.deepEqual(restored.frame, before.frame);
      assert.deepEqual(restored.logical, before.logical);
      assert.deepEqual(restored.scroll, before.scroll);
      assert.deepEqual(await graphState(), original);
    };
    await assertFloatingMaterials("practice-reference-standard");
    const referenceControls = practiceReference.locator(".map-study-controls");
    await referenceControls.getByRole("button", { name: "全体表示", exact: true }).click();
    await referenceControls.getByText("100%", { exact: true }).waitFor();
    await assertReferenceMapFits(practiceReference, "enlarged practice Kit-Build reference after fit");
    await materialToggle.press("Enter");
    await tutorialPage.setViewportSize({ width: 390, height: 844 });
    await expect(practiceReference).toBeHidden();
    await materialToggle.press("Enter");
    await expect(practiceReference).toBeVisible();
    await assertReferenceMapFits(practiceReference, "floating practice KB reference at 390px");
    await expect(materialSize).toBeHidden();
    await expect(sources.locator("input[type=range]")).toHaveCount(0);
    await assertNoHorizontalOverflow(tutorialPage, "practice reference at 390px", 390);
    if (width === 1366) await checkIntegrationCanvas(integrationSection, "practice-mobile-reference", directory);
    await tutorialPage.setViewportSize({ width, height });
    const referenceZoom = practiceReference.locator(".map-study-controls");
    await referenceZoom.getByRole("button", { name: "本人のKit-Build練習マップを拡大" }).click();
    await referenceZoom.getByText("110%", { exact: true }).waitFor();
    await referenceZoom.getByRole("button", { name: "全体表示", exact: true }).click();
    await referenceZoom.getByText("100%", { exact: true }).waitFor();
    await assertReferenceMapFits(practiceReference, "practice Kit-Build reference after fit reset");
    const practiceRequiredLink = practiceReference.locator(`.link-connector[data-connector-id="${requiredLinkId}"]`);
    await practiceRequiredLink.waitFor();
    assert.deepEqual(await readKitLinkPosition(practiceRequiredLink), kitPositionAfterReconnect);
    assert.equal(await practiceReference.locator(".concept-node").count(), 3);
    assert.equal(await activeTutorialPanel.getByRole("searchbox", { name: "キット一覧を検索" }).count(), 0);
    await referenceZoom.getByRole("button", { name: "全体表示", exact: true }).press("Escape");
    await expect(referencesButton).toBeFocused();
    await expect(practiceReference).toHaveCount(0);
    await referencesButton.press("Enter");
    await expect(practiceReference).toBeVisible();
    await openPracticeMaterials(activeTutorialPanel);
    await activeTutorialPanel.getByRole("button", { name: "キット一覧", exact: true }).click();
    await activeTutorialPanel.getByRole("searchbox", { name: "キット一覧を検索" }).waitFor();
    await checkIntegrationCanvas(integrationSection, "practice-kit", directory);
    await checkKitPalette(integrationSection.locator(".learner-kit-palette"), width === 1366);
    await assertFloatingMaterials("practice-kit-panel");
    assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress ol li").count(), 3);
    const integrationTasks = await activeTutorialPanel.locator(".tutorial-task-progress ol li").allInnerTexts();
    assert.equal(integrationTasks.length, 3);
    assert.ok(integrationTasks.every((task) => !task.includes("同名概念を見分ける")));
    for (const label of ["キットの概念を取り込む", "SBとキットの概念をマージする", "練習内で提出する"])
      assert.ok(integrationTasks.some((task) => task.includes(label)), `integration practice contains only the required task: ${label}`);
    assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress > p:not([role='status'])").count(), 0, "integration task helper copy is removed");
    assert.equal(await activeTutorialPanel.locator(".concept-node").count(), sbSnapshot.length + 1);
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "0 / 3 件達成",
    );
    const practiceSbNode = activeTutorialPanel.locator(
      '.concept-node[data-concept-id="practice-integration-sb-0"]',
    );
    assert.equal(await practiceSbNode.locator("h3").innerText(), "光合成");
    assert.equal(await activeTutorialPanel.locator(".concept-node h3").filter({ hasText: /^光合成/ }).count(), 1);
    assert.equal(await practiceSbNode.locator(".concept-seed-tag").count(), 0);
    await tutorialPage.screenshot({ path: join(directory, `integration-from-sb-${width}.png`), fullPage: true });

    const kit = activeTutorialPanel.getByRole("region", { name: "キット一覧" });
    await kit.getByRole("heading", { name: "キット一覧", exact: true }).waitFor();
    assert.equal(await kit.getByRole("heading", { name: /光合成/ }).count(), 0,
      "integration kit list does not repeat the goal map name");
    const photosynthesisPart = kit.getByRole("button", { name: /光合成/ });
    async function assertPhotosynthesisUsed(page: Page) {
      const panel = page.locator(".tutorial-practice-panel:not([hidden])");
      await openPracticeMaterials(panel);
      const part = panel.getByRole("region", { name: "キット一覧" }).getByRole("button", { name: /光合成/ });
      await part.getByText("使用済み", { exact: true }).waitFor();
      assert.ok(await part.isDisabled());
      assert.equal(await part.getAttribute("draggable"), "false");
      const canvas = panel.locator(".is-map-editor-canvas .concept-canvas");
      const before = await canvas.locator(".concept-node").count();
      await canvas.evaluate((element, itemId) => {
        const { left, top } = element.getBoundingClientRect();
        const dataTransfer = new DataTransfer();
        dataTransfer.setData("application/x-kbcm-kit-part", JSON.stringify({ kind: "concept", itemId }));
        element.dispatchEvent(new DragEvent("drop", {
          bubbles: true, cancelable: true, dataTransfer, clientX: left + 650, clientY: top + 200,
        }));
      }, tutorialKitConceptItems.photosynthesis);
      assert.equal(await canvas.locator(".concept-node").count(), before, "a repeated drop cannot place the same Kit item");
    }
    assert.ok(await photosynthesisPart.isEnabled());
    const copies = activeTutorialPanel.locator('.concept-node[data-concept-id^="practice-integration-sb-"]');
    assert.deepEqual(await readNodes(copies), allSbNodes);
    const copiedNodes = activeTutorialPanel.locator('.concept-node[data-concept-id^="practice-integration-sb-"]:not([data-concept-id="practice-integration-sb-0"])');
    assert.deepEqual(await readNodes(copiedNodes), sbSnapshot, "initial integration copies SB labels and placement");
    await assertDirection("practice-integration-link-0", "片端確認", "合成リンク", "合成B");
    assert.equal(await activeTutorialPanel.locator('.link-connector[data-connector-id="practice-integration-link-0"]').getAttribute("style"),
      sbLinkPosition, "initial integration copies the SB link label position");
    // Edit the copied link and add a temporary concept and link through the shared editor.
    if (inlineP02) {
      const copiedLink = activeTutorialPanel.locator(".link-connector:not(.is-temporary)").first();
      const copiedLinkId = await copiedLink.getAttribute("data-connector-id");
      assert.ok(copiedLinkId);
      const copiedLabel = copiedLink.locator(".link-connector-label");
      assert.equal(await copiedLabel.innerText(), "合成リンク");
      await copiedLabel.dblclick();
      const draft = activeTutorialPanel.locator(`.is-reconnecting[data-connector-id="${copiedLinkId}"]`);
      assert.equal(await draft.locator(".link-connector-handle.is-connected").count(), 0);
      assert.equal(await draft.locator(".link-connector-label").innerText(), "合成リンク");
      const draftLabel = draft.locator(".link-connector-label");
      const beforeDrag = await draftLabel.boundingBox();
      assert.ok(beforeDrag);
      await tutorialPage.mouse.move(beforeDrag.x + beforeDrag.width / 2, beforeDrag.y + beforeDrag.height / 2);
      await tutorialPage.mouse.down();
      await tutorialPage.mouse.move(beforeDrag.x + beforeDrag.width / 2 + 24, beforeDrag.y + beforeDrag.height / 2 + 12, { steps: 4 });
      await tutorialPage.mouse.up();
      assert.notDeepEqual(await draftLabel.boundingBox(), beforeDrag, "the detached link body can move");
      await draft.locator(".is-target").dragTo(copiedNodes.nth(1));
      await draft.locator(".is-source").dragTo(copiedNodes.nth(1));
      await draft.getByRole("alert").filter({ hasText: "同じ概念には両端を接続できません" }).waitFor();
      assert.equal(await draft.locator(".is-target.is-connected").count(), 1);
      assert.equal(await draft.locator(".is-source.is-connected").count(), 0);
      await draft.locator(".is-source").dragTo(copiedNodes.nth(0));
      await draft.waitFor({ state: "detached" });
      await copiedLabel.click();
      await activeTutorialPanel.getByLabel("リンク名").fill("統合側リンク");
      await activeTutorialPanel.getByRole("button", { name: "保存", exact: true }).click();
      await activeTutorialPanel.getByRole("button", { name: "＋ 概念", exact: true }).click();
      await activeTutorialPanel.getByLabel("概念名").fill("追加概念");
      await activeTutorialPanel.getByRole("button", { name: "概念を追加", exact: true }).click();
      const added = activeTutorialPanel.locator(".concept-node").filter({ hasText: "追加概念" });
      await added.getByRole("heading").click();
      await activeTutorialPanel.getByLabel("概念名").fill("統合の追加概念");
      await activeTutorialPanel.getByRole("button", { name: "保存", exact: true }).click();
      await activeTutorialPanel.getByRole("button", { name: "＋ リンク", exact: true }).click();
      await activeTutorialPanel.getByLabel("リンク名").fill("追加リンク");
      await activeTutorialPanel.getByRole("button", { name: "接続を開始" }).click();
      const temporary = activeTutorialPanel.locator(".link-connector.is-temporary");
      await temporary.locator(".is-source").dragTo(added);
      await temporary.locator(".is-target").dragTo(copiedNodes.nth(0));
      await temporary.waitFor({ state: "detached" });
      await activeTutorialPanel.getByText("追加リンク", { exact: true }).waitFor();
      await added.getByRole("heading").click();
      await activeTutorialPanel.getByRole("button", { name: "削除", exact: true }).click();
      await tutorialPage.getByRole("dialog", { name: "概念を削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
      await copiedNodes.nth(0).getByRole("heading").click();
      await activeTutorialPanel.getByLabel("概念名").fill("統合側の概念");
      await activeTutorialPanel.getByRole("button", { name: "保存", exact: true }).click();
      await copiedNodes.nth(0).getByRole("heading", { name: "統合側の概念", exact: true }).waitFor();
      assert.equal(await added.count(), 0);
      assert.equal(await activeTutorialPanel.getByText("追加リンク", { exact: true }).count(), 0);
    }
    await kit.getByRole("heading", { name: "キット一覧", exact: true }).waitFor();
    const plantPart = kit.getByRole("button", { name: /植物/ });
    await plantPart.dispatchEvent("dragstart", { dataTransfer: await tutorialPage.evaluateHandle(() => new DataTransfer()) });
    await plantPart.dispatchEvent("dragend");
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "0 / 3 件達成");
    const integrationSize = tutorialPage.viewportSize()!;
    await tutorialPage.setViewportSize({ width, height: Math.max(height, 1100) });
    const unscaled = await readIntegrationCanvas(integrationSection);
    const smallerMap = activeTutorialPanel.getByRole("group", { name: "マップの表示倍率", exact: true }).getByRole("button", { name: "マップを縮小", exact: true });
    const largerMap = activeTutorialPanel.getByRole("group", { name: "マップの表示倍率", exact: true }).getByRole("button", { name: "マップを拡大", exact: true });
    for (let i = 0; i < 5; i++) await smallerMap.click();
    const shrunk = await checkIntegrationCanvas(integrationSection, "practice-kit-50");
    assert.equal(shrunk.zoom, 0.5);
    const plantDrop = await dropNearIntegrationEdge(tutorialPage, plantPart, unscaled.logical[1]);
    const importedPlant = activeTutorialPanel.locator(".concept-node").filter({ hasText: "植物" });
    await importedPlant.waitFor();
    const placedPlant = await importedPlant.evaluate((element) => [parseFloat(element.style.left), parseFloat(element.style.top)]);
    assert.deepEqual(placedPlant, [plantDrop.x - 95, plantDrop.y - 44]);
    await checkIntegrationCanvas(integrationSection, "practice-edge-placed", directory);
    await materialToggle.click();
    await expect(sources).toBeHidden();
    await importedPlant.evaluate(node => node.scrollIntoView({ block: "center", inline: "center" }));
    const edgePlantBounds = await importedPlant.boundingBox();
    assert.ok(edgePlantBounds);
    const plantDragStart = { x: edgePlantBounds.x + edgePlantBounds.width / 2, y: edgePlantBounds.y + edgePlantBounds.height / 2 };
    assert.ok(await importedPlant.evaluate((node, pt) => node.contains(document.elementFromPoint(pt.x, pt.y)), plantDragStart),
      "the imported concept is reachable after closing materials");
    const pointerMovement = await importedPlant.evaluateHandle((element) => {
      const state = { start: null as number[] | null, end: null as number[] | null };
      element.addEventListener("pointerdown", (event) => {
        if (!(event instanceof PointerEvent)) throw new Error("Expected a pointer event");
        state.start = [event.clientX, event.clientY];
      }, { capture: true, once: true });
      element.addEventListener("pointerup", (event) => {
        if (!(event instanceof PointerEvent)) throw new Error("Expected a pointer event");
        state.end = [event.clientX, event.clientY];
      }, { capture: true, once: true });
      return state;
    });
    await tutorialPage.mouse.move(plantDragStart.x, plantDragStart.y);
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(plantDragStart.x - 300, plantDragStart.y - 180, { steps: 8 });
    await tutorialPage.mouse.up();
    const { start: pointerStart, end: pointerEnd } = await pointerMovement.jsonValue();
    await pointerMovement.dispose();
    assert.ok(pointerStart && pointerEnd);
    const pointerDelta = pointerEnd.map((value, i) => value - pointerStart[i]);
    assert.deepEqual(pointerDelta, [-300, -180]);
    // The edge placement shrinks the drawing surface when dragged inward.
    // A stationary pointerup must preserve the actual drag displacement, not
    // recompute it using the new origin after that geometry change.
    const expectedMovedPlant = placedPlant.map((value, i) => Math.round(value + pointerDelta[i] / shrunk.zoom));
    const movedPlant = await importedPlant.evaluate((element) => [parseFloat(element.style.left), parseFloat(element.style.top)]);
    assert.deepEqual(movedPlant, expectedMovedPlant);
    assert.ok(movedPlant.every((coordinate, i) => coordinate < placedPlant[i]));
    await openPracticeMaterials(activeTutorialPanel);
    assert.ok(await plantPart.isDisabled());
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "1 / 3 件達成");
    await copiedNodes.first().scrollIntoViewIfNeeded();
    const copiedBox = await copiedNodes.first().boundingBox();
    assert.ok(copiedBox);
    await tutorialPage.mouse.move(copiedBox.x + 20, copiedBox.y + 20);
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(copiedBox.x + 57, copiedBox.y + 40, { steps: 4 });
    await tutorialPage.mouse.up();
    const integrationCanvas = activeTutorialPanel.locator(".is-map-editor-canvas .concept-canvas");
    const importedLinkPart = kit.locator(".kit-palette-part.is-link").filter({ hasText: "行う" });
    const relationDrop = await dropNearIntegrationEdge(tutorialPage, importedLinkPart);
    const integrationConnector = integrationCanvas.locator(".link-connector.is-temporary");
    await importedLinkPart.getByText("接続中", { exact: true }).waitFor();
    assert.equal(await importedLinkPart.getAttribute("data-part-state"), "接続中");
    assert.equal(await importedLinkPart.getAttribute("draggable"), "true");
    assert.equal(await integrationConnector.count(), 1);
    assert.deepEqual(await readKitLinkPosition(integrationConnector), [relationDrop.x, relationDrop.y]);
    const connectingFits = await importedLinkPart.evaluate((part) =>
      part.scrollHeight <= part.clientHeight && part.scrollWidth <= part.clientWidth,
    );
    assert.equal(connectingFits, true, "the connecting label fits inside the kit part");
    await materialToggle.click();
    await expect(sources).toBeHidden();
    await integrationConnector.locator(".is-target").dragTo(importedPlant);
    await integrationConnector.locator(".is-source").dragTo(copiedNodes.first());
    await integrationConnector.waitFor({ state: "detached" });
    await openPracticeMaterials(activeTutorialPanel);
    assert.ok(await importedLinkPart.isDisabled(), "an imported relation is no longer available");
    await importedLinkPart.getByText("使用済み", { exact: true }).waitFor();
    assert.equal(await importedLinkPart.getAttribute("data-part-state"), "使用済み");
    for (let i = 0; i < 5; i++) await largerMap.click();
    await tutorialPage.setViewportSize(integrationSize);
    await tutorialPage.setViewportSize({ width: 390, height: 844 });
    const usedFits = await importedLinkPart.evaluate((part) =>
      part.clientHeight > 0 && part.scrollHeight <= part.clientHeight && part.scrollWidth <= part.clientWidth,
    );
    assert.equal(usedFits, true, "the used label fits inside the portable kit part");
    await assertNoHorizontalOverflow(tutorialPage, "mobile practice kit with a used relation", 390);
    await tutorialPage.setViewportSize({ width, height });
    const savedIntegrationLink = integrationCanvas.locator(".link-connector-label").getByText("行う", { exact: true });
    await materialToggle.click();
    await expect(sources).toBeHidden();
    await savedIntegrationLink.click();
    const integrationDrawer = activeTutorialPanel.getByRole("complementary", { name: "マップ編集" });
    await integrationDrawer.getByText("キット由来のリンク名：").waitFor();
    await integrationDrawer.getByRole("button", { name: "リンクを削除", exact: true }).click();
    await tutorialPage.getByRole("dialog", { name: "リンクを削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
    await savedIntegrationLink.waitFor({ state: "detached" });
    await openPracticeMaterials(activeTutorialPanel);
    assert.ok(await importedLinkPart.isEnabled(), "removing the imported relation makes the kit item available again");
    const editedCopy = await readNodes(copiedNodes);
    assert.notDeepEqual(editedCopy, sbSnapshot, "the copied concept is editable in integration");

    await activeTutorialPanel.locator("[data-opens=merge]").click();
    const practiceMergePanel = tutorialPage.getByRole("region", { name: "概念をマージ" });
    const practiceMergeButton = practiceMergePanel.getByRole("button", { name: "マージ", exact: true });
    const practiceSubmitButton = tutorialPage.getByRole("button", { name: "練習内で提出", exact: true });
    assert.equal(await practiceMergeButton.isDisabled(), true);
    assert.equal(await practiceSubmitButton.isDisabled(), true);
    await openPracticeMaterials(activeTutorialPanel);
    await dispatchSyntheticKitPartDrop(tutorialPage, "concept", "光合成", { x: 410, y: 200 });
    const practiceKbNode = activeTutorialPanel.locator('.concept-node[data-concept-id^="practice-integration-kit-"]')
      .filter({ has: tutorialPage.getByRole("heading", { name: /^光合成/ }) });
    await practiceKbNode.waitFor();
    assert.equal(await practiceSbNode.locator("h3").innerText(), "光合成 (1)");
    assert.equal(await practiceKbNode.locator("h3").innerText(), "光合成 (2)");
    await openPracticeMerge(activeTutorialPanel);
    const origins = await practiceMergePanel.getByLabel("概念A").locator("option").allTextContents();
    assert.ok(origins.includes("光合成 (1)（Scratch-Build由来）"));
    assert.ok(origins.includes("光合成 (2)（キット由来）"));
    await assertPhotosynthesisUsed(tutorialPage);
    const importedPhotosynthesisId = await practiceKbNode.getAttribute("data-concept-id");
    assert.ok(importedPhotosynthesisId);
    await openPracticeMerge(activeTutorialPanel);
    const displayedOptions = await practiceMergePanel.getByLabel("概念A").locator("option").allTextContents();
    assert.ok(displayedOptions.some((option) => option.includes("光合成 (1)")));
    assert.ok(displayedOptions.some((option) => option.includes("光合成 (2)")));
    assert.ok(displayedOptions.every((option) => !option.includes("ID末尾")), "merge options hide ID suffixes");
    assert.deepEqual(
      await practiceMergePanel.getByLabel("概念A").locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
      ["", ...await copies.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-concept-id"))),
        await importedPlant.getAttribute("data-concept-id"), importedPhotosynthesisId],
      "display ordinals preserve the original concept IDs",
    );

    await openPracticeMaterials(activeTutorialPanel);
    assert.equal(await kit.getByRole("heading", { name: "キット一覧", exact: true }).count(), 1);
    const integrationZoom = await exerciseCanvasZoomControls(activeTutorialPanel, true);
    await practiceKbNode.scrollIntoViewIfNeeded();
    const practiceKbBox = await practiceKbNode.boundingBox();
    assert.ok(practiceKbBox, "KB-origin practice concept is visible");
    await tutorialPage.mouse.move(
      practiceKbBox.x + practiceKbBox.width / 2,
      practiceKbBox.y + practiceKbBox.height / 2,
    );
    await tutorialPage.mouse.down();
    await tutorialPage.mouse.move(
      practiceKbBox.x + practiceKbBox.width / 2 + 34,
      practiceKbBox.y + practiceKbBox.height / 2 + 18,
      { steps: 4 },
    );
    await tutorialPage.mouse.up();
    assert.equal(await practiceSbNode.locator("h3").innerText(), "光合成 (1)");
    assert.equal(await practiceKbNode.locator("h3").innerText(), "光合成 (2)");
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "1 / 3 件達成",
      "moving a practice concept does not change its display ordinal or complete a task",
    );
    assert.equal(await integrationZoom.percentage.innerText(), "150%", "integration practice drag works after zoom and scroll");

    await openPracticeMerge(activeTutorialPanel);
    await practiceMergePanel.getByLabel("概念A").selectOption("practice-integration-sb-0");
    await practiceMergePanel.getByLabel("概念B").selectOption(importedPhotosynthesisId);
    assert.equal(
      await practiceMergePanel.getByLabel("統合後の名前").inputValue(),
      "光合成",
      "the display ordinal is not copied into the merge label",
    );
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "1 / 3 件達成",
      "selecting the two origins leaves progress unchanged until the merge succeeds",
    );
    let integrationRecoverySeed: string | null = null;
    let integrationFirstMerge: string | null = null;
    if (inlineP02) {
      const integrationKey = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:INTEGRATION`;
      const readProgress = () => tutorialPage.evaluate((key) => sessionStorage.getItem(key), integrationKey);
      const bridgeLabel = "マージ前に見直すリンク";
      await activeTutorialPanel.getByRole("button", { name: "＋ リンク", exact: true }).click();
      await activeTutorialPanel.getByLabel("リンク名").fill(bridgeLabel);
      await activeTutorialPanel.getByRole("button", { name: "接続を開始" }).click();
      const bridgeDraft = activeTutorialPanel.locator(".link-connector.is-temporary");
      assert.ok(await practiceMergeButton.isDisabled(), "a new link blocks merging");
      await bridgeDraft.locator(".is-source").dragTo(practiceSbNode, { targetPosition: { x: 16, y: 16 } });
      await bridgeDraft.locator(".is-target").dragTo(practiceKbNode, { targetPosition: { x: 16, y: 16 } });
      await bridgeDraft.waitFor({ state: "detached" });
      const bridge = activeTutorialPanel.locator(".link-connector-label").getByText(bridgeLabel, { exact: true });
      await bridge.waitFor();
      const beforeRefusal = await readProgress();
      assert.ok(beforeRefusal?.includes(bridgeLabel));
      const progressText = await activeTutorialPanel.locator(".tutorial-task-progress").innerText();
      const conceptCount = await activeTutorialPanel.locator(".concept-node").count();
      const linkCount = await activeTutorialPanel.locator(".link-connector").count();
      assert.ok(await practiceMergeButton.isDisabled(), "the loop is rejected before confirmation");
      await practiceMergePanel.getByLabel("統合後の名前").press("Enter");
      await practiceMergePanel.getByText("マージするとリンクの両端が同じ概念になります。対象リンクの接続を見直してください。", { exact: true }).waitFor();
      assert.equal(await readProgress(), beforeRefusal, "rejected merge leaves the persisted progress and graph unchanged");
      await practiceSbNode.waitFor();
      await practiceKbNode.waitFor();
      await bridge.waitFor();
      assert.equal(await activeTutorialPanel.locator(".concept-node").count(), conceptCount);
      assert.equal(await activeTutorialPanel.locator(".link-connector").count(), linkCount);
      assert.equal(await activeTutorialPanel.locator(".tutorial-task-progress").innerText(), progressText);

      await activeTutorialPanel.locator(`.concept-edge-hit-target[aria-label*="${bridgeLabel}"]`).press("Enter");
      await activeTutorialPanel.locator(".map-editor-drawer").getByRole("button", { name: "リンクを削除", exact: true }).click();
      await tutorialPage.getByRole("dialog", { name: "リンクを削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
      await bridge.waitFor({ state: "detached" });
      integrationRecoverySeed = await readProgress();
      assert.ok(integrationRecoverySeed, "the pre-merge integration map is saved before its concepts are removed");
    }
    const firstMergeNames = await Promise.all([practiceSbNode, practiceKbNode].map((node) => node.locator("h3").innerText()));
    assert.equal(await practiceSubmitButton.isDisabled(), true);
    tutorialPage.once("dialog", async (dialog) => {
      assert.ok(dialog.message().includes(`「${firstMergeNames[0]}」と「${firstMergeNames[1]}」をマージし、「光合成」として表示します`));
      assert.match(dialog.message(), /マージ解除に備えて保持/);
      await dialog.accept();
    });
    await practiceMergeButton.click();
    if (inlineP02) {
      integrationFirstMerge = await tutorialPage.evaluate((key) => sessionStorage.getItem(key),
        `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}:INTEGRATION`);
    }
    assert.equal(await activeTutorialPanel.locator(".concept-node").count(), sbSnapshot.length + 2);
    assert.equal(await activeTutorialPanel.locator('.concept-node[data-concept-id="practice-integration-sb-0"]').count(), 0);
    assert.equal(await practiceKbNode.count(), 0);
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "2 / 3 件達成",
      "only an actual local merge completes the Merge task",
    );
    await assertPhotosynthesisUsed(tutorialPage);
    assert.ok(await kit.getByRole("button", { name: /二酸化炭素/ }).isEnabled());
    await activeTutorialPanel.getByRole("button", { name: "＋ 概念", exact: true }).click();
    await activeTutorialPanel.getByLabel("概念名").fill("光合成");
    await activeTutorialPanel.getByRole("button", { name: "概念を追加", exact: true }).click();
    await openPracticeMerge(activeTutorialPanel);
    const mergeOptions = await practiceMergePanel.getByLabel("概念A").locator("option").evaluateAll((options) =>
      options.filter((option) => option.textContent?.startsWith("光合成 (")).map((option) => (option as HTMLOptionElement).value),
    );
    assert.equal(mergeOptions.length, 2);
    await practiceMergePanel.getByLabel("概念A").selectOption(mergeOptions[0]);
    await practiceMergePanel.getByLabel("概念B").selectOption(mergeOptions[1]);
    assert.equal(await practiceMergeButton.isEnabled(), true, "merging again remains available after earning the task");
    await practiceMergePanel.getByLabel("統合後の名前").fill("二酸化炭素");
    tutorialPage.once("dialog", (dialog) => dialog.accept());
    await practiceMergeButton.click();
    assert.equal(await activeTutorialPanel.locator(".concept-node").count(), sbSnapshot.length + 2);
    await assertPhotosynthesisUsed(tutorialPage);
    assert.ok(await kit.getByRole("button", { name: /二酸化炭素/ }).isEnabled(), "a matching output label does not consume another part");
    assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "2 / 3 件達成");
    assert.equal(await practiceSubmitButton.isEnabled(), true);
    if (inlineP02) {
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      assert.equal(await tutorialPage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(), true);
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await tutorialPage.getByRole("button", { name: "統合マップの練習", exact: true }).getAttribute("aria-pressed"), "true", "P02 resumes the unfinished integration mode");
      await openPracticeMaterials(activeTutorialPanel);
      await activeTutorialPanel.getByRole("button", { name: "KBマップを参照", exact: true }).click();
      await activeTutorialPanel.getByRole("region", { name: "本人のKit-Build練習マップ" }).waitFor();
      await openPracticeMaterials(activeTutorialPanel);
      await activeTutorialPanel.getByRole("button", { name: "キット一覧", exact: true }).click();
      await activeTutorialPanel.getByRole("searchbox", { name: "キット一覧を検索" }).waitFor();
      assert.equal(await activeTutorialPanel.locator(".concept-node").count(), sbSnapshot.length + 2, "the merged practice map is restored");
      assert.deepEqual(await readNodes(copiedNodes), editedCopy, "the edited integration copy is restored");
      await importedPlant.waitFor();
      await activeTutorialPanel.locator(".link-connector-label").getByText("統合側リンク", { exact: true }).waitFor();
      assert.ok(await plantPart.isDisabled());
      await assertPhotosynthesisUsed(tutorialPage);
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "2 / 3 件達成");
      assert.equal(await practiceSubmitButton.isEnabled(), true, "the saved merge keeps the practice submission available");
    }
    await practiceSubmitButton.click();
    await openPracticeProgress(tutorialPage);
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "3 / 3 件達成",
    );
    assert.equal(await tutorialPage.getByRole("button", { name: "練習内で提出済み", exact: true }).isDisabled(), true);
    await activeTutorialPanel.getByText(
      "練習内で提出しました。",
    ).waitFor();
    assert.equal(await activeTutorialPanel.getByText("実験Sessionの提出・研究記録には反映されません。").count(), 0);
    await tutorialPage.getByText("すべてのマップの操作練習が完了しました。").waitFor();
    assert.equal(await tutorialPage.getByRole("button", { name: "練習を終了", exact: true }).isEnabled(), true);
    if (inlineP02) {
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "練習を終了", exact: true }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      assert.equal(await tutorialPage.getByRole("button", { name: "セッションを開始", exact: true }).isEnabled(), true);
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await tutorialPage.getByRole("button", { name: "練習内で提出済み", exact: true }).isDisabled(), true, "P02 re-entry restores the integration practice submission state");
      await activeTutorialPanel.getByText("練習内で提出しました。").waitFor();
    }
    await openPracticeProgress(tutorialPage);
    await tutorialPage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).click();
    await expect(activeTutorialPanel.getByRole("heading", { name: "Scratch-Buildの練習", exact: true })).toBeFocused();
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "6 / 6 件達成",
    );
    assert.deepEqual(await readNodes(sbNodes), sbSnapshot, "integration edits leave the SB map unchanged");
    await openPracticeProgress(tutorialPage);
    await tutorialPage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).click();
    assert.equal(await tutorialPage.getByRole("button", { name: /やり直|初期化/ }).count(), 0, "Kit-Build practice has no reset action");
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "3 / 3 件達成",
    );
    assert.equal(await activeTutorialPanel.locator(".concept-node").count(), 3, "KB map is retained");
    await openPracticeProgress(tutorialPage);
    await tutorialPage.getByRole("button", { name: "統合マップの練習", exact: true }).click();
    assert.equal(await tutorialPage.getByRole("button", { name: /やり直|初期化/ }).count(), 0, "integration practice has no reset action");
    assert.equal(
      await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(),
      "3 / 3 件達成",
    );
    if (inlineP02) {
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "練習を終了", exact: true }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      assert.equal(await tutorialPage.getByRole("button", { name: "セッションを開始", exact: true }).isEnabled(), true);
      await tutorialPage.getByRole("button", { name: /練習を開く/ }).click();
      await openPracticeProgress(tutorialPage);
      assert.equal(await tutorialPage.getByRole("button", { name: /やり直し|初期化/ }).count(), 0);
      assert.equal(await tutorialPage.getByRole("button", { name: "練習内で提出済み", exact: true }).isDisabled(), true, "P02 re-entry restores the integration practice submission state");
      await activeTutorialPanel.getByText("練習内で提出しました。").waitFor();

      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).click();
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "6 / 6 件達成");
      assert.deepEqual(await readNodes(sbNodes), sbSnapshot, "P02 re-entry restores the SB map");
      await assertDirection(sbLinkId, "片端確認", "合成リンク", "合成B");

      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).click();
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "3 / 3 件達成");
      assert.equal(await activeTutorialPanel.locator(".concept-node").count(), 3, "P02 re-entry restores the KB map");

      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "統合マップの練習", exact: true }).click();
      assert.equal(await activeTutorialPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "3 / 3 件達成");
      await openPracticeMaterials(activeTutorialPanel);
      await activeTutorialPanel.getByRole("button", { name: "キット一覧", exact: true }).click();
      await activeTutorialPanel.getByRole("searchbox", { name: "キット一覧を検索" }).waitFor();
      assert.deepEqual(await readNodes(copiedNodes), editedCopy, "P02 re-entry restores integration edits without changing the SB map");
      await activeTutorialPanel.locator(".link-connector-label").getByText("統合側リンク", { exact: true }).waitFor();
    }    if (inlineP02) {
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).click();
      await expect(checkButton).toBeDisabled();
      await expect(activeTutorialPanel.getByRole("button", { name: "提出済み", exact: true })).toBeDisabled();
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "練習を終了", exact: true }).click();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
    }
    if (inlineP02) {
      // The existing 15-second delivery retry verifies identity and reports even
      // an empty queue. Keep rejecting events, nonempty reports, and other writes.
      const allowedPracticeReads = new Set(["/api/experiment-status", p02FlowPath, "/api/me"]);
      assert.deepEqual(
        tutorialApiRequests.slice(practiceRequestIndex).filter(
          (request) => !(
            request.method === "GET" && allowedPracticeReads.has(request.path) ||
            request.method === "POST" && request.path === "/api/tutorial/kit-practice/check" ||
            request.emptyRetryReport === true
          ),
        ),
        [],
        "actual three-mode P02 practice makes no research writes or unexpected API calls",
      );
      assert.equal(
        tutorialClaimSecrets.length,
        tutorialClaimsBeforePractice,
        "actual practice never registers another experiment client",
      );
    } else {
      assert.deepEqual(
        tutorialApiRequests.filter((request) => request.path !== "/api/tutorial/kit-practice/check"),
        [],
        "standalone practice uses only the fixed Kit check endpoint",
      );
    }
    if (!inlineP02) {
      await openPracticeProgress(tutorialPage);
      await tutorialPage.getByRole("button", { name: "練習を終了", exact: true }).click();
    }
    if (inlineP02) {
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      const startButton = tutorialPage.getByRole("button", { name: "セッションを開始", exact: true });
      assert.equal(await startButton.isEnabled(), true, "actual completion unlocks P02 start");
      const completionKey = `sbkb-practice-complete-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}`;
      assert.equal(
        await tutorialPage.evaluate((key) => sessionStorage.getItem(key), completionKey),
        "1",
        "real practice finish records only the tab-local completion marker",
      );
      assert.equal(
        await tutorialPage.evaluate(() => sessionStorage.getItem("stage1-access-token")),
        syntheticAccessCode,
        "the access token survives actual practice completion",
      );
      const claimSecret = tutorialClaimSecrets.at(-1);
      assert.ok(claimSecret, "P02 has an existing experiment client identity");
      const clientKey = `sbkb-experiment-client-v1:${p02SessionId}`;
      const clientState = await tutorialPage.evaluate((key) => sessionStorage.getItem(key), clientKey);
      assert.ok(clientState, "same-tab client ownership is stored before F5");
      const claimsBeforeF5 = tutorialClaimSecrets.length;
      await tutorialPage.reload();
      await tutorialPage.getByRole("heading", { name: "活動の案内" }).waitFor();
      assert.ok(tutorialClaimSecrets.length > claimsBeforeF5, "F5 rechecks client ownership");
      assert.equal(tutorialClaimSecrets.at(-1), claimSecret, "F5 reuses the original client identity");
      assert.equal(await tutorialPage.evaluate((key) => sessionStorage.getItem(key), clientKey), clientState);
      assert.equal(await tutorialPage.evaluate((key) => sessionStorage.getItem(key), completionKey), "1");
      assert.equal(await startButton.isEnabled(), true, "actual completion survives F5");

      const recordPrefix = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}`;
      const practiceRecords = await tutorialPage.evaluate((prefix) =>
        Object.fromEntries(["PRIOR", "KB", "INTEGRATION"].map((step) => {
          const key = `${prefix}:${step}`;
          return [key, sessionStorage.getItem(key)];
        })), recordPrefix);
      const resumeContext = await browser.newContext({ viewport: { width, height } });
      await resumeContext.addInitScript(({ token, records }) => {
        sessionStorage.setItem("stage1-access-token", token);
        for (const [key, value] of Object.entries(records)) {
          if (value) sessionStorage.setItem(key, value);
        }
      }, { token: syntheticAccessCode, records: practiceRecords });
      const resumePage = await resumeContext.newPage();
      await installApiFixture(resumePage, "p02");
      await resumePage.goto(vite.resolvedUrls!.local[0]!);
      const openResumedPractice = () => resumePage.getByRole("button", { name: /練習を開く/ }).click();
      const resumePanel = resumePage.locator(".tutorial-practice-panel:not([hidden])");
      await openResumedPractice();
      await openPracticeProgress(resumePage);
      assert.equal(await resumePage.getByRole("button", { name: /やり直し|初期化/ }).count(), 0, "resumed practice has no reset action");
      await openPracticeProgress(resumePage);
      await resumePage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).click();
      assert.equal(await resumePanel.locator(".tutorial-task-progress [role='status']").innerText(), "6 / 6 件達成");
      assert.deepEqual(await resumePanel.locator(".concept-node h3").allTextContents(), ["光合成", "合成A変更", "合成B", "片端確認"]);
      assert.equal(await resumePanel.locator(".concept-seed-tag").count(), 1);
      await openPracticeProgress(resumePage);
      await resumePage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).click();
      assert.equal(await resumePage.getByRole("button", { name: /やり直し|初期化/ }).count(), 0, "Kit-Build practice has no reset action");
      assert.equal(await resumePanel.locator(".tutorial-task-progress [role='status']").innerText(), "3 / 3 件達成");
      assert.equal(await resumePanel.locator(".concept-node").count(), 3);
      await openPracticeProgress(resumePage);
      await resumePage.getByRole("button", { name: "統合マップの練習", exact: true }).click();
      assert.equal(await resumePage.getByRole("button", { name: /やり直し|初期化/ }).count(), 0, "integration practice has no reset action");
      assert.equal(await resumePanel.locator(".tutorial-task-progress [role='status']").innerText(), "3 / 3 件達成");
      await openPracticeMaterials(resumePanel);
      await resumePanel.getByRole("button", { name: "キット一覧", exact: true }).click();
      await resumePanel.getByRole("searchbox", { name: "キット一覧を検索" }).waitFor();
      await resumePanel.getByText("統合側リンク", { exact: true }).waitFor();
      await resumePage.reload();
      await resumePage.getByRole("heading", { name: "活動の案内" }).waitFor();
      await openResumedPractice();
      await openPracticeProgress(resumePage);
      assert.equal(await resumePanel.locator(".tutorial-task-progress [role='status']").innerText(), "3 / 3 件達成", "same-tab reload restores completed integration tasks");
      await openPracticeMaterials(resumePanel);
      await resumePanel.getByRole("button", { name: "キット一覧", exact: true }).click();
      await resumePanel.getByRole("searchbox", { name: "キット一覧を検索" }).waitFor();
      await resumePanel.getByText("統合側リンク", { exact: true }).waitFor();
      await assertPhotosynthesisUsed(resumePage);
      // Recheck the authoritative flow on the same mounted practice, including
      // a direct /tutorial load by an already authenticated experiment learner.
      let displayFields: { integrationKitDisplayMode: string | null; integrationNodeColorMode: string | null } = {
        integrationKitDisplayMode: "kit_only", integrationNodeColorMode: "by_origin",
      };
      await resumePage.route(`**${p02FlowPath}`, route => {
        const flow = syntheticSessionFlow(p02SessionId, "SBKB_INTEGRATION_V1", false);
        return json(route, { ...flow, session: { ...flow.session, ...displayFields } });
      });
      await resumePage.goto(`${vite.resolvedUrls!.local[0]}tutorial`);
      await resumePage.getByRole("heading", { name: "活動の案内" }).waitFor();
      await openResumedPractice();
      const displayCanvas = resumePanel.locator(".has-integration-sources");
      const recordKey = recordPrefix + ":INTEGRATION";
      const retainedRecord = await resumePage.evaluate(key => sessionStorage.getItem(key), recordKey);
      for (const pair of [
        ["kit_only", "by_origin"], ["kit_only", "uniform"],
        ["kb_and_kit", "by_origin"], ["kb_and_kit", "uniform"], [null, null],
      ] as const) {
        displayFields = { integrationKitDisplayMode: pair[0], integrationNodeColorMode: pair[1] };
        await resumePage.evaluate(() => window.dispatchEvent(new Event("focus")));
        await expect.poll(() => displayCanvas.getAttribute("data-integration-kit-display-mode")).toBe(pair[0]);
        await expect.poll(() => displayCanvas.getAttribute("data-integration-node-color-mode")).toBe(pair[1]);
        await openPracticeMaterials(resumePanel);
        const reference = resumePanel.getByRole("button", { name: "KBマップを参照", exact: true });
        if (pair[0] === "kit_only") {
          await expect(reference).toHaveCount(0);
          await expect(resumePanel.locator(".integration-source-tabs, .integration-reference-maps")).toHaveCount(0);
        } else {
          await reference.click();
          await expect(resumePanel.getByRole("region", { name: "本人のKit-Build練習マップ" })).toBeVisible();
          await openPracticeMaterials(resumePanel);
          await resumePanel.getByRole("button", { name: "キット一覧", exact: true }).click();
        }
        const colored = displayCanvas.locator(":scope > .concept-canvas-viewport .concept-node.is-kb-kit-origin");
        const merged = displayCanvas.locator(":scope > .concept-canvas-viewport .concept-node.is-merged-origin");
        if (pair[1] === "by_origin") {
          await expect(merged.first()).toHaveCSS("background-color", "rgb(237, 233, 254)");
          await expect(merged.first()).toHaveCSS("border-top-color", "rgb(139, 92, 246)");
          await expect(merged.and(colored)).toHaveCount(0);
          await expect(colored.first()).toHaveCSS("background-color", "rgb(255, 237, 213)");
          await expect(colored.first()).toHaveCSS("border-top-color", "rgb(234, 88, 12)");
        } else {
          await expect(colored).toHaveCount(0);
          await expect(merged).toHaveCount(0);
        }
        await expect(resumePanel.locator("input[type=range]")).toHaveCount(0);
        assert.equal(await resumePage.evaluate(key => sessionStorage.getItem(key), recordKey), retainedRecord);
        await resumePage.screenshot({ path: join(directory, `item35-practice-${pair[0]}-${pair[1]}.png`), fullPage: true });
      }
      displayFields = { integrationKitDisplayMode: "kit_only", integrationNodeColorMode: null };
      await resumePage.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(resumePage.getByText("統合マップの設定に不整合があるため、この実施を開始できません。", { exact: true })).toBeVisible();
      await expect(resumePanel).toHaveCount(0);
      assert.equal(await resumePage.evaluate(key => sessionStorage.getItem(key), recordKey), retainedRecord);
      await resumeContext.close();

      assert.ok(integrationRecoverySeed, "the saved pre-merge map is available for the task concept recovery scenario");
      const legacyKey = recordPrefix + ":INTEGRATION";
      assert.ok(integrationFirstMerge);
      const oldMerge = JSON.parse(integrationFirstMerge) as { value: IntegrationPracticeProgress };
      for (const concept of oldMerge.value.concepts) delete concept.mergedKitConceptItemIds;
      const oldSelection = JSON.parse(integrationRecoverySeed) as { value: IntegrationPracticeProgress };
      assert.ok(!oldSelection.value.completed.includes("identify"));
      oldSelection.value.completed.push("identify");
      oldMerge.value.completed.push("identify");
      const previousFormat = [
        { record: integrationRecoverySeed, merged: false, tasks: "1 / 3 件達成" },
        { record: JSON.stringify(oldSelection), merged: false, tasks: "1 / 3 件達成" },
        { record: JSON.stringify(oldMerge), merged: true, tasks: "2 / 3 件達成" },
      ];
      for (const { record, merged, tasks } of previousFormat) {
        const { value } = JSON.parse(record) as { value: IntegrationPracticeProgress };
        assert.equal(value.taskSetVersion, 4);
        assert.ok(value.links?.length, "compatibility fixture includes saved links");
        const context = await browser.newContext({ viewport: { width, height } });
        try {
          await context.addInitScript(({ token, records, initialKey }) => {
            if (sessionStorage.getItem(initialKey)) return;
            sessionStorage.setItem("stage1-access-token", token);
            for (const [key, value] of Object.entries(records)) {
              if (value) sessionStorage.setItem(key, value);
            }
            sessionStorage.setItem(initialKey, "1");
          }, { token: syntheticAccessCode, records: { ...practiceRecords, [legacyKey]: record },
            initialKey: "synthetic-previous-integration-seeded" });
          const page = await context.newPage();
          await installApiFixture(page, "p02");
          await page.goto(vite.resolvedUrls!.local[0]!);
          const panel = page.locator(".tutorial-practice-panel:not([hidden])");
          const canvas = panel.locator(".is-map-editor-canvas .concept-canvas");
          const readSaved = () => page.evaluate((key) => sessionStorage.getItem(key), legacyKey);
          for (const resume of [false, true]) {
            if (resume) await page.reload();
            await page.getByRole("button", { name: /練習を開く/ }).click();
            await openPracticeProgress(page);
            await page.getByRole("button", { name: "統合マップの練習", exact: true }).click();
            await panel.getByRole("heading", { name: "統合マップの練習", exact: true }).waitFor();
            assert.equal(await panel.locator(".tutorial-task-progress [role='status']").innerText(), tasks);
            const conceptIds = await canvas.locator(".concept-node").evaluateAll((nodes) =>
              nodes.map((node) => node.getAttribute("data-concept-id")).sort());
            assert.deepEqual(conceptIds, value.concepts.map(({ id }) => id).sort());
            for (const { id, label } of value.links) {
              assert.equal(await canvas.locator(`.link-connector[data-connector-id="${id}"] .link-connector-label`).innerText(), label);
            }
            assert.equal(await readSaved(), record, "opening and reloading do not rewrite the previous format");
          }
          if (!(await panel.getByRole("searchbox", { name: "キット一覧を検索" }).isVisible())) {
            await openPracticeMaterials(panel);
            await panel.getByRole("button", { name: "キット一覧", exact: true }).click();
          }
          if (merged) {
            const part = panel.getByRole("region", { name: "キット一覧" }).getByRole("button", { name: /光合成/ });
            assert.ok(await part.isEnabled(), "the previous merge does not identify the consumed part");
            await dispatchSyntheticKitPartDrop(page, "concept", "光合成", { x: 650, y: 200 });
            const updated = JSON.parse((await readSaved())!) as { value: IntegrationPracticeProgress };
            const added = updated.value.concepts.find(({ kitConceptItemId }) => kitConceptItemId === tutorialKitConceptItems.photosynthesis);
            assert.ok(added && !value.concepts.some(({ id }) => id === added.id), "the part can be placed again in an old merge");
            assert.deepEqual(updated.value.concepts.filter(({ id }) => id !== added.id), value.concepts);
            assert.deepEqual(updated.value.links, value.links);
            assert.deepEqual(updated.value.completed, value.completed);
          } else {
            await assertPhotosynthesisUsed(page);
            assert.equal(await readSaved(), record);
            await openPracticeMerge(panel);
            const form = panel.getByRole("region", { name: "概念をマージ" });
            const differentName = value.completed.includes("identify");
            const itemId = differentName ? tutorialKitConceptItems.plant : tutorialKitConceptItems.photosynthesis;
            const kitConcept = value.concepts.find(({ kitConceptItemId }) => kitConceptItemId === itemId);
            assert.ok(kitConcept);
            const seedCopy = value.concepts.find(({ id }) => id === "practice-integration-sb-0");
            assert.equal(seedCopy?.practiceOrigin, "SB_COPY");
            assert.equal(seedCopy?.label, "光合成");
            await form.getByLabel("概念A").selectOption("practice-integration-sb-0");
            await form.getByLabel("概念B").selectOption(kitConcept.id);
            const output = form.getByLabel("統合後の名前");
            assert.equal(await output.inputValue(), seedCopy.label);
            if (differentName) await output.fill("植物の光合成");
            assert.equal(await panel.locator(".tutorial-task-progress [role='status']").innerText(), "1 / 3 件達成");
            page.once("dialog", (dialog) => dialog.accept());
            await form.getByRole("button", { name: "マージ", exact: true }).click();
            assert.equal(await panel.locator(".tutorial-task-progress [role='status']").innerText(), "2 / 3 件達成");
          }
          await panel.getByRole("button", { name: "練習内で提出", exact: true }).click();
          assert.equal(await panel.locator(".tutorial-task-progress [role='status']").innerText(), "3 / 3 件達成");
          console.log(`Previous integration progress ${merged ? "after" : "before"} merge: saved graph and tasks preserved`);
        } finally {
          await context.close();
        }
      }
      // Normal practice uses a single saved graph for both same-name and different-name merges.
      const node = (id: string, label: string, practiceOrigin: string, positionX: number, positionY: number) =>
        ({ id, label, practiceOrigin, positionX, positionY, createdAt: "", updatedAt: "" });
      const light = node("practice-light", "植物が養分をつくる働き", "SB_COPY", 100, 100);
      const part = { ...node("practice-kit-light", "光合成", "KIT", 400, 200),
        kitConceptItemId: tutorialKitConceptItems.photosynthesis };
      const plant = { ...node("practice-plant", "植物", "KIT", 100, 360), kitConceptItemId: tutorialKitConceptItems.plant };
      const leaf = node("practice-leaf", "葉", "SB_COPY", 550, 390);
      const addedConcept = node("practice-added", "自分で追加した概念", "ADDED", 390, 550);
      const initialLinks = [
        { id: "practice-in", mapId: "practice-integration", sourceConceptId: plant.id, targetConceptId: light.id,
          label: "行う", kitLinkItemId: tutorialKitLinkItems.perform, labelPositionX: 160, labelPositionY: 240 },
        { id: "practice-out", mapId: "practice-integration", sourceConceptId: part.id, targetConceptId: leaf.id, label: "場所" },
      ];
      const flexibleRecord = JSON.stringify({
        version: 1, sessionId: p02SessionId, step: "INTEGRATION", retainedTasks: ["identify"],
        value: { taskSetVersion: 4, concepts: [light, part, plant, leaf, addedConcept], links: initialLinks,
          linkCreation: null, completed: ["kit.import"], submitted: false },
      });
      const flexibleContext = await browser.newContext({ viewport: { width, height } });
      try {
        await flexibleContext.addInitScript(({ token, records, key }) => {
          if (sessionStorage.getItem(key)) return;
          sessionStorage.setItem("stage1-access-token", token);
          for (const [name, record] of Object.entries(records)) if (record) sessionStorage.setItem(name, record);
        }, { token: syntheticAccessCode, records: { ...practiceRecords, [legacyKey]: flexibleRecord }, key: legacyKey });
        const page = await flexibleContext.newPage();
        await installApiFixture(page, "p02");
        await page.goto(vite.resolvedUrls!.local[0]!);
        const panel = page.locator(".tutorial-practice-panel:not([hidden])");
        const canvas = panel.locator(".is-map-editor-canvas .concept-canvas");
        const form = panel.getByRole("region", { name: "概念をマージ" });
        const a = form.getByLabel("概念A");
        const b = form.getByLabel("概念B");
        const result = form.getByLabel("統合後の名前");
        const merge = form.getByRole("button", { name: "マージ", exact: true });
        const progress = panel.locator(".tutorial-task-progress [role=status]");
        const read = () => page.evaluate((key) => sessionStorage.getItem(key)!, legacyKey);
        const readValue = async () => JSON.parse(await read()).value as IntegrationPracticeProgress;
        const resume = async (expected: string, count: number) => {
          await page.getByRole("button", { name: /練習を開く/ }).click();
          await openPracticeProgress(page);
          await page.getByRole("button", { name: "統合マップの練習", exact: true }).click();
          await openPracticeMerge(panel);
          await form.waitFor();
          assert.equal(await read(), expected);
          assert.equal(await progress.innerText(), `${count} / 3 件達成`);
        };
        await resume(flexibleRecord, 1);
        assert.equal(await panel.getByRole("button", { name: "課題用の概念を復元" }).count(), 0);
        assert.equal(await panel.getByText("マージに使うScratch-Buildの概念がありません。").count(), 0);
        assert.ok(await panel.getByRole("button", { name: "Scratch-Buildの「光合成」を復元" }).isEnabled());
        for (const [first, second] of [[light, leaf], [part, plant], [addedConcept, part]]) {
          await a.selectOption(first.id);
          await b.selectOption(second.id);
          await result.fill("まとめた名前");
          assert.ok(await merge.isDisabled());
          await form.getByText(/最初は、Scratch-Build/).waitFor();
        }
        await a.selectOption(light.id);
        await b.selectOption(plant.id);
        await result.fill("植物と働き");
        await form.getByText(/マージするとリンクの両端/).waitFor();
        assert.ok(await merge.isDisabled());
        assert.equal(await canvas.locator(".concept-node").count(), 5);
        await b.selectOption(leaf.id);
        await a.selectOption(part.id);
        await b.selectOption(light.id);
        assert.notEqual(await result.inputValue(), "", "a merge displays a suggested name");
        assert.ok(await merge.isEnabled());
        for (const value of ["　 ", "名".repeat(2001)]) {
          await result.fill(value);
          assert.ok(await merge.isDisabled());
        }
        await form.getByText(/2,000文字以内/).waitFor();
        for (const value of [light.label, part.label, "名".repeat(2000)]) {
          await result.fill(value);
          assert.ok(await merge.isEnabled());
        }
        for (const w of [1366, 1440, 390]) {
          await page.setViewportSize({ width: w, height: w === 1366 ? 768 : w === 390 ? 844 : 900 });
          await result.fill("葉で光のエネルギーを利用して養分をつくる働き".repeat(4));
          await assertNoHorizontalOverflow(page, "integration merge", w);
          for (const control of [a, b, result, merge]) {
            const box = await control.boundingBox();
            assert.ok(box && box.x >= 0 && box.x + box.width <= w, "merge controls fit");
          }
          await a.focus();
          for (const control of [b, result, merge]) {
            await page.keyboard.press("Tab");
            assert.ok(await control.evaluate((element) => document.activeElement === element));
          }
        }
        await result.fill("  二酸化炭素　");
        page.once("dialog", async (dialog) => {
          assert.match(dialog.message(), /マージ解除に備えて保持/);
          await dialog.dismiss();
        });
        await merge.click();
        assert.equal(await read(), flexibleRecord);
        assert.equal(await progress.innerText(), "1 / 3 件達成");
        await page.setViewportSize({ width, height });
        page.once("dialog", (dialog) => dialog.accept());
        await merge.press("Enter");
        await canvas.getByRole("heading", { name: "二酸化炭素", exact: true }).waitFor();
        assert.equal(await canvas.locator(".concept-node").count(), 4);
        assert.equal(await progress.innerText(), "2 / 3 件達成");
        const merged = (await readValue()).concepts.find((c) => c.isMergeResult)!;
        assert.deepEqual(merged.mergedSourceIds, [part.id, light.id]);
        assert.deepEqual(merged.mergedKitConceptItemIds, [part.kitConceptItemId]);
        assert.deepEqual(JSON.parse(await read()).retainedTasks, ["identify"]);
        const assertLinks = async (id: string, label: string) => {
          assert.deepEqual((await readValue()).links, [
            { ...initialLinks[0], targetConceptId: id }, { ...initialLinks[1], sourceConceptId: id },
          ]);
          for (const direction of [`植物 → 行う → ${label}`, `${label} → 場所 → 葉`]) {
            const hit = canvas.getByRole("button", { name: new RegExp(direction + "$") });
            await hit.waitFor({ state: "attached" });
            assert.equal(await hit.locator("..").locator(".concept-edge-path[marker-end]").count(), 1);
          }
        };
        await assertLinks(merged.id, "二酸化炭素");
        await assertPhotosynthesisUsed(page);
        const kit = panel.getByRole("region", { name: "キット一覧" });
        assert.ok(await kit.getByRole("button", { name: /二酸化炭素/ }).isEnabled());
        const reload = async (count: number) => {
          const snapshot = await read();
          await page.reload();
          await resume(snapshot, count);
        };
        await reload(2);
        await assertPhotosynthesisUsed(page);
        await page.setViewportSize({ width, height });
        const selectNode = async (id: string) => {
          await canvas.locator(`[data-concept-id="${id}"]`).press("Enter");
          await panel.getByLabel("概念名", { exact: true }).waitFor();
        };
        await selectNode(merged.id);
        await panel.getByLabel("概念名", { exact: true }).fill("養分づくり");
        await panel.getByRole("button", { name: "保存", exact: true }).click();
        await assertPhotosynthesisUsed(page);
        await openPracticeMerge(panel);
        await a.selectOption(merged.id);
        await b.selectOption(addedConcept.id);
        await result.fill("光合成の働き");
        page.once("dialog", (dialog) => dialog.accept());
        await merge.click();
        await reload(2);
        const nested = (await readValue()).concepts.find((c) => c.isMergeResult)!;
        assert.deepEqual(nested.mergedSourceIds, [merged.id, addedConcept.id]);
        assert.deepEqual(nested.mergedKitConceptItemIds, [part.kitConceptItemId]);
        await assertLinks(nested.id, "光合成の働き");
        await assertPhotosynthesisUsed(page);
        await selectNode(nested.id);
        await panel.getByRole("button", { name: "マージを解除", exact: true }).click();
        const releaseDialog = page.getByRole("dialog", { name: "マージを解除", exact: true });
        const beforeRelease = await read();
        await releaseDialog.getByRole("button", { name: "キャンセル", exact: true }).click();
        assert.equal(await read(), beforeRelease);
        await panel.getByRole("button", { name: "マージを解除", exact: true }).click();
        await releaseDialog.getByRole("button", { name: "解除を確定", exact: true }).click();
        await reload(2);
        const restored = (await readValue()).concepts;
        assert.deepEqual(restored.map(({ id }) => id).sort(), [plant.id, leaf.id, merged.id, addedConcept.id].sort());
        assert.deepEqual(restored.find(({ id }) => id === addedConcept.id), addedConcept);
        await assertLinks(merged.id, "養分づくり");
        await assertPhotosynthesisUsed(page);
        await panel.getByRole("button", { name: "練習内で提出", exact: true }).click();
        await reload(3);
        assert.ok(await panel.getByRole("button", { name: "＋ 概念", exact: true }).isDisabled());
        assert.ok(await a.isDisabled());
        console.log("Integration practice: different names, origin checks, keyboard, link IDs and directions, kit reuse, deletion, submission and resume PASS");
      } finally {
        await flexibleContext.close();
      }

      const legacyConcepts = ["SB", "KB"].map((origin, index) => ({
        id: index === 0 ? "practice-sb-photosynthesis" : "practice-kb-photosynthesis",
        label: "光合成",
        positionX: 100 + index * 340,
        positionY: 100 + index * 70,
        createdAt: "",
        updatedAt: "",
        practiceOrigin: origin,
      }));
      const legacyRecord = JSON.stringify({
        version: 1, sessionId: p02SessionId, step: "INTEGRATION",
        value: { taskSetVersion: 3, concepts: legacyConcepts, links: [], completed: ["identify"], submitted: false },
      });
      const legacyContext = await browser.newContext({ viewport: { width, height } });
      try {
        await legacyContext.addInitScript(({ token, records }) => {
          if (sessionStorage.getItem("stage1-access-token")) return;
          sessionStorage.setItem("stage1-access-token", token);
          for (const [key, value] of Object.entries(records)) {
            if (value) sessionStorage.setItem(key, value);
          }
        }, { token: syntheticAccessCode, records: { ...practiceRecords, [legacyKey]: legacyRecord } });
        const legacyPage = await legacyContext.newPage();
        await installApiFixture(legacyPage, "p02");
        await legacyPage.goto(vite.resolvedUrls!.local[0]!);
        await legacyPage.getByRole("button", { name: /練習を開く/ }).click();
        await openPracticeProgress(legacyPage);
        await legacyPage.getByRole("button", { name: "統合マップの練習", exact: true }).click();
        const legacyPanel = legacyPage.locator(".tutorial-practice-panel:not([hidden])");
        const legacyCanvas = legacyPanel.locator(".concept-canvas:not(.is-read-only)");
        await legacyCanvas.getByRole("heading", { name: "光合成 (2)", exact: true }).waitFor();
        assert.deepEqual((await legacyCanvas.locator(".concept-node h3").allTextContents()).sort(), ["光合成 (1)", "光合成 (2)"]);
        for (const concept of legacyConcepts) {
          assert.equal(await legacyCanvas.locator('[data-concept-id="' + concept.id + '"].concept-node').count(), 1);
        }
        assert.equal(await legacyPanel.locator('.tutorial-task-progress [role="status"]').innerText(), "0 / 3 件達成");
        assert.equal(await legacyPage.evaluate((key) => sessionStorage.getItem(key), legacyKey), legacyRecord);
        await openPracticeMerge(legacyPanel);
        const legacyForm = legacyPanel.getByRole("region", { name: "概念をマージ" });
        await legacyForm.getByLabel("概念A").selectOption("practice-kb-photosynthesis");
        await legacyForm.getByLabel("概念B").selectOption("practice-sb-photosynthesis");
        assert.ok(await legacyForm.getByRole("button", { name: "マージ", exact: true }).isEnabled());
        const unversioned = JSON.stringify({ version: 1, sessionId: p02SessionId, step: "INTEGRATION",
          value: { concepts: legacyConcepts, completed: ["identify"], submitted: false } });
        for (const record of [unversioned, "{broken"]) {
          await legacyPage.evaluate(([key, value]) => sessionStorage.setItem(key, value), [legacyKey, record]);
          await legacyPage.reload();
          await legacyPage.getByRole("button", { name: /練習を開く/ }).click();
          await openPracticeProgress(legacyPage);
          await legacyPage.getByRole("button", { name: "統合マップの練習", exact: true }).click();
          if (record === unversioned) {
            await legacyCanvas.getByRole("heading", { name: "光合成 (2)", exact: true }).waitFor();
          } else {
            await legacyPanel.getByText(/保存データが破損/).waitFor();
            assert.ok(await legacyPanel.getByRole("button", { name: "＋ 概念", exact: true }).isDisabled());
          }
          assert.equal(await legacyPage.evaluate((key) => sessionStorage.getItem(key), legacyKey), record);
        }
        console.log("Legacy integration practice: unversioned, v3 and corrupt records preserved");
      } finally {
        await legacyContext.close();
      }

      const startPath = `/api/sessions/${p02SessionId}/start`;
      const requestIndexBeforeStart = tutorialApiRequests.length;
      const started = tutorialPage.waitForResponse(
        (response) => new URL(response.url()).pathname === startPath && response.request().method() === "POST",
      );
      await startButton.click();
      assert.equal((await started).ok(), true, "session starts after real practice and F5");
      await tutorialPage.getByRole("button", { name: "開始する", exact: true }).waitFor();
      // The existing delivery timer can report an empty queue during the start handoff as in practice.
      // Keep the exact start assertion and reject every other write, including any nonempty report.
      assert.deepEqual(
        tutorialApiRequests.slice(requestIndexBeforeStart).filter(
          (request) => request.method !== "GET" && request.emptyRetryReport !== true,
        ),
        [{ path: startPath, method: "POST" }],
        "only the expected session start mutates the synthetic API (empty delivery reports allowed)",
      );
    } else {
      await tutorialPage.waitForURL(vite.resolvedUrls!.local[0]!);
    }
    await tutorialContext.close();
    if (inlineP02) {
      const prefix = `sbkb-practice-progress-v1:${p02SessionId}:${requestDigest(syntheticAccessCode)}`;
      const sbKey = `${prefix}:PRIOR`;
      const kbKey = `${prefix}:KB`;
      const integrationKey = `${prefix}:INTEGRATION`;
      const kbRecord = completedKbRecord;
      assert.ok(kbRecord);
      for (const atLimit of [false, true]) {
        const sb = {
          taskSetVersion: 2,
          concepts: [
            { id: "practice-a", label: "境界A", positionX: 100, positionY: 100, createdAt: "", updatedAt: "" },
            { id: "practice-b", label: "境界B", positionX: 400, positionY: 120, createdAt: "", updatedAt: "" },
          ],
          links: Array.from({ length: atLimit ? 473 : 470 }, (_, i) => ({
            id: `practice-${i}`, mapId: "practice", sourceConceptId: "practice-a",
            targetConceptId: "practice-b", label: "x".repeat(2000),
          })),
          completedTasks: ["concept.add", "concept.move", "concept.rename", "link.add"],
          linkCreation: null,
        };
        const serializeSb = () => JSON.stringify({ version: 1, sessionId: p02SessionId, step: "PRIOR", value: sb });
        if (atLimit) {
          let excess = serializeSb().length - 1_000_000;
          for (const link of sb.links.slice(-3)) {
            const trim = Math.min(excess, link.label.length);
            link.label = link.label.slice(0, link.label.length - trim);
            excess -= trim;
          }
          assert.equal(serializeSb().length, 1_000_000);
        }
        const context = await browser.newContext({ viewport: { width, height } });
        try {
          const page = await context.newPage();
          await context.addInitScript(({ token, sbKey, sbRecord, kbKey, kbRecord, integrationKey }) => {
            sessionStorage.setItem("stage1-access-token", token);
            sessionStorage.setItem(sbKey, sbRecord);
            sessionStorage.setItem(kbKey, kbRecord);
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
              if (key === integrationKey && sessionStorage.getItem("synthetic-block-integration-write")) {
                throw new DOMException("Synthetic quota failure", "QuotaExceededError");
              }
              setItem.call(this, key, value);
            };
          }, { token: syntheticAccessCode, sbKey, sbRecord: serializeSb(), kbKey, kbRecord, integrationKey });
          await installApiFixture(page, "p02");
          await page.goto(vite.resolvedUrls!.local[0]!);
          const open = page.getByRole("button", { name: /練習を開く/ });
          await open.click();
          await openPracticeProgress(page);
          await page.getByRole("button", { name: "統合マップの練習", exact: true }).click();
          const panel = page.locator(".tutorial-practice-panel:not([hidden])");
          await panel.getByRole("heading", { name: "統合マップの練習" }).waitFor();
          await openPracticeMaterials(panel);
          await panel.getByRole("button", { name: "KBマップを参照", exact: true }).click();
          await panel.getByRole("region", { name: "本人のKit-Build練習マップ" }).waitFor();
          await openPracticeMaterials(panel);
          await panel.getByRole("button", { name: "キット一覧", exact: true }).click();
          await panel.getByRole("searchbox", { name: "キット一覧を検索" }).waitFor();
          const readRecord = () => page.evaluate((key) => sessionStorage.getItem(key), integrationKey);
          const setWriteFailure = (blocked: boolean) => page.evaluate((blocked) => {
            if (blocked) sessionStorage.setItem("synthetic-block-integration-write", "1");
            else sessionStorage.removeItem("synthetic-block-integration-write");
          }, blocked);
          await page.waitForFunction((key) => (sessionStorage.getItem(key)?.length ?? 0) > 1_000_000, integrationKey);
          const copied = (await readRecord())!;
          const copiedLinks = JSON.parse(copied).value.links as typeof sb.links;
          assert.deepEqual(copiedLinks.map(({ label, sourceConceptId, targetConceptId }) => [label, sourceConceptId, targetConceptId]),
            sb.links.map(({ label }) => [label, "practice-integration-sb-0", "practice-integration-sb-1"]));
          const progress = panel.locator('.tutorial-task-progress [role="status"]');
          const dropPlant = () => dispatchSyntheticKitPartDrop(page, "concept", "植物", { x: 310, y: 150 });
          if (atLimit) {
            await setWriteFailure(true);
            await dropPlant();
            await panel.getByText("取り込んだ概念を保存できませんでした。", { exact: true }).waitFor();
            assert.equal(await progress.innerText(), "0 / 3 件達成");
            assert.equal(await readRecord(), copied);
            await setWriteFailure(false);
          }
          for (const label of ["植物", "光合成", "二酸化炭素"]) {
            await dispatchSyntheticKitPartDrop(page, "concept", label, { x: 310, y: 150 });
          }
          assert.equal(await progress.innerText(), "1 / 3 件達成");
          const imported = (await readRecord())!;
          await openPracticeMerge(panel);
          const form = panel.getByRole("region", { name: "概念をマージ" });
          const kitPhotosynthesisId = await panel.locator('.concept-node[data-concept-id^="practice-integration-kit-"]')
            .filter({ has: page.getByRole("heading", { name: /^光合成/ }) }).getAttribute("data-concept-id");
          assert.ok(kitPhotosynthesisId);
          await form.getByLabel("概念A").selectOption("practice-sb-photosynthesis");
          await form.getByLabel("概念B").selectOption(kitPhotosynthesisId);
          const merge = form.getByRole("button", { name: "マージ", exact: true });
          await form.getByLabel("統合後の名前").fill("練習の光合成");
          if (atLimit) {
            await setWriteFailure(true);
            page.once("dialog", dialog => dialog.accept());
            await merge.click();
            await form.getByText(/練習状態を保存できませんでした/).waitFor();
            assert.equal(await readRecord(), imported);
            assert.equal(await progress.innerText(), "1 / 3 件達成");
            assert.equal(await form.getByLabel("統合後の名前").inputValue(), "練習の光合成");
            await setWriteFailure(false);
          }
          page.once("dialog", dialog => dialog.accept());
          await form.getByRole("button", { name: "マージ", exact: true }).click();
          const submit = panel.getByRole("button", { name: "練習内で提出", exact: true });
          const merged = (await readRecord())!;
          const mergedConcept = JSON.parse(merged).value.concepts.find(
            (concept: { isMergeResult?: boolean }) => concept.isMergeResult,
          );
          assert.deepEqual(mergedConcept.mergedKitConceptItemIds, [tutorialKitConceptItems.photosynthesis]);
          assert.equal(mergedConcept.label, "練習の光合成");
          if (atLimit) {
            await setWriteFailure(true);
            await submit.click();
            await panel.getByText(/練習の変更を保存できませんでした/).waitFor();
            assert.equal(await progress.innerText(), "2 / 3 件達成");
            assert.ok(await submit.isEnabled());
            assert.equal(await readRecord(), merged);
            await setWriteFailure(false);
          }
          await submit.click();
          await panel.getByRole("button", { name: "練習内で提出済み", exact: true }).waitFor();
          const submitted = (await readRecord())!;
          await openPracticeProgress(page);
          await page.getByRole("button", { name: "練習を終了", exact: true }).click();
          await open.click();
          await openPracticeMaterials(panel);
          await panel.getByRole("button", { name: "KBマップを参照", exact: true }).click();
          await panel.getByRole("region", { name: "本人のKit-Build練習マップ" }).waitFor();
          await openPracticeMaterials(panel);
          await panel.getByRole("button", { name: "キット一覧", exact: true }).click();
          await panel.getByRole("searchbox", { name: "キット一覧を検索" }).waitFor();
          await panel.getByRole("button", { name: "練習内で提出済み", exact: true }).waitFor();
          assert.equal(await progress.innerText(), "3 / 3 件達成");
          const usedKitConcepts = panel.locator(".kit-palette-part.is-concept:disabled");
          assert.equal(await usedKitConcepts.count(), 3);
          assert.equal(await usedKitConcepts.filter({ hasText: "植物" }).count(), 1);
          assert.equal(await usedKitConcepts.filter({ hasText: "二酸化炭素" }).count(), 1);
          await assertPhotosynthesisUsed(page);
          assert.equal(await readRecord(), submitted);
          assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), sbKey), serializeSb());
          console.log("Integration storage boundary (UTF-16 units):", {
            sb: serializeSb().length, copied: copied.length, imported: imported.length,
            merged: merged.length, submitted: submitted.length,
          });
        } finally {
          await context.close();
        }
      }
    }

    const homeContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await homeContext.addInitScript(() =>
      sessionStorage.setItem(
        "stage1-access-token",
        "SYNTHETIC_RESEARCHER_TOKEN_ONLY",
      ),
    );
    const homePage = await homeContext.newPage();
    await installApiFixture(homePage, "researcher-populated");
    await homePage.goto(vite.resolvedUrls!.local[0]!);
    await homePage.getByRole("heading", { name: "研究者トップ" }).waitFor();
    assert.equal(await homePage.getByLabel("アクセスコード").count(), 0);
    const navigation = homePage.getByRole("navigation", { name: "研究者メニュー", exact: true });
    const runs = homePage.getByRole("region", { name: "実施状況", exact: true });
    await runs.getByRole("heading", { name: "人工の進行中実施", exact: true }).waitFor();
    assert.equal(await runs.getByRole("heading", { name: "最近の実施", exact: true }).count(), 1);
    assert.equal(await runs.getByText("登録 2人 ／ 予定 5人", { exact: true }).count(), 1);
    assert.equal(
      await runs.getByRole("link", { name: /参加者の進行を見る/ }).getAttribute("href"),
      "/research/experiment-runs/00000000-0000-4000-8000-000000000011",
    );
    assert.equal(await homePage.locator(".home-workflow-card").count(), 0);
    assert.equal(await homePage.getByRole("heading", { name: "システム状態", exact: true }).count(), 1);
    assert.equal(
      await navigation.getByRole("link", { name: "教材管理", exact: true }).getAttribute("href"),
      "/research/materials",
    );
    assert.equal(
      await navigation.getByRole("link", { name: "実施一覧", exact: true }).getAttribute("href"),
      "/research/experiment-runs",
    );
    // Researcher home exposes only the current management workflow.
    // Legacy Session data and researcher-only APIs remain available by direct route.
    for (const path of [
      "/research/stage1/new",
      "/research/data-management",
      "/research/events",
      "/research/event-exports",
    ]) {
      assert.equal(
        await homePage.locator(`a[href="${path}"]`).count(),
        0,
        `obsolete researcher-home entry ${path} must be absent`,
      );
    }
    assert.equal(
      await homePage.getByText("旧フローの作成", { exact: true }).count(),
      0,
    );
    assert.equal(
      await homePage.getByText("研究データ・ログ", { exact: true }).count(),
      0,
    );
    assert.equal(
      await homePage.locator('a[href="/research/goal-maps"]').count(),
      1,
    );
    assert.equal(
      await homePage
        .locator('a[href="/research/goal-maps"]')
        .isVisible(),
      true,
    );
    assert.equal(
      await homePage.locator(".research-session-list").count(),
      0,
      "old mixed-protocol Session listing is retired",
    );
    await captureBeforeAfter(
      homePage,
      "researcher-home-populated",
      width,
      directory,
    );
    await homePage.locator('a[href="/research/materials"]').focus();
    assert.equal(
      await homePage
        .locator('a[href="/research/materials"]')
        .evaluate((element) => getComputedStyle(element).outlineStyle),
      "solid",
      "main researcher navigation has a visible keyboard focus",
    );
    await homeContext.close();

    const integrationMapContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await integrationMapContext.addInitScript(() =>
      sessionStorage.setItem(
        "stage1-access-token",
        "SYNTHETIC_RESEARCHER_TOKEN_ONLY",
      ),
    );
    const integrationMapPage = await integrationMapContext.newPage();
    await installApiFixture(integrationMapPage, "researcher-populated");
    const productionMapFixture = await installProductionIntegrationMapFixture(integrationMapPage);
    const mapApiResponses: Array<{ path: string; status: number }> = [];
    const mapApiRequests: string[] = [];
    integrationMapPage.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/")) mapApiRequests.push(url.pathname);
    });
    integrationMapPage.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/api/"))
        mapApiResponses.push({ path: url.pathname, status: response.status() });
    });
    await integrationMapPage.goto(
      `${vite.resolvedUrls!.local[0]}maps/${productionIntegrationMapId}`,
    );
    try {
      await integrationMapPage.getByRole("heading", { name: "統合マップ", exact: true }).waitFor();
    } catch (originalError) {
      try {
        const diagnostics = {
          ciCheckoutSha: process.env.GITHUB_SHA ?? null,
          sourceSha: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
          node: process.version,
          browser: await browser.version(),
          route: new URL(integrationMapPage.url()).pathname,
          headings: await integrationMapPage.locator("h1,h2,h3").allInnerTexts(),
          alerts: await integrationMapPage.getByRole("alert").allInnerTexts(),
          apiRequests: mapApiRequests,
          apiResponses: mapApiResponses,
          fixtureMapReads: productionMapFixture.mapReadCount,
        };
        const diagnosticPath = join(tmpdir(), `rehearsal-map-heading-${Date.now()}.json`);
        await writeFile(diagnosticPath, JSON.stringify(diagnostics, null, 2), "utf8");
        await integrationMapPage.screenshot({ path: diagnosticPath.replace(/\.json$/, ".png") });
        console.error(`[REHEARSAL_MAP_HEADING_DIAGNOSTICS] ${JSON.stringify({
          ...diagnostics,
          headings: diagnostics.headings.slice(0, 12).map((value) => value.slice(0, 160)),
          alerts: diagnostics.alerts.slice(0, 8).map((value) => value.slice(0, 240)),
          apiRequests: diagnostics.apiRequests.slice(0, 40),
          apiResponses: diagnostics.apiResponses.slice(0, 40),
        })}`);
      } catch (diagnosticError) {
        console.error("Concept map heading diagnostics could not be collected", diagnosticError);
      }
      throw originalError;
    }
    const productionSbNode = integrationMapPage.locator(
      `.concept-node[data-concept-id="${productionDuplicateConceptIds.sb}"]`,
    );
    const productionKbNode = integrationMapPage.locator(
      `.concept-node[data-concept-id="${productionDuplicateConceptIds.kb}"]`,
    );
    const assertProductionDuplicateOrdinals = async () => {
      assert.equal(await productionSbNode.locator("h3").innerText(), "光合成 (1)");
      assert.equal(await productionKbNode.locator("h3").innerText(), "光合成 (2)");
      const firstOptions = await integrationMapPage
        .getByRole("region", { name: "概念をマージ" })
        .getByLabel("概念A")
        .locator("option")
        .allTextContents();
      assert.ok(firstOptions.some((option) => option.includes("光合成 (1)")));
      assert.ok(firstOptions.some((option) => option.includes("光合成 (2)")));
      assert.ok(firstOptions.every((option) => !option.includes("ID末尾")));
      const productionOptionIds = await integrationMapPage.getByRole("region", { name: "概念をマージ" }).getByLabel("概念A").locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
      assert.ok(productionOptionIds.includes(productionDuplicateConceptIds.sb));
      assert.ok(productionOptionIds.includes(productionDuplicateConceptIds.kb));
    };
    await assertProductionDuplicateOrdinals();
    assert.equal(
      await integrationMapPage.locator(".concept-canvas-view-controls").count(),
      0,
      "researcher Map keeps the existing canvas controls",
    );
    await assertNoHorizontalOverflow(integrationMapPage, "production integration map", width);

    await integrationMapPage.reload();
    await integrationMapPage.getByRole("heading", { name: "統合マップ", exact: true }).waitFor();
    await assertProductionDuplicateOrdinals();

    const productionMergePanel = integrationMapPage.getByRole("region", { name: "概念をマージ" });
    await productionMergePanel.getByLabel("概念A").selectOption(productionDuplicateConceptIds.sb);
    await productionMergePanel.getByLabel("概念B").selectOption(productionDuplicateConceptIds.kb);
    assert.equal(await productionMergePanel.getByLabel("統合後の名前").inputValue(), "光合成");
    const productionMergeResponsePromise = integrationMapPage.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/maps/${productionIntegrationMapId}/concepts/merge` &&
      response.request().method() === "POST",
    );
    integrationMapPage.once("dialog", async (dialog) => {
      assert.match(dialog.message(), /「光合成 \(1\)」と「光合成 \(2\)」をマージし、「光合成」として表示します/);
      await dialog.accept();
    });
    await productionMergePanel.getByRole("button", { name: "マージ", exact: true }).click();
    assert.equal((await productionMergeResponsePromise).status(), 201);
    assert.equal(productionMapFixture.mergeRequests.length, 1);
    const productionMergeBody = productionMapFixture.mergeRequests[0] as {
      conceptIds: string[];
      label: string;
    };
    assert.deepEqual(productionMergeBody.conceptIds, [
      productionDuplicateConceptIds.sb,
      productionDuplicateConceptIds.kb,
    ]);
    assert.equal(productionMergeBody.label, "光合成", "display ordinals are not persisted as the concept name");
    const productionMergedNode = integrationMapPage.locator(
      `.concept-node[data-concept-id="${productionDuplicateConceptIds.merged}"] h3`,
    );
    await productionMergedNode.waitFor();
    assert.equal(await productionMergedNode.innerText(), "光合成");
    assert.equal(await integrationMapPage.locator(".concept-node").count(), 2);
    assert.equal(await productionSbNode.count(), 0);
    assert.equal(await productionKbNode.count(), 0);
    assert.deepEqual(
      productionMapFixture.snapshot().concepts.find((concept) => concept.id === productionDuplicateConceptIds.merged),
      {
        id: productionDuplicateConceptIds.merged,
        mapId: productionIntegrationMapId,
        label: "光合成",
        positionX: 265,
        positionY: 140,
        createdAt: "2026-11-25T01:00:00.000Z",
        updatedAt: "2026-11-25T01:00:00.000Z",
        isMergeResult: true,
      },
    );
    assert.ok(
      productionMapFixture.snapshot().links.every((link) =>
        link.sourceConceptId !== productionDuplicateConceptIds.sb &&
        link.sourceConceptId !== productionDuplicateConceptIds.kb &&
        link.targetConceptId !== productionDuplicateConceptIds.sb &&
        link.targetConceptId !== productionDuplicateConceptIds.kb,
      ),
      "the synthetic Merge response keeps both existing link endpoints attached to the Merge result",
    );
    await assertNoHorizontalOverflow(integrationMapPage, "production integration map after Merge", width);
    await integrationMapContext.close();

    const learnerMapContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await learnerMapContext.addInitScript((token) =>
      sessionStorage.setItem("stage1-access-token", token),
      syntheticAccessCode,
    );
    const learnerMapPage = await learnerMapContext.newPage();
    await installApiFixture(learnerMapPage, "legacy-session");
    const learnerMapFixture = await installProductionIntegrationMapFixture(
      learnerMapPage,
      "00000000-0000-4000-8000-000000000003",
    );
    await learnerMapPage.goto(
      `${vite.resolvedUrls!.local[0]}maps/${productionIntegrationMapId}`,
    );
    await learnerMapPage.getByRole("heading", { name: "統合マップ", exact: true }).waitFor();
    assert.equal(
      await learnerMapPage.locator(".integration-deadline-status").count(),
      0,
      "no countdown is shown when the Session flow does not provide a deadline",
    );
    const learnerZoom = await exerciseCanvasZoomControls(learnerMapPage);
    const learnerKbNode = learnerMapPage.locator(
      `.concept-node[data-concept-id="${productionDuplicateConceptIds.kb}"]`,
    );
    await learnerKbNode.scrollIntoViewIfNeeded();
    // The link label can overlap the node center at this zoom. Use its exposed top edge.
    const nodeGrabPoint = { x: 24, y: 14 };
    await learnerKbNode.click({ position: nodeGrabPoint });
    assert.equal(
      learnerMapFixture.positionRequests.length,
      0,
      "zoom, Fit, scroll, and selecting a concept do not send position PATCH",
    );
    assert.equal(await learnerZoom.percentage.innerText(), "150%");
    await learnerKbNode.scrollIntoViewIfNeeded();
    const learnerKbBox = await learnerKbNode.boundingBox();
    assert.ok(learnerKbBox, "learner Map node remains visible after zoom and scroll");
    const learnerPositionResponse = learnerMapPage.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/concepts/${productionDuplicateConceptIds.kb}/position` &&
      response.request().method() === "PATCH",
    );
    await learnerMapPage.mouse.move(
      learnerKbBox.x + nodeGrabPoint.x,
      learnerKbBox.y + nodeGrabPoint.y,
    );
    await learnerMapPage.mouse.down();
    await learnerMapPage.mouse.move(
      learnerKbBox.x + nodeGrabPoint.x + 90,
      learnerKbBox.y + nodeGrabPoint.y + 60,
      { steps: 6 },
    );
    await learnerMapPage.mouse.up();
    assert.equal((await learnerPositionResponse).status(), 200);
    assert.equal(learnerMapFixture.positionRequests.length, 1);
    const savedLearnerPosition = learnerMapFixture.positionRequests[0]!;
    const savedSnapshotPosition = learnerMapFixture.snapshot().concepts.find(
      (concept) => concept.id === productionDuplicateConceptIds.kb,
    );
    assert.deepEqual(
      savedSnapshotPosition && {
        positionX: savedSnapshotPosition.positionX,
        positionY: savedSnapshotPosition.positionY,
      },
      { positionX: savedLearnerPosition.positionX, positionY: savedLearnerPosition.positionY },
      "synthetic map API stores the exact position sent by the pointer drag",
    );
    await learnerMapPage.reload();
    await learnerMapPage.getByRole("heading", { name: "統合マップ", exact: true }).waitFor();
    const reloadedLearnerPosition = await learnerMapPage
      .locator(`.concept-node[data-concept-id="${productionDuplicateConceptIds.kb}"]`)
      .evaluate((element) => ({
        left: Number.parseFloat((element as HTMLElement).style.left),
        top: Number.parseFloat((element as HTMLElement).style.top),
      }));
    assert.deepEqual(reloadedLearnerPosition, {
      left: savedLearnerPosition.positionX,
      top: savedLearnerPosition.positionY,
    }, "reload renders the saved API coordinates at the same logical position");
    await learnerMapContext.close();

    for (const mapType of ["PRIOR", "KB"] as const) {
      const mapContext = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
      });
      await mapContext.addInitScript((token) =>
        sessionStorage.setItem("stage1-access-token", token),
        syntheticAccessCode,
      );
      const mapPage = await mapContext.newPage();
      await installApiFixture(mapPage, "legacy-session");
      const mapFixture = await installProductionIntegrationMapFixture(
        mapPage,
        "00000000-0000-4000-8000-000000000003",
        mapType,
      );
      await mapPage.goto(`${vite.resolvedUrls!.local[0]}maps/${productionIntegrationMapId}`);
      await mapPage.locator(".concept-canvas-viewport").waitFor();
      await exerciseCanvasZoomControls(mapPage);
      const photosynthesis = mapPage.locator(
        `.concept-node[data-concept-id="${productionDuplicateConceptIds.kb}"]`,
      );
      await photosynthesis.scrollIntoViewIfNeeded();
      // As in the integration case, the link label can cover the node center.
      await photosynthesis.click({ position: nodeGrabPoint });
      if (mapType === "PRIOR") {
        await mapPage.getByRole("heading", { name: "概念を編集", exact: true }).waitFor();
      }
      assert.equal(
        mapFixture.positionRequests.length,
        0,
        `${mapType} zoom, Fit, scroll, and selection do not save a position`,
      );
      await mapContext.close();
    }

    const deadlineSessionId = "00000000-0000-4000-8000-000000000003";
    const deadlineStageId = "00000000-0000-4000-8000-000000000022";
    const deadlineEventRoute = `**/api/sessions/${deadlineSessionId}/events`;
    const acknowledgeDeadlineEvent = (route: Route) =>
      json(route, { logSaved: true, eventId: "synthetic-deadline-event", sequenceNumber: "1" }, 201);
    const deadlineMapUrl = new URL(
      "maps/" + productionIntegrationMapId,
      vite.resolvedUrls!.local[0],
    ).toString();
    const canvasTop = async (page: Page) => {
      const box = await page.locator(".concept-canvas-viewport").boundingBox();
      assert.ok(box, "integration canvas is rendered");
      return box.y;
    };
    const assertCanvasTopStable = async (
      page: Page,
      expected: number,
      message: string,
    ) => {
      const actual = await canvasTop(page);
      assert.ok(
        Math.abs(actual - expected) <= 2,
        `${message}: expected ${expected}, received ${actual}`,
      );
    };
    const waitForDeadlineLayoutToSettle = async (
      page: Page,
      stateLabel: string,
    ) => {
      await page.waitForFunction(
        (label) => {
          const selectors = [
            ".map-editor-header",
            ".map-editor-header-actions",
            ".integration-deadline-status",
            'header p[role="status"]:not(.integration-deadline-status)',
            ".session-error",
            ".map-editor-operation-hint",
            ".map-editor-tools",
            ".map-editor-supplement-grid",
            ".concept-canvas-viewport",
            ".map-editor-save-status",
          ];
          const parts = [
            window.innerWidth,
            window.innerHeight,
            document.documentElement.clientWidth,
            window.scrollX.toFixed(2),
            window.scrollY.toFixed(2),
          ];
          for (let index = 0; index < selectors.length; index += 1) {
            const selector = selectors[index];
            const element = document.querySelector(selector);
            if (!element) {
              parts.push(`${selector}:absent`);
              continue;
            }
            const rect = element.getBoundingClientRect();
            parts.push(
              `${selector}:${rect.top.toFixed(2)},${rect.width.toFixed(2)},${rect.height.toFixed(2)},${(element.textContent ?? "").replace(/\s+/g, " ").trim()}`,
            );
          }
          const signature = `${label}:${parts.join("|")}`;
          const probe = window as unknown as Record<string, string | undefined>;
          const previous = probe.__deadlineLayoutProbe;
          if (previous === signature) {
            delete probe.__deadlineLayoutProbe;
            return true;
          }
          probe.__deadlineLayoutProbe = signature;
          return false;
        },
        stateLabel,
        { polling: "raf", timeout: 5000 },
      );
    };
    const readDeadlineLayout = async (page: Page) =>
      page.evaluate(() => {
        const header = document.querySelector(".map-editor-header")?.getBoundingClientRect();
        const headerActions = document.querySelector(".map-editor-header-actions")?.getBoundingClientRect();
        const deadline = document.querySelector(".integration-deadline-status")?.getBoundingClientRect();
        const operationHint = document.querySelector(".map-editor-operation-hint")?.getBoundingClientRect();
        const tools = document.querySelector(".map-editor-tools")?.getBoundingClientRect();
        const supplement = document.querySelector(".map-editor-supplement-grid")?.getBoundingClientRect();
        const canvas = document.querySelector(".concept-canvas-viewport")?.getBoundingClientRect();
        return {
          viewport: {
            width: window.innerWidth,
            height: window.innerHeight,
            clientWidth: document.documentElement.clientWidth,
            scrollX: window.scrollX,
            scrollY: window.scrollY,
          },
          areas: {
            header: header ? { top: header.top, width: header.width, height: header.height } : null,
            headerActions: headerActions ? { top: headerActions.top, width: headerActions.width, height: headerActions.height } : null,
            deadline: deadline ? { top: deadline.top, width: deadline.width, height: deadline.height } : null,
            operationHint: operationHint ? { top: operationHint.top, width: operationHint.width, height: operationHint.height } : null,
            tools: tools ? { top: tools.top, width: tools.width, height: tools.height } : null,
            supplement: supplement ? { top: supplement.top, width: supplement.width, height: supplement.height } : null,
            canvas: canvas ? { top: canvas.top, width: canvas.width, height: canvas.height } : null,
          },
        };
      });
    const assertDeadlineAreasStable = async (
      page: Page,
      expected: Awaited<ReturnType<typeof readDeadlineLayout>>,
      message: string,
    ) => {
      const actual = await readDeadlineLayout(page);
      assert.deepEqual(actual.viewport, expected.viewport, `${message}: viewport and scroll remain stable`);
      for (const name of ["header", "headerActions", "deadline", "operationHint", "tools", "supplement"] as const) {
        const expectedArea = expected.areas[name];
        const actualArea = actual.areas[name];
        assert.ok(expectedArea && actualArea, `${message}: ${name} remains rendered`);
        for (const dimension of ["top", "width", "height"] as const) {
          assert.ok(
            Math.abs(actualArea[dimension] - expectedArea[dimension]) <= 1,
            `${message}: ${name} ${dimension} remains stable (expected ${expectedArea[dimension]}, received ${actualArea[dimension]})`,
          );
        }
      }
      await assertCanvasTopStable(
        page,
        expected.areas.canvas?.top ?? Number.NaN,
        `${message}: canvas remains stable`,
      );
    };
    const countdownContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await countdownContext.addInitScript((token) =>
      sessionStorage.setItem("stage1-access-token", token),
      syntheticAccessCode,
    );
    const countdownPage = await countdownContext.newPage();
    await installApiFixture(countdownPage, "legacy-session");
    await countdownPage.route(`**/api/sessions/${deadlineSessionId}/integration-kb-reference`, (route) =>
      json(route, { error: "integration_kb_reference_unavailable" }, 404),
    );
    const startupDeliveryComplete = "synthetic-startup-delivery-complete";
    let startupAckReported = false;
    await countdownPage.route(`**/api/sessions/${deadlineSessionId}/delivery-status`, async (route) => {
      const report = route.request().postDataJSON();
      // SCREEN_ENTER's flush still owns the queue while its final report is in flight.
      // Wait for the browser's completion notification before dispatching STAGE_PAUSE.
      if (!startupAckReported && report?.lastResponse === "ACK" && report.pending === 0) {
        startupAckReported = true;
        await countdownPage.evaluate((mark) => {
          window.addEventListener("stage1-delivery-change", () => performance.mark(mark), { once: true });
        }, startupDeliveryComplete);
      }
      await json(route, {});
    });
    let releaseFirstObservation = () => {};
    const firstObservationGate = new Promise<void>((resolve) => {
      releaseFirstObservation = resolve;
    });
    let holdObservation = false;
    const isPauseObservation = (request: Request) =>
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/sessions/${deadlineSessionId}/events` &&
      request.postDataJSON()?.eventType === "STAGE_PAUSE";
    await countdownPage.route(deadlineEventRoute, async (route) => {
      if (!holdObservation || !isPauseObservation(route.request()))
        return acknowledgeDeadlineEvent(route);
      await firstObservationGate;
      return json(route, { error: "synthetic_delivery_failure", logSaved: false }, 503);
    });
    countdownPage.once("close", releaseFirstObservation);
    const countdownStartedAt = new Date(Date.now() - 5000).toISOString();
    await installProductionIntegrationMapFixture(
      countdownPage,
      deadlineSessionId,
      "INTEGRATION",
      false,
      deadlineStageId,
    );
    await installIntegrationDeadlineFlowFixture(
      countdownPage,
      deadlineSessionId,
      deadlineStageId,
      countdownStartedAt,
      90,
      () => false,
      () => undefined,
    );
    await countdownPage.goto(deadlineMapUrl);
    await countdownPage.locator(".concept-canvas-viewport").waitFor();
    await countdownPage.locator(".integration-deadline-status").waitFor();
    await countdownPage.getByText("参照できる提出済みKit-Buildマップがありません。").waitFor();
    const pendingObservation = countdownPage.getByText(/操作記録：送信待ち/);
    await countdownPage.locator(".map-editor-history-actions").waitFor();
    await waitForDeadlineLayoutToSettle(countdownPage, "countdown-started");
    const warningText = /一部の操作記録の保存を確認できていません/;
    const warningSlot = countdownPage.getByText(warningText);
    assert.equal(await warningSlot.getAttribute("aria-hidden"), "true");
    assert.equal(await warningSlot.isVisible(), false);
    await countdownPage.waitForFunction((mark) => performance.getEntriesByName(mark).length > 0, startupDeliveryComplete);
    const pauseRequested = countdownPage.waitForRequest(isPauseObservation);
    holdObservation = true;
    await countdownPage.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const pauseRequest = await pauseRequested;
    const pauseEvent = pauseRequest.postDataJSON();
    assert.equal(pauseEvent.stageId, deadlineStageId);
    assert.equal(pauseEvent.targetType, "STAGE");
    const pauseKey = await pauseRequest.headerValue("idempotency-key");
    assert.ok(pauseKey, "the pause observation has a retry key");
    await pendingObservation.waitFor();
    await waitForDeadlineLayoutToSettle(countdownPage, "observation-pending");
    const pendingLayout = await readDeadlineLayout(countdownPage);
    await assertIntegrationTimerHidden(countdownPage);
    const initialCanvasTop = await canvasTop(countdownPage);
    await countdownPage.waitForTimeout(1200);
    await assertIntegrationTimerHidden(countdownPage);
    await assertCanvasTopStable(
      countdownPage,
      initialCanvasTop,
      "the active deadline does not move the canvas",
    );
    const failedObservation = countdownPage.waitForResponse((response) =>
      response.request() === pauseRequest && response.status() === 503,
    );
    releaseFirstObservation();
    assert.deepEqual(await (await failedObservation).json(), {
      error: "synthetic_delivery_failure",
      logSaved: false,
    });
    const observationWarning = countdownPage.getByRole("status").filter({ hasText: warningText });
    await observationWarning.waitFor({ state: "visible" });
    assert.equal(await observationWarning.evaluate((warning) => warning.closest('[aria-hidden="true"], [hidden], [inert]') === null), true);
    assert.equal(await countdownPage.locator("dialog[open]").count(), 0);
    await waitForDeadlineLayoutToSettle(countdownPage, "observation-failed");
    await assertDeadlineAreasStable(countdownPage, pendingLayout, "observation failure does not move the canvas");
    const retryAcknowledged = countdownPage.waitForResponse((response) =>
      isPauseObservation(response.request()) && response.status() === 201,
    );
    holdObservation = false;
    await countdownPage.evaluate(() => {
      Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
    });
    const retryRequest = (await retryAcknowledged).request();
    assert.equal(await retryRequest.headerValue("idempotency-key"), pauseKey);
    assert.deepEqual(retryRequest.postDataJSON(), pauseEvent);
    await pendingObservation.waitFor({ state: "hidden" });
    assert.equal(await observationWarning.isVisible(), true, "delivery ACK keeps the save warning visible");
    await waitForDeadlineLayoutToSettle(countdownPage, "observation-acknowledged");
    await assertDeadlineAreasStable(countdownPage, pendingLayout, "observation acknowledgement does not move the canvas");

    await countdownPage.reload();
    await countdownPage.locator(".concept-canvas-viewport").waitFor();
    await countdownPage.locator(".integration-deadline-status").waitFor();
    await countdownPage.locator(".map-editor-history-actions").waitFor();
    await waitForDeadlineLayoutToSettle(countdownPage, "countdown-reloaded");
    await assertIntegrationTimerHidden(countdownPage);
    const reloadedCanvasTop = await canvasTop(countdownPage);

    await countdownPage.evaluate(() => window.dispatchEvent(new Event("blur")));
    await countdownPage.waitForTimeout(1200);
    await countdownPage.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await assertIntegrationTimerHidden(countdownPage);
    await assertCanvasTopStable(
      countdownPage,
      reloadedCanvasTop,
      "returning from the background recalculates time without moving the canvas",
    );
    await assertNoHorizontalOverflow(
      countdownPage,
      "integration countdown",
      width,
    );
    await countdownContext.close();

    const submissionContext = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    await submissionContext.addInitScript((token) =>
      sessionStorage.setItem("stage1-access-token", token),
      syntheticAccessCode,
    );
    const submissionPage = await submissionContext.newPage();
    await submissionPage.clock.install();
    await installApiFixture(submissionPage, "legacy-session");
    let kbReferenceAvailable: "missing" | "error" | "available" = "missing";
    const referenceMapId = "00000000-0000-4000-8000-000000000098";
    await submissionPage.route(`**/api/sessions/${deadlineSessionId}/integration-kb-reference`, (route) =>
      kbReferenceAvailable === "available" ? json(route, {
        mapId: referenceMapId,
        mapType: "KB",
        concepts: [{
          id: productionDuplicateConceptIds.kb, mapId: referenceMapId, label: "提出済みKBの合成概念",
          positionX: 100, positionY: 100, mergedIntoConceptId: null,
        }],
        links: [],
      }) : json(route, { error: "integration_kb_reference_unavailable" }, kbReferenceAvailable === "missing" ? 404 : 500),
    );
    await submissionPage.route(`**/api/sessions/${deadlineSessionId}/integration-prior-reference`, (route) =>
      json(route, {
        mapId: "test-only-submitted-prior",
        mapType: "PRIOR",
        concepts: [{
          id: "test-only-prior-concept", mapId: "test-only-submitted-prior", label: "提出済みSBの合成概念",
          positionX: 100, positionY: 100, mergedIntoConceptId: null,
        }],
        links: [],
      }),
    );
    await submissionPage.route(deadlineEventRoute, acknowledgeDeadlineEvent);
    const submissionFixture = await installProductionIntegrationMapFixture(
      submissionPage,
      deadlineSessionId,
      "INTEGRATION",
      false,
      deadlineStageId,
    );
    let allowAutoSubmission = false;
    let deadlineExpired = false;
    const submissionStartedAt = new Date(Date.now() - 1000).toISOString();
    const submissionDurationSeconds = 90;
    const submittedServerTime = Date.parse(submissionStartedAt) + submissionDurationSeconds * 1000;
    const submissionFlow = await installIntegrationDeadlineFlowFixture(
      submissionPage,
      deadlineSessionId,
      deadlineStageId,
      submissionStartedAt,
      submissionDurationSeconds,
      () => allowAutoSubmission,
      (submittedAt) => submissionFixture.markSubmitted(submittedAt),
      () => deadlineExpired ? new Date(submittedServerTime) : new Date(),
    );
    const mapAccessPath = `/api/maps/${productionIntegrationMapId}/access`;
    let denyMapRead = false;
    let releaseAccessDenial!: () => void;
    const accessDenialGate = new Promise<void>((resolve) => { releaseAccessDenial = resolve; });
    submissionPage.once("close", releaseAccessDenial);
    await submissionPage.route(`**${mapAccessPath}`, async (route) => {
      if (!deadlineExpired) return route.fulfill({ status: 204 });
      if (width === 1440) await accessDenialGate;
      await json(route, { error: "not_found" }, 404);
    });
    await submissionPage.route(`**/api/maps/${productionIntegrationMapId}`, (route) =>
      denyMapRead ? json(route, { error: "not_found" }, 404) : route.fallback(),
    );
    let flowAccessLost = false;
    await submissionPage.route(`**/api/sessions/${deadlineSessionId}/flow`, (route) =>
      flowAccessLost ? json(route, { error: "experiment_client_stale" }, 409) : route.fallback(),
    );
    const observeMapAccessDenial = async () => {
      const denied = submissionPage.waitForResponse((response) =>
        new URL(response.url()).pathname === mapAccessPath && response.status() === 404,
      );
      releaseAccessDenial();
      await submissionPage.evaluate(() => window.dispatchEvent(new Event("focus")));
      await (await denied).finished();
      await submissionPage.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    };
    await submissionPage.goto(deadlineMapUrl);
    await submissionPage.locator("main.is-integration .concept-canvas-section:not(.integration-reference-maps .concept-canvas-section) > .concept-canvas-viewport").waitFor();
    const submissionLabel = submissionPage.locator(
      ".integration-deadline-status",
    );
    await submissionLabel.waitFor();
    await submissionPage.getByText("参照できる提出済みKit-Buildマップがありません。").waitFor();
    const submissionSbReference = submissionPage.getByRole("region", { name: "本人が提出したScratch-Buildマップ" });
    await submissionSbReference.getByText("提出済みSBの合成概念").waitFor();
    await submissionPage.getByRole("button", { name: "キット一覧", exact: true }).click();
    await submissionPage.locator(".kit-palette").waitFor();
    kbReferenceAvailable = "error";
    await submissionPage.getByRole("button", { name: "参照マップ", exact: true }).click();
    await submissionPage.getByRole("alert").getByText("Kit-Buildマップを取得できませんでした。接続を確認してください。").waitFor();
    await submissionPage.getByRole("button", { name: "キット一覧", exact: true }).click();
    await submissionPage.locator(".kit-palette").waitFor();
    kbReferenceAvailable = "available";
    await submissionPage.getByRole("button", { name: "参照マップ", exact: true }).click();
    const submittedReference = submissionPage.getByRole("region", { name: "本人が提出したKit-Buildマップ" });
    await submittedReference.getByText("提出済みKBの合成概念").waitFor();
    for (const reference of [submissionSbReference, submittedReference]) {
      const frame = reference.locator(".concept-canvas-viewport");
      assert.ok(await frame.evaluate((element) =>
        Math.abs(element.getBoundingClientRect().height -
          parseFloat(getComputedStyle(element).getPropertyValue("--integration-reference-height"))) <= 1,
      ), "reference fit preserves the selected materials height");
    }
    assert.equal(await submissionPage.locator(".kit-palette").count(), 0);
    await submissionPage.getByRole("button", { name: "キット一覧", exact: true }).click();
    await submissionPage.locator(".kit-palette").waitFor();
    await submissionPage.locator(".map-editor-history-actions").waitFor();
    const deadlineSection = submissionPage.locator(".has-integration-sources");
    const deadlineFrame = deadlineSection.locator(":scope > .concept-canvas-viewport");
    if (width === 1440) {
      const handle = deadlineSection.getByRole("separator", { name: "統合マップの資料幅を調整" });
      await handle.press("End");
      await handle.scrollIntoViewIfNeeded();
      const bounds = (await handle.boundingBox())!;
      const x = bounds.x + bounds.width / 2;
      const y = Math.max(8, Math.min(height - 8, bounds.y + bounds.height / 2));
      await submissionPage.mouse.move(x, y);
      await submissionPage.mouse.down();
      await submissionPage.mouse.move(x - 32, y, { steps: 4 });
      await submissionPage.mouse.up();
      await expect.poll(async () => Number(await handle.getAttribute("aria-valuenow"))).toBeLessThan(57);
      await submissionPage.getByRole("group", { name: "マップの表示倍率", exact: true }).getByRole("button", { name: "マップを縮小", exact: true }).click();
      await deadlineFrame.evaluate((frame) => {
        window.scrollTo(0, 180);
        frame.scrollTo(80, 48);
      });
    }
    await waitForDeadlineLayoutToSettle(submissionPage, "before-deadline");
    await assertIntegrationTimerHidden(submissionPage);
    assert.equal(await submissionLabel.innerText(), "編集中");
    assert.equal(await submissionPage.getByRole("button", { name: "＋ 概念", exact: true }).isEnabled(), true);
    const beforeDeadlineLayout = await readDeadlineLayout(submissionPage);
    const readDeadlineView = async (phase: string) => {
      const m = await readIntegrationCanvas(deadlineSection);
      const view = await deadlineSection.evaluate((section) => ({
        materialsWidth: (section as HTMLElement).style.getPropertyValue("--integration-materials-width"),
        guidance: section.querySelector(":scope > .canvas-connection-area")!.getBoundingClientRect().top,
        controls: section.closest(".map-editor-page")!.querySelector(".learner-map-zoom-host > .concept-canvas-view-controls, .map-editor-canvas-column > .concept-canvas-section > .concept-canvas-view-controls")!.getBoundingClientRect().top,
        page: [scrollX, scrollY],
      }));
      const gap = m.frame.bottom - m.materials.bottom;
      console.log(JSON.stringify({ check: "deadline-view", width, phase, gap, ...view,
        top: m.frame.top, bottom: m.frame.bottom, height: m.frame.height, surface: m.logical, zoom: m.zoom, scroll: m.scroll }));
      assert.ok(Math.abs(gap) <= 1, phase);
      return { ...view, height: m.frame.height, surface: m.logical, zoom: m.zoom, scroll: m.scroll };
    };
    const editingView = await readDeadlineView("editing");
    if (width === 1440) {
      assert.equal(editingView.zoom, 0.9);
      assert.ok(editingView.scroll.every((value) => value > 0));
    }
    await submissionPage.screenshot({ path: join(directory, `deadline-editing-${width}.png`) });
    deadlineExpired = true;
    await submissionPage.clock.fastForward(submissionDurationSeconds * 1000);
    await submissionPage.waitForFunction(
      () =>
        document
          .querySelector(".integration-deadline-status")
          ?.textContent?.includes("提出状態を確認中") === true,
      null,
      { timeout: 10000 },
    );
    assert.ok(submissionFlow.requestCount() >= 2);
    assert.deepEqual(await readDeadlineView("zero"), editingView);
    await expect(deadlineSection.getByRole("separator", { name: "統合マップの資料幅を調整" })).toHaveCount(0);
    if (width === 1366) await observeMapAccessDenial();
    assert.equal(await submissionLabel.innerText(), "提出状態を確認中", "access denial does not confirm submission");
    await assertIntegrationTimerHidden(submissionPage);
    assert.equal(await submissionPage.getByRole("button", { name: "参照マップ", exact: true }).isDisabled(), true);
    assert.equal(await submissionPage.getByRole("button", { name: "＋ 概念", exact: true }).isDisabled(), true);
    assert.equal(
      submissionFixture.snapshot().status,
      "DRAFT",
      "the UI does not show submission before the server confirms it",
    );
    assert.equal(
      await submissionPage.locator(".map-editor-save-status").innerText(),
      "保存済み",
    );
    await waitForDeadlineLayoutToSettle(submissionPage, "deadline-checking");
    await assertDeadlineAreasStable(
      submissionPage,
      beforeDeadlineLayout,
      "zero countdown does not move the canvas",
    );

    assert.deepEqual(await readDeadlineView("checking"), editingView);
    await submissionPage.screenshot({ path: join(directory, `deadline-checking-${width}.png`) });
    allowAutoSubmission = true;
    // Advance the installed clock past the next Flow poll's throttle window.
    await submissionPage.clock.fastForward(2000);
    await submissionPage.waitForFunction(
      () =>
        document.querySelector(".integration-deadline-status")?.textContent ===
        "提出済み",
      null,
      { timeout: 5000 },
    );
    assert.equal(
      submissionFixture.snapshot().status,
      "SUBMITTED",
      "the synthetic server state is submitted before the UI label changes",
    );
    assert.ok(submissionFixture.snapshot().submittedAt);
    assert.equal(
      await submissionPage.locator(".map-editor-save-status").innerText(),
      "提出済み",
    );
    assert.deepEqual(await readDeadlineView("confirmed"), editingView);
    assert.ok(await submissionPage.getByRole("button", { name: "＋ 概念", exact: true }).isDisabled());
    assert.equal(await deadlineFrame.locator(".concept-canvas.is-read-only").count(), 1);
    await waitForDeadlineLayoutToSettle(submissionPage, "server-confirmed-submitted");
    await assertDeadlineAreasStable(
      submissionPage,
      beforeDeadlineLayout,
      "changing to server-confirmed submitted status does not move the canvas",
    );
    assert.deepEqual(await readDeadlineView("settled"), editingView);
    await submissionPage.screenshot({ path: join(directory, `deadline-submitted-${width}.png`) });
    assert.ok(submissionFlow.requestCount() >= 3);
    if (width === 1440) {
      await observeMapAccessDenial();
      assert.equal(await submissionLabel.innerText(), "提出済み", "a late access denial does not discard Flow confirmation");
      await assertDeadlineAreasStable(submissionPage, beforeDeadlineLayout, "late access denial");
      assert.deepEqual(await readDeadlineView("late-access"), editingView);
    }
    await assertNoHorizontalOverflow(
      submissionPage,
      "integration map after deadline submission",
      width,
    );
    console.log(`Integration deadline access 404: ${width === 1366 ? "before" : "after"} Flow confirmation PASS (${width}px)`);
    if (width === 1440) {
      flowAccessLost = true;
      await submissionPage.evaluate(() => window.dispatchEvent(new Event("focus")));
    } else {
      denyMapRead = true;
      const deniedReload = submissionPage.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/maps/${productionIntegrationMapId}` && response.status() === 404,
      );
      await submissionPage.reload();
      await deniedReload;
    }
    await submissionPage.waitForURL(`**/sessions/${deadlineSessionId}`);
    assert.equal(await submissionPage.locator(".concept-canvas-viewport").count(), 0);
    await submissionContext.close();

    if (width === 1366) {
      const readOnlyContext = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: 1,
      });
      await readOnlyContext.addInitScript((token) =>
        sessionStorage.setItem("stage1-access-token", token),
        syntheticAccessCode,
      );
      const readOnlyPage = await readOnlyContext.newPage();
      await installApiFixture(readOnlyPage, "legacy-session");
      const readOnlyFixture = await installProductionIntegrationMapFixture(
        readOnlyPage,
        "00000000-0000-4000-8000-000000000003",
        "INTEGRATION",
        true,
      );
      await readOnlyPage.goto(`${vite.resolvedUrls!.local[0]}maps/${productionIntegrationMapId}`);
      await readOnlyPage.locator(".concept-canvas-viewport").waitFor();
      await exerciseCanvasZoomControls(readOnlyPage);
      assert.equal(
        readOnlyFixture.positionRequests.length,
        0,
        "submitted learner Map zoom is display-only",
      );
      await readOnlyContext.close();
    }
  }

  for (const width of [1366, 1440]) {
    const height = width === 1366 ? 768 : 900;
    const errorContext = await browser.newContext({ viewport: { width, height } });
    const errorPage = await errorContext.newPage();
    await installApiFixture(errorPage, "login-error");
    await errorPage.goto(vite.resolvedUrls!.local[0]!);
    await errorPage.getByLabel("アクセスコード", { exact: true }).fill(syntheticAccessCode);
    await errorPage.getByRole("button", { name: "続行" }).click();
    await errorPage.getByRole("alert").getByText(/コードを確認できませんでした/).waitFor();
    assert.equal(await errorPage.getByRole("heading", { name: "アクセスコードを入力" }).count(), 1);
    await assertNoHorizontalOverflow(errorPage, "login-error", width);
    await errorContext.close();

    let releaseAccessRequest = () => {};
    const pending = new Promise<void>((resolve) => {
      releaseAccessRequest = resolve;
    });
    const pendingContext = await browser.newContext({ viewport: { width, height } });
    const pendingPage = await pendingContext.newPage();
    await installApiFixture(pendingPage, "login-pending", async () => {
      await pending;
    });
    await pendingPage.goto(vite.resolvedUrls!.local[0]!);
    await pendingPage.getByLabel("アクセスコード", { exact: true }).fill(syntheticAccessCode);
    const pendingRequest = pendingPage.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/me",
    );
    await pendingPage.getByRole("button", { name: "続行" }).click();
    await pendingRequest;
    assert.equal(await pendingPage.getByRole("button", { name: "確認中…" }).isDisabled(), true);
    await pendingPage.getByRole("status").getByText("コードを確認しています…").waitFor();
    await assertNoHorizontalOverflow(pendingPage, "login-pending", width);
    releaseAccessRequest();
    await pendingPage.getByRole("heading", { name: "研究者トップ" }).waitFor();
    await pendingContext.close();
  }

  // Narrow-screen smoke test uses isolated API fixtures and never touches a DB.
  // The desktop gesture suite above still covers the full three-mode exercise.
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
  });
  const mobilePage = await mobileContext.newPage();
  const mobileApiRequests: Array<{ path: string; method: string }> = [];
  mobilePage.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/"))
      mobileApiRequests.push({ path, method: request.method() });
  });
  await installApiFixture(mobilePage, "p02");
  await mobilePage.goto(vite.resolvedUrls!.local[0]!);
  await mobilePage.getByLabel("アクセスコード", { exact: true }).fill(syntheticAccessCode);
  await mobilePage.getByRole("button", { name: "続行", exact: true }).click();
  await mobilePage.getByRole("heading", { name: "活動の案内" }).waitFor();
  await assertNoHorizontalOverflow(mobilePage, "P02 mobile entry", 390);
  assert.equal(
    await mobilePage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(),
    true,
  );
  const beforeMobilePractice = mobileApiRequests.length;
  await mobilePage.getByRole("button", { name: /練習を開く/ }).click();
  await openPracticeProgress(mobilePage);
  const mobileSbPanel = mobilePage.locator(".tutorial-practice-panel:not([hidden])");
  await assertPracticeWireframe(mobileSbPanel, "Scratch-Build");
  await openPracticeProgress(mobilePage);
  await mobilePage.getByRole("button", { name: "Scratch-Buildの練習", exact: true }).click();
  await expect(mobileSbPanel.getByRole("heading", { name: "Scratch-Buildの練習", exact: true })).toBeFocused();
  await assertNoHorizontalOverflow(mobilePage, "mobile practice", 390);
  await mobileSbPanel.locator(".concept-seed-tag").waitFor();
  await mobilePage.screenshot({ path: join(directory, "sb-seed-390.png"), fullPage: true });
  await assertSbGuidanceFits(mobileSbPanel.locator(".tutorial-task-progress li").filter({ hasText: sbReconnectGuidance }));
  for (const label of ["Scratch-Buildの練習", "Kit-Buildの練習", "統合マップの練習"]) {
    assert.equal(
      await mobilePage.getByRole("button", { name: label, exact: true }).isVisible(),
      true,
      `${label} is visible at 390px`,
    );
  }
  assert.equal(
    await mobilePage.getByRole("button", { name: "Kit-Buildの練習", exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    await mobilePage.getByRole("button", { name: "練習を終了", exact: true }).isDisabled(),
    true,
  );
  await closePracticeProgress(mobilePage);
  await mobilePage.getByRole("button", { name: "＋ 概念", exact: true }).click();
  await mobilePage.getByLabel("概念名").fill("390px合成概念");
  await mobilePage.getByRole("button", { name: "概念を追加" }).click();
  assert.equal(await mobilePage.locator(".tutorial-practice-panel:not([hidden]) .concept-node").count(), 2);
  await assertNoHorizontalOverflow(mobilePage, "mobile practice after concept creation", 390);
  await mobileSbPanel.getByRole("button", { name: "＋ 概念", exact: true }).click();
  await mobileSbPanel.getByLabel("概念名").fill("390pxの接続先");
  await mobileSbPanel.getByRole("button", { name: "概念を追加" }).click();
  const mobileNodes = mobileSbPanel.locator('.concept-node:not([data-concept-id="practice-sb-seed-photosynthesis"])');
  await mobileSbPanel.getByRole("button", { name: "全体表示", exact: true }).click();
  await mobileSbPanel.getByRole("button", { name: "＋ リンク", exact: true }).click();
  await mobileSbPanel.getByLabel("リンク名").fill("390px合成リンク");
  await mobileSbPanel.getByRole("button", { name: "接続を開始" }).click();
  const mobileTasks = mobileSbPanel.locator("[data-opens=tasks]");
  if (await mobileTasks.getAttribute("aria-expanded") === "true") await mobileTasks.click();
  await expect(mobileTasks).toHaveAttribute("aria-expanded", "false");
  const mobileSbEnd = mobileSbPanel.locator(".link-connector.is-temporary .link-connector-handle.is-source");
  await dragSbLinkEnd(mobileSbPanel, mobileSbEnd, mobileNodes.first(), true);
  assert.ok(await mobileSbEnd.evaluate((element) => element.classList.contains("is-connected")));
  await dragSbLinkEnd(mobileSbPanel, mobileSbPanel.locator(".is-temporary .is-target"), mobileNodes.nth(1), true);
  const mobileSbLink = mobileSbPanel.locator(".link-connector:not(.is-temporary)");
  const mobileSbLabel = mobileSbLink.getByRole("button", { name: /^リンク 390px合成リンクの中央/ });
  await mobileSbLabel.waitFor();
  const mobileLinkId = await mobileSbLink.getAttribute("data-connector-id");
  assert.ok(mobileLinkId);
  const mobileDrawer = mobileSbPanel.getByRole("complementary", { name: "マップ編集", exact: true });
  const closeMobileDrawer = mobileDrawer.getByRole("button", { name: "編集を閉じる", exact: true });
  await mobileNodes.first().press("Enter");
  await mobileDrawer.getByRole("heading", { name: "概念を編集", exact: true }).waitFor();
  const mobileConceptLayout = await readPracticeDrawerLayout(mobileDrawer);
  await closeMobileDrawer.press("Enter");
  await mobileDrawer.waitFor({ state: "detached" });
  await mobileSbLabel.press("Enter");
  await mobileDrawer.getByRole("heading", { name: "リンクを編集", exact: true }).waitFor();
  const mobileLinkLayout = await readPracticeDrawerLayout(mobileDrawer);
  assert.deepEqual({ ...mobileLinkLayout, top: mobileConceptLayout.top }, mobileConceptLayout);
  const mobileCanvasFrame = await mobileSbPanel.locator(".concept-canvas-viewport").boundingBox();
  const mobileLinkDrawerFrame = await mobileDrawer.boundingBox();
  assert.ok(mobileCanvasFrame && mobileLinkDrawerFrame &&
    mobileCanvasFrame.width === 390 && mobileCanvasFrame.height === 844 &&
    mobileLinkDrawerFrame.y > mobileCanvasFrame.y &&
    mobileLinkDrawerFrame.y + mobileLinkDrawerFrame.height <= mobileCanvasFrame.y + mobileCanvasFrame.height &&
    mobileLinkDrawerFrame.x >= 0 && mobileLinkDrawerFrame.x + mobileLinkDrawerFrame.width <= 390,
    "SB link drawer sits within the full-screen canvas at 390px");
  const closeMobileLinkDrawer = mobileDrawer.getByRole("button", { name: "編集欄を閉じる", exact: true });
  await assertNoHorizontalOverflow(mobilePage, "390px SB link editor", 390);
  await closeMobileLinkDrawer.press("Enter");
  await mobileDrawer.waitFor({ state: "detached" });
  await mobileSbLabel.press("Space");
  await closeMobileLinkDrawer.waitFor();
  for (let tab = 0; tab < 12 && !await closeMobileLinkDrawer.evaluate((element) => element === document.activeElement); tab++) {
    await mobilePage.keyboard.press("Tab");
  }
  assert.ok(await closeMobileLinkDrawer.evaluate((element) => element === document.activeElement));
  await mobilePage.keyboard.press("Tab");
  assert.ok(await mobileDrawer.getByLabel("リンク名").evaluate((element) => element === document.activeElement));
  await mobilePage.keyboard.press("Tab");
  const mobileDisconnect = mobileDrawer.getByRole("button", { name: "接続を解除", exact: true });
  assert.ok(await mobileDisconnect.evaluate((element) =>
    element.matches(":focus-visible") && getComputedStyle(element).outlineStyle !== "none"));
  await mobilePage.keyboard.press("Enter");
  await mobileDrawer.waitFor({ state: "detached" });
  const mobileReconnect = mobileSbPanel.locator(`.is-reconnecting[data-connector-id="${mobileLinkId}"]`);
  await mobileReconnect.waitFor();
  assert.equal(await mobileReconnect.locator(".link-connector-handle.is-connected").count(), 0);
  const mobilePracticeRequests = mobileApiRequests.slice(beforeMobilePractice);
  assert.deepEqual(
    mobilePracticeRequests.filter((request) => request.method !== "GET"),
    [],
    "mobile practice must not issue API mutations",
  );
  await openPracticeProgress(mobilePage);
  await mobilePage.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
  await mobilePage.getByRole("heading", { name: "活動の案内" }).waitFor();
  assert.equal(
    await mobilePage.getByRole("button", { name: "セッションを開始", exact: true }).isDisabled(),
    true,
  );
  await assertNoHorizontalOverflow(mobilePage, "P02 mobile return", 390);
  await mobileContext.close();

  console.log(
    `Rehearsal UI: PASS (signed-out code entry without practice card; P02 inline practice/return with unchanged client claims and no learning writes; precompleted start gate survives F5; 390px P02/practice smoke; normal start and historical session compatibility preserved; unpublished/waiting/ended; researcher states; synthetic browser fixtures at 1366x768 and 1440x900; screenshots: ${directory}; real API/DB persistence is verified separately)`,
  );
} finally {
  await browser?.close();
  await vite.close();
  await rm(viteCacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
