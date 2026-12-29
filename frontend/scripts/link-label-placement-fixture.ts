import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Page, Locator } from "playwright";
import { expect } from "playwright/test";
import {
  photosynthesisKitConcepts,
  photosynthesisKitLinks,
  isValidSbPracticeProgress,
  isValidIntegrationPracticeProgress,
  isValidKitPracticeProgress,
} from "../src/practice-progress";
const token = "ITEM28B_SYNTHETIC_ONLY",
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
type FixtureLink = {
  id: string;
  label: string;
  sourceConceptId: string;
  targetConceptId: string;
  labelPositionX?: number;
  labelPositionY?: number;
};
type Fixture = {
  concepts: {
    id: string;
    label: string;
    positionX: number;
    positionY: number;
  }[];
  links: FixtureLink[];
};
export type Mode =
  | "PRIOR"
  | "KB"
  | "INTEGRATION"
  | "submitted"
  | "practice-SB"
  | "practice-KB"
  | "practice-INTEGRATION";
let fixtureName = "standard";
export function selectFixture(name: string) {
  fixtureName = name;
}
function graph(count = labels.length, dense = false, stress = false) {
  const small =
    fixtureName !== "standard" &&
    fixtureName !== "dense" &&
    fixtureName !== "extreme" &&
    fixtureName !== "performance";
  const pos =
    fixtureName === "focused"
      ? [
          [20, 100],
          [680, 100],
          [345, 100],
          [300, 370],
          [700, 370],
        ]
      : fixtureName === "simple"
        ? [
            [60, 95],
            [530, 95],
          ]
        : fixtureName === "geometry"
          ? [
              [35, 70],
              [510, 70],
              [35, 310],
              [510, 310],
              [260, 180],
              [280, 70],
              [510, 150],
              [610, 245],
            ]
          : fixtureName === "short"
            ? [
                [40, 80],
                [238, 80],
                [40, 200],
                [238, 200],
                [130, 130],
                [460, 70],
              ]
            : fixtureName === "vertical"
              ? [
                  [100, 60],
                  [100, 380],
                  [100, 200],
                  [340, 200],
                  [420, 380],
                  [420, 60],
                ]
              : fixtureName === "merge"
                ? [
                    [45, 55],
                    [175, 100],
                    [420, 50],
                    [310, 175],
                    [430, 240],
                    [45, 310],
                  ]
                : null;
  const n =
    fixtureName === "focused"
      ? 5
      : fixtureName === "simple"
        ? 2
        : fixtureName === "geometry"
          ? 8
          : small
            ? 6
            : count;
  const cs = Array.from({ length: n }, (_, i) => ({
    id: id(100 + i),
    mapId: mid,
    label:
      fixtureName === "focused"
        ? ["光", "水", "遮る概念", "別の概念", "葉"][i]
        : stress && i === 0
          ? "長".repeat(512)
          : fixtureName === "extreme"
            ? denseLabels[i % denseLabels.length]
            : dense || small
              ? denseLabels[i % denseLabels.length]
              : labels[i % labels.length],
    positionX: pos
      ? pos[i][0]
      : dense
        ? 35 + (i % 3) * (fixtureName === "extreme" ? 80 : 145)
        : 35 + (i % 5) * 235,
    positionY: pos
      ? pos[i][1]
      : dense
        ? 65 + Math.floor(i / 3) * (fixtureName === "extreme" ? 50 : 88)
        : 60 + Math.floor(i / 5) * 181,
    createdAt: now,
    updatedAt: now,
    hasKbKitOrigin: i % 2 === 1,
    isSeed: i === 0,
    ...((fixtureName === "merge" && i === 2) || i === 17 || i === 18
      ? { isMergeResult: true }
      : {}),
  }));
  const pairs =
    fixtureName === "focused"
      ? [
          [0, 1],
          [0, 1],
          [3, 4],
          [3, 3],
        ]
      : fixtureName === "simple"
        ? [[0, 1]]
        : fixtureName === "geometry"
          ? [
              [0, 1],
              [0, 1],
              [1, 0],
              [0, 2],
              [2, 3],
              [0, 3],
              [4, 4],
              [5, 6],
              [0, 4],
              [6, 7],
              [1, 6],
            ]
          : small
            ? [
                [0, 1],
                [0, 2],
                [2, 3],
                [3, 4],
                [1, 4],
                [4, 5],
                [0, 5],
              ]
            : Array.from(
                { length: Math.min(n - 1, Math.max(5, n / 2)) },
                (_, i) => [i, (i + 1) % n],
              );
  const links = pairs.map(([a, b], i) => ({
    id: id(1000 + i),
    mapId: mid,
    label:
      fixtureName === "focused"
        ? ["自動関係", "明示関係", "別関係", "自己ループ"][i]
        : i % 4 === 0
          ? "長い関係語の折り返しを確認するための日本語"
          : i % 3 === 0
            ? "関係する"
            : "つながる",
    sourceConceptId: cs[a].id,
    targetConceptId: cs[b].id,
    ...(i % 4 === 1
      ? {
          labelPositionX:
            fixtureName === "focused" ? 440 : cs[a].positionX + 210,
          labelPositionY:
            fixtureName === "focused" ? 260 : cs[a].positionY + 30,
        }
      : {}),
  }));
  if (!small && count > 3)
    links.push({
      id: id(2001),
      mapId: mid,
      label: "自己ループ",
      sourceConceptId: cs[2].id,
      targetConceptId: cs[2].id,
    });
  return { concepts: cs, links };
}
export async function setup(
  page: Page,
  base: string,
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
  practiceLong = false,
  runKind: "normal" | "rehearsal" | "REHEARSAL" = "REHEARSAL",
  loadEvent: "load" | "domcontentloaded" = "load",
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
  if (practiceLong) pc[1].label = "長".repeat(2000);
  const pl = links.map((l, i) => ({
    id: "practice-link-" + i,
    mapId: "practice",
    label: l.label,
    sourceConceptId:
      pc[concepts.findIndex((c) => c.id === l.sourceConceptId)].id,
    targetConceptId:
      pc[concepts.findIndex((c) => c.id === l.targetConceptId)].id,
    ...(typeof l.labelPositionX === "number"
      ? { labelPositionX: l.labelPositionX, labelPositionY: l.labelPositionY }
      : {}),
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
  if (practiceLong) {
    const oversized = sb.concepts.map((c, i) =>
      i === 1 ? { ...c, label: "長".repeat(2001) } : c,
    );
    assert.equal(
      isValidSbPracticeProgress({ ...sb, concepts: oversized }),
      false,
    );
    assert.equal(
      isValidIntegrationPracticeProgress({
        ...integration,
        concepts: oversized.map((c) => ({ ...c, practiceOrigin: "SB_COPY" })),
      }),
      false,
    );
  }
  const records = {
    PRIOR: sb,
    KB: kb,
    INTEGRATION: integration,
    navigation: { mode: kind },
  };
  await page.addInitScript("globalThis.__name = (fn) => fn;");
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
  let rejectPosition = false;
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
        runKind,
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
          runKind,
        },
        stages: practice ? [] : [stage],
        currentStage: practice || mode === "submitted" ? null : stage,
        nextStage: null,
        ...(runKind === "normal" || runKind === "rehearsal" ? { canSkipKitBuild: !practice && runKind === "rehearsal" && kind === "KB" } : {}),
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
    if (method === "PATCH" && path.startsWith("/api/links/")) {
      const l = links.find((l) => path.includes(l.id));
      if (!l)
        return route.fulfill({
          status: 404,
          json: { error: "synthetic_link_missing" },
        });
      const body = req.postDataJSON();
      if (path.endsWith("/position")) {
        if (rejectPosition)
          return route.fulfill({
            status: 400,
            json: { error: "invalid_link_position" },
          });
        Object.assign(l, {
          labelPositionX: body.labelPositionX,
          labelPositionY: body.labelPositionY,
        });
      } else if (path.endsWith("/reconnect")) {
        Object.assign(l, {
          sourceConceptId: body.sourceConceptId,
          targetConceptId: body.targetConceptId,
        });
      } else
        return route.fulfill({
          status: 405,
          json: { error: "unexpected_synthetic_link_write" },
        });
      return ok({ ...l, updatedAt: now });
    }
    if (method !== "GET")
      return route.fulfill({
        status: 405,
        json: { error: "unexpected_synthetic_write" },
      });
    return ok({});
  });
  const open = async () => {
    await page.goto(base + (practice ? "sessions/" + sid : "maps/" + mid), { waitUntil: loadEvent });
    if (practice)
      await page.getByRole("button", { name: /練習を開く/ }).click({ timeout: 20_000 });
    const canvas = page.locator(scope).filter({ visible: true });
    await expect(canvas).toHaveCount(1, { timeout: 20_000 });
    await canvas.locator(".concept-node h3").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    return canvas;
  };
  return {
    open,
    requests,
    map,
    kind,
    practice,
    rejectNextPosition: (value: boolean) => {
      rejectPosition = value;
    },
    practiceKey: "sbkb-practice-progress-v1:" + sid + ":" + digest + ":" + kind,
    fixture: (practice
      ? kind === "KB"
        ? {
            concepts: placedConcepts.map((q) => q.concept),
            links: kb.placedLinks.map((q) => q.link),
          }
        : { concepts: pc, links: pl }
      : { concepts, links }) as Fixture,
  };
}

export async function zoomTo(canvas: Locator, z: number) {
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
