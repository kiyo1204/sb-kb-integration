// Operates solely on the freshly created mock target named by the runner.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const target = process.cwd();
const backend = join(target, "backend");
const load = (name) => import(pathToFileURL(join(backend, name)).href);
const name = process.env.RUN_DELETION_MOCK_NAME;
assert.match(name, /^stage1_mock_run_delete_[a-f0-9]{8}$/);
assert.equal(process.env.STAGE1_MOCK_DATA, "ONLY_SYNTHETIC");
assert.equal(process.env.DATABASE_URL, undefined);
assert.ok(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT, "Require the local Docker context");
const dockerHost = execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
}).trim();
assert.match(dockerHost, /^unix:\/\/\//);
const manifest = JSON.parse(await readFile(join(target, ".local/mock-reset", name + ".json"), "utf8"));
assert.equal(manifest.name, name);
assert.match(manifest.containerId, /^[a-f0-9]{64}$/);
const [container] = JSON.parse(execFileSync("docker", ["inspect", manifest.containerId], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
}));
assert.equal(container.Id, manifest.containerId);
assert.equal(container.Name, "/" + name);
assert.equal(container.Config.Image, "postgres:17-alpine");
assert.equal(container.Config.Labels["stage1.purpose"], "isolated-mock-reset");
assert.equal(container.Config.Labels["stage1.nonce"], manifest.nonce);
assert.ok(!container.HostConfig.Binds?.length && !container.HostConfig.Mounts?.length);
const [mapping] = container.NetworkSettings.Ports["5432/tcp"];
assert.equal(mapping.HostIp, "127.0.0.1");
assert.match(mapping.HostPort, /^[0-9]+$/);
assert.ok(container.Config.Env.includes("POSTGRES_DB=" + name));
assert.ok(container.Config.Env.includes("POSTGRES_USER=stage1mock"));
const password = container.Config.Env.find((x) => /^POSTGRES_PASSWORD=[a-f0-9]{64}$/.test(x))?.split("=")[1];
assert.ok(password);
const DATABASE_URL = "postgres://stage1mock:" + password + "@127.0.0.1:" + mapping.HostPort + "/" + name;
const { Pool } = (await load("node_modules/pg/lib/index.js")).default;
const pool = new Pool({ connectionString: DATABASE_URL });
let server;
try {
  const { rows: [marker] } = await pool.query("SELECT purpose,nonce,system_identifier=(SELECT system_identifier::text FROM pg_control_system()) valid FROM stage1_mock_guard.marker WHERE singleton");
  assert.equal(marker.purpose, "ONLY_SYNTHETIC");
  assert.equal(marker.nonce, manifest.nonce);
  assert.ok(marker.valid);
  const { runDeletionMockFingerprint } = await load("src/scripts/run-deletion-mock-contract.ts");
  if (process.argv.includes("--fingerprint")) {
    console.log("Extended deletion schema fingerprint", await runDeletionMockFingerprint(pool));
    process.exitCode = 0;
  } else {
    const { verifyMockTestUrl } = await load("src/scripts/mock-db.ts");
    await verifyMockTestUrl(DATABASE_URL);
    const reservation = createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const port = reservation.address().port;
    await new Promise((resolve, reject) => reservation.close(err => err ? reject(err) : resolve()));
    const base = "http://127.0.0.1:" + port;
    const RESEARCHER_API_TOKEN = "mock-only-" + randomBytes(32).toString("hex");
    const env = { ...process.env, DATABASE_URL, RESEARCHER_API_TOKEN, PORT: String(port), API_BIND_ADDRESS: "127.0.0.1",
      API_BASE_URL: base, STAGE1_EXPERIMENT_LEARNER_PREVIEW: "1", STAGE1_EXPERIMENT_LEARNER_ENABLED: "0",
      STAGE1_NULL_INTEGRATION_SECONDS_WRITES: "1" };
    server = spawn(process.execPath, ["dist/index.js"], { cwd: backend, env, stdio: ["ignore","ignore","inherit"], windowsHide: true });
    for (let i=0; i<100; i++) {
      if (server.exitCode !== null) throw new Error("Synthetic server exited before listening");
      if (await fetch(base+"/api/health").then(r=>r.ok,()=>false)) break;
      if (i===99) throw new Error("Synthetic server did not start");
      await delay(200);
    }
    let scenarioError;
    try { await scenarios(pool, base, RESEARCHER_API_TOKEN); }
    catch (error) { scenarioError = error; console.error(error); }
    const goal = spawn(process.execPath, ["--import","tsx","src/scripts/verify-goal-map-transfer.ts"], {
      cwd: backend, env, stdio: "inherit", windowsHide: true,
    });
    assert.equal((await once(goal,"exit"))[0], 0, "Goal-map transfer and deletion");
    if (scenarioError) throw scenarioError;
  }
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = once(server, "exit");
    server.kill();
    await stopped;
  }
  await pool.end();
}

