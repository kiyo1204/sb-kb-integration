// Local UI-only regression. All API requests are blocked. No real credentials or DB.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = process.env.SBKB_PANEL_SCREENSHOTS;
if (out) await mkdir(out, { recursive: true });
const server = await createServer({
  root, configFile: false, appType: "custom",
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  esbuild: { jsx: "automatic" },
  plugins: [{
    name: "synthetic-deletion-panel",
    enforce: "pre",
    resolveId(id) { if (id === "/test-panel.js") return root+"test-panel.js"; },
    load(id) {
      if (id.endsWith("/test-panel.js")) return `
          import {createElement as h} from "react";
          import {createRoot} from "react-dom/client";
          import Panel from "/src/RunDeletionActions.tsx";
          import {ResearcherOwner} from "/src/researcher-role.ts";
          import "/src/style.css";
          import "/src/design-system.css";
          import "/src/rehearsal-ui.css";
          import "/src/researcher-ui.css";
          import "/src/r05-analysis-ui.css";
          import "/src/learner-non-map.css";
          import "/src/typography-readability.css";
          import "/src/map-board.css";
          const p=JSON.parse(new URL(location.href).searchParams.get('case'));
          window.cfg=p.availability;
          window.proof=p.proof;
          window.calls=[];
          createRoot(document.getElementById("root")).render(h(ResearcherOwner.Provider,{value:p.owner},
            h(Panel,{run:p.run,runId:p.run.id,eligible:false,returnHref:'/'})));
          requestAnimationFrame(()=>requestAnimationFrame(()=>document.body.dataset.ready="yes"));
        `;
      if (id.endsWith("/run-deletion-passkey-client.ts")) return `
        export class RunDeletionRequestError extends Error {}
        export function registerRunDeletionPasskey(){ throw Error("not allowed"); }
        export async function runDeletionAvailability(){ return window.cfg; }
        export async function authorizeRunDeletion(){
          return {perform:async op=>{
            window.calls.push(op);
            if(op!=="preview")throw Error("no deletion permitted");
            return {target:window.proof,confirmation:"test-only"};
          }};
        }
      `;
    },
    configureServer(s) {
      s.middlewares.use((req,res,next)=>{
        if (!req.url.startsWith("/panel?")) return next();
        res.setHeader("Content-Type","text/html; charset=utf-8");
        res.end(`<!doctype html><html lang="ja"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
        <body><div id="root"></div><script type="module" src="/test-panel.js"></script></body></html>`);
      });
    }
  }],
  optimizeDeps:{include:["react","react-dom/client","react/jsx-runtime"]},
});
let browser;
try {
  await server.listen();
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({headless:true});
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on("pageerror", err=>{ console.error(err.message); errors.push(err.message); });
  page.on("response",r=>{ if (r.status()>=400) console.error(r.url(),r.status()); });
  await page.route("**/*", route=>{
    const u=new URL(route.request().url());
    if(u.origin!==new URL(url).origin || u.pathname.startsWith("/api/")){
      errors.push("unexpected network request");
      return route.abort();
    }
    return route.continue();
  });
  const entry=page.getByRole("button",{name:"完全削除の確認",exact:true});
  const btn=name=>page.getByRole("button",{name,exact:true});
  for (const width of [390,1366]) {
    await page.setViewportSize({width,height:800});
    for (const [key,revision,state,owner,deletion,usedRuns,canOpen] of [
      ["hidden",1,"PREPARING",true,true,true,true],
      ["restored",2,"PREPARING",true,true,true,true],
      ["ended",2,"ENDED",true,true,true,true],
      ["running",2,"RUNNING",true,true,true,false],
      ["collaborator",1,"PREPARING",false,true,true,false],
      ["disabled",1,"PREPARING",true,false,false,false],
      ["unused-only",2,"PREPARING",true,true,false,false],
      ["missing-revision",null,"PREPARING",true,true,true,false],
      ["normal",0,"PREPARING",true,true,true,true],
      ["stale-revision",3,"PREPARING",true,true,true,true],
      ["wrong-status",2,"PREPARING",true,true,true,true],
      ["missing-count",2,"PREPARING",true,true,true,true],
    ]){
      const run={id:"10000000-0000-4000-8000-000000000001",name:"人工データの確認用",runKind:"normal",
        materialTitle:"模擬教材",catalogVersionId:"demo",materialVersion:1,createdAt:"2026-01-01T00:00:00Z",
        state,registeredSessions:0,visibilityRevision:revision,hidden:revision%2===1};
      const proof={...run,counts:{sessions:0,experiment_run_visibility:revision?1:0}};
      if(!revision){delete proof.hidden;delete proof.visibilityRevision;}
      if(key==="stale-revision")proof.visibilityRevision=1;
      if(key==="wrong-status")proof.hidden=true;
      if(key==="missing-count")delete proof.counts.experiment_run_visibility;
      await page.goto(url+"panel?case="+encodeURIComponent(JSON.stringify({owner,run,proof,availability:{deletion,usedRuns}})));
      await page.waitForSelector('body[data-ready="yes"]',{state:'attached'});
      if (owner) await page.locator("#run-deletion-heading").waitFor();
      else assert.equal(await page.locator("#run-deletion-heading").count(),0);
      if(key==="disabled")await page.getByText("完全削除は現在停止しています。").waitFor();
      assert.equal(await entry.isVisible(),canOpen,key);
      if (canOpen) {
        await entry.click();
        const dialog=page.locator("dialog[open]");
        if(revision)await dialog.getByText(run.hidden?"非表示中":"復元済み",{exact:true}).waitFor();
        const final=btn("完全に削除する");
        assert.ok(await final.isDisabled());
        await dialog.locator("input[maxlength='36']").fill("20000000-0000-4000-8000-000000000002");
        await dialog.locator("select").selectOption("no_longer_needed");
        await dialog.locator("input[maxlength='120']").fill(run.name);
        await btn("パスキーで本人確認").click();
        if(["stale-revision","wrong-status","missing-count"].includes(key)){
          await dialog.getByText(/実施の情報が更新/).waitFor();
          assert.ok(await final.isDisabled());
        }else{
          await dialog.locator('[aria-label="削除対象件数"]').waitFor();
          assert.ok(await final.isEnabled());
          if (out && key==="hidden") await page.screenshot({path:join(out,"panel-"+width+".png")});
          await dialog.locator("input[maxlength='120']").fill("違う名前");
          assert.ok(await final.isDisabled());
        }
        await btn("閉じる").click();
        await dialog.waitFor({state:"detached"});
        assert.ok(await entry.evaluate(el=>el===document.activeElement));
      }
      assert.deepEqual(await page.evaluate(()=>window.calls),canOpen?["preview"]:[]);
      assert.deepEqual(errors,[]);
      console.log("PASS",width,key);
    }
  }
} finally { await browser?.close();await server.close(); }
