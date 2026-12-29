import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright";
import { expect } from "playwright/test";

type Variant = "original" | "extended" | "reference";
export const referenceLabel = "水分を取り込んで根から葉へ少しずつ運ぶ".repeat(
  5,
);
type Point = { x: number; y: number };
type Setup = {
  out: string;
  context: BrowserContext;
  settings: Page;
  stable: (page: Page) => Promise<void>;
  measure: (page: Page) => Promise<unknown>;
  unexpectedWrites: string[];
  open: (page: Page, variant: Variant, rehearsal: boolean) => Promise<void>;
};

async function geometry(target: Locator) {
  return target.evaluate((element) => {
    const r = element.getBoundingClientRect();
    let clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const parents = [];
    let paletteScroller: Element | null = null;
    for (let p = element.parentElement; p; p = p.parentElement) {
      const css = getComputedStyle(p);
      const b = p.getBoundingClientRect();
      const pane = {
        left: b.left + p.clientLeft,
        top: b.top + p.clientTop,
        right: b.left + p.clientLeft + p.clientWidth,
        bottom: b.top + p.clientTop + p.clientHeight,
      };
      const xClip = /auto|scroll|hidden|clip/.test(css.overflowX);
      const yClip = /auto|scroll|hidden|clip/.test(css.overflowY);
      if (yClip && p.matches(".kit-palette-groups,.canvas-palette-slot"))
        paletteScroller ??= p;
      if (xClip || yClip) {
        parents.push({
          pane,
          name: p.className,
          xClip,
          yClip,
          scrollTop: p.scrollTop,
          scrollMax: p.scrollHeight - p.clientHeight,
        });
        clip = {
          left: xClip ? Math.max(clip.left, pane.left) : clip.left,
          right: xClip ? Math.min(clip.right, pane.right) : clip.right,
          top: yClip ? Math.max(clip.top, pane.top) : clip.top,
          bottom: yClip ? Math.min(clip.bottom, pane.bottom) : clip.bottom,
        };
      }
      if (css.position === "fixed") break;
    }
    const contains = (x: number, y: number) =>
      element.contains(document.elementFromPoint(x, y));
    const center = { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    const inside =
      r.width > 4 &&
      r.height > 4 &&
      r.left >= clip.left - 0.6 &&
      r.top >= clip.top - 0.6 &&
      r.bottom <= clip.bottom + 0.6 &&
      r.right <= clip.right + 0.6;
    const hit =
      inside &&
      [r.left + 4, center.x, r.right - 4].every((x) =>
        [r.top + 4, center.y, r.bottom - 4].every((y) => contains(x, y)),
      );
    // Find the largest uncovered band when an older layout has overlays inside the viewport.
    let openBand: { top: number; bottom: number } | null = null;
    if (!hit && paletteScroller && element.matches(".kit-palette-part")) {
      const xs = [r.left + 4, center.x, r.right - 4];
      let start: number | null = null;
      for (let y = clip.top + 2; y <= clip.bottom + 3; y += 3) {
        const clear =
          y <= clip.bottom &&
          xs.every((x) =>
            paletteScroller.contains(document.elementFromPoint(x, y)),
          );
        if (clear) {
          start ??= y;
        } else if (start !== null) {
          if (y - start > (openBand ? openBand.bottom - openBand.top : 0))
            openBand = { top: start, bottom: y - 1 };
          start = null;
        }
      }
    }
    const labels = element.matches(".kit-palette-part")
      ? Array.from(element.querySelectorAll(":scope > :is(span,small)"))
      : [element];
    const lines = labels.flatMap((label) => {
      const text = document.createRange();
      text.selectNodeContents(label);
      return Array.from(text.getClientRects())
        .filter((b) => b.width > 0 && b.height > 0)
        .map((b) => ({ x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 }));
    });
    return {
      rect: r.toJSON(),
      clip,
      parents,
      openBand,
      inside,
      hit,
      center,
      centerHit: contains(center.x, center.y),
      blocker:
        document.elementFromPoint(center.x, center.y)?.getAttribute("class") ??
        null,
      text: element.textContent?.trim(),
      lines: lines.length,
      labelVisible: lines.length > 0 && lines.every((p) => contains(p.x, p.y)),
    };
  });
}

// Find a point where a real wheel event reaches this scroll container.
async function wheelPoint(scroller: Locator) {
  return scroller.evaluate((element) => {
    const r = element.getBoundingClientRect();
    if (
      !(element instanceof HTMLElement) ||
      element.scrollHeight <= element.clientHeight + 1
    )
      return null;
    const candidates = [];
    for (const iy of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      for (const ix of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        const x = r.left + r.width * ix,
          y = r.top + r.height * iy;
        const hit = document.elementFromPoint(x, y);
        if (!hit || !element.contains(hit)) continue;
        let nested = false;
        for (
          let p: Element | null = hit;
          p && p !== element;
          p = p.parentElement
        ) {
          if (
            /auto|scroll/.test(getComputedStyle(p).overflowY) &&
            p.scrollHeight > p.clientHeight + 1
          )
            nested = true;
        }
        candidates.push({ x, y, nested });
      }
    }
    return candidates.find((p) => !p.nested) ?? candidates[0] ?? null;
  });
}

async function reveal(
  page: Page,
  target: Locator,
  panes: Locator[],
  stable: Setup["stable"],
) {
  const moves: { pane: number; delta: number; from: number; to: number }[] = [];
  for (let attempt = 0; attempt < 8; attempt++) {
    const g = await geometry(target);
    if (g.hit) break;
    let moved = false;
    for (const [index, pane] of panes.entries()) {
      const p = await wheelPoint(pane);
      if (!p) continue;
      const box = await geometry(pane);
      const intersects = g.clip.bottom > g.clip.top;
      const top = intersects
        ? g.clip.top
        : Math.max(box.rect.top, box.clip.top);
      const bottom = intersects
        ? g.clip.bottom
        : Math.min(box.rect.bottom, box.clip.bottom);
      const destination =
        g.openBand && g.openBand.bottom - g.openBand.top >= g.rect.height - 4
          ? (g.openBand.top + g.openBand.bottom) / 2
          : (top + bottom) / 2;
      let delta = Math.round(g.center.y - destination);
      if (Math.abs(delta) < 2) delta = attempt % 2 === 0 ? 12 : -12;
      if (!delta) continue;
      const position = await pane.evaluate((e) => ({
        top: e.scrollTop,
        max: e.scrollHeight - e.clientHeight,
      }));
      if (
        (delta < 0 && position.top <= 0) ||
        (delta > 0 && position.top >= position.max - 1)
      )
        continue;
      await page.mouse.move(p.x, p.y);
      await page.mouse.wheel(
        0,
        delta * (await page.evaluate(() => devicePixelRatio)),
      );
      await page
        .waitForFunction(
          ([name, top]) =>
            Array.from(document.querySelectorAll("." + name)).some(
              (el) =>
                el.scrollTop !== top && el.getBoundingClientRect().height > 0,
            ),
          [await pane.evaluate((e) => e.classList[0]), position.top] as const,
          { timeout: 300 },
        )
        .catch(() => {});
      await stable(page);
      const current = await pane.evaluate((e) => e.scrollTop);
      moves.push({ pane: index, delta, from: position.top, to: current });
      if (current !== position.top) {
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  return { ...(await geometry(target)), moves };
}

async function canvasGeometry(page: Page) {
  return page
    .locator(".learner-board .concept-canvas-viewport")
    .evaluate((el) => {
      const surface = el.querySelector<HTMLElement>(".concept-canvas")!;
      const background = surface.getBoundingClientRect();
      return {
        viewport: el.getBoundingClientRect().toJSON(),
        offsets: [el.scrollLeft, el.scrollTop],
        logical: [surface.offsetWidth, surface.offsetHeight],
        visible: [background.width, background.height],
        positions: Array.from(
          surface.querySelectorAll<HTMLElement>(".concept-node"),
        ).map((n) => [
          n.dataset.conceptId,
          n.style.left,
          n.style.top,
          n.offsetWidth,
        ]),
      };
    });
}

async function dragDevices(
  page: Page,
  part: Locator,
  target: Point,
  devices: boolean,
) {
  const source = (await geometry(part)).center;
  await page.evaluate(() => {
    const data = { mouse: false, touch: false, pen: false };
    (window as Window & { paletteDrag?: typeof data }).paletteDrag = data;
    document.addEventListener("dragstart", (event) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(".kit-palette-part")
      ) {
        data.mouse = Boolean(event.dataTransfer?.types.length);
      }
    });
    document.addEventListener("gotpointercapture", (event) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(".kit-palette-part") &&
        (event.pointerType === "touch" || event.pointerType === "pen")
      )
        data[event.pointerType] = true;
    });
  });
  await page.mouse.move(source.x, source.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 7 });
  await page.keyboard.press("Escape");
  await page.mouse.move(source.x, source.y);
  await page.mouse.up();
  if (devices) {
    const cdp = await page.context().newCDPSession(page);
    const position = (point: Point) => ({ x: point.x, y: point.y, id: 1 });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [position(source)],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [position(target)],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [position(source)],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.send("Input.dispatchMouseEvent", {
      ...source,
      type: "mousePressed",
      pointerType: "pen",
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      ...target,
      type: "mouseMoved",
      pointerType: "pen",
      buttons: 1,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      ...source,
      type: "mouseMoved",
      pointerType: "pen",
      buttons: 1,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      ...source,
      type: "mouseReleased",
      pointerType: "pen",
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await cdp.detach();
  }
  return page.evaluate(() => {
    const drag = (
      window as Window & {
        paletteDrag?: { mouse: boolean; touch: boolean; pen: boolean };
      }
    ).paletteDrag;
    if (!drag) throw new Error("Palette drag evidence is unavailable");
    return drag;
  });
}

// Use the board's existing horizontal strips to reach their offscreen controls.
async function testControlStrip(
  page: Page,
  control: Locator,
  stable: Setup["stable"],
) {
  const label =
    (await control.getAttribute("aria-label")) ?? (await control.innerText());
  const before = await geometry(control);
  const moves: { x: number; y: number; delta: number }[] = [];
  for (
    let attempt = 0;
    attempt < 4 && !(await geometry(control)).hit;
    attempt++
  ) {
    const action = await control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (
          !/auto|scroll/.test(getComputedStyle(p).overflowX) ||
          p.scrollWidth <= p.clientWidth + 1
        )
          continue;
        const b = p.getBoundingClientRect();
        const left = Math.max(0, b.left),
          right = Math.min(innerWidth, b.right);
        const y = Math.max(
          0,
          Math.min(innerHeight - 4, (b.top + b.bottom) / 2),
        );
        for (const x of [left + 6, (left + right) / 2, right - 6]) {
          const delta = Math.round((r.left + r.right - left - right) / 2);
          if (
            p.contains(document.elementFromPoint(x, y)) &&
            ((delta < -1 && p.scrollLeft > 1) ||
              (delta > 1 && p.scrollLeft < p.scrollWidth - p.clientWidth - 1))
          )
            return { x, y, delta };
        }
      }
      return null;
    });
    if (!action) break;
    await page.mouse.move(action.x, action.y);
    await page.mouse.wheel(
      action.delta * (await page.evaluate(() => devicePixelRatio)),
      0,
    );
    await stable(page);
    moves.push(action);
  }
  const after = await geometry(control);
  return { label, before: before.hit, after: after.hit, moves };
}

