// TEST ONLY. Uses the calling verifier's disposable API and synthetic DB.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import { parseSheet, unzip } from "./research-workbook-api-checks.js";

export async function checkRehearsalOperationWorkbook({
  pool, base, researcher, runId, learner, submittedSessionId, skippedSessionId, submittedMapId,
}: {
  pool: Pool; base: string; researcher: string; runId: string; learner: string;
  submittedSessionId: string; skippedSessionId: string; submittedMapId: string;
}) {
  const url = base + `/api/research/experiment-runs/${runId}/operation-log.xlsx`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { Authorization: "Bearer " + learner } })).status, 403);

  const response = await fetch(url, { headers: { Authorization: "Bearer " + researcher } });
  assert.equal(response.status, 200);
  const filename = `run-${runId}-リハーサル-operation-log.xlsx`;
  assert.ok(response.headers.get("content-disposition")?.endsWith("filename*=UTF-8''" + encodeURIComponent(filename)));
  let workbook: Buffer<ArrayBufferLike> = Buffer.from(await response.arrayBuffer());
  if (process.env.RESEARCH_BROWSER_CHECKS === "1") {
    const outputDir = await mkdtemp(join(tmpdir(), "sbkb-rehearsal-workbook-"));
    try {
      const filePath = join(outputDir, "download.xlsx");
      const child = spawn(process.execPath, [process.env.npm_execpath!, "exec", "--", "tsx", "scripts/verify-rehearsal-operation-workbook-browser.ts"], {
        cwd: "../frontend", windowsHide: true, stdio: "inherit",
        env: { ...process.env, API_BASE_URL: base, REHEARSAL_WORKBOOK_RUN: runId, REHEARSAL_WORKBOOK_DOWNLOAD: filePath },
      });
      assert.equal((await once(child, "exit"))[0], 0, "researcher rehearsal workbook download");
      workbook = await readFile(filePath);
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  }

  // The participating fixture sessions have only modern events. Read the source
  // directly, independently of the workbook's selection and normalization code.
  const { rows: expected } = await pool.query<{
    event_id: string; session_id: string; map_id: string | null; event_type: string;
    sequence_number: string; related_event_id: string | null; server_timestamp: Date;
    outcome: string; actor_type: string; target_type: string; label: string;
  }>(`
    SELECT e.event_id, e.session_id, e.map_id, e.event_type,
           e.sequence_number::text, e.related_event_id, e.server_timestamp,
           e.outcome, e.actor_type, e.target_type, s.participant_code AS label
      FROM experiment_run_sessions p JOIN sessions s ON s.id=p.session_id
      JOIN research_events e ON e.session_id=s.id
     WHERE p.run_id=$1 ORDER BY e.session_id,e.sequence_number,e.event_id
  `, [runId]);
  assert.ok(expected.some((e) => e.session_id === submittedSessionId &&
    e.map_id === submittedMapId && e.event_type === "MAP_SUBMIT" && e.outcome === "SUCCESS"));
  const undo = expected.find((e) => e.session_id === skippedSessionId && e.event_type === "UNDO" && e.related_event_id);
  assert.ok(undo, "the skipped participant has a recorded undo related to a real event");

  const entries = await unzip(workbook);
  assert.deepEqual([...entries.get("xl/workbook.xml")!.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]),
    ["操作ログ一覧", "全イベント", "操作ログ詳細"]);
  const sheet = (n: number) => parseSheet(entries.get(`xl/worksheets/sheet${n}.xml`)!).rows;
  const list = sheet(1), all = sheet(2), details = sheet(3);
  assert.equal(all.length, expected.length);
  assert.equal(details.length, expected.length);
  const expectedOperations: string[] = [];
  for (const [i, event] of expected.entries()) {
    const number = String(i + 1);
    const detail = details[i]!;
    for (const row of [all[i]!, detail]) {
      assert.equal(row["詳細番号"], number);
      for (const key of ["event_id", "session_id", "map_id", "event_type", "sequence_number", "related_event_id", "outcome"] as const) {
        assert.equal(row[key], event[key] ?? "");
      }
      assert.equal(row.server_timestamp, event.server_timestamp.toISOString());
    }
    assert.equal(detail["仮名ラベル"], event.label);
    if (event.actor_type === "LEARNER" && event.map_id && ["MAP", "LINK", "CONCEPT"].includes(event.target_type)) {
      expectedOperations.push(number);
      assert.equal(list[expectedOperations.length - 1]?.["仮名ラベル"], event.label);
    }
  }
  assert.deepEqual(list.map((row) => row["詳細番号"]), expectedOperations);
  assert.ok(list.some((row) => row["仮名ラベル"] === "TEST ONLY skipped"));
  assert.ok(list.some((row) => row["仮名ラベル"] === "TEST ONLY Kit-Build started"));
  const original = details.find((row) => row.event_id === undo.related_event_id);
  assert.ok(original);
  assert.equal(details.find((row) => row.event_id === undo.event_id)?.["元操作の詳細番号"], original["詳細番号"]);
  console.log(`Rehearsal operation workbook: PASS (${expected.length} events, ${list.length} map operations, submitted and skipped KB, API authorization)`);
}
