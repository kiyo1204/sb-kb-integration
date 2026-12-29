import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { requestDigest } from "../src/client-identity";
import { createInitialSbPracticeProgress, createInitialKitPracticeProgress,
  createInitialIntegrationPracticeProgress, photosynthesisKitConcepts,
  isValidSbPracticeProgress, isValidIntegrationPracticeProgress } from "../src/practice-progress";

const output = process.env.PRACTICE_SKIP_GUARD_OUTPUT;
assert.ok(output && isAbsolute(output));
await mkdir(output, { recursive: true });
const sid = "00000000-0000-4000-8000-000000000101";
const token = "TEST_ONLY_29C_SYNTHETIC_GUARD_TOKEN_1234567890";
const key = (step: string) => "sbkb-practice-progress-v1:" + sid + ":" + requestDigest(token) + ":" + step;
const root = await createServer({ cacheDir: join(output, "vite-cache"), server: { host: "127.0.0.1", port: 0 } });
await root.listen();
const base = root.resolvedUrls!.local[0];
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium" });
const context = await browser.newContext({
  viewport: { width: 1366, height: 900 },
  ...(process.env.PRACTICE_SKIP_RECORD_VIDEO === "1"
    ? { recordVideo: { dir: join(output, "video"), size: { width: 1366, height: 900 } } }
    : {}),
});
const page = await context.newPage();
const results: string[] = [];
const writes: string[] = [];
let judged = 0;
let judgmentSeen!: () => void;
let releaseJudgment!: () => void;
const arrived = new Promise<void>(resolve => { judgmentSeen = resolve; });
const hold = new Promise<void>(resolve => { releaseJudgment = resolve; });
let nativeDialogs = 0;
page.on("dialog", dialog => { nativeDialogs++; void dialog.dismiss(); });
await page.route("**/api/**", async route => {
  const path = new URL(route.request().url()).pathname;
  if (path === "/api/tutorial/kit-practice/check") {
    judged++;
    judgmentSeen();
    await hold;
    return route.fulfill({ status: 503, json: { error: "synthetic_unavailable" } });
  }
  if (path === "/api/me") return route.fulfill({ json: { role: "learner", sessionId: sid, protocolKey: "SBKB_INTEGRATION_V1", flowAvailable: true, runState: "RUNNING" } });
  if (path === "/api/experiment-status") return route.fulfill({ json: { state: "RUNNING" } });
  if (path.endsWith("/claim")) return route.fulfill({ json: { clientId: sid, ownership: "OWNED", deviceGeneration: 1 } });
  if (path === "/api/experiment-material") return route.fulfill({ json: { sbInstructions: "人工教材", kbInstructions: "人工教材", integrationInstructions: "人工教材" } });
  if (path.endsWith("/flow")) return route.fulfill({ json: {
    session: { id: sid, status: "NOT_STARTED", protocolKey: "SBKB_INTEGRATION_V1", groupActivitySeconds: 900, integrationDeadlineMode: "manual_only" },
    practiceSkipAllowed: true, stages: [], currentStage: null, nextStage: null, currentMapSubmitted: false, currentIntegrationMapExists: false, serverNow: new Date().toISOString(),
  } });
  if (path.endsWith("/delivery-status")) return route.fulfill({ json: {} });
  if (route.request().method() !== "GET") writes.push(route.request().method());
  return route.fulfill({ status: 404, json: {} });
});

