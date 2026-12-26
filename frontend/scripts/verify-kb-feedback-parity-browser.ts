import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { chromium, type Page, type BrowserContext } from "playwright";
import { createServer } from "vite";
import { expect } from "playwright/test";
const out = process.env.KB_FEEDBACK_OUTPUT;
assert.ok(
  out && isAbsolute(out),
  "Set KB_FEEDBACK_OUTPUT to a new absolute directory",
);
await mkdir(out);
const runtime = await mkdtemp(join(process.env.KB_FEEDBACK_PROFILE_ROOT ?? out, "kb30-"));
const host = await createServer({
  cacheDir: join(runtime, "vite-compare"),
  server: { host: "127.0.0.1", port: 0 },
});
await host.listen();
const url = host.resolvedUrls!.local[0];
const id = (n: number) =>
  "30000000-0000-4000-8000-" + String(n).padStart(12, "0");
const mid = id(1),
  sid = id(2),
  stage = id(3),
  kit = id(4);
const cs = ["植物", "光合成", "二酸化炭素"],
  ls = ["行う", "必要とする"];
const ci = cs.map((_, i) => "77777777-7777-4777-8777-77777777778" + (i + 1));
const li = ls.map((_, i) => "88888888-8888-4888-8888-88888888888" + (i + 2));
const observedEvents: string[] = [];
const rows: any[] = [],
  failures: any[] = [];
