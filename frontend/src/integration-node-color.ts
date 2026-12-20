import type { IntegrationNodeColorMode } from "./integration-display-settings";

export function usesMergedConceptColor(
  mapType: string | undefined,
  mode: IntegrationNodeColorMode | null | undefined,
  isMergeResult: boolean | undefined,
): boolean {
  return mapType === "INTEGRATION" && mode === "by_origin" && isMergeResult === true;
}

export function usesKbOriginColor(
  mapType: string | undefined,
  mode: IntegrationNodeColorMode | null | undefined,
  hasKbKitOrigin: boolean | undefined,
): boolean {
  return mapType === "INTEGRATION" && mode === "by_origin" && hasKbKitOrigin === true;
}
