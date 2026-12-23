// TEST ONLY. The parent verifies the isolated DB and supplies real participant fixtures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";
import { requestDigest } from "../src/client-identity";
import {
  createInitialSbPracticeProgress,
  createInitialKitPracticeProgress,
  createInitialIntegrationPracticeProgress,
  photosynthesisKitConcepts,
} from "../src/practice-progress";
type Person = { sessionId: string; issuedCode: string; runId: string };
const fixtures: Record<
  "normal" | "rehearsal" | "second" | "third" | "other",
  Person
> = JSON.parse(process.env.PRACTICE_SKIP_BROWSER_FIXTURES!);
const output = process.env.PRACTICE_SKIP_BROWSER_OUTPUT!;
const api = process.env.API_BASE_URL!;
assert.ok(new URL(api).hostname === "127.0.0.1");
await mkdir(output, { recursive: true });
const vite = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: {
    host: "127.0.0.1",
    port: 0,
    proxy: { "/api": { target: api, changeOrigin: true } },
  },
});
await vite.listen();
const url = vite.resolvedUrls!.local[0];
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? "chrome",
  headless: true,
});
const results: string[] = [];
const key = (p: Person, step: string) =>
  "sbkb-practice-progress-v1:" +
  p.sessionId +
  ":" +
  requestDigest(p.issuedCode) +
  ":" +
  step;
const command = (p: Page) => p.getByLabel("操作コード", { exact: true });
const modal = (p: Page) =>
  p.getByRole("dialog", { name: "操作練習をスキップしますか？" });
const start = (p: Page) =>
  p.getByRole("button", { name: "セッションを開始", exact: true });
const snapshot = (p: Page) =>
  p.evaluate(() =>
    Object.entries(sessionStorage)
      .filter(([k]) => k.startsWith("sbkb-practice-"))
      .sort(),
  );
