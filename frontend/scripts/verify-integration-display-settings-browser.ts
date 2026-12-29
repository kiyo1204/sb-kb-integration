// TEST ONLY. The parent harness owns the dedicated API, database and output.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { preview } from "vite";
import { verifyMockTestUrl } from "../../backend/src/scripts/mock-db.js";

await verifyMockTestUrl(process.env.DATABASE_URL!);
const base = process.env.API_BASE_URL!;
assert.equal(new URL(base).hostname, "127.0.0.1");
const output = process.env.INTEGRATION_DISPLAY_BROWSER_OUTPUT;
assert.ok(output);
await mkdir(output);
const site = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: base } } },
});
try {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge", headless: true });
  try {
    const origin = site.resolvedUrls!.local[0]!;
    const page = await browser.newPage({ viewport: { width: 320, height: 820 } });
    await page.goto(origin);
    const accessCode = page.locator("#home-access-code");
    await accessCode.fill(process.env.RESEARCHER_API_TOKEN!);
    await accessCode.press("Enter");
    await expect(page.getByRole("heading", { name: "研究者トップ" })).toBeVisible();
    const name = "TEST ONLY browser display";
    const savedKeys: string[] = [];
    await page.route("**/api/research/experiment-runs", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const data = route.request().postDataJSON();
      assert.equal(data.runKind, "rehearsal");
      assert.equal(data.integrationKitDisplayMode, "kit_only");
      assert.equal(data.integrationNodeColorMode, "by_origin");
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      savedKeys.push(route.request().headers()["idempotency-key"]!);
      if (savedKeys.length === 1) return route.abort("failed");
      await route.fulfill({ response });
    });
    const path = "research/experiment-runs";
    await page.goto(origin + path + "/new");
    const kitDefault = page.getByRole("radio", { name: "KBマップとキットを切り替え" });
    const colorDefault = page.getByRole("radio", { name: "すべて同じ色で表示する" });
    await expect(kitDefault).toBeChecked();
    await expect(colorDefault).toBeChecked();
    await page.locator("#run-name").fill(name);
    await page.locator("#run-material").selectOption(process.env.INTEGRATION_DISPLAY_BROWSER_MATERIAL!);
    await page.locator("#run-planned").fill("2");
    await page.locator("#run-kind").selectOption("rehearsal");
    await kitDefault.focus();
    await page.keyboard.press("ArrowRight");
    await colorDefault.focus();
    await page.keyboard.press("ArrowRight");
    const kit = page.getByRole("radio", { name: "キットのみ", exact: true });
    const color = page.getByRole("radio", { name: "KB由来のノードを色分けする" });
    await expect(kit).toBeChecked();
    await expect(color).toBeChecked();
    for (const width of [320, 390, 1366]) {
      await page.setViewportSize({ width, height: 820 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await page.screenshot({ path: join(output, "create-" + width + ".png"), fullPage: true });
    }
    const submit = page.getByRole("button", { name: "準備中の実施を作成" });
    await submit.click();
    await expect(page.getByRole("alert")).toContainText("保存状態を確認できません");
    await expect(kit).toBeChecked();
    await expect(color).toBeChecked();
    await expect(page.locator("#run-name")).toHaveValue(name);
    await submit.click();
    await expect.poll(() => savedKeys.length).toBe(2);
    assert.equal(savedKeys[0], savedKeys[1]);
    const response = await fetch(base + "/api/" + path, {
      headers: { Authorization: "Bearer " + process.env.RESEARCHER_API_TOKEN },
    });
    assert.ok(response.ok);
    const { runs } = await response.json();
    const created = runs.filter((run: { name: string }) => run.name === name);
    assert.equal(created.length, 1);
    const createdId = created[0].id;
    await page.waitForURL((url) => url.pathname === "/" + path &&
      url.searchParams.get("kind") === "rehearsal" &&
      url.searchParams.get("created") === createdId);
    await expect(page.locator('[data-run-id="' + createdId + '"]')).toBeVisible();
    await page.goto(origin + path + "/" + createdId);
    const section = page.getByRole("region", { name: "統合マップの設定" });
    await expect(section.getByText("キットのみ", { exact: true })).toBeVisible();
    await expect(section.getByText("KB由来のノードを色分けする", { exact: true })).toBeVisible();
    const start = page.getByRole("button", { name: "実施開始", exact: true });
    await expect(start).toBeDisabled();
    const addParticipant = async (name: string) => {
      await page.locator("#participant-label").fill(name);
      const registered = page.waitForResponse((reply) =>
        reply.request().method() === "POST" && new URL(reply.url()).pathname.endsWith("/participants"),
      );
      await page.getByRole("button", { name: "＋ 参加者セッション・利用コードを追加" }).click();
      assert.equal((await registered).status(), 201);
      await page.getByRole("button", { name: "コード表示を閉じる" }).click();
      await expect(page.getByRole("row").filter({ hasText: name })).toHaveCount(1);
    };
    await addParticipant("TEST ONLY first");
    await expect(start).toBeEnabled();
    const started = page.waitForResponse((reply) =>
      reply.request().method() === "POST" && new URL(reply.url()).pathname.endsWith("/start"),
    );
    await start.click();
    assert.equal((await started).status(), 200);
    await expect(start).toBeDisabled();
    await addParticipant("TEST ONLY late");
    await page.screenshot({ path: join(output, "detail-1366.png"), fullPage: true });
    await page.reload();
    await expect(section.getByText("キットのみ", { exact: true })).toBeVisible();
    console.log("Chromium create: researcher sign-in, keyboard, narrow widths, lost response/replay, detail and reload PASS");

    await page.unroute("**/api/research/experiment-runs");
    const result: { kind: string; kitMode: string; colorMode: string }[] = [];
    const displayChoices = [
      ["kb_and_kit", "KBマップとキットを切り替え"],
      ["kit_only", "キットのみ"],
    ] as const;
    const colorChoices = [
      ["by_origin", "KB由来のノードを色分けする"],
      ["uniform", "すべて同じ色で表示する"],
    ] as const;
    for (const kind of ["normal", "rehearsal"]) {
      for (const [kitMode, kitLabel] of displayChoices) {
        for (const [colorMode, colorLabel] of colorChoices) {
          await page.goto(origin + path + "/new");
          await page.locator("#run-name").fill(`TEST ONLY ${kind} ${kitMode} ${colorMode}`);
          await page.locator("#run-material").selectOption(process.env.INTEGRATION_DISPLAY_BROWSER_MATERIAL!);
          await page.locator("#run-planned").fill("2");
          await page.locator("#run-kind").selectOption(kind);
          await page.getByRole("radio", { name: kitLabel, exact: true }).check();
          await page.getByRole("radio", { name: colorLabel, exact: true }).check();
          const saved = page.waitForResponse((reply) => reply.request().method() === "POST" &&
            new URL(reply.url()).pathname === "/api/" + path);
          await page.getByRole("button", { name: "準備中の実施を作成" }).click();
          const response = await saved;
          assert.equal(response.status(), 201);
          await page.waitForURL((url) => url.pathname === "/" + path && url.searchParams.has("created"));
          const runId = new URL(page.url()).searchParams.get("created")!;
          const details = await page.request.get(origin + "api/" + path + "/" + runId, {
            headers: { Authorization: "Bearer " + process.env.RESEARCHER_API_TOKEN },
          });
          assert.equal(details.status(), 200);
          const run = await details.json();
          assert.deepEqual([run.id, run.runKind, run.integrationKitDisplayMode, run.integrationNodeColorMode], [runId, kind, kitMode, colorMode]);
          await page.goto(origin + path + "/" + runId);
          await expect(section.getByText(kitLabel, { exact: true })).toBeVisible();
          await expect(section.getByText(colorLabel, { exact: true })).toBeVisible();
          await expect(section.getByRole("radio")).toHaveCount(0);
          await expect(start).toBeDisabled();
          await addParticipant("TEST ONLY matrix first");
          await expect(start).toBeEnabled();
          const started = page.waitForResponse((reply) => reply.request().method() === "POST" &&
            new URL(reply.url()).pathname === "/api/" + path + "/" + run.id + "/start");
          await start.click();
          assert.equal((await started).status(), 200);
          await expect(start).toBeDisabled();
          await addParticipant("TEST ONLY matrix late");
          result.push({ kind, kitMode, colorMode });
        }
      }
    }
    assert.equal(result.length, 8);
    await writeFile(join(output, "researcher-matrix.json"), JSON.stringify(result, null, 2), { flag: "wx" });
    console.log("Researcher creation, fixed settings, registration, start and later registration: 8 UI runs PASS");
  } finally {
    await browser.close();
  }
} finally {
  await new Promise<void>((done, fail) => site.httpServer.close((error) => error ? fail(error) : done()));
}
