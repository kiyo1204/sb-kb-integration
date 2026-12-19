// TEST ONLY. A guarded disposable API and download path are supplied by the parent.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import { dirname, join } from "node:path";

const base = process.env.API_BASE_URL!;
const runId = process.env.REHEARSAL_WORKBOOK_RUN!;
const output = process.env.REHEARSAL_WORKBOOK_DOWNLOAD!;
assert.ok(base && runId && output);
const vite = await createServer({
  cacheDir: join(dirname(output), "vite"),
  server: { host: "127.0.0.1", port: 0, proxy: { "/api": { target: base, changeOrigin: true } } },
});
await vite.listen();
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "msedge", headless: true });
  const page = await browser.newPage();
  await page.addInitScript(
    (token) => sessionStorage.setItem("stage1-access-token", token),
    process.env.RESEARCHER_API_TOKEN!,
  );
  await page.goto(vite.resolvedUrls!.local[0] + "research/experiment-runs/" + runId);
  const actions = page.getByRole("group", { name: "研究用出力" });
  for (const name of ["実施の研究用JSON", "実施のマップ状態CSV", "実施の研究用Excel（11シート）"]) {
    await actions.getByRole("button", { name, exact: true }).waitFor();
  }
  const links = page.getByRole("link", { name: "保存マップ・履歴・研究用出力", exact: true });
  await links.first().waitFor();
  assert.equal(await links.count(), 3, "each rehearsal participant has a research link");
  const button = actions.getByRole("button", { name: "操作ログ（閲覧用）", exact: true });
  await button.waitFor();
  assert.equal(await actions.getByRole("button").count(), 4);
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  assert.equal(download.suggestedFilename(), `run-${runId}-リハーサル-operation-log.xlsx`);
  await download.saveAs(output);
  assert.equal(await download.failure(), null);
  console.log("Rehearsal operation workbook browser download: PASS");
} finally {
  await browser?.close();
  await vite.close();
}
