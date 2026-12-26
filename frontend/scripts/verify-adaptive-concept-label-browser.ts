import assert from "node:assert/strict";
import { conceptLabelFontSize } from "../src/concept-display-labels";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { LabelHarness } from "./adaptive-label-lifecycle-fixture";
import { chromium, type Browser, type Page, type Locator } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import {
  photosynthesisKitConcepts,
  photosynthesisKitLinks,
  isValidSbPracticeProgress,
  isValidIntegrationPracticeProgress,
  isValidKitPracticeProgress,
} from "../src/practice-progress";
const boundaries = [0, 1, 3, 4, 6, 7, 10, 11, 15, 16, 21, 30, 50, 512];
const expected = [18, 22, 22, 21, 21, 20, 20, 18, 18, 16, 16, 16, 16, 16];
for (const [index, length] of boundaries.entries()) {
  for (const unit of ["光", "A", "👩‍🔬", "é"])
    assert.equal(conceptLabelFontSize(unit.repeat(length)), expected[index]);
}
assert.equal(conceptLabelFontSize("水 (1)"), 21);
const out = process.env.ADAPTIVE_LABEL_OUTPUT!;
assert.ok(
  out && isAbsolute(out),
  "ADAPTIVE_LABEL_OUTPUT must be a new absolute directory",
);
await mkdir(out);
const server = await createServer({
  root: process.cwd(),
  cacheDir: join(out, "vite-cache"),
  server: { host: "127.0.0.1", port: 0 },
});
let base: string;
const token = "ITEM27B_SYNTHETIC_ONLY",
  digest = createHash("sha256").update(token).digest("hex");
const id = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sid = id(1),
  mid = id(2),
  stageId = id(3),
  now = "2026-12-01T00:00:00.000Z";
const scope =
  ":where(.map-editor-page.is-learner.is-experiment:is(.is-prior,.is-kb,.is-integration)) .map-editor-canvas-column > .is-map-editor-canvas > .concept-canvas-viewport > .concept-canvas";
const phrase = "光合成によって植物の葉に蓄えられる養分と水の循環を考える";
const labels = [
  ...Array.from({ length: 30 }, (_, i) => phrase.repeat(2).slice(0, i + 1)),
  "半角ABC１２３（濃度）",
  "photosynthesisInterdependenceAndWaterTransport",
  "水",
  "水",
  "同名概念",
  "同名概念",
  "マージ後に作成した長い概念名称",
  "再マージ後の名称（条件の違いによる変化）",
  "🌱",
  "é",
  "👩‍🔬",
  "長い概念名の日本語折り返し".repeat(5).slice(0, 50),
];
const denseLabels = [
  "水",
  "同名概念",
  "同名概念",
  "葉の内部にある気孔と周囲の組織が光の強さや湿度の変化に応じて水分と二酸化炭素の移動を調節する仕組み",
  "光と水の流れ",
  "photosynthesisABC01234",
];
type Mode =
  | "PRIOR"
  | "KB"
  | "INTEGRATION"
  | "submitted"
  | "practice-SB"
  | "practice-KB"
  | "practice-INTEGRATION";
function graph(count = labels.length, dense = false, stress = false) {
  const cs = Array.from({ length: count }, (_, i) => ({
    id: id(100 + i),
    mapId: mid,
    label:
      stress && i === 0
        ? "長".repeat(512)
        : dense
          ? denseLabels[i % denseLabels.length]
          : labels[i % labels.length],
    positionX: dense ? 35 + (i % 3) * 145 : 35 + (i % 5) * 235,
    positionY: dense
      ? 65 + Math.floor(i / 3) * 88
      : 60 + Math.floor(i / 5) * 181,
    createdAt: now,
    updatedAt: now,
    hasKbKitOrigin: i % 2 === 1,
    isSeed: i === 0,
    ...(i === 17 || i === 18 ? { isMergeResult: true } : {}),
  }));
  const links = Array.from(
    { length: Math.min(count - 1, Math.max(5, count / 2)) },
    (_, i) => ({
      id: id(1000 + i),
      mapId: mid,
      label:
        i % 3 === 0 ? "長い関係語の折り返しを確認するための日本語" : "関係する",
      sourceConceptId: cs[i].id,
      targetConceptId: cs[(i + 1) % count].id,
      labelPositionX: cs[i].positionX + 210,
      labelPositionY: cs[i].positionY + 30,
    }),
  );
  if (count > 3)
    links.push({
      id: id(2001),
      mapId: mid,
      label: "自己ループ",
      sourceConceptId: cs[2].id,
      targetConceptId: cs[2].id,
      labelPositionX: cs[2].positionX + 95,
      labelPositionY: cs[2].positionY + 130,
    });
  return { concepts: cs, links };
}
async function instrumentMeasurements(page: Page) {
  await page.addInitScript(() => {
    const stats = { batches: 0, probes: 0, timeMs: 0 };
    Object.defineProperty(window, "__adaptiveStats", { value: stats });
    const appended = new WeakMap<Element, number>();
    const append = Element.prototype.append;
    const remove = Element.prototype.remove;
    Element.prototype.append = function (...nodes) {
      for (const node of nodes) {
        if (
          node instanceof HTMLElement &&
          node.classList.contains("concept-label-measurements")
        ) {
          stats.batches++;
          stats.probes += node.children.length;
          appended.set(node, performance.now());
        }
      }
      return append.apply(this, nodes);
    };
    Element.prototype.remove = function () {
      const start = appended.get(this);
      if (start !== undefined) stats.timeMs += performance.now() - start;
      return remove.call(this);
    };
  });
}

