import { expect, it } from "vitest";
import {
  clampPanelSize,
  defaultPanelSizes,
  readPanelSizes,
} from "../../apps/web/src/panels";
it("keeps saved pane sizes valid and tolerates missing or corrupt storage", () => {
  expect(readPanelSizes(null)).toEqual(defaultPanelSizes);
  expect(readPanelSizes("{")).toEqual(defaultPanelSizes);
  expect(
    readPanelSizes(
      JSON.stringify({ left: 300, right: "wide", source: null, summary: 60 }),
    ),
  ).toEqual({ ...defaultPanelSizes, left: 300, summary: 60 });
});
it("clamps resize requests without losing the minimum accessible pane", () => {
  expect(clampPanelSize(800, 220, 350)).toBe(350);
  expect(clampPanelSize(-100, 120, 500)).toBe(120);
  expect(clampPanelSize(320, 220, 100)).toBe(220);
});
