// Synthetic browser regression. The only network destination is the local Vite server.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";
import { createServer } from "vite";

const artifactDir = process.env.TYPOGRAPHY_SCREENSHOT_DIR ?? await mkdtemp(join(tmpdir(), "sbkb-typography-"));
const extensionDir = join(artifactDir, "zoom-extension");
await mkdir(extensionDir, { recursive: true });
await writeFile(join(extensionDir, "manifest.json"), JSON.stringify({
  manifest_version: 3,
  name: "Local typography regression",
  version: "1",
  permissions: ["tabs"],
  background: { service_worker: "zoom.js" },
}));
await writeFile(join(extensionDir, "zoom.js"), "chrome.runtime.onInstalled.addListener(() => {});");

const vite = await createServer({
  cacheDir: join(artifactDir, "vite-cache"),
  server: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: "http://127.0.0.1:1" } } },
});
const viewports = [
  { width: 1920, height: 1080 }, { width: 1440, height: 900 },
  { width: 1366, height: 768 }, { width: 1024, height: 768 },
  { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 320, height: 740 },
];
const id = (suffix: string) => "10000000-0000-4000-8000-" + suffix.padStart(12, "0");
const session = id("101");
const draft = id("201");
const run = id("211");
const goal = id("221");
const date = "2026-01-01T00:00:00.000Z";
const title = "人工教材の長い名称と参加者が読む説明".repeat(5);
const mapInstructions = "植物のはたらきについて、知っていることをまとめましょう。\n"
  + "根から吸収された水が葉に届く道すじと、光合成で使われるものを説明してください。".repeat(6)
  + "\nhttps://example.test/" + "synthetic-path".repeat(18);
const graphTypes = ["PRIOR", "KB", "INTEGRATION"] as const;
type MapType = typeof graphTypes[number];
const stages = graphTypes.map((type, index) => ({
  id: id(String(300 + index)), sessionId: session, stageType: type + "_MAP",
  orderIndex: index, status: "IN_PROGRESS", startedAt: date, completedAt: null,
  mapId: id(String(310 + index)),
}));
const material = {
  id: draft, seriesId: id("202"), version: 1, editRevision: 1, state: "DRAFT", foundationVersionId: null,
  createdAt: date, updatedAt: date, completedAt: null,
  body: { title, researcherDescription: "", videoRef: "", sbInstructions: "", kbInstructions: "", integrationInstructions: "", kitId: null, seedConceptItemIds: [], integrationSeconds: null },
};
const runData = {
  id: run, name: "人工実施の長い名称".repeat(12), materialTitle: title, materialVersion: 1,
  catalogVersionId: draft, materialVersionId: draft, integrationDeadlineMode: "manual_only",
  state: "PREPARING", runKind: "normal", createdAt: date, visibilityRevision: 0,
  integrationSeconds: null, registeredSessions: 0, plannedParticipants: 50, canHide: true,
};
const participantModes = [
  {
    flowMode: "enabled",
    startLabel: "実施開始",
    guidance: "学習者フローは有効です。登録した参加者が1人以上いる状態で、研究者が実施を開始してください。",
  },
  {
    flowMode: "disabled",
    startLabel: "実施開始（未公開）",
    guidance: "学習者向け機能は現在利用できません。管理者に利用設定の確認を依頼してください。",
  },
  {
    flowMode: "preview",
    startLabel: "実施開始（模擬検証専用）",
    guidance: "模擬検証専用です。合成データだけを使用してください。開始には参加者セッションが1人以上必要です。",
  },
] as const;
const participants = [{
  id: id("231"), label: "人工参加者", status: "NOT_STARTED", registeredAt: date,
  credentialGeneration: 1, deviceGeneration: 0, activeClientId: null,
  completedStages: 0, activeStageCount: 0, currentStageType: null, clients: [],
}];
function graph(type: MapType) {
  const stage = stages[graphTypes.indexOf(type)];
  const mapId = stage.mapId;
  const concepts = [
    { id: id("401"), mapId, label: "人工概念", positionX: 160, positionY: 132, isSeed: type === "PRIOR", createdAt: date, updatedAt: date },
    { id: id("402"), mapId, label: "人工概念の葉", positionX: 530, positionY: 160, createdAt: date, updatedAt: date },
  ];
  const links = [{ id: id("403"), mapId, label: "長い関係語の折り返しと表示位置の確認", sourceConceptId: concepts[0].id, targetConceptId: concepts[1].id, labelPositionX: 436, labelPositionY: 194, createdAt: date, updatedAt: date }];
  return {
    id: mapId, type, status: "DRAFT", title: null, createdAt: date, submittedAt: null, basedOnMapId: null,
    kitDefinitionId: type === "PRIOR" ? null : id("510"), kitDefinitionName: type === "PRIOR" ? null : "人工キット",
    kitConcepts: [{ kitConceptItemId: "c1", label: "人工概念", imported: false }],
    kitLinks: [{ kitLinkItemId: "r1", label: "人工関係", used: false }], availableKitDefinitions: [],
    sessionId: session, sessionStageId: stage.id, sessionStageStatus: "IN_PROGRESS",
    sessionProtocolKey: "SBKB_INTEGRATION_V1", concepts, links,
  };
}

