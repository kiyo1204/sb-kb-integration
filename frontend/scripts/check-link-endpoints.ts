import assert from "node:assert/strict";
import { expect, type Locator } from "playwright/test";

// Check the actual control (not the connecting path or the relation label).
export async function checkLinkEndpoints(connector: Locator, exposed = false) {
  await expect(connector.locator(".link-connector-handle")).toHaveCount(2);
  for (const side of ["source", "target"] as const) {
    const button = connector.locator("button.link-connector-handle.is-" + side);
    const source = side === "source";
    await expect(button).toHaveAccessibleName(source ? /始点/ : /矢印の先/);
    await expect(button).toHaveAttribute("data-endpoint-label", source ? "始点" : "矢印の先");
    await expect(button).toHaveText("");
    const shape = await button.evaluate((el) => {
      const icon = getComputedStyle(el, "::before");
      const rect = el.getBoundingClientRect();
      return {
        radius: icon.borderRadius,
        clip: icon.clipPath,
        content: icon.content,
        fill: icon.backgroundColor,
        backdrop: getComputedStyle(el).backgroundColor,
        hit: document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === el,
        width: rect.width,
        height: rect.height,
      };
    });
    assert.equal(shape.content, '""');
    assert.equal(shape.backdrop, "rgba(0, 0, 0, 0)", "legacy disk must not cover the icon");
    assert.notEqual(shape.fill, "rgba(0, 0, 0, 0)");
    assert.ok(Math.abs(shape.width - shape.height) < 1);
    if (source) {
      assert.equal(shape.radius, "50%");
      assert.equal(shape.clip, "none");
    } else {
      assert.match(shape.clip, /^polygon\(.*100% 50%/);
      assert.equal(shape.clip.split(",").length, 7);
    }
    if (exposed) assert.ok(shape.hit, side + " is obstructed");
  }
}
