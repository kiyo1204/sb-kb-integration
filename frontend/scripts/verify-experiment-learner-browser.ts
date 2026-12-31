import { integrationLayout, setIntegrationMaterialsOpen, verifyIntegrationBoardPanelLayout } from "./integration-panel-resize-check";
// TEST ONLY. Actual API and fresh browser Session supplied by parent verification.
import assert from "node:assert/strict";
import { checkFeedbackHeading } from "./map-readability-check";
import { dragKitPart, exposedBoardDropY, verifyProductionKitDrawerDrops } from "./kit-drawer-drop-check";
import { duplicateConceptWarning, verifyDuplicateConceptWarning } from "./duplicate-concept-warning-check";
import { checkIntegrationCanvas, dropNearIntegrationEdge, readIntegrationCanvas } from "./integration-canvas-check";
import { chromium, type Request } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { requestDigest } from "../src/client-identity";
const base = process.env.API_BASE_URL!;
let token = process.env.EXPERIMENT_BROWSER_TOKEN!,
  sid = process.env.EXPERIMENT_BROWSER_SESSION!,
  runId = process.env.EXPERIMENT_BROWSER_RUN!;
const skipRehearsalKb = process.env.VERIFY_REHEARSAL_KB_SKIP_BROWSER === "1";
const submitRehearsalKb = process.env.VERIFY_REHEARSAL_KB_SUBMIT_BROWSER === "1";
const host = process.env.REHEARSAL_BROWSER_VITE_HOST ?? "127.0.0.1";
const vite = await createServer({
  server: {
    host,
    port: 0,
    proxy: { "/api": { target: base, changeOrigin: true } },
  },
});
await vite.listen();
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? "msedge",
  headless: true,
});
const outputRoot =
  process.env.LEARNER_SCREENSHOT_DIR ?? join(tmpdir(), "sbkb-learner-preview");
await mkdir(outputRoot, { recursive: true });
const dir = await mkdtemp(join(outputRoot, "attempt-"));
let releaseDeliveryGate = () => {};
const deliveryRouteTasks = new Set<Promise<void>>();
const practiceTrace: { case: string; phase: string; kind: string }[] = [];
const practiceGates = new Set<() => void>();
const practiceRouteTasks = new Set<Promise<void>>();

async function exposedConceptPoint(target: import("playwright").Locator) {
  return target.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    for (const y of [0.5, 0.25, 0.75]) {
      for (const x of [0.5, 0.25, 0.75]) {
        const offset = { x: rect.width * x, y: rect.height * y };
        const point = { x: rect.left + offset.x, y: rect.top + offset.y };
        const hit = document.elementFromPoint(point.x, point.y);
        if (hit && node.contains(hit)) return { offset, point };
      }
    }
    throw new Error(`No exposed drop point on concept ${node.getAttribute("data-concept-id")}`);
  });
}
async function assertReferenceMapFits(region: import("playwright").Locator, label: string) {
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
function tracePractice(testCase: string, phase: string, kind: string) {
  if (practiceTrace.length >= 40) return;
  practiceTrace.push({ case: testCase, phase, kind });
}
async function reauthenticateIntegration(page: import("playwright").Page) {
  const path = new URL(page.url()).pathname;
  await page.keyboard.press("Control+Alt+k");
  const command = page.getByRole("textbox", { name: "操作コード", exact: true });
  await command.fill("switch-code");
  await command.press("Enter");
  const accessCode = page.locator("#home-access-code");
  await accessCode.fill(token);
  await accessCode.press("Enter");
  await page.getByRole("button", { name: "続ける", exact: true }).click();
  await page.waitForURL(url => url.pathname === path);
  await page.getByRole("heading", { name: "統合マップ", exact: true }).waitFor();
}

// The editor initializes its toolbar from the loaded map on a fresh navigation.
async function openFreshIntegrationMaterials(page: import("playwright").Page) {
  await page.waitForURL("**/maps/*");
  const state = await page.evaluate(async () => {
    const modulePath = "/src/auth-client.ts";
    const { apiFetch } = await import(/* @vite-ignore */ modulePath) as {
      apiFetch: (path: string) => Promise<Response>;
    };
    const id = location.pathname.split("/").at(-1);
    const response = await apiFetch("/api/maps/" + id);
    if (!response.ok) throw new Error("Integration map read failed");
    return response.json() as Promise<{ type: string; status: string; sessionProtocolKey: string | null }>;
  });
  assert.equal(state.type, "INTEGRATION");
  const layout = integrationLayout({ learner: true, protocol: state.sessionProtocolKey,
    status: state.status, deadlineRestore: false, submittedGraphUnverified: false });
  const materials = page.getByRole("region", { name: "統合に使う資料", exact: true });
  if (layout === "board") {
    // The full-screen wrapper is visible even when the editor shell uses display: contents.
    await page.locator('.learner-board[data-kind="INTEGRATION"]').waitFor();
    await setIntegrationMaterialsOpen(page, materials, layout, true);
  } else {
    await page.locator(".map-editor-page.is-integration").waitFor();
  }
  return layout;
}

async function verifyManualIntegrationAfterDeadline(page: import("playwright").Page) {
  const mapUrl = page.url();
  // Read from the settled Session page so navigation cannot discard the response body.
  const readFlow = () => page.evaluate(async (sessionId) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(`/api/sessions/${sessionId}/flow`);
    if (!response.ok) throw new Error(`integration Session flow read failed: ${response.status}`);
    return response.json();
  }, sid);
  const heading = page.getByRole("heading", { name: "統合マップ", exact: true });
  await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
  await page.waitForURL(`**/sessions/${sid}`);
  await heading.waitFor();
  const flow = await readFlow();
  assert.equal(flow.session.integrationDeadlineMode, "manual_only");
  assert.equal(flow.currentStage.stageType, "INTEGRATION_MAP");
  assert.equal(flow.currentMapSubmitted, false);
  const historicalSeconds = flow.session.groupActivitySeconds;
  assert.ok(typeof historicalSeconds === "number" && Number.isInteger(historicalSeconds) && historicalSeconds > 0,
    "the historical deadline fixture must have positive integer seconds");
  const oldDeadline = Date.parse(flow.currentStage.startedAt) + historicalSeconds * 1000;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, oldDeadline - Date.parse(flow.serverNow)) + 2200));
  await page.reload();
  await heading.waitFor();
  const after = await readFlow();
  assert.ok(Date.parse(after.serverNow) > oldDeadline);
  assert.equal(after.currentMapSubmitted, false);
  assert.equal(after.currentMapAutoSubmittedAt, null);
  assert.equal(await page.getByRole("heading", { name: "進行状況", exact: true }).count(), 0);
  assert.equal(await page.getByRole("heading", { name: "活動終了", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "活動を終了する", exact: true }).count(), 0);
  await page.getByRole("button", { name: "続ける", exact: true }).click();
  await page.waitForURL(mapUrl);

  const label = "TEST ONLY saved past former deadline";
  await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
  await page.getByLabel("概念名", { exact: true }).fill(label);
  const saved = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    /^\/api\/maps\/[^/]+\/concepts$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole("button", { name: "概念を追加", exact: true }).click();
  assert.equal((await saved).status(), 201);
  await page.reload();
  await page.getByRole("heading", { name: label, exact: true }).waitFor();
  console.log("Manual integration browser: saved and reopened after former deadline PASS");
}

async function openCompletedMap(page: import("playwright").Page, label: string) {
  const submitted = page.getByRole("region", { name: "提出済みマップ", exact: true });
  await submitted.getByRole("button", { name: label + "を開く", exact: true }).click();
  const map = submitted.getByRole("region", { name: label + "（読み取り専用）", exact: true });
  await map.locator(".concept-canvas.is-read-only .concept-node").first().waitFor();
  assert.equal(await map.getByRole("button", { name: /保存|提出|編集|削除/ }).count(), 0);
  assert.equal(await map.locator("input, textarea, [draggable=true]").count(), 0);
  return map;
}

async function measureCompletedMapHandles(map: import("playwright").Locator) {
  return map.locator(".link-connector").first().locator(".link-connector-handle").evaluateAll((handles) =>
    handles.map((handle) => {
      const bounds = handle.getBoundingClientRect();
      const style = getComputedStyle(handle);
      return {
        width: bounds.width,
        height: bounds.height,
        borderRadius: style.borderRadius,
        cssWidth: style.width,
        cssHeight: style.height,
        minHeight: style.minHeight,
        padding: style.padding,
        flexBasis: style.flexBasis,
        ariaLabel: handle.getAttribute("aria-label"),
      };
    }),
  );
}

async function assertCompletedMapHandleGeometry(map: import("playwright").Locator, label: string) {
  const connector = map.locator(".link-connector").first();
  const handles = await measureCompletedMapHandles(map);
  assert.equal(handles.length, 2, label + ": both endpoint handles are rendered");
  for (const handle of handles) {
    assert.ok(handle.width > 0 && handle.height > 0, label + ": endpoint handle is visible");
    assert.ok(Math.abs(handle.width - handle.height) < 0.5,
      label + ": endpoint handle remains round: " + JSON.stringify(handle));
    assert.ok(Math.abs(parseFloat(handle.cssWidth) - parseFloat(handle.cssHeight)) < 0.05,
      label + ": computed endpoint dimensions remain square");
    assert.ok(parseFloat(handle.cssHeight) < 20,
      label + ": endpoint handle overrides the learner tap-target height");
    assert.ok(Math.abs(parseFloat(handle.minHeight) - parseFloat(handle.cssHeight)) < 0.05,
      label + ": endpoint handle keeps its visual minimum height");
    assert.equal(handle.padding, "0px", label + ": endpoint handle has no padding distortion");
    assert.ok(Math.abs(parseFloat(handle.flexBasis) - parseFloat(handle.cssWidth)) < 0.05,
      label + ": endpoint handle does not shrink in its connector row");
    assert.equal(handle.borderRadius, "50%", label + ": endpoint handle keeps circular styling");
  }
  assert.match(handles[0].ariaLabel ?? "", /始点/);
  assert.match(handles[1].ariaLabel ?? "", /矢印の先/);
  const sideOrder = await connector.evaluate((element) => {
    const label = element.querySelector<HTMLElement>(".link-connector-label");
    const source = element.querySelector<HTMLElement>(".link-connector-handle.is-source");
    const target = element.querySelector<HTMLElement>(".link-connector-handle.is-target");
    if (!label || !source || !target) return null;
    const labelBounds = label.getBoundingClientRect();
    const sourceBounds = source.getBoundingClientRect();
    const targetBounds = target.getBoundingClientRect();
    return {
      sourceCenter: sourceBounds.left + sourceBounds.width / 2,
      labelCenter: labelBounds.left + labelBounds.width / 2,
      targetCenter: targetBounds.left + targetBounds.width / 2,
    };
  });
  assert.ok(sideOrder && sideOrder.sourceCenter < sideOrder.labelCenter && sideOrder.labelCenter < sideOrder.targetCenter,
    label + ": endpoint handles stay on the correct sides of the link label");
  return handles[0].width;
}

async function verifyCompletedMapHandleZoom(map: import("playwright").Locator, label: string) {
  const initialDiameter = await assertCompletedMapHandleGeometry(map, label + " initial fit");
  const controls = map.locator(".map-study-controls");
  await controls.getByRole("button", { name: new RegExp("を拡大$") }).click();
  const enlargedDiameter = await assertCompletedMapHandleGeometry(map, label + " enlarged");
  assert.ok(enlargedDiameter > initialDiameter * 1.05,
    label + ": handle size follows the map zoom");
  await controls.getByRole("button", { name: new RegExp("を縮小$") }).click();
  await controls.getByRole("button", { name: new RegExp("を縮小$") }).click();
  const reducedDiameter = await assertCompletedMapHandleGeometry(map, label + " reduced");
  assert.ok(reducedDiameter < initialDiameter * 0.95,
    label + ": handle size follows zooming out");
  await controls.getByRole("button", { name: "全体表示", exact: true }).click();
  const restoredDiameter = await assertCompletedMapHandleGeometry(map, label + " fit reset");
  assert.ok(Math.abs(restoredDiameter - initialDiameter) < 0.5,
    label + ": fit reset restores the initial handle size");
}

async function verifyCompletedMapAfterEnd(page: import("playwright").Page) {
  const path = `**/api/sessions/${sid}/completed-maps/PRIOR`;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let acknowledge!: () => void;
  const captured = new Promise<void>((resolve) => { acknowledge = resolve; });
  let settled = Promise.resolve();
  await page.route(path, (route) => {
    settled = (async () => {
      const response = await route.fetch();
      assert.ok(response.ok(), "the delayed map response was authorized before the run ended");
      acknowledge();
      await hold;
      // Unmount may abort the original browser request before delivery.
      await route.fulfill({ response }).catch(() => undefined);
    })();
    return settled;
  }, { times: 1 });
  try {
    await page.getByRole("button", { name: "Scratch-Buildを開く", exact: true }).click();
    await Promise.race([captured, settled.then(async () => {
      await page.getByText("マップを読み込んでいます…", { exact: true }).waitFor();
      return captured;
    })]);
    const ended = await page.request.post(`${base}/api/research/experiment-runs/${runId}/end`, {
      headers: { Authorization: "Bearer " + process.env.RESEARCHER_API_TOKEN,
        "Idempotency-Key": crypto.randomUUID() },
      data: { confirmed: true },
    });
    assert.equal(ended.status(), 200);
    await page.getByRole("heading", { name: "実施は終了しました", exact: true }).waitFor();
  } finally {
    release();
    await settled;
  }
  assert.equal(await page.getByRole("region", { name: "提出済みマップ", exact: true }).count(), 0);
  await page.reload();
  await page.getByRole("heading", { name: "実施は終了しました", exact: true }).waitFor();
  assert.equal(await page.locator(".concept-canvas").count(), 0);
  console.log("Completed map browser: run end hides viewer and discards delayed response");
}

