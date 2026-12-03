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