const input = page.getByLabel("操作コード", { exact: true });
const confirm = page.getByRole("button", { name: "確認へ進む", exact: true });
const alert = page.locator(".learner-commands [role=alert]");
const modal = page.getByRole("dialog", { name: "操作練習をスキップしますか？" });
const panel = page.locator(".tutorial-practice-panel:not([hidden])");
const snapshot = () => page.evaluate(() => Object.entries(sessionStorage).filter(([k]) => k.startsWith("sbkb-practice-")).sort());
async function blocked(name: string, expected: string) {
  const before = await snapshot();
  for (const command of ["skip-practice", "switch-code", "skip-kb"]) {
    await page.keyboard.press("Control+Alt+k");
    await input.waitFor();
    await input.fill(command);
    if (command === "skip-kb") {
      assert.ok(await confirm.isDisabled(), "No main KB capability in practice");
      await input.press("Enter");
    } else {
      await input.press("Enter");
      await alert.waitFor();
      if (command === "skip-practice") assert.equal(await alert.innerText(), expected);
      else assert.match(await alert.innerText(), /練習を終了してから操作してください。|マージを完了するか、選択と入力を解除してから操作してください。/);
    }
    assert.equal(await modal.count(), 0);
    assert.equal(nativeDialogs, 0);
    await input.press("Escape");
    assert.equal(await input.count(), 0);
    assert.deepEqual(await snapshot(), before, name + " must preserve progress");
  }
  results.push(name);
  await page.screenshot({ path: join(output!, name + ".png") });
}
async function setPractice(records: Array<[string, unknown]>, step: "Scratch-Build" | "Kit-Build" | "統合マップ") {
  await page.evaluate(({ records, keys, sid }) => {
    for (const [k] of Object.entries(sessionStorage)) if (k.startsWith("sbkb-practice-")) sessionStorage.removeItem(k);
    for (let i = 0; i < records.length; i++) {
      const [step, value] = records[i];
      sessionStorage.setItem(keys[i], JSON.stringify({ version: 1, sessionId: sid, step, value }));
    }
  }, { records, keys: records.map(([step]) => key(step)), sid });
  await page.reload();
  await page.getByRole("button", { name: "練習を開く" }).click();
  if (step !== "Scratch-Build") {
    await page.locator("details.board-steps:not([open]) > summary").click();
    await page.getByRole("button", { name: step + "の練習", exact: true }).click();
  }
  await panel.getByRole("heading", { name: step + "の練習", exact: true }).waitFor();
}
const editBlocked = "保存中・編集中の練習内容を確認してください。";
const kbBlocked = "判定中・編集中の練習内容を確認してください。";
const sb = createInitialSbPracticeProgress();
sb.concepts.push({ id: "practice-synthetic-sb-second", label: "人工概念B", positionX: 450, positionY: 120, createdAt: "", updatedAt: "" });
assert.ok(isValidSbPracticeProgress(sb));
try {
  await page.goto(base);
  await page.evaluate(t => sessionStorage.setItem("stage1-access-token", t), token);
  await page.goto(new URL("sessions/" + sid, base).href);
  await page.getByRole("button", { name: "練習を開く" }).waitFor();
  await setPractice([["PRIOR", sb]], "Scratch-Build");
  const firstNode = panel.locator(".concept-node").filter({ hasText: "光合成" });
  const secondNode = panel.locator(".concept-node").filter({ hasText: "人工概念B" });
  await secondNode.click();
  const conceptName = panel.getByLabel("概念名");
  await conceptName.fill("未確定の名称");
  await page.keyboard.press("Control+Alt+k");
  assert.equal(await input.count(), 0, "text input suppresses shortcut");
  await panel.getByRole("button", { name: "編集を閉じる" }).focus();
  await blocked("node-name-edit", editBlocked);
  assert.equal(await conceptName.inputValue(), "未確定の名称");
  // Finish the guarded edit without raising a separate discard confirmation.
  await conceptName.fill("人工概念B");
  await panel.getByRole("button", { name: "編集を閉じる" }).click();
  await conceptName.waitFor({ state: "detached" });
  const position = await secondNode.boundingBox();
  assert.ok(position);
  await page.mouse.move(position.x + 30, position.y + 30);
  await page.mouse.down();
  await page.mouse.move(position.x + 70, position.y + 55, { steps: 5 });
  try { await blocked("node-drag", editBlocked); } finally { await page.mouse.up(); }
  await panel.getByText("保存済み", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "＋ リンク", exact: true }).click();
  await panel.getByLabel("リンク名").fill("人工関係語");
  await panel.getByRole("button", { name: "接続を開始" }).click();
  const temporary = panel.locator(".link-connector.is-temporary");
  await temporary.waitFor();
  await blocked("unconfirmed-link", editBlocked);
  await temporary.locator(".is-source").dragTo(firstNode, { targetPosition: { x: 16, y: 16 } });
  await temporary.locator(".is-source.is-connected").waitFor();
  await blocked("partial-link", editBlocked);
  await temporary.locator(".is-target").dragTo(secondNode, { targetPosition: { x: 16, y: 16 } });
  await temporary.waitFor({ state: "detached" });
  const saved = panel.locator(".link-connector:not(.is-temporary)").first();
  const savedLabel = saved.getByRole("button", { name: /^リンク 人工関係語の中央/ });
  await savedLabel.click();
  const drawer = panel.getByRole("complementary", { name: "マップ編集", exact: true });
  const relationName = drawer.getByLabel("リンク名");
  await relationName.fill("未確定の関係語");
  await drawer.getByRole("button", { name: "編集欄を閉じる", exact: true }).focus();
  await blocked("relation-edit", editBlocked);
  assert.equal(await relationName.inputValue(), "未確定の関係語");
  // Confirm the learner can still explicitly save the preserved draft.
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await drawer.waitFor({ state: "detached" });
  await saved.getByRole("button", { name: /^リンク 未確定の関係語の中央/ }).click();
  await drawer.getByRole("button", { name: "接続を解除", exact: true }).click();
  const reconnect = panel.locator(".link-connector.is-reconnecting");
  await reconnect.waitFor();
  await blocked("link-disconnected", editBlocked);
  await reconnect.locator(".is-source").dragTo(firstNode, { targetPosition: { x: 16, y: 16 } });
  await reconnect.locator(".is-source.is-connected").waitFor();
  await blocked("half-reconnection", editBlocked);
  await reconnect.locator(".is-target").dragTo(secondNode, { targetPosition: { x: 16, y: 16 } });
  await reconnect.waitFor({ state: "detached" });
  const sbDone = { ...sb, completedTasks: ["concept.add", "concept.move", "concept.rename", "link.add", "link.reconnect", "element.delete"] };
  await setPractice([["PRIOR", sbDone]], "Kit-Build");
  await panel.getByRole("button", { name: "一時提出", exact: true }).click();
  await arrived;
  await panel.getByText("確認中…", { exact: true }).waitFor();
  await blocked("kb-judgment", kbBlocked);
  releaseJudgment();
  await panel.getByText("確認中…", { exact: true }).waitFor({ state: "hidden" });
  const kbDone = { ...createInitialKitPracticeProgress(),
    completedTasks: ["kit.place", "kit.judge", "kit.correct", "kit.rejudge"],
    hasFullPlacementMismatch: true, correctedAfterMismatch: true, successfulRejudge: true };
  const integration = createInitialIntegrationPracticeProgress(sb);
  integration.concepts.push({
    id: "practice-synthetic-kit-concept", label: photosynthesisKitConcepts[1].label,
    kitConceptItemId: photosynthesisKitConcepts[1].kitConceptItemId, practiceOrigin: "KIT",
    createdAt: "", updatedAt: "", positionX: 650, positionY: 160,
  });
  integration.completed.push("kit.import");
  assert.ok(isValidIntegrationPracticeProgress(integration));
  await setPractice([["PRIOR", sbDone], ["KB", kbDone], ["INTEGRATION", integration]], "統合マップ");
  await panel.locator("[data-opens=merge]").click();
  const merge = panel.getByRole("region", { name: "概念をマージ" });
  await merge.getByLabel(/^概念A/).selectOption(integration.concepts[0].id);
  await merge.getByLabel(/^概念B/).selectOption("practice-synthetic-kit-concept");
  const mergedName = merge.getByLabel("統合後の名前");
  await mergedName.fill("未確定のマージ名称");
  await merge.getByRole("button", { name: "マージ", exact: true }).focus();
  await blocked("merge-draft", "マージを完了するか、選択と入力を解除してから操作してください。");
  assert.equal(await mergedName.inputValue(), "未確定のマージ名称");
  // Other native HTML dialogs must block the shortcut itself.
  await page.evaluate(() => {
    const d = document.createElement("dialog");
    d.id = "synthetic-other-dialog";
    document.body.append(d);
    d.showModal();
  });
  await page.keyboard.press("Control+Alt+k");
  assert.equal(await input.count(), 0);
  await page.evaluate(() => document.getElementById("synthetic-other-dialog")?.remove());
  results.push("other-dialog");
  assert.equal(judged, 1);
  assert.deepEqual(writes, []);
  await writeFile(join(output, "results.json"), JSON.stringify({ result: "PASS", cases: results, judged, unexpectedWrites: writes.length }, null, 2));
  console.log("Practice interaction command guards: " + results.length + " cases PASS");
} finally {
  releaseJudgment();
  await context.close();
  await browser.close();
  await root.close();
}
