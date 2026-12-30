// Synthetic API only. Run from frontend with an explicit evidence directory.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Dialog, type Locator, type Page, type Route } from "playwright";
import { createServer } from "vite";

const output = process.env.SUBMISSION_VERIFICATION_OUTPUT;
assert.ok(
  output && isAbsolute(output),
  "Set SUBMISSION_VERIFICATION_OUTPUT to a new absolute directory.",
);
await mkdir(output, { recursive: false });
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const id = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sessionId = id(1);
const mapId = id(2);
const otherMapId = id(11);
const otherMapLabel = "移動先マップの概念";
const stageId = id(3);
const kitId = id(5);
const conceptId = id(6);
const secondConceptId = id(9);
const linkId = id(10);
const linkLabel = "人工の保存済みリンク";
const serverLabel = "人工データの保存済み概念";
const types = ["PRIOR", "KB", "INTEGRATION"] as const;
const scenarios = [
  "success",
  "already-submitted",
  "key-conflict",
  "unknown-409",
  "receipt-unknown",
  "lost-committed",
  "lost-draft",
  "reload-failed",
  "non-json-409",
  "server-500",
  "receipt-unavailable",
  "disconnect",
] as const;
const additionalScenarios = [
  "contradictory-receipt",
  "receipt-without-refresh",
  "late-success",
] as const;
const reviewScenarios = [
  "pending-rejected",
  "history-unavailable",
  "history-read-failed",
  "history-submitted",
  "lost-inactive",
] as const;
const scopedScenarios = {
  PRIOR: ["foreign-session", "changed-generation"],
  KB: [],
  INTEGRATION: ["deadline-draft", "deadline-history"],
} as const;
const lockScenarios = {
  PRIOR: ["access-generation"],
  KB: [
    "feedback-generation",
    "skip-success",
    "skip-refused",
    "skip-disconnect",
  ],
  INTEGRATION: [
    "initial-manual",
    "initial-timed",
    "initial-auto",
    "initial-other-stage",
    "initial-other-map",
    "initial-contradiction",
    "initial-navigation",
    "initial-generation",
  ],
} as const;
const consistencyScenarios = {
  PRIOR: ["lost-hidden-draft", "initial-no-id", "undo-generation"],
  KB: ["lost-hidden-draft", "initial-no-id", "skip-late", "skip-generation"],
  INTEGRATION: ["lost-hidden-draft", "deadline-undo", "deadline-redo-history"],
} as const;
const finalScenarios = {
  PRIOR: ["stale-recheck", "stale-access", "stale-old-generation"],
  KB: ["stale-submit", "stale-feedback"],
  INTEGRATION: [
    "stale-submit",
    "history-undo-merge",
    "history-redo-merge",
    "deadline-save-position",
    "deadline-save-merge",
    "deadline-save-release",
    "deadline-save-link",
    "deadline-save-undo",
  ],
} as const;
const syncScenarios = {
  PRIOR: ["sync-undo", "sync-redo"],
  KB: ["sync-undo", "sync-redo"],
  INTEGRATION: [
    "sync-undo",
    "sync-redo",
    "sync-link-order",
    "sync-link-control",
    "sync-concept-label-lost",
    "sync-link-label-lost",
    "sync-concept-lost",
    "sync-concept-control",
    "sync-link-lost",
    "sync-link-recovered",
    "sync-link-read-failed",
    "sync-concept-rejected",
    "sync-link-rejected",
    "sync-generation",
    "sync-receipt",
    "deadline-sync-position",
    "deadline-sync-merge",
    "deadline-sync-order",
  ],
} as const;
// The first request may already have committed when receipt lookup fails on replay.
const receiptScenarios = [
  "lost-receipt-submitted",
  "lost-receipt-404",
  "lost-receipt-503",
  "lost-receipt-offline",
  "lost-receipt-draft",
  "lost-receipt-resume",
  "service-unavailable",
  "server-500-unreadable",
  "unknown-unreadable",
] as const;
const expectedReceipt = 28; // Nine per map plus the integration deadline race.
const expectedSync = 22;
const expectedFinal = 13;
const expectedConsistency = 10;
const expectedLocks = 13;
const expectedOriginal = 45;
const expectedReview = 19;
const confirmedScenarios = [
  "lost-receipt-submitted",
  "lost-receipt-404",
  "lost-receipt-503",
  "lost-receipt-offline",
  "deadline-receipt-loss",
  "history-submitted",
  "lost-inactive",
  "deadline-draft",
  "deadline-history",
  "success",
  "already-submitted",
  "lost-committed",
  "receipt-without-refresh",
];
const draftRecheckedScenarios = [
  "receipt-unavailable",
  "server-500",
  "service-unavailable",
  "lost-receipt-draft",
  "pending-rejected",
  "key-conflict",
  "unknown-409",
  "non-json-409",
  "receipt-unknown",
  "lost-draft",
  "disconnect",
];
const thirdId = id(54);
const mergedId = id(55);
const mergeLabel = "人工の統合結果";

// The server applies each mutation before the response is released. A submitted
// snapshot is independent of both the live draft and subsequent UI assertions.
function graphFixture(now: string, beforeMerge = true) {
  const concept = (
    key: string,
    name: string,
    x: number,
    y: number,
    sources: string[],
  ) => ({
    id: key,
    mapId,
    label: name,
    positionX: x,
    positionY: y,
    createdAt: now,
    updatedAt: now,
    isMergeResult: key === mergedId,
    provenance: sources.map((sourceConceptId) => ({
      sourceConceptId,
      targetConceptId: key,
      relationType:
        key === mergedId
          ? "MERGED_FROM"
          : key === thirdId
            ? "IMPORTED_FROM"
            : "CLONED_FROM",
    })),
  });
  const original = concept(conceptId, serverLabel, 170, 150, [id(56)]);
  const target = concept(secondConceptId, "人工の接続先", 520, 290, [id(57)]);
  const extra = concept(thirdId, "第三の概念", 136, 396, [id(58)]);
  const merged = concept(mergedId, mergeLabel, 153, 273, [conceptId, thirdId]);
  return {
    concepts: beforeMerge ? [original, target, extra] : [merged, target],
    links: [
      {
        id: linkId,
        mapId,
        label: linkLabel,
        createdAt: now,
        updatedAt: now,
        sourceConceptId: beforeMerge ? conceptId : mergedId,
        targetConceptId: secondConceptId,
        labelPositionX: 440,
        labelPositionY: 230,
        provenance: [
          {
            targetLinkId: linkId,
            sourceLinkId: id(59),
            relationType: "IMPORTED_FROM",
          },
        ],
      },
    ],
  };
}
type Graph = ReturnType<typeof graphFixture>;

async function compareRenderedGraph(root: Locator, graph: Graph) {
  const nodes = root.locator("[data-concept-id]");
  await nodes.first().waitFor();
  const actual = await nodes.evaluateAll((elements) =>
    elements.map((el) => {
      const node = el as HTMLElement;
      return [
        node.dataset.conceptId,
        node.querySelector("h3")?.textContent,
        parseFloat(node.style.left),
        parseFloat(node.style.top),
      ];
    }),
  );
  assert.deepEqual(
    actual.sort(),
    graph.concepts.map((c) => [c.id, c.label, c.positionX, c.positionY]).sort(),
  );
  if (!graph.links.length) {
    assert.equal(
      await root
        .locator(".concept-edge-hit-target, [data-connector-id]")
        .count(),
      0,
    );
    return;
  }
  const edge = graph.links[0];
  const label = (key: string) =>
    graph.concepts.find((c) => c.id === key)!.label;
  // SVG links appear only after ResizeObserver measures both concept nodes.
  await root
    .locator(`.concept-edge-hit-target[aria-label*="${edge.id}: "]`)
    .waitFor({ state: "attached" });
  const path = root.locator(".concept-edge-hit-target");
  assert.equal(await path.count(), 1);
  assert.ok(
    (await path.getAttribute("aria-label"))?.endsWith(
      edge.id +
        ": " +
        label(edge.sourceConceptId) +
        " → " +
        edge.label +
        " → " +
        label(edge.targetConceptId),
    ),
  );
  const connector = root.locator('[data-connector-id="' + edge.id + '"]');
  assert.deepEqual(
    await connector.evaluate((el: HTMLElement) => [
      parseFloat(el.style.left),
      parseFloat(el.style.top),
    ]),
    [edge.labelPositionX, edge.labelPositionY],
  );
}

async function tryDisabledControl(page: Page, control: Locator) {
  assert.ok(await control.isDisabled());
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function dragRight(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  assert.ok(box);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 68, y, { steps: 8 });
  await page.mouse.up();
}

async function prepareMerge(page: Page) {
  const form = page.locator(".integration-concept-merge-form");
  const boardMergePanel = page.locator('.learner-board [data-opens="merge"]');
  if (await boardMergePanel.count()) {
    if ((await boardMergePanel.getAttribute("aria-expanded")) !== "true")
      await boardMergePanel.click();
    await form.waitFor({ state: "visible" });
  }
  await form.locator("select").nth(0).selectOption(conceptId);
  await form.locator("select").nth(1).selectOption(thirdId);
  await form.locator("input").fill(mergeLabel);
  const submit = form.locator("button[type=submit]");
  assert.ok(await submit.isEnabled());
  return submit;
}

async function tryLockedPaletteDrag(page: Page, part: Locator) {
  const materials = page.locator('.learner-board [data-opens="materials"]');
  const opened = await materials.count() > 0 && await materials.getAttribute("aria-expanded") !== "true";
  if (opened) await materials.click();
  await part.scrollIntoViewIfNeeded();
  const from = await part.boundingBox();
  const to = await page.locator(".concept-canvas.is-read-only").boundingBox();
  assert.ok(from && to);
  const point = await page.evaluate(() => {
    const canvas = document.querySelector(".concept-canvas.is-read-only")!;
    const bounds = canvas.getBoundingClientRect();
    for (let y = Math.max(0, bounds.top) + 45; y < Math.min(innerHeight, bounds.bottom); y += 40) {
      for (let x = Math.max(0, bounds.left) + 70; x < Math.min(innerWidth, bounds.right); x += 60) {
        if (document.elementFromPoint(x, y) === canvas) return { x, y };
      }
    }
    return null;
  });
  if (point === null) throw new Error("An exposed read-only canvas point must be available");
  const { x, y } = point;
  assert.ok(
    await page.evaluate(
      ({ x, y }) =>
        document
          .elementFromPoint(x, y)
          ?.matches(".concept-canvas.is-read-only"),
      { x, y },
    ),
  );
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.up();
  if (opened) await materials.click();
}

async function afterRender(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

// Pointer events on locked concepts are intentionally routed to the canvas.
// Use real hit testing at the visible element centre, never bypass its lock.
async function tryLockedTarget(page: Page, target: Locator, clicks = 1) {
  await target.scrollIntoViewIfNeeded();
  const point = await target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    return {
      x,
      y,
      inside: !!document
        .elementFromPoint(x, y)
        ?.closest(".concept-canvas.is-read-only"),
    };
  });
  assert.ok(point.inside, "Attempt must land on the read-only canvas");
  await page.mouse.click(point.x, point.y, { clickCount: clicks });
}

// SBKB_INTEGRATION_V1, standard sequence with no subsequent survey.
// SB and KB finish their stage on submit. Integration requires /complete.
function sessionStages(
  type: (typeof types)[number],
  submitted: boolean,
  completed: boolean,
  now: string,
) {
  const names = ["LESSON", "PRIOR_MAP", "KB_MAP", "INTEGRATION_MAP"];
  const target = names.indexOf(type + "_MAP");
  const active = target + Number(submitted && type !== "INTEGRATION");
  const stages = names.map((stageType, index) => ({
    id: index === target ? stageId : id(20 + index),
    sessionId,
    stageType,
    status:
      completed || index < active
        ? "COMPLETED"
        : index > target
          ? "PENDING"
          : "IN_PROGRESS",
    startedAt: index > target ? null : now,
    completedAt: completed || index < active ? now : null,
    orderIndex: index,
    mapId: index === target && !submitted ? mapId : null,
  }));
  return {
    stages,
    currentStage: completed ? null : stages[active],
    nextStage: completed ? null : (stages[active + 1] ?? null),
  };
}

async function checkIntegrationEnd(page: Page) {
  await page.getByRole("heading", { name: "活動終了", exact: true }).waitFor();
  await page.getByText("統合マップは提出済みです。", { exact: true }).waitFor();
  const end = page.getByRole("button", { name: "活動を終了する", exact: true });
  await end.waitFor();
  assert.ok(await end.isEnabled());
  assert.equal(
    await page.getByRole("region", { name: "P08 完了・待機" }).count(),
    0,
  );
  return end;
}

