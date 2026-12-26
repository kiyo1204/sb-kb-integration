// Synthetic practice data; no browser storage, network, or database.
import assert from "node:assert/strict";
import { planPracticeMergeRelease } from "../src/practice-merge-release";
import {
  isValidIntegrationPracticeProgress, practiceIntegrationMapId, photosynthesisKitConcepts,
  type IntegrationPracticeProgress, type IntegrationPracticeConcept, type PracticeLink,
} from "../src/practice-progress";

function concept(id: string, label: string): IntegrationPracticeConcept {
  return { id, label, positionX: 21, positionY: -5, createdAt: "", updatedAt: "", practiceOrigin: "ADDED" };
}
const a = concept("practice-a", "CO₂");
const b = { ...concept("practice-b", "二酸化炭素"), practiceOrigin: "KIT" as const,
  kitConceptItemId: photosynthesisKitConcepts[2].kitConceptItemId };
const c = concept("practice-c", "後から加えた概念");
const unrelated = concept("practice-other", "無関係な編集");
const inner = { ...concept("practice-inner", "内側"), practiceOrigin: "MERGED" as const, isMergeResult: true,
  mergedSourceIds: [a.id, b.id] as [string, string], mergedKitConceptItemIds: [b.kitConceptItemId] };
const outer = { ...inner, id: "practice-outer", label: "外側", mergedSourceIds: [inner.id, c.id] as [string, string] };
const original: PracticeLink = { id: "practice-l1", label: "元の方向", mapId: practiceIntegrationMapId,
  sourceConceptId: unrelated.id, targetConceptId: a.id, labelPositionX: 20, labelPositionY: -8 };
const originalAtInner = { ...original, targetConceptId: inner.id };
const late = { id: "practice-l2", label: "追加リンク", mapId: practiceIntegrationMapId,
  sourceConceptId: outer.id, targetConceptId: unrelated.id, labelPositionX: 117, labelPositionY: 89 };
const progress: IntegrationPracticeProgress = {
  taskSetVersion: 4, linkCreation: null, submitted: false, completed: ["kit.import", "merge"],
  concepts: [outer, unrelated], links: [{ ...original, targetConceptId: outer.id }, late],
  mergeHistory: [
    { targetId: inner.id, sources: [a, b], originalLinks: [original], originalLinkIds: [original.id] },
    { targetId: outer.id, sources: [inner, c], originalLinks: [originalAtInner], originalLinkIds: [original.id] },
  ],
};
assert.ok(isValidIntegrationPracticeProgress(progress));
const before = JSON.stringify(progress);
const { preview, release } = planPracticeMergeRelease(progress, outer.id);
assert.deepEqual(preview.choices.map(({ linkId, end }) => [linkId, end]), [[late.id, "source"]]);
assert.throws(() => release({ revision: preview.revision, assignments: [] }));
assert.equal(JSON.stringify(progress), before);
const split = release({ revision: preview.revision,
  assignments: [{ linkId: late.id, end: "source", conceptId: c.id }] });
assert.ok(isValidIntegrationPracticeProgress(JSON.parse(JSON.stringify(split))));
assert.deepEqual(split.concepts, [unrelated, inner, c]);
assert.deepEqual(split.links, [originalAtInner, { ...late, sourceConceptId: c.id }]);
const reversedLate = { ...late, sourceConceptId: late.targetConceptId, targetConceptId: late.sourceConceptId };
const reversedProgress = { ...progress, links: [progress.links![0], reversedLate] };
const reversedRelease = planPracticeMergeRelease(reversedProgress, outer.id);
assert.deepEqual(reversedRelease.preview.choices.map(({ linkId, end }) => [linkId, end]), [[late.id, "target"]]);
assert.deepEqual(reversedRelease.release({
  revision: reversedRelease.preview.revision,
  assignments: [{ linkId: late.id, end: "target", conceptId: c.id }],
}).links, [originalAtInner, { ...reversedLate, targetConceptId: c.id }]);
const innerRelease = planPracticeMergeRelease(split, inner.id);
const final = innerRelease.release({ revision: innerRelease.preview.revision, assignments: [] });
assert.deepEqual(final.links, [original, { ...late, sourceConceptId: c.id }]);
assert.deepEqual(final.completed, ["kit.import"]);
assert.ok(isValidIntegrationPracticeProgress(final));
const { mergeHistory: _history, ...legacy } = progress;
assert.ok(isValidIntegrationPracticeProgress(legacy), "older progress remains readable");
assert.throws(() => planPracticeMergeRelease(legacy, outer.id), /確認できない/);
assert.throws(() => planPracticeMergeRelease({ ...progress, links: [late] }, outer.id), /確認できない/);
console.log("Practice Merge release: nesting, explicit assignment, coordinates, kit origin, reload, and legacy/edit refusal PASS");
