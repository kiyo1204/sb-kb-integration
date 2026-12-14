// Synthetic UI fixtures only: this check does not connect to an API server or database.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, type Page, type Route } from "playwright";
import { createServer } from "vite";

const ids = {
  version: "91000000-0000-4000-8000-000000000001",
  run: "91000000-0000-4000-8000-000000000002",
  session: "91000000-0000-4000-8000-000000000003",
  priorMap: "91000000-0000-4000-8000-000000000004",
  integrationMap: "91000000-0000-4000-8000-000000000005",
  kbMap: "91000000-0000-4000-8000-000000000012",
  conceptA: "91000000-0000-4000-8000-000000000006",
  conceptB: "91000000-0000-4000-8000-000000000007",
  link: "91000000-0000-4000-8000-000000000008",
  operation: "91000000-0000-4000-8000-000000000009",
};
const recordedAt = "2026-11-14T03:00:00.000Z";
const snapshot = (mapId: string, mapType: "PRIOR" | "INTEGRATION") => ({
  snapshotVersion: 1,
  mapId,
  mapType,
  concepts: [
    {
      id: ids.conceptA,
      mapId,
      label: "合成概念 A",
      positionX: 180,
      positionY: 160,
      mergedIntoConceptId: null,
      provenance: [],
    },
    {
      id: ids.conceptB,
      mapId,
      label: "合成概念 B",
      positionX: 520,
      positionY: 160,
      mergedIntoConceptId: null,
      provenance: [],
    },
  ],
  links: [
    {
      id: ids.link,
      mapId,
      label: "合成関係",
      sourceConceptId: ids.conceptA,
      targetConceptId: ids.conceptB,
      provenance: [],
    },
  ],
});
const prior = snapshot(ids.priorMap, "PRIOR");
const integration = snapshot(ids.integrationMap, "INTEGRATION");
const material = {
  body: {
    title:
      "【人工教材】光合成と炭素循環の仕組みを Scratch-Build・Kit-Build で整理し、根拠の異なる知識を統合するための比較学習教材（研究者テスト用）",
    videoRef: undefined,
    sbInstructions: "合成SB案内",
    kbInstructions: "合成KB案内",
    integrationInstructions: "合成統合案内",
    integrationSeconds: 600,
    seedConceptItemIds: [],
  },
  concepts: Array.from({ length: 24 }, (_, index) => ({
    id: `92000000-0000-4000-8000-${String(index + 20).padStart(12, "0")}`,
    sourceId: `93000000-0000-4000-8000-${String(index + 20).padStart(12, "0")}`,
    label: `人工概念 ${index + 1} 生態系における大気中二酸化炭素と光エネルギーの循環`,
  })),
  links: Array.from({ length: 24 }, (_, index) => ({
    id: `94000000-0000-4000-8000-${String(index + 20).padStart(12, "0")}`,
    sourceId: `95000000-0000-4000-8000-${String(index + 20).padStart(12, "0")}`,
    label: `人工の関係語 ${index + 1} 相互に影響を受けながら物質が循環する`,
  })),
};
const testSeconds = 180;
// Saved maps and replay history intentionally use the same long labels as the
// kit so the responsive check covers persisted previews, not only the picker.
const longPrior = {
  ...prior,
  concepts: prior.concepts.map((concept, index) => ({
    ...concept,
    label: material.concepts[index]?.label ?? concept.label,
  })),
  links: prior.links.map((link, index) => ({
    ...link,
    label: material.links[index]?.label ?? link.label,
  })),
};
const longIntegration = {
  ...integration,
  concepts: integration.concepts.map((concept, index) => ({
    ...concept,
    label: material.concepts[index]?.label ?? concept.label,
  })),
  links: integration.links.map((link, index) => ({
    ...link,
    label: material.links[index]?.label ?? link.label,
  })),
};
const sbMap = {
  id: ids.priorMap,
  map_kind: "SB",
  state: longPrior,
  submitted_at: null,
};
const emptyR05 = () => ({
  material: { ...material, body: { ...material.body, integrationSeconds: null } },
  independentStartEnabled: true,
  run: null,
  acceptance: null,
  data: null,
  audit: [],
});
const workingR05 = () => ({
  material,
  run: {
    id: ids.run,
    phase: "SB",
    revision: 2,
    integrationSeconds: testSeconds,
    integrationStartedAt: null,
    lastCheck: null,
  },
  acceptance: null,
  data: {
    maps: [sbMap],
    history: [
      {
        id: ids.operation,
        test_map_id: ids.priorMap,
        recorded_at: recordedAt,
        operation: {
          operationType: "MOVE_CONCEPT",
          before: longPrior,
          after: longPrior,
        },
      },
    ],
  },
  audit: [
    {
      action: "MOVE_CONCEPT",
      http_status: 200,
      outcome: "SUCCESS",
      reason_code: "accepted",
      recorded_at: recordedAt,
    },
  ],
});
const activeKbR05 = () => {
  const kbMapId = ids.kbMap;
  const kbState = {
    ...longPrior,
    mapId: kbMapId,
    mapType: "KB",
    concepts: longPrior.concepts.map((concept) => ({ ...concept, mapId: kbMapId })),
    links: longPrior.links.map((link) => ({ ...link, mapId: kbMapId })),
  };
  return {
    ...workingR05(),
    run: {
      id: ids.run,
      phase: "KB",
      revision: 3,
      integrationSeconds: testSeconds,
      integrationStartedAt: null,
      lastCheck: null,
    },
    data: {
      maps: [
        { ...sbMap, submitted_at: recordedAt },
        { id: kbMapId, map_kind: "KB", state: kbState, submitted_at: null },
      ],
      history: [],
    },
  };
};
const activeIntegrationR05 = () => {
  const value = activeKbR05();
  return {
    ...value,
    run: {
      ...value.run,
      phase: "INTEGRATION",
      revision: 4,
      integrationStartedAt: new Date().toISOString(),
    },
    data: {
      maps: [
        ...value.data.maps.map((map) => ({ ...map, submitted_at: recordedAt })),
        { id: ids.integrationMap, map_kind: "INTEGRATION", state: longIntegration, submitted_at: null },
      ],
      history: workingR05().data.history,
    },
  };
};
const completedR05 = () => {
  const value = activeIntegrationR05();
  return {
    ...value,
    run: { ...value.run, phase: "COMPLETE", revision: 5 },
    acceptance: { submission_kind: "MANUAL", accepted_at: recordedAt },
    data: value.data
      ? {
          ...value.data,
          maps: value.data.maps.map((map) => ({ ...map, submitted_at: recordedAt })),
        }
      : null,
  };
};
const submittedR05 = () => {
  const value = workingR05();
  return {
    ...value,
    run: { ...value.run, phase: "KB", revision: 3 },
    data: value.data
      ? {
          ...value.data,
          maps: value.data.maps.map((map) => ({
            ...map,
            submitted_at: recordedAt,
          })),
        }
      : null,
  };
};
const availableState = {
  status: "AVAILABLE",
  reason: null,
  state: longIntegration,
  capturedAt: recordedAt,
  submittedAt: null,
  eventId: null,
};
const unavailableState = {
  status: "UNAVAILABLE",
  reason: "NOT_SUBMITTED",
  state: null,
  capturedAt: null,
  submittedAt: null,
  eventId: null,
};
const analysis = {
  experiment: {
    runId: ids.run,
    materialVersionId: ids.version,
    materialTitle: "合成教材 R05",
    materialVersion: 2,
    integrationSeconds: 600,
    integrationDeadlineMode: "timed",
  },
  integrationStates: {
    mapId: ids.integrationMap,
    start: availableState,
    submission: unavailableState,
  },
  session: {
    id: ids.session,
    participantCode: "SYNTHETIC-P01",
    protocolKey: "SBKB_INTEGRATION_V1",
    status: "IN_PROGRESS",
  },
  stages: [
    {
      id: "91000000-0000-4000-8000-000000000010",
      stageType: "LESSON",
      orderIndex: 1,
      status: "COMPLETED",
      startedAt: recordedAt,
      completedAt: recordedAt,
    },
    {
      id: "91000000-0000-4000-8000-000000000011",
      stageType: "PRIOR_MAP",
      orderIndex: 2,
      status: "IN_PROGRESS",
      startedAt: recordedAt,
      completedAt: null,
    },
  ],
  maps: [
    {
      id: ids.priorMap,
      type: "PRIOR",
      status: "SUBMITTED",
      researchRole: "PRIOR",
      concepts: longPrior.concepts,
      links: longPrior.links,
      historyReplayStatus: "AVAILABLE",
      basedOnMapId: null,
      kitDefinitionId: null,
      conceptProvenance: [{ conceptId: ids.conceptA, relationType: "SEED" }],
      linkProvenance: [],
    },
    {
      id: ids.integrationMap,
      type: "INTEGRATION",
      status: "DRAFT",
      researchRole: "INTEGRATION",
      concepts: [
        ...longIntegration.concepts,
        // Synthetic Merge ancestry remains in research JSON but is not an active node.
        {
          id: "91000000-0000-4000-8000-000000000022",
          mapId: ids.integrationMap,
          label: "統合済みの元概念（非表示）",
          positionX: 320,
          positionY: 300,
          mergedIntoConceptId: ids.conceptB,
          provenance: [],
        },
      ],
      links: longIntegration.links,
      historyReplayStatus: "UNAVAILABLE",
      basedOnMapId: ids.priorMap,
      kitDefinitionId: null,
      conceptProvenance: [],
      linkProvenance: [],
    },
  ],
  operations: [
    {
      id: ids.operation,
      mapId: ids.priorMap,
      mapType: "PRIOR",
      researchRole: "PRIOR",
      operationType: "MOVE_CONCEPT",
      targetId: ids.conceptA,
      targetType: "CONCEPT",
      sequenceNumber: "1",
      relatedOperationLogId: null,
      relatedLegacyOperationLogId: null,
      historySource: "EVENT",
      eventId: ids.operation,
      serverTimestamp: recordedAt,
      elapsedMs: 4200,
      before: longPrior,
      after: longPrior,
      outcome: "SUCCESS",
      reasonCode: "accepted",
      eventType: "MAP_OPERATION",
      relatedEventId: null,
      actorType: "PARTICIPANT",
      targetLabel: longPrior.concepts[0]?.label,
    },
  ],
  operationCounts: { MOVE_CONCEPT: 1 },
  features: {},
  propositionEvaluations: [],
  reflectionNotes: [],
  limitations: ["Counts indicate operations, not learning quality."],
};

