// Synthetic history response and persistent-position regression. No real API.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chromium, type Page, type Locator, type Route } from "playwright";
import { expect } from "playwright/test";
import { createServer } from "vite";
import { setup, selectFixture, zoomTo, type Mode } from "./link-label-placement-fixture";

const output = process.env.HISTORY_LAYOUT_OUTPUT;
assert.ok(output && isAbsolute(output), "Supply a new absolute HISTORY_LAYOUT_OUTPUT");
await mkdir(output);
process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({ cacheDir: join(output, "vite-cache"), server: { host: "127.0.0.1", port: 0, strictPort:true } });
const short = "操作履歴の再生結果と現在のMapが一致しません。";
const unavailable = "編集開始前の初期スナップショットがありません。";
const conditions = {
  partial: short,
  unavailable,
  long: short.repeat(8),
  multiline: short + "\n" + unavailable,
  available: null,
  "http500": null,
  disconnect: null,
  invalidJSON: null,
} as const;
type Condition = keyof typeof conditions;
type Timing = "before" | "down" | "during" | "stationary" | "before-up" | "saving" | "after-save" | "refresh";
type TestCase = {
  mode: Mode; runKind: "NORMAL" | "REHEARSAL"; width: number; browserZoom: number; mapZoom: number;
  condition: Condition; timing: Timing; delta: [number, number]; next?: Condition;
};
const modes: Mode[] = ["PRIOR", "KB", "INTEGRATION"];
const kinds = ["NORMAL", "REHEARSAL"] as const;
const widths = [390, 768, 1366, 1440, 1920];
const factors = [1, 1.25, 1.5, 2];
const mapZooms = [0.5, 0.8, 1, 1.2, 1.5];
const cases: TestCase[] = [];
const preset = process.env.HISTORY_LAYOUT_MATRIX ?? "core";
// Six exact baseline/after comparisons, plus held genuine drag cases.
for (const mode of modes) {
  for (const runKind of kinds) {
    cases.push({ mode, runKind, width: 1366, browserZoom: 1, mapZoom: 1, condition: "partial", timing: "stationary", delta: [0, 0], next: "available" });
    cases.push({ mode, runKind, width: 1366, browserZoom: 1, mapZoom: 1, condition: "unavailable", timing: "during", delta: [40, 40], next: "available" });
  }
}
if (preset === "extended") {
  const scenarios: { condition: Condition; timing: Timing; delta: [number, number]; next?: Condition }[] = [
    { condition: "long", timing: "down", delta: [0, 40], next: "available" },
    { condition: "multiline", timing: "before-up", delta: [40, 0], next: "long" },
    { condition: "available", timing: "down", delta: [0, 0] },
    { condition: "http500", timing: "during", delta: [20, 20], next: "available" },
    { condition: "disconnect", timing: "stationary", delta: [0, 0] },
    { condition: "invalidJSON", timing: "before-up", delta: [20, 0], next: "available" },
    { condition: "partial", timing: "before", delta: [20, 20], next: "long" },
    { condition: "available", timing: "saving", delta: [20, 20], next: "partial" },
    { condition: "partial", timing: "after-save", delta: [20, 20], next: "available" },
    { condition: "unavailable", timing: "refresh", delta: [20, 20], next: "available" },
  ];
  for (let i = 0; i < 30; i++) {
    cases.push({ ...scenarios[i % scenarios.length], mode: modes[i % modes.length], runKind: kinds[i % kinds.length],
      width: widths[i % widths.length], browserZoom: factors[i % factors.length], mapZoom: mapZooms[(Math.floor(i / 5) + i) % mapZooms.length] });
  }
}
if (preset === "representative") cases.splice(0, cases.length, ...modes.map(mode => ({
  mode, runKind: "REHEARSAL" as const, width: 1366, browserZoom: 1, mapZoom: 1,
  condition: "partial" as const, timing: "during" as const, delta: [40, 40] as [number, number], next: "available" as const,
})));
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
async function fulfillHistory(route: Route, condition: Condition) {
  const mapId = new URL(route.request().url()).pathname.split("/")[3];
  if (condition === "http500") return route.fulfill({status: 500, json: {error: "synthetic_history_failure"}});
  if (condition === "disconnect") return route.abort("connectionreset");
  if (condition === "invalidJSON") return route.fulfill({status: 200, contentType: "application/json", body: "{"});
  const available = condition === "available";
  await route.fulfill({json: {mapId, status: available ? "AVAILABLE" : condition === "unavailable" ? "UNAVAILABLE" : "PARTIAL",
    sequenceNumber: 1, canUndo: available, canRedo: false,
    undoOperation: available ? {id: "synthetic-move", operationType: "MOVE_CONCEPT"} : null,
    redoOperation: null, reason: conditions[condition]}});
}
async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
async function rects(canvas: Locator) {
  return canvas.evaluate(el => {
    const c=el as HTMLElement, v=c.parentElement!, head=c.closest(".map-editor-page")!.querySelector(".map-editor-header")!;
    const box=(node:Element) => {const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
    const r=box(c);
    return { canvas:r, header:box(head), viewport:box(v), scaleX:r.width/c.offsetWidth, scaleY:r.height/c.offsetHeight,
      inner:[v.scrollLeft,v.scrollTop], page:[scrollX,scrollY], dpr:devicePixelRatio };
  });
}
type Geometry = Awaited<ReturnType<typeof rects>>;
type Write = {path:string; x: number; y:number};
type Result = {
  index:number; test:TestCase; before?:Geometry; during?:Geometry; after?:Geometry; start?:[number,number];
  pointer?:[number,number]; expected?:[number,number]; actual?:[number,number]; saved?:[number,number]; reloaded?:[number,number];
  writes:Write[]; eventTypes:string[]; historyResponses:Condition[]; moved?:boolean; errors:string[];
};
const results:Result[]=[];
let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
try {
  await mkdir(join(output,"extension"));
  await writeFile(join(output,"extension","manifest.json"),JSON.stringify({manifest_version:3,name:"Synthetic history regression zoom",version:"1",permissions:["tabs"],background:{service_worker:"zoom.js"}}));
  await writeFile(join(output,"extension","zoom.js"),"chrome.runtime.onInstalled.addListener(()=>{});");
  await server.listen();
  browser=await chromium.launchPersistentContext(join(output,"profile"),{
    channel:process.env.BROWSER_CHANNEL??"chromium",headless:true,viewport:{width:1366,height:900},
    recordVideo: preset==="representative"?{dir:join(output,"video"),size:{width:1366,height:900}}:undefined,
    args:["--disable-extensions-except="+join(output,"extension"),"--load-extension="+join(output,"extension"),"--disable-background-networking"],
  });
  const worker=browser.serviceWorkers()[0]??await browser.waitForEvent("serviceworker");
  selectFixture("focused");
  for (const [index,test] of cases.entries()) {
    const row:Result={index,test,writes:[],eventTypes:[],historyResponses:[],errors:[]};
    results.push(row);
    const page=await browser.newPage();
    await page.setViewportSize({width:test.width,height:test.width===390?844:900});
    const initial=deferred(), save=deferred(), refresh=deferred();
    let pointerDown=false, afterWriteHistoryCount=0, savedRequestCount=0, reloading=false;
    try {
      const fixture=await setup(page,server.resolvedUrls!.local[0]!,test.mode,5,false,undefined,false,false,test.runKind === "NORMAL" ? "normal" : "rehearsal");
      await page.route("**/undo-redo",async route=>{
        if(route.request().method()!=="GET") return route.fallback();
        const initialRead=savedRequestCount===0&&!reloading;
        if(!initialRead&&!reloading)afterWriteHistoryCount++;
        if(initialRead)await initial.promise;
        else if(!reloading&&["refresh","after-save"].includes(test.timing))await refresh.promise;
        const condition=initialRead?test.condition:reloading?"available":test.next??"available";
        row.historyResponses.push(condition);
        await fulfillHistory(route,condition);
      });
      await page.route("**/api/concepts/*/position",async route=>{
        if(route.request().method()!=="PATCH")return route.fallback();
        savedRequestCount++;
        const body=route.request().postDataJSON();
        row.writes.push({path:new URL(route.request().url()).pathname,x:body.positionX,y:body.positionY});
        if(test.timing==="saving")await save.promise;
        await route.fallback();
      });
      page.on("request",request=>{
        if(request.method()!=="POST" || !new URL(request.url()).pathname.endsWith("/events"))return;
        try { const body=request.postDataJSON(); if(typeof body?.eventType==="string") row.eventTypes.push(body.eventType); } catch { /* No payload is exported. */ }
      });
      const request=page.waitForRequest(r=>r.method()==="GET"&&new URL(r.url()).pathname.endsWith("/undo-redo"));
      const canvas=await fixture.open();
      await request;
      const editor=canvas.locator("xpath=ancestor::*[contains(concat(' ',normalize-space(@class),' '),' map-editor-page ')][1]");
      const history=editor.locator(".map-editor-history-actions");
      const controls=editor.getByRole("group",{name:"マップの表示倍率",exact:true});
      const undo=history.getByRole("button",{name:"元に戻す",exact:true});
      const redo=history.getByRole("button",{name:"やり直す",exact:true});
      await page.bringToFront();
      const browserZoom=await worker.evaluate(async factor=>{
        const tabs=(globalThis as unknown as {chrome:{tabs:{query:(q:{active:boolean})=>Promise<{id:number}[]>;setZoom:(id:number,v:number)=>Promise<void>;getZoom:(id:number)=>Promise<number>}}}).chrome.tabs;
        const [tab]=await tabs.query({active:true});await tabs.setZoom(tab.id,factor);return tabs.getZoom(tab.id);
      },test.browserZoom);
      assert.equal(browserZoom,test.browserZoom);
      await page.waitForFunction(f=>Math.abs(devicePixelRatio-f)<0.03,test.browserZoom);
      await zoomTo(canvas,test.mapZoom);
      for(const button of [undo,redo,...await controls.getByRole("button").all()]){
        const size=await button.boundingBox();assert.ok(size&&size.width>=44&&size.height>=44,"44px minimum");
      }
      await expect(undo).toBeDisabled();
      const reason=conditions[test.condition];
      async function releaseAndObserve(condition:Condition,gate:ReturnType<typeof deferred>) {
        const settled=condition==="disconnect"?page.waitForEvent("requestfailed",r=>new URL(r.url()).pathname.endsWith("/undo-redo")):
          page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/undo-redo"));
        gate.release();
        await settled;
        if(conditions[condition]) await expect(history.getByRole("status").last()).toHaveText(conditions[condition]!.replaceAll("Map","マップ"));
        else if(condition==="available")await expect(undo).toHaveAttribute("title","概念の移動");
        if(condition!=="available")await expect(undo).toBeDisabled();
        await frames(page);
      }
      if(test.timing==="before")await releaseAndObserve(test.condition,initial);
      // For save/re-fetch cases, initial history is made available before the move.
      if(["saving","after-save","refresh"].includes(test.timing))await releaseAndObserve(test.condition,initial);
      const nodeData=fixture.map.concepts[0];
      const target=canvas.locator('[data-concept-id="'+nodeData.id+'"]');
      await target.scrollIntoViewIfNeeded();
      await frames(page);
      const visible=await target.boundingBox();
      assert.ok(visible);
      const geometry=await rects(canvas);
      const vp=geometry.viewport;
      const xlo=Math.max(visible.x,vp.x,0)+5, xhi=Math.min(visible.x+visible.width,vp.x+vp.width,await page.evaluate(()=>innerWidth))-5;
      const ylo=Math.max(visible.y,vp.y,0)+5, yhi=Math.min(visible.y+visible.height,vp.y+vp.height,await page.evaluate(()=>innerHeight))-5;
      assert.ok(xhi>xlo&&yhi>ylo,"A reachable point must exist");
      const x=Math.round((xlo+xhi)/2),y=Math.round((ylo+yhi)/2);
      row.start=[nodeData.positionX,nodeData.positionY];
      const stableMap=JSON.stringify(fixture.map);
      const stableOther=JSON.stringify({links:fixture.map.links,concepts:fixture.map.concepts.filter(c=>c.id!==nodeData.id)});
      const dx=test.delta[0]*geometry.scaleX,dy=test.delta[1]*geometry.scaleY;
      let actualDx=dx,actualDy=dy;
      if(x+dx>vp.x+vp.width-25)actualDx=-dx;
      if(y+dy>Math.min(vp.y+vp.height,await page.evaluate(()=>innerHeight))-25)actualDy=-dy;
      await page.evaluate(()=> {
        const points:number[][]=[];
        (window as unknown as {__historyPointers:number[][]}).__historyPointers=points;
        for(const type of ["pointerdown","pointerup"])document.addEventListener(type,e=>{
          const p=e as PointerEvent;points.push([p.clientX,p.clientY]);
        },{capture:true});
      });
      const hit=await target.evaluate((node,point)=>node.contains(document.elementFromPoint(point.x,point.y)),{x,y});
      assert.ok(hit,"Pointer must hit the intended node");
      await page.mouse.move(x,y);await page.mouse.down();pointerDown=true;
      if(test.timing==="during")await page.mouse.move(x+actualDx/2,y+actualDy/2);
      if(test.timing==="before-up")await page.mouse.move(x+actualDx,y+actualDy);
      row.before=await rects(canvas);
      if(!["before","saving","after-save","refresh"].includes(test.timing))await releaseAndObserve(test.condition,initial);
      row.during=await rects(canvas);
      if(JSON.stringify(row.during)!==JSON.stringify(row.before))row.errors.push("Canvas/header/scroll geometry changed during held pointer");
      if(preset==="representative")await page.screenshot({path:join(output,String(index)+"-held.png")});
      await page.mouse.move(x+actualDx,y+actualDy);
      await page.mouse.up();pointerDown=false;
      await frames(page);
      const points=await page.evaluate(()=>(window as unknown as {__historyPointers:number[][]}).__historyPointers);
      assert.equal(points.length,2);
      row.pointer=[points[1][0]-points[0][0],points[1][1]-points[0][1]];
      // The intended movement is derived from the original geometry and the actual pointer events.
      row.expected=row.pointer.every(v=>v===0)?row.start:[
        Math.max(0,Math.round((points[1][0]-geometry.canvas.x-(points[0][0]-visible.x))/geometry.scaleX)),
        Math.max(0,Math.round((points[1][1]-geometry.canvas.y-(points[0][1]-visible.y))/geometry.scaleY)),
      ];
      row.moved=row.expected[0]!==row.start[0]||row.expected[1]!==row.start[1];
      if(test.timing==="saving") {
        await expect.poll(()=>savedRequestCount).toBe(1);
        await expect(editor.locator(".map-editor-save-status")).toHaveText("保存中…");
        save.release();
      }
      if(["refresh","after-save"].includes(test.timing)){
        await expect.poll(()=>afterWriteHistoryCount).toBeGreaterThan(0);
        refresh.release();
      }
      if(row.moved)await expect.poll(()=>row.writes.length).toBe(1);
      if(row.writes.length)await expect.poll(()=>fixture.map.concepts[0].positionX).toBe(row.writes[0].x);
      const close=editor.getByRole("button",{name:/編集欄を閉じる|編集を閉じる/});
      const requestBoundary = fixture.requests.length;
      const closed = (await close.count()) === 1;
      const cancellationPath = "/api/maps/" + fixture.map.id + "/operation-cancellations/EDIT_CONCEPT/" + nodeData.id;
      if (closed) {
        await close.click();
        // The cancellation records an idempotency key asynchronously. Await
        // the fixture's request observation before checking the exact writes.
        await expect.poll(() => fixture.requests.slice(requestBoundary).some(
          request => request.method === "POST" && request.path === cancellationPath,
        )).toBe(true);
      }
      await expect(editor.locator(".map-editor-save-status")).toHaveText("保存済み");
      await frames(page);
      row.after=await rects(canvas);
      row.actual=await target.evaluate(n=>[parseFloat((n as HTMLElement).style.left),parseFloat((n as HTMLElement).style.top)]);
      row.saved=[nodeData.positionX,nodeData.positionY];
      if(JSON.stringify(row.actual)!==JSON.stringify(row.expected)||JSON.stringify(row.saved)!==JSON.stringify(row.expected))
        row.errors.push("Actual or saved coordinates differ from intended pointer displacement");
      if(row.writes.length!==(row.moved?1:0))row.errors.push("Unexpected number of position PATCH requests");
      if(row.writes.length&&JSON.stringify([row.writes[0].x,row.writes[0].y])!==JSON.stringify(row.expected))row.errors.push("Unexpected position PATCH coordinates");
      if(JSON.stringify({links:fixture.map.links,concepts:fixture.map.concepts.filter(c=>c.id!==nodeData.id)})!==stableOther)row.errors.push("Other graph elements changed");
      if(!row.moved&&JSON.stringify(fixture.map)!==stableMap)row.errors.push("Stationary pointer changed persisted graph");
      const unexpected=fixture.requests.slice(0,requestBoundary).filter(r=>/\/api\/(maps|concepts|links)\//.test(r.path)&&!r.path.endsWith("/events")&&!r.path.endsWith("/position"));
      assert.deepEqual(unexpected,[]);
      const afterClose=fixture.requests.slice(requestBoundary).filter(r=>/\/api\/(maps|concepts|links)\//.test(r.path)&&!r.path.endsWith("/events"));
      assert.deepEqual(afterClose.map(r=>[r.method,r.path]),closed ? [["POST", cancellationPath]] : []);
      const displayedReason = (row.moved && row.historyResponses.length>1 ? conditions[test.next??"available"] : reason)?.replaceAll("Map","マップ");
      if(displayedReason){
        const visibleReason=history.locator("span:not(.map-editor-history-live-status)").filter({hasText:displayedReason});
        await expect(visibleReason).toHaveCount(1);
        await expect(visibleReason).toBeVisible();
        await expect(visibleReason).toHaveText(displayedReason);
      }
      if(preset==="representative"||row.errors.length)await page.screenshot({path:join(output,String(index)+"-released.png")});
      reloading=true;
      const reopened=await fixture.open();
      await expect(reopened.locator('[data-concept-id="'+nodeData.id+'"]')).toHaveCSS("left",row.saved[0]+"px");
      row.reloaded=await reopened.locator('[data-concept-id="'+nodeData.id+'"]').evaluate(n=>[parseFloat((n as HTMLElement).style.left),parseFloat((n as HTMLElement).style.top)]);
      if(JSON.stringify(row.reloaded)!==JSON.stringify(row.expected))row.errors.push("Reloaded coordinates differ");
    } catch(error) {
      row.errors.push(String(error));
      await page.screenshot({path:join(output,String(index)+"-error.png")}).catch(()=>undefined);
    } finally {
      initial.release();save.release();refresh.release();
      if(pointerDown) await page.mouse.up().catch(()=>undefined);
      await page.close();
      await writeFile(join(output,"results.json"),JSON.stringify(results,null,2));
    }
    console.log(index,test.mode,test.runKind,test.condition,test.timing,row.errors.length?row.errors.join(" | "):"PASS");
  }
  assert.equal(results.length,cases.length);
  assert.ok(results.every(r=>r.errors.length===0),"All history coordinate cases must pass");
}finally{
  await browser?.close();await server.close();
  await writeFile(join(output,"results.json"),JSON.stringify(results,null,2));
}
