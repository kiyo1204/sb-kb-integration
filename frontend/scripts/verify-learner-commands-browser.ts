import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Dialog, type Page, type Route } from "playwright";
import { createServer } from "vite";
import "./learner-command-shortcut-check.ts";

const output = process.env.LEARNER_COMMANDS_OUTPUT;
assert.ok(output && isAbsolute(output), "Set LEARNER_COMMANDS_OUTPUT to a dedicated absolute directory");
assert.ok(!process.env.GITHUB_ACTIONS || !process.env.LEARNER_COMMANDS_CASE, "CI must run all learner command cases");
await mkdir(output, { recursive: true });
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const vite = await createServer({
  cacheDir: join(output, "vite-cache"),
  server: { host: "127.0.0.1", port: 0 },
});
await vite.listen();

const origin = new URL(vite.resolvedUrls!.local[0]!).origin;
const code = { normal: "synthetic-command-normal-" + "n".repeat(32), rehearsal: "synthetic-command-rehearsal-" + "r".repeat(32) } as const;
type RunKind = keyof typeof code;
type Activity = "waiting" | "intro" | "lesson" | "expired" | "completed" | "ended" | "stale";
type Identity = { session: string; stage: string; map: string; title: string };
const fixtureId = (id: number) => "30000000-0000-4000-8000-" + String(id).padStart(12, "0");
const ids: Record<RunKind, Identity> = {
  normal: { session: fixtureId(1), stage: fixtureId(11), map: fixtureId(21), title: "通常の人工概念" },
  rehearsal: { session: fixtureId(2), stage: fixtureId(12), map: fixtureId(22), title: "リハーサルの人工概念" },
};
const cases: { name: string; result: string }[] = [];

function form(page: Page) {
  return {
    input: page.getByLabel("操作コード", { exact: true }),
    confirm: page.getByRole("button", { name: "確認へ進む", exact: true }),
  };
}

function codeInput(page: Page) {
  return page.locator("#home-access-code");
}

async function signIn(page: Page, kind: RunKind) {
  await codeInput(page).fill(code[kind]);
  await codeInput(page).press("Enter");
}

