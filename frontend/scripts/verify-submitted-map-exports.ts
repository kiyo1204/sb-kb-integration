// Synthetic run detail + research export fixtures. No API proxy or database.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { chromium, type Locator, type Page, type Worker } from "playwright";
import { createServer } from "vite";
import { MapArchive } from "../src/submitted-map-zip.js";
import { installRunListFixture, listFixture } from "./experiment-run-list-fixture.js";

const output = process.env.SUBMITTED_MAP_OUTPUT_DIR ?? await mkdtemp(join(tmpdir(), "submitted-map-"));
if (process.env.SUBMITTED_MAP_OUTPUT_DIR) await mkdir(output);
const id = (n: number) => "39000000-0000-4000-8000-" + String(n).padStart(12, "0");
const protocolKey = "SBKB_INTEGRATION_V1";
const stamp = "2026-01-03T02:30:00.000Z";
const longLabel = "日本語の長い概念名".repeat(4);
const relation = "観察 & <実験>";
const types = ["PRIOR", "KB", "INTEGRATION"] as const;
type Run = ReturnType<typeof listFixture>["runs"][number];

function sample(run: Run, n: number) {
  const sessionId = id(n);
  const kbSkipped = n === 2 && run.runKind === "rehearsal";
  const timed = run.integrationDeadlineMode === "timed" && n === 1;
  const graph = (index: number, label: string) => {
    const base = n * 100 + index * 10;
    const mapId = id(base);
    const concepts = [label, longLabel].map((text, i) => ({
      id: id(base + i + 1), mapId, label: text, positionX: 30 + 520 * i,
      positionY: 95, mergedIntoConceptId: null,
    }));
    return {
      mapId, mapType: types[index], snapshotVersion: 1, concepts,
      links: [{ id: id(base + 3), mapId, label: relation, sourceConceptId: concepts[0].id,
        targetConceptId: concepts[1].id, labelPositionX: 380, labelPositionY: 125 }],
    };
  };
  const maps = types.map((type, i) => {
    const draft = n === 2 && i > 0;
    const saved = graph(i, draft ? "下書き" : i === 2 ? "取得時の内容" : type + n);
    return {
      id: saved.mapId, type, sessionStageId: id(10 * n + i),
      status: draft ? "DRAFT" : "SUBMITTED", submittedAt: draft ? null : stamp, autoSubmittedAt: timed && i === 2 ? stamp : null,
      concepts: saved.concepts, links: saved.links,
    };
  });
  return {
    outputContract: "sbkb-integration-research-v1", exportVersion: 4,
    session: { id: sessionId, participantCode: n === 2 ? "=1+1" : "人工参加者1", protocolKey, status: n === 2 ? "IN_PROGRESS" : "COMPLETED" },
    experiment: { runId: run.id, runKind: run.runKind, kbSkipped, skippedKbDraftId: kbSkipped ? maps[1].id : null },
    stages: maps.map((map, i) => ({
      id: map.sessionStageId, sessionId, stageType: map.type + "_MAP", mapId: map.id,
      orderIndex: i + 1, status: map.status === "SUBMITTED" || (i === 1 && kbSkipped) ? "COMPLETED" : "IN_PROGRESS",
    })),
    maps,
    integrationStates: {
      mapId: maps[2].id,
      start: { status: "AVAILABLE", state: graph(2, "開始時の内容") },
      // Distinct text in each source catches accidental fallback to the current or initial graph.
      submission: n === 1
        ? { status: "AVAILABLE", submittedAt: stamp, eventType: timed ? "MAP_AUTO_SUBMIT" : "MAP_SUBMIT", eventId: id(500), state: graph(2, "受理時の内容") }
        : { status: "UNAVAILABLE", submittedAt: maps[2].submittedAt, eventType: null, state: null,
            reason: n === 2 ? "NOT_SUBMITTED" : "HISTORY_INCONSISTENT" },
    },
  };
}