learnerFlow: try {
  if (process.env.STUDY_CONTENTS_TOKEN) {
    const direct = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await direct.addInitScript((code) => sessionStorage.setItem("stage1-access-token", code), process.env.STUDY_CONTENTS_TOKEN);
      const viewer = await direct.newPage();
      for (const mapKind of ["PRIOR", "KB"] as const) {
        const id = process.env["STUDY_CONTENTS_" + mapKind];
        assert.ok(id);
        const fetched = viewer.waitForResponse((response) =>
          response.request().method() === "GET" && new URL(response.url()).pathname === `/api/maps/${id}`);
        await viewer.goto(new URL(`/maps/${id}`, vite.resolvedUrls!.local[0]).href);
        assert.equal((await fetched).status(), 200);
        await viewer.locator(".concept-canvas.is-read-only").waitFor();
        const opener = viewer.getByRole("button", { name: "マップの内容一覧", exact: true });
        await expect(opener).toHaveCount(0);
        const concepts = viewer.locator(".concept-canvas.is-read-only .concept-node");
        if (mapKind === "PRIOR") {
          await expect(concepts).toHaveCount(2);
          await expect(viewer.locator(".concept-canvas.is-read-only .link-connector").first()).toContainText("人工の直接閲覧");
        } else {
          await expect(concepts).toHaveCount(0);
        }
      }
      console.log("Actual API: legacy CONTROL self-study SB and legacy KB remain viewable without map contents PASS");
    } finally {
      await direct.close();
    }
  }
  const webUrl = vite.resolvedUrls!.network[0] ?? vite.resolvedUrls!.local[0];
  if (skipRehearsalKb || submitRehearsalKb) {
    assert.equal(new URL(base).hostname, "127.0.0.1");
    assert.equal(new URL(webUrl).hostname, host);
    const researcherPage = await browser.newPage();
    try {
      await researcherPage.addInitScript(
        (token) => sessionStorage.setItem("stage1-access-token", token),
        process.env.RESEARCHER_API_TOKEN!,
      );
      await researcherPage.goto(new URL("/research/experiment-runs/new", webUrl).href);
      const kind = researcherPage.getByLabel("実施区分（作成時に固定）", { exact: true });
      await researcherPage.locator('#run-kind option[value="rehearsal"]').waitFor({ state: "attached" });
      assert.equal(await kind.inputValue(), "normal");
      const runName = "TEST ONLY rehearsal browser " + Date.now();
      await researcherPage.locator("#run-name").fill(runName);
      await researcherPage.locator("#run-material").selectOption(process.env.EXPERIMENT_BROWSER_MATERIAL!);
      await researcherPage.locator("#run-planned").fill("0");
      await kind.selectOption("rehearsal");
      await researcherPage.getByRole("button", { name: "準備中の実施を作成" }).click();
      const runRow = researcherPage.getByRole("row").filter({ hasText: runName });
      await runRow.getByText("リハーサル実施", { exact: true }).waitFor();
      const createdRunId = new URL(researcherPage.url()).searchParams.get("created");
      assert.ok(createdRunId && /^[0-9a-f-]{36}$/.test(createdRunId));
      await runRow.getByRole("link", { name: "実施詳細" }).click();
      await researcherPage.waitForURL((url) => url.pathname === "/research/experiment-runs/" + createdRunId);
      runId = createdRunId;
      await researcherPage.getByLabel("参加者ラベル（仮名）").fill("TEST ONLY rehearsal browser");
      const registered = researcherPage.waitForResponse((res) =>
        new URL(res.url()).pathname === `/api/research/experiment-runs/${runId}/participants` &&
        res.request().method() === "POST",
      );
      await researcherPage.getByRole("button", { name: /参加者セッション・.*コードを追加/ }).click();
      const registration = await registered;
      assert.equal(registration.status(), 201);
      const participant = await registration.json();
      sid = participant.sessionId;
      token = participant.issuedCode;
      assert.ok(sid && token);
    } finally {
      await researcherPage.close();
    }
  }
  const page = await browser.newPage({
    viewport: { width: 1366, height: 1200 },
    ...(skipRehearsalKb && process.env.ITEM73_CAPTURE === "1" ? { recordVideo: { dir } } : {}),
  });
  await page.addInitScript("globalThis.__name = (fn) => fn;");
  // This real-API browser suite tests learner flow after a previously completed
  // local rehearsal. Gesture-by-gesture completion is covered by rehearsal UI tests.
  await page.addInitScript(({ key }) => sessionStorage.setItem(key, "1"), {
    key: `sbkb-practice-complete-v1:${sid}:${requestDigest(token)}`,
  });
  const acceptDialog = (d: import("playwright").Dialog) => void d.accept();
  page.on("dialog", acceptDialog);
  await page.goto(webUrl);
  await page.locator("#home-access-code").fill(token);
  await page.locator("#home-access-code").press("Enter");
  async function refreshConnection(title: string) {
    const checked = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/experiment-material",
    );
    await page
      .getByRole("button", { name: "接続状態を更新", exact: true })
      .click();
    await checked;
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
    await page.waitForFunction(
      () =>
        !Array.from(document.querySelectorAll("button")).find(
          (b) => b.textContent === "接続状態を更新",
        )?.disabled,
    );
  }
  const waiting = page.getByRole("heading", {
    name: "実施の開始を待っています",
    exact: true,
  });
  await waiting.waitFor();
  await page
    .getByText("コードの確認と、この画面の端末登録は完了しています。", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "セッションを開始", exact: true })
      .count(),
    0,
  );
  assert.equal(await page.locator("svg,canvas").count(), 0);
  const initialClient = await page.locator(".session-card code").innerText();
  await refreshConnection("実施の開始を待っています");
  assert.equal(
    await page.locator(".session-card code").innerText(),
    initialClient,
    "refresh keeps same registration",
  );
  await page.screenshot({ path: join(dir, "waiting.png"), fullPage: true });
  const secondContext = await browser.newContext();
  await secondContext.addInitScript(
    (t) => sessionStorage.setItem("stage1-access-token", t),
    token,
  );
  const second = await secondContext.newPage();
  await second.goto(new URL(`/sessions/${sid}`, webUrl).href);
  await second
    .getByRole("heading", { name: "この画面では利用できません", exact: true })
    .waitFor();
  assert.equal(
    await second
      .getByRole("heading", { name: "実施の開始を待っています", exact: true })
      .count(),
    0,
  );
  await second.screenshot({
    path: join(dir, "client-conflict.png"),
    fullPage: true,
  });
  await secondContext.close();
  // Transport fault fixtures are separate from the real API waiting/claim checks.
  for (const status of [503, 409]) {
    await page.route("**/api/experiment-material", (route) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({
          error: "TEST ONLY unknown response",
          message: "TEST ONLY private exception",
        }),
      }),
    );
    await refreshConnection("接続状態を確認できません");
    assert.equal(await waiting.count(), 0);
    assert.ok(
      !(await page.locator("body").innerText()).includes("private exception"),
    );
    assert.equal(
      await page
        .getByText("コードの確認と、この画面の端末登録は完了しています。", {
          exact: true,
        })
        .count(),
      0,
    );
    await page.unroute("**/api/experiment-material");
  }
  // A failed/unrecognized claim must not assert that this screen is registered.
  for (const status of [503, 409]) {
    await page.route("**/api/experiment-client/claim", (route) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({
          error:
            status === 409
              ? "experiment_not_running"
              : "access_storage_unavailable",
          message: "TEST ONLY private claim failure",
        }),
      }),
    );
    const checked = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/experiment-client/claim",
    );
    await page
      .getByRole("button", { name: "接続状態を更新", exact: true })
      .click();
    await checked;
    await page
      .getByRole("heading", { name: "接続状態を確認できません", exact: true })
      .waitFor();
    await page.waitForFunction(
      () =>
        !Array.from(document.querySelectorAll("button")).find(
          (b) => b.textContent === "接続状態を更新",
        )?.disabled,
    );
    assert.equal(await waiting.count(), 0);
    assert.ok(
      !(await page.locator("body").innerText()).includes(
        "private claim failure",
      ),
    );
    assert.equal(
      await page
        .getByText("コードの確認と、この画面の端末登録は完了しています。", {
          exact: true,
        })
        .count(),
      0,
    );
    await page.unroute("**/api/experiment-client/claim");
  }
  await refreshConnection("実施の開始を待っています");
  const startKey = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    const started = await fetch(
      base +
        `/api/research/experiment-runs/${runId}/start`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + process.env.RESEARCHER_API_TOKEN!,
          "Content-Type": "application/json",
          "Idempotency-Key": startKey,
        },
        body: "{}",
      },
    );
    assert.equal(started.status, 200);
  }
  await refreshConnection("活動の案内");
  const documentBeforePractice = await page.evaluate(
    () => performance.timeOrigin,
  );
  const documentClientChecks: string[] = [];
  // Count request starts, not response completions. Existing delivery is not
  // practice generation: validate its owner, exact queued event and counters.
  const settleDelivery = () =>
    page.evaluate(async (sessionId) => {
      const outbox = await import("/src/observation-outbox.ts");
      const auth = await import("/src/auth-client.ts");
      return outbox.flush(sessionId, auth.apiFetch);
    }, sid);
  const queueSnapshot = () =>
    page.evaluate(async (sessionId) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("stage1-observation-outbox");
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(new Error("test queue read failed"));
      });
      try {
        return await new Promise<{
          next: number;
          acknowledged: number;
          clientId: string;
          items: {
            id: string;
            order: number;
            event: unknown;
            experimentOrigin: { clientId: string; generation: number };
          }[];
        }>((resolve, reject) => {
          const read = db
            .transaction("sessions", "readonly")
            .objectStore("sessions")
            .get(sessionId);
          read.onsuccess = () => resolve(read.result);
          read.onerror = () => reject(new Error("test queue read failed"));
        });
      } finally {
        db.close();
      }
    }, sid);
  const flowSnapshot = () =>
    page.evaluate(async (sessionId) => {
      const { apiFetch } = await import("/src/auth-client.ts");
      const response = await apiFetch(`/api/sessions/${sessionId}/flow`);
      if (!response.ok) throw new Error("test flow read failed");
      const flow = await response.json();
      return JSON.stringify({ session: flow.session, stages: flow.stages });
    }, sid);
  for (const testCase of ["empty", "existing-observation"] as const) {
    assert.equal(await settleDelivery(), true);
    assert.equal((await queueSnapshot()).items.length, 0);
    if (testCase === "existing-observation") {
      // A valid pre-practice observation, never an action from the tutorial.
      await page.evaluate(async ({sessionId, timestamp}) => {
        const { apiFetch, getExperimentObservationOrigin } =
          await import("/src/auth-client.ts");
        const outbox = await import("/src/observation-outbox.ts");
        const response = await apiFetch(`/api/sessions/${sessionId}/flow`);
        if (!response.ok) throw new Error("fixture flow unavailable");
        const flow = await response.json();
        const origin = getExperimentObservationOrigin(sessionId);
        if (!origin) throw new Error("fixture origin unavailable");
        // getSessionFlow exposes neither currentStage nor nextStage before
        // Session start. Select its own first pending LESSON from stages.
        const stage = flow.stages.find((item: {orderIndex:number}) => item.orderIndex === 0);
        if (flow.session.status !== "NOT_STARTED" || stage?.stageType !== "LESSON" || stage.status !== "PENDING" || !stage.id)
          throw new Error("fixture first pending lesson unavailable");
        await outbox.enqueue(
          sessionId,
          {
            schemaVersion: 1,
            eventType: "SCREEN_ENTER",
            targetType: "SCREEN",
            stageId: stage.id,
            outcome: "SUCCESS",
            clientTimestamp: timestamp,
            clientTimeQuality: "OBSERVED",
          },
          origin,
        );
      }, {sessionId:sid,timestamp:process.env.EXPERIMENT_PRACTICE_OBSERVATION_TIMESTAMP!});
    }
    const beforeQueue = await queueSnapshot();
    const beforeFlow = await flowSnapshot();
    const deliveryResults: { status: number; saved: boolean }[] = [];
    const forwardReport = (route: import("playwright").Route) => {
      const task = (async () => {
        // Read the real upstream response before forwarding unchanged; avoid
        // a later CDP Network.getResponseBody lookup for this probe.
        const response = await route.fetch();
        const body = await response.json();
        deliveryResults.push({ status: response.status(), saved: body.reportSaved === true });
        await route.fulfill({ response });
      })();
      practiceRouteTasks.add(task);
      void task.finally(() => practiceRouteTasks.delete(task)).catch(() => undefined);
      return task;
    };
    const ownReportRoute = `**/api/sessions/${sid}/delivery-status`;
    await page.route(ownReportRoute, forwardReport);
    let phase = "before-practice";
    const mutations: import("playwright").Request[] = [];
    const observePractice = (request: import("playwright").Request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/") && request.method() !== "GET")
        mutations.push(request);
      if (path === `/api/sessions/${sid}/flow`)
        documentClientChecks.push(
          request.headers()["x-experiment-client"] ?? "",
        );
      if (path === `/api/sessions/${sid}/delivery-status`)
        tracePractice(testCase, phase, "delivery-request-start");
    };
    page.on("request", observePractice);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    practiceGates.add(release);
    let entered = () => {};
    const held = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const holdIdentity = (route: import("playwright").Route) => {
      const task = (async () => {
        tracePractice(testCase, phase, "retry-identity-request-start");
        entered();
        await gate;
        await route.continue();
      })();
      practiceRouteTasks.add(task);
      void task
        .finally(() => practiceRouteTasks.delete(task))
        .catch(() => undefined);
      return task;
    };
    await page.route("**/api/me", holdIdentity);
    if (testCase === "empty") {
      // The production online handler uses the same retry callback as its
      // initial effect and 15s interval. Let this chain cross practice entry.
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await held;
    }
    const accessChecked = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/sessions/${sid}/flow` &&
        response.status() === 200,
    );
    await page.getByRole("button", { name: /練習を開く/ }).click();
    const progress = page.locator("details.board-steps");
    await progress.waitFor();
    if (await progress.getAttribute("open") === null) await progress.locator("summary").click();
    await page
      .getByRole("heading", { name: "操作の練習", exact: true })
      .waitFor();
    await accessChecked;
    phase = "practice";
    tracePractice(testCase, phase, "practice-open");
    if (testCase === "existing-observation") {
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await held;
    }
    const delivered = page.waitForResponse((response) => {
      if (
        new URL(response.url()).pathname !==
        `/api/sessions/${sid}/delivery-status`
      )
        return false;
      return (
        response.request().postDataJSON().pending === 0 &&
        response.status() === 200
      );
    });
    tracePractice(testCase, phase, "release-identity-response");
    release();
    practiceGates.delete(release);
    await delivered;
    tracePractice(testCase, phase, "delivery-response-complete");
    assert.equal(await settleDelivery(), true);
    await page.unroute("**/api/me", holdIdentity);
    if (await progress.getAttribute("open") !== null) await progress.locator("summary").click();
    const conceptName = `TEST ONLY practice concept ${testCase}`;
    const linkName = `TEST ONLY practice relation ${testCase}`;
    await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
    await page.getByLabel("概念名", { exact: true }).fill(conceptName);
    await page.getByRole("button", { name: "概念を追加", exact: true }).click();
    await page.getByRole("heading", { name: conceptName, exact: true }).waitFor();
    await page.getByRole("button", { name: "＋ リンク", exact: true }).click();
    await page.getByLabel("リンク名", { exact: true }).fill(linkName);
    await page.getByRole("button", { name: "接続を開始", exact: true }).click();
    const pendingLink = page.getByRole("button", {
      name: `${linkName}の中央をドラッグして移動`,
      exact: true,
    });
    await pendingLink.waitFor();
    // The next delivery case reopens the same practice in the same tab.
    await page.getByRole("button", { name: `${linkName}をキャンセル`, exact: true }).click();
    await pendingLink.waitFor({ state: "hidden" });
    if (await progress.getAttribute("open") === null) await progress.locator("summary").click();
    await page.getByRole("button", { name: "案内へ戻る（練習未完了）", exact: true }).click();
    await page.getByRole("heading", { name: "活動の案内" }).waitFor();
    phase = "returned";
    const afterQueue = await queueSnapshot();
    assert.equal(
      afterQueue.next,
      beforeQueue.next,
      "practice must not enqueue any observation",
    );
    assert.equal(
      afterQueue.items.length,
      0,
      "pre-existing observation is ACKed, not discarded",
    );
    assert.equal(
      afterQueue.acknowledged,
      beforeQueue.acknowledged + beforeQueue.items.length,
    );
    assert.equal(
      afterQueue.clientId === beforeQueue.clientId,
      true,
      "stream retained",
    );
    assert.equal(
      (await flowSnapshot()) === beforeFlow,
      true,
      "practice leaves Session/Stages unchanged",
    );
    page.off("request", observePractice);
    await Promise.all([...practiceRouteTasks]);
    await page.unroute(ownReportRoute, forwardReport);
    assert.ok(deliveryResults.length > 0 && deliveryResults.every(result => result.status === 200 && result.saved), "own Session reports accepted by the real API");
    const reports = mutations.filter(
      (r) =>
        new URL(r.url()).pathname === `/api/sessions/${sid}/delivery-status`,
    );
    const observations = mutations.filter(
      (r) => new URL(r.url()).pathname === `/api/sessions/${sid}/events`,
    );
    assert.ok(
      reports.length > 0,
      "delivery report actually crosses the monitored practice window",
    );
    const reportKeys = [
      "clientId",
      "reportSequence",
      "pending",
      "retrying",
      "acknowledged",
      "capacityLost",
      "expiredLost",
      "rejectedLost",
      "storageLost",
      "attempts",
      "lastResponse",
    ];
    for (const report of reports) {
      const body = report.postDataJSON();
      assert.equal(report.method(), "POST");
      assert.equal(
        report.headers()["authorization"] === `Bearer ${token}`,
        true,
        "own authenticated Session only",
      );
      assert.equal(
        body.clientId === beforeQueue.clientId,
        true,
        "own existing stream only",
      );
      assert.equal(
        Object.keys(body).sort().join() === [...reportKeys].sort().join(),
        true,
        "only delivery metadata, no practice content",
      );
      for (const key of reportKeys.filter(
        (k) => !["clientId", "lastResponse"].includes(k),
      ))
        assert.ok(Number.isSafeInteger(body[key]) && body[key] >= 0);
      assert.ok(
        ["NONE", "ACK", "NETWORK", "RETRYABLE", "REJECTED", "SENDING"].includes(
          body.lastResponse,
        ),
      );
    }
    assert.equal(
      observations.length,
      beforeQueue.items.length,
      "only exact pre-practice queued observations may be sent",
    );
    for (const request of observations) {
      const item = beforeQueue.items.find(
        (i) => i.id === request.headers()["idempotency-key"],
      );
      assert.ok(item, "no newly generated practice event");
      assert.equal(request.method(), "POST");
      assert.equal(
        request.headers()["authorization"] === `Bearer ${token}`,
        true,
      );
      assert.equal(
        request.headers()["x-client-stream-id"] === beforeQueue.clientId,
        true,
      );
      assert.equal(
        request.headers()["x-client-sequence"] === String(item.order),
        true,
      );
      assert.equal(
        request.headers()["x-experiment-origin-client"] ===
          item.experimentOrigin.clientId,
        true,
      );
      assert.equal(
        request.headers()["x-experiment-origin-generation"] ===
          String(item.experimentOrigin.generation),
        true,
      );
      assert.equal(
        JSON.stringify(request.postDataJSON()) === JSON.stringify(item.event),
        true,
        "pre-existing content unchanged",
      );
    }
    assert.equal(
      mutations.length,
      reports.length + observations.length,
      "no Map/Stage/claim/other mutation, including other Sessions",
    );
    console.log(
      JSON.stringify({
        check: "practice-delivery-contract",
        case: testCase,
        queuedBefore: beforeQueue.items.length,
        pendingAfter: afterQueue.items.length,
        newObservations: afterQueue.next - beforeQueue.next,
        receivedExisting: afterQueue.acknowledged - beforeQueue.acknowledged,
        reportRequests: reports.length,
        eventRequests: observations.length,
        otherMutations: 0,
      }),
    );
  }
  assert.equal(
    await page.evaluate(() => performance.timeOrigin),
    documentBeforePractice,
  );
  assert.ok(
    documentClientChecks.length > 0 &&
      documentClientChecks.every(
        (value) => value.length > 0 && value === documentClientChecks[0],
      ),
    "same registered client for access checks; values not reported",
  );
  await page
    .getByRole("button", { name: "セッションを開始", exact: true })
    .click();
  await page.getByRole("button", { name: "開始する", exact: true }).click();
  const checkbox = page.getByRole("checkbox", { name: "動画を視聴しました" });
  // Completing the start request may precede the lesson UI rendering.
  // Wait for the real confirmation control before asserting its presence
  // and checking that the surrounding explanatory text is hidden.
  await checkbox.waitFor({ state: "visible" });
  const lessonPanel = page.locator(".session-current-panel");
  for (const hiddenGuidance of [
    "動画参照は教材版に固定されていますが、URL先の内容が変わらないことを保証するものではありません。視聴確認は自己申告です。",
    "指定された動画を視聴し、終了後に確認欄を選択してください。",
    "視聴確認は自己申告です。視聴時間の客観的な計測ではありません。",
  ]) {
    assert.equal(await lessonPanel.getByText(hiddenGuidance, { exact: true }).count(), 0,
      "learner lesson hides explanatory paragraphs without changing the confirmation control");
  }
  assert.equal(await checkbox.count(), 1, "the video confirmation checkbox remains available");
  await checkbox.check();
  await page
    .getByRole("button", { name: "視聴を終えて次へ", exact: true })
    .click();
  await page.getByRole("region", { name: "P04 課題説明" }).waitFor();
  assert.ok((await page.locator("main").innerText()).includes("TEST ONLY SB"));
  await page.getByRole("button", { name: "開始する", exact: true }).click();
  await page.getByRole("heading", { name: "Scratch-Build", exact: true }).waitFor();
  await page.locator(".experiment-task-instructions summary").click();
  assert.ok(
    (await page.locator(".experiment-task-instructions").innerText()).includes(
      "TEST ONLY SB",
    ),
  );
  await page.locator(".experiment-task-instructions summary").click();
  await page.locator(".map-editor-tools button").first().click();
  await page
    .locator(".map-editor-drawer-form input")
    .first()
    .fill("TEST ONLY unsaved input");
  assert.ok(
    await page
      .getByRole("button", { name: "最終提出", exact: true })
      .isDisabled(),
    "unsaved drawer prevents submission",
  );
  await page
    .getByRole("button", { name: "編集欄を閉じる", exact: true })
    .click();
  await page.getByRole("button", { name: "全体表示", exact: true }).click();
  await page
    .getByText(
      "初期概念は移動・リンク接続ができます。名前変更・削除はできません。",
      { exact: true },
    )
    .waitFor();
  await page.screenshot({
    path: join(dir, "sb-unselected.png"),
    fullPage: true,
  });
  // UI-only missing-seed fixture. No persisted seed or DB constraint is changed.
  const mapGet = /\/api\/maps\/[^/?]+$/;
  await page.route(mapGet, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = JSON.stringify(await response.json(), (key, value) =>
      key === "isSeed" ? false : value,
    );
    await route.fulfill({ response, body });
  });
  await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
  await page.getByRole("button", { name: "続ける", exact: true }).click();
  await page.getByRole("heading", { name: "Scratch-Build", exact: true }).waitFor();
  await page.locator(".concept-node").first().waitFor();
  assert.equal(await page.locator(".experiment-seed-guidance").count(), 0);
  await page.screenshot({
    path: join(dir, "sb-no-seed-fixture.png"),
    fullPage: true,
  });
  await page.unroute(mapGet);
  await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
  await page.getByRole("button", { name: "続ける", exact: true }).click();
  await page.locator(".experiment-seed-guidance").waitFor();
  const reopenCurrentMap = async () => {
    await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
    await page.getByRole("button", { name: "続ける", exact: true }).click();
    await page.getByRole("heading", { name: "Scratch-Build", exact: true }).waitFor();
    await page.locator(".experiment-seed-guidance").waitFor();
  };
  const scrollSeed = await page.evaluate(async (sessionId) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const flowResponse = await apiFetch(`/api/sessions/${sessionId}/flow`);
    if (!flowResponse.ok) throw new Error("scroll fixture flow unavailable");
    const flow = await flowResponse.json();
    const mapId = flow.currentStage.mapId as string;
    const mapResponse = await apiFetch(`/api/maps/${mapId}`);
    if (!mapResponse.ok) throw new Error("scroll fixture map unavailable");
    const map = await mapResponse.json();
    const seed = map.concepts.find(
      (concept: { isSeed?: boolean }) => concept.isSeed,
    );
    if (!seed) throw new Error("scroll fixture seed unavailable");
    const moved = await apiFetch(`/api/concepts/${seed.id}/position`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ positionX: 1250, positionY: 720 }),
    });
    if (!moved.ok) throw new Error("scroll fixture position unavailable");
    return { mapId, seedId: seed.id, seedLabel: seed.label as string };
  }, sid);
  // Hold only genuine observation transport; Map PATCHes still use the API.
  let releaseGate!: () => void;
  const deliveryGate = new Promise<void>((resolve) => { releaseGate = resolve; });
  releaseDeliveryGate = releaseGate;
  const eventPath = `/api/sessions/${sid}/events`;
  const heldObservation = page.waitForRequest((request) => new URL(request.url()).pathname === eventPath && request.method() === "POST");
  void heldObservation.catch(() => undefined);
  await page.route(`**${eventPath}`, (route) => {
    const task = (async () => { await deliveryGate; await route.continue(); })();
    deliveryRouteTasks.add(task);
    return task.finally(() => deliveryRouteTasks.delete(task));
  });
  // Re-enter through the session flow so the active experimental client claim
  // remains the same while MapPage fetches the persisted state again.
  await reopenCurrentMap();
  await heldObservation;
  const deliveryNotice = page.locator(
    ".map-editor-delivery-status p, .map-editor-deadline-delivery p",
  );
  await deliveryNotice.waitFor({ state: "visible" });
  await page.setViewportSize({ width: 1366, height: 640 });
  const scrollState = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(
        ".concept-canvas-viewport",
      ),
      canvas = document.querySelector<HTMLElement>(".concept-canvas");
    if (!viewport || !canvas) throw new Error("scroll canvas unavailable");
    const pageMax = document.documentElement.scrollHeight - window.innerHeight;
    if (pageMax > 0) window.scrollTo(0, Math.min(100, pageMax));
    const maxLeft = viewport.scrollWidth - viewport.clientWidth,
      maxTop = viewport.scrollHeight - viewport.clientHeight;
    viewport.scrollLeft = maxLeft;
    viewport.scrollTop = maxTop;
    return {
      pageMax,
      pageScrollY: window.scrollY,
      scrollLeft: viewport.scrollLeft,
      maxLeft,
      scrollTop: viewport.scrollTop,
      maxTop,
      zoom: canvas.style.zoom,
    };
  });
  assert.ok(scrollState.maxLeft > 0, "test map must overflow horizontally");
  assert.ok(scrollState.maxTop > 0, "test map must overflow vertically");
  assert.ok(scrollState.scrollLeft > 0 && scrollState.scrollTop > 0);
  assert.equal(scrollState.zoom, "1", "scroll coordinate case uses 100% zoom");
  if (scrollState.pageMax > 0)
    assert.ok(scrollState.pageScrollY > 0, "outer page scroll is active");
  // Opt-in, bounded observations for this synthetic coordinate case only.
  const coordinateProbe = process.env.EXPERIMENT_SCROLL_DIAGNOSTICS === "1";
  const positionTraffic: unknown[] = [];
  const recordPositionRequest = (request: import("playwright").Request) => {
    try {
      if (positionTraffic.length >= 20 || request.method() !== "PATCH" ||
          !/\/concepts\/[^/]+\/position$/.test(new URL(request.url()).pathname)) return;
      const value = request.postDataJSON();
      positionTraffic.push({ kind: "request", conceptId: new URL(request.url()).pathname.split("/")[3], positionX: typeof value.positionX === "number" ? value.positionX : null, positionY: typeof value.positionY === "number" ? value.positionY : null });
    } catch { /* Diagnostic failures must not change the test outcome. */ }
  };
  if (coordinateProbe) {
    try {
    console.log(JSON.stringify({ check: "scroll-coordinate-runtime", node: process.version, platform: process.platform, browser: browser.version(), viewport: page.viewportSize() }));
    page.on("request", recordPositionRequest);
    await page.evaluate(() => {
      const samples: unknown[] = [];
      const record = (event: Event) => {
        try {
        if (samples.length >= 40) return;
        const canvas = document.querySelector<HTMLElement>(".concept-canvas");
        const viewport = document.querySelector<HTMLElement>(".concept-canvas-viewport");
        const node = document.querySelector<HTMLElement>(".concept-node");
        if (!canvas || !viewport || !node) return;
        const rect = canvas.getBoundingClientRect();
        const pointer = event instanceof PointerEvent ? { x: event.clientX, y: event.clientY, conceptId: (event.target as Element)?.closest?.("[data-concept-id]")?.getAttribute("data-concept-id") } : undefined;
        const ancestors = [];
        for (let ancestor = canvas.parentElement; ancestor && ancestors.length < 8; ancestor = ancestor.parentElement) {
          const bounds = ancestor.getBoundingClientRect();
          ancestors.push({ tag: ancestor.tagName, className: ancestor.className, x: bounds.x, y: bounds.y, scrollLeft: ancestor.scrollLeft, scrollTop: ancestor.scrollTop });
        }
        const regions = Array.from(document.querySelectorAll(".map-editor-header, .map-editor-header-actions, .map-editor-header-actions > *, .experiment-state-guidance"), (element) => {
          const bounds = element.getBoundingClientRect();
          return { tag: element.tagName, className: element.className, delivery: element.textContent?.startsWith("操作記録：送信待ち") ?? false, y: bounds.y, height: bounds.height, display: getComputedStyle(element).display };
        }).slice(0, 20);
        samples.push({ event: event.type, pointer, canvas: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scaleX: canvas.offsetWidth / rect.width, scaleY: canvas.offsetHeight / rect.height }, zoom: canvas.style.zoom, scrollX: window.scrollX, scrollY: window.scrollY, viewportScroll: { x: viewport.scrollLeft, y: viewport.scrollTop }, ancestors, regions, node: { id: node.dataset.conceptId, left: node.style.left, top: node.style.top } });
        } catch { /* Observe without affecting pointer dispatch. */ }
      };
      const types = ["pointerdown", "pointermove", "pointerup", "scroll"];
      for (const type of types) document.addEventListener(type, record, { capture: true, passive: true });
      Object.assign(window, { __scrollCoordinateProbe: samples, __stopScrollCoordinateProbe: () => types.forEach((type) => document.removeEventListener(type, record, true)) });
    });
    } catch { /* Setup diagnostics must not replace the original assertion. */ }
  }
  const seedNode = page.locator(".concept-node").first();
  let seedBox: { x: number; y: number; width: number; height: number } | null = null;
  let persistedPosition!: { positionX: number; positionY: number };
  try {
  // Fully expose the real target after setting both scroll containers.
  // The reserved notification row changes the available viewport area.
  await seedNode.scrollIntoViewIfNeeded();
  seedBox = await seedNode.boundingBox();
  assert.ok(seedBox);
  const hit = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return { tag: element?.tagName, conceptId: element?.closest("[data-concept-id]")?.getAttribute("data-concept-id") };
  }, { x: seedBox.x + seedBox.width / 2, y: seedBox.y + seedBox.height / 2 });
  console.log(JSON.stringify({ check: "scroll-pointer-target", expectedId: scrollSeed.seedId, hit }));
  assert.equal(hit.conceptId, scrollSeed.seedId, "drag starts on the intended visible concept");
  const moved = page.waitForResponse(
    (r) =>
      r.request().method() === "PATCH" &&
      /\/concepts\/[^/]+\/position$/.test(new URL(r.url()).pathname),
  );
  // Retain the original rejection for the awaited assertion while other
  // controlled UI work is in progress; do not create an unhandled rejection.
  void moved.catch(() => undefined);
  await page.mouse.move(
    seedBox.x + seedBox.width / 2,
    seedBox.y + seedBox.height / 2,
  );
  await page.mouse.down();
  const beforeDeliveryClears = await page.locator(".concept-canvas").boundingBox();
  releaseGate();
  await deliveryNotice.waitFor({ state: "hidden" });
  const afterDeliveryClears = await page.locator(".concept-canvas").boundingBox();
  console.log(JSON.stringify({ check: "delivery-clears-during-drag", before: beforeDeliveryClears, after: afterDeliveryClears }));
  assert.deepEqual(afterDeliveryClears, beforeDeliveryClears, "observation ACK must not move the canvas during a drag");
  await page.mouse.move(
    seedBox.x + seedBox.width / 2 + 40,
    seedBox.y + seedBox.height / 2 + 30,
    { steps: 10 },
  );
  await page.mouse.up();
  const positionResponse = await moved;
  if (coordinateProbe) {
    try { positionTraffic.push({ kind: "waited-response", conceptId: new URL(positionResponse.url()).pathname.split("/")[3], status: positionResponse.status() }); } catch { /* Preserve the response assertion. */ }
  }
  assert.equal((await moved).status(), 200);
  persistedPosition = await page.evaluate(async ({ mapId, seedId }) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(`/api/maps/${mapId}`);
    if (!response.ok) throw new Error("saved scroll map unavailable");
    const map = await response.json();
    const seed = map.concepts.find(
      (concept: { id: string }) => concept.id === seedId,
    );
    if (!seed) throw new Error("saved scroll seed unavailable");
    return { positionX: seed.positionX, positionY: seed.positionY };
  }, scrollSeed);
  assert.deepEqual(persistedPosition, { positionX: 1290, positionY: 750 });
  } finally {
  if (coordinateProbe) {
    try {
      console.log(JSON.stringify({ check: "scroll-coordinate-probe", conceptId: scrollSeed.seedId, before: { positionX: 1250, positionY: 720 }, expected: { positionX: 1290, positionY: 750 }, pointerStart: seedBox, apiReadback: persistedPosition, traffic: positionTraffic, samples: await page.evaluate(() => (window as unknown as { __scrollCoordinateProbe: unknown[] }).__scrollCoordinateProbe) }));
    } catch { /* Preserve the original assertion even if observation fails. */ }
    try { page.off("request", recordPositionRequest); } catch { /* Preserve the original outcome. */ }
    try { await page.evaluate(() => (window as unknown as { __stopScrollCoordinateProbe?: () => void }).__stopScrollCoordinateProbe?.()); } catch { /* Best effort diagnostic cleanup only. */ }
  }
  }
  await reopenCurrentMap();
  const reloadedPosition = await page.evaluate(async ({ mapId, seedId }) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(`/api/maps/${mapId}`);
    if (!response.ok) throw new Error("reloaded scroll map unavailable");
    const map = await response.json();
    const seed = map.concepts.find(
      (concept: { id: string }) => concept.id === seedId,
    );
    if (!seed) throw new Error("reloaded scroll seed unavailable");
    return { positionX: seed.positionX, positionY: seed.positionY };
  }, scrollSeed);
  assert.deepEqual(reloadedPosition, persistedPosition);
  await page.setViewportSize({ width: 1366, height: 1200 });
  await page.getByRole("button", { name: "全体表示", exact: true }).click();
  await page.locator(".experiment-seed-guidance").waitFor();
  await page
    .locator(".map-editor-save-status")
    .filter({ hasText: "保存済み" })
    .waitFor();
  await page.screenshot({ path: join(dir, "p05.png"), fullPage: true });
  let clickPositionWrites = 0;
  const countClickPositionWrites = (request: import("playwright").Request) => {
    if (
      request.method() === "PATCH" &&
      /\/concepts\/[^/]+\/position$/.test(new URL(request.url()).pathname)
    )
      clickPositionWrites += 1;
  };
  page.on("request", countClickPositionWrites);
  try {
    await seedNode.click();
    await page
      .getByRole("button", { name: "編集欄を閉じる", exact: true })
      .waitFor();
  } finally {
    page.off("request", countClickPositionWrites);
  }
  assert.equal(
    clickPositionWrites,
    0,
    "clicking a concept after canvas fit must not save a position change",
  );
  assert.ok(await page.locator(".experiment-seed-guidance").isVisible());
  await page.screenshot({ path: join(dir, "sb-selected.png"), fullPage: true });
  await page
    .getByRole("button", { name: "編集欄を閉じる", exact: true })
    .click();
  const duplicateName = "TEST ONLY duplicate SB concept";
  const sbDrawer = page.locator(".map-editor-drawer");
  const sbNameInput = sbDrawer.getByLabel("概念名", { exact: true });
  const sbMapPath = `/api/maps/${scrollSeed.mapId}`;
  async function addSbConcept(label: string, duplicate: boolean) {
    await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
    if (duplicate) {
      await verifyDuplicateConceptWarning(sbDrawer, label, "概念を追加");
    } else {
      await sbNameInput.fill(label);
    }
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === `${sbMapPath}/concepts`),
      sbDrawer.getByRole("button", { name: "概念を追加", exact: true }).press("Enter"),
    ]);
    assert.equal(response.status(), 201);
    await sbDrawer.waitFor({ state: "hidden" });
    return await response.json() as { id: string; positionX: number; positionY: number };
  }
  const firstDuplicate = await addSbConcept(duplicateName, false);
  const firstDuplicateId = firstDuplicate.id;
  const { id: secondDuplicateId } = await addSbConcept(duplicateName, true);
  assert.notEqual(firstDuplicateId, secondDuplicateId);
  const duplicateLinkId = await page.evaluate(async ({ path, sourceConceptId, targetConceptId }) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(`${path}/links`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourceConceptId, targetConceptId, label: "TEST ONLY duplicate endpoints", clientTimestamp: new Date().toISOString() }),
    });
    if (response.status !== 201) throw new Error(`SB test link creation failed: ${response.status}`);
    return (await response.json()).id as string;
  }, { path: sbMapPath, sourceConceptId: firstDuplicateId, targetConceptId: secondDuplicateId });
  await reopenCurrentMap();
  const duplicateNode = (id: string) => page.locator(`.concept-node[data-concept-id="${id}"]`);
  for (const id of [firstDuplicateId, secondDuplicateId]) {
    assert.equal(await duplicateNode(id).locator("h3").innerText(), duplicateName);
  }
  await page.locator(`.link-connector[data-connector-id="${duplicateLinkId}"]`).waitFor();
  assert.equal(await page.getByText(duplicateConceptWarning, { exact: true }).count(), 0);
  await duplicateNode(secondDuplicateId).press("Enter");
  await sbNameInput.fill(` ${duplicateName}\u3000`);
  assert.equal(await sbDrawer.getByText(duplicateConceptWarning, { exact: true }).count(), 0);
  await sbNameInput.fill("TEST ONLY separate SB name");
  await sbDrawer.getByRole("button", { name: "保存", exact: true }).press("Enter");
  await sbDrawer.waitFor({ state: "hidden" });
  await duplicateNode(secondDuplicateId).press("Enter");
  await verifyDuplicateConceptWarning(sbDrawer, duplicateName, "保存");
  await sbDrawer.getByRole("button", { name: "保存", exact: true }).press("Enter");
  await sbDrawer.waitFor({ state: "hidden" });
  const savedDuplicates = await page.evaluate(async ({ path, name, linkId }) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(path);
    if (!response.ok) throw new Error("SB duplicate map read failed");
    const map = await response.json();
    const link = map.links.find((candidate: { id: string }) => candidate.id === linkId);
    return {
      ids: map.concepts.filter((concept: { label: string }) => concept.label === name)
        .map((concept: { id: string }) => concept.id).sort(),
      endpoints: [link?.sourceConceptId, link?.targetConceptId],
    };
  }, { path: sbMapPath, name: duplicateName, linkId: duplicateLinkId });
  assert.deepEqual(savedDuplicates, {
    ids: [firstDuplicateId, secondDuplicateId].sort(),
    endpoints: [firstDuplicateId, secondDuplicateId],
  });
  await page.context().setOffline(true);
  await page
    .getByText("オフライン：保存・提出はできません。", { exact: false })
    .waitFor();
  assert.equal(
    await page.getByRole("heading", { name: "この画面では利用できません" }).count(),
    0,
    "same-tab F5 does not require researcher client-switch",
  );
  assert.ok(
    await page
      .getByRole("button", { name: "最終提出", exact: true })
      .isDisabled(),
  );
  await page.context().setOffline(false);
  const [sbSubmit] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === `${sbMapPath}/submit`),
    page.getByRole("button", { name: "最終提出", exact: true }).click(),
  ]);
  assert.equal(sbSubmit.status(), 200);
  await page.getByRole("region", { name: "P04 課題説明" }).waitFor();
  console.log("SB duplicate warning: saved, reopened, edited and submitted with same IDs and link PASS");
  let sbReferenceRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/integration-prior-reference")) ++sbReferenceRequests;
  });
  const skipInput = page.getByRole("textbox", { name: "操作コード", exact: true });
  if (skipRehearsalKb) {
    await page.getByRole("button", { name: "開始する", exact: true }).click();
    await page.getByRole("heading", { name: "Kit-Build", exact: true }).waitFor();
    assert.equal(await skipInput.count(), 0);
    const linkPart = page.locator(".kit-palette-links .kit-palette-part").first();
    const viewport = page.locator(".concept-canvas-viewport");
    await linkPart.scrollIntoViewIfNeeded();
    // The full-screen toolbar can cover the old fixed-offset point.
    // Put the actual drag on a visible, unobstructed part of the graph.
    const point = await viewport.evaluate((frame) => {
      const canvas = frame.querySelector(".concept-canvas");
      if (!canvas) throw new Error("Missing rehearsal KB canvas");
      const rect = frame.getBoundingClientRect();
      for (const yRatio of [0.45, 0.6, 0.35, 0.75]) {
        for (const xRatio of [0.23, 0.34, 0.42, 0.16]) {
          const x = Math.round(rect.x + rect.width * xRatio);
          const y = Math.round(rect.y + rect.height * yRatio);
          if (document.elementFromPoint(x, y) === canvas) return { x, y };
        }
      }
      throw new Error(`No exposed canvas for rehearsal KB drag: ${JSON.stringify(rect.toJSON())}`);
    });
    await dragKitPart(page, linkPart, point);
    const cancelDraft = viewport.getByRole("button", { name: /をキャンセル$/ });
    await cancelDraft.waitFor();

    await page.keyboard.press("Control+Alt+k");
    const confirmSkip = page.getByRole("button", { name: "確認へ進む", exact: true });
    await skipInput.fill("switch-code");
    await confirmSkip.click();
    await page.getByText("編集中の内容を保存するか、編集を取り消してから再度お試しください。", { exact: false }).waitFor();
    assert.ok(await cancelDraft.isVisible());
    await skipInput.fill("skip-kb");
    await confirmSkip.click();
    await page.getByText("編集中の内容を保存するか、編集を取り消してから再度お試しください。", { exact: false }).waitFor();
    await cancelDraft.click();
    await cancelDraft.waitFor({ state: "hidden" });
    page.off("dialog", acceptDialog);
    page.once("dialog", (dialog) => void dialog.dismiss());
    await confirmSkip.click();
    await skipInput.waitFor();
    page.on("dialog", acceptDialog);
    const discardResponses = process.env.VERIFY_MARKERLESS_REHEARSAL_KB === "1";
    const skipRoute = "**/skip-rehearsal-kb";
    const committed: { key: string; status: number }[] = [];
    if (discardResponses) {
      await page.route(skipRoute, async route => {
        const response = await route.fetch();
        committed.push({ key: route.request().postDataJSON().requestKey, status: response.status() });
        await route.abort("connectionreset");
      });
    }
    if (process.env.ITEM73_CAPTURE === "1") await page.screenshot({ path: join(dir, "kb-before-confirmation.png") });
    await confirmSkip.click();
    await page.getByText("Kit-Buildをスキップしました。", { exact: true }).waitFor();
    if (discardResponses) {
      await page.unroute(skipRoute);
      assert.equal(committed.length, 2);
      assert.ok(committed.every(result => result.status === 200 && result.key === committed[0]?.key));
      console.log("Item 73 browser: both committed responses lost, flow readback recovered the existing skip PASS");
    }
    if (process.env.ITEM73_CAPTURE === "1") await page.screenshot({ path: join(dir, "skip-recovered.png") });
    await page.reload();
    await page.getByText("Kit-Buildをスキップしました。", { exact: true }).waitFor();
    assert.equal(await skipInput.count(), 0);
    await page.getByRole("button", { name: "開始する", exact: true }).click();
    await openFreshIntegrationMaterials(page);
    const materials = page.getByRole("region", { name: "統合に使う資料" });
    assert.equal(await materials.getByRole("button", { name: /Scratch-Build|^SB|^参照マップ$/ }).count(), 0);
    assert.equal(await materials.locator(".map-study-preview").count(), 0);
    assert.equal(sbReferenceRequests, 0);
    await page.getByText("Kit-Buildをスキップしたため、参照マップはありません。", { exact: true }).waitFor();
    await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
    await materials.getByRole("button", { name: "KBマップを参照", exact: true }).press("Enter");
    await materials.getByText("Kit-Buildをスキップしたため、参照マップはありません。", { exact: true }).waitFor();
    assert.equal(await materials.locator(".map-study-preview").count(), 0);
    assert.equal(sbReferenceRequests, 0);
    await verifyManualIntegrationAfterDeadline(page);
    await reauthenticateIntegration(page);
    await openFreshIntegrationMaterials(page);
    await materials.getByText("Kit-Buildをスキップしたため、参照マップはありません。", { exact: true }).waitFor();
    assert.equal(sbReferenceRequests, 0);
    await page.getByRole("button", { name: "キット一覧", exact: true }).click();
    await page.locator(".kit-palette").waitFor();
    const editor = page.locator(".map-editor-page.is-integration");
    const canvas = editor.locator(".has-integration-sources > .concept-canvas-viewport");
    const kitPart = materials.locator(".kit-palette-part.is-concept:enabled").first();
    const fromSb = canvas.locator(".concept-node").filter({ hasText: duplicateName }).first();
    await fromSb.waitFor();
    const sbCloneId = await fromSb.getAttribute("data-concept-id");
    assert.ok(sbCloneId);
    await kitPart.scrollIntoViewIfNeeded();
    const frame = await canvas.boundingBox();
    assert.ok(frame);
    const [imported] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/import")),
      dragKitPart(page, kitPart, { x: frame.x + 250, y: frame.y + 170 }),
    ]);
    assert.equal(imported.status(), 201);
    const { id: kitConceptId } = await imported.json();
    const node = (id: string) => canvas.locator(`.concept-node[data-concept-id="${id}"]`);
    await node(kitConceptId).waitFor();

    const mergeToggle = page.locator(".learner-board [data-opens=merge]");
    if (await mergeToggle.count() && await mergeToggle.getAttribute("aria-expanded") !== "true") await mergeToggle.click();
    const merge = editor.getByRole("region", { name: "概念をマージ" });
    await merge.getByLabel("概念A").selectOption(sbCloneId);
    await merge.getByLabel("概念B").selectOption(kitConceptId);
    await merge.getByLabel("統合後の名前").fill("TEST ONLY skipped KB merge");
    const [merged] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/concepts/merge")),
      merge.getByRole("button", { name: "マージ", exact: true }).click(),
    ]);
    assert.equal(merged.status(), 201);
    const { concept: { id: mergedId } } = await merged.json();
    await page.reload();
    await node(mergedId).waitFor();
    await node(sbCloneId).waitFor({ state: "detached" });
    await node(kitConceptId).waitFor({ state: "detached" });
    await node(mergedId).press("Enter");
    const drawer = editor.getByRole("complementary", { name: "マップ編集" });
    await drawer.getByRole("button", { name: "マージを解除", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "マージを解除", exact: true });
    await confirmation.getByText(/直近のマージを解除/).waitFor();
    const [released] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith("/concepts/" + mergedId)),
      confirmation.getByRole("button", { name: "解除を確定", exact: true }).click(),
    ]);
    assert.equal(released.status(), 200);
    assert.equal((await released.json()).mergeReleased, true);
    await node(sbCloneId).waitFor();
    await node(kitConceptId).waitFor();
    await drawer.waitFor({ state: "detached" });
    assert.equal(sbReferenceRequests, 0);
    const integrationMapPath = new URL(page.url()).pathname;
    const submitted = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api${integrationMapPath}/submit`,
    );
    await page.getByRole("button", { name: "最終提出", exact: true }).click();
    const submission = await submitted;
    assert.equal(submission.status(), 200, "integration map submission");
    assert.equal((await submission.json()).status, "SUBMITTED");

    const integrationActivity = page.locator(".session-current-panel").filter({
      has: page.getByRole("heading", { name: "統合マップ", exact: true }),
    });
    await integrationActivity.getByRole("heading", { name: "活動終了", exact: true }).waitFor();
    await integrationActivity.getByRole("button", { name: "活動を終了する", exact: true }).click();
    await page.getByRole("region", { name: "P08 完了・待機" }).waitFor();
    const completed = page.getByRole("region", { name: "提出済みマップ", exact: true });
    const skippedKitBuild = completed.getByRole("listitem").filter({
      has: page.getByText("Kit-Build", { exact: true }),
    });
    await skippedKitBuild.getByText("Kit-Build", { exact: true }).waitFor();
    await skippedKitBuild.getByText("スキップしたため提出済みマップはありません", { exact: true }).waitFor();
    assert.equal(await skippedKitBuild.getByRole("button").count(), 0);
    assert.equal(await skippedKitBuild.getByRole("link").count(), 0);
    await openCompletedMap(page, "Scratch-Build");
    await openCompletedMap(page, "統合マップ");
    await verifyCompletedMapAfterEnd(page);
    console.log("Rehearsal Kit-Build skip browser: PASS (integration submission, activity end, completion, submitted map access)");
    break learnerFlow;
  }
  assert.equal(await skipInput.count(), 0);
  await page.getByRole("button", { name: "開始する", exact: true }).click();
  await page
    .getByRole("heading", { name: "Kit-Build", exact: true })
    .waitFor();
  await page.keyboard.press("Control+Alt+k");
  const command = page.getByLabel("操作コード", { exact: true });
  await command.fill("skip-kb");
  if (!submitRehearsalKb)
    assert.ok(await page.getByRole("button", { name: "確認へ進む", exact: true }).isDisabled());
  await command.press("Escape");
  await page.getByRole("region", { name: "パレット", exact: true }).waitFor();
  await page.getByRole("searchbox", { name: "パレットを検索", exact: true }).waitFor();
  await page.getByRole("region", { name: /概念キャンバス/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: "一致状況を確認", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "一時提出", exact: true }).count(), 1);
  assert.ok(
    await page
      .getByRole("button", { name: "最終提出", exact: true })
      .isDisabled(),
  );
  await page
    .locator("#kb-submission-guidance")
    .filter({ hasText: "未確認です" })
    .waitFor();
  assert.equal(await page.getByText(/最終提出時は、前回の結果にかかわらず/).count(), 0);
  await page.screenshot({
    path: join(dir, "kb-unchecked.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  const initialFeedbackRequests: string[] = [];
  const captureFeedbackRequest = (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/kit-feedback") ||
        (request.method() !== "GET" && /^\/api\/(?:concepts|links|maps\/[^/]+\/(?:concepts|links|kit-concepts|kit-links|submit|undo-redo))(?:\/|$)/.test(path))) {
      initialFeedbackRequests.push(`${request.method()} ${path.endsWith("/kit-feedback") ? "kit-feedback" : "graph-write"}`);
    }
  };
  page.on("request", captureFeedbackRequest);
  await page.getByRole("button", { name: "一時提出", exact: true }).click();
  const inlineFeedback = page.getByRole("region", { name: "Kit-Buildの判定結果" });
  const clearFeedback = inlineFeedback.getByRole("button", { name: "フィードバックを消す", exact: true });
  await inlineFeedback.getByText("不一致", { exact: true }).waitFor();
  await checkFeedbackHeading(inlineFeedback, false);
  await expect(inlineFeedback).toHaveClass(/learner-kb-feedback/);
  await expect(inlineFeedback.locator('[role="status"]')).toHaveAttribute("aria-atomic", "true");
  await expect(clearFeedback).toHaveClass("session-secondary-button");
  const checkButton = page.getByRole("button", { name: "一時提出", exact: true });
  const fullScreenBoard = await checkButton.evaluate(el => el.closest(".learner-board") !== null);
  await expect(checkButton).toHaveCSS("background-color", fullScreenBoard ? "rgb(34, 95, 76)" : "rgb(33, 75, 59)");
  assert.equal(await inlineFeedback.locator(".kit-feedback-counts").innerText(), "関係 0/1");
  assert.doesNotMatch(await inlineFeedback.innerText(), /概念 \d+\/\d+/);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.doesNotMatch(await inlineFeedback.innerText(), /：(?:未接続|片側接続)/);
  assert.equal(await inlineFeedback.getByRole("region", { name: "接続のヒント" }).count(), 0,
    "main KB feedback shows no missing concept-pair hint");
  await page.screenshot({ path: join(dir, "kb-mismatch.png"), fullPage: true });
  await clearFeedback.click();
  await inlineFeedback.waitFor({ state: "hidden" });
  page.off("request", captureFeedbackRequest);
  assert.deepEqual(initialFeedbackRequests, ["GET kit-feedback"], "checking and clearing must not save or submit a map");
  assert.equal(await page.getByRole("button", { name: "一時提出", exact: true })
    .evaluate((button) => button === document.activeElement), true);
  const workArea = await page.locator(".concept-canvas-viewport").boundingBox();
  if (workArea === null) throw new Error("The learner work area must have a visible bounding box");
  if (fullScreenBoard) {
    assert.equal(workArea.height, await page.evaluate(() => innerHeight), "full-screen working area");
    assert.equal(workArea.width, await page.evaluate(() => innerWidth));
    assert.equal(workArea.x, 0);
    assert.equal(workArea.y, 0);
  } else {
    assert.ok(workArea.height <= 601, "bounded visible working area");
  }
  await page.setViewportSize({ width: 1366, height: 1200 });
  await page
    .locator("#kb-submission-guidance")
    .filter({ hasText: "「一時提出」で一致状況を確認できます。" })
    .waitFor();
  const palette = page.locator(".is-kb-palette .kit-palette-groups");
  const lists = palette.locator(".kit-palette-list");
  assert.equal(await lists.count(), 2);
  assert.ok(
    await lists.evaluateAll((nodes) =>
      nodes.every((node) => {
        const style = getComputedStyle(node);
        return style.flexWrap === "wrap" && style.overflowX === "visible";
      }),
    ),
    "KB lists wrap without independent horizontal scrollbars",
  );
  assert.equal(await palette.evaluate((node) => getComputedStyle(node).overflowY), "auto");
  const conceptList = palette.locator(".kit-palette-concepts .kit-palette-list");
  const part = conceptList.locator(".kit-palette-part.is-concept").last();
  const linkPart = palette.locator(".kit-palette-links .kit-palette-part").last();
  const canvas = page.locator(".concept-canvas").first();
  const canvasViewport = page.locator(".concept-canvas-viewport");

  // The real API fixture has two concepts and one link. Force a second concept
  // row and a short scrollport without replacing the application's scroll rules.
  await palette.evaluate((node) => {
    // Exercise the stacked layout so both parts still require distinct vertical scrolls.
    node.closest<HTMLElement>(".is-kb-palette")!.style.maxWidth = "800px";
    node.style.maxHeight = "100px";
    const first = node.querySelector<HTMLElement>(".kit-palette-concepts li");
    if (!first) throw new Error("palette concept fixture unavailable");
    first.style.flexBasis = "100%";
    first.style.maxWidth = "100%";
    node.scrollTop = 0;
  });
  assert.ok(await conceptList.evaluate((list) =>
    list.lastElementChild!.getBoundingClientRect().top >
      list.firstElementChild!.getBoundingClientRect().top,
  ), "second concept wraps");
  assert.ok(await palette.evaluate((node) =>
    node.scrollHeight > node.clientHeight && node.scrollWidth <= node.clientWidth,
  ), "palette overflows only vertically");

  const canvasScroll = () => canvasViewport.evaluate(
    (node) => [node.scrollLeft, node.scrollTop],
  );
  const initialCanvasScroll = await canvasScroll();
  async function revealPart(item: typeof part) {
    await item.scrollIntoViewIfNeeded();
    const geometry = await item.evaluate((node) => {
      const panel = node.closest<HTMLElement>(".kit-palette-groups")!;
      const bounds = node.getBoundingClientRect();
      const top = panel.getBoundingClientRect().top + panel.clientTop;
      return {
        scrollTop: panel.scrollTop,
        scrollLeft: panel.scrollLeft,
        visible: bounds.top >= top - 1 &&
          bounds.bottom <= top + panel.clientHeight + 1,
      };
    });
    assert.ok(geometry.scrollTop > 0, "part requires vertical palette scrolling");
    assert.equal(geometry.scrollLeft, 0);
    assert.equal(geometry.visible, true);
    assert.deepEqual(await canvasScroll(), initialCanvasScroll,
      "scrolling either palette group leaves canvas scroll unchanged");
    return geometry.scrollTop;
  }
  const conceptScroll = await revealPart(part);
  const from = await part.boundingBox();
  const box = await canvasViewport.boundingBox();
  assert.ok(box && from);
  page.on("response", (r) => {
    if (r.url().includes("/import"))
      console.log("Palette import HTTP", r.status());
  });
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 250, box.y + 100, { steps: 15 });
  await page.mouse.move(box.x + 255, box.y + 105);
  await page.mouse.up();
  await page.waitForFunction(() => {
    const parts = document.querySelectorAll<HTMLButtonElement>(
      ".kit-palette-part.is-concept",
    );
    return parts[1]?.disabled === true;
  });
  await page.waitForFunction(
    () =>
      !document
        .querySelector(".kit-feedback-check-button")
        ?.hasAttribute("disabled"),
  );
  await page
    .locator("#kb-submission-guidance")
    .filter({ hasText: "前回の結果は古く" })
    .waitFor();
  assert.ok(
    await page
      .getByRole("button", { name: "最終提出", exact: true })
      .isDisabled(),
  );
  await page.screenshot({ path: join(dir, "kb-stale.png"), fullPage: true });
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await page.waitForFunction(() => {
    const parts = document.querySelectorAll<HTMLButtonElement>(
      ".kit-palette-part.is-concept",
    );
    return parts[1]?.disabled === false;
  });
  assert.ok(await revealPart(linkPart) > conceptScroll,
    "link at the bottom of the palette is reachable below the last concept");
  const linkLabel = (await linkPart.locator("span").innerText()).trim();
  const linkFrom = await linkPart.boundingBox();
  const linkTarget = await canvasViewport.boundingBox();
  assert.ok(linkFrom && linkTarget);
  await page.mouse.move(linkFrom.x + linkFrom.width / 2, linkFrom.y + linkFrom.height / 2);
  await page.mouse.down();
  await page.mouse.move(linkTarget.x + 250, linkTarget.y + 100, { steps: 15 });
  await page.mouse.move(linkTarget.x + 255, linkTarget.y + 105);
  await page.mouse.up();
  const cancelLink = canvas.getByRole("button", {
    name: `${linkLabel}をキャンセル`,
    exact: true,
  });
  await cancelLink.waitFor();
  await cancelLink.click();
  await cancelLink.waitFor({ state: "hidden" });
  await palette.evaluate((node) => {
    node.closest<HTMLElement>(".is-kb-palette")!.style.maxWidth = "";
    node.style.maxHeight = "";
    const first = node.querySelector<HTMLElement>(".kit-palette-concepts li");
    if (first) {
      first.style.flexBasis = "";
      first.style.maxWidth = "";
    }
    node.scrollTop = 0;
  });
  await page.screenshot({ path: join(dir, "p06.png"), fullPage: true });
  await verifyProductionKitDrawerDrops(page);
  // Use the same application client for the rest of the synthetic graph, preserving
  // real authentication, edit generation, persistence and API checks.
  const { sourceConceptId, targetConceptId } = await page.evaluate(async (session) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const call = async (path: string, method = "GET", body?: unknown) => {
      const r = await apiFetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!r.ok) throw new Error("mock browser setup request failed");
      return r.json();
    };
    const f = await call(`/api/sessions/${session}/flow`),
      m = f.currentStage.mapId,
      g = await call(`/api/maps/${m}`),
      ids: Record<string, string> = {};
    for (const [i, p] of g.kitConcepts.entries())
      ids[p.label] = (
        await call(
          `/api/maps/${m}/kit-concepts/${p.kitConceptItemId}/import`,
          "POST",
          { positionX: 100 + i * 300, positionY: 150 },
        )
      ).id;
    return {
      sourceConceptId: ids["TEST ONLY seed"],
      targetConceptId: ids["TEST ONLY second"],
    };
  }, sid);
  // Same-tab F5 reuses the registered client, but must re-claim ownership
  // from the real API. It must not require a researcher device transfer.
  // The current map survives; a prior KB match is not reused as confirmation.
  const [reloadClaim] = await Promise.all([
    page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/experiment-client/claim" &&
      response.request().method() === "POST",
    ),
    page.reload(),
  ]);
  assert.equal(reloadClaim.status(), 200, "same-tab F5 can re-claim ownership");
  const reloadOwnership = await reloadClaim.json();
  assert.equal(reloadOwnership.ownership, "OWNED");
  assert.equal(
    reloadOwnership.clientId,
    initialClient.trim(),
    "same-tab F5 preserves the original registered client",
  );
  assert.ok(
    Number.isInteger(reloadOwnership.deviceGeneration),
    "server still supplies a valid device generation",
  );
  await page
    .getByRole("heading", { name: "Kit-Build", exact: true })
    .waitFor();
  await page.getByRole("region", { name: "パレット", exact: true }).waitFor();
  assert.ok(
    await page
      .getByRole("button", { name: "最終提出", exact: true })
      .isDisabled(),
  );
  const kbCanvas = page.locator(".is-kb-canvas");
  const kbDrawer = page.getByRole("complementary", { name: "マップ編集", exact: true });
  type SavedKitLink = {
    id: string;
    kitLinkItemId: string;
    sourceConceptId: string;
    targetConceptId: string;
    label: string;
  };
  const readKB = () => page.evaluate(async (sessionId) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const flow = await apiFetch(`/api/sessions/${sessionId}/flow`);
    if (!flow.ok) throw new Error(`KB flow read failed: ${flow.status}`);
    const { currentStage } = await flow.json();
    const response = await apiFetch(`/api/maps/${currentStage.mapId}`);
    if (!response.ok) throw new Error(`KB map read failed: ${response.status}`);
    return await response.json() as {
      id: string;
      links: SavedKitLink[];
      kitLinks: { kitLinkItemId: string; label: string; used: boolean }[];
    };
  }, sid);
  const beforeKB = await readKB();
  assert.equal(beforeKB.links.length, 0);
  assert.equal(beforeKB.kitLinks.length, 1);
  const { kitLinkItemId, label } = beforeKB.kitLinks[0];
  assert.ok(kitLinkItemId && sourceConceptId && targetConceptId);
  const kitLinkPart = palette.locator(".kit-palette-part.is-link").filter({
    has: page.getByText(label, { exact: true }),
  });
  const labelForLink = (linkId: string) =>
    kbCanvas.locator(`[data-connector-id="${linkId}"] .link-connector-label`);
  const nodeFor = (conceptId: string) => kbCanvas.locator(`[data-concept-id="${conceptId}"]`);
  const dragKBEndpoint = async (handle: import("playwright").Locator, conceptId: string) => {
    const target = nodeFor(conceptId);
    await handle.scrollIntoViewIfNeeded();
    await target.scrollIntoViewIfNeeded();
    const { offset } = await exposedConceptPoint(target);
    await handle.dragTo(target, { targetPosition: offset });
  };
  const zoomKBTo80 = async () => {
    assert.equal(page.viewportSize()?.width, 1366);
    const controls = page.getByRole("group", { name: "マップの表示倍率", exact: true });
    const percentage = controls.locator('[aria-label="現在の倍率"]');
    while (parseInt(await percentage.innerText(), 10) > 80)
      await controls.getByRole("button", { name: "マップを縮小" }).click();
    assert.equal(await percentage.innerText(), "80%");
  };
  const setBoardMaterialsOpen = async (open: boolean) => {
    const toggle = page.locator(".learner-board [data-opens=materials]");
    if (await toggle.count() && (await toggle.getAttribute("aria-expanded") === "true") !== open) {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", String(open));
    }
  };
  const placeKitLinkOnRight = async () => {
    await zoomKBTo80();
    await setBoardMaterialsOpen(true);
    await nodeFor(sourceConceptId).press("Enter");
    const form = await kbDrawer.locator(".map-editor-drawer-form").boundingBox();
    assert.ok(form);
    await kbDrawer.getByRole("button", { name: "編集欄を閉じる", exact: true }).click();
    await kbDrawer.waitFor({ state: "detached" });
    assert.ok(await kitLinkPart.isEnabled());
    await kitLinkPart.scrollIntoViewIfNeeded();
    const frame = await kbCanvas.locator(".concept-canvas-viewport").boundingBox();
    if (!frame) throw new Error("The visible KB viewport must have bounds");
    const board = page.locator(".learner-board");
    const point = {
      x: Math.round(frame.x + frame.width - 82),
      y: await board.count() ? await exposedBoardDropY(board, frame) : Math.round(frame.y + 205),
    };
    assert.ok(point.x >= form.x && point.x <= form.x + form.width,
      "the link is dropped in the drawer's former horizontal range");
    const hitCanvas = await kbCanvas.locator(".concept-canvas").evaluate(
      (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
      point,
    );
    assert.ok(hitCanvas, "the right-side drop point must hit the canvas at 80%");
    await dragKitPart(page, kitLinkPart, point);
    const draft = kbCanvas.locator(".link-connector.is-temporary");
    await draft.waitFor();
    // A floating panel can cover the handle above the drop point.
    // Close it through the learner control before connecting the endpoints.
    await setBoardMaterialsOpen(false);
    return draft;
  };
  const placeAndConnectKitLink = async () => {
    const draft = await placeKitLinkOnRight();
    await dragKBEndpoint(draft.locator(".is-source"), sourceConceptId);
    const saved = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/maps/${beforeKB.id}/kit-links/${kitLinkItemId}`,
    );
    await dragKBEndpoint(draft.locator(".is-target"), targetConceptId);
    const response = await saved;
    assert.equal(response.status(), 201);
    const link: SavedKitLink = await response.json();
    assert.equal(link.kitLinkItemId, kitLinkItemId);
    assert.equal(link.sourceConceptId, sourceConceptId);
    assert.equal(link.targetConceptId, targetConceptId);
    // The label can render while the separate position save is still in flight.
    await draft.waitFor({ state: "detached" });
    await labelForLink(link.id).waitFor();
    return link;
  };
  const { id: originalLinkId } = await placeAndConnectKitLink();
  const kbLink = labelForLink(originalLinkId);
  const beginKBLinkEdit = async () => {
    await kbLink.click();
    await expect(kbDrawer.locator(".link-label-fixed")).toBeVisible();
    await expect(kbDrawer.locator(".map-editor-drawer-hint")).toContainText(" → ");
    await expect(kbDrawer.locator(".kit-part-actions button")).toHaveText(["接続を解除", "向きを反転", "パレットに戻す"]);
    await page.screenshot({ path: join(dir, "item35-production-kb-link-drawer.png"), fullPage: true });
    await kbDrawer.getByRole("button", { name: "接続を解除", exact: true }).click();
  };
  await beginKBLinkEdit();
  const reconnect = kbCanvas.locator(".link-connector.is-reconnecting");
  await reconnect.waitFor();
  await expect(page.getByText("接続編集中・未保存", { exact: true })).toBeVisible();
  await page.screenshot({ path: join(dir, "item35-production-kb-reconnect.png"), fullPage: true });
  await dragKBEndpoint(reconnect.locator(".is-source"), sourceConceptId);
  await dragKBEndpoint(reconnect.locator(".is-target"), sourceConceptId);
  await page.getByRole("alert").filter({ hasText: "同じ概念には両端を接続できません" }).waitFor();
  assert.equal(await reconnect.locator(".is-source.is-connected").count(), 1);
  await page.getByRole("button", { name: "一時提出", exact: true }).click();
  assert.doesNotMatch(await inlineFeedback.innerText(), /：(?:未接続|片側接続)/);
  await inlineFeedback.getByText(/接続編集中のヒントです/).waitFor();
  assert.equal(await inlineFeedback.getByRole("region", { name: "接続のヒント" }).count(), 0,
    "main KB feedback does not expose the missing concept pair");
  assert.ok(await page.getByRole("button", { name: "最終提出", exact: true }).isDisabled());
  await clearFeedback.click();
  await inlineFeedback.waitFor({ state: "hidden" });
  assert.equal(await reconnect.locator(".is-source.is-connected").count(), 1, "clearing preserves the unsaved endpoint");

  await page.getByRole("button", { name: "接続編集を取消", exact: true }).click();
  await reconnect.waitFor({ state: "detached" });

  await nodeFor(sourceConceptId).press("Enter");
  await kbDrawer.getByRole("button", { name: "パレットに戻す", exact: true }).click();
  await kbDrawer.getByRole("alert").filter({ hasText: "先にパレットに戻してください" }).waitFor();
  assert.equal(await nodeFor(sourceConceptId).count(), 1);
  assert.equal(await kbLink.count(), 1);
  await kbDrawer.getByRole("button", { name: "編集欄を閉じる", exact: true }).click();

  // Reverse the existing link through the drawer, then re-read the saved graph.
  await beginKBLinkEdit();
  await dragKBEndpoint(reconnect.locator(".is-source"), targetConceptId);
  const savedReconnect = page.waitForResponse((response) =>
    response.request().method() === "PATCH" &&
    new URL(response.url()).pathname === `/api/links/${originalLinkId}/reconnect`,
  );
  await dragKBEndpoint(reconnect.locator(".is-target"), sourceConceptId);
  assert.ok((await savedReconnect).ok(), "KB drawer reconnect saved");
  await reconnect.waitFor({ state: "detached" });
  await page.reload();
  await kbLink.waitFor();
  const reversedLinks = (await readKB()).links.filter((link) => link.kitLinkItemId === kitLinkItemId);
  assert.equal(reversedLinks.length, 1);
  assert.equal(reversedLinks[0].id, originalLinkId);
  assert.equal(reversedLinks[0].sourceConceptId, targetConceptId);
  assert.equal(reversedLinks[0].targetConceptId, sourceConceptId);
  console.log("KB_REAL_DB_DRAWER_RECONNECT_RELOAD_PASS");

  await zoomKBTo80();
  await setBoardMaterialsOpen(false);
  await kbLink.click();
  await kbDrawer.getByRole("button", { name: "パレットに戻す", exact: true }).click();
  await page.getByRole("dialog", { name: "リンクをパレットに戻しますか？", exact: true }).getByRole("button", { name: "パレットに戻す", exact: true }).click();
  await kbLink.waitFor({ state: "detached" });
  const returnedKB = await readKB();
  assert.equal(returnedKB.links.filter((link) => link.kitLinkItemId === kitLinkItemId).length, 0);
  assert.equal(returnedKB.kitLinks.find((item) => item.kitLinkItemId === kitLinkItemId)?.used, false);
  await setBoardMaterialsOpen(true);
  await kitLinkPart.waitFor();
  assert.equal(await kitLinkPart.isEnabled(), true);

  // Reuse the same part on the right and restore the original direction for the later match checks.
  const reusedLink = await placeAndConnectKitLink();
  await page.reload();
  await labelForLink(reusedLink.id).waitFor();
  const reloadedKB = await readKB();
  const reloadedLinks = reloadedKB.links.filter((link) => link.kitLinkItemId === kitLinkItemId);
  assert.equal(reloadedLinks.length, 1);
  assert.equal(reloadedLinks[0].id, reusedLink.id);
  assert.equal(reloadedLinks[0].sourceConceptId, sourceConceptId);
  assert.equal(reloadedLinks[0].targetConceptId, targetConceptId);
  assert.equal(reloadedKB.kitLinks.find((item) => item.kitLinkItemId === kitLinkItemId)?.used, true);
  await setBoardMaterialsOpen(true);
  await expect(kitLinkPart).toBeVisible();
  assert.equal(await kitLinkPart.isDisabled(), true);
  await setBoardMaterialsOpen(false);
  console.log("KB_REAL_DB_RETURN_REUSE_RELOAD_PASS");
  console.log("KB_REAL_DB_RIGHT_SIDE_1366_80_ROUND_TRIP_PASS");
  await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
  await page.getByRole("button", { name: "続ける", exact: true }).click();
  await setBoardMaterialsOpen(false);
  await page.getByRole("button", { name: "一時提出", exact: true }).click();
  await inlineFeedback.getByText("一致", { exact: true }).waitFor();
  await checkFeedbackHeading(inlineFeedback, true);
  assert.equal(await inlineFeedback.locator(".kit-feedback-counts").innerText(), "関係 1/1");
  const coloredLinks = page.locator(".link-connector-label[aria-description^=判定]");
  await coloredLinks.first().waitFor();
  await page.screenshot({ path: join(dir, "kb-match.png"), fullPage: true });
  await page
    .locator("#kb-submission-guidance")
    .filter({ hasText: "確認結果：一致" })
    .waitFor();
  await page.screenshot({
    path: join(dir, "kb-confirmed.png"),
    fullPage: true,
  });
  const assertSelectedKitLink = async (status?: "match" | "mismatch") => {
    const label = status ? coloredLinks.first() : page.locator(".is-kb-canvas .link-connector-label").first();
    await setBoardMaterialsOpen(false);
    await label.click();
    const connector = label.locator("..");
    await connector.and(page.locator(".is-selected")).waitFor();
    assert.equal(await connector.evaluate((element) =>
      getComputedStyle(element).borderTopColor), "rgb(29, 78, 216)");
    if (status) {
      const [color, content] = await label.locator(`.kit-practice-feedback.is-${status}`).evaluate((element) => {
        const style = getComputedStyle(element, "::before");
        return [style.color, style.content];
      });
      assert.equal(color, status === "match" ? "rgb(21, 128, 61)" : "rgb(185, 28, 28)");
      assert.ok(content.includes(status === "match" ? "✓" : "!"));
    }
    await page.getByRole("button", { name: "編集欄を閉じる" }).click();
  };
  await coloredLinks.first().waitFor();
  assert.equal(await coloredLinks.first().getAttribute("aria-description"), "判定：一致");
  const legend = page.getByLabel("関係判定の凡例");
  await legend.getByText("✓ 一致（緑）").waitFor();
  await legend.getByText("! 誤接続（赤）").waitFor();
  await legend.getByText("青い枠は選択中のリンクです。").waitFor();
  await assertSelectedKitLink("match");
  const colorLabel = coloredLinks.first();
  await setBoardMaterialsOpen(false);
  await colorLabel.scrollIntoViewIfNeeded();
  const position = await colorLabel.boundingBox();
  assert.ok(position);
  const savedPosition = page.waitForResponse((response) =>
    /\/api\/links\/[^/]+\/position$/.test(new URL(response.url()).pathname) &&
    response.request().method() === "PATCH",
  );
  await page.mouse.move(position.x + position.width / 2, position.y + position.height / 2);
  await page.mouse.down();
  await page.mouse.move(position.x + position.width / 2 + 24, position.y + position.height / 2 + 20, { steps: 6 });
  await page.mouse.up();
  assert.ok((await savedPosition).ok(), "position was saved");
  await coloredLinks.first().waitFor();

  const feedbackPattern = "**/api/maps/*/kit-feedback";
  let delayedCheckCaptured!: () => void;
  const captured = new Promise<void>((resolve) => { delayedCheckCaptured = resolve; });
  let releaseFeedback!: () => void;
  const released = new Promise<void>((resolve) => { releaseFeedback = resolve; });
  await page.route(feedbackPattern, async (route) => {
    const response = await route.fetch();
    delayedCheckCaptured();
    await released;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.getByRole("button", { name: "一時提出", exact: true }).click();
  await captured;
  const priorLink = await page.evaluate(async (sessionId) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const flow = await (await apiFetch(`/api/sessions/${sessionId}/flow`)).json();
    const map = await (await apiFetch(`/api/maps/${flow.currentStage.mapId}`)).json();
    const { id, sourceConceptId, targetConceptId } = map.links[0];
    const response = await apiFetch(`/api/links/${id}/reconnect`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ sourceConceptId: targetConceptId, targetConceptId: sourceConceptId }),
    });
    if (!response.ok) throw new Error("test link reversal failed: " + response.status);
    return { id, sourceConceptId, targetConceptId };
  }, sid).finally(releaseFeedback);
  await page.getByRole("alert").filter({ hasText: "再判定してください" }).waitFor();
  assert.equal(await inlineFeedback.count(), 0);
  assert.equal(await coloredLinks.count(), 0, "feedback obtained before the saved structural edit is stale");

  await page.reload();
  await page.getByRole("heading", { name: "Kit-Build", exact: true }).waitFor();
  await page.getByRole("button", { name: "一時提出", exact: true }).click();
  await inlineFeedback.getByText("不一致", { exact: true }).waitFor();
  assert.equal(await coloredLinks.first().getAttribute("aria-description"), "判定：誤接続。 向きが逆です");
  await assertSelectedKitLink("mismatch");
  await page.evaluate(async ({ id, sourceConceptId, targetConceptId }) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(`/api/links/${id}/reconnect`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ sourceConceptId, targetConceptId }),
    });
    if (!response.ok) throw new Error("test link repair failed: " + response.status);
  }, priorLink);
  await page.reload();
  await page.getByRole("heading", { name: "Kit-Build", exact: true }).waitFor();
  assert.equal(await coloredLinks.count(), 0, "colors are not restored on reload");
  await page.getByRole("button", { name: "一時提出", exact: true }).click();
  await inlineFeedback.getByText("一致", { exact: true }).waitFor();
  await coloredLinks.first().waitFor();
  await clearFeedback.click();
  await inlineFeedback.waitFor({ state: "hidden" });
  assert.equal(await coloredLinks.count(), 0);
  assert.ok(await page.getByRole("button", { name: "最終提出", exact: true }).isEnabled());
  await page.getByRole("button", { name: "一時提出", exact: true }).click();
  await inlineFeedback.getByText("一致", { exact: true }).waitFor();
  await coloredLinks.first().waitFor();
  console.log("Kit-Build inline feedback: relation count, drafts, colors, clear, stale response and recheck PASS");
  const kbConceptIds = await page.locator(".concept-node").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-concept-id")).sort(),
  );
  assert.ok(kbConceptIds.length > 0);
  await page.getByRole("button", { name: "最終提出", exact: true }).click();
  await page.getByRole("region", { name: "P04 課題説明" }).waitFor();
  if (process.env.VERIFY_TIMED_INTEGRATION_BROWSER === "1") {
    const created = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/integration-map") &&
      response.ok(),
    );
    await page.getByRole("button", { name: "開始する", exact: true }).click();
    await created;
    await page.waitForURL("**/maps/*");
    await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
    await page.getByRole("heading", { name: "活動終了", exact: true }).waitFor();
    await page.getByText("統合マップは提出済みです。", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "続ける", exact: true }).count(), 0);
    await page.getByRole("button", { name: "活動を終了する", exact: true }).click();
    await page.getByRole("region", { name: "P08 完了・待機" }).waitFor();
    console.log("Timed integration browser: automatic submission and existing progression PASS");
    break learnerFlow;
  }
  await page.getByRole("button", { name: "開始する", exact: true }).click();
  await page
    .getByRole("heading", { name: "統合マップ", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "一時提出", exact: true }).count(),
    0,
  );
  assert.equal(await page.getByRole("timer").count(), 0);
  assert.equal(await page.getByText(/残り時間|制限時間/).count(), 0);
  await verifyManualIntegrationAfterDeadline(page);
  const kbReference = page.getByRole("region", { name: "本人が提出したKit-Buildマップ" });
  const materials = page.getByRole("region", { name: "統合に使う資料", exact: true });
  await expect(materials.locator("input[type=range]")).toHaveCount(0);
  const materialsSize = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
  assert.equal(await materials.getByRole("heading", { name: "統合に使う資料", exact: true }).count(), 0,
    "the materials region keeps its accessible name without a visible heading");
  const integrationView = await openFreshIntegrationMaterials(page);
  if (integrationView === "board")
    await expect(materials.locator(".integration-materials-resize-handle")).toBeHidden();
  else await expect(materialsSize).toHaveAttribute("aria-valuenow", "41");
  await kbReference.locator(".concept-canvas.is-read-only .concept-node").first().waitFor();
  assert.equal(await materials.locator(".map-study-preview").count(), 1);
  assert.equal(await materials.getByRole("button", { name: /Scratch-Build|^SB|^参照マップ$/ }).count(), 0);
  assert.equal(sbReferenceRequests, 0);
  await assertReferenceMapFits(kbReference, "production Kit-Build reference at 100%");
  const integrationSection = page.locator(".has-integration-sources");
  await checkIntegrationCanvas(integrationSection, "real-reference-standard");
  if (integrationView === "board") await verifyIntegrationBoardPanelLayout(page, materials);
  else await materialsSize.press("End");
  await checkIntegrationCanvas(integrationSection, "real-reference-max");
  const controls = kbReference.locator(".map-study-controls");
  await controls.getByRole("button", { name: "全体表示", exact: true }).click();
  await controls.getByText("100%", { exact: true }).waitFor();
  await assertReferenceMapFits(kbReference, "production KB reference after material resize and fit");
  await page.setViewportSize({ width: 390, height: 844 });
  if (integrationView === "legacy") await setIntegrationMaterialsOpen(page, materials, integrationView, true);
  else await expect(page.locator(".learner-board")).toHaveAttribute("data-panel", "materials");
  await assertReferenceMapFits(kbReference, "stacked production Kit-Build reference at 100%");
  await page.setViewportSize({ width: 1366, height: 1200 });
  const referenceZoom = kbReference.locator(".map-study-controls");
  await referenceZoom.getByRole("button", { name: "本人が提出したKit-Buildマップを拡大" }).click();
  await referenceZoom.getByText("110%", { exact: true }).waitFor();
  await referenceZoom.getByRole("button", { name: "全体表示", exact: true }).click();
  await referenceZoom.getByText("100%", { exact: true }).waitFor();
  await assertReferenceMapFits(kbReference, "production Kit-Build reference after fit reset");
  assert.deepEqual(await kbReference.locator(".concept-node").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-concept-id")).sort(),
  ), kbConceptIds);
  assert.equal(await page.locator(".kit-palette").count(), 0);
  await page.getByRole("button", { name: "キット一覧", exact: true }).click();
  await page.locator(".kit-palette").waitFor();
  await page.locator(".kit-palette-heading").getByRole("heading", { name: "キット一覧", exact: true }).waitFor();
  const referenceButton = materials.getByRole("button", { name: "KBマップを参照", exact: true });
  await referenceButton.press("Enter");
  await kbReference.locator(".concept-node").first().waitFor();
  await kbReference.getByRole("button", { name: "全体表示", exact: true }).press("Escape");
  assert.ok(await referenceButton.evaluate((button) => button === document.activeElement));
  assert.equal(await kbReference.count(), 0);
  assert.equal(sbReferenceRequests, 0);
  await page.locator(".kit-palette").waitFor();
  await reauthenticateIntegration(page);
  await openFreshIntegrationMaterials(page);
  await kbReference.locator(".concept-canvas.is-read-only .concept-node").first().waitFor();
  assert.deepEqual(await kbReference.locator(".concept-node").evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("data-concept-id")).sort(),
  ), kbConceptIds);
  assert.equal(sbReferenceRequests, 0);
  await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
  const integrationCanvasSection = page.locator(".map-editor-page.is-integration .is-map-editor-canvas");
  const integrationEditor = integrationCanvasSection.locator(".concept-canvas");
  const integrationMapId = new URL(page.url()).pathname.split("/").at(-1);
  const initialForMerge = await page.evaluate(async (mapId) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(`/api/maps/${mapId}`);
    if (!response.ok) throw new Error("Cannot read synthetic integration map");
    return response.json() as Promise<{
      concepts: { id: string; label: string; positionX: number; positionY: number; isSeed?: boolean }[];
      kitConcepts: { kitConceptItemId: string; label: string; imported: boolean }[];
      kitLinks: { kitLinkItemId: string; label: string; used: boolean }[];
    }>;
  }, integrationMapId);
  const kitConcept = initialForMerge.kitConcepts.find((item) => !item.imported &&
    !initialForMerge.concepts.some((concept) => concept.label === item.label));
  // The learner map API exposes the clone's label and position, but does not expose its source ID.
  const seedClones = initialForMerge.concepts.filter((concept) =>
    concept.label === scrollSeed.seedLabel &&
    concept.positionX === reloadedPosition.positionX && concept.positionY === reloadedPosition.positionY);
  assert.equal(seedClones.length, 1, "the editor has one clone of the submitted SB seed at its saved position");
  const [seedClone] = seedClones;
  const duplicateClones = initialForMerge.concepts.filter((concept) =>
    concept.label === duplicateName &&
    concept.positionX === firstDuplicate.positionX && concept.positionY === firstDuplicate.positionY);
  assert.equal(duplicateClones.length, 1, "the first same-name SB concept has one clone at its saved position");
  const [sbConcept] = duplicateClones;
  assert.ok(kitConcept && !sbConcept.isSeed,
    "synthetic fixture needs an unused Kit part and an editable clone from the submitted SB map");
  const conceptNode = (id: string) => integrationEditor.locator(`.concept-node[data-concept-id="${id}"]`);
  const conceptPart = page.locator(".kit-palette-part.is-concept").filter({
    has: page.getByText(kitConcept.label, { exact: true }),
  });
  const drawer = page.getByRole("complementary", { name: "マップ編集" });
  await conceptNode(sbConcept.id).scrollIntoViewIfNeeded();
  const editPoint = await exposedConceptPoint(conceptNode(sbConcept.id));
  await conceptNode(sbConcept.id).click({ position: editPoint.offset });
  await drawer.getByLabel("概念名").fill(kitConcept.label);
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await conceptNode(sbConcept.id).getByText(kitConcept.label, { exact: true }).waitFor();
  const paletteDrop = async (captureDrag: boolean) => {
    const dataTransfer = await page.evaluateHandle(({ captureDrag, itemId }) => {
      const transfer = new DataTransfer();
      if (!captureDrag) transfer.setData("application/x-kbcm-kit-part", JSON.stringify({ kind: "concept", itemId }));
      return transfer;
    }, { captureDrag, itemId: kitConcept.kitConceptItemId });
    try {
      if (captureDrag) await conceptPart.dispatchEvent("dragstart", { dataTransfer });
      await integrationEditor.evaluate((element, dataTransfer) => {
        const { left, top } = element.getBoundingClientRect();
        element.dispatchEvent(new DragEvent("drop", {
          bubbles: true, cancelable: true, dataTransfer, clientX: left + 540, clientY: top + 250,
        }));
      }, dataTransfer);
    } finally {
      await dataTransfer.dispose();
    }
  };
  const importPath = `/api/maps/${integrationMapId}/kit-concepts/${kitConcept.kitConceptItemId}/import`;
  const showIntegrationKit = async () => {
    await setBoardMaterialsOpen(true);
    if (!await conceptPart.isVisible()) {
      await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
    }
    await expect(conceptPart).toBeVisible();
  };
  const edgePlacements = new Map<string, [number, number]>();
  const placeKitConcept = async (atEdge = false) => {
    await showIntegrationKit();
    assert.ok(await conceptPart.isEnabled());
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === importPath && r.request().method() === "POST");
    let point: { x: number; y: number } | undefined;
    if (atEdge) {
      const before = await readIntegrationCanvas(integrationSection);
      const smaller = page.getByRole("group", { name: "マップの表示倍率", exact: true }).getByRole("button", { name: "マップを縮小", exact: true });
      for (let i = 0; i < 5; i++) await smaller.click();
      const layout = await checkIntegrationCanvas(integrationSection, "real-kit-50");
      assert.equal(layout.zoom, 0.5);
      point = await dropNearIntegrationEdge(page, conceptPart, before.logical[1]);
    } else {
      await paletteDrop(true);
    }
    const result = await response;
    assert.equal(result.status(), 201);
    const placed = await result.json() as { id: string; kitConceptItemId: string; positionX: number; positionY: number };
    if (point) {
      assert.deepEqual([placed.positionX, placed.positionY], [point.x - 95, point.y - 44]);
      edgePlacements.set(placed.id, [placed.positionX, placed.positionY]);
    }
    assert.equal(placed.kitConceptItemId, kitConcept.kitConceptItemId);
    await conceptNode(placed.id).waitFor();
    if (atEdge) {
      const larger = page.getByRole("group", { name: "マップの表示倍率", exact: true }).getByRole("button", { name: "マップを拡大", exact: true });
      for (let i = 0; i < 5; i++) await larger.click();
    }
    return placed.id;
  };
  const assertKitConceptUsed = async (phase: string) => {
    await showIntegrationKit();
    await conceptPart.getByText("使用済み", { exact: true }).waitFor();
    assert.ok(await conceptPart.isDisabled(), phase);
    assert.equal(await conceptPart.getAttribute("draggable"), "false", phase);
    const before = await integrationEditor.locator(".concept-node").count();
    await paletteDrop(false);
    const rejected = await page.evaluate(async (path) => {
      const { apiFetch } = await import("/src/auth-client.ts");
      const response = await apiFetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ positionX: 530, positionY: 610, clientTimestamp: new Date().toISOString() }),
      });
      return [response.status, (await response.json()).error];
    }, importPath);
    assert.deepEqual(rejected, [409, "kit_concept_already_imported"], phase);
    assert.equal(await integrationEditor.locator(".concept-node").count(), before, phase);
  };
  const mergedConceptLabel = "TEST ONLY Kit provenance merge";
  const mergeKitConcept = async (conceptId: string) => {
    const mergeToggle = page.locator(".learner-board [data-opens=merge]");
    if (await mergeToggle.count() && await mergeToggle.getAttribute("aria-expanded") !== "true") await mergeToggle.click();
    const form = page.getByRole("region", { name: "概念をマージ" });
    await form.getByLabel("概念A").selectOption(sbConcept.id);
    await form.getByLabel("概念B").selectOption(conceptId);
    await form.getByLabel("統合後の名前").fill(mergedConceptLabel);
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/maps/${integrationMapId}/concepts/merge` &&
      r.request().method() === "POST");
    await form.getByRole("button", { name: "マージ", exact: true }).click();
    const result = await response;
    assert.equal(result.status(), 201);
    const { concept } = await result.json() as { concept: { id: string } };
    await conceptNode(concept.id).waitFor();
    await conceptNode(conceptId).waitFor({ state: "detached" });
    return concept.id;
  };
  const initialKitPlacement = await placeKitConcept(true);
  await assertKitConceptUsed("placement");
  const mergeToRelease = await mergeKitConcept(initialKitPlacement);
  await assertKitConceptUsed("merge");
  const readIntegrationMap = async () => {
    const response = await page.waitForResponse((r) =>
      r.request().method() === "GET" && new URL(r.url()).pathname === `/api/maps/${integrationMapId}`,
    );
    assert.equal(response.status(), 200, "read back the saved integration map");
    return await response.json() as {
      id: string;
      type: string;
      status: string;
      sessionProtocolKey: string;
      concepts: { id: string; isMergeResult: boolean; isSeed: boolean; positionX: number; positionY: number; kitConceptItemId?: string }[];
    };
  };
  const [mergedMap] = await Promise.all([readIntegrationMap(), page.reload()]);
  assert.equal(mergedMap.id, integrationMapId);
  assert.equal(mergedMap.type, "INTEGRATION");
  assert.equal(mergedMap.status, "DRAFT");
  assert.ok(["STAGE1_5", "SBKB_INTEGRATION_V1"].includes(mergedMap.sessionProtocolKey),
    "the saved map uses a protocol that allows releasing a merge");
  const savedMerge = mergedMap.concepts.find((concept) => concept.id === mergeToRelease);
  assert.ok(savedMerge?.isMergeResult && !savedMerge.isSeed, "the reloaded target is a releasable merge result");
  const originalConceptIds = [sbConcept.id, initialKitPlacement].sort();
  assert.ok(mergedMap.concepts.every((concept) => !originalConceptIds.includes(concept.id)),
    "the two original concepts are hidden in the saved map before release");
  await conceptNode(mergeToRelease).waitFor();
  await assertKitConceptUsed("reload");

  const addConcept = page.getByRole("button", { name: "＋ 概念", exact: true });
  const removeKitConcept = async (id: string, expectedLabel: string, releaseMerge = false) => {
    const node = conceptNode(id);
    await node.waitFor();
    await expect(addConcept).toBeEnabled();
    assert.equal(await node.getAttribute("tabindex"), "0", `the editor concept ${id} is keyboard-selectable`);
    await node.focus();
    await expect(node).toBeFocused();
    await page.keyboard.press("Enter");
    await node.and(integrationEditor.locator(".concept-node.is-editing")).waitFor();
    await drawer.getByRole("heading", { name: "概念を編集", exact: true }).waitFor();
    const nameField = drawer.getByLabel("概念名", { exact: true });
    await expect(nameField).toHaveValue(expectedLabel);
    const deleteButton = drawer.getByRole("button", { name: releaseMerge ? "マージを解除" : "パレットに戻す", exact: true });
    await deleteButton.waitFor();
    const canDelete = await deleteButton.isEnabled();
    console.log(JSON.stringify({ check: "integration-concept-selection", mapId: integrationMapId, conceptId: id,
      label: await nameField.inputValue(), canDelete }));
    assert.ok(canDelete, `the selected editor concept ${id} can be released or returned`);
    const request = page.waitForResponse((r) =>
      r.request().method() === "DELETE" && new URL(r.url()).pathname === `/api/concepts/${id}`,
    );
    if (releaseMerge) {
      await deleteButton.click();
      const confirmation = page.getByRole("dialog", { name: "マージを解除", exact: true });
      await confirmation.getByText(/直近のマージを解除/).waitFor();
      await confirmation.getByRole("button", { name: "解除を確定", exact: true }).click();
    } else {
      await deleteButton.click();
      const dialog = page.getByRole("dialog", { name: "概念をパレットに戻しますか？", exact: true });
      await expect(dialog).toContainText(expectedLabel);
      await dialog.getByRole("button", { name: "パレットに戻す", exact: true }).click();
    }
    const response = await request;
    assert.equal(response.request().postDataJSON().returnToPalette, !releaseMerge);
    const deleted = await response.json() as { id?: string; mergeReleased?: boolean; error?: string };
    console.log(JSON.stringify({ check: "integration-concept-deletion", conceptId: id,
      status: response.status(), mergeReleased: deleted.mergeReleased, error: deleted.error }));
    assert.equal(response.status(), 200, deleted.error ?? "the UI deletion request succeeds");
    assert.equal(deleted.id, id);
    assert.equal(deleted.mergeReleased ?? false, releaseMerge);
    await node.waitFor({ state: "detached" });
    // The refreshed map can render while the drawer still awaits history.
    await drawer.waitFor({ state: "detached" });
  };
  const [releasedMap] = await Promise.all([readIntegrationMap(), removeKitConcept(mergeToRelease, mergedConceptLabel, true)]);
  assert.equal(releasedMap.id, integrationMapId);
  assert.equal(releasedMap.status, "DRAFT");
  assert.ok(releasedMap.concepts.every((concept) => concept.id !== mergeToRelease),
    "the released merge result is absent from the saved map");
  const restoredIds = releasedMap.concepts.map((concept) => concept.id)
    .filter((id) => originalConceptIds.includes(id)).sort();
  assert.deepEqual(restoredIds, originalConceptIds, "the saved map restores both original concept IDs");
  const restoredKitConcept = releasedMap.concepts.find((concept) => concept.id === initialKitPlacement);
  assert.ok(restoredKitConcept);
  assert.equal(restoredKitConcept.kitConceptItemId, kitConcept.kitConceptItemId);
  assert.deepEqual([restoredKitConcept.positionX, restoredKitConcept.positionY],
    edgePlacements.get(initialKitPlacement), "reloading and releasing the merge preserves the saved edge placement");
  await conceptNode(sbConcept.id).waitFor();
  await conceptNode(initialKitPlacement).waitFor();
  console.log(JSON.stringify({ check: "integration-merge-release", mergeId: mergeToRelease,
    expectedIds: originalConceptIds, restoredIds }));
  await assertKitConceptUsed("merge release");
  await removeKitConcept(initialKitPlacement, kitConcept.label);
  await page.reload();
  await conceptNode(sbConcept.id).waitFor();
  await showIntegrationKit();
  await conceptPart.getByText("未使用", { exact: true }).waitFor({ state: "attached" });
  const submittedKitPlacement = await placeKitConcept();
  assert.notEqual(submittedKitPlacement, initialKitPlacement);
  const submittedMergeId = await mergeKitConcept(submittedKitPlacement);
  await assertKitConceptUsed("merge before submission");
  const mergeEvidence = { check: "integration-kit-usage", label: kitConcept.label, kitItemId: kitConcept.kitConceptItemId,
    sbConceptId: sbConcept.id, initialKitPlacement, submittedKitPlacement, submittedMergeId };
  console.log(JSON.stringify(mergeEvidence));
  if (process.env.EXPERIMENT_BROWSER_KIT_MERGE_EVIDENCE)
    await writeFile(process.env.EXPERIMENT_BROWSER_KIT_MERGE_EVIDENCE, JSON.stringify(mergeEvidence));
  const expectedKitLink = initialForMerge.kitLinks.find((item) => item.kitLinkItemId === kitLinkItemId);
  assert.ok(expectedKitLink && !expectedKitLink.used, "the original KB link part is available for integration");
  const relationPart = integrationCanvasSection.getByRole("list", { name: "リンクパレット" })
    .locator(".kit-palette-part.is-link").filter({ has: page.getByText(expectedKitLink.label, { exact: true }) });
  // The merged concepts render before the map/history refresh releases the editor lock.
  await expect(page.locator(".map-editor-save-status")).toHaveText("保存済み");
  await expect(addConcept).toBeEnabled();
  await expect(relationPart.getByText("未使用", { exact: true })).toBeVisible();
  await expect(relationPart).toBeEnabled();
  await relationPart.scrollIntoViewIfNeeded();
  const kitTransfer = await page.evaluateHandle(() => new DataTransfer());
  await relationPart.dispatchEvent("dragstart", { dataTransfer: kitTransfer });
  await integrationEditor.evaluate((element, dataTransfer) => {
    const bounds = element.getBoundingClientRect();
    element.dispatchEvent(new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX: bounds.left + 315,
      clientY: bounds.top + 180,
      dataTransfer,
    }));
  }, kitTransfer);
  await kitTransfer.dispose();
  const importedDraft = integrationEditor.locator(".link-connector.is-temporary");
  await importedDraft.waitFor();
  await setBoardMaterialsOpen(false);
  const sourceId = seedClone.id;
  const targetId = submittedMergeId;
  assert.notEqual(sourceId, targetId);
  const source = conceptNode(sourceId);
  const target = conceptNode(targetId);
  const sourceLabel = await source.locator("h3").innerText();
  const targetLabel = await target.locator("h3").innerText();
  const connectEndpoint = async (endpoint: "source" | "target", node: import("playwright").Locator) => {
    const handle = importedDraft.locator(`.is-${endpoint}`);
    await handle.scrollIntoViewIfNeeded();
    const bounds = await handle.boundingBox();
    assert.ok(bounds);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    try {
      await handle.and(importedDraft.locator(".is-connecting")).waitFor();
      await node.scrollIntoViewIfNeeded();
      const { point } = await exposedConceptPoint(node);
      await page.mouse.move(point.x, point.y, { steps: 12 });
      await node.and(integrationEditor.locator(".is-connection-target")).waitFor();
    } catch (error) {
      await page.keyboard.press("Escape");
      throw error;
    } finally {
      await page.mouse.up();
    }
  };
  // Attaching the target first must still preserve the roles of both handles.
  await connectEndpoint("target", target);
  await importedDraft.locator(".is-target.is-connected").waitFor();
  assert.equal(await importedDraft.locator(".is-source.is-connected").count(), 0);
  const importLinkPath = `/api/maps/${integrationMapId}/kit-links/${kitLinkItemId}/import`;
  const isImportRequest = (request: import("playwright").Request) =>
    request.method() === "POST" && new URL(request.url()).pathname === importLinkPath;
  const [importResponse] = await Promise.all([
    page.waitForResponse((response) => isImportRequest(response.request())),
    page.waitForRequest(isImportRequest).then((request) => {
      const body = request.postDataJSON();
      assert.equal(body.sourceConceptId, sourceId);
      assert.equal(body.targetConceptId, targetId);
      console.log(JSON.stringify({ check: "integration-kit-link-import-request", kitLinkItemId, sourceId, targetId }));
    }),
    connectEndpoint("source", source),
  ]);
  assert.equal(importResponse.status(), 201);
  const importedLink = await importResponse.json();
  assert.equal(importedLink.sourceConceptId, sourceId);
  assert.equal(importedLink.targetConceptId, targetId);
  assert.equal(importedLink.kitLinkItemId, kitLinkItemId);
  await importedDraft.waitFor({ state: "detached" });
  const importedLinkLabel = await integrationEditor.locator(`[data-connector-id="${importedLink.id}"] .link-connector-label`).innerText();
  await page.reload();
  await integrationEditor.locator(`[data-connector-id="${importedLink.id}"]`).waitFor();
  const savedKitLink = await page.evaluate(async ({ mapId, id }) => {
    const { apiFetch } = await import("/src/auth-client.ts");
    const response = await apiFetch(`/api/maps/${mapId}`);
    if (!response.ok) throw new Error("integration map reload failed: " + response.status);
    return (await response.json()).links.find((link: { id: string }) => link.id === id);
  }, importedLink);
  assert.equal(savedKitLink.sourceConceptId, sourceId);
  assert.equal(savedKitLink.targetConceptId, targetId);
  assert.equal(savedKitLink.kitLinkItemId, importedLink.kitLinkItemId);
  const submittedConnectorStyle = await integrationEditor.locator(`[data-connector-id="${importedLink.id}"]`).getAttribute("style");
  const submitPath = `/api${new URL(page.url()).pathname}/submit`;
  const submitted = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === submitPath,
  );
  await page.getByRole("button", { name: "最終提出", exact: true }).click();
  assert.equal((await submitted).status(), 200, "manual integration submission after former deadline");
  const integrationEnded = page.getByRole("heading", { name: "活動終了", exact: true });
  await integrationEnded.waitFor();
  await page.reload();
  await integrationEnded.waitFor();
  await page.getByRole("button", { name: "活動を終了する", exact: true }).click();
  await page.getByRole("region", { name: "P08 完了・待機" }).waitFor();
  const completedScratch = await openCompletedMap(page, "Scratch-Build");
  if (await completedScratch.locator(".link-connector").count())
    await verifyCompletedMapHandleZoom(completedScratch, "submitted Scratch-Build map");
  const completedKit = await openCompletedMap(page, "Kit-Build");
  if (await completedKit.locator(".link-connector").count())
    await verifyCompletedMapHandleZoom(completedKit, "submitted Kit-Build map");
  const completedIntegration = await openCompletedMap(page, "統合マップ");
  await completedIntegration.locator(`.concept-node[data-concept-id="${submittedMergeId}"]`).waitFor();
  const completedLink = completedIntegration.locator(`[data-connector-id="${importedLink.id}"]`);
  await completedLink.waitFor();
  assert.equal(await completedLink.getAttribute("style"), submittedConnectorStyle,
    "the submitted relation keeps its saved position");
  const submittedLinkDescriptions = await completedIntegration.locator(".concept-edge-hit-target").evaluateAll((paths) =>
    paths.map((path) => path.getAttribute("aria-label") ?? ""),
  );
  assert.ok(submittedLinkDescriptions.some((label) =>
    label.includes(`${sourceLabel} → ${importedLinkLabel} → ${targetLabel}`)),
  "the submitted read-only map preserves link direction and endpoint concepts");
  await verifyCompletedMapHandleZoom(completedIntegration, "submitted integration map");
  await page.reload();
  const reopened = page.getByRole("region", { name: "統合マップ（読み取り専用）", exact: true });
  const reopenedLink = reopened.locator(`[data-connector-id="${importedLink.id}"]`);
  await reopenedLink.waitFor();
  assert.equal(await reopenedLink.getAttribute("style"), submittedConnectorStyle,
    "reload restores the same submitted relation position and direction");
  await verifyCompletedMapHandleZoom(reopened, "reloaded submitted integration map");
  assert.equal(await reopened.getByRole("button", { name: "マップの内容一覧", exact: true }).count(), 0);
  console.log("Manual integration after former deadline: HTTP 200, completion and submitted map reload PASS");
  await page.screenshot({ path: join(dir, "p08.png"), fullPage: true });
  const directRead = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname === `/api/maps/${integrationMapId}`);
  await page.goto(new URL(`/maps/${integrationMapId}`, page.url()).href);
  assert.equal((await directRead).status(), 404, "completed experiment maps use the separate completed-maps endpoint");
  await page.waitForURL(`**/sessions/${sid}`);
  await expect(page.getByRole("button", { name: "マップの内容一覧", exact: true })).toHaveCount(0);
  console.log("Completed map browser: three submitted maps and same-tab reload PASS");
  console.log(
    "Experiment learner browser: PASS (real waiting/claim/conflict/start, transport faults separately, P01–P08, offline submit guard, palette mouse/Undo, neutral flow, no survey/feedback during integration)",
  );
} catch (error) {
  console.error("Experiment learner browser failed:", error);
  throw error;
} finally {
  for (const release of practiceGates) release();
  await Promise.allSettled([...practiceRouteTasks]);
  if (process.env.PRACTICE_DELIVERY_DIAGNOSTICS_FILE) {
    await writeFile(
      process.env.PRACTICE_DELIVERY_DIAGNOSTICS_FILE,
      JSON.stringify({ records: practiceTrace, limit: 40 }, null, 2) + "\n",
    ).catch(() =>
      console.warn(
        "practice metadata diagnostic unavailable; primary result retained",
      ),
    );
  }
  releaseDeliveryGate();
  // Complete these route continuations before their browser context closes.
  await Promise.allSettled([...deliveryRouteTasks]);
  await browser.close();
  await vite.close();
}
