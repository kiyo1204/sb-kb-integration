import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import { verifyMockTestUrl } from "../../backend/src/scripts/mock-db.js";

await verifyMockTestUrl(process.env.DATABASE_URL ?? "");
const api = new URL(process.env.API_BASE_URL ?? "");
const token = process.env.RESEARCHER_API_TOKEN ?? "";
assert.equal(api.hostname, "127.0.0.1");
assert.ok(token.startsWith("mock-only-"));
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

type Concept = { id: string; label: string; positionX: number; positionY: number };
type Link = { id: string; label: string; sourceConceptId: string; targetConceptId: string; labelPositionX: number | null; labelPositionY: number | null };
type Map = { id: string; concepts: Concept[]; links: Link[] };

async function readMap(id: string): Promise<Map> {
  const response = await fetch(new URL(`/api/maps/${id}`, api), { headers });
  assert.equal(response.status, 200);
  return response.json();
}

const cacheDir = await mkdtemp(join(tmpdir(), "goal-map-editor-"));
const vite = await createServer({ cacheDir, server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript((value) => sessionStorage.setItem("stage1-access-token", value), token);
  let failPath: string | null = null;
  let holdPatch: { path: string; released: Promise<void> } | null = null;
  await page.route("**/api/**", async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const held = holdPatch;
    if (held?.path === pathname && route.request().method() === "PATCH") {
      holdPatch = null;
      await held.released;
    }
    if (pathname === failPath && route.request().method() === "PATCH") {
      failPath = null;
      return route.fulfill({ status: 503, json: { message: "TEST ONLY 保存失敗" } });
    }
    return route.fulfill({ response: await route.fetch({ url: new URL(pathname + search, api).href }) });
  });
  const origin = vite.resolvedUrls!.local[0]!;
  const title = `合成ゴール ${randomUUID()}`;
  const list = new URL("/research/goal-maps", origin).href;
  await page.goto(list);
  await page.getByLabel("ゴールマップ名").fill(title);
  await page.getByRole("button", { name: "作成して編集" }).click();
  await page.waitForURL(/\/maps\/[a-f0-9-]+$/);
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  const drawer = page.locator(".map-editor-drawer");
  const concept = (label: string) => page.locator(".concept-node").filter({ has: page.getByRole("heading", { name: label, exact: true }) });

  async function addConcept(label: string) {
    await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
    await drawer.getByLabel("概念名").fill(label);
    await drawer.getByRole("button", { name: "概念を追加" }).click();
    await concept(label).waitFor();
  }
  async function dragLabel(link: Locator, dx: number, dy: number) {
    const label = link.locator(".link-connector-label");
    await label.hover({ timeout: 5000 });
    const box = await label.boundingBox();
    assert.ok(box);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const hit = await label.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), { x, y });
    assert.ok(hit, "pointer must start on the link label");
    const start = await link.getAttribute("style");
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x + dx, y + dy, { steps: 6 });
      assert.notEqual(await link.getAttribute("style"), start, "link label must move during dragging");
    } finally {
      await page.mouse.up();
    }
  }
  async function addLink(label: string, source: string, target: string, offsetX: number) {
    await page.getByRole("button", { name: "＋ リンク", exact: true }).click();
    await drawer.getByLabel("リンク名").fill(label);
    await drawer.getByRole("button", { name: "接続を開始" }).click();
    const pending = page.locator(".link-connector.is-temporary");
    // All new connectors start at the same location; keep test links apart.
    await dragLabel(pending, offsetX, 0);
    await pending.locator(".is-source").dragTo(concept(source), { targetPosition: { x: 18, y: 18 } });
    const savedPosition = page.waitForResponse((response) => response.ok() &&
      response.request().method() === "PATCH" && /\/api\/links\/[^/]+\/position$/.test(new URL(response.url()).pathname));
    await pending.locator(".is-target").dragTo(concept(target), { targetPosition: { x: 18, y: 18 } });
    await savedPosition;
    await pending.waitFor({ state: "detached" });
    await page.getByText("リンクの位置を保存しました。", { exact: true }).waitFor();
  }

  for (const label of ["概念A", "概念B", "概念C", "削除する概念"]) await addConcept(label);
  await addLink("保持する関係", "概念A", "概念B", -220);
  await addLink("変更する関係", "概念C", "概念B", 180);
  await addLink("削除する関係", "概念A", "削除する概念", 360);
  const before = await readMap(id);
  const a = before.concepts.find(({ label }) => label === "概念A")!;
  const b = before.concepts.find(({ label }) => label === "概念B")!;
  const c = before.concepts.find(({ label }) => label === "概念C")!;
  const retained = before.links.find(({ label }) => label === "保持する関係")!;
  const edited = before.links.find(({ label }) => label === "変更する関係")!;
  assert.deepEqual([retained.sourceConceptId, retained.targetConceptId], [a.id, b.id]);

  await page.getByRole("link", { name: /ゴールマップ一覧へ戻る/ }).click();
  await page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: title, exact: true }) })
    .getByRole("link", { name: /編集する/ }).click();
  await concept(c.label).click({ position: { x: 18, y: 18 } });
  await drawer.getByLabel("概念名").fill("変更後の概念");
  const otherNode = concept(a.label);
  await otherNode.evaluate(node => node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
  const original = await otherNode.boundingBox();
  assert.ok(original);
  const point = { x: original.x + 18, y: original.y + 18 };
  const exposed = await otherNode.evaluate((node, { x, y }) => node.contains(document.elementFromPoint(x, y)), point);
  assert.ok(exposed, "The other goal concept must receive the drag");
  let discardRequested = false;
  page.once("dialog", async dialog => {
    discardRequested = dialog.type() === "confirm";
    await dialog.dismiss();
  });
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 40, point.y - 26, { steps: 5 });
  await page.mouse.up();
  assert.equal(discardRequested, true, "Dirty goal edit must prompt before allowing another node to move");
  await expect(drawer.getByLabel("概念名")).toHaveValue("変更後の概念");
  assert.deepEqual(await readMap(id), before, "Cancellation leaves the graph and saved positions intact");
  failPath = `/api/concepts/${c.id}/label`;
  const save = drawer.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await drawer.getByRole("alert").waitFor();
  assert.equal(await drawer.getByLabel("概念名").inputValue(), "変更後の概念");
  assert.deepEqual(await readMap(id), before);
  await save.click();
  const renamed = concept("変更後の概念");
  await renamed.waitFor();
  await drawer.waitFor({ state: "hidden" });

  await renamed.scrollIntoViewIfNeeded();
  const bounds = await renamed.boundingBox();
  assert.ok(bounds);
  failPath = `/api/concepts/${c.id}/position`;
  await page.mouse.move(bounds.x + 18, bounds.y + 18);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 58, bounds.y + 48, { steps: 5 });
  await page.mouse.up();
  const retryConceptFor = (label: string) => page.getByRole("region", { name: "ゴールマップの未保存位置", exact: true })
    .filter({ hasText: label }).getByRole("button", { name: "位置の保存を再試行", exact: true });
  const retryPosition = retryConceptFor("変更後の概念");
  await retryPosition.waitFor();
  const secondConcept = before.concepts.find(({ label }) => label === "削除する概念")!;
  const secondNode = concept(secondConcept.label);
  await secondNode.scrollIntoViewIfNeeded();
  const secondBounds = await secondNode.boundingBox();
  assert.ok(secondBounds);
  failPath = `/api/concepts/${secondConcept.id}/position`;
  await page.mouse.move(secondBounds.x + 18, secondBounds.y + 18);
  await page.mouse.down();
  await page.mouse.move(secondBounds.x + 46, secondBounds.y + 42, { steps: 5 });
  await page.mouse.up();
  const secondConceptRetry = retryConceptFor(secondConcept.label);
  await secondConceptRetry.waitFor();
  await retryPosition.click();
  await retryPosition.waitFor({ state: "detached" });
  assert.equal(await secondConceptRetry.count(), 1);
  await secondConceptRetry.click();
  await secondConceptRetry.waitFor({ state: "detached" });
  const secondConceptSaved = (await readMap(id)).concepts.find(({ id }) => id === secondConcept.id)!;
  assert.notDeepEqual([secondConceptSaved.positionX, secondConceptSaved.positionY],
    [secondConcept.positionX, secondConcept.positionY]);
  await page.locator(".map-editor-save-status").getByText("保存済み", { exact: true }).waitFor();

  const connector = page.locator(`[data-connector-id="${edited.id}"]`);
  const positionPath = `/api/links/${edited.id}/position`;
  const isPositionPatch = (response: import("playwright").Response) =>
    response.request().method() === "PATCH" && new URL(response.url()).pathname === positionPath;
  const [moveSaved] = await Promise.all([page.waitForResponse(isPositionPatch), dragLabel(connector, 39, 30)]);
  assert.equal(moveSaved.status(), 200);
  await page.getByText("リンクの位置を保存しました。", { exact: true }).waitFor();
  const movedLink = (await readMap(id)).links.find((link) => link.id === edited.id)!;
  assert.notDeepEqual([movedLink.labelPositionX, movedLink.labelPositionY], [edited.labelPositionX, edited.labelPositionY]);
  assert.deepEqual({ ...movedLink, labelPositionX: edited.labelPositionX, labelPositionY: edited.labelPositionY }, edited);

  failPath = positionPath;
  const [failedMove] = await Promise.all([page.waitForResponse(isPositionPatch), dragLabel(connector, -23, 19)]);
  assert.equal(failedMove.status(), 503);
  const rejectedBody = failedMove.request().postDataJSON();
  assert.equal(rejectedBody.mapId, id);
  const retryLinkPosition = page.getByRole("button", { name: "リンク位置の保存を再試行" });
  await retryLinkPosition.waitFor();
  assert.deepEqual((await readMap(id)).links.find((link) => link.id === edited.id), movedLink);
  const secondMovedLink = before.links.find(({ label }) => label === "削除する関係")!;
  const secondPositionPath = `/api/links/${secondMovedLink.id}/position`;
  const secondPositionPatch = (response: import("playwright").Response) =>
    response.request().method() === "PATCH" && new URL(response.url()).pathname === secondPositionPath;
  failPath = secondPositionPath;
  const [secondFailure] = await Promise.all([
    page.waitForResponse(secondPositionPatch),
    dragLabel(page.locator(`[data-connector-id="${secondMovedLink.id}"]`), -35, 22),
  ]);
  assert.equal(secondFailure.status(), 503);
  const retryFor = (label: string) => page.getByRole("region", { name: "ゴールマップのリンクの未保存位置" })
    .filter({ hasText: label }).getByRole("button", { name: "リンク位置の保存を再試行" });
  await retryFor(secondMovedLink.label).waitFor();
  assert.equal(await retryFor(edited.label).count(), 1, "a second failure must preserve the first link's edit");
  const retriedMove = page.waitForResponse(isPositionPatch);
  const [retryResponse] = await Promise.all([
    retriedMove,
    (async () => {
      let releaseRetry!: () => void;
      const retryReleased = new Promise<void>((resolve) => { releaseRetry = resolve; });
      holdPatch = { path: positionPath, released: retryReleased };
      try {
        await Promise.all([
          page.waitForRequest((request) => request.method() === "PATCH" && new URL(request.url()).pathname === positionPath),
          retryFor(edited.label).click(),
        ]);
        assert.equal(await retryFor(edited.label).isDisabled(), true, "the same edit cannot be retried while its prior response is pending");
        const label = connector.locator(".link-connector-label");
        await label.hover();
        const box = await label.boundingBox();
        assert.ok(box);
        const start = await connector.getAttribute("style");
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        try {
          await page.mouse.move(box.x + box.width / 2 + 35, box.y + box.height / 2 + 20, { steps: 5 });
          assert.equal(await connector.getAttribute("style"), start, "the same link cannot be moved while its response is pending");
        } finally {
          await page.mouse.up();
        }
      } finally {
        releaseRetry();
      }
    })(),
  ]);
  assert.equal(retryResponse.status(), 200);
  await retryFor(edited.label).waitFor({ state: "detached" });
  assert.equal(await retryFor(secondMovedLink.label).count(), 1);
  const secondRetry = page.waitForResponse(secondPositionPatch);
  await retryFor(secondMovedLink.label).click();
  assert.equal((await secondRetry).status(), 200);
  await retryLinkPosition.waitFor({ state: "detached" });
  await page.reload();
  await connector.waitFor();
  const bothSaved = await readMap(id);
  const secondSaved = bothSaved.links.find(({ id }) => id === secondMovedLink.id)!;
  const secondBody = secondFailure.request().postDataJSON();
  assert.deepEqual([secondSaved.labelPositionX, secondSaved.labelPositionY],
    [secondBody.labelPositionX, secondBody.labelPositionY]);
  assert.deepEqual(await connector.evaluate((element) => {
    const style = (element as HTMLElement).style;
    return [parseFloat(style.left), parseFloat(style.top)];
  }), [rejectedBody.labelPositionX, rejectedBody.labelPositionY]);
  const patchPosition = (mapId: string, credentials: Record<string, string> = headers) =>
    fetch(new URL(positionPath, api), {
      method: "PATCH", headers: credentials,
      body: JSON.stringify({ mapId, labelPositionX: 999, labelPositionY: 777 }),
    });
  const secondGoal = await fetch(new URL("/api/research/goal-maps", api), {
    method: "POST", headers,
    body: JSON.stringify({ title: `別ゴール ${randomUUID()}` }),
  });
  assert.equal(secondGoal.status, 201);
  const { id: otherMapId } = await secondGoal.json() as { id: string };
  const beforeDenied = await readMap(id);
  assert.equal((await patchPosition(otherMapId)).status, 404);
  assert.equal((await patchPosition(id, { "Content-Type": "application/json" })).status, 401);
  assert.deepEqual(await readMap(id), beforeDenied);

  await connector.locator(".link-connector-label").click();
  await drawer.getByLabel("リンク名").fill("変更後の関係");
  await save.click();
  await connector.getByText("変更後の関係", { exact: true }).waitFor();
  await drawer.getByRole("button", { name: /閉じる/ }).click();
  failPath = `/api/links/${edited.id}/reconnect`;
  await connector.locator(".is-target").dragTo(concept("概念A"), { targetPosition: { x: 18, y: 18 } });
  const retryConnectionFor = (label: string) => page.getByRole("region", { name: "ゴールマップの未保存接続" })
    .filter({ hasText: label }).getByRole("button", { name: "接続の保存を再試行", exact: true });
  const retryConnection = retryConnectionFor("変更後の関係");
  await retryConnection.waitFor();
  const secondConnector = page.locator(`[data-connector-id="${secondMovedLink.id}"]`);
  failPath = `/api/links/${secondMovedLink.id}/reconnect`;
  await secondConnector.locator(".is-target").dragTo(concept("概念B"), { targetPosition: { x: 18, y: 18 } });
  const secondConnectionRetry = retryConnectionFor(secondMovedLink.label);
  await secondConnectionRetry.waitFor();
  assert.equal((await readMap(id)).links.find(({ id }) => id === edited.id)?.targetConceptId, b.id);
  await retryConnection.click();
  await retryConnection.waitFor({ state: "detached" });
  assert.equal(await secondConnectionRetry.count(), 1);
  await secondConnectionRetry.click();
  await secondConnectionRetry.waitFor({ state: "detached" });
  assert.equal((await readMap(id)).links.find(({ id }) => id === secondMovedLink.id)?.targetConceptId, b.id);
  await page.getByRole("button", { name: `リンク ${edited.id}: 変更後の概念 → 変更後の関係 → 概念A` }).waitFor({ state: "attached" });
  async function confirmDeletion(button: Locator, label: string, path: string) {
    const response = page.waitForResponse((candidate) =>
      candidate.request().method() === "DELETE" && new URL(candidate.url()).pathname === path,
    );
    await button.click();
    const kind = path.startsWith("/api/links/") ? "リンク" : "概念";
    const dialog = page.getByRole("dialog", { name: kind + "を削除しますか？", exact: true });
    await expect(dialog).toContainText(label);
    await dialog.getByRole("button", { name: "削除する", exact: true }).click();
    const deleted = await response;
    assert.equal(deleted.status(), 200);
    assert.equal((await deleted.json()).id, path.split("/").at(-1));
    // The element can disappear before the editor finishes updating history and closes.
    await drawer.waitFor({ state: "detached" });
  }

  const deletedLink = secondConnector.getByText(secondMovedLink.label, { exact: true });
  await deletedLink.click();
  assert.equal(await drawer.getByLabel("リンク名").inputValue(), secondMovedLink.label);
  const deleteLinkButton = drawer.getByRole("button", { name: "リンクを削除", exact: true });
  await deleteLinkButton.click();
  const staleLinkDialog = page.getByRole("dialog", { name: "リンクを削除しますか？", exact: true });
  await expect(staleLinkDialog).toContainText(secondMovedLink.label);
  const renameOutsideEditor = (label: string) => fetch(new URL(`/api/links/${secondMovedLink.id}/label`, api), {
    headers, method: "PATCH", body: JSON.stringify({ label }),
  });
  assert.equal((await renameOutsideEditor("別画面で変更した関係語")).status, 200);
  const staleDelete = page.waitForResponse(response => response.request().method() === "DELETE" &&
    new URL(response.url()).pathname === `/api/links/${secondMovedLink.id}`);
  await staleLinkDialog.getByRole("button", { name: "削除する", exact: true }).click();
  assert.equal((await staleDelete).status(), 409);
  await expect(staleLinkDialog.getByRole("alert")).toContainText("削除対象が変わりました");
  assert.equal((await readMap(id)).links.find(link => link.id === secondMovedLink.id)?.label, "別画面で変更した関係語");
  await staleLinkDialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  assert.equal((await renameOutsideEditor(secondMovedLink.label)).status, 200);
  await page.reload();
  await deletedLink.click();
  await confirmDeletion(deleteLinkButton, secondMovedLink.label, `/api/links/${secondMovedLink.id}`);
  await deletedLink.waitFor({ state: "detached" });

  const deletedConcept = concept(secondConcept.label);
  await deletedConcept.click({ position: { x: 18, y: 18 } });
  assert.equal(await drawer.getByLabel("概念名").inputValue(), secondConcept.label);
  const deleteConceptButton = drawer.getByRole("button", { name: "削除", exact: true });
  await deleteConceptButton.click();
  const staleConceptDialog = page.getByRole("dialog", { name: "概念を削除しますか？", exact: true });
  await expect(staleConceptDialog).toContainText(secondConcept.label);
  const inserted = await fetch(new URL(`/api/maps/${id}/links`, api), {
    headers, method: "POST", body: JSON.stringify({
      sourceConceptId: secondConcept.id, targetConceptId: a.id, label: "確認中に追加した関係語",
    }),
  });
  assert.equal(inserted.status, 201);
  const newLink = await inserted.json() as Link;
  const staleConceptDelete = page.waitForResponse(response => response.request().method() === "DELETE" &&
    new URL(response.url()).pathname === `/api/concepts/${secondConcept.id}`);
  await staleConceptDialog.getByRole("button", { name: "削除する", exact: true }).click();
  assert.equal((await staleConceptDelete).status(), 409);
  const unchanged = await readMap(id);
  assert.ok(unchanged.concepts.some(node => node.id === secondConcept.id));
  assert.ok(unchanged.links.some(link => link.id === newLink.id));
  await staleConceptDialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await page.reload();
  await deletedConcept.click({ position: { x: 18, y: 18 } });
  await expect(drawer.getByLabel("概念名")).toHaveValue(secondConcept.label);
  await confirmDeletion(deleteConceptButton, secondConcept.label, `/api/concepts/${secondConcept.id}`);
  assert.ok((await readMap(id)).links.every(link => link.id !== newLink.id));
  await deletedConcept.waitFor({ state: "detached" });

  await page.reload();
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  await renamed.waitFor();
  await page.getByRole("button", { name: `リンク ${edited.id}: 変更後の概念 → 変更後の関係 → 概念A` }).waitFor({ state: "attached" });
  const saved = await readMap(id);
  const moved = saved.concepts.find(({ id }) => id === c.id)!;
  assert.notDeepEqual([moved.positionX, moved.positionY], [c.positionX, c.positionY]);
  assert.deepEqual(saved.concepts.find(({ id }) => id === a.id), a);
  assert.deepEqual(saved.concepts.find(({ id }) => id === b.id), b);
  assert.deepEqual(saved.links.find(({ id }) => id === retained.id), retained);
  assert.equal(saved.links.length, 2);
  assert.equal(saved.concepts.length, 3);
  assert.deepEqual(saved.links.filter((link) => link.id === edited.id).map((link) => [link.labelPositionX, link.labelPositionY]),
    [[rejectedBody.labelPositionX, rejectedBody.labelPositionY]]);

  await page.getByLabel("キット名").fill(`合成Kit ${randomUUID()}`);
  await page.getByRole("button", { name: "キットとして登録" }).click();
  await page.getByText(/キット登録後はゴールマップを編集できません/).waitFor();
  assert.equal(await page.getByRole("button", { name: "＋ 概念", exact: true }).count(), 0);
  const lockedPosition = await patchPosition(id);
  assert.equal(lockedPosition.status, 409);
  assert.equal((await lockedPosition.json()).error, "goal_map_kit_source_read_only");
  assert.deepEqual((await readMap(id)).links, saved.links);
  console.log("Goal map editor: direct editing, saved graph and registered read-only state PASS");

  const importedTitle = `合成取込 ${randomUUID()}`;
  const documentForImport = (title: string) => ({
    format: "sb-kb-goal-map",
    schemaVersion: 1,
    goalMap: {
      title,
      concepts: [
        { id: "a", label: "取込A", position: { x: 40, y: 70 } },
        { id: "b", label: "取込B", position: { x: 360, y: 120 } },
      ],
      links: [
        { id: "ab", label: "取込の関係", sourceId: "a", targetId: "b", labelPosition: { x: 260, y: 90 } },
      ],
    },
  });
  async function selectImportFile(title: string) {
    await page.getByLabel("JSONファイル（4MB以内）").setInputFiles({
      name: "synthetic-goal.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(documentForImport(title))),
    });
  }
  await page.goto(list);
  await selectImportFile(importedTitle);
  const importedResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/research/goal-maps/import" && response.request().method() === "POST");
  await page.getByRole("button", { name: "取り込んでキット登録", exact: true }).click();
  const imported = await importedResponse;
  assert.equal(imported.status(), 201, "immediate import response");
  const { id: importedId } = (await imported.json()) as { id: string };
  const importedBefore = await readMap(importedId);
  assert.deepEqual(importedBefore.links.map(({ labelPositionX, labelPositionY }) => [labelPositionX, labelPositionY]), [[260, 90]]);
  const mapRow = (title: string) => page.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
  await mapRow(importedTitle).getByRole("link", { name: /内容を確認/ }).click();
  await page.getByText(/キット登録後はゴールマップを編集できません/).waitFor();
  await page.reload();
  await page.getByText(/キット登録後はゴールマップを編集できません/).waitFor();
  assert.deepEqual(await readMap(importedId), importedBefore);
  console.log("Goal map editor: immediate import and registered original after reload PASS");

  async function verifyEditedAndRegistered(title: string) {
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
    await concept("取込A").click({ position: { x: 18, y: 18 } });
    await drawer.getByLabel("概念名").fill("編集後の概念");
    await drawer.getByRole("button", { name: "保存", exact: true }).click();
    await concept("編集後の概念").waitFor();
    await drawer.waitFor({ state: "detached" });
    await page.reload();
    await concept("編集後の概念").waitFor();
    await page.getByRole("button", { name: "キットとして登録" }).click();
    await page.getByText(/キット登録後はゴールマップを編集できません/).waitFor();
    assert.equal(await page.getByRole("button", { name: "＋ 概念", exact: true }).count(), 0);
  }
  const draftTitle = `合成編集取込 ${randomUUID()}`;
  await page.goto(list);
  await selectImportFile(draftTitle);
  await page.getByRole("button", { name: "取り込んで編集", exact: true }).click();
  await verifyEditedAndRegistered(draftTitle);
  console.log("Goal map editor: editable import, edit, save, reload and registration PASS");

  const copyTitle = `合成編集コピー ${randomUUID()}`;
  await page.goto(list);
  await mapRow(importedTitle).getByRole("button", { name: "編集用コピーを作る", exact: true }).click();
  await mapRow(importedTitle).getByLabel("コピーのゴールマップ名").fill(copyTitle);
  await mapRow(importedTitle).getByRole("button", { name: "コピーして編集", exact: true }).click();
  await page.getByRole("heading", { name: copyTitle, exact: true }).waitFor();
  const copyId = new URL(page.url()).pathname.split("/").at(-1)!;
  const copied = await readMap(copyId);
  assert.notEqual(copyId, importedId);
  assert.equal(copied.concepts.some((node) => importedBefore.concepts.some(({ id }) => id === node.id)), false);
  assert.notEqual(copied.links[0].id, importedBefore.links[0].id);
  assert.deepEqual(
    copied.concepts.map(({ label, positionX, positionY }) => [label, positionX, positionY]).sort(),
    importedBefore.concepts.map(({ label, positionX, positionY }) => [label, positionX, positionY]).sort(),
  );
  assert.deepEqual(
    copied.links.map(({ label, labelPositionX, labelPositionY }) => [label, labelPositionX, labelPositionY]),
    importedBefore.links.map(({ label, labelPositionX, labelPositionY }) => [label, labelPositionX, labelPositionY]),
  );
  assert.equal(copied.links[0].sourceConceptId, copied.concepts.find(({ label }) => label === "取込A")?.id);
  assert.equal(copied.links[0].targetConceptId, copied.concepts.find(({ label }) => label === "取込B")?.id);

  await page.route(`**/api/maps/${copyId}/kits`, async (route) => {
    const link = copied.links[0];
    const concurrent = await fetch(new URL(`/api/links/${link.id}/reconnect`, api), {
      method: "PATCH",
      headers,
      body: JSON.stringify({ sourceConceptId: link.targetConceptId, targetConceptId: link.sourceConceptId }),
    });
    assert.equal(concurrent.status, 200);
    await route.fallback();
  }, { times: 1 });
  const stale = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/maps/${copyId}/kits`);
  await page.getByRole("button", { name: "キットとして登録" }).click();
  const rejected = await stale;
  assert.equal(rejected.status(), 409);
  assert.equal((await rejected.json()).error, "goal_map_changed");
  await page.getByRole("alert").filter({ hasText: "保存済みのゴールマップが変わりました" }).waitFor();
  console.log("Goal map editor: copy structure and stale registration after saved reconnection PASS");
  await page.reload();
  await page.getByRole("button", { name: "キットとして登録" }).waitFor();
  const registeredResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/maps/${copyId}/kits` && response.ok());
  await verifyEditedAndRegistered(copyTitle);
  const registration = await registeredResponse;
  const replay = await fetch(new URL(`/api/maps/${copyId}/kits`, api), {
    method: "POST", headers, body: registration.request().postData()!,
  });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).error, "goal_map_changed");
  assert.equal((await readMap(copyId)).links[0].sourceConceptId, copied.links[0].targetConceptId);
  assert.deepEqual(await readMap(importedId), importedBefore);

  await page.goto(list);
  const deletableTitle = "合成 削除取消 " + randomUUID();
  const conflictTitle = "合成 削除競合 " + randomUUID();
  async function createUnusedCopy(title: string) {
    const response = await fetch(new URL("/api/research/goal-maps/" + importedId + "/copy", api), {
      method: "POST", headers, body: JSON.stringify({ title }),
    });
    assert.equal(response.status, 201);
    return (await response.json() as { id: string }).id;
  }
  const deletableId = await createUnusedCopy(deletableTitle);
  const conflictId = await createUnusedCopy(conflictTitle);
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  const deletions: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "DELETE" && new URL(request.url()).pathname.startsWith("/api/research/goal-maps/"))
      deletions.push(new URL(request.url()).pathname);
  });
  const deletionDialog = page.getByRole("dialog", { name: "ゴールマップの下書きを削除" });
  await mapRow(deletableTitle).getByRole("button", { name: "下書きを削除", exact: true }).click();
  await deletionDialog.getByText(deletableTitle, { exact: true }).waitFor();
  await deletionDialog.getByText(deletableId, { exact: true }).waitFor();
  await deletionDialog.getByText("概念 2 件、リンク 1 件", { exact: true }).waitFor();
  await deletionDialog.getByText("削除すると元に戻せません。", { exact: true }).waitFor();
  await deletionDialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await deletionDialog.waitFor({ state: "detached" });
  assert.deepEqual(deletions, []);
  await mapRow(deletableTitle).waitFor();
  await mapRow(deletableTitle).getByRole("button", { name: "下書きを削除", exact: true }).click();
  await deletionDialog.getByRole("button", { name: "この下書きを削除", exact: true }).click();
  await page.getByRole("status").filter({ hasText: /^ゴールマップの下書きを削除しました。$/ }).waitFor();
  await mapRow(deletableTitle).waitFor({ state: "detached" });
  assert.deepEqual(deletions, ["/api/research/goal-maps/" + deletableId]);

  await mapRow(conflictTitle).getByRole("button", { name: "下書きを削除", exact: true }).click();
  await deletionDialog.getByText(conflictId, { exact: true }).waitFor();
  const conflictMap = await readMap(conflictId);
  const edit = await fetch(new URL("/api/concepts/" + conflictMap.concepts[0].id + "/label", api), {
    method: "PATCH", headers, body: JSON.stringify({ label: "削除確認後の編集" }),
  });
  assert.equal(edit.status, 200);
  await deletionDialog.getByRole("button", { name: "この下書きを削除", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "一覧を再読み込み" }).waitFor();
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  await mapRow(conflictTitle).getByRole("link", { name: /編集する/ }).click();
  await concept("削除確認後の編集").waitFor();
  assert.deepEqual(await readMap(importedId), importedBefore);
  console.log("Unused goal draft browser: details, cancel, delete, concurrent edit refused and reload PASS");

  console.log("Goal map Scratch-Build: PASS (immediate import, draft import, copy, stale and repeated registration, isolated PostgreSQL)");
} finally {
  await browser?.close();
  await vite.close();
  await rm(cacheDir, { recursive: true, force: true });
}
