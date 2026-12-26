import type { MergeReleasePreview, MergeReleaseSelection } from "./MergeReleaseDialog";
import type { IntegrationPracticeProgress, PracticeLink } from "./practice-progress";

function linkAttributes(link: PracticeLink) {
  return [
    link.id, link.mapId, link.sourceConceptId, link.targetConceptId, link.label,
    link.labelPositionX ?? null, link.labelPositionY ?? null, link.kitLinkItemId ?? null,
  ];
}

export function planPracticeMergeRelease(progress: IntegrationPracticeProgress, targetId: string) {
  const fail = (): never => {
    throw new Error("マージ前の接続先またはリンクの変更を確認できないため、解除できません。");
  };
  const record = progress.mergeHistory?.find((item) => item.targetId === targetId);
  const target = progress.concepts.find((concept) => concept.id === targetId);
  if (!record || !target?.isMergeResult || progress.submitted) return fail();
  const sourceIds = new Set(record.sources.map(({ id }) => id));
  if (target.mergedSourceIds?.length !== 2 || target.mergedSourceIds.some((id) => !sourceIds.has(id)) ||
    progress.concepts.some(({ id }) => sourceIds.has(id))) return fail();

  const links = progress.links ?? [];
  const current = new Map(links.map((link) => [link.id, link]));
  const restored = new Map<string, PracticeLink>();
  const remap = (id: string) => sourceIds.has(id) ? targetId : id;
  for (const original of record.originalLinks) {
    const live = current.get(original.id);
    const expected = {
      ...original, sourceConceptId: remap(original.sourceConceptId), targetConceptId: remap(original.targetConceptId),
    };
    if (!live || JSON.stringify(linkAttributes(live)) !== JSON.stringify(linkAttributes(expected))) return fail();
    restored.set(original.id, { ...live, sourceConceptId: original.sourceConceptId, targetConceptId: original.targetConceptId });
  }
  const added = links.filter((link) => !restored.has(link.id) &&
    (link.sourceConceptId === targetId || link.targetConceptId === targetId));
  const old = new Set(record.originalLinkIds);
  if (added.some((link) => old.has(link.id))) return fail();
  const preview: MergeReleasePreview = {
    revision: record.targetId,
    sources: record.sources.map(({ id, label }) => ({ id, label })),
    choices: added.flatMap((link) =>
      (["source", "target"] as const)
        .filter((end) => (end === "source" ? link.sourceConceptId : link.targetConceptId) === targetId)
        .map((end) => ({
          linkId: link.id, end, label: link.label,
          sourceConceptId: link.sourceConceptId, targetConceptId: link.targetConceptId,
        })),
    ),
  };
  function release(selection: MergeReleaseSelection): IntegrationPracticeProgress {
    if (selection.revision !== preview.revision || selection.assignments.length !== preview.choices.length) return fail();
    const assignments = new Map(selection.assignments.map(({ linkId, end, conceptId }) => [linkId + "/" + end, conceptId]));
    for (const { linkId, end } of preview.choices) {
      const target = assignments.get(linkId + "/" + end);
      if (!target || !sourceIds.has(target)) return fail();
    }
    const concepts = [...progress.concepts.filter(({ id }) => id !== targetId), ...record!.sources];
    const validIds = new Set(concepts.map(({ id }) => id));
    const nextLinks = links.map((link) => restored.get(link.id) ?? {
      ...link,
      sourceConceptId: assignments.get(link.id + "/source") ?? link.sourceConceptId,
      targetConceptId: assignments.get(link.id + "/target") ?? link.targetConceptId,
    });
    if (nextLinks.some((link) => !validIds.has(link.sourceConceptId) || !validIds.has(link.targetConceptId))) return fail();
    return {
      ...progress,
      concepts,
      links: nextLinks,
      mergeHistory: progress.mergeHistory!.filter((item) => item.targetId !== targetId),
      completed: concepts.some((concept) => concept.isMergeResult)
        ? progress.completed : progress.completed.filter((task) => task !== "merge"),
    };
  }
  return { preview, release };
}
