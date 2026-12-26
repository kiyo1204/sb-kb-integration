// Mock API fixture only; these labels and timing do not define experiment conditions.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? "msedge",
  headless: true,
});
const sid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01",
  kbMapId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02",
  kbStageId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03",
  kit = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04",
  integrationMapId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
  integrationStageId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa12";
let kind: "KB" | "INTEGRATION" = "KB",
  stale = false,
  checks = 0;
let protocol = "STAGE1_5";
let concepts: {
  id: string;
  label: string;
  positionX: number;
  positionY: number;
  mergedIntoConceptId: string | null;
  isMergeResult?: boolean;
}[] = [
  {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa05",
    label: "TEST-ONLY UI",
    positionX: 100,
    positionY: 100,
    mergedIntoConceptId: null,
  },
];
const signature = JSON.stringify([
  kbMapId,
  kit,
  concepts.map((c) => [c.id, c.label]),
  [],
]);
try {
  const page = await browser.newPage({
    viewport: { width: 1400, height: 1000 },
  });
  const deletes: string[] = [];
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "stage1-access-token",
      "mock-ui-only-1234567890123456789012345",
    ),
  );
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const integration = kind === "INTEGRATION";
    const mapId = integration ? integrationMapId : kbMapId;
    const stageId = integration ? integrationStageId : kbStageId;
    if (path.startsWith("/api/concepts/") && path.endsWith("/merge-release")) {
      const target = path.split("/").at(-2)!;
      const sources = target.endsWith("06")
        ? [{ id: "inner", label: "TEST-ONLY inner M" }, { id: "c", label: "TEST-ONLY C" }]
        : [{ id: "a", label: "TEST-ONLY A" }, { id: "b", label: "TEST-ONLY B" }];
      return route.fulfill({ json: { revision: target, sources, choices: [] } });
    }
    if (
      path.startsWith("/api/concepts/") &&
      route.request().method() === "DELETE"
    ) {
      const target = path.split("/").at(-1)!;
      assert.deepEqual(route.request().postDataJSON().mergeRelease, { revision: target, assignments: [] });
      deletes.push(target);
      concepts = concepts.filter((c) => c.id !== target);
      const make = (suffix: string, label: string, isMergeResult = false) => ({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa" + suffix,
        label,
        positionX: 100 + (Number(suffix) - 7) * 340,
        positionY: 100,
        mergedIntoConceptId: null,
        isMergeResult,
      });
      concepts.push(
        ...(target.endsWith("06")
          ? [make("07", "TEST-ONLY inner M", true), make("08", "TEST-ONLY C")]
          : [make("09", "TEST-ONLY A"), make("10", "TEST-ONLY B")]),
      );
      return route.fulfill({ json: { id: target, mergeReleased: true } });
    }
    if (path === "/api/me")
      return route.fulfill({
        json: { role: "learner", sessionId: sid, kitId: kit },
      });
    if (path === `/api/maps/${mapId}`)
      return route.fulfill({
        json: {
          id: mapId,
          type: kind,
          status: "DRAFT",
          submittedAt: null,
          basedOnMapId: null,
          kitDefinitionId: kit,
          kitDefinitionName: "TEST-ONLY Kit",
          sessionId: sid,
          sessionStageId: stageId,
          sessionStageStatus: "IN_PROGRESS",
          sessionProtocolKey: protocol,
          concepts,
          links: [],
          kitConcepts: [],
          kitLinks: [],
        },
      });
    if (path === `/api/sessions/${sid}/flow`) {
      const now = new Date().toISOString();
      const current = {
        id: stageId,
        sessionId: sid,
        stageType: integration ? "INTEGRATION_MAP" : "KB_MAP",
        status: "IN_PROGRESS",
        startedAt: now,
        orderIndex: integration ? (protocol === "STAGE1_6" ? 4 : 3) : 2,
        mapId,
      };
      return route.fulfill({
        json: {
          session: {
            id: sid,
            status: "IN_PROGRESS",
            protocolKey: protocol,
            studyGroup: protocol === "STAGE1_6" ? "EXPERIMENTAL" : null,
            groupActivitySeconds: 1800,
            integrationDeadlineMode: "timed",
          },
          stages: [current],
          currentStage: current,
          // The learner flow reports these facts about the current integration map.
          currentMapSubmitted: false,
          currentIntegrationMapExists: integration,
          currentMapAutoSubmittedAt: null,
          serverNow: now,
        },
      });
    }
    if (path === `/api/maps/${mapId}/access`)
      return route.fulfill({
        json: {
          allowed: true,
          serverNow: new Date().toISOString(),
          expiresAt: null,
        },
      });
    if (path === `/api/maps/${mapId}/undo-redo`)
      return route.fulfill({
        json: {
          status: "AVAILABLE",
          canUndo: false,
          canRedo: false,
          sequenceNumber: 0,
        },
      });
    if (path === `/api/maps/${mapId}/kit-feedback`) {
      checks++;
      return route.fulfill({
        json: {
          configurationComplete: true,
          matched: true,
          message: "TEST-ONLY matched result",
          mapSignature: signature,
          concepts: { matched: 1, total: 1 },
          relations: { matched: 0, total: 0 },
          logSaved: true,
        },
      });
    }
    if (path === `/api/maps/${mapId}/kit-graph-signature`)
      return route.fulfill({
        json: { mapSignature: stale ? signature + "changed" : signature },
      });
    if (path.endsWith("/kit-feedback/display") || path.endsWith("/events"))
      return route.fulfill({ status: 201, json: { logSaved: true } });
    if (path.endsWith("/delivery-status"))
      return route.fulfill({
        json: {
          clientReported: [],
          serverVerified: [],
          missingIsUnknown: true,
        },
      });
    return route.fulfill({
      status: 404,
      json: { error: "test_only_not_found" },
    });
  });
  const mapUrl = (id: string) =>
    new URL("/maps/" + id, vite.resolvedUrls!.local[0]!).href;
  await page.goto(mapUrl(kbMapId));
  await page
    .getByRole("button", { name: "一致状況を確認", exact: true })
    .click();
  const feedback = page.getByRole("region", { name: "Kit-Buildの判定結果" });
  await feedback.getByText("関係 0/0", { exact: true }).waitFor();
  assert.doesNotMatch(await feedback.innerText(), /概念 \d+\/\d+/);
  stale = true;
  const refreshed = page.waitForResponse((r) =>
    r.url().endsWith("/kit-graph-signature"),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await refreshed;
  await feedback.waitFor({ state: "hidden" });
  protocol = "SBKB_INTEGRATION_V1";
  await page.goto(mapUrl(kbMapId));
  await page.getByRole("heading", { name: "Kit-Build", exact: true }).waitFor();
  await page.getByRole("region", { name: "パレット", exact: true }).waitFor();
  await page.getByRole("searchbox", { name: "パレットを検索", exact: true }).waitFor();
  await page.getByRole("button", { name: "一時提出", exact: true }).waitFor();
  await page.getByRole("region", { name: /概念キャンバス/ }).waitFor();
  kind = "INTEGRATION";
  await page.goto(mapUrl(integrationMapId));
  await page.getByRole("region", { name: /概念キャンバス/ }).waitFor();
  const mergeToggle = page.locator(".learner-board [data-opens=merge]");
  if (await mergeToggle.count() && await mergeToggle.getAttribute("aria-expanded") !== "true") await mergeToggle.click();
  await page.getByRole("region", { name: "概念をマージ", exact: true }).waitFor();
  await page.getByText("マージには概念が2件以上必要です。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "＋ 概念", exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "一致状況を確認", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page
      .locator(".kit-feedback-actions,.kit-feedback-inline")
      .count(),
    0,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "＋ 概念", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(
    checks,
    1,
    "integration must not request or display KB feedback",
  );
  concepts = [
    {
      ...concepts[0]!,
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa06",
      label: "TEST-ONLY outer N",
      isMergeResult: true,
    },
  ];
  await page.goto(mapUrl(integrationMapId));
  const canvas = page.locator(".concept-canvas");
  const conceptHeading = (name: string) =>
    canvas.getByRole("heading", { name, exact: true });
  for (const label of ["TEST-ONLY outer N", "TEST-ONLY inner M"]) {
    await conceptHeading(label).click();
    await page.locator("#map-editor-concept-edit-label").waitFor();
    const release = page.getByRole("button", { name: "マージを解除", exact: true });
    assert.equal(await release.isEnabled(), true);
    await release.click();
    const confirmation = page.getByRole("dialog", { name: "マージを解除", exact: true });
    assert.match(await confirmation.innerText(), /直近のマージを解除/);
    await confirmation.getByRole("button", { name: "解除を確定", exact: true }).click();
    await conceptHeading(
      label === "TEST-ONLY outer N" ? "TEST-ONLY inner M" : "TEST-ONLY A",
    ).waitFor();
    assert.equal(await conceptHeading(label).count(), 0);
  }
  assert.equal(deletes.length, 2);
  await conceptHeading("TEST-ONLY B").waitFor();
  await conceptHeading("TEST-ONLY C").waitFor();
  for (const old of ["STAGE1_4", "STAGE1_6"]) {
    protocol = old;
    concepts = [
      {
        ...concepts[0]!,
        label: "TEST-ONLY legacy merged",
        isMergeResult: true,
      },
    ];
    await page.goto(mapUrl(integrationMapId));
    await conceptHeading("TEST-ONLY legacy merged").click();
    await page.locator("#map-editor-concept-edit-label").waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "削除", exact: true })
        .isDisabled(),
      true,
    );
  }
  console.log(
    "Mock browser: KB freshness; integration no-feedback; nested Merge release confirmation/reload; legacy Merge deletion protected: PASS",
  );
} finally {
  await browser.close();
  await vite.close();
}
