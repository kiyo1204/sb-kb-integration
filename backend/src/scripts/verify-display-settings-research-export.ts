import { legacyOwner } from "../researcher-identity.js";
// TEST ONLY: starts two APIs on the same guarded, fresh artificial database.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { parse } from "csv-parse/sync";
import { verifyMockTestUrl } from "./mock-db.js";
import { parseSheet, unzip } from "./research-workbook-api-checks.js";
import { checkResearchConnectionFailure, checkResearchDisplayInconsistency } from "./experiment-research-failure-checks.js";
import { researchWorkbookSheetNames } from "../research-workbook.js";

const databaseUrl = process.env.DATABASE_URL!;
const output = process.env.DISPLAY_EXPORT_TEST_OUTPUT!;
const baseline = process.env.DISPLAY_EXPORT_BASELINE_BACKEND!;
const observer = process.env.DISPLAY_EXPORT_QUERY_OBSERVER;
assert.ok(isAbsolute(output) && isAbsolute(baseline));
await verifyMockTestUrl(databaseUrl);
await mkdir(output);
const pool = new Pool({ connectionString: databaseUrl });
const token = "mock-only-" + randomBytes(32).toString("hex");
process.env.RESEARCHER_API_TOKEN = token;
const { createExperimentRunInTransaction } = await import("../experiment-foundation.js");
const root = "/research/experiment-runs";
const keys = ["integrationKitDisplayMode", "integrationNodeColorMode"] as const;
type ModePair = readonly [string | null, string | null];
const modes = (item: Record<string, unknown>) => keys.map((key) => item[key]);
const omitModes = (item: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !keys.some((mode) => mode === key)));
const old: ModePair = [null, null];
const modesList = [
  ["kb_and_kit", "by_origin"], ["kb_and_kit", "uniform"],
  ["kit_only", "by_origin"], ["kit_only", "uniform"],
] as const satisfies readonly ModePair[];

const servers: ChildProcess[] = [];
async function start(cwd: string, label: string) {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, fail) => listener.close((error) => error ? fail(error) : done()));
  const env = {
    ...process.env, PORT: String(address.port), API_BIND_ADDRESS: "127.0.0.1",
    STAGE1_EXPERIMENT_LEARNER_ENABLED: "1", STAGE1_EXPERIMENT_LEARNER_PREVIEW: "0",
    STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1", STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES: "1",
    STAGE1_EXPORT_CACHE_ROOT: resolve(output, label + "-cache"),
    DISPLAY_EXPORT_QUERY_LOG: resolve(output, label + "-queries.jsonl"),
  };
  const child = spawn(process.execPath, [
    ...(observer ? ["--require", observer] : []), "dist/index.js",
  ], { cwd, env, stdio: ["ignore", "ignore", "inherit"], windowsHide: true });
  servers.push(child);
  const base = "http://127.0.0.1:" + address.port + "/api";
  const until = performance.now() + 15000;
  while (performance.now() < until && child.exitCode === null) {
    try { if ((await fetch(base + "/health")).ok) return base; } catch { /* readiness */ }
    await new Promise<void>((done) => setTimeout(done, 50));
  }
  assert.fail("Isolated API did not start: " + label);
}

async function request(base: string, path: string, status = 200, body?: unknown, method = body === undefined ? "GET" : "POST") {
  const started = performance.now();
  const response = await fetch(base + path, {
    method,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, status, path + " " + (response.status !== status ? bytes.toString().slice(0, 300) : ""));
  return { bytes, ms: +(performance.now() - started).toFixed(2), headers: response.headers };
}
const json = (data: { bytes: Buffer }) => JSON.parse(data.bytes.toString("utf8"));
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "exportedAt").map(([key, entry]) => [key, normalize(entry)]));
  return value;
}

async function compareWorkbook(current: Buffer, previous: Buffer, pair: ModePair) {
  const actual = await unzip(current);
  const expected = await unzip(previous);
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  const definition = actual.get("xl/workbook.xml")!;
  assert.deepEqual([...definition.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]), [...researchWorkbookSheetNames]);
  const path = "xl/worksheets/sheet1.xml";
  const overview = parseSheet(actual.get(path)!);
  const before = parseSheet(expected.get(path)!);
  const displayRows = keys.map((key, i) => ({ key, value: pair[i] ?? "legacy_unset" }));
  assert.deepEqual(overview.rows.slice(-2), displayRows);
  for (const types of overview.types.slice(-2)) assert.equal(types.get("value"), "inlineStr");
  assert.deepEqual(overview.columns, before.columns);
  assert.deepEqual(overview.rows.slice(0, -2).filter((r) => r.key !== "sampledAt"), before.rows.filter((r) => r.key !== "sampledAt"));
  const xmlRows = (xml: string) => [...xml.matchAll(/<row r="\d+">.*?<\/row>/gs)].map((m) => m[0]);
  assert.deepEqual(xmlRows(actual.get(path)!).slice(0, -2).filter((r) => !r.includes(">sampledAt<")),
    xmlRows(expected.get(path)!).filter((r) => !r.includes(">sampledAt<")), "existing Overview cells retain their coordinates and types");
  for (const [name, xml] of actual) {
    if (name === path) continue;
    const original = expected.get(name)!;
    if (name === "xl/worksheets/sheet5.xml") {
      // Timestamp columns are export-specific. All other cells and metadata are exact XML.
      const timestamps = (s: string) => s.replace(/(<c r="(?:H|N)\d+"[^>]*>).*?(<\/c>)/gs, "$1$2");
      assert.equal(timestamps(xml), timestamps(original));
    } else assert.equal(xml, original, name);
  }
}

