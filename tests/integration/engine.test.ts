import { describe, it, expect, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  SnapshotStore,
  git,
  safePath,
} from "../../apps/server/src/repository.ts";
import { analyzeSnapshot, TypeScriptAnalyzer } from "@arch/analyzer-typescript";
import {
  compareGraphs,
  projectGraph,
  emptyPatch,
  reconcile,
  validatePatch,
  type ArchitecturePatch,
} from "@arch/core";
import { Workspace } from "../../apps/server/src/workspace.ts";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => fs.rm(p, { recursive: true, force: true })),
  );
});
async function fixture(name = "retrieval") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-test-"));
  roots.push(root);
  const repo = path.join(root, "repo");
  await fs.cp(path.resolve("fixtures", name), repo, { recursive: true });
  await git(repo, ["init"]);
  await git(repo, ["add", "."]);
  await git(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@local",
    "commit",
    "-m",
    "baseline",
  ]);
  const store = new SnapshotStore(path.join(root, "data"));
  return { root, repo, store };
}
async function waitFor(predicate: () => boolean, timeout = 20000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("Timed out waiting for workspace");
    await new Promise((r) => setTimeout(r, 50));
  }
}
describe("source-derived architecture", () => {
  it("resolves declarations, aliases, overloads, heritage and calls with provenance", async () => {
    const { repo, store } = await fixture("relationships");
    const snapshot = await store.capture(repo, "tsconfig.json");
    const g = analyzeSnapshot(repo, snapshot, "fixture");
    const nodes = Object.values(g.nodes),
      edges = Object.values(g.edges);
    expect(nodes.find((n) => n.name === "MemoryStore")?.kind).toBe("class");
    expect(nodes.filter((n) => n.name === "lookup")).toHaveLength(1);
    expect(nodes.find((n) => n.name === "lookup")?.sources).toHaveLength(3);
    expect(
      edges.some((e) => e.kind === "extends" && e.resolution === "resolved"),
    ).toBe(true);
    expect(
      edges.some((e) => e.kind === "implements" && e.resolution === "resolved"),
    ).toBe(true);
    expect(
      edges.some(
        (e) => e.kind === "calls" && g.nodes[e.to ?? ""]?.name === "normalize",
      ),
    ).toBe(true);
    expect(
      edges.some((e) => e.kind === "imports" && e.resolution === "unresolved"),
    ).toBe(true);
    for (const n of nodes)
      for (const a of n.sources) {
        expect(a.snapshotId).toBe(snapshot.id);
        expect(snapshot.files[a.path].hash).toBe(a.hash);
      }
    expect(g.diagnostics).toEqual([]);
  });
  it("extracts source comments for files, declarations and variable-bound functions", async () => {
    const { repo, store } = await fixture();
    await fs.writeFile(
      path.join(repo, "src/documented.ts"),
      `/** @fileoverview Utilities for retrieving cached queries. */

/** Retrieves matching records.
 * @param query Search text, never a component description.
 */
export function documented(query: string) { return query; }
// Normalizes queries before lookup.
export const normalized = (query: string) => query.trim();
/** Stores retrieved records. */
export class DocumentedStore {
  /** Invalidates all cached records. */
  clear() {}
}
// SPDX-License-Identifier: MIT
export function undocumented() {}
`,
    );
    const graph = analyzeSnapshot(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "comments",
    );
    const nodes = Object.values(graph.nodes);
    expect(nodes.find((n) => n.name === "documented.ts")?.documentation).toBe(
      "Utilities for retrieving cached queries.",
    );
    expect(nodes.find((n) => n.name === "documented")?.documentation).toBe(
      "Retrieves matching records.",
    );
    expect(nodes.find((n) => n.name === "normalized")?.documentation).toBe(
      "Normalizes queries before lookup.",
    );
    expect(nodes.find((n) => n.name === "DocumentedStore")?.documentation).toBe(
      "Stores retrieved records.",
    );
    expect(nodes.find((n) => n.name === "clear")?.documentation).toBe(
      "Invalidates all cached records.",
    );
    expect(
      nodes.find((n) => n.name === "undocumented")?.documentation,
    ).toBeUndefined();
    // A declaration's comment must not be attributed to its containing file.
    await fs.writeFile(
      path.join(repo, "src/documented.ts"),
      "/** Declares a single function. */\nexport function single() {}\n",
    );
    const second = analyzeSnapshot(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "comments",
    );
    expect(
      Object.values(second.nodes).find((n) => n.name === "documented.ts")
        ?.documentation,
    ).toBeUndefined();
  });
  it("preserves identity through body edits and detects implementation-only and textual changes", async () => {
    const { repo, store } = await fixture();
    const a = await store.capture(repo, "tsconfig.json"),
      g1 = analyzeSnapshot(repo, a, "fixture");
    const filename = path.join(repo, "src/services/retrieval-service.ts");
    const original = await fs.readFile(filename, "utf8");
    await fs.writeFile(
      filename,
      "\n\n" +
        original.replace(
          "query.trim().toLowerCase()",
          "query.toLowerCase().trim()",
        ),
    );
    const b = await store.capture(repo, "tsconfig.json"),
      g2 = analyzeSnapshot(repo, b, "fixture");
    const one = Object.values(g1.nodes).find((n) => n.name === "retrieve")!,
      two = Object.values(g2.nodes).find((n) => n.name === "retrieve")!;
    expect(one.id).toBe(two.id);
    const diff = compareGraphs(g1, g2);
    expect(diff.nodes[one.id].reasons).toContain("Implementation");
    expect(diff.affected[g1.rootId]).toBeGreaterThan(0);
    await fs.writeFile(filename, original + "\n// Documentation only\n");
    const text = compareGraphs(
      g1,
      analyzeSnapshot(
        repo,
        await store.capture(repo, "tsconfig.json"),
        "fixture",
      ),
    );
    expect(
      Object.values(text.nodes).some((n) => n.reasons.includes("Source text")),
    ).toBe(true);
  });
  it("historical analysis reads historical files and never mutates Git index or current files", async () => {
    const { repo, store } = await fixture();
    const status = await git(repo, ["ls-files", "--stage"]);
    const filename = path.join(repo, "src/services/retrieval-service.ts");
    await fs.writeFile(
      filename,
      (await fs.readFile(filename, "utf8")).replace(
        "class RetrievalService",
        "class UpdatedService",
      ),
    );
    const originalWorking = await fs.readFile(filename, "utf8");
    const before = await store.commit(repo, "HEAD", "tsconfig.json"),
      current = await store.capture(repo, "tsconfig.json");
    const old = analyzeSnapshot(repo, before, "fixture"),
      next = analyzeSnapshot(repo, current, "fixture");
    expect(
      Object.values(old.nodes).some((n) => n.name === "RetrievalService"),
    ).toBe(true);
    expect(
      Object.values(old.nodes).some((n) => n.name === "UpdatedService"),
    ).toBe(false);
    expect(
      Object.values(next.nodes).some((n) => n.name === "UpdatedService"),
    ).toBe(true);
    expect(await fs.readFile(filename, "utf8")).toBe(originalWorking);
    expect(await git(repo, ["ls-files", "--stage"])).toBe(status);
  });
  it("updates a reused language service after new files and handles invalid source truthfully", async () => {
    const { repo, store } = await fixture();
    const analyzer = new TypeScriptAnalyzer();
    const first = analyzer.analyze(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
    );
    await fs.writeFile(
      path.join(repo, "src/new.ts"),
      "export function added() { return 1; }",
    );
    const second = analyzer.analyze(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
      2,
    );
    expect(Object.values(second.nodes).some((n) => n.name === "added")).toBe(
      true,
    );
    await fs.writeFile(
      path.join(repo, "src/services/retrieval-service.ts"),
      "export class RetrievalService { broken( ",
    );
    const partial = analyzer.analyze(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
      3,
    );
    expect(partial.completeness).toBe("partial");
    expect(
      Object.values(compareGraphs(first, partial).nodes).some(
        (c) => c.kind === "unknown",
      ),
    ).toBe(true);
    analyzer.dispose();
  });
  it("reuses and disposes analysis across commits with linked dependency paths", async () => {
    const { repo, store } = await fixture();
    await fs.writeFile(
      path.join(repo, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
          allowImportingTsExtensions: true,
          noEmit: true,
        },
        include: ["**/*.ts"],
        exclude: ["**/*.test.ts", "node_modules"],
      }),
    );
    const dependency = path.join(repo, "packages/dependency");
    await fs.mkdir(dependency, { recursive: true });
    await fs.writeFile(
      path.join(dependency, "package.json"),
      JSON.stringify({
        name: "dependency",
        version: "1.0.0",
        types: "index.ts",
      }),
    );
    await fs.writeFile(
      path.join(dependency, "index.ts"),
      "export interface Value { text: string }",
    );
    await fs.mkdir(path.join(repo, "node_modules"), { recursive: true });
    await fs.symlink(dependency, path.join(repo, "node_modules/dependency"));
    await fs.symlink(dependency, path.join(repo, "node_modules/alias"));
    await fs.writeFile(
      path.join(repo, "src/linked.ts"),
      'import type { Value as A } from "dependency"; import type { Value as B } from "alias"; import type { Value as C } from "../packages/dependency/index.ts"; export function linked(value: A): B & C { return value; }',
    );
    const analyzer = new TypeScriptAnalyzer();
    try {
      const current = await store.capture(repo, "tsconfig.json");
      const first = analyzer.analyze(repo, current, "linked");
      expect(first.diagnostics).toEqual([]);
      const imported = Object.values(first.edges).filter(
        (edge) =>
          edge.kind === "imports" &&
          ["dependency", "alias"].includes(edge.expression ?? ""),
      );
      expect(imported.length).toBeGreaterThan(0);
      for (const edge of imported)
        expect(first.nodes[edge.to ?? ""]?.sources[0]?.path).toBe(
          "packages/dependency/index.ts",
        );
      expect(Object.values(first.nodes).some((n) => n.name === "linked")).toBe(
        true,
      );
      const historical = await store.commit(repo, "HEAD", "tsconfig.json");
      const before = analyzer.analyze(repo, historical, "linked");
      expect(Object.values(before.nodes).some((n) => n.name === "linked")).toBe(
        false,
      );
      const after = analyzer.analyze(repo, current, "linked");
      expect(after.diagnostics).toEqual([]);
      expect(Object.values(after.nodes).some((n) => n.name === "linked")).toBe(
        true,
      );
    } finally {
      analyzer.dispose();
    }
  });
  it("projects bounded subgraphs, retains typed aggregation, and reconciles actual declarations", async () => {
    const { repo, store } = await fixture();
    const before = analyzeSnapshot(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
    );
    const src = Object.values(before.nodes).find(
      (n) => n.kind === "module" && n.name === "src",
    )!;
    const p = projectGraph(before, { expanded: [src.id] });
    expect(p.nodes.length).toBeLessThan(Object.keys(before.nodes).length);
    expect(p.edges.some((e) => e.kind === "imports")).toBe(true);
    expect(p.edges.every((e) => e.members.length > 0)).toBe(true);
    expect(projectGraph(before, { limit: 1 }).nodes.length).toBe(1);
    const parent = Object.values(before.nodes).find(
      (n) => n.kind === "file" && n.name === "retrieval-service.ts",
    )!;
    const patch: ArchitecturePatch = {
      ...emptyPatch(1),
      operations: [
        {
          id: "op",
          type: "addNode",
          nodeId: "proposed:cache",
          kind: "class",
          name: "CacheService",
          parent: { id: parent.id },
        },
      ],
    };
    expect(validatePatch(patch, before)).toEqual([]);
    const filename = path.join(repo, "src/services/retrieval-service.ts");
    await fs.appendFile(filename, "\nexport class CacheService {}\n");
    const after = analyzeSnapshot(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
    );
    expect(reconcile(patch, before, after).results[0].status).toBe("present");
  });
  it("protects paths and escaping symlinks", async () => {
    const { root, repo } = await fixture();
    await expect(safePath(repo, "../escape", true)).rejects.toThrow();
    await expect(safePath(repo, ".git/config")).rejects.toThrow();
    await fs.symlink(root, path.join(repo, "outside"));
    await expect(safePath(repo, "outside/new.ts", true)).rejects.toThrow(
      "Symlink",
    );
  });
});
describe("live workflow", () => {
  it("watches external edits and completes an attributed caching task while preserving existing changes", async () => {
    const { root, repo } = await fixture();
    const workspace = new Workspace(path.join(root, "workspace"), true);
    try {
      const opened = await workspace.open(repo);
      expect(opened.state).toBeTruthy();
      const file = path.join(repo, "src/services/retrieval-service.ts");
      await fs.appendFile(file, "\n// Existing user work must survive.\n");
      await waitFor(() => workspace.state!.graph.revision > 1);
      const before = await fs.readFile(file, "utf8");
      const initialRevision = workspace.state!.graph.revision;
      const services = Object.values(workspace.state!.graph.nodes).find(
        (n) => n.name === "services" && n.kind === "module",
      )!;
      const patch = {
        ...workspace.state!.patch,
        revision: 1,
        operations: [
          {
            id: "cache",
            type: "addNode" as const,
            nodeId: "proposed:cache",
            kind: "class" as const,
            name: "CacheService",
            parent: { id: services.id },
            intendedFile: "src/services/cache-service.ts",
          },
        ],
      };
      await workspace.updatePatch(patch);
      const task = await workspace.start({
        mode: "implement",
        prompt: "Add caching and invalidation",
        selectedIds: [],
        shellTrusted: false,
      });
      await waitFor(() => task.status !== "running");
      expect(task.status, task.error).toBe("completed");
      expect(workspace.state!.graph.revision).toBeGreaterThan(initialRevision);
      expect(await fs.readFile(file, "utf8")).toContain(
        "// Existing user work must survive.",
      );
      expect(
        (await workspace.store!.get(task.baselineId)).files[
          "src/services/retrieval-service.ts"
        ].content,
      ).toBe(before);
      expect(task.diff).toBeTruthy();
      expect(
        Object.values(task.diff!.nodes).some((c) => c.kind === "added"),
      ).toBe(true);
      expect(
        task.attribution?.every((a) => a.classification === "controlled"),
      ).toBe(true);
      expect(task.reconciliation!.results[0].status).toBe("present");
      const runtimeTest = `import assert from 'node:assert/strict';const {RetrievalService}=await import(${JSON.stringify(pathToFileURL(path.join(repo, "src/services/retrieval-service.ts")).href)});const {QueryRepository}=await import(${JSON.stringify(pathToFileURL(path.join(repo, "src/repositories/query-repository.ts")).href)});let calls=0;const queries=new QueryRepository();const service=new RetrievalService({search:async q=>{calls++;return [{id:'1',title:q,score:1}];}},queries);assert.equal((await service.retrieve(' HELLO '))[0].title,'hello');await service.retrieve('hello');assert.equal(calls,1);service.invalidate(' HELLO ');await service.retrieve('hello');assert.equal(calls,2);assert.deepEqual(await service.retrieve(' '),[]);service.invalidate();await service.retrieve('hello');assert.equal(calls,3);assert.equal(queries.recent().length,4);`;
      await promisify(execFile)(process.execPath, [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        runtimeTest,
      ]);
      await workspace.review(task.id);
      expect(workspace.state!.patch.operations).toHaveLength(0);
    } finally {
      await workspace.close();
    }
  });
});

