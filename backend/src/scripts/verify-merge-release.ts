// TEST-ONLY synthetic states; no experiment content or database connection.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  planMergeRelease,
  releaseR05Merge,
  releaseMerge,
  MergeReleaseUnavailableError,
} from "../merge-release.js";
import { replayMapAt, type HistoryLink, type HistoryOperation, type MapHistorySnapshot } from "../map-history.js";
import { historySnapshotsEqual } from "../map-undo-redo.js";
const mapId = randomUUID(),
  a = randomUUID(),
  b = randomUUID(),
  m = randomUUID(),
  extra = randomUUID();
const concept = (id: string, mergedIntoConceptId: string | null = null) => ({
  id,
  mapId,
  label: "TEST-ONLY concept",
  positionX: 10,
  positionY: 20,
  mergedIntoConceptId,
  provenance: [],
});
const initial: MapHistorySnapshot = {
  snapshotVersion: 1,
  mapId,
  mapType: "INTEGRATION",
  basedOnMapId: null,
  kitDefinitionId: null,
  concepts: [concept(a), concept(b)],
  links: [],
};
const merged: MapHistorySnapshot = {
  ...initial,
  concepts: [
    concept(a, m),
    concept(b, m),
    {
      ...concept(m),
      provenance: [a, b].map((sourceConceptId) => ({
        id: randomUUID(),
        targetConceptId: m,
        sourceConceptId,
        relationType: "MERGED_FROM",
        createdAt: "2026-11-06T00:00:00.000Z",
      })),
    },
  ],
};
const operation: HistoryOperation = {
  id: randomUUID(),
  mapId,
  sequenceNumber: "1",
  operationType: "MERGE_CONCEPT",
  targetType: "CONCEPT",
  targetId: m,
  before: initial,
  after: merged,
  relatedOperationLogId: null,
  historyFormat: "V5",
};
const current = {
  ...merged,
  concepts: [
    ...merged.concepts,
    { ...concept(extra), label: "TEST-ONLY unrelated later edit" },
  ],
};
const desired = releaseMerge(initial, [operation], current, m);
assert.deepEqual(desired.concepts, [...initial.concepts, current.concepts[3]]);
assert.throws(
  () => releaseMerge(merged, [], current, m),
  MergeReleaseUnavailableError,
);
assert.throws(
  () =>
    releaseMerge(
      initial,
      [operation, { ...operation, id: randomUUID(), sequenceNumber: "2" }],
      current,
      m,
    ),
  MergeReleaseUnavailableError,
);
assert.throws(
  () => releaseMerge(initial, [{ ...operation, before: null }], current, m),
  MergeReleaseUnavailableError,
);
assert.throws(
  () =>
    releaseMerge(
      initial,
      [operation],
      {
        ...current,
        concepts: current.concepts.map((c) =>
          c.id === m ? { ...c, mergedIntoConceptId: extra } : c,
        ),
      },
      m,
    ),
  MergeReleaseUnavailableError,
);
console.log(
  "Synthetic Merge release planner: local change, missing/ambiguous snapshots and inactive source refusal PASS",
);

const c = randomUUID(), n = randomUUID();
const makeLink = (sourceConceptId: string, targetConceptId: string, label: string): HistoryLink => ({
  id: randomUUID(), mapId, sourceConceptId, targetConceptId, label,
  labelPositionX: 123, labelPositionY: -7, provenance: [],
});
const original = makeLink(a, extra, "元の関係語");
const reverse = makeLink(extra, b, "逆向き");
const base = { ...initial, concepts: [...initial.concepts, concept(c), concept(extra)], links: [original, reverse] };
const afterInner = { ...merged, concepts: [...merged.concepts, concept(c), concept(extra)],
  links: [{ ...original, sourceConceptId: m }, { ...reverse, targetConceptId: m }] };
const innerOperation = { ...operation, before: base, after: afterInner };
const added = makeLink(m, extra, "追加した関係語");
added.provenance.push({ id: randomUUID(), sourceLinkId: randomUUID(), targetLinkId: added.id,
  relationType: "CLONED_FROM", createdAt: "2026-11-06T00:00:00.000Z" });
const live = { ...afterInner, concepts: afterInner.concepts.map((item) => item.id === extra ? { ...item, label: "無関係な後続編集" } : item),
  links: [...afterInner.links, added] };
