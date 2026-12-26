// TEST ONLY: use Chromium's real HTML drag-and-drop and report hit testing.
import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";

export async function dragKitPart(page: Page, source: Locator, point: { x: number; y: number }) {
  await source.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  assert.ok(from);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(point.x - 4, point.y - 3, { steps: 15 });
  await page.mouse.move(point.x, point.y);
  await page.mouse.up();
}

// The full-screen board keeps the kit open when the editor closes. The
// fixed-offset point can hit the kit or the zoom/history controls, not
// the graph. Use the strip between these two panels and verify the hit.
export async function exposedBoardDropY(scope: Locator, frame: { y: number; height: number }) {
  const palette = scope.locator(".has-toolbar-zoom > :is(.canvas-palette-slot,.integration-materials)");
  const view = scope.locator(".learner-map-view-actions");
  const paletteBounds = await palette.boundingBox();
  const viewBounds = await view.boundingBox();
  if (!paletteBounds || !viewBounds) throw new Error("The visible kit and view controls must have bounds");
  const top = Math.max(frame.y, paletteBounds.y + paletteBounds.height);
  const bottom = Math.min(frame.y + frame.height, viewBounds.y);
  assert.ok(bottom - top > 8, JSON.stringify({ frame, paletteBounds, viewBounds }));
  return Math.round((top + bottom) / 2);
}