describe("review and task lifecycle", () => {
  it("retains removed components and matches a unique renamed callable", async () => {
    const { repo, store } = await fixture();
    const before = analyzeSnapshot(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
    );
    const filename = path.join(repo, "src/repositories/query-repository.ts");
    await fs.writeFile(
      filename,
      (await fs.readFile(filename, "utf8")).replace("recent()", "latest()"),
    );
    const after = analyzeSnapshot(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
    );
    const diff = compareGraphs(before, after),
      old = Object.values(before.nodes).find((n) => n.name === "recent")!,
      next = Object.values(after.nodes).find((n) => n.name === "latest")!;
    expect(diff.correspondence[old.id]).toBe(next.id);
    expect(diff.nodes[next.id].reasons).toContain("Moved or renamed");
    await fs.rm(filename);
    const removed = compareGraphs(
      after,
      analyzeSnapshot(
        repo,
        await store.capture(repo, "tsconfig.json"),
        "fixture",
      ),
    );
    expect(removed.graph.nodes[next.id]).toBeTruthy();
    expect(removed.nodes[next.id].kind).toBe("unknown"); // The broken import reduces analysis coverage.
  });
  it("cancels without rollback and queues a later task with its own baseline", async () => {
    const { root, repo } = await fixture();
    const workspace = new Workspace(path.join(root, "workspace"), true);
    try {
      await workspace.open(repo);
      const first = await workspace.start({
        mode: "ask",
        prompt: "[test:slow] explain",
        selectedIds: [],
        shellTrusted: false,
      });
      await workspace.enqueue({
        mode: "ask",
        prompt: "follow-up explanation",
        selectedIds: [],
        shellTrusted: false,
      });
      await waitFor(
        () =>
          workspace.state!.tasks.length === 2 &&
          workspace.state!.tasks.every((t) => t.status !== "running"),
      );
      expect(workspace.state!.tasks[1].baselineId).not.toBe(first.baselineId);
      expect(workspace.state!.tasks[1].sessionId).toBe(first.sessionId);
      const task = await workspace.start({
        mode: "implement",
        prompt: "[test:slow] cache",
        selectedIds: [],
        shellTrusted: false,
      });
      await workspace.cancel();
      await waitFor(() => task.status !== "running");
      expect(task.status).toBe("cancelled");
      await expect(
        fs.access(path.join(repo, "src/services/cache-service.ts")),
      ).rejects.toThrow();
    } finally {
      await workspace.close();
    }
  });
  it("persists proposals, layouts and review records across workspace reopen", async () => {
    const { root, repo } = await fixture();
    const data = path.join(root, "workspace"),
      one = new Workspace(data, true);
    let taskId = "",
      changedTaskId = "";
    try {
      await one.open(repo);
      await one.setLayouts({ demo: { x: 40, y: 60 } });
      const task = await one.start({
        mode: "ask",
        prompt: "Explain the application",
        selectedIds: [],
        shellTrusted: false,
      });
      await waitFor(() => task.status !== "running");
      await one.review(task.id);
      taskId = task.id;
      expect(one.publicState()!.tasks[0]).not.toHaveProperty("diff");
      const changed = await one.start({
        mode: "implement",
        prompt: "Add caching",
        selectedIds: [],
        shellTrusted: false,
      });
      await waitFor(() => changed.status !== "running");
      changedTaskId = changed.id;
      expect(one.publicState()!.tasks.at(-1)?.hasChanges).toBe(true);
      expect(one.publicState()!.tasks.at(-1)).not.toHaveProperty("diff");
    } finally {
      await one.close();
    }
    const two = new Workspace(data, true);
    try {
      await two.open(repo);
      expect(two.state!.tasks.find((t) => t.id === taskId)?.reviewed).toBe(
        true,
      );
      expect(two.getLayouts()).toEqual({ demo: { x: 40, y: 60 } });
      expect(
        (await two.taskDiff(changedTaskId)).files?.some((f) =>
          f.path.includes("cache-service"),
        ),
      ).toBe(true);
    } finally {
      await two.close();
    }
  });
});

