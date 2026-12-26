import { checkLinkEndpoints } from "./check-link-endpoints";
// Synthetic API responses exercise the real shared Map editor; no database is used.
import assert from "node:assert/strict";
import { chromium, type Locator, type Page } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? "msedge",
  headless: true,
});
const dir =
  process.env.LINK_DIRECTION_SCREENSHOTS ??
  await mkdtemp(join(tmpdir(), "sbkb-link-direction-"));
await mkdir(dir, { recursive: true });
const id = (n: number) =>
  `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const viewportWidth = Number(process.env.LINK_DIRECTION_VIEWPORT_WIDTH ?? "1440");

async function dropKitPart(page: Page, part: Locator, horizontal: number, description: string) {
  await part.scrollIntoViewIfNeeded();
  const source = await part.boundingBox();
  assert.ok(source, `${description}: Kit part must be visible`);
  const from = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const canvas = page.locator(".concept-canvas");
  const geometry = await canvas.evaluateHandle((element, horizontal) => {
    const frame = element.closest<HTMLElement>(".concept-canvas-viewport")!;
    const bounds = element.getBoundingClientRect();
    const viewport = frame.getBoundingClientRect();
    const left = Math.max(0, bounds.left, viewport.left + frame.clientLeft);
    const top = Math.max(0, bounds.top, viewport.top + frame.clientTop);
    const right = Math.min(innerWidth, bounds.right, viewport.left + frame.clientLeft + frame.clientWidth);
    const bottom = Math.min(innerHeight, bounds.bottom, viewport.top + frame.clientTop + frame.clientHeight);
    const points = [horizontal, 0.7, 0.15].map(fraction => ({
      x: Math.round(left + (right - left) * fraction),
      y: Math.round((top + bottom) / 2),
    }));
    const point = right - left > 16 && bottom - top > 16
      ? points.find(({ x, y }) => document.elementFromPoint(x, y) === element) ?? null
      : null;
    const state = {
      paletteHeight: document.querySelector(".is-kb-palette")!.getBoundingClientRect().height,
      frame: viewport.toJSON(),
      canvas: bounds.toJSON(),
      visible: { left, top, right, bottom },
      scroll: { page: [scrollX, scrollY], canvas: [frame.scrollLeft, frame.scrollTop] },
      zoom: getComputedStyle(element).zoom,
      point,
      drop: null as { x: number; y: number } | null,
    };
    element.addEventListener("drop", (event) => {
      const pointer = event as DragEvent;
      state.drop = { x: pointer.clientX, y: pointer.clientY };
    }, { capture: true, once: true });
    return state;
  }, horizontal);
  const before = await geometry.jsonValue();
  assert.ok(before.point, `${description}: no exposed canvas drop target: ${JSON.stringify(before)}`);
  const point = before.point;
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(point.x - 4, point.y - 3, { steps: 12 });
  await page.mouse.move(point.x, point.y);
  await page.mouse.up();

  const after = await geometry.jsonValue();
  await geometry.dispose();
  console.log(JSON.stringify({ check: "kb-direction-drop", description, width: viewportWidth, from, ...after }));
  assert.deepEqual(after.drop, point, `${description}: the native drop must reach the canvas at the chosen point`);
}

async function drag(page: Page, handle: string, concept: string) {
  const fit = page.getByRole("button", { name: "全体表示", exact: true });
  if (await fit.count()) await fit.click();
  const hnd = page.locator(handle),
    target = page.locator('[data-concept-id="' + concept + '"]');
  await hnd.scrollIntoViewIfNeeded();
  const h = await hnd.boundingBox();
  assert.ok(h);
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await target.scrollIntoViewIfNeeded();
  const c = await target.boundingBox();
  assert.ok(c);
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 10 });
}
try {
  for (const [type, protocol] of [
    ["PRIOR", "SBKB_INTEGRATION_V1"],
    ["KB", "SBKB_INTEGRATION_V1"],
    ["INTEGRATION", "SBKB_INTEGRATION_V1"],
    ["PRIOR", "STAGE1_4"],
    ["KB", "STAGE1_5"],
    ["INTEGRATION", "STAGE1_6"],
  ]) {
    const map = {
      id: id(1),
      type,
      status: "DRAFT",
      title: "MOCK direction",
      basedOnMapId: null,
      kitDefinitionId: id(9),
      kitDefinitionName: "MOCK Kit",
      sessionStageId: null,
      sessionId: null,
      sessionProtocolKey: protocol,
      submittedAt: null,
      concepts: [2, 3, 4].map((n, i) => ({
        id: id(n),
        mapId: id(1),
        label: `MOCK Concept ${n}`,
        positionX: 80 + i * 310,
        positionY: 650,
        mergedIntoConceptId: null,
      })),
      links: [] as Array<Record<string, unknown>>,
      kitConcepts: [20, 21, 22, 23, 24, 25].map((n) => ({
        kitConceptItemId: id(n),
        label: "MOCK spare",
        imported: false,
      })),
      kitLinks: [8, 18].map((n) => ({
        kitLinkItemId: id(n),
        label: "MOCK relation",
        used: false,
      })),
      availableKitDefinitions: [],
    };
    let creates = 0,
      reconnects = 0,
      conceptCreates = 0,
      rejectConcept = false;
    const page = await browser.newPage({
      viewport: { width: viewportWidth, height: 1000 },
    });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() =>
      sessionStorage.setItem(
        "stage1-access-token",
        "mock-only-browser-fixture-not-a-real-code",
      ),
    );
    let rejectDelete = false;
    let deletes = 0;
    await page.route("**/api/**", async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      if (req.method() === "DELETE") {
        deletes++;
        if (rejectDelete)
          return route.fulfill({
            status: 503,
            json: { message: "synthetic delete failure" },
          });
        if (type !== "KB")
          map.concepts = map.concepts.filter((c) => c.id !== id(2));
        map.links = [];
        map.kitLinks[0].used = false;
        return route.fulfill({ json: { id: type === "KB" ? id(7) : id(2) } });
      }
      if (path === "/api/me")
        return route.fulfill({ json: { role: "researcher" } });
      if (path === "/api/maps/" + id(999))
        return route.fulfill({
          json: {
            ...map,
            id: id(999),
            links: [],
            concepts: map.concepts.map((c) => ({ ...c, mapId: id(999) })),
            kitConcepts: [],
            kitLinks: [],
          },
        });
      if (path === `/api/maps/${id(1)}`) return route.fulfill({ json: map });
      if (path.endsWith("/access"))
        return route.fulfill({
          json: {
            allowed: true,
            serverNow: new Date().toISOString(),
            expiresAt: null,
          },
        });
      if (path.endsWith("/undo-redo"))
        return route.fulfill({
          json: {
            status: "AVAILABLE",
            canUndo: false,
            canRedo: false,
            sequenceNumber: creates + reconnects,
          },
        });
      const part = map.kitConcepts.find((p) =>
        path.endsWith("/kit-concepts/" + p.kitConceptItemId + "/import"),
      );
      if (req.method() === "POST" && part) {
        const now = new Date().toISOString();
        const saved = {
          id: id(100 + ++conceptCreates),
          mapId: id(1),
          label: part.label,
          ...req.postDataJSON(),
          createdAt: now,
          updatedAt: now,
          mergedIntoConceptId: null,
        };
        part.imported = true;
        map.concepts.push(saved);
        return route.fulfill({ status: 201, json: saved });
      }
      if (req.method() === "POST" && path.endsWith("/concepts")) {
        if (rejectConcept)
          return route.fulfill({
            status: 503,
            json: { message: "synthetic concept save failure" },
          });
        const now = new Date().toISOString();
        const saved = {
          id: id(100 + ++conceptCreates),
          mapId: id(1),
          ...req.postDataJSON(),
          createdAt: now,
          updatedAt: now,
          mergedIntoConceptId: null,
        };
        map.concepts.push(saved);
        return route.fulfill({ status: 201, json: saved });
      }
      if (
        req.method() === "POST" &&
        (path.endsWith("/links") || path.endsWith(`/kit-links/${id(8)}`))
      ) {
        const body = req.postDataJSON();
        creates++;
        const saved = {
          id: id(7),
          mapId: id(1),
          label: "MOCK relation",
          kitLinkItemId: type === "KB" ? id(8) : null,
          ...body,
          createdAt: new Date().toISOString(),
        };
        map.links.push(saved);
        map.kitLinks[0].used = true;
        return route.fulfill({ status: 201, json: saved });
      }
      const movedConcept = map.concepts.find((concept) => path === `/api/concepts/${concept.id}/position`);
      if (req.method() === "PATCH" && movedConcept) {
        const { positionX, positionY } = req.postDataJSON();
        Object.assign(movedConcept, { positionX, positionY });
        return route.fulfill({ json: movedConcept });
      }
      if (path.endsWith("/position")) {
        Object.assign(map.links[0], req.postDataJSON());
        return route.fulfill({
          json: { id: id(7), mapId: id(1), ...req.postDataJSON() },
        });
      }
      if (path.endsWith("/reconnect")) {
        reconnects++;
        Object.assign(map.links[0], req.postDataJSON());
        return route.fulfill({
          json: { ...map.links[0], updatedAt: new Date().toISOString() },
        });
      }
      return route.fulfill({ status: 404, json: { error: "mock_not_found" } });
    });
    await page.goto(vite.resolvedUrls!.local[0] + "maps/" + id(1), { timeout: 30_000 });
    if (type === "KB") {
      const palette = page.locator(".is-kb-palette");
      const conceptList = palette.getByRole("list", { name: "概念パレット" });
      const linkList = palette.getByRole("list", { name: "リンクパレット" });
      const search = palette.getByRole("searchbox");
      await search.fill("MOCK spare");
      assert.equal(await conceptList.getByRole("button").count(), 6);
      assert.equal(await linkList.getByRole("button").count(), 0);
      await search.fill("MOCK relation");
      assert.equal(await conceptList.getByRole("button").count(), 0);
      assert.equal(await linkList.getByRole("button").count(), 2);
      await search.clear();
    }
    async function add(partIndex = 0) {
      if (type === "KB") {
        const pending = page.locator(".concept-canvas .is-temporary");
        const count = await pending.count();
        const part = page.locator(".kit-palette-part.is-link:not(:disabled)").nth(partIndex);
        await dropKitPart(page, part, 0.36, `${protocol}: link ${partIndex + 1}`);
        await expect(pending).toHaveCount(count + 1);
      } else {
        await page
          .getByRole("button", { name: "＋ リンク", exact: true })
          .click();
        await page
          .getByLabel("リンク名", { exact: true })
          .fill("MOCK relation");
        await page
          .getByRole("button", { name: "接続を開始", exact: true })
          .click();
      }
      await page.locator(".is-temporary").first().waitFor();
      await expect(page.getByText(/中央を(?:ドラッグして)?配置し、両端を概念へ接続してください/)).toHaveCount(0);
    }
    async function checkNodeAddition() {
      const temporary = page.locator(".is-temporary").first();
      const state = () =>
        temporary.evaluate((el) => ({
          id: el.getAttribute("data-connector-id"),
          text: el.textContent,
          left: (el as HTMLElement).style.left,
          top: (el as HTMLElement).style.top,
          source: el
            .querySelector(".is-source")
            ?.classList.contains("is-connected"),
          target: el
            .querySelector(".is-target")
            ?.classList.contains("is-connected"),
        }));
      const before = await state();
      if (type === "KB") {
        const part = page
          .locator(".kit-palette-part.is-concept:not(:disabled)")
          .first();
        const imported = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().includes("/kit-concepts/"),
        );
        await dropKitPart(page, part, 0.22, `${protocol}: concept with pending link`);
        assert.equal((await imported).status(), 201);
        await page.waitForFunction(
          () => !document.body.textContent?.includes("を配置中"),
        );
        assert.deepEqual(
          await state(),
          before,
          "KB import retains pending connector",
        );
        return;
      }
      await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
      assert.equal(
        await temporary.count(),
        1,
        "opening concept drawer retains pending link",
      );
      await page
        .getByRole("button", { name: "キャンセル", exact: true })
        .last()
        .click();
      assert.deepEqual(await state(), before);
      await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
      await page.getByLabel("概念名", { exact: true }).fill("MOCK added");
      rejectConcept = true;
      await page
        .getByRole("button", { name: "概念を追加", exact: true })
        .click();
      await page
        .getByText("synthetic concept save failure", { exact: true })
        .waitFor();
      assert.deepEqual(
        await state(),
        before,
        "failed creation retains pending link",
      );
      rejectConcept = false;
      await page
        .getByRole("button", { name: "概念を追加", exact: true })
        .click();
      await page
        .locator(".map-editor-drawer-form")
        .waitFor({ state: "hidden" });
      assert.deepEqual(
        await state(),
        before,
        "node creation retains temporary ID, label, position and endpoint",
      );
    }
    await add();
    if (type === "KB") {
      await add(1);
      const pending = page.locator(".is-temporary");
      const read = () =>
        pending.evaluateAll((els) =>
          els.map((el) => ({
            id: el.getAttribute("data-connector-id"),
            text: el.textContent,
            left: (el as HTMLElement).style.left,
            top: (el as HTMLElement).style.top,
          })),
        );
      assert.equal(
        await pending.count(),
        2,
        "two distinct Kit parts create two pending links",
      );
      const before = await read();
      await checkNodeAddition();
      assert.deepEqual(
        await read(),
        before,
        "Kit node import retains both pending links",
      );
      await pending.last().locator(".temporary-connector-cancel").click();
    }
    await checkNodeAddition();
    await checkLinkEndpoints(page.locator(".is-temporary"));
    await drag(page, ".is-temporary .is-target", id(3));
    await page.mouse.up();
    await checkNodeAddition();
    await page.locator(".temporary-connector-cancel").click();
    assert.equal(creates, 0);
    await add();
    await drag(page, ".is-temporary .is-source", id(2));
    // Escape during a drag over a valid target must not commit on the following pointerup.
    await page.keyboard.press("Escape");
    if (process.env.LINK_DIRECTION_BASELINE) {
      console.log(
        JSON.stringify({
          baseline: true,
          escapeLeavesPreview:
            (await page
              .locator(".connection-preview-path[marker-mid]")
              .count()) === 1,
        }),
      );
      await page.mouse.up();
      await page.close();
      break;
    }
    assert.equal(
      await page.locator(".connection-preview-path[marker-mid]").count(),
      0,
    );
    await page.mouse.up();
    assert.equal(creates, 0);
    assert.equal(
      await page.locator(".is-temporary .is-source.is-connected").count(),
      0,
    );
    // Native pointercancel also leaves the temporary endpoint unchanged.
    await drag(page, ".is-temporary .is-source", id(2));
    await page.evaluate(() =>
      window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 })),
    );
    await page.mouse.up();
    assert.equal(creates, 0);
    for (const [end, n] of [
      ["source", 2],
      ["target", 3],
    ] as const) {
      await drag(page, `.is-temporary .is-${end}`, id(n));
      const preview = page.locator(".connection-preview-path[marker-mid]");
      assert.equal(await preview.count(), 1);
      assert.equal(
        await page.locator(".link-connector-handle.is-connecting").count(),
        1,
      );
      assert.equal(
        await page.locator(".concept-node.is-connection-target").count(),
        1,
      );
      const nums = (await preview.getAttribute("d"))!
        .match(/-?\d+(?:\.\d+)?/g)!
        .map(Number);
      const expected = await page
        .locator(`[data-concept-id="${id(n)}"]`)
        .evaluate((node) => {
          const canvas = node.closest(".concept-canvas") as HTMLElement;
          const bounds = canvas.getBoundingClientRect(),
            target = node.getBoundingClientRect();
          return [
            ((target.x + target.width / 2 - bounds.x) * canvas.offsetWidth) /
              bounds.width,
            ((target.y + target.height / 2 - bounds.y) * canvas.offsetHeight) /
              bounds.height,
          ];
        });
      const index = end === "source" ? 0 : 4;
      assert.ok(
        Math.abs(nums[index] - expected[0]) < 2 &&
          Math.abs(nums[index + 1] - expected[1]) < 2,
        "arrow runs from the source pointer to the relation, or from the relation to the target pointer, including leftward connections",
      );
      await page.screenshot({
        path: join(dir, `${type}-${protocol}-${end}.png`),
      });
      await page.mouse.up();
      if (end === "source") await checkNodeAddition();
    }
    await page.locator(".is-temporary").waitFor({ state: "detached" });
    assert.equal(creates, 1);
    assert.equal(map.links[0].sourceConceptId, id(2));
    assert.equal(map.links[0].targetConceptId, id(3));
    const saved = `[data-connector-id="${id(7)}"]`;
    const arrow = page.locator(".concept-edge-path[marker-end]");
    async function assertArrowAt(targetId: string) {
      const distance = await arrow.evaluate((element, conceptId) => {
        const path = element as SVGPathElement;
        const node = path.closest(".concept-canvas")!
          .querySelector(`.concept-node[data-concept-id="${CSS.escape(conceptId)}"]`)!;
        const rect = node.getBoundingClientRect();
        const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!);
        const dx = Math.max(rect.left - end.x, end.x - rect.right);
        const dy = Math.max(rect.top - end.y, end.y - rect.bottom);
        return dx <= 0 && dy <= 0 ? -Math.max(dx, dy) : Math.hypot(Math.max(0, dx), Math.max(0, dy));
      }, targetId);
      assert.ok(distance < 2, `${type}/${protocol}: arrow misses target ${targetId} by ${distance}px`);
    }
    await checkLinkEndpoints(page.locator(saved));
    await assertArrowAt(id(3));
    await drag(page, `${saved} .is-target`, id(4));
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(reconnects, 0);
    assert.equal(map.links[0].targetConceptId, id(3));
    const changed = page.waitForResponse((r) =>
      new URL(r.url()).pathname.endsWith("/reconnect"),
    );
    await drag(page, `${saved} .is-target`, id(4));
    await page.mouse.up();
    assert.equal((await changed).status(), 200);
    assert.equal(reconnects, 1);
    await page.reload();
    await page.locator(saved).waitFor();
    assert.equal(map.links[0].sourceConceptId, id(2));
    assert.equal(map.links[0].targetConceptId, id(4));
    await assertArrowAt(id(4));
    const target = page.locator(`.concept-node[data-concept-id="${id(4)}"]`);
    await target.scrollIntoViewIfNeeded();
    const nodeBounds = await target.boundingBox();
    assert.ok(nodeBounds);
    const positionSaved = page.waitForResponse((response) => response.url().endsWith(`/concepts/${id(4)}/position`));
    const beforeMove = await arrow.getAttribute("d");
    const x = nodeBounds.x + nodeBounds.width / 2;
    const y = nodeBounds.y + nodeBounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 42, y - 30, { steps: 8 });
    await page.mouse.up();
    assert.equal((await positionSaved).status(), 200);
    assert.notEqual(await arrow.getAttribute("d"), beforeMove);
    await assertArrowAt(id(4));
    if (type === "KB") {
      await page.locator(saved + " .link-connector-label").click();
      await page.getByText("選択中のリンク：", { exact: false }).waitFor();
    } else {
      await page.locator(`[data-concept-id="${id(2)}"]`).focus();
      await page.keyboard.press("Enter");
      await page.getByText("選択中の概念：", { exact: false }).waitFor();
    }
    const deletion = page
      .locator(".map-editor-drawer")
      .getByRole("button", {
        name: type === "KB" ? "リンクを削除" : "削除",
        exact: true,
      });
    const confirmation = page.getByRole("dialog", { name: type === "KB" ? "リンクを削除しますか？" : "概念を削除しますか？", exact: true });
    const cancel = confirmation.getByRole("button", { name: "キャンセル", exact: true });
    const confirm = confirmation.getByRole("button", { name: "削除する", exact: true });
    await deletion.click();
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(deletion).toBeFocused();
    assert.equal(deletes, 0);
    rejectDelete = true;
    await deletion.click();
    assert.equal(deletes, 0);
    await confirm.click();
    await confirmation.getByText("synthetic delete failure", { exact: true }).waitFor();
    assert.equal(await page.locator(saved).count(), 1);
    await expect(confirm).toBeEnabled();
    rejectDelete = false;
    if (type !== "KB") await expect(confirmation).toContainText("1件のリンクも削除されます。");
    await confirm.click();
    await page.locator(".map-editor-drawer").waitFor({ state: "detached" });
    await page.reload();
    await page.locator(".concept-canvas").waitFor();
    assert.equal(await page.locator(saved).count(), 0);
    assert.equal(deletes, 2);
    if (type === "KB")
      assert.equal(
        await page.locator(".kit-palette-part.is-link:not(:disabled)").count(),
        2,
      );
    else
      assert.equal(
        await page.locator(`[data-concept-id="${id(2)}"]`).count(),
        0,
      );
    await add();
    await page.goto(vite.resolvedUrls!.local[0] + "maps/" + id(999));
    await page.locator(".concept-canvas").waitFor();
    assert.equal(
      await page.locator(".is-temporary").count(),
      0,
      "temporary links do not leak to another Map",
    );
    console.log(
      JSON.stringify({
        type,
        protocol,
        creation: "PASS",
        preview: "PASS",
        cancel: "PASS",
        reconnect: "PASS",
        fixtureReload: "PASS",
      }),
    );
    await page.close();
  }
} finally {
  await browser.close();
  await vite.close();
}
