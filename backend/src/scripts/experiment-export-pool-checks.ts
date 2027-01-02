import { AsyncLocalStorage } from "node:async_hooks";
// TEST ONLY: real disposable PostgreSQL connections, bounded pool and HTTP.
import assert from "node:assert/strict";
import express from "express";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { accessControl } from "../access-control.js";
import { registerExperimentResearchRoutes } from "../experiment-research.js";
import { verifyMockTestUrl } from "./mock-db.js";
export async function checkExportPool(runId: string, foreignSession: string) {
  await verifyMockTestUrl(process.env.DATABASE_URL!);
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:300});
  const connect=pool.connect.bind(pool);
  let mode="normal";
  let foreignReads=0;
  let foreignStageReads=0;
  let connectionFailures=0;
  pool.connect=((callback?: Parameters<Pool["connect"]>[0])=>{
    if(typeof callback==="function")return connect(callback);
    return (async()=>{
    const client=await connect().catch((error: unknown)=>{
      connectionFailures++;
      throw error;
    });
    const query=client.query.bind(client);
    client.query=((...args:unknown[])=>{
      const sql=args[0];
      if (typeof sql === "string" && /INSERT INTO experiment_run_audit\b/.test(sql))
        return measure(query, args);
      if(typeof sql==="string"&&/^SELECT\s+(?:p\.)?session_id\s+FROM\s+experiment_run_sessions(?:\s+p)?\s+WHERE\s+(?:p\.)?run_id\s*=\s*\$1\b/.test(sql)&&mode==="foreign"){
        foreignReads++;
        return query('SELECT $1::uuid AS session_id',[foreignSession]);
      }
      if(typeof sql==="string"&&mode==="foreign"&&/\bFROM\s+session_stages\s+WHERE\s+session_id\s*=/.test(sql))
        foreignStageReads++;
      if(typeof sql==="string"&&/\bFROM experiment_runs r\s+LEFT JOIN experiment_run_catalog c\b/.test(sql)&&mode==="sql-fault")
        return query('SELECT test_only_missing_column FROM experiment_runs');
      return Reflect.apply(query,client,args);
    }) as typeof client.query;
    const release=client.release.bind(client);
    client.release=((...args:unknown[])=>{client.query=query;return Reflect.apply(release,client,args);}) as typeof client.release;
    return client;
    })();
  }) as typeof pool.connect;
  // Test-only correlation. Capture the existing DB-generated primary key in
  // this request's async context. The application role does not need SELECT.
  type Trace = { entered: boolean; pooled: boolean; attempts: number; ids: string[]; fault: boolean | "reject-once" | "lost-ack"; delay: boolean };
  type Row = { id: string; http_status: number; outcome: string; reason: string | null; reason_code: string };
  const scope = new AsyncLocalStorage<Trace>();
  const pending = new Map<string, Trace>();
  const db = pool.query.bind(pool);
  const measure = (execute: typeof db, args: unknown[]) => {
    const sql = args[0];
    const trace = scope.getStore();
    if (!trace || typeof sql !== "string" || !/INSERT INTO experiment_run_audit\b/.test(sql))
      return Reflect.apply(execute, pool, args);
    trace.attempts++;
    if (execute === db) trace.pooled = true;
    return (async () => {
      if (trace.delay) await new Promise(resolve => setTimeout(resolve, 40));
      if (trace.fault === true || (trace.fault === "reject-once" && trace.attempts === 1))
        return execute("SELECT test_only_missing_column FROM experiment_run_audit");
      const result = await execute<{id: string}>(sql + " RETURNING id", args[1] as unknown[]);
      trace.ids.push(...result.rows.map(row => row.id));
      if (trace.fault === "lost-ack") throw new Error("simulated acknowledgement loss");
      return result;
    })();
  };
  pool.query = ((...args: unknown[]) => measure(db, args)) as typeof pool.query;
  const app = express();
  app.use((req, _res, next) => {
    const trace = pending.get(req.get("X-Test-Trace") ?? "");
    assert.ok(trace, "test request must have a trace");
    scope.run(trace, next);
  });
  app.use("/api", accessControl(pool));
  app.use((_req,_res,next) => { const trace = scope.getStore(); if (trace) trace.entered = true; next(); });
  registerExperimentResearchRoutes(app,pool);
  const server=app.listen(0,"127.0.0.1");await new Promise<void>(r=>server.once("listening",r));
  const address=server.address();assert.ok(address&&typeof address!=="string");
  async function request(id:string, fault: Trace["fault"]=false, delay=false) {
    const key = randomUUID();
    const trace: Trace = { entered: false, pooled: false, attempts: 0, ids: [], fault, delay };
    pending.set(key, trace);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/research/experiment-runs/${id}/research.json`,
        {headers:{Authorization:"Bearer "+process.env.RESEARCHER_API_TOKEN, "X-Test-Trace":key}, signal:AbortSignal.timeout(10000)});
      return { response, trace };
    } finally { pending.delete(key); }
  }
  const port = address.port;
  const records = async (id:string) => (await db<Row>(
    "SELECT id,http_status,outcome,reason,reason_code FROM experiment_run_audit WHERE target_id=$1 AND action='READ'",[id])).rows;
  function correlate(before: Row[], after: Row[], traces: Trace[], status: number, code: string) {
    const prior = new Set(before.map(r => r.id));
    const fresh = after.filter(r => !prior.has(r.id));
    const expected = traces.filter(t => t.fault !== true).length;
    assert.equal(fresh.length, expected, "new audit count");
    const remaining = new Map(fresh.map(row => [row.id,row]));
    for (const t of traces) {
      assert.ok(t.entered, "request reached export route");
      if (!t.fault) assert.equal(t.pooled, false, "do not queue a second checkout for a healthy connection");
      assert.equal(t.attempts, t.fault === "reject-once" || (t.fault === true && status === 200) ? 2 : 1,
        "only a confirmed SQL rejection permits one distinct failure audit");
      assert.equal(t.ids.length, t.fault === true ? 0 : 1, "one confirmed read per request");
      if (t.fault === true) continue;
      const row = remaining.get(t.ids[0]!);
      assert.ok(row, "missing, reused or historical audit ID");
      remaining.delete(row.id);
      assert.equal(row.http_status, status);
      assert.equal(row.reason_code, code);
      assert.equal(row.outcome, status === 503 ? "FAILURE" : status === 200 ? "SUCCESS" : "REJECTED");
      assert.equal(row.reason, status === 503 ? "SERVER" : status === 200 ? null : status === 409 ? "CONFLICT" : "VALIDATION");
    }
    assert.equal(remaining.size, 0);
  }
  async function normal(id: string) {
    const before = await records(runId);
    const { response, trace } = await request(id);
    assert.equal(response.status,200,"subsequent normal request completes");
    assert.equal((await response.json()).run.id,runId);
    correlate(before, await records(runId), [trace], 200, "ok");
  }
  try {
    for(const [testMode,status,code,id] of [["normal",404,"not_found",randomUUID()],["foreign",409,"research_data_inconsistent",runId],["sql-fault",503,"research_unavailable",runId]] as const){
      mode=testMode;
      connectionFailures=0;
      const before = await records(id);
      const started=performance.now();
      const batch=await Promise.all(Array.from({length:4},()=>request(id)));
      const responses=batch.map(x => x.response);
      if(testMode==="foreign"){
        const outcomes=responses.map(response=>response.status);
        const diagnostic={check:"foreign-export-scope", foreignReads, foreignStageReads,
          connectionFailures, outcomes, elapsedMs:Math.round(performance.now()-started)};
        console.log(JSON.stringify(diagnostic));
        assert.equal(foreignReads,4,"every foreign request substitutes the membership row");
        assert.equal(foreignStageReads,0,"foreign requests must stop before stage or map reads");
      }
      const after = await records(id);
      const traces = batch.map(x => x.trace);
      console.log(JSON.stringify({check:"export-read-audit", status, connectionFailures,
        elapsedMs:Math.round(performance.now()-started), delta:after.length-before.length,
        results:batch.map(({response,trace})=>[response.status,trace.attempts,trace.ids.length,trace.entered,trace.pooled])}));
      for(const response of responses){assert.equal(response.status,status,testMode+" HTTP");const body=await response.text();assert.equal(JSON.parse(body).error,code);assert.ok(!body.includes("test_only_missing_column"));}
      mode="normal";
      correlate(before,after,traces,status,code);
      if (testMode === "sql-fault") {
        // Neither row order nor a previous 200 can hide a missing record.
        correlate(before, [...after].reverse(), traces, status, code);
        const first = traces[0]!;
        const previous = before.find(r=>r.http_status===200);
        assert.ok(previous);
        const missing = after.filter(r => r.id !== first.ids[0]);
        assert.throws(()=>correlate(before,missing,traces,status,code), /new audit count/);
        for (const ids of [[previous.id], traces[1]!.ids])
          assert.throws(()=>correlate(before,after,[{...first,ids},...traces.slice(1)],status,code), /historical audit ID/);
        const wrong = after.map(r=> r.id===first.ids[0] ? {...r,http_status:200} : r);
        assert.throws(()=>correlate(before,wrong,traces,status,code), assert.AssertionError);
      }
      await normal(runId);
    }
    for(const id of [runId,runId.toUpperCase(),runId.split("").map((c,i)=>i%2?c.toUpperCase():c).join("")])
      await normal(id);
    for (const testMode of ["normal", "sql-fault"]) {
      mode = testMode;
      const before = await records(runId);
      const {response,trace} = await request(runId,true);
      assert.equal(response.status,503);
      assert.equal(response.headers.get("x-experiment-read-audit-saved"),"false");
      assert.equal(response.headers.get("content-disposition"),null);
      const body = await response.json();
      assert.equal(body.error,"research_unavailable");
      assert.deepEqual(Object.keys(body).sort(),["error","message"]);
      assert.ok(!JSON.stringify(body).includes("test_only_missing_column"));
      correlate(before,await records(runId),[trace],testMode === "normal" ? 200 : 503,"research_unavailable");
    }
    mode = "normal";
    for (const fault of ["reject-once", "lost-ack"] as const) {
      const before = await records(runId);
      const { response, trace } = await request(runId, fault);
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("content-disposition"), null);
      assert.deepEqual(Object.keys(await response.json()).sort(), ["error", "message"]);
      if (fault === "lost-ack") {
        assert.equal(response.headers.get("x-experiment-read-audit-saved"), "false");
        correlate(before, await records(runId), [trace], 200, "ok");
      } else {
        correlate(before, await records(runId), [trace], 503, "research_unavailable");
      }
    }
    mode = "sql-fault";
    const before = await records(runId);
    const delayed = await request(runId,false,true);
    assert.equal(delayed.response.status,503);
    assert.equal((await delayed.response.json()).error,"research_unavailable");
    correlate(before,await records(runId),[delayed.trace],503,"research_unavailable");
    mode = "normal";
    await normal(runId);
    console.log("Export audit: concurrent requests, controls, fault, delay and recovery PASS");
  } finally {await new Promise<void>((r,j)=>server.close(e=>e?j(e):r()));await pool.end();}
}
