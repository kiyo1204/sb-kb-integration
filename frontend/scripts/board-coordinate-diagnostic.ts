// Independent 41B-3 diagnostic preparation. Synthetic fixture and no actual DB.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type CDPSession, type Locator, type Page } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import {
  setup,
  selectFixture,
  zoomTo,
  type Mode,
} from "./link-label-placement-fixture";

const output = process.env.BOARD_COORDINATE_OUTPUT;
assert.ok(output && isAbsolute(output));
await mkdir(output);
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({
  cacheDir: join(output, "cache"),
  server: { host: "127.0.0.1", port: 0 },
});
type Run = "normal" | "rehearsal";
type Scenario =
  | "history-still"
  | "history-drag"
  | "edge-still"
  | "edge-drag"
  | "resize-still"
  | "resize-after-move"
  | "resize-before-move"
  | "resize-continue-move"
  | "link-resize-still"
  | "link-resize-after-move"
  | "link-resize-before-move"
  | "link-resize-continue-move"
  | "view-controls"
  | "practice-drag"
  | "command-still"
  | "panel-drag"
  | "save-rejected";
type Condition = "partial" | "unavailable" | "long" | "available";
type Case = {
  mode: Mode;
  run: Run;
  width: number;
  height: number;
  browserZoom: number;
  mapZoom: number;
  scenario: Scenario;
  condition: Condition;
  pointerKind?: "touch";
};
const tests: Case[] = [];
const modes: Mode[] = [
  "PRIOR",
  "KB",
  "INTEGRATION",
  "practice-SB",
  "practice-KB",
  "practice-INTEGRATION",
];
const nominal = { width: 1366, height: 900, browserZoom: 1, mapZoom: 1 };
for (const mode of modes) {
  for (const run of ["normal", "rehearsal"] as const) {
    if (run === "rehearsal" && mode.startsWith("practice")) continue;
    tests.push({
      mode,
      run,
      ...nominal,
      scenario: "view-controls",
      condition: "available",
    });
    if (mode.startsWith("practice"))
      tests.push({
        mode,
        run,
        ...nominal,
        scenario: "practice-drag",
        condition: "available",
      });
    if (!mode.startsWith("practice")) {
      tests.push({
        mode,
        run,
        ...nominal,
        scenario: "history-still",
        condition: "partial",
      });
      tests.push({
        mode,
        run,
        ...nominal,
        scenario: "history-drag",
        condition: "unavailable",
      });
    }
  }
}
for (const mode of ["PRIOR", "KB", "INTEGRATION"] as const) {
  for (const scenario of [
    "edge-still",
    "resize-still",
    "resize-after-move",
    "resize-before-move",
    "resize-continue-move",
    "link-resize-still",
    "link-resize-after-move",
    "link-resize-before-move",
    "link-resize-continue-move",
  ] as const) {
    tests.push({
      mode,
      run: "normal",
      ...nominal,
      scenario,
      condition: "available",
    });
  }
  tests.push({
    mode,
    run: "rehearsal",
    ...nominal,
    scenario: "history-still",
    condition: "long",
  });
}
const preset = process.env.BOARD_COORDINATE_PRESET ?? "core";
if (preset === "confirm" || preset === "confirm-matrix") {
  tests.splice(
    0,
    tests.length,
    ...tests.filter((t) =>
      [
        "history-drag",
        "resize-after-move",
        "resize-before-move",
        "resize-continue-move",
      ].includes(t.scenario),
    ),
  );
}
if (
  preset === "extended" ||
  preset === "matrix" ||
  preset === "matrix-views" ||
  preset === "confirm-matrix"
) {
  if (preset === "matrix" || preset === "matrix-views")
    tests.splice(0, tests.length);
  const widths = [390, 768, 1280, 1366, 1440, 1920],
    zooms = [1, 1.25, 1.5, 2],
    mapZooms = [0.5, 0.8, 1, 1.2, 1.5];
  const routes = [
    ...modes.map((mode) => ({ mode, run: "normal" as const })),
    ...modes.slice(0, 3).map((mode) => ({ mode, run: "rehearsal" as const })),
  ];
  for (let w = 0; w < widths.length; w++)
    for (let z = 0; z < mapZooms.length; z++) {
      const route = routes[(w * mapZooms.length + z) % routes.length];
      tests.push({
        ...route,
        width: widths[w],
        height: 900,
        browserZoom: zooms[(w + z) % zooms.length],
        mapZoom: mapZooms[z],
        scenario: "view-controls",
        condition: "available",
      });
    }
  for (const [i, route] of routes
    .filter((r) => !r.mode.startsWith("practice"))
    .entries()) {
    tests.push({
      ...route,
      width: [1280, 1366, 1440, 1920, 1440, 1920][i],
      height: 900,
      browserZoom: [1, 1.25, 1.5, 2, 1.25, 1.5][i],
      mapZoom: mapZooms[i % mapZooms.length],
      scenario: "history-drag",
      condition: i % 2 ? "long" : "partial",
    });
  }
  for (const mode of ["PRIOR", "KB", "INTEGRATION"] as const) {
    for (const scenario of ["history-still", "history-drag"] as const)
      tests.push({
        mode,
        run: "normal",
        ...nominal,
        scenario,
        condition: "partial",
        pointerKind: "touch",
      });
  }
  if (preset === "matrix-views")
    tests.splice(
      0,
      tests.length,
      ...tests.filter((t) => t.scenario === "view-controls"),
    );
}
if (preset === "focused")
  tests.splice(
    0,
    tests.length,
    ...tests.filter((t) => t.mode === "PRIOR" && t.run === "normal"),
  );
