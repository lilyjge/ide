import { it, expect } from "vitest";
import { preserveDisclosureLayout } from "../../apps/web/src/layout.ts";
it("anchors a disclosed group and moves only intersecting siblings", () => {
  const before = [
    { id: "group", position: { x: 50, y: 70 }, width: 240, height: 140 },
    { id: "near", position: { x: 400, y: 70 }, width: 240, height: 140 },
    { id: "far", position: { x: 50, y: 1000 }, width: 240, height: 140 },
  ];
  const next = [
    ...before.map((n) => ({ ...n, position: { x: 0, y: 0 } })),
    {
      id: "child",
      parentId: "group",
      position: { x: 24, y: 100 },
      width: 520,
      height: 140,
    },
  ];
  const result = preserveDisclosureLayout(next, before, new Set(["group"]));
  expect(result.find((n) => n.id === "group")?.position).toEqual({
    x: 50,
    y: 70,
  });
  expect(result.find((n) => n.id === "far")?.position).toEqual({
    x: 50,
    y: 1000,
  });
  expect(result.find((n) => n.id === "near")!.position.x).toBeGreaterThan(600);
  expect(before[1].position.x).toBe(400);
});
it("collapsing does not restore old sibling positions or change a parent anchor", () => {
  const before = [
    { id: "group", position: { x: 70, y: 90 }, width: 600, height: 300 },
    { id: "other", position: { x: 900, y: 90 }, width: 240, height: 140 },
  ];
  const result = preserveDisclosureLayout(
    before.map((node) => ({
      ...node,
      position: { x: 0, y: 0 },
      width: 240,
      height: 140,
    })),
    before,
    new Set(["group"]),
  );
  expect(result.map((node) => node.position)).toEqual(
    before.map((node) => node.position),
  );
  expect(result[0].width).toBe(240);
});
