import assert from "node:assert/strict";
import { compareKitBuild, type KitBuildComparisonInput } from "../kit-build-comparison.js";

const concepts = ["a", "b", "c"].map(id => ({ id, label: id }));
const goal = { concepts, links: [{ id: "expected", label: "relation", sourceConceptId: "a", targetConceptId: "b" }] };
function build(source: string, target: string): KitBuildComparisonInput {
  return {
    kitDefinitionId: "kit", goal, assignedConceptIds: ["a", "b", "c"], assignedLinkIds: ["expected"],
    built: {
      concepts,
      links: [{ id: "actual", label: "relation", sourceConceptId: source, targetConceptId: target }],
      conceptProvenance: concepts.map(({ id }) => ({ sourceId: id, targetId: id })),
      linkProvenance: [{ sourceId: "expected", targetId: "actual" }],
    },
  };
}
for (const [source, target, kind] of [
  ["a", "b", null], ["a", "c", "source"], ["c", "b", "target"], ["b", "a", "reversed"], ["c", "a", null],
] as const) {
  const input = build(source, target);
  const { linkHints, ...comparison } = compareKitBuild(input, true);
  assert.deepEqual(linkHints, kind ? [{ linkId: "actual", kind }] : undefined);
  assert.deepEqual(comparison, compareKitBuild(input));
}
const ambiguous = build("a", "c");
ambiguous.built.conceptProvenance = [...ambiguous.built.conceptProvenance, { sourceId: "b", targetId: "a" }];
assert.equal(compareKitBuild(ambiguous, true).linkHints, undefined);
const multiple = build("a", "c");
multiple.built.linkProvenance = [...multiple.built.linkProvenance, { sourceId: "other", targetId: "actual" }];
assert.equal(compareKitBuild(multiple, true).linkHints, undefined);
const incomplete = build("a", "c");
incomplete.assignedConceptIds = ["a", "b"];
assert.equal(compareKitBuild(incomplete, true).linkHints, undefined);
console.log("KB link hints: 8 cases passed");
