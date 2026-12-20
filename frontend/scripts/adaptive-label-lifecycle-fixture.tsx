// Test-only lifecycle harness for the real adaptive label hook.
import { StrictMode, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { useAdaptiveConceptLabelSizes } from "../src/adaptive-concept-label-size";
import "../src/style.css";
import "../src/design-system.css";
import "../src/experiment-learner.css";
import "../src/typography-readability.css";

export type LabelFixture = { id: string; label: string };
export type LabelHarness = {
  render(mapKey: string, concepts: LabelFixture[], readOnly?: boolean): void;
  unmount(): void;
  listenerCount(): number;
  exerciseLifecycle(): ReturnType<typeof exerciseLifecycle>;
};

function Canvas({
  concepts,
  readOnly,
}: {
  concepts: LabelFixture[];
  readOnly: boolean;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  useAdaptiveConceptLabelSizes(canvas, concepts, undefined, readOnly, false);
  return (
    <div className="map-editor-page is-learner is-experiment is-integration">
      <div className="map-editor-canvas-column">
        <section className="is-map-editor-canvas">
          <div className="concept-canvas-viewport">
            <div
              ref={canvas}
              className={"concept-canvas" + (readOnly ? " is-read-only" : "")}
            >
              {concepts.map((concept, i) => (
                <article
                  key={concept.id}
                  className="concept-node"
                  data-concept-id={concept.id}
                  style={{
                    left: 20 + (i % 3) * 210,
                    top: 30 + Math.floor(i / 3) * 100,
                  }}
                >
                  <h3>{concept.label}</h3>
                </article>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>([
  ["loadingdone", new Set()],
  ["loadingerror", new Set()],
]);
const add = document.fonts.addEventListener.bind(document.fonts);
const remove = document.fonts.removeEventListener.bind(document.fonts);
document.fonts.addEventListener = (
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
) => {
  if (listener) listeners.get(type)?.add(listener);
  add(type, listener, options);
};
document.fonts.removeEventListener = (
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
) => {
  if (listener) listeners.get(type)?.delete(listener);
  remove(type, listener, options);
};
let root: Root | undefined;
const container = document.getElementById("root");
if (!container) throw new Error("missing lifecycle fixture root");
const harness: LabelHarness = {
  render(mapKey, concepts, readOnly = false) {
    root ??= createRoot(container);
    flushSync(() =>
      root?.render(
        <StrictMode>
          <Canvas key={mapKey} concepts={concepts} readOnly={readOnly} />
        </StrictMode>,
      ),
    );
  },
  unmount() {
    root?.unmount();
    root = undefined;
  },
  exerciseLifecycle,
  listenerCount: () =>
    [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
};
Object.defineProperty(window, "__adaptiveHarness", { value: harness });

async function exerciseLifecycle() {
  const stats = (
    window as unknown as {
      __adaptiveStats: { batches: number; probes: number };
    }
  ).__adaptiveStats;
  const counts = () => ({ batches: stats.batches, probes: stats.probes });
  const render = (label: string, key = "map-A") =>
    harness.render(key, [{ id: "one", label }]);
  const start = performance.now();
  render("X000");
  await document.fonts.ready;
  const beforeShared = counts();
  harness.render("map-A", [
    { id: "one", label: "SAME" },
    { id: "two", label: "SAME" },
  ]);
  const shared = counts();
  render("START");
  const initial = counts();
  // Retain at most one node at a time. 513 distinct short labels guarantee
  // that the earliest cached entry is evicted, even with initial entries.
  for (let i = 0; i < 513; i++) render("Y" + i.toString().padStart(3, "0"));
  const filled = counts();
  render("Y511");
  const reused = counts();
  render("Y000");
  const evicted = counts();
  render("Y511", "map-B");
  const remounted = counts();
  const active = harness.listenerCount();
  const graphStart = performance.now();
  // Graph-result transitions with two source concepts and a merge result.
  const ops: { name: string; elapsedMs: number; probes: number }[] = [];
  const source = [
    { id: "source-a", label: "光" },
    { id: "source-b", label: "水" },
  ];
  const merged = [{ id: "merged", label: "結合概念" }];
  for (const [name, graph] of [
    ["before-merge", source],
    ["merge", merged],
    ["release", source],
    ["remerge", merged],
    ["undo", source],
    ["redo", merged],
  ] as const) {
    const t = performance.now(),
      p = stats.probes;
    harness.render("map-B", [...graph]);
    ops.push({
      name,
      elapsedMs: performance.now() - t,
      probes: stats.probes - p,
    });
  }
  const graphMs = performance.now() - graphStart;
  harness.unmount();
  return {
    beforeShared,
    shared,
    initial,
    filled,
    reused,
    evicted,
    remounted,
    active,
    remainingListeners: harness.listenerCount(),
    orphanProbes: document.querySelectorAll(".concept-label-measurements")
      .length,
    elapsedMs: performance.now() - start,
    graphMs,
    ops,
  };
}
