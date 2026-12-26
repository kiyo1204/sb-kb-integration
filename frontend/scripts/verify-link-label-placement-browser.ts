import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Browser, type Page, type Locator } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import {
  selectFixture,
  setup,
  zoomTo,
  type Mode,
} from "./link-label-placement-fixture";

const output = process.env.LINK_LABEL_OUTPUT;
assert.ok(
  output && isAbsolute(output),
  "LINK_LABEL_OUTPUT must be a new absolute directory",
);
await mkdir(output);
const server = await createServer({
  root: process.cwd(),
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0 },
});
let browser: Browser | undefined;
const results: Record<string, unknown>[] = [];
const hash = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");

async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function read(canvas: Locator) {
  return canvas.evaluate((surface) => {
    const nodes = Array.from(
      surface.querySelectorAll<HTMLElement>(":scope > .concept-node"),
    ).map((el) => ({
      id: el.dataset.conceptId!,
      x: Number.parseFloat(el.style.left),
      y: Number.parseFloat(el.style.top),
      width: el.offsetWidth,
      height: el.offsetHeight,
      label: el.querySelector("h3")?.textContent,
      font: Number.parseFloat(
        getComputedStyle(el.querySelector("h3") ?? el).fontSize,
      ),
    }));
    const links = Array.from(
      surface.querySelectorAll<HTMLElement>(
        ":scope > .link-connector:not(.is-temporary):not(.is-reconnecting)",
      ),
    ).map((el) => ({
      id: el.dataset.connectorId!,
      x: Number.parseFloat(el.style.left),
      y: Number.parseFloat(el.style.top),
      width: el.offsetWidth,
      height: el.offsetHeight,
      label: el.querySelector(".link-connector-label")?.textContent,
    }));
    const paths = Array.from(
      surface.querySelectorAll<SVGGElement>(":scope > .concept-edges > g"),
    ).flatMap((group) => {
      const hit = group.querySelector<SVGPathElement>(
        ".concept-edge-hit-target",
      );
      const lines = Array.from(
        group.querySelectorAll<SVGPathElement>(".concept-edge-path"),
      );
      if (!hit || lines.length !== 2) return [];
      const hitD = hit.getAttribute("d") ?? "";
      const a = lines[0].getAttribute("d") ?? "",
        b = lines[1].getAttribute("d") ?? "";
      const points = (str: string) =>
        (str.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) ?? []).map(Number);
      const pa = points(a),
        pb = points(b);
      return [
        {
          id: hit.getAttribute("aria-label")?.match(/^リンク ([^:]+):/)?.[1],
          equal:
            JSON.stringify(points(hitD)) ===
            JSON.stringify(pa.concat(pb.slice(2))),
          arrow: Boolean(lines[1].getAttribute("marker-end")),
        },
      ];
    });
    return {
      nodes,
      links,
      paths,
      overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
    };
  });
}
type View = Awaited<ReturnType<typeof read>>;
const points = (v: View) => v.links.map((l) => [l.id, l.x, l.y]);
const nodePoints = (v: View) =>
  v.nodes.map((n) => [n.id, n.x, n.y, n.label, n.font]);
function currentLink(v: View, id: string) {
  const link = v.links.find((l) => l.id === id);
  assert.ok(link);
  return link;
}
function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: typeof a,
) {
  return (
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  );
}
function linkRect(l: View["links"][number]) {
  return {
    x: l.x - l.width / 2,
    y: l.y - l.height / 2,
    width: l.width,
    height: l.height,
  };
}
async function reachable(loc: Locator) {
  await loc.scrollIntoViewIfNeeded();
  const p = await loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (const xFraction of [0.5, 0.2, 0.8])
      for (const yFraction of [0.5, 0.2, 0.8]) {
        const x = r.left + r.width * xFraction,
          y = r.top + r.height * yFraction;
        const hit = document.elementFromPoint(x, y);
        if (hit && el.contains(hit)) return { x, y };
      }
    return null;
  });
  assert.ok(p, "target must have an actually reachable point");
  return p;
}
async function dragBetween(page: Page, source: Locator, target: Locator) {
  const a = await reachable(source);
  const b = await reachable(target);
  // Both must still be in the same visible scrollport after locating the target.
  assert.ok(
    await source.evaluate(
      (el, p) => el.contains(document.elementFromPoint(p.x, p.y)),
      a,
    ),
  );
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.mouse.up();
}

