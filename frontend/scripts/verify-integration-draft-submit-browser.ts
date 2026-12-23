// TEST ONLY. Browser-routed synthetic API, with actual pointer operations.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  chromium,
  expect,
  type Page,
  type Locator,
  type Route,
} from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture } from "./link-label-placement-fixture";
import { dragKitPart } from "./kit-drawer-drop-check";

const output = process.env.INTEGRATION_DRAFT_OUTPUT;
assert.ok(output && isAbsolute(output));
await mkdir(output);
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const site = await createServer({
  cacheDir: join(output, "cache"),
  server: { host: "127.0.0.1", port: 0 },
});
const rows: Record<string, unknown>[] = [];
async function point(locator: Locator) {
  const r = await locator.boundingBox();
  assert.ok(r);
  const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  assert.ok(
    await locator.evaluate(
      (el, p) => el.contains(document.elementFromPoint(p.x, p.y)),
      p,
    ),
    "pointer target must be exposed",
  );
  return p;
}
async function dragEndpoint(page: Page, handle: Locator, node: Locator) {
  const start = await point(handle);
  const end = await point(node);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await site.listen();
  browser = await chromium.launch({ channel: "chromium" });
  selectFixture("focused");
  for (const kind of ["normal", "rehearsal"] as const) {
    const context = await browser.newContext({
      viewport: { width: 1366, height: 900 },
      locale: "ja-JP",
    });
    try {
      const page = await context.newPage();
      const fixture = await setup(
        page,
        site.resolvedUrls!.local[0]!,
        "INTEGRATION",
        5,
        false,
        undefined,
        false,
        false,
        kind,
      );
      const map = fixture.map,
        linkBefore = structuredClone(map.links),
        conceptsBefore = structuredClone(map.concepts);
      let dialogs = 0,
        submits = 0,
        commits = 0,
        imports = 0,
        cancellations = 0;
      const submitKeys: string[] = [];
      let approve = false,
        pending: Route | null = null;
      page.on("dialog", async (dialog) => {
        dialogs++;
        if (approve) await dialog.accept();
        else await dialog.dismiss();
      });
      await page.route("**/api/maps/*/kit-links/*/import", (route) => {
        imports++;
        pending = route;
      });
      await page.route("**/api/maps/*/operation-cancellations/*", (route) => {
        cancellations++;
        return route.fulfill({ json: { logSaved: true } });
      });
      await page.route("**/api/maps/*/submit", async (route) => {
        submits++;
        const key = route.request().headers()["idempotency-key"];
        assert.ok(key);
        submitKeys.push(key);
        if (map.status !== "SUBMITTED") {
          commits++;
          map.status = "SUBMITTED";
          map.submittedAt = new Date().toISOString();
        } else
          assert.equal(
            key,
            submitKeys[0],
            "lost response must replay the same operation",
          );
        // A real request may be committed even if its response never reaches the client.
        if (kind === "rehearsal") await route.abort("failed");
        else
          await route.fulfill({
            json: {
              id: map.id,
              type: map.type,
              status: map.status,
              submittedAt: map.submittedAt,
              logSaved: true,
            },
          });
      });
      const canvas = await fixture.open();
      const board = page.locator(".learner-board:visible");
      const submit = board.getByRole("button", {
        name: "最終提出",
        exact: true,
      });
      const draft = canvas.locator(".link-connector.is-temporary");
      const material = board.locator("[data-opens=materials]");
      const warning = board.locator(".map-editor-unconnected-link-warning");
      const capture = async (state: string, blocked: boolean) => {
        const enabled = await submit.isEnabled();
        const prevDialogs = dialogs,
          prevSubmits = submits;
        if (blocked) {
          const p = await point(submit);
          await page.mouse.click(p.x, p.y);
          await page.evaluate(
            () =>
              new Promise<void>((done) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => done()),
                ),
              ),
          );
        }
        rows.push({
          kind,
          state,
          enabled,
          dialogs: dialogs - prevDialogs,
          requests: submits - prevSubmits,
          imports,
          cancellations,
          storedLinks: map.links.length,
        });
        await writeFile(
          join(output, "results.json"),
          JSON.stringify(rows, null, 2),
        );
        await page.screenshot({
          path: join(output, kind + "-" + state + ".png"),
        });
        if (blocked) {
          assert.equal(
            enabled,
            false,
            kind + " " + state + ": manual submit must be disabled",
          );
          assert.equal(dialogs, prevDialogs, "no confirmation");
          assert.equal(submits, prevSubmits, "no submit request");
          await expect(warning).toBeVisible();
        } else await expect(submit).toBeEnabled();
      };
      const add = async () => {
        if ((await material.getAttribute("aria-expanded")) !== "true")
          await material.click();
        const tab = board.getByRole("button", {
          name: "キット一覧",
          exact: true,
        });
        if (await tab.isVisible()) await tab.click();
        const part = board
          .locator(".kit-palette-part.is-link:not(:disabled)")
          .first();
        await expect(part).toBeVisible();
        const drop = { x: 550, y: 460 };
        assert.ok(
          await canvas.evaluate(
            (el, p) => el.contains(document.elementFromPoint(p.x, p.y)),
            drop,
          ),
        );
        await dragKitPart(page, part, drop);
        await expect(draft).toHaveCount(1);
        if ((await material.getAttribute("aria-expanded")) === "true")
          await material.click();
      };
      const cancel = async () => {
        await draft.locator(".temporary-connector-cancel").click();
        await expect(draft).toHaveCount(0);
        assert.deepEqual(map.links, linkBefore);
        assert.equal(map.kitLinks[0].used, false);
      };
      const nodes = canvas.locator(".concept-node");
      await capture("01-none", false);
      await add();
      await capture("02-unconnected", true);
      await dragEndpoint(page, draft.locator(".is-source"), nodes.first());
      await expect(draft.locator(".is-source")).toHaveClass(/is-connected/);
      await capture("03-source-only", true);
      await cancel();
      await capture("07-source-cancel", false);
      await add();
      await dragEndpoint(page, draft.locator(".is-target"), nodes.nth(2));
      await expect(draft.locator(".is-target")).toHaveClass(/is-connected/);
      await capture("04-target-only", true);
      await cancel();
      await capture("07-target-cancel", false);
      await add();
      await dragEndpoint(page, draft.locator(".is-source"), nodes.first());
      await expect(draft.locator(".is-source")).toHaveClass(/is-connected/);
      await dragEndpoint(page, draft.locator(".is-target"), nodes.nth(2));
      await expect.poll(() => imports).toBe(1);
      await expect(draft).toHaveClass(/is-saving/);
      await capture("05-saving", true);
      assert.ok(pending);
      await (pending as Route).fulfill({
        status: 503,
        json: { message: "人工の保存失敗" },
      });
      await expect(draft.locator(".temporary-connector-error")).toBeVisible();
      await capture("08-save-failed", true);
      assert.deepEqual(map.links, linkBefore);
      await dragEndpoint(page, draft.locator(".is-target"), nodes.nth(2));
      await expect.poll(() => imports).toBe(2);
      assert.ok(pending);
      const body = (pending as Route).request().postDataJSON();
      assert.equal(body.sourceConceptId, map.concepts[0].id);
      assert.equal(body.targetConceptId, map.concepts[2].id);
      const created = {
        id: "00000000-0000-4000-8000-000000009001",
        mapId: map.id,
        kitLinkItemId: map.kitLinks[0].kitLinkItemId,
        label: map.kitLinks[0].label,
        sourceConceptId: body.sourceConceptId,
        targetConceptId: body.targetConceptId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      map.links.push(created);
      map.kitLinks[0].used = true;
      await (pending as Route).fulfill({ json: created });
      await expect(draft).toHaveCount(0);
      await capture("06-saved", false);
      assert.equal(map.links.length, linkBefore.length + 1);
      assert.deepEqual(map.concepts, conceptsBefore);
      approve = true;
      await submit.click();
      await expect.poll(() => submits).toBe(kind === "rehearsal" ? 2 : 1);
      assert.equal(commits, 1);
      assert.equal(new Set(submitKeys).size, 1);
      await expect(
        page.getByRole("button", { name: "最終提出", exact: true }),
      ).toHaveCount(0);
      assert.equal(map.status, "SUBMITTED");
      rows.push({
        kind,
        state: kind === "normal" ? "manual-commit" : "10-lost-ack-committed",
        submits,
        commits,
        dialogs,
        imports,
        cancellations,
        links: map.links.length,
        pass: true,
      });
      await page.screenshot({ path: join(output, kind + "-submitted.png") });
      await writeFile(
        join(output, "results.json"),
        JSON.stringify(rows, null, 2),
      );
    } finally {
      await context.close();
    }
  }
  const deadlineContext = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: "ja-JP",
  });
  try {
    const page = await deadlineContext.newPage();
    const fixture = await setup(
      page,
      site.resolvedUrls!.local[0]!,
      "INTEGRATION",
      5,
      false,
      undefined,
      false,
      false,
      "normal",
    );
    const { map } = fixture;
    const before = JSON.stringify({ concepts: map.concepts, links: map.links });
    let started = 0,
      auto = 0,
      manual = 0;
    const seconds = 12;
    await page.route("**/api/sessions/*/flow", (route) => {
      if (!started) started = Date.now();
      const deadline = started + seconds * 1000;
      const now = Date.now();
      if (now >= deadline && map.status === "DRAFT") {
        map.status = "SUBMITTED";
        map.submittedAt = new Date(deadline).toISOString();
        auto++;
      }
      const stage = {
        id: map.sessionStageId,
        sessionId: map.sessionId,
        mapId: map.id,
        stageType: "INTEGRATION_MAP",
        status: "IN_PROGRESS",
        orderIndex: 3,
        startedAt: new Date(started).toISOString(),
        completedAt: null,
      };
      return route.fulfill({
        json: {
          session: {
            id: map.sessionId,
            status: "IN_PROGRESS",
            protocolKey: "SBKB_INTEGRATION_V1",
            runKind: "normal",
            integrationDeadlineMode: "timed",
            groupActivitySeconds: seconds,
            integrationKitDisplayMode: "kb_and_kit",
            integrationNodeColorMode: "by_origin",
          },
          stages: [stage],
          currentStage: stage,
          nextStage: null,
          currentMapSubmitted: map.status === "SUBMITTED",
          currentMapAutoSubmittedAt: map.submittedAt,
          currentIntegrationMapExists: true,
          serverNow: new Date(now).toISOString(),
        },
      });
    });
    await page.route("**/api/maps/*/submit", (route) => {
      manual++;
      return route.fulfill({
        status: 409,
        json: { error: "unexpected_manual_submit" },
      });
    });
    const canvas = await fixture.open();
    const board = page.locator(".learner-board:visible");
    const material = board.locator("[data-opens=materials]");
    if ((await material.getAttribute("aria-expanded")) !== "true")
      await material.click();
    const tab = board.getByRole("button", { name: "キット一覧", exact: true });
    if (await tab.isVisible()) await tab.click();
    await dragKitPart(
      page,
      board.locator(".kit-palette-part.is-link:not(:disabled)").first(),
      { x: 550, y: 460 },
    );
    await expect(canvas.locator(".link-connector.is-temporary")).toHaveCount(1);
    await expect(
      board.getByRole("button", { name: "最終提出", exact: true }),
    ).toBeDisabled();
    await page.screenshot({ path: join(output, "deadline-before.png") });
    await expect.poll(() => auto, { timeout: seconds * 1000 + 20000 }).toBe(1);
    await expect(
      board.getByRole("button", { name: "最終提出", exact: true }),
    ).toHaveCount(0, { timeout: 15000 });
    assert.equal(manual, 0);
    assert.equal(
      JSON.stringify({ concepts: map.concepts, links: map.links }),
      before,
    );
    rows.push({
      kind: "normal",
      state: "09-deadline",
      auto,
      manual,
      storedGraphUnchanged: true,
      pass: true,
    });
    await page.screenshot({ path: join(output, "deadline-after.png") });
    await writeFile(
      join(output, "results.json"),
      JSON.stringify(rows, null, 2),
    );
  } finally {
    await deadlineContext.close();
  }
  console.log(
    "Integration draft manual submission: " +
      rows.length +
      " state records PASS",
  );
} finally {
  await browser?.close();
  await site.close();
}
