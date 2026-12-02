import type { CodeGraphSnapshot } from "@arch/core";

/** Count nested components in the full graph, including when review context is hidden. */
export function componentContents(graph: Pick<CodeGraphSnapshot, "nodes">) {
  const counts = new Map<string, number>();
  for (const node of Object.values(graph.nodes)) {
    const seen = new Set([node.id]);
    let parent = node.parentId;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
      parent = graph.nodes[parent]?.parentId;
    }
  }
  return counts;
}

/** Normalize log-counts among siblings, then ease toward the smallest/largest size. */
export function componentSize(contents: number, min: number, max: number) {
  const low = Math.log1p(Math.max(0, min));
  const high = Math.log1p(Math.max(0, max));
  const t =
    high === low
      ? max > 0
        ? 0.5
        : 0
      : Math.max(
          0,
          Math.min(1, (Math.log1p(Math.max(0, contents)) - low) / (high - low)),
        );
  const scale = t * t * (3 - 2 * t);
  return {
    width: Math.round(240 + 80 * scale),
    height: Math.round(140 + 44 * scale),
  };
}

export function componentSizes(
  graph: Pick<CodeGraphSnapshot, "nodes">,
  counts: Map<string, number>,
) {
  const ranges = new Map<string | undefined, { min: number; max: number }>();
  for (const node of Object.values(graph.nodes)) {
    const value = counts.get(node.id) ?? 0;
    const range = ranges.get(node.parentId);
    ranges.set(node.parentId, {
      min: Math.min(range?.min ?? value, value),
      max: Math.max(range?.max ?? value, value),
    });
  }
  return new Map(
    Object.values(graph.nodes).map((node) => {
      const range = ranges.get(node.parentId)!;
      return [
        node.id,
        componentSize(counts.get(node.id) ?? 0, range.min, range.max),
      ];
    }),
  );
}