it("rejects controlled writes when a file changes after Pi reads it", async () => {
  const { repo } = await fixture();
  const { GuardedWorkspaceFiles } = await import(
    "../../packages/pi-adapter/src/filesystem.ts"
  );
  const journal: unknown[] = [],
    guarded = new GuardedWorkspaceFiles(repo, (record) => journal.push(record));
  const file = path.join(repo, "src/index.ts");
  await expect(guarded.writeFile(file, "overwrite")).rejects.toThrow(
    "has not been read",
  );
  await guarded.readFile(file);
  await fs.appendFile(file, "\n// external edit\n");
  await expect(guarded.writeFile(file, "overwrite")).rejects.toThrow(
    "File changed",
  );
  expect(await fs.readFile(file, "utf8")).toContain("external edit");
  await guarded.readFile(file);
  await guarded.writeFile(
    file,
    (await fs.readFile(file, "utf8")) + "// intentional edit\n",
  );
  expect(journal).toHaveLength(1);
});

it("keeps ignored and symlink targets outside controlled editing scope", async () => {
  const { repo } = await fixture();
  const { GuardedWorkspaceFiles } = await import(
    "../../packages/pi-adapter/src/filesystem.ts"
  );
  const guarded = new GuardedWorkspaceFiles(repo, () => {});
  await fs.writeFile(path.join(repo, ".gitignore"), "secret.txt\n");
  await fs.writeFile(path.join(repo, "secret.txt"), "user secret");
  await guarded.readFile(path.join(repo, "secret.txt"));
  await expect(
    guarded.writeFile(path.join(repo, "secret.txt"), "overwrite"),
  ).rejects.toThrow("Ignored");
  await fs.symlink(
    path.join(repo, "src/index.ts"),
    path.join(repo, "alias.ts"),
  );
  await guarded.readFile(path.join(repo, "alias.ts"));
  await expect(
    guarded.writeFile(path.join(repo, "alias.ts"), "overwrite"),
  ).rejects.toThrow("canonical");
  expect(await fs.readFile(path.join(repo, "secret.txt"), "utf8")).toBe(
    "user secret",
  );
});