export async function verifyKitDrawerDrop(page: Page, scope: Locator, mode: string, reload?: () => Promise<void>) {
  const size = page.viewportSize()!;
  const floating = await scope.evaluate(el => !!(el.closest(".learner-board") || el.querySelector(".learner-board")));
  const kit = scope.locator("[data-opens=materials]");
  const showKit = async (show: boolean) => {
    if (floating && (await kit.getAttribute("aria-expanded") === "true") !== show) await kit.click();
  };
  await showKit(true);
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, 1100) });
  const viewport = scope.locator(".concept-canvas-viewport");
  const canvas = viewport.locator(".concept-canvas");
  const drawer = scope.locator(".map-editor-workspace > .map-editor-drawer");
  const nodes = canvas.locator(".concept-node");
  const count = await nodes.count();
  assert.ok(count > 0);
  const part = scope.locator(".kit-palette-part.is-concept:not(:disabled)").first();
  const label = await part.locator("span").first().innerText();
  const zoom = scope.getByRole("group", { name: "マップの表示倍率" });
  const percentage = zoom.locator('span[aria-label="現在の倍率"]');
  const measure = (point?: { x: number; y: number }) => viewport.evaluate((frame, point) => {
    const canvas = frame.querySelector<HTMLElement>(".concept-canvas")!;
    const box = frame.getBoundingClientRect(), surface = canvas.getBoundingClientRect();
    const hit = point ? document.elementFromPoint(point.x, point.y) : null;

    return {
      viewport: box.toJSON(), canvas: surface.toJSON(), zoom: Number(getComputedStyle(canvas).zoom),
      hit: hit ? { tag: hit.tagName, className: hit.getAttribute("class"), parent: hit.parentElement?.getAttribute("class") } : null,
      hitCanvas: Boolean(hit?.closest(".concept-canvas")),
      hitDrawer: Boolean(hit?.closest(".map-editor-drawer")), logicalWidth: canvas.offsetWidth, logicalHeight: canvas.offsetHeight,
    };
  }, point);
  while (parseInt(await percentage.innerText(), 10) > 80)
    await zoom.getByRole("button", { name: "マップを縮小" }).click();
  assert.equal(await percentage.innerText(), "80%");
  await viewport.evaluate(el => el.scrollTo(0, 0));
  await nodes.first().press("Enter");
  await drawer.getByRole("button", { name: "編集欄を閉じる" }).waitFor();
  if (floating) {
    assert.equal(await part.isVisible(), false, "drawer blocks kit interactions");
    assert.equal(await drawer.isVisible(), true);
  } else await part.scrollIntoViewIfNeeded();
  const form = await drawer.locator(".map-editor-drawer-form").boundingBox();
  assert.ok(form);
  const blocked = { x: form.x + form.width / 2, y: form.y + Math.min(18, form.height / 2) };
  const open = await measure(blocked);
  assert.equal(open.hitDrawer, true, JSON.stringify(open));
  if (floating) {
    // Even a stale drag payload delivered over the editor must not reach the graph.
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    try {
      await part.dispatchEvent("dragstart", { dataTransfer: transfer });
      assert.ok(await transfer.evaluate(data => data.types.includes("application/x-kbcm-kit-part")));
      const hit = await page.evaluateHandle(({ x, y }) => document.elementFromPoint(x, y)!, blocked);
      await hit.evaluate((el, data) => {
        for (const type of ["dragover", "drop"]) el.dispatchEvent(new DragEvent(type,
          { bubbles: true, cancelable: true, clientX: data.x, clientY: data.y, dataTransfer: data.transfer }));
      }, { ...blocked, transfer });
      await hit.dispose();
      await part.dispatchEvent("dragend", { dataTransfer: transfer });
    } finally { await transfer.dispose(); }
    assert.equal(await drawer.isVisible(), true);
    assert.equal(await part.isVisible(), false);
  } else await dragKitPart(page, part, blocked);
  assert.equal(await nodes.count(), count);
  assert.ok(await part.isEnabled());
  await drawer.getByRole("button", { name: "編集欄を閉じる" }).click();
  await drawer.waitFor({ state: "detached" });
  await part.scrollIntoViewIfNeeded();
  const frame = await viewport.boundingBox();
  if (!frame) throw new Error("The visible map viewport must have bounds");
  const floatingDropY = floating ? await exposedBoardDropY(scope, frame) : undefined;
  const point = {
    x: Math.round(frame.x + frame.width - 82),
    y: floatingDropY ?? Math.round(frame.y + 107),
  };
  const closed = await measure(point);
  if (page.viewportSize()!.width > 760)
    assert.ok(point.x >= form.x && point.x <= form.x + form.width, "drop x was occupied by the drawer");
  const position = [
    Math.max(0, Math.round((point.x - closed.canvas.x) * closed.logicalWidth / closed.canvas.width) - 95),
    Math.max(0, Math.round((point.y - closed.canvas.y) * closed.logicalHeight / closed.canvas.height) - 44),
  ];
  await dragKitPart(page, part, point);
  console.log(JSON.stringify({ check: "kb-drawer-drop", mode, width: page.viewportSize()!.width,
    open, closed, point, position, countAfterGesture: await nodes.count() }));
  assert.ok(closed.hitCanvas, "the exposed drop point must hit the canvas");
  const placed = nodes.filter({ has: page.getByRole("heading", { name: label, exact: true }) });
  await placed.waitFor();
  assert.equal(await nodes.count(), count + 1);
  const readPosition = (node: Locator) => node.evaluate(el => [parseInt(el.style.left, 10), parseInt(el.style.top, 10)]);
  assert.deepEqual(await readPosition(placed), position, "saved concept uses the zoom-adjusted position");

  const linkPart = scope.locator(".kit-palette-part.is-link:not(:disabled)").first();
  const linkLabel = await linkPart.locator("span").first().innerText();
  await linkPart.scrollIntoViewIfNeeded();
  const linkFrame = await viewport.boundingBox();
  assert.ok(linkFrame);
  const linkPoint = {
    x: Math.round(linkFrame.x + linkFrame.width - (floating ? 230 : 82)),
    y: floatingDropY ?? Math.round(linkFrame.y + 205),
  };
  const linkCoords = await measure(linkPoint);
  assert.ok(linkCoords.hitCanvas, JSON.stringify(linkCoords));
  // Native dragging can scroll the page after choosing the target point.
  // Read the canvas in the same event as the pointer, before rendering the draft.
  const dropSnapshot = await canvas.evaluateHandle((element) => {
    const surface = element as HTMLDivElement;
    const state = { position: null as {
      point: { x: number; y: number };
      bounds: { x: number; y: number; width: number; height: number };
      width: number;
      height: number;
    } | null };
    surface.addEventListener("drop", (event) => {
      const { x, y, width, height } = surface.getBoundingClientRect();
      state.position = {
        point: { x: event.clientX, y: event.clientY },
        bounds: { x, y, width, height },
        width: surface.offsetWidth,
        height: surface.offsetHeight,
      };
    }, { capture: true, once: true });
    return state;
  });
  await dragKitPart(page, linkPart, linkPoint);
  const { position: drop } = await dropSnapshot.jsonValue();
  await dropSnapshot.dispose();
  assert.ok(drop, "the native link drop must reach the canvas");
  assert.deepEqual(drop.point, linkPoint, "the browser delivered the requested drop point");
  const draft = canvas.locator(".link-connector.is-temporary");
  await draft.waitFor();
  const draftPosition = [
    Math.round((drop.point.x - drop.bounds.x) * drop.width / drop.bounds.width),
    Math.round((drop.point.y - drop.bounds.y) * drop.height / drop.bounds.height),
  ];
  await showKit(false);
  assert.deepEqual(await readPosition(draft), draftPosition, "link draft matches the drop-time canvas coordinates");
  assert.equal(await percentage.innerText(), "80%", "drawer preserves zoom");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (reload) {
    const savedLinks = canvas.locator(".link-connector:not(.is-temporary)");
    const linkCount = await savedLinks.count();
    await draft.locator(".is-source").dragTo(nodes.first(), { targetPosition: { x: 20, y: 20 } });
    await draft.locator(".is-target").dragTo(placed, { targetPosition: { x: 20, y: 20 } });
    await draft.waitFor({ state: "detached" });
    const saved = savedLinks.filter({ hasText: linkLabel });
    const savedId = await saved.getAttribute("data-connector-id");
    assert.ok(savedId);
    assert.deepEqual(await readPosition(saved), draftPosition);
    await reload();
    await placed.waitFor();
    await saved.waitFor();
    assert.equal(await nodes.count(), count + 1);
    assert.equal(await savedLinks.count(), linkCount + 1);
    assert.deepEqual(await readPosition(placed), position, "reload restores concept position");
    assert.equal(await saved.getAttribute("data-connector-id"), savedId);
    assert.deepEqual(await readPosition(saved), draftPosition, "reload restores link position");
    await saved.locator(".link-connector-label").click();
    await drawer.getByRole("button", { name: "パレットに戻す", exact: true }).click();
    await page.getByRole("dialog", { name: "リンクをパレットに戻しますか？", exact: true }).getByRole("button", { name: "パレットに戻す", exact: true }).click();
    await saved.waitFor({ state: "detached" });
    await drawer.waitFor({ state: "detached" });
    console.log(JSON.stringify({ check: "kb-drawer-reload", mode, position, draftPosition, concepts: count + 1, links: linkCount + 1 }));
  } else {
    await draft.getByRole("button", { name: linkLabel + "をキャンセル", exact: true }).click();
    await draft.waitFor({ state: "detached" });
  }
  await showKit(true);
  await page.setViewportSize(size);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  return placed;
}

