import assert from "node:assert/strict";
import { join } from "node:path";
import { expect, type Locator, type Page } from "playwright/test";
import { dragKitPart, exposedBoardDropY } from "./kit-drawer-drop-check";

const sectionSelector = ".has-integration-sources:visible";
const viewportSelector = ":scope > .concept-canvas-viewport";

export async function readIntegrationCanvas(section: Locator) {
  return section.evaluate((root, selector) => {
    const left = root.querySelector(":scope > .integration-materials")!;
    const frame = root.querySelector<HTMLElement>(selector)!;
    const surface = frame.querySelector<HTMLElement>(".concept-canvas")!;
    const edges = surface.querySelector("svg")!;
    const rect = frame.getBoundingClientRect();
    const canvas = surface.getBoundingClientRect();
    const materials = left.getBoundingClientRect();
    const style = getComputedStyle(frame);
    // The board measures the content width inside its two tool gutters.
    const inset = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    return {
      inset, board: !!root.closest(".learner-board"), windowHeight: innerHeight,
      frame: rect.toJSON(),
      materials: materials.toJSON(),
      surface: [canvas.width, canvas.height],
      logical: [surface.offsetWidth, surface.offsetHeight],
      svg: [Number(edges.getAttribute("width")), Number(edges.getAttribute("height"))],
      client: [frame.clientWidth, frame.clientHeight],
      scroll: [frame.scrollLeft, frame.scrollTop],
      zoom: Number(getComputedStyle(surface).zoom),
      documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight,
      windowWidth: innerWidth,
    };
  }, viewportSelector);
}

export async function checkIntegrationCanvas(section: Locator, label: string, directory?: string) {
  await expect.poll(async () => {
    const m = await readIntegrationCanvas(section);
    return m.surface.every((size, i) => size >= m.client[i] - (m.board && i === 0 ? m.inset : 0) - 1) &&
      (m.board ? m.frame.x === 0 && m.frame.y === 0 &&
          m.inset <= 116 && m.frame.width === m.windowWidth && m.frame.height === m.windowHeight &&
          m.materials.x >= 0 && m.materials.right <= m.windowWidth && m.materials.bottom <= m.windowHeight
        : m.windowWidth <= 720
        ? m.frame.x === m.materials.x && m.frame.y >= m.materials.bottom - 1
        : Math.abs(m.frame.bottom - m.materials.bottom) <= 1 &&
          m.frame.x >= m.materials.right);
  }, { message: label + " viewport, surface and layout" }).toBe(true);
  const m = await readIntegrationCanvas(section);
  assert.deepEqual(m.logical, m.svg);
  assert.ok(m.documentWidth <= m.windowWidth + 1, label + " page fits horizontally");
  console.log(JSON.stringify({ check: "integration-canvas", label, ...m }));
  if (directory) {
    const path = join(directory, label + "-" + m.windowWidth + ".png");
    // display: contents has no screenshot box. Capture the whole fixed board.
    if (m.board) await section.page().screenshot({ path });
    else await section.screenshot({ path });
  }
  return m;
}

export async function checkIntegrationCanvasBoundaries(
  page: Page, section: Locator, label: string, widths = [720, 721, 760, 761, 1920],
  checkState?: () => Promise<void>,
) {
  const original = page.viewportSize()!;
  try {
    for (const width of widths) {
      await page.setViewportSize({ width, height: width === 1920 ? 1080 : 844 });
      await checkIntegrationCanvas(section, label);
      await checkState?.();
    }
  } finally {
    await page.setViewportSize(original);
  }
}

export async function dropNearIntegrationEdge(page: Page, source: Locator, beyondLogicalHeight?: number) {
  const section = page.locator(".learner-board:visible .has-integration-sources, " + sectionSelector);
  const frame = section.locator(viewportSelector);
  const canvas = frame.locator(".concept-canvas");
  await source.scrollIntoViewIfNeeded();
  const board = page.locator(".learner-board:visible");
  const box = await frame.boundingBox();
  if (!box) throw new Error("The visible integration viewport must have bounds");
  const boardY = await board.count() ? await exposedBoardDropY(board, box) : undefined;
  const hit = await frame.evaluate((viewport, { limit, boardY }) => {
    const surface = viewport.querySelector<HTMLElement>(".concept-canvas")!;
    const outer = viewport.getBoundingClientRect();
    const inner = surface.getBoundingClientRect();
    const scale = inner.height / surface.offsetHeight;
    const right = Math.min(outer.left + viewport.clientLeft + viewport.clientWidth, inner.right, innerWidth);
    const bottom = Math.min(outer.top + viewport.clientTop + viewport.clientHeight, inner.bottom, innerHeight);
    for (const dx of [36, 64, 90]) {
      for (const y of (boardY === undefined ? [bottom - 24, bottom - 42, bottom - 60] : [boardY])) {
        const point = { x: Math.floor(right - dx), y: Math.floor(y) };
        if (point.x >= Math.max(outer.left + 8, 0) && point.y < bottom &&
            point.y >= Math.max(outer.top + 8, 0, inner.top + (limit ?? 0) * scale) &&
            document.elementFromPoint(point.x, point.y) === surface) return point;
      }
    }
    return null;
  }, { limit: beyondLogicalHeight, boardY });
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