function fulfillJson(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function setNewUiEnabled(page: Page, enabled: boolean) {
  await page.evaluate((value) => {
    document.documentElement.toggleAttribute("data-r05-analysis-ui", value);
  }, enabled);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
}

async function readLayout(page: Page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyHeight: document.body.scrollHeight,
    cardCount: document.querySelectorAll(".session-card").length,
    buttonCount: document.querySelectorAll("button").length,
    canvasCount: document.querySelectorAll(".concept-canvas").length,
  }));
}

async function readReturnAuthOverlap(page: Page) {
  return page.evaluate(() => {
    const back = document.querySelector(".r05-page .materials-header a")!.getBoundingClientRect();
    const auth = document.querySelector(".auth-toolbar button")!.getBoundingClientRect();
    return Math.max(0, Math.min(back.right, auth.right) - Math.max(back.left, auth.left)) *
      Math.max(0, Math.min(back.bottom, auth.bottom) - Math.max(back.top, auth.top));
  });
}

async function installSyntheticApi(
  page: Page,
  mode:
    | "r05-empty"
    | "r05-working"
    | "r05-submitted"
    | "r05-loading"
    | "r05-error"
    | "r05-active"
    | "analysis"
    | "analysis-manual"
    | "analysis-empty"
    | "analysis-loading"
    | "analysis-error",
) {
  let currentR05: Record<string, unknown> =
    mode === "r05-working"
      ? { ...workingR05(), material, independentStartEnabled: false }
      : mode === "r05-submitted"
        ? submittedR05()
        : emptyR05();
  let startAttempt: { key: string | undefined; body: { executionId: string; integrationSeconds: number } } | undefined;
  let startDisabled = mode === "r05-active";
  let unavailable = mode === "r05-error";
  await page.addInitScript(() =>
    sessionStorage.setItem("stage1-access-token", "SYNTHETIC_ONLY"),
  );
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/me") return fulfillJson(route, { role: "researcher" });
    if (path.endsWith("/delivery-status"))
      return fulfillJson(route, { clientReported: [], serverVerified: [] });
    if (path === `/api/research/materials/${ids.version}/r05`) {
      if (request.method() === "GET") {
        if (mode === "r05-loading") return new Promise<void>(() => {});
        if (unavailable) {
          return fulfillJson(route, { error: "synthetic_unavailable" }, 503);
        }
        if (startDisabled) {
          return fulfillJson(route, { ...currentR05, independentStartEnabled: false });
        }
        return fulfillJson(route, currentR05);
      }
      if (mode === "r05-active") {
        const headers = request.headers();
        const body = request.postDataJSON() as { executionId: string; integrationSeconds: number };
        assert.equal(headers["x-r05-duration-contract"], "1");
        assert.ok(headers["idempotency-key"]);
        assert.ok(body.executionId);
        assert.equal(body.integrationSeconds, testSeconds);
        if (startAttempt) {
          assert.deepEqual({ key: headers["idempotency-key"], body }, startAttempt);
          return fulfillJson(route, { accepted: true });
        }
        startAttempt = { key: headers["idempotency-key"], body };
      }
      currentR05 = {
        ...emptyR05(),
        run: {
          id: ids.run,
          phase: "LESSON",
          revision: 1,
          integrationSeconds: testSeconds,
          integrationStartedAt: null,
          lastCheck: null,
        },
      };
      if (mode === "r05-active") return route.abort("failed");
      return fulfillJson(route, { accepted: true }, 201);
    }
    if (path.endsWith(`/r05/${ids.run}/operations`)) {
      const command = request.postDataJSON() as { action?: string };
      if (command.action === "LESSON_COMPLETE") currentR05 = workingR05();
      if (mode === "r05-active" && command.action === "SUBMIT") {
        const phase = (currentR05 as { run?: { phase?: string } }).run?.phase;
        currentR05 = phase === "SB" ? activeKbR05()
          : phase === "KB" ? activeIntegrationR05()
          : completedR05();
      }
      return fulfillJson(route, {
        outcome: {
          matched: true,
          concepts: { matched: 2, total: 2 },
          relations: { matched: 1, total: 1 },
        },
      });
    }
    if (path === `/api/research/stage1/sessions/${ids.session}/analysis`) {
      if (mode === "analysis-loading") return new Promise<void>(() => {});
      if (mode === "analysis-error")
        return fulfillJson(route, { error: "synthetic_unavailable" }, 503);
      const value =
        mode === "analysis-empty"
          ? {
              ...analysis,
              stages: [],
              maps: [],
              operations: [],
              operationCounts: {},
              integrationStates: {
                mapId: null,
                start: {
                  ...unavailableState,
                  reason: "INITIAL_SNAPSHOT_MISSING_OR_INVALID",
                },
                submission: unavailableState,
              },
            }
          : analysis;
      if (mode === "analysis-manual") {
        return fulfillJson(route, {
          ...value,
          experiment: { ...value.experiment, integrationSeconds: null, integrationDeadlineMode: "manual_only" },
        });
      }
      return fulfillJson(route, value);
    }
    if (path.startsWith(`/api/research/stage1/sessions/${ids.session}/maps/`))
      return fulfillJson(route, {
        status: "UNAVAILABLE",
        reason: "INITIAL_SNAPSHOT_MISSING_OR_INVALID",
        mapId: ids.priorMap,
        mapType: "PRIOR",
        sequenceNumber: 0,
        operation: null,
        beforeState: null,
        afterState: null,
      });
    if (path.endsWith("/export") || path.endsWith(".csv"))
      return route.fulfill({
        status: 200,
        contentType: "text/plain",
        body: "synthetic-only",
      });
    return fulfillJson(route, { error: "not_found" }, 404);
  });
  return {
    enableStart: () => { startDisabled = false; },
    restoreService: () => { unavailable = false; },
  };
}

