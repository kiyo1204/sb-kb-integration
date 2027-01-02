// Researcher participant progress only. All API responses are synthetic.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "playwright/test";
import { preview } from "vite";
import { listFixture } from "./experiment-run-list-fixture.ts";

type Row = [string, number, number, string | null, string, string?];
const unknown = "活動情報を確認できません";
const notStarted: Row = ["NOT_STARTED", 0, 0, null, "未開始"];
const done = "すべての活動が完了";
const video: Row[] = [
  notStarted,
  ["IN_PROGRESS", 0, 1, "LESSON", "授業"],
  ["IN_PROGRESS", 1, 1, "PRIOR_MAP", "Scratch-Build"],
  ["IN_PROGRESS", 2, 1, "KB_MAP", "Kit-Build"],
  ["IN_PROGRESS", 3, 1, "INTEGRATION_MAP", "統合マップ"],
  ["COMPLETED", 4, 0, null, done],
];
const noVideo: Row[] = [
  notStarted,
  ["IN_PROGRESS", 0, 1, "PRIOR_MAP", "Scratch-Build"],
  ["IN_PROGRESS", 1, 1, "KB_MAP", "Kit-Build"],
  ["IN_PROGRESS", 2, 1, "INTEGRATION_MAP", "統合マップ"],
  ["COMPLETED", 3, 0, null, done],
];
const invalid: Row[] = [
  ["NOT_STARTED", 1, 0, null, unknown],
  ["NOT_STARTED", 0, 1, "PRIOR_MAP", unknown],
  ["IN_PROGRESS", 1, 0, null, unknown],
  ["IN_PROGRESS", 1, 2, null, unknown],
  ["IN_PROGRESS", 1, 1, null, unknown],
  ["IN_PROGRESS", 1, 1, "UNKNOWN", unknown],
  ["IN_PROGRESS", 1, 1, "constructor", unknown],
  ["IN_PROGRESS", -1, 1, "PRIOR_MAP", unknown],
  ["IN_PROGRESS", 1.5, 1, "PRIOR_MAP", unknown],
  ["IN_PROGRESS", 9, 1, "PRIOR_MAP", unknown],
  ["COMPLETED", 0, 0, null, unknown],
  ["BAD_STATUS", 0, 0, null, unknown],
];

