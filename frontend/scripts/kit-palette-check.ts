import assert from "node:assert/strict";
import { expect } from "playwright/test";
import type { Locator } from "playwright";

export async function checkKitPalette(palette: Locator, checkBoundaries = false) {
  const layout = await palette.evaluate((root, boundaries) => {
    const kb = root.classList.contains("is-kb-palette");
    const groups = root.querySelector<HTMLElement>(".kit-palette-groups")!;
    const heading = root.querySelector("h2")!;
    const search = root.querySelector<HTMLElement>(".kit-palette-search")!;
    const samples = [];
    const original = root.style.width;
    const widths = kb ? [879, 880, 881] : [329, 330, 331];
    try {
      for (const width of [null, ...(boundaries ? widths : [])]) {
        if (width) root.style.width = width + "px";
        const actual = root.getBoundingClientRect().width;
        if (width && actual !== width) throw new Error("palette boundary not exercised");
        const title = heading.getBoundingClientRect();
        const field = search.getBoundingClientRect();
        const [left, right] = Array.from(groups.children, (child) => child.getBoundingClientRect());
        const range = document.createRange();
        range.selectNodeContents(heading);
        samples.push({
          width: actual,
          columns: right.left >= left.right,
          difference: Math.abs(left.width - right.width),
          sameRow: title.top < field.bottom && field.top < title.bottom,
          overlap: Math.max(0, Math.min(title.right, field.right) - Math.max(title.left, field.left)) *
            Math.max(0, Math.min(title.bottom, field.bottom) - Math.max(title.top, field.top)),
          lines: range.getClientRects().length,
          overflow: Math.max(...[root, groups, ...groups.querySelectorAll("ul, button, button span")]
            .map((element) => element.scrollWidth - element.clientWidth)),
        });
      }
    } finally {
      root.style.width = original;
    }
    return { kb, samples, practice: Boolean(root.closest(".tutorial-practice-panel")) };
  }, checkBoundaries);
  for (const sample of layout.samples) {
    assert.equal(sample.columns, layout.kb && sample.width >= 880);
    if (sample.columns) assert.ok(sample.difference <= 1);
    assert.equal(sample.sameRow, sample.width >= 330);
    assert.equal(sample.overlap, 0);
    assert.equal(sample.lines, 1);
    assert.equal(sample.overflow, 0);
  }

  const search = palette.getByRole("searchbox", {
    name: layout.kb ? "パレットを検索" : "キット一覧を検索",
    exact: true,
  });
  const counts = palette.locator(".kit-group-count");
  const before = await counts.allTextContents();
  const height = () => palette.evaluate((root) => root.getBoundingClientRect().height);
  const columnWidths = () => palette.locator(".kit-palette-groups > div").evaluateAll((columns) =>
    columns.map((column) => column.getBoundingClientRect().width),
  );
  const widths = layout.samples[0]?.columns ? await columnWidths() : null;
  const initial = await height();
  await search.fill("該当なし");
  assert.equal(await palette.getByRole("status").count(), 2);
  assert.deepEqual(await counts.allTextContents(), before.map((count) => "0/" + count));
  assert.ok(Math.abs(await height() - initial) <= 1);
  if (widths) assert.deepEqual(await columnWidths(), widths);
  await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  assert.equal(await search.inputValue(), "該当なし");
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.deepEqual(await counts.allTextContents(), before);
  assert.ok(Math.abs(await height() - initial) <= 1);
  if (checkBoundaries) await checkSearchResize(palette, layout.kb, layout.practice);
}

async function checkFocusedPart(palette: Locator, query: string) {
  const search = palette.getByRole("searchbox");
  await expect(search).toHaveValue(query);
  await expect(search).toBeFocused();
  await search.press("Tab");
  const part = palette.locator(".kit-palette-part:enabled").first();
  await expect(part).toBeFocused();
  await expect(part).toContainText(query);
  await expect(part).toBeInViewport({ ratio: 1 });
  const bounds = await part.evaluate((button) => {
    const panel = button.closest(".learner-kit-palette")!;
    const list = panel.querySelector(".kit-palette-groups")!.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    const ring = Math.max(0, parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth));
    const header = panel.querySelector(".kit-palette-top")!.getBoundingClientRect();
    return {
      focused: button.matches(":focus-visible") && parseFloat(style.outlineWidth) > 0,
      part: rect.height,
      list: list.height,
      fits: rect.top - ring >= list.top && rect.bottom + ring <= list.bottom &&
        rect.left - ring >= list.left && rect.right + ring <= list.right,
      headerFits: header.bottom <= list.top && panel.scrollWidth <= panel.clientWidth,
    };
  });
  assert.ok(bounds.focused && bounds.fits && bounds.headerFits, JSON.stringify(bounds));
  await search.focus();
}

