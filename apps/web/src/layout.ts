export interface LayoutBox {
  id: string;
  parentId?: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
}
// Keep existing coordinates during disclosure. Only move siblings that would
// intersect an enlarged group; its ancestors remain anchored in place.
export function preserveDisclosureLayout<T extends LayoutBox>(
  next: T[],
  previous: LayoutBox[],
  pinned: Set<string>,
): T[] {
  const old = new Map(previous.map((node) => [node.id, node]));
  const result = next.map((node) => ({
    ...node,
    position: {
      ...(old.get(node.id)?.parentId === node.parentId
        ? old.get(node.id)!.position
        : node.position),
    },
  }));
  const byId = new Map(result.map((node) => [node.id, node]));
  const anchored = new Set(pinned);
  for (const id of pinned) {
    let parent = byId.get(id)?.parentId;
    while (parent) {
      anchored.add(parent);
      parent = byId.get(parent)?.parentId;
    }
  }
  function arrange(parentId?: string) {
    const siblings = result.filter((node) => node.parentId === parentId);
    for (const node of siblings)
      if (result.some((child) => child.parentId === node.id)) arrange(node.id);
    const placed: T[] = [];
    siblings.sort(
      (a, b) =>
        Number(anchored.has(b.id)) - Number(anchored.has(a.id)) ||
        Number(old.has(b.id)) - Number(old.has(a.id)) ||
        a.position.x - b.position.x,
    );
    for (const node of siblings) {
      for (let pass = 0; pass <= siblings.length; pass++) {
        const hit = placed.find(
          (other) =>
            node.position.x < other.position.x + (other.width ?? 240) + 35 &&
            node.position.x + (node.width ?? 240) + 35 > other.position.x &&
            node.position.y < other.position.y + (other.height ?? 140) + 35 &&
            node.position.y + (node.height ?? 140) + 35 > other.position.y,
        );
        if (!hit) break;
        node.position.x = hit.position.x + (hit.width ?? 240) + 60;
      }
      placed.push(node);
    }
    const parent = parentId ? byId.get(parentId) : undefined;
    if (parent && siblings.length) {
      parent.width = Math.max(
        240,
        ...siblings.map(
          (child) => child.position.x + (child.width ?? 240) + 24,
        ),
      );
      parent.height = Math.max(
        140,
        ...siblings.map(
          (child) => child.position.y + (child.height ?? 140) + 36,
        ),
      );
    }
  }
  arrange();
  return result;
}
