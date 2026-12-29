import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";

const sid = "00000000-0000-4000-8000-000000000101";
const stageId = "00000000-0000-4000-8000-000000000201";
const followUpId = "00000000-0000-4000-8000-000000000202";
const mapId = "00000000-0000-4000-8000-000000000301";
const token = "TEST_ONLY_SYNTHETIC_CODE_1234567890";
const researcher = "TEST_ONLY_RESEARCHER_CODE_1234567890";
const title = "概念のつながりを確認し、内容を読み直してから活動を続けてください。".repeat(4);
const questions = [
  { id: "one", kind: "TEXT", prompt: title, required: true, config: {} },
  { id: "two", kind: "CHOICE", prompt: "模擬の選択", required: true, config: { options: ["部品A", "部品B"] } },
  { id: "three", kind: "RATING", prompt: "模擬の段階", required: false, config: { min: 1, max: 3, minLabel: "小さい", maxLabel: "大きい" } },
];
const captures = await mkdtemp(join(tmpdir(), "sbkb-learner-non-map-"));
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const base = vite.resolvedUrls!.local[0]!;
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium" });

async function capture(page: Page, name: string, width: number) {
  const box = await page.locator("main").evaluate((main) => ({
    width: document.documentElement.scrollWidth,
    font: getComputedStyle(main).fontFamily,
    heading: getComputedStyle(main.querySelector("h1")!).fontSize,
  }));
  assert.ok(box.width <= width, name + " horizontal overflow");
  assert.ok(box.font.includes("Noto Sans JP"), name + " font");
  // The adopted AccessScreen has its own title size, independent of session headings.
  const expectedHeading = name === "01-access" ? (width <= 600 ? "25px" : "30px") : "24px";
  assert.equal(box.heading, expectedHeading, name + " heading size");
  await page.screenshot({ path: join(captures, name + "-" + width + ".png"), fullPage: true });
}

