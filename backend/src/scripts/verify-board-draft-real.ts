import { legacyOwner } from "../researcher-identity.js";
// TEST ONLY. Dedicated migrated synthetic database, real API and browser.
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";
import { createExperimentRunInTransaction } from "../experiment-foundation.js";

const output = process.env.BOARD_REAL_OUTPUT;
assert(output && isAbsolute(output));
await mkdir(output);
const url = process.env.DATABASE_URL!;
await verifyMockTestUrl(url);
const pool = new Pool({ connectionString: url });
const token = "mock-only-" + randomBytes(32).toString("hex");
const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const addr = listener.address();
assert(addr && typeof addr !== "string");
await new Promise<void>((done) => listener.close(() => done()));
const base = "http://127.0.0.1:" + addr.port;
const api = spawn(process.execPath, ["dist/index.js"], {
  env: {
    ...process.env,
    PORT: String(addr.port),
    API_BIND_ADDRESS: "127.0.0.1",
    RESEARCHER_API_TOKEN: token,
    STAGE1_EXPERIMENT_LEARNER_ENABLED: "1",
    STAGE1_EXPERIMENT_LEARNER_PREVIEW: "0",
    STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1",
    STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES: "1",
    STAGE1_EXPORT_CACHE_ROOT: resolve(output!, "cache"),
  },
  stdio: "ignore",
  windowsHide: true,
});
let code = token,
  headers: Record<string, string> = {};
