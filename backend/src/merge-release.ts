import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  replayMapAt,
  type HistoryLink,
  type HistoryOperation,
  type MapHistorySnapshot,
} from "./map-history.js";
import { validateMapStateV5 } from "./research-event-map-v5.js";

export class MergeReleaseUnavailableError extends Error {}

function readMergeLineage(
  initial: MapHistorySnapshot,
  operations: HistoryOperation[],
  current: MapHistorySnapshot,
  targetId: string,
) {
  const fail = (): never => {
    throw new MergeReleaseUnavailableError();
  };
  const matches = operations
    .filter((operation) => operation.operationType === "MERGE_CONCEPT" && operation.targetId === targetId);
  if (matches.length !== 1) return fail();
  const merge = matches[0]!;
  const index = Number(merge.sequenceNumber) - 1;
  if (!Number.isSafeInteger(index) || index < 0) return fail();
  const before = replayMapAt(initial, operations, index);
  const after = replayMapAt(initial, operations, index + 1);
  if (before.status !== "REPLAYABLE" || after.status !== "REPLAYABLE")
    return fail();
  const sources = after.state.concepts.filter(
    (c) => c.mergedIntoConceptId === targetId,
  );
  const sourceIds = new Set(sources.map((c) => c.id));
  const originals = before.state.concepts.filter((c) => sourceIds.has(c.id));
  const target = current.concepts.find((c) => c.id === targetId);
  if (
    !target ||
    target.mergedIntoConceptId !== null ||
    sources.length !== 2 ||
    originals.length !== 2 ||
    originals.some((c) => c.mergedIntoConceptId !== null)
  )
    return fail();
  const actualSources = current.concepts.filter(
    (c) => c.mergedIntoConceptId === targetId,
  );
  if (
    actualSources.length !== 2 ||
    actualSources.some((c) => !sourceIds.has(c.id))
  )
    return fail();
  const provenanceSources = target.provenance.filter(
    (p) => p.relationType === "MERGED_FROM",
  );
  if (
    provenanceSources.length !== 2 ||
    provenanceSources.some((p) => !sourceIds.has(p.sourceConceptId))
  )
    return fail();
  return { merge, before: before.state, after: after.state, originals, sourceIds, actualSources };
}

/** A local inverse of the generating Merge, never a rollback of the whole Map. */
export function planMergeRelease(
  initial: MapHistorySnapshot,
  operations: HistoryOperation[],
  current: MapHistorySnapshot,
  targetId: string,
) {
  const { merge, before, after, originals, sourceIds, actualSources } = readMergeLineage(initial, operations, current, targetId);
  const fail = (): never => { throw new MergeReleaseUnavailableError(); };
  if (actualSources.some((concept) => !isDeepStrictEqual(
    { ...concept, mergedIntoConceptId: null }, originals.find(({ id }) => id === concept.id),
  ))) return fail();

  const incident = (link: HistoryLink, ids: ReadonlySet<string>) =>
    ids.has(link.sourceConceptId) || ids.has(link.targetConceptId);
  const targetIds = new Set([targetId]);
  const originalLinks = before.links.filter((link) => incident(link, sourceIds));
  const linksBefore = new Set(before.links.map((link) => link.id));
  const linksAfter = new Map(after.links.map((link) => [link.id, link]));
  const currentLinks = new Map(current.links.map((link) => [link.id, link]));
  const remap = (id: string) => sourceIds.has(id) ? targetId : id;
  const normalized = (link: HistoryLink) => ({
    ...link,
    labelPositionX: link.labelPositionX ?? null,
    labelPositionY: link.labelPositionY ?? null,
    provenance: [...link.provenance].sort((a, b) => a.id.localeCompare(b.id)),
  });
  const restored = new Map<string, HistoryLink>();
  for (const original of originalLinks) {
    const expected = {
      ...original,
      sourceConceptId: remap(original.sourceConceptId),
      targetConceptId: remap(original.targetConceptId),
    };
    const afterLink = linksAfter.get(original.id);
    const live = currentLinks.get(original.id);
    // Missing, edited or reconnected pre-merge links need a separate policy.
    if (!afterLink || !live ||
        !isDeepStrictEqual(normalized(afterLink), normalized(expected)) ||
        !isDeepStrictEqual(normalized(live), normalized(expected))) return fail();
    restored.set(original.id, { ...live, sourceConceptId: original.sourceConceptId, targetConceptId: original.targetConceptId });
  }
  const chosenLinks = current.links.filter((link) => incident(link, targetIds) && !restored.has(link.id));
  if (chosenLinks.some((link) => linksBefore.has(link.id) || linksAfter.has(link.id))) return fail();
  const choices = chosenLinks.flatMap((link) =>
    (["source", "target"] as const)
      .filter((end) => (end === "source" ? link.sourceConceptId : link.targetConceptId) === targetId)
      .map((end) => ({
        linkId: link.id, end, label: link.label,
        sourceConceptId: link.sourceConceptId, targetConceptId: link.targetConceptId,
      })),
  );
  return {
    preview: {
      revision: createHash("sha256").update(JSON.stringify([merge.id, operations.at(-1)?.id, current])).digest("hex"),
      sources: originals.map(({ id, label }) => ({ id, label })),
      choices,
    },
    restored,
    originals,
    sourceIds,
  };
}