async function setup(
  page: Page,
  mode: Mode,
  count = labels.length,
  dense = false,
  settings: {
    integrationKitDisplayMode: string | null;
    integrationNodeColorMode: string | null;
  } = {
    integrationKitDisplayMode: "kb_and_kit",
    integrationNodeColorMode: "by_origin",
  },
  stress = false,
) {
  const practice = mode.startsWith("practice");
  const kind =
    mode === "submitted"
      ? "INTEGRATION"
      : practice
        ? mode === "practice-SB"
          ? "PRIOR"
          : mode === "practice-KB"
            ? "KB"
            : "INTEGRATION"
        : mode;
  const { concepts, links } = graph(count, dense, stress);
  const stage = {
    id: stageId,
    sessionId: sid,
    mapId: mid,
    stageType: kind + "_MAP",
    status: mode === "submitted" ? "COMPLETED" : "IN_PROGRESS",
    orderIndex: kind === "PRIOR" ? 1 : kind === "KB" ? 2 : 3,
    startedAt: now,
    completedAt: mode === "submitted" ? now : null,
  };
  const map = {
    id: mid,
    type: kind,
    status: mode === "submitted" ? "SUBMITTED" : "DRAFT",
    title: "人工比較教材",
    createdAt: now,
    submittedAt: mode === "submitted" ? now : null,
    basedOnMapId: null,
    kitDefinitionId: kind === "PRIOR" ? null : id(7),
    kitDefinitionName: "人工キット",
    sessionStageId: stageId,
    sessionId: sid,
    sessionStageStatus: stage.status,
    sessionProtocolKey: "SBKB_INTEGRATION_V1",
    ...settings,
    concepts,
    links,
    kitConcepts: [
      { kitConceptItemId: id(8), label: "キットの概念", imported: false },
    ],
    kitLinks: [{ kitLinkItemId: id(9), label: "キットの関係", used: false }],
    availableKitDefinitions: [],
  };
  const pc = concepts.map(
    ({ label, positionX, positionY, createdAt, updatedAt }, i) => ({
      id: i === 0 ? "practice-sb-photosynthesis" : "practice-item27-" + i,
      label: i === 0 && practice && kind === "PRIOR" ? "光合成" : label,
      positionX,
      positionY,
      createdAt,
      updatedAt,
    }),
  );
  const pl = links.map((l, i) => ({
    id: "practice-link-" + i,
    mapId: "practice",
    label: l.label,
    sourceConceptId:
      pc[concepts.findIndex((c) => c.id === l.sourceConceptId)].id,
    targetConceptId:
      pc[concepts.findIndex((c) => c.id === l.targetConceptId)].id,
    labelPositionX: l.labelPositionX,
    labelPositionY: l.labelPositionY,
  }));
  const sb = {
    taskSetVersion: 3,
    concepts: pc,
    links: pl,
    linkCreation: null,
    completedTasks: [
      "concept.add",
      "concept.move",
      "concept.rename",
      "link.add",
      "link.reconnect",
      "element.delete",
    ],
  };
  const placedConcepts = photosynthesisKitConcepts.map(
    ({ kitConceptItemId, label }, i) => ({
      kitConceptItemId,
      concept: {
        id: "practice-kb-" + i,
        label,
        positionX: 35 + (i % 4) * 235,
        positionY: 60 + Math.floor(i / 4) * 160,
        createdAt: now,
        updatedAt: now,
      },
    }),
  );
  const kb = {
    placedConcepts,
    placedLinks: photosynthesisKitLinks
      .slice(0, 2)
      .map(({ kitLinkItemId, label }, i) => ({
        kitLinkItemId,
        link: {
          id: "practice-kb-link-" + i,
          mapId: "tutorial-photosynthesis-kb",
          label,
          sourceConceptId: placedConcepts[i].concept.id,
          targetConceptId: placedConcepts[i + 1].concept.id,
        },
      })),
    completedTasks: ["kit.place", "kit.judge", "kit.correct", "kit.rejudge"],
    hasFullPlacementMismatch: true,
    correctedAfterMismatch: true,
    successfulRejudge: true,
    lastResult: null,
  };
  const integration = {
    taskSetVersion: 4,
    concepts: pc.map((c) => ({ ...c, practiceOrigin: "SB_COPY" })),
    links: pl.map((l) => ({ ...l, mapId: "practice-integration" })),
    completed: [],
    submitted: false,
    linkCreation: null,
  };
  if (practice) {
    assert.ok(isValidSbPracticeProgress(sb));
    assert.ok(isValidKitPracticeProgress(kb));
    assert.ok(isValidIntegrationPracticeProgress(integration));
  }
  const records = {
    PRIOR: sb,
    KB: kb,
    INTEGRATION: integration,
    navigation: { mode: kind },
  };
  await page.addInitScript("globalThis.__name = (fn) => fn;");
  await instrumentMeasurements(page);
  await page.addInitScript(
    ({ token, sid, digest, practice, records }) => {
      sessionStorage.setItem("stage1-access-token", token);
      if (practice)
        for (const [step, value] of Object.entries(records)) {
          const k = `sbkb-practice-progress-v1:${sid}:${digest}:${step}`;
          if (!sessionStorage.getItem(k))
            sessionStorage.setItem(
              k,
              JSON.stringify({ version: 1, sessionId: sid, step, value }),
            );
        }
    },
    { token, sid, digest, practice, records },
  );
  const requests: { path: string; method: string; body?: unknown }[] = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname,
      method = req.method(),
      ok = (json: unknown) => route.fulfill({ json });
    if (method !== "GET")
      requests.push({
        path,
        method,
        body: /\/api\/concepts\//.test(path) ? req.postDataJSON() : undefined,
      });
    if (path === "/api/me")
      return ok({
        role: "learner",
        sessionId: sid,
        protocolKey: "SBKB_INTEGRATION_V1",
        flowAvailable: true,
        runState: "RUNNING",
        runKind: "REHEARSAL",
      });
    if (path.endsWith("/claim"))
      return ok({ clientId: id(90), ownership: "OWNED", deviceGeneration: 1 });
    if (path === "/api/experiment-status") return ok({ state: "RUNNING" });
    if (path === "/api/experiment-material")
      return ok({
        sbInstructions: "人工のSB課題",
        kbInstructions: "人工のKB課題",
        integrationInstructions: "人工の統合課題",
      });
    if (path.endsWith("/flow"))
      return ok({
        session: {
          id: sid,
          status: practice
            ? "NOT_STARTED"
            : mode === "submitted"
              ? "COMPLETED"
              : "IN_PROGRESS",
          protocolKey: "SBKB_INTEGRATION_V1",
          groupActivitySeconds: null,
          integrationDeadlineMode: "manual_only",
          ...settings,
          runKind: "REHEARSAL",
        },
        stages: practice ? [] : [stage],
        currentStage: practice || mode === "submitted" ? null : stage,
        nextStage: null,
        currentMapSubmitted: mode === "submitted",
        currentMapAutoSubmittedAt: null,
        currentIntegrationMapExists: kind === "INTEGRATION",
        serverNow: now,
      });
    if (path.endsWith("/integration-kb-reference"))
      return ok({
        mapType: "KB",
        mapId: id(88),
        concepts: [
          {
            id: id(89),
            label: "参照用概念",
            positionX: 80,
            positionY: 80,
            mergedIntoConceptId: null,
          },
        ],
        links: [],
      });
    if (path.endsWith("-reference"))
      return route.fulfill({ status: 404, json: {} });
    if (path === "/api/maps/" + mid) return ok(map);
    if (path.endsWith("/access")) return ok({ access: "ALLOWED" });
    if (path.endsWith("/undo-redo"))
      return ok({
        status: "AVAILABLE",
        canUndo: false,
        canRedo: false,
        sequenceNumber: 0,
      });
    if (path.endsWith("/events"))
      return ok({ logSaved: true, eventId: id(99), sequenceNumber: "1" });
    if (path.endsWith("/delivery-status"))
      return ok({ clientReported: [], serverVerified: [] });
    if (method === "PATCH" && path.startsWith("/api/concepts/")) {
      const c = concepts.find((c) => path.includes(c.id));
      if (c) {
        Object.assign(c, req.postDataJSON());
        return ok(c);
      }
    }
    return ok({});
  });
  const open = async () => {
    await page.goto(base + (practice ? "sessions/" + sid : "maps/" + mid));
    if (practice)
      await page.getByRole("button", { name: /練習を開く/ }).click();
    const canvas = page.locator(scope).filter({ visible: true });
    await expect(canvas).toHaveCount(1);
    await canvas.locator(".concept-node h3").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    return canvas;
  };
  return { open, requests, map, kind, practice };
}