if (preset === "video")
  tests.splice(
    0,
    tests.length,
    ...tests.filter((t) => t.mode === "PRIOR" && t.run === "normal"),
  );
if (preset === "conflicts") {
  tests.splice(0, tests.length);
  for (const mode of ["PRIOR", "KB", "INTEGRATION"] as const) {
    for (const scenario of [
      "edge-drag",
      "save-rejected",
      mode === "PRIOR" ? "command-still" : "panel-drag",
    ] as const)
      tests.push({
        mode,
        run: "normal",
        ...nominal,
        scenario,
        condition: "available",
      });
  }
  tests.push({
    mode: "KB",
    run: "normal",
    width: 1920,
    height: 900,
    browserZoom: 1.25,
    mapZoom: 0.5,
    scenario: "view-controls",
    condition: "available",
  });
}
// Local recovery or sharding. CI continues to run each preset in full.
const matrixRange = process.env.BOARD_COORDINATE_MATRIX_RANGE;
const range = process.env.BOARD_COORDINATE_RANGE ?? matrixRange;
if (range) {
  assert.ok(!process.env.GITHUB_ACTIONS && (!matrixRange || preset === "matrix"));
  const match = /^(\d+):(\d+)$/.exec(range);
  assert.ok(match, "Expected a zero-based start:end coordinate range");
  const start = Number(match[1]);
  const end = Number(match[2]);
  assert.ok(start < end && end <= tests.length, "Coordinate range must contain cases");
  console.log(`Coordinate ${preset} cases ${start + 1}–${end} of ${tests.length}`);
  tests.splice(0, tests.length, ...tests.slice(start, end));
}
const reasons: Record<Condition, string | null> = {
  partial: "操作履歴の再生結果と現在のMapが一致しません。",
  unavailable: "編集開始前の初期スナップショットがありません。",
  long: "操作履歴の再生結果と現在のMapが一致しません。".repeat(8),
  available: null,
};
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}
async function geometry(canvas: Locator) {
  return canvas.evaluate((el) => {
    const c = el as HTMLElement,
      port = c.parentElement!,
      r = c.getBoundingClientRect(),
      v = port.getBoundingClientRect();
    return {
      canvas: { x: r.x, y: r.y, width: r.width, height: r.height },
      viewport: { x: v.x, y: v.y, width: v.width, height: v.height },
      sx: r.width / c.offsetWidth,
      sy: r.height / c.offsetHeight,
      scroll: [port.scrollLeft, port.scrollTop],
      page: [scrollX, scrollY],
      dpr: devicePixelRatio,
    };
  });
}
type Geometry = Awaited<ReturnType<typeof geometry>>;
type Row = {
  test: Case;
  index: number;
  before?: Geometry;
  beforeZoomSettled?: Geometry;
  afterResponse?: Geometry;
  afterGesture?: Geometry;
  start?: number[];
  expected?: number[];
  display?: number[];
  saved?: number[];
  reloaded?: number[];
  pointer?: number[];
  writes: { path: string; x: number; y: number }[];
  cancellations: string[];
  events: string[];
  diagnostics?: string[];
  errors: string[];
  pan?: number[];
  panExpected?: number[];
  wheel?: { delta: number[]; actual: number[]; expected: number[] };
  afterFit?: number[];
};
const rows: Row[] = [];
let browser:
  Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