// Read the directory that ZIP consumers use; check local headers, names and checksums independently.
function unpack(bytes: Buffer) {
  const files = new Map<string, Buffer>();
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  let cursor = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const name = bytes.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    assert.ok(bytes.readUInt16LE(cursor + 8) & 0x800, "UTF-8 name flag");
    const offset = bytes.readUInt32LE(cursor + 42);
    assert.equal(bytes.readUInt32LE(offset), 0x04034b50);
    assert.equal(bytes.toString("utf8", offset + 30, offset + 30 + bytes.readUInt16LE(offset + 26)), name);
    const first = offset + 30 + nameLength + bytes.readUInt16LE(offset + 28);
    const block = bytes.subarray(first, first + bytes.readUInt32LE(cursor + 20));
    const data = bytes.readUInt16LE(cursor + 10) === 8 ? inflateRawSync(block) : block;
    assert.equal(bytes.readUInt32LE(cursor + 24), data.length);
    assert.equal(bytes.readUInt32LE(cursor + 16), crc32(data));
    assert.ok(!files.has(name), "duplicate ZIP entry " + name);
    files.set(name, data);
    cursor += 46 + nameLength + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
  assert.equal(cursor, end);
  return files;
}

async function download(button: Locator, extension: string) {
  const [file] = await Promise.all([button.page().waitForEvent("download"), button.click()]);
  assert.ok(file.suggestedFilename().endsWith("." + extension));
  return readFile(await file.path());
}

async function checkImage(page: Page, svg: Buffer, png: Buffer, label: string) {
  const xml = svg.toString("utf8");
  assert.doesNotMatch(xml, /開始時の内容|取得時の内容|下書き|SYNTHETIC_RESEARCHER/);
  const image = await page.evaluate(async ({ xml, base64 }) => {
    const doc = new DOMParser().parseFromString(xml, "image/svg+xml");
    const picture = new Image();
    picture.src = "data:image/png;base64," + base64;
    await picture.decode();
    const canvas = document.createElement("canvas");
    canvas.width = picture.naturalWidth;
    canvas.height = picture.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(picture, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] && pixels[i] < 128 && pixels[i + 1] < 128 && pixels[i + 2] < 128) dark++;
    }
    return {
      root: doc.documentElement.localName,
      text: Array.from(doc.querySelectorAll("text")).map((t) => t.textContent).join("").replace(/\s/g, ""),
      arrow: doc.querySelector("path[marker-end]")?.getAttribute("d"),
      unsafe: doc.querySelectorAll("script, image, foreignObject, parsererror").length,
      dark,
    };
  }, { xml, base64: png.toString("base64") });
  assert.equal(image.root, "svg");
  assert.equal(image.unsafe, 0);
  // Source at x=30, target at x=550, with an explicitly positioned relationship.
  assert.ok(image.arrow);
  const path = image.arrow.match(/-?[\d.]+/g)!.map(Number);
  assert.equal(path[2], 380);
  assert.equal(path[3], 125);
  assert.ok(path[0] < path[2] && path.at(-2)! > path[2], "arrow must point to the right");
  for (const text of [label, longLabel, relation]) assert.ok(image.text.includes(text.replace(/\s/g, "")), text);
  assert.ok(image.dark > 200, "rendered PNG must not be blank");
}

