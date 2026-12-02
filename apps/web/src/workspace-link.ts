import type { CodeGraphSnapshot, GraphDiff } from "@arch/core";

export interface WorkspaceLink {
  repo: string;
  project?: string;
  inferred?: boolean;
  before?: string;
  after?: string;
  task?: string;
  file?: string;
  symbol?: string;
}

function relativePath(value: string | null, label: string) {
  if (!value) return undefined;
  if (
    value.startsWith("/") ||
    value.includes("\\") ||
    value.split("/").includes("..")
  )
    throw new Error(`${label} in a workspace link must be repository-relative`);
  return value;
}

export function readWorkspaceLink(href: string): WorkspaceLink | undefined {
  const params = new URL(href).searchParams;
  const repo = params.get("repo");
  if (!repo) {
    if (
      ["project", "before", "after", "task", "file", "symbol", "inferred"].some(
        (key) => params.has(key),
      )
    )
      throw new Error("A workspace link needs a repository path");
    return undefined;
  }
  const before = params.get("before") || undefined;
  const after = params.get("after") || undefined;
  const task = params.get("task") || undefined;
  if (!!before !== !!after)
    throw new Error("A review link needs both Before and After Git refs");
  if (task && before)
    throw new Error("A review link must select either a task or Git refs");
  return {
    repo,
    project: relativePath(params.get("project"), "Project"),
    inferred: params.get("inferred") === "1",
    before,
    after,
    task,
    file: relativePath(params.get("file"), "File"),
    symbol: params.get("symbol") || undefined,
  };
}

export function createWorkspaceLink(base: string, view: WorkspaceLink): string {
  const url = new URL(base);
  url.search = "";
  url.hash = "";
  for (const key of [
    "repo",
    "project",
    "before",
    "after",
    "task",
    "file",
    "symbol",
  ] as const)
    if (view[key]) url.searchParams.set(key, view[key]);
  if (view.inferred) url.searchParams.set("inferred", "1");
  return url.href;
}

export function linkedSelection(
  link: WorkspaceLink,
  graph: CodeGraphSnapshot,
  diff?: GraphDiff,
) {
  if (!link.file && !link.symbol) return undefined;
  const nodes = Object.values(graph.nodes);
  const symbol =
    link.symbol &&
    nodes.find(
      (node) =>
        node.key === link.symbol &&
        (!link.file ||
          node.sources.some((source) => source.path === link.file)),
    );
  const node =
    symbol ||
    nodes.find(
      (node) =>
        node.kind === "file" &&
        node.sources.some((source) => source.path === link.file),
    );
  const fileChange =
    !node && diff?.files?.find((file) => file.path === link.file);
  if (!node && !fileChange)
    throw new Error(
      "The linked file or component is not in this project or comparison",
    );
  return { node: node || undefined, fileChange: fileChange || undefined };
}
