// Synthetic browser fixtures only. This check never connects to a backend or database.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium, type Page, type Route } from "playwright";
import { createServer } from "vite";

const ids = {
  series: "10000000-0000-4000-8000-000000000001",
  draft: "10000000-0000-4000-8000-000000000002",
  published: "10000000-0000-4000-8000-000000000003",
  runPreparing: "20000000-0000-4000-8000-000000000001",
  runRunning: "20000000-0000-4000-8000-000000000002",
  runEnded: "20000000-0000-4000-8000-000000000003",
};
const timestamp = "2026-11-14T02:00:00.000Z";
const body = {
  title: "模擬教材 A",
  researcherDescription: "合成画面確認用の説明です。",
  videoRef: "",
  sbInstructions: "",
  kbInstructions: "",
  integrationInstructions: "",
  kitId: null,
  seedConceptItemIds: [],
  integrationSeconds: null,
};
const draftVersion = {
  id: ids.draft,
  seriesId: ids.series,
  version: 1,
  editRevision: 1,
  state: "DRAFT",
  foundationVersionId: null,
  createdAt: timestamp,
  updatedAt: timestamp,
  completedAt: null,
  body,
};
const asset = {
  kitId: "30000000-0000-4000-8000-000000000001",
  kitName: "合成Kit",
  goalMapId: "30000000-0000-4000-8000-000000000002",
  goalTitle: "合成ゴールマップ",
  available: true,
  frozen: true,
  concepts: [{ id: "seed-1", label: "合成初期概念" }],
};
const summaries = [
  {
    id: ids.draft,
    seriesId: ids.series,
    version: 1,
    state: "DRAFT",
    foundationVersionId: null,
    updatedAt: timestamp,
    completedAt: null,
    title: "模擬教材 A",
  },
  {
    id: ids.published,
    seriesId: ids.series,
    version: 2,
    state: "PUBLISHED",
    foundationVersionId: "30000000-0000-4000-8000-000000000003",
    updatedAt: timestamp,
    completedAt: timestamp,
    title: "模擬教材 A",
  },
];
const completedVersions = [
  {
    id: ids.published,
    version: 2,
    title: "模擬教材 A",
    materialVersionId: ids.published,
    integrationSeconds: 601,
  },
];
const runs = [
  {
    id: ids.runPreparing,
    name: "長い実施名で操作列の幅を確認する人工データの模擬実施・準備中・同じ条件で実施する補足名称",
    catalogVersionId: ids.published,
    materialVersionId: ids.published,
    materialTitle: "教材名の長さを確認するための人工データ光合成と養分の移動の仕組みを説明する固定教材版",
    materialVersion: 2,
    integrationSeconds: 601,
    plannedParticipants: 2,
    registeredSessions: 0,
    canHide: true,
    visibilityRevision: 0,
    runKind: "normal",
    state: "PREPARING",
    createdAt: timestamp,
  },
  {
    id: ids.runRunning,
    name: "模擬実施・開始済み",
    catalogVersionId: ids.published,
    materialVersionId: ids.published,
    materialTitle: "教材名の長さを確認するための人工データ光合成と養分の移動の仕組みを説明する固定教材版",
    materialVersion: 2,
    integrationSeconds: 601,
    plannedParticipants: 2,
    registeredSessions: 2,
    runKind: "normal",
    state: "RUNNING",
    createdAt: timestamp,
  },
  {
    id: ids.runEnded,
    name: "模擬実施・終了",
    catalogVersionId: ids.published,
    materialVersionId: ids.published,
    materialTitle: "教材名の長さを確認するための人工データ光合成と養分の移動の仕組みを説明する固定教材版",
    materialVersion: 2,
    integrationSeconds: 601,
    plannedParticipants: 1,
    registeredSessions: 1,
    runKind: "normal",
    state: "ENDED",
    createdAt: timestamp,
  },
];