try {
  for (const width of [1366, 1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    let mode: "before-start" | "manual" | "survey-handoff" | "survey" | "timed" | "assessment" = "before-start";
    let submittedAt: string | null = null;
    let completed = false;
    let surveyStarted = false;
    let deadlineReached = false;
    let autoSubmissionReady = false;
    let submitAttempts = 0;
    let releaseSubmission!: () => void;
    const submissionGate = new Promise<void>((resolve) => { releaseSubmission = resolve; });
    page.once("close", releaseSubmission);
    let answers: Array<{ questionId: string; answer: string | number }> = [];
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const now = new Date().toISOString();
      const protocolKey = mode === "survey" || mode === "survey-handoff" ? "STAGE1_5"
        : mode === "timed" || mode === "assessment" ? "STAGE1_6" : "SBKB_INTEGRATION_V1";
      if (path === "/api/me") {
        const code = req.headers().authorization;
        if (code === "Bearer " + researcher) return route.fulfill({ json: { role: "researcher" } });
        if (code !== "Bearer " + token) return route.fulfill({ status: 401, json: {} });
        return route.fulfill({ json: { role: "learner", sessionId: sid, protocolKey, flowAvailable: true, runState: "RUNNING" } });
      }
      if (path === "/api/experiment-client/claim") return route.fulfill({ json: { clientId: sid, ownership: "OWNED", deviceGeneration: 1 } });
      if (path === "/api/experiment-material") return route.fulfill({ json: { sbInstructions: title, kbInstructions: title, integrationInstructions: title } });
      if (path.endsWith("/flow")) {
        if (mode === "timed" && deadlineReached && autoSubmissionReady) submittedAt ??= now;
        const integrationComplete = completed || mode === "survey" || mode === "assessment";
        const integrationStage = {
          id: stageId, sessionId: sid, stageType: "INTEGRATION_MAP", orderIndex: 3,
          status: integrationComplete ? "COMPLETED" : "IN_PROGRESS",
          startedAt: deadlineReached ? "2026-01-01T00:00:00.000Z" : now,
          completedAt: integrationComplete ? now : null, mapId,
        };
        const followUp = protocolKey === "SBKB_INTEGRATION_V1" ? null : {
          id: followUpId, sessionId: sid, stageType: protocolKey === "STAGE1_5" ? "SURVEY" : "POST_ASSESSMENT",
          orderIndex: 4, status: surveyStarted ? "IN_PROGRESS" : "PENDING",
          startedAt: surveyStarted ? now : null, completedAt: null, mapId: null,
        };
        return route.fulfill({ json: {
          session: {
            id: sid, protocolKey, status: mode === "before-start" ? "NOT_STARTED" : completed ? "COMPLETED" : "IN_PROGRESS",
            groupActivitySeconds: 900, integrationDeadlineMode: protocolKey === "SBKB_INTEGRATION_V1" ? "manual_only" : "timed",
            studyGroup: protocolKey === "STAGE1_6" ? "EXPERIMENTAL" : null,
          },
          stages: followUp ? [integrationStage, followUp] : [integrationStage],
          currentStage: completed || mode === "before-start" ? null : integrationComplete ? followUp : integrationStage,
          nextStage: integrationComplete ? null : followUp,
          currentMapSubmitted: !integrationComplete && submittedAt !== null,
          currentIntegrationMapExists: !integrationComplete, currentMapAutoSubmittedAt: mode === "timed" ? submittedAt : null,
          serverNow: now,
        } });
      }
      if (path === `/api/session-stages/${stageId}/integration-map`) return route.fulfill({ json: { id: mapId, kitDefinitionId: sid } });
      if (path === `/api/maps/${mapId}/access`) return route.fulfill({ status: 204 });
      if (path === `/api/maps/${mapId}`) return route.fulfill({ json: {
        id: mapId, type: "INTEGRATION", title: "人工データの統合マップ", status: submittedAt ? "SUBMITTED" : "DRAFT", submittedAt,
        sessionId: sid, sessionStageId: stageId, sessionStageStatus: "IN_PROGRESS", sessionProtocolKey: protocolKey,
        kitDefinitionId: sid, concepts: [], links: [], kitConcepts: [], kitLinks: [], availableKitDefinitions: [],
      } });
      if (path === `/api/maps/${mapId}/submit`) {
        assert.equal(req.method(), "POST");
        submitAttempts++;
        if (submitAttempts === 1) return route.fulfill({ status: 422, json: { message: "人工データの提出エラー" } });
        await submissionGate;
        submittedAt = new Date().toISOString();
        return route.fulfill({ json: { id: mapId, type: "INTEGRATION", status: "SUBMITTED", submittedAt } });
      }
      if (path === `/api/session-stages/${stageId}/complete`) {
        assert.equal(req.method(), "POST");
        assert.ok(submittedAt, "integration can only be completed after a submission");
        if (mode === "survey-handoff") mode = "survey";
        else if (mode === "timed") mode = "assessment";
        else completed = true;
        return route.fulfill({ json: { logSaved: true } });
      }
      if (path === `/api/session-stages/${followUpId}/start`) {
        assert.equal(req.method(), "POST");
        surveyStarted = true;
        return route.fulfill({ json: { logSaved: true } });
      }
      if (path.endsWith("/survey")) return route.fulfill({ json: { questions, answers } });
      if (path.endsWith("/survey/save")) {
        answers = req.postDataJSON().answers.map(({ questionId, value }: { questionId: string; value: string | number }) => ({ questionId, answer: value }));
        return route.fulfill({ json: { saved: true, logSaved: true } });
      }
      if (path.endsWith("/completed-maps")) return route.fulfill({ json: { maps: [
        { mapType: "PRIOR", status: "submitted" }, { mapType: "KB", status: "skipped" }, { mapType: "INTEGRATION", status: "submitted" },
      ] } });
      if (path.endsWith("/completed-maps/PRIOR")) return route.fulfill({ json: {
        mapType: "PRIOR", mapId: sid, concepts: [{ id: "node", mapId: sid, label: "人工データの概念", positionX: 120, positionY: 120, mergedIntoConceptId: null }], links: [],
      } });
      if (path.endsWith("/completed-maps/INTEGRATION")) return route.fulfill({ json: {
        mapType: "INTEGRATION", mapId, concepts: [], links: [],
      } });
      return route.fulfill({ json: { database: true, logSaved: true } });
    });
    await page.goto(base);
    const code = page.getByLabel("アクセスコード", { exact: true });
    await page.keyboard.press("Tab");
    assert.equal(await code.evaluate((node) => node === document.activeElement && node.matches(":focus-visible")), true);
    await code.fill("TEST_ONLY_INVALID_CODE_1234567890");
    await code.press("Enter");
    await page.getByRole("alert").filter({ hasText: "コードを確認できませんでした" }).waitFor();
    assert.equal(await code.getAttribute("aria-invalid"), "true");
    await capture(page, "01-access", width);
    await code.fill(researcher);
    await code.press("Enter");
    await page.getByRole("heading", { name: "研究者トップ" }).waitFor();
    await page.evaluate((value) => sessionStorage.setItem("stage1-access-token", value), token);

    const sessionUrl = new URL("sessions/" + sid, base).href;
    await page.goto(sessionUrl);
    await page.getByRole("heading", { name: "活動の案内" }).waitFor();
    assert.ok(await page.getByRole("button", { name: "練習を開く" }).isVisible());
    assert.ok(await page.getByRole("button", { name: "セッションを開始" }).isDisabled());

    const ended = page.getByRole("heading", { name: "活動終了", exact: true });
    const finish = page.getByRole("button", { name: "活動を終了する", exact: true });
    const progress = page.getByRole("heading", { name: "進行状況", exact: true });
    const completedScreen = page.getByRole("region", { name: "P08 完了・待機" });
    mode = "manual";
    await page.reload();
    const resume = page.getByRole("button", { name: "続ける", exact: true });
    await resume.waitFor();
    assert.ok(await page.getByText("現在の活動", { exact: true }).isVisible());
    assert.equal(await progress.count(), 0);
    assert.equal(await ended.count(), 0);
    assert.equal(await finish.count(), 0);
    assert.equal(await page.getByRole("button", { name: "次へ", exact: true }).count(), 0);
    await capture(page, "02-resume", width);

    page.on("dialog", async (dialog) => { await dialog.accept(); });
    await resume.click();
    await page.waitForURL(`**/maps/${mapId}`);
    const submit = page.getByRole("button", { name: "最終提出", exact: true });
    await submit.click();
    await page.getByRole("alert").filter({ hasText: /^未提出です。内容を確認して再度提出してください。$/ }).waitFor();
    assert.equal(submitAttempts, 1);
    assert.equal(submittedAt, null);
    assert.equal(await ended.count(), 0);
    assert.equal(await completedScreen.count(), 0);
    await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
    await resume.waitFor();
    assert.equal(await ended.count(), 0);
    assert.equal(await finish.count(), 0);
    await resume.click();
    const request = page.waitForRequest((req) => req.method() === "POST" && req.url().endsWith(`/maps/${mapId}/submit`));
    await submit.click();
    await request;
    const submitting = page.getByRole("button", { name: "提出中…", exact: true });
    await submitting.waitFor();
    assert.ok(await submitting.isDisabled());
    assert.equal(await ended.count(), 0);
    assert.equal(await completedScreen.count(), 0);
    releaseSubmission();
    await page.waitForURL(sessionUrl);
    await ended.waitFor();
    assert.equal(await resume.count(), 0);
    await capture(page, "02-submitted", width);
    await page.reload();
    await ended.waitFor();
    await finish.click();
    await completedScreen.waitFor();
    await page.reload();
    await completedScreen.waitFor();
    const open = page.getByRole("button", { name: "Scratch-Buildを開く" });
    await open.waitFor();
    assert.ok(await page.getByText("スキップしたため提出済みマップはありません").isVisible());
    await capture(page, "04-complete", width);
    await open.focus();
    await open.press("Enter");
    const snapshot = page.getByRole("region", { name: "Scratch-Build（読み取り専用）" });
    await snapshot.waitFor();
    assert.equal(await snapshot.getByText("人工データの概念", { exact: true }).count(), 1);
    await page.reload();
    await snapshot.waitFor();
    await page.getByRole("button", { name: "統合マップを開く", exact: true }).click();
    await page.getByRole("region", { name: "統合マップ（読み取り専用）" }).waitFor();

    mode = "survey-handoff";
    completed = false;
    await page.goto(sessionUrl);
    await ended.waitFor();
    const surveyHandoff = page.getByRole("button", { name: "アンケートに進む", exact: true });
    assert.ok(await surveyHandoff.isDisabled(), "existing timed activity still gates progression");
    deadlineReached = true;
    await page.reload();
    await surveyHandoff.click();
    await page.getByRole("heading", { name: "アンケート", exact: true }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "セッション完了" }).count(), 0);
    assert.equal(await ended.count(), 0);
    await page.getByRole("button", { name: "開始する", exact: true }).click();
    const answer = page.getByLabel("1. " + title + "（必須）");
    await answer.waitFor();
    await page.getByRole("button", { name: "回答を提出" }).click();
    assert.equal(await answer.evaluate((node) => node === document.activeElement), true);
    await page.getByRole("alert").filter({ hasText: "設問 1" }).waitFor();
    await capture(page, "03-survey", width);
    await answer.fill("人工データの回答");
    await page.getByLabel("2. 模擬の選択（必須）").selectOption("部品B");
    await page.getByRole("button", { name: "回答を保存" }).click();
    await page.getByText("回答を保存しました。").waitFor();
    await page.reload();
    await answer.waitFor();
    assert.equal(await answer.inputValue(), "人工データの回答");

    mode = "timed";
    deadlineReached = false;
    submittedAt = null;
    surveyStarted = false;
    await page.goto(sessionUrl);
    await resume.waitFor();
    deadlineReached = true;
    await page.reload();
    await page.getByText(/統合マップの自動提出を確認しています/).waitFor();
    assert.equal(await ended.count(), 0);
    const assessmentHandoff = page.getByRole("button", { name: "評価問題に進む", exact: true });
    assert.equal(await assessmentHandoff.count(), 0);
    autoSubmissionReady = true;
    await ended.waitFor();
    await page.reload();
    await assessmentHandoff.click();
    await page.getByRole("heading", { name: "評価問題", exact: true }).waitFor();
    assert.ok(await page.getByRole("button", { name: "開始する", exact: true }).isVisible());
    await context.close();
  }
  console.log("Learner non-map layout, navigation and persistence fixtures: PASS; screenshots: " + captures);
} finally {
  await browser.close();
  await vite.close();
}