async function verifyReferenceText(
  page: Page,
  palette: Locator,
  part: Locator,
  stable: Setup["stable"],
) {
  const label = part.locator("span");
  assert.equal(referenceLabel.length, 95);
  await expect(label).toHaveText(referenceLabel);

  const seen = new Set<number>();
  let lineCount = 0;
  let scrolls = 0;
  const dpr = await page.evaluate(() => devicePixelRatio);
  for (let attempt = 0; attempt < 16; attempt++) {
    const { clip } = await geometry(part);
    const lines = await label.evaluate((element, visible) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return Array.from(range.getClientRects())
        .filter((rect) => rect.width && rect.height)
        .map((rect) => {
          const fullyClippedIn =
            rect.left >= visible.left - 0.6 &&
            rect.top >= visible.top - 0.6 &&
            rect.right <= visible.right + 0.6 &&
            rect.bottom <= visible.bottom + 0.6;
          return (
            fullyClippedIn &&
            [
              rect.left + 0.5,
              (rect.left + rect.right) / 2,
              rect.right - 0.5,
            ].every((x) =>
              [
                (rect.top + rect.bottom) / 2,
                rect.top + 1,
                rect.bottom - 1,
              ].every((y) => element.contains(document.elementFromPoint(x, y))),
            )
          );
        });
    }, clip);
    lineCount = lines.length;
    lines.forEach((isVisible, index) => {
      if (isVisible) seen.add(index);
    });
    if (seen.size === lineCount && lineCount > 1) break;
    const point = await wheelPoint(palette);
    if (!point) break;
    const previous = await palette.evaluate((e) => e.scrollTop);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(
      0,
      Math.max(36, (clip.bottom - clip.top) * 0.5) * dpr,
    );
    await stable(page);
    if ((await palette.evaluate((e) => e.scrollTop)) === previous) break;
    scrolls++;
  }
  assert.ok(
    scrolls > 0 && lineCount > 1 && seen.size === lineCount,
    `Read ${seen.size}/${lineCount} full text lines with ${scrolls} scroll moves`,
  );
  return {
    characters: referenceLabel.length,
    lineCount,
    visibleLines: [...seen].sort((a, b) => a - b),
    scrolls,
  };
}

