import assert from "node:assert/strict";
import {
  installRunListFixture,
  listFixture,
} from "../experiment-run-list-fixture.ts";

const runsPath = "/research/experiment-runs";

export async function prepare(
  page,
  origin,
  role = "OWNER",
  state = "PREPARING",
  hidden = false,
) {
  const local = new URL(origin);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(local.hostname));
  const fixture = listFixture();
  for (const run of fixture.runs) {
    if (run.state === "ENDED" && !run.hidden) run.canHide = true;
  }
  const run = fixture.normal[0];
  Object.assign(run, {
    state,
    hidden,
    visibilityRevision: hidden ? 1 : 2,
    canHide: state === "ENDED" && !hidden,
    plannedParticipants: 24,
    endedAt: state === "ENDED" ? run.createdAt : null,
    hiddenAt: hidden ? run.createdAt : null,
  });
  const participants = Array.from({ length: 24 }, (_, i) => ({
    id: "40000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
    label:
      i === 0
        ? "人工参加者・" + "画面確認用の長い仮名".repeat(4)
        : "人工参加者" + (i + 1),
    status: "NOT_STARTED",
    registeredAt: run.createdAt,
    credentialGeneration: i % 2,
    deviceGeneration: 0,
    activeClientId: null,
    completedStages: 0,
    activeStageCount: 0,
    currentStageType: null,
    clients: [],
  }));
  run.registeredSessions = participants.length;
  run.canHide = false;
  await installRunListFixture(page, local.origin, fixture);
  await page.route(
    local.origin + "/api/research/run-deletion-auth/availability",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            json: { deletion: role === "OWNER", usedRuns: role === "OWNER" },
          })
        : route.abort(),
  );
  await page.route(local.origin + "/api/me", (route) =>
    route.fulfill({
      json: {
        role: "researcher",
        researcherRole: role,
        researcherId: "00000000-0000-4000-8000-000000000778",
      },
    }),
  );
  const detail = local.origin + runsPath + "/" + run.id;
  await page.route(
    local.origin + "/api" + runsPath + "/" + run.id + "/participants",
    (route) => {
      if (route.request().method() !== "GET") return route.abort();
      return route.fulfill({
        json: {
          run,
          participants,
          withdrawals: [],
          startAvailable: true,
          flowMode: "enabled",
        },
      });
    },
  );
  return { list: local.origin + runsPath, detail, run };
}

export const scenes = [
  {
    id: "research-runs",
    label: "研究者・実施一覧",
    async open(page, origin) {
      const { list, run } = await prepare(page, origin);
      await page.goto(list);
      const row = '.runs-table [data-run-id="' + run.id + '"]';
      const target = row + ' a[href^="' + runsPath + '/"]';
      const longText = row + " td:first-child > div";
      await page.locator(target).waitFor();
      assert.ok((await page.locator(longText).innerText()).includes(run.name));
      return { target, longText };
    },
  },
  {
    id: "research-participants",
    label: "研究者・実施詳細と参加者管理",
    async open(page, origin) {
      const { detail, run } = await prepare(page, origin);
      await page.goto(detail);
      const target = '.daily-jumps a[href="#participant-label"]';
      const longText = ".experiment-run-detail .material-summary h2";
      await page
        .locator(".participants-table tbody tr")
        .nth(run.registeredSessions - 1)
        .waitFor();
      await page.locator(target).waitFor();
      assert.equal(await page.locator(longText).innerText(), run.name);
      return { target, longText };
    },
  },
];
