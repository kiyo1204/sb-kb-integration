// TEST ONLY: use the real learner DOM and native pointer events.
import assert from "node:assert/strict";
import { join } from "node:path";
import { expect, type Locator, type Page } from "playwright/test";
import { dragKitPart } from "./kit-drawer-drop-check";
import { checkIntegrationCanvas } from "./integration-canvas-check";

// Match MapPage's initial toolbarZoom condition using the fixture state.
export function integrationLayout(state: {
  learner: boolean; protocol: string | null; status: string; deadlineRestore: boolean; submittedGraphUnverified: boolean;
}): "board" | "legacy" {
  // MapPage hides the workspace while the submitted graph is unverified.
  assert.equal(state.submittedGraphUnverified, false, "unverified submissions have no interactive canvas");
  return state.learner && state.protocol === "SBKB_INTEGRATION_V1" &&
    (state.status === "DRAFT" || state.deadlineRestore) ? "board" : "legacy";
}

export async function setIntegrationMaterialsOpen(
  page: Page, materials: Locator, layout: "board" | "legacy", open: boolean,
) {
  if (layout === "board") {
    const board = page.locator(".learner-board");
    await expect(board).toHaveAttribute("data-kind", "INTEGRATION");
    const toggle = board.locator('[data-opens="materials"]');
    await expect(toggle).toHaveAttribute("aria-expanded", String(!open));
    await toggle.click();
    await expect(board).toHaveAttribute("data-panel", open ? "materials" : "none");
    if (open) await expect(materials).toBeVisible();
    else await expect(materials).toBeHidden();
    return;
  }
  await materials.getByRole("button", { name: open ? "資料を開く" : "資料を閉じる", exact: true }).click();
}

