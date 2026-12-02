import type {
  CodeGraphSnapshot,
  GraphDiff,
  GraphEdge,
  GraphNode,
  SourceAnchor,
} from "./index.ts";

type Location = [file: number, start: number, end: number];
type SourceFile = Pick<SourceAnchor, "snapshotId" | "path" | "hash">;
type Located<T extends { sources: SourceAnchor[] }> = Omit<T, "sources"> & {
  sources: Location[];
};
interface GraphTransfer extends Omit<CodeGraphSnapshot, "nodes" | "edges"> {
  sourceFiles: SourceFile[];
  nodes: Located<GraphNode>[];
  edges: Located<GraphEdge>[];
}
export interface DiffTransfer
  extends Omit<GraphDiff, "before" | "after" | "graph"> {
  format: "stratum.diff/1";
  before: GraphTransfer;
  after: GraphTransfer;
}

function encodeGraph(graph: CodeGraphSnapshot): GraphTransfer {
  const { nodes, edges, ...metadata } = graph;
  const sourceFiles: SourceFile[] = [];
  const fileIds = new Map<string, number>();
  const encode = <T extends { sources: SourceAnchor[] }>(
    entity: T,
  ): Located<T> => ({
    ...entity,
    sources: entity.sources.map(({ snapshotId, path, hash, start, end }) => {
      const key = JSON.stringify([snapshotId, path, hash]);
      let id = fileIds.get(key);
      if (id === undefined) {
        id = sourceFiles.length;
        sourceFiles.push({ snapshotId, path, hash });
        fileIds.set(key, id);
      }
      return [id, start, end];
    }),
  });
  return {
    ...metadata,
    sourceFiles,
    nodes: Object.values(nodes).map(encode),
    edges: Object.values(edges).map(encode),
  };
}

function decodeGraph(graph: GraphTransfer): CodeGraphSnapshot {
  const { nodes, edges, sourceFiles, ...metadata } = graph;
  const decode = <T extends Located<GraphNode> | Located<GraphEdge>>(
    entity: T,
  ) => ({
    ...entity,
    sources: entity.sources.map(([file, start, end]) => ({
      ...sourceFiles[file],
      start,
      end,
    })),
  });
  return {
    ...metadata,
    nodes: Object.fromEntries(nodes.map((node) => [node.id, decode(node)])),
    edges: Object.fromEntries(edges.map((edge) => [edge.id, decode(edge)])),
  };
}

// Keep the in-memory comparison complete. Only the HTTP representation is compact:
// provenance file metadata is shared and the merged graph is rebuilt by the client.
export function encodeDiff(diff: GraphDiff): DiffTransfer {
  const { before, after, graph: _merged, ...changes } = diff;
  return {
    ...changes,
    format: "stratum.diff/1",
    before: encodeGraph(before),
    after: encodeGraph(after),
  };
}
export function decodeDiff(transfer: DiffTransfer): GraphDiff {
  const {
    format: _format,
    before: encodedBefore,
    after: encodedAfter,
    ...changes
  } = transfer;
  const before = decodeGraph(encodedBefore),
    after = decodeGraph(encodedAfter);
  return {
    ...changes,
    before,
    after,
    graph: {
      ...after,
      nodes: { ...before.nodes, ...after.nodes },
      edges: { ...before.edges, ...after.edges },
    },
  };
}
