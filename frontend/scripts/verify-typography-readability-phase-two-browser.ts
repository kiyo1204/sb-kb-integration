import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "playwright";
import { createServer } from "vite";

const output = process.env.TYPOGRAPHY_PHASE_TWO_OUTPUT ?? await mkdtemp(join(tmpdir(), "sbkb-type2-"));
const extension = join(output, "zoom-extension");
await mkdir(extension, { recursive: true });
await writeFile(join(extension, "manifest.json"), JSON.stringify({
  manifest_version: 3, name: "Local typography zoom", version: "1",
  permissions: ["tabs"], background: { service_worker: "zoom.js" },
}));
await writeFile(join(extension, "zoom.js"), "chrome.runtime.onInstalled.addListener(() => {});");

const css = await readFile(new URL("../src/typography-readability.css", import.meta.url), "utf8");
const phaseTwoStart = css.indexOf("/* Typography phase two.");
assert.ok(phaseTwoStart > 0, "phase-two stylesheet section missing");

const id = (suffix: number) => "10000000-0000-4000-8000-" + String(suffix).padStart(12, "0");
const date = "2026-01-01T00:00:00.000Z";
const sessionId = id(1);
const stageId = id(2);
const mapId = id(3);
const goalId = id(4);
const conceptId = id(5);
const instruction = "植物のはたらきについて、概念と関係語でつないで説明してください。".repeat(5);
const goalTitle = "人工教材・植物のはたらき";
const concept = { id: conceptId, mapId, label: "人工概念", positionX: 80, positionY: 85, isSeed: false, createdAt: date, updatedAt: date };
const secondConcept = { ...concept, id: id(7), label: "人工概念の葉", positionX: 510 };
const link = { id: id(8), mapId, label: "人工の関係語", sourceConceptId: concept.id,
  targetConceptId: secondConcept.id, labelPositionX: 390, labelPositionY: 129, createdAt: date, updatedAt: date };
const map = {
  id: mapId, type: "PRIOR", status: "DRAFT", title: null, createdAt: date, submittedAt: null, kitDefinitionId: null, kitDefinitionName: null,
  concepts: [concept, secondConcept], links: [link], kitConcepts: [], kitLinks: [], availableKitDefinitions: [],
  sessionId, sessionStageId: stageId, sessionStageStatus: "IN_PROGRESS", sessionProtocolKey: "SBKB_INTEGRATION_V1",
};
type Scene = "goal" | "map" | "instructions" | "kb" | "integration" | "waiting" | "lesson" | "survey" | "completed" | "ended";

async function checkText(target: Locator, size: number, color = "rgb(0, 0, 0)") {
  await target.waitFor();
  const style = await target.evaluate((element) => {
    const computed = getComputedStyle(element);
    return { size: Number.parseFloat(computed.fontSize), color: computed.color };
  });
  assert.deepEqual(style, { size, color });
}

