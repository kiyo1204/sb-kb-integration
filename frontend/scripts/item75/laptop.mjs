// Built site only. No real user, database, or network endpoint.
// Use --window on a Windows device. Never resize the user's desktop to match a fixture.
import { chromium } from "playwright";
import { preview } from "vite";
import { resolve, join } from "node:path";
import { mkdir, appendFile, writeFile, access } from "node:fs/promises";
import assert from "node:assert/strict";
import { scenes as research, prepare } from "./research.mjs";
import { scenes as learner } from "./learner.mjs";
import { scenes as board } from "./board.mjs";
import { settle, inspect, reach, scanControls } from "./measure.mjs";

assert(process.argv[2]);
const output = resolve(process.argv[2]);
const mode = process.argv[3] ?? "--ci";
assert(["--window", "--ci", "--matrix", "--stage", "--admin"].includes(mode));
const isWindow = mode === "--window";
const matrix = mode === "--matrix";
const admin = mode === "--admin";
const stage = mode === "--stage";
const dir = resolve(process.env.ITEM75_SITE || "dist");
await access(join(dir, "index.html"));
await mkdir(output);
const t = performance.now();
const server = await preview({
  configFile: false,
  build: { outDir: dir },
  preview: { host: "127.0.0.1", port: 0, open: false },
});
const origin = new URL(server.resolvedUrls.local[0]).origin;
const rows = [];
const dims = [
  [1280, 671],
  [1272, 668],
  [1024, 768],
  [1280, 720],
  [1280, 752],
  [1280, 800],
  [1366, 600],
  [1366, 768],
  [1440, 900],
  [1536, 864],
  [1600, 900],
  [1920, 1080],
  [2560, 1440],
];
const scales = [100, 200, 80, 90, 110, 125, 150, 175];
const sizes = matrix
  ? [
      ...scales.flatMap((z) => dims.map((d) => [...d, z])),
      ...[400, 450, 500, 550, 600, 650, 700].map((h) => [1280, h, 100]),
      ...[320, 390, 768].flatMap((w) =>
        [100, 125, 150, 200].map((z) => [w, w === 390 ? 844 : 900, z]),
      ),
    ]
  : isWindow
    ? [[0, 0, 0]]
    : stage
      ? [[1280, 671, 100]]
      : admin
        ? [
            [1280, 671, 100],
            [1272, 668, 100],
            [1280, 671, 200],
            [1272, 668, 200],
          ]
        : [
            [1280, 671, 100],
            [1272, 668, 100],
            [1280, 671, 200],
            [1280, 671, 100],
          ];
const firstResearch = research[1];
const adminScenes = ["OWNER", "RESEARCHER"].flatMap((role) =>
  ["PREPARING", "RUNNING", "HIDDEN", "ENDED"].map((state) => ({
    id: role + "-" + state,
    label: role + " " + state,
    async open(page, origin) {
      const { detail } = await prepare(
        page,
        origin,
        role,
        state === "HIDDEN" ? "ENDED" : state,
        state === "HIDDEN",
      );
      await page.goto(detail);
      await page.locator(".participants-table summary").nth(23).waitFor();
      return {
        target: ".material-summary button:first-child",
        longText: ".experiment-run-detail .material-summary h2",
      };
    },
  })),
);
const scenes = admin
  ? adminScenes
  : matrix
    ? [...research, ...learner, ...board]
    : stage
      ? [firstResearch, learner[0], learner[1], board[5]]
      : [firstResearch, learner[1], board[5]];