function json(route: Route, payload: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

async function installSyntheticApi(
  page: Page,
  options: {
    empty?: boolean;
    onlyUsedRuns?: boolean;
    hiddenDetail?: boolean;
    failMaterials?: boolean;
    failRuns?: boolean;
    failParticipants?: boolean;
    holdList?: "materials" | "runs" | "run-material-versions" | "participants";
    holdRegistration?: boolean;
  } = {},
) {
  let markRequested = () => {};
  const requestSeen = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  let releaseHold = () => {};
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  let markRegistrationRequested = () => {};
  const registrationRequestSeen = new Promise<void>((resolve) => {
    markRegistrationRequested = resolve;
  });
  let releaseRegistrationHold = () => {};
  const registrationHold = new Promise<void>((resolve) => {
    releaseRegistrationHold = resolve;
  });
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "stage1-access-token",
      "SYNTHETIC_RESEARCHER_TOKEN_ONLY",
    ),
  );
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === `/api/research/goal-maps/${ids.draft}/deletion-preview`)
      return json(route, { id: ids.draft, title: "人工データのゴールマップ", conceptCount: 5, linkCount: 4, signature: "synthetic" });
    if (path === `/api/maps/${ids.draft}`) {
      return json(route, {
        id: ids.draft, type: "GOAL", status: "DRAFT", title: "人工データのゴールマップ編集",
        sessionId: null, sessionStageId: null, sessionProtocolKey: null, kitDefinitionId: null,
        concepts: [{ id: "seed-1", label: "光合成", positionX: 70, positionY: 60 }],
        links: [], kitLinks: [], kitConcepts: [], availableKitDefinitions: [],
      });
    }
    if (path === "/api/research/goal-maps") {
      return json(route, { goalMaps: [{
        id: ids.draft,
        title: "授業で使う光合成と物質の移動の仕組みを説明する人工データのゴールマップ",
        conceptCount: 5,
        linkCount: 4,
        createdAt: "2026-01-01T00:00:00Z",
      }] });
    }
    if (path.endsWith("/research.json")) {
      return json(route, { error: "synthetic_unavailable" }, 503);
    }
    if (path === "/api/me") return json(route, { role: "researcher" });
    if (path === "/api/research/materials/assets")
      return json(route, { assets: [asset] });
    if (path === `/api/research/materials/${ids.draft}`)
      return json(route, draftVersion);
    if (path === `/api/research/materials/${ids.draft}/check`)
      return json(route, {
        ready: false,
        editRevision: 1,
        issues: [{ field: "videoRef", message: "動画を設定してください。" }],
      });
    if (path === "/api/research/materials" && request.method() === "GET") {
      if (options.holdList === "materials") {
        markRequested();
        await hold;
      }
      if (options.failMaterials)
        return json(route, { message: "synthetic unavailable" }, 503);
      return json(route, { versions: options.empty ? [] : summaries });
    }
    if (path === "/api/research/materials" && request.method() === "POST")
      return json(route, { id: ids.draft }, 201);
    if (path === "/api/research/experiment-runs/material-versions") {
      if (options.holdList === "run-material-versions") {
        markRequested();
        await hold;
      }
      return json(route, { versions: completedVersions });
    }
    if (
      path === "/api/research/experiment-runs" &&
      request.method() === "GET"
    ) {
      if (options.holdList === "runs") {
        markRequested();
        await hold;
      }
      if (options.failRuns)
        return json(route, { message: "synthetic unavailable" }, 503);
      const hidden = { ...runs[0], hidden: true, hiddenAt: timestamp, visibilityRevision: 1 };
      const visible = options.onlyUsedRuns ? runs.map(run => ({ ...run, canHide: false })) : runs;
      return json(route, { runs: options.empty ? [] : url.searchParams.get("visibility") === "hidden" ? [hidden] : visible });
    }
    if (
      path === "/api/research/experiment-runs" &&
      request.method() === "POST"
    ) {
      return json(
        route,
        {
          ...runs[0],
          id: "20000000-0000-4000-8000-000000000004",
          name: "合成新規実施",
          plannedParticipants: 0,
          registeredSessions: 0,
        },
        201,
      );
    }
    const participantPath = `/api/research/experiment-runs/${ids.runPreparing}/participants`;
    if (path === participantPath && request.method() === "GET") {
      if (options.holdList === "participants") {
        markRequested();
        await hold;
      }
      if (options.failParticipants)
        return json(route, { message: "synthetic unavailable" }, 503);
      return json(route, {
        run: {
          ...runs[0],
          plannedParticipants: 1,
          registeredSessions: 0,
          hidden: options.hiddenDetail ?? false,
          visibilityRevision: options.hiddenDetail ? 1 : 0,
        },
        startAvailable: true,
        flowMode: "enabled",
        participants: [],
      });
    }
    if (path === participantPath && request.method() === "POST") {
      if (options.holdRegistration) {
        markRegistrationRequested();
        await registrationHold;
      }
      return json(route, { issuedCode: null, codeDelivery: "NOT_APPLICABLE" }, 201);
    }
    return json(route, { error: "not_found" }, 404);
  });
  return {
    requestSeen,
    release: releaseHold,
    registrationRequestSeen,
    releaseRegistration: releaseRegistrationHold,
  };
}

