import path from "node:path";
import { promises as fs } from "node:fs";
import chokidar, { type FSWatcher } from "chokidar";
import { randomUUID } from "node:crypto";
import {
  compareSourceFiles,
  compareGraphs,
  reconcile,
  emptyPatch,
  validatePatch,
  type WorkspaceState,
  type WorkspaceEvent,
  type ArchitecturePatch,
  type AgentTask,
  type SourceAnchor,
  type SourceSnapshot,
  type CodeGraphSnapshot,
} from "@arch/core";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { resolveAgentModel } from "@arch/pi-adapter";
import { PiAdapter, contextFor, type AdapterEvent } from "@arch/pi-adapter";
import { AnalysisWorker } from "./analysis.ts";
import {
  SnapshotStore,
  git,
  repositoryRoot,
  discoverConfigs,
  digest,
  atomicJson,
  maybeGit,
} from "./repository.ts";
export class Workspace {
  state?: WorkspaceState;
  store?: SnapshotStore;
  private worker = new AnalysisWorker();
  private searchSnapshot?: SourceSnapshot;
  private watcher?: FSWatcher;
  private dependencyWatcher?: FSWatcher;
  private adapter: PiAdapter;
  private subscribers = new Set<(e: WorkspaceEvent) => void>();
  private timer?: NodeJS.Timeout;
  private generation = 0;
  private analysisEpoch = 0;
  private finalizing = false;
  private sequence = 0;
  private activeBaseline?: CodeGraphSnapshot;
  private events: WorkspaceEvent[] = [];
  private refreshQueue = Promise.resolve();
  private active?: AgentTask;
  private execution?: Promise<void>;
  private cancelled = false;
  private shell = false;
  private journal: { path: string; beforeHash: unknown; afterHash: unknown }[] =
    [];
  private apiKey?: string;
  private keyProvider?: string;
  private layouts: Record<string, unknown> = {};
  private persistence = Promise.resolve();
  private directory = "";
  private queue: { id: string; input: Parameters<Workspace["start"]>[0] }[] =
    [];
  private lastComparison?: ReturnType<typeof compareGraphs>;
  private switchingBranch = false;
  constructor(
    public dataDir: string,
    public testAgent = false,
  ) {
    this.adapter = new PiAdapter(
      () => this.require().graph,
      (anchor) => this.source(anchor),
      (query) => this.search(query),
    );
  }
  require() {
    if (!this.state) throw new Error("Open a repository first");
    return this.state;
  }
  emit(type: string, data: unknown, taskId?: string) {
    const s = this.state;
    const event: WorkspaceEvent = {
      schemaVersion: 1,
      sequence: ++this.sequence,
      type,
      revision: s?.graph.revision,
      taskId,
      data,
    };
    if (s) s.sequence = event.sequence;
    this.events.push(event);
    this.events = this.events.slice(-500);
    for (const fn of this.subscribers) fn(event);
  }
  subscribe(fn: (e: WorkspaceEvent) => void, last?: number) {
    this.subscribers.add(fn);
    if (last && this.events.some((e) => e.sequence === last))
      for (const event of this.events.filter((e) => e.sequence > last))
        fn(event);
    else
      fn({
        schemaVersion: 1,
        sequence: this.state?.sequence ?? 0,
        type: "reload",
        data: null,
      });
    return () => this.subscribers.delete(fn);
  }
  async open(input: string, configPath?: string, inferred = false) {
    if (this.switchingBranch)
      throw new Error("Wait for the branch switch to finish");
    return this.openRepository(input, configPath, inferred);
  }
  private async openRepository(
    input: string,
    configPath?: string,
    inferred = false,
  ) {
    if (this.active)
      throw new Error("Cancel the running task before switching repositories");
    const generation = ++this.generation;
    await this.watcher?.close();
    await this.dependencyWatcher?.close();
    if (this.timer) clearTimeout(this.timer);
    await this.refreshQueue;
    const root = await repositoryRoot(input),
      configs = await discoverConfigs(root);
    if (configPath && !configs.includes(configPath))
      throw new Error("Configuration is not a discovered project");
    const requested = path
      .relative(root, await fs.realpath(path.resolve(input)))
      .replaceAll("\\", "/");
    if (!configPath && requested) {
      const scoped = configs.filter((c) => c.startsWith(requested + "/"));
      if (scoped.length === 1) configPath = scoped[0];
    }
    if (!configPath && configs.length > 1)
      return { needsProject: true, root, configs };
    if (!configPath && configs.length === 1) configPath = configs[0];
    if (!configPath && !inferred) return { needsInferred: true, root, configs };
    const workspaceId = digest(root + "\0" + (configPath ?? "inferred")).slice(
      0,
      16,
    );
    this.directory = path.join(this.dataDir, workspaceId);
    this.store = new SnapshotStore(this.directory);
    const snapshot = await this.store.capture(root, configPath);
    const graph = await this.worker.analyze(root, snapshot, workspaceId, 1);
    if (generation !== this.generation)
      throw new Error("Workspace open superseded");
    this.searchSnapshot = snapshot;
    let previous: Partial<WorkspaceState> & {
      layouts?: Record<string, unknown>;
    } = {};
    try {
      previous = JSON.parse(
        await fs.readFile(path.join(this.directory, "workspace.json"), "utf8"),
      );
    } catch {}
    this.lastComparison = undefined;
    this.queue = [];
    const tasks = previous.tasks ?? [];
    for (const task of tasks) {
      if (
        task.diff &&
        !Object.keys(task.diff.nodes).length &&
        !Object.keys(task.diff.edges).length &&
        !task.diff.files?.length
      ) {
        delete task.diff;
        delete task.reconciliation;
        task.hasChanges = false;
      }
      if (task.status === "running") {
        task.status = "failed";
        task.error =
          "Application stopped during task; existing edits were preserved.";
      }
    }
    this.layouts = previous.layouts ?? {};
    this.events = [];
    this.state = {
      root,
      workspaceId,
      configPath,
      configs,
      graph,
      patch: previous.patch ?? emptyPatch(graph.revision),
      tasks,
      branch: snapshot.branch,
      status: snapshot.status,
      sessions: previous.sessions ?? [],
      sequence: this.sequence,
    };
    const watchScope =
      configPath && path.dirname(configPath) !== "."
        ? [
            path.join(root, path.dirname(configPath)),
            path.join(root, "packages"),
            ...[
              "package.json",
              "pnpm-lock.yaml",
              "package-lock.json",
              "tsconfig.json",
              ".git/HEAD",
              ".git/index",
              ".git/refs/heads",
            ].map((p) => path.join(root, p)),
          ]
        : [root];
    this.watcher = chokidar.watch(watchScope, {
      usePolling: Object.keys(graph.nodes).length > 10000,
      interval: 1500,
      binaryInterval: 3000,
      ignoreInitial: true,
      ignored: (p) =>
        path
          .relative(root, p)
          .split(path.sep)
          .some((s) =>
            [
              "node_modules",
              "dist",
              "coverage",
              "public",
              ".next",
              ".arch-data",
            ].includes(s),
          ) ||
        (p.includes(path.sep + ".git" + path.sep) &&
          !/^((HEAD|index|packed-refs)$|refs($|\/heads($|\/)))/.test(
            p.split(path.sep + ".git" + path.sep)[1],
          )),
      atomic: true,
      awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 40 },
    });
    this.watcher.on("all", () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(
        () => void this.refresh().catch((e) => this.failRefresh(e)),
        250,
      );
    });
    this.watcher.on("error", (e) => this.failRefresh(e));
    await new Promise<void>((resolve) => this.watcher!.once("ready", resolve));
    this.dependencyWatcher = chokidar.watch(
      [".package-lock.json", ".pnpm/lock.yaml"].map((p) =>
        path.join(root, "node_modules", p),
      ),
      { ignoreInitial: true, usePolling: true, interval: 2000 },
    );
    this.dependencyWatcher.on("error", (e) => this.failRefresh(e));
    this.dependencyWatcher.on(
      "all",
      () => void this.refresh().catch((e) => this.failRefresh(e)),
    );
    await this.persist();
    this.emit("workspace", null);
    return { state: this.publicState()! };
  }
  async commits(selected: string[] = []) {
    const { root } = this.require();
    const history = await maybeGit(root, [
      "log",
      "--all",
      "--max-count=100",
      "--date=short",
      "--format=%H%x00%ad%x00%s",
      "HEAD",
    ]);
    const selectedCommits = await Promise.all(
      selected
        .filter((ref) => /^[a-f0-9]{7,40}$/i.test(ref))
        .slice(0, 2)
        .map((ref) =>
          maybeGit(root, [
            "show",
            "--no-patch",
            "--date=short",
            "--format=%H%x00%ad%x00%s",
            ref,
          ]),
        ),
    );
    const entries = [...selectedCommits, history]
      .join("\n")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, date, ...subject] = line.split("\0");
        return { hash, date, subject: subject.join(" ") };
      });
    return [
      ...new Map(entries.map((commit) => [commit.hash, commit])).values(),
    ];
  }
  async branches() {
    const { root } = this.require();
    const [refs, current, head, status, reviewRefs] = await Promise.all([
      git(root, [
        "for-each-ref",
        "--format=%(refname:short)%00%(worktreepath)",
        "refs/heads",
      ]),
      maybeGit(root, ["branch", "--show-current"]),
      maybeGit(root, ["rev-parse", "--short", "HEAD"]),
      git(root, ["status", "--porcelain=v1", "--untracked-files=normal"]),
      git(root, [
        "for-each-ref",
        "--format=%(refname:short)",
        "refs/heads",
        "refs/remotes",
      ]),
    ]);
    return {
      reviewRefs: reviewRefs
        .split("\n")
        .filter((ref) => ref && !ref.endsWith("/HEAD")),
      current: current.trim(),
      head: head.trim(),
      dirty: !!status.trim(),
      branches: refs
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [name, worktree] = line.split("\0");
          return {
            name,
            checkedOutElsewhere:
              !!worktree && path.resolve(worktree) !== path.resolve(root),
          };
        }),
    };
  }
  async switchBranch(branch: string) {
    if (this.active || this.switchingBranch)
      throw new Error(
        "Finish or stop the active task before switching branches",
      );
    const { root, configPath } = this.require();
    this.switchingBranch = true;
    let watchersClosed = false;
    let switched = false;
    try {
      const refs = await this.branches();
      const target = refs.branches.find((item) => item.name === branch);
      if (!target) throw new Error("Select an existing local branch");
      if (target.checkedOutElsewhere)
        throw new Error("That branch is checked out in another worktree");
      if (branch === refs.current) return { state: this.publicState()! };
      if (refs.dirty)
        throw new Error(
          "Commit or stash your uncommitted files before switching branches",
        );
      await this.watcher?.close();
      await this.dependencyWatcher?.close();
      watchersClosed = true;
      if (this.timer) clearTimeout(this.timer);
      ++this.generation;
      await this.refreshQueue;
      if (
        (
          await git(root, [
            "status",
            "--porcelain=v1",
            "--untracked-files=normal",
          ])
        ).trim()
      )
        throw new Error(
          "Files changed before checkout. Commit or stash them and retry",
        );
      await git(root, [
        "switch",
        "--no-guess",
        "--no-overwrite-ignore",
        "--no-recurse-submodules",
        "--",
        branch,
      ]);
      switched = true;
      const configs = await discoverConfigs(root);
      const result = await this.openRepository(
        root,
        configPath && configs.includes(configPath) ? configPath : undefined,
      );
      if (!result.state) this.state = undefined;
      return result;
    } catch (error) {
      if (watchersClosed && !switched) {
        try {
          await this.openRepository(root, configPath, !configPath);
        } catch {}
      }
      if (switched) {
        this.failRefresh(error);
        if (this.state) this.state.branch = branch;
        throw new Error(
          `Switched to ${branch}, but analysis could not reopen. Open the repository again. ${String(error)}`,
        );
      }
      throw error;
    } finally {
      this.switchingBranch = false;
    }
  }
  private failRefresh(error: unknown) {
    if (this.state) {
      this.state.graph = { ...this.state.graph, completeness: "stale" };
      this.state.error = String(error);
      this.emit("analysis-error", { message: String(error) });
    }
  }
  refresh(): Promise<void> {
    if (this.switchingBranch) return Promise.resolve();
    const generation = this.generation;
    const run = async () => {
      if (generation !== this.generation || !this.state) return;
      const epoch = ++this.analysisEpoch;
      const s = this.state;
      const snapshot = await this.store!.capture(s.root, s.configPath);
      if (this.active?.baselineId) {
        const base = await this.store!.get(this.active.baselineId);
        if (base.head !== snapshot.head || base.branch !== snapshot.branch) {
          this.cancelled = true;
          void this.adapter.cancel();
          this.active.error =
            "Git HEAD or branch changed during the task; execution stopped.";
        }
      }
      const graph = await this.worker.analyze(
        s.root,
        snapshot,
        s.workspaceId,
        s.graph.revision + 1,
      );
      if (generation !== this.generation || epoch !== this.analysisEpoch)
        return;
      s.graph = graph;
      this.searchSnapshot = snapshot;
      if (this.active && this.activeBaseline && !this.finalizing)
        this.active.diff = {
          ...compareGraphs(this.activeBaseline, graph),
          files: compareSourceFiles(
            await this.store!.get(this.active.baselineId),
            snapshot,
          ),
        };
      s.status = snapshot.status;
      s.branch = snapshot.branch;
      s.error = undefined;
      this.emit("graph", null);
    };
    const promise = this.refreshQueue.then(run);
    this.refreshQueue = promise.catch(() => {});
    return promise;
  }
  async search(query: string) {
    const s = this.require();
    const q = query.trim().toLowerCase().slice(0, 160);
    if (q.length < 2) return { revision: s.graph.revision, results: [] };
    const snapshot =
      this.searchSnapshot ?? (await this.store!.get(s.graph.sourceSnapshotId));
    const results: {
      id: string;
      name: string;
      path: string;
      excerpt: string;
      score: number;
    }[] = [];
    const fileIds = new Map(
      Object.values(s.graph.nodes)
        .filter((node) => node.kind === "file")
        .map((node) => [node.sources[0]?.path, node.id]),
    );
    for (const [filename, file] of Object.entries(snapshot.files)) {
      if (!/\.(?:[cm]?[jt]sx?)$/.test(filename)) continue;
      const content = file.content;
      const index = content.toLowerCase().indexOf(q);
      const nameMatch = filename.toLowerCase().includes(q);
      if (!nameMatch && index < 0) continue;
      results.push({
        id: fileIds.get(filename) ?? "",
        name: path.basename(filename),
        path: filename,
        excerpt:
          index < 0
            ? "Filename match"
            : content
                .slice(
                  Math.max(0, content.lastIndexOf("\n", index) + 1),
                  index + 180,
                )
                .split("\n")[0]
                .trim(),
        score: (nameMatch ? 10 : 0) + (filename.includes("__tests__") ? 0 : 2),
      });
    }
    return {
      revision: s.graph.revision,
      results: results
        .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
        .slice(0, 40),
    };
  }
  async source(anchor: SourceAnchor) {
    const file = await this.store!.file(anchor.snapshotId, anchor.path);
    if (anchor.start > anchor.end || anchor.end > file.content.length)
      throw new Error("Source range is outside the recorded file");
    if (!file || file.hash !== anchor.hash)
      throw new Error("Source anchor does not match the recorded snapshot");
    return { content: file.content, path: anchor.path, anchor };
  }
  async compare(beforeRef: string, afterRef: string) {
    const s = this.require();
    const resolve = async (ref: string) =>
      ref === "WORKTREE"
        ? this.store!.capture(s.root, s.configPath)
        : this.store!.commit(s.root, ref, s.configPath);
    const [before, after] = await Promise.all([
      resolve(beforeRef),
      resolve(afterRef),
    ]);
    const a = await this.worker.analyze(s.root, before, s.workspaceId, 0),
      b = await this.worker.analyze(
        s.root,
        after,
        s.workspaceId,
        s.graph.revision,
      );
    const renames: Record<string, string> = {};
    if (before.head && after.head) {
      const output = await maybeGit(s.root, [
        "diff",
        "--name-status",
        "-z",
        "--find-renames",
        before.head,
        ...(afterRef === "WORKTREE" ? [] : [after.head]),
        "--",
      ]);
      const parts = output.split("\0");
      for (let i = 0; i < parts.length; i++)
        if (/^R\d+$/.test(parts[i])) {
          renames[parts[i + 1]] = parts[i + 2];
          i += 2;
        }
    }
    this.lastComparison = {
      ...compareGraphs(a, b, renames),
      files: compareSourceFiles(before, after),
    };
    return this.lastComparison;
  }
  publicState() {
    if (!this.state) return null;
    return {
      ...this.state,
      tasks: this.state.tasks.map(({ diff, ...task }) => ({
        ...task,
        hasChanges:
          task.hasChanges ??
          (!!diff &&
            (Object.keys(diff.nodes).length > 0 || !!diff.files?.length)),
      })),
    };
  }
  async taskDiff(id: string) {
    const task = this.require().tasks.find((task) => task.id === id);
    if (!task) throw new Error("Unknown task");
    if (task.diff) return task.diff;
    if (!task.hasChanges) throw new Error("This task did not change code");
    return JSON.parse(
      await fs.readFile(
        path.join(this.directory, "task-diffs", task.id + ".json"),
        "utf8",
      ),
    ) as ReturnType<typeof compareGraphs>;
  }
  async updatePatch(patch: ArchitecturePatch) {
    const s = this.require();
    if (patch.id === s.patch.id && patch.revision !== s.patch.revision + 1)
      throw new Error(
        "Proposal was changed in another view; reload before editing",
      );
    const errors = validatePatch(patch, s.graph);
    if (errors.length) throw new Error(errors.join("; "));
    s.patch = structuredClone(patch);
    await this.persist();
    this.emit("patch", null);
    return s.patch;
  }
  async setLayouts(layouts: Record<string, unknown>) {
    this.layouts = layouts;
    await this.persist();
  }
  getLayouts() {
    return this.layouts;
  }
  setApiKey(provider: string, key: string) {
    this.keyProvider = provider;
    this.apiKey = key;
  }
  async start(input: {
    mode: "ask" | "implement" | "auto";
    prompt: string;
    selectedIds: string[];
    sourceRange?: SourceAnchor;
    shellTrusted: boolean;
    sessionId?: string;
    provider?: string;
    model?: string;
    includeComparison?: boolean;
    comparisonTaskId?: string;
  }) {
    const s = this.require();
    if (this.switchingBranch)
      throw new Error("Wait for the branch switch to finish");
    if (this.active) throw new Error("Only one task can run at a time");
    if (!this.testAgent) {
      const model = await resolveAgentModel(
        await ModelRuntime.create(),
        s.root,
        input.provider,
        input.model,
      );
      input = { ...input, provider: model.provider, model: model.id };
      if (this.switchingBranch)
        throw new Error("Wait for the branch switch to finish");
      if (this.active) throw new Error("Only one task can run at a time");
    }
    if (s !== this.state)
      throw new Error(
        "The checkout changed while preparing this task. Retry on the current checkout",
      );
    if (
      input.sessionId &&
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.sessionId)
    )
      throw new Error("Invalid session ID");
    if (input.mode === "implement" && validatePatch(s.patch, s.graph).length)
      throw new Error(
        "The proposal contains stale or missing targets. Update it before implementation.",
      );
    // Reserve execution before the asynchronous baseline capture.
    const task: AgentTask = {
      schemaVersion: 1,
      id: randomUUID(),
      sessionId: input.sessionId ?? randomUUID(),
      mode: input.mode,
      provider: input.provider,
      model: input.model,
      prompt: input.prompt,
      status: "running",
      baselineId: "",
      patch: structuredClone(s.patch),
      startedAt: new Date().toISOString(),
      response: "",
      activities: [],
    };
    this.active = task;
    this.cancelled = false;
    this.shell = false;
    this.journal = [];
    try {
      const comparison = input.includeComparison
        ? input.comparisonTaskId
          ? await this.taskDiff(input.comparisonTaskId)
          : this.lastComparison
        : undefined;
      if (input.sourceRange) await this.source(input.sourceRange);
      const baseline = await this.store!.capture(s.root, s.configPath);
      task.baselineId = baseline.id;
      const baselineGraph = await this.worker.analyze(
        s.root,
        baseline,
        s.workspaceId,
        s.graph.revision,
      );
      this.activeBaseline = baselineGraph;
      s.tasks.push(task);
      if (!s.sessions.some((x) => x.id === task.sessionId))
        s.sessions.push({
          id: task.sessionId,
          title: input.prompt.slice(0, 60),
        });
      await this.persist();
      this.emit("task-start", task.id, task.id);
      this.execution = this.execute(
        task,
        baseline,
        baselineGraph,
        input,
        comparison,
      ).catch((error) =>
        this.emit("task-error", { message: String(error) }, task.id),
      );
      return task;
    } catch (error) {
      this.active = undefined;
      throw error;
    }
  }
  private async execute(
    task: AgentTask,
    baseline: SourceSnapshot,
    baselineGraph: CodeGraphSnapshot,
    input: {
      mode: "ask" | "implement" | "auto";
      prompt: string;
      selectedIds: string[];
      sourceRange?: SourceAnchor;
      shellTrusted: boolean;
      provider?: string;
      model?: string;
      includeComparison?: boolean;
      comparisonTaskId?: string;
    },
    comparison?: ReturnType<typeof compareGraphs>,
  ) {
    let outcome: AgentTask["status"] = "completed";
    try {
      const s = this.require();
      const context = contextFor(
        comparison?.graph ?? baselineGraph,
        input.selectedIds,
        input.sourceRange,
      );
      if (comparison)
        context.summary +=
          "\nComparison statuses: " +
          JSON.stringify(
            input.selectedIds.map((id) => ({
              id,
              change: comparison.nodes[id],
            })),
          );
      const snippetSources = input.selectedIds
        .map(
          (id) =>
            (baselineGraph.nodes[id] ?? comparison?.graph.nodes[id])
              ?.sources[0],
        )
        .filter(Boolean)
        .slice(0, 3);
      const snippets = (
        await Promise.all(
          snippetSources.map(async (anchor) => {
            const file = baseline.files[anchor.path];
            const content =
              file?.hash === anchor.hash
                ? file.content
                : (await this.source(anchor)).content;
            return (
              anchor.path +
              "\n" +
              content.slice(anchor.start, anchor.end).slice(0, 2000)
            );
          }),
        )
      ).join("\n");
      if (snippets) {
        const extended = context.summary + "\nSource excerpts:\n" + snippets;
        context.truncated ||= extended.length > 12000;
        context.summary = extended.slice(0, 12000);
      }
      if (input.sourceRange) {
        const source = await this.source(input.sourceRange);
        const excerpt = source.content
          .slice(input.sourceRange.start, input.sourceRange.end)
          .slice(0, 6000);
        context.summary = (
          context.summary +
          "\nSelected source:\n" +
          excerpt
        ).slice(0, 12000);
      }
      await this.adapter.run(
        {
          root: s.root,
          configPath: s.configPath,
          dataDir: this.directory,
          sessionId: task.sessionId,
          mode: input.mode,
          prompt: input.prompt,
          context,
          patch: task.patch,
          graph: baselineGraph,
          diff: comparison,
          shellTrusted: input.shellTrusted,
          provider: input.provider,
          model: input.model,
          apiKey: this.keyProvider === input.provider ? this.apiKey : undefined,
          testAgent: this.testAgent,
        },
        (event) => this.agentEvent(task, event),
      );
      outcome = this.cancelled ? "cancelled" : "completed";
    } catch (error) {
      outcome = this.cancelled ? "cancelled" : "failed";
      task.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.finalizing = true;
      const finalEpoch = ++this.analysisEpoch;
      try {
        const s = this.require();
        const result = await this.store!.capture(s.root, s.configPath);
        task.resultId = result.id;
        const graph = await this.worker.analyze(
          s.root,
          result,
          s.workspaceId,
          s.graph.revision + 1,
        );
        if (finalEpoch === this.analysisEpoch) {
          s.graph = graph;
          this.searchSnapshot = result;
          s.status = result.status;
        }
        const fileChanges = compareSourceFiles(baseline, result);
        if (fileChanges.length || baselineGraph.id !== graph.id) {
          task.diff = {
            ...compareGraphs(baselineGraph, graph),
            files: fileChanges,
          };
          task.hasChanges =
            fileChanges.length > 0 ||
            Object.keys(task.diff.nodes).length > 0 ||
            Object.keys(task.diff.edges).length > 0;
          if (task.patch.operations.length)
            task.reconciliation = reconcile(
              task.patch,
              baselineGraph,
              graph,
              task.diff,
            );
          if (task.hasChanges)
            await atomicJson(
              path.join(this.directory, "task-diffs", task.id + ".json"),
              task.diff,
            );
          else task.diff = undefined;
        }
        task.attribution = [
          ...new Set([
            ...Object.keys(baseline.files),
            ...Object.keys(result.files),
          ]),
        ]
          .filter((p) => baseline.files[p]?.hash !== result.files[p]?.hash)
          .map((p) => ({
            path: p,
            classification: this.journal.some(
              (e) => e.path === p && e.afterHash === result.files[p]?.hash,
            )
              ? "controlled"
              : this.shell
                ? "shell-associated"
                : "external-or-unattributed",
          }));
      } catch (error) {
        task.error =
          (task.error ? task.error + "; " : "") +
          "Final comparison failed: " +
          String(error);
        outcome = "failed";
      }
      task.status = outcome;
      task.endedAt = new Date().toISOString();
      this.active = undefined;
      this.finalizing = false;
      this.activeBaseline = undefined;
      await this.persist();
      this.emit("task-end", task.id, task.id);
      const next = this.queue.shift();
      this.require().queued = this.queue.map((q) => ({
        id: q.id,
        prompt: q.input.prompt,
        mode: q.input.mode,
      }));
      if (next)
        void this.start(next.input).catch((error) =>
          this.emit("queue-error", { message: String(error) }),
        );
    }
  }
  private agentEvent(task: AgentTask, e: AdapterEvent) {
    if (e.type === "text") task.response += String(e.delta ?? "");
    if (e.type === "message-end" && typeof e.text === "string")
      task.response = e.text;
    if (e.type === "tool-start")
      task.activities.push({
        id: String(e.id),
        name: String(e.name),
        status: "running",
        detail: JSON.stringify(e.args),
      });
    if (e.type === "tool-end") {
      const a = task.activities.find((x) => x.id === e.id);
      if (a) a.status = e.isError ? "failed" : "completed";
    }
    if (e.type === "mutation") {
      this.journal.push({
        path: String(e.path),
        beforeHash: e.beforeHash,
        afterHash: e.afterHash,
      });
      const record = { ...e, taskId: task.id, time: new Date().toISOString() };
      const journalPath = path.join(this.directory, "journal.jsonl");
      this.persistence = this.persistence.then(() =>
        fs.appendFile(journalPath, JSON.stringify(record) + "\n", {
          mode: 0o600,
        }),
      );
      // The workspace watcher batches agent writes with external writes.
    }
    if (e.type === "shell-start") this.shell = true;
    // Do not send source contents, credentials, or raw SDK state into event history.
    this.emit(
      "agent",
      {
        type: e.type,
        delta: e.delta,
        text: e.text,
        id: e.id,
        name: e.name,
        isError: e.isError,
        proposal: e.proposal,
        message: e.message,
      },
      task.id,
    );
  }
  async enqueue(input: Parameters<Workspace["start"]>[0]) {
    if (!this.active) return this.start(input);
    const id = randomUUID();
    this.queue.push({
      id,
      input: { ...input, sessionId: input.sessionId ?? this.active.sessionId },
    });
    this.require().queued = this.queue.map((q) => ({
      id: q.id,
      prompt: q.input.prompt,
      mode: q.input.mode,
    }));
    this.emit("queue", null);
    return { queued: true, id };
  }
  async cancel() {
    this.queue = [];
    if (this.state) this.state.queued = [];
    if (!this.active) return;
    this.cancelled = true;
    await this.adapter.cancel();
  }
  async review(taskId: string) {
    const s = this.require(),
      task = s.tasks.find((t) => t.id === taskId);
    if (!task || task.status === "running")
      throw new Error("Task is not ready for review");
    task.reviewed = true;
    const satisfied = new Set(
      task.reconciliation?.results
        .filter(
          (r) => r.status === "present" || r.status === "already-satisfied",
        )
        .map((r) => r.operationId),
    );
    s.patch = {
      ...s.patch,
      revision: s.patch.revision + 1,
      baseRevision: s.graph.revision,
      operations: s.patch.operations.filter(
        (op) =>
          !satisfied.has(op.id) ||
          JSON.stringify(task.patch.operations.find((f) => f.id === op.id)) !==
            JSON.stringify(op),
      ),
    };
    if (
      !s.patch.operations.length &&
      s.patch.instructions === task.patch.instructions
    )
      s.patch.instructions = "";
    await this.persist();
    this.emit("review", task.id);
  }
  private async persist() {
    const s = this.state;
    if (!s) return;
    const { graph: _graph, ...persistent } = this.publicState()!;
    const data = structuredClone({ ...persistent, layouts: this.layouts });
    const filename = path.join(this.directory, "workspace.json");
    this.persistence = this.persistence.then(() => atomicJson(filename, data));
    await this.persistence;
  }
  async close() {
    if (this.timer) clearTimeout(this.timer);
    await this.cancel();
    await this.execution;
    await this.watcher?.close();
    await this.dependencyWatcher?.close();
    await this.refreshQueue;
    await this.worker.close();
    await this.persistence;
  }
}
