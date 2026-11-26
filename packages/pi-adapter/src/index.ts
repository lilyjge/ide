import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type {
  AgentContext,
  ArchitecturePatch,
  CodeGraphSnapshot,
  GraphDiff,
  SourceAnchor,
} from "@arch/core";
export interface AgentRunRequest {
  root: string;
  configPath?: string;
  dataDir: string;
  sessionId: string;
  mode: "ask" | "implement" | "auto";
  prompt: string;
  context: AgentContext;
  patch: ArchitecturePatch;
  graph: CodeGraphSnapshot;
  diff?: GraphDiff;
  shellTrusted: boolean;
  provider?: string;
  model?: string;
  apiKey?: string;
  testAgent?: boolean;
}
export interface AgentAdapterV1 {
  version: 1;
  run(
    request: AgentRunRequest,
    onEvent: (event: AdapterEvent) => void,
  ): Promise<void>;
  cancel(): Promise<void>;
  dispose(): void;
}
export interface AdapterEvent {
  type: string;
  [key: string]: unknown;
}
export class PiAdapter implements AgentAdapterV1 {
  constructor(
    private getGraph?: () => CodeGraphSnapshot,
    private getSource?: (anchor: SourceAnchor) => Promise<{ content: string }>,
    private searchSource?: (query: string) => Promise<unknown>,
  ) {}
  readonly version = 1;
  private child?: ChildProcess;
  private done?: Promise<void>;
  run(
    request: AgentRunRequest,
    onEvent: (event: AdapterEvent) => void,
  ): Promise<void> {
    if (this.child) throw new Error("An agent task is already running");
    const child = fork(
      fileURLToPath(new URL("./child-entry.mjs", import.meta.url)),
      [],
      {
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: { ...process.env },
      },
    );
    this.child = child;
    this.done = new Promise((resolve, reject) => {
      let error: string | undefined;
      child.on("message", (event: AdapterEvent) => {
        if (event.type === "search-query") {
          void this.searchSource?.(String(event.query ?? ""))
            .then((result) => {
              if (child.connected)
                child.send({
                  type: "search-response",
                  queryId: event.queryId,
                  result,
                });
            })
            .catch((error) => {
              if (child.connected)
                child.send({
                  type: "search-response",
                  queryId: event.queryId,
                  error: String(error),
                });
            });
          return;
        }
        if (event.type === "source-query") {
          void this.getSource?.(event.anchor as SourceAnchor)
            .then((source) => {
              if (child.connected)
                child.send({
                  type: "source-response",
                  queryId: event.queryId,
                  content: source.content,
                });
            })
            .catch((error) => {
              if (child.connected)
                child.send({
                  type: "source-response",
                  queryId: event.queryId,
                  error: String(error),
                });
            });
          return;
        }
        if (event.type === "graph-query") {
          child.send({
            type: "graph-response",
            queryId: event.queryId,
            graph: this.getGraph?.() ?? request.graph,
          });
          return;
        }
        if (event.type === "error") error = String(event.message);
        onEvent(event);
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        this.child = undefined;
        if (code && code !== 0)
          reject(new Error(error ?? "Agent process exited with code " + code));
        else if (error) reject(new Error(error));
        else resolve();
      });
      child.stderr?.on("data", () => {});
      child.send({ type: "run", request });
    });
    return this.done;
  }
  async cancel() {
    const child = this.child;
    if (!child) return;
    child.send({ type: "cancel" });
    const timer = setTimeout(() => child.kill("SIGTERM"), 5000);
    const forceTimer = setTimeout(() => child.kill("SIGKILL"), 8000);
    try {
      await this.done;
    } finally {
      clearTimeout(timer);
      clearTimeout(forceTimer);
    }
  }
  dispose() {
    this.child?.kill("SIGTERM");
    this.child = undefined;
  }
}
export function contextFor(
  graph: CodeGraphSnapshot,
  selectedIds: string[],
  sourceRange?: AgentContext["sourceRange"],
): AgentContext {
  const selected = selectedIds
    .map((id) => graph.nodes[id] ?? graph.edges[id])
    .filter(Boolean)
    .slice(0, 20)
    .map((entity) => ({ ...entity, sources: entity.sources.slice(0, 4) }));
  const edges = Object.values(graph.edges)
    .filter(
      (e) =>
        selectedIds.includes(e.from) || (!!e.to && selectedIds.includes(e.to)),
    )
    .slice(0, 30)
    .map((e) => ({ ...e, sources: e.sources.slice(0, 3) }));
  const serialize = () =>
    JSON.stringify({
      graphRevision: graph.revision,
      status: graph.completeness,
      selected,
      relationships: edges,
      sourceRange,
    });
  let summary = serialize(),
    truncated = selected.length < selectedIds.length;
  while (summary.length > 8000 && (edges.length || selected.length)) {
    truncated = true;
    if (edges.length) edges.pop();
    else selected.pop();
    summary = serialize();
  }
  return {
    schemaVersion: 1,
    graphRevision: graph.revision,
    selectedIds,
    sourceRange,
    summary,
    truncated,
  };
}

export { configuredModel, resolveAgentModel } from "./settings.ts";
