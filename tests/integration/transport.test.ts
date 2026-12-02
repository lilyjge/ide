import { expect, it } from "vitest";
import {
  compareGraphs,
  decodeDiff,
  encodeDiff,
  type CodeGraphSnapshot,
  type GraphNode,
  type SourceAnchor,
} from "@arch/core";

it("round-trips complete diff graphs and historical source anchors without repeating them on the wire", () => {
  const source = (
    snapshotId: string,
    path = "apps/attorney/src/chat.ts",
  ): SourceAnchor => ({
    snapshotId,
    path,
    hash: snapshotId.repeat(64).slice(0, 64),
    start: 0,
    end: 25,
  });
  const node = (id: string, snapshotId: string): GraphNode => ({
    id,
    kind: "function",
    name: id,
    key: id,
    sources: [source(snapshotId)],
    signatureHash: "sig",
    implementationHash: snapshotId,
    textHash: snapshotId,
    exports: [],
  });
  const before: CodeGraphSnapshot = {
    schemaVersion: 1,
    id: "before",
    revision: 1,
    workspaceId: "workspace",
    rootId: "root",
    sourceSnapshotId: "a",
    analyzerVersion: "test",
    configurationFingerprint: "config",
    dependencyFingerprint: "deps",
    completeness: "complete",
    diagnostics: [],
    nodes: {
      root: { ...node("root", "a"), kind: "repository" },
      retired: { ...node("retired", "a"), parentId: "root" },
    },
    edges: {
      calls: {
        id: "calls",
        kind: "calls",
        from: "root",
        to: "retired",
        resolution: "resolved",
        sources: Array.from({ length: 2000 }, (_, i) => ({
          ...source("a"),
          start: i,
          end: i + 1,
        })),
      },
    },
  };
  const after: CodeGraphSnapshot = {
    ...before,
    id: "after",
    sourceSnapshotId: "b",
    revision: 2,
    nodes: {
      root: { ...node("root", "b"), kind: "repository" },
      added: { ...node("added", "b"), parentId: "root" },
    },
    edges: {},
  };
  const diff = {
    ...compareGraphs(before, after),
    files: [
      {
        path: "apps/attorney/src/chat.ts",
        kind: "modified" as const,
        before: source("a"),
        after: source("b"),
      },
    ],
  };
  const wire = JSON.stringify(encodeDiff(diff));
  const restored = decodeDiff(JSON.parse(wire));
  expect(restored).toEqual(diff);
  expect(restored.graph.nodes.retired.sources[0].snapshotId).toBe("a");
  expect(restored.graph.nodes.added.sources[0].snapshotId).toBe("b");
  expect(restored.before.edges.calls.sources).toHaveLength(2000);
  expect(restored.files?.[0].before?.hash).toBe(source("a").hash);
  expect(wire.length).toBeLessThan(JSON.stringify(diff).length * 0.3);
  expect(before.nodes.retired.sources[0]).toEqual(source("a"));
});
