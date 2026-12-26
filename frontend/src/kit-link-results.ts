export function readKitLinkResults(payload: unknown, linkIds: readonly string[]) {
  if (!payload || typeof payload !== "object" || !("linkResults" in payload) ||
    !Array.isArray(payload.linkResults) || payload.linkResults.length !== linkIds.length) return null;
  const expected = new Set(linkIds);
  const results = new Map<string, boolean>();
  for (const entry of payload.linkResults) {
    if (!entry || typeof entry !== "object" || Object.keys(entry).length !== 2 ||
      typeof entry.linkId !== "string" || typeof entry.matched !== "boolean" ||
      !expected.delete(entry.linkId)) return null;
    results.set(entry.linkId, entry.matched);
  }
  return results;
}

export const kitLinkHintLabels = {
  source: "始点が合っています",
  target: "終点が合っています",
  reversed: "向きが逆です",
} as const;
export type KitLinkHint = keyof typeof kitLinkHintLabels;

export function readKitLinkHints(payload: unknown, results?: ReadonlyMap<string, boolean> | null) {
  if (!results || !payload || typeof payload !== "object" || !("linkHints" in payload) ||
    !Array.isArray(payload.linkHints)) return undefined;
  const hints = new Map<string, KitLinkHint>();
  for (const hint of payload.linkHints) {
    if (!hint || typeof hint !== "object" || typeof hint.linkId !== "string" ||
      results.get(hint.linkId) !== false || hints.has(hint.linkId) ||
      (hint.kind !== "source" && hint.kind !== "target" && hint.kind !== "reversed")) return undefined;
    hints.set(hint.linkId, hint.kind);
  }
  return hints;
}