export function releaseMerge(
  initial: MapHistorySnapshot,
  operations: HistoryOperation[],
  current: MapHistorySnapshot,
  targetId: string,
  selection?: unknown,
) {
  const { preview, restored, originals, sourceIds } = planMergeRelease(initial, operations, current, targetId);
  const fail = (): never => { throw new MergeReleaseUnavailableError(); };
  const assignments = new Map<string, string>();
  if (selection !== undefined) {
    if (!selection || typeof selection !== "object" || !("revision" in selection) ||
      selection.revision !== preview.revision || !("assignments" in selection) ||
      !Array.isArray(selection.assignments) || selection.assignments.length !== preview.choices.length) return fail();
    const expected = new Set(preview.choices.map(({ linkId, end }) => linkId + "/" + end));
    for (const choice of selection.assignments) {
      if (!choice || typeof choice !== "object" || typeof choice.linkId !== "string" ||
        (choice.end !== "source" && choice.end !== "target") ||
        !sourceIds.has(choice.conceptId)) return fail();
      const key = choice.linkId + "/" + choice.end;
      if (!expected.delete(key)) return fail();
      assignments.set(key, choice.conceptId);
    }
  } else if (preview.choices.length) return fail();

  const desired = {
    ...current,
    concepts: current.concepts.filter((c) => c.id !== targetId)
      .map((c) => originals.find((original) => original.id === c.id) ?? c),
    links: current.links.map((link) => restored.get(link.id) ?? {
      ...link,
      sourceConceptId: assignments.get(link.id + "/source") ?? link.sourceConceptId,
      targetConceptId: assignments.get(link.id + "/target") ?? link.targetConceptId,
    }),
  };
  if (
    !validateMapStateV5(desired, current.mapId) ||
    desired.concepts.some((c) => c.provenance.some((p) => p.sourceConceptId === targetId)) ||
    desired.links.some((l) => l.sourceConceptId === targetId || l.targetConceptId === targetId)
  ) return fail();
  return desired;
}

// R05 has its own operation contract and no endpoint-assignment payload.
export function releaseR05Merge(
  initial: MapHistorySnapshot,
  operations: HistoryOperation[],
  current: MapHistorySnapshot,
  targetId: string,
) {
  const { before, originals, sourceIds } = readMergeLineage(initial, operations, current, targetId);
  const restoredLinks = before.links.filter(({ sourceConceptId, targetConceptId }) =>
    sourceIds.has(sourceConceptId) || sourceIds.has(targetConceptId));
  const restoredIds = new Set(restoredLinks.map(({ id }) => id));
  const desired = {
    ...current,
    concepts: current.concepts.filter(({ id }) => id !== targetId)
      .map((concept) => originals.find(({ id }) => id === concept.id) ?? concept),
    links: [...current.links.filter((link) => link.sourceConceptId !== targetId &&
      link.targetConceptId !== targetId && !restoredIds.has(link.id)), ...restoredLinks],
  };
  const remainingLinkIds = new Set(desired.links.map(({ id }) => id));
  const currentLinkIds = new Set(current.links.map(({ id }) => id));
  if (
    !validateMapStateV5(desired, current.mapId) ||
    desired.concepts.some((concept) => concept.provenance.some(({ sourceConceptId }) => sourceConceptId === targetId)) ||
    desired.links.some((link) => link.provenance.some(({ sourceLinkId }) =>
      currentLinkIds.has(sourceLinkId) && !remainingLinkIds.has(sourceLinkId)))
  ) throw new MergeReleaseUnavailableError();
  return desired;
}
