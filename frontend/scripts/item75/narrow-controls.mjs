// Run on the same local build as laptop.mjs. No API or external profile.
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { selectFixture, setup } from "../link-label-placement-fixture.ts";
import { settle } from "./measure.mjs";

const runs = ["normal", "rehearsal"];
const practice = ["practice-SB", "practice-KB", "practice-INTEGRATION"];
const cases = [
  ...runs.flatMap((run) => [
    [run, "PRIOR", 320, 2, "最終提出"],
    [run, "INTEGRATION", 320, 1.25, "最終提出"],
    [run, "INTEGRATION", 320, 2, "マージ"],
  ]),
  ["normal", "practice-INTEGRATION", 320, 2, "マージ"],
  ...[390, 348].flatMap((width) =>
    practice.map((mode) => ["normal", mode, width, 2, "全体表示"]),
  ),
];

// Check actual glyphs, clipping ancestors, hit targets and scroll position.
// Do not let a locator click or scrollIntoView hide a broken initial layout.
function inspect(button) {
  const bar = button.closest(".board-tools,.map-editor-header-actions,.learner-map-view-actions");
  const r = button.getBoundingClientRect();
  let left = Math.max(0, r.left), top = Math.max(0, r.top);
  let right = Math.min(innerWidth, r.right), bottom = Math.min(innerHeight, r.bottom);
  for (let el = button.parentElement; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (s.overflowX !== "visible") {
      left = Math.max(left, box.left + el.clientLeft);
      right = Math.min(right, box.left + el.clientLeft + el.clientWidth);
    }
    if (s.overflowY !== "visible") {
      top = Math.max(top, box.top + el.clientTop);
      bottom = Math.min(bottom, box.top + el.clientTop + el.clientHeight);
    }
    if (s.position === "fixed") break;
  }
  const inside = (box) =>
    box.left >= left - 0.02 && box.right <= right + 0.02 &&
    box.top >= top - 0.02 && box.bottom <= bottom + 0.02;
  const hit = (x, y) => button.contains(document.elementFromPoint(x, y));
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  const range = new Range();
  const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let i = 0; i < node.length; i++) {
      const c = node.data[i];
      if (!c.trim()) continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const box = range.getBoundingClientRect();
      if (box.width && box.height && inside(box) &&
          hit(box.x + box.width / 2, box.y + box.height / 2)) text += c;
    }
  }
  return {
    x, y, text, full: inside(r), width: r.width, height: r.height,
    hit: hit(x, y) && hit(r.x + 2, y) && hit(r.right - 2, y) &&
      hit(x, r.y + 2) && hit(x, r.bottom - 2),
    scroll: bar.scrollLeft, font: getComputedStyle(button).fontSize,
    focused: document.activeElement === button,
    overflow: document.documentElement.scrollWidth - innerWidth,
  };
}

function verify(row, label) {
  assert.equal(row.text, label);
  assert(row.full && row.hit && row.width >= 44 && row.height >= 44);
  assert.equal(row.scroll, 0);
  assert.equal(row.overflow, 0);
  assert.equal(row.font, { 最終提出: "14px", マージ: "12px", 全体表示: "13px" }[label]);
}

// At 174 CSS px an outward ring can hide the last digit of "100%".
async function checkZoomFocus(page, board, fit, percent, mode) {
  const minus = board.getByRole("button", { name: "マップを縮小", exact: true });
  const plus = board.getByRole("button", { name: "マップを拡大", exact: true });
  for (let i = 0; i < 44; i++) {
    await page.keyboard.press("Tab");
    if (await minus.evaluate((n) => document.activeElement === n)) break;
  }
  for (const button of [minus, plus, fit]) {
    if (button !== minus) await page.keyboard.press("Tab");
    assert((await settle(page, ".learner-board")).stable);
    const b = await button.evaluate(inspect);
    assert(b.focused && b.full && b.hit && b.width >= 44 && b.height >= 44);
    assert.equal(b.scroll, 0);
    assert.equal(b.overflow, 0);
    const ring = await button.evaluate((n) => {
      const style = getComputedStyle(n);
      const width = parseFloat(style.outlineWidth);
      return n.matches(":focus-visible") && style.outlineStyle === "solid" &&
        style.outlineColor === "rgb(37, 99, 235)" && width === 3 &&
        width + parseFloat(style.outlineOffset) <= 0;
    });
    assert(ring, mode + " 348px " + b.text + " needs a visible inset focus ring");
    assert.equal(await percent.innerText(), "100%");
    assert(await percent.evaluate((n) => {
      const digits = new Range();
      digits.setStart(n.firstChild, 0);
      digits.setEnd(n.firstChild, 3);
      const r = digits.getBoundingClientRect();
      return digits.toString() === "100" && digits.getClientRects().length === 1 &&
        !document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("button");
    }));
  }
  await fit.evaluate((n) => n.blur());
  console.log(mode, "348px initial 100%, Tab minus/plus/fit, inset ring OK");
}

