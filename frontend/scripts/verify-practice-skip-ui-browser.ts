import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { requestDigest } from "../src/client-identity";
import {
  createInitialSbPracticeProgress,
  createInitialKitPracticeProgress,
} from "../src/practice-progress";
const output = process.env.PRACTICE_SKIP_UI_OUTPUT!;
const sid = "00000000-0000-4000-8000-000000000101";
const sid2 = "00000000-0000-4000-8000-000000000102";
const token = "TEST_ONLY_29B_SYNTHETIC_TOKEN_1234567890";
const token2 = "TEST_ONLY_29B_SYNTHETIC_TOKEN_9876543210";
const shortcut = "Control+Alt+k";
const results: object[] = [];
const root = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0, proxy: {} },
});
await root.listen();
const base = root.resolvedUrls!.local[0];
const key = (step: string, id = sid, t = token) =>
  "sbkb-practice-progress-v1:" + id + ":" + requestDigest(t) + ":" + step;
const screens = join(output, "screens");
await mkdir(screens, { recursive: true });
function fixture(stage: string) {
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
  Object.assign(kb, {
    completedTasks: ["kit.place", "kit.judge", "kit.correct", "kit.rejudge"],
    hasFullPlacementMismatch: true,
    correctedAfterMismatch: true,
    successfulRejudge: true,
  });
  // Artificial prerequisite state only to reach later UI screens. Skip never writes it.
  return stage === "SB"
    ? []
    : stage === "KB"
      ? [["PRIOR", sb]]
      : [
          ["PRIOR", sb],
          ["KB", kb],
        ];
}
async function test(channel: string, width: number) {
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: ["--disable-crash-reporter"],
  });
  try {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      hasTouch: width <= 768 || width === 1366,
      ...(width === 1366 && channel === "msedge"
        ? {
            recordVideo: {
              dir: join(output, "video"),
              size: { width: 1366, height: 900 },
            },
          }
        : {}),
    });
    const page = await context.newPage();
    let allowed: unknown = true,
      status = "NOT_STARTED",
      fail = 0,
      post = 0,
      ownId = sid;
    const issues: string[] = [];
    page.on("pageerror", (e) => issues.push(e.message));
    await context.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/experiment-status")
        return route.fulfill({ json: { state: "RUNNING" } });
      if (path === "/api/me")
        return route.fulfill({
          json: {
            role: "learner",
            sessionId: ownId,
            protocolKey: "SBKB_INTEGRATION_V1",
            flowAvailable: true,
            runState: "RUNNING",
          },
        });
      if (path === "/api/experiment-client/claim")
        return route.fulfill({
          json: { clientId: ownId, ownership: "OWNED", deviceGeneration: 1 },
        });
      if (path === "/api/experiment-material")
        return route.fulfill({
          json: {
            sbInstructions: "人工教材",
            kbInstructions: "人工教材",
            integrationInstructions: "人工教材",
          },
        });
      if (path.endsWith("/flow")) {
        if (fail) return route.fulfill({ status: fail, json: {} });
        return route.fulfill({
          json: {
            session: {
              id: ownId,
              status,
              protocolKey: "SBKB_INTEGRATION_V1",
              groupActivitySeconds: 900,
              integrationDeadlineMode: "manual_only",
              studyGroup: null,
            },
            practiceSkipAllowed: allowed,
            stages: [],
            currentStage: null,
            nextStage: null,
            currentMapSubmitted: false,
            currentIntegrationMapExists: false,
            currentMapAutoSubmittedAt: null,
            serverNow: new Date().toISOString(),
          },
        });
      }
      if (path.endsWith("/delivery-status")) return route.fulfill({ json: {} });
      if (path.endsWith("/completed-maps"))
        return route.fulfill({ json: { maps: [] } });
      if (route.request().method() !== "GET") {
        post++;
        console.log("UNEXPECTED", route.request().method(), path);
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto(base);
    await page.evaluate(
      (t) => sessionStorage.setItem("stage1-access-token", t),
      token,
    );
    const go = () => page.goto(new URL("sessions/" + ownId, base).href);
    const dialog = page.getByRole("dialog", {
      name: "操作練習をスキップしますか？",
    });
    const start = page.getByRole("button", {
      name: "セッションを開始",
      exact: true,
    });
    const waitStart = () => start.waitFor();
    const file = (n: string) =>
      join(screens, channel + "-" + width + "-" + n + ".png");
    const capture = async (n: string) => {
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        n + " overflow",
      );
      await page.screenshot({ path: file(n), fullPage: true });
    };
    const command = page.getByLabel("操作コード", { exact: true });
    const open = async () => {
      await page.keyboard.press(shortcut);
      await command.waitFor();
      await command.fill("skip-practice");
      await command.press("Enter");
      await dialog.waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement?.textContent),
        "キャンセル",
      );
    };
    const cancel = async () => {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    };
    const progress = () =>
      page.evaluate(() =>
        Object.entries(sessionStorage)
          .filter(([k]) => k.startsWith("sbkb-practice-"))
          .sort(),
      );
    await go();
    await waitStart();
    assert.ok(await start.isDisabled());
    assert.equal(
      await page
        .getByRole("button", { name: "コマンド入力", exact: true })
        .count(),
      0,
    );
    assert.equal(await command.count(), 0);
    await capture("01-before");
    assert.equal(await page.getByRole("button", { name: "操作メニュー", exact: true }).count(), 0);
    await page.keyboard.press(shortcut);
    await command.waitFor();
    await capture("01b-command");
    await command.press("Escape");
    assert.equal(await command.count(), 0);
    await open();
    await capture("02-confirm");
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "練習をスキップ",
    );
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await start.isDisabled());
    await capture("03-cancel");
    for (const stage of ["SB", "KB", "INTEGRATION"]) {
      await page.evaluate(
        ({ records, keys }) => {
          for (const [k] of Object.entries(sessionStorage)) {
            if (k.startsWith("sbkb-practice-")) sessionStorage.removeItem(k);
          }
          for (let i = 0; i < records.length; i++) {
            const [step, value] = records[i];
            sessionStorage.setItem(
              keys[i],
              JSON.stringify({
                version: 1,
                sessionId: keys[i].split(":")[1],
                step,
                value,
              }),
            );
          }
        },
        {
          records: fixture(stage),
          keys: fixture(stage).map(([step]) => key(String(step))),
        },
      );
      await page.reload();
      await waitStart();
      await page.getByRole("button", { name: "練習を開く" }).click();
      const title =
        stage === "SB"
          ? "Scratch-Build"
          : stage === "KB"
            ? "Kit-Build"
            : "統合マップ";
      if (stage !== "SB") {
        await page.locator("details.board-steps:not([open]) > summary").click();
        await page
          .getByRole("button", { name: title + "の練習", exact: true })
          .click();
      }
      await page
        .getByRole("heading", { name: title + "の練習", exact: true })
        .waitFor();
      await page
        .locator(".session-practice-recheck")
        .waitFor({ state: "hidden" });
      await capture("04-" + stage);
      const before = await progress();
      await open();
      await capture("05-" + stage + "-confirm");
      await dialog
        .getByRole("button", { name: "練習をスキップ", exact: true })
        .click();
      await start.waitFor();
      assert.equal(await start.isEnabled(), true);
      assert.deepEqual(await progress(), before);
      assert.equal(post, 0, "unexpected API writes");
      await capture("06-" + stage + "-skip");
      await page.getByRole("button", { name: "練習を開く" }).click();
      await page
        .getByRole("heading", { name: title + "の練習", exact: true })
        .waitFor();
      await page
        .locator(".session-practice-recheck")
        .waitFor({ state: "hidden" });
      await capture("07-" + stage + "-return");
      await page.locator("details.board-steps:not([open]) > summary").click();
      await page
        .getByRole("button", { name: "案内へ戻る（練習未完了）" })
        .click();
      await waitStart();
      assert.ok(await start.isDisabled());
    }
    await open();
    fail = 503;
    await dialog
      .getByRole("button", { name: "練習をスキップ", exact: true })
      .click();
    await dialog.getByRole("alert").waitFor();
    await capture("08-network-error");
    fail = 0;
    await cancel();
    await open();
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k.startsWith("sbkb-practice-skip-probe:"))
          throw Error("synthetic quota");
        return original.call(this, k, v);
      };
    });
    await dialog
      .getByRole("button", { name: "練習をスキップ", exact: true })
      .click();
    await dialog.getByRole("alert").waitFor();
    await cancel();
    assert.ok(await start.isDisabled());
    await page.reload();
    await waitStart();
    allowed = false;
    await page.reload();
    await waitStart();
    await page.keyboard.press(shortcut);
    await command.fill("skip-practice");
    await command.press("Enter");
    assert.equal(await dialog.isVisible(), false);
    await capture("09-unavailable");
    await command.press("Escape");
    for (const invalid of [undefined, null, "true", 1]) {
      allowed = invalid;
      await page.reload();
      await waitStart();
      await page.keyboard.press(shortcut);
      await command.fill("skip-practice");
      await command.press("Enter");
      assert.equal(await dialog.count(), 0, "invalid or absent permission");
      assert.ok(await start.isDisabled());
      await command.press("Escape");
    }
    allowed = true;
    await page.reload();
    await waitStart();
    await open();
    allowed = "true";
    await dialog.getByRole("button", { name: "練習をスキップ", exact: true }).click();
    await dialog.getByRole("alert").waitFor();
    await cancel();
    assert.ok(await start.isDisabled());
    allowed = true;
    await page.reload();
    await waitStart();
    for (const kind of ["repeat", "composing", "input", "dialog"]) {
      await page.evaluate((kind) => {
        let target: EventTarget = window;
        let temp: HTMLElement | undefined;
        if (kind === "input") {
          temp = document.createElement("input");
          document.body.append(temp);
          temp.focus();
          target = temp;
        }
        if (kind === "dialog") {
          const d = document.createElement("dialog");
          document.body.append(d);
          d.showModal();
          temp = d;
          target = d;
        }
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            ctrlKey: true,
            altKey: true,
            shiftKey: false,
            key: "k",
            code: "KeyK",
            repeat: kind === "repeat",
            isComposing: kind === "composing",
          }),
        );
        temp?.remove();
      }, kind);
      assert.equal(await command.count(), 0, kind);
    }
    await open();
    await dialog
      .getByRole("button", { name: "練習をスキップ", exact: true })
      .click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText(/操作練習をスキップしました/).waitFor();
    assert.ok(await start.isEnabled());
    allowed = false;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => {
      const button = Array.from(document.querySelectorAll("button")).find(element => element.textContent === "セッションを開始");
      return button?.disabled === true;
    });
    assert.equal(await page.getByText(/操作練習をスキップしました/).count(), 0);
    allowed = true;
    await page.reload();
    await waitStart();
    await open();
    await dialog.getByRole("button", { name: "練習をスキップ", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText(/操作練習をスキップしました/).waitFor();
    assert.ok(await start.isEnabled());
    await page.reload();
    await waitStart();
    assert.ok(await start.isDisabled());
    const tab = await context.newPage();
    await tab.goto(base);
    await tab.evaluate(
      (t) => sessionStorage.setItem("stage1-access-token", t),
      token,
    );
    await tab.goto(new URL("sessions/" + sid, base).href);
    await tab
      .getByRole("button", { name: "セッションを開始", exact: true })
      .waitFor();
    assert.ok(
      await tab
        .getByRole("button", { name: "セッションを開始", exact: true })
        .isDisabled(),
    );
    await tab.close();
    await page.evaluate(
      (t) => sessionStorage.setItem("stage1-access-token", t),
      token2,
    );
    await page.reload();
    await waitStart();
    assert.ok(await start.isDisabled());
    ownId = sid2;
    await go();
    await waitStart();
    assert.ok(await start.isDisabled());
    status = "COMPLETED";
    await page.reload();
    await page.getByText("活動が完了しました。", { exact: true }).waitFor();
    await page.keyboard.press(shortcut);
    assert.equal(await dialog.isVisible(), false);
    assert.equal(post, 0);
    assert.deepEqual(issues, []);
    results.push({
      channel,
      width,
      result: "PASS",
      post,
      checks:
        "3 stages, confirm/cancel focus, storage, network, permission, repeat, IME event, input, dialog, reload, token, session, tab, completed",
    });
    await context.close();
  } finally {
    await browser.close();
  }
}
const widths = [390, 768, 1280, 1366, 1440, 1920];
const diagnosticWidth = process.env.PRACTICE_SKIP_UI_DIAGNOSTIC_WIDTH;
assert.ok(!process.env.GITHUB_ACTIONS || !diagnosticWidth, "CI must run all practice widths");
assert.ok(!diagnosticWidth || widths.includes(Number(diagnosticWidth)), "Unknown diagnostic width");
try {
  for (const channel of process.env.BROWSER_CHANNEL
    ? [process.env.BROWSER_CHANNEL]
    : ["chrome", "msedge"])
    for (const width of diagnosticWidth ? [Number(diagnosticWidth)] : widths) {
      try {
        await test(channel, width);
        console.log(channel, width, "PASS");
      } catch (e) {
        results.push({ channel, width, result: "FAIL", error: String(e) });
        console.error(channel, width, String(e));
        break;
      } finally {
        await writeFile(
          join(output, "browser-results.json"),
          JSON.stringify(results, null, 2),
        );
      }
    }
} finally {
  await root.close();
}
if (results.some((r) => (r as { result: string }).result === "FAIL"))
  process.exitCode = 1;