it("loads configured ambient types and distinguishes static and instance members", async () => {
  const { repo, store } = await fixture();
  await fs.symlink(
    path.resolve("node_modules"),
    path.join(repo, "node_modules"),
    "dir",
  );
  await fs.writeFile(
    path.join(repo, "src/node-service.ts"),
    "import {readFile} from 'node:fs/promises';\nexport async function loadText(file: string): Promise<string> { return readFile(file, 'utf8'); }\nexport class Dual { static load(): number { return 1; } load(): number { return 2; } }\n",
  );
  const config = JSON.parse(
    await fs.readFile(path.join(repo, "tsconfig.json"), "utf8"),
  );
  config.compilerOptions.types = ["node"];
  await fs.writeFile(path.join(repo, "tsconfig.json"), JSON.stringify(config));
  const snapshot = await store.capture(repo, "tsconfig.json"),
    graph = analyzeSnapshot(repo, snapshot, "fixture");
  expect(graph.diagnostics).toEqual([]);
  const methods = Object.values(graph.nodes).filter((n) => n.name === "load");
  expect(methods).toHaveLength(2);
  expect(methods[0].id).not.toBe(methods[1].id);
  expect(methods.some((n) => n.signature?.startsWith("static "))).toBe(true);
  expect(
    Object.values(graph.edges).some(
      (e) =>
        e.kind === "imports" &&
        e.expression === "node:fs/promises" &&
        e.resolution === "resolved",
    ),
  ).toBe(true);
});

