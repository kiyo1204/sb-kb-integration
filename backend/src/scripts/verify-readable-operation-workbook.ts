import { writeFile } from "node:fs/promises";
import { insertResearchEvent } from "../research-events.js";
import { loadWorkbookEvents } from "../research-workbook.js";
import { unzip, parseSheet } from "./research-workbook-api-checks.js";
// TEST ONLY: guarded disposable PostgreSQL and product API; no normal publication.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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


async function call(path: string, body?: unknown, method = "POST") {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      Authorization: "Bearer " + researcher,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),

    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  assert.ok(r.ok, method + " " + path + " HTTP " + r.status);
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
    plannedParticipants: 2,
  });
  const p = await call(`/research/experiment-runs/${run.id}/participants`, {
    participantLabel: "人工参加者A",
  });

  const second = await call(`/research/experiment-runs/${run.id}/participants`, {
    participantLabel: "人工参加者B",
  });
  await call(`/research/experiment-runs/${run.id}/start`, {});
  const client = await pool.connect();
  let reconnectId = "", undoId = "", legacyId = "", mapId = "", linkId = "";
  const fromId = randomUUID(), firstId = randomUUID(), secondId = randomUUID();
  try {
    await client.query("BEGIN");
    const createMap = async (sessionId: string) => {
      await client.query("UPDATE sessions SET status='IN_PROGRESS', started_at=now() WHERE id=$1", [sessionId]);
      for (const [stageType, mapType] of [["LESSON", null], ["PRIOR_MAP", "PRIOR"], ["KB_MAP", "KB"], ["INTEGRATION_MAP", "INTEGRATION"]] as const) {
        const stage = (await client.query<{id: string}>(`
          UPDATE session_stages SET status='IN_PROGRESS', started_at=now()
          WHERE session_id=$1 AND stage_type=$2 RETURNING id`, [sessionId, stageType])).rows[0]!.id;
        if (mapType === "INTEGRATION") {
          return (await client.query<{id: string}>(
            "INSERT INTO maps(type,session_stage_id) VALUES($1,$2) RETURNING id", [mapType, stage])).rows[0]!.id;
        }
        if (mapType) await client.query(
          "INSERT INTO maps(type,session_stage_id,status,submitted_at) VALUES($1,$2,'SUBMITTED',now())", [mapType, stage]);
        await client.query("UPDATE session_stages SET status='COMPLETED', completed_at=now() WHERE id=$1", [stage]);
      }
      throw new Error("missing integration stage");
    };
    mapId = await createMap(p.sessionId);
    const legacyMap = await createMap(second.sessionId);
    legacyId = (await client.query<{id: string}>(`INSERT INTO map_operation_logs
      (map_id, operation_type, target_type, target_id, sequence_number)
      VALUES($1,'MOVE_CONCEPT','CONCEPT',$2,1) RETURNING id`, [legacyMap, randomUUID()])).rows[0]!.id;
    linkId = randomUUID();
    const before = {
      snapshotVersion: 1 as const, mapId, mapType: "INTEGRATION" as const,
      basedOnMapId: null, kitDefinitionId: null,
      concepts: [fromId, firstId, secondId].map((id, i) => ({
        id, mapId, label: i === 0 ? "起点" : "同名の概念",
        positionX: i * 100, positionY: 100, mergedIntoConceptId: null, provenance: [],
      })),
      links: [{
        id: linkId, mapId, label: "関係を示す人工リンク",
        sourceConceptId: fromId, targetConceptId: firstId, provenance: [],
      }],
    };
    const after = { ...before, links: [{ ...before.links[0]!, targetConceptId: secondId }] };
    await client.query(`INSERT INTO map_history_boundaries(map_id,legacy_count,boundary_snapshot)
      VALUES($1,0,$2)`, [mapId, before]);
    const reconnect = await insertResearchEvent(client, p.sessionId, "LEARNER", {
      schemaVersion: 5, eventType: "RECONNECT_LINK", targetType: "LINK",
      targetId: linkId, mapId, outcome: "SUCCESS", clientTimeQuality: "MISSING", before, after,
    });
    assert.ok(reconnect);
    reconnectId = reconnect.eventId;
    const undo = await insertResearchEvent(client, p.sessionId, "LEARNER", {
      schemaVersion: 5, eventType: "UNDO", targetType: "MAP", targetId: mapId, mapId,
      relatedEventId: reconnectId, outcome: "SUCCESS", clientTimeQuality: "MISSING", before: after, after: before,
    });
    assert.ok(undo);
    undoId = undo.eventId;
    const secondState = { ...before, mapId: legacyMap, concepts: [], links: [] };
    await client.query(`INSERT INTO map_history_boundaries
      (map_id,legacy_count,legacy_last_id,boundary_snapshot) VALUES($1,1,$2,$3)`,
    [legacyMap, legacyId, secondState]);
    assert.ok(await insertResearchEvent(client, second.sessionId, "LEARNER", {
      schemaVersion: 5, eventType: "MAP_SAVE", targetType: "MAP",
      targetId: legacyMap, mapId: legacyMap, outcome: "SUCCESS",
      clientTimeQuality: "MISSING", before: secondState, after: secondState,
    }));
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const url = base + `/api/research/experiment-runs/${run.id}/operation-log.xlsx`;
  const denied = await fetch(url, { headers: { Authorization: "Bearer " + p.issuedCode } });
  assert.equal(denied.status, 403);
  const response = await fetch(url, { headers: { Authorization: "Bearer " + researcher } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-disposition"),
    `attachment; filename="run-${run.id}-operation-log.xlsx"`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const entries = await unzip(bytes);
  assert.deepEqual([...entries.get("xl/workbook.xml")!.matchAll(/<sheet name="([^"]+)"/g)].map(m => m[1]),
    ["操作ログ一覧", "全イベント", "操作ログ詳細"]);
  const sheet = (i: number) => parseSheet(entries.get(`xl/worksheets/sheet${i}.xml`)!);
  const list = sheet(1);
  const all = sheet(2).rows;
  const details = sheet(3).rows;
  assert.deepEqual(list.columns.slice(0, 5), ["記録時刻（JST）", "活動", "操作", "対象名", "記録上の結果"]);
  assert.match(entries.get("xl/worksheets/sheet1.xml")!, /<autoFilter ref="A1:K\d+"\/>/);
  // Audit writes from downloading can occur between requests. Compare against the
  // fixture's recorded source using the same included Session IDs and the DB cursor.
  const reader = await pool.connect();
  let expected: Awaited<ReturnType<typeof loadWorkbookEvents>>;
  try {
    await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expected = await loadWorkbookEvents(reader, [p.sessionId, second.sessionId]);
  } finally {
    await reader.query("ROLLBACK");
    reader.release();
  }
  assert.deepEqual(all.map(e => e.event_id), expected.map(e => e.event_id));
  assert.equal(details.length, all.length);
  for (const [i, e] of expected.entries()) {
    for (const key of ["event_id","map_id","session_id","sequence_number","server_timestamp","outcome"] as const) {
      assert.equal(all[i]![key], e[key] ?? "");
      assert.equal(details[i]![key], e[key] ?? "");
    }
    assert.equal(details[i]!["詳細番号"], all[i]!["詳細番号"]);
  }
  const reconnect = details.find(e => e.event_id === reconnectId)!;
  const undo = details.find(e => e.event_id === undoId)!;
  assert.equal(reconnect["変更前の終点ID"], firstId);
  assert.equal(reconnect["変更後の終点ID"], secondId);
  assert.equal(undo.target_id, mapId);
  assert.equal(undo["直接対象名"], "マップ");
  assert.equal(undo["元操作の対象ID"], linkId);
  assert.equal(undo["元操作の詳細番号"], reconnect["詳細番号"]);
  assert.equal(undo["変更後の終点ID"], firstId);
  assert.equal(details.find(e => e.event_id === "legacy:" + legacyId)?.["直接対象名"], "名称記録なし");
  const pair = list.rows.filter(e => [reconnect["詳細番号"], undo["詳細番号"]].includes(e["詳細番号"]));
  assert.deepEqual(pair.map(e => e["操作"]), ["リンクをつなぎ直す", "元に戻す"]);
  assert.ok(pair.every(e => e["対象名"] === "関係を示す人工リンク" &&
    e["仮名ラベル"] === "人工参加者A" && e["活動"] === "統合マップ" && e["記録上の結果"] === "SUCCESS"));
  assert.equal(pair[0]!["記録時刻（JST）"],
    new Date(Date.parse(reconnect.server_timestamp!) + 32400000).toISOString().replace("T", " ").slice(0,-1));
  assert.ok(pair.every(e => e["同名の接続端"] === "詳細の接続端IDを確認"));
  const secondRow = list.rows.find(e => e["仮名ラベル"] === "人工参加者B");
  assert.ok(secondRow);
  assert.notEqual(secondRow["マップ"], pair[0]!["マップ"]);
  const sample = process.env.OPERATION_WORKBOOK_SAMPLE;
  if (sample) await writeFile(sample, bytes);
  console.log(`Readable operation XLSX: PASS (${all.length} events, ${list.rows.length} learner map operations)`);
} finally {
  const exited = once(server, "exit");
  if (server.exitCode === null) {
    server.kill();
    await exited;
  }
  await pool.end();
}