export async function verifyProductionKitDrawerDrops(page: Page) {
  const original = page.viewportSize()!;
  const scope = page.locator(".map-editor-page.is-kb");
  const nodes = scope.locator(".concept-canvas .concept-node");
  const drawer = scope.locator(".map-editor-workspace > .map-editor-drawer");
  const materials = scope.locator("[data-opens=materials]");
  const showMaterials = async () => {
    if (await materials.count() && await materials.getAttribute("aria-expanded") !== "true") {
      await materials.click();
    }
  };
  const returnConcept = async (concept: Locator) => {
    if (await materials.count() && await materials.getAttribute("aria-expanded") === "true") {
      await materials.click();
    }
    await concept.press("Enter");
    await drawer.getByRole("button", { name: "パレットに戻す", exact: true }).click();
    await page.getByRole("dialog", { name: "概念をパレットに戻しますか？", exact: true }).getByRole("button", { name: "パレットに戻す", exact: true }).click();
    await concept.waitFor({ state: "detached" });
    await drawer.waitFor({ state: "detached" });
  };

  const needsSeed = await nodes.count() === 0;
  const seed = nodes.first();
  if (needsSeed) {
    await showMaterials();
    const part = scope.locator(".kit-palette-part.is-concept:not(:disabled)").first();
    await part.scrollIntoViewIfNeeded();
    const frame = await scope.locator(".concept-canvas-viewport").boundingBox();
    assert.ok(frame);
    await dragKitPart(page, part, { x: frame.x + 240, y: frame.y + 160 });
    await seed.waitFor();
  }
  for (const width of [1366, 1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1200 });
    const placed = await verifyKitDrawerDrop(page, scope, "main", width === 1440 ? async () => {
      await page.reload();
      await scope.getByRole("heading", { name: "Kit-Build", exact: true }).waitFor();
    } : undefined);
    await returnConcept(placed);
  }
  if (needsSeed) await returnConcept(seed);
  await page.setViewportSize(original);
  const zoom = scope.getByRole("group", { name: "マップの表示倍率" });
  while (parseInt(await zoom.locator('span[aria-label="現在の倍率"]').innerText(), 10) < 100)
    await zoom.getByRole("button", { name: "マップを拡大" }).click();
}
