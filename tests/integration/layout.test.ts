import { it, expect } from "vitest";
import {
  preserveDisclosureLayout,
  DisclosureLayout,
} from "../../apps/web/src/layout.ts";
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
it("restores displaced siblings when a group collapses", () => {
  const natural = [
    { id: "group", position: { x: 50, y: 70 }, width: 240, height: 140 },
    { id: "near", position: { x: 400, y: 70 }, width: 240, height: 140 },
    { id: "far", position: { x: 50, y: 1000 }, width: 240, height: 140 },
  ];
  const layout = new DisclosureLayout();
  layout.reset(natural);
  const expanded = layout.layout(
    [
      ...natural,
      {
        id: "child",
        parentId: "group",
        position: { x: 24, y: 100 },
        width: 520,
        height: 140,
      },
    ],
    new Set(["group"]),
  );
  expect(expanded.find((n) => n.id === "near")!.position.x).toBeGreaterThan(
    600,
  );
  const collapsed = layout.layout(
    natural.map((n) => ({ ...n, position: { x: 0, y: 0 } })),
    new Set(),
  );
  expect(collapsed).toEqual(natural);
});

it("restores nested and independently opened groups in either collapse order", () => {
  const natural = [
    { id: "a", position: { x: 0, y: 0 }, width: 240, height: 140 },
    { id: "b", position: { x: 330, y: 0 }, width: 240, height: 140 },
    { id: "c", position: { x: 660, y: 0 }, width: 240, height: 140 },
  ];
  const aChild = {
    id: "a-child",
    parentId: "a",
    position: { x: 24, y: 100 },
    width: 240,
    height: 140,
  };
  const bChild = {
    id: "b-child",
    parentId: "b",
    position: { x: 24, y: 100 },
    width: 520,
    height: 140,
  };
  const layout = new DisclosureLayout();
  layout.reset(natural);
  const onlyA = layout.layout([...natural, aChild], new Set(["a"]));
  layout.layout([...natural, aChild, bChild], new Set(["a", "b"]));
  layout.layout(
    [
      ...natural,
      aChild,
      bChild,
      {
        id: "nested",
        parentId: "a-child",
        position: { x: 24, y: 100 },
        width: 600,
        height: 140,
      },
    ],
    new Set(["a", "a-child", "b"]),
  );
  expect(layout.layout([...natural, aChild], new Set(["a"]))).toEqual(onlyA);
  // Closing a first while b stays open also starts from the natural coordinates.
  const onlyB = layout.layout([...natural, bChild], new Set(["b"]));
  expect(onlyB.find((n) => n.id === "a")!.position).toEqual(
    natural[0].position,
  );
  expect(layout.layout(natural, new Set())).toEqual(natural);
  layout.move("c", { x: 850, y: 400 });
  expect(
    layout.layout(natural, new Set()).find((n) => n.id === "c")!.position,
  ).toEqual({ x: 850, y: 400 });
});