it("lets a review question inspect deleted code through its recorded snapshot", async () => {
  const { root, repo } = await fixture();
  await fs.writeFile(
    path.join(repo, "src/retired.ts"),
    "export function retired(): number { return 7; }\n",
  );
  await git(repo, ["add", "."]);
  await git(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@local",
    "commit",
    "-m",
    "Add retired component",
  ]);
  const workspace = new Workspace(path.join(root, "workspace"), true);
  try {
    await workspace.open(repo);
    const retired = Object.values(workspace.require().graph.nodes).find(
      (n) => n.name === "retired",
    )!;
    await fs.rm(path.join(repo, "src/retired.ts"));
    await workspace.refresh();
    const diff = await workspace.compare("HEAD", "WORKTREE");
    expect(diff.nodes[retired.id].kind).toBe("removed");
    expect(workspace.require().graph.nodes[retired.id]).toBeUndefined();
    expect((await workspace.source(retired.sources[0])).content).toContain(
      "return 7",
    );
    const task = await workspace.start({
      mode: "ask",
      prompt: "Explain the removed function",
      selectedIds: [retired.id],
      includeComparison: true,
      shellTrusted: false,
    });
    await waitFor(() => task.status !== "running");
    expect(task.status, task.error).toBe("completed");
  } finally {
    await workspace.close();
  }
});