async function call(
  path: string,
  method = "GET",
  body?: unknown,
  expected = 200,
  researcher = false,
) {
  const res = await fetch(base + "/api" + path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      Authorization: "Bearer " + (researcher ? token : code),
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...(researcher ? {} : headers),
    },
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json();
  assert.equal(
    res.status,
    expected,
    method + " " + path + " " + (data.error ?? ""),
  );
  return data;
}
type Fixture = {
  caseId: string;
  code: string;
  headers: Record<string, string>;
  mapId: string;
  sessionId: string;
  stageId: string;
  timed: boolean;
  sourceId: string;
  targetId: string;
};
type Audit = {
  status: string;
  concepts: string[];
  links: string[];
  imports: number;
  cancelled: number;
  manual: number;
  auto: number;
};
async function audit(map: string): Promise<Audit> {
  return (
    await pool.query<Audit>(
      `SELECT m.status,
 ARRAY(SELECT to_jsonb(c)::text FROM concepts c WHERE c.map_id=m.id ORDER BY c.id) AS concepts,
 ARRAY(SELECT to_jsonb(l)::text FROM links l WHERE l.map_id=m.id ORDER BY l.id) AS links,
 (SELECT count(*)::int FROM research_events WHERE map_id=m.id AND event_type='IMPORT_KIT_LINK' AND outcome='SUCCESS') AS imports,
 (SELECT count(*)::int FROM research_events WHERE map_id=m.id AND event_type='IMPORT_KIT_LINK' AND outcome='CANCELLED') AS cancelled,
 (SELECT count(*)::int FROM research_events WHERE map_id=m.id AND event_type='MAP_SUBMIT' AND outcome='SUCCESS') AS manual,
 (SELECT count(*)::int FROM research_events WHERE map_id=m.id AND event_type='MAP_AUTO_SUBMIT' AND outcome='SUCCESS') AS auto
 FROM maps m WHERE m.id=$1`,
      [map],
    )
  ).rows[0]!;
}
const records: unknown[] = [];
async function record(value: unknown) {
  records.push(value);
  await writeFile(
    resolve(output!, "audit-results.json"),
    JSON.stringify(records, null, 2),
  );
}
async function browser(f: Fixture, before: Audit) {
  const child = fork(
    resolve("../frontend/scripts/verify-integration-draft-real-browser.ts"),
    [],
    {
      cwd: resolve("../frontend"),
      execArgv: [
        "--import",
        pathToFileURL(resolve("../frontend/node_modules/tsx/dist/loader.mjs"))
          .href,
      ],
      env: {
        ...process.env,
        DATABASE_URL: "",
        RESEARCHER_API_TOKEN: "",
        BOARD_REAL_API: base,
        BOARD_REAL_OUTPUT: resolve(output!, f.caseId),
      },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    },
  );
  const exited = once(child, "exit");
  let failure: unknown;
  child.on(
    "message",
    async (message: {
      type: string;
      state?: string;
      links?: number;
      cancelled?: number;
      submitted?: boolean;
      automatic?: boolean;
      endpoints?: string[];
    }) => {
      try {
        if (message.type === "ready") {
          child.send({ type: "fixture", fixture: f });
          return;
        }
        assert.equal(message.type, "audit");
        const after = await audit(f.mapId);
        assert.deepEqual(
          after.concepts,
          before.concepts,
          "saved concept rows including positions",
        );
        assert.ok(
          before.links.every((link) => after.links.includes(link)),
          "old links are unchanged",
        );
        assert.equal(after.links.length, before.links.length + message.links!);
        assert.equal(after.imports, before.imports + message.links!);
        assert.equal(after.cancelled, before.cancelled + message.cancelled!);
        assert.equal(after.status, message.submitted ? "SUBMITTED" : "DRAFT");
        assert.equal(
          after.manual,
          before.manual + Number(message.submitted && !message.automatic),
        );
        assert.equal(
          after.auto,
          before.auto + Number(message.automatic === true),
        );
        if (message.links) {
          const added = after.links.filter(
            (link) => !before.links.includes(link),
          );
          assert.equal(added.length, 1);
          const link = JSON.parse(added[0]!);
          assert.deepEqual(
            [link.source_concept_id, link.target_concept_id],
            message.endpoints,
          );
        }
        await record({
          caseId: f.caseId,
          state: message.state,
          status: after.status,
          concepts: after.concepts.length,
          links: after.links.length,
          importEvents: after.imports - before.imports,
          cancelEvents: after.cancelled - before.cancelled,
          manualEvents: after.manual - before.manual,
          autoEvents: after.auto - before.auto,
          oldGraphPreserved: true,
        });
        child.send({ type: "ack" });
      } catch (e) {
        failure = e;
        child.send({ type: "error" });
      }
    },
  );
  const [exit] = await exited;
  if (failure) throw failure;
  assert.equal(exit, 0, "real browser " + f.caseId);
}
try {
  const until = performance.now() + 15000;
  while (
    !(await fetch(base + "/api/health").then(
      (r) => r.ok,
      () => false,
    ))
  ) {
    assert.ok(
      api.exitCode === null && performance.now() < until,
      "mock API not ready",
    );
    await new Promise((done) => setTimeout(done, 50));
  }
  const title = "TEST ONLY board draft " + randomUUID();
  const asset = await call(
    "/research/goal-maps/import",
    "POST",
    {
      format: "sb-kb-goal-map",
      schemaVersion: 1,
      goalMap: {
        title,
        concepts: ["A", "B", "C"].map((label, i) => ({
          id: label,
          label,
          position: { x: 100 + i * 150, y: 100 },
        })),
        links: [
          {
            id: "ab",
            label: "キットの関係",
            sourceId: "A",
            targetId: "B",
            labelPosition: null,
          },
        ],
      },
    },
    201,
    true,
  );
  const parts = (
    await pool.query<{ id: string; label: string }>(
      "SELECT i.id,c.label FROM kit_concept_items i JOIN concepts c ON c.id=i.source_concept_id WHERE i.kit_definition_id=$1 ORDER BY c.label",
      [asset.kitDefinitionId],
    )
  ).rows;
  const partLink = (
    await pool.query<{ id: string }>(
      "SELECT id FROM kit_link_items WHERE kit_definition_id=$1",
      [asset.kitDefinitionId],
    )
  ).rows[0]!;
  assert.deepEqual(
    parts.map((p) => p.label),
    ["A", "B", "C"],
  );
  async function material(seconds: number | null) {
    const body = {
      title: title + (seconds ?? " manual"),
      researcherDescription: "TEST ONLY",
      videoRef: "/test-only.mp4",
      sbInstructions: "TEST ONLY",
      kbInstructions: "TEST ONLY",
      integrationInstructions: "TEST ONLY",
      integrationSeconds: seconds,
      kitId: asset.kitDefinitionId,
      seedConceptItemIds: [parts[0]!.id],
    };
    // As in verify-experiment-learner, reproduce the historical timed draft
    // writer on this verified disposable database only. New catalog intake
    // always creates a manual-only run.
    if (seconds !== null) {
      const d = (
        await pool.query(
          "WITH series AS (INSERT INTO material_catalog_series DEFAULT VALUES RETURNING id) INSERT INTO material_catalog_versions(series_id,version_number,body) SELECT id,1,$1 FROM series RETURNING id,edit_revision",
          [body],
        )
      ).rows[0];
      return (
        await call(
          "/research/materials/" + d.id + "/publish",
          "POST",
          { expectedRevision: d.edit_revision },
          200,
          true,
        )
      ).id as string;
    }
    const d = await call("/research/materials", "POST", {}, 201, true);
    const saved = await call(
      "/research/materials/" + d.id,
      "PUT",
      { expectedRevision: d.editRevision, body },
      200,
      true,
    );
    return (
      await call(
        "/research/materials/" + d.id + "/publish",
        "POST",
        { expectedRevision: saved.editRevision },
        200,
        true,
      )
    ).id as string;
  }
  const manual = await material(null),
    timed = await material(30);
  async function historicalTimedRun() {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const material = (
        await client.query(
          "SELECT foundation_version_id FROM material_catalog_versions WHERE id=$1",
          [timed],
        )
      ).rows[0];
      const id = await createExperimentRunInTransaction(
        client,
        legacyOwner,
        {
          requestKey: randomUUID(),
          materialVersionId: material.foundation_version_id,
          plannedParticipants: 1,
        },
      );
      await client.query(
        "INSERT INTO experiment_run_catalog(run_id,catalog_version_id,name,request_hash,kb_link_feedback_mode) VALUES($1,$2,$3,$4,$5)",
        [
          id,
          timed,
          "TEST ONLY legacy timed",
          "a".repeat(64),
          "kit_feedback_v2",
        ],
      );
      await client.query("COMMIT");
      return id;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  let previousMap: string | undefined;
  for (const kind of ["normal", "rehearsal", "deadline"] as const) {
    const run =
      kind === "deadline"
        ? { id: await historicalTimedRun() }
        : await call(
            "/research/experiment-runs",
            "POST",
            {
              name: "TEST ONLY " + kind,
              catalogVersionId: manual,
              plannedParticipants: 1,
              runKind: kind === "rehearsal" ? "rehearsal" : "normal",
              integrationKitDisplayMode: "kb_and_kit",
              integrationNodeColorMode: "by_origin",
            },
            201,
            true,
          );
    const path = "/research/experiment-runs/" + run.id;
    const p = await call(
      path + "/participants",
      "POST",
      { participantLabel: "TEST ONLY" },
      201,
      true,
    );
    await call(path + "/start", "POST", {}, 200, true);
    code = p.issuedCode;
    headers = { "X-Experiment-Client": randomBytes(32).toString("base64url") };
    const binding = await call("/experiment-client/claim", "POST", {});
    headers["X-Experiment-Generation"] = String(binding.deviceGeneration);
    headers["X-Experiment-Origin-Client"] = binding.clientId;
    headers["X-Experiment-Origin-Generation"] = String(
      binding.deviceGeneration,
    );
    if (previousMap) await call(previousMap, "GET", undefined, 404);
    const session = "/sessions/" + p.sessionId;
    const flow = await call(session + "/flow");
    assert.equal(
      flow.session.integrationDeadlineMode,
      kind === "deadline" ? "timed" : "manual_only",
    );
    assert.equal(
      flow.session.groupActivitySeconds,
      kind === "deadline" ? 30 : null,
    );
    const stage = (type: string) =>
      "/session-stages/" +
      flow.stages.find((s: { stageType: string }) => s.stageType === type).id;
    await call(session + "/start", "POST", {});
    await call(stage("LESSON") + "/start", "POST", {});
    await call(stage("LESSON") + "/complete", "POST", {});
    await call(stage("PRIOR_MAP") + "/start", "POST", {});
    const sb = (await call(stage("PRIOR_MAP") + "/prior-map", "POST", {}, 201))
      .id;
    const add = async (map: string, label: string, x: number, y: number) =>
      (
        await call(
          "/maps/" + map + "/concepts",
          "POST",
          { label, positionX: x, positionY: y },
          201,
        )
      ).id as string;
    await add(sb, "人工の始点", 140, 130);
    await add(sb, "人工の終点", 450, 130);
    const sbNodes = (await call("/maps/" + sb)).concepts as {
      id: string;
      label: string;
    }[];
    const source = sbNodes.find((n) => n.label === "人工の始点")!,
      target = sbNodes.find((n) => n.label === "人工の終点")!;
    const sbLink = await call(
      "/maps/" + sb + "/links",
      "POST",
      { sourceConceptId: source.id, targetConceptId: target.id, label: "関係" },
      201,
    );
    await call("/concepts/" + source.id + "/position", "PATCH", {
      positionX: 140,
      positionY: 180,
    });
    assert.equal(
      (await call("/maps/" + sb)).concepts.find(
        (n: { id: string }) => n.id === source.id,
      ).positionY,
      180,
    );
    for (const action of ["UNDO", "REDO"]) {
      const h = await call("/maps/" + sb + "/undo-redo");
      await call("/maps/" + sb + "/undo-redo", "POST", {
        action,
        expectedSequenceNumber: h.sequenceNumber,
        idempotencyKey: randomUUID(),
      });
    }
    assert.ok(
      (await call("/maps/" + sb)).links.some(
        (l: { id: string }) => l.id === sbLink.id,
      ),
    );
    await call("/maps/" + sb + "/submit", "POST", {});
    await call(stage("KB_MAP") + "/start", "POST", {});
    const kb = (
      await call(
        "/kits/" + asset.kitDefinitionId + "/kb-map",
        "POST",
        { sessionStageId: stage("KB_MAP").split("/").at(-1) },
        201,
      )
    ).id;
    const placed: string[] = [];
    for (const [i, part] of parts.entries())
      placed.push(
        (
          await call(
            "/maps/" + kb + "/kit-concepts/" + part.id + "/import",
            "POST",
            { positionX: 100 + i * 200, positionY: 170 },
            201,
          )
        ).id,
      );
    await call(
      "/maps/" + kb + "/kit-links/" + partLink.id,
      "POST",
      { sourceConceptId: placed[0], targetConceptId: placed[1] },
      201,
    );
    assert.equal((await call("/maps/" + kb + "/kit-feedback")).matched, true);
    await call("/maps/" + kb + "/submit", "POST", {});
    // Practice uses its own tutorial API. Never write practice objects via a Map API.
    await call(stage("INTEGRATION_MAP") + "/start", "POST", {});
    const mapId = (
      await call(stage("INTEGRATION_MAP") + "/integration-map", "POST", {}, 201)
    ).id;
    const mapPath = "/maps/" + mapId;
    previousMap = mapPath;
    let graph = await call(mapPath);
    if (graph.kitDefinitionId === null) {
      await call(mapPath + "/kit-definition", "PATCH", {
        kitDefinitionId: asset.kitDefinitionId,
      });
      graph = await call(mapPath);
    }
    const x = graph.concepts.find(
      (n: { label: string }) => n.label === "人工の始点",
    ).id as string;
    const y = graph.concepts.find(
      (n: { label: string }) => n.label === "人工の終点",
    ).id as string;
    if (kind !== "deadline") {
      const imported = await call(
        mapPath + "/kit-concepts/" + parts[1]!.id + "/import",
        "POST",
        { positionX: 330, positionY: 370 },
        201,
      );
      const beforeReturn = await call(mapPath);
      assert.equal((await call("/concepts/" + imported.id, "DELETE", {}, 409)).error, "integration_kit_return_blocked");
      assert.deepEqual(await call(mapPath), beforeReturn);
      await call("/concepts/" + imported.id, "DELETE", { returnToPalette: true });
      assert.equal(
        (await call(mapPath)).kitConcepts.find(
          (p: { kitConceptItemId: string }) =>
            p.kitConceptItemId === parts[1]!.id,
        ).imported,
        false,
      );
      const isolated = await add(mapId, "人工の独立概念", 720, 360);
      const merged = (
        await call(
          mapPath + "/concepts/merge",
          "POST",
          { conceptIds: [x, isolated], label: "人工の統合" },
          201,
        )
      ).concept.id;
      await call("/concepts/" + merged, "DELETE", {});
      assert.ok(
        (await call(mapPath)).concepts.some((n: { id: string }) => n.id === x),
      );
      await call("/concepts/" + x + "/position", "PATCH", {
        positionX: 140,
        positionY: 360,
      });
      await call("/concepts/" + y + "/position", "PATCH", {
        positionX: 450,
        positionY: 180,
      });
    }
    await record({
      caseId: kind,
      stage: "SB-KB-integration real API fixture",
      sbSubmitted: true,
      kbMatched: true,
      undoRedo: true,
      kitReturnAndMergeRelease: kind !== "deadline",
      previousParticipantDenied: kind !== "normal",
    });
    const f: Fixture = {
      caseId: kind,
      code,
      headers,
      mapId,
      sessionId: p.sessionId,
      stageId: stage("INTEGRATION_MAP").split("/").at(-1)!,
      timed: kind === "deadline",
      sourceId: x,
      targetId: y,
    };
    await browser(f, await audit(mapId));
  }
  // The public tutorial endpoint is the sole real API used by the practice fixture.
  const tables = (
    await pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows;
  async function snapshotPractice() {
    const rows: Record<string, string[]> = {};
    for (const { tablename } of tables) {
      assert.match(tablename, /^[a-z_][a-z_0-9]*$/);
      rows[tablename] = (
        await pool.query<{ row: string }>(
          "SELECT to_jsonb(t)::text row FROM " + tablename + " t ORDER BY 1",
        )
      ).rows.map((r) => r.row);
    }
    return rows;
  }
  const practiceBefore = await snapshotPractice();
  const web = resolve("../frontend");
  const practice = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(resolve(web, "node_modules/tsx/dist/loader.mjs")).href,
      "scripts/verify-kb-practice-final-browser.ts",
    ],
    {
      cwd: web,
      env: {
        ...process.env,
        DATABASE_URL: "",
        RESEARCHER_API_TOKEN: "",
        BOARD_PRACTICE_API: base,
        KB_PRACTICE_OUTPUT: resolve(output!, "practice"),
        KB_PRACTICE_PORT: "0",
      },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  const [practiceExit] = await once(practice, "exit");
  assert.equal(practiceExit, 0);
  assert.deepEqual(
    await snapshotPractice(),
    practiceBefore,
    "tutorial practice must not modify any database table",
  );
  await record({
    stage: "real tutorial API + practice browser",
    tables: tables.length,
    rows: Object.values(practiceBefore).reduce(
      (sum, rows) => sum + rows.length,
      0,
    ),
    allRowsUnchanged: true,
  });
  console.log(
    "Real API integration draft, cancellation, receipt and deadline checks PASS",
  );
} finally {
  if (api.exitCode === null && api.signalCode === null) {
    const done = once(api, "exit");
    api.kill();
    await done;
  }
  await pool.end();
}