async function login(page: Page, person: Person) {
  await page.locator("#home-access-code").fill(person.issuedCode);
  await page.locator("#home-access-code").press("Enter");
  await page
    .getByRole("heading", { name: "活動の案内", exact: true })
    .waitFor();
  await start(page).waitFor();
}
async function open(page: Page) {
  await page.keyboard.press("Control+Alt+k");
  await command(page).waitFor();
  assert.ok(
    await command(page).evaluate((el) => el === document.activeElement),
  );
  await command(page).fill("skip-practice");
  await command(page).press("Enter");
  await modal(page).waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    "キャンセル",
  );
}
async function approve(page: Page) {
  await modal(page)
    .getByRole("button", { name: "練習をスキップ", exact: true })
    .click();
  await page
    .getByText("操作練習をスキップしました。セッションを開始できます。", {
      exact: true,
    })
    .waitFor();
  assert.ok(await start(page).isEnabled());
  assert.equal(await command(page).count(), 0);
}
async function practice(page: Page, title: string) {
  await page.getByRole("button", { name: "練習を開く" }).click();
  await page.locator(".session-practice-recheck").waitFor({ state: "hidden" });
  if (
    (await page
      .getByRole("heading", { name: title + "の練習", exact: true })
      .count()) === 0
  )
    {
      const progress = page.locator("details.board-steps");
      await progress.waitFor();
      if (await progress.getAttribute("open") === null) await progress.locator("summary").click();
      await page.getByRole("button", { name: title + "の練習", exact: true }).click();
    }
  await page
    .getByRole("heading", { name: title + "の練習", exact: true })
    .waitFor();
}
async function signout(page: Page) {
  await page.keyboard.press("Control+Alt+k");
  await command(page).fill("switch-code");
  page.once("dialog", (d) => void d.accept());
  await command(page).press("Enter");
  await page.locator("#home-access-code").waitFor();
}
async function saveFixture(
  page: Page,
  person: Person,
  stage: "KB" | "INTEGRATION" | "COMPLETE",
) {
  const sb = createInitialSbPracticeProgress();
  sb.completedTasks = [
    "concept.add",
    "concept.move",
    "concept.rename",
    "link.add",
    "link.reconnect",
    "element.delete",
  ];
  const kb = createInitialKitPracticeProgress();
  if (stage === "KB") {
    const item = photosynthesisKitConcepts[0];
    kb.placedConcepts = [
      {
        kitConceptItemId: item.kitConceptItemId,
        concept: {
          id: "practice-fixture-kb",
          label: item.label,
          positionX: 100,
          positionY: 100,
          createdAt: "",
          updatedAt: "",
        },
      },
    ];
  } else
    Object.assign(kb, {
      completedTasks: ["kit.place", "kit.judge", "kit.correct", "kit.rejudge"],
      hasFullPlacementMismatch: true,
      correctedAfterMismatch: true,
      successfulRejudge: true,
    });
  const integration = createInitialIntegrationPracticeProgress(sb);
  if (stage === "COMPLETE") {
    integration.completed = ["kit.import", "merge", "submit"];
    integration.submitted = true;
  }
  const records: Array<[string, unknown]> = [
    ["PRIOR", sb],
    ["KB", kb],
    ["navigation", { mode: stage === "KB" ? "KB" : "INTEGRATION" }],
  ];
  if (stage !== "KB") records.push(["INTEGRATION", integration]);
  await page.evaluate(
    ({ records, keys, id }) => {
      for (let i = 0; i < records.length; i++) {
        const [step, value] = records[i];
        sessionStorage.setItem(
          keys[i],
          JSON.stringify({ version: 1, sessionId: id, step, value }),
        );
      }
    },
    {
      records,
      keys: records.map(([step]) => key(person, step)),
      id: person.sessionId,
    },
  );
  await page.reload();
  await start(page).waitFor();
}
try {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    ...(process.env.PRACTICE_SKIP_RECORD_VIDEO === "1"
      ? { recordVideo: { dir: join(output, "video"), size: { width: 1366, height: 900 } } }
      : {}),
  });
  const normal = await context.newPage();
  await normal.goto(url);
  await login(normal, fixtures.normal);
  assert.ok(await start(normal).isDisabled());
  assert.equal(await command(normal).count(), 0);
  await normal.keyboard.press("Control+Alt+k");
  await command(normal).fill("skip-practice");
  await command(normal).press("Enter");
  await normal.locator(".learner-commands [role=alert]").waitFor();
  assert.equal(await modal(normal).count(), 0);
  assert.ok(await start(normal).isDisabled());
  await normal.screenshot({ path: join(output, "normal-denied.png") });
  await normal.close();
  results.push("normal-denied");
  const page = await context.newPage();
  await page.goto(url);
  await login(page, fixtures.rehearsal);
  let fail = 0,
    starts = 0;
  const unexpectedWrites: string[] = [];
  type FlowGate = {
    requests: number;
    arrived: Promise<void>;
    arriving: () => void;
    hold: Promise<void>;
    release: () => void;
  };
  function makeGate(): FlowGate {
    let arriving!: () => void, release!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arriving = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { requests: 0, arrived, arriving, hold, release };
  }
  let flowGate: FlowGate | null = null;
  // Real server except this deliberate, narrowly scoped transport fault injection.
  await page.route("**/api/sessions/**/flow", async (route) => {
    if (fail)
      await route.fulfill({
        status: fail,
        json: { error: "synthetic_transport_fault" },
      });
    else if (flowGate) {
      const gate = flowGate;
      gate.requests++;
      const response = await route.fetch();
      gate.arriving();
      await gate.hold;
      await route.fulfill({ response });
    } else await route.continue();
  });
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (!path.startsWith("/api/") || r.method() === "GET") return;
    if (path.endsWith("/start")) starts++;
    else if (
      !path.endsWith("/delivery-status") &&
      !path.endsWith("/claim") &&
      !path.endsWith("/check")
    )
      unexpectedWrites.push(path);
  });
  assert.ok(await start(page).isDisabled());
  await open(page);
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    "練習をスキップ",
  );
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await modal(page).waitFor({ state: "hidden" });
  assert.ok(await start(page).isDisabled());
  results.push("keyboard-cancel");
  await practice(page, "Scratch-Build");
  await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
  await page.getByLabel("概念名", { exact: true }).fill("人工の保存済み概念");
  await page.keyboard.press("Control+Alt+k");
  assert.equal(await command(page).count(), 0);
  await page.getByRole("button", { name: "概念を追加", exact: true }).click();
  await page.getByText("人工の保存済み概念", { exact: true }).waitFor();
  const sbBefore = await snapshot(page);
  assert.ok(
    sbBefore.some(
      ([k, v]) =>
        k === key(fixtures.rehearsal, "PRIOR") &&
        v.includes("人工の保存済み概念"),
    ),
  );
  await open(page);
  await page.screenshot({ path: join(output, "sb-confirm.png") });
  await approve(page);
  assert.deepEqual(await snapshot(page), sbBefore);
  await practice(page, "Scratch-Build");
  await page.locator("details.board-steps:not([open]) summary").click();
  await page.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
  assert.ok(await start(page).isDisabled());
  results.push("SB-saved-and-return");
  for (const stage of ["KB", "INTEGRATION"] as const) {
    await saveFixture(page, fixtures.rehearsal, stage);
    const title = stage === "KB" ? "Kit-Build" : "統合マップ";
    await practice(page, title);
    const before = await snapshot(page);
    await open(page);
    await page.screenshot({ path: join(output, stage + "-confirm.png") });
    await approve(page);
    assert.deepEqual(await snapshot(page), before);
    await page.reload();
    await start(page).waitFor();
    assert.ok(await start(page).isDisabled());
    results.push(stage + "-saved-reload");
  }
  await open(page);
  fail = 503;
  await modal(page)
    .getByRole("button", { name: "練習をスキップ", exact: true })
    .click();
  await modal(page).getByRole("alert").waitFor();
  assert.ok(await start(page).isDisabled());
  fail = 0;
  await page.keyboard.press("Escape");
  await open(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k.startsWith("sbkb-practice-skip-probe:"))
        throw new Error("synthetic quota");
      return original.call(this, k, v);
    };
  });
  await modal(page)
    .getByRole("button", { name: "練習をスキップ", exact: true })
    .click();
  await modal(page).getByRole("alert").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await start(page).isDisabled());
  await page.reload();
  await start(page).waitFor();
  // A corrupt record is detected even on the introduction screen.
  const original = await page.evaluate(
    (k) => sessionStorage.getItem(k),
    key(fixtures.rehearsal, "PRIOR"),
  );
  await page.evaluate(
    (k) => sessionStorage.setItem(k, "{invalid"),
    key(fixtures.rehearsal, "PRIOR"),
  );
  await open(page);
  await modal(page)
    .getByRole("button", { name: "練習をスキップ", exact: true })
    .click();
  await modal(page).getByRole("alert").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await start(page).isDisabled());
  await page.evaluate(
    ({ k, v }) => {
      if (v !== null) sessionStorage.setItem(k, v);
      else sessionStorage.removeItem(k);
    },
    { k: key(fixtures.rehearsal, "PRIOR"), v: original },
  );
  results.push("network-storage-corruption");
  // A second live tab claiming the same code cannot inherit the waiver.
  await open(page);
  await approve(page);
  const duplicate = await context.newPage();
  await duplicate.goto(url);
  await duplicate
    .locator("#home-access-code")
    .fill(fixtures.rehearsal.issuedCode);
  await duplicate.locator("#home-access-code").press("Enter");
  await duplicate
    .getByRole("heading", {
      name: /この画面では利用できません|この画面は別タブで利用中/,
    })
    .waitFor();
  assert.equal(await start(duplicate).count(), 0);
  await duplicate.close();
  await signout(page);
  await login(page, fixtures.other);
  assert.ok(await start(page).isDisabled());
  await signout(page);
  await login(page, fixtures.second);
  assert.ok(await start(page).isDisabled());
  await open(page);
  await approve(page);
  await signout(page);
  await login(page, fixtures.third);
  assert.ok(await start(page).isDisabled());
  await saveFixture(page, fixtures.third, "COMPLETE");
  await practice(page, "統合マップ");
  await page.locator("details.board-steps:not([open]) summary").click();
  await page.getByRole("button", { name: "練習を終了", exact: true }).click();
  await start(page).waitFor();
  assert.ok(await start(page).isEnabled());
  await page.keyboard.press("Control+Alt+k");
  await command(page).fill("skip-practice");
  await command(page).press("Enter");
  await page.locator(".learner-commands [role=alert]").waitFor();
  await command(page).press("Escape");
  await signout(page);
  await login(page, fixtures.rehearsal);
  assert.ok(await start(page).isDisabled());
  results.push("duplicate-tab-other-participants-reauth-and-normal-completion");
  const beforeStart = await snapshot(page);
  await open(page);
  const delayed = makeGate();
  flowGate = delayed;
  const confirmSkip = modal(page).getByRole("button", {
    name: "練習をスキップ",
    exact: true,
  });
  await confirmSkip.click();
  await delayed.arrived;
  assert.ok(await confirmSkip.isDisabled());
  await confirmSkip.dispatchEvent("click");
  await page.keyboard.press("Control+Alt+k");
  assert.equal(await modal(page).count(), 1);
  assert.ok(await start(page).isDisabled());
  assert.equal(delayed.requests, 1);
  flowGate = null;
  delayed.release();
  await page
    .getByText("操作練習をスキップしました。セッションを開始できます。", {
      exact: true,
    })
    .waitFor();
  assert.equal(await command(page).count(), 0);
  results.push("real-delayed-confirmation-double-execution");
  assert.deepEqual(await snapshot(page), beforeStart);
  assert.equal(starts, 0);
  assert.deepEqual(unexpectedWrites, []);
  // Start through the actual button and API only after approval.
  await start(page).click();
  await page.getByRole("button", { name: "開始する", exact: true }).waitFor();
  assert.equal(starts, 1);
  await page.keyboard.press("Control+Alt+k");
  await command(page).fill("skip-practice");
  await command(page).press("Enter");
  await page.locator(".learner-commands [role=alert]").waitFor();
  assert.equal(await modal(page).count(), 0);
  results.push("manual-start-once-and-started-denial");
  await command(page).press("Escape");
  await signout(page);
  await login(page, fixtures.second);
  await open(page);
  const ending = makeGate();
  flowGate = ending;
  await modal(page)
    .getByRole("button", { name: "練習をスキップ", exact: true })
    .click();
  await ending.arrived;
  const ended = await fetch(
    api + "/api/research/experiment-runs/" + fixtures.second.runId + "/end",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + process.env.RESEARCHER_API_TOKEN,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ confirmed: true }),
    },
  );
  assert.equal(ended.status, 200);
  await page
    .getByRole("heading", { name: "実施は終了しました", exact: true })
    .waitFor();
  const staleResponse = page.waitForResponse((r) =>
    r.url().endsWith("/sessions/" + fixtures.second.sessionId + "/flow"),
  );
  flowGate = null;
  ending.release();
  await staleResponse;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  assert.equal(await start(page).count(), 0);
  assert.equal(
    await page
      .getByText("操作練習をスキップしました。セッションを開始できます。", {
        exact: true,
      })
      .count(),
    0,
  );
  results.push("old-permission-response-after-run-ended");
  await writeFile(
    join(output, "browser-results.json"),
    JSON.stringify(
      { result: "PASS", results, starts, unexpectedWrites },
      null,
      2,
    ),
  );
  await context.close();
} finally {
  await browser.close();
  await vite.close();
}