async function scenarios(db, base, token) {
  async function api(path, method="GET", body, expected=200, headers={}, useIdempotencyKey=true) {
    const r = await fetch(base + "/api" + path, {method, headers: {
      Authorization: "Bearer "+token, "Content-Type":"application/json",
      ...(method==="GET" || !useIdempotencyKey ? {} : {"Idempotency-Key":randomUUID()}), ...headers,
    }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(18000)});
    const json = /json/i.test(r.headers.get("content-type")??"");
    const value = json ? await r.json() : await r.arrayBuffer();
    assert.equal(r.status,expected,method+" "+path+" "+(json ? value.error ?? "" : ""));
    return value;
  }
  const { publishRunDeletionMaterials } = await load("src/scripts/run-deletion-fixtures.ts");
  const { material } = await publishRunDeletionMaterials(base,token,db);
  const body = (await db.query("SELECT body FROM material_catalog_versions WHERE id=$1",[material])).rows[0].body;
  const blank = await api("/research/materials","POST",{},201);
  const saved = await api("/research/materials/"+blank.id,"PUT",{expectedRevision:blank.editRevision,
    body:{...body,title:"TEST ONLY no video",videoRef:""}});
  await api("/research/materials/"+blank.id+"/publish","POST",{expectedRevision:saved.editRevision});
  const path="/research/experiment-runs";
  const newRun = (label,catalogVersionId=material,lessonVideoEnabled=true,status=201,runKind="normal") =>
    api(path,"POST",{name:"TEST ONLY "+label,catalogVersionId,lessonVideoEnabled,plannedParticipants:2,runKind},status);
  await newRun("missing URL rejected",blank.id,true,422);
  const on=await newRun("with video");
  const off=await newRun("without video",blank.id,false);
  const registered=await newRun("registered without start",blank.id,false,201,"rehearsal");
  const participants = async (run) => api(path+"/"+run.id+"/participants","POST",{participantLabel:"TEST ONLY synthetic "+randomUUID().slice(0,8)},201);
  const sharedGoal = (await db.query(`
    SELECT k.goal_map_id id FROM experiment_runs r
    JOIN experiment_material_versions v ON v.id=r.material_version_id
    JOIN kit_definitions k ON k.id=v.kit_id WHERE r.id=$1`, [on.id])).rows[0].id;
  const protection = await api("/research/goal-maps/" + sharedGoal + "/deletion-preview", "GET", undefined, 409);
  assert.equal(protection.blocker, "experiment_reference");
  const restored = await newRun("hidden then restored");
  const restoredPath = path+"/"+restored.id+"/visibility";
  await api(restoredPath,"PUT",{hidden:true,expectedRevision:0});
  await api(restoredPath,"PUT",{hidden:false,expectedRevision:1});
  const rehearsal = await newRun("rehearsal practice skip without video", blank.id, false, 201, "rehearsal");
  const rehearsalPerson = await participants(rehearsal);
  await api(path + "/" + rehearsal.id + "/start", "POST", {});
  const a = await participants(on);
  const b = await participants(off);
  const c = await participants(off);
  const d = await participants(registered);
  for (const run of [on, off]) await api(path+"/"+run.id+"/start","POST",{});
  const storage = (id) => db.query("SELECT lesson_video_enabled FROM experiment_run_catalog WHERE run_id=$1",[id]);
  assert.equal((await storage(off.id)).rows[0].lesson_video_enabled,false);
  await assert.rejects(db.query("UPDATE experiment_run_catalog SET lesson_video_enabled=true WHERE run_id=$1",[off.id]),{code:"23514"});

  async function learner(participant, practiceSkipped = false) {
    const proof = randomBytes(32).toString("base64url");
    const root = {Authorization:"Bearer "+participant.issuedCode,"X-Experiment-Client":proof};
    const claim = await api("/experiment-client/claim","POST",{},200,root);
    const headers={...root,"X-Experiment-Generation":String(claim.deviceGeneration),
      "X-Experiment-Origin-Client":claim.clientId,"X-Experiment-Origin-Generation":String(claim.deviceGeneration)};
    const call = (path,method,body,status) => api(path,method,body,status,headers);
    if (practiceSkipped) {
      assert.equal((await call("/sessions/" + participant.sessionId + "/flow", "GET")).practiceSkipAllowed, true);
    }
    await call("/sessions/"+participant.sessionId+"/start","POST",practiceSkipped ? { practiceSkipped: true } : {});
    return call;
  }
  const rehearsalLearner = await learner(rehearsalPerson, true);
  const left=await learner(a);
  const right=await learner(b);
  const right2=await learner(c);
  const flow=(p,call)=>call("/sessions/"+p.sessionId+"/flow","GET");
  let state=await flow(a,left);
  assert.equal(state.currentStage.stageType,"LESSON");
  assert.equal(state.currentStage.status,"PENDING");
  const video=state.currentStage.id;
  await left("/session-stages/"+video+"/start","POST",{});
  await left("/session-stages/"+video+"/complete","POST",{});
  const onSb=(await flow(a,left)).currentStage;
  assert.equal(onSb.stageType,"PRIOR_MAP");
  assert.equal(onSb.status,"PENDING");
  for(const [p,call] of [[b,right],[c,right2],[rehearsalPerson,rehearsalLearner]]) {
    state=await flow(p,call);
    assert.deepEqual(state.stages.map(x=>x.stageType),["PRIOR_MAP","KB_MAP","INTEGRATION_MAP"]);
    assert.equal(state.currentStage.status,"PENDING");
    assert.equal((await flow(p,call)).currentStage.id,state.currentStage.id);
    assert.equal((await api("/me","GET",undefined,200,{Authorization:"Bearer "+p.issuedCode})).role,"learner");
    const events=await db.query("SELECT count(*)::int n FROM research_events WHERE session_id=$1 AND event_type='VIDEO_COMPLETE'",[p.sessionId]);
    assert.equal(events.rows[0].n,0);
  }
  console.log("47: rehearsal practice skip, on and blank URL off, participant parity, reload, reauthentication, storage immutability, no automatic SB or video event PASS");
  await left("/session-stages/" + onSb.id + "/start", "POST", {});
  const protectedMap = await left("/session-stages/" + onSb.id + "/prior-map", "POST", {}, 201);
  await left("/maps/" + protectedMap.id + "/concepts", "POST", {
    label: "TEST ONLY other run", positionX: 100, positionY: 120,
  }, 201);
  await left("/maps/" + protectedMap.id + "/submit", "POST", {});

  const { createRunDeletionStore,createRunDeletionIssuer } = await load("src/experiment-run-deletion.ts");
  const generation=randomUUID();
  const issuerId=randomUUID();
  await db.query("UPDATE run_deletion.control SET generation=$1,enabled=true WHERE singleton",[generation]);
  const scoped=role=>async (sql,values)=>{
    const client=await db.connect();
    try{
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE "+role);
      await client.query("SET LOCAL statement_timeout='15s'");
      const result=await client.query(sql,values);
      await client.query("COMMIT");
      return result;
    }catch(e){ await client.query("ROLLBACK"); throw e; }
    finally{client.release();}
  };
  const deleteStore=createRunDeletionStore(scoped("sbkb_run_deletion_operator"),generation);
  const readStore=createRunDeletionStore(scoped("sbkb_run_deletion_reader"),generation);
  const issuer=createRunDeletionIssuer(scoped("sbkb_run_deletion_issuer"),generation);
  async function credential(run, store, purpose){
    const tabProof=randomBytes(32).toString("hex");
    const request=await store.requestApproval(run.id,purpose,tabProof);
    await issuer.approve(request,issuerId);
    return {...await store.exchange(request,tabProof),tabProof};
  }
  const hidden = await newRun("hidden deletion");
  const changeHidden = (hidden, expectedRevision) =>
    api(hiddenPath, "PUT", { hidden, expectedRevision });
  const hiddenPath = path + "/" + hidden.id + "/visibility";
  await changeHidden(true, 0);
  const hiddenAuth = await credential(hidden, deleteStore, "DELETE");
  // Exercise the same migrated schema in all reception modes. Only the
  // disposable cluster authorized at startup is used for these switches.
  try {
    await db.query("UPDATE run_deletion.control SET enabled=false WHERE singleton");
    await assert.rejects(deleteStore.preview(hidden.id, hiddenAuth), { message: "run_delete_disabled" });
    await db.query("UPDATE run_deletion.control SET enabled=true,used_runs_enabled=false WHERE singleton");
    await assert.rejects(deleteStore.preview(hidden.id, hiddenAuth), { message: "run_delete_has_visibility" });
    const restoredAuth = await credential(restored, deleteStore, "DELETE");
    await assert.rejects(deleteStore.preview(restored.id, restoredAuth), { message: "run_delete_has_visibility" });
  } finally {
    await db.query("UPDATE run_deletion.control SET enabled=true,used_runs_enabled=true WHERE singleton");
  }
  console.log("70: disabled and unused-only modes still reject visibility history PASS");
  const first = await deleteStore.preview(hidden.id, hiddenAuth);
  assert.equal(first.target.hidden, true);
  assert.equal(first.target.visibilityRevision, 1);
  // Returning to the same visible state must not revive a stale confirmation.
  await changeHidden(false, 1);
  await changeHidden(true, 2);
  const decisionFor = (run, preview) => ({
    confirmation: preview.confirmation, name: run.name, reason: "no_longer_needed",
  });
  await assert.rejects(deleteStore.reserve(hidden.id, randomUUID(), hiddenAuth,
    decisionFor(hidden, first)), { message: "run_delete_stale" });
  for (const [run, isHidden, revision] of [[hidden, true, 3], [restored, false, 2]]) {
    const access = isHidden ? hiddenAuth : await credential(run, deleteStore, "DELETE");
    const preview = await deleteStore.preview(run.id, access);
    assert.equal(preview.target.hidden, isHidden);
    assert.equal(preview.target.visibilityRevision, revision);
    assert.equal(preview.target.counts.experiment_run_visibility, 1);
    const choice = decisionFor(run, preview);
    const ticket = await deleteStore.reserve(run.id, randomUUID(), access, choice);
    assert.equal((await deleteStore.confirm(ticket, access, choice)).state, "CONFIRMED");
    for (const [table, column] of [["experiment_runs", "id"], ["experiment_run_catalog", "run_id"],
      ["experiment_run_visibility", "run_id"]]) {
      assert.equal((await db.query("SELECT 1 FROM "+table+" WHERE "+column+"=$1", [run.id])).rowCount, 0);
    }
    assert.equal((await db.query("SELECT 1 FROM run_deletion.receipts WHERE run_id=$1", [run.id])).rowCount, 1);
  }
  const auth=await credential(off,deleteStore,"DELETE");
  await assert.rejects(deleteStore.preview(off.id,auth),{message:"run_delete_started"});
  state=await flow(b,right);
  await right("/session-stages/"+state.currentStage.id+"/start","POST",{});
  const sbStage = state.currentStage.id;
  const sb=await right("/session-stages/"+sbStage+"/prior-map","POST",{},201);
  // Existing legacy rows belong before the first event-based mutation.
  const legacy={id:randomUUID(),mapId:sb.id,label:"TEST ONLY legacy concept",positionX:50,positionY:50};
  await db.query("INSERT INTO concepts(id,map_id,label,position_x,position_y) VALUES($1,$2,$3,$4,$5)",
    [legacy.id,sb.id,legacy.label,legacy.positionX,legacy.positionY]);
  await db.query("INSERT INTO map_operation_logs(map_id,operation_type,target_type,target_id,after,sequence_number) VALUES($1,'ADD_CONCEPT','CONCEPT',$2,$3,1)",
    [sb.id,legacy.id,JSON.stringify(legacy)]);
  const sbNodes=[];
  for (const [i,label] of ["TEST ONLY target concept", "TEST ONLY related concept"].entries()) {
    sbNodes.push((await right("/maps/"+sb.id+"/concepts","POST",{label,positionX:100+100*i,positionY:120},201)).id);
  }
  await right("/maps/"+sb.id+"/links","POST",{label:"TEST ONLY relation",sourceConceptId:sbNodes[0],targetConceptId:sbNodes[1]},201);
  await right("/maps/"+sb.id+"/submit","POST",{});
  const kbStage=(await flow(b,right)).currentStage.id;
  await right("/session-stages/"+kbStage+"/start","POST",{});
  const kit=(await db.query("SELECT research_kit_definition_id id FROM sessions WHERE id=$1",[b.sessionId])).rows[0].id;
  const kb=await right("/kits/"+kit+"/kb-map","POST",{sessionStageId:kbStage},201);
  const parts=(await db.query("SELECT id,source_concept_id source FROM kit_concept_items WHERE kit_definition_id=$1",[kit])).rows;
  const kbNodes=new Map();
  for(const part of parts){
    const node=await right("/maps/"+kb.id+"/kit-concepts/"+part.id+"/import","POST",{positionX:100+kbNodes.size*150,positionY:100},201);
    kbNodes.set(part.source,node.id);
  }
  const kitLinks=(await db.query("SELECT i.id,l.source_concept_id source,l.target_concept_id target FROM kit_link_items i JOIN links l ON l.id=i.source_link_id WHERE i.kit_definition_id=$1",[kit])).rows;
  for (const part of kitLinks) {
    await right("/maps/"+kb.id+"/kit-links/"+part.id,"POST",{sourceConceptId:kbNodes.get(part.source),targetConceptId:kbNodes.get(part.target)},201);
  }
  assert.equal((await right("/maps/"+kb.id+"/kit-feedback","GET")).matched,true);
  await right("/maps/"+kb.id+"/submit","POST",{});
  const integrationStage=(await flow(b,right)).currentStage.id;
  await right("/session-stages/"+integrationStage+"/start","POST",{});
  const integration=await right("/session-stages/"+integrationStage+"/integration-map","POST",{},201);
  const integNodes=[];
  for (const [i,label] of ["TEST ONLY merge A", "TEST ONLY merge B"].entries()) {
    integNodes.push((await right("/maps/"+integration.id+"/concepts","POST",{label,positionX:100+200*i,positionY:140},201)).id);
  }
  const merge = () => right("/maps/" + integration.id + "/concepts/merge", "POST", {
    label: "TEST ONLY merged", conceptIds: integNodes,
  }, 201);
  const merged = await merge();
  const releasePath = "/concepts/" + merged.concept.id;
  const releasePreview = await right(releasePath + "/merge-release", "GET");
  assert.deepEqual(releasePreview.choices, []);
  assert.equal((await right(releasePath, "DELETE", {
    mergeRelease: { revision: releasePreview.revision, assignments: [] },
  })).mergeReleased, true);
  await merge();
  await right("/maps/"+integration.id+"/submit","POST",{});
  // Legacy storage can contain these rows. Seed them in the guarded artificial DB only.
  const survey=(await db.query("INSERT INTO survey_questions(session_id,kind,prompt,required,display_order,config) VALUES($1,'TEXT','TEST ONLY question',false,0,'{}') RETURNING id",[b.sessionId])).rows[0].id;
  await db.query("INSERT INTO survey_answers(session_id,stage_id,question_id,answer) VALUES($1,$2,$3,to_jsonb('TEST ONLY answer'::text))",[b.sessionId,sbStage,survey]);
  const assessment=(await db.query("INSERT INTO assessment_questions(session_id,category,prompt,display_order) VALUES($1,'DESCRIPTION','TEST ONLY assessment',0) RETURNING id",[b.sessionId])).rows[0].id;
  await db.query("INSERT INTO assessment_answers(session_id,stage_id,question_id,answer) VALUES($1,$2,$3,'TEST ONLY answer')",[b.sessionId,sbStage,assessment]);
  await api(path+"/"+off.id+"/end","POST",{confirmed:true});
  const exported=await api(path+"/"+off.id+"/research.json");
  assert.equal(exported.sessions.length,2);
  for (const session of exported.sessions) {
    assert.equal(session.experiment.lessonVideoEnabled,false);
    assert.deepEqual(session.stages.map(stage=>stage.stageType),["PRIOR_MAP","KB_MAP","INTEGRATION_MAP"]);
  }
  const csv=await api(path+"/"+off.id+"/research.csv");
  assert.match(new TextDecoder().decode(csv),/^outputContract,protocolKey,runId,/);
  for (const suffix of ["research.xlsx","operation-log.xlsx"]) {
    const bytes=new Uint8Array(await api(path+"/"+off.id+"/"+suffix));
    assert.deepEqual([...bytes.slice(0,2)],[80,75]);
  }
  console.log("47: off run exports JSON, CSV, research XLSX and readable operation log PASS");
  const historyStarted = performance.now();
  // The original map and saved state stay unchanged. Only this disposable run gets replay rows.
  const { rows: replay } = await db.query(`
    WITH sample AS (
      SELECT * FROM research_events
      WHERE session_id=$1 AND map_id=$2 AND schema_version=5
        AND jsonb_typeof(after_state->'concepts'->0)='object'
      ORDER BY sequence_number LIMIT 1
    ), last_event AS (
      SELECT max(sequence_number) AS sequence_number FROM research_events WHERE session_id=$1
    )
    INSERT INTO research_events(session_id,stage_id,map_id,participant_code,schema_version,activity,
      actor_type,event_type,target_type,target_id,outcome,sequence_number,client_time_quality,
      before_state,after_state,before_quality,after_quality,details)
    SELECT session_id,stage_id,map_id,participant_code,5,activity,actor_type,'MAP_SAVE','MAP',map_id,
      'SUCCESS',last_event.sequence_number+n,client_time_quality,after_state,
      jsonb_set(after_state,'{concepts,0,label}',to_jsonb(repeat('x',48)||lpad(n::text,4,'0'))),
      after_quality,after_quality,'{}'
    FROM sample CROSS JOIN last_event CROSS JOIN generate_series(1,520) n
    RETURNING event_id,sequence_number`, [a.sessionId,protectedMap.id]);
  assert.equal(replay.length, 520);
  const researchRoot = path + "/" + on.id;
  const longPlan = await api(researchRoot + "/research-parts");
  const ordinal = longPlan.sessionIds.indexOf(a.sessionId) + 1;
  assert.ok(ordinal > 0);
  const budget = await api(researchRoot + "/research.json/part", "POST",
    { first: ordinal, last: ordinal, revision: longPlan.revision }, 422);
  assert.equal(budget.error, "safety_budget_exceeded");
  const longOutput = await mkdtemp(join(process.env.RUN_DELETION_OUTPUT, "long-history-"));
  const previousToken = process.env.RESEARCHER_API_TOKEN;
  try {
    execFileSync(process.execPath, [
      join(backend, "dist/scripts/download-research-components.js"), base, on.id, longOutput,
      String(ordinal), String(ordinal),
    ], { env: { ...process.env, RESEARCHER_API_TOKEN: token }, timeout: 30_000 });
    const manifest = JSON.parse(await readFile(join(longOutput, "manifest.json"), "utf8"));
    assert.equal(manifest.revision, longPlan.revision);
    assert.equal(manifest.participants.length, 1);
    const [receipt] = manifest.participants;
    assert.equal(receipt.sessionId, a.sessionId);
    const resultDir = join(longOutput, "participant-" + ordinal);
    assert.deepEqual(receipt.files.map(({ name }) => name),
      ["research.json","research.csv","research.xlsx","operation-log.xlsx"]);
    for (const file of receipt.files) {
      const result = await readFile(join(resultDir, file.name));
      assert.equal(createHash("sha256").update(result).digest("hex"), file.sha256);
    }
    const { sessions: [assembled] } = JSON.parse(await readFile(join(resultDir, "research.json"), "utf8"));
    const replayIds = new Set(replay.map(({ event_id }) => event_id));
    const assembledMap = assembled.maps.find(({ id }) => id === protectedMap.id);
    const emitted = assembledMap.operationLogs.filter(({ eventId }) => replayIds.has(eventId));
    assert.deepEqual(emitted.map(({ eventId, eventSequenceNumber }) => [eventId, eventSequenceNumber]),
      replay.sort((left, right) => left.sequence_number - right.sequence_number)
        .map(({ event_id, sequence_number }) => [event_id, sequence_number]));
    process.env.RESEARCHER_API_TOKEN = token;
    const { unzip, parseSheet } = await load("src/scripts/research-workbook-api-checks.ts");
    for (const [file, index, sheets] of [["research.xlsx", 2, 11], ["operation-log.xlsx", 2, 3]]) {
      const book = await unzip(await readFile(join(resultDir, file)));
      assert.equal([...book.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).length, sheets);
      const { rows } = parseSheet(book.get("xl/worksheets/sheet" + index + ".xml"));
      assert.deepEqual(rows.filter(({ event_id }) => replayIds.has(event_id)).map(({ event_id }) => event_id),
        replay.map(({ event_id }) => event_id));
    }
  } finally {
    if (previousToken === undefined) delete process.env.RESEARCHER_API_TOKEN;
    else process.env.RESEARCHER_API_TOKEN = previousToken;
    await rm(longOutput, { recursive: true, force: true });
  }
  const historyMs = Math.round(performance.now() - historyStarted);
  console.log(JSON.stringify({ test: "item64-long-history", result: "PASS", ms: historyMs, snapshots: replay.length }));
  if (process.env.GITHUB_ACTIONS === "true")
    console.log(`::notice file=.github/workflows/stage1-prototype.yml,line=1,title=Long history and desktop assembly::PASS snapshots=${replay.length} elapsed_ms=${historyMs}`);
  const external=(await db.query("INSERT INTO maps(type,status,title,based_on_map_id) VALUES('GOAL','DRAFT','TEST ONLY external reference',$1) RETURNING id",[sb.id])).rows[0].id;
  await assert.rejects(deleteStore.preview(off.id,auth),{message:"run_delete_records_protected"});
  await db.query("DELETE FROM maps WHERE id=$1",[external]);
  const endedPreview=await deleteStore.preview(off.id,auth);
  assert.equal(endedPreview.target.state,"ENDED");
  assert.equal(endedPreview.target.counts.sessions,2);
  assert.ok(endedPreview.target.counts.research_events>0);
  assert.equal(endedPreview.target.counts.maps,3);
  assert.ok(endedPreview.target.counts.concepts>0);
  assert.ok(endedPreview.target.counts.links>0);
  assert.equal(endedPreview.target.counts.map_operation_logs,1);
  assert.ok(endedPreview.target.counts.map_initial_snapshots>0);
  assert.equal(endedPreview.target.counts.survey_answers,1);
  assert.equal(endedPreview.target.counts.assessment_answers,1);
  const readAuth=await credential(off,readStore,"LOOKUP");
  const decision={confirmation:endedPreview.confirmation,name:off.name,reason:"no_longer_needed"};
  await assert.rejects(deleteStore.reserve(off.id,randomUUID(),auth,{...decision,name:on.name}),{message:"run_delete_stale"});
  await assert.rejects(deleteStore.reserve(off.id,randomUUID(),readAuth,decision),{message:"run_delete_permission_required"});
  const pending=await deleteStore.reserve(off.id,randomUUID(),auth,decision);
  // Simulate a saved receipt appearing after preview without modifying a submitted map.
  const newReceipt = randomUUID();
  await db.query("INSERT INTO operation_receipts VALUES ($1,$2,'synthetic-verification','{}',now())",
    ["LEARNER:" + b.sessionId, newReceipt]);
  try {
    await assert.rejects(deleteStore.confirm(pending, auth, decision), { message: "run_delete_stale" });
    assert.equal((await db.query("SELECT count(*)::int n FROM experiment_run_sessions WHERE run_id=$1", [off.id])).rows[0].n, 2);
  } finally {
    await db.query("DELETE FROM operation_receipts WHERE operation_key=$1", [newReceipt]);
  }
  const unrelated = async () => (await db.query(`
    SELECT to_jsonb(r) run, to_jsonb(v) material, to_jsonb(x) catalog, to_jsonb(s) session,
      (SELECT jsonb_agg(to_jsonb(st) ORDER BY st.id) FROM session_stages st WHERE st.session_id=s.id) stages,
      (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.event_id) FROM research_events e WHERE e.session_id=s.id) events,
      (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM maps m JOIN session_stages st
       ON st.id=m.session_stage_id WHERE st.session_id=s.id) maps
    FROM experiment_runs r JOIN experiment_run_catalog x ON x.run_id=r.id
    JOIN experiment_material_versions v ON v.id=r.material_version_id
    JOIN experiment_run_sessions p ON p.run_id=r.id JOIN sessions s ON s.id=p.session_id WHERE r.id=$1`,
    [on.id])).rows[0];
  const before=await unrelated();
  const snapshot = await protectedRunSnapshot(db, off.id, [b.sessionId, c.sessionId]);
  const beforePurge = await snapshot();
  const sharedMaterial = async () => (await db.query(`
    SELECT to_jsonb(v) material, to_jsonb(k) kit, to_jsonb(g) goal
    FROM experiment_material_versions v JOIN kit_definitions k ON k.id=v.kit_id
    JOIN maps g ON g.id=k.goal_map_id
    JOIN experiment_runs r ON r.material_version_id=v.id WHERE r.id=$1
  `,[registered.id])).rows[0];
  const sharedBefore=await sharedMaterial();
  assert.ok(sharedBefore?.material && sharedBefore.kit && sharedBefore.goal);
  await db.query("CREATE FUNCTION e_test_purge_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic purge failure'; END $$; CREATE TRIGGER e_test_purge_fault BEFORE DELETE ON sessions FOR EACH ROW EXECUTE FUNCTION e_test_purge_fault()");
  try {
    await assert.rejects(deleteStore.confirm(pending,auth,decision),/synthetic purge failure/);
    assert.equal((await db.query("SELECT count(*)::int n FROM experiment_run_sessions WHERE run_id=$1",[off.id])).rows[0].n,2);
    assert.equal((await db.query("SELECT count(*)::int n FROM maps WHERE id=$1",[sb.id])).rows[0].n,1);
  } finally {
    await db.query("DROP TRIGGER e_test_purge_fault ON sessions; DROP FUNCTION e_test_purge_fault()");
  }
  assert.deepEqual(await snapshot(), beforePurge, "failed deletion leaves every compared row intact");
  const locked=await db.connect();
  try {
    await locked.query("BEGIN; LOCK TABLE public.maps IN ROW EXCLUSIVE MODE");
    await assert.rejects(deleteStore.confirm(pending,auth,decision),{code:"55P03"});
  } finally {
    await locked.query("ROLLBACK");
    locked.release();
  }
  const outcomes=await Promise.allSettled([deleteStore.confirm(pending,auth,decision),deleteStore.confirm(pending,auth,decision)]);
  assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1,JSON.stringify(outcomes));
  assert.equal((await readStore.lookup(off.id,readAuth)).state,"CONFIRMED");
  const removed=await db.query("SELECT count(*)::int n FROM sessions WHERE id=ANY($1::uuid[])",[[b.sessionId,c.sessionId]]);
  assert.equal(removed.rows[0].n,0);
  assert.equal((await db.query("SELECT count(*)::int n FROM research_events WHERE session_id=ANY($1::uuid[])",[[b.sessionId,c.sessionId]])).rows[0].n,0);
  const mapIds=[sb.id,kb.id,integration.id];
  const graphLeft=(await db.query(`
    SELECT (SELECT count(*)::int FROM maps WHERE id=ANY($1::uuid[])) maps,
           (SELECT count(*)::int FROM concepts WHERE map_id=ANY($1::uuid[])) concepts,
           (SELECT count(*)::int FROM links WHERE map_id=ANY($1::uuid[])) links,
           (SELECT count(*)::int FROM map_operation_logs WHERE map_id=ANY($1::uuid[])) history,
           (SELECT count(*)::int FROM map_initial_snapshots WHERE map_id=ANY($1::uuid[])) initial,
           (SELECT count(*)::int FROM session_stages WHERE session_id=$2) stages,
           (SELECT count(*)::int FROM survey_answers WHERE session_id=$2) survey,
           (SELECT count(*)::int FROM assessment_answers WHERE session_id=$2) assessment,
           (SELECT count(*)::int FROM experiment_participant_access WHERE session_id=$2) access,
           (SELECT count(*)::int FROM experiment_client_candidates WHERE session_id=$2) clients
  `,[mapIds,b.sessionId])).rows[0];
  assert.ok(Object.values(graphLeft).every(n=>n===0),JSON.stringify(graphLeft));
  assert.deepEqual(await unrelated(),before);
  assert.deepEqual(await sharedMaterial(),sharedBefore);
  const afterPurge = await snapshot();
  const comparison = [];
  for (const [table, beforeRows] of Object.entries(beforePurge)) {
    const afterRows = afterPurge[table];
    assert.deepEqual(afterRows.protected, beforeRows.protected, table + " preserved rows");
    assert.equal(afterRows.target.length, 0, table + " removed rows");
    comparison.push({ table, before: beforeRows.target.length, after: afterRows.target.length,
      preserved: beforeRows.protected.length,
      sha256: createHash("sha256").update(JSON.stringify(beforeRows.protected)).digest("hex") });
  }
  assert.ok((await db.query(
    "SELECT 1 FROM experiment_run_audit WHERE target_id=$1 AND action='DELETE' AND outcome='SUCCESS'", [off.id],
  )).rowCount === 1, "deletion audit retained");
  if (process.env.RUN_DELETION_OUTPUT) {
    await writeFile(join(process.env.RUN_DELETION_OUTPUT, "purge-row-comparison.json"), JSON.stringify(comparison, null, 2));
  }
  const componentsPath = path + "/" + registered.id + "/research-components";
  const oldPlan = await api(path + "/" + registered.id + "/research-parts");
  assert.deepEqual(oldPlan.sessionIds, [d.sessionId]);
  const oldComponent = { revision: oldPlan.revision, ordinal: 1, section: "state", offset: 0, limit: 1 };
  const purgeFence = await db.connect();
  try {
    await purgeFence.query("SELECT pg_advisory_lock(111011)");
    assert.equal((await api(componentsPath, "POST", oldComponent, 503)).error, "research_unavailable");
  } finally {
    await purgeFence.query("SELECT pg_advisory_unlock(111011)");
    purgeFence.release();
  }
  const beforeDeletion = await api(componentsPath, "POST", oldComponent);
  assert.equal(beforeDeletion.sessionId, d.sessionId);
  const assembled = await mkdtemp(join(process.env.RUN_DELETION_OUTPUT, "64-8-components-"));
  try {
    execFileSync(process.execPath, [
      join(backend, "dist/scripts/download-research-components.js"), base, registered.id, assembled,
    ], { env: { ...process.env, RESEARCHER_API_TOKEN: token }, timeout: 30_000 });
    const result = JSON.parse(await readFile(join(assembled, "manifest.json"), "utf8"));
    assert.equal(result.participants.length, 1);
    assert.equal(result.participants[0].sessionId, d.sessionId);
    assert.equal(result.participants[0].files.length, 4);
    for (const file of result.participants[0].files) {
      const verified = await readFile(join(assembled, "participant-1", file.name));
      assert.equal(createHash("sha256").update(verified).digest("hex"), file.sha256);
    }
    const resume = () => spawnSync(process.execPath, [
      join(backend, "dist/scripts/download-research-components.js"), base, registered.id, assembled,
    ], { env: { ...process.env, RESEARCHER_API_TOKEN: token }, timeout: 30_000, encoding: "utf8" });
    const csv = join(assembled, "participant-1", "research.csv");
    const good = await readFile(csv);
    await writeFile(csv, "corrupted synthetic file");
    assert.equal(resume().status, 1);
    await assert.rejects(readFile(join(assembled, "manifest.json")), { code: "ENOENT" });
    await writeFile(csv, good);
    assert.equal(resume().status, 0);
    await rm(csv);
    assert.equal(resume().status, 1);
    await assert.rejects(readFile(join(assembled, "manifest.json")), { code: "ENOENT" });
    console.log("64-10: previously completed receipt with missing or corrupt file cannot leave a completion marker");
  } finally {
    await rm(assembled, { recursive: true, force: true });
  }
  const authRegistered=await credential(registered,deleteStore,"DELETE");
  const pre=await deleteStore.preview(registered.id,authRegistered);
  assert.equal(pre.target.state,"PREPARING");
  assert.equal(pre.target.counts.sessions,1);
  const regDecision={confirmation:pre.confirmation,name:registered.name,reason:"no_longer_needed"};
  const reg=await deleteStore.reserve(registered.id,randomUUID(),authRegistered,regDecision);
  assert.equal((await deleteStore.confirm(reg,authRegistered,regDecision)).state,"CONFIRMED");
  assert.equal((await db.query("SELECT count(*)::int n FROM sessions WHERE id=$1",[d.sessionId])).rows[0].n,0);
  assert.equal((await api(componentsPath, "POST", { ...oldComponent, section: "history" }, 404)).error, "not_found");
  console.log("64-8: component refused during deletion lock and next component refused after committed purge");
  console.log("58: forced end before delete, scope counts, authorization, rollback, locked table, duplicate, lookup, registered preparation, shared material and outside run PASS\n58: submitted SB, KB and integration with merged graph, operation history, initial snapshot and survey/assessment answer removal PASS");
  await goalDeletionTransactions(db, base, token, api);
}