export async function verifyIntegrationBoardPanelLayout(
  page: Page, materials: Locator, widths: number[] = [320, 390, 720, 721, 768, 1024, 1920],
) {
  const board = page.locator(".learner-board");
  await expect(board).toHaveAttribute("data-kind", "INTEGRATION");
  await expect(board).toHaveAttribute("data-panel", "materials");
  // The old separator may remain in the DOM under the board CSS.
  await expect(materials.locator(".integration-materials-resize-handle")).toBeHidden();
  await expect(materials.getByRole("separator", { name: "統合マップの資料幅を調整" })).toHaveCount(0);
  const section = page.locator(".has-integration-sources");
  const viewport = section.locator(":scope > .concept-canvas-viewport");
  const graph = () => viewport.locator(".concept-node, .link-connector").evaluateAll(elements =>
    elements.map(element => ({
      id: element.getAttribute("data-concept-id") ?? element.getAttribute("data-connector-id"),
      x: (element as HTMLElement).style.left, y: (element as HTMLElement).style.top,
    })));
  const original = await graph();
  assert.ok(original.length > 0, "the integration fixture must contain graph elements");
  const initial = await checkIntegrationCanvas(section, "board-panel-initial");
  assert.equal(initial.board, true);
  assert.ok(initial.frame.width > 0 && initial.frame.height > 0);
  const size = page.viewportSize()!;
  const writes: string[] = [];
  const record = (request: import("playwright/test").Request) => {
    if (request.method() !== "GET" && /^\/api\/(maps|concepts|links)\//.test(new URL(request.url()).pathname))
      writes.push(request.method());
  };
  page.on("request", record);
  try {
    for (const width of widths) {
      await page.setViewportSize({ width, height: size.height });
      const measured = await checkIntegrationCanvas(section, "board-panel-" + width);
      assert.deepEqual([measured.frame.x, measured.frame.y, measured.frame.width, measured.frame.height],
        [0, 0, width, size.height]);
      await expect(materials.locator(".integration-materials-resize-handle")).toBeHidden();
      assert.deepEqual(await graph(), original, "viewport changes preserve graph coordinates");
    }
    await page.setViewportSize(size);
    // Wait for the board resize observer to restore its logical dimensions.
    await expect.poll(async () => (await checkIntegrationCanvas(section, "board-resize-settled")).logical).toEqual(initial.logical);
    const beforeToggle = await checkIntegrationCanvas(section, "board-panel-before-toggle");
    await setIntegrationMaterialsOpen(page, materials, "board", false);
    await setIntegrationMaterialsOpen(page, materials, "board", true);
    const reopened = await checkIntegrationCanvas(section, "board-panel-reopened");
    assert.deepEqual(reopened.logical, beforeToggle.logical);
    assert.deepEqual(reopened.scroll, beforeToggle.scroll);
    assert.deepEqual(await graph(), original);
    assert.deepEqual(writes, [], "panel display must not save the graph");
  } finally {
    page.off("request", record);
    await page.setViewportSize(size);
  }
}


async function verifyLegacyIntegrationPanelResize(
  page: Page, materials: Locator, output: string, label: string,
  confirmReferenceReady: (() => Promise<void>) | null, referenceButtonName: string,
) {
  const handle = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
  const slider = materials.getByRole("slider", { name: "資料の表示サイズ" });
  const read = () => materials.evaluate((panel) => {
    const container = panel.parentElement!;
    const style = getComputedStyle(container);
    const available = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const editor = container.querySelector(":scope > .concept-canvas-viewport")!;
    const bounds = panel.getBoundingClientRect(), canvas = editor.getBoundingClientRect();
    return { width: bounds.width, available, right: bounds.right, canvasX: canvas.x, canvasWidth: canvas.width,
      overflow: document.documentElement.scrollWidth - innerWidth };
  });
  const graph = () => page.locator(".has-integration-sources > .concept-canvas-viewport .concept-node")
    .evaluateAll(nodes => nodes.map(node => ({ id: node.getAttribute("data-concept-id"),
      left: (node as HTMLElement).style.left, top: (node as HTMLElement).style.top })));
  const initialNodes = await graph();
  const original = page.viewportSize()!;
  const records: Record<string, unknown>[] = [];
  const screenshot = async (name: string) => {
    records.push({ name, ...await read(), widthPercent: await handle.isVisible() ? await handle.getAttribute("aria-valuenow") : null });
    if (label === "4" || label === "14") {
      await page.screenshot({ path: join(output, "resize-" + label + "-" + name + ".png"), fullPage: true });
    }
  };
  const widthIs = async (percent: number) => {
    await expect.poll(async () => {
      const m = await read();
      const expected = Math.max(Math.min(250, m.available * 0.4), m.available * percent / 100);
      return Math.abs(m.width - expected) <= 1 && m.canvasWidth > 0 &&
        m.canvasX >= m.right && m.overflow === 0;
    }).toBe(true);
  };
  const startDrag = async () => {
    await handle.scrollIntoViewIfNeeded();
    const bounds = await handle.boundingBox();
    assert.ok(bounds);
    const x = bounds.x + bounds.width / 2;
    const y = Math.max(4, Math.min(page.viewportSize()!.height - 4, bounds.y + bounds.height / 2));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(handle).toHaveClass(/is-resizing/);
    return { x, y };
  };
  await expect(handle).toBeVisible();
  await expect(handle).toHaveCSS("cursor", "col-resize");
  await expect(handle).toHaveAttribute("aria-orientation", "vertical");
  await expect(handle).toHaveAttribute("aria-valuenow", "41");
  await widthIs(41);
  await screenshot("initial");
  await handle.hover();
  await screenshot("hover");
  await handle.press("Home");
  await widthIs(25);
  await expect(handle).toHaveAttribute("aria-valuenow", "25");
  await screenshot("min");
  await handle.press("End");
  await widthIs(57);
  await expect(handle).toHaveAttribute("aria-valuenow", "57");
  await screenshot("max");
  await handle.press("ArrowLeft");
  await widthIs(56);
  await handle.press("ArrowRight");
  await widthIs(57);
  await expect(slider).toHaveCount(0);
  await handle.press("Home");
  await handle.press("ArrowRight");
  await widthIs(26);
  await handle.press("End");
  await widthIs(57);
  await handle.press("Home");
  for (let i = 0; i < 16; i++) await handle.press("ArrowRight");
  await widthIs(41);

  const before = await read();
  const right = await startDrag();
  await page.mouse.move(right.x + 53, right.y, { steps: 7 });
  await expect.poll(async () => Math.abs((await read()).width - before.width - 53) <= 1).toBe(true);
  await screenshot("dragging");
  await page.mouse.up();
  await expect(handle).not.toHaveClass(/is-resizing/);
  await screenshot("middle");
  const afterRight = await read();
  const left = await startDrag();
  await page.mouse.move(left.x - 31, left.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await read()).width - afterRight.width + 31) <= 1).toBe(true);
  const escaped = await read();
  const abort = await startDrag();
  await page.mouse.move(abort.x + 44, abort.y);
  await expect.poll(async () => (await read()).width > escaped.width).toBe(true);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(async () => (await read()).width).toBe(escaped.width);
  await expect(handle).not.toHaveClass(/is-resizing/);
  await expect(handle).toBeFocused();

  // Native pointer capture can be revoked even before pointerup. Observe the
  // actual pointer ID instead of assuming Chromium's mouse pointer number.
  for (const interruption of ["lost-capture", "pointer-cancel", "window-blur"] as const) {
    const pointer = await handle.evaluateHandle((element) => {
      const state = { id: null as number | null };
      element.addEventListener("pointerdown", (event) => {
        state.id = (event as PointerEvent).pointerId;
      }, { once: true });
      return state;
    });
    const initial = await read();
    const pos = await startDrag();
    await page.mouse.move(pos.x + 20, pos.y);
    await expect.poll(async () => Math.abs((await read()).width - initial.width - 20) <= 1).toBe(true);
    const { id } = await pointer.jsonValue();
    await pointer.dispose();
    assert.notEqual(id, null);
    if (interruption === "lost-capture") {
      await handle.evaluate((element, pointerId) => {
        if (pointerId === null || !element.hasPointerCapture(pointerId)) throw new Error("Expected active pointer capture");
        element.releasePointerCapture(pointerId);
      }, id);
      // A subsequent native pointer event delivers lostpointercapture.
      await page.mouse.move(pos.x + 21, pos.y);
    } else if (interruption === "pointer-cancel") {
      await handle.dispatchEvent("pointercancel", { pointerId: id, pointerType: "mouse", isPrimary: true });
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    }
    await expect(handle).not.toHaveClass(/is-resizing/);
    const stopped = await read();
    await page.mouse.move(pos.x + 28, pos.y);
    await page.mouse.up();
    await expect.poll(async () => (await read()).width).toBe(stopped.width);
    await expect(handle).not.toHaveClass(/is-resizing/);
  }

  for (const edge of ["right", "left"] as const) {
    const pos = await startDrag();
    await page.mouse.move(edge === "right" ? original.width - 2 : 2, pos.y);
    await page.mouse.up();
    await widthIs(edge === "right" ? 57 : 25);
  }
  await handle.press("Home");
  for (let i = 0; i < 17; i++) await handle.press("ArrowRight");
  await widthIs(42);
  const beforeSwitch = await read();
  if (confirmReferenceReady !== null) {
    await materials.getByRole("button", { name: referenceButtonName, exact: true }).click();
    // The pane can render an error as soon as the response headers arrive.
    // Confirm both the rendered result and completed read before leaving it.
    await confirmReferenceReady();
    await expect.poll(async () => (await read()).width).toBe(beforeSwitch.width);
    await screenshot("kb-reference");
    await expect(slider).toHaveCount(0);
    await handle.press("End");
    await widthIs(57);
    await handle.press("Home");
    await widthIs(25);
    for (let i = 0; i < 17; i++) await handle.press("ArrowRight");
    await widthIs(42);
    await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
    await expect(slider).toHaveCount(0);
    await expect.poll(async () => (await read()).width).toBe(beforeSwitch.width);
  }
  const active = await startDrag();
  await page.mouse.move(active.x + 28, active.y);
  await expect.poll(async () => (await read()).width > beforeSwitch.width).toBe(true);
  await page.setViewportSize({ width: 720, height: original.height });
  await page.mouse.up();
  await expect(handle).toBeHidden();
  await expect(materials.locator(".integration-materials-resize-handle")).not.toHaveClass(/is-resizing/);
  for (const width of [320, 390, 720, 721, 768, 1024, 1920, original.width]) {
    await page.setViewportSize({ width, height: original.height });
    if (width <= 720) {
      await expect(handle).toBeHidden();
      const toggle = materials.getByRole("button", { name: "資料を開く", exact: true });
      if (await toggle.isVisible()) await toggle.click();
      if (width === 390) await screenshot("mobile");
      await materials.getByRole("button", { name: "資料を閉じる", exact: true }).click();
      await expect(materials.getByRole("region", { name: "キット一覧" })).toBeHidden();
      await toggle.click();
    } else {
      await expect(handle).toBeVisible();
      await handle.press("Home");
      await widthIs(25);
      await handle.press("End");
      await widthIs(57);
      await screenshot("width-" + width);
    }
    assert.equal((await read()).overflow, 0);
  }
  await handle.press("Home");
  for (let i = 0; i < 16; i++) await handle.press("ArrowRight");
  await widthIs(41);
  assert.deepEqual(await graph(), initialNodes, "resizing must preserve concept IDs and logical positions");
  return records;
}

