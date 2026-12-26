import { checkLinkEndpoints } from "./check-link-endpoints";
// TEST ONLY: real mouse and CDP touch input at the narrowest supported viewport.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  chromium,
  expect,
  type Locator,
  type Page,
  type CDPSession,
} from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture } from "./link-label-placement-fixture";
import { dragKitPart } from "./kit-drawer-drop-check";

const output = process.env.BOARD_NARROW_DRAFT_OUTPUT;
assert.ok(output && isAbsolute(output));
await mkdir(output);
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const site = await createServer({
  cacheDir: join(output, "cache"),
  server: { host: "127.0.0.1", port: 0, strictPort: true },
});
type Point = { x: number; y: number };
type Settings = {
  chrome?: { settingsPrivate?: { setDefaultZoom: (value: number) => void } };
};
async function hitPoint(locator: Locator): Promise<Point | null> {
  return locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const cx = (rect.left + rect.right) / 2,
      cy = (rect.top + rect.bottom) / 2;
    const hit = (x: number, y: number) =>
      x >= 0 &&
      y >= 0 &&
      x < innerWidth &&
      y < innerHeight &&
      el.contains(document.elementFromPoint(x, y));
    if (hit(cx, cy)) return { x: cx, y: cy };
    for (
      let y = Math.max(0, rect.top + 1);
      y < Math.min(innerHeight, rect.bottom);
      y += 2
    )
      for (
        let x = Math.max(0, rect.left + 1);
        x < Math.min(innerWidth, rect.right);
        x += 2
      )
        if (hit(x, y)) return { x, y };
    return null;
  });
}
async function gesture(
  page: Page,
  cdp: CDPSession,
  input: "mouse" | "touch",
  from: Point,
  to: Point,
) {
  if (input === "mouse") {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 15 });
    await page.mouse.up();
    return;
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ ...from, id: 1 }],
  });
  try {
    for (let i = 1; i <= 15; i++)
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          {
            x: from.x + ((to.x - from.x) * i) / 15,
            y: from.y + ((to.y - from.y) * i) / 15,
            id: 1,
          },
        ],
      });
  } finally {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  }
}
const rows: object[] = [];
try {
  await site.listen();
  selectFixture("focused");
  const origin = site.resolvedUrls!.local[0]!;
  for (const input of ["mouse", "touch"] as const) {
    const context = await chromium.launchPersistentContext(
      join(output, "profile-" + input),
      {
        channel: "chromium",
        headless: true,
        hasTouch: input === "touch",
        viewport: { width: 1366, height: 768 },
      },
    );
    try {
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === new URL(origin).origin
          ? route.continue()
          : route.abort(),
      );
      const settings = context.pages()[0] ?? (await context.newPage());
      await settings.goto("chrome://settings/appearance");
      await settings.waitForFunction(
        () =>
          typeof (globalThis as unknown as Settings).chrome?.settingsPrivate
            ?.setDefaultZoom === "function",
      );
      for (const width of [390, 320])
        for (const run of ["normal", "rehearsal"] as const)
          for (const operation of ["connect", "cancel"] as const) {
            const page = await context.newPage();
            const cdp = await context.newCDPSession(page);
            const name = [width, run, input, operation].join("-");
            try {
              const zoom = async (w: number, factor: number) => {
                await page.setViewportSize({ width: w, height: 768 });
                await settings.evaluate(
                  (value) =>
                    (
                      globalThis as unknown as Settings
                    ).chrome!.settingsPrivate!.setDefaultZoom(value),
                  factor,
                );
                await page.bringToFront();
                await page.waitForFunction(
                  ({ w, factor }) =>
                    Math.abs(innerWidth - w / factor) < 1.1 &&
                    Math.abs(devicePixelRatio - factor) < 0.03,
                  { w, factor },
                );
              };
              const act = async (locator: Locator) =>
                input === "touch" ? locator.tap() : locator.click();
              await zoom(1366, 1);
              const fixture = await setup(
                page,
                origin,
                "INTEGRATION",
                5,
                false,
                undefined,
                false,
                false,
                run,
              );
              const map = fixture.map;
              let imports = 0,
                cancels = 0;
              await page.route(
                "**/api/maps/*/operation-cancellations/*",
                (route) => {
                  cancels++;
                  return route.fulfill({ json: { logSaved: true } });
                },
              );
              await page.route("**/api/maps/*/kit-links/*/import", (route) => {
                imports++;
                const body = route.request().postDataJSON();
                assert.notEqual(body.sourceConceptId, body.targetConceptId);
                const link = {
                  id: "00000000-0000-4000-8000-000000009001",
                  mapId: map.id,
                  kitLinkItemId: map.kitLinks[0].kitLinkItemId,
                  label: map.kitLinks[0].label,
                  sourceConceptId: body.sourceConceptId,
                  targetConceptId: body.targetConceptId,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                };
                map.links.push(link);
                map.kitLinks[0].used = true;
                return route.fulfill({ json: link });
              });
              const canvas = await fixture.open(),
                board = page.locator(".learner-board:visible");
              const before = structuredClone(map);
              const material = board.locator("[data-opens=materials]");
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
              const point = { x: 550, y: 460 };
              assert.ok(
                await canvas.evaluate(
                  (el, p) => el.contains(document.elementFromPoint(p.x, p.y)),
                  point,
                ),
              );
              await dragKitPart(page, part, point);
              const draft = canvas.locator(".link-connector.is-temporary");
              await expect(draft).toHaveCount(1);
              if ((await material.getAttribute("aria-expanded")) === "true")
                await material.click();
              await zoom(width, 2);
              await act(
                board.getByRole("button", { name: "全体表示", exact: true }),
              );
              const currentZoom = board.getByLabel("現在の倍率");
              const scale = (await currentZoom.innerText()).trim();
              assert.ok(parseInt(scale) < 50);
              await checkLinkEndpoints(draft, true);
              await expect(
                board.getByRole("button", { name: "最終提出", exact: true }),
              ).toBeDisabled();
              assert.deepEqual(map, before);
              assert.equal(imports + cancels, 0);
              const endpoints: string[] = [];
              for (const side of operation === "connect"
                ? [".is-source", ".is-target"]
                : [".is-source"]) {
                const handle = await hitPoint(draft.locator(side));
                assert.ok(handle, "exposed " + side);
                const nodes = canvas.locator(".concept-node");
                let target: Point | null = null,
                  id: string | null = null;
                for (const node of await nodes.all()) {
                  id = await node.getAttribute("data-concept-id");
                  if (!id || endpoints.includes(id)) continue;
                  target = await hitPoint(node);
                  if (target) break;
                }
                assert.ok(target && id, "distinct exposed concept");
                await gesture(page, cdp, input, handle, target);
                endpoints.push(id);
                if (side === ".is-source") {
                  await expect(draft.locator(side)).toHaveClass(/is-connected/);
                  await checkLinkEndpoints(draft, true);
                } else await expect(draft).toHaveCount(0);
              }
              if (operation === "cancel") {
                await act(draft.locator(".temporary-connector-cancel"));
                await expect(draft).toHaveCount(0);
                await expect.poll(() => cancels).toBe(1);
                assert.equal(imports, 0);
                assert.deepEqual(map, before);
              } else {
                await expect.poll(() => imports).toBe(1);
                assert.equal(cancels, 0);
                assert.equal(map.links.length, before.links.length + 1);
                assert.deepEqual(map.links.slice(0, -1), before.links);
                assert.deepEqual(map.concepts, before.concepts);
                const link = map.links.at(-1)!;
                assert.deepEqual(
                  [link.sourceConceptId, link.targetConceptId],
                  endpoints,
                );
              }
              assert.equal(
                (await currentZoom.innerText()).trim(),
                scale,
                "no accidental scale change",
              );
              await expect(
                board.getByRole("button", { name: "最終提出", exact: true }),
              ).toBeEnabled();
              await page.screenshot({ path: join(output, name + ".png") });
              rows.push({
                name,
                input,
                operation,
                scale,
                imports,
                cancels,
                pass: true,
              });
              console.log(name, "PASS");
            } finally {
              await cdp.detach();
              await page.close();
            }
          }
    } finally {
      await context.close();
    }
  }
  assert.equal(rows.length, 16);
} finally {
  await site.close();
  await writeFile(join(output, "results.json"), JSON.stringify(rows, null, 2));
}
