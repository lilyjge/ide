import { expect, it } from "vitest";
import type { GraphNode } from "@arch/core";
import {
  componentContents,
  componentSize,
} from "../../apps/web/src/component-size";

it("counts nested declarations once per ancestor and caps their visual size", () => {
  const nodes = Object.fromEntries(
    [
      { id: "folder" },
      { id: "file", parentId: "folder" },
      { id: "class", parentId: "file" },
      { id: "method", parentId: "class" },
      { id: "other-file", parentId: "folder" },
    ].map((node) => [node.id, node as GraphNode]),
  );
  const counts = componentContents({ nodes });
  expect(counts.get("folder")).toBe(4);
  expect(counts.get("file")).toBe(2);
  expect(counts.get("method") ?? 0).toBe(0);
  expect(componentSize(4, 0, 8).width).toBeGreaterThan(
    componentSize(2, 0, 8).width,
  );
  expect(componentSize(2, 0, 8).width).toBeGreaterThan(
    componentSize(0, 0, 8).width,
  );
  expect(componentSize(1_000_000, 0, 8)).toEqual({ width: 320, height: 184 });
  expect(componentSize(0, 0, 8)).toEqual({ width: 240, height: 140 });
});

it("keeps equal siblings equal and tapers near the endpoints", () => {
  expect(componentSize(5, 5, 5)).toEqual({ width: 280, height: 162 });
  expect(componentSize(0, 0, 0)).toEqual({ width: 240, height: 140 });
  expect(componentSize(100, 0, 100).width).toBe(320);
  expect(componentSize(99, 0, 100).width).toBe(320);
  expect(componentSize(-2, 0, 100).width).toBe(240);
});
