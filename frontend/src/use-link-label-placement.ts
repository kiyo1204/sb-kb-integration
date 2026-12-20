import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import {
  createLinkLabelPlacement,
  type PlacementLink,
  type PlacementNode,
  type PlacementPoint,
  type PlacementRect,
} from "./link-label-placement";

type Size = { width: number; height: number };
type Position = { positionX: number; positionY: number };
type Edge = { id: string; source: string; target: string };
type Geometry = { labelX: number; labelY: number };
type Snapshot = { mapId: string; centers: ReadonlyMap<string, PlacementPoint> };

const emptyCenters: ReadonlyMap<string, PlacementPoint> = new Map();

function sameCenters(
  a: ReadonlyMap<string, PlacementPoint>,
  b: ReadonlyMap<string, PlacementPoint>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, p] of a) {
    const q = b.get(id);
    if (!q || p.x !== q.x || p.y !== q.y) return false;
  }
  return true;
}

function usableSize(size: Size | undefined): size is Size {
  return (
    !!size &&
    Number.isFinite(size.width) &&
    Number.isFinite(size.height) &&
    size.width > 0 &&
    size.height > 0
  );
}

/** A per-canvas measured-layout store. No application graph writes occur here. */
function createLayoutStore(mapId: string) {
  const calculator = createLinkLabelPlacement();
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = { mapId, centers: emptyCenters };
  function publish(id: string, centers: ReadonlyMap<string, PlacementPoint>) {
    if (snapshot.mapId === id && sameCenters(snapshot.centers, centers)) return;
    snapshot = { mapId: id, centers };
    for (const notify of listeners) notify();
  }
  function clear(id: string) {
    calculator.reset();
    publish(id, emptyCenters);
  }
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    getSnapshot: () => snapshot,
    prepare(id: string, enabled: boolean) {
      if (!enabled || snapshot.mapId !== id) clear(id);
    },
    clear,
    calculate(
      id: string,
      nodes: readonly PlacementNode[],
      links: readonly PlacementLink[],
      bounds: PlacementRect,
    ) {
      publish(id, calculator.calculate(nodes, links, bounds).centers);
    },
  };
}

export function useLinkLabelPlacement({
  mapId,
  enabled,
  paused,
  concepts,
  edges,
  positions,
  nodeSizes,
  connectorSizes,
  fixedPositions,
  geometry,
}: {
  mapId: string;
  enabled: boolean;
  paused: boolean;
  concepts: readonly { id: string }[];
  edges: readonly Edge[];
  positions: ReadonlyMap<string, Position>;
  nodeSizes: ReadonlyMap<string, Size>;
  connectorSizes: ReadonlyMap<string, Size>;
  fixedPositions: ReadonlyMap<string, PlacementPoint>;
  geometry: ReadonlyMap<string, Geometry | null>;
}): ReadonlyMap<string, PlacementPoint> {
  const [store] = useState(() => createLayoutStore(mapId));
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );

  useLayoutEffect(() => {
    store.prepare(mapId, enabled);
    // Keep the previous display coordinates during pointer moves and
    // connection drafts. Only stable measured graphs enter the solver.
    if (!enabled || paused) return;
    if (!edges.length) {
      store.clear(mapId);
      return;
    }
    const nodes: PlacementNode[] = [];
    for (const concept of concepts) {
      const position = positions.get(concept.id),
        size = nodeSizes.get(concept.id);
      if (
        !position ||
        !Number.isFinite(position.positionX) ||
        !Number.isFinite(position.positionY) ||
        !usableSize(size)
      )
        return;
      nodes.push({
        id: concept.id,
        x: position.positionX,
        y: position.positionY,
        ...size,
      });
    }
    const links: PlacementLink[] = [];
    for (const edge of edges) {
      const size = connectorSizes.get(edge.id),
        path = geometry.get(edge.id);
      if (!usableSize(size) || !path) return;
      const saved = fixedPositions.get(edge.id);
      const point = saved ?? { x: path.labelX, y: path.labelY };
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      links.push({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        center: point,
        ...size,
        fixed: saved !== undefined,
      });
    }
    // The extent depends on the graph, independent of viewport, zoom and
    // palette width. No automatic candidate extends the actual canvas.
    const width = Math.max(
      960,
      ...nodes.map((n) => n.x + n.width + 120),
      ...links
        .filter((l) => l.fixed)
        .map((l) => l.center.x + Math.max(140, l.width / 2 + 32)),
    );
    const height = Math.max(
      560,
      ...nodes.map((n) => n.y + n.height + 100),
      ...links.filter((l) => l.fixed).map((l) => l.center.y + 100),
    );
    store.calculate(mapId, nodes, links, { x: 0, y: 0, width, height });
  }, [
    mapId,
    enabled,
    paused,
    concepts,
    edges,
    positions,
    nodeSizes,
    connectorSizes,
    fixedPositions,
    geometry,
    store,
  ]);

  return enabled && snapshot.mapId === mapId ? snapshot.centers : emptyCenters;
}
