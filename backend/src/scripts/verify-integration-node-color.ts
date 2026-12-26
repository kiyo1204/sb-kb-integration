// TEST ONLY. Run against a newly migrated disposable mock DB.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import type { SessionRawExport } from "../research-export.js";
import { kbKitOriginCte } from "../integration-node-color.js";
import { researchWorkbookSheetNames } from "../research-workbook.js";
import { parseSheet, unzip } from "./research-workbook-api-checks.js";
import { verifyMockTestUrl } from "./mock-db.js";

const databaseUrl = process.env.DATABASE_URL!;
await verifyMockTestUrl(databaseUrl);
const pool = new Pool({ connectionString: databaseUrl });
const output = process.env.NODE_COLOR_OUTPUT!;
assert.ok(output);
await mkdir(output);
const token = "mock-only-" + randomBytes(32).toString("hex");
const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const address = listener.address();
assert.ok(address && typeof address !== "string");
await new Promise<void>((done, fail) => listener.close((error) => error ? fail(error) : done()));
const base = "http://127.0.0.1:" + address.port;
const api = spawn(process.execPath, ["dist/index.js"], {
  env: {
    ...process.env, PORT: String(address.port), API_BIND_ADDRESS: "127.0.0.1",
    RESEARCHER_API_TOKEN: token, STAGE1_EXPERIMENT_LEARNER_ENABLED: "1",
    STAGE1_EXPERIMENT_LEARNER_PREVIEW: "0", STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1",
    STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES: "1",
    STAGE1_EXPORT_CACHE_ROOT: resolve(output, "export-cache"),
  },
  stdio: "inherit", windowsHide: true,
});
const root = "/research/experiment-runs";
let code = token;
let headers: Record<string, string> = {};
async function call(path: string, method = "GET", body?: unknown, expected = 200, researcher = false) {
  const response = await fetch(base + "/api" + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Authorization: "Bearer " + (researcher ? token : code),
      "Idempotency-Key": randomUUID(), "Content-Type": "application/json",
      ...(researcher ? {} : headers) },
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json();
  assert.equal(response.status, expected, method + " " + path + " " + (data.error ?? ""));
  return data;
}
async function claim() {
  const binding = await call("/experiment-client/claim", "POST", {});
  headers["X-Experiment-Generation"] = String(binding.deviceGeneration);
  headers["X-Experiment-Origin-Client"] = binding.clientId;
  headers["X-Experiment-Origin-Generation"] = String(binding.deviceGeneration);
}