async function measure(canvas: Locator, fixture: ReturnType<typeof graph>) {
  return canvas.evaluate((surface, graph) => {
    const norm = Number(getComputedStyle(surface).zoom) || 1,
      frame = surface.parentElement!.getBoundingClientRect();
    const normRect = (r: DOMRect) => ({
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
    });
    const overlap = (
      a: ReturnType<typeof normRect>,
      b: ReturnType<typeof normRect>,
    ) =>
      a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const intersection = (
      a: ReturnType<typeof normRect>,
      b: ReturnType<typeof normRect>,
    ) => {
      const x = Math.max(a.x, b.x),
        y = Math.max(a.y, b.y),
        w = Math.min(a.x + a.w, b.x + b.w) - x,
        h = Math.min(a.y + a.h, b.y + b.h) - y;
      return w > 0 && h > 0 ? { x, y, w, h } : null;
    };
    const connectors = [
      ...surface.querySelectorAll<HTMLElement>(".link-connector"),
    ].map((el) => ({
      id: el.dataset.connectorId,
      pos: [el.style.left, el.style.top],
      box: normRect(el.getBoundingClientRect()),
      font: getComputedStyle(el.querySelector(".link-connector-label") ?? el)
        .fontSize,
    }));
    const rows = [
      ...surface.querySelectorAll<HTMLElement>(":scope > .concept-node"),
    ].map((n) => {
      const h = n.querySelector<HTMLElement>("h3")!;
      const s = getComputedStyle(h),
        ns = getComputedStyle(n),
        b = n.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(h);
      const pieces = [...range.getClientRects()]
        .filter((x) => x.width > 0 && x.height > 0)
        .map(normRect);
      const clipped =
        pieces.some(
          (x) =>
            x.x < b.left - 1 ||
            x.x + x.w > b.right + 1 ||
            x.y < b.top - 1 ||
            x.y + x.h > b.bottom + 1,
        ) ||
        h.scrollWidth > h.clientWidth + 1 ||
        h.scrollHeight > h.clientHeight + 1;
      const tags = [...n.children]
        .filter((x) => x !== h)
        .map((x) => normRect(x.getBoundingClientRect()));
      const inkBoxArea =
        pieces.reduce((a, x) => a + x.w * x.h, 0) / (norm * norm);
      const tagBoxArea =
        tags.reduce((a, x) => a + x.w * x.h, 0) / (norm * norm);
      const textOverlap = pieces.filter((p) =>
        connectors.some((c) => overlap(p, c.box)),
      ).length;
      let visibleTests = 0,
        covered = 0;
      for (const p of pieces) {
        const sample = intersection(p, normRect(frame));
        if (!sample) continue;
        for (const c of connectors) {
          const i = intersection(sample, c.box);
          if (!i) continue;
          const x = i.x + i.w / 2,
            y = i.y + i.h / 2;
          if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) continue;
          visibleTests++;
          if (document.elementFromPoint(x, y)?.closest(".link-connector"))
            covered++;
        }
      }
      const area = n.offsetWidth * n.offsetHeight;
      return {
        id: n.dataset.conceptId,
        text: h.textContent ?? "",
        graphemes: [
          ...new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(
            h.textContent ?? "",
          ),
        ].length,
        font: parseFloat(s.fontSize),
        fontFamily: s.fontFamily,
        lines: new Set(pieces.map((x) => Math.round(x.y * 10) / 10)).size,
        x: n.offsetLeft,
        y: n.offsetTop,
        w: n.offsetWidth,
        h: n.offsetHeight,
        area,
        blankArea: Math.max(0, area - inkBoxArea - tagBoxArea),
        textOverlap,
        visibleTests,
        covered,
        clipped,
        padding: [
          ns.paddingTop,
          ns.paddingRight,
          ns.paddingBottom,
          ns.paddingLeft,
        ].join(" "),
        background: ns.backgroundColor,
        border: ns.borderTopColor,
        box: normRect(b),
        tag: tags.length > 0,
      };
    });
    let nodeOverlap = 0,
      relationOverlap = 0;
    rows.forEach((n, i) => {
      for (const q of rows.slice(i + 1))
        if (overlap(n.box, q.box)) nodeOverlap++;
      for (const c of connectors) if (overlap(n.box, c.box)) relationOverlap++;
    });
    const paths = [
      ...surface.querySelectorAll<SVGPathElement>(".concept-edge-hit-target"),
    ];
    const boundary = (p: DOMPoint, n: (typeof rows)[number] | undefined) => {
      if (!n) return null;
      const x = p.x,
        y = p.y;
      if (x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h)
        return Math.min(x - n.x, n.x + n.w - x, y - n.y, n.y + n.h - y);
      return Math.hypot(
        Math.max(n.x - x, 0, x - n.x - n.w),
        Math.max(n.y - y, 0, y - n.y - n.h),
      );
    };
    const endpoints = paths.map((path) => {
      const name = path.getAttribute("aria-label") ?? "",
        id = name.match(/^リンク ([^:]+):/)?.[1],
        link = graph.links.find((l) => l.id === id),
        start = path.getPointAtLength(0),
        end = path.getPointAtLength(path.getTotalLength());
      return {
        id,
        name,
        start: [start.x, start.y],
        end: [end.x, end.y],
        sourceError: boundary(
          start,
          rows.find((n) => n.id === link?.sourceConceptId),
        ),
        targetError: boundary(
          end,
          rows.find((n) => n.id === link?.targetConceptId),
        ),
      };
    });
    return {
      rows,
      connectors,
      endpoints,
      nodeOverlap,
      relationOverlap,
      area: rows.reduce((s, n) => s + n.area, 0),
      blankArea: rows.reduce((s, n) => s + n.blankArea, 0),
      textOverlap: rows.reduce((s, n) => s + n.textOverlap, 0),
      visibleTests: rows.reduce((s, n) => s + n.visibleTests, 0),
      covered: rows.reduce((s, n) => s + n.covered, 0),
      clipped: rows.filter((n) => n.clipped).length,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      zoom: norm,
    };
  }, fixture);
}
async function zoomTo(canvas: Locator, z: number) {
  const controls = canvas
    .locator("xpath=ancestor::*[contains(concat(' ',normalize-space(@class),' '),' map-editor-page ')][1]")
    .getByRole("group", { name: "マップの表示倍率", exact: true });
  const current = Number(
    (await controls.getByLabel("現在の倍率").innerText()).replace("%", ""),
  );
  const diff = Math.round((z * 100 - current) / 10);
  for (let i = 0; i < Math.abs(diff); i++)
    await controls
      .getByRole("button", { name: diff > 0 ? "マップを拡大" : "マップを縮小" })
      .click();
  await expect(controls.getByLabel("現在の倍率")).toHaveText(
    Math.round(z * 100) + "%",
  );
}

