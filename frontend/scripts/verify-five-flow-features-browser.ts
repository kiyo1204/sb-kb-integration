// Real API from the isolated mock suite, synthetic fixtures only.
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright";
import { createServer } from "vite";
import type { FiveFlowFeatures } from "../../backend/src/five-flow-features.js";
const base = process.env.API_BASE_URL!,
  token = process.env.RESEARCHER_API_TOKEN!;
assert.ok(base && ["127.0.0.1", "localhost"].includes(new URL(base).hostname));
assert.ok(token);
async function read(path: string) {
  const r = await fetch(base + "/api" + path, {
    headers: { Authorization: "Bearer " + token },
  });
  assert.equal(r.status, 200);
  return r.json();
}
const list = await read("/research/stage1/sessions");
let fixture: FiveFlowFeatures | undefined;
for (const s of list.sessions.filter(
  (s: { protocolKey: string; status: string }) =>
    s.protocolKey === "STAGE1_5" && s.status === "COMPLETED",
)) {
  const f = (await read(
    `/research/stage1/sessions/${s.id}/descriptive-features`,
  )) as FiveFlowFeatures;
  if (f.completion.status === "AVAILABLE") {
    fixture = f;
    break;
  }
}
assert.ok(
  fixture,
  "Run the five-flow-composite or session-flow-survey fixture in this isolated suite first",
);
const f = fixture;
// Keep route.fetch's documented default explicit: route draining below waits
// for active handlers, and each network wait is bounded to 30 seconds.
const ROUTE_FETCH_TIMEOUT_MS = 30_000;
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
let browser: Browser | undefined;
let page: Page | undefined;
let displayTimes: { capturedAt: string | null | undefined; submittedAt: string | null } | undefined;
let verificationError: unknown;
let verificationFailed = false;
const routeErrors: unknown[] = [];
const teardownErrors: unknown[] = [];
try {
  await vite.listen();
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL ?? "msedge",
    headless: true,
  });
  page = await browser.newPage({
    viewport: { width: 1200, height: 900 },
  });
  await page.addInitScript(
    (value) => sessionStorage.setItem("stage1-access-token", value),
    token,
  );
  await page.route("**/api/**", async (route) => {
    try {
      const url = new URL(route.request().url());
      const response = await route.fetch({
        url: base + url.pathname + url.search,
        timeout: ROUTE_FETCH_TIMEOUT_MS,
      });
      if (displayTimes && url.pathname.endsWith("/descriptive-features") && route.request().method() === "GET") {
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, start: { ...data.start, capturedAt: displayTimes.capturedAt }, completion: { ...data.completion, submittedAt: displayTimes.submittedAt } } });
      } else {
        await route.fulfill({ response });
      }
    } catch (error) {
      routeErrors.push(error);
      try {
        await route.abort();
      } catch (abortError) {
        routeErrors.push(abortError);
      }
    }
  });
  await page.goto(
    vite.resolvedUrls!.local[0] + `research/stage1/${f.sessionId}/analysis`,
  );
  const panel = page.getByRole("region", { name: "新5活動の記述的特徴量" });
  await panel.waitFor();
  assert.ok((await panel.innerText()).includes(f.featureVersion));
  assert.ok((await panel.innerText()).includes(f.protocolKey));
  assert.ok((await panel.innerText()).includes(f.completion.eventId!));
  assert.ok(f.completion.submittedAt, "available completion has a submission time");
  const submittedTime = new Date(f.completion.submittedAt);
  assert.ok(Number.isFinite(submittedTime.getTime()));
  const expectedTime = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(submittedTime);
  assert.ok((await panel.innerText()).includes("受理済み提出時刻：" + expectedTime));
  const labels: Record<string, Record<string, string>> = {
    history: { EVENT: "新イベント", LEGACY: "旧操作ログ" },
    actor: { LEARNER: "学習者", RESEARCHER: "研究者", SYSTEM: "システム", UNKNOWN: "不明", UNRECORDED: "未記録" },
    outcome: { SUCCESS: "成功", FAILURE: "失敗", REJECTED: "拒否", CANCELLED: "取消", UNKNOWN: "不明", UNRECORDED: "未記録" },
  };
  const display = (value: string, category: string) => Object.hasOwn(labels[category], value) ? labels[category][value] + "（" + value + "）" : "未対応の値（" + value + "）";
  const displayedGroups = await panel
    .locator("table")
    .nth(1)
    .locator("tbody tr")
    .evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.querySelectorAll("td"), (cell) => cell.textContent),
      ),
    );
  assert.deepEqual(
    displayedGroups,
    f.operationResults.rows.map((r) => [
      display(r.historySource, "history"),
      display(r.actorType, "actor"),
      display(r.outcome, "outcome"),
      String(r.count),
    ]),
  );
  for (const point of ["start", "completion", "delta"] as const)
    assert.deepEqual(
      (
        await panel
          .locator(`[data-feature-point="${point}"] td`)
          .allTextContents()
      ).slice(0, 3),
      [
        f[point].activeConcepts,
        f[point].hiddenMergeSources,
        f[point].links,
      ].map((v) => (v === null ? "算出不可" : String(v))),
    );
  for (const r of f.operationResults.rows)
    assert.ok((await panel.innerText()).includes(r.outcome));
  const downloading = page.waitForEvent("download");
  await panel.getByRole("button", { name: "新5活動の特徴量CSVを出力" }).click();
  const download = await downloading;
  const stream = await download.createReadStream();
  let csv = "";
  for await (const chunk of stream) csv += chunk.toString();
  // All fields of this contract contain only IDs, codes, timestamps and numbers.
  const lines = csv
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(",").map((v) => v.replace(/^"|"$/g, "")));
  const columns = lines.shift()!;
  const rows = lines.map((values) =>
    Object.fromEntries(columns.map((key, i) => [key, values[i]])),
  );
  for (const point of ["start", "completion", "delta"] as const) {
    const r = rows.find((r) => r.aggregationPoint === point)!;
    assert.equal(r.featureVersion, f.featureVersion);
    assert.equal(r.protocolKey, f.protocolKey);
    for (const key of [
      "activeConcepts",
      "hiddenMergeSources",
      "links",
    ] as const)
      assert.equal(r[key], f[point][key] === null ? "" : String(f[point][key]));
    assert.equal(r.capturedAt, f.start.capturedAt ?? "");
    assert.equal(r.submittedAt, f.completion.submittedAt ?? "");
    assert.equal(r.submissionEventId, f.completion.eventId ?? "");
    assert.equal(r.submissionEventType, f.completion.eventType ?? "");
    assert.equal(
      r.submissionEventServerTimestamp,
      f.completion.serverTimestamp ?? "",
    );
  }
  // Exercise display boundaries through the rendered panel without changing stored data.
  for (const sample of [
    { capturedAt: "2025-12-31T15:00:01Z", submittedAt: "2026-01-01T00:00:00Z", startText: "2026/01/01 00:00:01", submittedText: "2026/01/01 09:00:00" },
    { capturedAt: null, submittedAt: null, startText: "記録なし", submittedText: "未提出" },
    { capturedAt: undefined, submittedAt: null, startText: "記録なし", submittedText: "未提出" },
    { capturedAt: "invalid-date", submittedAt: "invalid-date", startText: "日時を確認できません", submittedText: "日時を確認できません" },
  ]) {
    displayTimes = sample;
    await page.reload();
    await panel.getByText("開始記録：" + sample.startText, { exact: false }).waitFor();
    const text = await panel.innerText();
    assert.ok(text.includes("開始記録：" + sample.startText));
    assert.ok(text.includes("受理済み提出時刻：" + sample.submittedText));
  }
  const stored = await read("/research/stage1/sessions/" + f.sessionId + "/descriptive-features");
  assert.equal(stored.start.capturedAt, f.start.capturedAt);
  assert.equal(stored.completion.submittedAt, f.completion.submittedAt);
} catch (error) {
  verificationFailed = true;
  verificationError = error;
}

// Wait for active route callbacks before disposing the browser request context.
if (page) {
  try {
    await page.unrouteAll({ behavior: "wait" });
  } catch (error) {
    teardownErrors.push(error);
  }
}
if (browser) {
  try {
    await browser.close();
  } catch (error) {
    teardownErrors.push(error);
  }
}
try {
  await vite.close();
} catch (error) {
  teardownErrors.push(error);
}

const failures = [
  ...(verificationFailed ? [verificationError] : []),
  ...routeErrors,
  ...teardownErrors,
];
if (failures.length === 1) throw failures[0];
if (failures.length > 1) {
  throw new AggregateError(
    failures,
    "Five-flow feature browser verification or teardown failed",
  );
}

console.log(
  "Isolated real API + Edge: feature version/protocol/points/counts, submission identity, actor/outcome groups and downloaded CSV agree: PASS",
);