const outputDirectory =
  process.env.R05_ANALYSIS_SCREENSHOT_DIR ??
  join(tmpdir(), "sbkb-r05-analysis-ui-20261114");
await mkdir(outputDirectory, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const diagnosticFile = process.env.R05_UI_DIAGNOSTICS_FILE;
const diagnostic: Array<Record<string, unknown>> = [];
const diagnosticStarted = performance.now();
let diagnosticDropped = 0,
  primaryFailed = false,
  closing = false;
let cleanupError: unknown;
function observe(kind: string, detail: Record<string, unknown> = {}) {
  if (!diagnosticFile) return;
  if (diagnostic.length >= 120) {
    diagnostic.shift();
    diagnosticDropped++;
  }
  diagnostic.push({
    kind,
    elapsedMs: Math.round(performance.now() - diagnosticStarted),
    ...detail,
  });
}
function networkError(error: unknown) {
  return String(error).match(/(?:net::)?ERR_[A-Z_]+/)?.[0] ?? "not_classified";
}
try {
  await vite.listen();
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL ?? "msedge",
    headless: true,
  });
  observe("browser-started", {
    node: process.version,
    browser: browser.version(),
  });
  browser.on("disconnected", () =>
    observe("browser-disconnected", { closing }),
  );
  const metrics: Array<Record<string, unknown>> = [];
  const scenarios: Array<{
    name: string;
    path: string;
    mode: Parameters<typeof installSyntheticApi>[1];
    expectedText: string;
  }> = [
    {
      name: "r05-empty",
      path: `/research/materials/${ids.version}/test`,
      mode: "r05-empty",
      expectedText: "テスト未実施",
    },
    {
      name: "r05-loading",
      path: `/research/materials/${ids.version}/test`,
      mode: "r05-loading",
      expectedText: "読み込み中…",
    },
    {
      name: "r05-error",
      path: `/research/materials/${ids.version}/test`,
      mode: "r05-error",
      expectedText: "テスト状態を読み込めません",
    },
    {
      name: "r05-active",
      path: `/research/materials/${ids.version}/test`,
      mode: "r05-active",
      expectedText: "テスト未実施",
    },
    {
      name: "r05-unsubmitted",
      path: `/research/materials/${ids.version}/test`,
      mode: "r05-working",
      expectedText: "Scratch-Build作成",
    },
    {
      name: "r05-submitted",
      path: `/research/materials/${ids.version}/test`,
      mode: "r05-submitted",
      expectedText: "Kit-Build再構成",
    },
    {
      name: "analysis-mixed",
      path: `/research/stage1/${ids.session}/analysis`,
      mode: "analysis",
      expectedText: "状態記録なし／算出不可：未提出",
    },
    {
      name: "analysis-manual-only-null",
      path: `/research/stage1/${ids.session}/analysis`,
      mode: "analysis-manual",
      expectedText: "統合マップ：手動提出",
    },
    {
      name: "analysis-empty-missing",
      path: `/research/stage1/${ids.session}/analysis`,
      mode: "analysis-empty",
      expectedText: "INITIAL_SNAPSHOT_MISSING_OR_INVALID",
    },
    {
      name: "analysis-loading",
      path: `/research/stage1/${ids.session}/analysis`,
      mode: "analysis-loading",
      expectedText: "分析データを読み込んでいます",
    },
    {
      name: "analysis-error",
      path: `/research/stage1/${ids.session}/analysis`,
      mode: "analysis-error",
      expectedText: "分析データを取得できませんでした",
    },
  ];
  for (const viewport of [
    { width: 1920, height: 1080 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
    { width: 1024, height: 768 },
    { width: 768, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 760 },
  ]) {
    for (const scenario of scenarios) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      const location = { scenario: scenario.name, width: viewport.width };
      const active = new Set<unknown>();
      if (diagnosticFile) {
        page.on("request", (request) => {
          if (active.size < 64) active.add(request);
        });
        page.on("requestfinished", (request) => active.delete(request));
        page.on("requestfailed", (request) => {
          active.delete(request);
          observe("request-failed", {
            ...location,
            resourceType: request.resourceType(),
            error: networkError(request.failure()?.errorText),
            active: active.size,
          });
        });
        page.on("crash", () => observe("page-crashed", location));
        page.on("close", () =>
          observe("page-closed", { ...location, closing }),
        );
        context.on("close", () =>
          observe("context-closed", { ...location, closing }),
        );
      }
      page.on("pageerror", (error) =>
        console.error(
          `Synthetic page error in ${scenario.name}: ${error.name}: ${error.message}`,
        ),
      );
      page.on("console", (message) => {
        if (
          message.type() === "error" &&
          !message.text().includes("503 (Service Unavailable)")
        )
          console.error(
            `Synthetic browser error in ${scenario.name}: ${message.text().slice(0, 300)}`,
          );
      });
      const fixture = await installSyntheticApi(page, scenario.mode);
      observe("navigation-start", {
        ...location,
        urlKind: scenario.path.includes("/materials/")
          ? "r05-document"
          : "analysis-document",
        browserConnected: browser.isConnected(),
        webListening: vite.httpServer?.listening ?? false,
        intentionallyPendingApi: scenario.mode.endsWith("-loading"),
      });
      try {
        await page.goto(
          new URL(
            scenario.path.slice(1),
            vite.resolvedUrls!.local[0]!,
          ).toString(),
        );
      } catch (error) {
        observe("navigation-failed", {
          ...location,
          error: networkError(error),
          browserConnected: browser.isConnected(),
          pageClosed: page.isClosed(),
          webListening: vite.httpServer?.listening ?? false,
          active: active.size,
        });
        throw error;
      }
      observe("navigation-loaded", location);
      try {
        await page
          .getByText(scenario.expectedText, { exact: false })
          .first()
          .waitFor({ timeout: 8000 });
      } catch (error) {
        console.error(
          `Synthetic fixture did not reach ${scenario.name}; path=${new URL(page.url()).pathname}; text=${(await page.locator("body").innerText()).slice(0, 600)}`,
        );
        throw error;
      }
      if (scenario.name === "r05-unsubmitted") {
        await page.getByRole("heading", { name: "Scratch-Build", exact: true }).waitFor();
        await page
          .getByRole("heading", { name: "Map・履歴の確認", exact: true })
          .waitFor();
        await page
          .getByRole("heading", { name: "保存済み操作履歴", exact: true })
          .waitFor();
        const mapStatus = page.locator(".r05-map-submit-state strong");
        assert.equal(await mapStatus.textContent(), "未提出");
        assert.equal(await mapStatus.isVisible(), true);
        const back = page.getByRole("link", { name: "教材へ戻る", exact: true });
        const auth = page.getByRole("button", { name: "アクセスコードを切り替える", exact: true });
        const overlap = await page.evaluate(() => {
          const back = document.querySelector(".r05-page .materials-header a")!.getBoundingClientRect();
          const auth = document.querySelector(".auth-toolbar button")!.getBoundingClientRect();
          return Math.max(0, Math.min(back.right, auth.right) - Math.max(back.left, auth.left)) *
            Math.max(0, Math.min(back.bottom, auth.bottom) - Math.max(back.top, auth.top));
        });
        assert.equal(overlap, 0, `R05 return and auth links overlap at ${viewport.width}px`);
        assert.equal(await back.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return [0.1, 0.5, 0.9].filter((point) => {
            const target = document.elementFromPoint(rect.left + rect.width * point, rect.top + rect.height / 2);
            return !!target && node.contains(target);
          }).length;
        }), 3, `R05 return link remains clickable at ${viewport.width}px`);
        assert.ok(await auth.isVisible());
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),
          viewport.width, `R05 viewport horizontal overflow at ${viewport.width}px`);
        const header = await page.locator(".materials-header").boundingBox();
        const toolbar = await page.locator(".auth-toolbar").boundingBox();
        assert.ok(header && toolbar && header.y >= toolbar.y + toolbar.height,
          `R05 auth controls occupy a separate row at ${viewport.width}px`);
        if (viewport.width <= 390) {
          await back.focus();
          assert.equal(await back.evaluate((node) => node.matches(":focus-visible")), true);
          assert.equal(await back.isEnabled(), true);
          await page.keyboard.press("Shift+Tab");
          assert.equal(await auth.evaluate((node) => node === document.activeElement), true);
          await page.keyboard.press("Tab");
          assert.equal(await back.evaluate((node) => node === document.activeElement), true);
        }
      }
      if (scenario.name === "r05-active") {
        const duration = page.getByRole("spinbutton", { name: /R05テスト専用の統合制限時間/ });
        const start = page.getByRole("button", { name: "テストを開始", exact: true });
        await duration.waitFor();
        assert.equal(await duration.getAttribute("required"), "");
        assert.equal(await duration.inputValue(), "");
        assert.equal(await start.isEnabled(), false);
        for (const invalid of ["0", "1.5", "2147483648"]) {
          await duration.fill(invalid);
          assert.equal(await start.isEnabled(), false);
          assert.equal(await duration.evaluate((node: HTMLInputElement) => node.validity.valid), false);
        }
        await duration.fill(String(testSeconds));
        await page.getByText("現在、新しいR05テストの開始を停止しています。", { exact: true }).waitFor();
        assert.equal(await start.isEnabled(), false);
        fixture.enableStart();
        await page.getByRole("button", { name: "開始可否を再確認", exact: true }).click();
        await page.getByText("現在、新しいR05テストの開始を停止しています。", { exact: true }).waitFor({ state: "detached" });
        assert.equal(await duration.inputValue(), String(testSeconds));
        await duration.focus();
        await page.keyboard.press("Tab");
        assert.equal(await start.evaluate((node) => node === document.activeElement && node.matches(":focus-visible")), true);
        await page.keyboard.press("Shift+Tab");
        assert.equal(await duration.evaluate((node) => node === document.activeElement), true);
        await page.keyboard.press("Tab");
        for (const control of [duration, start]) {
          const bounds = await control.boundingBox();
          assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width);
        }
        assert.equal((await readLayout(page)).scrollWidth, viewport.width);
        await page.screenshot({ path: join(outputDirectory, `r05-independent-start-${viewport.width}x${viewport.height}.png`), fullPage: true });
        await page.keyboard.press("Enter");
        const recheck = page.getByRole("button", { name: "開始結果を再確認", exact: true });
        await page.getByRole("alert").filter({ hasText: "同じ開始ボタンで結果を再確認" }).waitFor();
        assert.equal(await duration.inputValue(), String(testSeconds));
        assert.equal(await duration.isEnabled(), false);
        await recheck.click();
        await page.getByRole("heading", { name: "授業・動画", exact: true }).waitFor();
        await page.getByRole("checkbox", { name: "視聴・内容の確認を終えました", exact: true }).check();
        const continueButton = page.getByRole("button", { name: "Scratch-Buildへ進む", exact: true });
        await continueButton.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("heading", { name: "Scratch-Build", exact: true }).waitFor();
        await setNewUiEnabled(page, true);
        const relationInput = page.getByRole("textbox", { name: "概念・リンク名", exact: true });
        await relationInput.fill("人工検証用の非常に長い関係語を折り返して入力欄と操作ボタンが狭い画面からはみ出さないことを確認するための名称");
        await page.getByRole("combobox", { name: "始点", exact: true }).selectOption(ids.conceptA);
        await page.getByRole("combobox", { name: "終点", exact: true }).selectOption(ids.conceptB);
        const formBounds = await page.locator(".r05-map-workspace > .assessment-actions").evaluate((form) => {
          const parent = form.getBoundingClientRect();
          const controls = Array.from(form.querySelectorAll("input, select, button"))
            .filter((element) => (element as HTMLElement).getClientRects().length > 0)
            .map((element) => {
              const rect = element.getBoundingClientRect();
              return { left: rect.left, right: rect.right };
            });
          return { left: parent.left, right: parent.right, controls };
        });
        assert.ok(formBounds.controls.length >= 6);
        assert.ok(formBounds.controls.every((rect) => rect.left >= 0 && rect.right <= viewport.width),
          `active R05 form controls remain visible at ${viewport.width}px: ${JSON.stringify(formBounds)}`);
        assert.ok(await page.getByText("始点", { exact: true }).isVisible());
        assert.ok(await page.getByText("終点", { exact: true }).isVisible());
        await page.getByRole("button", { name: "状態を更新", exact: true }).focus();
        await page.keyboard.press("Enter");
        await page.getByRole("heading", { name: "Scratch-Build", exact: true }).waitFor();
        await relationInput.fill("");
        await page.getByRole("button", { name: "このMapを提出", exact: true }).click();
        await page.getByRole("heading", { name: "Kit-Build", exact: true }).waitFor();
        const canvasViewport = page.locator(".concept-canvas-viewport");
        if (viewport.width <= 768) {
          const canvasScroll = await canvasViewport.evaluate((element) => {
            const before = element.scrollLeft;
            const maximum = element.scrollWidth - element.clientWidth;
            element.scrollLeft = maximum;
            const reached = element.scrollLeft > before;
            element.scrollLeft = before;
            return { maximum, reached };
          });
          assert.ok(canvasScroll.maximum > 0 && canvasScroll.reached,
            `R05 canvas keeps its own horizontal scroll at ${viewport.width}px`);
        }
        const palette = page.locator(".r05-map-workspace > .kit-palette");
        await palette.scrollIntoViewIfNeeded();
        const paletteMetrics = await palette.evaluate((element) => {
          const last = element.querySelector("button:last-of-type") as HTMLButtonElement | null;
          element.scrollTop = element.scrollHeight;
          const bounds = last?.getBoundingClientRect();
          const clip = element.getBoundingClientRect();
          return {
            itemCount: element.querySelectorAll("button").length,
            scrollTop: element.scrollTop,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
            lastItemVisible: !!bounds && bounds.bottom <= clip.bottom && bounds.top >= clip.top,
          };
        });
        assert.equal(paletteMetrics.itemCount, 24);
        assert.ok(paletteMetrics.scrollHeight > paletteMetrics.clientHeight);
        assert.ok(paletteMetrics.scrollTop > 0);
        assert.equal(paletteMetrics.lastItemVisible, true,
          `last KB kit item is reachable inside its scroll area at ${viewport.width}px`);
        await page.screenshot({
          path: join(outputDirectory, `r05-active-kb-${viewport.width}x${viewport.height}.png`),
          fullPage: true,
        });
        await page.getByRole("button", { name: "一致を確認", exact: true }).click();
        await page.getByRole("status").filter({ hasText: "一致：概念" }).waitFor();
        await page.getByRole("button", { name: "このMapを提出", exact: true }).click();
        await page.getByRole("heading", { name: "統合マップ", exact: true }).waitFor();
        await page.getByText(/R05の制限時間：180秒/).waitFor();
        const mapPicker = page.getByRole("combobox", { name: "表示するMap" });
        await mapPicker.selectOption(ids.priorMap);
        await page.locator(".r05-history-section summary").click();
        await page.getByRole("button", { name: "変更前を見る", exact: true }).click();
        await page.getByText(/履歴の状態を表示中です/).waitFor();
        assert.equal(await page.getByRole("button", { name: "このMapを提出", exact: true }).count(), 0);
        assert.equal((await readLayout(page)).scrollWidth, viewport.width);
        await page.getByRole("button", { name: "現在状態へ戻る", exact: true }).click();
        await mapPicker.selectOption("CURRENT");
        await page.getByRole("heading", { name: "統合マップ", exact: true }).waitFor();
        await page.getByRole("button", { name: "このMapを提出", exact: true }).click();
        await page.getByText("テスト実施済み（手動提出）", { exact: true }).waitFor();
      }
      if (scenario.name === "r05-submitted") {
        const mapStatus = page.locator(".r05-map-submit-state strong");
        assert.equal(await mapStatus.textContent(), "提出済み");
        assert.equal(await mapStatus.isVisible(), true);
        await page.locator(".r05-map-submit-state time").waitFor();
      }
      if (scenario.name === "r05-error") {
        await page
          .getByRole("button", { name: "状態を再取得", exact: true })
          .waitFor();
        await page
          .getByText("読み込み中…", { exact: true })
          .waitFor({ state: "detached" });
        await page.screenshot({ path: join(outputDirectory, `r05-recovery-503-${viewport.width}x${viewport.height}.png`), fullPage: true });
        fixture.restoreService();
        await page.getByRole("button", { name: "状態を再取得", exact: true }).click();
        await page.getByRole("spinbutton", { name: /R05テスト専用の統合制限時間/ }).waitFor();
        assert.equal(await page.getByRole("alert").count(), 0);
      }
      if (scenario.mode === "analysis-manual") {
        const metadata = page.getByText(/^教材版ID：.* · 統合マップ：手動提出$/);
        await metadata.waitFor();
        assert.equal(await page.getByText("統合マップ：0秒", { exact: false }).count(), 0);
        assert.equal(await page.getByText("時間設定を確認できません", { exact: false }).count(), 0);
      }
      if (scenario.name === "analysis-mixed") {
        await page.getByText("統合マップ：600秒（期限付き）", { exact: false }).waitFor();
        await page
          .getByRole("heading", {
            name: "統合開始時・提出状態",
            exact: true,
          })
          .waitFor();
        assert.equal(
          await page.locator(".stage1-analysis-exports button").count(),
          3,
          "new-protocol JSON/CSV export actions remain present",
        );
        // Issue #70: saved maps now use a selector and one shared preview.
        // Keep checking actual saved status and provenance without relying on
        // the old per-map disclosure caption.
        const mapPicker = page.getByRole("group", { name: "保存マップを選択" });
        const priorChoice = mapPicker.getByRole("button", { name: /Scratch-Build/ });
        await priorChoice.waitFor();
        assert.equal(await priorChoice.getAttribute("aria-pressed"), "true");
        await page
          .getByRole("heading", { name: "表示中：Scratch-Build", exact: true })
          .waitFor();
        const savedPreview = page.locator(".analysis-selected-map .map-history-preview");
        const savedCanvas = savedPreview.locator(".concept-canvas");
        const widthBefore = await savedCanvas.evaluate((element) => element.getBoundingClientRect().width);
        await savedPreview.getByRole("button", { name: /を拡大$/ }).click();
        assert.equal(await savedPreview.locator(".map-study-controls span").innerText(), "110%");
        const widthAfter = await savedCanvas.evaluate((element) => element.getBoundingClientRect().width);
        assert.ok(widthAfter > widthBefore * 1.05,
          `saved map zoom must change rendered width: ${widthBefore} -> ${widthAfter}`);
        await savedPreview.getByRole("button", { name: /を縮小$/ }).click();
        assert.equal(await savedPreview.locator(".map-study-controls span").innerText(), "100%");
        const startPreview = page.locator(".map-history-compare .map-history-preview").first();
        const startCanvas = startPreview.locator(".concept-canvas");
        const startBefore = await startCanvas.evaluate((element) => element.getBoundingClientRect().width);
        await startPreview.getByRole("button", { name: /を拡大$/ }).click();
        const startAfter = await startCanvas.evaluate((element) => element.getBoundingClientRect().width);
        assert.ok(startAfter > startBefore * 1.05,
          `integration start zoom must change rendered width: ${startBefore} -> ${startAfter}`);
        assert.equal(await savedPreview.locator(".map-study-controls span").innerText(), "100%",
          "independent previews must not share zoom state");
        const provenance = page.locator(".analysis-map-provenance");
        await provenance.locator("summary").click();
        await provenance.getByText("保存状態：SUBMITTED", { exact: false }).waitFor();
        await provenance.locator("pre").waitFor();
        await page
          .getByText("状態記録なし／算出不可：未提出", { exact: true })
          .waitFor();
        const integrationChoice = mapPicker.getByRole("button", { name: /統合マップ/ });
        await integrationChoice.click();
        const visibleMap = page.locator(".analysis-selected-map");
        assert.equal(await visibleMap.locator(".concept-node").count(), 2,
          "merged-away concept remains in raw data but not the active map");
        assert.equal(await visibleMap.getByText("統合済みの元概念（非表示）").count(), 0);
        assert.equal(await visibleMap.locator(".map-study-controls span").innerText(), "100%",
          "switching maps must reset the read-only zoom state");
        await page
          .locator(".map-history-section select")
          .selectOption(ids.integrationMap);
        await page
          .getByText("このマップの操作履歴はありません。", { exact: true })
          .waitFor();
        await page
          .getByRole("button", { name: "生データJSON", exact: true })
          .focus();
        await page.keyboard.press("Tab");
        const focusOutline = await page.evaluate(
          () => getComputedStyle(document.activeElement!).outlineStyle,
        );
        assert.equal(
          focusOutline,
          "solid",
          "keyboard navigation shows the existing visible focus outline",
        );
      }
      if (scenario.name === "analysis-empty-missing") {
        await page
          .getByText("活動記録はありません。", { exact: true })
          .waitFor();
        await page
          .getByText("INITIAL_SNAPSHOT_MISSING_OR_INVALID", { exact: false })
          .first()
          .waitFor();
      }
      if (scenario.name === "analysis-error") {
        await page
          .getByRole("button", { name: "分析データを再取得", exact: true })
          .waitFor();
        await page
          .getByText("分析データを読み込んでいます…", { exact: true })
          .waitFor({ state: "detached" });
      }
      if (
        scenario.name.includes("loading") ||
        scenario.name.includes("error") ||
        scenario.name.endsWith("-empty") ||
        scenario.name === "analysis-empty-missing" ||
        scenario.mode === "analysis-manual" ||
        scenario.name === "r05-empty" ||
        scenario.name === "r05-submitted"
      ) {
        await setNewUiEnabled(page, true);
        await page.screenshot({
          path: join(
            outputDirectory,
            `${scenario.name}-${viewport.width}x${viewport.height}.png`,
          ),
          fullPage: true,
        });
      }
      if (
        scenario.name === "r05-unsubmitted" ||
        scenario.name === "r05-active" ||
        scenario.name === "analysis-mixed"
      ) {
        const text = await page.locator("body").innerText();
        await setNewUiEnabled(page, false);
        const beforePath = join(
          outputDirectory,
          `${scenario.name}-${viewport.width}x${viewport.height}-before.png`,
        );
        await page.screenshot({ path: beforePath, fullPage: true });
        const beforeLayout = await readLayout(page);
        const beforeReturnAuthOverlap = scenario.name === "r05-unsubmitted"
          ? await readReturnAuthOverlap(page)
          : null;
        if (scenario.name !== "r05-active") {
          assert.equal(
            beforeLayout.scrollWidth <= beforeLayout.clientWidth,
            true,
            `${scenario.name} baseline horizontal overflow at ${viewport.width}`,
          );
        }

        await setNewUiEnabled(page, true);
        const afterPath = join(
          outputDirectory,
          `${scenario.name}-${viewport.width}x${viewport.height}-after.png`,
        );
        await page.screenshot({ path: afterPath, fullPage: true });
        const afterLayout = await readLayout(page);
        const afterReturnAuthOverlap = scenario.name === "r05-unsubmitted"
          ? await readReturnAuthOverlap(page)
          : null;
        if (scenario.name === "r05-unsubmitted")
          assert.equal(afterReturnAuthOverlap, 0, `return link and auth control do not overlap at ${viewport.width}px`);
        assert.equal(
          afterLayout.scrollWidth <= afterLayout.clientWidth,
          true,
          `${scenario.name} horizontal overflow at ${viewport.width}`,
        );
        const actionSelector =
          scenario.name === "r05-unsubmitted" || scenario.name === "r05-active"
            ? ".r05-status-card button, .r05-map-workspace button"
            : ".stage1-analysis-exports button";
        const actionBounds = await page
          .locator(actionSelector)
          .evaluateAll((elements) =>
            elements
              .filter(
                (element) =>
                  (element as HTMLElement).getClientRects().length > 0 &&
                  !element.closest(".concept-canvas"),
              )
              .map((element) => {
                const rect = element.getBoundingClientRect();
                return { left: rect.left, right: rect.right };
              }),
          );
        assert.ok(
          actionBounds.every(
            (rect) => rect.left >= 0 && rect.right <= viewport.width,
          ),
          `${scenario.name} action controls remain within the ${viewport.width}px viewport: ${JSON.stringify(actionBounds)}`,
        );
        metrics.push({
          name: scenario.name,
          viewport,
          before: { screenshot: beforePath, ...beforeLayout, returnAuthOverlapArea: beforeReturnAuthOverlap },
          after: { screenshot: afterPath, ...afterLayout, returnAuthOverlapArea: afterReturnAuthOverlap },
          textLength: text.length,
        });
      }
      await context.close();
      observe("scenario-completed", location);
    }
  }
  await writeFile(
    join(outputDirectory, "comparison-metrics.json"),
    JSON.stringify(metrics, null, 2),
  );
} catch (error) {
  primaryFailed = true;
  throw error;
} finally {
  closing = true;
  observe("cleanup-start", {
    primaryFailed,
    browserConnected: browser?.isConnected() ?? false,
    webListening: vite.httpServer?.listening ?? false,
  });
  try {
    await browser?.close();
  } catch (error) {
    cleanupError = error;
    observe("browser-close-failed");
  }
  try {
    await vite.close();
  } catch (error) {
    cleanupError ??= error;
    observe("web-close-failed");
  }
  observe("cleanup-finished", { cleanupFailed: !!cleanupError });
  if (diagnosticFile) {
    try {
      await mkdir(dirname(diagnosticFile), { recursive: true });
      await writeFile(
        diagnosticFile,
        JSON.stringify(
          {
            limit: 120,
            dropped: diagnosticDropped,
            node: process.version,
            browser: browser?.version() ?? null,
            primaryFailed,
            records: diagnostic,
          },
          null,
          2,
        ) + "\n",
      );
    } catch {
      console.error("R05_UI_DIAGNOSTIC_WRITE_FAILED");
    }
  }
}
if (cleanupError) throw cleanupError;
console.log(
  `R05/research analysis UI comparison: PASS (synthetic API fixtures; ${process.env.BROWSER_CHANNEL ?? "msedge"}; 8 viewport widths). Screenshots: ${outputDirectory}`,
);
