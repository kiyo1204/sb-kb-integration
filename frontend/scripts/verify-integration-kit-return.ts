import assert from "node:assert/strict";
import { chromium, expect } from "playwright/test";
import { createServer } from "vite";
import { photosynthesisKitConcepts, photosynthesisKitLinks } from "../src/practice-progress";
import { selectFixture, setup } from "./link-label-placement-fixture";

process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chromium" });
try {
  await server.listen();
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  selectFixture("focused");
  const fixture = await setup(page, server.resolvedUrls!.local[0]!, "practice-INTEGRATION", 5);
  await fixture.open();
  const [part, other] = photosynthesisKitConcepts;
  const [relation] = photosynthesisKitLinks;
  const id = "practice-item71-kit";
  const neighbor = "practice-item71-neighbor";
  const edge = "practice-item71-relation";
  const ordinary = "practice-item71-ordinary";
  const now = new Date().toISOString();
  await page.evaluate(({ key, concepts, links }) => {
    const entry = JSON.parse(sessionStorage.getItem(key)!);
    entry.value.concepts.push(...concepts);
    entry.value.links.push(...links);
    entry.value.completed.push("kit.import");
    sessionStorage.setItem(key, JSON.stringify(entry));
  }, {
    key: fixture.practiceKey,
    concepts: [
      { ...part, id, practiceOrigin: "KIT", positionX: 460, positionY: 200, createdAt: now, updatedAt: now },
      { ...other, id: neighbor, practiceOrigin: "KIT", positionX: 680, positionY: 200, createdAt: now, updatedAt: now },
      { id: ordinary, label: part.label, practiceOrigin: "ADDED", positionX: 680, positionY: 350, createdAt: now, updatedAt: now },
    ],
    links: [{ ...relation, id: edge, mapId: "practice-integration", sourceConceptId: id, targetConceptId: neighbor }],
  });
  const canvas = await fixture.open();
  const drawer = page.locator(".learner-board .map-editor-drawer:visible");
  const dialog = page.getByRole("dialog").filter({ visible: true });
  const node = () => canvas.locator(".concept-node").filter({ hasText: part.label }).nth(-2);
  const returnButton = (container = drawer) => container.getByRole("button", { name: "パレットに戻す", exact: true });
  const read = () => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)!).value, fixture.practiceKey);
  const before = await read();
  await node().press("Enter");
  await expect(returnButton()).toBeDisabled();
  await canvas.locator(".link-connector-label").filter({ hasText: relation.label }).press("Enter");
  await returnButton().click();
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  assert.deepEqual(await read(), before);
  await returnButton().click();
  await returnButton(dialog).click();
  assert.deepEqual((await read()).links, before.links.filter((link: { id: string }) => link.id !== edge));
  await node().press("Enter");
  await expect(returnButton()).toBeEnabled();
  await returnButton().click();
  await returnButton(dialog).click();
  const expected = before.concepts.filter((concept: { id: string }) => concept.id !== id);
  assert.deepEqual((await read()).concepts, expected);
  const reopened = await fixture.open();
  assert.deepEqual((await read()).concepts, expected);
  const board = reopened.locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' learner-board ')][1]");
  const materials = board.locator("[data-opens=materials]");
  if (await materials.getAttribute("aria-expanded") !== "true") await materials.click();
  await expect(board.locator(".kit-palette-part:not(:disabled)").filter({ hasText: part.label })).toHaveCount(1);
  await expect(board.locator(".kit-palette-part:not(:disabled)").filter({ hasText: relation.label })).toHaveCount(1);
  assert.deepEqual(fixture.requests.filter(({ path }) => /\/api\/(maps|concepts|links|events)\/|\/submit$/.test(path)), []);
  console.log("PASS practice kit return, connected guard, cancellation, same-name protection, reload and no production writes");
} finally {
  await browser.close();
  await server.close();
}
