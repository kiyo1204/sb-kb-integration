import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";

const output = process.env.PRACTICE_SKIP_DEVICE_OUTPUT;
assert.ok(output && isAbsolute(output));
await mkdir(output, { recursive: true });
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const vite = await createServer({cacheDir:join(output,"vite-cache"),server:{host:"127.0.0.1",port:0}});
await vite.listen();
const origin = new URL(vite.resolvedUrls!.local[0]!).origin;
const sessionId = "00000000-0000-4000-8000-000000000101";
const stageId = "00000000-0000-4000-8000-000000000201";
const mapId = "00000000-0000-4000-8000-000000000301";
const token = "TEST_ONLY_29C_SYNTHETIC_TOKEN_1234567890";
const profiles = [
  { name: "desktop", width: 1366, touch: false, keyboard: true, override: null },
  { name: "touch-laptop", width: 1366, touch: true, keyboard: true, override: { coarse: true, fine: true } },
  { name: "tablet", width: 768, touch: true, keyboard: false, override: { coarse: true, fine: false } },
  { name: "tablet-mouse", width: 768, touch: true, keyboard: false, override: { coarse: true, fine: true } },
  { name: "stylus-touch", width: 768, touch: true, keyboard: false, override: { coarse: true, fine: true } },
  { name: "stylus-fine-only", width: 768, touch: true, keyboard: false, override: { coarse: false, fine: true } },
  { name: "phone", width: 390, touch: true, keyboard: false, override: { coarse: true, fine: false } },
  { name: "keyboard-only", width: 1366, touch: false, keyboard: true, override: { coarse: false, fine: false } },
  { name: "phone-320", width: 320, touch: true, keyboard: false, override: {coarse:true,fine:false} },
  { name: "tablet-1024", width: 1024, touch: true, keyboard: false, override: {coarse:true,fine:true} },
  { name: "desktop-1440", width: 1440, touch: false, keyboard: true, override:null },
  { name: "desktop-1920", width: 1920, touch: false, keyboard: true, override:null },
] as const;

async function capabilities(page: Page) {
  return page.evaluate(() => ({
    coarse:matchMedia("(any-pointer: coarse)").matches,
    fine:matchMedia("(any-pointer: fine)").matches,
    touchPoints:navigator.maxTouchPoints,
  }));
}
async function measure(page: Page) {
  return page.evaluate(() => {
    const geometry = Object.fromEntries([
      ["menu", ".learner-operation-menu"],
      ["header", ".learner-screen-header, .map-editor-header"],
      ["canvas", ".concept-canvas-viewport"],
      ["map", ".concept-canvas-section"],
    ].map(([key, selector]) => {
      const element = document.querySelector(selector);
      if (!element) return [key, null];
      const r = element.getBoundingClientRect();
      return [key, { y: r.y, h: r.height, w: r.width, area: r.height * r.width }];
    })) as Record<"menu" | "header" | "canvas" | "map", { y: number; h: number; w: number; area: number } | null>;
    return {
      ...geometry,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
    };
  });
}