type Stats = { batches: number; probes: number; timeMs: number };
const stats = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __adaptiveStats: Stats }).__adaptiveStats,
  );
const snapshot = async (canvas: Locator) => {
  return canvas.evaluate((surface) => {
    const nodes = [
      ...surface.querySelectorAll<HTMLElement>(":scope > .concept-node"),
    ];
    return nodes.map((node) => ({
      id: node.dataset.conceptId,
      label: node.querySelector("h3")?.textContent,
      font: getComputedStyle(node.querySelector("h3")!).fontSize,
      position: [node.offsetLeft, node.offsetTop],
      width: node.offsetWidth,
      height: node.offsetHeight,
    }));
  });
};
// Independent oracle, using the unoptimized 27A-2 F algorithm for each card.
async function assertFonts(
  canvas: Locator,
  dimensions = { width: 168, minHeight: 72, padding: "8px 9px" },
) {
  const result = await canvas.evaluate((surface) => {
    const probe = document.createElement("div");
    Object.assign(probe.style, {
      position: "fixed",
      left: "-20000px",
      top: "0",
      visibility: "hidden",
      pointerEvents: "none",
      height: "auto",
      minHeight: "0",
      maxHeight: "none",
      padding: "0",
      border: "0",
      margin: "0",
      boxSizing: "content-box",
      overflowWrap: "anywhere",
      whiteSpace: "normal",
      textAlign: "center",
      lineHeight: "1.35",
    });
    document.body.append(probe);
    const output = [];
    try {
      for (const node of surface.querySelectorAll<HTMLElement>(
        ":scope > .concept-node",
      )) {
        const h = node.querySelector<HTMLElement>("h3")!;
        const s = getComputedStyle(h),
          ns = getComputedStyle(node);
        const n = [
          ...new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(
            h.textContent ?? "",
          ),
        ].length;
        const tier =
          n === 0
            ? 18
            : n <= 3
              ? 22
              : n <= 6
                ? 21
                : n <= 10
                  ? 20
                  : n <= 15
                    ? 18
                    : 16;
        const width =
          node.clientWidth -
          parseFloat(ns.paddingLeft) -
          parseFloat(ns.paddingRight);
        const tag = [...node.children]
          .filter((x) => x !== h)
          .reduce((a, x) => a + (x as HTMLElement).offsetHeight, 0);
        const budget =
          parseFloat(ns.minHeight) -
          parseFloat(ns.borderTopWidth) -
          parseFloat(ns.borderBottomWidth) -
          parseFloat(ns.paddingTop) -
          parseFloat(ns.paddingBottom) -
          tag;
        Object.assign(probe.style, {
          width: width + "px",
          fontFamily: s.fontFamily,
          fontWeight: s.fontWeight,
          fontStyle: s.fontStyle,
          letterSpacing: s.letterSpacing,
          wordBreak: s.wordBreak,
          overflowWrap: s.overflowWrap,
        });
        probe.textContent = h.textContent;
        let font = tier;
        for (; font > 16; font--) {
          probe.style.fontSize = font + "px";
          if (probe.offsetHeight <= budget + 0.5) break;
        }
        output.push({
          label: h.textContent,
          expected: font,
          actual: parseFloat(s.fontSize),
          width: node.offsetWidth,
          height: node.offsetHeight,
          padding: ns.padding,
          clipped:
            h.scrollWidth > h.clientWidth + 1 ||
            h.scrollHeight > h.clientHeight + 1,
        });
      }
    } finally {
      probe.remove();
    }
    return output;
  });
  for (const n of result) {
    assert.equal(n.actual, n.expected, n.label ?? "");
    assert.equal(n.width, dimensions.width);
    assert.ok(n.height >= dimensions.minHeight);
    assert.equal(n.padding, dimensions.padding);
    assert.equal(n.clipped, false, n.label ?? "");
  }
  return result;
}
const rows: Record<string, unknown>[] = [];
const failures: { name: string; error: string }[] = [];
let browser: Browser | undefined;
async function run(
  name: string,
  fn: (page: Page) => Promise<void>,
  width = 1366,
) {
  assert.ok(browser);
  const context = await browser.newContext({
    viewport: { width, height: 900 },
  });
  let page: Page | undefined;
  const start = performance.now();
  try {
    page = await context.newPage();
    await fn(page);
    rows.push({ name, status: "pass", elapsedMs: performance.now() - start });
  } catch (e) {
    failures.push({ name, error: String(e) });
    console.error(name, e);
    await page
      ?.screenshot({ path: join(out, "failure-" + name + ".png") })
      .catch((error) =>
        console.error("Failure screenshot unavailable:", error),
      );
  } finally {
    try {
      await context.close();
    } finally {
      await writeFile(
        join(out, "results.json"),
        JSON.stringify({ rows, failures }, null, 2),
      );
    }
  }
}
const mutations = (requests: { path: string; method: string }[]) =>
  requests.filter((r) => /^\/api\/(maps|concepts|links)\//.test(r.path));
try {
  await server.listen();
  base = server.resolvedUrls!.local[0]!;
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "chromium",
    headless: true,
    args: ["--disable-background-networking"],
  });
  for (const count of [10, 30, 50, 100, 200]) {
    await run("performance-" + count, async (page) => {
      const f = await setup(page, "INTEGRATION", count);
      const start = performance.now();
      const canvas = await f.open();
      const initialMs = performance.now() - start;
      await assertFonts(canvas);
      const before = await snapshot(canvas),
        initial = await stats(page);
      await zoomTo(canvas, 1.5);
      const enlarged = await snapshot(canvas);
      assert.deepEqual(
        enlarged.map((n) => [n.id, n.font]),
        before.map((n) => [n.id, n.font]),
      );
      assert.equal((await measure(canvas, f.map)).clipped, 0);
      await zoomTo(canvas, 1);
      await assertFonts(canvas);
      assert.deepEqual(await snapshot(canvas), before);
      assert.deepEqual(
        await stats(page),
        initial,
        "zoom must not measure labels",
      );
      // Selection only: a selected node retains its color-independent size.
      await canvas.locator(":scope > .concept-node").first().click();
      await assertFonts(canvas);
      assert.deepEqual(
        await stats(page),
        initial,
        "selection must not measure labels",
      );
      assert.equal(mutations(f.requests).length, 0);
      if (count === 100) {
        // A real pointer drag on an editable, non-seed node; measurement
        // must remain unchanged throughout pointer movement and after release.
        const node = canvas.locator(":scope > .concept-node").nth(1);
        await node.scrollIntoViewIfNeeded();
        const box = await node.boundingBox();
        assert.ok(box);
        const startDrag = performance.now();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(
          box.x + box.width / 2 + 40,
          box.y + box.height / 2 + 20,
          { steps: 20 },
        );
        assert.deepEqual(
          await stats(page),
          initial,
          "drag must not measure labels",
        );
        await page.mouse.up();
        await expect
          .poll(() => mutations(f.requests).length)
          .toBeGreaterThan(0);
        await expect(canvas).not.toHaveClass(/is-read-only/);
        await assertFonts(canvas);
        assert.deepEqual(
          await stats(page),
          initial,
          "position save must not measure labels",
        );
        rows.push({
          name: "drag-100",
          elapsedMs: performance.now() - startDrag,
          ...(await stats(page)),
        });
      }
      rows.push({ name: "performance-data-" + count, initialMs, ...initial });
    });
  }
  for (const mode of [
    "PRIOR",
    "KB",
    "INTEGRATION",
    "submitted",
    "practice-SB",
    "practice-KB",
    "practice-INTEGRATION",
  ] as const) {
    await run("screen-" + mode, async (page) => {
      const f = await setup(page, mode);
      const canvas = await f.open();
      const expectedKind =
        mode === "submitted" ||
        mode === "practice-INTEGRATION" ||
        mode === "INTEGRATION"
          ? "integration"
          : mode === "practice-SB" || mode === "PRIOR"
            ? "prior"
            : "kb";
      assert.ok(
        await canvas.evaluate(
          (surface, kind) =>
            surface
              .closest(".map-editor-page")
              ?.classList.contains("is-" + kind),
          expectedKind,
        ),
        mode,
      );
      if (mode === "submitted") {
        await assertFonts(canvas, { width: 190, minHeight: 80, padding: "10px" });
      } else {
        await assertFonts(canvas);
      }
      await page.screenshot({ path: join(out, "screen-" + mode + ".png") });
      assert.equal(mutations(f.requests).length, 0);
    });
  }
  for (const kit of ["kb_and_kit", "kit_only", null]) {
    for (const color of kit === null ? [null] : ["by_origin", "uniform"]) {
      await run("settings-" + kit + "-" + color, async (page) => {
        const f = await setup(page, "INTEGRATION", 6, false, {
          integrationKitDisplayMode: kit,
          integrationNodeColorMode: color,
        });
        const canvas = await f.open();
        await assertFonts(canvas);
        const node = canvas.locator(":scope > .concept-node").nth(1);
        const expectOrigin = color === "by_origin";
        await expect(node).toHaveCSS(
          "background-color",
          expectOrigin ? "rgb(255, 237, 213)" : "rgb(255, 255, 255)",
        );
        assert.equal(mutations(f.requests).length, 0);
      });
    }
  }
  for (const width of [320, 390, 768, 1280, 1366, 1440, 1920]) {
    await run(
      "width-" + width,
      async (page) => {
        const f = await setup(page, "PRIOR", width === 1366 ? 42 : 6, true);
        const canvas = await f.open();
        await assertFonts(canvas);
        const original = await snapshot(canvas);
        for (const z of [0.5, 0.8, 1, 1.2, 1.5]) {
          await zoomTo(canvas, z);
          const current = await snapshot(canvas);
          assert.deepEqual(
            current.map((n) => [n.id, n.font, n.position]),
            original.map((n) => [n.id, n.font, n.position]),
          );
          const m = await measure(canvas, f.map);
          assert.equal(m.clipped, 0);
          assert.ok(
            m.pageOverflow <= 0,
            `page overflow ${width}/${z}: ${m.pageOverflow}`,
          );
          rows.push({
            name: "layout-" + width + "-" + z,
            area: m.area,
            nodeOverlap: m.nodeOverlap,
            relationOverlap: m.relationOverlap,
            covered: m.covered,
            visibleTests: m.visibleTests,
          });
        }
        assert.equal(mutations(f.requests).length, 0);
      },
      width,
    );
  }
  await run("rename-cache", async (page) => {
    const f = await setup(page, "PRIOR", 10);
    const canvas = await f.open();
    const node = canvas.locator(":scope > .concept-node").nth(1);
    const original = await node.locator("h3").innerText();
    let currentLabel = original;
    await assertFonts(canvas);
    const before = await stats(page);
    async function rename(label: string) {
      await node.click();
      const field = page.getByLabel("概念名", { exact: true });
      await field.fill(label);
      const typed = await stats(page);
      assert.equal(await node.locator("h3").innerText(), currentLabel);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(node.locator("h3")).toHaveText(label);
      currentLabel = label;
      await expect(canvas).not.toHaveClass(/is-read-only/);
      await assertFonts(canvas);
      return typed;
    }
    assert.deepEqual(await rename("新名称"), before, "typing must not measure");
    const renamed = await stats(page);
    assert.equal(renamed.probes - before.probes, 1, "one changed label");
    await rename(original);
    assert.deepEqual(
      await stats(page),
      renamed,
      "restored label should use cache",
    );
    const previous = await snapshot(canvas);
    await page.reload();
    await expect(canvas.locator(":scope > .concept-node")).toHaveCount(10);
    await assertFonts(canvas);
    assert.deepEqual(await snapshot(canvas), previous);
    assert.equal(
      mutations(f.requests).filter((r) => r.path.endsWith("/label")).length,
      2,
    );
    rows.push({
      name: "rename-data",
      first: before,
      renamed,
      restored: renamed,
      reloaded: await stats(page),
    });
  });
  await run("long-512", async (page) => {
    const f = await setup(page, "PRIOR", 6, false, undefined, true);
    const canvas = await f.open();
    const result = await assertFonts(canvas);
    assert.equal(result[0].label?.length, 512);
    assert.equal(result[0].actual, 16);
    await page.screenshot({ path: join(out, "long-512.png") });
    assert.equal(mutations(f.requests).length, 0);
  });
  await run("font-settlement", async (page) => {
    const f = await setup(page, "INTEGRATION");
    const canvas = await f.open();
    await assertFonts(canvas);
    const before = await stats(page);
    await page.addStyleTag({
      content:
        scope +
        " > .concept-node h3 {font-family: Item27Late, 'Times New Roman', serif !important;}",
    });
    const eventsBefore = f.requests.filter((r) =>
      r.path.endsWith("/events"),
    ).length;
    async function checkFontFace(
      name: string,
      source: string,
      expectedStatus: "loaded" | "error",
    ) {
      await page.evaluate(
        ({ name, source, expectedStatus }) => {
          const face = new FontFace(name, source);
          const result = { status: "pending", event: "", rejected: false };
          Object.defineProperty(window, "__adaptiveFontResult", {
            value: result,
            configurable: true,
          });
          const eventType =
            expectedStatus === "loaded" ? "loadingdone" : "loadingerror";
          const listener = (event: FontFaceSetLoadEvent) => {
            if (event.fontfaces.includes(face)) {
              document.fonts.removeEventListener(eventType, listener);
              result.event = eventType;
            }
          };
          document.fonts.addEventListener(eventType, listener);
          document.fonts.add(face);
          void face.load().then(
            () => {
              result.status = face.status;
            },
            () => {
              result.status = face.status;
              result.rejected = true;
            },
          );
        },
        { name, source, expectedStatus },
      );
      // Poll the real promise settlement and matching FontFaceSet event. A
      // missing event is a bounded test failure and still unwinds the context.
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                window as unknown as {
                  __adaptiveFontResult: {
                    status: string;
                    event: string;
                    rejected: boolean;
                  };
                }
              ).__adaptiveFontResult,
          ),
        )
        .toEqual({
          status: expectedStatus,
          event: expectedStatus === "loaded" ? "loadingdone" : "loadingerror",
          rejected: expectedStatus === "error",
        });
      await page.evaluate(() => document.fonts.ready);
    }
    await checkFontFace(
      "Item27Late",
      'local("Arial"), local("Liberation Sans"), local("DejaVu Sans"), local("Noto Sans")',
      "loaded",
    );
    await expect
      .poll(async () => (await stats(page)).batches)
      .toBeGreaterThan(before.batches);
    await assertFonts(canvas);
    const beforeError = await stats(page);
    await checkFontFace(
      "Item27Missing",
      'local("SBKB-Item27-Deliberately-Missing-Font")',
      "error",
    );
    await expect
      .poll(async () => (await stats(page)).batches)
      .toBeGreaterThan(beforeError.batches);
    await assertFonts(canvas);
    assert.equal(mutations(f.requests).length, 0);
    assert.equal(
      f.requests.filter((r) => r.path.endsWith("/events")).length,
      eventsBefore,
    );
    await expect(page.locator(".concept-label-measurements")).toHaveCount(0);
  });

  await run("cache-limit-and-lifecycle", async (page) => {
    await instrumentMeasurements(page);
    await page.route("**/__adaptive-label-harness", async (route) =>
      route.fulfill({
        contentType: "text/html",
        body: await server.transformIndexHtml(
          "/__adaptive-label-harness",
          '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/scripts/adaptive-label-lifecycle-fixture.tsx"></script>',
        ),
      }),
    );
    await page.goto(base + "__adaptive-label-harness");
    await page.waitForFunction(() => "__adaptiveHarness" in window);
    const result = await page.evaluate(() =>
      (
        window as unknown as { __adaptiveHarness: LabelHarness }
      ).__adaptiveHarness.exerciseLifecycle(),
    );
    assert.equal(
      result.shared.probes - result.beforeShared.probes,
      1,
      "identical label keys share a probe",
    );
    assert.equal(
      result.filled.probes - result.initial.probes,
      513,
      "513 distinct keys",
    );
    assert.equal(
      result.reused.probes,
      result.filled.probes,
      "recent key reused",
    );
    assert.equal(
      result.evicted.probes,
      result.reused.probes + 1,
      "oldest key evicted",
    );
    assert.equal(
      result.remounted.probes,
      result.evicted.probes + 1,
      "new map independently measured",
    );
    assert.equal(
      result.active,
      2,
      "StrictMode leaves one listener per font event",
    );
    assert.equal(result.remainingListeners, 0);
    assert.equal(result.orphanProbes, 0);
    rows.push({ name: "lifecycle-data", ...result });
  });
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
const passed = rows.filter((row) => row.status === "pass");
const layouts = rows.filter((row) => String(row.name).startsWith("layout-"));
assert.equal(passed.length + failures.length, 28, "dedicated case count");
assert.equal(
  new Set([...passed, ...failures].map((row) => row.name)).size,
  28,
  "dedicated case uniqueness",
);
console.log(
  JSON.stringify(
    {
      passed: passed.length,
      failed: failures.length,
      layouts: layouts.length,
      graphemeChecks: 57,
      failures,
    },
    null,
    2,
  ),
);
if (failures.length || layouts.length !== 35) process.exitCode = 1;
