// Full-screen learner notifications. Uses synthetic fixtures only.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, expect, type Locator, type Page } from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture, type Mode } from "./link-label-placement-fixture";

const output = process.env.BOARD_NOTICE_OUTPUT;
assert(output && isAbsolute(output));
await mkdir(output);
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({
  cacheDir: join(output, "cache"),
  server: { host: "127.0.0.1", port: 0 },
});
type ChromeSettings = { chrome?: { settingsPrivate?: { setDefaultZoom: (value: number) => void } } };
const rows: Record<string, unknown>[] = [];
let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
try {
  await server.listen();
  context = await chromium.launchPersistentContext(join(output, "profile"), {
    channel: "chromium", headless: true, viewport: { width: 390, height: 844 },
  });
  const settings = context.pages()[0] ?? await context.newPage();
  await settings.goto("chrome://settings/appearance");
  await settings.waitForFunction(() =>
    typeof (globalThis as unknown as ChromeSettings).chrome?.settingsPrivate?.setDefaultZoom === "function");
  const setZoom = async (page: Page, value: number) => {
    await settings.evaluate(zoom => {
      (globalThis as unknown as ChromeSettings).chrome!.settingsPrivate!.setDefaultZoom(zoom);
    }, value);
    await page.bringToFront();
    await page.waitForFunction(zoom => Math.abs(devicePixelRatio - zoom) < 0.03, value);
  };
  const inspect = async (page: Page, mode: Mode, phase: string, width: number) => {
    const stack = page.locator(".learner-board > .map-editor-page");
    const m = await stack.evaluate(element => {
      const box = element.getBoundingClientRect();
      const panels = [...document.querySelectorAll(
        ".map-editor-title,.map-editor-header-actions,.board-tools,.learner-map-view-actions",
      )].map(panel => panel.getBoundingClientRect()).filter(rect => rect.width && rect.height);
      const intersection = (a: DOMRect, b: DOMRect) =>
        Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      return {
        viewport: [innerWidth, innerHeight],
        box: { x: box.x, y: box.y, width: box.width, height: box.height },
        overlap: panels.reduce((sum, panel) => sum + intersection(box, panel), 0),
        clientHeight: element.clientHeight, scrollHeight: element.scrollHeight,
        overflow: getComputedStyle(element).overflowY,
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    assert.equal(m.viewport[0], width / 2);
    assert.equal(m.pageOverflow, 0);
    assert.equal(m.overlap, 0, "notification scroll viewport does not overlap controls");
    assert.equal(m.overflow, "auto");
    rows.push({ width, mode, phase, ...m });
    await page.screenshot({ path: join(output, width + "-" + mode + "-" + phase + ".png") });
    return stack;
  };
  const scrollNotice = async (page: Page, stack: Locator, notice: Locator) => {
    const box = await stack.boundingBox();
    assert.ok(box);
    const geometry = await stack.evaluate(el => {
      const r = el.getBoundingClientRect();
      let point: { x: number; y: number } | null = null;
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      // Nested notifications may consume a wheel gesture independently.
      // Find a real point whose nearest scrollable ancestor is the stack.
      for (let y = Math.max(0, r.top) + 2; y < Math.min(innerHeight, r.bottom); y += 2) {
        for (let x = Math.max(0, r.left) + 2; x < Math.min(innerWidth, r.right); x += 2) {
          let target = document.elementFromPoint(x, y);
          if (!el.contains(target)) continue;
          while (target && target !== el &&
            !(target.scrollHeight > target.clientHeight && /auto|scroll/.test(getComputedStyle(target).overflowY))) {
            target = target.parentElement;
          }
          if (target === el) { point = { x, y }; break; }
        }
        if (point) break;
      }
      return { clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, scrollTop: el.scrollTop,
        hit: el.contains(hit), hitClass: hit?.className.toString(), point };
    });
    console.log("notice scroll geometry", JSON.stringify(geometry));
    assert.ok(geometry.hit, "notification viewport must receive pointer input");
    if (geometry.scrollHeight > geometry.clientHeight) {
      const point = geometry.point ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const scrollState = () => stack.evaluate((el, p) => {
        const chain: { top: number; remaining: number; overflow: string; name: string }[] = [];
        let hit = document.elementFromPoint(p.x, p.y);
        while (hit && el.contains(hit)) {
          if (hit.scrollHeight > hit.clientHeight && /auto|scroll/.test(getComputedStyle(hit).overflowY)) {
            chain.push({ top: hit.scrollTop, remaining: hit.scrollHeight - hit.clientHeight - hit.scrollTop,
              overflow: getComputedStyle(hit).overscrollBehaviorY, name: hit.className.toString() });
          }
          if (hit === el) break;
          hit = hit.parentElement;
        }
        return { outer: el.scrollTop, chain };
      }, point);
      await page.mouse.move(point.x, point.y);
      // The warning may fill the entire scrollport. Scroll its own content
      // first, then let the next wheel gesture reach the outer container.
      for (let gesture = 0; gesture < 8; gesture++) {
        const before = await scrollState();
        if (before.outer > geometry.scrollTop) break;
        assert.ok(before.chain.length > 0, "wheel target must be in the notice scroll chain");
        const remaining = Math.max(...before.chain.map(item => item.remaining));
        assert.ok(remaining > 0, "a scrollable notice must have remaining content");
        await page.mouse.wheel(0, Math.max(100, remaining));
        await expect.poll(async () => JSON.stringify(await scrollState())).not.toBe(JSON.stringify(before));
        console.log("notice wheel", JSON.stringify(await scrollState()));
      }
      assert.ok((await scrollState()).outer > geometry.scrollTop, "outer notice must scroll by normal wheel input");
    } else {
      assert.ok(await notice.evaluate(el => {
        const parent = el.closest<HTMLElement>(".map-editor-page")!;
        const r = el.getBoundingClientRect(), p = parent.getBoundingClientRect();
        return r.top >= p.top && r.bottom <= p.bottom + 1 &&
          r.left >= p.left && r.right <= p.right + 1 && r.top >= 0 && r.bottom <= innerHeight;
      }), "non-scrolling notice must be fully visible");
    }
    // Every part of a long notice must fit in the scrollable content.
    const reachable = await notice.evaluate(el => {
      const parent = el.closest<HTMLElement>(".map-editor-page")!;
      const r = el.getBoundingClientRect();
      const p = parent.getBoundingClientRect();
      const end = r.bottom - p.top + parent.scrollTop;
      return end <= parent.scrollHeight + 1;
    });
    assert.ok(reachable);
  };
  selectFixture("focused");
  for (const width of [320, 390]) for (const mode of ["PRIOR", "KB", "INTEGRATION"] as Mode[]) {
    const page = await context.newPage();
    await page.setViewportSize({ width, height: width === 320 ? 900 : 844 });
    try {
      const fixture = await setup(page, server.resolvedUrls!.local[0]!, mode, 5, false, undefined, false, false, "normal");
      await fixture.open();
      await setZoom(page, 2);
      await page.getByRole("button", { name: "全体表示", exact: true }).click();
      const initial = JSON.stringify(fixture.map);
      const materials = page.locator(".learner-board [data-opens=materials]");
      // The open materials card intentionally occupies the same narrow display
      // area. Close it before reading the status, and verify the toggle itself.
      if (mode === "KB" && await materials.getAttribute("aria-expanded") === "true") {
        await materials.click();
        await expect(materials).toHaveAttribute("aria-expanded", "false");
      }
      const stack = await inspect(page, mode, "initial", width);
      if (mode === "PRIOR" || mode === "KB") {
        const notice = page.locator(mode === "PRIOR" ? ".experiment-seed-guidance" : "#kb-submission-guidance");
        await expect(notice).toBeVisible();
        await scrollNotice(page, stack, notice);
        await stack.evaluate(el => { el.scrollTop = 0; });
        if (mode === "KB") {
          await materials.click();
          await expect(materials).toHaveAttribute("aria-expanded", "true");
          await materials.click();
          await expect(materials).toHaveAttribute("aria-expanded", "false");
        }
      }
      if (mode === "PRIOR") {
        await setZoom(page, 1);
        await page.getByRole("button", { name: "＋ リンク", exact: true }).click();
        await page.getByLabel("リンク名").fill("未接続の人工関係語");
        await page.getByRole("button", { name: "接続を開始", exact: true }).click();
        const warning = page.locator(".map-editor-unconnected-link-warning");
        const submit = page.getByRole("button", { name: "最終提出", exact: true });
        await expect(warning).toBeVisible();
        await expect(submit).toBeDisabled();
        await setZoom(page, 2);
        const incomplete = await inspect(page, mode, "incomplete", width);
        await scrollNotice(page, incomplete, warning);
        await expect(submit).toBeDisabled();
        await incomplete.evaluate(el => { el.scrollTop = el.scrollHeight; });
        await inspect(page, mode, "scrolled", width);
        const graphRequests = () => fixture.requests.filter(request =>
          request.method !== "GET" && /\/api\/(maps|concepts|links)\//.test(request.path));
        assert.equal(graphRequests().length, 0, "unsubmitted draft has no graph writes");
        await page.getByRole("button", { name: "キャンセル", exact: true }).last().click();
        await expect.poll(() => graphRequests().map(({ method, path }) => [method, path])).toEqual([
          ["POST", "/api/maps/" + fixture.map.id + "/operation-cancellations/ADD_LINK"],
        ]);
        await expect(warning).toHaveCount(0);
      }
      assert.equal(JSON.stringify(fixture.map), initial);
      const writes = fixture.requests.filter(request =>
        request.method !== "GET" && /\/api\/(maps|concepts|links)\//.test(request.path));
      assert.deepEqual(writes.map(({ method, path }) => [method, path]), mode === "PRIOR"
        ? [["POST", "/api/maps/" + fixture.map.id + "/operation-cancellations/ADD_LINK"]]
        : [], "one explicit cancellation only; no map mutations");
    } finally {
      await page.close();
    }
  }
  console.log("Narrow board notices: 2 widths x 3 routes, wheel scrolling, incomplete link guard and cancel PASS");
} finally {
  await context?.close();
  await server.close();
  await writeFile(join(output, "results.json"), JSON.stringify(rows, null, 2));
}
