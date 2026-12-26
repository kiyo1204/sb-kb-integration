import { checkLinkEndpoints } from "./check-link-endpoints";
import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";
import { createServer } from "vite";
const id = (n: number) =>
  `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const sid = id(1),
  mid = id(2),
  lid = id(3),
  stage = id(4),
  now = new Date().toISOString();
const initialMap = {
  id: mid,
  type: "PRIOR",
  status: "DRAFT",
  title: "Synthetic SB",
  sessionId: sid,
  sessionStageId: stage,
  sessionStageStatus: "IN_PROGRESS",
  sessionProtocolKey: "SBKB_INTEGRATION_V1",
  kitDefinitionId: null as string | null,
  kitDefinitionName: null as string | null,
  basedOnMapId: null,
  submittedAt: null as string | null,
  concepts: [5, 6, 7].map((n, i) => ({
    id: id(n),
    mapId: mid,
    label: `MOCK ${i}`,
    positionX: 80 + i * 300,
    positionY: 250,
    createdAt: now,
    updatedAt: now,
  })),
  links: [
    {
      id: lid,
      mapId: mid,
      label: "MOCK relation",
      sourceConceptId: id(5),
      targetConceptId: id(6),
      labelPositionX: 450,
      labelPositionY: 180,
      kitLinkItemId: null as string | null,
      provenance: [] as unknown[],
    },
  ],
  kitConcepts: [],
  kitLinks: [] as { kitLinkItemId: string; label: string; used: boolean }[],
  availableKitDefinitions: [] as { id: string; name: string }[],
};
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 } });
await vite.listen();
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL ?? "msedge",
  headless: true,
});
const requestedViewport = process.env.LINK_RECONNECTION_VIEWPORT
  ? Number(process.env.LINK_RECONNECTION_VIEWPORT)
  : null;
if (requestedViewport !== null && ![1366, 1440].includes(requestedViewport)) {
  throw new Error("LINK_RECONNECTION_VIEWPORT must be 1366 or 1440");
}
async function drag(page: Page, endpoint: string, concept: string) {
  await page.getByRole("button", { name: "全体表示", exact: true }).click();
  const h = page.locator(`[data-connector-id="${lid}"] .is-${endpoint}`),
    c = page.locator(`[data-concept-id="${concept}"]`);
  await h.scrollIntoViewIfNeeded();
  const hb = await h.boundingBox();
  assert.ok(hb);
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await c.scrollIntoViewIfNeeded();
  const cb = await c.boundingBox();
  assert.ok(cb);
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2, {
    steps: 5,
  });
  await page.mouse.up();
}
try {
  for (const width of requestedViewport ? [requestedViewport] : [1366, 1440]) {
    const map = structuredClone(initialMap);
    const page = await browser.newPage({
      viewport: { width, height: width === 1366 ? 768 : 900 },
    });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) =>
      console.error("SYNTHETIC_PAGE_ERROR", e.message),
    );
    await page.addInitScript(() =>
      sessionStorage.setItem("stage1-access-token", "SYNTHETIC_ONLY"),
    );
    let reject = false,
      matchedSavedKit = false,
      positionReject = false,
      conflict = false,
      patches = 0,
      deletions = 0,
      positionWrites = 0,
      savedPosition = null as { labelPositionX: number; labelPositionY: number } | null,
      submits = 0,
      conceptReject = false,
      ended = false,
      preflightStatus = 200,
      patchGate: Promise<void> | null = null,
      preflight: (() => Promise<void>) | null = null;
    let positionRequests = 0;
    const positionResponses: number[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === `/api/links/${lid}/position`) {
        positionRequests++;
      }
    });
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === `/api/links/${lid}/position`) {
        positionResponses.push(response.status());
      }
    });
    await page.route("**/api/**", async (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      let body: unknown = {};
      if (path === "/api/me")
        body = {
          role: "learner",
          sessionId: sid,
          protocolKey: "SBKB_INTEGRATION_V1",
          flowAvailable: true,
          runState: "RUNNING",
        };
      else if (path === "/api/experiment-client/claim")
        body = { clientId: id(10), ownership: "OWNED", deviceGeneration: 1 };
      else if (path === "/api/experiment-material")
        body = {
          sbInstructions: "MOCK SB",
          kbInstructions: "MOCK KB",
          integrationInstructions: "MOCK integration",
        };
      else if (path.endsWith("/flow"))
        body = {
          session: {
            id: sid,
            status: "IN_PROGRESS",
            protocolKey: map.sessionProtocolKey,
            groupActivitySeconds: 900,
          },
          serverNow: now,
          currentMapSubmitted: false,
          currentIntegrationMapExists: map.type === "INTEGRATION",
          currentMapAutoSubmittedAt: null,
          currentStage: {
            id: stage,
            stageType: map.type + "_MAP",
            status: "IN_PROGRESS",
            startedAt: now,
            mapId: mid,
          },
          stages: [
            {
              id: stage,
              stageType: map.type + "_MAP",
              status: "IN_PROGRESS",
              mapId: mid,
              orderIndex: 1,
            },
          ],
          nextStage: null,
        };
      else if (path === `/api/maps/${mid}`) {
        if (preflight) await preflight();
        if (preflightStatus !== 200)
          return route.fulfill({
            status: preflightStatus,
            json: {
              error:
                preflightStatus === 409
                  ? "experiment_client_stale"
                  : "unauthorized",
            },
          });
        body = map;
      } else if (path === "/api/experiment-status")
        body = { state: ended ? "ENDED" : "RUNNING" };
      else if (req.method() === "POST" && path === `/api/maps/${mid}/submit`) {
        submits++;
        map.status = "SUBMITTED";
        map.submittedAt = new Date().toISOString();
        body = { id: mid, type: map.type, status: "SUBMITTED", submittedAt: map.submittedAt };
      }
      else if (path.endsWith("/access")) body = { access: "ALLOWED" };
      else if (path.endsWith("/undo-redo"))
        body = {
          status: "AVAILABLE",
          canUndo: true,
          canRedo: true,
          sequenceNumber: patches,
        };
      else if (path.endsWith("/events"))
        body = { logSaved: true, eventId: id(99), sequenceNumber: "1" };
      else if (path === `/api/maps/${mid}/kit-feedback` || path === `/api/maps/${mid}/kit-graph-signature`) {
        const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        const mapSignature = JSON.stringify([
          mid,
          map.kitDefinitionId,
          [...map.concepts].sort(byId).map(({ id, label }) => [id, label]),
          [...map.links].sort(byId).map(({ id, label, sourceConceptId, targetConceptId }) => [id, label, sourceConceptId, targetConceptId]),
        ]);
        const matched = matchedSavedKit && !new URL(req.url()).searchParams.has("preview") &&
          map.links[0]?.sourceConceptId === id(5) && map.links[0]?.targetConceptId === id(6);
        body = path.endsWith("/kit-graph-signature") ? { mapSignature } : {
          configurationComplete: true,
          matched,
          message: "Synthetic connection preview",
          concepts: { matched: 3, total: 3 },
          relations: { matched: matched ? 1 : 0, total: 1 },
          linkResults: matched ? [{ linkId: lid, matched: true }] : [],
          missingPairs: [{ from: "MOCK 0", to: "MOCK 1" }],
          mapSignature,
          logSaved: null,
        };
      }
      else if (path === `/api/links/${lid}/position`) {
        positionWrites++;
        if (positionReject)
          return route.fulfill({
            status: 503,
            json: { error: "synthetic_link_position_failure", message: "Synthetic link position failure" },
          });
        const payload = req.postDataJSON() as {
          labelPositionX: number;
          labelPositionY: number;
        };
        savedPosition = {
          labelPositionX: payload.labelPositionX,
          labelPositionY: payload.labelPositionY,
        };
        Object.assign(map.links[0], savedPosition);
        body = { id: lid, mapId: mid, ...savedPosition, updatedAt: now };
      } else if (path.endsWith("/reconnect")) {
        patches++;
        const payload=req.postDataJSON();
        assert.deepEqual(payload.expectedConnection,{sourceConceptId:map.links[0].sourceConceptId,targetConceptId:map.links[0].targetConceptId},"draft always sends original saved connection");
        if(conflict){
          map.links[0]={...map.links[0],sourceConceptId:id(5),targetConceptId:id(6)};
          return route.fulfill({status:409,json:{error:"link_connection_conflict",operationCommitted:false,message:"保存元の接続が変更されています。接続は未保存です。編集を取消し、最新の接続を確認してください。"}});
        }
        if (reject)
          return route.fulfill({
            status: 503,
            json: { message: "Synthetic reconnect failure" },
          });
        map.links[0].sourceConceptId = req.postDataJSON().sourceConceptId;
        map.links[0].targetConceptId = req.postDataJSON().targetConceptId;
        body = { ...map.links[0], updatedAt: now };
        if (patchGate) await patchGate;
      } else if (
        req.method() === "DELETE" &&
        path === `/api/concepts/${id(6)}`
      ) {
        deletions++;
        map.concepts = map.concepts.filter((c) => c.id !== id(6));
        map.links = [];
        body = { id: id(6) };
      } else if (path.endsWith("/concepts") && req.method() === "POST") {
        if (conceptReject)
          return route.fulfill({
            status: 503,
            json: { message: "Synthetic concept failure" },
          });
        body = {
          id: id(20 + map.concepts.length),
          mapId: mid,
          ...req.postDataJSON(),
          createdAt: now,
          updatedAt: now,
        };
        map.concepts.push(body as (typeof map.concepts)[number]);
        return route.fulfill({ status: 201, json: body });
      }
      return route.fulfill({ json: body });
    });
    await page.goto(vite.resolvedUrls!.local[0] + `maps/${mid}`, {
      waitUntil: "commit",
    });
    await page
      .locator(".concept-canvas")
      .waitFor({ timeout: 30_000 })
      .catch(async (e) => {
        console.error((await page.locator("body").innerText()).slice(0, 1400));
        throw e;
      });
    const root = `[data-connector-id="${lid}"]`,
      region = page.getByRole("region", { name: "保存済みリンクの接続編集" });
    const editConnectionButton = page
      .getByRole("complementary", { name: "マップ編集", exact: true })
      .getByRole("button", { name: "接続を編集", exact: true });
    const disconnectSbButton = page.getByRole("complementary", { name: "マップ編集", exact: true }).getByRole("button", { name: "接続を解除", exact: true });
    await page.evaluate(() => {
      const targetWindow = window as Window & {
        __sbLinkPointerTrace?: Array<Record<string, unknown>>;
      };
      targetWindow.__sbLinkPointerTrace = [];
      for (const type of ["pointerdown", "pointermove", "pointerup"]) {
        document.addEventListener(type, (event) => {
          const pointer = event as PointerEvent,
            target = event.target as Element | null,
            hit = document.elementFromPoint(pointer.clientX, pointer.clientY);
          targetWindow.__sbLinkPointerTrace?.push({
            type,
            x: pointer.clientX,
            y: pointer.clientY,
            targetClass: target?.getAttribute("class"),
            hitClass: hit?.getAttribute("class"),
            isPrimary: pointer.isPrimary,
            button: pointer.button,
          });
        }, true);
      }
    });
    async function begin() {
      await page.locator(root + " .link-connector-label").dblclick();
      await region.waitFor();
    }

    async function beginFromDrawer() {
      await page.locator(root + " .link-connector-label").click();
      await (map.type === "PRIOR" ? disconnectSbButton : editConnectionButton).click();
      await region.waitFor();
    }

    async function cancel() {
      await page
        .getByRole("button", { name: "接続編集を取消", exact: true })
        .click();
      await page.locator(".is-reconnecting").waitFor({ state: "detached" });
    }
    async function moveDraftLabel() {
      const label = page.locator(root + ".is-reconnecting .link-connector-label");
      const before = await page.locator(root + ".is-reconnecting").evaluate((element) => ({
        left: (element as HTMLElement).style.left,
        top: (element as HTMLElement).style.top,
      }));
      const bounds = await label.boundingBox();
      assert.ok(bounds);
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        bounds.x + bounds.width / 2 + 64,
        bounds.y + bounds.height / 2 + 38,
        { steps: 6 },
      );
      await page.mouse.up();
      const after = await page.locator(root + ".is-reconnecting").evaluate((element) => ({
        left: (element as HTMLElement).style.left,
        top: (element as HTMLElement).style.top,
      }));
      assert.notDeepEqual(after, before, "the detached link body can be moved");
      assert.equal(await label.innerText(), "MOCK relation", "moving retains the saved link label");
      return after;
    }
    // A real label drag preserves the position save and does not detach/select.
    for(const delta of [30,-30]){
      const label=page.locator(root+" .link-connector-label");await label.scrollIntoViewIfNeeded();
      const rect=await label.boundingBox();assert.ok(rect);
      const connector = page.locator(root);
      const beforePosition = await connector.getAttribute("style");
      positionRequests = 0;
      positionResponses.length = 0;
      await page.evaluate(() => {
        const targetWindow = window as Window & {
          __sbLinkPointerTrace?: Array<Record<string, unknown>>;
        };
        targetWindow.__sbLinkPointerTrace = [];
      });
      const startHit = await page.evaluate((point) =>
        document.elementFromPoint(point.x, point.y)?.getAttribute("class"),
      { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();
      const moved=page.waitForResponse(r=>r.request().method()==="PATCH"&&new URL(r.url()).pathname===`/api/links/${lid}/position`);
      await page.mouse.move(rect.x+rect.width/2+delta,rect.y+rect.height/2,{steps:4});await page.mouse.up();
      try {
        const response = await moved;
        assert.equal(response.status(),200);
        assert.equal(positionRequests,1,"one saved-link drag sends one position PATCH");
        const afterPosition = await connector.getAttribute("style");
        const pointerTrace = await page.evaluate(() => {
          const targetWindow = window as Window & {
            __sbLinkPointerTrace?: Array<Record<string, unknown>>;
          };
          return targetWindow.__sbLinkPointerTrace ?? [];
        });
        console.log("SAVED_LINK_MOVE_RESULT", JSON.stringify({
          viewport: width,
          linkId: lid,
          delta,
          startHit,
          beforePosition,
          afterPosition,
          positionRequests,
          positionWrites,
          responseStatus: response.status(),
          pointerTrace,
        }));
      } catch (error) {
        const point = { x: rect.x + rect.width / 2 + delta, y: rect.y + rect.height / 2 };
        const diagnostic = await page.evaluate(({ linkId, point }) => {
          const targetWindow = window as Window & {
            __sbLinkPointerTrace?: Array<Record<string, unknown>>;
          };
          const currentLabel = document.querySelector(
            `[data-connector-id="${linkId}"] .link-connector-label`,
          ) as HTMLElement | null;
          return {
            finalHitClass: document.elementFromPoint(point.x, point.y)?.getAttribute("class"),
            labelBounds: currentLabel?.getBoundingClientRect().toJSON(),
            canvasBounds: document.querySelector(".concept-canvas")?.getBoundingClientRect().toJSON(),
            labelStyle: currentLabel?.parentElement?.getAttribute("style"),
            pointerTrace: targetWindow.__sbLinkPointerTrace ?? [],
          };
        }, { linkId: lid, point });
        console.error("SAVED_LINK_MOVE_DIAGNOSTIC", JSON.stringify({
          viewport: width,
          linkId: lid,
          delta,
          startHit,
          beforePosition,
          afterPosition: await connector.getAttribute("style"),
          positionRequests,
          positionWrites,
          positionResponses,
          ...diagnostic,
        }));
        throw error;
      }
      assert.equal(await page.locator(".is-reconnecting").count(),0);assert.equal(await page.locator(".map-editor-drawer").count(),0);
    }
    assert.equal(positionWrites,2);assert.equal(map.links[0].labelPositionX,450);
    // The shared click delay leaves time to double-click without opening the drawer first.
    const label = page.locator(root + " .link-connector-label");
    await label.scrollIntoViewIfNeeded();
    const beforeClick = await label.boundingBox();
    const canvasBefore = await page.locator(".concept-canvas").boundingBox();
    const viewportBefore = await page.locator(".concept-canvas-viewport").boundingBox();
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await label.click();
    assert.equal(await page.locator(".map-editor-drawer").count(), 0);
    await page.clock.runFor(300);
    await page.locator(root + ".is-selected").waitFor();
    assert.equal(await page.locator(root + ".is-selected").count(), 1);
    assert.equal(
      await page
        .getByRole("button", { name: "接続を解除", exact: true })
        .count(),
      1,
    );
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    assert.equal(patches, 0);
    assert.deepEqual(await label.boundingBox(), beforeClick);
    const canvasAfter = await page.locator(".concept-canvas").boundingBox();
    assert.ok(canvasBefore && canvasAfter);
    assert.deepEqual({ x: canvasAfter.x, y: canvasAfter.y, height: canvasAfter.height },
      { x: canvasBefore.x, y: canvasBefore.y, height: canvasBefore.height });
    assert.ok(canvasAfter.width <= canvasBefore.width, "the SB drawer may narrow the surface");
    const viewportAfter = await page.locator(".concept-canvas-viewport").boundingBox();
    const drawerAfter = await page.locator(".sb-link-editor-drawer").boundingBox();
    if (!viewportBefore || !viewportAfter || !drawerAfter) throw new Error("Missing viewport or drawer bounds");
    if (await page.locator(".learner-board").count() === 1) {
      assert.deepEqual(viewportAfter, viewportBefore, "floating drawer must preserve the viewport");
      const placement = await page.locator(".sb-link-editor-drawer").evaluate(el => {
        const { position, right } = getComputedStyle(el);
        return { position, inset: parseFloat(right), windowWidth: window.innerWidth };
      });
      assert.equal(placement.position, "fixed");
      assert.ok(drawerAfter.x >= viewportAfter.x && drawerAfter.y >= viewportAfter.y &&
        drawerAfter.x + drawerAfter.width <= viewportAfter.x + viewportAfter.width &&
        drawerAfter.y + drawerAfter.height <= viewportAfter.y + viewportAfter.height,
        "floating drawer stays completely inside the viewport");
      assert.equal(drawerAfter.x + drawerAfter.width, placement.windowWidth - placement.inset,
        "floating drawer aligns to the right inset");
    } else {
      assert.ok(drawerAfter.x >= viewportAfter.x + viewportAfter.width, "legacy drawer is adjacent to the canvas");
    }
    assert.deepEqual([map.links[0].id, map.links[0].sourceConceptId, map.links[0].targetConceptId, map.links[0].labelPositionX, map.links[0].labelPositionY], [lid, id(5), id(6), 450, 180]);
    await page.clock.resume();
    await page
      .getByRole("button", { name: "編集欄を閉じる", exact: true })
      .click();

    // Preserve a nonzero scroll position and magnification when the selected label remains visible.
    const sbViewport = page.locator(".concept-canvas-viewport");
    const sbZoomControls = page.getByRole("group", { name: "マップの表示倍率" });
    for (let step = 0; step < 12 && !(await sbZoomControls.innerText()).includes("150%"); step++)
      await sbZoomControls.getByRole("button", { name: "マップを拡大", exact: true }).click();
    assert.match(await sbZoomControls.innerText(), /150%/);
    const readSbScroll = () => sbViewport.evaluate(el => [el.scrollLeft, el.scrollTop]);
    await sbViewport.evaluate(el => el.scrollTo(24, 33));
    assert.deepEqual(await readSbScroll(), [24, 33], "nonzero scroll must be achievable before selection");
    const sbSelectionGraph = structuredClone(map.links[0]);
    await label.click();
    await disconnectSbButton.waitFor();
    assert.deepEqual(await readSbScroll(), [24, 33]);
    assert.match(await sbZoomControls.innerText(), /150%/);
    assert.deepEqual(map.links[0], sbSelectionGraph);
    await page.getByRole("button", { name: "編集欄を閉じる", exact: true }).click();
    assert.deepEqual(await readSbScroll(), [24, 33], "closing preserves the nonzero scroll position");
    await sbZoomControls.getByRole("button", { name: "全体表示", exact: true }).click();

    await begin();
    const savedBeforeDraft = structuredClone(map.links[0]);
    const unconnectedWarning = page.locator(
      ".map-editor-unconnected-link-warning",
    );
    assert.match(await unconnectedWarning.innerText(), /未接続のリンクがあります/);
    assert.equal(await page.locator(root + " .is-connected").count(), 0);
    assert.equal(await page.locator(root + " .link-connector-label").innerText(), "MOCK relation");
    await moveDraftLabel();
    assert.equal(positionWrites, 2, "draft movement does not write the saved label position");
    assert.deepEqual(map.links[0], savedBeforeDraft, "draft movement does not change the saved link");
    assert.equal(await page.locator(root + " .is-connected").count(), 0);
    assert.equal(patches, 0);
    assert.ok(
      await page
        .getByRole("button", { name: "最終提出", exact: true })
        .isDisabled(),
    );
    assert.ok(
      await page
        .getByRole("button", { name: "元に戻す", exact: true })
        .isDisabled(),
    );
    await drag(page, "source", id(6));
    assert.equal(await page.locator(root + " .is-connected").count(), 1);
    assert.match(await unconnectedWarning.innerText(), /未接続のリンクがあります/);
    assert.equal(patches, 0);
    assert.deepEqual(map.links[0], savedBeforeDraft, "one connected endpoint remains unsaved");
    // Node creation is independent of a saved-link connection draft.
    for (const failure of [true, false]) {
      conceptReject = failure;
      await page.getByRole("button", { name: "＋ 概念", exact: true }).click();
      await page.getByLabel("概念名", { exact: true }).fill("MOCK added");
      const response = page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/concepts"),
      );
      await page
        .getByRole("button", { name: "概念を追加", exact: true })
        .click();
      assert.equal((await response).status(), failure ? 503 : 201);
      if (failure) {
        await page
          .getByText("Synthetic concept failure", { exact: true })
          .waitFor();
        await page
          .getByRole("button", { name: "キャンセル", exact: true })
          .click();
      }
      assert.equal(await page.locator(".is-reconnecting").count(), 1);
      assert.equal(await page.locator(root + " .is-connected").count(), 1);
    }
    await cancel();
    assert.equal(patches, 0);
    assert.equal(positionWrites, 2, "cancel discards the unsaved position change");
    assert.equal(await page.locator(root + " .link-connector-label").innerText(), "MOCK relation");
    assert.equal(
      await unconnectedWarning.count(),
      0,
      "cancel restores the persisted connection and clears the warning",
    );
    assert.deepEqual(map.links[0], savedBeforeDraft, "cancel leaves the persisted link unchanged");
    await page.locator(root + " .link-connector-label").click();
    await page.getByRole("button", { name: "接続を解除", exact: true }).focus();
    await page.keyboard.press("Enter");
    await region.waitFor();
    await drag(page, "source", id(6));
    await moveDraftLabel();
    assert.equal(positionWrites, 2, "detached or one-sided movement is not saved early");
    reject = true;
    await drag(page, "target", id(7));
    await page
      .getByText("Synthetic reconnect failure", { exact: true })
      .waitFor();
    assert.equal(patches, 1);
    assert.equal(positionWrites, 2, "a failed reconnect does not save the pending position");
    assert.equal(await page.locator(".is-reconnecting").count(), 1);
    reject = false;
    const movedPositionSave = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/links/${lid}/position`,
    );
    await page
      .getByRole("button", { name: "接続の保存を再試行", exact: true })
      .click();
    await page.locator(".is-reconnecting").waitFor({ state: "detached" });
    assert.equal((await movedPositionSave).status(), 200);
    assert.equal(patches, 2);
    assert.equal(positionWrites, 3, "the completed reconnect saves the moved label position once");
    assert.equal(map.links[0].id, lid);
    assert.equal(map.links[0].sourceConceptId, id(6));
    assert.equal(map.links[0].targetConceptId, id(7));
    assert.equal(map.links[0].label, savedBeforeDraft.label);
    assert.ok(savedPosition);
    assert.equal(map.links[0].labelPositionX, savedPosition.labelPositionX);
    assert.equal(map.links[0].labelPositionY, savedPosition.labelPositionY);
    await page.getByText("接続とリンク位置を保存しました。", { exact: true }).waitFor();
    assert.notDeepEqual(
      savedPosition,
      { labelPositionX: 450, labelPositionY: 180 },
      "the moved link position is persisted after reconnect completes",
    );
    assert.equal(await page.locator(".map-editor-unconnected-link-warning").count(), 0);
    await begin();
    await drag(page, "source", id(5));
    await page.reload();
    await page.locator(root).waitFor();
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    assert.equal(patches, 2);
    // A changed/deleted saved source stops editing and refreshes the visible map.
    const savedLink = { ...map.links[0] };
    await begin();
    map.links[0] = { ...savedLink, label: "MOCK changed elsewhere" };
    await drag(page, "source", id(5));
    await drag(page, "target", id(7));
    await page
      .getByText(
        "保存元のリンクが変更または削除されたため、接続編集を停止しました。再読込して確認してください。",
        { exact: true },
      )
      .waitFor();
    assert.equal(patches, 2);
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    map.links[0] = savedLink;
    await page.reload();
    await page.locator(root).waitFor();
    await begin();
    map.links = [];
    await drag(page, "source", id(5));
    await drag(page, "target", id(7));
    await page
      .getByText(
        "保存元のリンクが変更または削除されたため、接続編集を停止しました。再読込して確認してください。",
        { exact: true },
      )
      .waitFor();
    assert.equal(await page.locator(root).count(), 0);
    assert.equal(patches, 2);
    map.links = [savedLink];
    await page.reload();
    await page.locator(root).waitFor();
    // The actual line hit target supports double click without consuming a node click.
    const line = page.locator(".concept-edge-hit-target").first();
    await line.scrollIntoViewIfNeeded();
    const point = await line.evaluate((el) => {
      const path = el as SVGPathElement,
        p = path.getPointAtLength(path.getTotalLength() * 0.25),
        m = path.getScreenCTM()!;
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    });
    await page.mouse.dblclick(point.x, point.y);
    await region.waitFor();
    await cancel();
    assert.equal(patches, 2);
    // A second saved link cannot replace the current unsaved draft.
    map.links.push({
      ...savedLink,
      id: id(33),
      label: "MOCK other",
      labelPositionX: 680,
      labelPositionY: 160,
    });
    await page.reload();
    await page.locator(root).waitFor();
    await begin();
    await page
      .locator(`[data-connector-id="${id(33)}"] .link-connector-label`)
      .dblclick();
    await page
      .getByText(
        "接続編集中のリンクを完成または取消してから、別の接続を編集してください。",
        { exact: true },
      )
      .waitFor();
    assert.equal(await page.locator(root + ".is-reconnecting").count(), 1);
    await cancel();
    map.links = [savedLink];
    await page.reload();
    await page.locator(root).waitFor();
    await begin();
    await drag(page, "source", id(5));
    await page
      .getByRole("link", { name: /^(?:← )?セッション画面へ戻る$/ })
      .click();
    await page.waitForURL("**/sessions/" + sid);
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    assert.equal(patches, 2);
    await page.goto(vite.resolvedUrls!.local[0] + `maps/${mid}`, {
      waitUntil: "commit",
    });
    await page.locator(root).waitFor();
    // A late preflight after the page becomes read-only must never send PATCH.
    await begin();
    let release = () => {};
    const blocked = new Promise<void>((r) => {
      release = r;
    });
    preflight = () => blocked;
    await drag(page, "source", id(5));
    await drag(page, "target", id(7));
    await page.context().setOffline(true);
    await page.locator(".is-reconnecting").waitFor({ state: "detached" });
    release();
    preflight = null;
    await page.context().setOffline(false);
    assert.equal(patches, 2);
    await page.reload();
    await page.locator(root).waitFor();
    for (const code of [401, 409]) {
      await begin();
      preflightStatus = code;
      await drag(page, "source", id(5));
      await drag(page, "target", id(7));
      await page
        .getByText(
          "接続編集を停止しました。利用権限または保存元を確認できません。再読込して確認してください。",
          { exact: true },
        )
        .waitFor();
      assert.equal(await page.locator(".is-reconnecting").count(), 0);
      assert.equal(patches, 2);
      preflightStatus = 200;
      await page.reload();
      await page.locator(root).waitFor();
    }
    await begin();
    ended = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page
      .getByRole("heading", { name: "実施は終了しました", exact: true })
      .waitFor();
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    assert.equal(patches, 2);
    ended = false;
    // A pending reconnect forbids another edit in this binding. A new
    // authorized editor may delete it after reading the committed graph.
    // The original reply still must not resurrect the deleted link.
    const rebind = () =>
      page.evaluate(async ({ sessionId, clientId }) => {
        const authModule = "/src/auth-client.ts";
        const auth = await import(authModule);
        const owner = auth.registerExperimentClientOwner(sessionId);
        auth.bindExperimentClient({
          secret: "SYNTHETIC_SCREEN",
          generation: 2,
          clientId,
        }, owner);
      }, { sessionId: sid, clientId: id(11) });
    await page.reload();
    await page.locator(root).waitFor();
    await begin();
    let finishPatch = () => {};
    patchGate = new Promise<void>((r) => {
      finishPatch = r;
    });
    const requestArrived = page.waitForRequest(
      (r) => r.method() === "PATCH" && r.url().endsWith("/reconnect"),
    );
    await drag(page, "source", id(5));
    await drag(page, "target", id(6));
    await requestArrived;
    const removedConcept = { ...map.concepts.find((c) => c.id === id(6))! };
    const locked = page.locator(`[data-concept-id="${id(6)}"]`);
    assert.equal(await locked.getAttribute("tabindex"), null);
    await page.keyboard.press("Enter");
    assert.equal(await page.locator(".map-editor-drawer").count(), 0);
    assert.equal(deletions, 0);
    const rebound = page.waitForResponse(
      (r) => new URL(r.url()).pathname === `/api/maps/${mid}` && r.request().method() === "GET",
    );
    await rebind();
    assert.equal((await rebound).status(), 200);
    await page.locator(".map-editor-save-status").filter({ hasText: "保存済み" }).waitFor();
    await page.locator(`[data-concept-id="${id(6)}"][tabindex="0"]`).waitFor();
    assert.equal(deletions, 0);
    await page.locator(`[data-concept-id="${id(6)}"]`).focus();
    await page.keyboard.press("Enter");
    await page
      .locator(".map-editor-drawer")
      .getByRole("button", { name: "削除", exact: true })
      .click();
    await page.getByRole("dialog", { name: "概念を削除しますか？", exact: true }).getByRole("button", { name: "削除する", exact: true }).click();
    await page.locator(root).waitFor({ state: "detached" });
    const patchReply = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().endsWith("/reconnect"),
    );
    finishPatch();
    const deletionRaceReply = await patchReply;
    assert.equal(deletionRaceReply.status(), 200);
    await deletionRaceReply.finished();
    assert.equal(deletions, 1);
    patchGate = null;
    assert.equal(await page.locator(root).count(), 0);
    assert.equal(map.links.length, 0);
    map.concepts.push(removedConcept);
    map.links = [savedLink];
    // A conditional PATCH conflict must retain the draft, forbid blind retry,
    // and fetch the actual saved connection only when explicitly cancelled.
    await page.reload(); await page.locator(root).waitFor();
    await begin(); await drag(page,"source",id(5));
    conflict=true;
    const conflictReply=page.waitForResponse(r=>r.request().method()==="PATCH"&&r.url().endsWith("/reconnect"));
    await drag(page,"target",id(7)); assert.equal((await conflictReply).status(),409);
    await region.getByRole("alert").waitFor();
    await page.getByText("接続編集中・未保存", { exact: true }).waitFor();
    assert.equal(await page.locator(".is-reconnecting").count(),1);
    assert.equal(await page.getByRole("button",{name:"接続の保存を再試行",exact:true}).count(),0);
    const conflictPatches=patches;
    await drag(page,"target",id(6));assert.equal(patches,conflictPatches);
    await cancel();assert.equal(patches,conflictPatches);
    assert.equal(await page.locator(".is-reconnecting").count(),0);
    conflict=false;
    await begin();await drag(page,"source",id(6));
    const freshReply=page.waitForResponse(r=>r.request().method()==="PATCH"&&r.url().endsWith("/reconnect"));
    await drag(page,"target",id(7));assert.equal((await freshReply).status(),200);
    await page.locator(".is-reconnecting").waitFor({state:"detached"});
    assert.equal(patches,conflictPatches+1);
    // Holding the same Map open across a binding change must not apply a
    // successful response from the old screen to the new editor.
    map.links = [{ ...savedLink, sourceConceptId: id(5), targetConceptId: id(6) }];
    await page.reload();
    await page.locator(root).waitFor();
    const savedEdge = page.locator(".concept-edge-hit-target");
    const savedLabel = `リンク ${lid}: MOCK 0 → MOCK relation → MOCK 1`;
    assert.equal(await savedEdge.getAttribute("aria-label"), savedLabel);
    await begin();
    patchGate = new Promise<void>((resolve) => { finishPatch = resolve; });
    const isReconnect = (r: { method(): string; url(): string }) =>
      r.method() === "PATCH" && new URL(r.url()).pathname === `/api/links/${lid}/reconnect`;
    const oldRequest = page.waitForRequest(isReconnect);
    await drag(page, "source", id(5));
    await drag(page, "target", id(7));
    await oldRequest;
    let finishRead!: () => void;
    const heldRead = new Promise<void>((resolve) => { finishRead = resolve; });
    preflight = () => heldRead;
    const nextRead = page.waitForResponse(
      (r) => new URL(r.url()).pathname === `/api/maps/${mid}` && r.request().method() === "GET",
    );
    await rebind();
    await page.locator(".is-reconnecting").waitFor({ state: "detached" });
    const oldReply = page.waitForResponse((r) => isReconnect(r.request()));
    finishPatch();
    const response = await oldReply;
    assert.equal(response.status(), 200);
    await response.finished();
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    patchGate = null;
    assert.equal(map.links[0].targetConceptId, id(7), "fixture accepted the old write");
    assert.equal(await savedEdge.getAttribute("aria-label"), savedLabel);
    assert.equal(await page.getByText("接続を保存しました。", { exact: true }).count(), 0);
    // Only the read in the new binding may update the visible connection.
    assert.equal(await page.locator(".map-editor-submit-button").isDisabled(), true);
    finishRead();
    assert.equal((await nextRead).status(), 200);
    preflight = null;
    await page.locator(".map-editor-save-status").filter({ hasText: "保存済み" }).waitFor();
    assert.equal(await savedEdge.getAttribute("aria-label"), `リンク ${lid}: MOCK 0 → MOCK relation → MOCK 2`);

    // New-flow KB reuses the saved-link draft without releasing its Kit part.
    // Only synthetic API fixtures are used; no existing research DB is touched.
    const kbPartId = id(44);
    map.type = "KB";
    map.kitDefinitionId = id(45);
    map.kitDefinitionName = "Synthetic Kit";
    map.kitLinks = [{ kitLinkItemId: kbPartId, label: savedLink.label, used: true }];
    map.links = [
      { ...savedLink, kitLinkItemId: kbPartId, provenance: [{ kitLinkItemId: kbPartId }] },
    ];
    const kitOriginal = structuredClone(map.links[0]);
    const kbInitialPatches = patches;
    await page.reload();
    await page.locator(root).waitFor();
    const kitPart = page.locator(".kit-palette-part.is-link");
    assert.equal(await kitPart.count(), 1);
    assert.equal(await kitPart.isDisabled(), true);
    assert.match(await kitPart.innerText(), /使用済み/);
    await beginFromDrawer();
    assert.equal(await page.locator(root + ".is-reconnecting").count(), 1);
    assert.equal(await kitPart.isDisabled(), true, "saved Kit part must stay used during draft");
    assert.match(await kitPart.innerText(), /使用済み/);
    assert.equal(await page.getByRole("button", { name: "最終提出", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "元に戻す", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "やり直す", exact: true }).isDisabled(), true);
    assert.match(await page.locator("#kb-submission-guidance").innerText(), /接続編集中/);
    assert.equal(patches, kbInitialPatches, "detach must not write the saved link");
    await drag(page, "source", id(5));
    assert.equal(patches, kbInitialPatches, "one-sided KB draft must not PATCH");
    const submitsBeforePreview = submits;
    const previewResponse = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/maps/${mid}/kit-feedback`,
    );
    await page.getByRole("button", { name: "一時提出", exact: true }).click();
    const preview = await previewResponse;
    assert.equal(preview.status(), 200);
    assert.equal(preview.request().method(), "GET");
    const previewParams = new URL(preview.url()).searchParams;
    assert.equal(previewParams.get("preview"), "1");
    assert.equal(previewParams.get("excludedLinkId"), lid);
    const feedback = page.getByRole("region", { name: "Kit-Buildの判定結果" });
    await feedback.getByText("接続編集中のヒントです。最終提出の判定には反映されません。", { exact: true }).waitFor();
    await feedback.getByText("関係 0/1", { exact: true }).waitFor();
    assert.doesNotMatch(await feedback.innerText(), /MOCK relation：(?:未接続|片側接続)/);
    assert.doesNotMatch(await feedback.innerText(), /不足する関係/,
      "main KB feedback does not show missing concept pairs");
    assert.equal(await page.locator(root + ".is-reconnecting").count(), 1);
    for (const name of ["最終提出", "元に戻す", "やり直す"]) {
      assert.equal(await page.getByRole("button", { name, exact: true }).isDisabled(), true);
    }
    assert.equal(patches, kbInitialPatches);
    assert.equal(submits, submitsBeforePreview);
    assert.deepEqual(map.links, [kitOriginal], "preview must preserve the saved Kit link");
    assert.deepEqual(map.kitLinks, [{ kitLinkItemId: kbPartId, label: kitOriginal.label, used: true }]);
    assert.equal(await kitPart.isDisabled(), true);
    assert.match(await kitPart.innerText(), /使用済み/);
    if (await page.locator(".learner-board").count() === 1) {
      // The feedback overlay owns the bottom panel in the full-screen layout.
      // Cancel from the active connector itself without closing its feedback.
      await page.locator(root + ".is-reconnecting").getByRole("button", { name: kitOriginal.label + "の接続編集を取消", exact: true }).click();
      await page.locator(root + ".is-reconnecting").waitFor({ state: "detached" });
    } else {
      await cancel();
    }
    await feedback.waitFor({ state: "hidden" });
    assert.deepEqual(map.links[0], kitOriginal, "cancel restores the same saved Kit link");
    assert.equal(await kitPart.isDisabled(), true);
    await begin();
    await drag(page, "source", id(5));
    await page.reload();
    await page.locator(root).waitFor();
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    assert.deepEqual(map.links[0], kitOriginal, "reload discards the unsaved KB draft");
    assert.equal(patches, kbInitialPatches);
    await begin();
    await drag(page, "source", id(5));
    reject = true;
    const rejectedKB = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/links/${lid}/reconnect`,
    );
    await drag(page, "target", id(6));
    assert.equal((await rejectedKB).status(), 503);
    await page.locator(".is-reconnecting").waitFor();
    assert.equal(await kitPart.isDisabled(), true);
    assert.deepEqual(map.links[0], kitOriginal, "failed PATCH cannot free or change the Kit link");
    reject = false;
    await cancel();
    assert.equal(patches, kbInitialPatches + 1);
    await beginFromDrawer();
    await drag(page, "target", id(6));
    await page.locator(root + ".is-reconnecting .is-target.is-connected").waitFor();
    assert.equal(await page.locator(root + ".is-reconnecting .is-source.is-connected").count(), 0);
    const savedKB = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/links/${lid}/reconnect`,
    );
    await drag(page, "source", id(5));
    assert.equal((await savedKB).status(), 200);
    await page.locator(".is-reconnecting").waitFor({ state: "detached" });
    assert.equal(patches, kbInitialPatches + 2);
    assert.equal(map.links[0].id, kitOriginal.id);
    assert.equal(map.links[0].sourceConceptId, id(5));
    assert.equal(map.links[0].targetConceptId, id(6));
    assert.equal(map.links[0].label, kitOriginal.label);
    assert.equal(map.links[0].labelPositionX, kitOriginal.labelPositionX);
    assert.equal(map.links[0].labelPositionY, kitOriginal.labelPositionY);
    assert.equal(map.links[0].kitLinkItemId, kitOriginal.kitLinkItemId);
    assert.deepEqual(map.links[0].provenance, kitOriginal.provenance);
    assert.equal(map.kitLinks[0].used, true);
    assert.equal(await kitPart.isDisabled(), true);
    await page.reload();
    await page.locator(root).waitFor();
    assert.equal(await kitPart.isDisabled(), true, "reloaded Kit part remains used");
    await page.getByRole("button", {
      name: `リンク ${lid}: MOCK 0 → ${kitOriginal.label} → MOCK 1`,
      exact: true,
    }).waitFor({ state: "attached" });
    const kbLabel = page.locator(root + " .link-connector-label");
    await kbLabel.scrollIntoViewIfNeeded();
    const kbLabelBounds = await kbLabel.boundingBox();
    assert.ok(kbLabelBounds);
    const kbPositionSaved = page.waitForResponse((response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/links/${lid}/position`,
    );
    const labelX = kbLabelBounds.x + kbLabelBounds.width / 2;
    const labelY = kbLabelBounds.y + kbLabelBounds.height / 2;
    await page.mouse.move(labelX, labelY);
    await page.mouse.down();
    await page.mouse.move(labelX + 16, labelY + 12, { steps: 4 });
    await page.mouse.up();
    assert.equal((await kbPositionSaved).status(), 200);
    const movedKB = structuredClone(map.links[0]);
    assert.notEqual(movedKB.labelPositionX, kitOriginal.labelPositionX);
    assert.equal(movedKB.id, kitOriginal.id);
    assert.equal(movedKB.label, kitOriginal.label);
    assert.equal(movedKB.sourceConceptId, id(5));
    assert.equal(movedKB.targetConceptId, id(6));
    await page.reload();
    const restoredKB = page.locator(root);
    await restoredKB.waitFor();
    const restoredKBPosition = await restoredKB.evaluate((element) => ({
      x: Number.parseFloat((element as HTMLElement).style.left),
      y: Number.parseFloat((element as HTMLElement).style.top),
    }));
    assert.deepEqual(restoredKBPosition, { x: movedKB.labelPositionX, y: movedKB.labelPositionY });
    assert.equal(await editConnectionButton.count(), 0);
    await page.locator(root + " .link-connector-label").click();

    // KBの単クリックでは、ダブルクリックとの競合を防ぐため
    // 編集欄が少し遅れて開く。
    await editConnectionButton.waitFor({ state: "visible" });
    assert.equal(await editConnectionButton.count(), 1);
    assert.equal(await page.locator(root + ".is-selected").evaluate((element) =>
      getComputedStyle(element).borderTopColor), "rgb(29, 78, 216)");


    const closeEditor = page.getByRole("button", { name: "編集欄を閉じる", exact: true });
    const finalKitSubmit = page.getByRole("button", { name: "最終提出", exact: true });
    matchedSavedKit = true;
    await closeEditor.click();
    await page.getByRole("button", { name: "一時提出", exact: true }).click();
    await feedback.getByText("関係 1/1", { exact: true }).waitFor();
    await feedback.getByRole("button", { name: "フィードバックを消す" }).click();
    assert.equal(await finalKitSubmit.isEnabled(), true, "a checked matching graph permits submission");
    await page.locator(root + " .link-connector-label").click();

    const reverseKit = page.getByRole("button", { name: "向きを反転", exact: true });
    const beforeReverseKit = structuredClone(map.links[0]);
    const kitPatchesBeforeReverse = patches;
    reject = true;
    await reverseKit.click();
    await page.getByRole("alert").filter({ hasText: "Synthetic reconnect failure" }).waitFor();
    assert.deepEqual(map.links[0], beforeReverseKit, "failed reversal preserves the Kit link");
    reject = false;
    await reverseKit.click();
    await page.getByText("リンクの向きを反転しました。", { exact: true }).waitFor();
    assert.deepEqual(map.links[0], { ...beforeReverseKit, sourceConceptId: id(6), targetConceptId: id(5) });
    await checkLinkEndpoints(page.locator(root));
    assert.equal(await kitPart.isDisabled(), true);
    await reverseKit.click();
    await page.getByText("リンクの向きを反転しました。", { exact: true }).waitFor();
    assert.deepEqual(map.links[0], beforeReverseKit);
    assert.equal(patches, kitPatchesBeforeReverse + 3);
    await closeEditor.click();
    assert.equal(await finalKitSubmit.isDisabled(), true, "reversing back must not revive the old matching result");
    assert.match(await page.locator("#kb-submission-guidance").innerText(), /^未確認です。/);
    matchedSavedKit = false;

    map.kitDefinitionId = null;
    map.kitDefinitionName = null;
    map.kitLinks = [];
    map.links = [savedLink];

    // New-flow integration: saved-link edits must be exclusive with Merge
    // and Kit assignment, and never persist half-connected links.
    map.type = "INTEGRATION";
    map.sessionProtocolKey = "SBKB_INTEGRATION_V1";
    map.availableKitDefinitions = [{ id: id(45), name: "Synthetic Kit" }];
    const integrationOriginal = structuredClone(map.links[0]);
    const integrationPatches = patches;
    await page.reload();
    await page.locator(root).waitFor();
    const mergeSelect = page.locator(".integration-concept-merge-form select").first();
    const kitSelect = page.locator("#integration-kit-definition");
    assert.equal(await mergeSelect.isDisabled(), false);
    assert.equal(await kitSelect.isDisabled(), false);
    await beginFromDrawer();
    assert.equal(await page.locator(root + ".is-reconnecting").count(), 1);
    assert.equal(await mergeSelect.isDisabled(), true, "Merge must be blocked during reconnect");
    assert.equal(await kitSelect.isDisabled(), true, "Kit assignment must be blocked during reconnect");
    assert.equal(await page.getByRole("button", { name: "最終提出", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "元に戻す", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "やり直す", exact: true }).isDisabled(), true);
    await drag(page, "source", id(7));
    assert.equal(patches, integrationPatches, "one endpoint must not persist");
    await cancel();
    assert.deepEqual(map.links[0], integrationOriginal);
    assert.equal(await mergeSelect.isDisabled(), false);
    assert.equal(await kitSelect.isDisabled(), false);

    await begin();
    await drag(page, "source", id(7));
    await page.reload();
    await page.locator(root).waitFor();
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    assert.deepEqual(map.links[0], integrationOriginal, "reload discards integration draft");
    assert.equal(patches, integrationPatches);

    await begin();
    await drag(page, "source", id(7));
    reject = true;
    const rejectedIntegration = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/links/${lid}/reconnect`,
    );
    await drag(page, "target", id(5));
    assert.equal((await rejectedIntegration).status(), 503);
    await page.locator(root + ".is-reconnecting").waitFor();
    assert.equal(await page.locator(".is-reconnecting").count(), 1);
    assert.deepEqual(map.links[0], integrationOriginal, "failed reconnect preserves source link");
    reject = false;
    await cancel();
    assert.equal(patches, integrationPatches + 1);

    await begin();
    await drag(page, "source", id(7));
    const savedIntegration = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && new URL(r.url()).pathname === `/api/links/${lid}/reconnect`,
    );
    await drag(page, "target", id(5));
    assert.equal((await savedIntegration).status(), 200);
    await page.locator(".is-reconnecting").waitFor({ state: "detached" });
    assert.equal(patches, integrationPatches + 2);
    assert.equal(map.links[0].id, integrationOriginal.id);
    assert.equal(map.links[0].sourceConceptId, id(7));
    assert.equal(map.links[0].targetConceptId, id(5));
    assert.equal(map.links[0].label, integrationOriginal.label);
    assert.equal(map.links[0].labelPositionX, integrationOriginal.labelPositionX);
    assert.equal(map.links[0].labelPositionY, integrationOriginal.labelPositionY);
    assert.deepEqual(map.links[0].provenance, integrationOriginal.provenance);
    await page.reload();
    await page.locator(root).waitFor();
    assert.equal(map.links[0].sourceConceptId, id(7));
    assert.equal(await mergeSelect.isDisabled(), false);

    // A stale source (e.g. rewritten in another tab by Merge) must stop the
    // integration draft before it issues PATCH.
    const integratedSaved = structuredClone(map.links[0]);
    await begin();
    map.links[0] = { ...integratedSaved, sourceConceptId: id(5) };
    await drag(page, "source", id(7));
    await drag(page, "target", id(6));
    await page.getByText(
      "保存元のリンクが変更または削除されたため、接続編集を停止しました。再読込して確認してください。",
      { exact: true },
    ).waitFor();
    assert.equal(patches, integrationPatches + 2, "stale Merge source must not PATCH");
    await page.reload();
    await page.locator(root).waitFor();

    await begin();
    ended = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.getByRole("heading", { name: "実施は終了しました", exact: true }).waitFor();
    assert.equal(await page.locator(".is-reconnecting").count(), 0);
    assert.equal(patches, integrationPatches + 2, "activity end must not save draft");
    ended = false;

    map.availableKitDefinitions = [];
    map.links = [savedLink];
    for (const [type, protocol] of [
      ["INTEGRATION", "STAGE1_6"],
      ["PRIOR", "STAGE1_4"],
    ]) {
      map.type = type;
      map.sessionProtocolKey = protocol;
      await page.reload();
      await page.locator(root).waitFor();
      await page.locator(root + " .link-connector-label").dblclick();
      assert.equal(await page.locator(".is-reconnecting").count(), 0);
      assert.equal(
        await page
          .getByRole("button", { name: /^(接続を編集|接続を解除)$/ })
          .count(),
        0,
      );
    }
    map.type = "PRIOR";
    map.sessionProtocolKey = "SBKB_INTEGRATION_V1";
    map.status = "DRAFT";
    map.submittedAt = null;
    map.links = [savedLink];
    await page.reload();
    await page.locator(root).waitFor();
    const savedPositionBeforeFailure = {
      labelPositionX: map.links[0].labelPositionX,
      labelPositionY: map.links[0].labelPositionY,
    };
    await begin();
    await moveDraftLabel();
    await drag(page, "source", id(5));
    positionReject = true;
    const reconnectSucceeded = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/links/${lid}/reconnect`,
    );
    const positionFailed = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/links/${lid}/position`,
    );
    await drag(page, "target", id(7));
    assert.equal((await reconnectSucceeded).status(), 200);
    assert.equal((await positionFailed).status(), 503);
    positionReject = false;
    await page.locator(".is-reconnecting").waitFor({ state: "detached" });
    await page.getByText(
      "接続は保存しましたが、リンク位置の保存を確認できません。再読み込みして状態を確認してください。",
      { exact: true },
    ).waitFor();
    await page.getByText(/^リンク位置の保存を確認できません。/).waitFor();
    assert.equal(map.links[0].sourceConceptId, id(5));
    assert.equal(map.links[0].targetConceptId, id(7));
    assert.deepEqual({
      labelPositionX: map.links[0].labelPositionX,
      labelPositionY: map.links[0].labelPositionY,
    }, savedPositionBeforeFailure);
    await page.reload();
    await page.locator(root).waitFor();
    assert.equal(map.links[0].id, savedLink.id);
    assert.equal(map.links[0].sourceConceptId, id(5));
    assert.equal(map.links[0].targetConceptId, id(7));
    assert.deepEqual({
      labelPositionX: map.links[0].labelPositionX,
      labelPositionY: map.links[0].labelPositionY,
    }, savedPositionBeforeFailure);
    const reloadedConnectorPosition = await page.locator(root).evaluate((element) => ({
      left: (element as HTMLElement).style.left,
      top: (element as HTMLElement).style.top,
    }));
    assert.equal(Number.parseFloat(reloadedConnectorPosition.left), savedPositionBeforeFailure.labelPositionX);
    assert.equal(Number.parseFloat(reloadedConnectorPosition.top), savedPositionBeforeFailure.labelPositionY);
    console.log(`PASS synthetic reconnect success / position failure ${width}`);
    assert.equal(await page.locator(".map-editor-unconnected-link-warning").count(), 0);
    const submitButton = page.getByRole("button", {
      name: "最終提出",
      exact: true,
    });
    assert.equal(
      await submitButton.isEnabled(),
      true,
      "complete SB links retain the existing submit eligibility",
    );
    page.once("dialog", (dialog) => dialog.accept());
    const submitted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/maps/${mid}/submit`,
    );
    await submitButton.click();
    assert.equal((await submitted).status(), 200);
    assert.equal(submits, 1, "a complete SB map can still be submitted normally");
    await page.waitForURL("**/sessions/" + sid);
    await page.close();
    console.log(`PASS synthetic saved reconnect ${width}`);
  }
} finally {
  await browser.close();
  await vite.close();
}
