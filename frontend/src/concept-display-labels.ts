export function buildDuplicateConceptDisplayLabels(
  concepts: readonly { id: string; label: string; createdAt: string }[],
): ReadonlyMap<string, string> {
  const byLabel = new Map<
    string,
    Array<{ id: string; label: string; createdAt: string }>
  >();
  for (const concept of concepts) {
    const group = byLabel.get(concept.label) ?? [];
    group.push(concept);
    byLabel.set(concept.label, group);
  }

  const displayLabels = new Map<string, string>();
  for (const group of byLabel.values()) {
    if (group.length < 2 || !group[0]?.label.trim()) continue;
    const ordered = [...group].sort((left, right) => {
      if (left.createdAt !== right.createdAt)
        return left.createdAt < right.createdAt ? -1 : 1;
      if (left.id !== right.id) return left.id < right.id ? -1 : 1;
      return 0;
    });
    ordered.forEach((concept, index) => {
      displayLabels.set(concept.id, `${concept.label} (${index + 1})`);
    });
  }
  return displayLabels;
}

const conceptLabelSegmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("ja", { granularity: "grapheme" })
  : undefined;

/** Font size for the rendered label, including any duplicate-name suffix. */
export function conceptLabelFontSize(displayLabel: string): number {
  if (!conceptLabelSegmenter || !displayLabel) return 18;

  // Counts beyond the last boundary cannot affect the result.
  let length = 0;
  const segments = conceptLabelSegmenter.segment(displayLabel)[Symbol.iterator]();
  while (!segments.next().done) {
    if (++length > 15) return 16;
  }
  if (length <= 3) return 22;
  if (length <= 6) return 21;
  if (length <= 10) return 20;
  return 18;
}