async function checkRun(page: Page, origin: string, kind: Run["runKind"], worker?: Worker) {
  const fixture = listFixture();
  const run = fixture[kind].find((item) => item.state === "ENDED")!;
  const sessions = [1, 2, 3].map((n) => sample(run, n));
  const requests: string[] = [];
  const errors: string[] = [];
  await installRunListFixture(page, origin, fixture);
  const path = "/research/experiment-runs/" + run.id;
  const anotherKind = kind === "normal" ? "rehearsal" : "normal";
  run.name += " 長い実施名と識別子の折り返しを確認する".repeat(4);
  run.materialTitle += " 長い人工教材の名称を表示する".repeat(4);
  const participants = sessions.map(({ session }, index) => ({
    id: session.id, label: "同じ仮名の参加者", status: index ? "NOT_STARTED" : "COMPLETED",
    registeredAt: run.createdAt, credentialGeneration: 1, deviceGeneration: 1,
    activeClientId: id(7001), completedStages: index ? 0 : 4, activeStageCount: 0,
    currentStageType: null, clients: [{ id: id(7002), createdAt: run.createdAt }],
  }));
  await page.route(origin + "/api" + path + "/participants", (route) => route.fulfill({
    json: {
      run, participants, withdrawals: [], startAvailable: true, flowMode: "preview",
    },
  }));
  const corruptions = {
    runKind: (item: typeof sessions[number]) => { item.experiment.runKind = anotherKind; },
    sessionId: (item: typeof sessions[number]) => { item.stages[0].sessionId = sessions[0].session.id; },
    mapId: (item: typeof sessions[number]) => { item.stages[0].mapId = sessions[0].maps[0].id; },
    runId: (item: typeof sessions[number]) => { item.experiment.runId = id(4001); },
    ...(kind === "normal" && {
      skip: (item: typeof sessions[number]) => {
        item.experiment.kbSkipped = true;
        item.experiment.skippedKbDraftId = item.maps[1].id;
      },
    }),
  };
  let held: (() => void) | undefined;
  let notifyHeld: (() => void) | undefined;
  let scenario: "edge" | "hold" | "disconnect" | "ok" | "forbidden" | "empty" | "mismatch" | "otherKind" | "wrongDraft" | keyof typeof corruptions = "ok";
  await page.route(origin + "/api" + path + "/research.json", async (route) => {
    requests.push(route.request().method());
    if (scenario === "disconnect") return route.abort("internetdisconnected");
    const heldRequest = scenario === "hold";
    if (heldRequest) {
      await new Promise<void>(resolve => { held = resolve; notifyHeld?.(); });
    }

    if (scenario === "forbidden") return route.fulfill({ status: 403, json: { error: "forbidden" } });
    const body = {
      protocolKey, outputContract: "sbkb-integration-research-v1",
      sessions: scenario === "empty" ? [] : structuredClone(sessions),
      run: { ...run, registeredSessions: scenario === "empty" ? 0 : sessions.length },
    };
    if (scenario === "mismatch") body.run.id = id(4000);
    else if (scenario === "otherKind") {
      body.run.runKind = anotherKind;
      for (const item of body.sessions) {
        item.experiment.runKind = anotherKind;
        item.experiment.kbSkipped = false;
        item.experiment.skippedKbDraftId = null;
      }
    } else if (scenario === "edge") {
      const first = body.sessions[0];
      const sb = first.maps[0];
      sb.concepts[0].positionX = -370;
      sb.concepts[0].positionY = -100;
      sb.concepts[0].label = longLabel;
      const [from, to] = sb.concepts;
      sb.links.push(
        {...sb.links[0], id: id(4901), label: "自己ループ", targetConceptId: from.id, labelPositionX: -220, labelPositionY: -190},
        {...sb.links[0], id: id(4902), label: "平行リンク", labelPositionX: 100, labelPositionY: 3},
        {...sb.links[0], id: id(4903), label: "逆方向", sourceConceptId: to.id, targetConceptId: from.id},
      );
      first.maps[1].concepts = [];
      first.maps[1].links = [];
      body.sessions[2].maps[0].concepts[1].positionX = 1_000_000;
    } else if (scenario === "wrongDraft") body.sessions[1].experiment.skippedKbDraftId = body.sessions[0].maps[1].id;
    else if (scenario !== "ok" && scenario !== "empty" && scenario !== "hold") corruptions[scenario]!(body.sessions[1]);
    if (heldRequest) return route.fulfill({ json: body }).catch(() => {});
    return route.fulfill({ json: body });
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    // The host run detail checks whether the separate deletion control can be displayed.
    if (pathname === "/api/research/run-deletion-auth/availability" && request.method() === "POST") return;
    if (request.method() !== "GET" && pathname.startsWith("/api/")) errors.push(request.method() + " " + pathname);
  });
  await page.goto(origin + path);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const setZoom = async (scale: number) => {
    if (!worker) return;
    const params = JSON.stringify({ url: page.url(), scale });
    const observed = await worker.evaluate<number>(`(async ({url,scale}) => {
      const [tab] = await chrome.tabs.query({ url });
      await chrome.tabs.setZoom(tab.id, scale);
      return chrome.tabs.getZoom(tab.id);
    })(${params})`);
    assert.equal(observed, scale);
    await page.waitForFunction(scale => Math.abs(devicePixelRatio - scale) < .01, scale);
  };
  if (process.env.SUBMITTED_MAP_BASELINE === "1") {
    await page.getByRole("heading", { name: "実施管理 / 実施詳細" }).waitFor();
    assert.equal(await button("提出マップを読み込む").count(), 0);
    const sizes = [];
    for (const width of [1920,1440,1366,1024,768,390,320]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 1366 || width === 390) await page.screenshot({ path: join(output, `baseline-${kind}-${width}.png`), fullPage: true });
      if (worker) for (const scale of [1,1.25,1.5,2]) {
        await setZoom(scale);
        const measure = await page.evaluate(() => ({
          viewport: innerWidth,
          documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          elements: [...document.querySelectorAll("body *")]
            .filter(el => el.getBoundingClientRect().right > document.documentElement.clientWidth + .5)
            .slice(0,8).map(el => el.getAttribute("class") || el.tagName),
        }));
        sizes.push({width,scale,...measure});
      }
      await setZoom(1);
    }
    await writeFile(join(output, kind + "-layout.json"), JSON.stringify(sizes,null,2));
    return;
  }
  const load = button("提出マップを読み込む");
  await load.waitFor();
  assert.deepEqual(requests, [], "no bulk read before user action");
  await load.click();
  const participant = page.getByLabel("比較する参加者");
  await participant.waitFor();
  const panel = page.getByRole("region", { name: "提出マップの比較と保存" });
  const cards = page.locator(".submitted-map-card");
  const images = cards.locator("img");
  await images.nth(2).waitFor();
  assert.equal(await cards.count(), 3);
  const zip = button("全参加者をZIPで保存");
  const measurements = [];
  const table = page.getByRole("region", { name: "参加者一覧の表" });
  await table.waitFor();
  await page.getByRole("row", { name: /同じ仮名の参加者/ }).first().locator("summary").click();
  const participantOptions = await participant.locator("option").allTextContents();
  assert.equal(new Set(participantOptions).size, 3, "same-name participants have distinct display numbers");
  const close = button("比較を閉じる");
  for (const width of [1920, 1440, 1366, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, kind + " " + width);
    assert.ok(await images.evaluateAll(async (items) => {
      for (const img of items) await (img as HTMLImageElement).decode();
      return items.every((item) => item.getBoundingClientRect().width > 0);
    }));
    await panel.screenshot({ path: join(output, kind + "-" + width + ".png") });
    if (width === 390 || width === 1366) {
      await page.screenshot({ path: join(output, "detail-" + kind + "-" + width + ".png"), fullPage: true });
    }
    if (width === 390) {
      await table.focus();
      assert.equal(await table.evaluate(el => document.activeElement === el), true);
      await page.keyboard.press("Tab");
      assert.equal(await table.locator("tbody a").first().evaluate(el => el === document.activeElement), true);
      await page.keyboard.press("Tab");
      assert.ok(await table.locator("summary").first().evaluate(el =>
        el === document.activeElement && el.getBoundingClientRect().right <= document.documentElement.clientWidth));
      assert.ok(await table.evaluate(el => el.scrollLeft === 0 && el.clientWidth === el.scrollWidth));
    }
    if (worker) {
      for (const scale of [1, 1.25, 1.5, 2]) {
        await setZoom(scale);
        const sizes = await panel.evaluate(el => {
          const scroll = document.querySelector(".material-table-scroll")!;
          const viewportWidth = document.documentElement.clientWidth;
          const controls = [...document.querySelectorAll<HTMLElement>(
            ".auth-toolbar button, .experiment-run-detail :is(button, input, select, a, summary)",
          )].filter(control => control.getBoundingClientRect().width > 0);
          const buttons = controls.filter(control => control instanceof HTMLButtonElement);
          const clippedControls = controls.filter(control => {
            const rect = control.getBoundingClientRect();
            return rect.left < -.5 || rect.right > viewportWidth + .5 ||
              (control instanceof HTMLButtonElement && control.scrollWidth > control.clientWidth);
          }).map(control => control.textContent?.trim() || control.id);
          const overlappingButtons = buttons.flatMap((button, index) => {
            const a = button.getBoundingClientRect();
            return buttons.slice(index + 1).filter(other => {
              const b = other.getBoundingClientRect();
              return Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
                Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
            }).map(other => [button.textContent?.trim(), other.textContent?.trim()]);
          });
          return {
            viewport: innerWidth, pixelRatio: devicePixelRatio,
            documentOverflow: document.documentElement.scrollWidth - viewportWidth,
            panelOverflow: el.scrollWidth - el.clientWidth,
            cardWidths: [...el.querySelectorAll(".submitted-map-card")].map(card => card.getBoundingClientRect().width),
            tableScrollRange: scroll.scrollWidth - scroll.clientWidth,
            clippedControls, overlappingButtons,
          };
        });
        assert.equal(sizes.panelOverflow, 0, `comparison panel: ${kind} ${width} ${scale}`);
        const condition = [kind, width, scale].join(" ");
        assert.equal(sizes.documentOverflow, 0, "run detail: " + condition);
        assert.equal(sizes.tableScrollRange, 0, "participant table: " + condition);
        assert.deepEqual(sizes.clippedControls, [], "clipped controls: " + condition);
        assert.deepEqual(sizes.overlappingButtons, [], "overlapping controls: " + condition);
        measurements.push({width, scale, ...sizes});
        if (scale === 2 && (width === 390 || width === 320)) {
          await page.screenshot({ path: join(output, "detail-" + kind + "-" + width + "-zoom200.png"), fullPage: true });
        }
        if (scale === 2 && (width === 1366 || width === 320)) {
          await panel.screenshot({ path: join(output, kind + "-" + width + "-zoom200.png") });
        }
      }
      await setZoom(1);
    }
  }
  await writeFile(join(output, kind + "-layout.json"), JSON.stringify(measurements, null, 2));
  const filter = panel.getByRole("group", { name: "比較するマップ" });
  for (const name of ["SB", "KB", "統合", "すべて"]) {
    const toggle = filter.getByRole("button", { name, exact: true });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await panel.locator(".submitted-map-card h4").first().waitFor();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await cards.locator("h4").allTextContents(), name === "すべて" ? ["SB", "KB", "統合"] : [name]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    if (name === "統合") await panel.screenshot({ path: join(output, kind + "-320-single.png") });
  }
  const first = cards.first();
  await first.getByRole("button", { name: "原寸で表示" }).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await first.getByRole("button", { name: "全体を表示" }).click();
  await first.locator("summary").click();
  await first.getByText(longLabel, { exact: true }).waitFor();
  assert.match(await first.innerText(), /1 → 2/);
  await page.setViewportSize({ width: 1366, height: 900 });
  const archive = await download(zip, "zip");
  await writeFile(join(output, kind + ".zip"), archive);
  const files = unpack(archive);
  const names = ["SB", "KB", "INTEGRATION"];
  const expected = ["提出状況一覧.csv"];
  for (const [folder, count] of [["参加者001", 3], ["参加者002", 1], ["参加者003", 2]] as const) {
    for (const name of names.slice(0, count)) expected.push(folder + "/" + name + ".png", folder + "/" + name + ".svg");
  }
  assert.deepEqual([...files.keys()].sort(), expected.sort());
  const csv = files.get("提出状況一覧.csv")!.toString("utf8");
  await writeFile(join(output, kind + "-提出状況一覧.csv"), files.get("提出状況一覧.csv")!);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(csv.trim().split(/\r?\n/).length, 10);
  assert.doesNotMatch(csv, /SYNTHETIC_RESEARCHER/);
  assert.ok(csv.includes('"\'=1+1"'), "CSV must escape spreadsheet formulas");
  assert.ok(csv.includes(run.id) && csv.includes(kind));
  assert.match(csv, /取得不能/);
  assert.match(csv, /未提出/);
  assert.match(csv, /正式提出が記録されていません。/);
  assert.equal(csv.includes("KB活動をスキップしました。"), kind === "rehearsal");
  assert.equal(csv.includes("スキップ"), kind === "rehearsal");
  assert.match(await cards.nth(2).innerText(), kind === "normal" ? /自動/ : /手動/);
  for (const [i, name] of names.entries()) {
    const card = cards.nth(i);
    const svg = await download(card.getByRole("button", { name: "SVGを保存" }), "svg");
    const png = await download(card.getByRole("button", { name: "PNGを保存" }), "png");
    await writeFile(join(output, kind + "-" + name + ".png"), png);
    await writeFile(join(output, kind + "-" + name + ".svg"), svg);
    assert.ok(files.get("参加者001/" + name + ".svg")!.equals(svg));
    assert.ok(files.get("参加者001/" + name + ".png")!.equals(png));
    await checkImage(page, svg, png, ["PRIOR1", "KB1", "受理時の内容"][i]);
  }
  await participant.selectOption({ index: 1 });
  assert.equal(await images.count(), 1);
  assert.match(await cards.nth(1).innerText(), kind === "rehearsal" ? /スキップ/ : /未提出/);
  assert.match(await cards.nth(2).innerText(), /未提出/);
  await panel.screenshot({ path: join(output, kind + "-1366-draft.png") });
  await participant.selectOption({ index: 2 });
  assert.equal(await images.count(), 2);
  assert.match(await cards.nth(2).innerText(), /取得不可|取得でき|取得不能/);
  assert.deepEqual(requests, ["GET"]);
  await close.focus();
  await page.keyboard.press("Enter");
  assert.equal(await load.evaluate(el => document.activeElement === el), true);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await load.evaluate(el => document.activeElement === el), false);
  await page.keyboard.press("Tab");
  assert.equal(await load.evaluate(el => document.activeElement === el), true);
  assert.equal(await cards.count(), 0);
  scenario = "forbidden";
  await load.click();
  await panel.getByRole("alert").filter({ hasText: "閲覧権限" }).waitFor();
  assert.equal(await cards.count(), 0);
  assert.equal(await zip.count(), 0);
  for (const wrongRun of ["mismatch", "otherKind"] as const) {
    scenario = wrongRun;
    const response = page.waitForResponse(origin + "/api" + path + "/research.json");
    await load.click();
    await response;
    await panel.getByRole("alert").filter({ hasText: "実施情報" }).waitFor();
    assert.equal(await cards.count(), 0, wrongRun);
    assert.equal(await zip.count(), 0, wrongRun);
  }
  for (const mismatch of Object.keys(corruptions) as (keyof typeof corruptions)[]) {
    scenario = mismatch;
    const response = page.waitForResponse(origin + "/api" + path + "/research.json");
    await load.click();
    await response;
    await panel.getByRole("alert").filter({ hasText: "参加者情報" }).waitFor();
    assert.equal(await cards.count(), 0, mismatch);
    assert.equal(await zip.count(), 0, mismatch);
  }
  if (kind === "rehearsal") {
    scenario = "wrongDraft";
    await load.click();
    await participant.selectOption({ index: 1 });
    assert.match(await cards.nth(1).innerText(), /取得不能/);
    assert.equal(await cards.nth(1).getByRole("button").count(), 0);
    await button("比較を閉じる").click();
  }
  scenario = "empty";
  await load.click();
  await panel.getByText("対象の参加者はいません。").waitFor();
  assert.equal(await zip.count(), 0);
  assert.deepEqual(errors, []);
  scenario = "edge";
  await button("提出マップを再読み込み").click();
  await images.nth(2).waitFor();
  const edgeSvg = await download(first.getByRole("button", { name: "SVGを保存" }), "svg");
  const edgePng = await download(first.getByRole("button", { name: "PNGを保存" }), "png");
  await writeFile(join(output, kind + "-edge.svg"), edgeSvg);
  await writeFile(join(output, kind + "-edge.png"), edgePng);
  const measurement = await page.evaluate(xml => {
    const parsed = new DOMParser().parseFromString(xml, "image/svg+xml");
    const svg = document.importNode(parsed.documentElement, true) as unknown as SVGSVGElement;
    svg.style.position = "fixed";
    svg.style.visibility = "hidden";
    document.body.append(svg);
    try {
      const {x,y,width,height} = svg.viewBox.baseVal;
      const boxes = Array.from(svg.querySelectorAll("text"), (el) => {
        const {x,y,width,height} = el.getBBox();
        return [x,y,width,height];
      });
      return { viewBox: [x,y,width,height], boxes, parsed: parsed.documentElement.localName,
        clipped: boxes.filter(([l,t,w,h]) => l<x || t<y || l+w>x+width || t+h>y+height),
        paths: [...svg.querySelectorAll("path[marker-end]")].map(el => el.getAttribute("d")),
        labels: [...svg.querySelectorAll("title")].map(el => el.textContent) };
    } finally { svg.remove(); }
  }, edgeSvg.toString("utf8"));
  assert.equal(measurement.parsed, "svg");
  assert.equal(measurement.clipped.length, 0);
  assert.equal(measurement.labels.filter(value => value === longLabel).length, 2);
  assert.equal(measurement.paths.length, 4);
  const reverse = measurement.paths.at(-1)!.match(/-?[\d.]+/g)!.map(Number);
  assert.ok(reverse[0] > reverse.at(-2)!);
  assert.ok(measurement.viewBox[0] < -370 && measurement.viewBox[1] < -190);
  await writeFile(join(output, kind + "-image-measurements.json"), JSON.stringify(measurement,null,2));
  const emptySvg = await download(cards.nth(1).getByRole("button", { name: "SVGを保存" }), "svg");
  assert.match(emptySvg.toString(), /概念のない提出マップ/);
  const edgeZip = unpack(await download(zip, "zip"));
  assert.ok(edgeZip.get("参加者001/SB.svg")!.equals(edgeSvg));
  assert.ok(edgeZip.get("参加者001/SB.png")!.equals(edgePng));
  assert.equal(edgeZip.has("参加者003/SB.png"), false);
  assert.match(edgeZip.get("提出状況一覧.csv")!.toString(), /画像の寸法が上限/);
  const unexpected: string[] = [];
  page.on("download", file => unexpected.push(file.suggestedFilename()));
  await page.evaluate(`(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(...args) {
      HTMLCanvasElement.prototype.toBlob = original;
      window.releaseZipPng = () => original.apply(this, args);
    };
  })()`);
  await zip.click();
  await page.waitForFunction("typeof window.releaseZipPng === 'function'");
  await button("中止").click();
  await page.evaluate("window.releaseZipPng()");
  await page.waitForFunction(() => !document.querySelector(".submitted-map-actions button:disabled"));
  assert.deepEqual(unexpected, []);
  await button("比較を閉じる").click();

  for (const invalidate of [false,true]) {
    scenario = "hold";
    const started = new Promise<void>(resolve => { notifyHeld = resolve; });
    await load.click();
    await started;
    if (invalidate) {
      await page.evaluate(async () => {
        const { clearAccessToken } = await import(String("/src/auth-client.ts"));
        await clearAccessToken();
      });
    } else await button("中止").click();
    held!();
    await load.waitFor();
    assert.equal(await cards.count(),0);
  }
  scenario = "disconnect";
  await load.click();
  await panel.getByRole("alert").waitFor();
  assert.equal(await cards.count(),0);
  assert.deepEqual(errors, []);
  console.log(kind + ": 3 participants, 7 widths, 6 submitted maps, PNG/SVG, ZIP and cross-run validation PASS");
}

