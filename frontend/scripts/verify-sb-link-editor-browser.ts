// Synthetic fixture only. Uses the real application and intercepts all API traffic.
import { checkLinkEndpoints } from "./check-link-endpoints";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { chromium, type Browser, type Page, type Locator } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";

const output = process.env.SB_LINK_EDITOR_OUTPUT;
assert.ok(output && isAbsolute(output), "Specify a new absolute SB_LINK_EDITOR_OUTPUT");
const root = process.env.SB_LINK_EDITOR_BASELINE_ROOT ?? process.cwd();
const deletedOnly = process.env.SB_LINK_EDITOR_DELETED_ONLY === "1";
assert.ok(!process.env.GITHUB_ACTIONS || (!deletedOnly && !process.env.SB_LINK_EDITOR_BASELINE_ROOT));
await mkdir(output);
const id = (n: number) => "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n).padStart(12, "0");
const practiceId = (n: number) => n === 5 ? "practice-sb-seed-photosynthesis" : "practice-test-" + n;
const sid = id(1), mid = id(2), stage = id(4), now = "2026-01-01T00:00:00.000Z";
const token = "SYNTHETIC_SB_LINK_EDITOR";
const key = "sbkb-practice-progress-v1:" + sid + ":" + createHash("sha256").update(token).digest("hex") + ":PRIOR";
const widths = [390, 768, 1280, 1366, 1440, 1920];
type Link = {
  id: string; mapId: string; label: string; sourceConceptId: string; targetConceptId: string;
  labelPositionX: number; labelPositionY: number;
};
type Progress = { links: Link[]; completedTasks: string[] };
const vite = await createServer({ root, cacheDir: resolve(output, "vite-cache"), server: { host: "127.0.0.1", port: 0 } });
let browser: Browser;
try {
  await vite.listen();
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium", headless: true });
} catch (error) {
  await vite.close();
  throw error;
}
const base = vite.resolvedUrls!.local[0]!;
const results: Record<string, unknown>[] = [];

function savedLink(link: Link) {
  const { id, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY } = link;
  return { id, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY };
}
async function clickDialog(page: Page, control: Locator, accept: boolean, message: RegExp, keyboard = false) {
  const dialog = page.waitForEvent("dialog");
  const click = keyboard ? control.press("Enter") : control.click();
  const observed = await dialog;
  try { assert.match(observed.message(), message); }
  finally { await (accept ? observed.accept() : observed.dismiss()); }
  await click;
}
async function dragFrom(page: Page, handle: Locator, concept: Locator, escape = false) {
  await handle.scrollIntoViewIfNeeded();
  const a = await handle.boundingBox();
  assert.ok(a);
  const start = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
  const hit = await handle.evaluate((el, point) => {
    const top = document.elementFromPoint(point.x, point.y);
    return { exposed: el.contains(top), hit: top?.getAttribute("class") };
  }, start);
  const warning = page.locator(".map-editor-unconnected-link-warning");
  const warningBox = await warning.count() ? await warning.boundingBox() : null;
  const overlapWidth = warningBox
    ? Math.max(0, Math.min(a.x + a.width, warningBox.x + warningBox.width) - Math.max(a.x, warningBox.x))
    : 0;
  const overlapHeight = warningBox
    ? Math.max(0, Math.min(a.y + a.height, warningBox.y + warningBox.height) - Math.max(a.y, warningBox.y))
    : 0;
  const overlap = overlapWidth * overlapHeight;
  console.log(JSON.stringify({ phase: "drag-start", viewport:page.viewportSize(), escape, start, handleBox:a, warningBox, overlap, ...hit }));
  assert.ok(hit.exposed, "The actual connection handle must receive the pointer");
  if(warningBox){
    await expect(warning).toBeVisible();
    await expect(warning).toHaveText("未接続のリンクがあります。両端を接続してから提出してください。");
    assert.equal(overlap, 0, "The incomplete-link warning must not cover the active handle");
    const obstruction = await warning.evaluate(el => {
      const r = el.getBoundingClientRect();
      const controls = Array.from(document.querySelectorAll(".learner-board button"))
        .filter(button => !button.closest(".concept-canvas") && button.getClientRects().length);
      return {
        withinViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
        overlappingControls: controls.filter(button => {
          const b = button.getBoundingClientRect();
          return b.width > 0 && b.height > 0 && r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom;
        }).map(button => button.getAttribute("aria-label") ?? button.textContent)
      };
    });
    console.log(JSON.stringify({ phase: "warning-visibility", obstruction }));
    assert.ok(obstruction.withinViewport, "Warning remains fully in the viewport");
    assert.deepEqual(obstruction.overlappingControls, [], "Warning must not cover floating controls");
  }
  await page.mouse.move(start.x,start.y);
  await page.mouse.down();
  try {
    await concept.scrollIntoViewIfNeeded();
    const b = await concept.boundingBox();
    assert.ok(b);
    // The node corner avoids any coincident relation label.
    const target = {
      x: b.x + Math.min(16, b.width / 2),
      y: b.y + Math.min(16, b.height / 2),
    };
    const exposed = await concept.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), target);
    console.log(JSON.stringify({ phase: "drag-end", viewport: page.viewportSize(), target, exposed }));
    assert.ok(exposed, "The actual destination concept must receive the pointer");
    await page.mouse.move(target.x, target.y, { steps: 6 });
    if (escape) await page.keyboard.press("Escape");
  } finally { await page.mouse.up(); }
}