const directory = process.env.RESEARCHER_UI_CAPTURE_DIR ??
  join(tmpdir(), `sbkb-researcher-ui-layout-${process.pid}`);
const phase = process.env.RESEARCHER_UI_BASELINE === "1" ? "before" : "after";
await mkdir(directory, { recursive: true });
const vite = await createServer({
  cacheDir: join(directory, `vite-cache-${phase}`),
  server: { host: "127.0.0.1", port: 0 },
});
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const metrics: Array<Record<string, unknown>> = [];

async function captureComparison(page: Page, name: string, viewport: { width: number; height: number }) {
  await page.evaluate(() => document.fonts.ready);
  const result = await page.evaluate(() => {
    const { typography, visible, bounds } = {
      typography(element: Element) {
        const style = getComputedStyle(element);
        return { text: element.textContent?.trim().slice(0, 42), tag: element.tagName,
          font: style.fontFamily, size: style.fontSize, weight: style.fontWeight, line: style.lineHeight,
          height: element.getBoundingClientRect().height };
      },
      visible(el: Element) { return el.getClientRects().length > 0; },
      bounds(selector: string) { return document.querySelector(selector)?.getBoundingClientRect(); },
    };
    const label = bounds(".materials-header > span");
    const toolbar = bounds(".auth-toolbar button");
    const actions = [...document.querySelectorAll(".runs-table tbody td:last-child :is(a,button)")].map(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter(r => r.width && r.height);
      const bounds = el.getBoundingClientRect();
      return { ...typography(el), lines: new Set(rects.map(r => r.top)).size, width: bounds.width,
        height: bounds.height, cellFits: bounds.right <= el.closest("td")!.getBoundingClientRect().right + 1 };
    });
    const heading = document.querySelector("main h1");
    const fields = [...document.querySelectorAll("input:not([type=hidden]),select,textarea")].filter(visible).map(typography);
    const buttons = [...document.querySelectorAll("button,.home-primary-button,.session-primary-button,.session-secondary-button")]
      .filter(el => visible(el) && !el.closest(".concept-canvas")).map(typography);
    const samples = [...document.querySelectorAll("main h2, dialog[open] h2, main p, th, td, [role=alert], dialog[open]")]
      .filter(visible).map(typography);
    const body = [...document.querySelectorAll(".home-researcher-page-heading p, .material-main > p:not(.material-muted), .goal-kit-registration p:not(.home-card-kicker), dialog[open] p")]
      .filter(visible).map(typography);
    return {
      pageOverflow: document.documentElement.scrollWidth > innerWidth,
      bodyOverflow: document.body.scrollWidth > innerWidth,
      actionOverflow: [...document.querySelectorAll(".run-list-scroll")].some(el => el.scrollWidth > el.clientWidth + 1),
      headerTop: bounds(".materials-header")?.top ?? null,
      completeBottom: bounds(".material-complete")?.bottom ?? null,
      primaryBottom: bounds(".run-submit")?.bottom ?? null,
      accountSwitchOverlapsLabel: Boolean(label && toolbar &&
        toolbar.left < label.right && toolbar.right > label.left && toolbar.top < label.bottom && toolbar.bottom > label.top),
      heading: heading && typography(heading), fields, buttons, samples, body, actions,
      fileButton: [...document.querySelectorAll("input[type=file]")].filter(visible).map(file => {
        const style = getComputedStyle(file, "::file-selector-button");
        return { font: style.fontFamily, size: style.fontSize, weight: style.fontWeight };
      }),
    };
  });
  let renderedTitleFonts: string[] | undefined;
  if (name === "researcher-home") {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const { root } = await cdp.send("DOM.getDocument");
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "main h1" });
      const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
      renderedTitleFonts = fonts.map(font => font.familyName);
    } finally {
      await cdp.detach();
    }
  }
  metrics.push({ phase, viewport, case: name, ...result, renderedTitleFonts });
  await page.screenshot({ path: join(directory, `${phase}-${name}-${viewport.width}x${viewport.height}.png`), fullPage: true });
  if (phase === "before") return;

  const at = `${name} at ${viewport.width}px`;
  assert.equal(result.pageOverflow || result.bodyOverflow || result.actionOverflow, false, `horizontal overflow: ${at}`);
  assert.equal(result.accountSwitchOverlapsLabel, false, `access switch overlaps page label: ${at}`);
  assert.equal(result.heading?.size, "24px", `page heading: ${at}`);
  for (const sample of [...result.fields, ...result.buttons]) {
    assert.match(sample.font, /^"Noto Sans JP"/, `font: ${at} ${sample.text}`);
    assert.equal(sample.size, "16px", `control text size: ${at} ${sample.text}`);
    if (sample.tag === "SELECT") {
      // Chromium keeps the native select's internal line height.
      assert.ok(sample.height >= 44, `native select height: ${at}`);
    } else {
      assert.equal(sample.line, "25px", `control line height: ${at} ${sample.text}`);
    }
  }
  for (const sample of result.fileButton) {
    assert.match(sample.font, /^"Noto Sans JP"/, `file-picker font: ${at}`);
    assert.equal(sample.size, "16px", `file-picker text size: ${at}`);
    assert.equal(sample.weight, "700", `file-picker weight: ${at}`);
  }
  for (const sample of result.buttons) {
    assert.equal(sample.weight, "700", `button weight: ${at} ${sample.text}`);
  }
  for (const sample of result.body) {
    assert.equal(sample.size, "16px", `body text size: ${at} ${sample.text}`);
    assert.equal(sample.line, "25px", `body line height: ${at} ${sample.text}`);
  }
  for (const sample of result.samples.filter(sample => sample.tag === "H2")) {
    assert.equal(sample.size, "17px", `section heading: ${at} ${sample.text}`);
    assert.equal(sample.line, "26px", `section heading line height: ${at} ${sample.text}`);
  }
  for (const item of result.actions) {
    assert.equal(item.lines, 1, `action wraps: ${at} ${item.text}`);
    assert.equal(item.cellFits, true, `action leaves its cell: ${at} ${item.text}`);
    assert.equal(item.height, 44, `action height: ${at} ${item.text}`);
  }
  if (result.actions.length) {
    assert.ok(Math.max(...result.actions.map(a => a.width)) - Math.min(...result.actions.map(a => a.width)) <= 1,
      `actions have consistent width: ${at}`);
  }
  if (name === "material-draft" && viewport.width > 760) {
    assert.equal(result.headerTop, 0, "R04 header starts at the top on desktop");
    assert.ok((result.completeBottom ?? Infinity) <= viewport.height, "R04 completion fits in the initial desktop viewport");
  }
  if (name === "run-create" && viewport.width > 760) {
    assert.ok((result.primaryBottom ?? Infinity) <= viewport.height, "R06 create action fits in the initial desktop viewport");
  }
}