const vite = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0 },
});
const results: Record<string, unknown>[] = [];
const failures: string[] = [];
const selected = new Set<string>();
let executed = 0;
let passed = 0;
let originalCount = 0;
let originalMs = 0;
let reviewMs = 0;
let lockCount = 0;
let lockMs = 0;
let consistencyCount = 0;
let consistencyMs = 0;
let finalCount = 0;
let finalMs = 0;
let syncCount = 0;
let syncMs = 0;
let receiptCount = 0;
let receiptMs = 0;
const filtered = Boolean(
  process.env.SUBMISSION_VERIFICATION_TYPE ||
  process.env.SUBMISSION_VERIFICATION_CASE,
);
assert.ok(!process.env.GITHUB_ACTIONS || !filtered, "CI must run all cases.");
try {
  await vite.listen();
  const origin = vite.resolvedUrls?.local[0];
  assert.ok(origin);
  const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL });
  try {
    console.log("Chromium", browser.version());
    for (const type of types) {
      if (
        process.env.SUBMISSION_VERIFICATION_TYPE &&
        process.env.SUBMISSION_VERIFICATION_TYPE !== type
      )
        continue;
      const original = [...scenarios, ...additionalScenarios];
      for (const scenario of [
        ...original,
        ...reviewScenarios,
        ...scopedScenarios[type],
        ...lockScenarios[type],
        ...consistencyScenarios[type],
        ...finalScenarios[type],
        ...syncScenarios[type],
        ...receiptScenarios,
        ...(type === "INTEGRATION" ? (["deadline-receipt-loss"] as const) : []),
      ]) {
        if (
          process.env.SUBMISSION_VERIFICATION_CASE &&
          process.env.SUBMISSION_VERIFICATION_CASE !== type + "-" + scenario
        )
          continue;
        const started = performance.now();
        const isOriginal = original.some((item) => item === scenario);
        const isLockCase = lockScenarios[type].some(
          (name) => scenario === name,
        );
        const consistency = consistencyScenarios[type].some(
          (name) => name === scenario,
        );
        const finalCase = finalScenarios[type].some(
          (name) => name === scenario,
        );
        const syncCase = syncScenarios[type].some((name) => name === scenario);
        const deadlineLoss = scenario === "deadline-receipt-loss";
        const receiptCase =
          deadlineLoss || receiptScenarios.some((name) => name === scenario);
        const replay = deadlineLoss || scenario.startsWith("lost-receipt-");
        if (receiptCase) receiptCount++;
        if (syncCase) syncCount++;
        if (finalCase) finalCount++;
        if (consistency) consistencyCount++;
        if (isLockCase) lockCount++;
        if (isOriginal) originalCount++;
        const context = await browser.newContext({
          viewport: { width: 1366, height: 850 },
          ...(process.env.SUBMISSION_VERIFICATION_VIDEO === "1"
            ? { recordVideo: { dir: join(output, "video", type + "-" + scenario), size: { width: 1366, height: 850 } } }
            : {}),
        });
        await context.addInitScript(() =>
          sessionStorage.setItem(
            "stage1-access-token",
            "TEST_ONLY_SYNTHETIC_TOKEN",
          ),
        );
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        await page.route("**/*", (route) =>
          new URL(route.request().url()).origin === new URL(origin).origin
            ? route.continue()
            : route.abort(),
        );
        await page.addInitScript("globalThis.__name = (fn) => fn;");
        page.on("pageerror", (error) =>
          console.error("Page error:", error.message),
        );
        const scenarioKey = type + "-" + scenario;
        assert.ok(!selected.has(scenarioKey), "Duplicate case: " + scenarioKey);
        selected.add(scenarioKey);
        const timed = scenario.startsWith("deadline-");
        const heldHistory = scenario === "deadline-redo-history";
        const historyCase =
          heldHistory ||
          scenario === "deadline-undo" ||
          scenario === "undo-generation";
        const inaccessible =
          scenario === "lost-inactive" || scenario === "lost-hidden-draft";
        const needsVerification =
          scenario === "reload-failed" ||
          scenario === "lost-receipt-404" ||
          scenario === "lost-receipt-503" ||
          scenario === "lost-receipt-offline" ||
          scenario === "lost-receipt-resume" ||
          scenario === "server-500-unreadable" ||
          scenario === "unknown-unreadable" ||
          inaccessible ||
          scenario === "contradictory-receipt" ||
          scenario === "foreign-session";
        const releaseHistory = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const holdKitCheck = type === "KB" && scenario === "pending-rejected";
        const releaseKitResult = Promise.withResolvers<void>();
        const releaseKitSignature = Promise.withResolvers<void>();
        const checks: Record<string, unknown> = {};
        const pageErrors: string[] = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        executed++;
        try {
          let submitted = false;
          let completionRequests = 0;
          let completed = false;
          let hiddenReads = 0;
          let foreignRead = false;
          let dialogs = 0;
          let delayedRead = false;
          let automatic = false;
          const mapWrites: string[] = [];
          const pending = scenario === "pending-rejected";
          const integration = type === "INTEGRATION";
          const initial = scenario.startsWith("initial-");
          const skip = scenario.startsWith("skip-");
          let skipAttempts = 0;
          const skipKeys = new Set<string>();
          const skipRequests = new Set<string>();
          let skipped = false;
          let startedIntegration = false;
          const integrationStage = id(23);
          const historyActions: string[] = [];
          let historyReads = 0;
          const staleTest = scenario.startsWith("stale-");
          const historyMerge =
            scenario === "history-undo-merge" ||
            scenario === "history-redo-merge";
          const graphCase =
            syncCase || historyMerge || scenario.startsWith("deadline-save-");
          const historyReadFailed = scenario === "deadline-save-undo";
          const noKit = scenario === "history-undo-merge";
          const holdLabelHistory = scenario === "sync-link-control";
          const paletteFixture =
            holdLabelHistory || (type === "KB" && (pending || staleTest));
          const historyAvailable =
            historyCase ||
            skip ||
            needsVerification ||
            finalCase ||
            syncCase ||
            receiptCase;
          const undone = () => historyActions.at(-1) === "UNDO";
          const moveConcept = { id: id(31), operationType: "MOVE_CONCEPT" };
          const moveLink = { id: id(32), operationType: "MOVE_LINK" };
          const historyState = () => ({
            mapId,
            status: "AVAILABLE",
            sequenceNumber: 3 + historyActions.length,
            canUndo: historyAvailable && (historyMerge || !undone()),
            canRedo: historyAvailable,
            undoOperation:
              historyAvailable && (historyMerge || !undone())
                ? syncCase && type === "PRIOR" && scenario === "sync-undo"
                  ? { id: id(31), operationType: "ADD_LINK" }
                  : moveConcept
                : null,
            redoOperation: historyAvailable
              ? undone() || syncCase
                ? moveConcept
                : moveLink
              : null,
            reason: null,
          });
          let accessStatus = 200;
          let feedbackAttempts = 0;
          let activeMap = mapId;
          const holdFinal =
            type === "KB" &&
            (scenario === "success" || scenario === "disconnect");
          const hasDeadline =
            timed ||
            (integration && pending) ||
            scenario === "initial-timed" ||
            scenario === "initial-auto";
          const held = Promise.withResolvers<void>();
          const rebind = () =>
            page.evaluate(
              async ({ sessionId, clientId }) => {
                const path = "/src/auth-client.ts";
                const auth = await import(path);
                return auth.bindExperimentClient(
                  { secret: "SYNTHETIC_SCREEN", generation: 2, clientId },
                  auth.registerExperimentClientOwner(sessionId),
                );
              },
              { sessionId, clientId: id(15) },
            );
          let label = serverLabel;
          let successfulRechecks = 0;
          let flowReads = 0;
          let recheckFailed = false;
          let submitAttempts = 0;
          let commits = 0;
          const recheckResults: string[] = [];
          let resubmitting = false;
          let postSubmitReads = 0;
          let edits = 0;
          const keys = new Set<string>();
          const now = new Date().toISOString();
          const duration = graphCase ? 10 : 60;
          const deadline = new Date(
            Date.parse(now) + duration * 1000,
          ).toISOString();
          if (timed) await page.clock.install({ time: new Date(now) });
          const lateResponse = Promise.withResolvers<void>();
          const lateRequest = Promise.withResolvers<void>();
          const link = {
            id: linkId,
            mapId,
            label: linkLabel,
            sourceConceptId: conceptId,
            targetConceptId: secondConceptId,
            createdAt: now,
            updatedAt: now,
          };
          const secondLabel = "人工の接続先";
          const commit = () => {
            if (!submitted) commits++;
            if (receiptCase && !submitted)
              submittedGraphs.push(structuredClone(graph));
            submitted = true;
          };
          let graph = graphFixture(now, scenario !== "deadline-save-release");
          const lostName =
            scenario === "sync-concept-label-lost"
              ? "/api/concepts/" + conceptId + "/label"
              : scenario === "sync-link-label-lost"
                ? "/api/links/" + linkId + "/label"
                : null;
          const nameKeys = new Set<string>();
          let nameAttempts = 0;
          const syncHistory =
            scenario === "sync-undo" || scenario === "sync-redo";
          const lostPosition =
            scenario === "sync-concept-lost" ||
            scenario === "sync-link-lost" ||
            scenario === "sync-concept-control" ||
            scenario === "sync-link-recovered" ||
            scenario === "deadline-sync-position";
          const rejectPosition =
            scenario === "sync-link-rejected" ||
            scenario === "sync-concept-rejected";
          const generationRace = scenario === "sync-generation";
          const waitForLinkRead =
            scenario === "sync-link-order" ||
            scenario === "sync-receipt" ||
            scenario === "deadline-sync-order" ||
            generationRace;
          const brokenRead =
            syncHistory ||
            scenario.endsWith("-lost") ||
            scenario === "sync-link-read-failed" ||
            scenario === "deadline-sync-position" ||
            scenario === "deadline-sync-merge" ||
            rejectPosition;
          if (syncCase && !integration) graph.concepts.pop();
          if (receiptCase) graph.concepts.pop();
          let offline = false;
          let positionAttempts = 0;
          let appliedMoves = 0;
          let heldReads = 0;
          let failedGraphReads = 0;
          const moveKeys = new Set<string>();
          const submittedGraphs: Graph[] = [];
          const changes: string[] = [];
          let stale = false;
          let failedRead = false;
          let blockCompletedRead = scenario === "deadline-save-position";
          const map = () => ({
            id: mapId,
            type,
            status: submitted ? "SUBMITTED" : "DRAFT",
            title: null,
            createdAt: now,
            submittedAt: submitted ? now : null,
            basedOnMapId: null,
            kitDefinitionId: type === "PRIOR" || noKit ? null : kitId,
            sessionId,
            sessionStageId: stageId,
            sessionStageStatus:
              (submitted && !integration) || completed
                ? "COMPLETED"
                : "IN_PROGRESS",
            sessionProtocolKey: "SBKB_INTEGRATION_V1",
            concepts: [
              {
                id: conceptId,
                label,
                positionX: scenario === "skip-refused" && undone() ? 220 : 170,
                positionY: 150,
                createdAt: now,
                updatedAt: now,
              },
              {
                id: secondConceptId,
                label: secondLabel,
                positionX: 520,
                positionY: 290,
                createdAt: now,
                updatedAt: now,
              },
            ],
            links: [link],
            ...(graphCase || receiptCase ? graph : {}),
            kitDefinitionName: paletteFixture ? "人工キット" : null,
            kitLinks: paletteFixture
              ? [
                  {
                    kitLinkItemId: id(12),
                    label: "人工の関係語",
                    used: false,
                  },
                ]
              : [],
            kitConcepts: paletteFixture
              ? [
                  {
                    kitConceptItemId: id(13),
                    label: "人工の部品",
                    imported: false,
                  },
                ]
              : [],
            availableKitDefinitions: noKit
              ? [{ id: kitId, name: "人工キット" }]
              : [],
          });
          const signature = () =>
            JSON.stringify([
              mapId,
              kitId,
              [
                [conceptId, label],
                [secondConceptId, secondLabel],
              ],
              [[linkId, linkLabel, conceptId, secondConceptId]],
            ]);
          const json = (route: Route, value: unknown, status = 200) =>
            route.fulfill({ status, json: value });
          await page.route("**/api/**", async (route) => {
            const request = route.request();
            const path = new URL(request.url()).pathname;
            if (
              (isLockCase ||
                receiptCase ||
                consistency ||
                needsVerification ||
                (pending && submitAttempts > 0)) &&
              request.method() !== "GET" &&
              /^\/api\/(concepts|links|maps)\//.test(path) &&
              !path.endsWith("/submit") &&
              !path.endsWith("/undo-redo")
            )
              mapWrites.push(path);
            const mine = "/api/maps/" + mapId;
            // Count requests at ingress, including refusals before the submit route.
            const submittingMap = path === mine + "/submit";
            if (submittingMap) {
              assert.equal(request.method(), "POST");
              submitAttempts++;
              keys.add(request.headers()["idempotency-key"] ?? "");
            }
            if (
              (finalCase || syncCase) &&
              ((request.method() !== "GET" &&
                /^\/api\/(concepts|links|maps|session-stages)\//.test(path)) ||
                path.endsWith("/kit-feedback"))
            )
              changes.push(request.method() + " " + path);

            if (
              staleTest &&
              request.headers()["x-experiment-generation"] === "1"
            ) {
              if (
                scenario === "stale-old-generation" &&
                path.endsWith("/access") &&
                !delayedRead
              ) {
                delayedRead = true;
                held.resolve();
                await release.promise;
                return json(route, { error: "experiment_client_stale" }, 409);
              }
              if (
                (scenario === "stale-recheck" &&
                  submitAttempts &&
                  path === mine) ||
                (scenario === "stale-submit" && path.endsWith("/submit")) ||
                (scenario === "stale-feedback" &&
                  path.endsWith("/kit-feedback"))
              )
                stale = true;
              if (
                stale &&
                /^\/api\/(maps|links|concepts|sessions|session-stages)\//.test(
                  path,
                )
              )
                return json(route, { error: "experiment_client_stale" }, 409);
            }
            if (
              graphCase ||
              (receiptCase &&
                path ===
                  "/api/sessions/" + sessionId + "/completed-maps/INTEGRATION")
            ) {
              if (syncCase && !submitted) {
                if (path === mine && offline) {
                  failedGraphReads++;
                  return json(route, { error: "map_read_failed" }, 503);
                }
                if (
                  path === mine &&
                  waitForLinkRead &&
                  heldReads < positionAttempts
                ) {
                  const snapshot = structuredClone(map());
                  const first = heldReads++ === 0;
                  held.resolve();
                  await (first ? release : releaseHistory).promise;
                  return json(route, snapshot);
                }
                if (
                  path === lostName &&
                  request.method() === "PATCH" &&
                  nameAttempts < 2
                ) {
                  const key = request.headers()["idempotency-key"];
                  assert.ok(key);
                  nameKeys.add(key);
                  if (++nameAttempts === 1) {
                    const target =
                      scenario === "sync-concept-label-lost"
                        ? graph.concepts[0]
                        : graph.links[0];
                    target.label = request.postDataJSON().label;
                  }
                  offline = true;
                  return route.abort("connectionreset");
                }
                if (
                  path === "/api/concepts/" + conceptId + "/label" &&
                  request.method() === "PATCH"
                ) {
                  graph.concepts[0].label = request.postDataJSON().label;
                  edits++;
                  return json(route, graph.concepts[0]);
                }
                const movingLink =
                  path === "/api/links/" + linkId + "/position";
                if (
                  request.method() === "PATCH" &&
                  (movingLink ||
                    path === "/api/concepts/" + conceptId + "/position")
                ) {
                  positionAttempts++;
                  const key = request.headers()["idempotency-key"];
                  assert.ok(key);
                  const first = !moveKeys.has(key);
                  moveKeys.add(key);
                  if (
                    rejectPosition ||
                    (generationRace && positionAttempts === 1)
                  ) {
                    offline = rejectPosition;
                    return json(
                      route,
                      {
                        error: movingLink
                          ? "invalid_link_position"
                          : "invalid_position",
                      },
                      400,
                    );
                  }
                  if (first) {
                    const body = request.postDataJSON();
                    if (movingLink) {
                      const { labelPositionX, labelPositionY } = body;
                      Object.assign(graph.links[0], {
                        labelPositionX,
                        labelPositionY,
                      });
                    } else {
                      const { positionX, positionY } = body;
                      Object.assign(graph.concepts[0], {
                        positionX,
                        positionY,
                      });
                    }
                    appliedMoves++;
                  }
                  offline = brokenRead;
                  if (lostPosition) return route.abort("connectionreset");
                  return json(
                    route,
                    movingLink ? graph.links[0] : graph.concepts[0],
                  );
                }
                if (submittingMap) {
                  if (offline)
                    return json(route, { error: "unavailable" }, 503);
                  submittedGraphs.push(structuredClone(graph));
                  commit();
                  if (scenario === "sync-receipt")
                    return route.abort("connectionreset");
                  return json(route, {
                    id: mapId,
                    type,
                    status: "SUBMITTED",
                    submittedAt: now,
                    activityLogSaved: true,
                  });
                }
              }
              if (scenario === "sync-receipt" && submittingMap && submitted) {
                assert.equal(submitAttempts, 2);
                assert.equal(keys.size, 1);
                return json(
                  route,
                  {
                    error: "operation_already_committed",
                    operationCommitted: true,
                    operationOutcome: "SUCCESS",
                  },
                  409,
                );
              }
              if (
                path ===
                "/api/sessions/" + sessionId + "/completed-maps/INTEGRATION"
              ) {
                if (!completed || !submittedGraphs.length)
                  return json(route, { error: "not_found" }, 404);
                if (blockCompletedRead) {
                  failedRead = true;
                  return json(
                    route,
                    { error: "completed_map_unavailable" },
                    503,
                  );
                }
                const snapshot = submittedGraphs[0];
                return json(route, {
                  mapId,
                  mapType: type,
                  concepts: snapshot.concepts.map(
                    ({ id, mapId, label, positionX, positionY }) => ({
                      id,
                      mapId,
                      label,
                      positionX,
                      positionY,
                      mergedIntoConceptId: null,
                    }),
                  ),
                  links: snapshot.links.map(
                    ({
                      id,
                      mapId,
                      label,
                      sourceConceptId,
                      targetConceptId,
                      labelPositionX,
                      labelPositionY,
                    }) => ({
                      id,
                      mapId,
                      label,
                      sourceConceptId,
                      targetConceptId,
                      labelPositionX,
                      labelPositionY,
                    }),
                  ),
                });
              }
              if (historyReadFailed && path === mine && historyActions.length) {
                held.resolve();
                await release.promise;
                return json(route, { error: "not_found" }, 404);
              }
              if (syncCase && submitted && path === mine) hiddenReads++;
              if (submitted && path.startsWith("/api/maps/"))
                return json(route, { error: "not_found" }, 404);
              if (
                historyMerge &&
                path === mine &&
                historyActions.length &&
                !delayedRead
              ) {
                delayedRead = true;
                const snapshot = structuredClone(map());
                held.resolve();
                await releaseHistory.promise;
                return json(route, snapshot);
              }
              if (
                path === mine + "/concepts/merge" &&
                request.method() === "POST"
              ) {
                const input = request.postDataJSON();
                assert.deepEqual(input.conceptIds, [conceptId, thirdId]);
                assert.equal(input.label, mergeLabel);
                // Match the real merge endpoint: midpoint, remap only the affected end.
                const [left, target, right] = graph.concepts;
                const merged = {
                  ...left,
                  id: mergedId,
                  label: input.label,
                  isMergeResult: true,
                  positionX: (left.positionX + right.positionX) / 2,
                  positionY: (left.positionY + right.positionY) / 2,
                  provenance: [left, right].map((c) => ({
                    targetConceptId: mergedId,
                    sourceConceptId: c.id,
                    relationType: "MERGED_FROM",
                  })),
                };
                graph = {
                  concepts: [merged, target],
                  links: [{ ...graph.links[0], sourceConceptId: mergedId }],
                };
                const reply = {
                  concept: graph.concepts[0],
                  mergedConceptIds: input.conceptIds,
                  incidentLinks: graph.links,
                };
                held.resolve();
                if (scenario === "deadline-sync-merge") offline = true;
                else await release.promise;
                return json(route, reply, 201);
              }
              if (
                path === "/api/concepts/" + conceptId + "/position" &&
                request.method() === "PATCH"
              ) {
                const { positionX, positionY } = request.postDataJSON();
                Object.assign(graph.concepts[0], { positionX, positionY });
                held.resolve();
                await release.promise;
                return json(route, graph.concepts[0]);
              }
              if (
                path === "/api/links/" + linkId + "/position" &&
                request.method() === "PATCH"
              ) {
                const { labelPositionX, labelPositionY } =
                  request.postDataJSON();
                Object.assign(graph.links[0], {
                  labelPositionX,
                  labelPositionY,
                });
                held.resolve();
                await release.promise;
                return json(route, graph.links[0]);
              }
              if (path === "/api/concepts/" + mergedId + "/merge-release" && request.method() === "GET") {
                return json(route, { revision: "synthetic",
                  sources: graphFixture(now).concepts.slice(0, 2).map(({ id, label }) => ({ id, label })), choices: [] });
              }
              if (
                path === "/api/concepts/" + mergedId &&
                request.method() === "DELETE"
              ) {
                assert.deepEqual(request.postDataJSON().mergeRelease, { revision: "synthetic", assignments: [] });
                graph = graphFixture(now);
                held.resolve();
                await release.promise;
                return json(route, {
                  id: mergedId,
                  mapId,
                  mergeReleased: true,
                });
              }
            }
            if (path === "/api/me")
              return json(route, {
                role: "learner",
                sessionId,
                protocolKey: "SBKB_INTEGRATION_V1",
                flowAvailable: true,
                runState: "RUNNING",
              });
            if (path === "/api/experiment-client/claim")
              return json(route, {
                clientId: id(7),
                ownership: "OWNED",
                deviceGeneration: 1,
              });
            if (path === "/api/experiment-material")
              return json(route, {
                sbInstructions: "人工の課題説明",
                kbInstructions: "人工の課題説明",
                integrationInstructions: "人工の課題説明",
              });
            if (
              path ===
              "/api/session-stages/" + stageId + "/skip-rehearsal-kb"
            ) {
              skipAttempts++;
              assert.equal(request.method(), "POST");
              const requestKey = request.postDataJSON().requestKey;
              const transportKey = request.headers()["idempotency-key"];
              assert.ok(requestKey && transportKey);
              skipKeys.add(transportKey);
              skipRequests.add(requestKey);
              if (scenario === "skip-late") skipped = true;
              held.resolve();
              if (scenario === "skip-generation" && skipAttempts === 2)
                await releaseHistory.promise;
              else await release.promise;
              if (scenario === "skip-late")
                return json(route, { logSaved: true });
              if (scenario === "skip-disconnect")
                return route.abort("connectionreset");
              if (scenario !== "skip-success")
                return json(route, { error: "not_found" }, 404);
              skipped = true;
              return json(route, { logSaved: true });
            }
            if (
              skipped &&
              path === "/api/session-stages/" + integrationStage + "/start"
            ) {
              startedIntegration = true;
              return json(route, { logSaved: true });
            }
            if (
              integration &&
              path === "/api/session-stages/" + stageId + "/integration-map"
            )
              return json(route, { id: mapId, kitDefinitionId: kitId });
            if (
              startedIntegration &&
              path ===
                "/api/session-stages/" + integrationStage + "/integration-map"
            )
              return json(route, { id: otherMapId, kitDefinitionId: kitId });
            if (startedIntegration && path === "/api/maps/" + otherMapId)
              return json(route, {
                ...map(),
                id: otherMapId,
                sessionStageId: integrationStage,
                type: "INTEGRATION",
                concepts: [
                  { ...map().concepts[0], id: id(33), label: otherMapLabel },
                ],
                links: [],
              });
            if (path === "/api/sessions/" + sessionId + "/flow") {
              flowReads++;
              const first = initial && flowReads === 1;
              if (first) {
                held.resolve();
                await release.promise;
                if (
                  scenario === "initial-manual" ||
                  scenario === "initial-timed" ||
                  scenario === "initial-auto"
                ) {
                  submitted = true;
                  automatic = scenario === "initial-auto";
                }
              }
              const stages = sessionStages(
                type,
                submitted || skipped,
                completed,
                now,
              );
              if (stages.currentStage && !submitted && !skipped) {
                stages.currentStage.mapId = activeMap;
                if (first && scenario === "initial-other-stage")
                  stages.currentStage.id = id(18);
                if (first && scenario === "initial-other-map")
                  stages.currentStage.mapId = otherMapId;
              }
              if (first && scenario === "initial-no-id" && stages.currentStage)
                stages.currentStage.mapId = null; // Also the entry in stages.stages.
              if (startedIntegration && stages.currentStage) {
                stages.currentStage.status = "IN_PROGRESS";
                stages.currentStage.mapId = otherMapId;
                stages.currentStage.startedAt = now;
              }
              const otherSubmission =
                first &&
                [
                  "initial-other-map",
                  "initial-other-stage",
                  "initial-generation",
                  "initial-navigation",
                ].includes(scenario);
              return json(route, {
                session: {
                  id: sessionId,
                  status: completed ? "COMPLETED" : "IN_PROGRESS",
                  startedAt: now,
                  protocolKey: "SBKB_INTEGRATION_V1",
                  integrationDeadlineMode: hasDeadline
                    ? "timed"
                    : "manual_only",
                  groupActivitySeconds: duration,
                },
                ...stages,
                canSkipKitBuild: type === "KB" && !submitted && !skipped,
                kitBuildSkipped: skipped,
                currentMapSubmitted:
                  otherSubmission || (integration && submitted && !completed),
                currentIntegrationMapExists:
                  startedIntegration || (integration && !completed),
                currentMapAutoSubmittedAt:
                  (automatic && !completed) ||
                  (first && scenario === "initial-contradiction")
                    ? deadline
                    : null,
                serverNow: automatic ? deadline : now,
              });
            }
            if (path === "/api/session-stages/" + stageId + "/complete") {
              completionRequests++;
              if (
                !integration ||
                !submitted ||
                completed ||
                request.method() !== "POST"
              )
                return json(route, { error: "unexpected_completion" }, 409);
              completed = true;
              return json(route, { logSaved: true });
            }
            if (path === "/api/sessions/" + sessionId + "/completed-maps") {
              return json(route, {
                maps: types.map((mapType) => ({
                  mapType,
                  status: "submitted",
                })),
              });
            }
            if (submittingMap) {
              if (holdFinal && submitAttempts === 1) {
                held.resolve();
                await release.promise;
              }
              if (resubmitting) {
                commit();
                return json(route, {
                  id: mapId,
                  type,
                  status: "SUBMITTED",
                  submittedAt: now,
                });
              }
              if (replay && submitAttempts === 1) {
                switch (scenario) {
                  case "lost-receipt-submitted":
                  case "lost-receipt-404":
                  case "lost-receipt-503":
                  case "lost-receipt-offline":
                    // Make the submitted snapshot distinguishable from the pre-submit UI.
                    graph.concepts[0].positionX = 238;
                    commit();
                }
                return route.abort("connectionreset");
              }
              if (replay)
                return json(
                  route,
                  { error: "operation_receipt_unavailable" },
                  503,
                );
              switch (scenario) {
                case "history-undo-merge":
                case "history-redo-merge":
                  submittedGraphs.push(structuredClone(graph));
                  commit();
                  return json(route, {
                    id: mapId,
                    type,
                    status: "SUBMITTED",
                    submittedAt: now,
                    activityLogSaved: true,
                  });
                case "success":
                  commit();
                  return json(route, {
                    id: mapId,
                    type,
                    status: "SUBMITTED",
                    submittedAt: now,
                    activityLogSaved: true,
                  });
                case "already-submitted":
                  submitted = true; // Another authoritative request already submitted it.
                  return json(
                    route,
                    {
                      error: "map_already_submitted",
                      message: "このマップは既に提出済みです。",
                      type,
                      submittedAt: now,
                    },
                    409,
                  );
                case "pending-rejected":
                  await release.promise;
                  return json(
                    route,
                    {
                      error: "idempotency_conflict",
                      operationCommitted: false,
                    },
                    409,
                  );
                case "history-unavailable":
                case "history-read-failed":
                case "history-submitted":
                  return json(route, { error: "map_history_unavailable" }, 409);
                case "deadline-draft":
                case "deadline-history":
                case "foreign-session":
                case "changed-generation":
                case "stale-recheck":
                case "key-conflict":
                case "reload-failed":
                  return json(
                    route,
                    {
                      error: "idempotency_conflict",
                      operationCommitted: false,
                    },
                    409,
                  );
                case "unknown-409":
                  return json(
                    route,
                    { error: "synthetic_unknown_conflict" },
                    409,
                  );
                case "unknown-unreadable":
                case "receipt-unknown":
                  return json(
                    route,
                    {
                      error: "operation_already_committed",
                      operationCommitted: null,
                      operationOutcome: "UNKNOWN",
                      logSaved: null,
                      message:
                        "この要求の処理記録があります。セッション画面を再読み込みして結果を確認してください。",
                    },
                    409,
                  );
                case "late-success":
                  lateRequest.resolve();
                  await lateResponse.promise;
                  return json(route, {
                    ...map(),
                    status: "SUBMITTED",
                    submittedAt: now,
                  });
                case "receipt-without-refresh":
                  commit();
                  // The existing receipt can prove submission even if the map read fails.
                  return json(
                    route,
                    {
                      error: "operation_already_committed",
                      operationCommitted: true,
                      operationOutcome: "SUCCESS",
                    },
                    409,
                  );
                case "contradictory-receipt":
                  return json(
                    route,
                    {
                      error: "operation_already_committed",
                      operationCommitted: true,
                      operationOutcome: "SUCCESS",
                    },
                    409,
                  );
                case "lost-inactive":
                case "lost-committed":
                  commit();
                  return route.abort("connectionreset");
                case "lost-hidden-draft":
                case "lost-draft":
                  return route.abort("connectionreset");
                case "non-json-409":
                  return route.fulfill({
                    status: 409,
                    contentType: "text/html",
                    body: "<p>Synthetic proxy error</p>",
                  });
                case "service-unavailable":
                  return json(route, { error: "service_unavailable" }, 503);
                case "server-500-unreadable":
                case "server-500":
                  return json(
                    route,
                    {
                      error: "map_submit_failed",
                      message: "Mapを提出できませんでした。",
                    },
                    500,
                  );
                case "receipt-unavailable":
                  return json(
                    route,
                    { error: "operation_receipt_unavailable" },
                    503,
                  );
                case "disconnect":
                  return route.abort("internetdisconnected");
              }
            }
            if (
              (scenario === "late-success" ||
                scenario === "initial-navigation") &&
              path === "/api/maps/" + otherMapId
            ) {
              activeMap = otherMapId;
              const otherMap = map();
              return json(route, {
                ...otherMap,
                id: otherMapId,
                concepts: [{ ...otherMap.concepts[0], label: otherMapLabel }],
                links: [],
              });
            }
            if (path === "/api/maps/" + mapId) {
              if (submitAttempts) postSubmitReads++;
              if (submitAttempts && !recheckResults.length) {
                if (scenario === "lost-receipt-404") {
                  recheckResults.push("404");
                  return json(route, { error: "not_found" }, 404);
                }
                if (scenario === "lost-receipt-offline") {
                  recheckResults.push("offline");
                  return route.abort("connectionreset");
                }
                if (
                  [
                    "lost-receipt-503",
                    "lost-receipt-resume",
                    "server-500-unreadable",
                    "unknown-unreadable",
                  ].includes(scenario)
                ) {
                  recheckResults.push("503");
                  return json(route, { error: "map_read_failed" }, 503);
                }
              }
              if (
                submitAttempts &&
                (scenario === "reload-failed" ||
                  scenario === "history-read-failed" ||
                  scenario === "receipt-without-refresh") &&
                !recheckFailed
              ) {
                recheckFailed = true;
                recheckResults.push("503");
                return json(
                  route,
                  { error: "synthetic_map_read_failure" },
                  503,
                );
              }
              if (inaccessible && submitAttempts && !hiddenReads) {
                hiddenReads++;
                return json(route, { error: "not_found" }, 404);
              }
              if (
                submitAttempts &&
                !delayedRead &&
                (deadlineLoss ||
                  scenario === "deadline-draft" ||
                  scenario === "changed-generation")
              ) {
                const snapshot = structuredClone(map());
                snapshot.concepts[0].label = "人工の古い下書き";
                delayedRead = true;
                await release.promise;
                successfulRechecks++;
                recheckResults.push("DRAFT");
                return json(route, snapshot);
              }
              if (submitAttempts && scenario === "history-submitted")
                submitted = true;
              if (
                submitAttempts &&
                scenario === "foreign-session" &&
                !foreignRead
              ) {
                foreignRead = true;
                return json(route, {
                  ...map(),
                  sessionId: id(14),
                  status: "SUBMITTED",
                  submittedAt: now,
                });
              }
              if (
                historyCase &&
                historyActions.length &&
                !heldHistory &&
                !delayedRead
              ) {
                const snapshot = map();
                snapshot.concepts[0].label = "遅延した履歴の下書き";
                delayedRead = true;
                held.resolve();
                await release.promise;
                return json(route, snapshot);
              }
              if (submitAttempts) {
                successfulRechecks++;
                recheckResults.push(map().status);
              }
              return json(route, map());
            }
            if (path === "/api/concepts/" + conceptId + "/label") {
              assert.equal(submitted, false);
              label = request.postDataJSON().label;
              edits++;
              return json(route, { ...map().concepts[0], mapId });
            }
            if (path.endsWith("/kit-graph-signature")) {
              if (holdKitCheck && feedbackAttempts === 1)
                await releaseKitSignature.promise;
              return json(route, { mapSignature: signature() });
            }
            if (path.endsWith("/kit-feedback")) {
              feedbackAttempts++;
              if (holdKitCheck && feedbackAttempts === 1)
                await releaseKitResult.promise;
              if (
                scenario === "feedback-generation" &&
                feedbackAttempts === 1
              ) {
                held.resolve();
                await release.promise;
                return json(route, { error: "not_found" }, 404);
              }
              return json(route, {
                configurationComplete: true,
                matched: true,
                message: "人工の一致結果",
                concepts: { matched: 2, total: 2 },
                relations: { matched: 1, total: 1 },
                linkResults: [{ linkId, matched: true }],
                mapSignature: signature(),
                logSaved: null,
              });
            }
            if (path.endsWith("/undo-redo")) {
              if (request.method() === "POST") {
                historyActions.push(request.postDataJSON().action);
                if (syncHistory) {
                  if (type === "PRIOR" && undone()) graph.links = [];
                  else graph.concepts[0].positionX = undone() ? 100 : 220;
                  offline = true;
                }
                if (historyMerge || historyReadFailed)
                  graph.concepts[0].positionX = undone() ? 220 : 120;
                if (scenario === "skip-refused") await releaseHistory.promise;
                return json(route, { state: historyState() });
              }
              historyReads++;
              if (holdLabelHistory && edits === 1) await releaseHistory.promise;
              if (heldHistory && historyActions.length && !delayedRead) {
                delayedRead = true;
                held.resolve();
                await release.promise;
                return json(route, {
                  ...historyState(),
                  reason: "古い履歴の案内",
                });
              }
              if (
                scenario === "deadline-history" &&
                successfulRechecks &&
                !delayedRead
              ) {
                delayedRead = true;
                await release.promise;
              }
              return json(route, historyState());
            }
            if (path.endsWith("/access")) {
              if (scenario === "access-generation" && !delayedRead) {
                delayedRead = true;
                held.resolve();
                await release.promise;
                return json(route, { error: "not_found" }, 404);
              }
              if (accessStatus !== 200)
                return json(route, { error: "not_found" }, accessStatus);
              if (submitted && (timed || scenario === "lost-inactive"))
                return json(route, { error: "not_found" }, 404);
              return json(route, { access: "ALLOWED" });
            }
            if (path.endsWith("/events"))
              return json(route, {
                logSaved: true,
                eventId: id(8),
                sequenceNumber: "1",
              });
            return json(route, {});
          });

          const initialRequest = initial
            ? page.waitForRequest((req) => req.url().endsWith("/flow"), {
                timeout: 40000,
              })
            : undefined;
          if (initial)
            await page.addInitScript(() => {
              const watch = new MutationObserver((records) => {
                for (const record of records)
                  for (const child of record.addedNodes)
                    if (
                      child instanceof Element &&
                      (child.matches(".map-editor-submit-button:enabled") ||
                        child.querySelector(
                          ".map-editor-submit-button:enabled",
                        ))
                    )
                      document.documentElement.dataset.editorOpened = "yes";
              });
              watch.observe(document, { subtree: true, childList: true });
            });
          await page.goto(new URL("/maps/" + mapId, origin).href, {
            waitUntil: "domcontentloaded",
            timeout: 45000,
          });
          const submit = page.getByRole("button", {
            name: "最終提出",
            exact: true,
          });
          const node = page.locator(`[data-concept-id="${conceptId}"]`);
          const preview = page.locator(".kit-feedback-check-button").first();
          const guidance = page.locator("#kb-submission-guidance");
          const skipInput = page.getByLabel("操作コード", { exact: true });
          const undo = page.getByRole("button", {
            name: "元に戻す",
            exact: true,
          });
          const redo = page.getByRole("button", {
            name: "やり直す",
            exact: true,
          });
          const skipConfirm = page.getByRole("button", {
            name: "確認へ進む",
            exact: true,
          });
          const signalFocus = () =>
            page.evaluate(() => {
              window.dispatchEvent(new Event("focus"));
            });
          async function currentDenial(code: number) {
            accessStatus = code;
            const denied = page.waitForResponse(
              (r) => r.url().endsWith("/access") && r.status() === code,
            );
            await signalFocus();
            await denied;
            await page.waitForURL("**/sessions/" + sessionId);
            await page
              .getByRole("heading", {
                name: type === "PRIOR" ? "Scratch-Build" : "Kit-Build",
                exact: true,
              })
              .waitFor();
            assert.equal(await node.count(), 0);
            checks.denied = code;
          }
          if (graphCase) {
            page.on("dialog", (dialog) => dialog.accept());
            await submit.waitFor({ timeout: 40000 });
            const canvas = page.locator(".map-editor-workspace");
            const save = page.locator(".map-editor-save-status");
            const mergePath = "/api/maps/" + mapId + "/concepts/merge";
            const mergeForm = page.locator(".integration-concept-merge-form");
            const expectedChanges: string[] = [];
            const priorGraph = graphFixture(
              now,
              scenario !== "deadline-save-release",
            );
            if (syncCase && !integration) priorGraph.concepts.pop();
            await compareRenderedGraph(canvas, priorGraph);
            let expected = graphFixture(now, false);
            if (syncCase) {
              const resource = "/api/maps/" + mapId;
              const labelPath = "/api/concepts/" + conceptId + "/label";
              const linkPath = "/api/links/" + linkId + "/position";
              const conceptPath = "/api/concepts/" + conceptId + "/position";
              const checkKB = async () => {
                await preview.click();
                await guidance.filter({ hasText: "確認結果：一致" }).waitFor();
                expectedChanges.push("GET " + resource + "/kit-feedback");
              };
              const verifyLock = async () => {
                const lockedNode = autoMerge
                  ? canvas.locator('[data-concept-id="' + mergedId + '"]')
                  : node;
                assert.equal(await lockedNode.getAttribute("tabindex"), null);
                await tryLockedTarget(page, lockedNode);
                await page.keyboard.press("Tab");
                await page.keyboard.press("Enter");
                await page.keyboard.press("Control+z");
                await page.keyboard.press("Control+Shift+z");
                await afterRender(page);
                assert.equal(
                  await page.locator(".map-editor-drawer").count(),
                  0,
                );
                await tryDisabledControl(page, submit);
                if (type === "KB") await tryDisabledControl(page, preview);
                assert.equal(
                  await page
                    .locator(
                      ".map-editor-tools button:enabled, .link-connector-handle:enabled, .map-editor-history-actions button:enabled, .integration-concept-merge-form select:enabled",
                    )
                    .count(),
                  0,
                );
                await afterRender(page);
                assert.deepEqual(changes, expectedChanges);
                assert.equal(submitAttempts, 0);
              };
              const heldRead = () =>
                page.waitForRequest(
                  (r) =>
                    new URL(r.url()).pathname === resource &&
                    r.method() === "GET",
                );
              const rename = async () => {
                const newLabel = "人工確認用の新しい概念名";
                const availablePart = page.locator(
                  ".kit-palette-part.is-concept",
                );
                if (holdLabelHistory) {
                  const materials = page.locator(".learner-board [data-opens=materials]");
                  if (await materials.count() && await materials.getAttribute("aria-expanded") !== "true") {
                    await materials.click();
                  }
                  await page
                    .getByRole("button", { name: "キット一覧", exact: true })
                    .click();
                  await availablePart.waitFor();
                  assert.ok(await availablePart.isEnabled());
                }
                assert.equal(await node.getAttribute("tabindex"), "0");
                // Reach the concept from its actual keyboard predecessor, then submit the form with Enter.
                await node.focus();
                await page.keyboard.press("Shift+Tab");
                await page.keyboard.press("Tab");
                assert.ok(
                  await node.evaluate((el) => el === document.activeElement),
                );
                await page.keyboard.press("Enter");
                const field = page.getByLabel("概念名", { exact: true });
                await field.fill(newLabel);
                if (holdLabelHistory) {
                  await page.keyboard.press("Control+Alt+k");
                  assert.equal(await page.getByLabel("操作コード", { exact: true }).count(), 0);
                  assert.equal(await field.inputValue(), newLabel);
                  const commandOrigin = field.locator("xpath=ancestor::form").locator("button[type=submit]");
                  await commandOrigin.focus();
                  await page.keyboard.press("Control+Alt+k");
                  const command = page.getByLabel("操作コード", { exact: true });
                  await command.fill("switch-code");
                  await command.press("Enter");
                  await page.locator(".learner-commands [role=alert]").filter({hasText: "編集中"}).waitFor();
                  await command.press("Escape");
                  assert.equal(await field.inputValue(), newLabel);
                  assert.ok(await commandOrigin.evaluate(el => document.activeElement === el));
                  await field.focus();
                  assert.ok(await field.evaluate(el => document.activeElement === el));
                }
                const updated = page.waitForResponse((r) =>
                  r.url().endsWith(labelPath),
                );
                const metadata = holdLabelHistory
                  ? page.waitForRequest(
                      (r) =>
                        r.method() === "GET" && r.url().endsWith("/undo-redo"),
                    )
                  : null;
                await field.press("Enter");
                assert.equal((await updated).status(), 200);
                if (metadata) {
                  const read = await metadata;
                  await afterRender(page);
                  assert.match(await save.innerText(), /保存中/);
                  assert.ok(await availablePart.isDisabled());
                  assert.ok(await submit.isDisabled());
                  assert.ok(await field.isVisible());
                  assert.equal(await field.inputValue(), newLabel);
                  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
                  await page.keyboard.press("Control+Alt+k");
                  const savingCommand = page.getByLabel("操作コード", { exact: true });
                  await savingCommand.fill("skip-kb");
                  assert.ok(await skipConfirm.isDisabled());
                  for (const operation of ["skip-practice", "switch-code"]) {
                    await savingCommand.fill(operation);
                    await savingCommand.press("Enter");
                    await page.locator(".learner-commands [role=alert]").getByText("処理中です。完了してからもう一度お試しください。", { exact: true }).waitFor();
                    assert.equal(await page.getByRole("dialog", { name: "操作練習をスキップしますか？" }).count(), 0);
                  }
                  await savingCommand.press("Escape");
                  assert.equal(await field.inputValue(), newLabel);
                  releaseHistory.resolve();
                  assert.equal((await read.response())?.status(), 200);
                  await node.filter({ hasText: newLabel }).waitFor();
                  assert.ok(await availablePart.isEnabled());
                  checks.kitReadyWithNewLabel = true;
                }
                await field.waitFor({ state: "hidden" });
                await save.filter({ hasText: "保存済み" }).waitFor();
                expectedChanges.push("PATCH " + labelPath);
                expected.concepts[0].label = newLabel;
                assert.equal(edits, 1);
              };
              expected = priorGraph;
              if (type === "KB") await checkKB();
              assert.ok(await submit.isEnabled());
              const autoMerge = scenario === "deadline-sync-merge";
              const order = waitForLinkRead || scenario === "sync-link-control";
              const needResume = brokenRead && !rejectPosition;
              if (lostName) {
                const concept = scenario === "sync-concept-label-lost";
                const input = "入力保持の人工名";
                if (concept) await node.press("Enter");
                else await canvas.locator(".link-connector-label").click();
                const field = page.locator(
                  concept
                    ? "#map-editor-concept-edit-label"
                    : "#map-editor-link-edit-label",
                );
                await field.fill(input);
                await field.press("Enter");
                await save.filter({ hasText: "反映未確認" }).waitFor();
                assert.ok(await field.isVisible());
                assert.ok(await field.isDisabled());
                assert.equal(await field.inputValue(), input);
                assert.doesNotMatch(
                  await page.locator("body").innerText(),
                  /Failed to fetch/,
                );
                assert.equal(nameAttempts, 2);
                assert.equal(nameKeys.size, 1);
                expectedChanges.push("PATCH " + lostName, "PATCH " + lostName);
                (concept ? expected.concepts[0] : expected.links[0]).label =
                  input;
                await tryDisabledControl(page, submit);
                assert.deepEqual(changes, expectedChanges);
                // Closing an open concept form records a cancellation, not a graph write.
                const cancelPath =
                  resource +
                  "/operation-cancellations/EDIT_CONCEPT/" +
                  conceptId;
                const close = concept
                  ? page.waitForResponse((r) => r.url().endsWith(cancelPath))
                  : null;
                await page
                  .getByRole("button", { name: "編集欄を閉じる", exact: true })
                  .click();
                if (close) {
                  assert.ok((await close).ok());
                  expectedChanges.push("POST " + cancelPath);
                }
                checks.retainedName = true;
              } else if (syncHistory) {
                const isUndo = scenario === "sync-undo";
                const action = isUndo ? "UNDO" : "REDO";
                const post = page.waitForResponse(
                  (r) =>
                    r.url().endsWith("/undo-redo") &&
                    r.request().method() === "POST",
                );
                await (isUndo ? undo : redo).click();
                assert.equal((await post).status(), 200);
                expectedChanges.push("POST " + resource + "/undo-redo");
                if (type === "PRIOR" && isUndo) expected.links = [];
                else expected.concepts[0].positionX = isUndo ? 100 : 220;
                assert.deepEqual(historyActions, [action]);
              } else if (autoMerge) {
                const post = page.waitForResponse((r) =>
                  r.url().endsWith(mergePath),
                );
                await (await prepareMerge(page)).click();
                assert.equal((await post).status(), 201);
                expectedChanges.push("POST " + mergePath);
                expected = graphFixture(now, false);
              } else {
                const movingLink = order || scenario.startsWith("sync-link-");
                const part = movingLink
                  ? canvas.locator(".link-connector-label")
                  : node;
                const path = movingLink ? linkPath : conceptPath;
                const delayed = waitForLinkRead ? heldRead() : undefined;
                const sent = page.waitForRequest((r) => r.url().endsWith(path));
                await dragRight(page, part);
                await sent;
                expectedChanges.push("PATCH " + path);
                if (lostPosition) expectedChanges.push("PATCH " + path);
                if (waitForLinkRead) {
                  const old = await delayed!;
                  await held.promise;
                  await save.filter({ hasText: "保存中" }).waitFor();
                  await verifyLock();
                  if (generationRace) {
                    assert.ok(await rebind());
                    await save.filter({ hasText: "保存済み" }).waitFor();
                    await compareRenderedGraph(canvas, priorGraph);
                    const read = heldRead();
                    await dragRight(page, part);
                    const newer = await read;
                    expectedChanges.push("PATCH " + path);
                    release.resolve();
                    await (await old.response())?.finished();
                    await afterRender(page);
                    assert.match(await save.innerText(), /保存中/);
                    await verifyLock();
                    releaseHistory.resolve();
                    assert.equal((await newer.response())?.status(), 200);
                  } else {
                    release.resolve();
                    assert.equal((await old.response())?.status(), 200);
                  }
                }
                if (!rejectPosition) {
                  if (movingLink) expected.links[0].labelPositionX += 68;
                  else expected.concepts[0].positionX += 68;
                }
                if (!needResume) {
                  await save
                    .filter({
                      hasText: rejectPosition ? "移動は未反映" : "保存済み",
                    })
                    .waitFor();
                  assert.ok(await submit.isEnabled());
                  if (rejectPosition) {
                    await page
                      .getByText(/位置を保存できませんでした。移動前/)
                      .waitFor();
                    assert.equal(failedGraphReads, 1);
                    offline = false;
                  }
                  if (lostPosition)
                    await page
                      .getByText(/保存済み位置を確認しました/)
                      .waitFor();
                  if (order || rejectPosition) await rename();
                }
                if (needResume)
                  await save.filter({ hasText: "反映未確認" }).waitFor();
                assert.equal(
                  positionAttempts,
                  lostPosition || generationRace ? 2 : 1,
                );
                assert.equal(moveKeys.size, generationRace ? 2 : 1);
                assert.equal(appliedMoves, rejectPosition ? 0 : 1);
              }
              if (needResume) {
                await save.filter({ hasText: "反映未確認" }).waitFor();
                await page
                  .getByRole("alert")
                  .filter({ hasText: "セッション画面へ戻る" })
                  .waitFor();
                assert.equal(
                  failedGraphReads,
                  syncHistory || scenario === "sync-link-read-failed" ? 2 : 1,
                );
                assert.doesNotMatch(
                  await save.innerText(),
                  /保存済み|提出済み/,
                );
                if (type === "KB") {
                  assert.equal(feedbackAttempts, 1);
                  assert.doesNotMatch(
                    await guidance.innerText(),
                    /最終提出できます|一時提出.*確認できます/,
                  );
                }
                await verifyLock();
                if (!timed) {
                  await page.getByRole("link", { name: /^(?:← )?セッション画面へ戻る$/ }).click();
                  await page.waitForURL("**/sessions/" + sessionId);
                  offline = false;
                  await page
                    .getByRole("button", { name: "続ける", exact: true })
                    .click();
                  expectedChanges.push(
                    "POST /api/session-stages/" + stageId + "/start",
                  );
                  if (integration)
                    expectedChanges.push(
                      "POST /api/session-stages/" +
                        stageId +
                        "/integration-map",
                    );
                  await save.filter({ hasText: "保存済み" }).waitFor();
                  await compareRenderedGraph(canvas, expected);
                  assert.equal(await node.getAttribute("tabindex"), "0");
                  if (type === "KB") {
                    assert.ok(await submit.isDisabled());
                    await checkKB();
                    assert.equal(feedbackAttempts, 2);
                  } else await rename();
                  checks.resumedDraft = true;
                }
              }
              assert.deepEqual(changes, expectedChanges);
              assert.deepEqual(graph, expected);
              if (!needResume || !timed) {
                await compareRenderedGraph(canvas, expected);
                checks.beforeSubmit = structuredClone(expected);
                assert.ok(await submit.isEnabled());
              }
              if (timed) {
                submittedGraphs.push(structuredClone(graph));
                automatic = submitted = true;
                await page.clock.fastForward((duration + 1) * 1000);
                const status = page.locator(".integration-deadline-status");
                await status.filter({ hasText: /^提出済み$/ }).waitFor();
                assert.equal(submitAttempts, 0);
                assert.equal(commits, 0);
                assert.ok((await canvas.isHidden()) === needResume);
                if (needResume)
                  await page
                    .getByText(/最新の提出内容を取得できない/)
                    .waitFor();
                else {
                  await compareRenderedGraph(canvas, expected);
                  assert.ok(
                    await canvas
                      .locator(".concept-canvas.is-read-only")
                      .isVisible(),
                  );
                }
                await page.getByRole("link", { name: /^(?:← )?セッション画面へ戻る$/ }).click();
              } else {
                const receipt = scenario === "sync-receipt";
                const ack = page.waitForResponse((r) =>
                  r.url().endsWith("/submit"),
                );
                await submit.click();
                assert.equal((await ack).status(), receipt ? 409 : 200);
                expectedChanges.push("POST " + resource + "/submit");
                if (receipt) {
                  expectedChanges.push("POST " + resource + "/submit");
                  await page
                    .getByText(/最新の提出内容を取得できない/)
                    .waitFor();
                  assert.equal(hiddenReads, 1);
                  assert.ok(await canvas.isHidden());
                  assert.match(
                    await page
                      .locator(".map-editor-submit-feedback")
                      .innerText(),
                    /すでに提出済み.*最新の状態を取得できません/,
                  );
                  await tryDisabledControl(page, submit);
                  await page.getByRole("link", { name: /^(?:← )?セッション画面へ戻る$/ }).click();
                }
                assert.equal(submitAttempts, receipt ? 2 : 1);
                assert.equal(keys.size, 1);
                assert.ok(!keys.has(""));
                assert.equal(commits, 1);
              }
              assert.deepEqual(submittedGraphs, [expected]);
              assert.equal(completionRequests, 0);
              if (integration) {
                const end = await checkIntegrationEnd(page);
                await end.click();
                await page
                  .getByRole("button", {
                    name: "統合マップを開く",
                    exact: true,
                  })
                  .click();
                const completedMap = page.locator(
                  ".completed-map-list .map-study-preview",
                );
                await compareRenderedGraph(completedMap, expected);
                assert.ok(
                  await completedMap
                    .locator(".concept-canvas.is-read-only")
                    .isVisible(),
                );
                expectedChanges.push(
                  "POST /api/session-stages/" + stageId + "/complete",
                );
                assert.equal(completionRequests, 1);
                checks.completedContent = true;
              } else {
                await page
                  .getByRole("heading", {
                    name: type === "KB" ? "統合マップ" : "Kit-Build",
                    exact: true,
                  })
                  .waitFor();
                assert.equal(completionRequests, 0);
              }
              assert.deepEqual(changes, expectedChanges);
              assert.deepEqual(pageErrors, []);
              results.push({
                type,
                scenario,
                checks,
                changes,
                submitAttempts,
                commits,
                submitted,
                automatic,
                positionAttempts,
                appliedMoves,
                failedGraphReads,
                submittedGraphs,
              });
              passed++;
              console.log(scenarioKey, "PASS");
              continue;
            }
            if (historyMerge) {
              // A valid pending selection ensures that the history lock itself disables the form.
              const merge = await prepareMerge(page);
              const kit = page.locator(".integration-kit-select-form button");
              if (noKit) assert.ok(await kit.isEnabled());
              const action =
                scenario === "history-undo-merge" ? "UNDO" : "REDO";
              const delayed = page.waitForRequest(
                (req) =>
                  req.url().endsWith("/maps/" + mapId) &&
                  historyActions.length === 1,
              );
              await (action === "UNDO" ? undo : redo).click();
              const read = await delayed;
              await held.promise;
              await save.filter({ hasText: "保存中" }).waitFor();
              assert.equal(
                await mergeForm
                  .locator("select:enabled, input:enabled")
                  .count(),
                0,
              );
              await tryDisabledControl(page, merge);
              if (noKit) await tryDisabledControl(page, kit);
              await tryDisabledControl(page, submit);
              await page.keyboard.press("Control+z");
              await afterRender(page);
              expectedChanges.push("POST /api/maps/" + mapId + "/undo-redo");
              assert.deepEqual(changes, expectedChanges);
              releaseHistory.resolve();
              assert.equal((await read.response())?.status(), 200);
              await save.filter({ hasText: "保存済み" }).waitFor();
              priorGraph.concepts[0].positionX = action === "UNDO" ? 220 : 120;
              expected.concepts[0].positionX = action === "UNDO" ? 178 : 128;
              await compareRenderedGraph(canvas, priorGraph);
              assert.ok(await merge.isEnabled());
              if (noKit) assert.ok(await kit.isEnabled());
              assert.ok((await undo.isEnabled()) && (await redo.isEnabled()));
              const post = page.waitForRequest((req) =>
                req.url().endsWith(mergePath),
              );
              await merge.click();
              const mergeRequest = await post;
              await save.filter({ hasText: "保存中" }).waitFor();
              await tryDisabledControl(page, undo);
              await tryDisabledControl(page, redo);
              await tryDisabledControl(page, submit);
              await page.keyboard.press("Control+z");
              await page.keyboard.press("Control+Shift+z");
              await afterRender(page);
              expectedChanges.push("POST " + mergePath);
              assert.deepEqual(changes, expectedChanges);
              release.resolve();
              assert.equal((await mergeRequest.response())?.status(), 201);
              await page
                .locator(".integration-concept-merge-feedback")
                .filter({ hasText: "マージしました" })
                .waitFor();
              await save.filter({ hasText: "保存済み" }).waitFor();
              assert.deepEqual(historyActions, [action]);
              assert.ok(await submit.isEnabled());
              assert.deepEqual(graph, expected);
              await compareRenderedGraph(canvas, expected);
              const ack = page.waitForResponse((r) =>
                r.url().endsWith("/submit"),
              );
              await submit.click();
              assert.equal((await ack).status(), 200);
              expectedChanges.push("POST /api/maps/" + mapId + "/submit");
              assert.equal(submitAttempts, 1);
              assert.equal(keys.size, 1);
              assert.ok(!keys.has(""));
              assert.equal(commits, 1);
            } else {
              const status = page.locator(".integration-deadline-status");
              await status.filter({ hasText: "編集中" }).waitFor();
              const position = scenario === "deadline-save-position",
                movingLink = scenario === "deadline-save-link";
              const unmerge = scenario === "deadline-save-release";
              const path = historyReadFailed
                ? "/api/maps/" + mapId + "/undo-redo"
                : position
                  ? "/api/concepts/" + conceptId + "/position"
                  : movingLink
                    ? "/api/links/" + linkId + "/position"
                    : unmerge
                      ? "/api/concepts/" + mergedId
                      : mergePath;
              const method =
                position || movingLink ? "PATCH" : unmerge ? "DELETE" : "POST";
              const waiting = page.waitForRequest(
                (r) => r.method() === method && r.url().endsWith(path),
              );
              if (historyReadFailed) {
                expected = graphFixture(now);
                expected.concepts[0].positionX = 220;
                await undo.click();
              } else if (position || movingLink) {
                expected = graphFixture(now);
                await dragRight(
                  page,
                  position ? node : canvas.locator(".link-connector-label"),
                );
                if (position) expected.concepts[0].positionX = 238;
                else expected.links[0].labelPositionX += 68;
              } else if (unmerge) {
                expected = graphFixture(now);
                await canvas
                  .locator('[data-concept-id="' + mergedId + '"]')
                  .press("Enter");
                await page
                  .locator(".map-editor-drawer")
                  .getByRole("button", { name: "マージを解除", exact: true })
                  .click();
                await page.getByRole("dialog", { name: "マージを解除", exact: true })
                  .getByRole("button", { name: "解除を確定", exact: true }).click();
              } else {
                await (await prepareMerge(page)).click();
              }
              const delayed = await waiting;
              await held.promise;
              expectedChanges.push(method + " " + path);
              assert.deepEqual(changes, expectedChanges);
              assert.deepEqual(graph, expected);
              assert.ok(await submit.isDisabled());
              submittedGraphs.push(structuredClone(graph));
              if (historyReadFailed) {
                // The server has changed the graph. Both existing reads now fail
                // before the flow check can confirm automatic submission.
                release.resolve();
                await page
                  .getByRole("alert")
                  .filter({ hasText: "履歴操作後のマップを確認できません" })
                  .waitFor();
                assert.equal(await save.innerText(), "反映未確認");
                await tryDisabledControl(page, submit);
                assert.equal(
                  await mergeForm.locator("select:enabled").count(),
                  0,
                );
                assert.equal(await node.getAttribute("tabindex"), null);
                assert.deepEqual(changes, expectedChanges);
              }
              automatic = submitted = true;
              await page.clock.fastForward((duration + 1) * 1000);
              await status.filter({ hasText: /^提出済み$/ }).waitFor();
              const notice = page.getByText(/最新の提出内容を取得できない/);
              assert.ok(
                (await notice.isVisible()) && (await canvas.isHidden()),
              );
              release.resolve();
              const reply = await delayed.response();
              assert.equal(reply?.status(), path === mergePath ? 201 : 200);
              await reply?.finished();
              await afterRender(page);
              assert.ok(
                (await notice.isVisible()) && (await canvas.isHidden()),
              );
              assert.equal(await status.innerText(), "提出済み");
              assert.equal(await submit.count(), 0);
              assert.equal((await undo.count()) + (await redo.count()), 0);
              assert.equal(submitAttempts, 0);
              await page
                .getByRole("link", { name: /セッション画面へ戻る/ })
                .click();
            }
            assert.equal(completionRequests, 0);
            assert.deepEqual(submittedGraphs, [expected]);
            assert.deepEqual(changes, expectedChanges);
            const end = await checkIntegrationEnd(page);
            await end.click();
            const view = page.getByRole("button", {
              name: "統合マップを開く",
              exact: true,
            });
            await view.waitFor();
            assert.equal(completionRequests, 1);
            await view.click();
            if (scenario === "deadline-save-position") {
              await page.getByText(/マップを開けませんでした/).waitFor();
              assert.equal(await page.locator(".concept-canvas").count(), 0);
              assert.ok(failedRead);
              await view.click();
              blockCompletedRead = false;
              await view.click();
            }
            const completedPreview = page.locator(
              ".completed-map-list .map-study-preview",
            );
            await compareRenderedGraph(completedPreview, expected);
            assert.ok(
              await completedPreview
                .locator(".concept-canvas.is-read-only")
                .isVisible(),
            );
            assert.deepEqual(changes, [
              ...expectedChanges,
              "POST /api/session-stages/" + stageId + "/complete",
            ]);
            assert.deepEqual(graph, expected);
            assert.deepEqual(pageErrors, []);
            checks.completedContent = true;
            checks.concepts = expected.concepts.map(
              ({ id, label, positionX, positionY, provenance }) => ({
                id,
                label,
                positionX,
                positionY,
                provenance,
              }),
            );
            checks.links = expected.links.map(
              ({
                id,
                label,
                sourceConceptId,
                targetConceptId,
                labelPositionX,
                labelPositionY,
                provenance,
              }) => ({
                id,
                label,
                sourceConceptId,
                targetConceptId,
                labelPositionX,
                labelPositionY,
                provenance,
              }),
            );
            checks.unsyncedHidden = automatic;
            checks.failedRead = failedRead;
            results.push({
              type,
              scenario,
              submitted,
              automatic,
              checks,
              submitAttempts,
              commits,
              completionRequests,
              changes,
            });
            passed++;
            console.log(scenarioKey, "PASS");
            continue;
          }

          if (staleTest) {
            await submit.waitFor({ timeout: 40000 });
            page.on("dialog", (dialog) => dialog.accept());
            const field = page.getByLabel("概念名", { exact: true });
            const closeDrawer = page.getByRole("button", {
              name: "編集欄を閉じる",
              exact: true,
            });
            const staleMessage = page
              .getByRole("alert")
              .filter({ hasText: "この画面では編集・提出できません" });
            const old = scenario === "stale-old-generation";
            const access = old || scenario === "stale-access";
            const proof = page.waitForResponse(
              (r) =>
                r.status() === 409 &&
                r
                  .url()
                  .endsWith(
                    access
                      ? "/access"
                      : scenario === "stale-recheck"
                        ? "/maps/" + mapId
                        : scenario === "stale-feedback"
                          ? "/kit-feedback"
                          : "/submit",
                  ),
            );
            const input = "保持する人工入力";
            const expectedChanges: string[] = [];
            const prefix = "/api/maps/" + mapId;
            await undo.waitFor();
            assert.ok((await undo.isEnabled()) && (await redo.isEnabled()));
            if (access) {
              if (old) {
                const check = page.waitForRequest((req) =>
                  req.url().endsWith("/access"),
                );
                await signalFocus();
                await check;
                await held.promise;
                assert.ok(await rebind());
              }
              await node.press("Enter");
              await field.fill(input);
              if (old) release.resolve();
              else {
                stale = true;
                await signalFocus();
              }
            } else {
              if (type === "KB") {
                expectedChanges.push("GET " + prefix + "/kit-feedback");
                await preview.click();
              }
              if (scenario !== "stale-feedback") {
                if (type === "KB")
                  await guidance
                    .filter({ hasText: "確認結果：一致" })
                    .waitFor();
                expectedChanges.push("POST " + prefix + "/submit");
                await submit.click();
              }
            }
            const denial = await proof;
            assert.equal(
              denial.request().headers()["x-experiment-generation"],
              "1",
            );
            assert.equal(
              (await denial.json()).error,
              "experiment_client_stale",
            );
            await afterRender(page);
            if (!old) {
              await staleMessage.waitFor();
              assert.match(await staleMessage.innerText(), /研究者に確認/);
              assert.equal(
                await page
                  .locator(
                    ".map-editor-tools button:enabled, .map-editor-history-actions button:enabled, .map-editor-drawer-form button:enabled, .link-connector-handle:enabled, .integration-concept-merge-form select:enabled, .kit-palette-part:enabled, .kit-palette-part[draggable=true]",
                  )
                  .count(),
                0,
              );
              if (integration)
                assert.equal(
                  await page
                    .locator(".integration-concept-merge-form select")
                    .count(),
                  2,
                );
              if (type === "KB") {
                await tryDisabledControl(page, preview);
                const palette = page.locator(".kit-palette-part");
                assert.equal(await palette.count(), 2);
                await tryLockedPaletteDrag(page, palette.first());
                await page.keyboard.press("Control+Alt+k");
                await skipInput.fill("skip-kb");
                assert.ok(await skipConfirm.isDisabled());
                await skipInput.press("Escape");
              }
              await tryDisabledControl(page, submit);
              for (const control of [undo, redo])
                await tryDisabledControl(page, control);
              assert.equal(await node.getAttribute("tabindex"), null);
              await tryLockedTarget(page, node);
              await tryLockedTarget(
                page,
                page.locator(".link-connector-label"),
                2,
              );
              await page.keyboard.press("Enter");
              await page.keyboard.press("Control+z");
              await page.keyboard.press("Control+Shift+z");
              await afterRender(page);
              if (access) {
                assert.equal(await field.inputValue(), input);
                assert.ok(await field.isDisabled());
                await tryDisabledControl(page, closeDrawer);
                await afterRender(page);
                assert.equal(await field.inputValue(), input);
              } else {
                assert.equal(
                  await page
                    .locator(
                      ".map-editor-drawer, .link-connector.is-reconnecting, .map-editor-link-creation-status",
                    )
                    .count(),
                  0,
                );
              }
              assert.equal(await node.innerText(), serverLabel);
              assert.equal(label, serverLabel);
              assert.deepEqual(changes, expectedChanges);
              assert.deepEqual(historyActions, []);
              assert.equal(skipAttempts, 0);
              assert.ok(await rebind());
            }
            await staleMessage.waitFor({ state: "detached" });
            if (access) {
              assert.equal(await field.inputValue(), input);
              assert.ok(await field.isEnabled());
              assert.ok(await closeDrawer.isEnabled());
            } else {
              await node.press("Enter");
              await page.locator(".map-editor-drawer").waitFor();
              if (type !== "KB") await field.fill(input);
            }
            if (type !== "KB") {
              const saved = page.waitForResponse((r) =>
                r.url().endsWith("/concepts/" + conceptId + "/label"),
              );
              await page
                .locator(".map-editor-drawer")
                .getByRole("button", { name: "保存", exact: true })
                .click();
              const reply = await saved;
              assert.equal(reply.status(), 200);
              assert.equal(
                reply.request().headers()["x-experiment-generation"],
                "2",
              );
              await node.getByText(input, { exact: true }).waitFor();
              assert.equal(label, input);
              expectedChanges.push(
                "PATCH /api/concepts/" + conceptId + "/label",
              );
            }
            if (scenario === "stale-access") {
              // A fresh claim for the old device must not open an editable map.
              const failedRead = page.waitForResponse(
                (r) => r.url().endsWith(prefix) && r.status() === 409,
              );
              await page.reload({ waitUntil: "domcontentloaded" });
              const initialDenial = await failedRead;
              assert.equal(
                (await initialDenial.json()).error,
                "experiment_client_stale",
              );
              await staleMessage.waitFor();
              assert.equal(
                await page
                  .locator(".concept-canvas, .map-editor-submit-button")
                  .count(),
                0,
              );
              assert.equal(
                await page
                  .getByRole("link", { name: "セッション画面へ戻る" })
                  .getAttribute("href"),
                "/sessions/" + sessionId,
              );
              assert.equal(label, input);
              checks.staleOnLoad = true;
            }
            assert.deepEqual(changes, expectedChanges);
            const attempted =
              scenario === "stale-submit" || scenario === "stale-recheck";
            assert.equal(submitAttempts, attempted ? 1 : 0);
            assert.equal(keys.size, submitAttempts);
            assert.ok(!keys.has(""));
            assert.equal(commits + completionRequests, 0);
            assert.equal(submitted, false);
            assert.deepEqual(pageErrors, []);
            checks.preservedInput = access;
            checks.blockedCurrent = !old;
            checks.activeAfterRebind = true;
            results.push({
              type,
              scenario,
              submitted,
              checks,
              submitAttempts,
              commits,
              changes,
            });
            passed++;
            console.log(scenarioKey, "PASS");
            continue;
          }
          if (isLockCase || (consistency && !inaccessible)) {
            if (initialRequest) {
              await initialRequest;
              await held.promise;
              assert.equal(await node.count(), 0);
              if (
                scenario === "initial-navigation" ||
                scenario === "initial-generation"
              ) {
                if (scenario === "initial-navigation") {
                  await page.evaluate((path) => {
                    history.pushState(null, "", path);
                    window.dispatchEvent(new PopStateEvent("popstate"));
                  }, "/maps/" + otherMapId);
                } else {
                  assert.ok(await rebind());
                }
                const visibleLabel =
                  scenario === "initial-navigation"
                    ? otherMapLabel
                    : serverLabel;
                try {
                  await node.getByText(visibleLabel, { exact: true }).waitFor();
                  await node.press("Enter");
                  const name = page.getByLabel("概念名", { exact: true });
                  await name.fill("切替後の入力");
                  release.resolve();
                  await afterRender(page);
                  assert.equal(await name.inputValue(), "切替後の入力");
                  assert.equal(
                    new URL(page.url()).pathname,
                    "/maps/" + activeMap,
                  );
                  checks.restored = visibleLabel;
                } finally {
                  release.resolve();
                }
              } else {
                release.resolve();
                if (
                  ["initial-manual", "initial-timed", "initial-auto"].includes(
                    scenario,
                  )
                ) {
                  await page.waitForURL("**/sessions/" + sessionId);
                  await checkIntegrationEnd(page);
                  assert.equal(
                    await page
                      .locator("html")
                      .getAttribute("data-editor-opened"),
                    null,
                  );
                  await page.reload({ waitUntil: "domcontentloaded" });
                  await checkIntegrationEnd(page);
                  assert.equal(automatic, scenario === "initial-auto");
                  assert.ok(submitted);
                } else {
                  await page
                    .getByRole("link", {
                      name: "セッション画面へ",
                      exact: true,
                    })
                    .waitFor();
                  assert.doesNotMatch(
                    await page.locator("body").innerText(),
                    /提出済み|提出しました/,
                  );
                  assert.equal(submitted, false);
                }
                assert.equal(
                  await page.locator("html").getAttribute("data-editor-opened"),
                  null,
                );
                assert.equal(await node.count(), 0);
                assert.equal(await submit.count(), 0);
                checks.noStaleEditor = true;
                await page.screenshot({
                  path: join(output, scenarioKey + ".png"),
                });
              }
            } else {
              await submit.waitFor({ timeout: 40000 });
              if (historyCase) {
                const action = heldHistory ? redo : undo;
                const delayed = page.waitForRequest(
                  (req) =>
                    req.method() === "GET" &&
                    req
                      .url()
                      .endsWith(
                        heldHistory ? "/undo-redo" : "/maps/" + mapId,
                      ) &&
                    historyActions.length > 0,
                );
                await action.click();
                const req = await delayed;
                await held.promise;
                assert.deepEqual(historyActions, [
                  heldHistory ? "REDO" : "UNDO",
                ]);
                const save = page.locator(".map-editor-save-status");
                await save.filter({ hasText: "保存中" }).waitFor();
                const field = page.getByLabel("概念名", { exact: true });
                const status = page.locator(".integration-deadline-status");
                if (timed) {
                  automatic = submitted = true;
                  await page.clock.fastForward(61000);
                  await status.filter({ hasText: /^提出済み$/ }).waitFor();
                } else {
                  assert.ok(await rebind());
                  await page
                    .locator(".map-editor-submit-button:enabled")
                    .waitFor();
                  await node.press("Enter");
                  await field.fill("新世代の作業中");
                }
                const reads = historyReads;
                release.resolve();
                const response = await req.response();
                assert.ok(response && response.ok());
                await response.finished();
                await afterRender(page);
                assert.equal(await node.innerText(), serverLabel);
                if (timed) {
                  assert.equal(await status.innerText(), "提出済み");
                  assert.ok(
                    await page.locator(".map-editor-workspace").isHidden(),
                  );
                  assert.equal(await save.innerText(), "提出済み");
                  assert.equal(await submit.count(), 0);
                  assert.equal(
                    await page
                      .locator(".map-editor-history-actions button:enabled")
                      .count(),
                    0,
                  );
                  assert.equal(historyReads, reads);
                } else {
                  assert.equal(await field.inputValue(), "新世代の作業中");
                }
                assert.doesNotMatch(
                  await page.locator("body").innerText(),
                  /操作を元に戻しました|操作をやり直しました|古い履歴の案内/,
                );
                checks.staleHistoryIgnored = historyActions;
              } else if (scenario === "access-generation") {
                const stale = page.waitForRequest((req) =>
                  req.url().endsWith("/access"),
                );
                await signalFocus();
                await stale;
                await held.promise;
                assert.ok(await rebind());
                await node.press("Enter");
                const field = page.getByLabel("概念名", { exact: true });
                await field.fill("切替後の入力");
                const expired = page.waitForResponse(
                  (r) => r.url().endsWith("/access") && r.status() === 404,
                );
                release.resolve();
                await expired;
                await afterRender(page);
                assert.equal(await field.inputValue(), "切替後の入力");
                checks.inputRetained = true;
                await currentDenial(403);
              } else if (scenario === "feedback-generation") {
                const old = page.waitForRequest((req) =>
                  req.url().endsWith("/kit-feedback"),
                );
                await preview.click();
                await old;
                await guidance.filter({ hasText: "確認中" }).waitFor();
                assert.ok(await rebind());
                await page
                  .locator(".kit-feedback-check-button:enabled")
                  .first()
                  .waitFor();
                await preview.click();
                await guidance.filter({ hasText: "確認結果：一致" }).waitFor();
                const expired = page.waitForResponse(
                  (r) =>
                    r.url().endsWith("/kit-feedback") && r.status() === 404,
                );
                release.resolve();
                await expired;
                await afterRender(page);
                assert.match(await guidance.innerText(), /確認結果：一致/);
                assert.equal(await page.getByRole("alert").count(), 0);
                assert.ok(
                  (await preview.isEnabled()) && (await submit.isEnabled()),
                );
                assert.equal(feedbackAttempts, 2);
                checks.newGradeRetained = true;
                await currentDenial(401);
              } else {
                assert.ok(skip);
                if (scenario === "skip-success") {
                  assert.equal(await page.getByRole("button", {name: "アクセスコードを切り替える"}).count(), 0);
                  await page.keyboard.press("Control+Alt+k");
                  await skipInput.fill("switch-code");
                  let compositionDialogs = 0;
                  const duringComposition = (dialog: Dialog) => {
                    compositionDialogs++;
                    void dialog.dismiss();
                  };
                  page.on("dialog", duringComposition);
                  try {
                    await skipInput.dispatchEvent("compositionstart");
                    await skipInput.press("Enter");
                    await skipInput.press("Escape");
                    assert.equal(compositionDialogs, 0);
                    assert.equal(await skipInput.inputValue(), "switch-code");
                    await skipInput.dispatchEvent("compositionend");
                  } finally {
                    page.off("dialog", duringComposition);
                  }
                  page.once("dialog", dialog => void dialog.dismiss());
                  await skipConfirm.click();
                  assert.equal(await skipInput.inputValue(), "switch-code");
                  await skipInput.press("Escape");
                  assert.ok(await skipInput.isHidden());
                }
                page.on("dialog", async (d) => {
                  dialogs++;
                  await d.accept();
                });
                await preview.click();
                await guidance.filter({ hasText: "確認結果：一致" }).waitFor();
                assert.ok(await submit.isEnabled());
                assert.ok((await undo.isEnabled()) && (await redo.isEnabled()));
                await page.keyboard.press("Control+Alt+k");
                await skipInput.fill("skip-kb");
                const waiting = page.waitForRequest((req) =>
                  req.url().endsWith("/skip-rehearsal-kb"),
                );
                await page
                  .getByRole("button", { name: "確認へ進む" })
                  .dblclick();
                await waiting;
                await held.promise;
                assert.ok(await skipInput.isDisabled());
                assert.ok(
                  (await submit.isDisabled()) && (await preview.isDisabled()),
                );
                const rect = await submit.boundingBox();
                assert.ok(rect);
                await page.mouse.click(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2,
                );
                assert.equal(dialogs, 1);
                assert.equal(skipAttempts, 1);
                if (scenario === "skip-late") {
                  assert.ok(skipped);
                  await page.getByRole("link", { name: /^(?:← )?セッション画面へ戻る$/ }).click();
                  await page
                    .getByRole("button", { name: "開始する", exact: true })
                    .click();
                  await page.waitForURL("**/maps/" + otherMapId);
                  await page
                    .getByText(otherMapLabel, { exact: true })
                    .first()
                    .waitFor();
                  await page
                    .locator(`[data-concept-id="${id(33)}"]`)
                    .press("Enter");
                  const field = page.getByLabel("概念名", { exact: true });
                  await field.fill("新しい統合入力");
                  const delayed = page.waitForResponse((res) =>
                    res.url().endsWith("/skip-rehearsal-kb"),
                  );
                  release.resolve();
                  assert.ok((await delayed).ok());
                  await afterRender(page);
                  assert.equal(
                    new URL(page.url()).pathname,
                    "/maps/" + otherMapId,
                  );
                  assert.equal(await field.inputValue(), "新しい統合入力");
                  checks.keptIntegrationInput = true;
                } else if (scenario === "skip-generation") {
                  assert.ok(await rebind());
                  await page
                    .locator(".map-editor-submit-button:enabled")
                    .waitFor();
                  await page.keyboard.press("Control+Alt+k");
                  await skipInput.fill("skip-kb");
                  const next = page.waitForRequest((req) =>
                    req.url().endsWith("/skip-rehearsal-kb"),
                  );
                  await skipConfirm.click();
                  await next;
                  const old = page.waitForResponse((res) =>
                    res.url().endsWith("/skip-rehearsal-kb"),
                  );
                  release.resolve();
                  assert.equal((await old).status(), 404);
                  await afterRender(page);
                  assert.ok(await skipInput.isDisabled());
                  assert.equal(
                    await page
                      .getByText(/スキップを確認できませんでした/)
                      .count(),
                    0,
                  );
                  releaseHistory.resolve();
                  await page
                    .getByText(/スキップを確認できませんでした/)
                    .waitFor();
                  assert.ok(
                    (await skipInput.isEnabled()) && (await submit.isEnabled()),
                  );
                  checks.keptNewRequest = true;
                } else {
                  const reads = historyReads;
                  await page.keyboard.press("Control+z");
                  await page.keyboard.press("Control+Shift+z");
                  for (const button of [undo, redo]) {
                    const box = await button.boundingBox();
                    assert.ok(box);
                    await page.mouse.click(
                      box.x + box.width / 2,
                      box.y + box.height / 2,
                    );
                  }
                  await afterRender(page);
                  assert.deepEqual(historyActions, []);
                  assert.equal(historyReads, reads);
                  assert.ok(
                    (await undo.isDisabled()) && (await redo.isDisabled()),
                  );
                  assert.match(await guidance.innerText(), /スキップ/);
                  assert.doesNotMatch(
                    await guidance.innerText(),
                    /提出できます/,
                  );
                  checks.historyLocked = true;
                  release.resolve();
                  if (scenario === "skip-success") {
                    await page
                      .getByRole("heading", { name: "統合マップ", exact: true })
                      .waitFor();
                    assert.equal(await submit.count(), 0);
                    assert.ok(skipped);
                    await page.keyboard.press("Control+Alt+k");
                    const command = page.getByLabel("操作コード", {exact: true});
                    await command.fill("skip-kb");
                    assert.ok(await skipConfirm.isDisabled());
                    await command.fill("switch-code");
                    await command.press("Enter");
                    await page.locator("#home-access-code").waitFor();
                    assert.equal(new URL(page.url()).pathname, "/");
                    assert.equal(await page.evaluate(() => sessionStorage.getItem("stage1-access-token")), null);
                    checks.commandSwitch = true;
                  } else {
                    await page
                      .getByText(/スキップを確認できませんでした/)
                      .waitFor();
                    assert.ok(
                      (await submit.isEnabled()) &&
                        (await preview.isEnabled()) &&
                        (await skipInput.isEnabled()),
                    );
                    assert.ok(
                      (await undo.isEnabled()) && (await redo.isEnabled()),
                    );
                    if (scenario === "skip-refused") {
                      const post = page.waitForRequest(
                        (req) =>
                          req.method() === "POST" &&
                          req.url().endsWith("/undo-redo"),
                      );
                      await undo.click();
                      await post;
                      assert.ok(await skipConfirm.isDisabled());
                      await skipInput.press("Enter");
                      assert.equal(skipAttempts, 1);
                      assert.equal(dialogs, 1);
                      releaseHistory.resolve();
                      await page
                        .getByText("操作を元に戻しました。", { exact: true })
                        .waitFor();
                      const position = () =>
                        node.evaluate((el) => (el as HTMLElement).style.left);
                      assert.equal(await position(), "220px");
                      await redo.click();
                      await page
                        .getByText("操作をやり直しました。", { exact: true })
                        .waitFor();
                      assert.deepEqual(historyActions, ["UNDO", "REDO"]);
                      assert.ok(await submit.isEnabled());
                      assert.equal(await position(), "170px");
                      checks.restoredHistory = historyActions;
                    }
                    await node.press("Enter");
                    await page.locator(".map-editor-drawer").waitFor();
                    assert.equal(skipped, false);
                  }
                }
                // A transport failure uses the one existing retry with the same keys.
                assert.equal(
                  skipAttempts,
                  scenario === "skip-disconnect" ||
                    scenario === "skip-generation"
                    ? 2
                    : 1,
                );
                assert.equal(
                  skipKeys.size,
                  scenario === "skip-generation" ? 2 : 1,
                );
                assert.equal(skipRequests.size, skipKeys.size);
                assert.equal(feedbackAttempts, 1);
              }
            }
            assert.equal(submitAttempts, 0);
            assert.equal(completionRequests, 0);
            assert.equal(edits, 0);
            assert.equal(label, serverLabel);
            if (!historyCase && scenario !== "skip-refused")
              assert.deepEqual(historyActions, []);
            assert.deepEqual(mapWrites, []);
            assert.deepEqual(pageErrors, []);
            results.push({
              type,
              scenario,
              submitted,
              automatic,
              skipped,
              skipAttempts,
              submitAttempts,
              feedbackAttempts,
              completionRequests,
              checks,
            });
            passed++;
            console.log(scenarioKey, "PASS");
            continue;
          }
          await submit.waitFor({ timeout: 40000 });
          if (scenario === "lost-draft" && type !== "KB") {
            await node.press("Enter");
            await page
              .getByLabel("概念名", { exact: true })
              .fill("人工の保存済み変更");
            await page
              .locator(".map-editor-drawer")
              .getByRole("button", { name: "保存", exact: true })
              .click();
            await node
              .getByText("人工の保存済み変更", { exact: true })
              .waitFor();
            assert.equal(edits, 1);
          }
          const handles = page.locator(".link-connector-handle");
          const palette = page.locator(".kit-palette-part");
          const beforeSubmitLabel = label;
          if (type === "KB") {
            const firstCheck = page.getByRole("button", {
              name: "一時提出",
              exact: true,
            });
            if (holdKitCheck) {
              const result = page.getByRole("region", {
                name: "Kit-Buildの判定結果",
              });
              const feedbackPath = "/api/maps/" + mapId + "/kit-feedback";
              const signaturePath = "/api/maps/" + mapId + "/kit-graph-signature";
              async function assertKitCheckLocked() {
                await guidance
                  .filter({ hasText: "一致状況を確認中です。" })
                  .waitFor();
                assert.ok(await preview.isDisabled());
                assert.ok(await submit.isDisabled());
                assert.equal(await result.count(), 0);
                assert.equal(await handles.count(), 2);
                assert.equal(
                  await page.locator(".link-connector-handle:enabled").count(),
                  0,
                );
                assert.equal(await palette.count(), 2);
                assert.equal(
                  await page
                    .locator(
                      ".kit-palette-part:enabled, .kit-palette-part[draggable=true]",
                    )
                    .count(),
                  0,
                );
                assert.equal(submitAttempts, 0);
              }
              await Promise.all([
                page.waitForRequest(
                  (req) => new URL(req.url()).pathname === feedbackPath,
                ),
                firstCheck.click(),
              ]);
              await assertKitCheckLocked();

              const signatureRequest = page.waitForRequest(
                (req) => new URL(req.url()).pathname === signaturePath,
              );
              releaseKitResult.resolve();
              await signatureRequest;
              await assertKitCheckLocked();
              await tryLockedTarget(page, node);
              assert.equal(await page.locator(".map-editor-drawer").count(), 0);
              assert.deepEqual(mapWrites, []);

              const signatureResponse = page.waitForResponse(
                (res) => new URL(res.url()).pathname === signaturePath,
              );
              releaseKitSignature.resolve();
              const verified = await signatureResponse;
              assert.ok(verified.ok());
              assert.deepEqual(await verified.json(), {
                mapSignature: signature(),
              });
              await result.getByText("関係 1/1", { exact: true }).waitFor();
              await guidance.filter({ hasText: "確認結果：一致" }).waitFor();
              await page.locator(".concept-canvas:not(.is-read-only)").waitFor();
              assert.ok(await submit.isEnabled());
              assert.equal(feedbackAttempts, 1);
              checks.kitCheckLockedUntilVerified = true;
            } else {
              await firstCheck.click();
            }
          }
          page.on("dialog", async (dialog) => {
            dialogs++;
            await dialog.accept();
          });
          const feedback = page.locator(".map-editor-submit-feedback");
          const status = page.locator(".integration-deadline-status");
          const merge = page.locator(".integration-concept-merge-form select");
          const tools = page.locator(".map-editor-tools button");
          const issues: string[] = [];
          if (pending) {
            assert.equal(await handles.count(), 2);
            assert.equal(
              await page.locator(".link-connector-handle:enabled").count(),
              2,
            );
            if (type === "KB") {
              assert.equal(await palette.count(), 2);
              assert.equal(
                await page
                  .locator(".kit-palette-part:enabled[draggable=true]")
                  .count(),
                2,
              );
            } else {
              assert.deepEqual(await tools.allTextContents(), [
                "＋ 概念",
                "＋ リンク",
              ]);
              assert.ok(await tools.first().isEnabled());
              assert.ok(await tools.last().isEnabled());
            }
          }
          if (hasDeadline) {
            await status.filter({ hasText: "編集中" }).waitFor();
            assert.equal(await status.innerText(), "編集中");
            assert.doesNotMatch(await page.locator(".learner-board").innerText(), /残り時間|残り\s*\d/);
          }
          const heldPath =
            "/api/maps/" +
            mapId +
            (pending
              ? "/submit"
              : scenario === "deadline-history"
                ? "/undo-redo"
                : "");
          const heldRequest =
            pending || timed || scenario === "changed-generation"
              ? page.waitForRequest(
                  (req) =>
                    new URL(req.url()).pathname === heldPath &&
                    (pending || submitAttempts > 0),
                )
              : null;
          const finalRequest = holdFinal
            ? page.waitForRequest((req) => req.url().endsWith("/submit"))
            : null;
          if (pending) await submit.dblclick();
          else await submit.click();
          if (finalRequest || (pending && type === "KB")) {
            if (finalRequest) await finalRequest;
            await feedback.filter({ hasText: "提出中" }).waitFor();
            await page.keyboard.press("Control+Alt+k");
            const command = page.getByLabel("操作コード", { exact: true });
            await command.fill("skip-kb");
            assert.ok(await skipConfirm.isDisabled());
            await command.fill("switch-code");
            await command.press("Enter");
            await page.locator(".learner-commands [role=alert]").filter({hasText: "処理中"}).waitFor();
            await command.fill("skip-practice");
            await command.press("Enter");
            await page.locator(".learner-commands [role=alert]").getByText("処理中です。完了してからもう一度お試しください。", { exact: true }).waitFor();
            assert.equal(await page.getByRole("dialog", { name: "操作練習をスキップしますか？" }).count(), 0);
            await command.press("Escape");
            assert.ok(await preview.isDisabled());
            assert.equal(skipAttempts, 0);
            if (finalRequest) release.resolve();
          }
          if (heldRequest) {
            const request = await heldRequest;
            await feedback.filter({ hasText: "提出中" }).waitFor();
            assert.equal(submitAttempts, deadlineLoss ? 2 : 1);
            assert.equal(dialogs, 1);
            assert.ok(
              await page.locator(".map-editor-submit-button").isDisabled(),
            );
            if (pending) {
              const notices = await page
                .locator(
                  ".map-editor-save-status:visible, .map-editor-read-only:visible, #kb-submission-guidance:visible, .canvas-caption:visible, .map-editor-operation-hint:visible",
                )
                .allInnerTexts();
              checks.pendingNotices = notices;
              await page.screenshot({
                path: join(output, scenarioKey + "-pending.png"),
              });
              if (notices.some((notice) => notice.includes("提出済み")))
                issues.push(
                  "provisional-lock-reported-submitted: " + notices.join(" / "),
                );
              assert.equal(
                await page.locator(".map-editor-tools button:enabled").count(),
                0,
              );
              // Timed integration reserves disabled controls, SB hides them.
              assert.equal(await tools.count(), integration ? 2 : 0);
              for (const tool of await tools.all()) {
                const box = await tool.boundingBox();
                assert.ok(box && (await tool.isDisabled()));
                await page.mouse.click(
                  box.x + box.width / 2,
                  box.y + box.height / 2,
                );
                assert.equal(
                  await page.locator(".map-editor-drawer").count(),
                  0,
                );
              }
              assert.equal(
                await page.locator(".link-connector-handle:enabled").count(),
                0,
              );
              assert.equal(await merge.count(), integration ? 2 : 0);
              assert.equal(
                await page
                  .locator(".integration-concept-merge-form select:enabled")
                  .count(),
                0,
              );
              if (type === "KB") {
                assert.equal(await palette.count(), 2);
                assert.equal(
                  await page
                    .locator(
                      ".kit-palette-part:enabled, .kit-palette-part[draggable=true]",
                    )
                    .count(),
                  0,
                );
              }
              if (type === "KB") {
                await tryLockedPaletteDrag(page, palette.first());
                await tryLockedPaletteDrag(page, palette.last());
                assert.equal(
                  await page.locator(".concept-canvas .concept-node").count(),
                  2,
                );
                assert.equal(
                  await page.locator(".link-connector.is-temporary").count(),
                  0,
                );
              }
              assert.equal(await node.getAttribute("tabindex"), null);
              await tryLockedTarget(page, node);
              await page.keyboard.press("Enter");
              assert.equal(await page.locator(".map-editor-drawer").count(), 0);
              const connector = page.locator(".link-connector-label");
              await tryLockedTarget(page, connector, 2);
              await tryLockedTarget(page, handles.last());
              await connector.focus();
              await page.keyboard.press("Enter");
              await page.keyboard.press("Tab");
              assert.equal(
                await page
                  .locator(
                    ".map-editor-drawer, .link-connector.is-reconnecting, .map-editor-link-creation-status",
                  )
                  .count(),
                0,
              );
              assert.equal(edits, 0);
              assert.deepEqual(mapWrites, []);
              assert.equal(submitAttempts, 1);
              checks.pendingLocked = true;
            } else if (timed) {
              assert.ok(delayedRead && !submitted);
              assert.doesNotMatch(
                await feedback.innerText(),
                /提出済み|未提出/,
              );
              assert.equal(await status.innerText(), "編集中");
              if (deadlineLoss) submittedGraphs.push(structuredClone(graph));
              automatic = true;
              submitted = true;
              await page.clock.fastForward(61000);
              await status.filter({ hasText: /^提出済み$/ }).waitFor();
              assert.equal(
                await page.locator(".map-editor-submit-button").count(),
                0,
              );
              checks.confirmedWhileHeld = true;
            } else {
              const bound = await page.evaluate(
                ({ sessionId, clientId }) => {
                  const path = "/src/auth-client.ts";
                  return import(path).then((auth) => {
                    const owner = auth.registerExperimentClientOwner(sessionId);
                    return auth.bindExperimentClient(
                      { secret: "SYNTHETIC_SCREEN", generation: 2, clientId },
                      owner,
                    );
                  });
                },
                { sessionId, clientId: id(15) },
              );
              assert.ok(bound);
              await feedback.waitFor({ state: "detached" });
              assert.ok(await submit.isEnabled());
              await node.press("Enter");
              await page
                .getByLabel("概念名", { exact: true })
                .fill("新しい世代の未保存入力");
              assert.ok(await submit.isDisabled());
            }
            release.resolve();
            const response = await request.response();
            assert.ok(response);
            assert.equal(response.status(), pending ? 409 : 200);
            await response.finished();
            await afterRender(page);
            if (timed) {
              const message = (await feedback.allTextContents()).join(" ");
              checks.noticeAfterDelay = message;
              await page.screenshot({
                path: join(output, scenarioKey + "-after.png"),
              });
              assert.deepEqual(
                [
                  await status.innerText(),
                  await node.innerText(),
                  await page.locator(".map-editor-submit-button").count(),
                ],
                ["提出済み", beforeSubmitLabel, 0],
                "A late draft must not replace the confirmed map",
              );
              assert.doesNotMatch(
                message,
                /提出中|未提出|再度提出|提出できません/,
              );
            }
            if (scenario === "changed-generation") {
              assert.ok(delayedRead);
              assert.equal(await feedback.count(), 0);
              assert.equal(await node.innerText(), beforeSubmitLabel);
              const name = page.getByLabel("概念名", { exact: true });
              assert.equal(
                await name.count(),
                1,
                "A stale submit closed the new generation's draft",
              );
              assert.equal(await name.inputValue(), "新しい世代の未保存入力");
              assert.ok(await submit.isDisabled());
              await page
                .locator(".map-editor-drawer")
                .getByRole("button", { name: "編集欄を閉じる", exact: true })
                .click();
              assert.ok(await submit.isEnabled());
              checks.ignoredPreviousGeneration = true;
            }
          }
          if (scenario === "late-success") {
            try {
              await lateRequest.promise;
              await page.evaluate((path) => {
                history.pushState(null, "", path);
                window.dispatchEvent(new PopStateEvent("popstate"));
              }, "/maps/" + otherMapId);
              await node.getByText(otherMapLabel, { exact: true }).waitFor();
              const reads = flowReads;
              const response = page.waitForResponse((item) =>
                item.url().endsWith("/submit"),
              );
              lateResponse.resolve();
              assert.equal((await response).status(), 200);
              await afterRender(page);
              assert.equal(await feedback.count(), 0);
              assert.equal(new URL(page.url()).pathname, "/maps/" + otherMapId);
              assert.ok(
                await node
                  .getByText(otherMapLabel, { exact: true })
                  .isVisible(),
              );
              assert.equal(
                flowReads,
                reads,
                "An obsolete response must not reopen the session",
              );
              assert.equal(submitted, false);
              assert.equal(submitAttempts, 1);
              assert.equal(keys.size, 1);
              results.push({
                type,
                scenario,
                submitted,
                ignoredLateResponse: true,
              });
              passed++;
              console.log(scenarioKey, "late response ignored");
              continue;
            } finally {
              lateResponse.resolve();
            }
          }
          if (scenario === "success")
            await page.waitForURL("**/sessions/" + sessionId, {
              waitUntil: "domcontentloaded",
            });
          else if (!timed && scenario !== "changed-generation")
            await feedback.filter({ hasNotText: "提出中" }).waitFor();
          if (
            receiptCase ||
            ["receipt-unavailable", "server-500", "reload-failed"].includes(
              scenario,
            )
          ) {
            const expectedRead =
              scenario === "lost-receipt-404"
                ? "404"
                : scenario === "lost-receipt-offline"
                  ? "offline"
                  : scenario === "lost-receipt-submitted"
                    ? "SUBMITTED"
                    : needsVerification
                      ? "503"
                      : "DRAFT";
            assert.deepEqual(recheckResults, [expectedRead]);
            assert.equal(
              successfulRechecks,
              Number(["DRAFT", "SUBMITTED"].includes(expectedRead)),
            );
            assert.equal(submitAttempts, replay ? 2 : 1);
            assert.equal(keys.size, 1);
            assert.ok(!keys.has(""));
            assert.equal(postSubmitReads, 1);
            checks.recheck = { count: postSubmitReads, result: expectedRead };
          }
          const message = (await feedback.allTextContents()).join(" ");
          assert.doesNotMatch(
            message,
            /Failed to fetch|Synthetic proxy|Mapを提出/,
          );
          if (
            scenario === "history-unavailable" ||
            scenario === "history-read-failed"
          ) {
            await page.screenshot({
              path: join(output, scenarioKey + "-refused.png"),
            });
            assert.match(
              message,
              /提出できませんでした。研究者に確認してください。/,
            );
            assert.doesNotMatch(
              message,
              /再度提出|提出済み|提出結果を確認できません/,
            );
            assert.equal(recheckFailed, scenario === "history-read-failed");
            assert.equal(
              message.includes("最新の状態を取得できませんでした。"),
              recheckFailed,
            );
          }
          if (
            type === "KB" &&
            [
              "history-unavailable",
              "history-read-failed",
              "lost-inactive",
              "contradictory-receipt",
              "reload-failed",
              "receipt-unavailable",
              "server-500",
            ].includes(scenario)
          ) {
            const guidance = await page
              .locator("#kb-submission-guidance")
              .innerText();
            checks.kbGuidance = guidance;
            assert.match(guidance, /確認結果：一致/);
            assert.doesNotMatch(guidance, /再度提出|提出できます|提出済み/);
          }
          if (receiptCase && !timed) {
            if (needsVerification) {
              assert.match(message, /提出結果を確認できませんでした。/);
              assert.match(message, /最新の状態を取得できませんでした。/);
            } else if (scenario === "lost-receipt-submitted") {
              assert.match(message, /すでに提出済みです。/);
              assert.doesNotMatch(message, /未提出|確認できません|再度提出/);
            }
          }
          if (scenario === "history-submitted") {
            assert.match(message, /提出済み/);
            assert.doesNotMatch(
              message,
              /提出できません|未提出|研究者に確認|再度提出/,
            );
          }
          if (inaccessible || scenario === "foreign-session") {
            assert.match(message, /提出結果を確認できませんでした。/);
            assert.match(message, /最新の状態を取得できませんでした。/);
            assert.doesNotMatch(message, /提出済み|未提出|再度提出/);
            if (inaccessible) assert.equal(hiddenReads, 1);
          }
          if (pending) {
            assert.equal(await handles.count(), 2);
            assert.ok(
              (await handles.first().isEnabled()) &&
                (await handles.last().isEnabled()),
            );
            if (type === "KB") {
              assert.equal(
                await page
                  .locator(".kit-palette-part:enabled[draggable=true]")
                  .count(),
                2,
              );
            } else {
              assert.ok(
                (await tools.first().isEnabled()) &&
                  (await tools.last().isEnabled()),
              );
            }
            assert.equal(dialogs, 1);
            assert.deepEqual(mapWrites, []);
          }
          if (submitted && integration && scenario !== "lost-inactive") {
            if (
              await page
                .locator(".integration-concept-merge-form select:enabled")
                .count()
            )
              issues.push("merge-enabled-despite-submission");
          }
          if (draftRecheckedScenarios.includes(scenario))
            assert.match(
              message,
              /未提出です。内容を確認して再度提出してください。/,
            );
          if (
            scenario === "reload-failed" ||
            scenario === "receipt-without-refresh"
          ) {
            assert.match(message, /最新の状態を取得できませんでした。/);
            assert.equal(await feedback.getAttribute("role"), "alert");
          }
          if (scenario === "receipt-without-refresh") {
            assert.match(message, /すでに提出済みです。/);
            assert.doesNotMatch(
              message,
              /未提出|再度提出|提出結果を確認できません/,
            );
          }
          if (scenario === "contradictory-receipt") {
            assert.match(message, /提出結果を確認できませんでした。/);
            assert.doesNotMatch(message, /再度提出|提出済み|未提出です/);
          }
          if (type === "KB") {
            assert.equal(skipAttempts, 0);
            if (scenario === "success") assert.equal(await preview.count(), 0);
            else {
              const locked = submitted || needsVerification;
              assert.equal(
                await preview.isDisabled(),
                locked,
                "KB feedback must respect submission and access locks",
              );
              assert.equal(feedbackAttempts, 1);
              if (pending || scenario === "disconnect") {
                const refreshed = page.waitForResponse((r) =>
                  r.url().endsWith("/kit-feedback"),
                );
                await preview.click();
                await refreshed;
                await guidance.filter({ hasText: "確認結果：一致" }).waitFor();
                assert.ok(await submit.isEnabled());
                assert.equal(feedbackAttempts, 2);
              }
            }
          }
          const buttonEnabled = await submit
            .isEnabled({ timeout: 200 })
            .catch(() => false);
          const concept = node.getByText(beforeSubmitLabel, { exact: true });
          const sameMap = new URL(page.url()).pathname === "/maps/" + mapId;
          assert.equal(sameMap, scenario !== "success");
          const finished =
            (await page
              .getByRole("heading", { name: "活動が完了しました。", exact: true })
              .count()) > 0;
          if (!submitted && /既に提出|すでに提出/.test(message)) {
            await page.screenshot({ path: join(output, scenarioKey + ".png") });
          }
          let editable: boolean | null = null;
          if (scenario === "receipt-without-refresh") {
            // The original graph must stay intact but must not be presented as the submitted snapshot.
            const workspace = page.locator(".map-editor-workspace");
            await page.getByText(/最新の提出内容を取得できない/).waitFor();
            assert.ok(await workspace.isHidden());
            await concept.waitFor({ state: "attached" });
            assert.ok(await concept.isHidden());
            const edge = workspace.locator(".concept-edge-hit-target").first();
            await edge.waitFor({ state: "attached" });
            assert.ok(
              (await edge.getAttribute("aria-label"))?.endsWith(
                beforeSubmitLabel + " → " + linkLabel + " → " + secondLabel,
              ),
            );
            await tryDisabledControl(page, submit);
            await page.keyboard.press("Enter");
            await afterRender(page);
            editable = (await page.locator(".map-editor-drawer").count()) > 0;
            assert.equal(submitAttempts, 1);
            assert.equal(edits, 0);
          } else if (sameMap) {
            await concept.waitFor();
            await page
              .getByRole("button", {
                name: new RegExp(
                  beforeSubmitLabel + " → " + linkLabel + " → " + secondLabel,
                ),
              })
              .first()
              .waitFor({ state: "attached" });
            await node.press("Enter");
            editable = (await page.locator(".map-editor-drawer").count()) > 0;
          }
          if (receiptCase) {
            const expected = graphFixture(now);
            expected.concepts.pop();
            if (scenario === "lost-receipt-submitted")
              expected.concepts[0].positionX = 238;
            await compareRenderedGraph(
              page.locator(".map-editor-workspace"),
              expected,
            );
            assert.equal(edits, 0);
            assert.deepEqual(mapWrites, []);
          }
          if (needsVerification) {
            checks.blockedState = { message, buttonEnabled, editable };
            assert.deepEqual(
              { buttonEnabled, editable },
              { buttonEnabled: false, editable: false },
            );
            assert.match(message, /セッション画面/);
            assert.doesNotMatch(
              await page.locator("body").innerText(),
              /提出済み|未提出です|再度提出|提出できます/,
            );
            assert.equal(
              await page
                .locator(
                  ".map-editor-tools button:enabled, .link-connector-handle:enabled, .map-editor-history-actions button:enabled, .integration-concept-merge-form select:enabled",
                )
                .count(),
              0,
            );
            await tryLockedTarget(page, node);
            await page.keyboard.press("Enter");
            assert.equal(await page.locator(".map-editor-drawer").count(), 0);
            const rect = await submit.boundingBox();
            assert.ok(rect);
            await page.mouse.click(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            );
            await afterRender(page);
            await page.keyboard.press("Control+z");
            await page.keyboard.press("Control+y");
            if (type === "KB") {
              await tryDisabledControl(page, preview);
              await page.keyboard.press("Control+Alt+k");
              await skipInput.fill("skip-kb");
              assert.ok(await skipConfirm.isDisabled());
              await skipInput.fill("switch-code");
              await skipInput.press("Enter");
              await page.locator(".learner-commands [role=alert]").waitFor();
              await skipInput.press("Escape");
              assert.equal(skipAttempts, 0);
              assert.equal(feedbackAttempts, 1);
            }
            await afterRender(page);
            assert.equal(submitAttempts, replay || inaccessible ? 2 : 1);
            assert.equal(edits, 0);
            assert.equal(dialogs, 1);
            assert.deepEqual(historyActions, []);
            assert.deepEqual(mapWrites, []);
          }
          const rechecksBeforeReload = successfulRechecks;
          const flowReadsBeforeReload = flowReads;
          const commitsBeforeReload = commits;
          const savedLabelAfterSubmit = label;
          if (sameMap && !submitted && !needsVerification) {
            await page.reload({ waitUntil: "domcontentloaded" });
            await concept.waitFor();
            await page
              .getByRole("button", {
                name: new RegExp(
                  beforeSubmitLabel + " → " + linkLabel + " → " + secondLabel,
                ),
              })
              .first()
              .waitFor({ state: "attached" });
          }
          if (needsVerification) {
            await page.getByRole("link", { name: /^(?:← )?セッション画面へ戻る$/ }).click();
            await page.waitForURL("**/sessions/" + sessionId);
          } else if (sameMap) {
            await page.goto(new URL("/sessions/" + sessionId, origin).href, {
              waitUntil: "domcontentloaded",
            });
          }
          const stageLabel = submitted
            ? {
                PRIOR: "Kit-Build",
                KB: "統合マップ",
                INTEGRATION: "統合マップ",
              }[type]
            : {
                PRIOR: "Scratch-Build",
                KB: "Kit-Build",
                INTEGRATION: "統合マップ",
              }[type];
          await page
            .getByRole("heading", { name: stageLabel, exact: true })
            .waitFor();
          assert.equal(
            await page
              .getByRole("heading", { name: "活動が完了しました。", exact: true })
              .count(),
            0,
          );
          assert.equal(completionRequests, 0);
          assert.equal(foreignRead, scenario === "foreign-session");
          if (integration && submitted) {
            await checkIntegrationEnd(page);
            if (scenario === "success" || scenario === "lost-inactive")
              await page.screenshot({
                path: join(output, scenarioKey + "-end.png"),
              });
            await page.reload({ waitUntil: "domcontentloaded" });
            const end = await checkIntegrationEnd(page);
            assert.equal(completionRequests, 0);
            assert.equal(completed, false);
            await end.click();
            await page
              .getByRole("region", { name: "P08 完了・待機" })
              .waitFor();
            assert.equal(completionRequests, 1);
            assert.ok(completed);
            if (receiptCase) {
              await page
                .getByRole("button", { name: "統合マップを開く", exact: true })
                .click();
              const viewer = page.locator(
                ".completed-map-list .map-study-preview",
              );
              const expected = graphFixture(now);
              expected.concepts.pop();
              if (!automatic) expected.concepts[0].positionX = 238;
              await compareRenderedGraph(viewer, expected);
              assert.ok(
                await viewer
                  .locator(".concept-canvas.is-read-only")
                  .isVisible(),
              );
              checks.completedContent = true;
            }
          } else {
            assert.equal(
              await page
                .getByRole("heading", { name: "活動終了", exact: true })
                .count(),
              0,
            );
            assert.equal(
              await page
                .getByRole("button", { name: "活動を終了する" })
                .count(),
              0,
            );
          }
          if (needsVerification && !submitted) {
            await page
              .getByRole("button", { name: "続ける", exact: true })
              .click();
            await concept.waitFor();
            await page
              .getByRole("button", {
                name: new RegExp(
                  beforeSubmitLabel + " → " + linkLabel + " → " + secondLabel,
                ),
              })
              .first()
              .waitFor({ state: "attached" });
            if (type === "KB") {
              await preview.click();
              await guidance.filter({ hasText: "確認結果：一致" }).waitFor();
            }
            assert.ok(await submit.isEnabled());
            await node.press("Enter");
            await page.locator(".map-editor-drawer").waitFor();
            checks.resumedDraft = true;
          }
          const draftSurvived = !submitted && label === beforeSubmitLabel;
          const incorrect = [
            ...issues,
            ...(!submitted && /既に提出|すでに提出/.test(message)
              ? ["draft-reported-submitted"]
              : []),
            ...(!rechecksBeforeReload &&
            /再取得しました|再取得できました/.test(message)
              ? ["unchecked-refresh-reported-complete"]
              : []),
            ...(scenario === "lost-committed" &&
            !/提出済み|提出しました/.test(message)
              ? ["confirmed-submit-not-reflected-in-notice"]
              : []),
          ];
          results.push({
            type,
            scenario,
            message,
            buttonEnabled,
            editable,
            sameMap,
            finished,
            submitted,
            stageLabel,
            confirmedMapReadsAfterSubmit: rechecksBeforeReload,
            flowReadsBeforeReload,
            submitAttempts,
            keyCount: keys.size,
            commits: commitsBeforeReload,
            edits,
            savedLabelAfterSubmit,
            draftSurvived,
            incorrect,
            checks,
            completionRequests,
            automatic,
          });
          assert.deepEqual(historyActions, []);
          assert.ok(!keys.has("") && keys.size === 1);
          assert.equal(
            submitAttempts,
            replay ||
              [
                "lost-committed",
                "lost-draft",
                "disconnect",
                "lost-inactive",
                "lost-hidden-draft",
              ].includes(scenario)
              ? 2
              : 1,
          );
          assert.equal(
            commitsBeforeReload,
            (receiptCase && !timed && confirmedScenarios.includes(scenario)) ||
              [
                "success",
                "lost-committed",
                "lost-inactive",
                "receipt-without-refresh",
              ].includes(scenario)
              ? 1
              : 0,
          );
          assert.equal(finished, false);
          assert.equal(submitted, confirmedScenarios.includes(scenario));
          // A hidden GET after a lost response proves neither success nor failure to the editor.
          const editingAllowed = !submitted && !needsVerification;
          assert.equal(buttonEnabled, editingAllowed);
          assert.ok(
            !sameMap || editable === editingAllowed,
            "Editor availability must follow verified state",
          );
          assert.ok(submitted || draftSurvived);
          if (receiptCase) {
            assert.equal(
              submittedGraphs.length,
              commitsBeforeReload + Number(automatic),
            );
            if (submitted) assert.deepEqual(submittedGraphs[0], graph);
            checks.snapshotCount = submittedGraphs.length;
            if (scenario === "lost-receipt-resume") {
              // Only an explicit return to a freshly loaded draft permits this new user action.
              assert.deepEqual(mapWrites, []);
              const cancelPath =
                "/api/maps/" +
                mapId +
                "/operation-cancellations/EDIT_CONCEPT/" +
                conceptId;
              const cancelled = page.waitForResponse(
                (r) => new URL(r.url()).pathname === cancelPath,
              );
              await page
                .locator(".map-editor-drawer")
                .getByRole("button", { name: "編集欄を閉じる", exact: true })
                .click();
              assert.ok((await cancelled).ok());
              assert.ok(await submit.isEnabled());
              assert.deepEqual(historyActions, []);
              assert.deepEqual(mapWrites, [cancelPath]);
              assert.equal(submitAttempts, 2);
              resubmitting = true;
              await submit.click();
              await page.waitForURL("**/sessions/" + sessionId);
              if (integration) await checkIntegrationEnd(page);
              else
                await page
                  .getByRole("heading", {
                    name: type === "KB" ? "統合マップ" : "Kit-Build",
                    exact: true,
                  })
                  .waitFor();
              assert.equal(submitAttempts, 3);
              assert.equal(keys.size, 1);
              assert.equal(commits, 1);
              assert.deepEqual(submittedGraphs, [graph]);
              checks.resubmission = {
                submitAttempts,
                commits,
                keyCount: keys.size,
              };
            }
          }
          assert.deepEqual(pageErrors, []);
          if (incorrect.length) {
            failures.push(scenarioKey + ": " + incorrect.join(", "));
          } else passed++;
          console.log(
            scenarioKey,
            message,
            "editable=" + editable,
            "issues=" + incorrect.join(","),
          );
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          failures.push(scenarioKey + ": " + detail);
          console.error(
            scenarioKey,
            error instanceof Error ? error.stack : detail,
          );
          results.push({ type, scenario, checks, harnessError: detail });
          await page
            .screenshot({ path: join(output, scenarioKey + ".png") })
            .catch(() => undefined);
        } finally {
          releaseKitResult.resolve();
          releaseKitSignature.resolve();
          release.resolve();
          releaseHistory.resolve();
          await context.close();
          if (receiptCase) receiptMs += performance.now() - started;
          else if (syncCase) syncMs += performance.now() - started;
          else if (finalCase) finalMs += performance.now() - started;
          else if (consistency) consistencyMs += performance.now() - started;
          else if (isOriginal) originalMs += performance.now() - started;
          else if (isLockCase) lockMs += performance.now() - started;
          else reviewMs += performance.now() - started;
        }
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await vite.close();
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(
      {
        results,
        failures,
        originalCount,
        originalMs,
        reviewMs,
        lockCount,
        lockMs,
        consistencyCount,
        consistencyMs,
        finalCount,
        finalMs,
        syncCount,
        syncMs,
        receiptCount,
        receiptMs,
      },
      null,
      2,
    ),
  );
}
console.log(
  `Submission regression summary: executed=${executed}, passed=${passed}, failed=${executed - passed}`,
);
assert.ok(executed > 0, "No submission regression cases selected.");
console.log(
  `Original cases: ${originalCount} in ${Math.round(originalMs)} ms; review cases: ${executed - originalCount - lockCount - consistencyCount - finalCount - syncCount - receiptCount} in ${Math.round(reviewMs)} ms; initial load and locks: ${lockCount} in ${Math.round(lockMs)} ms`,
);
console.log(
  `Consistency: ${consistencyCount} in ${Math.round(consistencyMs)} ms`,
);
console.log(`F1-F3: ${finalCount} in ${Math.round(finalMs)} ms`);
console.log(`Graph synchronization: ${syncCount} in ${Math.round(syncMs)} ms`);
console.log(
  `Submission recovery: ${receiptCount} in ${Math.round(receiptMs)} ms`,
);
if (!filtered) {
  assert.equal(receiptCount, expectedReceipt);
  assert.equal(syncCount, expectedSync);
  assert.equal(finalCount, expectedFinal);
  assert.equal(originalCount, expectedOriginal);
  assert.equal(
    executed -
      originalCount -
      lockCount -
      consistencyCount -
      finalCount -
      syncCount -
      receiptCount,
    expectedReview,
  );
  assert.equal(lockCount, expectedLocks);
  assert.equal(consistencyCount, expectedConsistency);
  assert.equal(
    executed,
    expectedOriginal +
      expectedReview +
      expectedLocks +
      expectedConsistency +
      expectedFinal +
      expectedSync +
      expectedReceipt,
  );
  assert.equal(selected.size, executed);
  const byMap = { PRIOR: 40, KB: 41, INTEGRATION: 69 };
  for (const type of types) {
    const total = results.filter((r) => r.type === type).length;
    console.log(type, total);
    assert.equal(total, byMap[type], type + " coverage");
  }
}
for (const failure of failures) console.error(failure);
assert.equal(passed, executed, "Every selected case must pass.");
assert.equal(
  failures.length,
  0,
  "Submission regression failures; see results.json.",
);