const results: object[] = [];
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium" });
try {
  for (const profile of profiles) {
    const context = await browser.newContext({ viewport: { width: profile.width, height: 900 }, hasTouch: profile.touch,
      ...(profile.name==="desktop" && process.env.PRACTICE_SKIP_RECORD_VIDEO==="1" ? {recordVideo:{dir:join(output,"video"),size:{width:1366,height:900}}}:{}),
    });
    try {
      const page = await context.newPage();
      let inProgress = false;
      let forbiddenWrites = 0;
      await page.route("**/api/**", async route => {
        const path = new URL(route.request().url()).pathname;
        if (route.request().method() !== "GET" && /\/(?:start|submit|skip-rehearsal-kb|position|merge)$/.test(path)) forbiddenWrites++;
        const now = new Date().toISOString();
        const stage = { id: stageId, sessionId, stageType: "KB_MAP", orderIndex: 0, status: "IN_PROGRESS", startedAt: now, completedAt: null, mapId };
        if (path === "/api/me") return route.fulfill({ json: { role: "learner", sessionId, protocolKey: "SBKB_INTEGRATION_V1", flowMode: "enabled", flowAvailable: true, runState: "RUNNING" } });
        if (path === "/api/experiment-status") return route.fulfill({ json: { state: "RUNNING" } });
        if (path.endsWith("/claim")) return route.fulfill({ json: { clientId: sessionId, ownership: "OWNED", deviceGeneration: 1 } });
        if (path === "/api/experiment-material") return route.fulfill({ json: { sbInstructions: "人工", kbInstructions: "人工", integrationInstructions: "人工" } });
        if (path.endsWith("/flow")) return route.fulfill({ json: { session: { id: sessionId, protocolKey: "SBKB_INTEGRATION_V1", status: inProgress ? "IN_PROGRESS" : "NOT_STARTED", integrationDeadlineMode: "manual_only", groupActivitySeconds: null }, stages: inProgress ? [stage] : [], currentStage: inProgress ? stage : null, nextStage: null, serverNow: now, practiceSkipAllowed: !inProgress, canSkipKitBuild: inProgress, currentMapSubmitted: false, currentIntegrationMapExists: false } });
        if (path === "/api/maps/" + mapId) return route.fulfill({ json: { id: mapId, type: "KB", status: "DRAFT", title: null, createdAt: now, submittedAt: null, kitDefinitionId: "synthetic-kit", kitDefinitionName: "人工キット", availableKitDefinitions: [], kitConcepts: [], kitLinks: [], links: [], concepts: [{ id: "synthetic-concept", mapId, label: "人工概念", positionX: 145, positionY: 115, isSeed: false, createdAt: now, updatedAt: now }], sessionId, sessionStageId: stageId, sessionStageStatus: "IN_PROGRESS", sessionProtocolKey: "SBKB_INTEGRATION_V1" } });
        if (path.endsWith("/undo-redo")) return route.fulfill({ json: { status: "AVAILABLE", canUndo: false, canRedo: false } });
        if (path.endsWith("/access")) return route.fulfill({ json: { access: "ALLOWED" } });
        if (path.endsWith("/events")) return route.fulfill({ json: { logSaved: true, eventId: "synthetic-event", sequenceNumber: "1" } });
        if (path.endsWith("/delivery-status")) return route.fulfill({ json: { clientReported: [], serverVerified: [] } });
        return route.fulfill({ status: 404, json: { error: "synthetic_not_found" } });
      });
      await page.goto(origin);
      await page.evaluate(value => sessionStorage.setItem("stage1-access-token", value), token);
      await page.goto(origin + "/sessions/" + sessionId);
      await page.getByRole("button", { name: "セッションを開始", exact: true }).waitFor();
      for (const screen of ["session", "map"] as const) {
        if (screen === "map") {
          inProgress = true;
          await page.goto(origin + "/maps/" + mapId);
          await page.locator(".concept-node").filter({ hasText: "人工概念" }).waitFor();
        }
        const caps = await capabilities(page);
        const shouldShow = true;
        const menu = page.getByRole("button", { name: "操作メニュー", exact: true });
        const input = page.getByLabel("操作コード", { exact: true });
        assert.equal(await menu.isVisible(), shouldShow);
        assert.equal(await menu.count(),1);
        assert.ok(await menu.evaluate(el=>!!el.closest(".learner-command-menu-slot")?.parentElement?.matches(".learner-screen-header,.map-editor-title")));
        assert.equal(await menu.innerText(),"⋯");
        assert.equal(await page.getByRole("button",{name:"練習をスキップ",exact:true}).count(),0);
        assert.equal(await input.count(), 0);
        assert.equal(await page.getByRole("button", { name: "コマンド入力", exact: true }).count(), 0);
        const canvas = page.locator(".concept-canvas-viewport").first();
        const canvasScroll = screen === "map" && await canvas.count() ? await canvas.evaluate(el => {
          el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, 40);
          el.scrollLeft = Math.min(el.scrollWidth - el.clientWidth, 40);
          return {top:el.scrollTop,left:el.scrollLeft};
        }) : null;
        const geometry = await measure(page);
        assert.ok(geometry.documentWidth <= geometry.viewportWidth + 1, "horizontal overflow");
        await page.screenshot({ path: join(output, profile.name + "-" + screen + ".png") });
        const reachable = true;
        const confirmations: string[] = [];
        if (reachable) {
          if (shouldShow) {
            if (profile.name==="keyboard-only") {
              await menu.focus(); await menu.press("Enter");
              await page.getByRole("button",{name:"コマンド入力",exact:true}).press("Enter");
            } else if (profile.name.startsWith("stylus-")) {
              const cdp = await context.newCDPSession(page);
              const penPress = async (target: typeof menu) => {
                await target.scrollIntoViewIfNeeded();
                const bounds = await target.boundingBox();
                assert.ok(bounds);
                const x=bounds.x+bounds.width/2, y=bounds.y+bounds.height/2;
                await page.evaluate(() => {
                  document.documentElement.removeAttribute("data-test-pointer");
                  document.addEventListener("pointerdown", event => {
                    document.documentElement.setAttribute("data-test-pointer",event.pointerType);
                  },{capture:true,once:true});
                });
                await cdp.send("Input.dispatchMouseEvent",{type:"mousePressed",x,y,button:"left",clickCount:1,pointerType:"pen"});
                await cdp.send("Input.dispatchMouseEvent",{type:"mouseReleased",x,y,button:"left",clickCount:1,pointerType:"pen"});
                assert.equal(await page.locator("html").getAttribute("data-test-pointer"),"pen");
              };
              await penPress(menu);
              await penPress(page.getByRole("button",{name:"コマンド入力",exact:true}));
              await cdp.detach();
            } else if (profile.touch) {
              await menu.tap(); await page.getByRole("button",{name:"コマンド入力",exact:true}).tap();
            } else {
              await menu.click(); await page.getByRole("button",{name:"コマンド入力",exact:true}).click();
            }
          } else await page.keyboard.press("Alt+Shift+k");
          await input.waitFor();
          assert.ok(await input.evaluate(el => document.activeElement === el));
          const confirm = page.getByRole("button", { name: "確認へ進む", exact: true });
          const close = page.getByRole("button", { name: "入力を閉じる", exact: true });
          // Cancel existing confirmation dialogs: the experiment state is never modified.
          await input.fill("switch-code");
          const pendingSwitch = page.waitForEvent("dialog");
          const switchClick = confirm.click();
          const switchDialog = await pendingSwitch;
          assert.match(switchDialog.message(), /アクセスコードを切り替え/);
          await switchDialog.dismiss(); await switchClick;
          confirmations.push("switch-code");
          if (screen === "map") {
            await input.fill("skip-kb");
            await page.waitForFunction(() => Array.from(document.querySelectorAll("button")).some(el => el.textContent === "確認へ進む" && !el.disabled));
            const pendingSkip = page.waitForEvent("dialog");
            const skipClick = confirm.click();
            const skipDialog = await pendingSkip;
            assert.match(skipDialog.message(), /Kit-Buildをスキップ/);
            await skipDialog.dismiss(); await skipClick;
            confirmations.push("skip-kb");
            await close.click();
          } else {
            await input.fill("skip-practice");
            await confirm.click();
            const modal = page.getByRole("dialog", { name: "操作練習をスキップしますか？" });
            await modal.waitFor();
            assert.equal(await page.evaluate(() => document.activeElement?.textContent), "キャンセル");
            await page.screenshot({path:join(output,profile.name+"-confirm.png")});
            await modal.getByRole("button", { name:"キャンセル", exact:true }).click();
            confirmations.push("skip-practice");
          }
          assert.equal(await input.count(), 0);
          assert.ok(await menu.evaluate(el=>document.activeElement===el));
          await menu.focus(); await menu.press("Enter");
          const item = page.getByRole("button",{name:"コマンド入力",exact:true});
          await item.waitFor();
          await item.press("Escape");
          assert.equal(await item.count(),0);
          assert.ok(await menu.evaluate(el=>document.activeElement===el));
        }
        // Keyboard shortcuts must not open while typing or composing elsewhere.
        await page.evaluate(() => {
          const el = document.createElement("input"); el.id="prototype-text";
          el.value="編集中の人工入力"; document.body.append(el); el.focus();
        });
        await page.keyboard.press("Alt+Shift+k");
        assert.equal(await input.count(), 0);
        assert.equal(await page.locator("#prototype-text").inputValue(),"編集中の人工入力");
        await page.evaluate(() => {
          const el = document.querySelector("#prototype-text")!;
          el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
          window.dispatchEvent(new KeyboardEvent("keydown",{altKey:true,shiftKey:true,code:"KeyK",bubbles:true,isComposing:true}));
        });
        assert.equal(await input.count(), 0);
        await page.evaluate(() => {
          const el = document.querySelector("#prototype-text")!;
          el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})); el.remove();
        });
        if (canvasScroll) assert.deepEqual(await canvas.evaluate(el=>({top:el.scrollTop,left:el.scrollLeft})),canvasScroll);
        results.push({ canvasScroll, profile:profile.name, screen, keyboardAssumed:profile.keyboard, inputCapabilityAssumed:profile.override, caps, menuVisible:shouldShow, reachable, confirmations, geometry, typingProtected:true, imeProtected:true });
        if (profile.name === "tablet" && screen === "session") {
          const cdp = await context.newCDPSession(page);
          await menu.click();
          await page.getByRole("button",{name:"コマンド入力",exact:true}).click();
          await input.fill("skip-practice");
          await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:false});
          await page.setViewportSize({width:900,height:768});
          assert.equal(await input.inputValue(),"skip-practice");
          await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
          assert.equal(await input.inputValue(),"skip-practice");
          await page.getByRole("button",{name:"入力を閉じる",exact:true}).click();
          assert.ok(await menu.isVisible());
          await page.setViewportSize({width:768,height:900});
          results.push({profile:"tablet-pointer-change",screen:"session",draftPreserved:true,rotation:await measure(page)});
          await cdp.detach();
        }
        assert.equal(forbiddenWrites,0);
      }
    } finally { await context.close(); }
  }
  await writeFile(join(output, "results.json"), JSON.stringify(results, null, 2));
  console.log("Integrated command menu: 12 profiles / 24 screens PASS");
} finally {
  await browser.close();
  await vite.close();
}
