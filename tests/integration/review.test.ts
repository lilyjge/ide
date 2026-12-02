import { expect, it } from "vitest";
import { analyzeSnapshot } from "@arch/analyzer-typescript";
import { compareGraphs, type SourceSnapshot } from "@arch/core";
import { changedGraph, shortRef } from "../../apps/web/src/review";
it("reviews changed declarations with folder context while preserving the full comparison", () => {
  const snapshot = (id: string, changed: string) =>
    ({
      id,
      configPath: undefined,
      dependencyFingerprint: "deps",
      files: {
        "src/changed.ts": { hash: id, mode: 33188, content: changed },
        "src/untouched.ts": {
          hash: "same",
          mode: 33188,
          content: "export function untouched() {return 1;}",
        },
      },
      warnings: [],
    }) as unknown as SourceSnapshot;
  const before = analyzeSnapshot(
    "/repo",
    snapshot("before", "export function changed() {return 1;}"),
    "review",
  );
  const after = analyzeSnapshot(
    "/repo",
    snapshot("after", "export function changed() {return 2;}"),
    "review",
  );
  const diff = compareGraphs(before, after),
    map = changedGraph(diff);
  expect(Object.values(map.nodes).some((node) => node.name === "changed")).toBe(
    true,
  );
  expect(Object.values(map.nodes).some((node) => node.name === "src")).toBe(
    true,
  );
  expect(
    Object.values(map.nodes).some((node) => node.name === "untouched"),
  ).toBe(false);
  expect(
    Object.values(diff.graph.nodes).some((node) => node.name === "untouched"),
  ).toBe(true);
  for (const edge of Object.values(map.edges)) {
    expect(map.nodes[edge.from]).toBeTruthy();
    if (edge.to) expect(map.nodes[edge.to]).toBeTruthy();
  }
});
it("shows readable commit endpoints while retaining branch names", () => {
  expect(shortRef("a".repeat(40))).toBe("aaaaaaaa");
  expect(shortRef("origin/develop")).toBe("origin/develop");
});