try {
  await checkResearchConnectionFailure();
  await checkResearchDisplayInconsistency();
  assert.equal((await pool.query("SELECT to_regclass('public.pgmigrations') AS present")).rows[0].present, null);
  await runner({ databaseUrl, dir: "migrations", migrationsTable: "pgmigrations", direction: "up", singleTransaction: true });
  const newer = await start(process.cwd(), "after");
  const older = await start(baseline, "before");
  const post = async (path: string, input: unknown, status = 201) => json(await request(newer, path, status, input));
  const goal = await post("/research/goal-maps/import", {
    format: "sb-kb-goal-map", schemaVersion: 1,
    goalMap: { title: "TEST ONLY 19E 日本語", concepts: [{ id: "a", label: "TEST ONLY 人工概念", position: { x: 0, y: 0 } }], links: [] },
  });
  const seed = (await pool.query("SELECT id FROM kit_concept_items WHERE kit_definition_id=$1", [goal.kitDefinitionId])).rows[0].id;
  const materialBody = {
    title: "TEST ONLY 人工教材", researcherDescription: "TEST ONLY", videoRef: "/test-only.mp4",
    sbInstructions: "TEST ONLY SB", kbInstructions: "TEST ONLY KB", integrationInstructions: "TEST ONLY 統合",
    kitId: goal.kitDefinitionId, seedConceptItemIds: [seed], integrationSeconds: null,
  };
  const draft = await post("/research/materials", {});
  const material = json(await request(newer, "/research/materials/" + draft.id, 200, {
    expectedRevision: draft.editRevision, body: materialBody,
  }, "PUT"));
  const published = await post("/research/materials/" + draft.id + "/publish", { expectedRevision: material.editRevision }, 200);
  const runInput = (runKind: string, name: string, pair: ModePair) => ({
    name: "TEST ONLY " + name, runKind, catalogVersionId: published.id, plannedParticipants: 64,
    ...(pair[0] === null ? {} : { integrationKitDisplayMode: pair[0], integrationNodeColorMode: pair[1] }),
  });
  const add = async (id: string) => (await post(root + "/" + id + "/participants", { participantLabel: "TEST ONLY 同名" })).sessionId as string;
  const examples = [];
  const samples: { id: string; size: number; samples: Array<{ side: string; suffix: string; ms: number; bytes: number }> }[] = [];
  for (const kind of ["normal", "rehearsal"]) {
    for (const [index, pair] of [...modesList, old].entries()) {
      const { id } = await post(root, runInput(kind, kind + index, pair));
      const path = root + "/" + id;
      const ids = index === 0 && kind === "normal" ? [] : [await add(id)];
      if (ids.length === 0) {
        const result = await post(path + "/start", {}, 409);
        assert.equal(result.error, "participants_required");
      }
      if (ids.length && index === 1) {
        assert.equal((await post(path + "/start", {}, 200)).state, "RUNNING");
        ids.push(await add(id));
      }
      const previous = json(await request(older, path + "/research.json"));
      const current = json(await request(newer, path + "/research.json"));
      assert.deepEqual(modes(current.run), pair);
      assert.equal(current.outputContract, "sbkb-integration-research-v1");
      assert.deepEqual(current.sessions.map((session: { session: { id: string } }) => session.session.id), ids);
      assert.ok(current.sessions.every((session: {experiment: {runId: string; runKind: string}}) =>
        session.experiment.runId === id && session.experiment.runKind === kind));
      assert.equal(current.run.integrationDeadlineMode, "manual_only");
      assert.deepEqual(normalize({ ...current, run: omitModes(current.run) }), normalize(previous));
      const currentWorkbook = (await request(newer, path + "/research.xlsx")).bytes;
      await compareWorkbook(currentWorkbook, (await request(older, path + "/research.xlsx")).bytes, pair);
      const [previousCsv, currentCsv] = await Promise.all([
        request(older, path + "/research.csv"), request(newer, path + "/research.csv"),
      ]);
      const csvWithoutSnapshot = (bytes: Buffer) => (parse(bytes, { bom: true, columns: true }) as Record<string, string>[])
        .map(({ exportedAt, ...row }) => ({
          ...row, recordedAt: row.point === "SAVED_AT_READ" && row.recordedAt === exportedAt ? "<snapshot>" : row.recordedAt,
        }));
      assert.equal(currentCsv.bytes.toString().split("\r\n", 1)[0], previousCsv.bytes.toString().split("\r\n", 1)[0]);
      assert.deepEqual(csvWithoutSnapshot(currentCsv.bytes), csvWithoutSnapshot(previousCsv.bytes));
      assert.deepEqual(await unzip((await request(newer, path + "/operation-log.xlsx")).bytes),
        await unzip((await request(older, path + "/operation-log.xlsx")).bytes));
      for (const sid of ids) {
        const rawPath = "/research/sessions/" + sid + "/export";
        const after = json(await request(newer, rawPath));
        const before = json(await request(older, rawPath));
        assert.equal(after.exportVersion, 4);
        assert.deepEqual(modes(after.experiment), pair);
        assert.equal(after.experiment.runId, id);
        assert.deepEqual(normalize({ ...after, experiment: omitModes(after.experiment) }), normalize(before));
        const analysisPath = "/research/stage1/sessions/" + sid + "/analysis";
        assert.deepEqual(normalize(json(await request(newer, analysisPath))), normalize(json(await request(older, analysisPath))));
        if (sid === ids[0] && (index === 1 || index === 4))
          await writeFile(resolve(output, kind + "-" + index + "-session.json"), JSON.stringify(after, null, 2));
      }
      if ([0, 1, 4].includes(index)) {
        await writeFile(resolve(output, kind + "-" + index + "-run.json"), JSON.stringify(current, null, 2));
        await writeFile(resolve(output, kind + "-" + index + ".xlsx"), currentWorkbook);
      }
      examples.push({ kind, modes: pair, type: current.run.integrationDeadlineMode, count: ids.length });
    }
  }
  // The current material intake preserves the original duration. Create a
  // historically valued draft using the existing artificial-only fixture shape.
  const timedDraft = (await pool.query(
    "WITH series AS (INSERT INTO material_catalog_series DEFAULT VALUES RETURNING id) " +
    "INSERT INTO material_catalog_versions(series_id,version_number,body) SELECT id,1,$1 FROM series RETURNING id,edit_revision",
    [{ ...materialBody, integrationSeconds: 60 }],
  )).rows[0];
  const timed = await post("/research/materials/" + timedDraft.id + "/publish", { expectedRevision: timedDraft.edit_revision }, 200);
  const foundation = timed.foundationVersionId;
  const c = await pool.connect();
  let missing: string;
  try {
    await c.query("BEGIN");
    missing = await createExperimentRunInTransaction(c, legacyOwner, {
      requestKey: randomUUID(), materialVersionId: foundation, plannedParticipants: 0,
    });
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; }
  finally { c.release(); }
  for (const suffix of ["research", "research.json", "research.xlsx"]) {
    const response = await request(newer, root + "/" + missing + "/" + suffix, 409);
    assert.equal(json(response).error, "research_data_inconsistent");
    assert.equal(response.headers.get("content-disposition"), null);
  }
  await request(newer, root + "/" + missing + "/research.csv");
  await request(newer, root + "/" + missing + "/operation-log.xlsx");

  for (const size of [2, 16, 48]) {
    const { id } = await post(root, runInput("normal", "benchmark " + size, modesList[3]));
    for (let i = 0; i < size; i++) await add(id);
    const data: typeof samples[number] = { id, size, samples: [] };
    for (const suffix of ["research.json", "research.xlsx"]) {
      const path = root + "/" + id + "/" + suffix;
      await request(older, path);
      await request(newer, path);
      for (let i = 0; i < 3; i++) {
        for (const [base, side] of [[older, "before"], [newer, "after"]]) {
          const result = await request(base!, path);
          data.samples.push({ side: side!, suffix, ms: result.ms, bytes: result.bytes.length });
        }
      }
    }
    samples.push(data);
  }
  await writeFile(resolve(output, "results.json"), JSON.stringify({ examples, samples }, null, 2));
  if (observer) {
    for (const { id } of samples) {
      const counts = await Promise.all(["before", "after"].map(async (side) =>
        (await readFile(resolve(output, side + "-queries.jsonl"), "utf8")).trim().split("\n")
          .map((line) => JSON.parse(line))
          .filter((row) => ["research.json", "research.xlsx"].some((suffix) => row.path === "/api" + root + "/" + id + "/" + suffix))
          .map((row) => ({ path: row.path, count: row.count }))));
      assert.equal(counts[0]!.length, 8);
      assert.deepEqual(counts[1], counts[0], "No extra DB queries for research JSON or workbook");
    }
  }
  console.log("19E: 4 combinations and NULL in both run kinds, 0 sessions, late registration, legacy contracts, 409 and benchmark: PASS");
} finally {
  for (const child of servers) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const done = once(child, "exit");
    child.kill();
    await done;
  }
  await pool.end();
}
