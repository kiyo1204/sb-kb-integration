import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";
import { expect } from "playwright/test";
import { referenceLabel, verifyPaletteZoom } from "./verify-kb-palette-zoom.mts";
const out = process.env.KB_FEEDBACK_OUTPUT;
assert.ok(
  out && isAbsolute(out),
  "Set KB_FEEDBACK_OUTPUT to a new absolute directory",
);
await mkdir(out);
const runtime = await mkdtemp(
  join(process.env.KB_FEEDBACK_PROFILE_ROOT ?? out, "kb30-"),
);
const host = await createServer({
  root: process.env.ITEM65_FRONTEND,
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
const rows: any[] = [],
  failures: any[] = [];
let fixture: any;
let ambiguousFixture = false;
let routeKind = "normal";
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
            : state === "source" || state === "ambiguous"
              ? [[0, 2]]
              : state === "target"
                ? [[2, 1]]
                : state === "unrelated"
                  ? [[2, 0]]
                  : [];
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
function grade(
  concepts: any[],
  links: any[],
  practice: boolean,
  hints = false,
) {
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
    ...(hints && !ambiguousFixture
      ? {
          linkHints: links.flatMap((l, i) => {
            if (results[i].matched) return [];
            const k = li.indexOf(l.kitLinkItemId);
            const source = index.get(ci[k]),
              target = index.get(ci[k + 1]);
            const kind =
              l.sourceConceptId === target && l.targetConceptId === source
                ? "reversed"
                : l.sourceConceptId === source
                  ? "source"
                  : l.targetConceptId === target
                    ? "target"
                    : null;
            return kind ? [{ linkId: l.id, kind }] : [];
          }),
        }
      : {}),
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
    if (
      !["GET", "HEAD"].includes(route.request().method()) &&
      (/^\/api\/(concepts|links)\//.test(p) ||
        /^\/api\/maps\/[^/]+\/(concepts|links|kit-concepts|kit-links|submit|undo-redo)(\/|$)/.test(
          p,
        ))
    )
      unexpectedWrites.push(route.request().method() + " " + p);
    if (p === "/api/tutorial/kit-practice/check") {
      const b = route.request().postDataJSON();
      return reply(
        grade(
          b.concepts,
          b.links,
          true,
          route.request().headers()["x-sbkb-kit-hints"] === "1",
        ),
      );
    }
    if (p === "/api/me")
      return reply({
        role: "learner",
        runKind: routeKind,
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

    const board = canvas!.closest(".learner-board")!;
    const signals = [
      ...board.querySelectorAll<HTMLElement>(
        [
          ".experiment-state-guidance",
          ".map-editor-page > [role=alert]",
          ".map-editor-page > [role=status]",
          ".map-editor-link-creation-status",
          ".canvas-connection-area:has(p)",
          ".map-editor-unconnected-link-warning",
          ".map-editor-deadline-notices",
          ".kit-feedback-actions > [role=alert]",
        ].join(","),
      ),
    ].filter((e) => e.textContent?.trim());
    const intersection = (a: DOMRect, b: DOMRect) => {
      const x = Math.max(a.left, b.left),
        y = Math.max(a.top, b.top);
      return new DOMRect(
        x,
        y,
        Math.max(0, Math.min(a.right, b.right) - x),
        Math.max(0, Math.min(a.bottom, b.bottom) - y),
      );
    };
    const screen = new DOMRect(0, 0, innerWidth, innerHeight);
    const clipped = (e: HTMLElement) => {
      let rect = intersection(e.getBoundingClientRect(), screen);
      for (
        let p: HTMLElement | null = e;
        p && p !== board;
        p = p.parentElement
      ) {
        const css = getComputedStyle(p);
        if (
          css.display === "none" ||
          css.visibility === "hidden" ||
          css.clipPath !== "none"
        )
          return new DOMRect();
        if (
          p !== e &&
          ["auto", "scroll", "hidden", "clip"].includes(css.overflowY)
        )
          rect = intersection(rect, p.getBoundingClientRect());
        if (css.position === "fixed") break;
      }
      return rect;
    };
    const overlap = panel
      ? signals
          .map((e) => {
            const shared = intersection(clipped(panel), clipped(e));
            return {
              notice: e.className || e.getAttribute("role"),
              area: shared.width * shared.height,
            };
          })
          .filter((e) => e.area > 0.5)
      : [];
    let mapHits = 0;
    const samples = 48 * 32;
    for (let iy = 0; iy < 32; iy++)
      for (let ix = 0; ix < 48; ix++) {
        const node = document.elementFromPoint(
          (innerWidth * (ix + 0.5)) / 48,
          (innerHeight * (iy + 0.5)) / 32,
        );
        if (node && canvas!.contains(node)) mapHits++;
      }
    const interactive = [
      ...board.querySelectorAll<HTMLElement>(
        ".link-connector-handle,.temporary-connector-cancel,.map-editor-link-creation-status button,.map-editor-save-status,.tutorial-save-status",
      ),
    ]
      .filter((e) => {
        const b = clipped(e);
        return b.width > 1 && b.height > 1;
      })
      .map((e) => ({
        label: e.getAttribute("aria-label") ?? e.textContent,
        hit: click(e),
      }));
    return {
      overlap,
      mapHits,
      samples,
      interactive,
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
const context = await chromium.launchPersistentContext(
  join(runtime, "profile"),
  {
    channel: "chromium", headless: true, locale: "ja-JP",
    ...(process.env.KB_PALETTE_ZOOM === "1" ? { hasTouch: true } : {}),
    ...(process.env.KB_PALETTE_RECORD === "1" ? {
      recordVideo: { dir: join(out, "videos"), size: { width: 1080, height: 720 } },
    } : {}),
  },
);
try {
  const settings = context.pages()[0];
  await settings.goto("chrome://settings/appearance");
  if (process.env.KB_PALETTE_ZOOM === "1") {
    await verifyPaletteZoom({
      out, context, settings, stable, measure, unexpectedWrites,
      async open(page, variant, rehearsal) {
        routeKind = rehearsal ? "rehearsal" : "normal";
        fixture = make("mixed");
        if (variant !== "original") {
          fixture.kitConcepts.push(...Array.from({ length: 12 }, (_, index) => ({
            kitConceptItemId: id(600 + index), label: "追加の人工概念 " + (index + 1), imported: false,
          })));
          fixture.kitLinks.push(...Array.from({ length: 14 }, (_, index) => ({
            kitLinkItemId: id(700 + index), label: "追加の関係語 " + (index + 1), used: false,
          })), { kitLinkItemId: id(799), label: variant === "reference" ? referenceLabel : "水分を取り込んで根から葉へ少しずつ運ぶ", used: false });
        }
        await routes(page);
        await page.goto(new URL("/maps/" + mid, url).href, { waitUntil: "domcontentloaded" });
      },
    });
  } else {
  const widths = [320, 390, 768, 1024, 1280, 1366, 1440];
  for (const route of ["normal", "practice", "rehearsal"]) {
    routeKind = route === "rehearsal" ? "rehearsal" : "normal";
    const page = await context.newPage();
    await routes(page);
    fixture = make("mixed");
    const practice = route === "practice";
    await page.goto(
      new URL(
        practice
          ? "/scripts/fixtures/kb-feedback-practice.html?state=mixed"
          : "/maps/" + mid,
        url,
      ).href,
      { waitUntil: "domcontentloaded", timeout: 90000 },
    );
    try {
      for (const width of widths)
        for (const zoom of [1, 1.25, 1.5, 2]) {
          const prefix = route + "-" + width + "-" + zoom;
          const board = page.locator(".learner-board:visible");
          const check = board.getByRole("button", {
            name: "一時提出",
            exact: true,
          });
          const panel = board.locator(".kb-feedback-compact");
          const clear = panel.getByRole("button", {
            name: "フィードバックを消す",
          });
          await page.setViewportSize({
            width,
            height: width <= 390 ? 900 : 768,
          });
          await settings.evaluate(
            (value) =>
              (globalThis as any).chrome.settingsPrivate.setDefaultZoom(value),
            zoom,
          );
          await page.bringToFront();
          await page.waitForFunction(
            (n) => Math.abs(devicePixelRatio - n) < 0.02,
            zoom,
          );
          try {
            await check.scrollIntoViewIfNeeded();
            await stable(page);
            const initial = await measure(page);
            await check.click({ timeout: 6000 });
            await expect(panel.locator(".kit-feedback-counts")).toHaveText(
              "関係 1/2",
            );
            await stable(page);
            const judged = await measure(page);
            const capture =
              (width === 1366 && zoom === 1) ||
              (width === 320 && zoom === 2) ||
              (width === 1024 && zoom === 1.25);
            if (capture)
              await page.screenshot({ path: join(out, prefix + ".png") });
            await clear.click({ timeout: 6000 });
            await expect(check).toBeFocused();
            await stable(page);
            const cleared = await measure(page);
            assert.deepEqual(initial.canvas, judged.canvas);
            assert.deepEqual(initial.canvas, cleared.canvas);
            assert.deepEqual(initial.scroll, judged.scroll);
            assert.deepEqual(initial.scroll, cleared.scroll);
            assert.equal(
              judged.overlap.length,
              0,
              "result and notices share no visible area",
            );
            if (route === "normal" && width === 1366 && zoom === 1) {
              assert.ok(judged.panel && Math.abs(judged.panel.h - 82.4) < 1);
            }
            rows.push({ route, width, zoom, prefix, initial, judged, cleared });
            console.log("PASS", prefix);
          } catch (e) {
            failures.push({ route, width, zoom, error: String(e) });
            console.log("FAIL", prefix, String(e).slice(0, 300));
            if (await clear.count()) await clear.press("Enter").catch(() => {});
          }
          await writeFile(
            join(out, "metrics.json"),
            JSON.stringify({ rows, failures }, null, 2),
          );
        }
    } finally {
      await page.close();
    }
  }
  }
} finally {
  await context.close();
  await host.close();
}
if (process.env.KB_PALETTE_ZOOM !== "1") {
  assert.equal(failures.length, 0);
  assert.equal(rows.length, 84);
}
assert.deepEqual(unexpectedWrites, []);