async function checkGoalHeading(page: Page, width: number) {
  const eyebrow = page.locator(".goal-map-page-heading .eyebrow");
  await eyebrow.waitFor();
  assert.equal(await eyebrow.innerText(), "研究者 / 教材管理");
  const rendered = await eyebrow.evaluate((element) => {
    const { color, fontSize } = getComputedStyle(element);
    let background: string | undefined;
    for (let current: Element | null = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.opacity !== "1" || style.backgroundImage !== "none") break;
      if (style.backgroundColor === "rgba(0, 0, 0, 0)") continue;
      if (style.backgroundColor.startsWith("rgb(")) background = style.backgroundColor;
      break;
    }
    if (!background) throw new Error("Goal map heading background must resolve to an opaque color");
    const box = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const textBoxes = Array.from(range.getClientRects());
    return {
      color, fontSize, background,
      textFits: textBoxes.length > 0 && textBoxes.every(
        (line) => line.left >= Math.max(0, box.left) && line.right <= Math.min(innerWidth, box.right) &&
          line.top >= box.top && line.bottom <= box.bottom,
      ),
      pageFits: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  const luminance = (color: string) => {
    const channels = color.match(/\d+/g)?.map(Number);
    assert.equal(channels?.length, 3, "Expected computed RGB color");
    return channels!.map((channel) => channel / 255)
      .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
  };
  const contrast = (Math.max(luminance(rendered.color), luminance(rendered.background)) + 0.05) /
    (Math.min(luminance(rendered.color), luminance(rendered.background)) + 0.05);
  console.log(`Goal map eyebrow ${width}px: ${rendered.color} on ${rendered.background}, ${rendered.fontSize}, ${contrast.toFixed(2)}:1`);
  assert.ok(contrast >= 4.5, `Goal map eyebrow ${width}px: contrast ${contrast.toFixed(2)}:1 is below 4.5:1`);
  assert.equal(rendered.color, "rgb(0, 0, 0)", `Goal map eyebrow ${width}px: foreground`);
  assert.equal(rendered.fontSize, "14px");
  assert.ok(rendered.textFits, `Goal map eyebrow ${width}px: text is clipped`);
  assert.ok(rendered.pageFits, `Goal map list ${width}px: page overflows`);
}

async function editStyles(page: Page, styles: string) {
  await page.evaluate((styles) => {
    const element = Array.from(document.querySelectorAll("style[data-vite-dev-id]"))
      .find((entry) => entry.getAttribute("data-vite-dev-id")?.endsWith("/typography-readability.css"));
    if (!element) throw new Error("Vite typography stylesheet missing");
    element.textContent = styles;
  }, styles);
}

async function canvasGeometry(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector(".concept-canvas-viewport");
    const status = document.querySelector(".map-editor-save-status");
    const nodes = document.querySelectorAll(".map-editor-canvas-column .concept-node");
    const label = document.querySelector(".map-editor-canvas-column .link-connector-label");
    const path = document.querySelector(".map-editor-canvas-column .concept-edge-path[marker-end]");
    if (!canvas || !status || nodes.length !== 2 || !label || !path) throw new Error("Map fixture incomplete");
    const rect = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height];
    };
    const { top, left, right, bottom } = canvas.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(status);
    return {
      canvas: rect(canvas), status: rect(status), lines: range.getClientRects().length,
      visibleArea: Math.max(0, Math.min(right, innerWidth) - Math.max(left, 0)) *
        Math.max(0, Math.min(bottom, innerHeight) - Math.max(top, 0)),
      role: status.getAttribute("role"), live: status.getAttribute("aria-live"),
      scroll: [scrollX, scrollY, canvas.scrollLeft, canvas.scrollTop],
      nodes: Array.from(nodes, rect), link: rect(label), path: path.getAttribute("d"),
    };
  });
}

