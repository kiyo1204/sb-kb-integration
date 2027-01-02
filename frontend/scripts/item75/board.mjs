import assert from "node:assert/strict";
import { selectFixture, setup } from "../link-label-placement-fixture.ts";

// Browser zoom affects the viewport and DPR. Only the independent, in-map
// CSS zoom multiplies saved coordinates relative to the canvas origin.
function measure(canvas, graph) {
  const origin = canvas.getBoundingClientRect();
  const view = canvas.parentElement.getBoundingClientRect();
  const mapZoom = Number(getComputedStyle(canvas).zoom);
  let maxErrorCssPx = 0;
  let savedPositions = 0;
  let centresInView = 0;
  let centresHit = 0;
  const obscuredBy = new Set();

  function check(element, x, y, connector) {
    const r = element.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const actualX = connector ? cx : r.left;
    const actualY = connector ? cy : r.top;
    if (typeof x === "number" && typeof y === "number") {
      savedPositions++;
      maxErrorCssPx = Math.max(
        maxErrorCssPx,
        Math.abs(actualX - (origin.left + x * mapZoom)),
        Math.abs(actualY - (origin.top + y * mapZoom)),
      );
    }
    // A point outside the map's scrollport is not an occluded control.
    if (
      cx < Math.max(view.left, 0) ||
      cy < Math.max(view.top, 0) ||
      cx >= Math.min(view.right, innerWidth) ||
      cy >= Math.min(view.bottom, innerHeight)
    )
      return;
    centresInView++;
    const top = document.elementFromPoint(cx, cy);
    if (element.contains(top)) centresHit++;
    else obscuredBy.add(top?.getAttribute("class") || top?.tagName || "none");
  }

  for (const { id, positionX, positionY } of graph.concepts) {
    const node = canvas.querySelector('[data-concept-id="' + id + '"]');
    if (!node) throw new Error("Missing concept in active map");
    check(node, positionX, positionY, false);
  }
  for (const { id, labelPositionX, labelPositionY } of graph.links) {
    const link = canvas.querySelector('[data-connector-id="' + id + '"]');
    if (!link) throw new Error("Missing link in active map");
    check(link, labelPositionX, labelPositionY, true);
  }
  return {
    mapZoom,
    savedPositions,
    maxErrorCssPx,
    centresInView,
    centresHit,
    obscuredBy: [...obscuredBy],
    scroll: [canvas.parentElement.scrollLeft, canvas.parentElement.scrollTop],
    port: [view.width, view.height],
  };
}

function board(name, mode, practice) {
  return {
    id: "board-" + (practice ? "practice-" : "") + name.toLowerCase(),
    label:
      (name === "INTEGRATION" ? "統合" : name) + (practice ? "練習" : "編集"),
    async open(page, origin) {
      const url = new URL(origin);
      assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
      selectFixture("focused");
      const f = await setup(
        page,
        url.origin + "/",
        mode,
        5,
        false,
        undefined,
        false,
        false,
        "normal",
        "domcontentloaded",
      );
      const graph = structuredClone(f.fixture);
      const longNode = graph.concepts[3];
      if (!practice) {
        f.map.concepts[3].label =
          "光合成によって植物の葉に蓄えられる養分と水の循環を考える";
      }
      const before = JSON.stringify(f.map);
      const canvas = await f.open();
      const readProgress = () =>
        page.evaluate((key) => sessionStorage.getItem(key), f.practiceKey);
      const initialProgress = practice ? await readProgress() : null;
      if (practice) assert.ok(initialProgress);
      const target = `.map-editor-page.is-${f.kind.toLowerCase()} .concept-canvas-view-controls button[aria-label="マップを拡大"]`;
      await page.locator(target).waitFor();
      return {
        target,
        ...(!practice && {
          longText: '.learner-board [data-concept-id="' + longNode.id + '"] h3',
        }),
        async coordinates() {
          const sample = await canvas.evaluate(measure, graph);
          const graphWrites = f.requests.filter(({ path }) =>
            /\/(concepts|links|graph|undo-redo|submit|merge|unmerge)(\/|$)/.test(
              path,
            ),
          ).length;
          const unchanged =
            before === JSON.stringify(f.map) &&
            (!practice || initialProgress === (await readProgress()));
          return {
            ...sample,
            graphWrites,
            unchanged,
            ok:
              sample.maxErrorCssPx <= 0.5 &&
              sample.savedPositions >= graph.concepts.length &&
              unchanged &&
              graphWrites === 0,
          };
        },
      };
    },
  };
}

export const scenes = ["SB", "KB", "INTEGRATION"].flatMap((name) => [
  board(name, name === "SB" ? "PRIOR" : name, false),
  board(name, "practice-" + name, true),
]);
