import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";
import type { GoalMapJson } from "../goal-map-transfer.js";
import { registerGoalMapTransferRoutes } from "../goal-map-transfer.js";
import { accessControl, tokenHash } from "../access-control.js";
import express from "express";

await verifyMockTestUrl(process.env.DATABASE_URL!);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const base = process.env.API_BASE_URL!;
const researcher = process.env.RESEARCHER_API_TOKEN!;
const mapsToDelete: string[] = [];
const kitsToDelete: string[] = [];
const sessionsToDelete: string[] = [];
const checkNames: string[] = [];
async function api<T extends object = Record<string, unknown>>(
  path: string,
  status: number,
  method = "GET",
  body?: unknown,
  token = researcher,
): Promise<T> {
  const response = await fetch(base + "/api" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(
    response.status,
    status,
    `${method} ${path}: ${text.slice(0, 500)}`,
  );
  return text ? (JSON.parse(text) as T) : ({} as T);
}
async function counts() {
  const result = await pool.query<{
    maps: string;
    concepts: string;
    links: string;
    kits: string;
  }>(
    `SELECT (SELECT count(*) FROM maps WHERE type='GOAL') AS maps,
            (SELECT count(*) FROM concepts) AS concepts,
            (SELECT count(*) FROM links) AS links,
            (SELECT count(*) FROM kit_definitions) AS kits`,
  );
  return result.rows[0];
}
function semanticGraph(document: GoalMapJson) {
  const labels = new Map(
    document.goalMap.concepts.map((concept) => [concept.id, concept.label]),
  );
  return {
    title: document.goalMap.title,
    concepts: document.goalMap.concepts
      .map(({ label, position }) => ({ label, position }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    links: document.goalMap.links
      .map((link) => ({
        label: link.label,
        source: labels.get(link.sourceId),
        target: labels.get(link.targetId),
        labelPosition: link.labelPosition,
      }))
      .sort((a, b) =>
        `${a.label}/${a.source}/${a.target}`.localeCompare(
          `${b.label}/${b.source}/${b.target}`,
        ),
      ),
  };
}
try {
  const source = await api<{ id: string }>("/research/goal-maps", 201, "POST", {
    title: `MOCK transfer source ${randomUUID()}`,
  });
  mapsToDelete.push(source.id);
  const conceptA = randomUUID(),
    conceptB = randomUUID(),
    linkId = randomUUID();
  await pool.query(
    "INSERT INTO concepts(id,map_id,label,position_x,position_y) VALUES($1,$2,$3,120.5,-44.25),($4,$2,$5,640,300)",
    [conceptA, source.id, "転送テストの原因", conceptB, "転送テストの結果"],
  );
  await pool.query(
    `INSERT INTO links(id,map_id,label,source_concept_id,target_concept_id,label_position_x,label_position_y)
    VALUES($1,$2,'によって生じる',$3,$4,320.25,170.75)`,
    [linkId, source.id, conceptA, conceptB],
  );

  const originalBefore = await pool.query(
    "SELECT label,position_x,position_y FROM concepts WHERE map_id=$1 ORDER BY label",
    [source.id],
  );
  const originalLinksBefore = await pool.query(
    "SELECT label,source_concept_id,target_concept_id,label_position_x,label_position_y FROM links WHERE map_id=$1 ORDER BY label",
    [source.id],
  );
  const exportResponse = await fetch(
    `${base}/api/research/goal-maps/${source.id}/export`,
    { headers: { Authorization: `Bearer ${researcher}` } },
  );
  assert.equal(exportResponse.status, 200);
  const first = (await exportResponse.json()) as GoalMapJson;
  assert.equal(first.format, "sb-kb-goal-map");
  assert.equal(first.schemaVersion, 1);
  assert.equal(first.goalMap.concepts.length, 2);
  assert.equal(first.goalMap.links.length, 1);
  assert.deepEqual(Object.keys(first.goalMap.concepts[0]!).sort(), [
    "id",
    "label",
    "position",
  ]);
  const exportedText = JSON.stringify(first);
  for (const internalId of [source.id, conceptA, conceptB, linkId])
    assert.equal(exportedText.includes(internalId), false);
  for (const forbidden of [
    "sessionId",
    "participantCode",
    "learner",
    "events",
    "answers",
    "token",
  ])
    assert.equal(
      exportedText.toLowerCase().includes(forbidden.toLowerCase()),
      false,
    );
  checkNames.push("schema and export privacy");

  const importDocument = structuredClone(first);
  importDocument.goalMap.title += " コピー";
  const imported = await api<{ id: string; kitDefinitionId: string }>(
    "/research/goal-maps/import",
    201,
    "POST",
    importDocument,
  );
  mapsToDelete.push(imported.id);
  kitsToDelete.push(imported.kitDefinitionId);
  assert.notEqual(imported.id, source.id);
  const importedRows = await pool.query<{
    id: string;
    label: string;
    x: number;
    y: number;
  }>(
    "SELECT id,label,position_x AS x,position_y AS y FROM concepts WHERE map_id=$1 ORDER BY label",
    [imported.id],
  );
  assert.equal(
    new Set(importedRows.rows.map((row) => row.id).concat(conceptA, conceptB))
      .size,
    4,
  );
  const secondResponse = await fetch(
    `${base}/api/research/goal-maps/${imported.id}/export`,
    { headers: { Authorization: `Bearer ${researcher}` } },
  );
  assert.equal(secondResponse.status, 200);
  const second = (await secondResponse.json()) as GoalMapJson;
  assert.equal(second.goalMap.title, importDocument.goalMap.title);
  assert.deepEqual(
    semanticGraph({
      ...second,
      goalMap: { ...second.goalMap, title: first.goalMap.title },
    }),
    semanticGraph(first),
  );
  const originalAfter = await pool.query(
    "SELECT label,position_x,position_y FROM concepts WHERE map_id=$1 ORDER BY label",
    [source.id],
  );
  assert.deepEqual(originalAfter.rows, originalBefore.rows);
  const originalLinksAfter = await pool.query(
    "SELECT label,source_concept_id,target_concept_id,label_position_x,label_position_y FROM links WHERE map_id=$1 ORDER BY label",
    [source.id],
  );
  assert.deepEqual(originalLinksAfter.rows, originalLinksBefore.rows);
  const sourceIds = await pool.query<{ id: string }>(
    "SELECT id FROM concepts WHERE map_id=$1 UNION ALL SELECT id FROM links WHERE map_id=$1",
    [source.id],
  );
  const importedIds = await pool.query<{ id: string }>(
    "SELECT id FROM concepts WHERE map_id=$1 UNION ALL SELECT id FROM links WHERE map_id=$1",
    [imported.id],
  );
  assert.equal(
    importedIds.rows.some((row) =>
      sourceIds.rows.some((sourceRow) => sourceRow.id === row.id),
    ),
    false,
  );
  const listed = await api<{ goalMaps: Array<{ id: string }> }>(
    "/research/goal-maps",
    200,
  );
  assert.ok(listed.goalMaps.some((map) => map.id === imported.id));
  checkNames.push(
    "round trip geometry and direction; new internal IDs; original unchanged; manager listing",
  );

  const beforeRejects = await counts();
  await api("/research/goal-maps/import", 409, "POST", first);
  const unknown = structuredClone(importDocument) as GoalMapJson & {
    unexpected?: boolean;
  };
  unknown.unexpected = true;
  await api("/research/goal-maps/import", 400, "POST", unknown);
  await api("/research/goal-maps/import", 400, "POST", {
    ...importDocument,
    format: "unknown",
  });
  const broken = structuredClone(importDocument);
  broken.goalMap.links[0]!.sourceId = "missing-concept";
  await api("/research/goal-maps/import", 400, "POST", broken);
  const duplicateIds = structuredClone(importDocument);
  duplicateIds.goalMap.links[0]!.id = duplicateIds.goalMap.concepts[0]!.id;
  await api("/research/goal-maps/import", 400, "POST", duplicateIds);
  const tooManyConcepts = structuredClone(importDocument);
  tooManyConcepts.goalMap.concepts = Array.from({ length: 1001 }, (_, i) => ({
    id: `c${i}`,
    label: `概念${i}`,
    position: { x: i, y: i },
  }));
  tooManyConcepts.goalMap.links = [];
  await api("/research/goal-maps/import", 400, "POST", tooManyConcepts);
  const tooManyLinks = structuredClone(importDocument);
  tooManyLinks.goalMap.links = Array.from({ length: 2001 }, (_, i) => ({
    id: `l${i}`,
    label: `関係${i}`,
    sourceId: importDocument.goalMap.concepts[0]!.id,
    targetId: importDocument.goalMap.concepts[1]!.id,
    labelPosition: null,
  }));
  await api("/research/goal-maps/import", 400, "POST", tooManyLinks);
  const tooLong = structuredClone(importDocument);
  tooLong.goalMap.concepts[0]!.label = "あ".repeat(513);
  await api("/research/goal-maps/import", 400, "POST", tooLong);
  const unknownLarge = JSON.stringify({
    ...importDocument,
    unexpected: "x".repeat(4_000_100),
  });
  const oversizeResponse = await fetch(
    `${base}/api/research/goal-maps/import`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${researcher}`,
        "Content-Type": "application/json",
      },
      body: unknownLarge,
    },
  );
  assert.equal(oversizeResponse.status, 413);
  const invalidJson = await fetch(`${base}/api/research/goal-maps/import`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${researcher}`,
      "Content-Type": "application/json",
    },
    body: "{",
  });
  assert.equal(invalidJson.status, 400);
  const unauthenticated = await fetch(`${base}/api/research/goal-maps/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(importDocument),
  });
  assert.equal(unauthenticated.status, 401);
  const invalidToken = await fetch(`${base}/api/research/goal-maps/import`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + "0".repeat(40),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(importDocument),
  });
  assert.equal(invalidToken.status, 401);
  const afterRejects = await counts();
  assert.deepEqual(afterRejects, beforeRejects);
  checkNames.push(
    "duplicate name; invalid/unknown data; broken refs; duplicate IDs; count/string/body limits; unauthenticated access; no partial writes",
  );

  await pool.query(`CREATE OR REPLACE FUNCTION stage1_mock_fail_goal_map_kit() RETURNS trigger AS $$
    BEGIN IF NEW.name='MOCK_FAIL_IMPORT' THEN RAISE EXCEPTION 'mock import failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
  await pool.query(
    "CREATE TRIGGER stage1_mock_fail_goal_map_kit BEFORE INSERT ON kit_definitions FOR EACH ROW EXECUTE FUNCTION stage1_mock_fail_goal_map_kit()",
  );
  const beforeFailure = await counts();
  const failureDoc = structuredClone(importDocument);
  failureDoc.goalMap.title = "MOCK_FAIL_IMPORT";
  await api("/research/goal-maps/import", 500, "POST", failureDoc);
  await pool.query(
    "DROP TRIGGER stage1_mock_fail_goal_map_kit ON kit_definitions",
  );
  await pool.query("DROP FUNCTION stage1_mock_fail_goal_map_kit()");
  assert.deepEqual(await counts(), beforeFailure);
  checkNames.push("injected failure rolls back map, concepts, links and Kit");

  const editDocument = structuredClone(importDocument);
  editDocument.goalMap.title = `MOCK edit import ${randomUUID()}`;
  const draft = await api<{ id: string; kitDefinitionId: null }>(
    "/research/goal-maps/import?mode=edit", 201, "POST", editDocument,
  );
  mapsToDelete.push(draft.id);
  assert.equal(draft.kitDefinitionId, null);
  const copyPath = `/research/goal-maps/${imported.id}/copy`;
  const copyTitle = `MOCK editable copy ${randomUUID()}`;
  const copy = await api<{ id: string; kitDefinitionId: null }>(copyPath, 201, "POST", { title: copyTitle });
  mapsToDelete.push(copy.id);
  assert.equal(copy.kitDefinitionId, null);
  const copiedDocument = await api<GoalMapJson>(`/research/goal-maps/${copy.id}/export`, 200);
  assert.deepEqual(semanticGraph(copiedDocument), semanticGraph({
    ...second, goalMap: { ...second.goalMap, title: copyTitle },
  }));
  assert.equal((await pool.query(
    "SELECT count(*)::int AS n FROM kit_definitions WHERE goal_map_id=ANY($1::uuid[])",
    [[draft.id, copy.id]],
  )).rows[0].n, 0);
  const rejectionBaseline = await counts();
  await api(copyPath, 401, "POST", { title: "MOCK unauthorized copy" }, "");
  await api(`/research/goal-maps/${draft.id}/copy`, 404, "POST", { title: "MOCK unregistered source" });
  await api(copyPath, 409, "POST", { title: copyTitle });
  assert.deepEqual(await counts(), rejectionBaseline);

  const faultTitle = `MOCK fail copy ${randomUUID()}`;
  await pool.query(
    `CREATE FUNCTION stage1_mock_fail_goal_copy() RETURNS trigger AS $$
     BEGIN
       IF EXISTS (SELECT 1 FROM maps WHERE id=NEW.map_id AND title LIKE 'MOCK fail copy %')
       THEN RAISE EXCEPTION 'mock copy failure'; END IF;
       RETURN NEW;
     END; $$ LANGUAGE plpgsql;
     CREATE TRIGGER stage1_mock_fail_goal_copy BEFORE INSERT ON links FOR EACH ROW
       EXECUTE FUNCTION stage1_mock_fail_goal_copy();`,
  );
  try {
    await api(copyPath, 500, "POST", { title: faultTitle });
    assert.deepEqual(await counts(), rejectionBaseline);
  } finally {
    await pool.query("DROP TRIGGER stage1_mock_fail_goal_copy ON links; DROP FUNCTION stage1_mock_fail_goal_copy()");
  }
  const retry = await api<{ id: string }>(copyPath, 201, "POST", { title: faultTitle });
  mapsToDelete.push(retry.id);
  checkNames.push("editing import and copy are kit-free; copy preserves graph; authorization, conflict and partial-copy rollback");

  async function savedRegistration(mapId: string) {
    const { rows: concepts } = await pool.query<{ id: string; label: string; x: number; y: number }>(
      "SELECT id,label,position_x AS x,position_y AS y FROM concepts WHERE map_id=$1 ORDER BY id",
      [mapId],
    );
    const { rows: links } = await pool.query<{ id: string; label: string; source: string; target: string; x: number | null; y: number | null }>(
      `SELECT id,label,source_concept_id AS source,target_concept_id AS target,
         label_position_x AS x,label_position_y AS y FROM links WHERE map_id=$1 ORDER BY id`,
      [mapId],
    );
    return {
      name: "MOCK reviewed copy",
      conceptIds: concepts.map(({ id }) => id),
      linkIds: links.map(({ id }) => id),
      expectedGoalMapSignature: createHash("sha256").update(JSON.stringify([
        mapId, concepts.map(({ id, label, x, y }) => [id, label, x, y]),
        links.map(({ id, label, source, target, x, y }) => [id, label, source, target, x, y]),
      ])).digest("hex"),
    };
  }
  const registrationPath = `/maps/${copy.id}/kits`;
  const stale = await savedRegistration(copy.id);
  await api(`/concepts/${stale.conceptIds[0]}/label`, 200, "PATCH", { label: "MOCK newly saved name" });
  const rejected = await api(registrationPath, 409, "POST", stale);
  assert.equal(rejected.error, "goal_map_changed");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM kit_definitions WHERE goal_map_id=$1", [copy.id])).rows[0].n, 0);
  const reviewed = await savedRegistration(copy.id);
  const concurrent = await Promise.all([1, 2].map(() => fetch(base + "/api" + registrationPath, {
    method: "POST",
    headers: { Authorization: "Bearer " + researcher, "Content-Type": "application/json" },
    body: JSON.stringify(reviewed),
  })));
  const accepted = concurrent.find((response) => response.status === 201);
  if (accepted) kitsToDelete.push((await accepted.json()).id);
  assert.deepEqual(concurrent.map((response) => response.status).sort(), [201, 409]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM kit_definitions WHERE goal_map_id=$1", [copy.id])).rows[0].n, 1);
  checkNames.push("same-ID rename rejects stale registration; concurrent reviewed registration creates one kit");

  await api("/research/stage1/settings", 200, "PUT", { minutes: 1 });
  const selected = await pool.query<{ id: string }>(
    "SELECT id FROM kit_concept_items WHERE kit_definition_id=$1 ORDER BY id",
    [imported.kitDefinitionId],
  );
  const makeSession = async (suffix: string) => {
    const session = await api<{ id: string; learnerAccessToken: string }>(
      "/research/stage1/sessions",
      201,
      "POST",
      {
        participantCode: `MOCK-TRANSFER-${randomUUID()}`,
        videoUrl: "/mock.mp4",
        kitDefinitionId: imported.kitDefinitionId,
        seedConceptIds: selected.rows.map((row) => row.id),
        surveyQuestions: [
          {
            kind: "TEXT",
            prompt: `選択テスト${suffix}`,
            required: true,
            config: {},
          },
        ],
      },
    );
    sessionsToDelete.push(session.id);
    return session;
  };
  const sessionOne = await makeSession("1");
  const beforeLearnerRequests = await counts();
  await api(copyPath, 403, "POST", { title: "MOCK learner copy" }, sessionOne.learnerAccessToken);
  await api("/research/goal-maps/import?mode=edit", 403, "POST", editDocument, sessionOne.learnerAccessToken);
  assert.deepEqual(await counts(), beforeLearnerRequests);
  const sessionTwo = await makeSession("2");
  // Exercise saved legacy values through the real route and authorization,
  // while capturing this server's logs. SQL bypasses all current input checks.
  const legacyCode = "legacy-code-" + "x".repeat(31);
  assert.equal(legacyCode.length, 43, "fixture uses the generated learner-code length");
  await pool.query("UPDATE sessions SET learner_access_token_hash=$2 WHERE id=$1", [sessionTwo.id, tokenHash(legacyCode)]);
  const exportApp = express();
  exportApp.use("/api", accessControl(pool));
  registerGoalMapTransferRoutes(exportApp, pool);
  const exportServer = exportApp.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => exportServer.once("listening", resolve));
  const address = exportServer.address();
  assert.ok(address && typeof address !== "string");
  const captured: string[] = [];
  const originalConsole = { log: console.log, warn: console.warn, error: console.error };
  for (const method of ["log", "warn", "error"] as const)
    console[method] = (...values: unknown[]) => { captured.push(values.map(String).join(" ")); };
  try {
    for (const field of ["title", "concept", "link"]) {
      for (const secret of [researcher, legacyCode]) {
        for (const value of [secret, `前置き ${secret} 後置き`, `prefix_${secret}_suffix`]) {
          const query = field === "title" ? "UPDATE maps SET title=$2 WHERE id=$1" : field === "concept" ? "UPDATE concepts SET label=$2 WHERE id=$1" : "UPDATE links SET label=$2 WHERE id=$1";
          const id = field === "title" ? source.id : field === "concept" ? conceptA : linkId;
          await pool.query(query, [id, value]);
          const response = await fetch(`http://127.0.0.1:${address.port}/api/research/goal-maps/${source.id}/export`, { headers: { Authorization: `Bearer ${researcher}` } });
          const body = await response.text();
          assert.ok(!body.includes(secret), "rejected export response must not disclose a configured credential");
          assert.ok(response.status === 409, "saved configured credentials must refuse export");
          assert.ok(!JSON.stringify([...response.headers]).includes(secret), "headers must not disclose a credential");
          assert.ok(!captured.some(line => line.includes(secret)), "route logs/errors must not disclose a credential");
          await pool.query(query, [id, field === "title" ? first.goalMap.title : field === "concept" ? "転送テストの原因" : "によって生じる"]);
        }
      }
    }
    await pool.query("UPDATE concepts SET label=$2 WHERE id=$1", [conceptA, "legacy-code-" + "z".repeat(31)]);
    const response = await fetch(`http://127.0.0.1:${address.port}/api/research/goal-maps/${source.id}/export`, { headers: { Authorization: `Bearer ${researcher}` } });
    assert.equal(response.status, 200, "nonmatching legacy label remains exportable");
    assert.ok((await response.text()).includes("legacy-code-" + "z".repeat(31)));
    for (const [credential, status] of [["", 401], [sessionOne.learnerAccessToken, 403]] as const) {
      const denied: globalThis.Response = await fetch(`http://127.0.0.1:${address.port}/api/research/goal-maps/${source.id}/export`, { headers: credential ? { Authorization: `Bearer ${credential}` } : {} });
      assert.equal(denied.status, status, "export authorization remains enforced");
      const body = await denied.text();
      assert.ok(![researcher, legacyCode, sessionOne.learnerAccessToken].some(secret => body.includes(secret)), "authorization errors must not disclose credentials");
    }
    await pool.query("UPDATE concepts SET label=$2 WHERE id=$1", [conceptA, "転送テストの原因"]);
  } finally {
    Object.assign(console, originalConsole);
    await new Promise<void>((resolve, reject) => exportServer.close(error => error ? reject(error) : resolve()));
    await pool.query("UPDATE sessions SET learner_access_token_hash=$2 WHERE id=$1", [sessionTwo.id, tokenHash(sessionTwo.learnerAccessToken)]);
  }
  checkNames.push("saved legacy title/concept/link configured credentials refused without response/header/log disclosure; nonmatch exported");
  const sessionSeeds = await pool.query<{ mapId: string }>(
    `SELECT c.map_id AS "mapId" FROM session_seed_concepts seed
     JOIN kit_concept_items item ON item.id=seed.kit_concept_item_id
     JOIN concepts c ON c.id=item.source_concept_id WHERE seed.session_id=$1`,
    [sessionOne.id],
  );
  assert.equal(sessionSeeds.rows.length, selected.rows.length);
  assert.ok(sessionSeeds.rows.every((row) => row.mapId === imported.id));
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) FROM session_seed_concepts WHERE session_id=$1",
        [sessionOne.id],
      )
    ).rows[0]!.count,
    String(selected.rows.length),
  );
  const sensitiveTitle = structuredClone(importDocument);
  sensitiveTitle.goalMap.title = `RESEARCHER-${researcher}`;
  const beforeSensitive = await counts();
  await api("/research/goal-maps/import", 400, "POST", sensitiveTitle);
  const learnerCredential = structuredClone(importDocument);
  learnerCredential.goalMap.title = `LEARNER-${sessionOne.learnerAccessToken}`;
  await api("/research/goal-maps/import", 400, "POST", learnerCredential);
  assert.deepEqual(await counts(), beforeSensitive);
  await api(
    "/research/goal-maps/import",
    403,
    "POST",
    {
      ...importDocument,
      goalMap: {
        ...importDocument.goalMap,
        title: `LEARNER blocked ${randomUUID()}`,
      },
    },
    sessionOne.learnerAccessToken,
  );
  await api(
    "/research/goal-maps/import",
    403,
    "POST",
    {
      ...importDocument,
      goalMap: {
        ...importDocument.goalMap,
        title: `SESSION blocked ${randomUUID()}`,
      },
    },
    sessionTwo.learnerAccessToken,
  );
  checkNames.push(
    "imported Kit supports new Session seed selection; both learner Sessions are denied",
  );

  console.log(
    JSON.stringify(
      {
        verification: "goal-map-json-transfer",
        passed: checkNames.length,
        checks: checkNames,
      },
      null,
      2,
    ),
  );
} finally {
  try {
    await pool
      .query(
        "DROP TRIGGER IF EXISTS stage1_mock_fail_goal_map_kit ON kit_definitions",
      )
      .catch(() => undefined);
    await pool
      .query("DROP FUNCTION IF EXISTS stage1_mock_fail_goal_map_kit()")
      .catch(() => undefined);
    if (sessionsToDelete.length) {
      const ids = sessionsToDelete;
      await pool.query(
        "DELETE FROM survey_answers WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM survey_questions WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM seeded_map_concepts WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM session_seed_concepts WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM assessment_answers WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM assessment_questions WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM research_events WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM research_event_counters WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM client_event_receipts WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM client_delivery_reports WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      await pool.query(
        "DELETE FROM maps WHERE session_stage_id IN(SELECT id FROM session_stages WHERE session_id=ANY($1::uuid[]))",
        [ids],
      );
      await pool.query(
        "DELETE FROM explanation_responses WHERE session_stage_id IN(SELECT id FROM session_stages WHERE session_id=ANY($1::uuid[]))",
        [ids],
      );
      await pool.query(
        "DELETE FROM session_stages WHERE session_id=ANY($1::uuid[])",
        [ids],
      );
      const participants = await pool.query<{ participant_id: string }>(
        "DELETE FROM research_identity.membership WHERE session_id=ANY($1::uuid[]) RETURNING participant_id",
        [ids],
      );
      await pool.query("DELETE FROM sessions WHERE id=ANY($1::uuid[])", [ids]);
      if (participants.rows.length) {
        await pool.query(
          "DELETE FROM research_identity.participants p WHERE id=ANY($1::uuid[]) AND NOT EXISTS(SELECT 1 FROM research_identity.membership m WHERE m.participant_id=p.id)",
          [participants.rows.map((row) => row.participant_id)],
        );
      }
    }
    if (kitsToDelete.length)
      await pool.query("DELETE FROM kit_definitions WHERE id=ANY($1::uuid[])", [
        kitsToDelete,
      ]);
    if (mapsToDelete.length) {
      // The editor's rename leaves a legacy operation log on the copied GOAL map.
      await pool.query("DELETE FROM map_operation_logs WHERE map_id=ANY($1::uuid[])", [
        mapsToDelete,
      ]);
      await pool.query("DELETE FROM maps WHERE id=ANY($1::uuid[])", [
        mapsToDelete,
      ]);
    }
  } finally {
    await pool.end();
  }
}
console.log("Goal map transfer assertions and fixture cleanup: PASS");
