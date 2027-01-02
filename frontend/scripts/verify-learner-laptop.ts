// Synthetic-only regression for the built learner UI. Run from frontend with
// LAPTOP_OUTPUT pointing to a new directory. Never proxies to a live API.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { requestDigest } from "../src/client-identity";

const output = process.env.LAPTOP_OUTPUT;
assert(output);
mkdirSync(output);
const before = process.env.LAPTOP_BASELINE === "1";
const demo = before || process.env.LAPTOP_DEMO === "1";
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const site = await preview({
  build: { outDir: resolve(process.env.LAPTOP_SITE || "dist") },
  preview: { host: "127.0.0.1", port: 0 },
});
const base = site.resolvedUrls!.local[0]!;
const sessionId = "00000000-0000-4000-8000-000000000101";
const token = "TEST_ONLY_LEARNER_LAPTOP_SYNTHETIC";
const protocolKey = "SBKB_INTEGRATION_V1";
const types = ["PRIOR", "KB", "INTEGRATION"];
const scenes = [
  "intro",
  "practiced",
  "waiting",
  "video-start",
  "video",
  "sb",
  "kb",
  "integration",
  "long",
  "survey-start",
  "survey",
  "complete",
  "skipped",
  ...types,
];
const screens = [
  [1024, 768],
  [1280, 720],
  [1280, 800],
  [1366, 768],
  [1440, 900],
  [1536, 864],
  [1600, 900],
  [1920, 1080],
  [2560, 1440],
];
const file = join(output, "laptop.csv");
appendFileSync(
  file,
  "series,scene,displayW,displayH,windows,zoom,innerW,innerH,overflow,buttonBottom,viewW,viewH,nodeW,fit,clipped,unstable\n",
);
let scene = "",
  writes = 0,
  failures = 0,
  total = 0;
