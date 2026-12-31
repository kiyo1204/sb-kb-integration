import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { verifyMockTestUrl } from "../backend/src/scripts/mock-db.ts";
import pg from '../backend/node_modules/pg/lib/index.js';
import { parse } from '../backend/node_modules/csv-parse/lib/sync.js';
import { parseSheet, unzip } from '../backend/src/scripts/research-workbook-api-checks.ts';
import { snapshotRunDeletionData } from '../backend/src/scripts/run-deletion-fixtures.ts';

const base = process.env.API_BASE_URL;
const db = new URL(process.env.MOCK_COHORT_DATABASE_URL);
assert.ok(process.env.ITEM71_COHORT_OUTPUT);
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(db.hostname, '127.0.0.1');
assert.match(db.pathname, /^\/stage1_mock_run_delete_[a-f0-9]+$/);
assert.equal(process.env.STAGE1_MOCK_DATA, 'ONLY_SYNTHETIC');
await verifyMockTestUrl(db.toString());
const pool = new pg.Pool({ connectionString: db.toString() });
const owner = { Authorization: 'Bearer ' + process.env.RESEARCHER_API_TOKEN };
const runRoot = '/research/experiment-runs';
async function request(path, method='GET', body, expected=200, headers=owner) {
  const response=await fetch(base+'/api'+path,{method, headers:{...headers,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:body!==undefined?JSON.stringify(body):undefined});
  if (response.status !== expected) {
    const data=await response.json().catch(() => ({}));
    assert.equal(response.status,expected,method+' '+path.replace(/\b[0-9a-f-]{36}\b/g,'<id>')+' '+(data.error??''));
  }
  return response;
}
const json=async (...args)=>(await request(...args)).json();
const formats = ['research.json', 'research.csv', 'research.xlsx', 'operation-log.xlsx'];
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function normalizeExportTime(row) {
  if (Object.hasOwn(row, 'exportedAt')) {
    if (row.point === 'SAVED_AT_READ') assert.equal(row.recordedAt, row.exportedAt);
    row.exportedAt = '<export time>';
    if (row.point === 'SAVED_AT_READ') row.recordedAt = row.exportedAt;
  }
  if (row.key === 'sampledAt') row.value = '<export time>';
  return row;
}
async function canonicalRunExports(path, plan) {
  const digests = {};
  const parts = new Map();
  for (const format of formats) {
    const slices = [];
    const content = [];
    for (let first = 1; first <= plan.sessionIds.length; first += 5) {
      const last = Math.min(first + 4, plan.sessionIds.length);
      const response = await request(`${path}/${format}/part`, 'POST', { first, last, revision: plan.revision });
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.headers.get('X-Research-Range'), `${first}-${last}`);
      assert.equal(response.headers.get('X-Research-Sha256'), createHash('sha256').update(bytes).digest('hex'));
      const expected = plan.sessionIds.slice(first - 1, last);
      slices.push({ bytes, expected });
      if (format === 'research.json') {
        const data = JSON.parse(bytes);
        assert.equal(data.run.state, 'ENDED');
        data.sessions.forEach(normalizeExportTime);
        content.push(data);
      } else if (format === 'research.csv') {
        const rows = parse(bytes, { bom: true, columns: true });
        content.push(rows.map(normalizeExportTime));
      } else {
        const workbook = await unzip(bytes);
        const sheets = [...workbook.entries()].filter(([name]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
          .map(([name, xml]) => {
            const fields = parseSheet(xml);
            return [name, fields.columns, fields.rows.map(normalizeExportTime)];
          });
        assert.equal(sheets.length, format === 'research.xlsx' ? 11 : 3);
        content.push(sheets);
      }
    }
    parts.set(format, slices);
    digests[format] = digest(content);
  }
  return { digests, parts };
}
async function bulkJsonStatus(path) {
  const response = await fetch(base + '/api' + path + '/research.json', { headers: owner });
  if (response.status === 422) {
    assert.equal((await response.json()).error, 'safety_budget_exceeded');
  } else {
    assert.equal(response.status, 200);
    assert.equal((await response.json()).sessions.length, 20);
  }
  return response.status;
}
async function canonicalEventExport(runId, people) {
  const root = '/research/event-exports';
  const job = await json(root, 'POST', { filters: { runIds: [runId] } }, 201);
  assert.equal(job.auditSaved, true);
  try {
    const response = await request(root + '/' + job.exportId + '/bundle.zip');
    const zip = await unzip(Buffer.from(await response.arrayBuffer()));
    const rows = parse(zip.get('events.csv'), { bom: true, columns: true });
    assert.equal(rows.length, job.eventCount);
    assert.equal(new Set(rows.map(row => row.event_id)).size, rows.length);
    const events = (await pool.query(`SELECT event_id, session_id, sequence_number::text AS sequence, event_type
      FROM research_events WHERE session_id=ANY($1::uuid[]) ORDER BY session_id, sequence_number, event_id`, [people])).rows;
    assert.ok(events.length > 0);
    assert.deepEqual(rows.filter(row => row.source_format === 'EVENT').map(row =>
      [row.event_id, row.session_id, row.sequence_number, row.event_type]),
    events.map(row => [row.event_id, row.session_id, row.sequence, row.event_type]));
    return { count: rows.length, digest: digest(rows) };
  } finally {
    assert.equal((await json(root + '/' + job.exportId, 'DELETE')).temporaryExportDeleted, true);
  }
}
async function visibilityData() {
  const snapshot = await snapshotRunDeletionData(pool);
  // Visibility and management audit are the two intentional DB changes.
  delete snapshot.data['"public"."experiment_run_audit"'];
  delete snapshot.data['"public"."experiment_run_visibility"'];
  return snapshot;
}
try {
  const goal=await json('/research/goal-maps/import','POST',{format:'sb-kb-goal-map',schemaVersion:1,goalMap:{title:'人工20人コホート',concepts:[
    {id:'a',label:'水',position:{x:0,y:0}}, {id:'b',label:'氷',position:{x:250,y:200}},
    {id:'c',label:'水',position:{x:450,y:0}}],
    links:[{id:'ab',label:'冷やすと変わる',sourceId:'a',targetId:'b',labelPosition:null}]}},201);
  const kitId=goal.kitDefinitionId;
  const parts=(await pool.query('SELECT id, source_concept_id AS source FROM kit_concept_items WHERE kit_definition_id=$1 ORDER BY id',[kitId])).rows;
  const link=(await pool.query('SELECT i.id,l.source_concept_id AS source,l.target_concept_id AS target FROM kit_link_items i JOIN links l ON l.id=i.source_link_id WHERE i.kit_definition_id=$1',[kitId])).rows[0];
  assert.equal(parts.length,3);
  let material=await json('/research/materials','POST',{},201);
  material=await json('/research/materials/'+material.id,'PUT',{expectedRevision:material.editRevision,body:{title:'人工教材',researcherDescription:'',videoRef:'/item64-lesson.mp4',sbInstructions:'人工SB',kbInstructions:'人工KB',integrationInstructions:'人工統合',kitId,seedConceptItemIds:[parts[0].id],integrationSeconds:null}});
  material=await json('/research/materials/'+material.id+'/publish','POST',{expectedRevision:material.editRevision});
  const run=await json(runRoot,'POST',{name:'TEST ONLY 20 learners',catalogVersionId:material.id,plannedParticipants:20},201);
  const path=runRoot+'/'+run.id;
  const people=[];
  for(let i=0;i<20;i++) people.push(await json(path+'/participants','POST',{participantLabel:'TEST ONLY '+(i+1)},201));
  await json(path+'/start','POST',{});
  let finalized=0;
  const targets=new Map();
  let rejected=0;
  for(const participant of people) {
    const headers={Authorization:'Bearer '+participant.issuedCode,'X-Experiment-Client':randomBytes(32).toString('base64url')};
    const client=await json('/experiment-client/claim','POST',{},200,headers);
    Object.assign(headers,{'X-Experiment-Generation':String(client.deviceGeneration),'X-Experiment-Origin-Generation':String(client.deviceGeneration),'X-Experiment-Origin-Client':client.clientId});
    const learner=(uri,method='GET',body,code=200)=>json(uri,method,body,code,headers);
    const prefix='/sessions/'+participant.sessionId;
    const flow=await learner(prefix+'/flow');
    const stage=(type)=>'/session-stages/'+flow.stages.find(s=>s.stageType===type).id;
    await learner(prefix+'/start','POST',{});
    await learner(stage('LESSON')+'/start','POST',{});
    await learner(stage('LESSON')+'/complete','POST',{});
    const sbStage=stage('PRIOR_MAP');
    await learner(sbStage+'/start','POST',{});
    const sb=(await learner(sbStage+'/prior-map','POST',{},201)).id;
    const a=(await learner('/maps/'+sb+'/concepts','POST',{label:'水蒸気',positionX:100,positionY:110},201)).id;
    const b=(await learner('/maps/'+sb+'/concepts','POST',{label:'雲',positionX:350,positionY:110},201)).id;
    await learner('/maps/'+sb+'/links','POST',{sourceConceptId:a,targetConceptId:b,label:'集まると'},201);
    await learner('/maps/'+sb+'/submit','POST',{});
    const kbStage=stage('KB_MAP');
    await learner(kbStage+'/start','POST',{});
    const kb=(await learner('/kits/'+kitId+'/kb-map','POST',{sessionStageId:kbStage.split('/').at(-1)},201)).id;
    const nodes=new Map();
    for(const item of parts) nodes.set(item.source,(await learner(`/maps/${kb}/kit-concepts/${item.id}/import`,'POST',{positionX:100+nodes.size*250,positionY:100},201)).id);
    await learner(`/maps/${kb}/kit-links/${link.id}`,'POST',{sourceConceptId:nodes.get(link.source),targetConceptId:nodes.get(link.target)},201);
    assert.equal((await learner(`/maps/${kb}/kit-feedback`)).matched,true);
    await learner(`/maps/${kb}/submit`,'POST',{});
    const intStage=stage('INTEGRATION_MAP');
    await learner(intStage+'/start','POST',{});
    const integration=(await learner(intStage+'/integration-map','POST',{},201)).id;
    const integrationPath = '/maps/' + integration;
    if (!(await learner(integrationPath)).kitDefinitionId)
      await learner(integrationPath+"/kit-definition","PATCH",{kitDefinitionId:kitId});
    const submittedSources = async () => (await pool.query(`SELECT
       (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM concepts c WHERE c.map_id=ANY($1::uuid[])) concepts,
       (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM links l WHERE l.map_id=ANY($1::uuid[])) links,
       (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM maps m WHERE m.id=ANY($1::uuid[])) maps`,
       [[sb,kb]])).rows[0];
    const submittedBefore = await submittedSources();
    const bySource = new Map();
    const importPart = (item, positionX) => learner(integrationPath+'/kit-concepts/'+item.id+'/import',
      'POST', {positionX, positionY:240}, 201);
    for (const item of parts) bySource.set(item.source, await importPart(item, 520 + bySource.size*230));
    const first = bySource.get(link.source);
    const second = bySource.get(link.target);
    const sameLabelKit = [...bySource.values()].find(part => part.label===first.label && part.id!==first.id);
    assert.ok(sameLabelKit && sameLabelKit.kitConceptItemId!==first.kitConceptItemId);
    const addKitLink = (source) => learner(integrationPath+'/kit-links/'+link.id+'/import',
      'POST',{sourceConceptId:source.id,targetConceptId:second.id},201);
    const kitLink = await addKitLink(first);
    const imp = parts.find(item => item.source===link.source);
    const sameName = await learner(integrationPath+'/concepts','POST',{
      label:first.label,positionX:550,positionY:550},201);
    const ordinaryLink = await learner(integrationPath+'/links','POST',{
      sourceConceptId:first.id,targetConceptId:sameName.id,label:kitLink.label},201);
    if (finalized === 0) {
      const preMerge = await learner(integrationPath);
      const sbCopy = preMerge.concepts.find(c => c.label === '水蒸気' && c.id !== first.id);
      assert.ok(sbCopy);
      const merged = (await learner(integrationPath + '/concepts/merge', 'POST', {
        conceptIds: [first.id, sbCopy.id], label: 'TEST ONLY merged kit and SB',
      }, 201)).concept;
      assert.ok(merged.id);
      const returnedMerge = await learner('/concepts/' + merged.id, 'DELETE', { returnToPalette: true }, 409);
      assert.equal(returnedMerge.error, 'integration_kit_return_blocked');
      const uri = '/concepts/' + merged.id;
      const preview = await learner(uri + '/merge-release');
      await learner(uri, 'DELETE', { mergeRelease: { revision: preview.revision, assignments: [] } });
      const released = await learner(integrationPath);
      assert.ok(released.concepts.some(c => c.id === first.id && c.kitConceptItemId === imp.id && !c.mergedIntoConceptId));
      assert.ok(released.concepts.some(c => c.id === sbCopy.id && !c.mergedIntoConceptId));
      assert.deepEqual(released.links.map(x => [x.id, x.sourceConceptId, x.targetConceptId]),
        preMerge.links.map(x => [x.id, x.sourceConceptId, x.targetConceptId]));
    }
    const before = await learner(integrationPath);
    assert.ok(before.concepts.some(c=>c.id===first.id && c.kitConceptItemId===imp.id));
    assert.ok(before.concepts.some(c=>c.id===sameName.id && !c.kitConceptItemId));
    assert.ok(before.links.some(l=>l.id===kitLink.id && l.kitLinkItemId===link.id));
    for (const [uri,body] of [
      ['/concepts/'+first.id,{}], ['/concepts/'+first.id,{returnToPalette:true}],
      ['/links/'+kitLink.id,{}], ['/concepts/'+sameName.id,{returnToPalette:true}],
      ['/links/'+ordinaryLink.id,{returnToPalette:true}],
    ]) {
      const result = await learner(uri,'DELETE',body,409);
      assert.equal(result.error,'integration_kit_return_blocked');
      rejected++;
    }
    assert.deepEqual(await learner(integrationPath),before);
    if (finalized === 0) {
      const reconnect = (targetConceptId) => learner('/links/' + kitLink.id + '/reconnect', 'PATCH', {
        sourceConceptId: first.id, targetConceptId,
      });
      await reconnect(sameName.id);
      const beforeCascade = await learner(integrationPath);
      assert.equal((await learner('/concepts/' + sameName.id, 'DELETE', {}, 409)).error,
        'integration_kit_return_blocked');
      assert.deepEqual(await learner(integrationPath), beforeCascade);
      await reconnect(second.id);
    }
    await learner('/links/'+kitLink.id,'DELETE',{returnToPalette:true});
    assert.equal((await learner(integrationPath)).kitLinks.find(l=>l.kitLinkItemId===link.id).used,false);
    await learner('/concepts/'+first.id,'DELETE',{returnToPalette:true},409);
    rejected++;
    await learner('/links/'+ordinaryLink.id,'DELETE',{});
    await learner('/concepts/'+first.id,'DELETE',{returnToPalette:true});
    if (finalized === 0) {
      async function history(action) {
        const state = await learner(integrationPath+"/undo-redo");
        await learner(integrationPath+"/undo-redo","POST",{
          action,expectedSequenceNumber:state.sequenceNumber,idempotencyKey:randomUUID(),
        });
      }
      await history("UNDO");
      assert.ok((await learner(integrationPath)).concepts.some(c=>c.id===first.id && c.kitConceptItemId===imp.id));
      await history("REDO");
    }
    const returned = await learner(integrationPath);
    assert.equal(returned.kitConcepts.find(c=>c.kitConceptItemId===imp.id).imported,false);
    assert.ok(returned.concepts.some(c=>c.id===sameName.id));
    assert.ok(returned.concepts.some(c=>c.id===sameLabelKit.id && c.kitConceptItemId===sameLabelKit.kitConceptItemId));
    const restored = await importPart(imp, 760);
    const assigned = await addKitLink(restored);
    await learner(integrationPath+'/kit-concepts/'+imp.id+'/import','POST',{positionX:760,positionY:240},409);
    await learner(integrationPath+'/kit-links/'+link.id+'/import','POST',
      {sourceConceptId:restored.id,targetConceptId:second.id},409);
    const current = await learner(integrationPath);
    assert.equal(current.concepts.filter(c=>c.kitConceptItemId===imp.id).length,1);
    assert.equal(current.links.filter(l=>l.kitLinkItemId===link.id).length,1);
    assert.deepEqual([current.concepts.find(c=>c.id===restored.id).positionX,
      current.concepts.find(c=>c.id===restored.id).positionY],[760,240]);
    assert.deepEqual(await submittedSources(),submittedBefore);
    targets.set(participant.sessionId,{ mapId:integration,conceptId:restored.id,linkId:assigned.id,
      returnedConcept:first.id,returnedLink:kitLink.id });
    await learner(`/maps/${integration}/submit`,'POST',{});
    await learner(intStage+'/complete','POST',{});
    assert.equal((await learner(prefix+'/flow')).session.status,'COMPLETED');
    const saved=await learner(prefix+'/completed-maps');
    assert.equal(saved.maps.filter(m=>m.status==='submitted').length,3);
    await learner(`/concepts/${a}/position`,'PATCH',{positionX:999,positionY:999},404);
    const retained=await learner(prefix+'/completed-maps/PRIOR');
    const node=retained.concepts.find(c=>c.id===a);
    assert.deepEqual([node.positionX,node.positionY],[100,110]);
    finalized+=3;
    console.log('synthetic participants completed', finalized/3);
  }
  assert.equal(finalized,60);
  await json(path+'/end','POST',{confirmed:true});
  const selected=people.map(p=>p.sessionId);
  const counts=(await pool.query(`SELECT m.type,count(*)::int AS total FROM maps m JOIN session_stages st ON st.id=m.session_stage_id WHERE m.status='SUBMITTED' AND st.session_id=ANY($1::uuid[]) GROUP BY m.type ORDER BY m.type`,[selected])).rows;
  assert.equal(counts.length,3);
  assert.ok(counts.every(r=>r.total===20));
  for (const {mapId,conceptId,linkId,returnedConcept,returnedLink} of targets.values()) {
    const rows = (await pool.query(`SELECT event_type, target_id AS id FROM research_events
      WHERE map_id=$1 AND outcome='SUCCESS' AND target_id=ANY($2::uuid[])`,
      [mapId,[conceptId,linkId,returnedConcept,returnedLink]])).rows;
    for (const [event_type,id] of [["IMPORT_KIT_CONCEPT",conceptId],["IMPORT_KIT_LINK",linkId],
      ["DELETE_CONCEPT",returnedConcept],["DELETE_LINK",returnedLink]]) {
      assert.equal(rows.filter(row=>row.event_type===event_type && row.id===id).length,1);
    }
    const state = (await pool.query(`SELECT
      (SELECT count(*)::int FROM concept_provenance WHERE target_concept_id=$1 AND relation_type='IMPORTED_FROM') AS concept,
      (SELECT count(*)::int FROM link_provenance WHERE target_link_id=$2 AND relation_type='IMPORTED_FROM') AS link`,
      [conceptId,linkId])).rows[0];
    assert.deepEqual(state,{concept:1,link:1});
  }
  const historyByMap = new Map();
  const allRows = (await pool.query(`SELECT map_id, event_id, session_id, sequence_number::text AS sequence
    FROM research_events WHERE session_id=ANY($1::uuid[]) AND map_id IS NOT NULL
    AND schema_version IN (2,5) ORDER BY map_id, sequence_number, event_id`, [selected])).rows;
  assert.ok(allRows.length > 0);
  assert.equal(new Set(allRows.map(row => row.event_id)).size, allRows.length);
  for (const row of allRows) {
    if (!historyByMap.has(row.map_id)) historyByMap.set(row.map_id, []);
    historyByMap.get(row.map_id).push([row.event_id, row.sequence]);
  }
  let exportedMapEvents = 0;
  const plan=await json(path+'/research-parts');
  assert.deepEqual(plan.sessionIds.toSorted(),selected.toSorted());
  const visibilityStarted = performance.now();
  const bulkVisibleStatus = await bulkJsonStatus(path);
  const visible = (await canonicalRunExports(path, plan)).digests;
  const eventVisible = await canonicalEventExport(run.id, selected);
  const beforeHide = await visibilityData();
  const hidden = await json(path + '/visibility', 'PUT', { hidden: true, expectedRevision: 0 });
  assert.deepEqual([hidden.hidden, hidden.state, hidden.visibilityRevision], [true, 'ENDED', 1]);
  const afterHide = await visibilityData();
  assert.deepEqual(afterHide, beforeHide);
  assert.deepEqual(await json(path + '/research-parts'), plan);
  assert.equal(await bulkJsonStatus(path), bulkVisibleStatus);
  const hiddenExports = await canonicalRunExports(path, plan);
  assert.deepEqual(hiddenExports.digests, visible);
  assert.deepEqual(await canonicalEventExport(run.id, selected), eventVisible);

  const outputs=[];
  for(const format of formats) {
    let files=0;
    for(const { bytes, expected } of hiddenExports.parts.get(format)) {
      if(format==='research.json'){
        const data=JSON.parse(bytes);
        assert.deepEqual(data.sessions.map(s=>s.session.id),expected);
        assert.ok(data.sessions.every(s=>s.maps.length===3));
        for (const entry of data.sessions) {
          for (const map of entry.maps) {
            const history = map.operationLogs.filter(op => op.historySource === "EVENT")
              .map(op => [op.eventId, op.eventSequenceNumber]);
            assert.deepEqual(history, historyByMap.get(map.id) ?? []);
            exportedMapEvents += history.length;
          }
          const saved = targets.get(entry.session.id);
          const map = entry.maps.find(m => m.id === saved.mapId);
          assert.ok(map);
          const concept = map.concepts.find(c => c.id === saved.conceptId);
          const link = map.links.find(l => l.id === saved.linkId);
          assert.deepEqual([concept.positionX, concept.positionY], [760, 240]);
          assert.ok(concept.provenance.some(p => p.relationType === "IMPORTED_FROM"));
          assert.ok(link.provenance.some(p => p.relationType === "IMPORTED_FROM"));
          assert.equal(link.sourceConceptId, concept.id);
        }
      }else if(format==='research.csv'){
        const rows=parse(bytes,{bom:true,columns:true});
        assert.deepEqual([...new Set(rows.map(r=>r.sessionId))].sort(), expected.toSorted());
      }else{
        const workbook=await unzip(bytes);
        const count=[...workbook.keys()].filter(n=>/^xl\/worksheets\/sheet\d+\.xml$/.test(n));
        assert.equal(count.length,format==='research.xlsx'?11:3);
        const sheets = count.map(name => parseSheet(workbook.get(name)));
        const ids = sheets[1].rows.filter(row => row.map_id).map(row => row.event_id);
        assert.equal(new Set(ids).size, ids.length);
        assert.ok(sheets[1].rows.every(row => !row.session_id || expected.includes(row.session_id)));
        for (const row of allRows.filter(row => expected.includes(row.session_id))) {
          assert.ok(ids.includes(row.event_id), "Workbook omitted a saved map event");
        }
      }
      files++;
    }
    outputs.push({format,files});
  }
  assert.equal(exportedMapEvents, allRows.length);
  const beforeRestore = await visibilityData();
  const restored = await json(path + '/visibility', 'PUT', { hidden: false, expectedRevision: 1 });
  assert.deepEqual([restored.hidden, restored.state, restored.visibilityRevision], [false, 'ENDED', 2]);
  assert.equal(restored.endedAt, hidden.endedAt);
  const afterRestore = await visibilityData();
  assert.deepEqual(afterRestore, beforeRestore);
  assert.deepEqual(await json(path + '/research-parts'), plan);
  assert.equal(await bulkJsonStatus(path), bulkVisibleStatus);
  assert.deepEqual((await canonicalRunExports(path, plan)).digests, visible);
  assert.deepEqual(await canonicalEventExport(run.id, selected), eventVisible);
  const researchData = {
    tablesCompared: Object.keys(beforeHide.data).length,
    dbBeforeHide: digest(beforeHide),
    dbAfterHide: digest(afterHide),
    dbBeforeRestore: digest(beforeRestore),
    dbAfterRestore: digest(afterRestore),
    exportsInAllThreeStates: visible,
    eventExportInAllThreeStates: eventVisible,
    splitPlanUnchanged: true,
    bulkJsonStatusInAllThreeStates: bulkVisibleStatus,
    elapsedSeconds: Math.round((performance.now() - visibilityStarted) / 10) / 100,
  };
  console.log("Item 74: 20 synthetic learners, 60 submissions, unchanged DB rows, four exports, event ZIP and split plan PASS", researchData.elapsedSeconds, "s");
  execFileSync(process.execPath, ["--import", "tsx", "src/scripts/verify-tutorial-kit-practice-api.ts"], {
    cwd: new URL("../backend/", import.meta.url),
    env: { ...process.env, DATABASE_URL: db.toString() },
    stdio: "inherit",
  });
  await writeFile(process.env.ITEM71_COHORT_OUTPUT,JSON.stringify({exportedMapEvents,practiceDatabaseChanges:0,syntheticParticipants:20,finalized,counts,outputs,kitReturnParticipants:targets.size,rejected,researchData},null,2)+'\n');
} finally { await pool.end(); }