it("watches a repository even when an ancestor directory is named .arch-data", async () => {
  const { root, repo } = await fixture();
  const parent = path.join(root, ".arch-data");
  await fs.mkdir(parent);
  const moved = path.join(parent, "repo");
  await fs.rename(repo, moved);
  const workspace = new Workspace(path.join(root, "state"), true);
  try {
    await workspace.open(moved);
    await fs.appendFile(
      path.join(moved, "src/index.ts"),
      "\nexport function watchedAddition() { return 1; }\n",
    );
    await waitFor(() =>
      Object.values(workspace.require().graph.nodes).some(
        (n) => n.name === "watchedAddition",
      ),
    );
  } finally {
    await workspace.close();
  }
});

it("does not fall back to current source when the repository lives under node_modules", async () => {
  const { root, repo, store } = await fixture();
  const parent = path.join(root, "node_modules");
  await fs.mkdir(parent);
  const moved = path.join(parent, "repo");
  await fs.rename(repo, moved);
  await fs.appendFile(
    path.join(moved, "src/index.ts"),
    "\nimport { later } from './later.ts';\nexport function useLater(): number { return later(); }\n",
  );
  await git(moved, ["add", "."]);
  await git(moved, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@local",
    "commit",
    "-m",
    "Unresolved baseline",
  ]);
  await fs.writeFile(
    path.join(moved, "src/later.ts"),
    "export function later(): number { return 7; }",
  );
  const historic = analyzeSnapshot(
    moved,
    await store.commit(moved, "HEAD", "tsconfig.json"),
    "fixture",
  );
  expect(historic.diagnostics.some((d) => d.message.includes("later.ts"))).toBe(
    true,
  );
  const current = analyzeSnapshot(
    moved,
    await store.capture(moved, "tsconfig.json"),
    "fixture",
  );
  expect(current.diagnostics).toEqual([]);
});

