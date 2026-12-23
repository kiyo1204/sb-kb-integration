import { strict as assert } from "node:assert";
import {
  photosynthesisKitConcepts,
  photosynthesisKitLinks,
  isPracticeStepComplete,
  canSubmitKitPractice,
  kitPracticeMapSignature,
  isValidKitPracticeProgress,
  createInitialKitPracticeProgress,
  createInitialSbPracticeProgress,
  createInitialIntegrationPracticeProgress,
  isValidSbPracticeProgress,
  isValidIntegrationPracticeProgress,
  readPracticeRecord,
  writePracticeRecord,
  type KitPracticeProgress,
} from "../src/practice-progress";

const progress: KitPracticeProgress = {
  placedConcepts: photosynthesisKitConcepts.map(({ kitConceptItemId, label }, i) => ({
    kitConceptItemId,
    concept: {
      id: "practice-kb-" + i,
      label,
      positionX: 40 + i * 200,
      positionY: 60,
      createdAt: "",
      updatedAt: "",
    },
  })),
  placedLinks: photosynthesisKitLinks.slice(0, 2).map(({ kitLinkItemId, label }, i) => ({
    kitLinkItemId,
    link: {
      id: "practice-kb-link-" + i,
      label,
      mapId: "tutorial-photosynthesis-kb",
      sourceConceptId: "practice-kb-" + i,
      targetConceptId: "practice-kb-" + (i + 1),
    },
  })),
  completedTasks: ["kit.place", "kit.judge"],
  hasFullPlacementMismatch: false,
  correctedAfterMismatch: false,
  successfulRejudge: false,
  lastResult: null,
};
const complete = (value: KitPracticeProgress) => isPracticeStepComplete("KB", value);
assert(isValidKitPracticeProgress(progress));
assert(!canSubmitKitPractice(progress) && !complete(progress));
assert(
  complete({
    ...progress,
    completedTasks: ["kit.place", "kit.judge", "kit.correct", "kit.rejudge"],
    hasFullPlacementMismatch: true,
    correctedAfterMismatch: true,
    successfulRejudge: true,
  }),
);
const result = { matched: true, concepts: { matched: 3, total: 3 }, relations: { matched: 2, total: 2 } };
progress.lastResult = { result, mapSignature: kitPracticeMapSignature(progress) };
assert(canSubmitKitPractice(progress) && !complete(progress));
const submitted: KitPracticeProgress = {
  ...progress,
  completedTasks: [...progress.completedTasks, "kit.submit"],
};
assert(complete(submitted) && !canSubmitKitPractice(submitted));
assert(!complete({ ...submitted, lastResult: null }));
assert(!complete({ ...submitted, completedTasks: ["kit.submit"] }));
result.matched = false;
assert(!canSubmitKitPractice(progress) && !complete(submitted));
result.matched = true;
const link = progress.placedLinks[0]!.link;
link.labelPositionX = 100;
link.labelPositionY = 50;
assert(canSubmitKitPractice(progress));
[link.sourceConceptId, link.targetConceptId] = [link.targetConceptId, link.sourceConceptId];
assert(!canSubmitKitPractice(progress) && !complete(submitted));
console.log("KB practice record and signature checks passed");

// An old incomplete attempt must not unlock integration. Legacy completed
// tasks remain intact even without a new submission.
const legacy = {
  ...progress, lastResult: null,
  completedTasks: ["kit.place", "kit.judge", "kit.correct"] as KitPracticeProgress["completedTasks"],
  hasFullPlacementMismatch: true, correctedAfterMismatch: true, successfulRejudge: false,
};
assert(isValidKitPracticeProgress(legacy));
assert(!complete(legacy));
const oldComplete = { ...legacy, successfulRejudge: true, completedTasks: [...legacy.completedTasks, "kit.rejudge" as const] };
const saved = JSON.stringify(oldComplete);
assert(complete(oldComplete));
assert.equal(JSON.stringify(oldComplete), saved);
assert(!oldComplete.completedTasks.includes("kit.submit"));
assert(!complete({ ...submitted, lastResult: { result: { ...result, relations: { matched: 1, total: 2 } }, mapSignature: kitPracticeMapSignature(submitted) } }));
console.log("Legacy complete/incomplete and contradictory result checks passed");

// The old record format remains valid without migration. Initial-match and
// corrected-but-not-rejudged records must still require explicit submission.
const correct: KitPracticeProgress = structuredClone(progress);
[correct.placedLinks[0]!.link.sourceConceptId, correct.placedLinks[0]!.link.targetConceptId] =
  [correct.placedLinks[0]!.link.targetConceptId, correct.placedLinks[0]!.link.sourceConceptId];
correct.lastResult = { result: structuredClone(result), mapSignature: kitPracticeMapSignature(correct) };
const initialMatch = structuredClone(correct);
assert(isValidKitPracticeProgress(initialMatch));
assert(canSubmitKitPractice(initialMatch) && !complete(initialMatch));
const correctedLegacy = { ...initialMatch, hasFullPlacementMismatch: true, correctedAfterMismatch: true,
  completedTasks: ["kit.place", "kit.judge", "kit.correct"] as KitPracticeProgress["completedTasks"] };
