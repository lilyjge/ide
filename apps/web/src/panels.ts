export const defaultPanelSizes = {
  left: 222,
  right: 335,
  source: 320,
  summary: 44,
  components: 240,
  files: 160,
  relationships: 180,
};
export type PanelSizes = typeof defaultPanelSizes;
export function clampPanelSize(value: number, min: number, max: number) {
  return Math.round(Math.max(min, Math.min(Math.max(min, max), value)));
}
export function readPanelSizes(value: string | null): PanelSizes {
  try {
    const saved = JSON.parse(value ?? "null");
    return Object.fromEntries(
      Object.entries(defaultPanelSizes).map(([key, fallback]) => [
        key,
        typeof saved?.[key] === "number" && Number.isFinite(saved[key])
          ? clampPanelSize(saved[key], 40, 2000)
          : fallback,
      ]),
    ) as PanelSizes;
  } catch {
    return { ...defaultPanelSizes };
  }
}
