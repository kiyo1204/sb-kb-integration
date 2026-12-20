import assert from "node:assert/strict";
import {
  createLinkLabelPlacement,
  maximumPlacementDistance,
  practiceReconnectionPosition,
  type PlacementNode,
  type PlacementLink,
} from "../src/link-label-placement";

const bounds = { x: 0, y: 0, width: 2000, height: 1200 };
const nodes: PlacementNode[] = [
  { id: "a", x: 20, y: 100, width: 190, height: 80 },
  { id: "b", x: 680, y: 100, width: 190, height: 80 },
  { id: "obstacle", x: 345, y: 100, width: 190, height: 80 },
  { id: "far-a", x: 1450, y: 850, width: 190, height: 80 },
  { id: "far-b", x: 1750, y: 850, width: 190, height: 80 },
];
const links: PlacementLink[] = [
  {
    id: "a-auto",
    source: "a",
    target: "b",
    center: { x: 440, y: 140 },
    width: 120,
    height: 35,
    fixed: false,
  },
  {
    id: "fixed",
    source: "a",
    target: "b",
    center: { x: 450, y: 260 },
    width: 102,
    height: 35,
    fixed: true,
  },
  {
    id: "self",
    source: "a",
    target: "a",
    center: { x: 115, y: 214 },
    width: 70,
    height: 35,
    fixed: false,
  },
  {
    id: "far",
    source: "far-a",
    target: "far-b",
    center: { x: 1690, y: 890 },
    width: 60,
    height: 32,
    fixed: false,
  },
];
const input = JSON.stringify({ nodes, links });
const calculation = createLinkLabelPlacement();
const first = calculation.calculate(nodes, links, bounds);
assert.ok(
  first.centers.has("a-auto"),
  "an obstructed automatic label should find a safe candidate",
);
const chosen = first.centers.get("a-auto")!;
assert.ok(
  Math.hypot(chosen.x - links[0].center.x, chosen.y - links[0].center.y) <=
    maximumPlacementDistance,
);
assert.ok(!first.centers.has("fixed"));
assert.ok(!first.centers.has("self"));
assert.ok(!first.centers.has("far"));
assert.equal(JSON.stringify({ nodes, links }), input);
assert.equal(first.evaluated, 2);
const second = calculation.calculate(nodes, links, bounds);
assert.deepEqual(second.centers, first.centers);
assert.equal(second.evaluated, 0);
assert.equal(second.reused, 2);
assert.deepEqual(
  createLinkLabelPlacement().calculate(
    [...nodes].reverse(),
    [...links].reverse(),
    bounds,
  ).centers,
  first.centers,
);

const moved = nodes.map((n) =>
  n.id === "obstacle" ? { ...n, y: n.y + 17 } : n,
);
const movedResult = calculation.calculate(moved, links, bounds);
assert.deepEqual(
  movedResult.centers,
  createLinkLabelPlacement().calculate(moved, links, bounds).centers,
);
assert.equal(movedResult.evaluated, 1);
assert.equal(movedResult.reused, 1);
const renamed = moved.map((n) =>
  n.id === "obstacle" ? { ...n, height: n.height + 30 } : n,
);
const renamedResult = calculation.calculate(renamed, links, bounds);
assert.deepEqual(
  renamedResult.centers,
  createLinkLabelPlacement().calculate(renamed, links, bounds).centers,
);
assert.equal(renamedResult.evaluated, 1);

const pinned = links.map((l) =>
  l.id === "a-auto" ? { ...l, fixed: true, center: { x: 440, y: 140 } } : l,
);
assert.ok(!calculation.calculate(nodes, pinned, bounds).centers.has("a-auto"));
assert.deepEqual(
  calculation.calculate(nodes, links, bounds).centers,
  first.centers,
);
assert.deepEqual(calculation.calculate(nodes, [], bounds).centers, new Map());

const impossibleNodes = [
  { id: "a", x: 0, y: 0, width: 190, height: 400 },
  { id: "b", x: 200, y: 0, width: 190, height: 400 },
];
const impossible = [
  {
    id: "blocked",
    source: "a",
    target: "b",
    center: { x: 195, y: 200 },
    width: 150,
    height: 90,
    fixed: false,
  },
];
assert.deepEqual(
  createLinkLabelPlacement().calculate(impossibleNodes, impossible, {
    x: 0,
    y: 0,
    width: 390,
    height: 400,
  }).centers,
  new Map(),
);

const originalPosition = { x: 120, y: 80 };
assert.equal(
  practiceReconnectionPosition({
    originalPosition,
    position: originalPosition,
    positionWasAutomaticallyAdjusted: true,
  }),
  undefined,
);
assert.deepEqual(
  practiceReconnectionPosition({
    originalPosition,
    position: originalPosition,
  }),
  originalPosition,
);
assert.deepEqual(
  practiceReconnectionPosition({
    originalPosition,
    position: { x: 125, y: 90 },
    positionWasAutomaticallyAdjusted: true,
  }),
  { x: 125, y: 90 },
);
console.log(
  "link label placement: immutable deterministic geometry, fixed/self-loop protection, local cache, bounded fallback PASS",
);