const vite = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: "http://127.0.0.1:1" } } },
});
try {
  await vite.listen();
  const url = new URL(vite.resolvedUrls!.local[0]);
  const local = await chromium.launchPersistentContext(await mkdtemp(join(tmpdir(), "sbkb-type2-profile-")), {
    channel: "chromium", headless: true, locale: "ja-JP",
    args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension, "--disable-background-networking"],
  });
  try {
    const page = local.pages()[0] ?? await local.newPage();
    await page.addInitScript("globalThis.__name = (fn) => fn;");
    await page.addInitScript(() => {
      if (location.protocol === "http:") sessionStorage.setItem("stage1-access-token", "TEST_ONLY_SYNTHETIC_TOKEN");
    });
    let scene: Scene = "goal";
    let writeAttempted = false;
    await page.route("**/*", (route) => {
      const request = new URL(route.request().url());
      if (request.origin !== url.origin) return route.abort();
      const path = request.pathname;
      if (!path.startsWith("/api/")) return route.continue();
      let data: unknown;
      if (path === "/api/me") data = scene === "goal" ? { role: "researcher" } : {
        role: "learner", sessionId, protocolKey: "SBKB_INTEGRATION_V1", flowAvailable: true,
        runState: scene === "ended" ? "ENDED" : "RUNNING",
      };
      else if (path.endsWith("/claim")) data = { clientId: id(6), ownership: "OWNED", deviceGeneration: 1 };
      else if (path.endsWith("/flow")) {
        const stageType = scene === "kb" ? "KB_MAP" : scene === "integration" ? "INTEGRATION_MAP" : scene === "lesson" ? "LESSON" : scene === "survey" ? "SURVEY" : "PRIOR_MAP";
        const stage = { id: stageId, sessionId, stageType, orderIndex: 0,
          status: scene === "map" || scene === "lesson" || scene === "survey" ? "IN_PROGRESS" : "PENDING", startedAt: date, completedAt: null, mapId };
        data = { session: { id: sessionId, status: scene === "waiting" ? "NOT_STARTED" : scene === "completed" ? "COMPLETED" : "IN_PROGRESS", protocolKey: "SBKB_INTEGRATION_V1",
          integrationDeadlineMode: "manual_only", lessonVideoUrl: "https://example.test/artificial.mp4" }, stages: [stage], currentStage: scene === "completed" ? null : stage, nextStage: null,
          currentMapSubmitted: false, currentIntegrationMapExists: false, serverNow: date };
      } else if (path === "/api/experiment-status") data = { state: scene === "ended" ? "ENDED" : "RUNNING" };
      else if (path === "/api/experiment-material") data = { sbInstructions: instruction, kbInstructions: instruction, integrationInstructions: instruction };
      else if (path.endsWith("/survey")) data = { questions: [{ id: "q1", kind: "TEXT", required: false, prompt: "人工データの質問", config: {} }], answers: [] };
      else if (path.endsWith("/completed-maps")) data = { maps: [] };
      else if (path === "/api/research/goal-maps") data = { goalMaps: [{ id: goalId, title: goalTitle, conceptCount: 2, linkCount: 1, createdAt: date, kitDefinitionId: null, kitDefinitionName: null }] };
      else if (path === "/api/research/goal-maps/" + goalId + "/deletion-preview") data = { id: goalId, title: goalTitle, conceptCount: 2, linkCount: 1, signature: "synthetic" };
      else if (path === "/api/maps/" + goalId) data = { ...map, id: goalId, type: "GOAL", title: goalTitle, sessionId: null, sessionStageId: null, sessionProtocolKey: null };
      else if (path === "/api/maps/" + mapId) {
        if (writeAttempted) return route.fulfill({ status: 503, json: { error: "synthetic_unavailable" } });
        data = map;
      } else if (path === "/api/concepts/" + conceptId + "/label" && route.request().method() === "PATCH") {
        writeAttempted = true;
        return route.abort("failed");
      } else if (path.endsWith("/undo-redo")) data = { status: "AVAILABLE", canUndo: false, canRedo: false };
      else if (path.endsWith("/access")) data = { access: "ALLOWED" };
      else if (path.endsWith("/events")) data = { logSaved: true, eventId: id(9), sequenceNumber: "1" };
      else if (path.endsWith("/delivery-status")) data = { clientReported: [], serverVerified: [] };
      else return route.fulfill({ status: 404, json: { error: "synthetic_not_found" } });
      return route.fulfill({ json: data });
    });

    const worker = local.serviceWorkers()[0] ?? await local.waitForEvent("serviceworker");
    async function zoom(factor: number) {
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
      assert.equal(Math.round(actual * 100), factor * 100);
      await page.waitForFunction((expected) => Math.abs(devicePixelRatio - expected) < 0.02, factor);
    }

    await page.goto(new URL("/research/goal-maps", url).href);
    await checkText(page.locator(".goal-map-list-heading .home-card-kicker").first(), 14);
    for (const [width, height] of [[1366, 768], [390, 844], [320, 740]]) {
      await page.setViewportSize({ width, height });
      await checkGoalHeading(page, width);
      const remove = page.getByRole("button", { name: "下書きを削除", exact: true });
      await remove.press("Enter");
      const dialog = page.getByRole("dialog", { name: "ゴールマップの下書きを削除" });
      const cancel = dialog.getByRole("button", { name: "キャンセル", exact: true });
      const confirm = dialog.getByRole("button", { name: "この下書きを削除", exact: true });
      await cancel.waitFor();
      assert.ok(await dialog.evaluate((element) =>
        element.matches(":modal") && !element.contains(document.querySelector(".goal-map-page-heading .eyebrow"))));
      assert.ok(await cancel.evaluate((element) => document.activeElement === element));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.keyboard.press("Tab");
      assert.ok(await confirm.evaluate((element) => document.activeElement === element));
      await page.keyboard.press("Shift+Tab");
      assert.ok(await cancel.evaluate((element) => document.activeElement === element));
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await remove.evaluate((element) => document.activeElement === element && element.matches(":focus-visible")));
      console.log(`Goal map deletion dialog ${width}px: modal, keyboard cancel and focus return PASS`);
      await page.screenshot({ path: join(output, "goal-list-" + width + ".png") });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(new URL("/maps/" + goalId, url).href);
    await checkText(page.locator(".map-editor-title > span"), 14);

    scene = "instructions";
    await page.goto(new URL("/sessions/" + sessionId, url).href);
    const prose = page.locator('section[aria-label="P04 課題説明"] > p').first();
    await checkText(prose, 16);
    for (const width of [1920, 1440, 1366, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const factors = width === 1366 ? [1, 1.25, 1.5, 2] : [1];
      for (const factor of factors) {
        await zoom(factor);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, width + " / " + factor);
        await page.screenshot({ path: join(output, "instructions-" + width + "-" + factor + ".png") });
      }
      await zoom(1);
    }
    const instructionScenes = [
      ["kb", 'section[aria-label="P04 課題説明"] > p', 16],
      ["integration", 'section[aria-label="P04 課題説明"] > p', 16],
      ["waiting", ".session-practice-card > div > p", 16],
      ["lesson", ".stage1-confirm-video", 16],
      ["survey", ".learner-survey > small", 14],
      ["completed", 'section[aria-label="P08 完了・待機"] > p', 16],
    ] as const;
    for (const [next, selector, size] of instructionScenes) {
      scene = next;
      await page.goto(new URL("/sessions/" + sessionId, url).href);
      await checkText(page.locator(selector).first(), size);
    }
    scene = "ended";
    await page.goto(new URL("/sessions/" + sessionId, url).href);
    await checkText(page.locator(".learner-experiment-ended > .session-card > p").first(), 16);

    scene = "map";
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(new URL("/maps/" + mapId, url).href);
    const status = page.locator(".map-editor-save-status");
    await status.getByText("保存済み", { exact: true }).waitFor();
    await checkText(status, await status.evaluate(el => el.closest(".learner-board") !== null) ? 13 : 12);
    const node = page.locator(".map-editor-canvas-column .concept-node").first();
    await node.press("Enter");
    const drawer = page.locator(".map-editor-drawer");
    await drawer.locator("input").first().fill("人工データの編集");
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await status.getByText("反映未確認", { exact: true }).waitFor();
    assert.equal(writeAttempted, true);
    assert.equal(await status.getAttribute("role"), "status");
    await page.evaluate(() => document.fonts.ready);
    await editStyles(page, css.slice(0, phaseTwoStart));
    const current = await canvasGeometry(page);
    await editStyles(page, css);
    const adopted = await canvasGeometry(page);
    assert.deepEqual(adopted, current, "Color-only status changes must preserve the canvas and link geometry");
    assert.ok(adopted.visibleArea > 0);
    await page.screenshot({ path: join(output, "unverified-390.png") });
    const back = page.getByRole("link", { name: /セッション画面へ戻る/ });
    await back.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await back.evaluate((element) => element.matches(":focus-visible") && element === document.activeElement), true);
    await writeFile(join(output, "canvas-390.json"), JSON.stringify({ current, adopted }, null, 2));
    console.log("Phase two typography: goal headings and deletion dialog at 1366/390/320px; learner instructions at 7 widths and Chromium 100–200%; waiting, lesson, survey, completed and ended; 390px unverified geometry and keyboard focus: PASS");
  } catch (error) {
    const page = local.pages()[0];
    if (page) {
      await page.screenshot({ path: join(output, "failure.png") }).catch(() => {});
      const text = await page.locator("body").textContent().catch(() => null);
      await writeFile(join(output, "failure.txt"), text ?? "No page text");
    }
    throw error;
  } finally {
    await local.close();
  }
} finally {
  await vite.close();
}
