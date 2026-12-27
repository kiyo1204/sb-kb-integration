// Called only by the fixture that verified the live synthetic database marker.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parse } from "../backend/node_modules/csv-parse/lib/sync.js";
import { parseSheet, unzip } from "../backend/src/scripts/research-workbook-api-checks.ts";

const sheetsIn = (entries) => [...entries.get("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/g)].map((match) => match[1]);
const bytes = async (reply) => Buffer.from(await reply.arrayBuffer());
const digest = (body) => createHash("sha256").update(body).digest("hex");

export async function verifyScale({ a, pool, http, json, run, runs, exports, file, release }) {
  for (const [people, eventsPerPerson] of [[10,100], [100,500]]) {
    const fixtureStarted = performance.now();
    const target = await run("scale " + people, false, people);
    const ids = [];
    for (let i = 0; i < people; i++) {
      const participant = await json(a, runs + "/" + target.id + "/participants", 201,
        { participantLabel: "TEST ONLY scale-" + i });
      ids.push(participant.sessionId);
    }
    const result = await pool.query(`
      INSERT INTO research_events(schema_version,session_id,stage_id,participant_code,activity,actor_type,event_type,target_type,outcome,sequence_number,client_time_quality,before_quality,after_quality)
      SELECT 1,s.id,st.id,s.participant_code,'LESSON','LEARNER','VIDEO_PLAY','VIDEO','SUCCESS',
        100+n,'NOT_APPLICABLE','MISSING','MISSING'
      FROM sessions s JOIN session_stages st ON st.session_id=s.id AND st.stage_type='LESSON'
      CROSS JOIN generate_series(1,$2::int) n WHERE s.id=ANY($1::uuid[])`, [ids, eventsPerPerson]);
    assert.equal(result.rowCount, people * eventsPerPerson);
    const source = await pool.query(`SELECT event_id, session_id, sequence_number FROM research_events
      WHERE session_id=ANY($1::uuid[]) AND event_type='VIDEO_PLAY' ORDER BY session_id,sequence_number,event_id`, [ids]);
    const sourceDigest = digest(JSON.stringify(source.rows));
    const group = (rows) => Map.groupBy(rows, (row) => row.session_id);
    const expected = group(source.rows);
    const root = runs + "/" + target.id;
    const plan = await json(a, root + "/research-parts", 200);
    assert.deepEqual([...plan.sessionIds].sort(), [...ids].sort());
    const extracted = await json(a, exports, 201, { filters: { runIds: [target.id], eventTypes: ["VIDEO_PLAY"] } });
    assert.equal(extracted.eventCount, people * eventsPerPerson);
    const eventZip = await unzip(await bytes(await file(a, extracted, 200)));
    const jsonEvents = JSON.parse(eventZip.get("events.json")).events;
    const csvEvents = parse(eventZip.get("events.csv"), { columns: true, bom: true });
    assert.deepEqual(jsonEvents.map((row) => row.event_id), source.rows.map((row) => row.event_id));
    assert.deepEqual(csvEvents.map((row) => row.event_id), jsonEvents.map((row) => row.event_id));
    assert.deepEqual(csvEvents.map((row) => row.session_id), jsonEvents.map((row) => row.session_id));
    await release(a, extracted);

    const stat = [];
    for (const format of ["research.json", "research.csv", "research.xlsx", "operation-log.xlsx"]) {
      const start = performance.now();
      let first = 1, width = 10, parts = 0, safeRejections = 0, emitted = 0;
      const seen = new Set();
      while (first <= people) {
        const last = Math.min(people, first + width - 1);
        const reply = await http(a, root + "/" + format + "/part", undefined, { first, last, revision: plan.revision });
        if (reply.status === 422 || reply.status === 413) {
          assert.ok(width > 1, "simple case must fit a single participant");
          assert.equal(reply.headers.get("Content-Disposition"), null);
          assert.ok(["safety_budget_exceeded", "research_workbook_limit"].includes((await reply.json()).error));
          width = Math.floor(width / 2);
          safeRejections++;
          continue;
        }
        assert.equal(reply.status, 200, format);
        const body = await bytes(reply);
        assert.equal(reply.headers.get("X-Research-Range"), first + "-" + last);
        assert.equal(reply.headers.get("X-Research-Sha256"), digest(body));
        assert.equal(reply.headers.get("X-Research-Revision"), plan.revision);
        const selected = plan.sessionIds.slice(first - 1, last);
        if (format === "research.json") {
          assert.deepEqual(JSON.parse(body).sessions.map((row) => row.session.id), selected);
        } else if (format === "research.csv") {
          const records = parse(body, { bom: true });
          assert.equal(records[0].length, 18);
          assert.deepEqual(records[0].slice(0, 3), ["outputContract", "protocolKey", "runId"]);
          assert.ok(records.slice(1).every((row) => row[2] === target.id && selected.includes(row[records[0].indexOf("sessionId")])));
          emitted += records.length - 1;
        } else {
          const entries = await unzip(body);
          const sheets = sheetsIn(entries);
          const workbook = format === "research.xlsx";
          assert.equal(sheets.length, workbook ? 11 : 3);
          const index = sheets.indexOf(workbook ? "Events" : "全イベント");
          assert.ok(index >= 0);
          for (let i = 1; i <= sheets.length; i++) parseSheet(entries.get("xl/worksheets/sheet" + i + ".xml"));
          const { rows } = parseSheet(entries.get("xl/worksheets/sheet" + (index + 1) + ".xml"));
          const selectedEvents = group(rows.filter((row) => row.event_type === "VIDEO_PLAY"));
          for (const session of selected) {
            const matches = selectedEvents.get(session) ?? [];
            assert.deepEqual(matches.map((row) => row.event_id), expected.get(session).map((row) => row.event_id));
            assert.deepEqual(matches.map((row) => String(row.sequence_number)), expected.get(session).map((row) => String(row.sequence_number)));
            for (const row of matches) {
              assert.ok(!seen.has(row.event_id));
              seen.add(row.event_id);
            }
          }
        }
        first = last + 1;
        parts++;
      }
      if (format.endsWith("xlsx")) assert.equal(seen.size, people * eventsPerPerson);
      stat.push({ format, parts, safeRejections, ...(format === "research.csv" ? { emitted } : {}), ms: Math.round(performance.now() - start) });
    }
    assert.equal((await json(a, root + "/research-parts", 200)).revision, plan.revision);
    assert.equal(digest(JSON.stringify((await pool.query(`SELECT event_id,session_id,sequence_number FROM research_events
      WHERE session_id=ANY($1::uuid[]) AND event_type='VIDEO_PLAY' ORDER BY session_id,sequence_number,event_id`, [ids])).rows)), sourceDigest);
    console.log(JSON.stringify({ scale: "PASS", people, eventsPerPerson, covered: source.rows.length,
      statistics: stat, ms: Math.round(performance.now() - fixtureStarted) }));
  }
}