async function checkSearchResize(palette: Locator, kb: boolean, practice: boolean) {
  const page = palette.page();
  const original = page.viewportSize()!;
  const search = palette.getByRole("searchbox");
  const query = practice ? "植物" : "合成部品9";
  const height = () => palette.evaluate((root) => root.getBoundingClientRect().height);
  const natural = await height();
  const sizes = kb ? [879, 880, 881] : [329, 330, 331];
  // Exercise forced container widths inside the floating panel without clipping
  // the focus ring against its narrower, independently sized scrollport.
  const panelSelector = ".learner-board :is(.canvas-palette-slot, .integration-materials)";
  const panelWidth = await palette.evaluate((root, selector) =>
    root.closest<HTMLElement>(selector)?.style.width ?? "", panelSelector);
  const setWidth = (width: string) => palette.evaluate((root, options) => {
    const panel = root.closest<HTMLElement>(options.panelSelector);
    if (panel) {
      const inset = panel.getBoundingClientRect().width - panel.clientWidth;
      const style = getComputedStyle(panel);
      panel.style.width = options.width === options.initialWidth ? options.panelWidth
        : (parseFloat(options.width) + inset + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)) + "px";
    }
    root.style.width = options.width;
  }, { width, initialWidth, panelSelector, panelWidth });
  const initialWidth = await palette.evaluate((root) => root.style.width);
  const viewport = (width: number) => page.setViewportSize({ ...original, width });
  const materials = page.locator(".integration-materials:visible");
  const handle = materials.getByRole("separator", { name: "統合マップの資料幅を調整" });
  const overlay = !!await palette.evaluate(root => root.closest(".learner-board") !== null);
  const savedWidth = kb || overlay ? 0 : Number(await handle.getAttribute("aria-valuenow"));
  try {
    const baseline = new Map<number, number>();
    for (const width of [720, 390, 340, 320, original.width]) {
      await viewport(width);
      const open = materials.getByRole("button", { name: "資料を開く" });
      if (!kb && await open.isVisible()) await open.click();
      baseline.set(width, await height());
    }
    await search.fill(query);
    const match = await palette.locator(".kit-palette-part:enabled").elementHandle();
    const counts = palette.locator(".kit-group-count");
    const initialCounts = await counts.allTextContents();
    assert.deepEqual(initialCounts, practice ? ["1/3", "0/2"] : ["1/9", "0/9"]);
    for (const width of [original.width, 390, original.width, 340, original.width, 320, 720, 390, original.width]) {
      await viewport(width);
      await expect.poll(height).toBe(baseline.get(width));
      assert.ok(await match.evaluate((part) => part.isConnected), "the same matching button survives reflow");
      assert.deepEqual(await counts.allTextContents(), initialCounts);
      await checkFocusedPart(palette, query);
    }
    for (const width of sizes) {
      await setWidth(width + "px");
      await expect(palette).toHaveCSS("width", width + "px");
      const [left, right, heading, field] = await Promise.all(
        [".kit-palette-concepts", ".kit-palette-links", "h2", ".kit-palette-search"]
          .map((selector) => palette.locator(selector).boundingBox()),
      );
      assert.ok(left && right && heading && field);
      if (kb) assert.equal(right.x >= left.x + left.width, width >= 880);
      else assert.equal(field.y < heading.y + heading.height, width >= 330);
      await checkFocusedPart(palette, query);
    }
    await setWidth(initialWidth);
    if (!kb) {
      await expect(materials.getByRole("slider", { name: "資料の表示サイズ" })).toHaveCount(0);
      if (overlay) {
        await expect(handle).toHaveCount(0);
        const toggle = page.locator(".learner-board:visible [data-opens=materials]");
        for (const key of ["Enter", "Space"]) {
          await toggle.press(key);
          await expect(search).toBeHidden();
          await toggle.press(key);
          await expect(search).toBeVisible();
          await expect(search).toHaveValue(query);
          await expect(toggle).toBeFocused();
        }
      } else for (const key of ["Home", "End"]) {
        await handle.press(key);
        await expect(search).toHaveValue(query);
        await expect(handle).toBeFocused();
      }
      await materials.getByRole("button", { name: "KBマップを参照", exact: true }).click();
      await expect(search).toHaveCount(0);
      await materials.getByRole("button", { name: "キット一覧", exact: true }).click();
      await expect(search).toHaveValue(query);
      if (!overlay) {
        await handle.press("Home");
        for (let step = 25; step < savedWidth; step++) await handle.press("ArrowRight");
      }
      await search.focus();
      await checkFocusedPart(palette, query);
    }
    await expect.poll(height).toBe(natural);
    await search.fill("該当なし");
    await viewport(390);
    await expect.poll(height).toBe(baseline.get(390));
    await expect(palette.getByRole("status")).toHaveCount(2);
    await search.fill(practice ? query : "合成");
    await viewport(original.width);
    await expect.poll(height).toBe(natural);
    if (!practice) assert.ok(await palette.locator(".kit-palette-part").count() > 1);
    await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
    await expect(search).not.toHaveValue("");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect.poll(height).toBe(natural);
  } finally {
    await setWidth(initialWidth);
    await page.setViewportSize(original);
  }
}

export async function checkMixedKitSearch(palette: Locator) {
  const page = palette.page();
  const original = page.viewportSize()!;
  const search = palette.getByRole("searchbox");
  await search.fill("同名教材");
  const parts = palette.locator(".kit-palette-part");
  await expect(parts).toHaveCount(2);
  await expect(parts.first()).toHaveAttribute("data-part-state", "使用済み");
  await expect(parts.last()).toHaveAttribute("data-part-state", "未使用");
  await page.setViewportSize({ ...original, width: 320 });
  await checkFocusedPart(palette, "同名教材");
  await expect(parts.first()).toBeDisabled();
  await expect(parts.last()).toBeEnabled();
  await search.fill("長い日本語");
  await checkFocusedPart(palette, "長い日本語");
  await page.setViewportSize(original);
  await checkFocusedPart(palette, "長い日本語");
  await search.press("Escape");
  await expect(parts).toHaveCount(18);
}