async function verifyLoading(
  browserInstance: Awaited<ReturnType<typeof chromium.launch>>,
  path: string,
  list: "materials" | "runs" | "run-material-versions",
) {
  const context = await browserInstance.newContext({
    viewport: { width: 1366, height: 768 },
  });
  const page = await context.newPage();
  const fixture = await installSyntheticApi(page, { holdList: list });
  await page.goto(
    new URL(path.replace(/^\//, ""), vite.resolvedUrls!.local[0]!).toString(),
  );
  await fixture.requestSeen;
  await page
    .getByRole("status")
    .getByText(
      list === "materials"
        ? "教材を読み込んでいます…"
        : list === "runs"
          ? "実施一覧を読み込んでいます…"
          : "完成教材版を読み込んでいます…",
      { exact: true },
    )
    .waitFor();
  fixture.release();
  await page
    .getByRole("heading", {
      name:
        list === "materials"
          ? "教材一覧"
          : list === "runs"
            ? "通常実施"
            : "実施を作成",
      exact: true,
    })
    .waitFor();
  await context.close();
}

async function verifyParticipants(
  browserInstance: Awaited<ReturnType<typeof chromium.launch>>,
  viewport: { width: number; height: number },
) {
  const path = `/research/experiment-runs/${ids.runPreparing}`;
  const context = await browserInstance.newContext({ viewport });
  const page = await context.newPage();
  const fixture = await installSyntheticApi(page, {
    holdList: "participants",
  });
  const requests: string[] = [];
  page.on("request", (request) => {
    requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.goto(new URL(path.slice(1), vite.resolvedUrls!.local[0]!).toString());
  await fixture.requestSeen;
  await page
    .getByText("実施と参加者を読み込んでいます…", { exact: true })
    .waitFor();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    `participants: no horizontal overflow at ${viewport.width}px while loading`,
  );
  fixture.release();
  await page
    .getByText("参加者Sessionはまだありません。", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "状態を更新", exact: true }).waitFor();
  await page
    .getByRole("button", { name: "＋ 参加者Session・利用コードを追加", exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("link", { name: "実施一覧へ戻る" }).getAttribute("href"),
    "/research/experiment-runs",
  );
  await page.getByRole("link", { name: "実施一覧へ戻る" }).focus();
  assert.equal(
    await page
      .getByRole("link", { name: "実施一覧へ戻る" })
      .evaluate((element) => getComputedStyle(element).outlineStyle),
    "solid",
    "participants: back link has visible keyboard focus",
  );
  if (phase === "after") {
    assert.equal(await page.getByRole("link", { name: "実施一覧へ戻る" })
      .evaluate(el => getComputedStyle(el).outlineColor), "rgb(29, 78, 216)");
  }
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    `participants: no horizontal overflow at ${viewport.width}px when loaded`,
  );
  assert.ok(
    requests.includes(
      `GET /api/research/experiment-runs/${ids.runPreparing}/participants`,
    ),
    "participants: existing list API request path is unchanged",
  );
  await context.close();

  const errorContext = await browserInstance.newContext({ viewport });
  const errorPage = await errorContext.newPage();
  await installSyntheticApi(errorPage, { failParticipants: true });
  await errorPage.goto(
    new URL(path.slice(1), vite.resolvedUrls!.local[0]!).toString(),
  );
  await errorPage.getByRole("alert").waitFor();
  assert.equal(
    await errorPage.getByText("実施と参加者を読み込んでいます…", { exact: true }).count(),
    0,
    "participants: loading state is not shown with an error",
  );
  assert.equal(
    await errorPage.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
    `participants: no horizontal overflow at ${viewport.width}px in error state`,
  );
  await errorContext.close();

  const operationContext = await browserInstance.newContext({ viewport });
  const operationPage = await operationContext.newPage();
  const operationFixture = await installSyntheticApi(operationPage, {
    holdRegistration: true,
  });
  await operationPage.goto(
    new URL(path.slice(1), vite.resolvedUrls!.local[0]!).toString(),
  );
  await operationPage.getByText("参加者Sessionはまだありません。", { exact: true }).waitFor();
  const registerButton = operationPage.getByRole("button", {
    name: "＋ 参加者Session・利用コードを追加",
    exact: true,
  });
  await operationPage.getByLabel("参加者ラベル（仮名）").fill("合成確認用");
  assert.equal(await registerButton.isEnabled(), true);
  const registrationRequest = operationPage.waitForRequest(
    (request) =>
      new URL(request.url()).pathname ===
        `/api/research/experiment-runs/${ids.runPreparing}/participants` &&
      request.method() === "POST",
  );
  await registerButton.click();
  await registrationRequest;
  await operationFixture.registrationRequestSeen;
  assert.equal(await registerButton.isDisabled(), true);
  operationFixture.releaseRegistration();
  await operationPage.getByText("管理操作を保存しました。", { exact: true }).waitFor();
  await operationPage.getByLabel("参加者ラベル（仮名）").fill("合成再操作用");
  assert.equal(await registerButton.isEnabled(), true);
  await operationContext.close();
}
try {
  await vite.listen();
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL ?? "msedge",
  });
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const cases = [
      { name: "runs-actions", path: "/research/experiment-runs", title: "実施管理 / 実施一覧", options: {} },
      { name: "researcher-home", path: "/", title: "研究者トップ", options: {} },
      { name: "goal-editor", path: `/maps/${ids.draft}`, title: "人工データのゴールマップ編集", options: {} },
      { name: "material-test", path: `/research/materials/${ids.draft}/test`, title: "R05：教材テスト実行", options: {} },
      { name: "analysis", path: `/research/stage1/${ids.draft}/analysis`, title: "再構成行動の分析", options: {} },
      { name: "hidden-runs", path: "/research/experiment-runs?visibility=hidden", title: "非表示の実施", options: {} },
      { name: "hidden-run-detail", path: `/research/experiment-runs/${ids.runPreparing}`,
        title: "実施管理 / 実施詳細", options: { hiddenDetail: true } },
      {
        name: "materials-list",
        path: "/research/materials",
        title: "教材一覧",
        options: {},
      },
      {
        name: "material-draft",
        path: `/research/materials/${ids.draft}`,
        title: "教材管理 / 教材を編集",
        options: {},
      },
      {
        name: "goal-maps",
        path: "/research/goal-maps",
        title: "ゴールマップ",
        options: {},
      },
      {
        name: "research-export",
        path: `/research/experiment-runs/${ids.runPreparing}`,
        title: "研究用出力",
        options: {},
      },
      {
        name: "runs-list",
        path: "/research/experiment-runs",
        title: "実施管理 / 実施一覧",
        options: { onlyUsedRuns: true },
      },
      {
        name: "run-create",
        path: "/research/experiment-runs/new",
        title: "実施管理 / 実施を作成",
        options: {},
      },
    ];
    for (const item of cases) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      const requestPaths: string[] = [];
      page.on("request", (request) =>
        requestPaths.push(new URL(request.url()).pathname),
      );
      page.on("pageerror", (error) =>
        console.error(`Synthetic page error: ${error.message}`),
      );
      await installSyntheticApi(page, item.options);
      await page.goto(
        new URL(
          item.path.replace(/^\//, ""),
          vite.resolvedUrls!.local[0]!,
        ).toString(),
      );
      try {
        await page
          .getByRole("heading", { name: item.title, exact: true })
          .waitFor({ timeout: 7000 });
      } catch (error) {
        console.error(
          `Synthetic screen did not reach ${item.name}; path=${new URL(page.url()).pathname}; requests=${requestPaths.join(",")}; text=${(await page.locator("body").innerText()).slice(0, 800)}`,
        );
        throw error;
      }
      if (item.name === "goal-maps") {
        await page.getByRole("heading", { name: /人工データのゴールマップ/ }).waitFor();
        await page.getByRole("link", { name: /編集する/ }).waitFor();
      }
      if (item.name === "goal-maps") {
        await captureComparison(page, item.name, viewport);
        await page.getByRole("button", { name: "下書きを削除", exact: true }).click();
        await page.getByRole("dialog").waitFor();
        await captureComparison(page, "goal-delete-dialog", viewport);
        await page.getByRole("button", { name: "キャンセル" }).click();
      }
      if (item.name === "goal-editor") {
        await page.getByLabel("キット名", { exact: true }).waitFor();
      }
      if (item.name === "runs-actions") {
        await page.getByRole("button", { name: "非表示にする", exact: true }).waitFor();
      }
      if (item.name === "hidden-runs") {
        await page.getByRole("button", { name: "元の実施区分へ復元", exact: true }).waitFor();
        await page.getByRole("link", { name: "実施詳細", exact: true }).waitFor();
      }
      if (item.name === "hidden-run-detail") {
        await page.getByRole("button", { name: "元の実施区分へ復元", exact: true }).waitFor();
        assert.equal(await page.getByRole("button", { name: /参加者Session・利用コードを追加/ }).isDisabled(), true);
      }
      if (item.name === "research-export") {
        const actions = page.getByRole("group", { name: "研究用出力" });
        await actions.getByRole("button", { name: /CSV/ }).waitFor();
        await actions.getByRole("button", { name: /Excel/ }).waitFor();
        await actions.getByRole("button", { name: /JSON/ }).click();
        await page.getByRole("alert").filter({ hasText: "ファイルを取得できませんでした。" }).waitFor();
      }
      if (item.name === "materials-list") {
        await page
          .getByRole("heading", { name: "教材一覧", exact: true })
          .waitFor();
        await page
          .getByRole("button", { name: "教材の下書きを作成" })
          .waitFor();
      }
      if (item.name === "material-draft") {
        await page.getByRole("heading", { name: "完成チェック" }).waitFor();
        await captureComparison(page, item.name, viewport);
        await page
          .getByRole("button", { name: "Scratch-Build 課題説明 未設定・要確認" })
          .click();
        await page.waitForFunction(
          () => document.activeElement?.id === "material-sb",
        );
        assert.equal(
          await page
            .locator("#material-sb")
            .evaluate((el) => el === document.activeElement),
          true,
        );
        await context.close();
        continue;
      }
      if (item.name === "runs-list") {
        if (viewport.width === 390) {
          const row = page.locator(".runs-table tbody tr").first();
          await row.getByText("実施名", { exact: true }).waitFor();
          await row.getByText("操作", { exact: true }).waitFor();
          await row.getByRole("link", { name: "実施詳細" }).focus();
          assert.equal(await row.getByRole("link", { name: "実施詳細" }).evaluate((link) => link.matches(":focus-visible")), true);
        }
        await page.getByRole("heading", { name: "通常実施" }).waitFor();
        assert.equal(
          (await page
            .getByText("登録済み参加者Session数", { exact: false })
            .count()) > 0,
          true,
        );
        for (const [state, label] of [
          ["preparing", "準備中"],
          ["running", "実施中"],
          ["ended", "終了済み"],
        ] as const) {
          const badge = page.locator(`.runs-table .run-state-${state}`);
          await badge.waitFor();
          assert.equal(await badge.count(), 1);
          assert.equal(await badge.innerText(), label);
        }
      }
      if (item.name === "run-create") {
        await page.getByLabel("実施名 *").fill("合成入力の実施");
        await page.getByLabel("完成教材版 *").selectOption(ids.published);
        await page.getByLabel("予定人数 *").fill("1.5");
        await page.getByRole("alert").waitFor();
        assert.equal(
          await page
            .getByRole("button", { name: "準備中の実施を作成" })
            .isDisabled(),
          true,
        );
        await page.getByLabel("予定人数 *").fill("0");
        assert.equal(
          await page
            .getByRole("button", { name: "準備中の実施を作成" })
            .isEnabled(),
          true,
        );
        await page
          .getByRole("heading", { name: item.title, exact: true })
          .click();
      }
      if (item.name !== "goal-maps") await captureComparison(page, item.name, viewport);
      await context.close();
    }
  }
  // Empty and error states are asserted without adding additional screenshot fixtures.
  for (const path of ["/research/materials", "/research/experiment-runs"]) {
    for (const mode of ["empty", "error"] as const) {
      const context = await browser.newContext({
        viewport: { width: 1366, height: 768 },
      });
      const page = await context.newPage();
      await installSyntheticApi(page, {
        empty: mode === "empty",
        failMaterials: mode === "error" && path.endsWith("materials"),
        failRuns: mode === "error" && path.endsWith("experiment-runs"),
      });
      await page.goto(
        new URL(
          path.replace(/^\//, ""),
          vite.resolvedUrls!.local[0]!,
        ).toString(),
      );
      if (mode === "empty")
        await page
          .getByText(
            path.endsWith("materials")
              ? "教材はまだありません"
              : "この区分に表示できる実施はありません",
          )
          .waitFor();
      else await page.getByRole("alert").waitFor();
      await context.close();
    }
  }
  await verifyLoading(browser, "/research/materials", "materials");
  await verifyLoading(browser, "/research/experiment-runs", "runs");
  await verifyLoading(
    browser,
    "/research/experiment-runs/new",
    "run-material-versions",
  );
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ])
    await verifyParticipants(browser, viewport);
  await writeFile(
    join(directory, `${phase}-metrics.json`),
    JSON.stringify(metrics, null, 2),
  );
  console.log(
    `Researcher UI layout: PASS (${phase}; synthetic fixtures, 3 widths, typography, actions, dialogs, loading, empty, error and focus)`,
  );
  console.log(`Screenshots: ${directory}`);
} finally {
  await browser?.close();
  await vite.close();
}
