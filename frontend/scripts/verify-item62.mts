import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, expect } from "playwright/test";
import { createServer } from "vite";
import {
  setup,
  selectFixture,
} from "./link-label-placement-fixture.ts";
const runner = process.env.ITEM62_OUTPUT;
assert.ok(runner);
await mkdir(runner + "/evidence", { recursive: true });
const profile = runner + "/profile";
const output = runner + "/deliver/media";
const rows = [];
const conditions = [
  [768, 2],
  [1024, 1.5],
  [1024, 2],
  [1280, 2],
  [1366, 2],
  [1440, 2],
];
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const site = await createServer({
  root: process.cwd(),
  configLoader: "runner",
  cacheDir: runner + "/vite",
  server: { host: "127.0.0.1", port: 0, strictPort: false },
});
await site.listen();
const origin = site.resolvedUrls.local[0];
await mkdir(output, { recursive: true });
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
  viewport: { width: 1366, height: 768 },
  hasTouch: true,
  locale: "ja-JP",
});
async function hit(locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect(),
      x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    return {
      x,
      y,
      width: r.width,
      height: r.height,
      hit: !!top && el.contains(top),
      blocker: top?.getAttribute("class") ?? null,
    };
  });
}
async function changeZoom(settings, page, width, zoom) {
  await page.setViewportSize({ width, height: 768 });
  await settings.evaluate(
    (value) => globalThis.chrome.settingsPrivate.setDefaultZoom(value),
    zoom,
  );
  await page.bringToFront();
  await page.waitForFunction(
    ([w, z]) =>
      Math.abs(devicePixelRatio - z) < 0.03 &&
      Math.abs(innerWidth - w / z) < 1.1,
    [width, zoom],
  );
}
async function pointer(page, cdp, device, type, x, y) {
  if (device === "mouse") {
    await page.mouse.move(x, y);
    if (type === "down") await page.mouse.down();
    if (type === "up") await page.mouse.up();
  } else if (device === "pen") {
    await cdp.send("Input.dispatchMouseEvent", {
      x,
      y,
      pointerType: "pen",
      button: type === "move" ? "none" : "left",
      buttons: type === "up" ? 0 : 1,
      type: { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" }[
        type
      ],
    });
  } else {
    await cdp.send("Input.dispatchTouchEvent", {
      type: { down: "touchStart", move: "touchMove", up: "touchEnd" }[type],
      touchPoints: type === "up" ? [] : [{ x, y, id: 1 }],
    });
  }
}
try {
  const settings = context.pages()[0];
  await settings.goto("chrome://settings/appearance");
  await settings.waitForFunction(
    () =>
      typeof globalThis.chrome?.settingsPrivate?.setDefaultZoom === "function",
  );
  await context.route("**/*", (r) =>
    new URL(r.request().url()).origin === new URL(origin).origin
      ? r.continue()
      : r.abort(),
  );
  for (const [width, zoom] of conditions) {
    for (const device of ["mouse", "touch", "pen"]) {
      const page = await context.newPage();
      page.setDefaultTimeout(4500);
      page.setDefaultNavigationTimeout(45000);
      const row = { width, zoom, device };
      const name = "item62-" + width + "-" + Math.round(zoom * 100);
      rows.push(row);
      try {
        selectFixture("focused");
        const fixture = await setup(page, origin, "PRIOR", 5);
        const canvas = await fixture.open();
        await changeZoom(settings, page, width, zoom);
        const viewport = canvas.locator("..");
        await page
          .getByRole("button", { name: "＋ リンク", exact: true })
          .click();
        await page.getByLabel("リンク名", { exact: true }).fill("関係する");
        const writes = () =>
          fixture.requests.filter(
            (r) =>
              /\/(maps|concepts|links)\//.test(r.path) &&
              !r.path.includes("/operation-cancellations/"),
          );
        const before = writes().length,
          saved = JSON.stringify(fixture.map);
        await page
          .getByRole("button", { name: "接続を開始", exact: true })
          .click();
        const draft = canvas.locator(".link-connector.is-temporary");
        await expect(draft).toHaveCount(1);
        const status = page.locator(".map-editor-link-creation-status");
        await expect(status).toHaveCount(1);
        row.initial = await Promise.all(
          [".is-source", ".is-target"].map((s) => hit(draft.locator(s))),
        );
        row.status = await status.boundingBox();
        row.cancel = await hit(
          status.getByRole("button", { name: "キャンセル", exact: true }),
        );
        row.view = await viewport.evaluate((el) => [
          el.scrollLeft,
          el.scrollTop,
          el.scrollWidth,
          el.scrollHeight,
          el.clientWidth,
          el.clientHeight,
        ]);
        row.position = await draft.evaluate((el) => [
          el.style.left,
          el.style.top,
        ]);
        row.mapZoom = await page.getByLabel("現在の倍率").innerText();
        if (device === "mouse") {
          row.image = name + ".png";
          await page.screenshot({
            path: output + "/" + row.image,
            scale: "css",
          });
        }
        {
          const cdp = await context.newCDPSession(page);
          row.actions = [];
          for (const side of ["source", "target"]) {
            const handle = draft.locator(".is-" + side);
            const start = await hit(handle);
            assert.ok(start.hit, JSON.stringify(start));
            await handle.evaluate((el) =>
              el.addEventListener(
                "pointerdown",
                (e) => (el.dataset.received = e.pointerType),
                { once: true },
              ),
            );
            await pointer(page, cdp, device, "down", start.x, start.y);
            await expect(handle).toHaveClass(/is-connecting/);
            await pointer(page, cdp, device, "up", start.x, start.y);
            await expect(handle).not.toHaveClass(/is-connecting/);
            await expect(handle).toHaveAttribute("data-received", device);
            const from = await hit(handle);
            await pointer(page, cdp, device, "down", from.x, from.y);
            const nextX = from.x + (from.x < row.view[4] / 2 ? 32 : -32);
            await pointer(page, cdp, device, "move", nextX, from.y - 12);
            await expect(handle).toHaveClass(/is-connecting/);
            await expect(
              canvas.locator(
                ".connection-preview-path:not(.connection-handle-guide)",
              ),
            ).toHaveCount(1);
            await page.keyboard.press("Escape");
            await pointer(page, cdp, device, "up", nextX, from.y - 12);
            await expect(handle).not.toHaveClass(/is-connecting/);
            await expect(handle).not.toHaveClass(/is-connected/);
            row.actions.push(side + " click, drag and Escape");
          }
          assert.equal(writes().length, before);
          assert.equal(JSON.stringify(fixture.map), saved);
          row.writes = 0;
          const manual = await viewport.evaluate((el) => {
            el.scrollBy(0, -25);
            return el.scrollTop;
          });
          assert.notEqual(manual, row.view[1]);
          await page.keyboard.press("Control+Alt+k");
          await page.keyboard.press("Escape");
          await page.waitForTimeout(350);
          assert.equal(await viewport.evaluate((el) => el.scrollTop), manual);
          row.manual = manual;
          assert.equal(row.mapZoom, "100%");
          assert.ok(row.cancel.hit);
          await status
            .getByRole("button", { name: "キャンセル", exact: true })
            .click();
          await expect(draft).toHaveCount(0);
          assert.equal(writes().length, before);
        }
      } catch (e) {
        row.error = String(e).slice(0, 500);
      } finally {
        await page.close();
        await writeFile(
          runner + "/results.json",
          JSON.stringify(rows, null, 2),
        );
        console.log(
          width,
          zoom,
          device,
          JSON.stringify([
            row.initial?.map((h) => h.hit),
            row.view,
            row.error ?? null,
          ]),
        );
      }
    }
  }
} finally {
  await context.close();
  await site.close();
}
if (rows.some((row) => row.error)) process.exitCode = 1;

assert.equal(rows.length, 18);