export async function dropConceptAfterResize(page: Page, viewport: Locator, part: Locator, layout: "board" | "legacy") {
  if (layout === "board") {
    const point = await dropReachableIntegrationCanvas(page, part);
    return { positionX: Math.max(0, point.x - 95), positionY: Math.max(0, point.y - 44) };
  }
  await part.scrollIntoViewIfNeeded();
  const frame = (await viewport.boundingBox())!;
  const point = { x: Math.round(frame.x + frame.width - 95), y: Math.round(frame.y + 118) };
  const canvas = viewport.locator(".concept-canvas");
  const capture = await canvas.evaluateHandle(element => {
    const surface = element as HTMLElement;
    const result = { position: null as null | { positionX: number; positionY: number } };
    surface.addEventListener("drop", event => {
      const box = surface.getBoundingClientRect();
      result.position = {
        positionX: Math.max(0, Math.round((event.clientX - box.left) * surface.offsetWidth / box.width) - 95),
        positionY: Math.max(0, Math.round((event.clientY - box.top) * surface.offsetHeight / box.height) - 44),
      };
    }, { capture: true, once: true });
    return result;
  });
  await dragKitPart(page, part, point);
  const result = await capture.jsonValue();
  await capture.dispose();
  assert.ok(result.position, "native drop reaches the resized canvas");
  return result.position;
}