type Graph = { nodes: PlacementNode[]; links: PlacementLink[] };

function performanceGraph(count: number): Graph {
  const graphNodes = Array.from({ length: count }, (_, i) => ({
    id: "node-" + String(i).padStart(3, "0"),
    x: 35 + (i % 5) * 235,
    y: 60 + Math.floor(i / 5) * 181,
    width: 190,
    height: i % 7 === 0 ? 108 : 80,
  }));
  const graphLinks = Array.from({ length: Math.floor(count / 2) }, (_, i) => {
    const source = graphNodes[2 * i];
    const target = graphNodes[2 * i + 1];
    return {
      id: "rel-" + String(i).padStart(3, "0"),
      source: source.id,
      target: target.id,
      center: {
        x: (source.x + target.x) / 2 + 95,
        y: (source.y + target.y) / 2 + 32,
      },
      width: i % 3 === 0 ? 148 : 82,
      height: i % 3 === 0 ? 73 : 35.6,
      fixed: i % 5 === 1,
    };
  });
  return { nodes: graphNodes, links: graphLinks };
}

function mergeForGeometry(
  graph: Graph,
  left: string,
  right: string,
  id: string,
): Graph {
  const a = graph.nodes.find((n) => n.id === left)!;
  const b = graph.nodes.find((n) => n.id === right)!;
  return {
    nodes: [
      ...graph.nodes.filter((n) => n.id !== left && n.id !== right),
      {
        id,
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        width: a.width,
        height: Math.max(a.height, b.height),
      },
    ],
    links: graph.links.map((l) => ({
      ...l,
      source: l.source === left || l.source === right ? id : l.source,
      target: l.target === left || l.target === right ? id : l.target,
    })),
  };
}

for (const count of [10, 30, 50, 100, 200]) {
  const graph = performanceGraph(count);
  const extent = {
    x: 0,
    y: 0,
    width: 1500,
    height: Math.max(900, Math.ceil(count / 5) * 181 + 250),
  };
  const solver = createLinkLabelPlacement();
  const timings: Array<{
    operation: string;
    ms: number;
    firstPass: number;
    refinement: number;
    reused: number;
  }> = [];
  const check = (operation: string, input: Graph) => {
    const original = JSON.stringify(input);
    const began = performance.now();
    const result = solver.calculate(input.nodes, input.links, extent);
    timings.push({
      operation,
      ms: performance.now() - began,
      firstPass: result.evaluated,
      refinement: result.refined,
      reused: result.reused + result.refinementReused,
    });
    assert.equal(JSON.stringify(input), original);
    assert.deepEqual(
      result.centers,
      createLinkLabelPlacement().calculate(input.nodes, input.links, extent)
        .centers,
    );
    for (const [id, center] of result.centers) {
      const link = input.links.find((l) => l.id === id)!;
      assert.ok(link && !link.fixed && link.source !== link.target);
      assert.ok(
        Math.hypot(center.x - link.center.x, center.y - link.center.y) <=
          maximumPlacementDistance + 0.0001,
      );
    }
    assert.ok(result.cacheEntries <= 512);
    assert.ok(result.refinementCacheEntries <= 256);
    return result;
  };
  check("initial", graph);
  const warm = check("same input", graph);
  assert.equal(warm.evaluated, 0);
  assert.equal(warm.refined, 0);
  const renamed = {
    ...graph,
    nodes: graph.nodes.map((n, i) =>
      i === 2 ? { ...n, height: n.height + 32 } : n,
    ),
  };
  check("rename geometry", renamed);
  const dragged = {
    ...renamed,
    nodes: renamed.nodes.map((n, i) =>
      i === 2 ? { ...n, x: n.x + 28, y: n.y + 18 } : n,
    ),
  };
  check("drag committed", dragged);
  const reconnected = {
    ...dragged,
    links: dragged.links.map((l, i) =>
      i === 0 ? { ...l, target: graph.nodes[3].id } : l,
    ),
  };
  check("reconnect", reconnected);
  const merged = mergeForGeometry(
    reconnected,
    graph.nodes[2].id,
    graph.nodes[4].id,
    "merged",
  );
  const firstMerge = check("merge", merged);
  const remerged = mergeForGeometry(
    merged,
    "merged",
    graph.nodes[6].id,
    "remerged",
  );
  const secondMerge = check("remerge", remerged);
  assert.deepEqual(check("undo", merged).centers, firstMerge.centers);
  assert.deepEqual(check("redo", remerged).centers, secondMerge.centers);
  solver.reset();
  assert.deepEqual(check("reload", remerged).centers, secondMerge.centers);
  const empty = solver.calculate([], [], extent);
  assert.equal(empty.cacheEntries, 0);
  assert.equal(empty.refinementCacheEntries, 0);
  console.log("placement geometry performance", count, JSON.stringify(timings));
}