async function protectedRunSnapshot(db, runId, sessions) {
  const ids = async (sql, values) => (await db.query(sql, values)).rows.map(({ id }) => id);
  const stages = await ids("SELECT id FROM session_stages WHERE session_id=ANY($1::uuid[])", [sessions]);
  const maps = await ids("SELECT id FROM maps WHERE session_stage_id=ANY($1::uuid[])", [stages]);
  const concepts = await ids("SELECT id FROM concepts WHERE map_id=ANY($1::uuid[])", [maps]);
  const links = await ids("SELECT id FROM links WHERE map_id=ANY($1::uuid[])", [maps]);
  const participants = await ids(
    `SELECT DISTINCT participant_id id FROM research_identity.membership m WHERE session_id=ANY($1::uuid[])
      AND NOT EXISTS (SELECT 1 FROM research_identity.membership other WHERE other.participant_id=m.participant_id
        AND NOT other.session_id=ANY($1::uuid[]))`, [sessions]);
  const scopes = new Map();
  const scope = (tables, column, values) => {
    for (const table of tables.split(" ")) scopes.set("public." + table, row => values.includes(row[column]));
  };
  scope("experiment_runs", "id", [runId]);
  scope("experiment_run_catalog experiment_start_receipts experiment_end_receipts experiment_run_visibility", "run_id", [runId]);
  scope("sessions", "id", sessions);
  scope("session_stages experiment_run_sessions experiment_participant_access experiment_client_candidates experiment_retired_credentials experiment_session_withdrawals research_events research_event_counters survey_questions survey_answers assessment_questions assessment_answers session_seed_concepts seeded_map_concepts client_event_receipts client_delivery_reports research_proposition_evaluations research_reflection_notes", "session_id", sessions);
  scope("experiment_rehearsal_kb_skips", "stage_id", stages);
  scope("explanation_responses", "session_stage_id", stages);
  scope("maps", "id", maps);
  scope("concepts links map_history_boundaries map_operation_logs map_initial_snapshots experiment_asset_locks", "map_id", maps);
  scope("concept_provenance", "target_concept_id", concepts);
  scope("link_provenance", "target_link_id", links);
  scopes.set("research_identity.participants", row => participants.includes(row.id));
  scopes.set("research_identity.membership", row => sessions.includes(row.session_id));
  scopes.set("public.operation_receipts", row => {
    const [role, id] = row.principal_scope.split(":");
    return role === "LEARNER" && sessions.includes(id);
  });
  scopes.set("public.experiment_access_operations", row => row.run_id === runId && sessions.includes(row.session_id));
  for (const table of ["experiment_access_audit", "experiment_session_withdrawal_audit"]) {
    scopes.set("public." + table, row => row.run_id === runId && (row.session_id === null || sessions.includes(row.session_id)));
  }
  const tables = (await db.query(`
    SELECT schemaname, tablename FROM pg_tables WHERE schemaname IN ('public','research_identity')
    ORDER BY schemaname, tablename`)).rows;
  const quote = name => '"' + name.replaceAll('"', '""') + '"';
  return async () => {
    const result = {};
    for (const { schemaname, tablename } of tables) {
      const name = schemaname + "." + tablename;
      const table = quote(schemaname) + "." + quote(tablename);
      const { rows } = await db.query(`SELECT to_jsonb(t) AS data FROM ${table} t ORDER BY to_jsonb(t)::text COLLATE "C"`);
      const belongsToRun = scopes.get(name) ?? (() => false);
      const selected = { target: [], protected: [] };
      for (const { data } of rows) {
        if (name === "public.experiment_run_audit" && data.target_id === runId &&
            data.action === "DELETE" && data.outcome === "SUCCESS") continue;
        selected[belongsToRun(data) ? "target" : "protected"].push(data);
      }
      result[name] = selected;
    }
    return result;
  };
}

