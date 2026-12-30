import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "playwright/test";
import { createServer, preview } from "vite";
import { setup, selectFixture, type Mode } from "./link-label-placement-fixture";

process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const cache = await mkdtemp(join(tmpdir(), "sbkb-editor-dismiss-"));
const site = process.env.EDITOR_DIST;
const server = site
  ? await preview({ build: { outDir: site }, preview: { host: "127.0.0.1", port: 0 } })
  : await createServer({ cacheDir: cache, server: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium" });
try {
  if ("listen" in server) await server.listen();
  selectFixture("focused");
  const modes: Mode[] = ["PRIOR", "KB", "INTEGRATION", "practice-SB", "practice-KB", "practice-INTEGRATION"];
  const baseline = process.env.EDITOR_BASELINE === "1";
  const selected = process.env.EDITOR_MODE ? modes.filter(mode => mode === process.env.EDITOR_MODE) : modes;
  assert.ok(selected.length);
  for (const mode of selected) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, hasTouch: true,
      ...(process.env.EDITOR_VIDEO ? { recordVideo: { dir: process.env.EDITOR_VIDEO, size: { width: 1366, height: 768 } } } : {}),
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.setDefaultNavigationTimeout(45000);
    const f = await setup(page, server.resolvedUrls!.local[0]!, mode, 5, false, undefined, false, false, "normal", "domcontentloaded");
    const canvas = await f.open();
    const initial = JSON.stringify(f.map);
    const initialPractice = f.practice ? await page.evaluate(key => sessionStorage.getItem(key), f.practiceKey) : null;
    const drawer = page.locator(".learner-board .map-editor-drawer:visible");
    const link = canvas.locator(".link-connector-label").first();
    const concept = canvas.locator(".concept-node").nth(1);
    const empty = () => page.evaluate(() => {
      for (let y = 120; y < 600; y += 26) {
        for (let x = 160; x < 910; x += 30) {
          const target = document.elementFromPoint(x,y);
          if (target?.closest(".concept-canvas") && !target.closest(".concept-node,.link-connector,path,button")) return { x, y };
        }
      }
      throw Error("No empty canvas");
    });
    const {x,y} = await empty();
    async function outside(accept: boolean) {
      const point = await empty();
      const prompt = page.waitForEvent('dialog');
      const click = page.mouse.click(point.x, point.y);
      const dialog = await prompt;
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      await click;
    }
    await link.click();
    await expect(drawer).toBeVisible();
    const capture = process.env.EDITOR_CAPTURE;
    if (capture) await page.screenshot({path:capture + "-" + mode + ".png"});
    if (baseline) {
      await concept.press("Enter");
      await expect(drawer.getByRole("heading", { name: /概念/ })).toBeVisible();
      if (capture) await page.screenshot({path:capture + "-concept-" + mode + ".png"});
      await context.close();
      continue;
    }
    await expect(drawer.locator(".map-editor-drawer-hint").filter({hasText:"→"})).toBeVisible();
    if (mode === "PRIOR" || mode === "practice-SB") {
      await drawer.getByRole("button", { name: "編集欄を閉じる" }).focus();
      await page.keyboard.press("Tab");
      await expect(drawer.getByLabel("リンク名", { exact: true })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(drawer.getByRole("button", { name: "接続を解除" })).toBeFocused();
    }
    await expect(drawer.getByRole("button", { name: "接続を解除", exact: true })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "接続を編集", exact: true })).toHaveCount(0);
    await drawer.locator("h2").click();
    await expect(drawer).toBeVisible();
    const displayMutations = () => f.requests.filter(({path}) =>
      /\/(concepts|links|graph|events|operation-cancellations|undo-redo)(\/|$)/.test(path));
    const beforeOutsideDrag = displayMutations();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 24, y + 24, { steps: 4 });
    await page.mouse.up();
    await expect(drawer).toHaveCount(0);
    assert.deepEqual(displayMutations(), beforeOutsideDrag, "Outside drag issued a graph, history or event mutation");
    await link.press("Enter");
    await expect(drawer).toBeVisible();
    await page.mouse.wheel(0, 30);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
    await expect(drawer).toBeVisible();
    const outsidePoint = await empty();
    await page.mouse.click(outsidePoint.x, outsidePoint.y);
    await expect(drawer).toHaveCount(0);
    await expect(canvas.locator(".link-connector.is-selected")).toHaveCount(0);
    await link.click();
    await page.keyboard.press("Escape");
    // The existing single-click delay is 280ms. The pending gesture must be canceled.
    await page.waitForTimeout(330);
    await expect(drawer).toHaveCount(0);
    await page.evaluate(() => {
      const schedule = window.setTimeout;
      window.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (delay !== 280 || typeof callback !== "function") return schedule(callback, delay, ...args);
        window.setTimeout = schedule;
        return schedule(() => {
          callback(...args);
          const target = document.activeElement ?? document.body;
          target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          document.documentElement.setAttribute("data-editor-escape-after-delay", "true");
        }, delay);
      }) as typeof window.setTimeout;
    });
    await link.click();
    await expect(page.locator("html")).toHaveAttribute("data-editor-escape-after-delay", "true");
    await expect(drawer).toHaveCount(0);
    await concept.press("Enter");
    await expect(drawer).toBeVisible();
    if (capture) await page.screenshot({path:capture + "-concept-" + mode + ".png"});
    const tap = await empty();
    await page.touchscreen.tap(tap.x,tap.y);
    await expect(drawer).toHaveCount(0);
    await link.press("Enter");
    await expect(drawer).toBeVisible();
    const target = await empty();
    const pen = await context.newCDPSession(page);
    await pen.send("Input.dispatchMouseEvent", { type: "mousePressed", pointerType: "pen", button: "left", clickCount: 1, ...target });
    await pen.send("Input.dispatchMouseEvent", { type: "mouseReleased", pointerType: "pen", button: "left", clickCount: 1, ...target });
    await expect(drawer).toHaveCount(0);
    if (mode === "practice-KB") {
      await link.press("Enter");
      await expect(drawer).toBeVisible();
      const point = await empty();
      const move = { x: point.x + 27, y: point.y + 16 };
      const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", points: {x:number;y:number}[]) =>
        pen.send("Input.dispatchTouchEvent", { type, touchPoints: points });
      await touch("touchStart",[point]);
      await touch("touchCancel",[]);
      await expect(drawer).toBeVisible();
      await touch("touchStart",[point]);
      await touch("touchMove",[move]);
      await touch("touchEnd",[]);
      await expect(drawer).toHaveCount(0);

      await link.press("Enter");
      await expect(drawer).toBeVisible();
      const start = await empty();
      const dev = { pointerType: "pen" as const, button: "left" as const, clickCount: 1 };
      await pen.send("Input.dispatchMouseEvent",{ ...dev, ...start, type:"mousePressed",buttons:1 });
      const end = { x:start.x+26,y:start.y+17 };
      await pen.send("Input.dispatchMouseEvent",{ ...dev, ...end, type:"mouseMoved",buttons:1 });
      await pen.send("Input.dispatchMouseEvent",{ ...dev, ...end, type:"mouseReleased",buttons:0 });
      await expect(drawer).toHaveCount(0);
    }
    await pen.detach();
    await link.press("Enter");
    await expect(drawer).toBeVisible();
    const close = drawer.getByRole("button", { name: /編集欄を閉じる|編集を閉じる/ });
    await close.focus();
    await close.dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(link).toBeFocused();
    await concept.press("Enter");
    const input = drawer.locator("input:enabled");
    const editable = !["KB", "practice-KB"].includes(mode);
    await expect(input).toHaveCount(editable ? 1 : 0);
    if (editable) {
      await input.fill("下書きを保持");
      await input.press("Control+a");
      await expect(drawer).toBeVisible();
      const otherNode = canvas.locator(".concept-node").nth(2);
      const box = await otherNode.boundingBox();
      assert.ok(box);
      const position = await otherNode.getAttribute("style");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const pending = page.waitForEvent("dialog");
      const move = page.mouse.move(box.x + box.width / 2 + 16, box.y + box.height / 2 + 15);
      await (await pending).dismiss();
      await move;
      await page.mouse.up();
      await expect(otherNode).toHaveAttribute("style", position!);
      await expect(input).toHaveValue("下書きを保持");
      await outside(false);
      await expect(input).toHaveValue("下書きを保持");
      await outside(true);
      await expect(drawer).toHaveCount(0);
    }
    await concept.press("Enter");
    await expect(drawer.getByRole("heading", { name: /概念/ })).toBeVisible();
    await canvas.locator(".concept-node").nth(2).press("Enter");
    await expect(drawer.getByRole("heading", { name: /概念/ })).toBeVisible();
    await link.press("Enter");
    await expect(drawer.getByRole("heading", { name: /リンク/ })).toBeVisible();
    await canvas.locator(".link-connector-label").nth(1).press("Enter");
    await expect(canvas.locator(".link-connector").nth(1)).toHaveClass(/is-selected/);
    await expect(input).toHaveCount(editable ? 1 : 0);
    if (editable) {
      await input.fill("未保存の関係語");
      await outside(false);
      await expect(input).toHaveValue("未保存の関係語");
      await outside(true);
      await expect(drawer).toHaveCount(0);
    }
    assert.deepEqual(f.requests.filter(r => /\/(concepts|links|graph)(\/|$)/.test(r.path)), []);
    assert.equal(JSON.stringify(f.map), initial);
    if (f.practice) assert.equal(await page.evaluate(key => sessionStorage.getItem(key), f.practiceKey), initialPractice);
    if (mode === "PRIOR") {
      await link.press("Enter");
      const deletion = page.getByRole("dialog");
      await drawer.getByRole("button", { name: "リンクを削除", exact: true }).click();
      await expect(deletion).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(deletion).toHaveCount(0);
      await expect(drawer).toBeVisible();
      assert.deepEqual(f.requests.filter(r => /\/(concepts|links|graph)(\/|$)/.test(r.path)), []);

      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const writes: string[] = [];
      await page.route("**/api/links/*/label", async route => {
        writes.push(route.request().method());
        await gate;
        await route.fulfill({ status: 503, json: { error: "synthetic_write_failure" } });
      });
      await input.fill("保存失敗時に残す下書き");
      await drawer.getByRole("button", { name: "保存", exact: true }).click();
      try {
        await expect(drawer.getByRole("button", { name: "保存中…", exact: true })).toBeDisabled();
        const point = await empty();
        await page.mouse.click(point.x, point.y);
        await page.keyboard.press("Escape");
        await expect(drawer).toBeVisible();
      } finally {
        release();
      }
      await expect(input).toBeEnabled();
      await expect(input).toHaveValue("保存失敗時に残す下書き");
      await outside(false);
      await expect(input).toHaveValue("保存失敗時に残す下書き");
      assert.deepEqual(writes, ["PATCH"]);
      assert.equal(JSON.stringify(f.map), initial);
      await outside(true);
    }
    // A real drag of a different node closes the editor and saves the node
    // exactly once. Display-only writes were checked before this operation.
    if (mode === "KB" || mode === "practice-KB") {
      await link.press("Enter");
      const moving = canvas.locator(".concept-node").nth(2);
      const box = await moving.boundingBox();
      assert.ok(box);
      const originalPosition = await moving.getAttribute("style");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2 + 16);
      await page.mouse.up();
      await expect(drawer).toHaveCount(0);
      await expect(moving).not.toHaveAttribute("style", originalPosition!);
      if (!f.practice)
        await expect.poll(() => f.requests.filter(r => r.path.endsWith("/position")).length).toBe(1);
    }
    if (mode === "PRIOR") {
      // Exercise another link's real drag route independently of the
      // synthetic failure handler for the first link's label saving.
      await link.press("Enter");
      const other = canvas.locator(".link-connector-label").nth(1);
      const connector = canvas.locator(".link-connector").nth(1);
      const box = await other.boundingBox();
      assert.ok(box);
      const style = await connector.getAttribute("style");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2 + 16,{steps:5});
      await page.mouse.up();
      await expect(drawer).toHaveCount(0);
      await expect(connector).not.toHaveAttribute("style",style!);
      await expect.poll(() => f.requests.filter(r => r.path.includes("/links/") && r.path.endsWith("/position")).length).toBe(1);
    }
    console.log(mode, "OK");
    const recording = page.video();
    await context.close();
    if (recording && process.env.EDITOR_VIDEO) {
      await recording.saveAs(`${process.env.EDITOR_VIDEO}/${mode}.webm`);
      await recording.delete();
    }
  }
} finally {
  for (const context of browser.contexts()) await context.close();
  await browser.close();
  if ("close" in server) await server.close();
  else await new Promise<void>(resolve => server.httpServer.close(() => resolve()));
  await rm(cache, { recursive: true, force: true });
}
