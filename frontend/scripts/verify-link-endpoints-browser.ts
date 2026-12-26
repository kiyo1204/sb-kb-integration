// Synthetic map only. Run under the shared heavy-regression lock.
import assert from "node:assert/strict";
import { chromium, expect } from "playwright/test";
import { createServer } from "vite";
import { checkLinkEndpoints } from "./check-link-endpoints";
import { selectFixture, setup } from "./link-label-placement-fixture";

process.env.API_PROXY_TARGET = "http://127.0.0.1:1";
const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
try {
  await server.listen();
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    selectFixture("focused");
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const fixture = await setup(page, server.resolvedUrls!.local[0]!, "PRIOR", 5);
    const canvas = await fixture.open();
    const connector = canvas.locator(".link-connector").first();
    const board = page.locator(".learner-board:visible");
    const snapshot = JSON.stringify(fixture.map);
    const writes = () => fixture.requests.filter(r => /\/(maps|concepts|links)\//.test(r.path));
    const fit = board.getByRole("button", { name: "全体表示", exact: true }).last();
    await fit.click();
    await expect(board.getByLabel("現在の倍率")).toHaveText("32%");
    await checkLinkEndpoints(connector, true);
    const cdp = await page.context().newCDPSession(page);
    for (const side of ["source", "target"]) {
      const button = connector.locator(".is-" + side);
      const rect = await button.boundingBox();
      assert.ok(rect && rect.width >= 10);
      const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      await cdp.send("Input.dispatchMouseEvent", {
        ...point, type: "mousePressed", button: "left", buttons: 1, pointerType: "pen",
      });
      await cdp.send("Input.dispatchMouseEvent", {
        ...point, y: point.y + 35, type: "mouseMoved", buttons: 1, pointerType: "pen",
      });
      await expect(button).toHaveClass(/is-connecting/);
      await page.keyboard.press("Escape");
      await cdp.send("Input.dispatchMouseEvent", {
        ...point, type: "mouseReleased", button: "left", buttons: 0, pointerType: "pen",
      });
      await expect(canvas.locator(".is-connecting")).toHaveCount(0);
    }
    assert.deepEqual(writes(), []);
    assert.equal(JSON.stringify(fixture.map), snapshot);
    console.log("PASS 390px 32% endpoints, pen, Escape, zero graph writes");
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
