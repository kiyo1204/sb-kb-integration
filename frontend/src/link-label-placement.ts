export type PlacementPoint = { x: number; y: number };
export type PlacementRect = PlacementPoint & { width: number; height: number };
export type PlacementNode = PlacementRect & { id: string };
export type PlacementLink = {
  id: string;
  source: string;
  target: string;
  center: PlacementPoint;
  width: number;
  height: number;
  fixed: boolean;
};

type Route = readonly PlacementPoint[];
type ObstacleLink = {
  link: PlacementLink;
  rect: PlacementRect;
  route: Route;
  arrow: PlacementRect | null;
  extent: PlacementRect;
};
type CacheEntry = { signature: string; center: PlacementPoint };

export const maximumPlacementDistance = 150;
const clearance = 3;
const handleMargin = 9;
const maximumCacheEntries = 512;
const maximumSignatureLength = 16_384;
const epsilon = 0.0001;

const distance = (a: PlacementPoint, b: PlacementPoint) =>
  Math.hypot(a.x - b.x, a.y - b.y);
const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const centerOf = (r: PlacementRect) => ({
  x: r.x + r.width / 2,
  y: r.y + r.height / 2,
});
const expand = (r: PlacementRect, n: number): PlacementRect => ({
  x: r.x - n,
  y: r.y - n,
  width: r.width + n * 2,
  height: r.height + n * 2,
});
const rectangleAt = (
  link: PlacementLink,
  p: PlacementPoint,
): PlacementRect => ({
  x: p.x - link.width / 2 - handleMargin,
  y: p.y - link.height / 2,
  width: link.width + handleMargin * 2,
  height: link.height,
});

function intersectionArea(a: PlacementRect, b: PlacementRect): number {
  return (
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  );
}

