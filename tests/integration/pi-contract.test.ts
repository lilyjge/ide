import { it, expect } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { Type } from "typebox";
import {
  createAgentSession,
  SessionManager,
  ModelRuntime,
  SettingsManager,
  createExtensionRuntime,
  type ResourceLoader,
  defineTool,
} from "@earendil-works/pi-coding-agent";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
it("pinned Pi SDK streams, invokes custom tools, persists sessions, and settles after abort", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-pi-"));
  const runtime = await ModelRuntime.create({
    authPath: path.join(root, "auth.json"),
    modelsPath: null,
    modelsStorePath: path.join(root, "models"),
    refreshOnCreate: false,
  });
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
    getSystemPrompt: () => "Contract test",
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
  await runtime.setRuntimeApiKey("anthropic", "contract-test-only");
  const model = runtime.getModels().find((m) => m.provider === "anthropic")!;
  expect(model).toBeTruthy();
  let called = 0;
  const manager = SessionManager.create(root, path.join(root, "sessions"));
  const { session } = await createAgentSession({
    cwd: root,
    modelRuntime: runtime,
    model,
    resourceLoader: loader,
    sessionManager: manager,
    settingsManager: SettingsManager.inMemory({
      retry: { enabled: false },
      compaction: { enabled: false },
    }),
    tools: ["architecture_test"],
    customTools: [
      defineTool({
        name: "architecture_test",
        label: "Graph",
        description: "Test graph tool",
        parameters: Type.Object({}),
        execute: async () => {
          called++;
          return {
            content: [{ type: "text", text: "graph revision 1" }],
            details: { revision: 1 },
          };
        },
      }),
    ],
  });
  const events: string[] = [];
  session.subscribe((e) => {
    events.push(e.type);
  });
  let turn = 0;
  const usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  session.agent.streamFunction = () => {
    const stream = createAssistantMessageEventStream();
    const tool = turn++ === 0;
    const message: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: tool
        ? [
            {
              type: "toolCall",
              id: "test-call",
              name: "architecture_test",
              arguments: {},
            },
          ]
        : [{ type: "text", text: "Architecture checked." }],
      usage,
      stopReason: tool ? "toolUse" : "stop",
      timestamp: Date.now(),
    };
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      if (!tool)
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "Architecture checked.",
          partial: message,
        });
      stream.push({ type: "done", reason: tool ? "toolUse" : "stop", message });
    });
    return stream;
  };
  try {
    await session.prompt("Inspect the graph");
    expect(called).toBe(1);
    expect(events).toContain("message_update");
    expect(events).toContain("tool_execution_end");
    expect(events.at(-1)).toBe("agent_settled");
    const reopened = SessionManager.open(session.sessionFile!);
    expect(reopened.buildSessionContext().messages.length).toBeGreaterThan(1);
    session.agent.streamFunction = (_model, _context, options) => {
      const stream = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [],
        usage,
        stopReason: "aborted",
        timestamp: Date.now(),
      };
      options?.signal?.addEventListener(
        "abort",
        () => stream.push({ type: "error", reason: "aborted", error: message }),
        { once: true },
      );
      return stream;
    };
    const pending = session.prompt("Wait until cancelled");
    await new Promise((r) => setTimeout(r, 30));
    await session.abort();
    await pending;
    expect(events.at(-1)).toBe("agent_settled");
  } finally {
    session.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("rejects an unavailable explicit model rather than falling back to another provider", async () => {
  const { resolveAgentModel } = await import(
    "../../packages/pi-adapter/src/settings.ts"
  );
  const runtime = {
    getModel: () => undefined,
  } as unknown as import("@earendil-works/pi-coding-agent").ModelRuntime;
  await expect(
    resolveAgentModel(runtime, "/tmp", "openai-codex", "removed-model"),
  ).rejects.toThrow("will not switch providers automatically");
});
