// Local Playwright fixtures for the real session and submitted-map views.
const sessionId = "00000000-0000-4000-8000-000000000101";
const protocolKey = "SBKB_INTEGRATION_V1";
const titles = {
  PRIOR: "Scratch-Build",
  KB: "Kit-Build",
  INTEGRATION: "統合マップ",
};
const mapTypes = Object.keys(titles);
const instructions = [
  "人工教材「水の循環と地域の気象」では、陸地や海から蒸発した水が雲になり、やがて雨や雪として地表へ戻るまでの流れを扱います。",
  "地面に降った水の一部は土の中をゆっくりと通り、川や海へ流れ込みます。晴れた日の地表と雨が降ったあとの地表について考えましょう。",
].join("\n");

function snapshot(mapType) {
  const mapId =
    "00000000-0000-4000-8000-00000000030" + (mapTypes.indexOf(mapType) + 1);
  const labels = [
    "海面や地表から蒸発して空気中に含まれている水蒸気",
    "水滴",
    "雲",
    "雨",
    "川",
    "海",
  ];
  const concepts = labels.map((label, index) => ({
    id: "node" + index,
    label,
    mapId,
    mergedIntoConceptId: null,
    positionX: 60 + 395 * (index % 3),
    positionY: 85 + 370 * Math.floor(index / 3),
  }));
  const links = [
    "冷えると",
    "集まると",
    "降らせる",
    "集まって",
    "流れ込む",
  ].map((label, index) => ({
    id: "link" + index,
    label,
    mapId,
    sourceConceptId: concepts[index].id,
    targetConceptId: concepts[index + 1].id,
  }));
  return { mapType, mapId, concepts, links };
}

function flow(completed) {
  const now = new Date().toISOString();
  const stages = mapTypes.map((type, orderIndex) => ({
    id: "00000000-0000-4000-8000-00000000020" + (orderIndex + 1),
    sessionId,
    stageType: type + "_MAP",
    orderIndex,
    status: completed ? "COMPLETED" : "PENDING",
    startedAt: completed ? now : null,
    completedAt: completed ? now : null,
    mapId: completed ? snapshot(type).mapId : null,
  }));
  return {
    session: {
      id: sessionId,
      protocolKey,
      status: completed ? "COMPLETED" : "IN_PROGRESS",
      startedAt: now,
      completedAt: completed ? now : null,
      groupActivitySeconds: 900,
      lessonVideoUrl: null,
      integrationDeadlineMode: "manual_only",
      studyGroup: null,
    },
    stages,
    currentStage: completed ? null : stages[0],
    nextStage: completed ? null : stages[1],
    currentMapSubmitted: false,
    currentIntegrationMapExists: false,
    currentMapAutoSubmittedAt: null,
    serverNow: now,
  };
}

async function openSession(page, origin, mapType) {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname))
    throw new Error("Item75 learner fixtures require loopback");
  const path = "/sessions/" + sessionId;
  const completed = Boolean(mapType);
  const mapsPath = "/api" + path + "/completed-maps";
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const ok = (json) => route.fulfill({ json });
    if (
      pathname === "/api/experiment-client/claim" &&
      request.method() === "POST"
    )
      return ok({
        clientId: sessionId,
        ownership: "OWNED",
        deviceGeneration: 1,
      });
    if (
      pathname === "/api" + path + "/delivery-status" &&
      request.method() === "POST"
    )
      return ok({ reportSaved: true });
    if (request.method() === "GET") {
      if (pathname === "/api/me")
        return ok({
          role: "learner",
          sessionId,
          protocolKey,
          flowAvailable: true,
          flowMode: "enabled",
          runState: "RUNNING",
        });
      if (pathname === "/api/experiment-status")
        return ok({ state: "RUNNING", endedAt: null });
      if (pathname === "/api/experiment-material")
        return ok({
          sbInstructions: instructions,
          kbInstructions: instructions,
          integrationInstructions: instructions,
        });
      if (pathname === "/api" + path + "/flow") return ok(flow(completed));
      if (completed && pathname === mapsPath)
        return ok({
          maps: mapTypes.map((type) => ({
            mapType: type,
            status: "submitted",
          })),
        });
      if (completed && pathname === mapsPath + "/" + mapType)
        return ok(snapshot(mapType));
      if (pathname === "/api/health") return ok({ database: true });
    }
    return route.fulfill({
      status: 404,
      json: { error: "unexpected_item75_learner_request" },
    });
  });
  await page.addInitScript(() =>
    sessionStorage.setItem("stage1-access-token", "TEST_ONLY_ITEM75_LEARNER"),
  );
  await page.goto(new URL(path, origin).href);
  if (!completed) {
    const longText =
      '.session-current-panel section[aria-label="P04 課題説明"] > p';
    await page.locator(longText).filter({ hasText: "人工教材" }).waitFor();
    return {
      target: ".session-current-panel > .session-primary-button",
      longText,
    };
  }
  await page
    .getByRole("button", { name: titles[mapType] + "を開く", exact: true })
    .click();
  const view = page.getByRole("region", {
    name: titles[mapType] + "（読み取り専用）",
    exact: true,
  });
  await view.locator(".concept-node").nth(5).waitFor();
  await page.waitForFunction(() => {
    const canvas = document.querySelector(".map-study-preview .concept-canvas");
    const nodes = Array.from(canvas?.querySelectorAll(".concept-node") ?? []);
    if (!canvas || nodes.length !== 6 || document.fonts.status !== "loaded")
      return false;
    // Same post-ResizeObserver readiness check as verify-learner-review-width.
    const height = Math.max(
      560,
      ...nodes.map(
        (node) => parseFloat(node.style.top) + node.offsetHeight + 100,
      ),
    );
    return (
      Number(canvas.style.getPropertyValue("--reference-fit-zoom")) > 0 &&
      Math.abs(parseFloat(canvas.style.height) - height) < 1
    );
  });
  return {
    target: '.map-study-controls button[aria-label$="を拡大"]',
    longText: '.map-study-preview [data-concept-id="node0"] > h3',
  };
}

export const scenes = [
  {
    id: "learner-flow",
    label: "学習の進行",
    open: (page, origin) => openSession(page, origin),
  },
  ...mapTypes.map((mapType) => ({
    id: "learner-review-" + mapType.toLowerCase(),
    label: "提出済み" + titles[mapType],
    open: (page, origin) => openSession(page, origin, mapType),
  })),
];
