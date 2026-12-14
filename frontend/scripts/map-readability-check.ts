import assert from "node:assert/strict";
import type { Locator } from "playwright";

export async function checkFeedbackHeading(region: Locator, matched: boolean) {
  const heading = region.locator(".kit-feedback-result-heading");
  const appearance = await heading.evaluate((element) => {
    const style = getComputedStyle(element);
    const icon = element.querySelector(".kit-feedback-symbol");
    return {
      text: element.textContent,
      background: style.backgroundColor,
      color: style.color,
      size: style.fontSize,
      icon: icon && getComputedStyle(icon, "::before").content,
      hidden: icon?.getAttribute("aria-hidden"),
      clipped: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
    };
  });
  assert.deepEqual(appearance, {
    text: matched ? "一致" : "不一致",
    background: matched ? "rgb(0, 107, 53)" : "rgb(187, 22, 46)",
    color: "rgb(255, 255, 255)",
    size: "18px",
    icon: matched ? '"✓"' : '"!"',
    hidden: "true",
    clipped: false,
  });
}

const longLabel = "根から吸収した水分が茎の中を移動して葉の表面から蒸発する";
export function readabilityGraph(mapId: string) {
  const concepts = ["水", "水", "長い概念名の折り返しを確認するための日本語".repeat(2)].map((label, index) => ({
    id: mapId + "-node-" + index, mapId, label,
    positionX: [40, 570, 40][index], positionY: [70, 70, 300][index],
  }));
  const links = [longLabel, "移動", "循環"].map((label, index) => ({
    id: mapId + "-link-" + index, mapId, label,
    sourceConceptId: concepts[0].id,
    targetConceptId: concepts[index === 2 ? 0 : 1].id,
    labelPositionX: index === 0 ? 400 : null,
    labelPositionY: index === 0 ? 215 : null,
  }));
  return { concepts, links };
}

export async function checkReadabilityGraph(canvas: Locator) {
  const label = canvas.getByRole("button", { name: "リンク " + longLabel + "の中央をドラッグして移動。クリックで選択", exact: true });
  await label.waitFor();
  assert.equal(await label.innerText(), longLabel);
  const snapshot = await canvas.evaluate((surface) => {
    const cards = [...surface.querySelectorAll<HTMLElement>(".concept-node")];
    const links = [...surface.querySelectorAll<HTMLElement>(".link-connector")];
    const paths = [...surface.querySelectorAll(".concept-edge-hit-target")];
    const word = links[0].querySelector("button.link-connector-label")!;
    const rect = links[0].getBoundingClientRect();
    const origin = surface.getBoundingClientRect();
    const scale = Number(getComputedStyle(surface).zoom);
    return {
      card: [cards[0].offsetLeft, cards[0].offsetTop, cards[0].offsetWidth, cards[0].offsetHeight],
      center: [rect.left + rect.width / 2 - origin.left, rect.top + rect.height / 2 - origin.top]
        .map(value => Math.round(value / scale)),
      widths: links.map(link => link.offsetWidth),
      wrapped: links[0].offsetHeight > links[1].offsetHeight && cards[2].offsetHeight > cards[0].offsetHeight,
      clipped: [...surface.querySelectorAll(".concept-node h3, .link-connector-label")].some(el =>
        el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1),
      styles: [cards[0].querySelector("h3")!, word].map(el => [getComputedStyle(el).fontSize, getComputedStyle(el).color]),
      paths: paths.map(path => path.getAttribute("d")),
      names: paths.map(path => path.getAttribute("aria-label")),
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  assert.deepEqual(snapshot.card, [40, 70, 190, 88]);
  assert.deepEqual(snapshot.center, [400, 215]);
  assert.equal(snapshot.widths[0], 150);
  assert.ok(snapshot.widths.slice(1).every(width => width > 0 && width < 150));
  assert.ok(snapshot.wrapped && !snapshot.clipped && !snapshot.overflow);
  assert.deepEqual(snapshot.styles, [["18px", "rgb(0, 0, 0)"], ["14px", "rgb(0, 0, 0)"]]);
  assert.equal(new Set(snapshot.paths).size, 3);
  assert.match(snapshot.paths[2]!, / C /);
  assert.ok(snapshot.names[0]?.endsWith("水 → " + longLabel + " → 水"));
  await canvas.locator(".concept-edge-hit-target").first().press("Enter");
  assert.equal(await canvas.locator(".concept-edge-hit-target").first().getAttribute("aria-pressed"), "true");
  return snapshot;
}