function luminance(hex: string) {
  return hex.match(/../g)!.map((part) => Number.parseInt(part, 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index], 0);
}
async function noPageOverflow(page: Page, location: string) {
  const width = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert.ok(width.page <= width.viewport, location + " " + JSON.stringify(width));
}
async function font(locator: Locator, minimum: number) {
  const px = await locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
  assert.ok(px >= minimum, `expected at least ${minimum}px, got ${px}px`);
}
async function contained(locator: Locator) {
  const rects = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    return {
      left: rect.left, right: rect.right, width: innerWidth,
      clipped: [...range.getClientRects()].some((line) => line.width > 0 && (line.left < rect.left - 1 || line.right > rect.right + 1)),
    };
  });
  assert.ok(rects.left >= -1 && rects.right <= rects.width + 1 && !rects.clipped, JSON.stringify(rects));
}

await vite.listen();
const url = new URL(vite.resolvedUrls!.local[0]!);
let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
try {
  const local = context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: ["--disable-extensions-except=" + extensionDir, "--load-extension=" + extensionDir],
    viewport: viewports[2],
  });
  const page = local.pages()[0] ?? await local.newPage();
  let identity: "signed-out" | "researcher" | "learner" = "signed-out";
  let type: MapType = "PRIOR";
  let participantFlowMode: typeof participantModes[number]["flowMode"] = "enabled";
  let participantRunKind: "normal" | "rehearsal" = "normal";
  let authRelease!: () => void;
  let markAuthSeen!: () => void;
  const authHold = new Promise<void>((resolve) => { authRelease = resolve; });
  const authSeen = new Promise<void>((resolve) => { markAuthSeen = resolve; });
  await page.route("**/*", async (route) => {
    const request = new URL(route.request().url());
    const path = request.pathname;
    if (request.origin !== url.origin) return route.abort();
    if (!path.startsWith("/api/")) return route.continue();
    if (path === "/api/me") {
      if (identity === "signed-out") {
        markAuthSeen();
        await authHold;
        return route.fulfill({ status: 401, json: { message: "人工の認証エラー" } });
      }
      return route.fulfill({ json: identity === "researcher" ? { role: identity } : {
        role: identity, sessionId: session, protocolKey: "SBKB_INTEGRATION_V1", flowAvailable: true, runState: "RUNNING",
      } });
    }
    const map = graph(type);
    let data: unknown;
    if (path.endsWith("/claim")) data = { clientId: id("501"), ownership: "OWNED", deviceGeneration: 1 };
    else if (path.endsWith("/flow")) data = {
      session: { id: session, status: "IN_PROGRESS", protocolKey: "SBKB_INTEGRATION_V1", integrationDeadlineMode: "manual_only" },
      serverNow: date, stages, currentStage: stages[graphTypes.indexOf(type)], nextStage: null,
      currentMapSubmitted: false, currentIntegrationMapExists: type === "INTEGRATION", currentMapAutoSubmittedAt: null,
    };
    else if (path === "/api/experiment-material") data = { sbInstructions: mapInstructions, kbInstructions: mapInstructions, integrationInstructions: mapInstructions };
    else if (path === "/api/maps/" + map.id) data = map;
    else if (path.endsWith("/integration-kb-reference")) {
      const kb = graph("KB");
      data = { mapType: "KB", mapId: kb.id, concepts: kb.concepts, links: kb.links };
    }
    else if (path.endsWith("/undo-redo")) data = { mapId: map.id, status: "AVAILABLE", sequenceNumber: 0, canUndo: false, canRedo: false };
    else if (path.endsWith("/access")) data = { access: "ALLOWED" };
    else if (path.endsWith("/events")) data = { logSaved: true, eventId: id("502"), sequenceNumber: "1" };
    else if (path.endsWith("/delivery-status")) data = { clientReported: [], serverVerified: [] };
    else if (path === "/api/research/materials/" + draft) data = material;
    else if (path === "/api/research/materials/assets") data = { assets: [] };
    else if (path === "/api/research/experiment-runs/material-versions") data = { versions: [{ id: draft, materialVersionId: draft, version: 1, title, integrationSeconds: null }] };
    else if (path === "/api/research/experiment-runs") data = { runs: [{ ...runData, hidden: request.searchParams.get("visibility") === "hidden" }] };
    else if (path === "/api/research/experiment-runs/" + run + "/participants") {
      const startAvailable = participantFlowMode !== "disabled";
      data = {
        run: { ...runData, runKind: participantRunKind, registeredSessions: participants.length },
        flowMode: participantFlowMode, learnerFlowAvailable: startAvailable, startAvailable,
        participants, withdrawals: [],
      };
    }
    else if (path === "/api/research/goal-maps") data = { goalMaps: [{ id: goal, title, conceptCount: 2, linkCount: 1, createdAt: date }] };
    else if (path === "/api/research/goal-maps/" + goal + "/deletion-preview") data = { id: goal, title, conceptCount: 2, linkCount: 1, signature: "synthetic" };
    else return route.fulfill({ status: 404, json: { error: "synthetic_not_found" } });
    return route.fulfill({ json: data });
  });
  const worker = local.serviceWorkers()[0] ?? await local.waitForEvent("serviceworker");
  async function scale(factor: number) {
    await worker.evaluate(async (factor) => {
      const api = (globalThis as unknown as { chrome: { tabs: {
        query: (q: { active: true }) => Promise<{ id: number }[]>;
        setZoom: (tab: number, scale: number) => Promise<void>;
      } } }).chrome;
      const [tab] = await api.tabs.query({ active: true });
      await api.tabs.setZoom(tab.id, factor);
    }, factor);
    await page.waitForFunction((factor) => Math.abs(devicePixelRatio - factor) < 0.02, factor);
  }
  await page.goto(url.href);
  const access = page.getByLabel("アクセスコード", { exact: true });
  await access.waitFor();
  await page.keyboard.press("Tab");
  assert.equal(await access.evaluate((element) => element.matches(":focus-visible")), true);
  await font(page.locator(".home-access-form > label"), 14);
  await font(access, 16);
  assert.equal(await access.evaluate((element) => getComputedStyle(element, "::placeholder").color), "rgb(66, 74, 69)");
  assert.equal(await page.locator(".home-development-note").count(), 0);
  assert.equal(await page.getByText("学習者にはセッション専用コードを渡してください。研究者コードは共有しないでください。", { exact: true }).count(), 0);
  assert.equal(await access.getAttribute("aria-describedby"), "access-code-help");
  await font(page.locator("#access-code-help"), 16);
  await access.fill("SYNTHETIC-INVALID-ACCESS-CODE-123456789");
  const continueButton = page.getByRole("button", { name: "続行", exact: true });
  await access.press("Enter");
  await page.getByRole("button", { name: "確認中…" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "確認中…" }).isDisabled(), true);
  await authSeen;
  authRelease();
  await page.getByRole("alert").waitFor();
  assert.equal(await access.getAttribute("aria-invalid"), "true");
  assert.equal(await continueButton.isEnabled(), true);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await noPageOverflow(page, "access " + viewport.width);
    await contained(continueButton);
  }

  identity = "researcher";
  await page.evaluate(() => sessionStorage.setItem("stage1-access-token", "SYNTHETIC-ONLY"));
  await page.goto(new URL("/research/materials/" + draft, url).href);
  const missing = page.locator(".material-checklist .is-missing small").first();
  await missing.waitFor();
  await font(missing, 14);
  const checklist = await missing.evaluate((element) => {
    const style = getComputedStyle(element);
    let parent = element.parentElement!;
    while (parent.parentElement && getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)") parent = parent.parentElement;
    return { color: style.color, opacity: style.opacity, background: getComputedStyle(parent).backgroundColor };
  });
  assert.deepEqual(checklist, { color: "rgb(121, 53, 46)", opacity: "1", background: "rgb(255, 255, 255)" });
  assert.ok(1.05 / (luminance("79352e") + 0.05) >= 7);
  await font(page.locator(".material-note p").first(), 16);

  await page.goto(new URL("/research/experiment-runs/new", url).href);
  await font(page.locator(".run-fixed-summary .material-note p"), 16);
  await page.goto(new URL("/research/experiment-runs?visibility=hidden", url).href);
  await font(page.getByText(/復元すると、すべての研究者/), 16);
  for (const runKind of ["normal", "rehearsal"] as const) {
    participantRunKind = runKind;
    for (const { flowMode, startLabel, guidance } of participantModes) {
      participantFlowMode = flowMode;
      await page.goto(new URL("/research/experiment-runs/" + run, url).href);
      await font(page.locator(".participant-data-scope"), 16);
      await font(page.locator(".participant-register + p"), 16);
      const gate = page.locator("#experiment-start-gate");
      const start = page.getByRole("button", { name: startLabel, exact: true });
      assert.equal(await gate.textContent(), guidance);
      assert.equal(await gate.evaluate((element) => getComputedStyle(element).fontSize), "16px");
      assert.equal(await start.getAttribute("aria-describedby"), "experiment-start-gate");
      assert.equal(await start.isDisabled(), flowMode === "disabled");
      const table = page.locator(".participants-table");
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        const condition = `participant ${runKind}/${flowMode}/${viewport.width}px`;
        await noPageOverflow(page, condition);
        await contained(gate);
        const gateFits = await gate.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          const summary = element.previousElementSibling!.getBoundingClientRect();
          const stats = element.nextElementSibling!.getBoundingClientRect();
          return element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
            && summary.bottom <= bounds.top && bounds.bottom <= stats.top;
        });
        assert.ok(gateFits, condition + " guidance must fit between its surrounding sections");
        if (viewport.width <= 1024) {
          const tableLayout = await table.evaluate((element) => {
            const region = element.parentElement!;
            region.scrollLeft = 24;
            const measurement = {
              table: element.getBoundingClientRect().width,
              client: region.clientWidth, scroll: region.scrollWidth, position: region.scrollLeft,
            };
            region.scrollLeft = 0;
            return measurement;
          });
          assert.ok(tableLayout.table >= 1070 && tableLayout.scroll > tableLayout.client && tableLayout.position === 24,
            condition + " participant table must scroll within its own region " + JSON.stringify(tableLayout));
        }
      }
      const register = page.locator("#participant-label");
      const registerButton = page.locator(".participant-register button");
      assert.ok(await registerButton.isDisabled());
      await register.fill(title.slice(0, 64));
      await register.focus();
      await page.keyboard.press("Tab");
      assert.ok(await registerButton.evaluate((element) => document.activeElement === element && element.matches(":focus-visible")));
      await page.keyboard.press("Shift+Tab");
      assert.ok(await register.evaluate((element) => document.activeElement === element && element.matches(":focus-visible")));
      await noPageOverflow(page, `participant ${runKind}/${flowMode}/320px after keyboard navigation`);
      console.log(`Participant management ${runKind}/${flowMode}: guidance, start state, table and keyboard at seven widths PASS`);
    }
  }

  await page.goto(new URL("/research/goal-maps", url).href);
  const remove = page.getByRole("button", { name: "下書きを削除", exact: true });
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "ゴールマップの下書きを削除" });
  const cancel = dialog.getByRole("button", { name: "キャンセル" });
  const confirm = dialog.getByRole("button", { name: "この下書きを削除" });
  assert.equal(await cancel.evaluate((element) => document.activeElement === element), true);
  for (const factor of [1, 1.25, 1.5, 2]) {
    await page.setViewportSize(factor === 1 ? viewports[6] : viewports[2]);
    await scale(factor);
    await noPageOverflow(page, "goal dialog " + factor);
    await contained(dialog.locator("code"));
    await contained(dialog.locator("dd").first());
    await contained(cancel);
    await contained(confirm);
  }
  await page.keyboard.press("Tab");
  assert.equal(await confirm.evaluate((element) => document.activeElement === element), true);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await remove.evaluate((element) => document.activeElement === element), true);
  await scale(1);

  identity = "learner";
  for (const currentType of graphTypes) {
    type = currentType;
    await page.goto(new URL("/maps/" + graph(type).id, url).href);
    const details = page.locator(".experiment-task-instructions");
    const summary = details.locator("summary");
    const paragraph = details.locator("p");
    const column = page.locator(".map-editor-canvas-column > .concept-canvas-section > .concept-canvas-viewport > .concept-canvas");
    await column.waitFor();
    if (type === "INTEGRATION") {
      const materials = page.locator(".learner-board [data-opens=materials]");
      if (await materials.count() && await materials.getAttribute("aria-expanded") !== "true") await materials.click();
      await page.getByRole("region", { name: "本人が提出したKit-Buildマップ", exact: true }).waitFor();
      if (await materials.count()) await materials.click();
    }
    const node = column.locator(".concept-node h3").first();
    const label = column.locator(".link-connector-label").first();
    const save = page.locator(".map-editor-save-status");
    assert.equal(await column.locator(".concept-node").first().evaluate((element) => element.offsetWidth), 168);
    // The SB seed badge shares the compact node's vertical space with the label.
    assert.equal(await node.evaluate((element) => getComputedStyle(element).fontSize), type === "PRIOR" ? "17px" : "21px");
    assert.equal(await label.evaluate((element) => getComputedStyle(element).fontSize), "14px");
    assert.equal(await save.evaluate((element) => getComputedStyle(element).fontSize), await save.evaluate((element) => element.closest(".learner-board") !== null) ? "13px" : "12px");
    for (const factor of [1, 1.25, 1.5, 2]) {
      for (const viewport of factor === 1 ? viewports : [viewports[2]]) {
        await page.setViewportSize(viewport);
        await scale(factor);
        const canvasHeight = () => column.evaluate((element) => element.parentElement!.getBoundingClientRect().height);
        const closedHeight = await canvasHeight();
        await summary.press("Enter");
        assert.equal(await details.getAttribute("open"), "");
        assert.equal(await paragraph.textContent(), mapInstructions);
        await font(paragraph, 16);
        await noPageOverflow(page, `${type}/${viewport.width}/${factor}`);
        await contained(paragraph);
        assert.equal(await canvasHeight(), closedHeight);
        await summary.press("Space");
        assert.equal(await details.getAttribute("open"), null);
        assert.equal(await canvasHeight(), closedHeight);
      }
    }
    console.log(`${type}: task explanation fits seven viewport widths and four Chromium zoom levels`);
    await scale(1);
  }
  console.log("Phase-one typography Chromium regression: PASS");
} finally {
  await context?.close();
  await vite.close();
}
