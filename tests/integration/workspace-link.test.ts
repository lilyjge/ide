import { expect, it } from "vitest";
import {
  compareGraphs,
  type CodeGraphSnapshot,
  type GraphNode,
} from "@arch/core";
import {
  createWorkspaceLink,
  linkedSelection,
  readWorkspaceLink,
} from "../../apps/web/src/workspace-link";

it("round-trips a review link with spaces, Unicode, Git refs and a selected component", () => {
  const view = {
    repo: "/Users/Dev/My project/é",
    project: "apps/web/tsconfig.json",
    before: "origin/develop",
    after: "feature/a&b#c",
    file: "src/route.ts",
    symbol: "src/route.ts:function:POST",
  };
  const url = createWorkspaceLink(
    "http://127.0.0.1:4317/?token=secret#old",
    view,
  );
  expect(readWorkspaceLink(url)).toMatchObject(view);
  expect(url).not.toContain("secret");
  expect(new URL(url).hash).toBe("");
});
it("can link to a persisted task review or an explicitly inferred project", () => {
  expect(
    readWorkspaceLink(
      createWorkspaceLink("http://localhost:4317", {
        repo: "/repo",
        task: "task-1",
        file: "old.ts",
      }),
    ),
  ).toMatchObject({ task: "task-1", file: "old.ts" });
  expect(
    readWorkspaceLink(
      createWorkspaceLink("http://localhost:4317", {
        repo: "/repo",
        inferred: true,
      }),
    ),
  ).toMatchObject({ repo: "/repo", inferred: true });
  expect(readWorkspaceLink("http://localhost:4317/")).toBeUndefined();
});
it("rejects incomplete review configs and paths outside the repository", () => {
  for (const query of [
    "before=HEAD",
    "repo=/repo&after=HEAD",
    "repo=/repo&before=HEAD",
    "repo=/repo&before=HEAD&after=WORKTREE&task=t",
    "repo=/repo&file=../secret",
    "repo=/repo&project=/outside/tsconfig.json",
  ])
    expect(() =>
      readWorkspaceLink("http://localhost:4317/?" + query),
    ).toThrow();
});
const node = (
  id: string,
  path: string,
  kind: GraphNode["kind"] = "file",
): GraphNode => ({
  id,
  key: id,
  kind,
  name: id,
  sources: [{ snapshotId: "snapshot", path, hash: "hash", start: 0, end: 20 }],
  exports: [],
  signatureHash: "sig",
  implementationHash: "impl",
  textHash: "text",
});
const graph = (nodes: GraphNode[]): CodeGraphSnapshot => ({
  schemaVersion: 1,
  id: "graph",
  workspaceId: "workspace",
  revision: 1,
  rootId: "root",
  sourceSnapshotId: "snapshot",
  analyzerVersion: "test",
  configurationFingerprint: "config",
  dependencyFingerprint: "deps",
  completeness: "complete",
  diagnostics: [],
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: {},
});
it("resolves a component in its file and falls back to the file when the component moved", () => {
  const file = node("file", "src/chat.ts"),
    symbol = node("POST", "src/chat.ts", "function");
  const g = graph([file, symbol, node("other", "other.ts", "function")]);
  expect(
    linkedSelection({ repo: "/repo", file: "src/chat.ts", symbol: "POST" }, g)
      ?.node,
  ).toBe(symbol);
  expect(
    linkedSelection({ repo: "/repo", file: "src/chat.ts", symbol: "other" }, g)
      ?.node,
  ).toBe(file);
});
it("opens deleted and non-TypeScript changed files using historical anchors", () => {
  const retired = node("old", "old.ts");
  const diff = {
    ...compareGraphs(graph([retired]), graph([])),
    files: [
      {
        path: "README.md",
        kind: "removed" as const,
        before: { ...retired.sources[0], path: "README.md" },
      },
    ],
  };
  expect(
    linkedSelection({ repo: "/repo", file: "old.ts" }, diff.graph, diff)?.node,
  ).toBe(retired);
  expect(
    linkedSelection({ repo: "/repo", file: "README.md" }, diff.graph, diff)
      ?.fileChange,
  ).toBe(diff.files[0]);
  expect(() =>
    linkedSelection({ repo: "/repo", file: "missing.ts" }, diff.graph, diff),
  ).toThrow("not in this project");
});