type Fixture = {
  caseId: string; kitMode: string; colorMode: string | null; kbSkipped: boolean;
  code: string; headers: Record<string, string>;
  path: string; colored: string[]; plain: string[]; submitted: boolean; mergedResults: string[];
};
async function verifyBrowser(fixtures: Fixture[], mode: "preservation" | "merge-interaction" = "preservation") {
  const destination = mode === "merge-interaction" ? resolve(output, "merge-interaction") : output;
  if (mode === "merge-interaction") await mkdir(destination);
  const web = resolve("../frontend");
  const browser = spawn(process.execPath, [
    "--import", pathToFileURL(resolve(web, "node_modules/tsx/dist/loader.mjs")).href,
    "scripts/verify-integration-node-color-browser.ts",
  ], {
    cwd: web, env: { ...process.env, API_BASE_URL: base, NODE_COLOR_OUTPUT: destination, NODE_COLOR_BROWSER_MODE: mode },
    stdio: ["pipe", "inherit", "inherit"], windowsHide: true,
  });
  browser.stdin.end(JSON.stringify(fixtures));
  assert.deepEqual(await once(browser, "exit"), [0, null]);
}
type Concept = { id: string; label: string; hasKbKitOrigin?: boolean; isMergeResult?: boolean };
type Graph = { concepts: Concept[]; links: unknown[] };
const fixtures: Fixture[] = [];
const submissions: Array<{
  runId: string; kind: string; sessionId: string; kbMap: string;
  path: string; session: string; stage: string; code: string; headers: Record<string, string>;
}> = [];
const verification: unknown[] = [];
const displayPreservation: unknown[] = [];
// This DB has already passed verifyMockTestUrl above. Compare ordered artificial
// records without logging map data, codes, tokens or event payloads.
async function displaySnapshot(selected = submissions) {
  const mapIds = selected.map(submission => submission.path.slice("/maps/".length));
  assert.ok(mapIds.length > 0 && mapIds.every(id => /^[a-f0-9-]{36}$/i.test(id)));
  const concepts = (await pool.query(
    "SELECT to_jsonb(c) AS item FROM concepts c WHERE map_id = ANY($1::uuid[]) ORDER BY map_id, id", [mapIds],
  )).rows;
  const links = (await pool.query(
    "SELECT to_jsonb(l) AS item FROM links l WHERE map_id = ANY($1::uuid[]) ORDER BY map_id, id", [mapIds],
  )).rows;
  const events = (await pool.query<{
    item: { event_id: string; map_id: string; event_type: string; outcome: string; target_id: string | null; idempotency_key: string | null };
    delivery_key: string | null;
  }>(
    `SELECT to_jsonb(e) AS item, r.event_key AS delivery_key FROM research_events e
     LEFT JOIN client_event_receipts r ON r.event_id=e.event_id
     WHERE e.map_id = ANY($1::uuid[]) ORDER BY e.map_id, e.event_id`, [mapIds],
  )).rows;
  const operations = (await pool.query(
    "SELECT to_jsonb(l) AS item FROM map_operation_logs l WHERE map_id = ANY($1::uuid[]) ORDER BY map_id, id", [mapIds],
  )).rows;
  const history = (await pool.query(
    "SELECT to_jsonb(h) AS item FROM map_history_boundaries h WHERE map_id = ANY($1::uuid[]) ORDER BY map_id", [mapIds],
  )).rows;
  const digest = (rows: unknown[]) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  return { graph: {
    maps: mapIds.length, concepts: concepts.length, links: links.length,
    unspecifiedPositions: links.filter(({ item }) => item.label_position_x === null && item.label_position_y === null).length,
    conceptsHash: digest(concepts), linksHash: digest(links),
    operations: operations.length, operationsHash: digest(operations), history: history.length, historyHash: digest(history),
  }, events };
}
async function verifyBrowserPreservation(phase: "editing" | "submitted") {
  const before = await displaySnapshot();
  assert.ok(before.graph.unspecifiedPositions > 0, "The real API fixture must contain unsaved label positions");
  await verifyBrowser(fixtures);
  const after = await displaySnapshot();
  assert.deepEqual(after.graph, before.graph, "Browser comparison changed saved synthetic graph or operation history");
  const prior = new Map(before.events.map(event => [event.item.event_id, event]));
  const subsequent = new Map(after.events.map(event => [event.item.event_id, event]));
  for (const [id, event] of prior) assert.deepEqual(subsequent.get(id), event, "Existing research event changed");
  const evidence = JSON.parse(await readFile(resolve(output, (phase === "editing" ? "draft" : "submitted") + "-browser.json"), "utf8")) as Array<{
    observedRequests: Array<{ keyHash: string; mapId: string; eventType: string; targetId?: string }>;
  }>;
  const observed = evidence.flatMap(row => row.observedRequests);
  const added = after.events.filter(event => !prior.has(event.item.event_id));
  const eventCounts: Record<string, number> = {};
  for (const { item, delivery_key } of added) {
    const key = delivery_key ?? item.idempotency_key;
    assert.ok(key, "New research event must have request identity");
    const keyHash = createHash("sha256").update(key).digest("hex");
    assert.ok(observed.some(request => request.keyHash === keyHash && request.mapId === item.map_id &&
      request.eventType === item.event_type && (request.targetId ?? null) === item.target_id), "Unmatched research event");
    // The established browser test explicitly enters/leaves/reloads the map
    // and closes a concept editor. No new graph operation may be generated.
    assert.ok((["SCREEN_ENTER", "SCREEN_LEAVE"].includes(item.event_type) && item.outcome === "SUCCESS") ||
      (phase === "editing" && item.event_type === "EDIT_CONCEPT" && item.outcome === "CANCELLED"),
      "Unexpected research event type: " + item.event_type);
    eventCounts[item.event_type] = (eventCounts[item.event_type] ?? 0) + 1;
  }
  displayPreservation.push({ phase, before: before.graph, after: after.graph, equal: true,
    priorEventsPreserved: prior.size, newEventsMatchedToExistingBrowserActions: eventCounts });
  console.log(phase, "saved graph and prior research events unchanged", before.graph.maps, "maps",
    before.graph.unspecifiedPositions, "unspecified link positions; observed navigation/cancel events", eventCounts);
}