const browser = await chromium.launchPersistentContext("", {
  channel: "chromium",
  locale: "ja-JP",
  ...(demo
    ? { recordVideo: { dir: output, size: { width: 1280, height: 720 } } }
    : {}),
});
try {
  const settings = browser.pages()[0];
  await settings.goto("chrome://settings/appearance");
  await settings.waitForFunction(
    () => !!(globalThis as any).chrome.settingsPrivate?.setDefaultZoom,
  );
  const page = await browser.newPage();
  if (demo) console.log("video", await page.video()?.path());
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => {
    console.error(scene, error.message);
    failures++;
  });
  await page.addInitScript("globalThis.__name=fn=>fn");
  await page.addInitScript(
    ({ token, key }) => {
      sessionStorage.setItem("stage1-access-token", token);
      if (location.search.includes("practiced"))
        sessionStorage.setItem(key, "1");
      else sessionStorage.removeItem(key);
    },
    {
      token,
      key:
        "sbkb-practice-complete-v1:" + sessionId + ":" + requestDigest(token),
    },
  );
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    if (url.origin !== new URL(base).origin) return route.abort();
    if (!path.startsWith("/api/")) return route.continue();
    if (
      req.method() !== "GET" &&
      /\/(concepts|links|maps|completed-maps)\b/.test(path)
    )
      writes++;
    const send = (json: unknown, status = 200) =>
      route.fulfill({ json, status });
    const date = "2026-01-01T00:00:00Z";
    if (path === "/api/me")
      return send({
        role: "learner",
        sessionId,
        protocolKey,
        flowAvailable: true,
        runState: "RUNNING",
      });
    if (path.endsWith("/claim"))
      return send({
        clientId: sessionId,
        ownership: "OWNED",
        deviceGeneration: 1,
      });
    if (path.endsWith("/experiment-material")) {
      if (scene === "waiting")
        return send({ error: "experiment_not_running" }, 409);
      return send({
        sbInstructions: "学んだ概念を配置し、関係語で結んでください。".repeat(
          scene === "long" ? 12 : 1,
        ),
        kbInstructions: "キットを使って概念をつなげてください。",
        integrationInstructions: "二つのマップを見比べて統合してください。",
      });
    }
    if (path.endsWith("/flow")) {
      const complete =
        types.includes(scene) || ["complete", "skipped"].includes(scene);
      const start = ["intro", "practiced"].includes(scene);
      const stageType = scene.startsWith("video")
        ? "LESSON"
        : scene.startsWith("survey")
          ? "SURVEY"
          : scene === "kb"
            ? "KB_MAP"
            : scene === "integration"
              ? "INTEGRATION_MAP"
              : "PRIOR_MAP";
      const active = scene === "survey" || scene === "video";
      const stage = {
        id: "00000000-0000-4000-8000-000000000201",
        sessionId,
        stageType,
        orderIndex: 0,
        status: complete ? "COMPLETED" : active ? "IN_PROGRESS" : "PENDING",
        startedAt: active ? date : null,
        completedAt: complete ? date : null,
        mapId: null,
      };
      return send({
        session: {
          id: sessionId,
          protocolKey,
          status: complete
            ? "COMPLETED"
            : start
              ? "NOT_STARTED"
              : "IN_PROGRESS",
          groupActivitySeconds: 900,
          integrationDeadlineMode: "manual_only",
          lessonVideoUrl: "https://example.test/demo.mp4",
        },
        stages: [stage],
        currentStage: complete || start ? null : stage,
        nextStage: null,
        currentMapSubmitted: false,
        currentIntegrationMapExists: false,
        serverNow: date,
      });
    }
    if (path.endsWith("/survey"))
      return send({
        questions: [
          {
            id: "q1",
            kind: "TEXT",
            required: false,
            prompt: "活動の感想を記入してください。",
            config: {},
          },
        ],
        answers: [],
      });
    if (path.endsWith("/completed-maps"))
      return send({
        maps: types.map((mapType) => ({
          mapType,
          status:
            scene === "skipped" && mapType === "KB" ? "skipped" : "submitted",
        })),
      });
    if (path.includes("/completed-maps/")) {
      const mapType = path.split("/").pop();
      const concepts = ["水蒸気", "水滴", "雲", "雨", "川", "海"].map(
        (label, i) => ({
          id: "node" + i,
          label,
          mapId: sessionId,
          positionX: mapType === "KB" && i === 5 ? 1478 : 60 + (i % 3) * 395,
          positionY:
            mapType === "KB" && i === 5 ? 1179 : 85 + Math.floor(i / 3) * 370,
          mergedIntoConceptId: null,
        }),
      );
      const links = [
        "冷えると",
        "集まると",
        "降らせる",
        "集まって",
        "流れ込む",
      ].map((label, i) => ({
        id: "link" + i,
        label,
        mapId: sessionId,
        sourceConceptId: "node" + i,
        targetConceptId: "node" + (i + 1),
      }));
      return send({ mapType, mapId: sessionId, concepts, links });
    }
    return send({ database: true, logSaved: true });
  });
  async function resize(w: number, h: number, z: number) {
    await page.setViewportSize({ width: w, height: h });
    await settings.evaluate(
      (f) => (globalThis as any).chrome.settingsPrivate.setDefaultZoom(f),
      z,
    );
    await page.bringToFront();
    await page.waitForFunction(
      ([w, z]) =>
        Math.abs(innerWidth - w / z) < 1.2 &&
        Math.abs(devicePixelRatio - z) < 0.025,
      [w, z],
    );
  }
  async function open(name: string) {
    scene = name;
    const map = types.includes(name);
    await page.goto(
      base +
        "sessions/" +
        sessionId +
        (map
          ? "?completedMap=" + name
          : name === "practiced"
            ? "?practiced"
            : ""),
    );
    const selector = map
      ? ".concept-canvas .concept-node"
      : name === "waiting"
        ? ".learner-status-identifier"
        : name === "video"
          ? ".stage1-video-player"
          : name === "survey"
            ? ".learner-survey textarea"
            : ["complete", "skipped"].includes(name)
              ? ".completed-map-list li"
              : ".session-current-panel";
    await page.locator(selector).first().waitFor();
    if (name === "practiced")
      assert.ok(
        await page
          .getByRole("button", { name: "セッションを開始" })
          .isEnabled(),
      );
    if (name === "skipped")
      assert.equal(
        await page.locator(".completed-map-list li button").count(),
        2,
      );
  }
  async function measure(
    group: string,
    w: number,
    h: number,
    os: number,
    z: number,
  ) {
    const r = await page.evaluate(async (map) => {
      await document.fonts.ready;
      let same = 0,
        last = "";
      for (let i = 0; i < 60; i++) {
        await new Promise(requestAnimationFrame);
        const view = document.querySelector<HTMLElement>(
          ".completed-map-list .concept-canvas-viewport",
        );
        const canvas = view?.querySelector<HTMLElement>(".concept-canvas");
        const nodes = Array.from(
          view?.querySelectorAll<HTMLElement>(".concept-node") ?? [],
        );
        const b = view?.getBoundingClientRect();
        const fit = Number(
          canvas?.style.getPropertyValue("--reference-fit-zoom"),
        );
        const ready =
          !map ||
          (fit > 0 &&
            nodes.length === 6 &&
            Math.abs(
              parseFloat(canvas!.style.height) -
                Math.max(
                  560,
                  ...nodes.map(
                    (n) => parseFloat(n.style.top) + n.offsetHeight + 100,
                  ),
                ),
            ) < 1);
        const clipped = Array.from(
          view?.querySelectorAll(
            ".concept-node,.link-connector,.concept-edge-path",
          ) ?? [],
        ).filter((el) => {
          const box = el.getBoundingClientRect();
          return (
            b &&
            (box.left < b.left - 1 ||
              box.right > b.right + 1 ||
              box.top < b.top - 1 ||
              box.bottom > b.bottom + 1)
          );
        }).length;
        const v = [
          innerWidth,
          innerHeight,
          document.documentElement.scrollWidth - innerWidth,
          Math.round(
            document
              .querySelector(".session-primary-button")
              ?.getBoundingClientRect().bottom ?? 0,
          ),
          Math.round(b?.width || 0),
          Math.round(b?.height || 0),
          Math.round(nodes[0]?.getBoundingClientRect().width || 0),
          fit || 0,
          clipped,
        ];
        const sig = v.join(",");
        same = ready && last === sig ? same + 1 : 0;
        last = sig;
        if (same >= 2 || i === 59) return [...v, Number(same < 2)];
      }
      throw Error("unreachable");
    }, types.includes(scene));
    const row = [group, scene, w, h, os, z, ...r].join(",");
    if (r[2] > 1 || r[8] || r[9]) {
      failures++;
      console.log("FAIL", row);
    }
    appendFileSync(file, row + "\n");
    total++;
  }
  if (process.env.LAPTOP_REACH === "1") {
    await resize(1366, 600, 2);
    for (const type of types) {
      await open(type);
      await measure("start", 1366, 600, 1, 2);
      const view = page.locator(".completed-map-view");
      await view.evaluate((el) => el.scrollIntoView({ block: "start" }));
      const plus = view.getByRole("button", { name: /を拡大/ });
      const minus = view.getByRole("button", { name: /を縮小/ });
      const fit = view.getByRole("button", { name: /全体表示/ });
      const status = view.locator(".map-study-controls span");
      for (let i = 0; i < 5; i++) await minus.click();
      assert(await minus.isDisabled());
      assert.equal(await status.innerText(), "50%");
      await fit.click();
      for (let i = 0; i < 20; i++) await plus.click();
      assert(await plus.isDisabled());
      assert.equal(await status.innerText(), "300%");
      const targets = view.locator(".concept-node, .link-connector");
      assert.equal(await targets.count(), 11);
      for (const target of await targets.all()) {
        const bounds = await target.evaluate(async (el) => {
          el.scrollIntoView({ block: "center", inline: "center" });
          await new Promise(requestAnimationFrame);
          const b = el.getBoundingClientRect(),
            p = el.closest(".concept-canvas-viewport")!;
          const r = p.getBoundingClientRect();
          return {
            label: el.textContent,
            width: b.width,
            height: b.height,
            inside:
              b.left >= Math.max(0, r.left) - 1 &&
              b.right <=
                Math.min(innerWidth, r.left + p.clientWidth + p.clientLeft) +
                  1 &&
              b.top >= Math.max(0, r.top) - 1 &&
              b.bottom <=
                Math.min(innerHeight, r.top + p.clientHeight + p.clientTop) + 1,
          };
        });
        console.log(type, JSON.stringify(bounds));
        assert(bounds.inside);
      }
      const port = view.locator(".concept-canvas-viewport");
      await port.evaluate((el) => el.scrollTo(el.scrollWidth, el.scrollHeight));
      await view.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(250);
      const cdp = await browser.newCDPSession(page);
      const image = await cdp.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 90,
      });
      writeFileSync(
        join(output, type + "-detail.jpg"),
        Buffer.from(image.data, "base64"),
      );
      await cdp.detach();
      await fit.click();
      assert.equal(await status.innerText(), "100%");
      await measure("fit", 1366, 600, 1, 2);
      assert.deepEqual(
        await port.evaluate((el) => [el.scrollLeft, el.scrollTop]),
        [0, 0],
      );
    }
  } else if (demo) {
    await resize(1366, 600, 1);
    for (const name of [
      "intro",
      "practiced",
      "waiting",
      "video",
      "survey",
      "complete",
    ]) {
      await open(name);
      await measure("demo", 1366, 600, 1, 1);
      await page.screenshot({ path: join(output, name + ".jpg") });
      await page.waitForTimeout(450);
    }
    for (const type of types) {
      scene = type;
      const choice = page
        .locator(".completed-map-list li button")
        .nth(types.indexOf(type));
      await choice.click();
      await page.locator(".concept-node").first().waitFor();
      await measure("demo", 1366, 600, 1, 1);
      const view = page
        .locator(
          ".completed-map-view, .completed-map-list > .map-study-preview",
        )
        .first();
      await view.evaluate((el) => el.scrollIntoView({ block: "start" }));
      for (const zoom of [80, 90, 100, 110, 125, 150, 175, 200]) {
        await resize(1366, 600, zoom / 100);
        await measure("demo", 1366, 600, 1, zoom / 100);
        await view.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(350);
        console.log(
          "viewer",
          type,
          zoom,
          await view.evaluate((el) => {
            const { top, bottom } = el.getBoundingClientRect();
            return [top, bottom, innerHeight];
          }),
        );
        // Capture the composited viewport. A CSS-pixel clip in Playwright's
        // screenshot helper can crop the backing image at non-default zoom.
        const cdp = await browser.newCDPSession(page);
        const image = await cdp.send("Page.captureScreenshot", {
          format: "jpeg",
          quality: 90,
        });
        writeFileSync(
          join(output, type + zoom + ".jpg"),
          Buffer.from(image.data, "base64"),
        );
        const box = await view.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return {
            x: (b.left + scrollX) * devicePixelRatio,
            y: (b.top + scrollY) * devicePixelRatio,
            width: b.width * devicePixelRatio,
            height: b.height * devicePixelRatio,
            scale: 1,
          };
        });
        const full = await cdp.send("Page.captureScreenshot", {
          format: "jpeg",
          quality: 90,
          captureBeyondViewport: true,
          clip: box,
        });
        writeFileSync(
          join(output, type + zoom + "-full.jpg"),
          Buffer.from(full.data, "base64"),
        );
        await cdp.detach();
      }
      await resize(1366, 600, 1);
      const plus = view.getByRole("button", { name: /を拡大/ });
      for (let i = 0; i < (before ? 5 : 12); i++) await plus.click();
      const port = view.locator(".concept-canvas-viewport");
      const reached = await port.evaluate((el) => {
        el.scrollTo(el.scrollWidth, el.scrollHeight);
        return [el.scrollLeft, el.scrollTop];
      });
      console.log("scroll", type, reached);
      if (!before) assert.ok(reached.every((x) => x > 0));
      await page.waitForTimeout(450);
      await view.getByRole("button", { name: /を縮小/ }).click();
      await view.getByText("全体表示", { exact: true }).click();
      await measure("reset", 1366, 600, 1, 1);
      assert.deepEqual(
        await port.evaluate((el) => [el.scrollLeft, el.scrollTop]),
        [0, 0],
      );
    }
    await page.reload();
    await page.locator(".concept-node").first().waitFor();
    await measure("reload", 1366, 600, 1, 1);
  } else {
    const forms = process.env.LAPTOP_FORMS === "1";
    for (const name of scenes) {
      if (forms && types.includes(name)) continue;
      await open(name);
      if (!forms)
        for (const z of [1, 1.25, 1.5, 2]) {
          for (const w of [320, 390, 768, 1024, 1280, 1366, 1440, 1920]) {
            await resize(w, w < 600 ? 768 : 600, z);
            await measure("512", w, w < 600 ? 768 : 600, 1, z);
          }
        }
      if (forms || types.includes(name)) {
        for (const z of [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]) {
          for (const [w, h] of screens)
            for (const os of [1, 1.25, 1.5, 1.75]) {
              await resize(Math.round(w / os), Math.round(h / os) - 100, z);
              await measure("pc", w, h, os, z);
            }
        }
      }
      console.log("checked", name, total);
    }
    assert.equal(total, forms ? 13 * 288 : 512 + 3 * 288);
  }
  console.log({ total, failures, writes });
  assert.equal(writes, 0);
  if (!before) assert.equal(failures, 0);
} finally {
  await browser.close();
  await site.close();
}