const laterEdit: HistoryOperation = { ...operation, id: randomUUID(), sequenceNumber: "2",
  operationType: "MAP_SAVE", targetType: "MAP", targetId: mapId, before: afterInner, after: live };
const operations = [innerOperation, laterEdit];
const beforePlanning = structuredClone(live);
const { preview } = planMergeRelease(base, operations, live, m);
assert.deepEqual(preview.choices.map(({ linkId, end }) => [linkId, end]), [[added.id, "source"]]);
const select = { revision: preview.revision, assignments: [{ linkId: added.id, end: "source", conceptId: b }] };
const split = releaseMerge(base, operations, live, m, select);
assert.deepEqual(live, beforePlanning, "preview, cancellation and confirmation planning never mutate inputs");
assert.deepEqual(split.links, [original, reverse, { ...added, sourceConceptId: b }]);
assert.deepEqual(split.concepts.find(({ id }) => id === extra), live.concepts.find(({ id }) => id === extra));

const editedForR05 = {
  ...live, links: live.links.map((link) => link.id === original.id ? { ...link, label: "R05 edit" } : link),
};
const r05Split = releaseR05Merge(base, operations, editedForR05, m);
assert.deepEqual(r05Split.links, [original, reverse], "R05 retains its existing release contract");
assert.deepEqual(r05Split.concepts, split.concepts);
for (const invalid of [undefined, { ...select, revision: "stale" }, { ...select, assignments: [] },
  { ...select, assignments: [{ ...select.assignments[0], conceptId: extra }] }]) {
  assert.throws(() => releaseMerge(base, operations, live, m, invalid), MergeReleaseUnavailableError);
}
for (const links of [
  live.links.filter(({ id }) => id !== original.id),
  live.links.map((link) => link.id === original.id ? { ...link, label: "変更済み" } : link),
  live.links.map((link) => link.id === original.id ? { ...link, labelPositionY: 77 } : link),
  live.links.map((link) => link.id === original.id ? { ...link, sourceConceptId: extra } : link),
]) assert.throws(() => planMergeRelease(base, operations, { ...live, links }, m), MergeReleaseUnavailableError);
const outer = {
  ...live,
  concepts: [...live.concepts.map((item) => item.id === m || item.id === c ? { ...item, mergedIntoConceptId: n } : item),
    { ...concept(n), provenance: [m, c].map((sourceConceptId) => ({
      id: randomUUID(), targetConceptId: n, sourceConceptId, relationType: "MERGED_FROM", createdAt: "2026-11-06T00:00:00.000Z",
    })) }],
  links: live.links.map((link) => ({ ...link, sourceConceptId: link.sourceConceptId === m ? n : link.sourceConceptId,
    targetConceptId: link.targetConceptId === m ? n : link.targetConceptId })),
};
const outerOperation = { ...operation, id: randomUUID(), sequenceNumber: "3", targetId: n, before: live, after: outer };
const splitOuter = releaseMerge(base, [...operations, outerOperation], outer, n);
assert.ok(historySnapshotsEqual(splitOuter, live), "outer release restores inner merge and the unrelated graph");
const releaseEvent: HistoryOperation = { ...outerOperation, id: randomUUID(), sequenceNumber: "4",
  operationType: "DELETE_CONCEPT", before: outer, after: splitOuter };
const undoEvent: HistoryOperation = { ...releaseEvent, id: randomUUID(), sequenceNumber: "5", operationType: "UNDO",
  targetType: "MAP", targetId: mapId, relatedOperationLogId: releaseEvent.id, before: splitOuter, after: outer };
const redoEvent: HistoryOperation = { ...undoEvent, id: randomUUID(), sequenceNumber: "6", operationType: "REDO",
  before: outer, after: splitOuter };
const sequence = [...operations, outerOperation, releaseEvent, undoEvent, redoEvent];
for (const [step, want] of [[4, splitOuter], [5, outer], [6, splitOuter]] as const) {
  const replay = replayMapAt(base, sequence, step);
  assert.ok(replay.status === "REPLAYABLE", JSON.stringify(replay));
  assert.ok(historySnapshotsEqual(replay.state, want));
}
console.log("Merge release: assigned link, direction, coordinates, provenance, stale/invalid selection, edits/deletions, nesting and V5 undo/redo replay PASS");