export async function verifyIntegrationPanelResize(
  page: Page, materials: Locator, output: string, label: string,
  confirmReferenceReady: (() => Promise<void>) | null, layout: "board" | "legacy",
  referenceButtonName = "KBマップを参照",
) {
  if (layout === "legacy")
    return verifyLegacyIntegrationPanelResize(page, materials, output, label, confirmReferenceReady, referenceButtonName);
  await verifyIntegrationBoardPanelLayout(page, materials);
  if (confirmReferenceReady) {
    const reference = materials.getByRole("button", { name: "KBマップを参照", exact: true });
    await reference.click();
    await confirmReferenceReady();
    await expect(materials.locator(".integration-materials-resize-handle")).toBeHidden();
    await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
  }
  return [{ layout, label, panelSwitch: true }];
}

export async function dropReachableIntegrationCanvas(page: Page, source: Locator, beyondLogicalHeight?: number) {
  const frame = page.locator(".learner-board:visible .has-integration-sources > .concept-canvas-viewport");
  const canvas = frame.locator(".concept-canvas");
  await source.scrollIntoViewIfNeeded();
  const hit = await frame.evaluate((viewport, limit) => {
    const surface = viewport.querySelector<HTMLElement>(".concept-canvas")!;
    const outer = viewport.getBoundingClientRect();
    const inner = surface.getBoundingClientRect();
    const scale = inner.height / surface.offsetHeight;
    const right = Math.min(outer.left + viewport.clientLeft + viewport.clientWidth, inner.right, innerWidth);
    const bottom = Math.min(outer.top + viewport.clientTop + viewport.clientHeight, inner.bottom, innerHeight);
    for (const dx of [36, 64, 90, 150, 250, 380, 500]) {
      for (const dy of (viewport.closest(".learner-board") ? [90, 105, 120] : [24, 42, 60])) {
        const point = { x: Math.floor(right - dx), y: Math.floor(bottom - dy) };
        if (point.x >= Math.max(outer.left + 8, 0) &&
            point.y >= Math.max(outer.top + 8, 0, inner.top + (limit ?? 0) * scale) &&
            document.elementFromPoint(point.x, point.y) === surface) return point;
      }
    }
    return null;
  }, beyondLogicalHeight);
  assert.ok(hit, "a visible empty drop point must be reachable near the bottom and right edges");
  const dropState = await canvas.evaluateHandle((element) => {
    const surface = element as HTMLElement;
    const state = { point: null as { x: number; y: number } | null };
    surface.addEventListener("drop", (event) => {
      const bounds = surface.getBoundingClientRect();
      state.point = {
        x: Math.round((event.clientX - bounds.left) * surface.offsetWidth / bounds.width),
        y: Math.round((event.clientY - bounds.top) * surface.offsetHeight / bounds.height),
      };
    }, { capture: true, once: true });
    return state;
  });
  try {
    await dragKitPart(page, source, hit);
    const { point } = await dropState.jsonValue();
    assert.ok(point, "a native drop must reach the real integration surface");
    assert.ok(point.y > (beyondLogicalHeight ?? 0));
    console.log(JSON.stringify({ check: "integration-native-edge-drop", viewport: page.viewportSize(), point }));
    return point;
  } finally {
    await dropState.dispose();
  }
}