async function check(page, settings, base, [run, mode, width, zoom, label]) {
  const errors = [], dialogs = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.type() === "confirm" && dialog.message().includes("提出しますか"));
    await dialog.dismiss();
  });
  await page.addInitScript("globalThis.__name = fn => fn");
  await settings.evaluate(() => chrome.settingsPrivate.setDefaultZoom(1));
  await page.bringToFront();
  const f = await setup(page, base, mode, 5, false, undefined, false, false, run, "domcontentloaded");
  await f.open();
  const before = JSON.stringify(f.map);
  await page.setViewportSize({ width, height: 768 });
  await settings.evaluate((z) => chrome.settingsPrivate.setDefaultZoom(z), zoom);
  await page.bringToFront();
  await page.waitForFunction((z) => Math.abs(devicePixelRatio - z) < 0.025, zoom);
  const board = page.locator(".learner-board:visible");
  // The merge drawer has a second button with the same accessible name.
  const toolbar = {
    最終提出: ".map-editor-header-actions",
    マージ: ".board-tools",
    全体表示: ".learner-map-view-actions",
  }[label];
  const target = board.locator(toolbar).getByRole("button", { name: label, exact: true });
  await target.waitFor();
  assert((await settle(page, ".learner-board")).stable);
  const start = await target.evaluate(inspect);
  verify(start, label);
  if (label === "全体表示") {
    const percent = board.locator('[aria-label="現在の倍率"]:visible');
    assert.equal(await percent.innerText(), "100%");
    assert.equal(await percent.evaluate((n) => getComputedStyle(n).fontSize), "16px");
    assert(await percent.evaluate((n) => {
      const range = new Range();
      range.selectNodeContents(n.firstChild);
      const r = n.getBoundingClientRect();
      return range.getClientRects().length === 1 &&
        !document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("button");
    }));
    for (const name of ["マップを縮小", "マップを拡大"]) {
      const btn = board.getByRole("button", { name, exact: true });
      const m = await btn.evaluate(inspect);
      assert(m.hit && m.full && m.width >= 44 && m.height >= 44);
    }
    if (width === 348) {
      await checkZoomFocus(page, board, target, percent, mode);
      assert.deepEqual(await target.evaluate(inspect), start);
    }
  }
  await target.evaluate((n) => {
    window.addEventListener("click", (e) => {
      if (e.isTrusted && n.contains(e.target)) n.dataset.trustedHit = "yes";
    }, { once: true, capture: true });
  });
  await page.mouse.click(start.x, start.y);
  assert((await settle(page, ".learner-board")).stable);
  assert.equal(await target.getAttribute("data-trusted-hit"), "yes");
  if (label === "マージ") {
    assert.equal(await target.getAttribute("aria-expanded"), "true");
    await page.keyboard.press("Escape");
    assert((await settle(page, ".learner-board")).stable);
    assert.equal(await target.getAttribute("aria-expanded"), "false");
  } else if (label === "全体表示") {
    const after = await board.locator('[aria-label="現在の倍率"]:visible').innerText();
    assert.match(after, /^\d+%$/);
    assert(parseInt(after, 10) > 0 && parseInt(after, 10) < 100);
  }
  assert.deepEqual(dialogs, label === "最終提出" ? [true] : []);
  await page.evaluate(() => document.activeElement?.blur());
  for (let i = 0; i < 44; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((n) => document.activeElement === n)) break;
  }
  assert((await settle(page, ".learner-board")).stable);
  const focused = await target.evaluate(inspect);
  assert(focused.focused);
  verify(focused, label);
  assert.equal(JSON.stringify(f.map), before);
  const writes = f.requests.filter(({ path }) => /^\/api\/(maps|links|concepts)\//.test(path));
  assert.equal(writes.filter(({ path }) => !path.includes("/operation-cancellations/")).length, 0);
  assert.deepEqual(errors, []);
  console.log(run, mode, width, zoom, label, "initial + mouse + Tab OK, graph writes 0");
}

const dir = resolve(process.env.ITEM75_SITE || "dist");
await access(join(dir, "index.html"));
assert.equal(new Set(cases.map((c) => c.join("/"))).size, 13);
const server = await preview({
  configFile: false, build: { outDir: dir },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
try {
  const base = server.resolvedUrls.local[0];
  const ctx = await chromium.launchPersistentContext("", {
    channel: "chromium", headless: true, locale: "ja-JP",
    viewport: { width: 1366, height: 768 }, serviceWorkers: "block", hasTouch: true,
  });
  try {
    await ctx.route("**/*", (r) => new URL(r.request().url()).origin === new URL(base).origin
      ? r.continue() : r.abort());
    const settings = ctx.pages()[0];
    await settings.goto("chrome://settings/appearance");
    selectFixture("focused");
    for (const params of cases) {
      console.log("Starting", ...params);
      const page = await ctx.newPage();
      try {
        await check(page, settings, base, params);
      } finally {
        await page.close();
      }
    }
    console.log("Narrow controls passed: 10 existing + 3 at 348px");
  } finally {
    await ctx.close();
  }
} finally {
  await server.close();
}
