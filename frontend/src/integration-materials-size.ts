export const materialsMinWidth = 25;
export const materialsWidthStep = 8;
export const materialsMaxSize = 4;

export function clampMaterialsSize(size: number) {
  return Math.round(Math.max(0, Math.min(materialsMaxSize, size)) * 1000) / 1000;
}

export function materialsWidthPercent(size: number) {
  return materialsMinWidth + size * materialsWidthStep;
}
