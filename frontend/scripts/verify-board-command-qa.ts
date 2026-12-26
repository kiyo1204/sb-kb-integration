// Item 41B-2: isolated synthetic API only. Run with the shared heavy-regression lock.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, expect } from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture, type Mode } from "./link-label-placement-fixture";

const output = process.env.BOARD_QA_OUTPUT;
assert(output && isAbsolute(output));
await mkdir(output, { recursive: false });
const baseline = process.env.BOARD_QA_BASELINE === "1";
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({
  root: process.env.BOARD_QA_BASELINE_ROOT ?? process.cwd(),
  configLoader: "runner",
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: true },
});
await server.listen();
const origin = server.resolvedUrls!.local[0]!;
const context = await chromium.launchPersistentContext(join(output, "profile"), {
  channel: "chromium",
  headless: true,
  viewport: { width: 1366, height: 768 },
  locale: "ja-JP",
  hasTouch: true,
  recordVideo: { dir: join(output, "video"), size: { width: 1366, height: 768 } },
});
const cases: Record<string, unknown>[] = [];
const routeSummary: Record<string, unknown>[] = [];
const routes: Array<{ run: "normal" | "rehearsal"; mode: Mode }> = [
  ...(["PRIOR", "KB", "INTEGRATION", "practice-SB", "practice-KB", "practice-INTEGRATION"] as Mode[]).map(mode => ({ run: "normal" as const, mode })),
  ...(["PRIOR", "KB", "INTEGRATION"] as Mode[]).map(mode => ({ run: "rehearsal" as const, mode })),
];
const widths = process.env.BOARD_QA_WIDTH ? process.env.BOARD_QA_WIDTH.split(",").map(Number) : baseline ? [390, 1366] : [320, 390, 768, 1280, 1366, 1440, 1920];
const zooms = process.env.BOARD_QA_ZOOM ? process.env.BOARD_QA_ZOOM.split(",").map(Number) : baseline ? [1, 2] : [1, 1.25, 1.5, 2];
const filter = process.env.BOARD_QA_CASE;
const started = Date.now();
let failures = 0;
try {
  await context.route("**/*", route => {
    const u = new URL(route.request().url());
    return u.origin === new URL(origin).origin ? route.continue() : route.abort();
  });
  const settings = context.pages()[0] ?? await context.newPage();
  await settings.goto("chrome://settings/appearance");
  await settings.waitForFunction(() =>
    typeof (globalThis as unknown as { chrome?: { settingsPrivate?: { setDefaultZoom?: (v: number) => void } } }).chrome?.settingsPrivate?.setDefaultZoom === "function",
  );
  selectFixture("focused");
  async function setZoom(page: import("playwright").Page, value: number) {
    await settings.evaluate(z => {
      (globalThis as unknown as { chrome: { settingsPrivate: { setDefaultZoom: (v: number) => void } } }).chrome.settingsPrivate.setDefaultZoom(z);
    }, value);
    await page.bringToFront();
    await page.waitForFunction(z => Math.abs(devicePixelRatio - z) < 0.03, value, { timeout: 15_000 });
  }
  const saveResults = async () => writeFile(join(output, "results.json"), JSON.stringify({
    baseline, elapsedSeconds: (Date.now() - started) / 1000, failures, cases, routeSummary,
  }, null, 2));
  for (const { run, mode } of routes) {
    const routeName = run + "-" + mode;
    if (filter && !routeName.includes(filter)) continue;
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    page.setDefaultNavigationTimeout(30000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    const routeRow: Record<string, unknown> = { run, mode, errors };
    routeSummary.push(routeRow);
    try {
      // The fixture seeds only artificial maps and intercepts the complete API.
      const fixture = await setup(page, origin, mode, 5, false, undefined, false, false, run);
      const canvas = await fixture.open();
      const port = canvas.locator("..");
      const board = page.locator(".learner-board:visible");
      if (!baseline) await expect(board).toHaveCount(1);
      const beforeGraph = JSON.stringify(fixture.map);
      const input = page.getByRole("textbox", { name: "操作コード", exact: true });
      const confirm = page.getByRole("button", { name: "確認へ進む", exact: true });
      const close = page.getByRole("button", { name: "入力を閉じる", exact: true });
      const originButton = baseline
        ? page.getByRole("button", { name: "マップを拡大", exact: true }).first()
        : port;
      for (const width of widths) {
        const height = width <= 1366 ? 768 : 900;
        await page.setViewportSize({ width, height });
        for (const zoom of zooms) {
          const key = routeName + "-" + width + "-" + Math.round(zoom * 100);
          const row: Record<string, unknown> = { run, mode, width, height, zoom, checks: {}, errors: [] };
          const checks = row.checks as Record<string, boolean>;
          const issues = row.errors as string[];
          cases.push(row);
          const check = async (name: string, fn: () => Promise<void>) => {
            try { await fn(); checks[name] = true; }
            catch (e) { checks[name] = false; issues.push(name + ": " + String(e).slice(0, 400)); }
          };
          try {
            await setZoom(page, zoom);
            row.metrics = await page.evaluate(() => ({ innerWidth, innerHeight, devicePixelRatio, horizontalOverflow: document.documentElement.scrollWidth - innerWidth }));
            await check("old-menu-absent", async () => {
              await expect(page.locator(".learner-operation-menu,.learner-command-menu-slot")).toHaveCount(0);
              await expect(page.getByRole("button", { name: "操作メニュー", exact: true, includeHidden: true })).toHaveCount(0);
              await expect(input).toHaveCount(0);
            });
            await originButton.focus();
            await check("old-key", async () => {
              await page.keyboard.press("Alt+Shift+k");
              await expect(input).toHaveCount(0);
            });
            await check("ime-altgraph-repeat", async () => {
              const prevented = await originButton.evaluate(el => {
                const variants: KeyboardEventInit[] = [
                  { ctrlKey: true, altKey: true, isComposing: true },
                  { ctrlKey: true, altKey: true, modifierAltGraph: true },
                  { ctrlKey: true, altKey: true, repeat: true },
                  { ctrlKey: true, altKey: true, shiftKey: true },
                  { ctrlKey: true, altKey: true, metaKey: true },
                ];
                return variants.map(init => {
                  const e = new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true, ...init });
                  el.dispatchEvent(e);
                  return e.defaultPrevented;
                });
              });
              assert(prevented.every(v => !v));
              await page.evaluate(() => window.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
              try {
                await page.keyboard.press("Control+Alt+k");
                await expect(input).toHaveCount(0);
              } finally { await page.evaluate(() => window.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))); }
              await expect(input).toHaveCount(0);
            });
            await check("native-dialog-guard", async () => {
              await page.evaluate(() => {
                const dlg = document.createElement("dialog");
                dlg.id = "qa-modal";
                dlg.textContent = "人工検証";
                document.body.append(dlg);
                dlg.showModal();
              });
              try { await page.keyboard.press("Control+Alt+k"); await expect(input).toHaveCount(0); }
              finally { await page.evaluate(() => document.getElementById("qa-modal")?.remove()); }
            });
            await originButton.focus();
            const scroll = await port.evaluate(el => [el.scrollLeft, el.scrollTop]);
            await check("shortcut-focus", async () => {
              await page.keyboard.press("Control+Alt+k");
              await expect(input).toBeFocused();
              await expect(input).toBeInViewport({ ratio: 1 });
            });
            if (await input.count()) {
              await input.fill("switch-code");
              await check("foreground", async () => {
                const hit = await page.locator(".learner-commands :is(input,button)").evaluateAll(els => els.map(el => {
                  const r = el.getBoundingClientRect();
                  const center = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                  return { name: el.tagName === "INPUT" ? "code" : el.textContent, rect: [r.x, r.y, r.width, r.height], inView: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1, hit: !!center && el.contains(center) };
                }));
                row.hit = hit;
                assert(hit.every(h => h.hit && h.inView), JSON.stringify(hit));
              });
              await check("tab-order", async () => {
                await input.focus();
                await page.keyboard.press("Tab");
                await expect(confirm).toBeFocused();
                await page.keyboard.press("Tab");
                await expect(close).toBeFocused();
                const ring = await close.evaluate(el => ({ style: getComputedStyle(el).outlineStyle, width: getComputedStyle(el).outlineWidth }));
                row.focusRing = ring;
                assert(ring.style !== "none" && parseFloat(ring.width) >= 1);
                await page.keyboard.press("Shift+Tab");
                await expect(confirm).toBeFocused();
                await page.keyboard.press("Shift+Tab");
                await expect(input).toBeFocused();
              });
              await check("undo-in-input", async () => {
                await input.fill("switch-code");
                await input.press("End");
                await page.keyboard.type("x");
                await page.keyboard.press("Control+z");
                assert.equal(await input.inputValue(), "switch-code");
                assert.equal(JSON.stringify(fixture.map), beforeGraph);
              });
              await page.screenshot({ path: join(output, key + "-command.png") });
              await check("escape-focus", async () => {
                await input.press("Escape");
                await expect(input).toHaveCount(0);
                await expect(originButton).toBeFocused();
                assert.deepEqual(await port.evaluate(el => [el.scrollLeft, el.scrollTop]), scroll);
              });
              // Recover only in the isolated fixture after recording a failed assertion.
              if (await input.count()) await close.click().catch(() => {});
            }
            if (!baseline) {
              await check("no-overflow-countdown", async () => {
                const data = await board.evaluate(el => ({
                  overflow: document.documentElement.scrollWidth - innerWidth,
                  text: (el as HTMLElement).innerText,
                  controls: Array.from(el.querySelectorAll<HTMLElement>(".board-tools button,.learner-map-view-actions button,.map-editor-header-actions > button"))
                    .filter(b => !b.hasAttribute("disabled") && b.getClientRects().length)
                    .map(b => {
                      const r = b.getBoundingClientRect();
                      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                      return { name: b.getAttribute("aria-label") ?? b.textContent?.trim(), hit: !!hit && b.contains(hit), rect: [r.x,r.y,r.width,r.height] };
                    }),
                }));
                row.controls = data.controls;
                assert.equal(data.overflow, 0);
                assert(!/残り時間|残り\s*\d/.test(data.text));
              });
              await check("control-reachability", async () => {
                const controls = await board.evaluate(el => {
                  const items = Array.from(el.querySelectorAll<HTMLElement>(".board-tools button,.learner-map-view-actions button,.map-editor-header-actions > button"))
                    .filter(b => !b.hasAttribute("disabled") && b.getClientRects().length);
                  const hit = (b: HTMLElement) => {
                    const r = b.getBoundingClientRect();
                    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                    return !!top && b.contains(top);
                  };
                  return items.map(b => {
                    const initial = hit(b);
                    if (!initial) b.scrollIntoView({ block: "nearest", inline: "nearest" });
                    b.focus();
                    const bounds = b.getBoundingClientRect();
                    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
                    let textClipped = false;
                    let t: Node | null;
                    while ((t = walker.nextNode())) {
                      if (!t.textContent?.trim()) continue;
                      const range = document.createRange();
                      range.selectNodeContents(t);
                      const rects = Array.from(range.getClientRects());
                      if (rects.some(r => r.left < Math.max(0,bounds.left)-1 || r.right > Math.min(innerWidth,bounds.right)+1 || r.top < Math.max(0,bounds.top)-1 || r.bottom > Math.min(innerHeight,bounds.bottom)+1)) textClipped = true;
                    }
                    return { name: b.getAttribute("aria-label") ?? b.textContent?.trim(), initial, afterScroll: hit(b), focus: b === document.activeElement, textClipped, bounds: [bounds.x,bounds.y,bounds.width,bounds.height] };
                  });
                });
                row.reachability = controls;
                row.clippedLabels = controls.filter(c => c.textClipped).map(c => c.name);
                assert(controls.every(c => c.name && c.afterScroll && c.focus), JSON.stringify(controls.filter(c => !c.afterScroll || !c.focus || !c.name)));
              });
              row.layout = await board.evaluate(el => {
                const bounds = (n: Element) => {
                  const r = n.getBoundingClientRect();
                  return { x:r.x,y:r.y,w:r.width,h:r.height };
                };
                const panels = Array.from(el.querySelectorAll(".map-editor-title,.tutorial-map-heading,.map-editor-header-actions,.learner-map-view-actions,.board-tools,.board-legend,.tutorial-task-progress,.map-editor-drawer")).filter(n=>n.getClientRects().length).map(n=>({name:n.className,...bounds(n)}));
                const title = el.querySelector(".map-editor-title h1,.tutorial-map-heading h1");
                const status = el.querySelector(".map-editor-title .map-editor-save-status,.map-editor-header-actions > .tutorial-save-status");
                const intersect = (a: {x:number,y:number,w:number,h:number},b: {x:number,y:number,w:number,h:number}) => Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
                const overlaps = panels.flatMap((a,i)=>panels.slice(i+1).map(b=>({a:a.name,b:b.name,area:intersect(a,b)}))).filter(x=>x.area>0);
                const area = innerWidth*innerHeight;
                // Exact union of visible panel rectangles, clipped to the viewport.
                const rects=panels.map(r=>({x1:Math.max(0,r.x),x2:Math.min(innerWidth,r.x+r.w),y1:Math.max(0,r.y),y2:Math.min(innerHeight,r.y+r.h)})).filter(r=>r.x2>r.x1&&r.y2>r.y1);
                const xs=[...new Set(rects.flatMap(r=>[r.x1,r.x2]))].sort((a,b)=>a-b);
                let covered=0;
                for(let i=1;i<xs.length;i++){const intervals=rects.filter(r=>r.x1<xs[i]&&r.x2>xs[i-1]).map(r=>[r.y1,r.y2]).sort((a,b)=>a[0]-b[0]);let end=0,total=0;for(const [a,b] of intervals){total+=Math.max(0,b-Math.max(a,end));end=Math.max(end,b)}covered+=(xs[i]-xs[i-1])*total;}
                return {panels, overlaps, titleStatusOverlap:title&&status?intersect(bounds(title),bounds(status)):0, canvasVisibleArea:area-covered, viewportArea:area};
              });
              await check("zoom-and-fit-focus", async () => {
                const zoomButton = board.getByRole("button", { name: "マップを拡大", exact: true });
                const fit = board.getByRole("button", { name: "全体表示", exact: true }).last();
                // Actual keyboard activation avoids overlooking a focus problem.
                await zoomButton.focus();
                await page.keyboard.press("Enter");
                await expect(zoomButton).toBeFocused();
                await page.keyboard.press("Control+Alt+k");
                await expect(input).toBeFocused();
                await input.press("Escape");
                await expect(zoomButton).toBeFocused();
                await fit.focus();
                await page.keyboard.press("Enter");
                await expect.poll(() => port.evaluate(el => [el.scrollLeft, el.scrollTop])).toEqual([0, 0]);
                await expect(fit).toBeFocused();
              });
            }
            await page.screenshot({ path: join(output, key + "-map.png") });
          } catch (e) { issues.push("case: " + String(e).slice(0, 400)); }
          finally {
            row.pass = issues.length === 0;
            if (!row.pass) {
              failures++;
              await page.screenshot({ path: join(output, key + "-error.png") }).catch(() => {});
            }
            console.log(key, row.pass ? "PASS" : issues.join(" | "));
            await saveResults();
          }
        }
      }
      if (!baseline) {
        await page.setViewportSize({ width: 1366, height: 768 });
        await setZoom(page, 1);
        const actions: Record<string, unknown> = {};
        routeRow.inputDevices = actions;
        const perform = async (name: string, fn: () => Promise<void>) => {
          try { await fn(); actions[name] = "PASS"; }
          catch (e) { failures++; actions[name] = String(e).slice(0, 450); }
        };
        const exposedBackground = async () => {
          await port.evaluate(el => el.scrollTo(0, 0));
          const point = await port.evaluate(el => {
            const bounds = el.getBoundingClientRect();
            const isBackground = (x: number, y: number) => {
              const hit = document.elementFromPoint(x, y);
              return hit === el || (hit && el.contains(hit) && hit.matches(".concept-canvas, .concept-edges"));
            };
            // Chromium may retarget touches near a control. Exercise genuinely empty canvas.
            for (let y = bounds.top + 190; y < bounds.bottom - 85; y += 24) {
              for (let x = bounds.left + 190; x < bounds.right - 85; x += 24) {
                if ([-36, -18, 0, 18, 36].every(dx => [-36, -18, 0, 18, 36]
                  .every(dy => isBackground(x + dx, y + dy)))) return { x, y };
              }
            }
            return null;
          });
          assert(point, "An exposed canvas background must be reachable");
          return point;
        };
        for (const device of ["mouse", "touch", "pen"] as const) await perform(device + "-background-drag", async () => {
          const { x, y } = await exposedBackground();
          const start = await port.evaluate(el => el.scrollTop);
          assert.ok(await port.evaluate(el => el.scrollHeight > el.clientHeight));
          const before = JSON.stringify(fixture.map);
          const requestCount = fixture.requests.length;
          await port.evaluate(el => {
            el.removeAttribute("data-qa-pointer");
            el.addEventListener("pointerdown", event => {
              const origin = event.target;
              const background = origin === el || (origin instanceof Element && origin.matches(".concept-canvas,.concept-edges"));
              el.setAttribute("data-qa-pointer", background ? event.pointerType : "hit-editor-target");
            }, { capture: true, once: true });
          });
          if (device === "mouse") {
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x - 36, y - 42, { steps: 3 });
            await page.mouse.up();
          } else {
            const session = await context.newCDPSession(page);
            try {
              if (device === "touch") {
                await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
                await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
                await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - 36, y: y - 42 }] });
                await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
              } else {
                await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, pointerType: "pen" });
                await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x - 36, y: y - 42, buttons: 1, pointerType: "pen" });
                await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x - 36, y: y - 42, button: "left", buttons: 0, clickCount: 1, pointerType: "pen" });
              }
            } finally { await session.detach(); }
          }
          await expect(port).toHaveAttribute("data-qa-pointer", device);
          await expect.poll(() => port.evaluate(el => el.scrollTop)).toBeGreaterThan(start);
          await expect(board.locator("[data-background-dragging]")).toHaveCount(0);
          assert.equal(JSON.stringify(fixture.map), before);
          assert.deepEqual(fixture.requests.slice(requestCount).filter(r => /\/api\/(maps|concepts|links)\//.test(r.path)), []);
        });
        await perform("canvas-command-escape", async () => {
          await port.focus();
          await page.keyboard.press("Control+Alt+k");
          await expect(input).toBeFocused();
          await input.press("Escape");
          await expect(port).toBeFocused();
        });
        if (await board.locator("[data-opens]").count()) await perform("panel-command-escape", async () => {
          const toggle = board.locator("[data-opens]").first();
          if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
          await toggle.focus();
          await page.keyboard.press("Control+Alt+k");
          await expect(input).toBeFocused();
          await input.press("Escape");
          await expect(toggle).toBeFocused();
          await expect(toggle).toHaveAttribute("aria-expanded", "true");
          await page.keyboard.press("Escape");
          await expect(toggle).toHaveAttribute("aria-expanded", "false");
        }); else actions["panel-command-escape"] = "N/A";
      }
      // Graph writes must not be introduced by display and shortcut operations.
      const writes = fixture.requests.filter(r => /\/api\/(maps|concepts|links)\//.test(r.path));
      routeRow.writePaths = writes.map(r => r.path);
      routeRow.graphWrites = writes.length;
      routeRow.graphUnchanged = JSON.stringify(fixture.map) === beforeGraph;
      if (writes.length || routeRow.graphUnchanged !== true || errors.length) failures++;
    } catch (e) {
      failures++;
      routeRow.error = String(e).slice(0, 600);
      console.error(routeName, routeRow.error);
    } finally {
      routeRow.video = await page.video()?.path().catch(() => undefined);
      await page.close();
      await saveResults();
    }
  }
} finally {
  await context.close();
  await server.close();
  await writeFile(join(output, "results.json"), JSON.stringify({ baseline, elapsedSeconds: (Date.now() - started) / 1000, failures, cases, routeSummary }, null, 2));
}
if (failures) process.exitCode = 1;