// The display-only regression must retain its strict graph/history preservation.
// The deliberate merge/release has its own real browser phase and output.
async function verifyMergeInteraction() {
  const fixture = fixtures.find(item => item.caseId === "N-A");
  assert.ok(fixture && fixture.colorMode === "by_origin" && !fixture.submitted);
  const submission = submissions.find(item => item.path === fixture.path);
  assert.ok(submission);
  ({ code, headers } = submission);
  type VisibleConcept = Concept & { positionX: number; positionY: number; isSeed?: boolean };
  const visibleGraph = (graph: { concepts: VisibleConcept[]; links: Array<{ id: string }> }) => ({
    concepts: graph.concepts.map(({ id, label, positionX, positionY, hasKbKitOrigin, isMergeResult, isSeed }) =>
      ({ id, label, positionX, positionY, hasKbKitOrigin, isMergeResult, isSeed })).sort((a, b) => a.id.localeCompare(b.id)),
    links: [...graph.links].sort((a, b) => a.id.localeCompare(b.id)),
  });
  const beforeGraph = visibleGraph(await call(submission.path));
  const untouched = submissions.filter(item => item.path !== fixture.path);
  const beforeOther = await displaySnapshot(untouched);
  const before = await displaySnapshot([submission]);
  await verifyBrowser([fixture], "merge-interaction");
  assert.deepEqual(visibleGraph(await call(submission.path)), beforeGraph, "Merge release restores visible graph");
  assert.deepEqual(await displaySnapshot(untouched), beforeOther, "Other synthetic maps were unchanged");
  const after = await displaySnapshot([submission]);
  const prior = new Map(before.events.map(event => [event.item.event_id, event]));
  const subsequent = new Map(after.events.map(event => [event.item.event_id, event]));
  for (const [id, event] of prior) assert.deepEqual(subsequent.get(id), event, "Existing event changed during intentional interaction");
  const counts: Record<string, number> = {};
  for (const { item } of after.events.filter(event => !prior.has(event.item.event_id))) {
    const key = item.event_type + ":" + item.outcome;
    assert.ok(["SCREEN_ENTER:SUCCESS", "SCREEN_LEAVE:SUCCESS", "MERGE_CONCEPT:CANCELLED",
      "MERGE_CONCEPT:SUCCESS", "DELETE_CONCEPT:SUCCESS"].includes(key), "Unexpected interaction event: " + key);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  assert.equal(counts["MERGE_CONCEPT:CANCELLED"], 1);
  assert.equal(counts["MERGE_CONCEPT:SUCCESS"], 1);
  assert.equal(counts["DELETE_CONCEPT:SUCCESS"], 1);
  await writeFile(resolve(output, "merge-interaction", "preservation.json"), JSON.stringify({
    visibleGraphRestored: true, otherMapsUnchanged: true, priorEventsPreserved: prior.size, newEvents: counts,
  }, null, 2), { flag: "wx" });
}

const parity = new Map<string, unknown>();
let previousMap = "";
try {
  const readyUntil = performance.now() + 15000;
  while (true) {
    assert.ok(api.exitCode === null && performance.now() < readyUntil, "Mock API not ready");
    if (await fetch(base + "/api/health").then((r) => r.ok, () => false)) break;
    await new Promise<void>((done) => setTimeout(done, 50));
  }
  const fixtureLabel = "TEST ONLY color " + randomUUID();
  const asset = await call("/research/goal-maps/import", "POST", {
    format: "sb-kb-goal-map", schemaVersion: 1,
    goalMap: { title: fixtureLabel, concepts: ["A", "B", "C"].map((label, i) =>
      ({ id: label, label, position: { x: 100 + i * 150, y: 100 } })), links: [{
        id: "ab", label: "キットの関係", sourceId: "A", targetId: "B", labelPosition: null,
      }] },
  }, 201);
  const kit = (await pool.query<{ id: string; label: string }>(
    `SELECT i.id, c.label FROM kit_concept_items i
     JOIN concepts c ON c.id=i.source_concept_id WHERE i.kit_definition_id=$1 ORDER BY c.label`,
    [asset.kitDefinitionId],
  )).rows;
  assert.deepEqual(kit.map((part) => part.label), ["A", "B", "C"]);
  const kitLink = (await pool.query<{ id: string }>("SELECT id FROM kit_link_items WHERE kit_definition_id=$1", [asset.kitDefinitionId])).rows[0];
  assert.ok(kitLink);
  const draft = await call("/research/materials", "POST", {}, 201);
  const saved = await call("/research/materials/" + draft.id, "PUT", {
    expectedRevision: draft.editRevision,
    body: { title: fixtureLabel, researcherDescription: "TEST ONLY", videoRef: "/test-only.mp4",
      sbInstructions: "TEST ONLY", kbInstructions: "TEST ONLY", integrationInstructions: "TEST ONLY",
      integrationSeconds: null, kitId: asset.kitDefinitionId, seedConceptItemIds: [kit[0]!.id] },
  });
  const published = await call("/research/materials/" + draft.id + "/publish", "POST", { expectedRevision: saved.editRevision });

  const conditions = [
    { tag: "A", kitMode: "kb_and_kit", colorMode: "by_origin" },
    { tag: "B", kitMode: "kb_and_kit", colorMode: "uniform" },
    { tag: "C", kitMode: "kit_only", colorMode: "by_origin" },
    { tag: "D", kitMode: "kit_only", colorMode: "uniform" },
  ] as const;
  const cases = [
    ...(["N", "R1", "R2"] as const).flatMap((route) => conditions.map((condition) => ({ route, ...condition }))),
    { route: "R2", tag: "legacy", kitMode: "legacy", colorMode: null },
  ] as const;
  for (const { route, tag, kitMode, colorMode } of cases) {
    const caseId = route + "-" + tag;
    const kind = route === "N" ? "normal" : "rehearsal";
    const kbSkipped = route === "R2";
    const expectedModes = [colorMode === null ? null : kitMode, colorMode];
    const displayModes = (item: Record<string, unknown>) => [item.integrationKitDisplayMode, item.integrationNodeColorMode];
    const run = await call(root, "POST", {
      name: "TEST ONLY " + caseId,
      catalogVersionId: published.id, plannedParticipants: 2, runKind: kind,
      ...(colorMode && { integrationKitDisplayMode: kitMode, integrationNodeColorMode: colorMode }),
    }, 201, true);
    const runPath = root + "/" + run.id;
    assert.deepEqual(displayModes(run), expectedModes);
    assert.deepEqual(displayModes(await call(runPath, "GET", undefined, 200, true)), expectedModes);
    assert.deepEqual((await pool.query(
      `SELECT integration_kit_display_mode AS "integrationKitDisplayMode",
              integration_node_color_mode AS "integrationNodeColorMode"
       FROM experiment_run_catalog WHERE run_id=$1`, [run.id],
    )).rows.map(displayModes), [expectedModes]);
    const participant = await call(runPath + "/participants", "POST", { participantLabel: "TEST ONLY" }, 201, true);
    assert.equal((await call(runPath + "/start", "POST", {}, 200, true)).state, "RUNNING");
    assert.equal((await call(runPath + "/start", "POST", {}, 409, true)).error, "already_running");
    code = participant.issuedCode;
    headers = { "X-Experiment-Client": randomBytes(32).toString("base64url") };
    await claim();
    if (previousMap) await call(previousMap, "GET", undefined, 404);
    const session = "/sessions/" + participant.sessionId;
    const flow = await call(session + "/flow");
    assert.deepEqual(displayModes(flow.session), expectedModes);
    const stage = (type: string) => "/session-stages/" +
      flow.stages.find((s: { stageType: string }) => s.stageType === type).id;
    await call(session + "/start", "POST", {});
    await call(stage("LESSON") + "/start", "POST", {});
    await call(stage("LESSON") + "/complete", "POST", {});
    await call(stage("PRIOR_MAP") + "/start", "POST", {});
    const sb = (await call(stage("PRIOR_MAP") + "/prior-map", "POST", {}, 201)).id;
    const add = async (map: string, label: string, positionX: number, positionY: number) =>
      (await call("/maps/" + map + "/concepts", "POST", { label, positionX, positionY }, 201)).id as string;
    const a = await add(sb, "同名概念", 140, 130);
    const b = await add(sb, "接続先", 420, 130);
    await call("/maps/" + sb + "/links", "POST", { sourceConceptId: a, targetConceptId: b, label: "関連する" }, 201);
    await call("/maps/" + sb + "/submit", "POST", {});
    await call(stage("KB_MAP") + "/start", "POST", {});
    const kbStageId = stage("KB_MAP").split("/").at(-1);
    const kbMap = (await call("/kits/" + asset.kitDefinitionId + "/kb-map", "POST", { sessionStageId: kbStageId }, 201)).id;
    const kbPath = "/maps/" + kbMap;
    if (kbSkipped) {
      await call(kbPath + "/kit-concepts/" + kit[0]!.id + "/import", "POST", { positionX: 135, positionY: 120 }, 201);
      await call(stage("KB_MAP") + "/skip-rehearsal-kb", "POST", { requestKey: randomUUID() });
    } else {
      const placed: string[] = [];
      for (const [index, part] of kit.entries()) {
        const node = await call(kbPath + "/kit-concepts/" + part.id + "/import", "POST",
          { positionX: 100 + index * 200, positionY: 170 }, 201);
        placed.push(node.id);
      }
      await call(kbPath + "/kit-links/" + kitLink.id, "POST", {
        sourceConceptId: placed[0], targetConceptId: placed[1],
      }, 201);
      assert.equal((await call(kbPath + "/kit-feedback")).matched, true);
      await call(kbPath + "/submit", "POST", {});
    }
    assert.equal((await call(session + "/flow")).kitBuildSkipped, kbSkipped);
    await call(stage("INTEGRATION_MAP") + "/start", "POST", {});
    const map = (await call(stage("INTEGRATION_MAP") + "/integration-map", "POST", {}, 201)).id;
    const path = "/maps/" + map;
    previousMap = path;
    const setup = await call(path);
    if (setup.kitDefinitionId === null) {
      assert.equal(kbSkipped, false);
      assert.ok(setup.availableKitDefinitions.some(({ id }: { id: string }) => id === asset.kitDefinitionId));
      const assigned = await call(path + "/kit-definition", "PATCH", { kitDefinitionId: asset.kitDefinitionId });
      assert.equal(assigned.kitDefinitionId, asset.kitDefinitionId);
    }
    assert.equal((await call(path)).kitDefinitionId, asset.kitDefinitionId);
    const read = async () => await call(path) as Graph;
    const before = await read();
    const sbCopy = before.concepts.find((concept) => concept.label === "同名概念");
    const otherSb = before.concepts.find((concept) => concept.label === "接続先");
    assert.ok(sbCopy && otherSb);
    async function assertOrigin(id: string, expected: boolean, merged = false) {
      const concept = (await read()).concepts.find((node) => node.id === id);
      assert.ok(concept, "Expected visible concept " + id);
      assert.equal(concept.hasKbKitOrigin, colorMode === "by_origin" ? expected : undefined);
      assert.equal(concept.isMergeResult, merged, "active merge result");
    }
    async function importPart(index: number, positionX: number, positionY: number) {
      return (await call(path + "/kit-concepts/" + kit[index]!.id + "/import", "POST", { positionX, positionY }, 201)).id as string;
    }
    const imported = await importPart(1, 300, 340);
    const unmerged = await importPart(2, 540, 340);
    if (caseId === "N-A") {
      // Create an artificial ancestry chain and cycle, then roll back before editing resumes.
      const probe = await pool.connect();
      try {
        await probe.query("BEGIN");
        await probe.query("SET LOCAL statement_timeout = '2s'");
        const chain = Array.from({ length: 64 }, () => randomUUID());
        await probe.query(
          `INSERT INTO concepts (id, map_id, label, position_x, position_y)
           SELECT id, $1, 'TEST ONLY ancestry', 0, 0 FROM unnest($2::uuid[]) AS id`, [map, chain],
        );
        const parents = [imported, ...chain.slice(0, -1), chain.at(-1)!];
        await probe.query(
          `INSERT INTO concept_provenance (source_concept_id, target_concept_id, relation_type)
           SELECT source, target, 'MERGED_FROM' FROM unnest($1::uuid[], $2::uuid[]) AS edges(source, target)`,
          [parents, [...chain, chain[0]]],
        );
        const started = performance.now();
        const reached = await probe.query<{ id: string }>(kbKitOriginCte + "SELECT id FROM kb_origin", [map, true]);
        const elapsedMs = performance.now() - started;
        assert.deepEqual(reached.rows.map(({ id }) => id).sort(), [imported, unmerged, ...chain].sort());
        assert.equal((await probe.query(kbKitOriginCte + "SELECT id FROM kb_origin", [map, false])).rowCount, 0);
        await writeFile(resolve(output, "ancestry-performance.json"),
          JSON.stringify({ depth: chain.length, cycle: true, queryStatements: 1, elapsedMs, runnerRssBytes: process.memoryUsage().rss }, null, 2),
          { flag: "wx" });
      } finally {
        await probe.query("ROLLBACK");
        probe.release();
      }
    }
    const linked = await call(path + "/kit-links/" + kitLink.id + "/import", "POST", {
      sourceConceptId: imported, targetConceptId: unmerged,
    }, 201);
    assert.equal(linked.sourceConceptId, imported);
    assert.equal(linked.targetConceptId, unmerged);
    const fresh = await add(map, "同名概念", 630, 120);
    await assertOrigin(sbCopy.id, false);
    await assertOrigin(imported, true);
    await assertOrigin(fresh, false);
    await call("/concepts/" + imported + "/position", "PATCH", { positionX: 320, positionY: 320 });
    await assertOrigin(imported, true);
    await call("/concepts/" + fresh + "/label", "PATCH", { label: "名前変更後" });
    await assertOrigin(fresh, false);
    async function merge(conceptIds: string[], label: string) {
      return (await call(path + "/concepts/merge", "POST", { conceptIds, label }, 201)).concept.id as string;
    }
    const merged = await merge([sbCopy.id, imported], "SBとKBの統合");
    await assertOrigin(merged, true, true);
    const remerged = await merge([merged, fresh], "KB由来の再マージ");
    await assertOrigin(remerged, true, true);
    for (const [action, id] of [["UNDO", merged], ["REDO", remerged]] as const) {
      const state = await call(path + "/undo-redo");
      await call(path + "/undo-redo", "POST", { action, expectedSequenceNumber: state.sequenceNumber, idempotencyKey: randomUUID() });
      await assertOrigin(id, true, true);
    }
    const x = await add(map, "自作1", 650, 280);
    const y = await add(map, "自作2", 790, 280);
    const nonKb = await merge([x, y], "自作同士のマージ");
    await assertOrigin(nonKb, false, true);
    const secondKb = await importPart(0, 450, 540);
    const kbFirst = await merge([secondKb, nonKb], "KBを先に選択");
    await assertOrigin(kbFirst, true, true);
    await call("/concepts/" + kbFirst, "DELETE", {});
    await assertOrigin(secondKb, true);
    await assertOrigin(nonKb, false, true);
    // KB + KB, followed by release.
    const kbPair = await merge([unmerged, secondKb], "KB同士のマージ");
    await assertOrigin(kbPair, true, true);
    await call("/concepts/" + kbPair, "DELETE", {});
    await assertOrigin(unmerged, true);
    await assertOrigin(secondKb, true);
    // Nested merge result + merge result; release only the outer layer.
    const pairOfMerged = await merge([remerged, nonKb], "マージ済み同士");
    await assertOrigin(pairOfMerged, true, true);
    await call("/concepts/" + pairOfMerged, "DELETE", {});
    await assertOrigin(remerged, true, true);
    await assertOrigin(nonKb, false, true);
    const beforeRelease = await read();
    await call("/concepts/" + remerged, "DELETE", {});
    await assertOrigin(merged, true, true);
    await assertOrigin(fresh, false);
    if (caseId === "N-A") {
      const added = await call(path + "/links", "POST", {
        sourceConceptId: fresh, targetConceptId: merged, label: "解除時に振り分ける人工関係語",
      }, 201);
      await call("/links/" + added.id + "/position", "PATCH", { labelPositionX: 705, labelPositionY: 410 });
      const beforeAssignment = await read();
      const preview = await call("/concepts/" + merged + "/merge-release");
      assert.deepEqual(preview.choices.map(({ linkId, end }: { linkId: string; end: string }) => [linkId, end]), [[added.id, "target"]]);
      const releasePath = "/concepts/" + merged;
      await call(releasePath, "DELETE", {}, 409);
      await call(releasePath, "DELETE", { mergeRelease: { revision: preview.revision, assignments: [] } }, 409);
      assert.deepEqual(await read(), beforeAssignment, "an incomplete release leaves the saved graph intact");
      await call(releasePath, "DELETE", { mergeRelease: { revision: preview.revision,
        assignments: [{ linkId: added.id, end: "target", conceptId: imported }] } });
      const afterAssignment = await read();
      const checkAssigned = (graph: Graph) => {
        const edge = (graph.links as Array<{ id: string }>).find(({ id }) => id === added.id);
        const beforeEdge = (beforeAssignment.links as Array<{ id: string }>).find(({ id }) => id === added.id);
        assert.ok(edge && beforeEdge);
        // The API may update updatedAt when an endpoint changes.
        const fields = (link: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(link).filter(([key]) => key !== "updatedAt"));
        assert.deepEqual(fields(edge), fields({ ...beforeEdge, targetConceptId: imported }));
      };
      checkAssigned(afterAssignment);
      for (const action of ["UNDO", "REDO"]) {
        const state = await call(path + "/undo-redo");
        await call(path + "/undo-redo", "POST", { action, expectedSequenceNumber: state.sequenceNumber, idempotencyKey: randomUUID() });
        const graph = await read();
        if (action === "UNDO") assert.ok(graph.concepts.some(({ id }) => id === merged));
        else checkAssigned(graph);
      }
      await call("/links/" + added.id, "DELETE", {});
      console.log("Merge release assignment API: incomplete rejection, link preservation and Undo/Redo PASS");
    } else {
      await call("/concepts/" + merged, "DELETE", {});
    }
    await assertOrigin(sbCopy.id, false);
    await assertOrigin(imported, true);
    assert.ok(!(await read()).concepts.some(node => node.id === remerged || node.id === merged));
    const restoredInner = await merge([sbCopy.id, imported], "SBとKBの統合");
    await assertOrigin(restoredInner, true, true);
    const restoredOuter = await merge([restoredInner, fresh], "KB由来の再マージ");
    await assertOrigin(restoredOuter, true, true);
    assert.deepEqual((await read()).links.length, beforeRelease.links.length);
    await call("/concepts/" + restoredOuter + "/label", "PATCH", { label: "名称変更後のマージ" });
    await assertOrigin(restoredOuter, true, true);
    console.log(caseId, "current merge flag: six combinations, nested release, rename, undo/redo PASS");
    // Database response order may differ between runs. Place the same labeled concepts
    // in the same comparison positions before checking the exported graph and edges.
    const plain = [
      ...before.concepts.filter(({ id }) => id !== sbCopy.id)
        .sort((left, right) => left.label.localeCompare(right.label, "ja"))
        .map(({ id }) => id),
      nonKb,
    ];
    const colored = [restoredOuter, unmerged, secondKb];
    for (const [index, id] of [...plain, ...colored].entries()) {
      await call("/concepts/" + id + "/position", "PATCH", {
        positionX: 95 + (index % 3) * 220,
        positionY: index < 3 ? 95 : 290,
      });
    }
    // Edit the existing relation after repeated merge/release. Its ID and endpoints stay intact.
    type VisibleLink = { id: string; label: string; sourceConceptId: string; targetConceptId: string; labelPositionX?: number; labelPositionY?: number };
    const beforeEdit = ((await read()).links as VisibleLink[]).find(link => link.id === linked.id);
    assert.ok(beforeEdit);
    assert.equal(beforeEdit.sourceConceptId, restoredOuter);
    await call("/links/" + linked.id + "/label", "PATCH", { label: "関係語の編集後" });
    const afterEdit = ((await read()).links as VisibleLink[]).find(link => link.id === linked.id);
    assert.ok(afterEdit);
    assert.deepEqual(afterEdit, { ...beforeEdit, label: "関係語の編集後" });
    await assertOrigin(restoredOuter, true, true);
    await assertOrigin(unmerged, true);
    const current = await read();
    await claim();
    assert.deepEqual(await read(), current);
    const denied = await call(path, "GET", undefined, 409, true);
    assert.equal(denied.error, "experiment_storage_only");
    fixtures.push({ caseId, kitMode, colorMode, kbSkipped, code, headers: { ...headers }, path,
      plain, colored, mergedResults: [restoredOuter, nonKb], submitted: false });
    submissions.push({ runId: run.id, kind, sessionId: participant.sessionId, kbMap, path, session,
      stage: stage("INTEGRATION_MAP"), code, headers: { ...headers } });
    console.log(caseId, "fixed-Kit ancestry, both parent orders, Undo/Redo, release, re-auth, and researcher isolation PASS");
  }
  await verifyMergeInteraction();
  await verifyBrowserPreservation("editing");
  for (const [i, submission] of submissions.entries()) {
    ({ code, headers } = submission);
    const before = await call(submission.path);
    await call(submission.path + "/submit", "POST", {});
    await call(submission.path, "GET", undefined, 404);
    await call(submission.stage + "/complete", "POST", {});
    const eventCount = async () => Number((await pool.query(
      "SELECT count(*) FROM research_events WHERE session_id=$1", [submission.sessionId],
    )).rows[0].count);
    const beforeReadEvents = await eventCount();
    const storedGraph = async () => {
      const nodes = await pool.query("SELECT * FROM concepts WHERE map_id=$1 ORDER BY id", [before.id]);
      const links = await pool.query("SELECT * FROM links WHERE map_id=$1 ORDER BY id", [before.id]);
      const ancestry = await pool.query(
        `SELECT p.* FROM concept_provenance p JOIN concepts c ON c.id=p.target_concept_id
          WHERE c.map_id=$1 ORDER BY p.source_concept_id,p.target_concept_id,p.relation_type`, [before.id],
      );
      return { nodes: nodes.rows, links: links.rows, ancestry: ancestry.rows };
    };
    const beforeReadGraph = await storedGraph();
    const after = await call(submission.session + "/completed-maps/INTEGRATION");
    assert.deepEqual(await call(submission.session + "/completed-maps/INTEGRATION"), after);
    const priorSnapshot = await call(submission.session + "/completed-maps/PRIOR");
    for (const concept of priorSnapshot.concepts as Concept[])
      assert.ok(!Object.hasOwn(concept, "isMergeResult") && !Object.hasOwn(concept, "hasKbKitOrigin"));
    if (fixtures[i]!.kbSkipped) await call(submission.session + "/completed-maps/KB", "GET", undefined, 404);
    else {
      const kbSnapshot = await call(submission.session + "/completed-maps/KB");
      for (const concept of kbSnapshot.concepts as Concept[])
        assert.ok(!Object.hasOwn(concept, "isMergeResult") && !Object.hasOwn(concept, "hasKbKitOrigin"));
    }
    if (i > 0) await call(submissions[i-1]!.session + "/completed-maps/INTEGRATION", "GET", undefined, 404);
    const researcherDenied = await call(submission.session + "/completed-maps/INTEGRATION", "GET", undefined, 409, true);
    assert.equal(researcherDenied.error, "experiment_storage_only");
    assert.equal(await eventCount(), beforeReadEvents, "Completed view adds no research event");
    assert.deepEqual(await storedGraph(), beforeReadGraph, "Completed reads preserve persisted graph and provenance");
    for (const concept of after.concepts as Concept[]) {
      assert.ok(!Object.hasOwn(concept, "provenance") && !Object.hasOwn(concept, "mergedSourceIds"));
    }
    assert.equal(after.mapId, before.id);
    type VisibleConcept = Concept & { positionX: number; positionY: number };
    const concepts = (items: VisibleConcept[]) => items.map(
      ({ id, label, positionX, positionY, hasKbKitOrigin }) => ({ id, label, positionX, positionY, hasKbKitOrigin }),
    ).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(concepts(after.concepts), concepts(before.concepts));
    for (const item of after.concepts as Concept[]) {
      const beforeItem = before.concepts.find((c: Concept) => c.id === item.id)!;
      assert.equal(item.isMergeResult, item.hasKbKitOrigin !== undefined ? beforeItem.isMergeResult : undefined);
    }
    const links = (items: { id: string; label: string; sourceConceptId: string; targetConceptId: string; labelPositionX?: number | null; labelPositionY?: number | null }[]) =>
      items.map(({ id, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY }) =>
        ({ id, label, sourceConceptId, targetConceptId, labelPositionX: labelPositionX ?? null, labelPositionY: labelPositionY ?? null }))
        .sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(links(after.links), links(before.links));
    const fixture = fixtures[i]!;
    const modes = [fixture.kitMode === "legacy" ? null : fixture.kitMode, fixture.colorMode];
    const runPath = root + "/" + submission.runId;
    await writeFile(resolve(output, fixture.caseId + "-completed-map-response.json"),
      JSON.stringify({ draft: { concepts: before.concepts, links: before.links }, completed: after }, null, 2),
      { flag: "wx" });
    const raw: SessionRawExport = await call("/research/sessions/" + submission.sessionId + "/export", "GET", undefined, 200, true);
    const runExport = await call(runPath + "/research.json", "GET", undefined, 200, true);
    const modeFields = (item: Record<string, unknown>) => [item.integrationKitDisplayMode, item.integrationNodeColorMode];
    assert.equal(raw.exportVersion, 4);
    assert.ok(!JSON.stringify(raw).includes('"isMergeResult"'));
    assert.ok(!JSON.stringify(runExport).includes('"isMergeResult"'));
    assert.equal(runExport.outputContract, "sbkb-integration-research-v1");
    assert.deepEqual(modeFields(raw.experiment!), modes);
    assert.deepEqual(modeFields(runExport.run), modes);
    assert.deepEqual(runExport.sessions.map((item: SessionRawExport) => item.session.id), [submission.sessionId]);
    assert.equal(raw.experiment?.runKind, submission.kind);
    assert.equal(raw.experiment?.kbSkipped, fixture.kbSkipped);
    const kb = raw.maps.find((map) => map.id === submission.kbMap)!;
    assert.equal(kb.status, fixture.kbSkipped ? "DRAFT" : "SUBMITTED");
    assert.equal((kb.concepts as unknown[]).length, fixture.kbSkipped ? 1 : 3);
    const saved = raw.maps.find((map) => map.id === before.id)!;
    assert.equal(saved.status, "SUBMITTED");
    assert.ok(Array.isArray(saved.operationLogs) && saved.operationLogs.length > 0);
    const event = (await pool.query(
      "SELECT count(*)::int n FROM research_events WHERE map_id=$1 AND outcome='SUCCESS' AND event_type='MAP_SUBMIT'",
      [before.id],
    )).rows[0];
    assert.equal(event.n, 1);
    assert.equal(raw.integrationStates?.submission.eventType, "MAP_SUBMIT");

    type Element = { id: string; label: string; provenance: { relationType: string }[] };
    type ExportNode = Element & { positionX: number; positionY: number; mergedIntoConceptId: string | null };
    type ExportLink = Element & { sourceConceptId: string; targetConceptId: string };
    const rawNodes = saved.concepts as ExportNode[];
    const rawLinks = saved.links as ExportLink[];
    const byId = new Map(rawNodes.map((node) => [node.id, [node.label, node.positionX, node.positionY]]));
    const origin = (element: Element) => element.provenance.map((record) => record.relationType).sort();
    for (const relation of ["CLONED_FROM", "IMPORTED_FROM", "MERGED_FROM"]) {
      assert.ok(rawNodes.some((node) => origin(node).includes(relation)), relation + " is retained");
    }
    assert.ok(rawLinks.some((link) => origin(link).includes("IMPORTED_FROM")));
    const shape = {
      nodes: rawNodes.map((node) => JSON.stringify([
        byId.get(node.id), byId.get(node.mergedIntoConceptId ?? "") ?? null, origin(node),
      ])).sort(),
      links: rawLinks.map((link) => JSON.stringify([
        link.label, byId.get(link.sourceConceptId), byId.get(link.targetConceptId), origin(link),
      ])).sort(),
    };
    assert.ok(rawLinks.every((link) => byId.has(link.sourceConceptId) && byId.has(link.targetConceptId)));
    const route = fixture.caseId.split("-")[0]!;
    if (parity.has(route)) assert.deepEqual(shape, parity.get(route));
    else parity.set(route, shape);

    const workbookStarted = performance.now();
    const exported = await fetch(base + "/api" + runPath + "/research.xlsx", {
      headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000),
    });
    assert.equal(exported.status, 200);
    const bytes = Buffer.from(await exported.arrayBuffer());
    const workbookMs = performance.now() - workbookStarted;
    const archive = await unzip(bytes);
    const sheets = Array.from(archive.get("xl/workbook.xml")!.matchAll(/<sheet name="([^"]+)"/g), (match) => match[1]);
    assert.deepEqual(sheets, [...researchWorkbookSheetNames]);
    const overview = parseSheet(archive.get("xl/worksheets/sheet1.xml")!);
    assert.deepEqual(overview.rows.slice(-2), [
      { key: "integrationKitDisplayMode", value: modes[0] ?? "legacy_unset" },
      { key: "integrationNodeColorMode", value: modes[1] ?? "legacy_unset" },
    ]);
    const csv = await fetch(base + "/api" + runPath + "/research.csv", {
      headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000),
    });
    assert.equal(csv.status, 200);
    const csvText = await csv.text();
    assert.ok(csvText.includes(submission.sessionId) && !csvText.includes("isMergeResult"));
    const operations = await fetch(base + "/api" + runPath + "/operation-log.xlsx", {
      headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000),
    });
    assert.equal(operations.status, 200);
    const operationBytes = Buffer.from(await operations.arrayBuffer());
    const operationArchive = await unzip(operationBytes);
    assert.ok(operationArchive.has("xl/workbook.xml"));
    for (const xml of [...archive.values(), ...operationArchive.values()]) assert.ok(!xml.includes("isMergeResult"));
    await writeFile(resolve(output, fixture.caseId + "-research.csv"), csvText, { flag: "wx" });
    await writeFile(resolve(output, fixture.caseId + "-operation-log.xlsx"), operationBytes, { flag: "wx" });
    await writeFile(resolve(output, fixture.caseId + "-research.xlsx"), bytes, { flag: "wx" });
    await writeFile(resolve(output, fixture.caseId + "-research.json"), JSON.stringify(runExport, null, 2), { flag: "wx" });
    verification.push({
      caseId: fixture.caseId, modes, kbStatus: kb.status, submitted: saved.status,
      nodes: rawNodes.length, links: rawLinks.length, submitEvents: event.n, workbookMs, workbookBytes: bytes.length,
    });
    fixtures[i]!.path = submission.session + "?completedMap=INTEGRATION";
    fixtures[i]!.submitted = true;
  }
  await verifyBrowserPreservation("submitted");
  await writeFile(resolve(output, "display-preservation.json"), JSON.stringify(displayPreservation, null, 2), { flag: "wx" });
  await writeFile(resolve(output, "integrated-matrix.json"), JSON.stringify(verification, null, 2), { flag: "wx" });
  console.log("INTEGRATED MATRIX: " + fixtures.length + " API routes and " + (fixtures.length * 2) + " browser views PASS");
} finally {
  if (api.exitCode === null && api.signalCode === null) {
    const exited = once(api, "exit");
    api.kill();
    await exited;
  }
  await pool.end();
}
