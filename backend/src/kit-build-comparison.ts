type Concept = { id: string; label: string };
type Link = Concept & { sourceConceptId: string; targetConceptId: string };
type Provenance = { targetId: string; sourceId: string };

type Graph = {
  concepts: readonly Concept[];
  links: readonly Link[];
};

// Graphs contain active concepts from their respective maps. Provenance
// lists contain only CLONED_FROM concepts and RECONSTRUCTED_FROM links.
export type KitBuildComparisonInput = {
  kitDefinitionId: string | null;
  goal: Graph;
  assignedConceptIds: readonly string[];
  assignedLinkIds: readonly string[];
  built: Graph & {
    conceptProvenance: readonly Provenance[];
    linkProvenance: readonly Provenance[];
  };
};

function sourcesByTarget(rows: readonly Provenance[]) {
  const index = new Map<string, Set<string>>();
  for (const { targetId, sourceId } of rows) {
    let sources = index.get(targetId);
    if (!sources) {
      sources = new Set();
      index.set(targetId, sources);
    }
    sources.add(sourceId);
  }
  return index;
}

function activeLinks(graph: Graph) {
  const concepts = new Set(graph.concepts.map(({ id }) => id));
  return graph.links.filter(
    ({ sourceConceptId, targetConceptId }) =>
      concepts.has(sourceConceptId) && concepts.has(targetConceptId),
  );
}

export function compareKitBuild({
  kitDefinitionId,
  goal,
  assignedConceptIds,
  assignedLinkIds,
  built,
}: KitBuildComparisonInput, includeLinkHints = false) {
  const goalLinks = activeLinks(goal);
  const builtLinks = activeLinks(built);
  const conceptSources = sourcesByTarget(built.conceptProvenance);
  const linkSources = sourcesByTarget(built.linkProvenance);
  const assignedConcepts = new Set(assignedConceptIds);
  const assignedLinks = new Set(assignedLinkIds);
  const coveredConcepts = goal.concepts.filter(({ id }) =>
    assignedConcepts.has(id),
  );
  const coveredLinks = goalLinks.filter(({ id }) => assignedLinks.has(id));

  const matchedConcepts = coveredConcepts.filter((expected) =>
    built.concepts.some(
      (actual) =>
        actual.label === expected.label &&
        conceptSources.get(actual.id)?.has(expected.id),
    ),
  ).length;
  const matchedBuiltLinks = new Set<string>();
  const matchedGoalLinks = new Set<string>();
  const matchedLinks = coveredLinks.filter((expected) => {
    let matched = false;
    for (const actual of builtLinks) {
      if (
        actual.label === expected.label &&
        linkSources.get(actual.id)?.has(expected.id) &&
        conceptSources
          .get(actual.sourceConceptId)
          ?.has(expected.sourceConceptId) &&
        conceptSources
          .get(actual.targetConceptId)
          ?.has(expected.targetConceptId)
      ) {
        matched = true;
        matchedBuiltLinks.add(actual.id);
      }
    }
    if (matched) matchedGoalLinks.add(expected.id);
    return matched;
  }).length;

  const concepts = { matched: matchedConcepts, total: goal.concepts.length };
  const relations = { matched: matchedLinks, total: goalLinks.length };
  const conceptsMatch =
    concepts.total > 0 &&
    concepts.total === concepts.matched &&
    concepts.total === built.concepts.length;
  const relationsMatch =
    relations.total === relations.matched &&
    relations.total === builtLinks.length;
  const configurationComplete =
    kitDefinitionId !== null &&
    concepts.total > 0 &&
    concepts.total === assignedConceptIds.length &&
    concepts.total === coveredConcepts.length &&
    relations.total === assignedLinkIds.length &&
    relations.total === coveredLinks.length;

  const goalLabels = new Map(goal.concepts.map(({ id, label }) => [id, label]));
  const missingPairs = coveredLinks.filter(({ id }) => !matchedGoalLinks.has(id)).map((link) => ({
    from: goalLabels.get(link.sourceConceptId)!,
    to: goalLabels.get(link.targetConceptId)!,
  }));

  // Require an unambiguous assigned relation and unambiguous concept provenance.
  // Labels are never used to identify the expected endpoints.
  const linkHints = includeLinkHints && configurationComplete ? builtLinks.flatMap<{ linkId: string; kind: "source" | "target" | "reversed" }>((link) => {
    if (matchedBuiltLinks.has(link.id)) return [];
    const relationOrigins = linkSources.get(link.id);
    const sourceOrigins = conceptSources.get(link.sourceConceptId);
    const targetOrigins = conceptSources.get(link.targetConceptId);
    if (relationOrigins?.size !== 1 || sourceOrigins?.size !== 1 || targetOrigins?.size !== 1) return [];
    const expected = coveredLinks.find((candidate) => relationOrigins.has(candidate.id) && candidate.label === link.label);
    if (!expected) return [];
    const source = sourceOrigins.has(expected.sourceConceptId);
    const target = targetOrigins.has(expected.targetConceptId);
    if (source && target) return [];
    if (sourceOrigins.has(expected.targetConceptId) && targetOrigins.has(expected.sourceConceptId)) {
      return [{ linkId: link.id, kind: "reversed" as const }];
    }
    if (source || target) return [{ linkId: link.id, kind: source ? "source" as const : "target" as const }];
    return [];
  }) : undefined;

  return {
    ...(linkHints?.length ? { linkHints } : {}),
    missingPairs,
    configurationComplete,
    matched: configurationComplete && conceptsMatch && relationsMatch,
    concepts,
    relations,
    conceptsMatch,
    relationsMatch,
    linkResults: builtLinks.map(({ id }) => ({
      linkId: id,
      matched: matchedBuiltLinks.has(id),
    })),
  };
}
