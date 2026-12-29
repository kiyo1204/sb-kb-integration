// Synthetic responses only. Run from frontend with node --import tsx scripts/verify-researcher-management.mts
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";

const out = process.env.ITEM67_UI_OUTPUT;
if (out) await mkdir(out);
const runtime = await mkdtemp(join(tmpdir(), "team-ui-"));
const server = await createServer({
  configFile: false,
  cacheDir: join(runtime, "node_modules", "vite"),
  server: { host: "127.0.0.1", port: 0, watch: null },
});
await server.listen();
const baseURL = server.resolvedUrls!.local[0];
const context = await chromium.launchPersistentContext(
  join(runtime, "profile"),
  {
    headless: true,
    channel: process.env.BROWSER_CHANNEL || "chromium",
    baseURL,
    locale: "ja-JP",
    viewport: { width: 1366, height: 850 },
  },
);
// Record only the guided sequence with the code concealed.
const demo = out
  ? await context.browser()!.newContext({
      locale: "ja-JP",
      baseURL,
      viewport: { width: 1366, height: 850 },
      recordVideo: {
        dir: join(runtime, "video"),
        size: { width: 1366, height: 850 },
      },
    })
  : context;
const path = "/research/researchers";
const root = "/api" + path;
const at = new Date().toISOString();
const sample = () => randomBytes(32).toString("base64url");
const admin = sample();
const collaborator = "r67_" + sample();
const member = (displayName: string) => ({
  id: randomUUID(),
  displayName,
  status: "ACTIVE",
  role: "RESEARCHER",
  credentialGeneration: 0,
  createdAt: at,
  lastUsedAt: null as string | null,
  hasCredential: false,
  pendingInvitation: null as null | { invitationId: string; expiresAt: string },
});
const owner = {
  ...member("主管理者"),
  role: "OWNER",
  hasCredential: true,
  lastUsedAt: at,
};
const members = [owner];
const audit: {
  cursor: string;
  actorId: string;
  targetId: string;
  action: string;
  at: string;
}[] = [];
function record(person: ReturnType<typeof member>, action: string) {
  audit.unshift({
    cursor: String(audit.length + 1),
    action,
    at: new Date().toISOString(),
    actorId: action === "ENROLL" ? person.id : owner.id,
    targetId: person.id,
  });
}
const errors: string[] = [];
let creates = 0,
  issues = 0,
  suspended = false,
  stale = false,
  lose = false,
  failLoad = false;
