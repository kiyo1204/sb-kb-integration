// TEST ONLY. The DB is verified against the repository's disposable mock guard.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Pool } from "pg";
import { verifyMockTestUrl } from "./mock-db.js";

const output = process.env.PRACTICE_SKIP_OUTPUT;
assert.ok(output && isAbsolute(output));
assert.equal(process.env.NODE_ENV, "development");
assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
assert.ok(process.env.RESEARCHER_API_TOKEN?.startsWith("mock-only-"));
await verifyMockTestUrl(process.env.DATABASE_URL!);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const researcher = process.env.RESEARCHER_API_TOKEN!;
const summary: object[] = [];
let server: ChildProcess | undefined;
let base = "";
const runPath = "/research/experiment-runs";
type Person = { sessionId: string; issuedCode: string; runId: string };
type Client = { person: Person; secret: string; generation: number };
async function stop() {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
}
async function boot(mode: "preview" | "enabled") {
  await stop();
  const l = createServer();
  await new Promise<void>((resolve) => l.listen(0, "127.0.0.1", resolve));
  const port = (l.address() as { port: number }).port;
  await new Promise<void>((resolve) => l.close(() => resolve()));
  base = "http://127.0.0.1:" + port;
  server = spawn(process.execPath, ["dist/index.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      API_BIND_ADDRESS: "127.0.0.1",
      STAGE1_EXPERIMENT_LEARNER_PREVIEW: mode === "preview" ? "1" : "0",
      STAGE1_EXPERIMENT_LEARNER_ENABLED: mode === "enabled" ? "1" : "0",
    },
    stdio: "ignore",
    windowsHide: true,
  });
  for (let i = 0; i < 150; i++) {
    if (server.exitCode !== null) throw Error("API exited");
    try {
      if ((await fetch(base + "/api/health")).ok) return;
    } catch {
      /* startup */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error("API unavailable");
}
async function request(
  path: string,
  method = "GET",
  body?: unknown,
  auth: string | Client = researcher,
  expected: number | number[] = 200,
) {
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    "Idempotency-Key": randomUUID(),
    Authorization:
      "Bearer " + (typeof auth === "string" ? auth : auth.person.issuedCode),
  };
  if (typeof auth !== "string") {
    h["X-Experiment-Client"] = auth.secret;
    h["X-Experiment-Generation"] = String(auth.generation);
  }
  const r = await fetch(base + "/api" + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => null);
  assert.ok(
    (Array.isArray(expected) ? expected : [expected]).includes(r.status),
    method +
      " " +
      path +
      " status " +
      r.status +
      " code " +
      String(data?.error ?? ""),
  );
  return { status: r.status, data };
}
async function createMaterial() {
  const goal = (
    await request(
      "/research/goal-maps/import",
      "POST",
      {
        format: "sb-kb-goal-map",
        schemaVersion: 1,
        goalMap: {
          title: "TEST ONLY practice skip " + randomUUID(),
          concepts: [
            { id: "a", label: "TEST ONLY seed", position: { x: 0, y: 0 } },
            { id: "b", label: "TEST ONLY second", position: { x: 250, y: 0 } },
          ],
          links: [
            {
              id: "ab",
              label: "TEST ONLY relation",
              sourceId: "a",
              targetId: "b",
              labelPosition: null,
            },
          ],
        },
      },
      researcher,
      201,
    )
  ).data;
  const part = (
    await pool.query(
      "SELECT id FROM kit_concept_items WHERE kit_definition_id=$1",
      [goal.kitDefinitionId],
    )
  ).rows[0].id;
  const body = {
    title: "TEST ONLY practice material",
    researcherDescription: "",
    videoRef: "/test-only.mp4",
    sbInstructions: "人工SB",
    kbInstructions: "人工KB",
    integrationInstructions: "人工統合",
    kitId: goal.kitDefinitionId,
    seedConceptItemIds: [part],
    integrationSeconds: 8,
  };
  const d = (
    await pool.query(
      "WITH series AS (INSERT INTO material_catalog_series DEFAULT VALUES RETURNING id) INSERT INTO material_catalog_versions(series_id,version_number,body) SELECT id,1,$1 FROM series RETURNING id,edit_revision",
      [body],
    )
  ).rows[0];
  return (
    await request("/research/materials/" + d.id + "/publish", "POST", {
      expectedRevision: d.edit_revision,
    })
  ).data.id as string;
}
async function fixture(
  material: string,
  kind: "normal" | "rehearsal",
  count: number,
  start = true,
) {
  const run = (
    await request(
      runPath,
      "POST",
      {
        name: "TEST ONLY practice " + kind + " " + randomUUID(),
        catalogVersionId: material,
        plannedParticipants: 0,
        runKind: kind,
      },
      researcher,
      201,
    )
  ).data.id;
  const people: Person[] = [];
  for (let i = 0; i < count; i++) {
    const p = (
      await request(
        runPath + "/" + run + "/participants",
        "POST",
        { participantLabel: "TEST ONLY practice " + i },
        researcher,
        201,
      )
    ).data;
    people.push({
      sessionId: p.sessionId,
      issuedCode: p.issuedCode,
      runId: run,
    });
  }
  if (start) await request(runPath + "/" + run + "/start", "POST", {});
  return { run, people };
}
async function claim(person: Person): Promise<Client> {
  const secret = randomBytes(32).toString("base64url");
  const client = { person, secret, generation: 0 };
  const c = await request("/experiment-client/claim", "POST", {}, client);
  assert.equal(c.data.ownership, "OWNED");
  return { ...client, generation: c.data.deviceGeneration };
}
const flowPath = (p: Person) => "/sessions/" + p.sessionId + "/flow";
const startPath = (p: Person) => "/sessions/" + p.sessionId + "/start";
async function count(p: Person) {
  return (
    await pool.query(
      `SELECT s.status,
    (SELECT count(*)::int FROM research_events WHERE session_id=s.id AND event_type='SESSION_START' AND outcome='SUCCESS') starts,
    (SELECT count(*)::int FROM research_events WHERE session_id=s.id AND event_type='MAP_SUBMIT') submissions,
    (SELECT count(*)::int FROM maps m JOIN session_stages st ON st.id=m.session_stage_id WHERE st.session_id=s.id) maps,
    (SELECT count(*)::int FROM experiment_rehearsal_kb_skips k JOIN session_stages st ON st.id=k.stage_id WHERE st.session_id=s.id) kb_skips
    FROM sessions s WHERE id=$1`,
      [p.sessionId],
    )
  ).rows[0];
}
async function eventCounts(person: Person): Promise<Record<string, number>> {
  const rows = (
    await pool.query(
      "SELECT event_type, count(*)::int AS n FROM research_events WHERE session_id=$1 GROUP BY event_type ORDER BY event_type",
      [person.sessionId],
    )
  ).rows;
  return Object.fromEntries(rows.map((row) => [row.event_type, row.n]));
}
function assertNoStart(state: Record<string, unknown>) {
  assert.deepEqual(state, {
    status: "NOT_STARTED",
    starts: 0,
    submissions: 0,
    maps: 0,
    kb_skips: 0,
  });
}
try {
  await mkdir(output, { recursive: true });
  await boot("preview");
  const material = await createMaterial();
  for (const mode of ["preview", "enabled"] as const) {
    if (mode === "enabled") await boot(mode);
    const regular = await fixture(material, "normal", 2),
      rehearsal = await fixture(material, "rehearsal", 5),
      waiting = await fixture(material, "rehearsal", 1, false);
    const n = regular.people[0],
      r = rehearsal.people[0];
    const nc = await claim(n),
      rc = await claim(r);
    assert.equal(
      (await request(flowPath(n), "GET", undefined, nc)).data
        .practiceSkipAllowed,
      false,
    );
    assert.equal(
      (await request(startPath(n), "POST", { practiceSkipped: true }, nc, 403))
        .data.error,
      "practice_skip_forbidden",
    );
    assertNoStart(await count(n));
    assert.equal(
      (await request(flowPath(r), "GET", undefined, rc)).data
        .practiceSkipAllowed,
      true,
    );
    assert.equal(
      (await request(flowPath(r), "GET", undefined, researcher, 409)).data
        .error,
      "experiment_storage_only",
    );
    await request(flowPath(r), "GET", undefined, nc, 404);
    await request(flowPath(r), "GET", undefined, r.issuedCode, 409);
    await request(
      flowPath(r),
      "GET",
      undefined,
      { ...rc, generation: rc.generation + 1 },
      409,
    );
    await request(startPath(r), "POST", { practiceSkipped: false }, rc, 400);
    await request(
      startPath(r),
      "POST",
      { practiceSkipped: true, extra: 1 },
      rc,
      400,
    );
    await request(
      startPath(r),
      "POST",
      { practiceSkipped: true },
      { ...rc, generation: rc.generation + 1 },
      409,
    );
    assertNoStart(await count(r));
    const responses = await Promise.all([
      request(startPath(r), "POST", { practiceSkipped: true }, rc, [200, 409]),
      request(startPath(r), "POST", { practiceSkipped: true }, rc, [200, 409]),
    ]);
    assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409]);
    assert.deepEqual(await count(r), {
      status: "IN_PROGRESS",
      starts: 1,
      submissions: 0,
      maps: 0,
      kb_skips: 0,
    });
    assert.equal(
      (await request(flowPath(r), "GET", undefined, rc)).data
        .practiceSkipAllowed,
      false,
    );
    const beforeView = await count(r);
    const snapshot = (await request(runPath + "/" + rehearsal.run + "/participants")).data;
    const row = snapshot.participants.find((p: { id: string }) => p.id === r.sessionId);
    assert.equal(row.waitingStageType, "LESSON");
    assert.equal(row.completedStages, 0);
    assert.equal(row.activeStageCount, 0);
    assert.equal(row.currentStageType, null);
    assert.ok(snapshot.participants.every((p: { id: string, waitingStageType?: string }) =>
      !("waitingSequence" in p) && (p.id === r.sessionId || p.waitingStageType === undefined)));
    assert.deepEqual(await count(r), beforeView);
    console.log("Item 75-I: waiting lesson after practice skip, real API PASS");
    const wc = await claim(waiting.people[0]);
    await request(flowPath(waiting.people[0]), "GET", undefined, wc, 409);
    const end = await fixture(material, "rehearsal", 1);
    const ec = await claim(end.people[0]);
    assert.equal(
      (await request(flowPath(end.people[0]), "GET", undefined, ec)).data
        .practiceSkipAllowed,
      true,
    );
    await request(runPath + "/" + end.run + "/end", "POST", {
      confirmed: true,
    });
    await request(
      startPath(end.people[0]),
      "POST",
      { practiceSkipped: true },
      ec,
      409,
    );
    assertNoStart(await count(end.people[0]));
    const race = await fixture(material, "rehearsal", 1);
    const raceClient = await claim(race.people[0]);
    assert.equal(
      (await request(flowPath(race.people[0]), "GET", undefined, raceClient))
        .data.practiceSkipAllowed,
      true,
    );
    const [raceStart, raceEnd] = await Promise.all([
      request(
        startPath(race.people[0]),
        "POST",
        { practiceSkipped: true },
        raceClient,
        [200, 409],
      ),
      request(runPath + "/" + race.run + "/end", "POST", { confirmed: true }),
    ]);
    assert.equal(raceEnd.status, 200);
    assert.equal(
      (await count(race.people[0])).starts,
      raceStart.status === 200 ? 1 : 0,
    );
    const invalidated = rehearsal.people[4],
      old = await claim(invalidated);
    await request(
      runPath +
        "/" +
        rehearsal.run +
        "/participants/" +
        invalidated.sessionId +
        "/code/reissue",
      "POST",
      { expectedCredentialGeneration: 1 },
    );
    await request(
      startPath(invalidated),
      "POST",
      { practiceSkipped: true },
      old,
      401,
    );
    assertNoStart(await count(invalidated));
    const deviceRun = await fixture(material, "rehearsal", 1);
    const devicePerson = deviceRun.people[0],
      deviceOld = await claim(devicePerson);
    const deviceNew = {
      person: devicePerson,
      secret: randomBytes(32).toString("base64url"),
      generation: 0,
    };
    const candidate = (
      await request("/experiment-client/claim", "POST", {}, deviceNew, 409)
    ).data;
    assert.equal(candidate.ownership, "PENDING");
    const switched = (
      await request(
        runPath +
          "/" +
          deviceRun.run +
          "/participants/" +
          devicePerson.sessionId +
          "/client-switch",
        "POST",
        {
          clientId: candidate.clientId,
          expectedDeviceGeneration: deviceOld.generation,
        },
      )
    ).data;
    await request(flowPath(devicePerson), "GET", undefined, deviceOld, 409);
    await request(
      startPath(devicePerson),
      "POST",
      { practiceSkipped: true },
      deviceOld,
      409,
    );
    assert.equal(
      (
        await request(flowPath(devicePerson), "GET", undefined, {
          ...deviceNew,
          generation: switched.deviceGeneration,
        })
      ).data.practiceSkipAllowed,
      true,
    );
    assertNoStart(await count(devicePerson));
    const otherRun = await fixture(material, "rehearsal", 1);
    // Independent browser participants have never claimed a device.
    const browserPeople = {
      normal: regular.people[1],
      rehearsal: rehearsal.people[1],
      second: rehearsal.people[2],
      third: rehearsal.people[3],
      other: otherRun.people[0],
    };
    for (const p of Object.values(browserPeople)) assertNoStart(await count(p));
    const beforeEvents = await Promise.all(
      Object.values(browserPeople).map(eventCounts),
    );
    const child: ChildProcess = spawn(
      process.execPath,
      ["--import", "tsx", "scripts/verify-practice-skip-browser.ts"],
      {
        cwd: "../frontend",
        env: {
          ...process.env,
          API_BASE_URL: base,
          PRACTICE_SKIP_BROWSER_FIXTURES: JSON.stringify(browserPeople),
          PRACTICE_SKIP_BROWSER_OUTPUT: join(output, mode),
          BROWSER_CHANNEL: process.env.BROWSER_CHANNEL ?? "chrome",
        },
        stdio: "inherit",
        windowsHide: true,
      },
    );
    assert.equal((await once(child, "exit"))[0], 0, mode + " real API browser");
    assertNoStart(await count(browserPeople.normal));
    assert.deepEqual(await count(browserPeople.rehearsal), {
      status: "IN_PROGRESS",
      starts: 1,
      submissions: 0,
      maps: 0,
      kb_skips: 0,
    });
    assertNoStart(await count(browserPeople.second));
    assertNoStart(await count(browserPeople.third));
    assertNoStart(await count(browserPeople.other));
    const afterEvents = await Promise.all(
      Object.values(browserPeople).map(eventCounts),
    );
    const expectedEvents = beforeEvents.map((entry, index) =>
      index === 1
        ? { ...entry, SESSION_START: (entry.SESSION_START ?? 0) + 1 }
        : entry,
    );
    assert.deepEqual(
      afterEvents,
      expectedEvents,
      "Only the explicit session start produces a new research event",
    );
    summary.push({
      mode,
      result: "PASS",
      normalRejected: true,
      previewNormalRejected: true,
      rehearsalAllowed: true,
      wrongParticipantRejected: true,
      staleGenerationRejected: true,
      waitingRejected: true,
      endedRejected: true,
      reissueRejected: true,
      parallelStartEvents: 1,
      endRaceStartEvents: raceStart.status === 200 ? 1 : 0,
      exactResearchEventDelta: true,
      browserStartEvents: 1,
      unstartedBrowserRecords: 4,
      actualDeviceSwitchRejectedOld: true,
      unexpectedMaps: 0,
      kbSkips: 0,
      submissions: 0,
    });
    await writeFile(
      join(output, "api-results.json"),
      JSON.stringify(summary, null, 2),
    );
  }
} finally {
  await stop();
  await pool.end();
}
