import { ancestors, type CodeGraphSnapshot, type GraphDiff } from "@arch/core";
// The review map shows changed components plus their containing folders. Keep the
// full comparison elsewhere for source inspection and opting into context.
export function changedGraph(diff: GraphDiff): CodeGraphSnapshot {
  const graph = diff.graph,
    keep = new Set([graph.rootId]);
  for (const id of Object.keys(diff.nodes))
    if (graph.nodes[id]) {
      keep.add(id);
      for (const parent of ancestors(graph, id)) keep.add(parent);
    }
  return {
    ...graph,
    nodes: Object.fromEntries(
      Object.entries(graph.nodes).filter(([id]) => keep.has(id)),
    ),
    edges: Object.fromEntries(
      Object.entries(graph.edges).filter(
        ([id, edge]) =>
          keep.has(edge.from) &&
          (!edge.to || keep.has(edge.to)) &&
          (edge.kind === "contains" || !!diff.edges[id]),
      ),
    ),
  };
}
export function shortRef(ref: string) {
  return /^[a-f0-9]{40,64}$/.test(ref) ? ref.slice(0, 8) : ref;
}
