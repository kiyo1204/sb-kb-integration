import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";

const sid = "00000000-0000-4000-8000-000000000101";
const stageId = "00000000-0000-4000-8000-000000000201";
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
  assert.equal(box.heading, "24px");
  await page.screenshot({ path: join(captures, name + "-" + width + ".png"), fullPage: true });
}

try {
  for (const width of [1366, 1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    let mode = "progress";
    let answers: Array<{ questionId: string; answer: string | number }> = [];
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const now = new Date().toISOString();
      const protocolKey = mode === "survey" ? "STAGE1_5" : "SBKB_INTEGRATION_V1";
      if (path === "/api/me") {
        const code = req.headers().authorization;
        if (code === "Bearer " + researcher) return route.fulfill({ json: { role: "researcher" } });
        if (code !== "Bearer " + token) return route.fulfill({ status: 401, json: {} });
        return route.fulfill({ json: { role: "learner", sessionId: sid, protocolKey, flowAvailable: true, runState: "RUNNING" } });
      }
      if (path === "/api/experiment-client/claim") return route.fulfill({ json: { clientId: sid, ownership: "OWNED", deviceGeneration: 1 } });
      if (path === "/api/experiment-material") return route.fulfill({ json: { sbInstructions: title, kbInstructions: title, integrationInstructions: title } });
      if (path.endsWith("/flow")) {
        const complete = mode === "complete";
        const stage = {
          id: stageId, sessionId: sid, stageType: mode === "survey" ? "SURVEY" : "INTEGRATION_MAP",
          orderIndex: 3, status: complete ? "COMPLETED" : "IN_PROGRESS",
          startedAt: now, completedAt: complete ? now : null, mapId: null,
        };
        return route.fulfill({ json: {
          session: { id: sid, protocolKey, status: complete ? "COMPLETED" : "IN_PROGRESS", groupActivitySeconds: 900, integrationDeadlineMode: "manual_only" },
          stages: [stage], currentStage: complete ? null : stage, nextStage: null, currentIntegrationMapExists: true, serverNow: now,
        } });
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
    await page.getByRole("heading", { name: "進行状況" }).waitFor();
    assert.ok(await page.getByRole("button", { name: "続ける" }).isVisible());
    assert.equal(await page.getByRole("button", { name: "次へ" }).isDisabled(), true);
    await capture(page, "02-progress", width);

    mode = "survey";
    await page.goto(sessionUrl);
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

    mode = "complete";
    await page.goto(sessionUrl);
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
    await context.close();
  }
  console.log("Learner non-map layout, navigation and persistence fixtures: PASS; screenshots: " + captures);
} finally {
  await browser.close();
  await vite.close();
}