async function goalDeletionTransactions(db, base, token, api) {
  const path = "/research/goal-maps";
  const goal = await api(path, "POST", { title: "TEST ONLY goal deletion rollback" }, 201, {}, false);
  const editPath = "/maps/" + goal.id + "/concepts";
  const edit = { label: "TEST ONLY edited", positionX: 100, positionY: 100 };
  const editHeaders = { "Idempotency-Key": randomUUID() };
  const concept = await api(editPath, "POST", edit, 201, editHeaders);
  const url = path + "/" + goal.id;
  const preview = await api(url + "/deletion-preview");
  assert.equal(preview.historyCount, 1);
  const expected = { confirmed: true, signature: preview.signature };
  const externalReceipt = randomUUID();
  await db.query(
    `INSERT INTO operation_receipts(principal_scope,operation_key,request_hash,result)
     VALUES ('RESEARCHER',$1,$2,jsonb_build_object('id',$3::text,'mapId',$4::text,'targetConceptId',$5::text))`,
    [externalReceipt, randomBytes(32).toString("hex"), concept.id, goal.id, randomUUID()],
  );
  try {
    const blocked = await api(url, "DELETE", expected, 409);
    assert.equal(blocked.blocker, "graph_reference");
    assert.equal((await db.query("SELECT 1 FROM operation_receipts WHERE operation_key=$1", [externalReceipt])).rowCount, 1);
  } finally {
    await db.query("DELETE FROM operation_receipts WHERE operation_key=$1", [externalReceipt]);
  }
  const rows = async () => (await db.query(`
    SELECT (SELECT to_jsonb(m) FROM maps m WHERE id=$1) AS map,
      (SELECT to_jsonb(c) FROM concepts c WHERE id=$2) AS concept,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM map_operation_logs l WHERE map_id=$1) AS history,
      (SELECT to_jsonb(r) FROM operation_receipts r
       WHERE r.principal_scope='RESEARCHER' AND r.operation_key=$3) AS receipt
  `, [goal.id, concept.id, editHeaders["Idempotency-Key"]])).rows[0];
  const before = await rows();
  assert.equal(before.receipt.result.id, concept.id);
  await db.query(`
    CREATE FUNCTION stage1_mock_e_goal_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic goal deletion fault'; END $$;
    CREATE TRIGGER stage1_mock_e_goal_fault BEFORE DELETE ON maps
      FOR EACH ROW EXECUTE FUNCTION stage1_mock_e_goal_fault();
  `);
  try {
    await api(url, "DELETE", expected, 503);
    assert.deepEqual(await rows(), before);
  } finally {
    await db.query("DROP TRIGGER stage1_mock_e_goal_fault ON maps; DROP FUNCTION stage1_mock_e_goal_fault()");
  }
  const send = () => fetch(base + "/api" + url, {
    method: "DELETE",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(expected), signal: AbortSignal.timeout(18000),
  });
  const responses = await Promise.all([send(), send()]);
  const statuses = responses.map(response => response.status);
  assert.equal(statuses.filter(status => status === 204).length, 1, JSON.stringify(statuses));
  assert.ok(statuses.every(status => [204, 404, 409].includes(status)), JSON.stringify(statuses));
  assert.deepEqual(await rows(), { map: null, concept: null, history: null, receipt: null });
  await api(editPath, "POST", edit, 404, editHeaders);
  console.log("59: own receipt removal and rollback, external receipt protection, simultaneous confirmation and replay after purge PASS");
}