const cases = [
  ["empty", 0],
  ["concepts", 0],
  ["partial", 1],
  ["wrong", 0],
  ["source", 0],
  ["unrelated", 0],
  ["ambiguous", 0],
  ["target", 0],
  ["mixed", 1],
  ["correct", 2],
] as const;
let fixture: any;
let ambiguousFixture = false;
let checkRequests = 0;
let previewRequests = 0;
let eventCount = 0;
let deny = false;
let reversalTest = false;
let reversalWrites = 0;
let holdCheck: Promise<void> | null = null;
let releaseCheck: (() => void) | null = null;
const unexpectedWrites: string[] = [];
function make(state: string) {
  const concepts =
    state === "empty"
      ? []
      : cs.map((label, i) => ({
          id: id(10 + i),
          label,
          mapId: mid,
          positionX: 70 + i * 250,
          positionY: 75 + (i === 1 ? 120 : 0),
          kitConceptItemId: ci[i],
          mergedIntoConceptId: null,
        }));
  const pairs =
    state === "correct"
      ? [
          [0, 1],
          [1, 2],
        ]
      : state === "wrong"
        ? [
            [1, 0],
            [2, 1],
          ]
        : state === "partial"
          ? [[0, 1]]
          : state === "mixed"
            ? [
                [0, 1],
                [2, 1],
              ]
            : (state === "source" || state === "ambiguous") ? [[0, 2]] : state === "target" ? [[2, 1]] : state === "unrelated" ? [[2, 0]] : [];
  const links = pairs.map(([a, b], i) => ({
    id: id(20 + i),
    mapId: mid,
    label: ls[i],
    kitLinkItemId: li[i],
    sourceConceptId: id(10 + a),
    targetConceptId: id(10 + b),
    labelPositionX: 230 + i * 250,
    labelPositionY: 135,
  }));
  return {
    id: mid,
    type: "KB",
    status: "DRAFT",
    title: null,
    submittedAt: null,
    basedOnMapId: null,
    kitDefinitionId: kit,
    kitDefinitionName: "人工比較：光合成",
    sessionId: sid,
    sessionStageId: stage,
    sessionStageStatus: "IN_PROGRESS",
    sessionProtocolKey: "SBKB_INTEGRATION_V1",
    concepts,
    links,
    kitConcepts: cs.map((label, i) => ({
      kitConceptItemId: ci[i],
      label,
      imported: concepts.length > 0,
    })),
    kitLinks: ls.map((label, i) => ({
      kitLinkItemId: li[i],
      label,
      used: links.length > i,
    })),
  };
}
function signature() {
  return JSON.stringify([
    mid,
    kit,
    fixture.concepts.map((c: any) => [c.id, c.label]),
    fixture.links.map((l: any) => [
      l.id,
      l.label,
      l.sourceConceptId,
      l.targetConceptId,
    ]),
  ]);
}
function grade(concepts: any[], links: any[], practice: boolean, hints = false) {
  const index = new Map(concepts.map((c: any) => [c.kitConceptItemId, c.id]));
  const results = links.map((l: any) => {
    const k = li.indexOf(l.kitLinkItemId);
    return {
      linkId: l.id,
      matched:
        k >= 0 &&
        l.sourceConceptId === index.get(ci[k]) &&
        l.targetConceptId === index.get(ci[k + 1]),
    };
  });
  const n = results.filter((v) => v.matched).length;
  return {
    configurationComplete: true,
    matched: concepts.length === 3 && n === 2,
    message: "人工判定",
    mapSignature: signature(),
    concepts: { matched: concepts.length, total: 3 },
    relations: { matched: n, total: 2 },
    linkResults: results,
    ...(hints && !ambiguousFixture ? { linkHints: links.flatMap((l, i) => {
      if (results[i].matched) return [];
      const k = li.indexOf(l.kitLinkItemId);
      const source = index.get(ci[k]), target = index.get(ci[k + 1]);
      const kind = l.sourceConceptId === target && l.targetConceptId === source ? "reversed"
        : l.sourceConceptId === source ? "source" : l.targetConceptId === target ? "target" : null;
      return kind ? [{ linkId: l.id, kind }] : [];
    }) } : {}),
    missingPairs: ls
      .map((_, i) => ({ from: cs[i], to: cs[i + 1] }))
      .filter(
        (_, i) =>
          !links.some(
            (l: any) =>
              l.kitLinkItemId === li[i] &&
              results.find((v) => v.linkId === l.id)?.matched,
          ),
      ),
    logSaved: practice ? null : true,
  };
}
async function routes(page: Page) {
  await page.addInitScript("globalThis.__name = (fn) => fn;");
  await page.addInitScript(() =>
    sessionStorage.setItem("stage1-access-token", "TEST_ONLY_ITEM30_BROWSER"),
  );
  await page.route("**/api/**", async (route) => {
    const u = new URL(route.request().url()),
      p = u.pathname;
    const reply = (json: any, status = 200) => route.fulfill({ json, status });
    if (reversalTest && p === `/api/links/${id(21)}/reconnect` && route.request().method() === "PATCH") {
      const link = fixture.links.find((item: { id: string }) => item.id === id(21));
      const body = route.request().postDataJSON();
      assert.deepEqual(body.expectedConnection, {
        sourceConceptId: link.sourceConceptId, targetConceptId: link.targetConceptId,
      });
      assert.equal(body.sourceConceptId, link.targetConceptId);
      assert.equal(body.targetConceptId, link.sourceConceptId);
      Object.assign(link, {
        sourceConceptId: body.sourceConceptId, targetConceptId: body.targetConceptId,
        updatedAt: new Date().toISOString(),
      });
      reversalWrites++;
      return reply(link);
    }
    if (/\/api\/sessions\/[^/]+\/events$/.test(p) && route.request().method() === "POST") {
      const event = route.request().postDataJSON() as { eventType?: string };
      if (event.eventType) observedEvents.push(event.eventType);
    }
    if (
      !["GET", "HEAD"].includes(route.request().method()) &&
      (/^\/api\/(concepts|links)\//.test(p) ||
        /^\/api\/maps\/[^/]+\/(concepts|links|kit-concepts|kit-links|submit|undo-redo)(\/|$)/.test(
          p,
        ))
    )
      unexpectedWrites.push(route.request().method() + " " + p);
    if (p === "/api/tutorial/kit-practice/check") {
      checkRequests++;
      if (holdCheck) await holdCheck;
      if (deny) return reply({}, 503);
      const b = route.request().postDataJSON();
      return reply(grade(b.concepts, b.links, true, route.request().headers()["x-sbkb-kit-hints"] === "1"));
    }
    if (p === "/api/me")
      return reply({
        role: "learner",
        sessionId: sid,
        kitId: kit,
        protocolKey: "SBKB_INTEGRATION_V1",
        flowAvailable: true,
        flowMode: "enabled",
        runState: "RUNNING",
      });
    if (p === "/api/experiment-client/claim")
      return reply({
        clientId: id(6),
        ownership: "OWNED",
        deviceGeneration: 1,
      });
    if (p === "/api/experiment-material")
      return reply({
        sbInstructions: "人工教材の説明",
        kbInstructions: "キットを使って植物のはたらきを説明してください。",
        integrationInstructions: "人工教材の説明",
      });
    if (p === "/api/experiment-status") return reply({ state: "RUNNING" });
    if (p === "/api/maps/" + mid) return reply(fixture);
    if (p.endsWith("/kit-feedback")) {
      if (u.searchParams.has("preview")) previewRequests++;
      else checkRequests++;
      if (holdCheck) await holdCheck;
      if (deny) return reply({}, 503);
      return reply(
        grade(
          fixture.concepts,
          fixture.links.filter(
            (l: any) => l.id !== u.searchParams.get("excludedLinkId"),
          ),
          false,
          route.request().headers()["x-sbkb-kit-hints"] === "1",
        ),
      );
    }
    if (p.endsWith("/kit-graph-signature"))
      return reply({ mapSignature: signature() });
    if (p.endsWith("/flow")) {
      const current = {
        id: stage,
        sessionId: sid,
        stageType: "KB_MAP",
        status: "IN_PROGRESS",
        startedAt: new Date().toISOString(),
        orderIndex: 4,
        mapId: mid,
      };
      return reply({
        session: {
          id: sid,
          status: "IN_PROGRESS",
          protocolKey: "SBKB_INTEGRATION_V1",
          groupActivitySeconds: 1800,
          integrationDeadlineMode: "manual_only",
        },
        stages: [current],
        currentStage: current,
        currentMapSubmitted: false,
        serverNow: new Date().toISOString(),
      });
    }
    if (p.endsWith("/access"))
      return reply({
        allowed: true,
        serverNow: new Date().toISOString(),
        expiresAt: null,
      });
    if (p.endsWith("/undo-redo"))
      return reply({
        status: "AVAILABLE",
        canUndo: false,
        canRedo: false,
        sequenceNumber: 0,
      });
    if (p.endsWith("/delivery-status"))
      return reply({
        clientReported: [],
        serverVerified: [],
        missingIsUnknown: true,
      });
    if (p.endsWith("/events") || p.endsWith("/kit-feedback/display")) {
      eventCount++;
      return reply(
        { logSaved: true, eventId: id(99), sequenceNumber: "1" },
        201,
      );
    }
    return reply({ error: "synthetic_not_found" }, 404);
  });
}
async function measure(page: Page) {
  return page.evaluate(() => {
    const el = (s: string) => document.querySelector<HTMLElement>(s);
    const box = (x: Element | null) => {
      if (!x) return null;
      const r = x.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, docY: r.y + scrollY };
    };
    const canvas =
      el(
        ".tutorial-practice-panel:not([hidden]) .is-kb-canvas .concept-canvas-viewport",
      ) || el(".is-kb-canvas .concept-canvas-viewport");
    const panel =
      el(".tutorial-practice-panel:not([hidden]) .tutorial-kit-feedback") ||
      el(".kit-feedback-inline") ||
      el(".learner-kb-feedback");
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        ".kit-feedback-check-button",
      ),
    ).find((e) => e.getBoundingClientRect().width > 0);
    const r = canvas!.getBoundingClientRect();
    const click = (e: Element) => {
      let b = e.getBoundingClientRect();
      const x = b.x + b.width / 2,
        y = b.y + b.height / 2;
      return (
        x >= 0 &&
        x < innerWidth &&
        y >= 0 &&
        y < innerHeight &&
        e.contains(document.elementFromPoint(x, y))
      );
    };
    const text = [...(panel?.querySelectorAll("p,button,span") ?? [])].filter(
      (e) => e.getBoundingClientRect().width > 0,
    );
    const cut = text
      .filter(
        (e) =>
          (e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1) ||
          (e.clientHeight > 0 && e.scrollHeight > e.clientHeight + 1),
      )
      .map((e) => e.textContent);
    const links = Array.from(
      document.querySelectorAll(
        ".link-connector-label[aria-description^='判定']",
      ),
    ).map((e) => ({
      description: e.getAttribute("aria-description"),
      color: getComputedStyle(e).color,
      background: getComputedStyle(e).backgroundColor,
    }));
    const heading = panel?.querySelector(".kit-feedback-result-heading");
    return {
      inner: [innerWidth, innerHeight],
      dpr: devicePixelRatio,
      canvas: box(canvas),
      area: r.width * r.height,
      visibleArea:
        Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) *
        Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)),
      panel: box(panel),
      panelText: panel?.innerText || "",
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      cut,
      scroll: [scrollX, scrollY, canvas!.scrollLeft, canvas!.scrollTop],
      zoom:
        el(".tutorial-practice-panel:not([hidden]) [aria-label='現在の倍率']")
          ?.innerText ||
        el(".is-kb-canvas [aria-label='現在の倍率']")?.innerText,
      button: box(button || null),
      buttonColor: button ? getComputedStyle(button).backgroundColor : null,
      headingColor: heading ? getComputedStyle(heading).backgroundColor : null,
      links,
      visibleClickable: button ? click(button) : false,
      clearClickable: panel?.querySelector("button")
        ? click(panel.querySelector("button")!)
        : null,
    };
  });
}
async function stable(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}
async function run(
  page: Page,
  mode: string,
  state: string,
  expected: number,
  width: number,
  height: number,
  bzoom: number,
  mzoom: number,
  zoomFn: (n: number) => Promise<void>,
  capture: boolean,
  channel = "chromium",
) {
  fixture = make(state);
  ambiguousFixture = state === "ambiguous";
  deny = false;
  const writesBefore = unexpectedWrites.length;
  const eventsBefore = observedEvents.filter(e => e === "FEEDBACK_DISPLAY").length;
  await zoomFn(1);
  await page.setViewportSize({ width, height });
  const path =
    mode === "practice"
      ? "/scripts/fixtures/kb-feedback-practice.html?state=" + state
      : "/maps/" + mid;
  await page.goto(new URL(path, url).href);
  const root =
    mode === "practice"
      ? page.locator(".tutorial-practice-panel:not([hidden])")
      : page.locator(".map-editor-page.is-kb");
  const check = root.getByRole("button", { name: "一時提出", exact: true });
  const panel = root.getByRole("region", {
    name:
      mode === "practice" ? "キットのフィードバック" : "Kit-Buildの判定結果",
  });
  await expect(check).toBeEnabled({ timeout: 12000 });
  await zoomFn(bzoom);
  const zoom = root.getByLabel("現在の倍率");
  let current = parseInt(await zoom.innerText(), 10);
  while (current !== mzoom) {
    await root
      .getByRole("button", {
        name: current < mzoom ? "マップを拡大" : "マップを縮小",
        exact: true,
      })
      .click();
    const next = parseInt(await zoom.innerText(), 10);
    assert.notEqual(current, next);
    current = next;
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await stable(page);
  const initial = await measure(page);
  if (mode !== "practice")
    await expect.poll(() => page.locator(".experiment-learner").count(),
      { message: "current learner wrapper" }).toBeGreaterThan(0);
  const prefix = [
    mode,
    state,
    width,
    bzoom * 100,
    mzoom,
    ...(channel === "chromium" ? [] : [channel]),
  ].join("-");
  if (capture)
    await page.screenshot({
      path: join(out, prefix + "-initial.png"),
      fullPage: true,
    });
  const countBefore = checkRequests;
  holdCheck = new Promise<void>((resolve) => {
    releaseCheck = resolve;
  });
  try {
    await check.dblclick();
    await expect(check).toBeDisabled();
    assert.equal(await check.innerText(), "一時提出");
    await expect(
      root
        .getByRole("status")
        .filter({ hasText: /確認中/ })
        .first(),
    ).toBeVisible();
    await expect.poll(() => checkRequests - countBefore).toBe(1);
  } finally {
    releaseCheck!();
    holdCheck = null;
    releaseCheck = null;
  }
  await expect(panel.locator(".kit-feedback-counts")).toHaveText(
    "関係 " + expected + "/2",
  );
  assert.equal(checkRequests - countBefore, 1);
  if (mode === "improved") {
    await expect.poll(() => observedEvents.filter(e => e === "FEEDBACK_DISPLAY").length)
      .toBeGreaterThan(eventsBefore);
  } else {
    assert.equal(observedEvents.filter(e => e === "FEEDBACK_DISPLAY").length, eventsBefore);
  }
  assert.doesNotMatch(
    await panel.innerText(),
    /不足する関係|植物\s*→\s*光合成|光合成\s*→\s*二酸化炭素/,
  );
  if (state === "unrelated" || state === "ambiguous" || state === "correct") {
    await expect(root.locator(".kb-link-hint")).toHaveCount(0);
    await expect(root.locator("[data-kb-hint=match]")).toHaveCount(0);
  }
  if (state === "source" || state === "target" || state === "wrong") {
    const label = state === "source" ? "始点が合っています" : state === "target" ? "終点が合っています" : "向きが逆です";
    await expect(root.locator(".kb-link-hint").first()).toHaveText(label);
    await expect(root.locator(".link-connector-label[aria-description*='" + label + "']").first()).toBeVisible();
    await expect(root.locator(".link-connector-handle[data-kb-hint=match]"))
      .toHaveCount(state === "wrong" ? 0 : 1);
    if (state !== "wrong") await expect(root.locator(".link-connector-handle.is-" + state))
      .toHaveAttribute("data-kb-hint", "match");
  }
  await stable(page);
  const judged = await measure(page);
  await expect(page.locator(".learner-board:visible")).toHaveCount(1);
  assert.equal(judged.buttonColor, "rgb(34, 95, 76)");
  assert.equal(
    judged.headingColor,
    expected === 2 ? "rgb(0, 107, 53)" : "rgb(187, 22, 46)",
  );
  await expect(panel.locator(".kit-feedback-result-heading")).toHaveText(
    expected === 2 ? "一致" : "不一致",
  );
  await expect(panel.locator(".kit-feedback-symbol")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  assert.equal(judged.overflow, 0);
  assert.deepEqual(judged.cut, []);
  assert.equal(judged.canvas!.x, initial.canvas!.x);
  assert.equal(judged.canvas!.y, initial.canvas!.y);
  assert.equal(judged.canvas!.w, initial.canvas!.w);
  assert.equal(judged.canvas!.h, initial.canvas!.h);
  assert.equal(judged.zoom, initial.zoom);
  assert.deepEqual(judged.scroll.slice(2), initial.scroll.slice(2));
  if (mode === "improved") {
    await expect(panel).toHaveClass(/learner-kb-feedback/);
    await expect(panel.locator("[role=status]")).toHaveAttribute(
      "aria-atomic",
      "true",
    );
    const correctOrder = await panel.evaluate((el) =>
      Boolean(el.closest(".map-editor-canvas-column") && el.nextElementSibling),
    );
    assert.ok(correctOrder);
    await expect(
      panel.getByRole("button", { name: "フィードバックを消す" }),
    ).toHaveClass("session-secondary-button");
    assert.doesNotMatch(await panel.innerText(), /一度逆に接続/);
  }
  assert.equal(await panel.locator(".kit-feedback-counts").count(), 1);
  if (capture)
    await page.screenshot({
      path: join(out, prefix + "-judged.png"),
      fullPage: true,
    });
  // Exercise the integration seam while a real result is displayed.
  if (mode === "improved" && state === "mixed" &&
      ((width === 320 && bzoom === 2) || (width === 390 && bzoom === 1.5) ||
        (width === 1366 && bzoom === 1 && mzoom === 100))) {
    const port = root.locator(".has-toolbar-zoom > .concept-canvas-viewport").first();
    await port.focus();
    const scroll = await port.evaluate(el => [el.scrollLeft, el.scrollTop]);
    await page.keyboard.press("Control+Alt+k");
    const command = page.getByRole("textbox", { name: "操作コード", exact: true });
    await expect(command).toBeFocused();
    await expect(command).toBeInViewport({ ratio: 1 });
    assert.ok(await command.evaluate(el => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
    }), "The command input must be above the KB result");
    await command.press("Escape");
    await expect(command).toHaveCount(0);
    await expect(port).toBeFocused();
    await expect(panel).toBeVisible();
    assert.deepEqual(await port.evaluate(el => [el.scrollLeft, el.scrollTop]), scroll);
    const blocked = await panel.evaluate(el => {
      const board = el.closest(".learner-board")!;
      const controls = board.querySelectorAll(".map-editor-unconnected-link-warning button,.map-editor-link-creation-status button,.map-editor-page > [role=alert] button");
      return [...controls].filter(control => {
        const r = control.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(control => control.textContent);
    });
    assert.deepEqual(blocked, [], "Feedback must leave notice actions reachable");
    console.log("AD_FEEDBACK_COMMAND_PASS", width, bzoom);
  }
  const clear = panel.getByRole("button", { name: "フィードバックを消す" });
  await clear.scrollIntoViewIfNeeded();
  assert.ok(
    await clear.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(
        document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2),
      );
    }),
    "clear control is reachable by scrolling",
  );
  await clear.press("Enter");
  await expect(panel).toBeHidden();
  await expect(check).toBeFocused();
  await stable(page);
  await expect(root.locator(".kb-link-hint")).toHaveCount(0);
  const cleared = await measure(page);
  assert.deepEqual(cleared.scroll.slice(2), initial.scroll.slice(2));
  assert.equal(cleared.zoom, initial.zoom);
  assert.equal(cleared.overflow, 0);
  assert.equal(cleared.canvas!.x, initial.canvas!.x);
  assert.equal(cleared.canvas!.y, initial.canvas!.y);
  assert.equal(cleared.canvas!.w, initial.canvas!.w);
  assert.equal(cleared.canvas!.h, initial.canvas!.h);
  await expect(
    root.locator(".link-connector-label[aria-description^='判定']"),
  ).toHaveCount(0);
  if (capture)
    await page.screenshot({
      path: join(out, prefix + "-cleared.png"),
      fullPage: true,
    });
  const repeatBefore = checkRequests;
  await check.press("Enter");
  await expect(panel.locator(".kit-feedback-counts")).toHaveText(
    "関係 " + expected + "/2",
  );
  assert.equal(checkRequests - repeatBefore, 1);
  if (capture)
    await page.screenshot({
      path: join(out, prefix + "-rejudge.png"),
      fullPage: true,
    });
  rows.push({
    mode,
    state,
    width,
    height,
    bzoom,
    mzoom,
    prefix,
    channel,
    initial,
    judged,
    cleared,
    focusRestored: true,
    repeat: true,
  });
  if (state === "mixed" && width === 1366 && bzoom === 1 && mzoom === 100) {
    const relation = root
      .locator(".link-connector-label")
      .filter({ hasText: "必要とする" })
      .first();
    await relation.dblclick();
    const draft = root.locator(".link-connector.is-reconnecting");
    await expect(draft).toBeVisible();
    await expect(root.locator(".kb-link-hint")).toHaveCount(0);
    await check.click();
    await expect(panel.locator(".kit-feedback-counts")).toHaveText("関係 1/2");
    await expect(panel.getByText(/接続編集中の/)).toBeVisible();
    if (capture)
      await page.screenshot({
        path: join(out, prefix + "-reconnect.png"),
        fullPage: true,
      });
    await panel.getByRole("button", { name: "フィードバックを消す" }).click();
    await expect(draft).toBeVisible();
    await draft.getByRole("button", { name: /接続編集を取消/ }).click();
    await expect(draft).toHaveCount(0);
    await check.click();
    await expect(panel.locator(".kit-feedback-counts")).toHaveText("関係 1/2");
    await panel.getByRole("button", { name: "フィードバックを消す" }).click();
    deny = true;
    await check.click();
    await expect(
      root
        .getByRole("alert")
        .filter({ hasText: /判定|一致状況/ })
        .first(),
    ).toBeVisible();
    deny = false;
    // The current-result contract invalidates feedback on a failed check.
    // Neither practice nor main may display the previous result as current.
    await expect(panel).toBeHidden();
    await expect(
      root.locator(".link-connector-label[aria-description^='判定']"),
    ).toHaveCount(0);
    if (mode === "practice") {
      await expect(root.getByRole("button", { name: "最終提出", exact: true })).toBeDisabled();
    }
    await check.click();
    await expect(panel.locator(".kit-feedback-counts")).toHaveText("関係 1/2");
    console.log("RECONNECT_CLEAR_CANCEL_RECHECK_ERROR_PASS", mode);
  }
  if (state === "correct" && width === 1366 && bzoom === 1 && mzoom === 100) {
    const finalSubmit = root.getByRole("button", { name: "最終提出", exact: true });
    const link = root.locator(".link-connector-label").filter({ hasText: "必要とする" });
    const drawer = root.getByRole("complementary", { name: "マップ編集", exact: true });
    const reverse = drawer.getByRole("button", { name: "向きを反転", exact: true });
    const writes = reversalWrites;
    const checks = checkRequests;
    await expect(finalSubmit).toBeEnabled();
    reversalTest = mode === "improved";
    try {
      await link.click();
      await reverse.click();
      await expect(drawer.getByText("二酸化炭素 → 光合成", { exact: true })).toBeVisible();
      await expect(panel).toBeHidden();
      await expect(root.locator(".kb-link-hint")).toHaveCount(0);
      await drawer.getByRole("button", { name: "編集欄を閉じる", exact: true }).click();
      await check.click();
      await expect(panel.locator(".kit-feedback-counts")).toHaveText("関係 1/2");
      await expect(finalSubmit).toBeDisabled();
      await expect(root.locator(".kb-link-hint")).toHaveText("向きが逆です");
      await expect(root.locator(".link-connector-handle[data-kb-hint=match]")).toHaveCount(0);
      await link.click();
      await reverse.click();
      await expect(drawer.getByText("光合成 → 二酸化炭素", { exact: true })).toBeVisible();
      await drawer.getByRole("button", { name: "編集欄を閉じる", exact: true }).click();
      await expect(panel).toBeHidden();
      await expect(finalSubmit).toBeDisabled();
      assert.equal(checkRequests, checks + 1, "reversals must not silently run grading");
      assert.equal(reversalWrites - writes, mode === "improved" ? 2 : 0);
      await check.click();
      await expect(panel.locator(".kit-feedback-counts")).toHaveText("関係 2/2");
      await expect(finalSubmit).toBeEnabled();
      deny = true;
      try {
        await check.click();
        await expect(panel).toBeHidden();
        await expect(finalSubmit).toBeDisabled();
      } finally {
        deny = false;
      }
      await check.click();
      await expect(panel.locator(".kit-feedback-counts")).toHaveText("関係 2/2");
      await expect(finalSubmit).toBeEnabled();
      console.log("KB_REVERSE_REVERSE_AGAIN_RECHECK_PASS", mode);
    } finally {
      reversalTest = false;
    }
  }
  assert.deepEqual(unexpectedWrites.slice(writesBefore), []);
  console.log("PASS", prefix);
}
try {
  const ctx = await chromium.launchPersistentContext(join(runtime, "profile"), {
    headless: true,
    channel: "chromium",
    locale: "ja-JP",
    args: ["--disable-background-networking"],
  });
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    await routes(page);
    await page.goto(url);
    const settings = await ctx.newPage();
    await settings.goto("chrome://settings/appearance");
    async function browserZoom(factor: number) {
      await settings.evaluate((value) => {
        (globalThis as unknown as {
          chrome: { settingsPrivate: { setDefaultZoom(zoom: number): void } };
        }).chrome.settingsPrivate.setDefaultZoom(value);
      }, factor);
      await page.bringToFront();
      await page.waitForFunction(
        (n) => Math.abs(devicePixelRatio - n) < 0.02,
        factor,
      );
    }
    const specs = [
      [320, 900, 1, 100],
      [320, 900, 1.5, 100],
      [320, 900, 2, 100],
      [390, 844, 1.5, 100],
      [390, 844, 2, 100],
      [390, 844, 1, 100],
      [768, 900, 1, 100],
      [1280, 800, 1, 100],
      [1366, 768, 1, 100],
      [1440, 900, 1, 100],
      [1920, 1080, 1, 100],
      [1366, 768, 1.25, 100],
      [1366, 768, 1.5, 100],
      [1366, 768, 2, 100],
      [1366, 768, 1, 50],
      [1366, 768, 1, 80],
      [1366, 768, 1, 120],
      [1366, 768, 1, 150],
    ];
    for (const mode of ["practice", "improved"]) {
      for (const [state, n] of cases)
        try {
          await run(page, mode, state, n, 1366, 768, 1, 100, browserZoom, true);
        } catch (e) {
          failures.push({
            mode,
            state,
            condition: "default",
            error: String(e),
          });
          console.log("FAIL", mode, state, String(e).slice(0, 300));
        }
      for (const [w, h, b, m] of specs.filter(
        (x) => !(x[0] === 1366 && x[2] === 1 && x[3] === 100) &&
          (process.env.KB_FEEDBACK_FOCUS !== "1" || [390, 768].includes(x[0]) || x[2] === 2 || x[3] === 50 || x[3] === 150),
      ))
        try {
          await run(page, mode, "mixed", 1, w, h, b, m, browserZoom, true);
        } catch (e) {
          failures.push({
            mode,
            state: "mixed",
            condition: [w, h, b, m],
            error: String(e),
          });
          console.log("FAIL", mode, w, b, m, String(e).slice(0, 300));
        }
      await writeFile(
        join(out, "metrics.json"),
        JSON.stringify(
          { rows, failures, checkRequests, previewRequests, eventCount },
          null,
          2,
        ),
      );
    }
  } finally {
    await ctx.close();
  }
  const browser = await chromium.launch({
    channel: "chromium",
    headless: true,
  });
  try {
    for (const mode of ["practice", "improved"]) {
      const c = await browser.newContext({
        viewport: { width: 1366, height: 768 },
        recordVideo: {
          dir: join(out, "video-" + mode),
          size: { width: 1366, height: 768 },
        },
      });
      const p = await c.newPage();
      await routes(p);
      try {
        await run(
          p,
          mode,
          "mixed",
          1,
          1366,
          768,
          1,
          100,
          async () => {},
          false,
        );
      } catch (e) {
        failures.push({
          mode,
          state: "mixed",
          condition: "video",
          error: String(e),
        });
        console.log("VIDEO_FAIL", mode, String(e));
      } finally {
        await c.close();
        const v = p.video();
        if (v) console.log("VIDEO", mode, await v.path());
      }
    }
  } finally {
    await browser.close();
  }
  if (process.env.KB_FEEDBACK_DESKTOP_CHANNELS === "1") {
    for (const channel of ["chrome", "msedge"] as const) {
      const desktop = await chromium.launch({ channel, headless: true });
      try {
        const page = await desktop.newPage();
        await routes(page);
        for (const mode of ["practice", "improved"]) {
          await run(
            page,
            mode,
            "mixed",
            1,
            390,
            844,
            1,
            100,
            async () => {},
            true,
            channel,
          );
          console.log("DESKTOP_PASS", channel, mode);
        }
      } finally {
        await desktop.close();
      }
    }
  }
} finally {
  await host.close();
}
await writeFile(
  join(out, "metrics.json"),
  JSON.stringify(
    { rows, failures, checkRequests, previewRequests, eventCount },
    null,
    2,
  ),
);
assert.equal(failures.length, 0);
