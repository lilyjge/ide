import type { GraphNode } from "@arch/core";

// A declaration comment describes its symbol, not the entire file. Preserve
// that attribution when using it as a preview on a collapsed file card.
export function componentDescriptions(nodes: GraphNode[]): Map<string, string> {
  const descriptions = new Map<string, string>();
  const files = new Map(
    nodes.filter((n) => n.kind === "file").map((n) => [n.id, n]),
  );
  const documented = new Map<string, GraphNode[]>();
  for (const node of nodes) {
    if (node.documentation) descriptions.set(node.id, node.documentation);
    if (node.documentation && node.parentId && files.has(node.parentId)) {
      const siblings = documented.get(node.parentId) ?? [];
      siblings.push(node);
      documented.set(node.parentId, siblings);
    }
  }
  for (const [id, declarations] of documented) {
    if (descriptions.has(id)) continue;
    const exported = declarations.filter((n) => n.exports.length > 0);
    const candidates = exported.length ? exported : declarations;
    descriptions.set(
      id,
      candidates
        .slice(0, 3)
        .map((n) => `${n.name}: ${n.documentation}`)
        .join("\n\n"),
    );
  }
  return descriptions;
}