async function photo(page, file) {
  await page.screenshot({
    path: join(output, file + ".jpg"),
    type: "jpeg",
    quality: 78,
    scale: "css",
  });
}
async function record(row) {
  rows.push(row);
  await appendFile(
    join(output, "measurements.jsonl"),
    JSON.stringify(row) + "\n",
  );
  if (row.issues.length) console.log(row.id, row.size, row.issues);
}
function dimensions({ target, longText }) {
  const q = document.querySelector(target);
  const table = document.querySelector(".participants-table");
  const controls = [
    ...document.querySelectorAll(
      ".auth-toolbar button,.daily-navigation a,.material-summary button,.participants-table summary,.map-study-controls button,.participants-table tbody a,.map-editor-header-actions button,.board-tools button,.daily-jumps a,.research-export-actions button,.run-deletion-entry",
    ),
  ];
  const rect = (n) => {
    const b = n.getBoundingClientRect();
    return [b.left, b.top, b.width, b.height];
  };
  const visible = (n) => n.checkVisibility() && n.getClientRects().length;
  const bounds = (n) => {
    const b = n.getBoundingClientRect();
    const top = document.elementFromPoint(
      b.x + b.width / 2,
      b.y + b.height / 2,
    );
    const ancestors = [];
    for (
      let p = n.parentElement;
      p && p !== document.body;
      p = p.parentElement
    ) {
      const s = getComputedStyle(p);
      if (s.overflowX !== "visible" || s.overflowY !== "visible")
        ancestors.push([
          p.tagName,
          p.className,
          s.overflowX,
          s.overflowY,
          p.scrollWidth - p.clientWidth,
          p.scrollHeight - p.clientHeight,
        ]);
    }
    return {
      label: n.innerText.slice(0, 24),
      rect: rect(n),
      hit: n.contains(top),
      top: top?.className,
      ancestors,
    };
  };
  const auth = document
    .querySelector(".auth-toolbar button")
    ?.getBoundingClientRect();
  const overlap = auth
    ? [...document.querySelectorAll(".daily-navigation a")]
        .filter(visible)
        .some((n) => {
          const b = n.getBoundingClientRect();
          return (
            b.left < auth.right &&
            b.right > auth.left &&
            b.top < auth.bottom &&
            b.bottom > auth.top
          );
        })
    : false;
  const summaries = table ? [...table.querySelectorAll("summary")] : [];
  const panel = table?.parentElement;
  const long = document.querySelector(longText || "none");
  const port = document.querySelector(
    ".map-study-preview .concept-canvas-viewport",
  );
  const pv = document.querySelector(".map-study-preview");
  return {
    w: innerWidth,
    h: innerHeight,
    outer: [outerWidth, outerHeight],
    dpr: devicePixelRatio,
    overflow:
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    navOverlap: overlap,
    target: rect(q),
    controls: controls
      .filter(visible)
      .filter((n) => !n.closest("tr") || n.closest("tr").rowIndex === 1)
      .map(bounds),
    table: panel
      ? {
          count: summaries.length,
          range: panel.scrollWidth - panel.clientWidth,
          box: rect(panel),
          contained: summaries.every(
            (n) =>
              visible(n) &&
              n.getBoundingClientRect().right <=
                Math.min(innerWidth, panel.getBoundingClientRect().right) + 1,
          ),
        }
      : null,
    preview: pv
      ? {
          overflow: pv.scrollWidth - pv.clientWidth,
          scroll: [
            port.scrollWidth - port.clientWidth,
            port.scrollHeight - port.clientHeight,
          ],
          viewport: rect(port),
        }
      : null,
    long: long
      ? [
          long.scrollWidth - long.clientWidth,
          long.scrollHeight - long.clientHeight,
        ]
      : null,
  };
}
async function edges(page, target) {
  const box = page.locator(".map-study-preview .concept-canvas-viewport");
  const plus = page.locator(target);
  for (let i = 0; i < 20; i++) await plus.click();
  await page.locator(".map-study-controls span", { hasText: "300%" }).waitFor();
  await settle(page, target);
  const points = [];
  for (const [x, y] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    const result = await box.evaluate(
      async (p, [x, y]) => {
        const dx = p.scrollWidth - p.clientWidth,
          dy = p.scrollHeight - p.clientHeight;
        p.scrollTo(x * dx, y * dy);
        await new Promise((r) => requestAnimationFrame(r));
        const b = p.getBoundingClientRect();
        const nodes = [
          ...p.querySelectorAll(".concept-node,.link-connector"),
        ].map((n) => n.getBoundingClientRect());
        return {
          x: p.scrollLeft,
          y: p.scrollTop,
          dx,
          dy,
          xInset: x
            ? b.right - Math.max(...nodes.map((r) => r.right))
            : Math.min(...nodes.map((r) => r.left)) - b.left,
          yInset: y
            ? b.bottom - Math.max(...nodes.map((r) => r.bottom))
            : Math.min(...nodes.map((r) => r.top)) - b.top,
          hit:
            Math.abs(p.scrollLeft - dx * x) <= 1 &&
            Math.abs(p.scrollTop - dy * y) <= 1,
        };
      },
      [x, y],
    );
    points.push(result);
  }
  await page.locator(".map-study-controls button").last().click();
  await settle(page, target);
  return {
    points,
    reset: await box.evaluate((p) => p.scrollTop === 0 && p.scrollLeft === 0),
  };
}
async function adminReach(page, tag, row) {
  const first = page.locator(".participants-table summary").first();
  const access = page.locator(".participants-table tbody a").first();
  const split = page.locator(".research-split-exports > summary");
  if (!(await split.evaluate((n) => n.parentElement.open))) await split.click();
  const actions = page.locator(
    '.material-summary button:enabled, .daily-jumps a, .run-deletion-entry:enabled, .research-export-actions button:enabled, section[aria-label="非表示の実施"] button:enabled',
  );
  row.actionChecks = [];
  if (row.id.endsWith("ENDED") || row.id.endsWith("HIDDEN")) {
    const expected = row.id.startsWith("OWNER");
    if (
      (await page.locator(".run-deletion-entry").count()) !== Number(expected)
    )
      row.issues.push("delete-permission");
  }

  const check = async (n) => {
    await n.scrollIntoViewIfNeeded();
    const r = await n.evaluate((n) => {
      const b = n.getBoundingClientRect();
      return {
        label: n.innerText,
        // Wrapped inline links have separate line boxes. The centre of the
        // union can be a gap. Keep that reading and test every painted line.
        fragments: Array.from(n.getClientRects(), (b) => {
          const x = b.x + b.width / 2,
            y = b.y + b.height / 2;
          return { x, y, front: n.contains(document.elementFromPoint(x, y)) };
        }),
        front: n.contains(
          document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2),
        ),
        rect: [b.x, b.y, b.width, b.height],
      };
    });
    row.actionChecks.push(r);
    if (!r.fragments.length || r.fragments.some((f) => !f.front))
      row.issues.push("covered:" + r.label);
    if (r.label === "保存マップ・履歴・研究用出力") {
      for (const f of r.fragments) {
        await n.evaluate((el) => {
          globalThis.item75hit = false;
          window.addEventListener(
            "click",
            (e) => {
              globalThis.item75hit = e.isTrusted && el.contains(e.target);
              e.stopImmediatePropagation();
              e.preventDefault();
            },
            { once: true, capture: true },
          );
        });
        await page.mouse.click(f.x, f.y);
        f.click = await page.evaluate(() => globalThis.item75hit);
        if (!f.click) row.issues.push("link-pointer");
      }
    }
  };
  for (const n of await actions.all()) await check(n);
  await split.click();
  const entry = page.locator(".run-deletion-entry");
  if (await entry.count()) {
    await entry.click();
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
    if (!(await entry.evaluate((n) => document.activeElement === n)))
      row.issues.push("delete-focus");
  }
  await check(access);
  await check(first);
  if (row.size[2] === 100) await photo(page, tag + "-table");
  await access.focus();
  await page.keyboard.press("Tab");
  if (!(await first.evaluate((n) => document.activeElement === n)))
    row.issues.push("Tab");
  await page.keyboard.press("Enter");
  if (!(await first.evaluate((n) => n.parentElement.open)))
    row.issues.push("Enter");
  const btn = page
    .locator(".participants-table tbody tr:first-child details button:enabled")
    .first();
  if (await btn.count()) {
    await check(btn);
    let cancelled = false;
    page.once("dialog", async (d) => {
      cancelled = true;
      await d.dismiss();
    });
    await btn.click();
    if (!cancelled) row.issues.push("cancel");
  }
  await first.click();
  if (await first.evaluate((n) => n.parentElement.open))
    row.issues.push("close");
  const last = page.locator(".participants-table summary").last();
  await check(last);
  if (!row.id.endsWith("ENDED") && !row.id.endsWith("HIDDEN")) {
    await last.click();
    const reissue = page
      .locator(".participants-table tbody tr:last-child details button:enabled")
      .first();
    await check(reissue);
    let cancelled = false;
    page.once("dialog", async (d) => {
      cancelled = true;
      await d.dismiss();
    });
    await reissue.click();
    if (!cancelled) row.issues.push("reissue-cancel");
    await last.click();
  }

  await page.evaluate(() => window.scrollTo(0, 0));
}
let ctx;
try {
  ctx = await chromium.launchPersistentContext("", {
    headless: !isWindow,
    channel: process.env.BROWSER_CHANNEL || "chromium",
    locale: "ja-JP",
    serviceWorkers: "block",
    ...(isWindow
      ? { viewport: null, args: ["--start-maximized"] }
      : { viewport: { width: 1280, height: 671 } }),
    ...(process.env.ITEM75_VIDEO === "1"
      ? {
          recordVideo: {
            dir: join(output, "video"),
            size: { width: 1280, height: 720 },
          },
        }
      : {}),
  });
  const settings = ctx.pages()[0] ?? (await ctx.newPage());
  if (!isWindow) await settings.goto("chrome://settings/appearance");
  let lastZoom = 100;
  for (const scene of scenes) {
    const page = await ctx.newPage();
    const writes = [],
      errors = [];
    try {
      await page.addInitScript("globalThis.__name=fn=>fn");
      await page.route("**/*", (r) =>
        new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
      );
      page.on("request", (r) => {
        const p = new URL(r.url()).pathname;
        if (
          !["GET", "HEAD", "OPTIONS"].includes(r.method()) &&
          /\/(concepts|links|graph|maps|submit|participants|merge|unmerge)(\/|$)/.test(
            p,
          )
        )
          writes.push(p);
      });
      page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
      const { target, longText, coordinates } = await scene.open(page, origin);
      for (const [i, size] of sizes.entries()) {
        const [w, h, z] = size,
          tag = scene.id + "-" + size.join("-");
        const row = { id: scene.id, size, issues: [] };
        try {
          if (!isWindow) {
            if (z !== lastZoom) {
              await settings.evaluate(
                (z) => chrome.settingsPrivate.setDefaultZoom(z / 100),
                z,
              );
              await page.bringToFront();
              await page.waitForFunction(
                (z) => Math.abs(devicePixelRatio - z / 100) < 0.025,
                z,
              );
              lastZoom = z;
            }
            await page.setViewportSize({ width: w, height: h });
          }
          row.before = await page.locator(target).evaluate((n) => {
            const r = n.getBoundingClientRect();
            return [innerWidth, innerHeight, r.x, r.y, r.width, r.height];
          });
          row.stability = await settle(page, target);
          row.layout = await page.evaluate(dimensions, { target, longText });
          const m = row.layout;
          if (
            !isWindow &&
            (Math.abs(m.w - (w * 100) / z) > 1 ||
              Math.abs(m.h - (h * 100) / z) > 1)
          )
            row.issues.push("scale");
          if (!row.stability.stable) row.issues.push("unstable");
          if (m.overflow > 1) row.issues.push("document");
          if (m.navOverlap) row.issues.push("nav");
          if (
            m.table &&
            (!m.table.contained || m.table.count !== 24 || m.table.range > 1)
          )
            row.issues.push("right");
          if (m.preview?.overflow > 1) row.issues.push("review");
          if (coordinates) {
            row.geometry = await coordinates();
            if (!row.geometry.ok) row.issues.push("coordinates");
          }
          if (
            !matrix ||
            i < 2 ||
            (w === 1280 && h === 671) ||
            (w === 1366 && h === 600) ||
            w === 320
          )
            await photo(page, tag);
          if (stage && m.table) {
            const table = page.locator(".participants-table");
            await table.evaluate((n) =>
              n.scrollIntoView({ block: "start", inline: "nearest" }),
            );
            await photo(page, tag + "-table");
          }
          if (admin || (!matrix && !stage && m.table))
            await adminReach(page, tag, row);
          if (
            !stage &&
            !matrix &&
            !admin &&
            scene.id.startsWith("learner-review") &&
            i === 0
          ) {
            row.corners = await edges(page, target);
            if (
              !row.corners.reset ||
              row.corners.points.some(
                (p) =>
                  !p.hit ||
                  p.dx <= 0 ||
                  p.dy <= 0 ||
                  p.xInset < -1 ||
                  p.yInset < -1,
              )
            )
              row.issues.push("corners");
          }
          if (!matrix && !admin && !stage && i === sizes.length - 1) {
            row.input = await reach(page, target);
            row.detail = await page.evaluate(inspect, { target, longText });
            row.scan = await page.evaluate(scanControls);
            if (
              !row.input.focused ||
              !row.input.clickHit ||
              !row.input.focusHit
            )
              row.issues.push("input");
            if (row.scan.some((r) => !r.end.points))
              row.issues.push("occlusion");
          }
          if (writes.length || errors.length) {
            row.issues.push("writes/errors");
            row.writes = [...writes];
            row.errors = [...errors];
          }
        } catch (e) {
          row.issues.push(String(e).slice(0, 280));
        }
        await record(row);
      }
      console.log(
        scene.id,
        rows.length,
        Math.round((performance.now() - t) / 1000),
      );
    } finally {
      await page.close();
    }
  }
  const result = {
    mode,
    rows: rows.length,
    problems: rows.filter((r) => r.issues.length).length,
    seconds: (performance.now() - t) / 1000,
  };
  await writeFile(
    join(output, "summary.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(result);
  assert.equal(rows.length, scenes.length * sizes.length);
  if (result.problems) process.exitCode = 1;
} finally {
  await ctx?.close();
  await server.close();
}