export async function verifyPaletteZoom(setup: Setup) {
  const { context, settings, out, stable } = setup;
  const base = [320, 390, 768, 1024, 1280, 1366, 1440, 1920].flatMap((width) =>
    [1, 1.25, 1.5, 2].map((zoom) => ({
      width,
      zoom,
      variant: "original" as Variant,
      rehearsal: false,
    })),
  );
  const extended =
    process.env.KB_PALETTE_EXTENDED === "spot"
      ? base.filter((c) => [320, 390, 1366].includes(c.width) && c.zoom === 2)
      : base;
  const cases =
    process.env.KB_PALETTE_EXTENDED === "off"
      ? base
      : base.concat(
          extended.map((c) => ({ ...c, variant: "extended" as Variant })),
        );
  if (process.env.KB_PALETTE_REFERENCE === "1")
    cases.push({ width: 320, zoom: 2, variant: "reference", rehearsal: false });
  if (process.env.KB_PALETTE_EXTRA === "1") {
    for (const width of [320, 390, 1366])
      cases.push({ width, zoom: 2, variant: "original", rehearsal: true });
  }
  const results: unknown[] = [];
  const failed: string[] = [];
  for (const test of cases) {
    const { width, zoom, variant, rehearsal } = test;
    const key = `${variant}-${width}-${Math.round(zoom * 100)}${rehearsal ? "-rehearsal" : ""}`;
    if (
      process.env.KB_PALETTE_CASES &&
      !process.env.KB_PALETTE_CASES.split(",").includes(key)
    )
      continue;
    const page = await context.newPage();
    try {
      await page.setViewportSize({ width, height: width === 1366 ? 768 : 844 });
      await settings.evaluate(
        (z) => (globalThis as any).chrome.settingsPrivate.setDefaultZoom(z),
        zoom,
      );
      await page.bringToFront();
      await page.waitForFunction(
        ([w, z]) =>
          Math.abs(devicePixelRatio - Number(z)) < 0.03 &&
          Math.abs(innerWidth - Number(w) / Number(z)) < 1.1,
        [width, zoom],
      );
      await setup.open(page, variant, rehearsal);
      const board = page.locator(".learner-board:visible");
      const check = board.getByRole("button", {
        name: "一時提出",
        exact: true,
      });
      const palette = board.locator(".canvas-palette-slot");
      const group = palette.locator(".kit-palette-groups");
      await expect(palette).toBeVisible();
      const initialCanvas = await canvasGeometry(page);
      await check.click();
      const panel = board.locator(".kb-feedback-compact");
      await expect(panel.locator(".kit-feedback-counts")).toHaveText(
        "関係 1/2",
      );
      await stable(page);
      const initial = await setup.measure(page);
      const clear = panel.getByRole("button", { name: "フィードバックを消す" });
      const clearInitial = await geometry(clear);
      if (!process.env.KB_PALETTE_NO_IMAGES)
        await page.screenshot({ path: join(out, key + "-initial.png") });
      const used = palette
        .locator(".kit-palette-part.is-link[data-part-state=使用済み]")
        .last();
      const usedConcept = palette
        .locator(".kit-palette-part.is-concept[data-part-state=使用済み]")
        .last();
      const unused = palette
        .locator(".kit-palette-part.is-link[data-part-state=未使用]")
        .last();
      const before = await geometry(used);
      const visibleConcept = await reveal(
        page,
        usedConcept,
        [group, palette],
        stable,
      );
      let liveZoom = null;
      if (variant === "extended" && width === 1366 && zoom === 2) {
        const views = [];
        for (const factor of [1, 2]) {
          await settings.evaluate(
            (z) => (globalThis as any).chrome.settingsPrivate.setDefaultZoom(z),
            factor,
          );
          await page.bringToFront();
          await page.waitForFunction(
            (z) => Math.abs(devicePixelRatio - z) < 0.03,
            factor,
          );
          await stable(page);
          await expect(panel.locator(".kit-feedback-counts")).toHaveText(
            "関係 1/2",
          );
          const row = await reveal(page, used, [group, palette], stable);
          assert.ok(
            row.hit && row.labelVisible,
            `Used relation is reachable after live zoom to ${factor}`,
          );
          views.push({ zoom: factor, row });
        }
        liveZoom = views;
      }
      const visibleUsed = await reveal(page, used, [group, palette], stable);
      if (!process.env.KB_PALETTE_NO_IMAGES)
        await page.screenshot({ path: join(out, key + "-palette.png") });
      let extra: unknown = null;
      let extendedOk = variant === "original";
      if (variant === "reference") {
        const search = palette.getByRole("searchbox");
        await search.fill("少しずつ運ぶ");
        await expect(palette.locator(".kit-palette-part.is-link")).toHaveCount(
          1,
        );
        extra = await verifyReferenceText(page, palette, unused, stable);
        await expect(panel.locator(".kit-feedback-counts")).toHaveText(
          "関係 1/2",
        );
        await search.fill("");
        extendedOk = true;
      }
      if (variant === "extended") {
        const lastConcept = palette
          .locator(".kit-palette-part.is-concept[data-part-state=未使用]")
          .last();
        const visibleUnusedConcept = await reveal(
          page,
          lastConcept,
          [group, palette],
          stable,
        );
        assert.ok(
          visibleUnusedConcept.hit && visibleUnusedConcept.labelVisible,
          "Last unused concept must be fully readable",
        );
        const visibleUnused = await reveal(
          page,
          unused,
          [group, palette],
          stable,
        );
        extra = { visibleUnused };
        if (visibleUnused.hit) {
          const canvasPoint = await page.evaluate(() => {
            const c = document.querySelector(
              ".learner-board .concept-canvas-viewport",
            )!;
            for (let offset = 0; offset < innerHeight / 2 - 50; offset += 5) {
              for (const y of [
                innerHeight / 2 + offset,
                innerHeight / 2 - offset,
              ]) {
                for (let x = 36; x < innerWidth - 36; x += 8) {
                  const hit = document.elementFromPoint(x, y);
                  if (c.contains(hit)) return { x, y };
                }
              }
            }
            return null;
          });
          assert.ok(canvasPoint, "Exposed canvas must remain reachable");
          const mimicked = [320, 390, 1366].includes(width) && zoom === 2;
          const devices = await dragDevices(
            page,
            unused,
            canvasPoint,
            mimicked,
          );
          const search = palette.getByRole("searchbox");
          await search.fill("少しずつ運ぶ");
          await expect(
            palette.locator(".kit-palette-part.is-link"),
          ).toHaveCount(1);
          const filtered = await reveal(page, unused, [group, palette], stable);
          await search.press("Tab");
          const keyboard = await unused.evaluate(
            (el) => el === document.activeElement,
          );
          const keyboardHit = await geometry(unused);
          extra = {
            visibleUnused,
            visibleUnusedConcept,
            devices,
            filtered,
            keyboard,
            keyboardHit,
            canvasPoint,
          };
          extendedOk = Boolean(
            devices.mouse &&
            (!mimicked || (devices.touch && devices.pen)) &&
            filtered.hit &&
            filtered.labelVisible &&
            keyboard &&
            keyboardHit.hit,
          );
          await search.fill("");
        }
      }
      const notices = board.locator(":scope > .map-editor-page");
      const labels = panel.locator(
        ".kit-feedback-dialog-content > p, .kit-practice-link-legend > span",
      );
      const noticeParts = [];
      for (const label of await labels.all())
        noticeParts.push(await reveal(page, label, [panel, notices], stable));
      const clearPath = await reveal(page, clear, [panel, notices], stable);
      if (!process.env.KB_PALETTE_NO_IMAGES)
        await page.screenshot({ path: join(out, key + "-clear.png") });
      await expect(panel.locator(".kit-feedback-counts")).toHaveText(
        "関係 1/2",
      );
      const toolbar: Awaited<ReturnType<typeof testControlStrip>>[] = [];
      if (process.env.KB_PALETTE_CONTROLS === "1") {
        const final = board.getByRole("button", {
          name: "最終提出",
          exact: true,
        });
        await expect(final).toBeDisabled();
        const controls = [
          check,
          final,
          ...(await board
            .locator(".learner-map-view-actions button:visible")
            .all()),
        ];
        assert.ok(controls.length >= 5);
        for (const control of controls)
          toolbar.push(await testControlStrip(page, control, stable));
      }
      const judgedCanvas = await canvasGeometry(page);
      if (clearPath.hit)
        await page.mouse.click(clearPath.center.x, clearPath.center.y);
      else await clear.click({ timeout: 3000 });
      await expect(check).toBeFocused();
      await expect(panel).toHaveCount(0);
      const afterClear = await reveal(page, used, [group, palette], stable);
      if (!process.env.KB_PALETTE_NO_IMAGES)
        await page.screenshot({ path: join(out, key + "-cleared.png") });
      const endCanvas = await canvasGeometry(page);
      assert.deepEqual(
        endCanvas,
        initialCanvas,
        "Display operations changed the canvas",
      );
      assert.deepEqual(
        judgedCanvas,
        initialCanvas,
        "Feedback changed the canvas",
      );
      const writes = setup.unexpectedWrites.slice();
      assert.deepEqual(writes, []);
      const pass =
        visibleUsed.hit &&
        visibleUsed.labelVisible &&
        visibleConcept.hit &&
        visibleConcept.labelVisible &&
        clearPath.hit &&
        afterClear.hit &&
        extendedOk &&
        noticeParts.every((n) => n.hit) &&
        toolbar.every((control) => control.after);
      if (!pass) failed.push(key);
      results.push({
        key,
        ...test,
        initial,
        before,
        visibleUsed,
        visibleConcept,
        extra,
        noticeParts,
        clearInitial,
        clearPath,
        liveZoom,
        toolbar,
        afterClear,
        focusRestored: true,
        initialCanvas,
        judgedCanvas,
        writes,
        pass,
      });
      console.log(key, pass ? "PASS" : "NOT REACHED");
    } catch (error) {
      failed.push(key);
      results.push({ key, ...test, error: String(error), pass: false });
      console.log(key, "FAIL", String(error).slice(0, 240));
      if (!process.env.KB_PALETTE_NO_IMAGES)
        await page
          .screenshot({ path: join(out, key + "-error.png") })
          .catch(() => {});
    } finally {
      const recording = page.video();
      await page.close();
      if (recording && process.env.KB_PALETTE_RECORD === "1") {
        await recording.saveAs(join(out, key + ".webm"));
      }
      await writeFile(
        join(out, "results.json"),
        JSON.stringify({ results, failed }, null, 2),
      );
    }
  }
  if (process.env.KB_PALETTE_MEASURE_ONLY !== "1") {
    assert.equal(failed.length, 0, failed.join(", "));
    if (!process.env.KB_PALETTE_CASES)
      assert.equal(results.length, cases.length);
  }
  assert.deepEqual(setup.unexpectedWrites, []);
}