const mass = new MapArchive();
for (let index = 0; index < 2048; index++) await mass.add(`参加者${index}/SB.svg`, new Blob(["<svg/>"]));
assert.equal(unpack(Buffer.from(await mass.finish().arrayBuffer())).size, 2048);
await assert.rejects(new MapArchive().add("oversize", { size: 256 * 1024 * 1024 } as Blob), /一括保存の上限/);

const vite = await createServer({ cacheDir: join(output, "vite-cache"), server: { host: "127.0.0.1", port: 0 } });
try {
  await vite.listen();
  const origin = new URL(vite.resolvedUrls!.local[0]!).origin;
  const extension = process.env.SUBMITTED_MAP_ZOOM_EXTENSION;
  if (extension) {
    const context = await chromium.launchPersistentContext(join(output, "browser-profile"), {
      channel: process.env.BROWSER_CHANNEL, headless: true, viewport: null,
      args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    });
    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
      for (const kind of ["normal", "rehearsal"] as const) {
        const page = await context.newPage();
        await checkRun(page, origin, kind, worker);
        await page.close();
      }
    } finally {
      await context.close();
    }
  } else {
    const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
    try {
      for (const kind of ["normal", "rehearsal"] as const) {
        const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
        await checkRun(page, origin, kind);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await vite.close();
}