let unavailable = false;
let latest = "";
const name = "理科チーム 佐藤";
const selected = () => members.find((m) => m.displayName === name)!;
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const row = (page: Page) => page.getByRole("article", { name, exact: true });
const shot = async (page: Page, file: string, fullPage = false) => {
  if (!out) return;
  const path = join(out, file + ".png");
  if (fullPage) {
    await page.screenshot({ path, fullPage });
    return;
  }
  // At non-default zoom, clipping in CSS document coordinates can shift
  // the image after scrolling. Capture Chromium's actual viewport.
  const session = await page.context().newCDPSession(page);
  try {
    const { data } = await session.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await writeFile(path, Buffer.from(data, "base64"));
  } finally {
    await session.detach();
  }
};
for (const session of new Set([context, demo])) {
  session.on("page", (p) => p.on("pageerror", (e) => errors.push(e.name)));
  await session.route("**/api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      p = url.pathname,
      method = req.method();
    const json = (json: unknown, status = 200) =>
      route.fulfill({ status, json });
    const isAdmin = req.headers().authorization === "Bearer " + admin;
    if (p === "/api/health") return json({ database: true });
    if (
      !isAdmin &&
      (suspended || req.headers().authorization !== "Bearer " + collaborator)
    )
      return json({ error: "authentication_required" }, 401);
    if (p === "/api/me" && unavailable)
      return json({ error: "access_storage_unavailable" }, 503);
    if (p === "/api/me")
      return json({
        role: "researcher",
        researcherRole: isAdmin ? "OWNER" : "RESEARCHER",
        displayName: isAdmin ? "主管理者" : name,
        researcherId: isAdmin ? owner.id : selected().id,
        credentialGeneration: isAdmin ? 0 : 1,
      });
    if (p === "/api/sessions/" + owner.id + "/flow" && method === "GET")
      return json({
        session: {
          id: owner.id,
          status: "NOT_STARTED",
          protocolKey: "STAGE1_4",
        },
        stages: [],
        currentStage: null,
        nextStage: null,
        serverNow: at,
      });
    if (
      p === "/api/research/sessions/" + owner.id + "/delivery-status" &&
      method === "GET"
    )
      return json({ clientReported: [], serverVerified: [] });
    if (p === "/api/research/goal-maps" && method === "GET")
      return json({
        goalMaps: [
          {
            id: owner.id,
            title: "教材用の地図",
            conceptCount: 2,
            linkCount: 1,
            createdAt: at,
          },
        ],
      });
    if (p === "/api/research/experiment-runs" && method === "GET")
      return json({ runs: [] });
    if (isAdmin && p === root && method === "GET") {
      if (failLoad) {
        failLoad = false;
        return json({}, 503);
      }
      return json({ researchers: members });
    }
    if (isAdmin && p === root + "/audit" && method === "GET") {
      const before = Number(url.searchParams.get("before") ?? Infinity);
      const items = audit.filter((entry) => Number(entry.cursor) < before);
      return json({
        entries: items.slice(0, 2),
        nextBefore: items.length > 2 ? items[1].cursor : null,
      });
    }
    if (isAdmin && p === root && method === "POST") {
      creates++;
      const displayName = req.postDataJSON().displayName;
      if (members.some((m) => m.displayName === displayName))
        return json({ error: "display_name_conflict" }, 409);
      const added = member(displayName);
      members.push(added);
      record(added, "CREATE");
      return json({ researcher: added }, 201);
    }
    if (isAdmin && p.startsWith(root + "/") && selected()) {
      const person = selected(),
        target = root + "/" + person.id,
        invite = person.pendingInvitation;
      const expected =
        person.credentialGeneration + ":" + (invite?.invitationId ?? "-");
      if (req.headers()["x-researcher-state"] !== expected)
        errors.push("missing or stale state guard");
      if (stale) {
        stale = false;
        return json({ error: "researcher_state_conflict" }, 409);
      }
      if (p === target + "/status" && method === "PATCH") {
        person.status = req.postDataJSON().status;
        person.hasCredential = false;
        person.pendingInvitation = null;
        person.credentialGeneration++;
        record(person, person.status === "SUSPENDED" ? "SUSPEND" : "RESUME");
        return json({ researcher: person });
      }
      if (p === target + "/invitations" && method === "POST") {
        issues++;
        const replace = req.postDataJSON().replaceCredential;
        if (replace !== person.hasCredential)
          errors.push("wrong replacement flag");
        if (replace) person.credentialGeneration++;
        person.hasCredential = false;
        person.pendingInvitation = {
          invitationId: randomUUID(),
          expiresAt: new Date(Date.now() + 1800000).toISOString(),
        };
        record(person, replace ? "REISSUE" : "INVITE");
        latest = "i67_" + sample();
        if (lose) {
          lose = false;
          return route.abort("failed");
        }
        return json(
          { ...person.pendingInvitation, invitationCode: latest },
          201,
        );
      }
      if (
        p === target + "/invitations/" + invite?.invitationId &&
        method === "DELETE"
      ) {
        person.pendingInvitation = null;
        record(person, "CANCEL");
        return route.fulfill({ status: 204 });
      }
    }
    errors.push(method + " " + p);
    return json({}, 403);
  });
}
async function open(token: string, session = context) {
  const page = await session.newPage();
  await page.addInitScript((value) => {
    if (!sessionStorage.getItem("stage1-access-token"))
      sessionStorage.setItem("stage1-access-token", value);
  }, token);
  await page.goto("/");
  await page.getByRole("heading", { name: "研究者トップ" }).waitFor();
  return page;
}
async function geometry(page: Page, selector: string) {
  const issues = await page.locator(selector).evaluate((section) => {
    const failures: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth + 1)
      failures.push("document width");
    for (const node of [section, ...section.querySelectorAll("*")]) {
      if (!(node instanceof HTMLElement) || !node.offsetWidth) continue;
      const box = node.getBoundingClientRect();
      if (
        box.left < -1 ||
        box.right > innerWidth + 1 ||
        (node.clientWidth && node.scrollWidth > node.clientWidth + 2)
      )
        failures.push(node.tagName + " width " + node.className);
      if (
        getComputedStyle(node).overflowY === "hidden" &&
        node.scrollHeight > node.clientHeight + 1
      )
        failures.push(node.tagName + " height");
    }
    const rects = [...section.querySelectorAll("button, input")].map((b) =>
      b.getBoundingClientRect(),
    );
    for (const [i, a] of rects.entries()) {
      for (const b of rects.slice(i + 1)) {
        if (
          Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
          Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1
        )
          failures.push("controls overlap");
      }
    }
    if (section instanceof HTMLDialogElement) {
      const r = section.getBoundingClientRect();
      if (r.top < 0 || r.bottom > innerHeight + 1)
        failures.push("dialog clipped");
    }
    return failures;
  });
  assert.deepEqual(issues, []);
}
const started = Date.now();
const rows: string[] = [];
try {
  const settings = context.pages()[0];
  await settings.goto("chrome://settings/appearance");
  const p = await open(admin, demo);
  const dialog = p.getByRole("dialog");
  const pause = async () => {
    if (out) await p.waitForTimeout(900);
  };
  const close = async () => {
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(button(p, "更新")).toBeEnabled();
  };
  await shot(p, "owner-home", true);
  await p.getByRole("link", { name: "研究者管理" }).click();
  await expect(button(p, "研究者を追加")).toBeEnabled();
  await expect(
    p.getByRole("article", { name: "主管理者" }).getByRole("button"),
  ).toHaveCount(0);
  await shot(p, "before");
  await pause();
  await button(p, "研究者を追加").click();
  await expect(dialog.getByRole("textbox")).toBeFocused();
  await dialog.getByRole("textbox").fill(name);
  await shot(p, "add");
  await pause();
  await button(p, "追加してコードを発行").dblclick();
  await expect(dialog).toHaveAccessibleName("初回登録コード");
  assert.equal(creates, 1);
  assert.equal(issues, 1);
  await expect(dialog.locator("code")).toHaveCount(0);
  await shot(p, "issued");
  await pause();
  await close();
  await expect(row(p)).toContainText("招待中");
  await shot(p, "pending");
  await pause();
  Object.assign(selected(), {
    pendingInvitation: null,
    hasCredential: true,
    credentialGeneration: 1,
    lastUsedAt: at,
  });
  record(selected(), "ENROLL");
  await button(p, "更新").click();
  await expect(row(p)).toContainText("登録済み");
  await pause();
  await row(p).getByRole("button", { name: "利用を停止" }).click();
  await expect(dialog).toContainText(name);
  await shot(p, "suspend");
  await pause();
  await button(p, "利用を停止する").click();
  await pause();
  await close();
  await expect(row(p)).toContainText("利用停止中");
  await shot(p, "after");
  await pause();
  await button(p, "管理操作履歴").click();
  await expect(p.locator(".team-event")).toHaveCount(2);
  await button(p, "さらに表示").click();
  await expect(p.locator(".team-event")).toHaveCount(4);
  await shot(p, "audit");
  await pause();
  const movie = p.video();
  await p.close();
  if (out) {
    await movie!.saveAs(join(out, "researcher-management.webm"));
    await demo.close();
  }
  console.log("PASS management journey");

  const page = await open(admin),
    panel = page.getByRole("dialog");
  await page.goto(path);
  const within = (name: string) =>
    panel.getByRole("button", { name, exact: true });
  const act = (label: string) =>
    row(page).getByRole("button", { name: label, exact: true });
  async function dismiss() {
    await within("閉じる").click();
    await expect(button(page, "更新")).toBeEnabled();
  }
  await act("利用を再開").click();
  await within("利用を再開する").click();
  await dismiss();
  await act("初回登録コードを発行").click();
  lose = true;
  await within("コードを発行する").click();
  await expect(panel.getByRole("alert")).toContainText(
    "操作結果を確認できません",
  );
  await dismiss();
  await expect(row(page)).toContainText("招待中");
  assert.equal(issues, 2);
  await act("招待を取り消す").click();
  await within("招待を取り消す").click();
  await dismiss();
  await expect(row(page)).toContainText("未登録");
  Object.assign(selected(), { hasCredential: true, credentialGeneration: 4 });
  await button(page, "更新").click();
  await act("コードを再発行").click();
  stale = true;
  await within("コードを再発行する").click();
  await expect(panel.getByRole("alert")).toContainText(
    "登録状況が変わりました",
  );
  await dismiss();
  assert.equal(issues, 2);
  await act("コードを再発行").click();
  await within("コードを再発行する").click();
  await within("コードを表示").click();
  assert.ok((await panel.locator("code").innerText()) === latest);
  await dismiss();
  assert.ok(
    !(await page.evaluate(
      (code) =>
        [
          location.href,
          document.body.innerText,
          JSON.stringify(sessionStorage),
          JSON.stringify(localStorage),
        ].some((v) => v.includes(code)),
      latest,
    )),
  );
  await button(page, "研究者を追加").click();
  await panel.getByRole("textbox").fill(name);
  await within("追加してコードを発行").click();
  await expect(panel.getByRole("alert")).toContainText("使用中");
  await page.keyboard.press("Escape");
  await expect(button(page, "研究者を追加")).toBeFocused();
  failLoad = true;
  await button(page, "更新").click();
  await expect(page.getByRole("alert")).toContainText("通信状態");
  await expect(button(page, "研究者を追加")).toBeDisabled();
  await button(page, "更新").click();
  await expect(button(page, "研究者を追加")).toBeEnabled();
  console.log(
    "PASS suspension, invitation recovery, cancellation, stale state, reissue, duplicate, reload",
  );

  members.push(
    { ...member("国語チーム " + "a".repeat(73)), hasCredential: true },
    { ...member("数学チーム"), status: "SUSPENDED" },
  );
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(4);
  for (const width of [320, 390, 768, 1024, 1280, 1366, 1440]) {
    for (const zoom of [1, 1.25, 1.5, 2]) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 768 });
      await settings.evaluate(
        (value) =>
          (globalThis as any).chrome.settingsPrivate.setDefaultZoom(value),
        zoom,
      );
      await page.bringToFront();
      await page.waitForFunction(
        (n) => Math.abs(devicePixelRatio - n) < 0.02,
        zoom,
      );
      await page.evaluate(() => scrollTo(0, 0));
      await geometry(page, ".team-page");
      await button(page, "研究者を追加").click();
      await expect(panel.getByRole("textbox")).toBeFocused();
      await panel.getByRole("textbox").fill("理科チーム");
      await geometry(page, ".team-dialog");
      const save =
        (width === 320 && zoom === 2) ||
        (width === 1366 && zoom === 1) ||
        (width === 768 && zoom === 1.5);
      if (save) await shot(page, "form-" + width + "-" + zoom);
      await within("キャンセル").click();
      await expect(button(page, "研究者を追加")).toBeFocused();
      await act("利用を停止").click();
      await geometry(page, ".team-dialog");
      await within("利用を停止する").click({ trial: true });
      if (save) await shot(page, "dialog-" + width + "-" + zoom);
      await page.keyboard.press("Escape");
      await expect(act("利用を停止")).toBeFocused();
      const inner = await page.evaluate(() => innerWidth);
      rows.push([width, zoom, inner, "PASS", "PASS", "PASS", "PASS"].join(","));
      console.log("PASS layout", width, zoom);
    }
  }
  assert.equal(rows.length, 28);
  if (out)
    await writeFile(
      join(out, "layout.csv"),
      "width,zoom,css_width,list,add,confirm,focus\n" + rows.join("\n") + "\n",
    );
  await settings.evaluate(() =>
    (globalThis as any).chrome.settingsPrivate.setDefaultZoom(1),
  );
  await page.close();

  const other = await open(collaborator);
  await expect(other.getByRole("link", { name: "研究者管理" })).toHaveCount(0);
  await shot(other, "collaborator-home", true);
  for (const url of [
    path,
    "/research/experiment-runs/passkey-registration",
    "/research/experiment-runs/deletion-results",
  ]) {
    await other.goto(url);
    await expect(
      other.getByRole("heading", { name: "主管理者専用のページです" }),
    ).toBeVisible();
    await expect(
      other.getByRole("link", { name: "トップへ戻る" }),
    ).toBeVisible();
  }
  unavailable = true;
  await other.goto("/research/experiment-runs");
  await expect(
    other.getByRole("heading", { name: "研究者の登録状況を確認できません" }),
  ).toBeVisible();
  const runsHeading = other.getByRole("heading", {
    name: "実施管理 / 実施一覧",
    exact: true,
    level: 1,
  });
  await expect(runsHeading).toHaveCount(0);
  unavailable = false;
  await button(other, "再確認").click();
  await expect(runsHeading).toBeVisible();
  await expect(
    other.getByRole("navigation", { name: "研究者メニュー", exact: true })
      .getByRole("link", { name: "実施一覧", exact: true }),
  ).toHaveAttribute("aria-current", "location");
  await expect(
    other.getByRole("link", { name: /削除結果|パスキー/ }),
  ).toHaveCount(0);
  await other.goto("/sessions/" + owner.id);
  await expect(other.getByText(/参加者に代わって活動/)).toBeVisible();
  await expect(
    other.getByRole("button", { name: "セッションを開始" }),
  ).toHaveCount(0);
  await other.goto("/research/goal-maps");
  await expect(other.getByRole("link", { name: /編集する/ })).toBeVisible();
  await expect(
    other.getByRole("button", { name: /下書きを削除|削除できるか確認/ }),
  ).toHaveCount(0);
  const tab2 = await open(collaborator);
  suspended = true;
  await other.getByRole("button", { name: "再読み込み" }).click();
  await expect(other.locator("#home-access-code")).toBeVisible();
  await tab2.bringToFront();
  await tab2.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(tab2.locator("#home-access-code")).toBeVisible();
  await expect(tab2.getByRole("alert")).toContainText("主管理者に確認");
  for (const tab of [other, tab2])
    assert.equal(
      await tab.evaluate(() => sessionStorage.getItem("stage1-access-token")),
      null,
    );
  console.log("PASS collaborator restrictions and revocation across tabs");
  assert.deepEqual(errors, []);
  console.log(
    "PASS team management",
    rows.length,
    "layouts",
    Date.now() - started,
    "ms",
  );
} finally {
  await context.close();
  await server.close();
}