try {
  await server.listen();
  browser = await chromium.launchPersistentContext(join(output, "profile"), {
    channel: process.env.BROWSER_CHANNEL ?? "chromium",
    headless: true,
    viewport: { width: 1366, height: 900 },
    recordVideo:
      preset === "video"
        ? { dir: join(output, "video"), size: { width: 1366, height: 900 } }
        : undefined,
    args: ["--disable-background-networking"],
  });
  const settings = browser.pages()[0] ?? await browser.newPage();
  await settings.goto(process.env.BROWSER_CHANNEL === "msedge" ? "edge://settings/appearance" : "chrome://settings/appearance");
  selectFixture("focused");
  for (const [index, test] of tests.entries()) {
    const page: Page = await browser.newPage();
    await page.setViewportSize({ width: test.width, height: test.height });
    const row: Row = {
      test,
      index,
      writes: [],
      cancellations: [],
      events: [],
      errors: [],
    };
    rows.push(row);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let down = false;
    let touch: CDPSession | undefined;
    const probe = preset === "conflicts" && test.scenario === "view-controls";
    if (probe) {
      row.diagnostics = [];
      page.on("crash", () => row.diagnostics!.push("page crash"));
      page.on("pageerror", (error) =>
        row.diagnostics!.push("page error: " + error.name),
      );
      page.on("requestfailed", (request) =>
        row.diagnostics!.push(
          "request failed: " +
            new URL(request.url()).pathname +
            " " +
            request.failure()?.errorText,
        ),
      );
    }
    try {
      const fixture = await setup(
        page,
        server.resolvedUrls!.local[0]!,
        test.mode,
        5,
        false,
        undefined,
        false,
        false,
        test.run,
      );
      const practice = fixture.practice;
      const expectedNode = fixture.map.concepts[0];
      if (test.scenario === "edge-still" || test.scenario === "edge-drag")
        expectedNode.positionX = 1200;
      let committed = false;
      if (!practice) {
        await page.route("**/undo-redo", async (route) => {
          if (route.request().method() !== "GET") return route.fallback();
          await held;
          const reason = committed ? null : reasons[test.condition];
          const status =
            reason === null
              ? "AVAILABLE"
              : test.condition === "unavailable"
                ? "UNAVAILABLE"
                : "PARTIAL";
          await route.fulfill({
            json: {
              mapId: fixture.map.id,
              status,
              reason,
              canUndo: status === "AVAILABLE",
              canRedo: false,
              sequenceNumber: 1,
              undoOperation: reason
                ? null
                : { id: "synthetic-move", operationType: "MOVE_CONCEPT" },
              redoOperation: null,
            },
          });
        });
        await page.route("**/api/concepts/*/position", async (route) => {
          if (route.request().method() !== "PATCH") return route.fallback();
          const body = route.request().postDataJSON();
          row.writes.push({
            path: new URL(route.request().url()).pathname,
            x: body.positionX,
            y: body.positionY,
          });
          if (test.scenario === "save-rejected")
            return route.fulfill({
              status: 400,
              json: { error: "invalid_position" },
            });
          committed = true;
          await route.fallback();
        });
      }
      let recordEvents = false;
      page.on("request", (req) => {
        const p = new URL(req.url()).pathname;
        if (req.method() === "POST" && p.includes("/operation-cancellations/"))
          row.cancellations.push(p);
        if (recordEvents && req.method() === "POST" && p.endsWith("/events")) {
          try {
            const body = req.postDataJSON();
            const name = body?.eventType;
            row.events.push(
              typeof name === "string" && /^[A-Z_0-9]+$/.test(name)
                ? name
                : "UNCLASSIFIED",
            );
          } catch {
            row.events.push("UNCLASSIFIED");
          }
        }
      });
      const request = practice
        ? undefined
        : page.waitForRequest(
            (q) =>
              q.method() === "GET" &&
              new URL(q.url()).pathname.endsWith("/undo-redo"),
          );
      void request?.catch(() => undefined);
      const canvas = await fixture.open();
      await request;
      const board = page.locator(".learner-board:visible");
      await expect(board).toHaveCount(1);
      await settings.evaluate((factor) => {
        (globalThis as unknown as {
          chrome: { settingsPrivate: { setDefaultZoom(value: number): void } };
        }).chrome.settingsPrivate.setDefaultZoom(factor);
      }, test.browserZoom);
      await page.bringToFront();
      await page.waitForFunction(
        (f) => Math.abs(devicePixelRatio - f) < 0.03,
        test.browserZoom,
      );
      const port = canvas.locator("..");
      const liveReason = board
        .locator(".map-editor-history-actions")
        .getByRole("status");
      if (
        test.scenario !== "history-still" &&
        test.scenario !== "history-drag"
      ) {
        release();
        if (!practice)
          await expect(
            board.getByRole("button", { name: "元に戻す", exact: true }),
          ).toHaveAttribute("title", "概念の移動");
      }
      const coords = () =>
        canvas
          .locator(".concept-node")
          .evaluateAll((ns) =>
            ns.map((n) => [
              (n as HTMLElement).dataset.conceptId,
              (n as HTMLElement).style.left,
              (n as HTMLElement).style.top,
            ]),
          );
      const startGraph = JSON.stringify(fixture.map),
        graphCoords = await coords(),
        requestBoundary = fixture.requests.length;
      const practiceRecord = (): Promise<string | null> =>
        page.evaluate(
          (key) => sessionStorage.getItem(key),
          fixture.practiceKey,
        );
      const initialPractice: string | null = practice
        ? await practiceRecord()
        : null;
      recordEvents = true;
      if (probe) {
        const controls = board.getByRole("group", {
          name: "マップの表示倍率",
          exact: true,
        });
        const current = Number(
          (await controls.getByLabel("現在の倍率").innerText()).replace(
            "%",
            "",
          ),
        );
        const diff = Math.round((test.mapZoom * 100 - current) / 10);
        for (let step = 0; step < Math.abs(diff); step++) {
          const button = controls.getByRole("button", {
            name: diff > 0 ? "マップを拡大" : "マップを縮小",
          });
          const state = await button.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return {
              rect: [r.x, r.y, r.width, r.height],
              visible: document.visibilityState,
              hit: el.contains(
                document.elementFromPoint(
                  r.x + r.width / 2,
                  r.y + r.height / 2,
                ),
              ),
              disabled: (el as HTMLButtonElement).disabled,
            };
          });
          row.diagnostics!.push(
            JSON.stringify({
              step,
              percentage: await controls.getByLabel("現在の倍率").innerText(),
              state,
            }),
          );
          await page.screenshot({
            path: join(output, index + "-zoom-" + step + ".png"),
          });
          await button.click();
        }
        await expect(controls.getByLabel("現在の倍率")).toHaveText(
          Math.round(test.mapZoom * 100) + "%",
        );
      } else await zoomTo(canvas, test.mapZoom);
      assert.deepEqual(
        await coords(),
        graphCoords,
        "Zoom changed logical node coordinates",
      );
      assert.equal(
        JSON.stringify(fixture.map),
        startGraph,
        "Zoom changed saved graph",
      );
      if (test.scenario === "view-controls") {
        const controls = board.getByRole("group", {
          name: "マップの表示倍率",
          exact: true,
        });
        const shrink = controls.getByRole("button", { name: "マップを縮小" });
        const enlarge = controls.getByRole("button", { name: "マップを拡大" });
        if (
          test.width === 1366 &&
          test.browserZoom === 1 &&
          test.mapZoom === 1
        ) {
          await zoomTo(canvas, 0.5);
          await expect(shrink).toBeDisabled();
          await zoomTo(canvas, 1.5);
          await expect(enlarge).toBeDisabled();
          await zoomTo(canvas, 1);
          await enlarge.focus();
          await expect(enlarge).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(controls.getByLabel("現在の倍率")).toHaveText("110%");
          await zoomTo(canvas, 1);
        }
        // A changed browser DPR can precede the ResizeObserver/React surface update,
        // especially at 100% map zoom where zoomTo does not click a control.
        row.beforeZoomSettled = await geometry(canvas);
        await page.evaluate(async () => { await document.fonts.ready; });
        let baseline = row.beforeZoomSettled;
        await expect.poll(async () => {
          await frames(page);
          const next = await geometry(canvas);
          const stable = JSON.stringify(next) === JSON.stringify(baseline);
          baseline = next;
          return stable;
        }, { message: "Post-zoom geometry must settle before the first panel action" }).toBe(true);
        const before = await geometry(canvas);
        assert.deepEqual(before, baseline, "Unstable geometry before panel toggle");
        // The open task and materials cards intentionally receive input above the canvas.
        // Close them through the visible controls before measuring a 60 × 40 CSS px gesture.
        for (const panel of ["tasks", "materials"] as const) {
          const toggle = board.locator(`[data-opens=${panel}][aria-expanded=true]`);
          if (await toggle.count()) {
            await toggle.click();
            await expect(toggle).toHaveCount(0);
          }
        }
        row.before = await geometry(canvas);
        assert.deepEqual(row.before.canvas, before.canvas, "Panel toggle shifted the canvas");
        await frames(page);
        assert.deepEqual((await geometry(canvas)).canvas, before.canvas, "Delayed panel shift");
        const pan = port.and(board.locator("[data-background-pan]"));
        await port.evaluate((e) => e.scrollTo(0, 0));
        await expect(pan).toBeVisible();
        const box = await pan.boundingBox();
        assert.ok(box);
        const point = await pan.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const isBackground = (x: number, y: number) => {
            const hit = document.elementFromPoint(x, y);
            return hit === el || (hit && el.contains(hit) && hit.matches(".concept-canvas, .concept-edges"));
          };
          for (let y = Math.ceil(r.top) + 48; y < r.bottom - 4; y += 8) {
            for (let x = Math.ceil(r.left) + 68; x < r.right - 4; x += 8) {
              if (isBackground(x, y) && isBackground(x - 15, y - 10)) return { x, y };
            }
          }
          return null;
        });
        assert.ok(point, "An empty canvas can start the real drag");
        await pan.evaluate((el) => {
          const probe = {
            down: null as number[] | null,
            move: null as number[] | null,
            wheel: null as number[] | null,
          };
          Object.assign(el, { coordinateProbe: probe });
          el.addEventListener("pointerdown", (event) => {
            const e = event as PointerEvent;
            probe.down = [e.clientX, e.clientY];
          });
          el.addEventListener("pointermove", (event) => {
            const e = event as PointerEvent;
            if (e.buttons & 1) probe.move = [e.clientX, e.clientY];
          });
          el.addEventListener("wheel", (event) => {
            const e = event as WheelEvent;
            probe.wheel = [e.deltaX, e.deltaY, e.deltaMode];
          });
        });
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        down = true;
        await page.mouse.move(point.x - 60, point.y - 40, { steps: 4 });
        await page.mouse.up();
        down = false;
        row.pan = await port.evaluate((e) => [e.scrollLeft, e.scrollTop]);
        const probe = await pan.evaluate(
          (el) =>
            (
              el as HTMLElement & {
                coordinateProbe: {
                  down: number[] | null;
                  move: number[] | null;
                  wheel: number[] | null;
                };
              }
            ).coordinateProbe,
        );
        assert.ok(probe.down && probe.move, "Real pointer samples taken");
        const dragDelta = [
          probe.down[0] - probe.move[0],
          probe.down[1] - probe.move[1],
        ];
        // Chromium's native scrollport can clamp to a fractional CSS pixel at page zoom.
        // Compare the same actual pointer delta with the browser's exact native result.
        row.panExpected = await port.evaluate((el, p) => {
          const end = [el.scrollLeft, el.scrollTop];
          el.scrollTo(0, 0);
          el.scrollTo(p[0], p[1]);
          const expected = [el.scrollLeft, el.scrollTop];
          el.scrollTo(end[0], end[1]);
          return expected;
        }, dragDelta);
        assert.deepEqual(row.pan, row.panExpected);
        const wheelPoint = await pan.evaluate(el => {
          const r = el.getBoundingClientRect();
          for (let y = r.top + 12; y < r.bottom - 12; y += 16)
            for (let x = r.left + 12; x < r.right - 12; x += 16) {
              const hit = document.elementFromPoint(x, y);
              if (hit === el || (hit && el.contains(hit) && hit.matches(".concept-canvas, .concept-edges"))) return { x, y };
            }
          return null;
        });
        assert.ok(wheelPoint, "Wheel targeted at exposed canvas");
        await page.mouse.move(wheelPoint.x, wheelPoint.y);
        await page.mouse.wheel(17, 23);
        await expect.poll(() => pan.evaluate(el =>
          (el as HTMLElement & { coordinateProbe: { wheel: number[] | null } }).coordinateProbe.wheel
        )).not.toBeNull();
        const delta = await pan.evaluate(el =>
          (el as HTMLElement & { coordinateProbe: { wheel: number[] | null } }).coordinateProbe.wheel
        );
        assert.ok(delta && delta[2] === 0, "Wheel exposes actual CSS-pixel delta");
        await frames(page);
        const expected = await port.evaluate((e, { from, delta }) => {
          const r = [e.scrollLeft, e.scrollTop];
          e.scrollTo(from[0] + delta[0], from[1] + delta[1]);
          const next = [e.scrollLeft, e.scrollTop];
          e.scrollTo(r[0], r[1]);
          return next;
        }, { from: row.pan, delta });
        await expect.poll(() => port.evaluate(el => [el.scrollLeft, el.scrollTop])).toEqual(expected);
        row.wheel = { delta, actual: await port.evaluate(el => [el.scrollLeft, el.scrollTop]), expected };
        await board
          .getByRole("button", { name: "全体表示", exact: true })
          .click();
        await expect
          .poll(() => port.evaluate((e) => [e.scrollLeft, e.scrollTop]))
          .toEqual([0, 0]);
        row.afterFit = await port.evaluate((e) => [e.scrollLeft, e.scrollTop]);
        assert.deepEqual(await coords(), graphCoords);
        assert.equal(JSON.stringify(fixture.map), startGraph);
        if (practice)
          assert.equal(
            await practiceRecord(),
            initialPractice,
            "View controls changed persisted practice progress",
          );
        assert.deepEqual(
          fixture.requests
            .slice(requestBoundary)
            .filter(
              (q) =>
                /\/api\/(concepts|links|maps)\//.test(q.path) &&
                !q.path.endsWith("/events"),
            ),
          [],
        );
        assert.deepEqual(
          row.events.filter((name) =>
            /^(MOVE_|EDIT_|UNDO$|REDO$|MAP_SAVE$|RECONNECT_|MERGE_|UNCLASSIFIED$)/.test(
              name,
            ),
          ),
          [],
          "View controls added mutation events",
        );
        await page.screenshot({ path: join(output, index + "-view.png") });
        continue;
      }
      if (test.scenario === "practice-drag") {
        assert.ok(practice && initialPractice);
        const initial = JSON.parse(initialPractice);
        const concept = fixture.fixture.concepts[0];
        type StoredConcept = {
          id: string;
          label: string;
          positionX: number;
          positionY: number;
          updatedAt?: string;
        };
        const nodes = (record: typeof initial): StoredConcept[] =>
          fixture.kind === "KB"
            ? record.value.placedConcepts.map(
                (p: { concept: StoredConcept }) => p.concept,
              )
            : record.value.concepts;
        const links = (record: typeof initial) =>
          fixture.kind === "KB" ? record.value.placedLinks : record.value.links;
        const target = canvas.locator('[data-concept-id="' + concept.id + '"]');
        const point = async () =>
          target.evaluate((el) => {
            const r = el.getBoundingClientRect();
            for (const fx of [0.5, 0.3, 0.7])
              for (const fy of [0.5, 0.3, 0.7]) {
                const x = Math.round(r.left + r.width * fx),
                  y = Math.round(r.top + r.height * fy);
                if (el.contains(document.elementFromPoint(x, y)))
                  return { x, y };
              }
            throw new Error("Practice concept is not reachable");
          });
        row.start = [concept.positionX, concept.positionY];
        let pointer = await point();
        await page.mouse.move(pointer.x, pointer.y);
        await page.mouse.down();
        down = true;
        await page.setViewportSize({ width: 768, height: 900 });
        await frames(page);
        await page.mouse.up();
        down = false;
        await frames(page);
        const close = board.getByRole("button", {
          name: /編集欄を閉じる|編集を閉じる/,
        });
        if ((await close.count()) && (await close.isVisible()))
          await close.click();
        assert.deepEqual(
          nodes(JSON.parse((await practiceRecord())!)).map(
            ({ id, positionX, positionY }) => [id, positionX, positionY],
          ),
          nodes(initial).map(({ id, positionX, positionY }) => [
            id,
            positionX,
            positionY,
          ]),
          "Static practice click changed saved coordinates",
        );
        await page.setViewportSize({ width: 1366, height: 900 });
        await frames(page);
        pointer = await point();
        const g = await geometry(canvas);
        row.before = g;
        row.pointer = [40 * g.sx, 40 * g.sy];
        row.expected = [row.start[0] + 40, row.start[1] + 40];
        await page.mouse.move(pointer.x, pointer.y);
        await page.mouse.down();
        down = true;
        await page.mouse.move(
          pointer.x + row.pointer[0],
          pointer.y + row.pointer[1],
        );
        await frames(page);
        await page.setViewportSize({ width: 768, height: 900 });
        await frames(page);
        row.afterResponse = await geometry(canvas);
        await page.mouse.up();
        down = false;
        await expect
          .poll(async () => {
            const record = JSON.parse((await practiceRecord())!);
            const c = nodes(record).find((n) => n.id === concept.id)!;
            return [c.positionX, c.positionY];
          })
          .toEqual(row.expected);
        const record = JSON.parse((await practiceRecord())!);
        const saved = nodes(record).find((n) => n.id === concept.id)!;
        row.saved = [saved.positionX, saved.positionY];
        row.display = await target.evaluate((el) => [
          parseFloat((el as HTMLElement).style.left),
          parseFloat((el as HTMLElement).style.top),
        ]);
        assert.deepEqual(row.display, row.expected);
        assert.deepEqual(
          links(record),
          links(initial),
          "Practice link graph changed while moving concept",
        );
        assert.deepEqual(
          nodes(record).filter((n) => n.id !== concept.id),
          nodes(initial).filter((n) => n.id !== concept.id),
        );
        assert.equal(saved.label, concept.label);
        assert.deepEqual(
          fixture.requests
            .slice(requestBoundary)
            .filter(
              (q) =>
                /\/api\/(concepts|links|maps)\//.test(q.path) &&
                !q.path.endsWith("/events"),
            ),
          [],
        );
        if ((await close.count()) && (await close.isVisible()))
          await close.click();
        await page.screenshot({ path: join(output, index + "-after.png") });
        const reloaded = await fixture.open();
        row.reloaded = await reloaded
          .locator('[data-concept-id="' + concept.id + '"]')
          .evaluate((el) => [
            parseFloat((el as HTMLElement).style.left),
            parseFloat((el as HTMLElement).style.top),
          ]);
        assert.deepEqual(row.reloaded, row.expected);
        continue;
      }
      if (test.scenario.startsWith("link-resize")) {
        assert.ok(!practice);
        const link = fixture.map.links[1];
        assert.ok(
          link.labelPositionX !== undefined &&
            link.labelPositionY !== undefined,
          "Explicit saved label coordinates required",
        );
        const target = canvas.locator(
          '[data-connector-id="' + link.id + '"] .link-connector-label',
        );
        const connector = canvas.locator(
          '[data-connector-id="' + link.id + '"]',
        );
        await target.scrollIntoViewIfNeeded();
        await frames(page);
        const rect = await target.boundingBox();
        assert.ok(rect);
        const x = Math.round(rect.x + rect.width / 2),
          y = Math.round(rect.y + rect.height / 2);
        assert.ok(
          await target.evaluate(
            (e, p) => e.contains(document.elementFromPoint(p.x, p.y)),
            { x, y },
          ),
          "Pointer hits link label",
        );
        const g = await geometry(canvas);
        row.before = g;
        row.start = [link.labelPositionX, link.labelPositionY];
        const moving = test.scenario !== "link-resize-still";
        const beforeFraction =
          test.scenario === "link-resize-before-move"
            ? 0
            : test.scenario === "link-resize-continue-move"
              ? 0.5
              : 1;
        const dx = moving ? 40 * g.sx : 0,
          dy = moving ? 40 * g.sy : 0;
        row.pointer = [dx, dy];
        row.expected = moving
          ? [row.start[0] + 40, row.start[1] + 40]
          : row.start;
        await page.route("**/api/links/*/position", async (route) => {
          if (route.request().method() !== "PATCH") return route.fallback();
          const body = route.request().postDataJSON();
          row.writes.push({
            path: new URL(route.request().url()).pathname,
            x: body.labelPositionX,
            y: body.labelPositionY,
          });
          await route.fallback();
        });
        await page.mouse.move(x, y);
        await page.mouse.down();
        down = true;
        if (moving && beforeFraction > 0) {
          await page.mouse.move(
            x + dx * beforeFraction,
            y + dy * beforeFraction,
          );
          await frames(page);
        }
        await page.setViewportSize({ width: 768, height: 900 });
        await expect
          .poll(() => port.boundingBox().then((b) => b?.width))
          .toBe(768);
        await frames(page);
        row.afterResponse = await geometry(canvas);
        if (moving && beforeFraction < 1) {
          await page.mouse.move(x + dx, y + dy);
          await frames(page);
        }
        await page.mouse.up();
        down = false;
        if (moving) await expect.poll(() => row.writes.length).toBe(1);
        if (row.writes.length)
          await expect
            .poll(() => [link.labelPositionX, link.labelPositionY])
            .toEqual([row.writes[0].x, row.writes[0].y]);
        const close = board.getByRole("button", {
          name: /編集欄を閉じる|編集を閉じる/,
        });
        if ((await close.count()) && (await close.isVisible()))
          await close.click();
        await expect(board.locator(".map-editor-save-status")).toHaveText(
          "保存済み",
        );
        row.saved = [link.labelPositionX!, link.labelPositionY!];
        row.display = await connector.evaluate((e) => [
          parseFloat((e as HTMLElement).style.left),
          parseFloat((e as HTMLElement).style.top),
        ]);
        row.afterGesture = await geometry(canvas);
        if (
          JSON.stringify(row.saved) !== JSON.stringify(row.expected) ||
          JSON.stringify(row.display) !== JSON.stringify(row.expected)
        )
          row.errors.push("Unexpected displayed or persisted link position");
        if (row.writes.length !== (moving ? 1 : 0))
          row.errors.push("Unexpected link PATCH count");
        if (
          row.writes.length &&
          JSON.stringify([row.writes[0].x, row.writes[0].y]) !==
            JSON.stringify(row.expected)
        )
          row.errors.push("Unexpected link PATCH coordinate");
        assert.deepEqual(
          await coords(),
          graphCoords,
          "Link movement changed node coordinates",
        );
        const expectedGraph = JSON.parse(startGraph);
        if (moving) {
          expectedGraph.links[1].labelPositionX = row.expected[0];
          expectedGraph.links[1].labelPositionY = row.expected[1];
        }
        if (JSON.stringify(fixture.map) !== JSON.stringify(expectedGraph))
          row.errors.push(
            "Link gesture changed graph beyond intended position",
          );
        await page.screenshot({ path: join(output, index + "-after.png") });
        const reloaded = await fixture.open();
        row.reloaded = await reloaded
          .locator('[data-connector-id="' + link.id + '"]')
          .evaluate((e) => [
            parseFloat((e as HTMLElement).style.left),
            parseFloat((e as HTMLElement).style.top),
          ]);
        if (JSON.stringify(row.reloaded) !== JSON.stringify(row.expected))
          row.errors.push("Reload link position mismatch");
        continue;
      }
      assert.ok(
        !practice,
        "Main-map drag diagnostics use persisted API fixtures",
      );
      const target = canvas.locator(
        '[data-concept-id="' + expectedNode.id + '"]',
      );
      const edge =
        test.scenario === "edge-still" || test.scenario === "edge-drag";
      if (edge) await port.evaluate((e) => e.scrollTo(0, 0));
      else await target.scrollIntoViewIfNeeded();
      await frames(page);
      const rect = await target.boundingBox();
      assert.ok(rect);
      const g = await geometry(canvas);
      row.before = g;
      const vp = g.viewport;
      const loX = Math.max(rect.x, vp.x, 0) + 4,
        hiX =
          Math.min(
            rect.x + rect.width,
            vp.x + vp.width,
            await page.evaluate(() => innerWidth),
          ) - 4;
      const loY = Math.max(rect.y, vp.y, 0) + 4,
        hiY =
          Math.min(
            rect.y + rect.height,
            vp.y + vp.height,
            await page.evaluate(() => innerHeight),
          ) - 4;
      assert.ok(hiX > loX && hiY > loY, "Reachable target");
      const x = Math.round(edge ? hiX : (loX + hiX) / 2),
        y = Math.round((loY + hiY) / 2);
      assert.ok(
        await target.evaluate(
          (e, p) => e.contains(document.elementFromPoint(p.x, p.y)),
          { x, y },
        ),
        "Pointer hits target",
      );
      if (edge)
        assert.ok(
          x >= vp.x + vp.width - Math.min(56, vp.width / 4),
          "Pointer must be near actual edge",
        );
      const panel =
        test.scenario === "panel-drag"
          ? board.locator("[data-opens=materials]")
          : null;
      const initiallyExpanded = panel
        ? await panel.getAttribute("aria-expanded")
        : null;
      if (panel) await panel.focus();
      row.start = [expectedNode.positionX, expectedNode.positionY];
      if (test.pointerKind === "touch") {
        touch = await browser.newCDPSession(page);
        await touch.send("Emulation.setTouchEmulationEnabled", {
          enabled: true,
          maxTouchPoints: 1,
        });
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y }],
        });
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
      }
      down = true;
      const movePointer = async (px: number, py: number) => {
        if (touch)
          await touch.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: px, y: py }],
          });
        else await page.mouse.move(px, py);
      };
      const moving =
        test.scenario === "history-drag" ||
        test.scenario === "resize-after-move" ||
        test.scenario === "resize-before-move" ||
        test.scenario === "resize-continue-move" ||
        test.scenario === "edge-drag" ||
        test.scenario === "panel-drag" ||
        test.scenario === "save-rejected";
      const beforeFraction =
        test.scenario === "resize-before-move"
          ? 0
          : test.scenario === "resize-continue-move"
            ? 0.5
            : 1;
      const dx = test.scenario === "edge-drag" ? -20 : moving ? 40 * g.sx : 0,
        dy = test.scenario === "edge-drag" ? 0 : moving ? 40 * g.sy : 0;
      row.pointer = [dx, dy];
      row.expected =
        test.scenario === "edge-drag"
          ? [row.start[0] + 8, row.start[1]]
          : moving && test.scenario !== "save-rejected"
            ? [row.start[0] + 40, row.start[1] + 40]
            : row.start;
      if (moving && beforeFraction > 0) {
        await movePointer(x + dx * beforeFraction, y + dy * beforeFraction);
        await frames(page);
      }
      const beforeResponse = await geometry(canvas);
      if (test.scenario === "edge-drag") {
        assert.equal(
          beforeResponse.scroll[0] - g.scroll[0],
          28,
          "Actual pointer movement retains one edge-scroll step",
        );
      }
      if (panel) {
        await expect(panel).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(panel).toHaveAttribute(
          "aria-expanded",
          initiallyExpanded === "true" ? "false" : "true",
        );
        await frames(page);
        row.afterResponse = await geometry(canvas);
        assert.deepEqual(
          row.afterResponse,
          beforeResponse,
          "Opening or closing the floating materials panel shifted the active map",
        );
      }
      if (test.scenario === "command-still") {
        await page.keyboard.press("Control+Alt+k");
        const input = page.locator(".learner-commands input");
        await expect(input).toBeFocused();
        await frames(page);
        assert.deepEqual(
          await geometry(canvas),
          beforeResponse,
          "Command entry shifted the active map",
        );
        await page.keyboard.press("Escape");
        await expect(input).toHaveCount(0);
        await frames(page);
        assert.deepEqual(
          await geometry(canvas),
          beforeResponse,
          "Closing command entry shifted the active map",
        );
      }
      if (test.scenario.startsWith("history")) {
        release();
        await expect(liveReason).toHaveText(
          reasons[test.condition]!.replaceAll("Map", "マップ"),
        );
        await frames(page);
        row.afterResponse = await geometry(canvas);
        if (
          JSON.stringify(row.afterResponse) !== JSON.stringify(beforeResponse)
        )
          row.errors.push("History response shifted active canvas");
      } else if (test.scenario.startsWith("resize")) {
        await page.setViewportSize({ width: 768, height: 900 });
        await expect
          .poll(() => port.boundingBox().then((b) => b?.width))
          .toBe(768);
        await frames(page);
        row.afterResponse = await geometry(canvas);
        if (moving && beforeFraction < 1) {
          await movePointer(x + dx, y + dy);
          await frames(page);
        }
      }
      if (preset === "video")
        await page.screenshot({ path: join(output, index + "-held.png") });
      if (touch)
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      else await page.mouse.up();
      down = false;
      await frames(page);
      if (
        test.scenario === "edge-still" &&
        JSON.stringify((await geometry(canvas)).scroll) !==
          JSON.stringify(g.scroll)
      )
        row.errors.push("Stationary edge gesture changed internal scroll");
      if (moving) await expect.poll(() => row.writes.length).toBe(1);
      if (test.scenario === "save-rejected") {
        await expect(board.locator(".canvas-feedback")).toHaveText(
          /概念の位置を保存できませんでした/,
        );
        await expect(board.locator(".map-editor-save-status")).toHaveText(
          "移動は未反映",
        );
        await expect
          .poll(() =>
            target.evaluate((e) => [
              parseFloat((e as HTMLElement).style.left),
              parseFloat((e as HTMLElement).style.top),
            ]),
          )
          .toEqual(row.expected);
      } else if (row.writes.length)
        await expect
          .poll(() => [expectedNode.positionX, expectedNode.positionY])
          .toEqual([row.writes[0].x, row.writes[0].y]);
      const close = board.getByRole("button", {
        name: /編集欄を閉じる|編集を閉じる/,
      });
      if (await close.count()) await close.click();
      if (test.scenario !== "save-rejected")
        await expect(board.locator(".map-editor-save-status")).toHaveText(
          "保存済み",
        );
      row.saved = [expectedNode.positionX, expectedNode.positionY];
      row.afterGesture = await geometry(canvas);
      row.display = await target.evaluate((e) => [
        parseFloat((e as HTMLElement).style.left),
        parseFloat((e as HTMLElement).style.top),
      ]);
      if (
        JSON.stringify(row.saved) !== JSON.stringify(row.expected) ||
        JSON.stringify(row.display) !== JSON.stringify(row.expected)
      )
        row.errors.push("Unexpected displayed or persisted position");
      if (row.writes.length !== (moving ? 1 : 0))
        row.errors.push("Unexpected position PATCH count");
      const expectedRequest =
        test.scenario === "save-rejected"
          ? [row.start[0] + 40, row.start[1] + 40]
          : row.expected;
      if (
        row.writes.length &&
        JSON.stringify([row.writes[0].x, row.writes[0].y]) !==
          JSON.stringify(expectedRequest)
      )
        row.errors.push("Unexpected PATCH coordinate");
      const expectedGraph = JSON.parse(startGraph);
      if (moving && test.scenario !== "save-rejected") {
        expectedGraph.concepts[0].positionX = row.expected[0];
        expectedGraph.concepts[0].positionY = row.expected[1];
        // The synthetic fixture assigns the request body directly to the concept.
        // Account for its client timestamp while comparing the entire remaining graph.
        const positionRequests = fixture.requests
          .slice(requestBoundary)
          .filter(
            (q) =>
              q.method === "PATCH" &&
              q.path === "/api/concepts/" + expectedNode.id + "/position",
          );
        assert.equal(positionRequests.length, 1);
        const body = positionRequests[0].body as {
          clientTimestamp: string;
          positionX: number;
          positionY: number;
        };
        assert.deepEqual(Object.keys(body).sort(), [
          "clientTimestamp",
          "positionX",
          "positionY",
        ]);
        assert.ok(Number.isFinite(Date.parse(body.clientTimestamp)));
        expectedGraph.concepts[0].clientTimestamp = body.clientTimestamp;
      }
      if (JSON.stringify(fixture.map) !== JSON.stringify(expectedGraph))
        row.errors.push("Gesture changed graph beyond intended position");
      await page.screenshot({ path: join(output, index + "-after.png") });
      const reloaded = await fixture.open();
      const node = reloaded.locator(
        '[data-concept-id="' + expectedNode.id + '"]',
      );
      row.reloaded = await node.evaluate((e) => [
        parseFloat((e as HTMLElement).style.left),
        parseFloat((e as HTMLElement).style.top),
      ]);
      if (JSON.stringify(row.reloaded) !== JSON.stringify(row.expected))
        row.errors.push("Reload position mismatch");
    } catch (error) {
      row.errors.push(String(error));
      await page
        .screenshot({ path: join(output, index + "-error.png") })
        .catch(() => undefined);
    } finally {
      release();
      if (down) {
        if (touch)
          await touch
            .send("Input.dispatchTouchEvent", {
              type: "touchCancel",
              touchPoints: [],
            })
            .catch(() => undefined);
        else await page.mouse.up().catch(() => undefined);
      }
      await touch?.detach();
      await page.close();
      await writeFile(
        join(output, "results.json"),
        JSON.stringify(rows, null, 2),
      );
      console.log(
        test.mode,
        test.run,
        test.scenario,
        test.pointerKind ?? "mouse",
        row.errors.length ? row.errors.join(" | ") : "PASS",
      );
    }
  }
  assert.equal(rows.length, tests.length);
  assert.ok(
    rows.every((row) => row.errors.length === 0),
    "All coordinate cases must pass",
  );
} finally {
  await browser?.close();
  await server.close();
  await writeFile(join(output, "results.json"), JSON.stringify(rows, null, 2));
}