async function switchCode(page: Page, touch: boolean) {
  assert.equal(await page.getByRole("button", { name: "コマンド入力" }).count(), 0);
  await page.keyboard.press("Control+Alt+k");
  const { input, confirm } = form(page);
  await input.fill("　switch-code ");
  page.once("dialog", dialog => void dialog.accept());
  if (touch) await confirm.tap();
  else await input.press("Enter");
  await codeInput(page).waitFor();
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function installFixture(
  page: Page,
  options: { holdNormal?: { promise: Promise<void> }; invalidOnce?: boolean; activity?: Activity; submitted?: () => boolean } = {},
) {
  const attempts: Record<RunKind, number> = { normal: 0, rehearsal: 0 };
  const denied: string[] = [];
  const requester = (authorization: string | undefined) =>
    (Object.keys(code) as RunKind[]).find(kind => authorization === "Bearer " + code[kind]);
  await page.route("**/api/**", async (route: Route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const kind = requester(request.headers().authorization);
    const notFound = () => route.fulfill({ status: 404, json: { error: "synthetic_not_found" } });
    if (!kind) return notFound();
    const who = ids[kind];
    const ended = options.activity === "ended";
    if (pathname === "/api/me") {
      attempts[kind]++;
      if (kind === "normal" && attempts.normal === 1) await options.holdNormal?.promise;
      if (kind === "normal" && attempts.normal === 1 && options.invalidOnce)
        return route.fulfill({ status: 200, contentType: "text/html", body: "<html>synthetic proxy response</html>" });
      if (attempts[kind] > 1 && options.holdNormal)
        return route.fulfill({ status: 503, json: { error: "synthetic_identity_unavailable" } });
      return route.fulfill({ json: { role: "learner", sessionId: who.session, protocolKey: "SBKB_INTEGRATION_V1",
        flowMode: "enabled", flowAvailable: true, runState: ended ? "ENDED" : "RUNNING", runKind: kind } });
    }
    if (pathname === "/api/experiment-status") return route.fulfill({ json: { state: ended ? "ENDED" : "RUNNING" } });
    if (pathname.endsWith("/claim")) {
      if (options.activity === "stale")
        return route.fulfill({ status: 409, json: { clientId: kind, ownership: "PENDING", error: "experiment_client_in_use" } });
      return route.fulfill({ json: { clientId: kind, ownership: "OWNED", deviceGeneration: 1 } });
    }
    if (pathname === "/api/experiment-material") {
      if (options.activity === "waiting")
        return route.fulfill({ status: 409, json: { error: "experiment_not_running" } });
      return route.fulfill({ json: {
        sbInstructions: "人工SBの説明", kbInstructions: "人工KBの説明", integrationInstructions: "人工統合の説明",
      } });
    }
    const now = new Date().toISOString();
    const expired = options.activity === "expired";
    const lesson = options.activity === "lesson";
    const sessionStatus = options.activity === "intro" ? "NOT_STARTED" :
      options.activity === "completed" ? "COMPLETED" : "IN_PROGRESS";
    const stage = { id: who.stage, sessionId: who.session, stageType: expired ? "INTEGRATION_MAP" : lesson ? "LESSON" : "KB_MAP", orderIndex: 0,
      status: "IN_PROGRESS", startedAt: expired ? new Date(Date.parse(now) - 120_000).toISOString() : now,
      completedAt: null, mapId: who.map };
    if (pathname === "/api/sessions/" + who.session + "/flow") return route.fulfill({ json: {
      session: { id: who.session, status: sessionStatus, protocolKey: "SBKB_INTEGRATION_V1",
        integrationDeadlineMode: expired ? "timed" : "manual_only", groupActivitySeconds: expired ? 60 : null,
        lessonVideoUrl: lesson ? "/synthetic-lesson.mp4" : null },
      serverNow: now, stages: sessionStatus === "NOT_STARTED" ? [] : [stage], currentStage: sessionStatus === "IN_PROGRESS" ? stage : null, nextStage: null,
      currentMapSubmitted: options.submitted?.() ?? false,
      currentIntegrationMapExists: expired, canSkipKitBuild: !options.activity && kind === "rehearsal",
    } });
    if (pathname.endsWith("/completed-maps")) return route.fulfill({ json: { maps: [] } });
    if (pathname === "/api/maps/" + who.map) return route.fulfill({ json: {
      id: who.map, type: "KB", status: "DRAFT", title: null, createdAt: now, submittedAt: null,
      kitDefinitionId: "synthetic-kit", kitDefinitionName: "人工キット", availableKitDefinitions: [],
      kitConcepts: [], kitLinks: [], links: [],
      concepts: [{ id: "concept-" + kind, mapId: who.map, label: who.title, positionX: 145, positionY: 115,
        isSeed: false, createdAt: now, updatedAt: now }],
      sessionId: who.session, sessionStageId: who.stage, sessionStageStatus: "IN_PROGRESS", sessionProtocolKey: "SBKB_INTEGRATION_V1",
    } });
    if (pathname === "/api/maps/" + ids.normal.map || pathname === "/api/maps/" + ids.rehearsal.map) {
      denied.push(pathname);
      return notFound();
    }
    if (pathname.endsWith("/undo-redo")) return route.fulfill({ json: { status: "AVAILABLE", canUndo: false, canRedo: false } });
    if (pathname.endsWith("/access")) return route.fulfill({ json: { access: "ALLOWED" } });
    if (pathname.endsWith("/events")) return route.fulfill({ json: { logSaved: true, eventId: "command-event", sequenceNumber: "1" } });
    if (pathname.endsWith("/delivery-status")) return route.fulfill({ json: { clientReported: [], serverVerified: [] } });
    return notFound();
  });
  return { attempts, denied };
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium", headless: true });
try {
  async function run(name: string, width: number, touch: boolean, test: (page: Page) => Promise<void>) {
    if (process.env.LEARNER_COMMANDS_CASE && process.env.LEARNER_COMMANDS_CASE !== name) return;
    const context = await browser.newContext({
      viewport: { width, height: 844 }, hasTouch: touch, locale: "ja-JP",
      ...(process.env.LEARNER_COMMANDS_VIDEO === "1" ? { recordVideo: { dir: join(output, "video"), size: { width, height: 844 } } } : {}),
    });
    try {
      const page = await context.newPage();
      await test(page);
      cases.push({ name, result: "PASS" });
      console.log("PASS", name);
    } catch (error) {
      cases.push({ name, result: "FAIL" });
      console.error("FAIL", name, error);
    } finally { await context.close(); }
  }

  await run("edited-code-while-validating", 1366, false, async page => {
    const held = deferred();
    try {
      const { attempts } = await installFixture(page, { holdNormal: held });
      await page.goto(origin);
      const firstRequest = page.waitForRequest(request => request.url().endsWith("/api/me") &&
        request.headers().authorization === "Bearer " + code.normal);
      await signIn(page, "normal");
      await firstRequest;
      await codeInput(page).fill(code.rehearsal);
      held.resolve();
      await page.waitForFunction(() => Boolean(document.querySelector('.experiment-learner, .home-access-form[aria-busy="false"]')));
      assert.equal(await page.evaluate(() => sessionStorage.getItem("stage1-access-token") !== null), false,
        "A result for the previously entered code must not sign the learner in");
      assert.equal(await codeInput(page).inputValue(), code.rehearsal);
      await signIn(page, "rehearsal");
      await page.locator(".experiment-learner").waitFor();
      await switchCode(page, false);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("stage1-access-token")), null);
      assert.deepEqual(attempts, { normal: 1, rehearsal: 1 }, "Validation of a freshly entered code is a single request");
    } finally { held.resolve(); }
  });

  await run("malformed-identity-response", 390, false, async page => {
    const jsErrors: string[] = [];
    page.on("pageerror", error => jsErrors.push(error.message));
    await installFixture(page, { invalidOnce: true });
    await page.goto(origin);
    await codeInput(page).waitFor();
    await page.keyboard.press("Control+Alt+k");
    assert.equal(await form(page).input.count(), 0, "Signed-out screen has no command entry");
    await signIn(page, "normal");
    await page.getByText("コードを確認できませんでした。再入力してください。", { exact: true }).waitFor();
    assert.equal(await codeInput(page).inputValue(), code.normal);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("stage1-access-token")), null);
    assert.deepEqual(jsErrors, []);
  });

  for (const [activity, heading] of [
    ["waiting", "実施の開始を待っています"], ["intro", "活動の案内"], ["completed", "活動が完了しました。"],
    ["ended", "実施は終了しました"], ["stale", "この画面では利用できません"],
  ] as const) {
    await run(activity + "-switch", 1366, false, async page => {
      await installFixture(page, { activity });
      await page.goto(origin);
      await signIn(page, "normal");
      await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      await page.keyboard.press("Control+Alt+k");
      const { input, confirm } = form(page);
      await input.fill("skip-kb");
      assert.ok(await confirm.isDisabled());
      await input.press("Escape");
      await switchCode(page, false);
    });
  }

  await run("practice-switch-guard", 1366, false, async page => {
    await installFixture(page, { activity: "intro" });
    await page.goto(origin);
    await signIn(page, "normal");
    await page.getByRole("button", { name: /練習を開く/ }).click();
    await page.getByRole("heading", { name: "Scratch-Buildの練習", exact: true }).waitFor();
    await page.keyboard.press("Control+Alt+k");
    const { input, confirm } = form(page);
    await input.fill("switch-code");
    await input.press("Enter");
    await page.locator(".learner-commands [role=alert]").getByText("練習を終了してから操作してください。").waitFor();
    await input.press("Escape");
    await page.locator("details.board-steps:not([open]) > summary").click();
    await page.getByRole("button", { name: "案内へ戻る（練習未完了）" }).click();
    await switchCode(page, false);
    assert.equal(await confirm.count(), 0);
  });

  await run("lesson-confirmation-guard", 1366, false, async page => {
    await installFixture(page, { activity: "lesson" });
    await page.goto(origin);
    await signIn(page, "rehearsal");
    const viewed = page.getByRole("checkbox");
    await viewed.check();
    await page.keyboard.press("Control+Alt+k");
    const { input } = form(page);
    await input.fill("switch-code");
    await input.press("Enter");
    await page.locator(".learner-commands [role=alert]").getByText("視聴の確認を解除するか、次の活動に進んでから操作してください。").waitFor();
    assert.ok(await viewed.isChecked());
    await input.press("Escape");
    await viewed.uncheck();
    await switchCode(page, false);
  });

  await run("automatic-submission-dashboard-guard", 390, false, async page => {
    let submitted = false;
    await installFixture(page, { activity: "expired", submitted: () => submitted });
    await page.goto(origin);
    await signIn(page, "normal");
    await page.getByText(/統合マップの自動提出を確認しています/).waitFor();
    await page.keyboard.press("Control+Alt+k");
    const { input } = form(page);
    let confirmations = 0;
    const dismiss = (dialog: Dialog) => {
      confirmations++;
      void dialog.dismiss();
    };
    page.on("dialog", dismiss);
    await input.fill("switch-code");
    await input.press("Enter");
    assert.equal(confirmations, 0, "Switch confirmation must not open while automatic submission is unconfirmed");
    await page.locator(".learner-commands [role=alert]").getByText(/自動提出/).waitFor();
    page.off("dialog", dismiss);
    assert.ok((await page.evaluate(() => sessionStorage.getItem("stage1-access-token"))) !== null);
    submitted = true;
    await page.getByText("統合マップは提出済みです。", { exact: true }).waitFor();
    await switchCode(page, false);
  });

  for (const [kind, width, touch] of [["normal", 320, true], ["rehearsal", 390, true], ["normal", 1366, false], ["rehearsal", 1366, false]] as const) {
    await run(kind + "-command-" + width, width, touch, async page => {
      await installFixture(page);
      await page.goto(origin);
      await signIn(page, kind);
      await page.locator(".experiment-learner").waitFor();
      await page.goto(origin + "/maps/" + ids[kind].map);
      await page.locator(".concept-node").filter({ hasText: ids[kind].title }).waitFor();
      await page.screenshot({ path: join(output, kind + "-" + width + "-map.png") });
      const launch = page.getByRole("button", { name: "コマンド入力", exact: true });
      assert.equal(await launch.count(), 0, "No permanent command input trigger");
      assert.equal(await page.getByRole("button", { name: "操作メニュー", exact: true }).count(), 0);
      assert.equal(await form(page).input.count(), 0);
      assert.equal(await page.locator(".learner-commands, .learner-command-menu-slot, .learner-operation-menu").count(), 0);
      assert.equal(await page.getByRole("button", { name: "操作メニュー", exact: true, includeHidden: true }).count(), 0);
      const originControl = page.getByRole("link", { name: /セッション画面へ戻る/ });
      await originControl.focus();
      await page.keyboard.press("Alt+Shift+k");
      assert.equal(await form(page).input.count(), 0, "Former shortcut stays closed");
      // Reject former and conflicting chords without consuming browser input.
      const rejected = await originControl.evaluate(element => {
        const variants: KeyboardEventInit[] = [
          { ctrlKey: true }, { altKey: true }, { shiftKey: true },
          { altKey: true, shiftKey: true }, { ctrlKey: true, shiftKey: true },
          { ctrlKey: true, altKey: true, shiftKey: true },
          {}, { ctrlKey: true, altKey: true, metaKey: true },
          { ctrlKey: true, altKey: true, repeat: true },
          { ctrlKey: true, altKey: true, isComposing: true },
          { ctrlKey: true, altKey: true, modifierAltGraph: true },
        ];
        return variants.map(options => {
          const event = new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true, ...options });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        });
      });
      assert.ok(rejected.every(prevented => !prevented));
      assert.equal(await form(page).input.count(), 0);
      await page.keyboard.press("Tab");
      assert.equal(await form(page).input.count(), 0, "Tab cannot reveal the command form");
      await originControl.focus();
      assert.equal(await page.getByRole("button", { name: "アクセスコードを切り替える", exact: true }).count(), 0);
      if (!touch) {
        await page.evaluate(() => {
          const dialog = document.createElement("dialog");
          dialog.id = "synthetic-modal";
          dialog.textContent = "人工確認";
          document.body.append(dialog);
          dialog.showModal();
        });
        await page.keyboard.press("Control+Alt+k");
        assert.equal(await form(page).input.count(), 0);
        await page.evaluate(() => document.getElementById("synthetic-modal")?.remove());
        await originControl.focus();
      }
      if (kind === "normal" && width === 1366) {
        // Test real Playwright keyboard dispatch with left/right modifiers and a held key.
        const input = form(page).input;
        for (const [ctrl, alt] of [["ControlLeft", "AltLeft"], ["ControlRight", "AltRight"]] as const) {
          await originControl.focus();
          await page.keyboard.down(ctrl);
          await page.keyboard.down(alt);
          await page.keyboard.down("k");
          await input.waitFor();
          assert.ok(await input.evaluate(node => document.activeElement === node));
          await page.keyboard.up("k");
          await page.keyboard.up(alt);
          await page.keyboard.up(ctrl);
          await input.press("Escape");
          await input.waitFor({ state: "hidden" });
          assert.ok(await originControl.evaluate(node => document.activeElement === node));
        }
        await page.evaluate(() => window.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
        await page.keyboard.press("Control+Alt+k");
        assert.equal(await input.count(), 0);
        await page.evaluate(() => window.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
        await page.keyboard.down("Control");
        await page.keyboard.down("Alt");
        await page.keyboard.down("k");
        await input.waitFor();
        await page.keyboard.up("Alt");
        await page.keyboard.up("Control");
        await input.press("Escape");
        await input.waitFor({ state: "hidden" });
        // Repeating a held K with the chord must not reopen the closed form.
        await page.keyboard.down("Control");
        await page.keyboard.down("Alt");
        await page.keyboard.down("k");
        assert.equal(await input.count(), 0);
        await page.keyboard.up("k");
        await page.keyboard.up("Alt");
        await page.keyboard.up("Control");
      }
      await page.keyboard.press("Control+Alt+k");
      const { input, confirm } = form(page);
      await input.waitFor();
      assert.ok(await input.evaluate(node => node === document.activeElement));
      for (const invalid of ["", "　 ", "ｓｗｉｔｃｈ－ｃｏｄｅ", "switch_code"]) {
        await input.fill(invalid);
        assert.ok(await confirm.isDisabled(), invalid);
      }
      await input.fill("skip-kb");
      assert.equal(await confirm.isEnabled(), kind === "rehearsal");
      await input.fill("　switch-code ");
      assert.ok(await confirm.isEnabled());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await page.screenshot({ path: join(output, kind + "-" + width + "-commands.png") });
      page.once("dialog", dialog => void dialog.dismiss());
      await confirm.click();
      assert.equal(await input.inputValue(), "　switch-code ");
      await input.press("Escape");
      await input.waitFor({ state: "hidden" });
      assert.ok(await originControl.evaluate(node => node === document.activeElement));
      await page.getByRole("link", { name: /セッション画面へ戻る/ }).click();
      await page.waitForURL("**/sessions/" + ids[kind].session);
      await switchCode(page, touch);
      assert.equal(new URL(page.url()).pathname, "/");
      await page.screenshot({ path: join(output, kind + "-" + width + "-signout.png") });
      const next = kind === "normal" ? "rehearsal" : "normal";
      await signIn(page, next);
      await page.locator(".experiment-learner").waitFor();
      const unauthorized = page.waitForResponse(response => response.url().endsWith("/api/maps/" + ids[kind].map) && response.status() === 404);
      await page.goBack();
      await unauthorized;
      assert.equal(await page.getByText(ids[kind].title, { exact: true }).count(), 0);
      await page.goForward();
      await page.goto(origin + "/maps/" + ids[next].map);
      await page.locator(".concept-node").filter({ hasText: ids[next].title }).waitFor();
      await page.reload();
      await page.locator(".concept-node").filter({ hasText: ids[next].title }).waitFor();
      assert.equal(await page.getByText(ids[kind].title, { exact: true }).count(), 0);
    });
  }
} finally {
  await browser.close();
  await vite.close();
  await writeFile(join(output, "results.json"), JSON.stringify(cases, null, 2));
}
assert.ok(cases.length > 0 && cases.every(test => test.result === "PASS"), "Learner command browser regression");
