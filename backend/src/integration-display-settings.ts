export type IntegrationKitDisplayMode = "kb_and_kit" | "kit_only";
export type IntegrationNodeColorMode = "by_origin" | "uniform";

export type IntegrationDisplaySettings =
  | { integrationKitDisplayMode: null; integrationNodeColorMode: null }
  | {
      integrationKitDisplayMode: IntegrationKitDisplayMode;
      integrationNodeColorMode: IntegrationNodeColorMode;
    };

export function integrationDisplaySettingsWritesEnabled() {
  return process.env.STAGE1_INTEGRATION_DISPLAY_SETTINGS_WRITES === "1";
}

export function readStoredIntegrationDisplaySettings(kit: unknown, color: unknown): IntegrationDisplaySettings | undefined {
  if (kit === null && color === null)
    return { integrationKitDisplayMode: null, integrationNodeColorMode: null };
  if ((kit === "kb_and_kit" || kit === "kit_only") && (color === "by_origin" || color === "uniform"))
    return { integrationKitDisplayMode: kit, integrationNodeColorMode: color };
  return undefined;
}
