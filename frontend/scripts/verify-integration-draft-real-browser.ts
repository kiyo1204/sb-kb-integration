// TEST ONLY: real API through a loopback Vite preview. Only injected transport failures are simulated.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, expect, type Locator, type Route } from "playwright/test";
import { preview } from "vite";
import { dragKitPart } from "./kit-drawer-drop-check";

type Fixture = {
  caseId: string;
  code: string;
  headers: Record<string, string>;
  mapId: string;
  sessionId: string;
  stageId: string;
  timed: boolean;
  sourceId: string;
  targetId: string;
};
const output = process.env.BOARD_REAL_OUTPUT,
  api = process.env.BOARD_REAL_API;
assert.ok(
  output &&
    isAbsolute(output) &&
    api &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(api),
);
assert.ok(!process.env.DATABASE_URL && process.send);
const send = (value: object) => process.send!(value);
const fixture = await new Promise<Fixture>((resolve) => {
  process.once("message", (message: { type: string; fixture: Fixture }) => {
    assert.equal(message.type, "fixture");
    resolve(message.fixture);
  });
  send({ type: "ready" });
});
await mkdir(output);
const site = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: api } } },
});
const browser = await chromium.launch({ channel: "chromium" });
const rows: object[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: "ja-JP",
  });
  await context.addInitScript((token) => {
    if (!sessionStorage.getItem("stage1-access-token"))
      sessionStorage.setItem("stage1-access-token", token);
  }, fixture.code);
  const page = await context.newPage();
  const headers = (route: Route) => ({
    ...route.request().headers(),
    ...Object.fromEntries(
      Object.entries(fixture.headers).map(([k, v]) => [k.toLowerCase(), v]),
    ),
  });
  await page.route("**/api/**", (route) =>
    route.continue({ headers: headers(route) }),
  );
  let dialogs = 0,
    manual = 0,
    imports = 0,
    cancelled = 0,
    commits = 0,
    completedResponses = 0;
  let pending: Route | undefined;
  const keys: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs++;
    await dialog.accept();
  });
  await page.route("**/api/maps/*/kit-links/*/import", (route) => {
    imports++;
    pending = route;
  });
  await page.route("**/api/maps/*/submit", async (route) => {
    manual++;
    assert.ok(!fixture.timed);
    const key = route.request().headers()["idempotency-key"];
    assert.ok(key);
    keys.push(key);
    const response = await route.fetch({
      headers: headers(route),
      maxRetries: 0,
    });
    if (manual === 1) {
      assert.ok(
        response.ok(),
        "real initial submit response " + response.status(),
      );
      commits++;
      if (fixture.caseId === "rehearsal") {
        await route.abort("failed");
        return;
      }
    } else {
      assert.equal(fixture.caseId, "rehearsal");
      assert.equal(manual, 2);
      assert.equal(response.status(), 409);
      const body = await response.json();
      assert.equal(body.error, "operation_already_committed");
    }
    await route.fulfill({ response });
    completedResponses++;
  });
  const board = page.locator(".learner-board:visible");
  const submit = board.getByRole("button", { name: "最終提出", exact: true });
  const draft = board.locator(".link-connector.is-temporary");
  const material = board.locator("[data-opens=materials]");
  const origin = site.resolvedUrls!.local[0]!;
  await page.goto(origin.replace(/\/$/, "") + "/maps/" + fixture.mapId);
  await expect(submit).toBeEnabled();
  const checkpoint = async (
    state: string,
    links = 0,
    submitted = false,
    automatic = false,
  ) => {
    const ack = new Promise<void>((resolve, reject) =>
      process.once("message", (m: { type: string }) =>
        m.type === "ack"
          ? resolve()
          : reject(new Error("database audit failed")),
      ),
    );
    send({
      type: "audit",
      state,
      links,
      cancelled,
      submitted,
      automatic,
      endpoints: [fixture.sourceId, fixture.targetId],
    });
    await ack;
    rows.push({
      state,
      links,
      cancelled,
      submitted,
      automatic,
      manual,
      imports,
      dialogs,
      commits,
    });
    await writeFile(
      join(output, "browser-results.json"),
      JSON.stringify(rows, null, 2),
    );
    await page.screenshot({ path: join(output, state + ".png") });
  };
  const point = async (locator: Locator) => {
    const r = await locator.boundingBox();
    assert.ok(r);
    const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    assert.ok(
      await locator.evaluate(
        (el, p) => el.contains(document.elementFromPoint(p.x, p.y)),
        p,
      ),
      "pointer target exposed at " + p.x + "," + p.y,
    );
    return p;
  };
  const drag = async (which: string, id: string) => {
    const start = await point(draft.locator(which)),
      end = await point(
        board.locator('[data-concept-id="' + id + '"]').first(),
      );
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await page.mouse.up();
  };
  const add = async () => {
    if ((await material.getAttribute("aria-expanded")) !== "true")
      await material.click();
    const tab = board.getByRole("button", { name: "キット一覧", exact: true });
    if (await tab.isVisible()) await tab.click();
    const part = board
      .locator(".kit-palette-part.is-link:not(:disabled)")
      .first();
    await expect(part).toBeVisible();
    const drop = { x: 550, y: 460 };
    await dragKitPart(page, part, drop);
    await expect(draft).toHaveCount(1);
    if ((await material.getAttribute("aria-expanded")) === "true")
      await material.click();
  };
  const block = async (state: string) => {
    await expect(submit).toBeDisabled();
    const before = [dialogs, manual];
    const p = await point(submit);
    await page.mouse.click(p.x, p.y);
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    assert.deepEqual([dialogs, manual], before);
    await checkpoint(state);
  };
  const cancel = async () => {
    const response = page.waitForResponse((r) =>
      r.url().includes("/operation-cancellations/IMPORT_KIT_LINK"),
    );
    await draft.locator(".temporary-connector-cancel").click();
    assert.ok((await response).ok());
    cancelled++;
    await expect(draft).toHaveCount(0);
    await expect(submit).toBeEnabled();
  };
  await checkpoint("01-none");
  await add();
  await block("02-unconnected");
  if (fixture.timed) {
    await expect(submit).toHaveCount(0, { timeout: 45000 });
    assert.equal(manual, 0);
    await checkpoint("09-deadline", 0, true, true);
  } else {
    await drag(".is-source", fixture.sourceId);
    await expect(draft.locator(".is-source")).toHaveClass(/is-connected/);
    await block("03-source-only");
    await cancel();
    await checkpoint("07-source-cancel");
    await add();
    await drag(".is-target", fixture.targetId);
    await expect(draft.locator(".is-target")).toHaveClass(/is-connected/);
    await block("04-target-only");
    await cancel();
    await checkpoint("07-target-cancel");
    await add();
    await drag(".is-source", fixture.sourceId);
    await expect(draft.locator(".is-source")).toHaveClass(/is-connected/);
    await drag(".is-target", fixture.targetId);
    await expect.poll(() => imports).toBe(1);
    await expect(draft).toHaveClass(/is-saving/);
    await block("05-saving");
    assert.ok(pending);
    await (pending as Route).fulfill({
      status: 503,
      json: { message: "TEST ONLY transport failure" },
    });
    await expect(draft.locator(".temporary-connector-error")).toBeVisible();
    await block("08-save-failed");
    await drag(".is-target", fixture.targetId);
    await expect.poll(() => imports).toBe(2);
    assert.ok(pending);
    const route = pending as Route;
    const body = route.request().postDataJSON();
    assert.equal(body.sourceConceptId, fixture.sourceId);
    assert.equal(body.targetConceptId, fixture.targetId);
    const response = await route.fetch({
      headers: headers(route),
      maxRetries: 0,
    });
    assert.ok(response.ok(), "real import " + response.status());
    await route.fulfill({ response });
    await expect(draft).toHaveCount(0);
    await expect(submit).toBeEnabled();
    await checkpoint("06-saved", 1);
    // Display changes and reload must leave saved rows and operation counts untouched.
    await material.click();
    await material.click();
    await page.reload();
    await expect(submit).toBeEnabled();
    await checkpoint("06-reloaded", 1);
    await submit.click();
    await expect
      .poll(() => manual)
      .toBe(fixture.caseId === "rehearsal" ? 2 : 1);
    await expect.poll(() => completedResponses).toBe(1);
    await expect(submit).toHaveCount(0);
    assert.equal(new Set(keys).size, 1);
    assert.equal(commits, 1);
    await checkpoint(
      fixture.caseId === "rehearsal"
        ? "10-lost-ack-recovered"
        : "manual-commit",
      1,
      true,
    );
  }
  console.log("Real API browser state checks: " + rows.length);
  await context.close();
} finally {
  await browser.close();
  await new Promise<void>((resolve, reject) =>
    site.httpServer.close((error) => (error ? reject(error) : resolve())),
  );
  process.disconnect?.();
}
