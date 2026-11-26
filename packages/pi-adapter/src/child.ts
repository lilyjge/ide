import { promises as fs } from "node:fs";
import path from "node:path";
import { Type } from "typebox";
import {
  defineTool,
  createAgentSession,
  SessionManager,
  ModelRuntime,
  SettingsManager,
  createExtensionRuntime,
  createReadToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  createBashToolDefinition,
  type ResourceLoader,
  type AgentSession,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  children,
  projectGraph,
  type CodeGraphSnapshot,
  type SourceAnchor,
} from "@arch/core";
import { safePath } from "@arch/core/paths";
import { GuardedWorkspaceFiles } from "./filesystem.ts";
import { resolveAgentModel } from "./settings.ts";
import type { AgentRunRequest } from "./index.ts";
const send = (event: unknown) => process.send?.(event);
let session: AgentSession | undefined,
  cancelled = false;
process.on("SIGTERM", () => {
  void session?.abort().finally(() => process.exit(0));
  if (!session) process.exit(0);
});
process.on("disconnect", () => {
  void session?.abort().finally(() => process.exit(0));
  if (!session) process.exit(0);
});
process.on(
  "message",
  async (message: { type: string; request?: AgentRunRequest }) => {
    if (message.type === "cancel") {
      cancelled = true;
      await session?.abort();
      return;
    }
    if (message.type !== "run" || !message.request) return;
    try {
      await run(message.request);
      send({ type: "settled", cancelled });
      process.exitCode = 0;
    } catch (error) {
      send({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      process.exitCode = 1;
    } finally {
      session?.dispose();
      process.disconnect?.();
    }
  },
);
async function run(r: AgentRunRequest) {
  const guarded = new GuardedWorkspaceFiles(
    r.root,
    (record) => send({ type: "mutation", ...record }),
    r.configPath,
  );
  const read = (p: string) => guarded.readFile(p),
    write = (p: string, content: string) => guarded.writeFile(p, content);
  if (r.testAgent) {
    await new Promise((resolve) =>
      setTimeout(resolve, r.prompt.includes("[test:slow]") ? 1000 : 120),
    );
    if (cancelled) return;
    const implementation =
      r.mode === "implement" ||
      (r.mode === "auto" &&
        (r.patch.operations.length > 0 ||
          /^(implement|add|fix)\b.*cach/i.test(r.prompt)));
    if (!implementation) {
      const graph = await liveGraph(r.graph);
      const anchor = (
        graph.nodes[r.context.selectedIds[0]] ??
        r.diff?.graph.nodes[r.context.selectedIds[0]]
      )?.sources[0];
      if (anchor) await snapshotSource(anchor);
    }
    if (implementation) {
      const service = "src/services/retrieval-service.ts";
      const existing = (await read(service)).toString("utf8");
      const cache =
        "import type { SearchResult } from '../integrations/search-provider.ts';\nexport class CacheService {\n private values = new Map<string, SearchResult[]>();\n get(query: string): SearchResult[] | undefined { return this.values.get(query); }\n set(query: string, results: SearchResult[]): void { this.values.set(query, results); }\n invalidate(query?: string): void { if (query === undefined) this.values.clear(); else this.values.delete(query.trim().toLowerCase()); }\n}\n";
      await write("src/services/cache-service.ts", cache);
      await write(
        service,
        "import { CacheService } from './cache-service.ts';\n" +
          existing
            .replace(
              "  constructor(",
              "  private cache = new CacheService();\n  invalidate(query?: string): void { this.cache.invalidate(query); }\n  constructor(",
            )
            .replace(
              "return this.provider.search(normalized);",
              "const cached = this.cache.get(normalized);\n    if (cached) return cached;\n    const results = await this.provider.search(normalized);\n    this.cache.set(normalized, results);\n    return results;",
            ),
      );
    }
    send({
      type: "text",
      delta: implementation
        ? "Implemented a query cache with invalidation. Review the code-derived graph and source diff."
        : "The selected component is grounded in TypeScript declarations. Its inspector shows source locations and statically resolved relationships.",
    });
    return;
  }
  const runtime = await ModelRuntime.create();
  if (r.apiKey && r.provider)
    await runtime.setRuntimeApiKey(r.provider, r.apiKey);
  const model = await resolveAgentModel(runtime, r.root, r.provider, r.model);
  const readTool = createReadToolDefinition(r.root, {
    operations: {
      readFile: read,
      access: async (p) => {
        await safePath(r.root, p);
        await fs.access(p);
      },
      detectImageMimeType: async () => null,
    },
  });
  const editTool = createEditToolDefinition(r.root, {
    operations: {
      readFile: (p) => guarded.readForEdit(p),
      writeFile: write,
      access: (p) => guarded.access(p),
    },
  });
  const writeTool = createWriteToolDefinition(r.root, {
    operations: { writeFile: write, mkdir: (p) => guarded.mkdir(p) },
  });
  const scopedRead = {
    ...readTool,
    name: "workspace_read",
    execute: async (...args: Parameters<typeof readTool.execute>) => {
      const result = await readTool.execute(...args);
      const requested = path.resolve(r.root, args[1].path);
      const segments = path
        .relative(r.root, path.dirname(requested))
        .split(path.sep)
        .filter(Boolean);
      let directory = r.root;
      const instructions: string[] = [];
      for (const segment of segments) {
        directory = path.join(directory, segment);
        try {
          const file = await safePath(
            r.root,
            path.join(directory, "AGENTS.md"),
          );
          instructions.push(file + "\n" + (await fs.readFile(file, "utf8")));
        } catch {}
      }
      if (instructions.length)
        result.content.push({
          type: "text",
          text:
            "Applicable directory instructions:\n" +
            instructions.join("\n").slice(0, 12000),
        });
      return result;
    },
  };
  const toolNames = ["workspace_read", "workspace_search", "architecture"];
  const tools: ToolDefinition<any, any>[] = [
    scopedRead as unknown as ToolDefinition,
  ];
  if (r.mode !== "ask") {
    toolNames.push("workspace_edit", "workspace_write");
    tools.push(
      { ...editTool, name: "workspace_edit" } as unknown as ToolDefinition,
      { ...writeTool, name: "workspace_write" } as unknown as ToolDefinition,
    );
    if (r.shellTrusted) {
      toolNames.push("workspace_shell");
      const bash = createBashToolDefinition(r.root);
      const trustedShell = {
        ...bash,
        name: "workspace_shell",
        execute: async (...args: Parameters<typeof bash.execute>) => {
          send({ type: "shell-start" });
          try {
            return await bash.execute(...args);
          } finally {
            send({ type: "shell-end" });
          }
        },
      };
      tools.push(trustedShell as unknown as ToolDefinition);
    }
  }
  tools.push(
    defineTool({
      name: "architecture",
      label: "Architecture",
      description:
        "Query the code-derived graph: inspect, children, relationships, search, subgraph, source, pending, diff, or propose. Proposals never mutate graph truth.",
      parameters: Type.Object({
        action: Type.Union(
          [
            "inspect",
            "children",
            "relationships",
            "search",
            "subgraph",
            "source",
            "pending",
            "diff",
            "propose",
          ].map((x) => Type.Literal(x)),
        ),
        id: Type.Optional(Type.String()),
        query: Type.Optional(Type.String()),
        proposal: Type.Optional(Type.String()),
      }),
      execute: async (_id, args) => {
        const graph = await liveGraph(r.graph);
        let result: unknown;
        switch (args.action) {
          case "inspect":
            result =
              graph.nodes[args.id ?? ""] ??
              graph.edges[args.id ?? ""] ??
              (r.diff?.graph.nodes[args.id ?? ""]
                ? {
                    ...r.diff.graph.nodes[args.id ?? ""],
                    comparisonState:
                      r.diff.nodes[args.id ?? ""]?.kind ?? "comparison-only",
                  }
                : undefined);
            break;
          case "children":
            result = children(graph, args.id ?? graph.rootId);
            break;
          case "relationships":
            result = Object.values(graph.edges)
              .filter((e) => e.from === args.id || e.to === args.id)
              .slice(0, 100);
            break;
          case "search":
            result = Object.values(graph.nodes)
              .filter((n) =>
                n.name.toLowerCase().includes((args.query ?? "").toLowerCase()),
              )
              .slice(0, 50);
            break;
          case "subgraph":
            result = projectGraph(graph, { focus: args.id, limit: 80 });
            break;
          case "source":
            {
              const sources =
                (
                  graph.nodes[args.id ?? ""] ??
                  r.diff?.graph.nodes[args.id ?? ""]
                )?.sources ?? [];
              result = await Promise.all(
                sources.slice(0, 3).map(async (anchor) => ({
                  anchor,
                  content: (await snapshotSource(anchor))
                    .slice(anchor.start, anchor.end)
                    .slice(0, 6000),
                })),
              );
            }
            break;
          case "pending":
            result = r.patch;
            break;
          case "diff":
            result = r.diff
              ? {
                  before: r.diff.before.sourceSnapshotId,
                  after: r.diff.after.sourceSnapshotId,
                  nodes: r.diff.nodes,
                  relationships: r.diff.edges,
                  affected: r.diff.affected,
                  files: r.diff.files,
                  warnings: r.diff.warnings,
                }
              : "No comparison selected";
            break;
          case "propose":
            send({ type: "proposal-suggestion", proposal: args.proposal });
            result = "Suggestion sent to the user for review";
            break;
        }
        const text = JSON.stringify({
          revision: graph.revision,
          completeness: graph.completeness,
          result,
        });
        return {
          content: [
            {
              type: "text",
              text:
                text.length > 24000
                  ? text.slice(0, 24000) + "\n[truncated]"
                  : text,
            },
          ],
          details: {},
        };
      },
    }),
  );
  tools.push(
    defineTool({
      name: "workspace_search",
      label: "Search source",
      description:
        "Search source file paths and literal source text across the selected project. Use this to discover a feature from its UI label, then read the returned paths. Case insensitive. Returns snapshot revision and bounded matches.",
      parameters: Type.Object({ query: Type.String() }),
      execute: async (_id, args) => ({
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(await searchSource(args.query)),
          },
        ],
        details: {},
      }),
    }),
  );
  const agents: string[] = [];
  let dir = r.root;
  while (true) {
    for (const name of ["AGENTS.md"])
      try {
        const text = await fs.readFile(path.join(dir, name), "utf8");
        agents.unshift(
          "Instructions from " + path.join(dir, name) + "\n" + text,
        );
      } catch {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const loader: ResourceLoader = {
    getExtensions: () => ({
      extensions: [],
      errors: [],
      runtime: createExtensionRuntime(),
    }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () =>
      `You are Pi, the coding agent in an architecture-native IDE. Use workspace_search to find features by text or file path, architecture to inspect symbols, and workspace_read to read source. Trace UI labels to their implementation through imports. Cite repository-relative file paths in explanations. Read source before any write. The code-derived graph is authoritative; proposals express unimplemented intent. Preserve existing unrelated work. Never stash, reset, clean, checkout, commit, or roll back. Do not access outside the authorized workspace. ${r.mode === "ask" ? "Answer questions; do not modify files." : "Follow the user intent: for questions, investigate and explain without changing files; only edit source when the user requests a change. You decide which tools to use; no user-selected interaction mode is required. Shell trust covers this task only. Re-read externally changed files. Run relevant tests when editing."}\n${agents.join("\n").slice(0, 24000)}`,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
  await fs.mkdir(path.join(r.dataDir, "sessions"), { recursive: true });
  const sessionFile = path.join(r.dataDir, "sessions", r.sessionId + ".jsonl");
  let manager: SessionManager;
  try {
    const saved = await fs.readFile(sessionFile + ".path", "utf8");
    manager = SessionManager.open(saved);
  } catch {
    manager = SessionManager.create(r.root, path.join(r.dataDir, "sessions"));
  }
  const created = await createAgentSession({
    cwd: r.root,
    modelRuntime: runtime,
    model,
    resourceLoader: loader,
    tools: toolNames,
    customTools: tools,
    settingsManager: SettingsManager.inMemory({
      defaultProvider: model.provider,
      defaultModel: model.id,
      retry: { enabled: true, maxRetries: 2 },
    }),
    sessionManager: manager,
  });
  session = created.session;
  // Pi creates its own filename; persist the application-to-Pi mapping without rewriting its history.
  if (session.sessionFile)
    await fs.writeFile(sessionFile + ".path", session.sessionFile, {
      mode: 0o600,
    });
  send({ type: "session-file", file: session.sessionFile });
  let completedText = "";
  session.subscribe((event) => {
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    )
      send({ type: "text", delta: event.assistantMessageEvent.delta });
    else if (
      event.type === "message_end" &&
      event.message.role === "assistant"
    ) {
      const text = event.message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");
      if (text) completedText += (completedText ? "\n\n" : "") + text;
      send({ type: "message-end", text: completedText });
    } else if (event.type === "tool_execution_start")
      send({
        type: "tool-start",
        id: event.toolCallId,
        name: event.toolName,
        args: event.args,
      });
    else if (event.type === "tool_execution_end")
      send({
        type: "tool-end",
        id: event.toolCallId,
        name: event.toolName,
        isError: event.isError,
      });
    else if (event.type === "tool_execution_update")
      send({ type: "tool-update", id: event.toolCallId });
    else if (
      [
        "compaction_start",
        "compaction_end",
        "auto_retry_start",
        "auto_retry_end",
        "agent_settled",
      ].includes(event.type)
    )
      send({ type: event.type });
  });
  if (cancelled) return;
  await session.prompt(
    `${r.prompt}\n\nSelected project configuration: ${r.configPath ?? "inferred"}. Repository paths are relative to ${r.root}.\n\nStructured architecture context (revision ${r.context.graphRevision}):\n${r.context.summary}${r.context.truncated ? "\n[context truncated; query architecture for more]" : ""}\n\nFrozen proposal:\n${JSON.stringify(r.patch)}`,
  );
  if (session.sessionFile)
    await fs.writeFile(sessionFile + ".path", session.sessionFile, {
      mode: 0o600,
    });
}
function liveGraph(fallback: CodeGraphSnapshot): Promise<CodeGraphSnapshot> {
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const listener = (m: {
      type: string;
      queryId: string;
      graph: CodeGraphSnapshot;
    }) => {
      if (m.type === "graph-response" && m.queryId === id) {
        clearTimeout(timer);
        process.off("message", listener);
        resolve(m.graph);
      }
    };
    const timer = setTimeout(() => {
      process.off("message", listener);
      resolve(fallback);
    }, 3000);
    process.on("message", listener);
    send({ type: "graph-query", queryId: id });
  });
}

function snapshotSource(anchor: SourceAnchor): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const listener = (m: {
      type: string;
      queryId: string;
      content?: string;
      error?: string;
    }) => {
      if (m.type === "source-response" && m.queryId === id) {
        clearTimeout(timer);
        process.off("message", listener);
        if (m.error) reject(new Error(m.error));
        else resolve(m.content ?? "");
      }
    };
    const timer = setTimeout(() => {
      process.off("message", listener);
      reject(new Error("Source snapshot query timed out"));
    }, 3000);
    process.on("message", listener);
    send({ type: "source-query", queryId: id, anchor });
  });
}

function searchSource(query: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const queryId = crypto.randomUUID();
    const listener = (message: {
      type: string;
      queryId: string;
      result?: unknown;
      error?: string;
    }) => {
      if (message.type !== "search-response" || message.queryId !== queryId)
        return;
      clearTimeout(timer);
      process.off("message", listener);
      if (message.error) reject(new Error(message.error));
      else resolve(message.result);
    };
    const timer = setTimeout(() => {
      process.off("message", listener);
      reject(new Error("Source search timed out"));
    }, 10000);
    process.on("message", listener);
    send({ type: "search-query", queryId, query });
  });
}
