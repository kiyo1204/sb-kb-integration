import assert from "node:assert/strict";
import { join } from "node:path";
import { expect, type Locator } from "playwright/test";

export const duplicateConceptWarning = "同じ名前の概念がすでにあります。";

export async function verifyDuplicateConceptWarning(
  drawer: Locator,
  name: string,
  submitLabel: string,
  screenshotDirectory?: string,
  screenshotPrefix?: string,
) {
  const page = drawer.page();
  const input = drawer.getByLabel("概念名", { exact: true });
  const warning = drawer.getByRole("status").filter({ hasText: duplicateConceptWarning });
  const submit = drawer.getByRole("button", { name: submitLabel, exact: true });
  await expect(warning).toHaveCount(0);
  await input.fill(` ${name}\u3000`);
  await expect(warning).toBeVisible();
  await expect(input).toHaveAccessibleDescription(duplicateConceptWarning);
  await expect(submit).toBeEnabled();

  await input.dispatchEvent("compositionstart");
  await expect(warning).toHaveCount(0);
  await input.dispatchEvent("compositionend", { data: name });
  await expect(warning).toBeVisible();
  await input.fill(`${name} 別名候補`);
  await expect(warning).toHaveCount(0);
  await input.fill("");
  await expect(warning).toHaveCount(0);
  await input.fill(name);
  await expect(warning).toBeVisible();

  const viewport = page.viewportSize();
  assert.ok(viewport);
  const sizes = screenshotDirectory && screenshotPrefix
    ? [viewport, { width: 390, height: 844 }]
    : [viewport];
  try {
    for (const size of sizes) {
      await page.setViewportSize(size);
      await input.focus();
      await page.keyboard.press("Tab");
      await expect(drawer.getByRole("button", { name: /^(キャンセル|削除)$/ })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(submit).toBeFocused();
      const [field, note, button] = await Promise.all([
        input.boundingBox(), warning.boundingBox(), submit.boundingBox(),
      ]);
      assert.ok(field && note && button);
      assert.ok(field.y + field.height <= note.y && note.y + note.height <= button.y);
      assert.ok([field, note, button].every(({ x, width }) => x >= 0 && x + width <= size.width));
      assert.ok(await warning.evaluate((element) =>
        element.scrollWidth <= element.clientWidth && getComputedStyle(element).whiteSpace === "normal"));
      if (screenshotDirectory && screenshotPrefix) {
        await drawer.screenshot({ path: join(screenshotDirectory, `${screenshotPrefix}-${size.width}.png`) });
      }
    }
  } finally {
    await page.setViewportSize(viewport);
  }
  // Leave the whitespace variant in the field for callers that exercise saving.
  await input.fill(` ${name}\u3000`);
}