it("keeps callback targets unresolved and compares their distinct call expressions", async () => {
  const { repo, store } = await fixture();
  const filename = path.join(repo, "src/callbacks.ts");
  await fs.writeFile(
    filename,
    "export function invoke(first: () => string, second: () => string): string { return first() + second(); }",
  );
  const before = analyzeSnapshot(
    repo,
    await store.capture(repo, "tsconfig.json"),
    "fixture",
  );
  const first = Object.values(before.edges).find(
      (e) => e.kind === "calls" && e.expression === "first",
    )!,
    second = Object.values(before.edges).find(
      (e) => e.kind === "calls" && e.expression === "second",
    )!;
  expect(first.resolution).toBe("unresolved");
  expect(second.resolution).toBe("unresolved");
  await fs.writeFile(
    filename,
    "export function invoke(first: () => string, second: () => string): string { return second(); }",
  );
  const after = analyzeSnapshot(
      repo,
      await store.capture(repo, "tsconfig.json"),
      "fixture",
    ),
    diff = compareGraphs(before, after);
  expect(diff.edges[first.id]).toBe("removed");
  expect(diff.edges[second.id]).toBeUndefined();
});

it("opens an app inside a large monorepo without snapshotting unrelated assets or data", async () => {
  const { repo, store } = await fixture();
  await fs.mkdir(path.join(repo, "apps/attorney"), { recursive: true });
  await fs.mkdir(path.join(repo, "apps/marketing/public"), { recursive: true });
  await fs.writeFile(
    path.join(repo, "apps/attorney/tsconfig.json"),
    JSON.stringify({ compilerOptions: { types: [] }, include: ["*.ts"] }),
  );
  await fs.writeFile(
    path.join(repo, "apps/attorney/chat.ts"),
    'export function chat() { return "Ask Presolve"; }',
  );
  await fs.writeFile(
    path.join(repo, "apps/attorney/archive.json"),
    Buffer.alloc(2 * 1024 * 1024, 32),
  );
  await fs.writeFile(
    path.join(repo, "apps/marketing/public/giant.svg"),
    Buffer.alloc(21 * 1024 * 1024, 32),
  );
  await git(repo, ["add", "."]);
  await git(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@local",
    "commit",
    "-m",
    "monorepo",
  ]);
  const index = await git(repo, ["ls-files", "--stage"]);
  const w = new Workspace(path.join(repo, "../monorepo-data"), true);
  try {
    const result = await w.open(path.join(repo, "apps/attorney"));
    expect(result.state?.configPath).toBe("apps/attorney/tsconfig.json");
    expect(
      Object.values(w.require().graph.nodes).some((n) => n.name === "chat"),
    ).toBe(true);
    const matches = await w.search("ask presolve");
    expect(matches.results[0]?.path).toBe("apps/attorney/chat.ts");
    const before = await store.commit(
      repo,
      "HEAD",
      "apps/attorney/tsconfig.json",
    );
    const after = await store.capture(repo, "apps/attorney/tsconfig.json");
    expect(before.files["apps/marketing/public/giant.svg"]).toBeUndefined();
    expect(after.files["apps/attorney/archive.json"]).toBeUndefined();
    expect(Object.keys(before.files).sort()).toEqual(
      Object.keys(after.files).sort(),
    );
    expect(after.warnings.join()).toContain("scope");
    expect(await git(repo, ["ls-files", "--stage"])).toBe(index);
  } finally {
    await w.close();
  }
});