assert(isValidKitPracticeProgress(correctedLegacy) && !complete(correctedLegacy));
assert(canSubmitKitPractice(correctedLegacy));
const newCompletion: KitPracticeProgress = { ...correctedLegacy,
  completedTasks: [...correctedLegacy.completedTasks, "kit.submit"] };
assert(complete(newCompletion));
assert(!newCompletion.successfulRejudge);
const movedConcept = structuredClone(correct);
movedConcept.placedConcepts[0]!.concept.positionX += 30;
assert(!canSubmitKitPractice(movedConcept), "existing practice signature includes concept positions");
const movedLabel = structuredClone(correct);
movedLabel.placedLinks[0]!.link.labelPositionX = 200;
movedLabel.placedLinks[0]!.link.labelPositionY = 80;
assert(canSubmitKitPractice(movedLabel), "relation-label positions are outside the judgment signature");
const partialGraph = structuredClone(correct);
partialGraph.placedLinks.pop();
assert(!canSubmitKitPractice(partialGraph));
assert(!complete({ ...partialGraph, completedTasks: [...partialGraph.completedTasks, "kit.submit"] }));
assert(!complete({ ...correct, completedTasks: ["kit.place", "kit.judge", "kit.rejudge"], successfulRejudge: true }));
console.log("Initial match, legacy partial, concept/label movement and invalid legacy flags passed");

// Exercise the real storage key and validator with artificial owners/sessions.
const sessionDescriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
const values = new Map<string, string>();
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); },
} });
try {
  const load = (session: string, owner: string) => readPracticeRecord(
    session, "KB", createInitialKitPracticeProgress, isValidKitPracticeProgress, owner,
  );
  assert(writePracticeRecord("synthetic-a", "KB", newCompletion, "owner-a"));
  assert(writePracticeRecord("synthetic-b", "KB", initialMatch, "owner-b"));
  assert(complete(load("synthetic-a", "owner-a").value));
  assert(!complete(load("synthetic-b", "owner-b").value));
  assert(!load("synthetic-a", "owner-b").stored);
  assert(!load("synthetic-b", "owner-a").stored);
  assert.deepEqual(load("synthetic-a", "owner-a").value, newCompletion);
  assert.deepEqual(load("synthetic-b", "owner-b").value, initialMatch);
  assert(writePracticeRecord("synthetic-legacy", "KB", oldComplete, "owner-a"));
  assert(complete(load("synthetic-legacy", "owner-a").value));
  assert.deepEqual(load("synthetic-legacy", "owner-a").value, oldComplete);
  assert(writePracticeRecord("synthetic-invalid", "KB", { ...newCompletion, lastResult: null }, "owner-a"));
  assert.equal(load("synthetic-invalid", "owner-a").status, "corrupt");
  assert(!complete(load("synthetic-invalid", "owner-a").value));
  assert(complete(load("synthetic-a", "owner-a").value));
} finally {
  if (sessionDescriptor) Object.defineProperty(globalThis, "sessionStorage", sessionDescriptor);
  else Reflect.deleteProperty(globalThis, "sessionStorage");
}
console.log("Current/legacy progress, ownership isolation and corrupt-record refusal passed");

// Check the same SB copy and link endpoints used to initialize integration practice.
const sb = createInitialSbPracticeProgress();
sb.concepts = [
  { id: "practice-sb-a", label: "概念A", positionX: 20, positionY: 40, createdAt: "", updatedAt: "" },
  { id: "practice-sb-b", label: "光合成", positionX: 240, positionY: 80, createdAt: "", updatedAt: "" },
];
sb.links = [{ id: "practice-sb-link", mapId: "practice",
  sourceConceptId: "practice-sb-a", targetConceptId: "practice-sb-b", label: "行う" }];
assert(isValidSbPracticeProgress(sb));
const integration = createInitialIntegrationPracticeProgress(sb);
assert(isValidIntegrationPracticeProgress(integration));
assert.deepEqual(integration.concepts.map(({ practiceOrigin, positionX, positionY }) =>
  [practiceOrigin, positionX, positionY]), [["SB_COPY", 20, 40], ["SB_COPY", 240, 80]]);
assert.equal(integration.links?.[0]?.sourceConceptId, integration.concepts[0]?.id);
assert.equal(integration.links?.[0]?.targetConceptId, integration.concepts[1]?.id);
assert.equal(integration.links?.[0]?.mapId, "practice-integration");
integration.concepts[0]!.positionX = 99;
integration.links![0]!.label = "変更";
assert.equal(sb.concepts[0]!.positionX, 20);
assert.equal(sb.links[0]!.label, "行う");
assert(!isPracticeStepComplete("INTEGRATION", integration));
console.log("Integration copy, direction, positions and SB isolation passed");