try {
  await server.listen();
  const base = server.resolvedUrls!.local[0]!;
  browser = await chromium.launch({
    channel: "chromium",
    headless: true,
    args: ["--disable-background-networking"],
  });
  const withPage = async (
    name: string,
    width: number,
    fn: (page: Page) => Promise<Record<string, unknown>>,
  ) => {
    const context = await browser!.newContext({
      viewport: { width, height: width <= 390 ? 844 : 1000 },
      ...(name === "operations" && process.env.LINK_LABEL_RECORD_VIDEO === "1"
        ? {
            recordVideo: {
              dir: join(output, "video"),
              size: { width: 1024, height: 700 },
            },
          }
        : {}),
    });
    await context.route("**/*", (route) =>
      route.request().url().startsWith(base) ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    if (name === "operations") {
      // Track native observers and only the window pointer handlers used by
      // connector dragging. Implementations delegate to the original APIs.
      await page.addInitScript({
        content: `(() => {
        const Native = window.ResizeObserver;
        const active = new Map();
        let loopErrors = 0;
        window.ResizeObserver = class extends Native {
          observe(target, options) {
            super.observe(target, options);
            const targets = active.get(this) || new Set();
            targets.add(target);
            active.set(this, targets);
          }
          unobserve(target) {
            super.unobserve(target);
            const targets = active.get(this);
            if (targets) { targets.delete(target); if (!targets.size) active.delete(this); }
          }
          disconnect() {
            super.disconnect();
            active.delete(this);
          }
        };
        const pointerTypes = new Set(["pointermove", "pointerup", "pointercancel"]);
        const handlers = new Map();
        const handlerIds = new WeakMap();
        const handlerOwners = new WeakMap();
        let nextHandlerId = 1;
        const add = window.addEventListener.bind(window);
        const remove = window.removeEventListener.bind(window);
        window.addEventListener = function(type, listener, options) {
          add(type, listener, options);
          if (pointerTypes.has(type) && listener) {
            const set = handlers.get(type) || new Set();
            set.add(listener);
            if (!handlerIds.has(listener)) handlerIds.set(listener, nextHandlerId++);
            const stack = new Error().stack || '';
            handlerOwners.set(listener, stack.includes('/src/LearnerMapControls.tsx') ? 'HistoryReason' : 'other');
            handlers.set(type, set);
          }
        };
        window.removeEventListener = function(type, listener, options) {
          remove(type, listener, options);
          handlers.get(type)?.delete(listener);
        };
        add("error", event => { if (/ResizeObserver loop/i.test(event.message)) loopErrors++; });
        window.__item28Lifecycle = () => {
          const targets = [...active.values()].flatMap(set => [...set]);
          return { observed: targets.length, detached: targets.filter(target => !target.isConnected).length,
            pointerHandlers: [...handlers.values()].reduce((n,set) => n + set.size,0),
            pointerDetails: [...handlers.entries()].flatMap(([type,set]) => [...set].map(listener => ({type,id:handlerIds.get(listener),owner:handlerOwners.get(listener)}))).sort((a,b) => a.id-b.id || a.type.localeCompare(b.type)), loopErrors };
        };
      })();`,
      });
    }
    const started = performance.now();
    try {
      const evidence = await fn(page);
      results.push({
        name,
        width,
        elapsedMs: performance.now() - started,
        ...evidence,
      });
      console.log(name, "PASS");
    } finally {
      await context.close();
      await writeFile(
        join(output, "results.json"),
        JSON.stringify(results, null, 2),
      );
    }
  };

  selectFixture("focused");
  await withPage("operations", 1920, async (page) => {
    const f = await setup(page, base, "INTEGRATION", 5);
    const canvas = await f.open();
    const autoId = f.map.links[0].id,
      fixedId = f.map.links[1].id,
      movedId = f.map.concepts[2].id;
    await expect
      .poll(async () => {
        const v = await read(canvas);
        const n = v.nodes.find((n) => n.id === movedId)!;
        return overlap(n, linkRect(currentLink(v, autoId)));
      })
      .toBe(0);
    await settle(page);
    const original = await read(canvas),
      originalHash = hash(f.map),
      requestsBefore = f.requests.length;
    const lifecycle = () =>
      page.evaluate(() =>
        (
          window as unknown as {
            __item28Lifecycle: () => {
              observed: number;
              detached: number;
              pointerHandlers: number;
              pointerDetails: { type: string; id: number; owner: string }[];
              loopErrors: number;
            };
          }
        ).__item28Lifecycle(),
      );
    const beforeLifecycle = await lifecycle();
    assert.equal(beforeLifecycle.detached, 0);
    const fixed = currentLink(original, fixedId);
    assert.equal(fixed.x, 440);
    assert.equal(fixed.y, 260);
    assert.ok(
      original.paths.find((p) => p.id === autoId)?.equal,
      "adjusted label hit path follows the visible line",
    );
    assert.ok(original.paths.every((p) => p.arrow));
    assert.ok(f.map.links[0].labelPositionX === undefined);
    await page.screenshot({
      path: join(output, "initial.jpg"),
      type: "jpeg",
      quality: 84,
    });
    await zoomTo(canvas, 0.8);
    await zoomTo(canvas, 1.2);
    await zoomTo(canvas, 1);
    await settle(page);
    assert.deepEqual(points(await read(canvas)), points(original));
    assert.equal(hash(f.map), originalHash);
    assert.equal(f.requests.length, requestsBefore);

    // Pointer cancellation must leave the undefined saved position unchanged.
    const label = canvas.locator(
      `[data-connector-id="${autoId}"] .link-connector-label`,
    );
    const p = await reachable(label);
    await page.evaluate(() =>
      window.addEventListener(
        "pointerdown",
        (ev) => {
          (window as unknown as { item28Pointer: number }).item28Pointer =
            ev.pointerId;
        },
        { once: true, capture: true },
      ),
    );
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(p.x + 22, p.y + 18, { steps: 5 });
    await page.evaluate(() =>
      window.dispatchEvent(
        new PointerEvent("pointercancel", {
          pointerId: (window as unknown as { item28Pointer: number })
            .item28Pointer,
        }),
      ),
    );
    await page.mouse.up();
    assert.equal(
      (await lifecycle()).pointerHandlers,
      beforeLifecycle.pointerHandlers,
    );
    await expect
      .poll(async () => points(await read(canvas)))
      .toEqual(points(original));
    assert.equal(f.requests.length, requestsBefore);
    assert.equal(hash(f.map), originalHash);

    const node = canvas.locator(`[data-concept-id="${movedId}"]`);
    const start = await reachable(node);
    const beforeDrag = await read(canvas);
    const priorNode = f.map.concepts[2];
    const oldX = priorNode.positionX,
      oldY = priorNode.positionY;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 40, start.y + 40, { steps: 20 });
    assert.deepEqual(
      points(await read(canvas)),
      points(beforeDrag),
      "other relations remain fixed during node drag",
    );
    await page.mouse.up();
    await expect
      .poll(() => [f.map.concepts[2].positionX, f.map.concepts[2].positionY])
      .toEqual([oldX + 40, oldY + 40]);
    await expect(canvas.locator(`[data-concept-id="${movedId}"]`)).toHaveCSS(
      "left",
      oldX + 40 + "px",
    );
    // A selected node/link may keep its editor open after a successful position save.
    const closeEditor = page.getByRole("button", { name: "編集欄を閉じる" });
    if (await closeEditor.isVisible()) await closeEditor.click();
    await expect(page.locator(".map-editor-save-status")).toHaveText(
      "保存済み",
    );
    await settle(page);
    const afterNode = await read(canvas);
    assert.equal(currentLink(afterNode, fixedId).x, fixed.x);
    assert.equal(currentLink(afterNode, fixedId).y, fixed.y);
    assert.equal(
      f.requests.filter(
        (r) => r.path === "/api/concepts/" + movedId + "/position",
      ).length,
      1,
    );
    assert.equal(f.map.links[0].labelPositionX, undefined);
    const beforeManual = currentLink(afterNode, autoId);
    const target = await reachable(label);
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await page.mouse.move(target.x + 25, target.y + 20, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(() => f.map.links[0].labelPositionX)
      .toBeCloseTo(beforeManual.x + 25, 0);
    if (await closeEditor.isVisible()) await closeEditor.click();
    await expect(page.locator(".map-editor-save-status")).toHaveText(
      "保存済み",
    );
    await settle(page);
    const saved = {
      x: f.map.links[0].labelPositionX!,
      y: f.map.links[0].labelPositionY!,
    };
    assert.equal(
      f.requests.filter((r) => r.path === "/api/links/" + autoId + "/position")
        .length,
      1,
    );
    const afterDragLifecycle = await lifecycle();
    assert.equal(afterDragLifecycle.detached, 0);
    assert.equal(afterDragLifecycle.loopErrors, 0);
    assert.equal(
      afterDragLifecycle.pointerHandlers,
      beforeLifecycle.pointerHandlers,
    );
    await f.open();
    await settle(page);
    const afterReload = currentLink(await read(canvas), autoId);
    assert.ok(
      Math.abs(afterReload.x - saved.x) < 0.1 &&
        Math.abs(afterReload.y - saved.y) < 0.1,
    );
    await page.screenshot({
      path: join(output, "manual-after-reload.jpg"),
      type: "jpeg",
      quality: 84,
    });
    const leaveMap = page.getByRole("link", { name: /セッション画面へ戻る/ });
    // HistoryReason owns two map-only listeners which must be removed on exit.
    const beforeLeaveLifecycle = await lifecycle();
    assert.equal(
      beforeLeaveLifecycle.pointerHandlers,
      beforeLifecycle.pointerHandlers,
    );
    const historyHandlers = beforeLeaveLifecycle.pointerDetails.filter(
      (entry) => entry.owner === "HistoryReason",
    );
    assert.deepEqual(
      historyHandlers.map((entry) => entry.type).sort(),
      ["pointercancel", "pointerup"],
    );
    const retainedHandlers = beforeLeaveLifecycle.pointerDetails.filter(
      (entry) => entry.owner !== "HistoryReason",
    );
    await leaveMap.click();
    await page.waitForURL((url) => url.pathname.startsWith("/sessions/"));
    await expect.poll(async () => (await lifecycle()).detached).toBe(0);
    const afterLeaveLifecycle = await lifecycle();
    assert.equal(afterLeaveLifecycle.loopErrors, 0);
    assert.deepEqual(
      afterLeaveLifecycle.pointerDetails,
      retainedHandlers,
      "Only the two HistoryReason handlers are removed on map exit",
    );
    assert.equal(
      afterLeaveLifecycle.pointerHandlers,
      beforeLifecycle.pointerHandlers - historyHandlers.length,
    );
    assert.equal(
      afterLeaveLifecycle.pointerDetails.filter((entry) => entry.owner === "HistoryReason").length,
      0,
    );
    console.log(
      "map-exit pointer handlers",
      JSON.stringify({ beforeLeaveLifecycle, afterLeaveLifecycle }),
    );
    return {
      lifecycle: {
        before: beforeLifecycle,
        afterDrag: afterDragLifecycle,
        beforeLeave: beforeLeaveLifecycle,
        afterLeave: afterLeaveLifecycle,
      },
      nonGetDuringDisplay: 0,
      nodeSave: 1,
      linkSave: 1,
      cancelRestored: true,
      explicitReload: true,
      initial: points(original),
      afterNode: points(afterNode),
      saved,
    };
  });

  // Display-only checks for all learner canvas kinds and the historical direct view.
  const modes: Mode[] = [
    "PRIOR",
    "KB",
    "INTEGRATION",
    "practice-SB",
    "practice-KB",
    "practice-INTEGRATION",
    "submitted",
  ];
  for (const mode of modes) {
    selectFixture(mode.startsWith("practice") ? "dense" : "geometry");
    await withPage("display-" + mode, 1366, async (page) => {
      const f = await setup(
        page,
        base,
        mode,
        mode.startsWith("practice") ? 6 : 8,
        mode.startsWith("practice"),
      );
      const canvas = await f.open();
      await settle(page);
      const before = await read(canvas),
        requests = f.requests.length,
        original = hash(f.map);
      const practiceBefore = f.practice
        ? await page.evaluate(
            (key) => sessionStorage.getItem(key),
            f.practiceKey,
          )
        : null;
      if (mode !== "submitted") {
        await zoomTo(canvas, 0.8);
        await zoomTo(canvas, 1);
        await settle(page);
      }
      const after = await read(canvas);
      assert.deepEqual(nodePoints(after), nodePoints(before));
      assert.deepEqual(points(after), points(before));
      assert.equal(after.overflow, 0);
      assert.equal(f.requests.length, requests);
      assert.equal(hash(f.map), original);
      if (f.practice)
        assert.equal(
          await page.evaluate(
            (key) => sessionStorage.getItem(key),
            f.practiceKey,
          ),
          practiceBefore,
        );
      else
        for (const link of f.map.links)
          if (typeof link.labelPositionX === "number") {
            const displayed = currentLink(after, link.id);
            assert.equal(displayed.x, link.labelPositionX);
            assert.equal(displayed.y, link.labelPositionY);
          }
      return {
        nodes: after.nodes.length,
        links: after.links.length,
        writes: 0,
      };
    });
  }

  // Reconnection in a practice map: an automatic display center must never be
  // turned into a saved position solely by reconnecting its endpoints.
  selectFixture("focused");
  for (const mode of ["practice-SB", "practice-INTEGRATION"] as const) {
    await withPage("reconnect-" + mode, 1920, async (page) => {
      const f = await setup(page, base, mode, 5);
      const canvas = await f.open();
      const link = f.fixture.links[0];
      assert.equal(link.labelPositionX, undefined);
      await expect
        .poll(async () => {
          const v = await read(canvas);
          return overlap(v.nodes[2], linkRect(currentLink(v, link.id)));
        })
        .toBe(0);
      // The integration editor has a shorter viewport than SB. Both real drag
      // endpoints must fit without scrolling the source out of reach.
      await zoomTo(canvas, mode === "practice-INTEGRATION" ? 0.5 : 0.8);
      await settle(page);
      const visibleLink = canvas.locator(
        `[data-connector-id="${link.id}"] .link-connector-label`,
      );
      await visibleLink.dblclick();
      const draft = canvas.locator(
        `[data-connector-id="${link.id}"].is-reconnecting`,
      );
      await expect(draft).toBeVisible();
      const target = f.fixture.concepts[3].id;
      const source = f.fixture.concepts[0].id;
      await dragBetween(
        page,
        draft.locator(".link-connector-handle.is-source"),
        canvas.locator(`[data-concept-id="${source}"]`),
      );
      await expect(
        draft.locator(".link-connector-handle.is-source"),
      ).toHaveClass(/is-connected/);
      await dragBetween(
        page,
        draft.locator(".link-connector-handle.is-target"),
        canvas.locator(`[data-concept-id="${target}"]`),
      );
      await expect(draft).toHaveCount(0);
      const saved = await page.evaluate(
        ({ key, id }) => {
          const item = JSON.parse(sessionStorage.getItem(key)!);
          return item.value.links.find((l: { id: string }) => l.id === id);
        },
        { key: f.practiceKey, id: link.id },
      );
      assert.equal(saved.sourceConceptId, source);
      assert.equal(saved.targetConceptId, target);
      assert.equal(saved.labelPositionX, undefined);
      assert.equal(saved.labelPositionY, undefined);
      return { targetChanged: true, automaticPositionNotSaved: true };
    });
  }
  selectFixture("focused");
  await withPage("manual-at-node-center", 1920, async (page) => {
    const f = await setup(page, base, "INTEGRATION", 5);
    const node = f.map.concepts[0];
    const link = f.map.links[1];
    const boardNodeWidth = 168;
    const boardNodeHeight = 72;
    link.labelPositionX = node.positionX + boardNodeWidth / 2;
    link.labelPositionY = node.positionY + boardNodeHeight / 2;
    const saved = hash(f.map);
    const canvas = await f.open();
    await settle(page);
    const view = await read(canvas);
    const actualNode = view.nodes.find((n) => n.id === node.id)!;
    assert.equal(actualNode.width, boardNodeWidth);
    assert.equal(actualNode.height, boardNodeHeight);
    const displayed = currentLink(view, link.id);
    assert.equal(displayed.x, link.labelPositionX);
    assert.equal(displayed.y, link.labelPositionY);
    assert.ok(
      await canvas.evaluate((surface) =>
        [
          ...surface.querySelectorAll(
            ".concept-edge-path, .concept-edge-hit-target",
          ),
        ].every((path) => !/NaN|Infinity/.test(path.getAttribute("d") ?? "")),
      ),
    );
    assert.equal(hash(f.map), saved);
    assert.equal(
      f.requests.filter((r) => /^\/api\/(maps|concepts|links)\//.test(r.path))
        .length,
      0,
    );
    return { explicitCenterPreserved: true, finitePaths: true, writes: 0 };
  });
  assert.equal(results.length, 11);
  assert.equal(new Set(results.map((r) => r.name)).size, results.length);
  console.log("Link label placement browser: 11/11 PASS");
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
