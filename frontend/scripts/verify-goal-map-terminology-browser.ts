// Synthetic researcher Map API. The browser exercises the real editor and registration form.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";

const directory = process.env.SBKB_BROWSER_SCREENSHOTS ?? join(tmpdir(), "sbkb-goal-map-terminology");
await mkdir(directory, { recursive: true });
const cacheDir = await mkdtemp(join(tmpdir(), "goal-terminology-vite-"));
const vite = await createServer({ cacheDir, server: { host: "127.0.0.1", port: 0 } });
const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const title = "合成ゴールマップ";
const longConcept = "ゴールマップの横はみ出しを確認するための長い日本語の概念名";
const longRelation = "時間をかけて観察した結果を照らし合わせる";
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

try {
  await vite.listen();
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge" });
  for (const width of [1366, 1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    const now = new Date().toISOString();
    const map = {
      id: id(1), type: "GOAL", status: "DRAFT", title, createdAt: now, submittedAt: null,
      kitDefinitionId: null as string | null, kitDefinitionName: null as string | null,
      concepts: [
        { id: id(2), label: longConcept, positionX: 100, positionY: 150 },
        { id: id(3), label: "観察結果", positionX: 530, positionY: 300 },
      ],
      links: [{ id: id(4), mapId: id(1), sourceConceptId: id(2), targetConceptId: id(3),
        label: "比較する", labelPositionX: 360, labelPositionY: 220, updatedAt: now }],
      kitConcepts: [], kitLinks: [], availableKitDefinitions: [],
    };
    await page.addInitScript(() => sessionStorage.setItem("stage1-access-token", "MOCK_TERMINOLOGY_ONLY"));
    await page.route("**/api/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      const method = route.request().method();
      if (pathname === "/api/me") return route.fulfill({ json: { role: "researcher" } });
      if (pathname === `/api/maps/${map.id}` && method === "GET") return route.fulfill({ json: map });
      if (pathname === `/api/links/${id(4)}/label` && method === "PATCH") {
        map.links[0].label = route.request().postDataJSON().label;
        return route.fulfill({ json: map.links[0] });
      }
      if (pathname === `/api/maps/${map.id}/kits` && method === "POST") {
        const { name, conceptIds, linkIds } = route.request().postDataJSON();
        assert.deepEqual(conceptIds, [id(2), id(3)]);
        assert.deepEqual(linkIds, [id(4)]);
        map.kitDefinitionId = id(5);
        map.kitDefinitionName = name;
        return route.fulfill({ status: 201, json: { id: id(5) } });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto(new URL(`/maps/${map.id}`, vite.resolvedUrls!.local[0]!).href);
    const drawer = page.getByRole("complementary", { name: "マップ編集" });
    const node = page.locator(`[data-concept-id="${id(2)}"]`);
    await node.press("Enter");
    await expect(drawer.getByLabel("概念名")).toHaveValue(longConcept);
    await drawer.getByRole("button", { name: "編集欄を閉じる" }).press("Enter");
    const edgeName = (label: string) => `リンク ${id(4)}: ${longConcept} → ${label} → 観察結果`;
    const edge = page.getByRole("button", { name: edgeName("比較する"), exact: true });
    await edge.press("Enter");
    await drawer.getByLabel("リンク名", { exact: true }).fill(longRelation);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await drawer.screenshot({ path: join(directory, `goal-editor-${width}.png`) });
    await drawer.getByRole("button", { name: "保存", exact: true }).press("Enter");
    await expect(page.getByRole("button", { name: edgeName(longRelation), exact: true })).toHaveCount(1);
    await drawer.getByRole("button", { name: "編集欄を閉じる" }).press("Enter");
    const kitForm = page.getByRole("region", { name: "このゴールマップをキットとして登録" });
    await kitForm.getByLabel("キット名").fill("合成のキット");
    await kitForm.screenshot({ path: join(directory, `goal-kit-${width}.png`) });
    await kitForm.getByRole("button", { name: "キットとして登録", exact: true }).press("Enter");
    await expect(page.getByText(/キット「合成のキット」の原本です/)).toBeVisible();
    await expect(page.getByRole("button", { name: "＋ 概念", exact: true })).toHaveCount(0);
    await page.close();
    console.log(`Goal map terminology and synthetic kit registration PASS (${width}px)`);
  }
} finally {
  await browser?.close();
  await vite.close();
  await rm(cacheDir, { recursive: true, force: true });
}