function pointBounds(points: Route): PlacementRect {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function union(a: PlacementRect, b: PlacementRect): PlacementRect {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function meets(a: PlacementRect, b: PlacementRect): boolean {
  return (
    a.x <= b.x + b.width &&
    b.x <= a.x + a.width &&
    a.y <= b.y + b.height &&
    b.y <= a.y + a.height
  );
}

function boundary(
  r: PlacementRect,
  toward: PlacementPoint,
): PlacementPoint | null {
  const c = centerOf(r);
  const dx = toward.x - c.x,
    dy = toward.y - c.y;
  if (Math.abs(dx) + Math.abs(dy) < epsilon) return null;
  const scale =
    1 / Math.max(Math.abs(dx) / (r.width / 2), Math.abs(dy) / (r.height / 2));
  return { x: c.x + dx * scale, y: c.y + dy * scale };
}

function routeAt(
  link: PlacementLink,
  p: PlacementPoint,
  nodes: ReadonlyMap<string, PlacementNode>,
): Route {
  const a = nodes.get(link.source),
    b = nodes.get(link.target);
  if (!a || !b) return [];
  if (a.id === b.id) {
    return [
      { x: a.x + a.width * 0.68, y: a.y + a.height },
      p,
      { x: a.x + a.width * 0.32, y: a.y + a.height },
    ];
  }
  const start = boundary(a, p),
    end = boundary(b, p);
  return start && end ? [start, p, end] : [];
}

function arrowBounds(route: Route): PlacementRect | null {
  if (route.length < 2) return null;
  const end = route[route.length - 1],
    previous = route[route.length - 2];
  const d = distance(end, previous);
  if (d < epsilon) return null;
  const dx = (end.x - previous.x) / d,
    dy = (end.y - previous.y) / d;
  // Matches the size and terminal direction of the existing SVG marker.
  return pointBounds([
    { x: end.x - 2 * dx, y: end.y - 2 * dy },
    { x: end.x - 14 * dx - 5 * dy, y: end.y - 14 * dy + 5 * dx },
    { x: end.x - 14 * dx + 5 * dy, y: end.y - 14 * dy - 5 * dx },
  ]);
}

function linkObstacle(
  link: PlacementLink,
  p: PlacementPoint,
  nodes: ReadonlyMap<string, PlacementNode>,
): ObstacleLink {
  const rect = rectangleAt(link, p),
    route = routeAt(link, p, nodes),
    arrow = arrowBounds(route);
  let extent = route.length ? union(rect, pointBounds(route)) : rect;
  if (arrow) extent = union(extent, arrow);
  return { link, rect, route, arrow, extent };
}

/** A segment through an unrelated rectangle; boundary-only tangency is not a crossing. */
function segmentCuts(
  a: PlacementPoint,
  b: PlacementPoint,
  r: PlacementRect,
): boolean {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  let low = 0,
    high = 1;
  const sides = [
    [-dx, a.x - r.x - epsilon],
    [dx, r.x + r.width - a.x - epsilon],
    [-dy, a.y - r.y - epsilon],
    [dy, r.y + r.height - a.y - epsilon],
  ];
  for (const [p, q] of sides) {
    if (Math.abs(p) < epsilon) {
      if (q <= 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) low = Math.max(low, t);
    else high = Math.min(high, t);
    if (low >= high) return false;
  }
  return high - low > epsilon;
}

function pathCuts(route: Route, r: PlacementRect): boolean {
  for (let i = 1; i < route.length; i++)
    if (segmentCuts(route[i - 1], route[i], r)) return true;
  return false;
}

function orientation(
  a: PlacementPoint,
  b: PlacementPoint,
  c: PlacementPoint,
): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function pathsCross(a: Route, b: Route): boolean {
  for (let i = 1; i < a.length; i++)
    for (let j = 1; j < b.length; j++) {
      const p = a[i - 1],
        q = a[i],
        r = b[j - 1],
        s = b[j];
      if (
        orientation(p, q, r) * orientation(p, q, s) < -epsilon &&
        orientation(r, s, p) * orientation(r, s, q) < -epsilon
      )
        return true;
    }
  return false;
}

function along(
  route: Route,
  ratio: number,
): { point: PlacementPoint; normal: PlacementPoint } | null {
  const total = route
    .slice(1)
    .reduce((sum, p, i) => sum + distance(p, route[i]), 0);
  if (total < epsilon) return null;
  const desired = total * ratio;
  let walked = 0;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1],
      b = route[i],
      length = distance(a, b);
    if (length > epsilon && desired <= walked + length) {
      const t = (desired - walked) / length;
      return {
        point: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
        normal: { x: -(b.y - a.y) / length, y: (b.x - a.x) / length },
      };
    }
    walked += length;
  }
  return null;
}

type Crowding = { count: number; area: number };
function crowding(
  rect: PlacementRect,
  nodes: readonly PlacementNode[],
  links: readonly ObstacleLink[],
): Crowding {
  const padded = expand(rect, clearance);
  let count = 0,
    area = 0;
  for (const obstacle of [...nodes, ...links.map((l) => l.rect)]) {
    const overlap = intersectionArea(padded, obstacle);
    if (overlap > epsilon) {
      count++;
      area += overlap;
    }
  }
  return { count, area };
}

type Risk = {
  nodeCrossings: number;
  labelCrossings: number;
  crossingLinks: number;
  arrowCover: number;
  otherArrowCover: number;
};
function routeRisk(
  candidate: ObstacleLink,
  nodes: readonly PlacementNode[],
  links: readonly ObstacleLink[],
): Risk {
  const { link, route, arrow, rect } = candidate;
  let nodeCrossings = 0,
    labelCrossings = 0,
    crossingLinks = 0,
    arrowCover = 0,
    otherArrowCover = 0;
  for (const node of nodes) {
    if (
      node.id !== link.source &&
      node.id !== link.target &&
      pathCuts(route, node)
    )
      nodeCrossings++;
    if (
      arrow &&
      node.id !== link.target &&
      intersectionArea(arrow, node) > epsilon
    )
      arrowCover++;
  }
  if (arrow && intersectionArea(arrow, rect) > epsilon) arrowCover++;
  for (const other of links) {
    if (pathCuts(route, other.rect)) labelCrossings++;
    if (pathCuts(other.route, rect)) labelCrossings++;
    if (pathsCross(route, other.route)) crossingLinks++;
    if (arrow && intersectionArea(arrow, other.rect) > epsilon) arrowCover++;
    if (other.arrow && intersectionArea(other.arrow, rect) > epsilon)
      otherArrowCover++;
  }
  return {
    nodeCrossings,
    labelCrossings,
    crossingLinks,
    arrowCover,
    otherArrowCover,
  };
}

function noNewRisk(candidate: Risk, original: Risk): boolean {
  return (
    candidate.nodeCrossings <= original.nodeCrossings &&
    candidate.labelCrossings <= original.labelCrossings &&
    candidate.crossingLinks <= original.crossingLinks &&
    candidate.arrowCover <= original.arrowCover &&
    candidate.otherArrowCover <= original.otherArrowCover
  );
}

function compareCrowding(a: Crowding, b: Crowding): number {
  return a.count - b.count || a.area - b.area;
}

function choosePosition(
  original: ObstacleLink,
  nodes: ReadonlyMap<string, PlacementNode>,
  nearbyNodes: readonly PlacementNode[],
  nearbyLinks: readonly ObstacleLink[],
  bounds: PlacementRect,
): PlacementPoint {
  const { link, route } = original;
  const originalCrowding = crowding(original.rect, nearbyNodes, nearbyLinks);
  if (!originalCrowding.count || route.length < 2) return link.center;

  const originalRisk = routeRisk(original, nearbyNodes, nearbyLinks);
  const choose = (points: readonly PlacementPoint[]): PlacementPoint | null => {
    const candidates = points.flatMap((p) => {
      if (distance(p, link.center) > maximumPlacementDistance) return [];
      const rect = rectangleAt(link, p);
      if (
        rect.x < bounds.x ||
        rect.y < bounds.y ||
        rect.x + rect.width > bounds.x + bounds.width ||
        rect.y + rect.height > bounds.y + bounds.height
      )
        return [];
      const score = crowding(rect, nearbyNodes, nearbyLinks);
      return compareCrowding(score, originalCrowding) < -epsilon
        ? [{ p, score }]
        : [];
    });
    candidates.sort(
      (a, b) =>
        compareCrowding(a.score, b.score) ||
        distance(a.p, link.center) - distance(b.p, link.center),
    );
    for (const { p } of candidates) {
      const geometry = linkObstacle(link, p, nodes);
      if (
        geometry.route.length &&
        noNewRisk(routeRisk(geometry, nearbyNodes, nearbyLinks), originalRisk)
      )
        return p;
    }
    return null;
  };

  const positions = [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]
    .map((t) => along(route, t))
    .filter((item) => item !== null);
  const onLink = choose(positions.map((item) => item.point));
  // Prefer a collision-free point on the actual route. If some overlap remains,
  // compare the offset alternatives against both the original and that point.
  if (
    onLink &&
    !crowding(rectangleAt(link, onLink), nearbyNodes, nearbyLinks).count
  )
    return onLink;
  const offsets = positions.slice(0, 5).flatMap(({ point, normal }) =>
    [24, -24, 48, -48, 72, -72].map((delta) => ({
      x: point.x + normal.x * delta,
      y: point.y + normal.y * delta,
    })),
  );
  const offset = choose(offsets);
  if (!onLink) return offset ?? link.center;
  if (!offset) return onLink;
  const a = crowding(rectangleAt(link, onLink), nearbyNodes, nearbyLinks);
  const b = crowding(rectangleAt(link, offset), nearbyNodes, nearbyLinks);
  return compareCrowding(b, a) < -epsilon ? offset : onLink;
}

// A connector's body and its two 18px handles have different paint areas.
// The original placement uses the wider rectangle as a conservative obstacle;
// this pass distinguishes the parts that can obscure text or intercept input.
function labelBody(obstacle: ObstacleLink): PlacementRect {
  const { rect } = obstacle;
  return {
    x: rect.x + handleMargin,
    y: rect.y,
    width: rect.width - 2 * handleMargin,
    height: rect.height,
  };
}

function inset(
  rect: PlacementRect,
  horizontal: number,
  vertical: number,
): PlacementRect {
  const dx = Math.min(horizontal, rect.width / 4);
  const dy = Math.min(vertical, rect.height / 4);
  return {
    x: rect.x + dx,
    y: rect.y + dy,
    width: rect.width - 2 * dx,
    height: rect.height - 2 * dy,
  };
}

function labelParts(body: PlacementRect) {
  const y = body.y + body.height / 2 - 9;
  const handles = [
    { x: body.x - 8, y, width: 18, height: 18 },
    { x: body.x + body.width - 10, y, width: 18, height: 18 },
  ];
  return { ink: inset(body, 10, 7), handles, paint: [body, ...handles] };
}

type VisualCost = {
  conceptText: number;
  relationText: number;
  handles: number;
};
function visualCost(
  body: PlacementRect,
  conceptText: readonly PlacementRect[],
  otherLabels: readonly ReturnType<typeof labelParts>[],
): VisualCost {
  const parts = labelParts(body);
  const cost: VisualCost = { conceptText: 0, relationText: 0, handles: 0 };
  // Interior rectangles approximate the text area. The calculation does not
  // read DOM glyph positions, so zoom, selection and scrolling cannot invalidate
  // it. The actual visible samples are checked in the browser regression.
  for (const text of conceptText)
    for (const r of parts.paint) cost.conceptText += intersectionArea(r, text);
  for (const other of otherLabels) {
    for (const r of parts.paint)
      cost.relationText += intersectionArea(r, other.ink);
    for (const r of other.paint)
      cost.relationText += intersectionArea(r, parts.ink);
    for (const handle of parts.handles)
      for (const r of other.paint) cost.handles += intersectionArea(handle, r);
    for (const handle of other.handles)
      for (const r of parts.paint) cost.handles += intersectionArea(handle, r);
  }
  return cost;
}

function bodyOverlap(
  body: PlacementRect,
  obstacles: readonly PlacementRect[],
): Crowding {
  let count = 0,
    area = 0;
  for (const other of obstacles) {
    const overlap = intersectionArea(body, other);
    if (overlap > epsilon) {
      count++;
      area += overlap;
    }
  }
  return { count, area };
}

function routeLength(route: Route): number {
  return route.slice(1).reduce((sum, p, i) => sum + distance(p, route[i]), 0);
}

function crossedNodes(
  candidate: ObstacleLink,
  nodes: readonly PlacementNode[],
): Set<string> {
  // Keep a logical-pixel clearance so near-tangencies do not become new
  // intersections due to subpixel rounding at a different browser scale.
  return new Set(
    nodes
      .filter(
        (n) =>
          n.id !== candidate.link.source &&
          n.id !== candidate.link.target &&
          pathCuts(candidate.route, expand(n, 1)),
      )
      .map((n) => n.id),
  );
}

function refinePosition(
  initial: ObstacleLink,
  current: ObstacleLink,
  nodes: ReadonlyMap<string, PlacementNode>,
  nearbyNodes: readonly PlacementNode[],
  nearbyLinks: readonly ObstacleLink[],
  bounds: PlacementRect,
): PlacementPoint {
  const { link } = initial;
  const prior = current.route[1];
  if (!prior || !initial.route.length) return link.center;
  const otherBodies = nearbyLinks.map(labelBody);
  const obstacles = [...nearbyNodes, ...otherBodies];
  const conceptText = nearbyNodes.map((n) => inset(n, 13, 13));
  const otherLabels = otherBodies.map(labelParts);
  const priorBody = bodyOverlap(labelBody(current), obstacles);
  const priorVisual = visualCost(labelBody(current), conceptText, otherLabels);
  const priorLength = routeLength(current.route);
  const initialLength = routeLength(initial.route);
  if (
    !priorBody.count &&
    !priorVisual.conceptText &&
    !priorVisual.relationText &&
    !priorVisual.handles &&
    priorLength <= initialLength + epsilon
  )
    return prior;

  const priorRisk = routeRisk(current, nearbyNodes, nearbyLinks);
  const priorCrossed = crossedNodes(current, nearbyNodes);
  const points = [
    link.center,
    ...[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]
      .map((ratio) => along(initial.route, ratio))
      .filter((item) => item !== null)
      .flatMap(({ point, normal }) =>
        [0, 12, -12, 36, -36, 60, -60, 84, -84].map((delta) => ({
          x: point.x + delta * normal.x,
          y: point.y + delta * normal.y,
        })),
      ),
  ];
  // Fine adjustment near the first-pass center may clear one handle or a
  // text line without having to move the whole label a large distance.
  for (const dx of [-16, -8, 0, 8, 16])
    for (const dy of [-16, -8, 0, 8, 16])
      if (dx || dy) points.push({ x: prior.x + dx, y: prior.y + dy });

  const weighted = (
    cost: VisualCost,
    area: number,
    length: number,
    point: PlacementPoint,
  ) =>
    area * 0.2 +
    cost.conceptText * 6 +
    cost.relationText * 10 +
    cost.handles * 12 +
    Math.max(0, length - initialLength) * 18 +
    distance(point, link.center) * 4;
  let best = {
    point: prior,
    count: priorBody.count,
    score: weighted(priorVisual, priorBody.area, priorLength, prior),
  };
  for (const point of points) {
    if (distance(point, link.center) > maximumPlacementDistance) continue;
    const rect = rectangleAt(link, point);
    if (
      rect.x < bounds.x ||
      rect.y < bounds.y ||
      rect.x + rect.width > bounds.x + bounds.width ||
      rect.y + rect.height > bounds.y + bounds.height
    )
      continue;
    const candidate = linkObstacle(link, point, nodes);
    if (!candidate.route.length) continue;
    const body = labelBody(candidate);
    const overlap = bodyOverlap(body, obstacles);
    if (overlap.count > best.count) continue;
    const length = routeLength(candidate.route);
    if (length > priorLength + 10) continue;
    const score = weighted(
      visualCost(body, conceptText, otherLabels),
      overlap.area,
      length,
      point,
    );
    if (overlap.count === best.count && score >= best.score - epsilon) continue;
    // The first-pass count cannot increase, and no new node may be crossed.
    // Expensive route checks need only run on candidates that can win.
    if (
      !noNewRisk(routeRisk(candidate, nearbyNodes, nearbyLinks), priorRisk) ||
      [...crossedNodes(candidate, nearbyNodes)].some(
        (id) => !priorCrossed.has(id),
      )
    )
      continue;
    best = { point, count: overlap.count, score };
  }
  return best.point;
}

export type PlacementResult = {
  centers: ReadonlyMap<string, PlacementPoint>;
  evaluated: number;
  reused: number;
  refined: number;
  refinementReused: number;
  cacheEntries: number;
  refinementCacheEntries: number;
};

/**
 * Deterministic greedy placement in link-ID order. Earlier adjusted labels
 * become obstacles for later labels. Exact local signatures reuse results
 * without changing the output of a cold calculation.
 */
export function createLinkLabelPlacement() {
  const cache = new Map<string, CacheEntry>();
  const refinements = new Map<string, CacheEntry>();
  let previousGraph:
    | {
        signature: string;
        centers: ReadonlyMap<string, PlacementPoint>;
        firstPass: number;
        refinement: number;
      }
    | undefined;
  return {
    reset() {
      cache.clear();
      refinements.clear();
      previousGraph = undefined;
    },
    calculate(
      inputNodes: readonly PlacementNode[],
      inputLinks: readonly PlacementLink[],
      bounds: PlacementRect,
    ): PlacementResult {
      const orderedNodes = [...inputNodes].sort(byId);
      const nodes = new Map(orderedNodes.map((n) => [n.id, n]));
      const links = [...inputLinks].sort(byId);
      // An identical graph needs no neighbourhood construction at all.
      // Keep only one bounded signature; the per-link caches still handle edits.
      const graphSignature = JSON.stringify([orderedNodes, links, bounds]);
      if (previousGraph?.signature === graphSignature) {
        return {
          centers: new Map(previousGraph.centers),
          evaluated: 0,
          reused: previousGraph.firstPass,
          refined: 0,
          refinementReused: previousGraph.refinement,
          cacheEntries: cache.size,
          refinementCacheEntries: refinements.size,
        };
      }

      const placed = new Map(
        links.map((l) => [l.id, linkObstacle(l, l.center, nodes)]),
      );
      const initial = new Map(placed);
      const centers = new Map<string, PlacementPoint>();
      let evaluated = 0,
        reused = 0,
        refined = 0,
        refinementReused = 0;
      for (const id of cache.keys()) if (!placed.has(id)) cache.delete(id);
      for (const id of refinements.keys())
        if (!placed.has(id)) refinements.delete(id);
      for (const link of links) {
        if (link.fixed || link.source === link.target) {
          cache.delete(link.id);
          refinements.delete(link.id);
          continue;
        }
        const original = placed.get(link.id)!;
        if (!original.route.length) continue;
        const region = expand(
          original.extent,
          maximumPlacementDistance + Math.max(link.width, link.height) + 24,
        );
        const nearbyNodes = orderedNodes.filter((n) => meets(region, n));
        const nearbyLinks = [...placed.values()].filter(
          (l) => l.link.id !== link.id && meets(region, l.extent),
        );
        const signature = JSON.stringify([
          link,
          [
            Math.max(bounds.x, region.x),
            Math.max(bounds.y, region.y),
            Math.min(bounds.x + bounds.width, region.x + region.width),
            Math.min(bounds.y + bounds.height, region.y + region.height),
          ],
          nearbyNodes,
          nearbyLinks.map((l) => [l.link.id, l.rect, l.route, l.arrow]),
        ]);
        const previous = cache.get(link.id);
        let center: PlacementPoint;
        if (previous?.signature === signature) {
          center = previous.center;
          reused++;
        } else {
          center = choosePosition(
            original,
            nodes,
            nearbyNodes,
            nearbyLinks,
            bounds,
          );
          evaluated++;
          cache.delete(link.id);
          if (signature.length <= maximumSignatureLength) {
            cache.set(link.id, { signature, center });
            if (cache.size > maximumCacheEntries) {
              const oldest = cache.keys().next().value;
              if (oldest !== undefined) cache.delete(oldest);
            }
          }
        }
        if (distance(center, link.center) > epsilon) {
          centers.set(link.id, center);
          placed.set(link.id, linkObstacle(link, center, nodes));
        }
      }

      // The first pass reserved positions for later labels. Revisit the final
      // local arrangement once, including the earlier labels, to reduce text
      // covering, handle conflicts and detours introduced by greedy placement.
      // Each phase has a bounded, exact-input cache and deterministic ID order.
      for (const link of links) {
        if (link.fixed || link.source === link.target) continue;
        const original = initial.get(link.id)!;
        const current = placed.get(link.id)!;
        if (!original.route.length || !current.route.length) continue;
        const region = expand(
          original.extent,
          maximumPlacementDistance + Math.max(link.width, link.height) + 24,
        );
        const nearbyNodes = orderedNodes.filter((n) => meets(region, n));
        const nearbyLinks = [...placed.values()].filter(
          (l) => l.link.id !== link.id && meets(region, l.extent),
        );
        const signature = JSON.stringify([
          link,
          current.route,
          [
            Math.max(bounds.x, region.x),
            Math.max(bounds.y, region.y),
            Math.min(bounds.x + bounds.width, region.x + region.width),
            Math.min(bounds.y + bounds.height, region.y + region.height),
          ],
          nearbyNodes,
          nearbyLinks.map((l) => [l.link.id, l.rect, l.route, l.arrow]),
        ]);
        const previous = refinements.get(link.id);
        let center: PlacementPoint;
        if (previous?.signature === signature) {
          center = previous.center;
          refinementReused++;
        } else {
          center = refinePosition(
            original,
            current,
            nodes,
            nearbyNodes,
            nearbyLinks,
            bounds,
          );
          refined++;
          refinements.delete(link.id);
          if (signature.length <= maximumSignatureLength) {
            refinements.set(link.id, { signature, center });
            if (refinements.size > 256) {
              const oldest = refinements.keys().next().value;
              if (oldest !== undefined) refinements.delete(oldest);
            }
          }
        }
        if (distance(center, link.center) > epsilon)
          centers.set(link.id, center);
        else centers.delete(link.id);
        placed.set(link.id, linkObstacle(link, center, nodes));
      }
      previousGraph =
        graphSignature.length <= 262_144
          ? {
              signature: graphSignature,
              centers: new Map(centers),
              firstPass: evaluated + reused,
              refinement: refined + refinementReused,
            }
          : undefined;
      return {
        centers,
        evaluated,
        reused,
        refined,
        refinementReused,
        cacheEntries: cache.size,
        refinementCacheEntries: refinements.size,
      };
    },
  };
}

/** Only a player's actual change of the draft center can persist an adjusted label. */
export function practiceReconnectionPosition(draft: {
  position: PlacementPoint;
  originalPosition: PlacementPoint;
  positionWasAutomaticallyAdjusted?: boolean;
}): PlacementPoint | undefined {
  if (
    draft.positionWasAutomaticallyAdjusted &&
    draft.position.x === draft.originalPosition.x &&
    draft.position.y === draft.originalPosition.y
  )
    return undefined;
  return draft.position;
}