const runId = "00000000-0000-4000-8000-000000000075";
const endpoint = "/api/research/experiment-runs/" + runId + "/participants";
let view: object;
let response: "ok" | "offline" | "expired" = "ok";
let serial = 0;
let checked = 0;
let writes = 0;
const errors: string[] = [];
// Reuse the private build from the preceding item 69 check in this step.
const product = process.env.ITEM75_PROGRESS_DIST;
assert(product, "Set ITEM75_PROGRESS_DIST to the freshly built frontend directory");
await access(join(product, "index.html"));
const start = Date.now();
const site = await preview({
  configFile: false,
  build: { outDir: product },
  preview: { host: "127.0.0.1", port: 0 },
});
try {
  const origin = new URL(site.resolvedUrls!.local[0]!).origin;
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 665 } });
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => sessionStorage.setItem("stage1-access-token", "r67_" + crypto.randomUUID()));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname === "/api/research/run-deletion-auth/availability")
        return route.fulfill({ json: { deletion: false, usedRuns: false } });
      if (route.request().method() !== "GET") {
        writes++;
        return route.abort();
      }
      if (url.pathname === "/api/me")
        return route.fulfill({ json: { role: "researcher", researcherRole: "RESEARCHER", researcherId: runId } });
      if (url.pathname === endpoint) {
        if (response === "offline") return route.abort("internetdisconnected");
        if (response === "expired") return route.fulfill({ status: 401, json: { error: "unauthorized" } });
        return route.fulfill({ json: view });
      }
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    });

    const update = page.getByRole("button", { name: "状態を更新", exact: true });
    const rows = page.locator(".participants-table tbody tr");
    async function verify(
      runKind: "normal" | "rehearsal",
      setting: unknown,
      state: "RUNNING" | "ENDED",
      data: Row[],
      total: number | null,
    ) {
      const label = "人工" + ++serial + "・";
      const participants = data.map(([status, completedStages, activeStageCount, currentStageType, , waitingStageType], i) => ({
        id: randomUUID(), label: label + (i + 1), status, completedStages, activeStageCount, currentStageType, waitingStageType,
        registeredAt: "2026-01-03T02:00:00Z", credentialGeneration: 0, deviceGeneration: 0, activeClientId: null, clients: [],
      }));
      const run = {
        ...listFixture()[runKind][1], id: runId, state,
        ...(setting === undefined ? {} : { lessonVideoEnabled: setting }),
        endedAt: state === "ENDED" ? "2026-01-03T03:00:00Z" : null,
        plannedParticipants: data.length, registeredSessions: data.length,
      };
      view = { run, participants, withdrawals: [], startAvailable: true, flowMode: "enabled" };
      if (serial === 1) await page.goto(origin + endpoint.slice(4, -"/participants".length));
      else await update.click();
      await expect(rows.first()).toContainText(label + "1");
      const actual = await rows.evaluateAll(items => items.map(row => [2, 3].map(column =>
        (row.querySelector("td:nth-child(" + column + ") > div") as HTMLElement).innerText.trim())));
      const expected = data.map(([status, n, , , activity]) => {
        if (state === "ENDED" && activity !== unknown) {
          if (status === "NOT_STARTED") activity = "実施終了時点で未開始";
          if (status === "IN_PROGRESS") activity = "終了時：" + activity;
        }
        const count = total && Number.isInteger(n) && n >= 0 && n <= total ? n + " / " + total : "確認できません";
        return [activity, count];
      });
      assert.deepEqual(actual, expected, JSON.stringify({ runKind, setting, state, actual, expected }));
      await expect(page.locator(".participant-data-scope")).toHaveCount(1);
      assert.equal((await page.locator(".participant-data-scope").innerText()).includes("提出や正解を意味しません"), runKind === "rehearsal");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      checked += actual.length;
      console.log("progress rows", runKind, String(setting), state, actual.length, "PASS");
    }

    for (const kind of ["normal", "rehearsal"] as const) {
      for (const state of ["RUNNING", "ENDED"] as const) {
        await verify(kind, true, state, video, 4);
        await verify(kind, false, state, noVideo, 3);
        await verify(kind, undefined, state, video, 4);
      }
      for (const enabled of [true, false]) {
        const n = enabled ? 4 : 3;
        const errors: Row[] = [
          ...invalid,
          ["IN_PROGRESS", enabled ? 0 : 1, 1, "PRIOR_MAP", unknown],
          ["COMPLETED", enabled ? 3 : 4, 0, null, unknown],
          ["COMPLETED", n, 1, "INTEGRATION_MAP", unknown],
          ["COMPLETED", n, 0, "KB_MAP", unknown],
        ];
        if (!enabled) errors.push(["IN_PROGRESS", 0, 1, "LESSON", unknown]);
        await verify(kind, enabled, "RUNNING", errors, n);
      }
    }
    const waitingStart = checked;
    for (const kind of ["normal", "rehearsal"] as const) {
      for (const lesson of [true, false]) {
        const sequence = (lesson ? video : noVideo).slice(1, -1);
        const nextRows: Row[] = sequence.map(([, n, , type, label]) =>
          ["IN_PROGRESS", n, 0, null, label + "の開始待ち", type!]);
        const first = sequence[0][3]!;
        await verify(kind, lesson, "RUNNING", [
          ...nextRows,
          ["IN_PROGRESS", 1, 0, null, unknown, first],
          ["IN_PROGRESS", 0, 1, first, unknown, first],
          ["IN_PROGRESS", 0, 0, first, unknown, first],
          ["NOT_STARTED", 0, 0, null, unknown, first],
          ["COMPLETED", sequence.length, 0, null, unknown, first],
          ["IN_PROGRESS", 0, 0, null, unknown, "UNKNOWN"],
        ], sequence.length);
        await verify(kind, lesson, "ENDED", [
          ["IN_PROGRESS", 0, 0, null, unknown, first],
        ], sequence.length);
      }
    }
    const transitions = checked - waitingStart;
    assert.equal(transitions, 42);
    console.log("Item 75-I participant transitions: 42 PASS");
    assert.equal(checked, waitingStart + 42);
    for (const malformed of [null, "false", 0]) {
      await verify("normal", malformed, "RUNNING", [
        ["IN_PROGRESS", 1, 1, "PRIOR_MAP", unknown],
        ["COMPLETED", 4, 0, null, unknown],
      ], null);
    }
    await verify("normal", true, "RUNNING", video, 4);
    const previous = await rows.allInnerTexts();
    response = "offline";
    await update.click();
    await expect(page.getByText("一覧を更新できません。表示は前回取得時の内容です。")).toBeVisible();
    assert.deepEqual(await rows.allInnerTexts(), previous);
    response = "ok";
    await verify("normal", false, "RUNNING", noVideo, 3);
    response = "expired";
    await update.click();
    await expect(page.getByText(/このアクセスコードは使えません。/)).toBeVisible();
    await expect(rows).toHaveCount(0);
    assert.equal(writes, 0);
    assert.deepEqual(errors, []);
    assert.equal(checked - transitions, 151);
    console.log("Item 75 participant progress: 151 row checks, disconnect, recovery, auth expiry, zero writes PASS");
  } finally {
    await browser.close();
  }
} finally {
  if ("closeAllConnections" in site.httpServer) site.httpServer.closeAllConnections();
  await new Promise<void>((resolve, reject) => site.httpServer.close(error => error ? reject(error) : resolve()));
  console.log("Item 75 participant progress elapsed ms", Date.now() - start);
}