async function exercise(width: number, practice: boolean, deletedSource = false) {
  const mode = practice ? "practice" : "formal";
  const scenario = deletedSource ? "removed-source" : width + "-" + mode;
  const row: Record<string, unknown> = { scenario, width, mode, shots: {} };
  results.push(row);
  const shots = row.shots as Record<string, string>;
  const recordVideo = !process.env.GITHUB_ACTIONS && !deletedSource && (width === 390 || width === 1366)
    ? { dir: resolve(output!, "videos", mode), size: { width, height: width === 390 ? 844 : 768 } }
    : undefined;
  const ctx = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : width <= 1366 ? 768 : width === 1440 ? 900 : 1080 },
    recordVideo,
  });
  const page = await ctx.newPage();
  const lid = practice ? "practice-link-a" : id(3);
  const other = practice ? "practice-link-b" : id(8);
  const cid = practice ? practiceId : id;
  const concepts = [5, 6, 7].map((n, i) => ({
    id: cid(n), label: ["光合成", "植物", "二酸化炭素"][i], positionX: 80 + i * 300, positionY: 250,
    createdAt: now, updatedAt: now,
  }));
  const links: Link[] = [
    { id: lid, mapId: practice ? "practice" : mid, label: "必要とする", sourceConceptId: cid(5), targetConceptId: cid(6), labelPositionX: 450, labelPositionY: 180 },
    ...deletedSource ? [] : [{ id: other, mapId: practice ? "practice" : mid, label: "関係する", sourceConceptId: cid(6), targetConceptId: cid(7), labelPositionX: 700, labelPositionY: 420 }],
  ];
  const progress = { version: 1, sessionId: sid, step: "PRIOR", value: {
    taskSetVersion: 3, concepts, links, completedTasks: ["concept.add", "link.add"], linkCreation: null,
  }};
  const map = { id: mid, type: "PRIOR", status: "DRAFT", title: "人工比較SB", sessionId: sid, sessionStageId: stage,
    sessionStageStatus: "IN_PROGRESS", sessionProtocolKey: "SBKB_INTEGRATION_V1", kitDefinitionId: null, kitDefinitionName: null,
    basedOnMapId: null, submittedAt: null, concepts: concepts.map(c => ({ ...c, mapId: mid })),
    links: links.map(l => ({ ...l, kitLinkItemId: null, provenance: [] as unknown[] })),
    kitConcepts: [], kitLinks: [], availableKitDefinitions: [],
  };
  const writes: string[] = [];
  const graphWrites = () => writes.filter(path => !path.includes("operation-cancellations"));
  let rejectLabel = false;
  let holdLabel: Promise<void> | null = null;
  let releaseLabel: (() => void) | undefined;
  await ctx.addInitScript(({ token, key, progress, practice }) => {
    sessionStorage.setItem("stage1-access-token", token);
    if (practice && !sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(progress));
    if (practice) {
      const tracked = window as Window & { sbPracticeWrites?: number };
      tracked.sbPracticeWrites = 0;
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) tracked.sbPracticeWrites = (tracked.sbPracticeWrites ?? 0) + 1;
        original.call(this, name, value);
      };
    }
  }, { token, key, progress, practice });
  await page.route("**/api/**", async route => {
    const req = route.request(), method = req.method(), path = new URL(req.url()).pathname;
    const ok = (json: unknown) => route.fulfill({ json });
    if ((method === "PATCH" || method === "DELETE" || method === "POST") && /\/api\/(maps|links|concepts)\//.test(path)) writes.push(path);
    if (path === "/api/me") return ok({ role: "learner", sessionId: sid, protocolKey: "SBKB_INTEGRATION_V1", flowAvailable: true, runState: "RUNNING" });
    if (path === "/api/experiment-client/claim") return ok({ clientId: id(10), ownership: "OWNED", deviceGeneration: 1 });
    if (path === "/api/experiment-material") return ok({ sbInstructions: "人工比較SB", kbInstructions: "人工KB", integrationInstructions: "人工統合" });
    if (path === "/api/experiment-status") return ok({ state: "RUNNING" });
    if (path.endsWith("/access")) return ok({ access: "ALLOWED" });
    if (path.endsWith("/flow")) {
      const s = { id: sid, status: practice ? "NOT_STARTED" : "IN_PROGRESS", protocolKey: "SBKB_INTEGRATION_V1", groupActivitySeconds: null, lessonVideoUrl: null, researchKitDefinitionId: null, studyGroup: null };
      const st = { id: stage, sessionId: sid, stageType: "PRIOR_MAP", status: "IN_PROGRESS", startedAt: now, mapId: mid, orderIndex: 1 };
      return ok({ session: s, serverNow: now, currentMapSubmitted: false, currentIntegrationMapExists: false,
        currentMapAutoSubmittedAt: null, currentStage: practice ? null : st, stages: practice ? [] : [st], nextStage: null });
    }
    if (path === "/api/maps/" + mid) return ok(map);
    if (path.endsWith("/undo-redo")) return ok({ status: "AVAILABLE", canUndo: true, canRedo: false, sequenceNumber: graphWrites().length });
    const l = map.links.find(saved => path.startsWith("/api/links/" + saved.id));
    if (l && method === "PATCH") {
      if (path.endsWith("/label")) {
        if (holdLabel) await holdLabel;
        if (rejectLabel) return route.fulfill({ status: 422, json: { error: "invalid_label", message: "人工検証：リンク名を保存できませんでした。" } });
        l.label = req.postDataJSON().label;
      } else if (path.endsWith("/reconnect")) {
        const body = req.postDataJSON();
        if (body.expectedConnection) assert.deepEqual(body.expectedConnection, { sourceConceptId: l.sourceConceptId, targetConceptId: l.targetConceptId });
        l.sourceConceptId = body.sourceConceptId;
        l.targetConceptId = body.targetConceptId;
      } else if (path.endsWith("/position")) {
        l.labelPositionX = req.postDataJSON().labelPositionX;
        l.labelPositionY = req.postDataJSON().labelPositionY;
      }
      return ok({ ...l, updatedAt: now });
    }
    if (l && method === "DELETE") {
      map.links = map.links.filter(candidate => candidate.id !== l.id);
      return ok({ id: l.id });
    }
    if (path.endsWith("/events")) return ok({ logSaved: true, eventId: id(99), sequenceNumber: "1" });
    return ok({});
  });
  const connector = page.locator('[data-connector-id="' + lid + '"]');
  const label = connector.locator(".link-connector-label");
  const drawer = page.getByRole("complementary", { name: "マップ編集", exact: true });
  const field = drawer.getByLabel("リンク名", { exact: true });
  const button = (name: string) => drawer.getByRole("button", { name, exact: true });
  const draft = page.locator('.is-reconnecting[data-connector-id="' + lid + '"]');
  const node = (n: number) => page.locator('[data-concept-id="' + cid(n) + '"]');
  const readProgress = async () => JSON.parse((await page.evaluate(k => sessionStorage.getItem(k), key))!).value as Progress;
  const stored = async () => (practice ? (await readProgress()).links : map.links).map(savedLink);
  const snapshot = async () => {
    const view = page.locator(".concept-canvas-viewport");
    return view.evaluate(el => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop,
        scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight, pageScroll: window.scrollY };
    });
  };
  async function shot(name: string, detail = false) {
    const filename = scenario + "-" + name + ".png";
    if (detail) await drawer.screenshot({ path: resolve(output!, filename), animations: "disabled" });
    else await page.screenshot({ path: resolve(output!, filename), animations: "disabled" });
    shots[name] = filename;
  }
  async function open() { await label.click(); await expect(drawer).toBeVisible(); }
  async function begin() {
    if (!await drawer.isVisible()) await open();
    await button("接続を解除").click();
    await expect(draft).toBeVisible();
    await expect(drawer).toHaveCount(0);
  }
  async function cancel() {
    await draft.getByRole("button", { name: /接続編集を取消/ }).click();
    await expect(draft).toHaveCount(0);
  }
  async function drag(end: "source" | "target", n: number, escape = false) {
    await dragFrom(page, draft.locator(".link-connector-handle.is-" + end), node(n), escape);
  }
  async function fit() { await page.getByRole("button", { name: "全体表示", exact: true }).click(); }
  async function closePracticeTasks() {
    const tasks = page.locator('.learner-board [data-opens="tasks"]');
    if (await tasks.count() && (await tasks.getAttribute("aria-expanded")) === "true") {
      await tasks.click();
      await expect(tasks).toHaveAttribute("aria-expanded", "false");
    }
  }
  async function load() {
    await page.goto(base + (practice ? "" : "maps/" + mid));
    if (practice) await page.getByRole("button", { name: /練習を開く/ }).click();
    await expect(label).toBeVisible();
    if (practice) await closePracticeTasks();
  }
  try {
    await load();
    const beforeFit = graphWrites().length;
    await fit();
    await checkLinkEndpoints(connector, true);
    assert.equal(graphWrites().length, beforeFit, "displaying endpoints must not edit the map");
    await shot("normal");
    const original = await stored();
    if (deletedSource) {
      await begin();
      await node(6).press("Enter");
      await drawer.getByRole("button", { name: "削除", exact: true }).click();
      await page.getByRole("dialog", { name: "概念を削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
      await expect(drawer).toHaveCount(0);
      assert.equal((await stored()).length, 0);
      const remaining = await draft.count();
      await shot("after-delete");
      // Exercise the defective pre-fix path to detect the phantom achievement.
      if (remaining) {
        await drag("source", 5);
        await drag("target", 7);
        await expect(draft).toHaveCount(0);
      }
      const end = await readProgress();
      row.removedSource = { remainingDraft: remaining, links: end.links.length, tasks: end.completedTasks };
      await shot("after-complete");
      assert.equal(end.links.length, 0, "deleted link must not be recreated");
      assert.ok(!end.completedTasks.includes("link.reconnect"), "deleted original cannot earn a reconnect achievement");
      assert.equal(remaining, 0, "deleted original must remove its temporary connector");
      await expect(page.getByRole("status").filter({ hasText: "元のリンクが変更または削除されたため、接続編集を終了しました。" })).toBeVisible();
      row.passed = true;
      return;
    }
    const oldView = await snapshot();
    const oldZoom = await page.locator(".concept-canvas-view-controls").innerText();
    await open();
    await expect(button("接続を解除")).toBeVisible();
    await expect(field).toHaveAccessibleDescription("接続元：光合成、接続先：植物");
    const newView = await snapshot();
    row.geometry = { before: oldView, opened: newView, zoom: oldZoom, graph: original };
    assert.equal(await page.locator(".concept-canvas-view-controls").innerText(), oldZoom);
    assert.equal(newView.scrollTop, oldView.scrollTop);
    assert.equal(newView.scrollLeft, oldView.scrollLeft, "visible selected link must not pan");
    assert.deepEqual(await stored(), original);
    const selectedBounds = await label.boundingBox();
    assert.ok(selectedBounds && selectedBounds.x >= newView.x && selectedBounds.x + selectedBounds.width <= newView.x + newView.width, "selected relation remains in view");
    const box = await drawer.boundingBox();
    assert.ok(box);
    const fullBoard = (await page.locator(".learner-board").count()) === 1;
    if (fullBoard) {
      assert.deepEqual(newView, oldView, "floating drawer must preserve the entire canvas viewport");
      assert.equal(await drawer.evaluate(el => getComputedStyle(el).position), "fixed");
      assert.ok(box.x >= newView.x && box.y >= newView.y &&
        box.x + box.width <= newView.x + newView.width &&
        box.y + box.height <= newView.y + newView.height,
        "floating drawer stays completely inside the viewport");
      assert.equal(await drawer.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const right = parseFloat(getComputedStyle(el).right);
        return Number.isFinite(right) && rect.right === window.innerWidth - right;
      }), true, "floating drawer aligns to its right inset");
    } else if (width > 760) assert.ok(box.x >= newView.x + newView.width - 1, "drawer is at right");
    else assert.ok(box.y >= newView.y + newView.height, "drawer is below on narrow screens");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, "no page horizontal overflow");
    await shot("selected");
    await shot("drawer", true);
    await button("編集欄を閉じる").click();
    await expect(drawer).toHaveCount(0);
    assert.equal((await snapshot()).scrollLeft, oldView.scrollLeft);
    // Keyboard and line selection on the actual SVG hit path.
    await label.press("Enter");
    await expect(drawer).toBeVisible();
    await button("編集欄を閉じる").click();
    const line = page.getByRole("button", { name: new RegExp("リンク " + lid + ":") });
    await line.scrollIntoViewIfNeeded();
    const hit = await line.evaluate(el => {
      const path = el as SVGPathElement;
      const p = path.getPointAtLength(path.getTotalLength() * 0.2);
      const point = new DOMPoint(p.x, p.y).matrixTransform(path.getScreenCTM()!);
      return { x: point.x, y: point.y };
    });
    await page.mouse.click(hit.x, hit.y);
    await expect(drawer).toBeVisible();
    await field.fill("未保存入力");
    for (const [control, pattern, mapControl] of [
      [button("接続を解除"), /未保存のリンク名/, false],
      [button("編集欄を閉じる"), /未保存のリンク名/, false],
      [page.locator('[data-connector-id="' + other + '"] .link-connector-label'), /未保存のリンク名/, true],
      [node(7), /未保存のリンク名/, true],
    ] as const) {
      await clickDialog(page, control, false, pattern, fullBoard && mapControl);
      await expect(field).toHaveValue("未保存入力");
      await expect(drawer).toBeVisible();
      assert.deepEqual(await stored(), original);
    }
    await button("リンクを削除").click();
    const unsavedDeletion = page.getByRole("dialog", { name: "リンクを削除しますか？", exact: true });
    await expect(unsavedDeletion).toContainText("必要とする");
    await expect(unsavedDeletion).toContainText("未保存のリンク名も破棄されます。");
    await unsavedDeletion.getByRole("button", { name: "キャンセル", exact: true }).click();
    await expect(field).toHaveValue("未保存入力");
    await expect(drawer).toBeVisible();
    assert.deepEqual(await stored(), original);
    await field.fill("変更後の関係語");
    await shot("rename", true);
    // Reject a legitimate save without deleting the draft input.
    if (practice) {
      await page.evaluate(k => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === k) throw new DOMException("Synthetic quota error", "QuotaExceededError");
          original.call(this, name, value);
        };
      }, key);
    } else rejectLabel = true;
    await button("保存").click();
    const failureAlert = page.getByRole("alert").filter({ hasText: /保存できませんでした/ }).first();
    await failureAlert.waitFor();
    const failureFile = scenario + "-failure-message.png";
    await failureAlert.screenshot({ path: resolve(output!, failureFile), animations: "disabled" });
    shots["failure-message"] = failureFile;
    await expect(field).toHaveValue("変更後の関係語");
    await shot("failure", true);
    assert.deepEqual(await stored(), original);
    if (practice) await page.reload().then(async () => {
      // Reload also verifies the original persistent graph; remove the diagnostic injection.
      await page.getByRole("button", { name: /練習を開く/ }).click();
      await expect(label).toBeVisible(); await closePracticeTasks(); await fit(); await open(); await field.fill("変更後の関係語");
    });
    else rejectLabel = false;
    if (!practice) {
      holdLabel = new Promise<void>(resolve => { releaseLabel = resolve; });
      const sent = page.waitForRequest(r => r.method() === "PATCH" && r.url().endsWith("/label"));
      try {
        await field.press("Enter");
        await sent;
        await expect(field).toBeDisabled();
        await expect(button("編集欄を閉じる")).toBeDisabled();
        assert.deepEqual(await stored(), original);
      } finally { releaseLabel!(); holdLabel = null; }
    } else await field.press("Enter");
    await expect(drawer).toHaveCount(0);
    const renamed = await stored();
    assert.deepEqual(renamed, [{ ...original[0], label: "変更後の関係語" }, original[1]]);
    const beforeNoop = graphWrites().length;
    const localBeforeNoop = await page.evaluate(() => (window as Window & { sbPracticeWrites?: number }).sbPracticeWrites);
    await open(); await button("保存").click(); await expect(drawer).toHaveCount(0);
    assert.equal(graphWrites().length, beforeNoop, "unchanged name does not write");
    assert.equal(await page.evaluate(() => (window as Window & { sbPracticeWrites?: number }).sbPracticeWrites), localBeforeNoop);
    await open();
    await field.fill("破棄する未保存名");
    await clickDialog(page, button("接続を解除"), true, /未保存のリンク名/);
    await expect(draft).toBeVisible();
    await expect(draft.locator(".link-connector-label")).toHaveText("変更後の関係語");
    await fit();
    const reconnectWrites = graphWrites().length;
    await shot("detached");
    assert.deepEqual(await stored(), renamed);
    await drag("source", 5, true);
    await expect(draft.locator(".is-connected")).toHaveCount(0);
    await drag("source", 5);
    await expect(draft.locator(".is-source.is-connected")).toHaveCount(1);
    await shot("partial");
    assert.deepEqual(await stored(), renamed);
    assert.equal(graphWrites().length, reconnectWrites);
    if (!practice) {
      await expect(page.getByRole("button", { name: "最終提出", exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toBeDisabled();
    }
    await cancel(); await shot("cancel");
    assert.deepEqual(await stored(), renamed);
    await label.dblclick(); await expect(draft).toBeVisible();
    await drag("source", 5);
    await drag("target", 5);
    await page.getByRole("alert").filter({ hasText: /同じ概念/ }).first().waitFor();
    assert.deepEqual(await stored(), renamed);
    await drag("target", 7);
    await expect(draft).toHaveCount(0);
    await shot("completed");
    const updated = await stored();
    assert.deepEqual(updated, [{ ...renamed[0], targetConceptId: cid(7) }, renamed[1]]);
    if (practice) {
      assert.ok((await readProgress()).completedTasks.includes("link.reconnect"), "a saved reconnection earns the task");
      await expect(page.getByRole("status").filter({ hasText: "元のリンクが変更または削除されたため、接続編集を終了しました。" })).toHaveCount(0);
    }
    const directed = page.getByRole("button", { name: new RegExp("リンク " + lid + ": 光合成 → 変更後の関係語 → 二酸化炭素") });
    await expect(directed).toHaveCount(1);
    const arrow = directed.locator("..").locator("path[marker-end]");
    await expect(arrow).toHaveCount(1);
    const distance = await arrow.evaluate((element, targetId) => {
      const path = element as SVGPathElement;
      const endpoint = path.getPointAtLength(path.getTotalLength());
      const target = path.closest(".concept-canvas")?.querySelector<HTMLElement>('[data-concept-id="' + targetId + '"]');
      if (!target) throw new Error("target node missing");
      return Math.hypot(
        Math.max(target.offsetLeft - endpoint.x, endpoint.x - target.offsetLeft - target.offsetWidth, 0),
        Math.max(target.offsetTop - endpoint.y, endpoint.y - target.offsetTop - target.offsetHeight, 0),
      );
    }, cid(7));
    assert.ok(distance < 3, "the visible arrow ends at the saved target");
    assert.equal(graphWrites().length - reconnectWrites, practice ? 0 : 1);
    await page.reload();
    if (practice) await page.getByRole("button", { name: /練習を開く/ }).click();
    await expect(label).toBeVisible(); if (practice) await closePracticeTasks(); await fit();
    assert.deepEqual(await stored(), updated);
    await label.dblclick();
    await expect(draft).toBeVisible();
    await drag("target", 7);
    await expect(draft.locator(".is-target.is-connected")).toHaveCount(1);
    await expect(draft.locator(".is-source.is-connected")).toHaveCount(0);
    await checkLinkEndpoints(draft, true);
    await shot("target-first");
    await drag("source", 5);
    await expect(draft).toHaveCount(0);
    assert.deepEqual(await stored(), updated, "connecting terminal first keeps the defined endpoints");

    await open();
    await shot("before-reverse");
    const reverse = button("向きを反転");
    const writesBeforeReverse = graphWrites().length;
    const reversed = [{ ...updated[0], sourceConceptId: cid(7), targetConceptId: cid(5) }, updated[1]];
    await reverse.click();
    await expect(drawer.getByText("接続元：二酸化炭素、接続先：光合成")).toHaveCount(1);
    assert.deepEqual(await stored(), reversed);
    assert.equal(graphWrites().length - writesBeforeReverse, practice ? 0 : 1);
    await checkLinkEndpoints(connector);
    const reversedPath = page.getByRole("button", {
      name: "リンク " + lid + ": 二酸化炭素 → 変更後の関係語 → 光合成", exact: true,
    }).locator("..").locator("path[marker-end]");
    const expectedAngle = await reversedPath.evaluate((element) => {
      const path = element as SVGPathElement;
      const start = path.getPointAtLength(0);
      const end = path.getPointAtLength(path.getTotalLength());
      return Math.atan2(end.y - start.y, end.x - start.x);
    });
    const angle = await connector.locator(".is-target").evaluate(el =>
      parseFloat(getComputedStyle(el, "::before").rotate) * Math.PI / 180);
    assert.ok(Math.cos(angle - expectedAngle) > 0.999, "arrow follows reversed saved link");
    await shot("reversed");
    if (practice) {
      await button("反転を元に戻す").click();
      assert.deepEqual(await stored(), updated);
      await button("反転をやり直す").click();
      assert.deepEqual(await stored(), reversed);
      assert.equal(graphWrites().length, writesBeforeReverse);
    }
    await page.reload();
    if (practice) await page.getByRole("button", { name: /練習を開く/ }).click();
    await expect(label).toBeVisible(); if (practice) await closePracticeTasks(); await fit();
    assert.deepEqual(await stored(), reversed);
    await open();
    const writesBeforeCancel = graphWrites().length;
    await button("リンクを削除").click();
    const confirm = page.getByRole("dialog", { name: "リンクを削除しますか？", exact: true });
    const cancelDelete = confirm.getByRole("button", { name: "キャンセル", exact: true });
    await expect(cancelDelete).toBeFocused();
    await expect(confirm).toContainText(/二酸化炭素 → 変更後の関係語 → 光合成/);
    row.deleteDialog = await confirm.innerText();
    await shot("delete-confirm", true);
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(button("リンクを削除")).toBeFocused();
    assert.deepEqual(await stored(), reversed);
    assert.equal(graphWrites().length, writesBeforeCancel);
    await button("向きを反転").click();
    await expect(drawer.getByText("接続元：光合成、接続先：二酸化炭素")).toHaveCount(1);
    assert.deepEqual(await stored(), updated);
    await button("リンクを削除").click();
    await confirm.getByRole("button", { name: "削除する", exact: true }).click();
    await expect(connector).toHaveCount(0);
    assert.deepEqual(await stored(), [updated[1]]);
    row.graphWrites = graphWrites();
    row.final = await stored();
    row.passed = true;
  } catch (error) {
    row.error = String(error);
    await shot("diagnostic").catch(() => {});
    throw error;
  } finally {
    releaseLabel?.();
    const video = page.video();
    await ctx.close();
    if (video) row.video = await video.path();
    await writeFile(resolve(output!, "results.json"), JSON.stringify(results, null, 2));
  }
}
try {
  await exercise(1366, true, true);
  if (!deletedOnly) {
    for (const width of widths) {
      for (const practice of [true, false]) {
        try { await exercise(width, practice); }
        catch (error) { console.error(width, practice ? "practice" : "formal", String(error)); }
      }
    }
    assert.equal(results.length, 13);
    assert.equal(new Set(results.map(result => result.scenario)).size, 13);
  }
  const successes = results.filter(result => result.passed === true).length;
  console.log("SB link editor:", successes, "/", results.length, "PASS");
  assert.equal(successes, results.length, "all requested cases must pass");
} finally {
  try {
    await browser.close();
  } finally {
    await vite.close();
  }
}
