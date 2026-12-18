export type IntegrationKitDisplayMode = "kb_and_kit" | "kit_only";
export type IntegrationNodeColorMode = "by_origin" | "uniform";

export type IntegrationDisplaySettings = {
  integrationKitDisplayMode: IntegrationKitDisplayMode;
  integrationNodeColorMode: IntegrationNodeColorMode;
};

export type IntegrationDisplaySettingsFields = {
  [K in keyof IntegrationDisplaySettings]?: IntegrationDisplaySettings[K] | null;
};

export const defaultIntegrationDisplaySettings: IntegrationDisplaySettings = {
  integrationKitDisplayMode: "kb_and_kit",
  integrationNodeColorMode: "uniform",
};

export const integrationKitDisplayLabels: Record<IntegrationKitDisplayMode, string> = {
  kb_and_kit: "KBマップとキットを切り替え",
  kit_only: "キットのみ",
};

export const integrationNodeColorLabels: Record<IntegrationNodeColorMode, string> = {
  by_origin: "KB由来のノードを色分けする",
  uniform: "すべて同じ色で表示する",
};

export const integrationDisplayInvalidMessage =
  "統合マップの設定に不整合があるため、この実施を開始できません。";

export function readIntegrationDisplaySettings({
  integrationKitDisplayMode,
  integrationNodeColorMode,
}: IntegrationDisplaySettingsFields): IntegrationDisplaySettings | null {
  if ((integrationKitDisplayMode === undefined && integrationNodeColorMode === undefined) ||
      (integrationKitDisplayMode === null && integrationNodeColorMode === null)) {
    return null;
  }
  if ((integrationKitDisplayMode === "kb_and_kit" || integrationKitDisplayMode === "kit_only") &&
      (integrationNodeColorMode === "by_origin" || integrationNodeColorMode === "uniform")) {
    return { integrationKitDisplayMode, integrationNodeColorMode };
  }
  throw new Error("Invalid integration display settings");
}
