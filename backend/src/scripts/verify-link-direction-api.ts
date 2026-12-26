// TEST ONLY: guarded disposable PostgreSQL and product API; no normal publication.
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";
await verifyMockTestUrl(process.env.DATABASE_URL!);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const listener = createServer();
await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
const port = (listener.address() as { port: number }).port;
await new Promise<void>((r) => listener.close(() => r()));
const base = `http://127.0.0.1:${port}`,
  researcher = process.env.RESEARCHER_API_TOKEN!;
const server = spawn(process.execPath, ["dist/index.js"], {
  env: {
    ...process.env,
    PORT: String(port),
    API_BIND_ADDRESS: "127.0.0.1",
    STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1",
  },
  stdio: "ignore",
  windowsHide: true,
});
let auth = researcher;
const extra: Record<string, string> = {};
async function call(path: string, body?: unknown, method = "POST", expectedStatus?: number) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      Authorization: "Bearer " + auth,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (expectedStatus === undefined) assert.ok(r.ok, method + " " + path + " HTTP " + r.status);
  else assert.equal(r.status, expectedStatus, method + " " + path);
  return r.json();
}
try {
  let ready = false;
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(base + "/api/health")).ok) {
        ready = true;
        break;
      }
    } catch {
      /* startup */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(ready);
  const goal = await call("/research/goal-maps/import", {
    format: "sb-kb-goal-map",
    schemaVersion: 1,
    goalMap: {
      title: "MOCK link direction " + randomUUID(),
      concepts: [
        { id: "a", label: "MOCK A", position: { x: 80, y: 100 } },
        { id: "b", label: "MOCK B", position: { x: 650, y: 100 } },
      ],
      links: [
        {
          id: "ab",
          label: "MOCK kit relation",
          sourceId: "a",
          targetId: "b",
          labelPosition: null,
        },
      ],
    },
  });
  const parts = (
    await pool.query(
      "SELECT id,source_concept_id AS source FROM kit_concept_items WHERE kit_definition_id=$1 ORDER BY id",
      [goal.kitDefinitionId],
    )
  ).rows;
  const draft = await call("/research/materials", {});
  const saved = await call(
    `/research/materials/${draft.id}`,
    {
      expectedRevision: draft.editRevision,
      body: {
        title: "MOCK direction material",
        researcherDescription: "",
        videoRef: "/mock-only.mp4",
        sbInstructions: "MOCK SB",
        kbInstructions: "MOCK KB",
        integrationInstructions: "MOCK integration",
        kitId: goal.kitDefinitionId,
        seedConceptItemIds: [parts[0].id],
        integrationSeconds: 1800,
      },
    },
    "PUT",
  );
  const material = await call(`/research/materials/${draft.id}/publish`, {
    expectedRevision: saved.editRevision,
  });
  const run = await call("/research/experiment-runs", {
    name: "MOCK link direction",
    catalogVersionId: material.id,
    plannedParticipants: 1,
  });
  const p = await call(`/research/experiment-runs/${run.id}/participants`, {
    participantLabel: "MOCK participant",
  });
  await call(`/research/experiment-runs/${run.id}/start`, {});
  auth = p.issuedCode;
  extra["X-Experiment-Client"] = randomBytes(32).toString("base64url");
  const claim = await call("/experiment-client/claim", {});
  extra["X-Experiment-Generation"] = String(claim.deviceGeneration);
  await call(`/sessions/${p.sessionId}/start`, {});
  const flow = await call(`/sessions/${p.sessionId}/flow`, undefined, "GET");
  const stage = (type: string) =>
    flow.stages.find((s: { stageType: string }) => s.stageType === type).id;
  await call(`/session-stages/${stage("LESSON")}/start`, {});
  Object.assign(extra, {
    "X-Experiment-Origin-Client": claim.clientId,
    "X-Experiment-Origin-Generation": String(claim.deviceGeneration),
    "X-Client-Stream-Id": randomUUID(),
    "X-Client-Sequence": "1",
  });
  await call(`/sessions/${p.sessionId}/events`, {
    schemaVersion: 1,
    eventType: "VIDEO_COMPLETE",
    targetType: "VIDEO",
    stageId: stage("LESSON"),
    outcome: "SUCCESS",
    clientTimeQuality: "NOT_APPLICABLE",
  });
  delete extra["X-Client-Stream-Id"];
  delete extra["X-Client-Sequence"];
  await call(`/session-stages/${stage("LESSON")}/complete`, {});
  await call(`/session-stages/${stage("PRIOR_MAP")}/start`, {});
  const sb = await call(`/session-stages/${stage("PRIOR_MAP")}/prior-map`, {});
  async function verifyBrowser(targetMapId: string, ids: string[], legacyLoopId = "") {
    const child = spawn(
      process.execPath,
      [
        "node_modules/tsx/dist/cli.mjs",
        "scripts/verify-link-direction-real-browser.ts",
      ],
      {
        cwd: "../frontend",
        env: {
          ...process.env,
          API_BASE_URL: base,
          DIRECTION_SESSION: p.sessionId,
          DIRECTION_RUN: run.id,
          DIRECTION_MAP: targetMapId,
          DIRECTION_LEGACY_LOOP: legacyLoopId,
          DIRECTION_CONCEPTS: JSON.stringify(ids),
          DIRECTION_CODE: p.issuedCode,
        },
        stdio: "inherit",
        windowsHide: true,
      },
    );
    assert.equal((await once(child, "exit"))[0], 0, "real browser assertions");
  }
  // Inject a historically valid self-loop before any editor mutations.
  const legacyLoopId = randomUUID();
  const initialConcept = (await pool.query<{ id: string }>(
    "SELECT id FROM concepts WHERE map_id=$1 ORDER BY id LIMIT 1", [sb.id],
  )).rows[0];
  assert.ok(initialConcept, "the prior map contains a seeded concept");
  const legacyLoop = { id: legacyLoopId, mapId: sb.id, sourceConceptId: initialConcept.id,
    targetConceptId: initialConcept.id, label: "MOCK historical self-loop", provenance: [] };
  await pool.query(
    "INSERT INTO links(id,map_id,source_concept_id,target_concept_id,label) VALUES($1,$2,$3,$3,$4)",
    [legacyLoopId, sb.id, initialConcept.id, legacyLoop.label],
  );
  assert.equal((await pool.query(
    "UPDATE map_initial_snapshots SET snapshot=jsonb_set(snapshot,'{links}',(snapshot->'links') || $2::jsonb) WHERE map_id=$1",
    [sb.id, JSON.stringify([legacyLoop])],
  )).rowCount, 1);
  const sbIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const c = await call("/maps/" + sb.id + "/concepts", {
      label: "MOCK pending SB",
      positionX: 80 + i * 310,
      positionY: 650,
    });
    sbIds.push(c.id);
  }
  async function returnFixtureOwnership() {
    // The browser takes ownership through a researcher-approved screen switch.
    const participantsPath = `/research/experiment-runs/${run.id}/participants`;
    auth = researcher;
    const current = (await call(participantsPath, undefined, "GET"))
      .participants.find((row: { id: string }) => row.id === p.sessionId);
    assert.ok(current);
    const switched = await call(`${participantsPath}/${p.sessionId}/client-switch`, {
      clientId: claim.clientId,
      expectedDeviceGeneration: current.deviceGeneration,
    });
    extra["X-Experiment-Generation"] = String(switched.deviceGeneration);
    extra["X-Experiment-Origin-Generation"] = String(switched.deviceGeneration);
    auth = p.issuedCode;
  }
  await verifyBrowser(sb.id, sbIds, legacyLoopId);
  await returnFixtureOwnership();
  const sbLinks = (
    await pool.query(
      "SELECT id,label,source_concept_id AS source,target_concept_id AS target,label_position_x AS \"labelPositionX\",label_position_y AS \"labelPositionY\" FROM links WHERE map_id=$1",
      [sb.id],
    )
  ).rows;
  assert.equal(sbLinks.length, 1);
  const sbApiMap = await call(`/maps/${sb.id}`, undefined, "GET");
  const sbApiLink = sbApiMap.links.find((row: { id: string }) => row.id === sbLinks[0].id);
  assert.ok(sbApiLink);
  assert.equal(sbLinks[0].source, sbIds[0]);
  assert.equal(sbLinks[0].target, sbIds[2]);
  assert.equal(sbApiLink.sourceConceptId, sbLinks[0].source);
  assert.equal(sbApiLink.targetConceptId, sbLinks[0].target);
  assert.equal(sbApiLink.label, sbLinks[0].label);
  assert.equal(sbApiLink.labelPositionX, Number(sbLinks[0].labelPositionX));
  assert.equal(sbApiLink.labelPositionY, Number(sbLinks[0].labelPositionY));
  const sbProvenanceCount = (
    await pool.query("SELECT count(*)::int AS count FROM link_provenance WHERE target_link_id=$1", [sbLinks[0].id])
  ).rows[0].count;
  assert.equal((sbApiLink.provenance ?? []).length, sbProvenanceCount);
  const sbPositionHistory = (
    await pool.query("SELECT count(*)::int AS count FROM research_events WHERE map_id=$1 AND target_id=$2 AND event_type='MOVE_LINK' AND outcome='SUCCESS'", [sb.id, sbLinks[0].id])
  ).rows[0].count;
  assert.equal(sbPositionHistory, 2, "initial link position and successful reconnect movement each record MOVE_LINK; the rejected follow-up position does not");
  const allSbLinkHistory = (await pool.query("SELECT event_type,target_id FROM research_events WHERE map_id=$1 AND outcome='SUCCESS' AND event_type IN ('ADD_LINK','DELETE_LINK','RECONNECT_LINK') ORDER BY sequence_number",[sb.id])).rows;
  assert.deepEqual(allSbLinkHistory.filter(e => e.target_id === legacyLoopId).map(e => e.event_type),
    ["RECONNECT_LINK", "DELETE_LINK"], "legacy repair and fixture removal are persisted");
  const sbHistory = allSbLinkHistory.filter(e => e.target_id !== legacyLoopId);
  assert.equal(sbHistory.filter(e=>e.event_type==='ADD_LINK').length,1);
  assert.equal(sbHistory.filter(e=>e.event_type==='DELETE_LINK').length,0);
  assert.equal(sbHistory.filter(e=>e.event_type==='RECONNECT_LINK').length, 7, "five reconnections and two explicit reversals");
  const sbEditorEvents = (await pool.query<{ event_type: string; outcome: string; count: number }>(
    "SELECT event_type,outcome,count(*)::int AS count FROM research_events WHERE map_id=$1 AND (target_id=$2 OR event_type IN ('UNDO','REDO')) GROUP BY event_type,outcome",
    [sb.id, sbLinks[0].id],
  )).rows;
  const eventCount = (type: string, outcome: string) =>
    sbEditorEvents.find(event => event.event_type === type && event.outcome === outcome)?.count ?? 0;
  assert.equal(eventCount("EDIT_LINK", "SUCCESS"), 1, "actual SB rename writes one success; the no-op adds none");
  assert.equal(eventCount("RECONNECT_LINK", "CANCELLED"), 0, "temporary saved-link cancellation does not generate a new event");
  assert.ok(eventCount("UNDO", "SUCCESS") > 0);
  assert.ok(eventCount("REDO", "SUCCESS") > 0);
  assert.equal(sbLinks[0].label, "MOCK SB saved relation");
  console.log("SB editor recorded", JSON.stringify(sbEditorEvents));
  assert.equal(new Set(sbHistory.map(e=>e.target_id)).size,1);
  console.log(JSON.stringify({
    result: "PASS",
    mapType: "PRIOR",
    linkId: sbLinks[0].id,
    apiDbReadback: true,
    endpoints: ["source", "target"],
    labelPosition: [sbLinks[0].labelPositionX, sbLinks[0].labelPositionY],
    provenanceRows: sbProvenanceCount,
    successfulReconnects: sbHistory.filter(e=>e.event_type==='RECONNECT_LINK').length,
    successfulPositionEvents: sbPositionHistory,
  }));
  await call(`/maps/${sb.id}/submit`, {});
  await call(`/session-stages/${stage("KB_MAP")}/start`, {});
  const kb = await call(`/kits/${goal.kitDefinitionId}/kb-map`, {
    sessionStageId: stage("KB_MAP"),
  });
  const nodes = new Map<string, string>();
  for (const part of parts) {
    const c = await call(`/maps/${kb.id}/kit-concepts/${part.id}/import`, {
      positionX: 80 + nodes.size * 550,
      positionY: 100,
    });
    nodes.set(part.source, c.id);
  }
  const link = (
    await pool.query(
      "SELECT i.id,l.source_concept_id AS source,l.target_concept_id AS target FROM kit_link_items i JOIN links l ON l.id=i.source_link_id WHERE i.kit_definition_id=$1",
      [goal.kitDefinitionId],
    )
  ).rows[0];
  const source = nodes.get(link.source);
  const target = nodes.get(link.target);
  assert.ok(source && target);
  const kbLink = await call(`/maps/${kb.id}/kit-links/${link.id}`, {
    sourceConceptId: source,
    targetConceptId: target,
  });
  const readGrade = async () => call(`/maps/${kb.id}/kit-feedback`, undefined, "GET");
  const initialGrade = await readGrade();
  assert.deepEqual(initialGrade.linkResults, [{ linkId: kbLink.id, matched: true }]);
  await call(`/links/${kbLink.id}/reconnect`, {
    sourceConceptId: target,
    targetConceptId: source,
    expectedConnection: { sourceConceptId: source, targetConceptId: target },
  }, "PATCH");
  const reversedGrade = await readGrade();
  assert.notEqual(reversedGrade.mapSignature, initialGrade.mapSignature);
  assert.deepEqual(reversedGrade.linkResults, [{ linkId: kbLink.id, matched: false }]);
  assert.equal(reversedGrade.linkHints, undefined, "legacy grading response keeps its shape");
  extra["X-SBKB-Kit-Hints"] = "1";
  try {
    const requestedGrade = await readGrade();
    assert.equal(requestedGrade.mapSignature, reversedGrade.mapSignature);
    assert.deepEqual(requestedGrade.linkHints, [{ linkId: kbLink.id, kind: "reversed" }]);
    const preview = await call(`/maps/${kb.id}/kit-feedback?preview=1`, undefined, "GET");
    assert.equal(preview.linkHints, undefined, "previews do not disclose hints");
  } finally {
    delete extra["X-SBKB-Kit-Hints"];
  }
  const rejected = await call(`/maps/${kb.id}/submit`, {}, "POST", 409);
  assert.equal(rejected.error, "kit_build_not_matched");
  assert.equal((await call(`/maps/${kb.id}`, undefined, "GET")).status, "DRAFT");
  await call(`/links/${kbLink.id}/reconnect`, {
    sourceConceptId: source,
    targetConceptId: target,
    expectedConnection: { sourceConceptId: target, targetConceptId: source },
  }, "PATCH");
  assert.deepEqual((await readGrade()).linkResults, initialGrade.linkResults);
  console.log("PASS real KB reversal: directional judgment recalculated and restored after reverse again");
  await call(`/maps/${kb.id}/submit`, {});
  await call(`/session-stages/${stage("INTEGRATION_MAP")}/start`, {});
  const map = await call(
    `/session-stages/${stage("INTEGRATION_MAP")}/integration-map`,
    {},
  );
  const integration = await call(`/maps/${map.id}`, undefined, "GET");
  if (!integration.kitDefinitionId) {
    await call(`/maps/${map.id}/kit-definition`, { kitDefinitionId: goal.kitDefinitionId }, "PATCH");
  }
  const reference = await call(`/sessions/${p.sessionId}/integration-kb-reference`, undefined, "GET");
  assert.equal(reference.mapType, "KB");
  assert.equal(reference.mapId, kb.id);
  const { concepts: inheritedConcepts } = (await call(
    `/maps/${map.id}`,
    undefined,
    "GET",
  )) as { concepts: { positionY: number }[] };
  // Integration copies SB nodes at their original positions. Keep the new
  // drag targets in a separate row so the pointer cannot hit an inherited node.
  const directionRowY = Math.max(
    650,
    ...inheritedConcepts.map(({ positionY }) => positionY + 220),
  );
  const ids: string[] = [];
  for (const [i, label] of [
    "MOCK source",
    "MOCK target",
    "MOCK replacement",
  ].entries()) {
    const c = await call(`/maps/${map.id}/concepts`, {
      label,
      positionX: 80 + i * 310,
      positionY: directionRowY,
    });
    ids.push(c.id);
  }
  await verifyBrowser(map.id, ids);
  await returnFixtureOwnership();
  const links = (
    await pool.query(
      "SELECT source_concept_id AS source,target_concept_id AS target FROM links WHERE map_id=$1 AND label=$2",
      [map.id, "MOCK direction new " + map.id],
    )
  ).rows;
  assert.deepEqual(links, [
    { source: ids[1], target: ids[2] },
  ]);
  const history = (
    await pool.query(
      "SELECT event_type,outcome FROM research_events WHERE map_id=$1 AND event_type IN ('ADD_LINK','RECONNECT_LINK') ORDER BY sequence_number",
      [map.id],
    )
  ).rows;
  assert.equal(
    history.filter(
      (e) => e.event_type === "ADD_LINK" && e.outcome === "SUCCESS",
    ).length,
    1,
  );
  assert.equal(
    history.filter(
      (e) => e.event_type === "RECONNECT_LINK" && e.outcome === "SUCCESS",
    ).length,
    6, // Four reconnections and two explicit reversals.
  );
  assert.ok(
    history.some(
      (e) => e.event_type === "ADD_LINK" && e.outcome === "CANCELLED",
    ),
  );
  console.log(
    JSON.stringify({
      result: "PASS",
      database: "guarded disposable PostgreSQL",
      protocol: "SBKB_INTEGRATION_V1",
      mapType: "INTEGRATION",
      dbDirection: true,
      successfulCreates: 1,
      successfulReconnects: 6,
      cancellationEvents: history.filter((e) => e.outcome === "CANCELLED")
        .length,
    }),
  );

  type SavedLink = {
    id: string; mapId: string; label: string; sourceConceptId: string; targetConceptId: string;
    labelPositionX: number | null; labelPositionY: number | null; kitLinkItemId?: string | null; provenance?: unknown[];
  };
  type SavedConcept = { id: string; label: string; positionX: number; positionY: number };
  const readMap = (): Promise<{ links: SavedLink[]; concepts: SavedConcept[] }> =>
    call(`/maps/${map.id}`, undefined, "GET");
  const conceptDeletionSnapshot = (concept: SavedConcept, links: SavedLink[]) => ({
    mapId: map.id, label: concept.label, positionX: concept.positionX, positionY: concept.positionY,
    incidentLinks: links.filter(link => link.sourceConceptId === concept.id || link.targetConceptId === concept.id)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ id, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY }) => ({
        id, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY,
      })),
  });
  const readLink = async (id: string) => (await readMap()).links.find(link => link.id === id);
  const linkMetadata = ({ id, mapId, label, labelPositionX, labelPositionY, kitLinkItemId, provenance }: SavedLink) =>
    ({ id, mapId, label, labelPositionX, labelPositionY, kitLinkItemId, provenance });
  const assertLink = async (original: SavedLink, sourceConceptId: string, targetConceptId: string) => {
    const saved = await readLink(original.id);
    assert.ok(saved, "link still exists after reloading the map");
    assert.deepEqual(linkMetadata(saved), linkMetadata(original));
    assert.equal(saved.sourceConceptId, sourceConceptId);
    assert.equal(saved.targetConceptId, targetConceptId);
  };
  const reverse = (link: SavedLink) => call(`/links/${link.id}/reconnect`, {
    sourceConceptId: link.targetConceptId, targetConceptId: link.sourceConceptId,
    expectedConnection: { sourceConceptId: link.sourceConceptId, targetConceptId: link.targetConceptId },
  }, "PATCH");
  const originalGraph = await readMap();
  const original = originalGraph.links.find(link => link.label === "MOCK direction new " + map.id);
  assert.ok(original);
  await reverse(original);
  await assertLink(original, ids[2], ids[1]);
  const innerSource: SavedConcept = await call(`/maps/${map.id}/concepts`, {
    label: "MOCK inner source", positionX: 100, positionY: directionRowY + 220,
  });
  const outerSource: SavedConcept = await call(`/maps/${map.id}/concepts`, {
    label: "MOCK outer source", positionX: 420, positionY: directionRowY + 220,
  });
  const merge = async (sourceId: string, secondId: string, label: string): Promise<SavedConcept> =>
    (await call(`/maps/${map.id}/concepts/merge`, { conceptIds: [sourceId, secondId], label })).concept;
  const inner = await merge(ids[2], innerSource.id, "MOCK inner merge");
  await assertLink(original, inner.id, ids[1]);
  const outer = await merge(inner.id, outerSource.id, "MOCK outer merge");
  await assertLink(original, outer.id, ids[1]);

  const created = await call(`/maps/${map.id}/links`, {
    sourceConceptId: outer.id, targetConceptId: ids[0], label: "MOCK later link",
  });
  await call(`/links/${created.id}/position`, { labelPositionX: 414, labelPositionY: directionRowY + 155 }, "PATCH");
  const late = await readLink(created.id);
  assert.ok(late);
  const expectedDeletion = async (link: SavedLink) => {
    const { concepts } = await readMap();
    const { mapId, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY } = link;
    return {
      mapId, label, sourceConceptId, targetConceptId, labelPositionX, labelPositionY,
      sourceLabel: concepts.find(concept => concept.id === sourceConceptId)?.label ?? null,
      targetLabel: concepts.find(concept => concept.id === targetConceptId)?.label ?? null,
    };
  };
  const staleDelete = await expectedDeletion(late);
  const previewRelease = (concept: SavedConcept) => call(`/concepts/${concept.id}/merge-release`, undefined, "GET");
  const stalePreview = await previewRelease(outer);
  assert.deepEqual(stalePreview.choices.map(({ end }: { end: string }) => end), ["source"]);
  await reverse(late);
  await assertLink(late, ids[0], outer.id);
  await call(`/links/${late.id}`, { expectedDeletion: staleDelete }, "DELETE", 409);
  await call(`/concepts/${outer.id}`, {
    mergeRelease: { revision: stalePreview.revision, assignments: [{ linkId: late.id, end: "source", conceptId: outerSource.id }] },
  }, "DELETE", 409);
  await assertLink(late, ids[0], outer.id);
  await call(`/concepts/${outer.id}`, {
    expectedDeletion: conceptDeletionSnapshot(outer, (await readMap()).links),
  }, "DELETE", 409);

  const preview = await previewRelease(outer);
  assert.notEqual(preview.revision, stalePreview.revision);
  assert.deepEqual(preview.choices, [{
    linkId: late.id, end: "target", label: late.label, sourceConceptId: ids[0], targetConceptId: outer.id,
  }]);
  const release = (concept: SavedConcept, revision: string, assignments: unknown[]) =>
    call(`/concepts/${concept.id}`, { mergeRelease: { revision, assignments } }, "DELETE");
  const historyAction = async (action: "UNDO" | "REDO") => {
    const historyPath = `/maps/${map.id}/undo-redo`;
    const state = await call(historyPath, undefined, "GET");
    assert.equal(state.status, "AVAILABLE");
    await call(historyPath, { action, expectedSequenceNumber: state.sequenceNumber, idempotencyKey: randomUUID() });
  };
  assert.equal((await release(outer, preview.revision, [{ linkId: late.id, end: "target", conceptId: outerSource.id }])).mergeReleased, true);
  await assertLink(original, inner.id, ids[1]);
  await assertLink(late, ids[0], outerSource.id);
  await historyAction("UNDO");
  await assertLink(original, outer.id, ids[1]);
  await assertLink(late, ids[0], outer.id);
  await historyAction("REDO");
  await assertLink(late, ids[0], outerSource.id);
  const innerPreview = await previewRelease(inner);
  assert.deepEqual(innerPreview.choices, []);
  assert.equal((await release(inner, innerPreview.revision, [])).mergeReleased, true);
  await assertLink(original, ids[2], ids[1]);
  await assertLink(late, ids[0], outerSource.id);

  const currentLate = await readLink(late.id);
  assert.ok(currentLate);
  const beforeIncidentEdit = await readMap();
  const currentOuterSource = beforeIncidentEdit.concepts.find(({ id }) => id === outerSource.id);
  assert.ok(currentOuterSource);
  const staleConcept = conceptDeletionSnapshot(currentOuterSource, beforeIncidentEdit.links);
  await reverse(currentLate);
  const reversedGraph = await readMap();
  const rejectedConceptDeletion = await call(`/concepts/${outerSource.id}`, {
    expectedDeletion: staleConcept,
  }, "DELETE", 409);
  assert.equal(rejectedConceptDeletion.error, "map_deletion_target_changed");
  assert.equal(rejectedConceptDeletion.operationCommitted, false);
  assert.deepEqual(await readMap(), reversedGraph);
  const reversedLate = reversedGraph.links.find(({ id }) => id === late.id);
  assert.ok(reversedLate);
  await reverse(reversedLate);
  await assertLink(late, ids[0], outerSource.id);

  const currentDelete = { expectedDeletion: await expectedDeletion(currentLate) };
  await call(`/links/${late.id}`, currentDelete, "DELETE");
  assert.equal(await readLink(late.id), undefined);
  await historyAction("UNDO");
  await assertLink(late, ids[0], outerSource.id);
  await historyAction("REDO");
  assert.equal(await readLink(late.id), undefined);
  await assertLink(original, ids[2], ids[1]);
  const finalGraph = await readMap();
  for (const untouched of originalGraph.links.filter(link => link.id !== original.id)) {
    assert.deepEqual(finalGraph.links.find(link => link.id === untouched.id), untouched);
  }
  for (const untouched of originalGraph.concepts.filter(concept => concept.id !== ids[2])) {
    assert.deepEqual(finalGraph.concepts.find(concept => concept.id === untouched.id), untouched);
  }
  console.log("PASS real integrated reversal, nested merge release, endpoint assignment, stale deletion, undo/redo, and reload");
} finally {
  server.kill();
  await once(server, "exit").catch(() => undefined);
  await pool.end();
}
