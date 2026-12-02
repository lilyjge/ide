import { componentDescriptions } from "./descriptions";
import {
  useEffect,
  useMemo,
  useState,
  useCallback,
  useRef,
  lazy,
  Suspense,
} from "react";
import {
  ancestors,
  children,
  projectGraph,
  type WorkspaceState,
  type GraphDiff,
  type EdgeKind,
  type FileChange,
  type WorkspaceEvent,
} from "@arch/core";
import { api, setToken } from "./api";
import {
  createWorkspaceLink,
  readWorkspaceLink,
  linkedSelection,
  type WorkspaceLink,
} from "./workspace-link";
import { useWorkspace } from "./store";
import { Canvas } from "./Canvas";
const SourceViewer = lazy(() => import("./SourceViewer"));
const edgeOptions: EdgeKind[] = [
  "calls",
  "imports",
  "extends",
  "implements",
  "references",
];
export function App() {
  const view = useWorkspace(),
    {
      workspace,
      selected,
      focus,
      expanded,
      mode,
      diff,
      panel,
      sourceOpen,
      set,
    } = view;
  const [tokenReady, setTokenReady] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [openDialog, setOpenDialog] = useState(false),
    [root, setRoot] = useState(""),
    [projectChoice, setProjectChoice] = useState<{
      root: string;
      configs: string[];
      inferred?: boolean;
    } | null>(null),
    [prompt, setPrompt] = useState(""),
    [trust, setTrust] = useState(false),
    [beforeRef, setBeforeRef] = useState("HEAD"),
    [afterRef, setAfterRef] = useState("WORKTREE"),
    [compareDialog, setCompareDialog] = useState(false),
    [models, setModels] = useState<
      { provider: string; id: string; name: string }[]
    >([]),
    [model, setModel] = useState(""),
    [defaultModel, setDefaultModel] = useState(""),
    [session, setSession] = useState(""),
    [settings, setSettings] = useState(false),
    [provider, setProvider] = useState("anthropic"),
    [key, setKey] = useState(""),
    [testAgent, setTestAgent] = useState(false),
    [stream, setStream] = useState("");
  const [linkLoading, setLinkLoading] = useState("");
  const [linkCopied, setLinkCopied] = useState(false);
  const [shareLink, setShareLink] = useState<string>();
  const pendingLink = useRef<WorkspaceLink | undefined>(undefined);
  const pendingLinkedFile = useRef<FileChange | undefined>(undefined);
  const [attachmentDialog, setAttachmentDialog] = useState(false);
  const [attachmentQuery, setAttachmentQuery] = useState("");
  const [searchResults, setSearchResults] = useState<
    { id: string; name: string; path: string; excerpt: string }[]
  >([]);
  useEffect(() => {
    if (!workspace || view.search.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void api<{ results: typeof searchResults }>(
        "search?q=" + encodeURIComponent(view.search),
      )
        .then((r) => {
          if (!cancelled) setSearchResults(r.results);
        })
        .catch(() => {});
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [view.search, workspace?.graph.revision]);
  const [reviewTaskId, setReviewTaskId] = useState<string | undefined>();
  const [selectedFile, setSelectedFile] = useState<FileChange | undefined>();
  useEffect(() => setSelectedFile(undefined), [selected.join("|"), mode]);
  useEffect(() => {
    if (pendingLinkedFile.current) {
      setSelectedFile(pendingLinkedFile.current);
      pendingLinkedFile.current = undefined;
    }
  }, [workspace?.workspaceId, selected.join("|"), mode, diff]);
  const navigationWorkspace = useRef("");
  useEffect(() => {
    if (!workspace) return;
    const id = workspace.workspaceId;
    if (navigationWorkspace.current !== id) {
      navigationWorkspace.current = id;
      try {
        const saved = JSON.parse(
          localStorage.getItem("stratum.navigation." + id) ?? "null",
        );
        if (saved)
          set({
            focus: workspace.graph.nodes[saved.focus]
              ? saved.focus
              : projectFocus(workspace),
            expanded: saved.expanded.filter(
              (id: string) => workspace.graph.nodes[id],
            ),
            attachedIds: (saved.attachedIds ?? []).filter(
              (id: string) =>
                workspace.graph.nodes[id] || workspace.graph.edges[id],
            ),
            selected: saved.selected.filter(
              (id: string) =>
                workspace.graph.nodes[id] || workspace.graph.edges[id],
            ),
          });
      } catch {}
      return;
    }
    try {
      localStorage.setItem(
        "stratum.navigation." + id,
        JSON.stringify({
          focus,
          expanded,
          selected,
          attachedIds: view.attachedIds,
        }),
      );
    } catch {}
  }, [workspace?.workspaceId, focus, expanded, selected, view.attachedIds]);
  const reload = useCallback(async () => {
    const r = await api<{ state: WorkspaceState | null }>("state");
    const current = useWorkspace.getState();
    const old = current.workspace?.graph;
    if (
      r.state &&
      current.focus &&
      !r.state.graph.nodes[current.focus] &&
      current.mode !== "diff"
    ) {
      const parent = old
        ? ancestors(old, current.focus).find((id) => r.state!.graph.nodes[id])
        : undefined;
      set({ workspace: r.state, focus: parent });
    } else set({ workspace: r.state });
  }, [set]);
  const safely = async <T,>(fn: () => Promise<T>) => {
    setError("");
    setBusy(true);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    let disposed = false;
    void api<{ token: string; testAgent: boolean }>("bootstrap")
      .then(async (b) => {
        if (disposed) return;
        setToken(b.token);
        setTestAgent(b.testAgent);
        try {
          const link = readWorkspaceLink(window.location.href);
          if (link) {
            pendingLink.current = link;
            await open(link.repo, link.project, link.inferred);
          } else await reload();
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
        if (disposed) return;
        setTokenReady(true);
        void api<{
          models: typeof models;
          configured?: { provider: string; id: string };
        }>("models")
          .then((r) => {
            setModels(r.models);
            setDefaultModel(
              r.configured
                ? r.configured.provider + " / " + r.configured.id
                : "Choose a model",
            );
          })
          .catch(() => {});
      })
      .catch((e) => {
        if (!disposed) setError(e.message);
      });
    return () => {
      disposed = true;
    };
  }, []);
  useEffect(() => {
    if (!tokenReady) return;
    const events = new EventSource("/api/events");
    events.onopen = () => {
      if (useWorkspace.getState().workspace)
        void api("refresh", {}).catch((e) => setError(e.message));
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    events.onmessage = (e) => {
      const event = JSON.parse(e.data) as WorkspaceEvent;
      if (
        event.type === "queue-error" ||
        event.type === "task-error" ||
        event.type === "analysis-error"
      )
        setError((event.data as { message: string }).message);
      if (event.type === "agent") {
        const data = event.data as {
          type: string;
          delta?: string;
          text?: string;
          message?: string;
          proposal?: string;
          id?: string;
          name?: string;
          isError?: boolean;
        };
        if (data.type === "text") setStream((s) => s + data.delta);
        if (data.type === "message-end" && data.text !== undefined)
          setStream(data.text);
        if (data.type === "tool-start" || data.type === "tool-end") {
          const current = useWorkspace.getState().workspace;
          if (current)
            set({
              workspace: {
                ...current,
                tasks: current.tasks.map((t) =>
                  t.id !== event.taskId
                    ? t
                    : {
                        ...t,
                        activities:
                          data.type === "tool-start"
                            ? [
                                ...t.activities.filter((a) => a.id !== data.id),
                                {
                                  id: data.id!,
                                  name: data.name!,
                                  status: "running",
                                },
                              ]
                            : t.activities.map((a) =>
                                a.id === data.id
                                  ? {
                                      ...a,
                                      status: data.isError
                                        ? "failed"
                                        : "completed",
                                    }
                                  : a,
                              ),
                      },
                ),
              },
            });
        }
        if (data.type === "proposal-suggestion")
          setError("Pi suggested architecture changes: " + data.proposal);
      }
      if (event.type === "task-start") setStream("");
      if (
        [
          "reload",
          "workspace",
          "graph",
          "task-start",
          "task-end",
          "patch",
          "review",
          "analysis-error",
          "queue",
          "queue-error",
        ].includes(event.type)
      ) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(
          () => void reload().catch((e) => setError(e.message)),
          80,
        );
      }
    };
    return () => {
      events.close();
      if (timer) clearTimeout(timer);
    };
  }, [tokenReady, reload]);
  const graph = mode === "diff" && diff ? diff.graph : workspace?.graph,
    node = graph?.nodes[selected[0]],
    relationship = graph?.edges[selected[0]],
    task = workspace?.tasks.at(-1),
    running = workspace?.tasks.find((t) => t.status === "running");
  const descriptions = useMemo(
    () => componentDescriptions(Object.values(graph?.nodes ?? {})),
    [graph],
  );
  const open = async (path: string, configPath?: string, inferred = false) =>
    safely(async () => {
      if (pendingLink.current) setLinkLoading("Opening linked repository…");
      try {
        const r = await api<{
          state?: WorkspaceState;
          needsProject?: boolean;
          needsInferred?: boolean;
          root: string;
          configs: string[];
        }>("open", { path, configPath, inferred });
        if (r.state) {
          const link = pendingLink.current;
          pendingLink.current = undefined;
          if (link) navigationWorkspace.current = r.state.workspaceId;
          set({
            workspace: r.state,
            focus: projectFocus(r.state),
            expanded: [],
            selected: [],
            attachedIds: [],
            attachedRange: undefined,
            sourceRange: undefined,
            sourceOpen: false,
            diff: undefined,
            comparisonRefs: undefined,
            mode: "actual",
          });
          setReviewTaskId(undefined);
          setOpenDialog(false);
          setProjectChoice(null);
          if (link) {
            let comparison: GraphDiff | undefined;
            if (link.before && link.after) {
              setLinkLoading("Comparing linked Git states…");
              setBeforeRef(link.before);
              setAfterRef(link.after);
              comparison = await api<GraphDiff>("compare", {
                before: link.before,
                after: link.after,
              });
            } else if (link.task) {
              setLinkLoading("Loading linked task review…");
              comparison = await api<GraphDiff>(
                `tasks/${encodeURIComponent(link.task)}/diff`,
              );
              setReviewTaskId(link.task);
            }
            set({
              diff: comparison,
              mode: comparison ? "diff" : "actual",
              comparisonRefs:
                link.before && link.after
                  ? { before: link.before, after: link.after }
                  : undefined,
            });
            const target = linkedSelection(
              link,
              comparison?.graph ?? r.state.graph,
              comparison,
            );
            pendingLinkedFile.current = target?.fileChange;
            set({
              diff: comparison,
              mode: comparison ? "diff" : "actual",
              selected: target?.node ? [target.node.id] : [],
              focus: target?.node?.parentId ?? projectFocus(r.state),
              sourceOpen: !!target,
              ...(target ? { rightOpen: false } : {}),
            });
          }
        } else {
          setProjectChoice({
            root: r.root,
            configs: r.configs,
            inferred: r.needsInferred,
          });
          setOpenDialog(true);
        }
      } catch (error) {
        pendingLink.current = undefined;
        throw error;
      } finally {
        setLinkLoading("");
      }
    });
  const copyViewLink = async () => {
    if (!workspace) return;
    const currentNode = graph?.nodes[selected[0]];
    const file = selectedFile?.path ?? currentNode?.sources[0]?.path;
    const url = createWorkspaceLink(window.location.href, {
      repo: workspace.root,
      project: workspace.configPath,
      inferred: !workspace.configPath,
      ...(mode === "diff" && diff
        ? reviewTaskId
          ? { task: reviewTaskId }
          : (view.comparisonRefs ?? {})
        : {}),
      file,
      symbol:
        currentNode && currentNode.kind !== "file"
          ? currentNode.key
          : undefined,
    });
    window.history.replaceState(null, "", url);
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
    } catch {
      setShareLink(url);
    }
  };
  const start = async () =>
    safely(async () => {
      const [p, m] = model.split("::");
      if (!running) setStream("");
      await api(running ? "followups" : "tasks", {
        includeComparison: mode === "diff",
        comparisonTaskId:
          mode === "diff"
            ? (reviewTaskId ??
              workspace?.tasks.find(
                (t) =>
                  t.diff?.before.sourceSnapshotId ===
                    diff?.before.sourceSnapshotId &&
                  t.diff?.after.sourceSnapshotId ===
                    diff?.after.sourceSnapshotId,
              )?.id)
            : undefined,
        mode: "auto",
        prompt: prompt || "Implement the proposed architectural changes.",
        selectedIds: view.attachedIds,
        sourceRange: view.attachedRange,
        shellTrusted: trust,
        sessionId: session || undefined,
        provider: p || undefined,
        model: m || undefined,
      });
      setPrompt("");
      setTrust(false);
      await reload();
      set({ panel: "agent" });
    });
  const compare = async () =>
    safely(async () => {
      const result = await api<GraphDiff>("compare", {
        before: beforeRef,
        after: afterRef,
      });
      setReviewTaskId(undefined);
      set({
        diff: result,
        mode: "diff",
        comparisonRefs: { before: beforeRef, after: afterRef },
      });
      setCompareDialog(false);
    });
  const inspectEdge = (id: string) => {
    if (!graph) return;
    const projection = projectGraph(graph, {
      focus,
      expanded,
      kinds: view.kinds,
      search: view.search,
    });
    const edge = projection.edges.find((e) => e.id === id);
    if (edge) set({ selected: edge.members, panel: "inspect" });
  };
  const breadcrumbs = graph
    ? [
        graph.rootId,
        ...(focus
          ? [...ancestors(graph, focus)]
              .reverse()
              .filter((id) => id !== graph.rootId)
              .concat(focus)
          : []),
      ]
    : [];
  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Stratum home">
          <span className="brand-mark">▱</span>stratum
          <span className="beta">LOCAL</span>
        </a>
        <div className="top-divider" />
        <button
          className="repository-button"
          onClick={() => setOpenDialog(true)}
        >
          {workspace ? (
            <>
              <span className="folder-icon">▤</span>
              {workspace.root.split("/").at(-1)}
              <span className="muted">⌄</span>
            </>
          ) : (
            <>
              Open repository <span className="muted">⌘ O</span>
            </>
          )}
        </button>
        {workspace && (
          <>
            <span className="branch">
              ⑂ {workspace.branch || "No Git branch"}
            </span>
            <span
              className={`status-dot ${workspace.graph.completeness === "complete" ? "green" : "amber"}`}
            />
            <span className="top-status">
              {workspace.graph.completeness === "complete"
                ? "In sync"
                : workspace.graph.completeness + " analysis"}
            </span>
          </>
        )}
        <div className="spacer" />
        {testAgent && <span className="test-badge">TEST AGENT</span>}
        <button
          className="icon-button"
          onClick={() => setSettings(true)}
          title="Provider settings"
        >
          ⚙
        </button>
        <span className="avatar">L</span>
      </header>
      {linkLoading && (
        <div className="link-loading" role="status">
          {linkLoading}
        </div>
      )}
      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button onClick={() => setError("")}>Dismiss ×</button>
        </div>
      )}
      {!workspace ? (
        <main className="welcome">
          <div className="welcome-copy">
            <span className="eyebrow">
              A DIFFERENT PERSPECTIVE ON YOUR CODE
            </span>
            <h1>
              See the system.
              <br />
              <em>Shape what’s next.</em>
            </h1>
            <p>
              Ask Pi a question or describe a change. Follow the answer into
              your code, with a connected map alongside the conversation.
            </p>
            <div className="welcome-actions">
              <button
                className="primary"
                aria-label="Open a repository"
                onClick={() => setOpenDialog(true)}
              >
                Open a repository <span>↗</span>
              </button>
              <button
                disabled={busy || !tokenReady}
                onClick={() =>
                  void safely(async () => {
                    const r = await api<{ state: WorkspaceState }>("demo", {});
                    set({ workspace: r.state });
                  })
                }
              >
                Explore the sample →
              </button>
            </div>
            <div className="welcome-foot">
              <span className="status-dot green" />
              Local files · Ordinary TypeScript · Your Git repository
            </div>
          </div>
          <div className="preview-diagram">
            <div className="diagram-label">A VIEW OF THE WHOLE</div>
            <div className="preview-node p-api">
              <span>▦ API LAYER</span>
              <strong>Search endpoint</strong>
              <small>request → response</small>
            </div>
            <div className="preview-line l1" />
            <div className="preview-node p-service">
              <span>◇ SERVICE</span>
              <strong>RetrievalService</strong>
              <small>retrieve(query: string)</small>
            </div>
            <div className="preview-line l2" />
            <div className="preview-node p-repo">
              <span>▤ REPOSITORY</span>
              <strong>QueryRepository</strong>
              <small>record · recent</small>
            </div>
            <div className="preview-node p-cache">
              <span>⌘ LINKED SOURCE</span>
              <strong>retrieval-service.ts</strong>
              <small>Follow answers into your code</small>
            </div>
            <div className="diagram-caption">
              Code-derived structure. Human-directed change.
            </div>
          </div>
        </main>
      ) : (
        <>
          <div className="workspace-nav">
            <div className="breadcrumbs">
              {breadcrumbs.map((id, i) => (
                <span key={id}>
                  {i > 0 && <span className="crumb-separator">/</span>}
                  <button
                    onClick={() =>
                      set({
                        focus: id === graph!.rootId ? undefined : id,
                        search: "",
                      })
                    }
                  >
                    {i === 0 ? "◈ " : ""}
                    {graph!.nodes[id]?.name}
                  </button>
                </span>
              ))}
            </div>
            <div className="mode-switch">
              {(["actual", "diff"] as const).map((m) => (
                <button
                  key={m}
                  className={mode === m ? "active" : ""}
                  onClick={() =>
                    m === "diff" && !diff
                      ? setCompareDialog(true)
                      : set({ mode: m })
                  }
                >
                  {m === "actual" ? "Code map" : "Review changes"}
                </button>
              ))}
            </div>
            <label className="project-selector">
              Project{" "}
              <select
                aria-label="TypeScript project"
                disabled={busy || !!running}
                value={workspace.configPath ?? ""}
                onChange={(event) =>
                  void open(workspace.root, event.target.value)
                }
              >
                {!workspace.configPath && (
                  <option value="">Inferred project</option>
                )}
                {workspace.configs.map((config) => (
                  <option key={config} value={config}>
                    {config.replace(/\/tsconfig\.json$/, "")}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="small-button"
              disabled={
                busy ||
                (mode === "diff" && !reviewTaskId && !view.comparisonRefs)
              }
              onClick={() => void copyViewLink()}
              onBlur={() => setLinkCopied(false)}
            >
              {linkCopied ? "Link copied" : "Copy link"}
            </button>
            <button
              className="small-button"
              onClick={() => set({ panel: "agent" })}
            >
              Pi chat
            </button>
            <button
              className="small-button"
              onClick={() => void safely(() => api("refresh", {}))}
            >
              ↻ Refresh
            </button>
          </div>
          <div className="workspace-body">
            <aside className="left-sidebar">
              <div className="sidebar-heading">
                FILES & SYMBOLS <span>⌕</span>
              </div>
              <p className="sidebar-explanation">
                Folders, files, and declarations from the selected TypeScript
                project. Click to inspect; use ＋ on a component to add it to
                chat. Double-click to look inside. Switch projects above to see
                other apps and packages.
              </p>
              <div className="search-field">
                <span>⌕</span>
                <input
                  aria-label="Search components"
                  placeholder="Search names, paths or code…"
                  value={view.search}
                  onChange={(e) => set({ search: e.target.value })}
                />
              </div>
              {view.search.length >= 2 && (
                <div className="code-search-results">
                  <div className="sidebar-section-label">
                    SOURCE MATCHES · {searchResults.length}
                  </div>
                  {searchResults.map((result) => (
                    <button
                      key={result.path}
                      disabled={!result.id}
                      onClick={() => {
                        const target = graph!.nodes[result.id];
                        set({
                          selected: [result.id],
                          focus: target?.parentId,
                          expanded: [],
                          search: "",
                          panel: "inspect",
                          sourceOpen: true,
                        });
                      }}
                    >
                      <strong>{result.name}</strong>
                      <small>{result.path}</small>
                      <span>{result.excerpt}</span>
                    </button>
                  ))}
                  {!searchResults.length && (
                    <p className="muted">
                      No source matches. You can also ask Pi to trace a feature.
                    </p>
                  )}
                </div>
              )}
              <div className="sidebar-section-label">
                {mode === "diff" ? "CHANGED COMPONENTS" : "IN THIS FOLDER"}
              </div>
              <div className="component-list">
                {(mode === "diff" && diff
                  ? Object.keys(diff.nodes)
                      .map((id) => graph!.nodes[id])
                      .filter(Boolean)
                  : view.search
                    ? Object.values(graph!.nodes)
                        .filter((n) =>
                          n.name
                            .toLowerCase()
                            .includes(view.search.toLowerCase()),
                        )
                        .slice(0, 40)
                    : children(graph!, focus ?? graph!.rootId)
                ).map((n) => (
                  <button
                    key={n.id}
                    className={`tree-item ${selected.includes(n.id) ? "selected" : ""}`}
                    onClick={(event) =>
                      set({
                        selected:
                          event.metaKey || event.shiftKey
                            ? selected.includes(n.id)
                              ? selected.filter((id) => id !== n.id)
                              : [...selected, n.id]
                            : [n.id],
                      })
                    }
                    onDoubleClick={() => set({ focus: n.id })}
                  >
                    <span className={"tree-symbol " + n.kind}>
                      {n.kind === "module"
                        ? "▦"
                        : n.kind === "file"
                          ? "⌘"
                          : "◇"}
                    </span>
                    <span>
                      {n.name}
                      <small className="tree-kind">
                        {n.kind === "module" ? "folder" : n.kind}
                      </small>
                    </span>
                    {mode === "diff" && (
                      <span
                        className={"change-dot " + diff?.nodes[n.id]?.kind}
                      />
                    )}
                  </button>
                ))}
              </div>
              {mode === "diff" && diff?.files && (
                <>
                  <div className="sidebar-section-label">CHANGED FILES</div>
                  <div className="changed-file-list">
                    {diff.files.map((f) => (
                      <button
                        key={f.path}
                        onClick={() => {
                          setSelectedFile(f);
                          set({ sourceOpen: true });
                        }}
                        title={f.path}
                      >
                        <span className={"change-dot " + f.kind} />
                        {f.path}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="sidebar-section-label">RELATIONSHIPS</div>
              <div className="relationship-filters">
                <label>
                  <input
                    type="checkbox"
                    checked={view.showDependencies}
                    onChange={(e) =>
                      set({ showDependencies: e.target.checked })
                    }
                  />
                  Show surrounding dependencies
                </label>
                {edgeOptions.map((kind) => (
                  <label key={kind}>
                    <input
                      type="checkbox"
                      checked={view.kinds.includes(kind)}
                      onChange={(e) =>
                        set({
                          kinds: e.target.checked
                            ? [...view.kinds, kind]
                            : view.kinds.filter((k) => k !== kind),
                        })
                      }
                    />
                    <i
                      style={{
                        background:
                          kind === "calls"
                            ? "#81b8a1"
                            : kind === "imports"
                              ? "#647b86"
                              : "#c6a36e",
                      }}
                    />
                    {kind}
                  </label>
                ))}
              </div>
              <div className="spacer" />
              <div className="sidebar-footer">
                <span className="status-dot green" />
                Source is the source of truth
                <small>
                  {Object.keys(workspace.graph.nodes).length} entities ·
                  revision {workspace.graph.revision}
                </small>
              </div>
            </aside>
            <main className="main-workspace">
              <Canvas onAddEdge={() => {}} onInspectEdge={inspectEdge} />
              <div className="canvas-bottom-bar">
                <span>
                  Drag to pan · Scroll to pan · Ctrl/⌘ + scroll to zoom ·
                  Shift-click for multiple selection · Hover a connection for
                  its label
                </span>
              </div>
              {mode === "diff" && diff && (
                <section className="diff-summary">
                  <span>
                    <b>
                      {
                        Object.values(diff.nodes).filter(
                          (c) => c.kind === "added",
                        ).length
                      }
                    </b>{" "}
                    added
                  </span>
                  <span>
                    <b>
                      {
                        Object.values(diff.nodes).filter(
                          (c) => c.kind === "modified",
                        ).length
                      }
                    </b>{" "}
                    modified
                  </span>
                  <span>
                    <b>
                      {
                        Object.values(diff.nodes).filter(
                          (c) => c.kind === "removed",
                        ).length
                      }
                    </b>{" "}
                    removed
                  </span>
                  <span>
                    {Object.keys(diff.edges).length} relationship changes
                  </span>
                  {diff.warnings.map((w) => (
                    <p key={w}>{w}</p>
                  ))}
                </section>
              )}
              {sourceOpen && (node?.sources.length || selectedFile) ? (
                <section className="source-panel">
                  <div className="source-header">
                    <span>
                      ⌘ {selectedFile?.path ?? node?.sources[0]?.path}
                    </span>
                    <span className="read-only">READ ONLY</span>
                    <div className="spacer" />
                    <button
                      onClick={() =>
                        set({
                          attachedRange: view.sourceRange ?? node?.sources[0],
                          attachedIds: node
                            ? [...new Set([...view.attachedIds, node.id])]
                            : view.attachedIds,
                          panel: "agent",
                        })
                      }
                    >
                      Attach selected code to chat
                    </button>
                    <button onClick={() => set({ sourceOpen: false })}>
                      ×
                    </button>
                  </div>
                  <Suspense
                    fallback={
                      <div className="loading">Loading source viewer…</div>
                    }
                  >
                    <SourceViewer
                      key={selectedFile?.path ?? node?.id}
                      node={node}
                      fileChange={selectedFile}
                      sourceAnchor={
                        view.sourceRange?.path === node?.sources[0]?.path &&
                        view.sourceRange?.hash === node?.sources[0]?.hash
                          ? view.sourceRange
                          : undefined
                      }
                      diff={mode === "diff" ? diff : undefined}
                    />
                  </Suspense>
                </section>
              ) : null}
            </main>
            <aside
              className={"right-sidebar" + (view.rightOpen ? "" : " is-hidden")}
            >
              <div className="panel-tabs">
                <button
                  className="close-side-panel"
                  aria-label="Hide side panel"
                  onClick={() => set({ rightOpen: false })}
                >
                  ×
                </button>
                <button
                  className={panel === "inspect" ? "active" : ""}
                  onClick={() => set({ panel: "inspect" })}
                >
                  Code details
                </button>
                <button
                  className={panel === "agent" ? "active" : ""}
                  onClick={() => set({ panel: "agent" })}
                >
                  Pi {running && <span className="pulse" />}
                </button>
              </div>
              {panel === "inspect" ? (
                <div className="inspector">
                  {node ? (
                    <>
                      <div className="inspector-kind">
                        {node.kind.toUpperCase()}{" "}
                        <span className="evidence-badge">CODE-DERIVED</span>
                      </div>
                      <h2>{node.name}</h2>
                      {descriptions.get(node.id) && (
                        <p className="code-documentation">
                          {descriptions.get(node.id)}
                        </p>
                      )}
                      {node.sources[0] && (
                        <button
                          className="source-link"
                          onClick={() => set({ sourceOpen: true })}
                        >
                          ⌘ {node.sources[0].path} ↗
                        </button>
                      )}
                      {node.signature && (
                        <pre className="signature">{node.signature}</pre>
                      )}
                      <div className="inspector-actions">
                        <button
                          onClick={() => {
                            set({
                              attachedIds: [
                                ...new Set([...view.attachedIds, ...selected]),
                              ],
                              panel: "agent",
                            });
                          }}
                        >
                          Attach to Pi chat ↗
                        </button>
                      </div>
                      <div className="detail-divider" />
                      <div className="section-title">STRUCTURE</div>
                      <dl>
                        <dt>Parent</dt>
                        <dd>
                          <button
                            onClick={() =>
                              node.parentId &&
                              set({ selected: [node.parentId] })
                            }
                          >
                            {graph?.nodes[node.parentId ?? ""]?.name ?? "—"}
                          </button>
                        </dd>
                        <dt>Children</dt>
                        <dd>{children(graph!, node.id).length}</dd>
                        <dt>Exports</dt>
                        <dd>{node.exports.join(", ") || "—"}</dd>
                      </dl>
                      {children(graph!, node.id)
                        .slice(0, 20)
                        .map((n) => (
                          <button
                            className="related-item"
                            key={n.id}
                            onClick={() =>
                              set({
                                selected: [n.id],
                                expanded: [...new Set([...expanded, node.id])],
                                sourceOpen:
                                  n.kind === "method" || n.kind === "function",
                              })
                            }
                          >
                            <span>
                              {n.kind === "method" || n.kind === "function"
                                ? "ƒ"
                                : "◇"}
                            </span>
                            {n.name}
                            <span>↗</span>
                          </button>
                        ))}
                      <div className="section-title">RELATIONSHIPS</div>
                      {Object.values(graph!.edges)
                        .filter(
                          (e) =>
                            e.kind !== "contains" &&
                            (e.from === node.id || e.to === node.id),
                        )
                        .slice(0, 30)
                        .map((e) => (
                          <button
                            className="related-item"
                            key={e.id}
                            onClick={() => set({ selected: [e.id] })}
                          >
                            <span>{e.from === node.id ? "↗" : "↙"}</span>
                            <span>
                              {e.kind}
                              <small>
                                {graph!.nodes[
                                  e.from === node.id ? (e.to ?? "") : e.from
                                ]?.name ??
                                  e.expression ??
                                  "Unresolved target"}
                              </small>
                            </span>
                            <span
                              className={
                                e.resolution === "resolved"
                                  ? "resolved"
                                  : "uncertain"
                              }
                            >
                              {e.resolution === "resolved" ? "✓" : "?"}
                            </span>
                          </button>
                        ))}
                      {mode === "diff" && diff?.nodes[node.id] && (
                        <div className="change-reasons">
                          {diff.nodes[node.id].kind}:{" "}
                          {diff.nodes[node.id].reasons.join(", ")}
                        </div>
                      )}
                    </>
                  ) : relationship ? (
                    <>
                      <div className="inspector-kind">
                        RELATIONSHIP{" "}
                        <span className="evidence-badge">
                          {relationship.resolution.toUpperCase()}
                        </span>
                      </div>
                      <h2>{relationship.kind}</h2>
                      <p>
                        {graph!.nodes[relationship.from]?.name} →{" "}
                        {graph!.nodes[relationship.to ?? ""]?.name ??
                          relationship.expression}
                      </p>
                      <p className="muted">
                        {selected.length > 1
                          ? `${selected.length} concrete relationships selected from an aggregate.`
                          : ""}
                        {relationship.reason}
                      </p>
                      {relationship.sources.map((a, i) => (
                        <button
                          key={i}
                          className="source-link"
                          onClick={() =>
                            set({
                              selected: [relationship.from],
                              sourceOpen: true,
                              sourceRange: a,
                            })
                          }
                        >
                          {a.path}
                        </button>
                      ))}
                      <button
                        onClick={() =>
                          set({
                            attachedIds: [
                              ...new Set([...view.attachedIds, ...selected]),
                            ],
                            panel: "agent",
                          })
                        }
                      >
                        Attach relationship to Pi chat
                      </button>
                    </>
                  ) : (
                    <div className="empty-inspector">
                      <span>◇</span>
                      <h3>Start with a question or a component</h3>
                      <p>
                        Click a component on the map to read its code and see
                        its dependencies. Or ask Pi about any feature in the
                        project.
                      </p>
                      <button
                        className="primary"
                        onClick={() => {
                          set({ panel: "agent" });
                        }}
                      >
                        Ask about this codebase →
                      </button>
                      <small>
                        Every implemented relationship comes from source
                        analysis.
                      </small>
                    </div>
                  )}
                  {workspace.graph.diagnostics.length > 0 && (
                    <details className="diagnostics">
                      <summary>
                        {workspace.graph.diagnostics.length} analysis
                        diagnostics
                      </summary>
                      {workspace.graph.diagnostics.slice(0, 30).map((d, i) => (
                        <p key={i}>
                          {d.path && (
                            <b>
                              {d.path}
                              <br />
                            </b>
                          )}
                          {d.message}
                        </p>
                      ))}
                    </details>
                  )}
                </div>
              ) : (
                <div className="agent-panel">
                  <div className="conversation">
                    {!workspace.tasks.length && (
                      <button
                        className="question-starter"
                        onClick={() => {
                          setPrompt(
                            "Give me a brief tour of this project. Identify its main entry points and how requests flow through it. Read the source and cite file paths.",
                          );
                        }}
                      >
                        Give me a tour of this project ↗
                      </button>
                    )}
                    <select
                      aria-label="Agent session"
                      value={session}
                      onChange={(e) => setSession(e.target.value)}
                    >
                      <option value="">New conversation</option>
                      {workspace.sessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title}
                        </option>
                      ))}
                    </select>
                    {workspace.tasks
                      .filter((t) => !session || t.sessionId === session)
                      .map((t) => (
                        <article key={t.id} className="conversation-turn">
                          <div className="human-message">
                            {t.prompt}
                            <small>
                              {t.mode === "ask" ? "Question" : "Pi task"} ·{" "}
                              {t.status}
                              {t.provider && ` · ${t.provider} / ${t.model}`}
                            </small>
                          </div>
                          <div className="agent-message">
                            {renderAnswer(
                              t.status === "running"
                                ? stream || "Thinking…"
                                : t.response || t.error || "No response.",
                              workspace.graph,
                              (id) => {
                                const target = workspace.graph.nodes[id];
                                set({
                                  selected: [id],
                                  focus: target.parentId,
                                  expanded: [],
                                  search: "",
                                  sourceOpen: true,
                                });
                              },
                            )}
                          </div>
                          {t.activities.map((a) => (
                            <div className="tool-activity" key={a.id}>
                              <span>
                                {a.status === "completed"
                                  ? "✓"
                                  : a.status === "failed"
                                    ? "!"
                                    : "◌"}
                              </span>
                              {a.name}
                            </div>
                          ))}
                          {t.error && <p className="task-error">{t.error}</p>}
                          {(t.hasChanges || t.diff) && t.mode !== "ask" && (
                            <button
                              className="review-button"
                              onClick={() =>
                                void safely(async () => {
                                  const comparison =
                                    t.diff ??
                                    (await api<GraphDiff>(
                                      `tasks/${t.id}/diff`,
                                    ));
                                  setReviewTaskId(t.id);
                                  set({
                                    diff: comparison,
                                    mode: "diff",
                                    comparisonRefs: undefined,
                                  });
                                })
                              }
                            >
                              Review task changes ↗
                            </button>
                          )}
                          {t.reconciliation &&
                            t.mode !== "ask" &&
                            t.patch.operations.length > 0 && (
                              <div className="reconciliation">
                                {t.reconciliation.results.map((r) => (
                                  <div key={r.operationId}>
                                    <span
                                      className={
                                        r.status === "present" ||
                                        r.status === "already-satisfied"
                                          ? "resolved"
                                          : "uncertain"
                                      }
                                    >
                                      {r.status === "present" ? "✓" : "◌"}
                                    </span>
                                    <span>
                                      {r.status}
                                      <small>{r.message}</small>
                                    </span>
                                  </div>
                                ))}
                                <small>
                                  Structural checks do not verify functional
                                  correctness.
                                </small>
                                {t.attribution?.some(
                                  (a) => a.classification !== "controlled",
                                ) && (
                                  <p>
                                    Some changes have uncertain attribution.
                                    Inspect the task diff.
                                  </p>
                                )}
                                {!t.reviewed && t.status !== "running" && (
                                  <button
                                    onClick={() =>
                                      void safely(() =>
                                        api(`tasks/${t.id}/review`, {}),
                                      )
                                    }
                                  >
                                    Mark reviewed
                                  </button>
                                )}
                                {t.reviewed && (
                                  <span className="resolved">✓ Reviewed</span>
                                )}
                              </div>
                            )}
                        </article>
                      ))}
                    {!workspace.tasks.length && (
                      <div className="agent-empty">
                        <h3>What would you like to do?</h3>
                        <p>
                          Ask about a feature, investigate a bug, or describe a
                          change. Pi finds the relevant code. Selecting
                          components is optional.
                        </p>
                        <button
                          onClick={() =>
                            setPrompt(
                              "Explain the structure of this application and its main dependencies.",
                            )
                          }
                        >
                          Explain this architecture ↗
                        </button>
                      </div>
                    )}
                  </div>
                  {workspace.queued?.map((q) => (
                    <div className="queued-followup" key={q.id}>
                      Queued {q.mode}: {q.prompt.slice(0, 100)}
                    </div>
                  ))}
                  <form
                    className="composer"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void start();
                    }}
                  >
                    <button
                      className="attach-code-button"
                      type="button"
                      onClick={() => {
                        setAttachmentQuery("");
                        setAttachmentDialog(true);
                      }}
                    >
                      ＋ Attach code
                    </button>
                    {(view.attachedIds.length > 0 || view.attachedRange) && (
                      <div className="context-chips">
                        {view.attachedIds.map((id) => (
                          <span
                            key={id}
                            title={graph?.nodes[id]?.sources[0]?.path}
                          >
                            {graph?.nodes[id]?.name ??
                              graph?.edges[id]?.kind ??
                              id}
                            <button
                              type="button"
                              aria-label={
                                "Detach " +
                                (graph?.nodes[id]?.name ?? "relationship")
                              }
                              onClick={() =>
                                set({
                                  attachedIds: view.attachedIds.filter(
                                    (attached) => attached !== id,
                                  ),
                                })
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))}
                        {view.attachedRange && (
                          <span>
                            Selected source range
                            <button
                              type="button"
                              aria-label="Detach source range"
                              onClick={() => set({ attachedRange: undefined })}
                            >
                              ×
                            </button>
                          </span>
                        )}
                      </div>
                    )}
                    <textarea
                      aria-label="Message Pi"
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      placeholder="Ask a question or describe a change…"
                    />
                    <div className="composer-options">
                      <label className="shell-trust">
                        <input
                          type="checkbox"
                          checked={trust}
                          onChange={(e) => setTrust(e.target.checked)}
                        />
                        Allow shell for this task
                      </label>
                      <div className="spacer" />
                      {running && (
                        <button
                          className="queue-button"
                          disabled={busy || !prompt.trim()}
                          type="submit"
                        >
                          Queue ↗
                        </button>
                      )}
                      {running ? (
                        <button
                          type="button"
                          className="stop-button"
                          onClick={() => void safely(() => api("cancel", {}))}
                        >
                          ■ Stop
                        </button>
                      ) : (
                        <button
                          className="send-button"
                          disabled={busy || !prompt.trim()}
                          type="submit"
                        >
                          Send →
                        </button>
                      )}
                    </div>
                    <select
                      className="model-select"
                      aria-label="Model"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                    >
                      <option value="">
                        {defaultModel || "Choose a model"}
                      </option>
                      {models.map((m) => (
                        <option
                          key={m.provider + "::" + m.id}
                          value={m.provider + "::" + m.id}
                        >
                          {m.name} · {m.provider}
                        </option>
                      ))}
                    </select>
                  </form>
                </div>
              )}
            </aside>
          </div>
          <footer className="statusbar">
            <span>
              ◈ {workspace.configPath ?? "Inferred TypeScript project"}
            </span>
            <span>TypeScript analysis</span>
            <div className="spacer" />
            {running ? (
              <span className="working">
                ◌ Pi is working · You can continue exploring
              </span>
            ) : (
              <span>Local workspace</span>
            )}
            <span>Source inspection is read only</span>
          </footer>
        </>
      )}
      {attachmentDialog && graph && (
        <Modal
          title="Attach code to Pi"
          onClose={() => setAttachmentDialog(false)}
        >
          <input
            autoFocus
            aria-label="Find code to attach"
            placeholder="Search a component, symbol, or file path…"
            value={attachmentQuery}
            onChange={(event) => setAttachmentQuery(event.target.value)}
          />
          <p className="muted">
            Choose several components. These stay attached while you inspect
            other code.
          </p>
          <div className="attachment-results">
            {Object.values(graph.nodes)
              .filter(
                (item) =>
                  item.kind !== "repository" &&
                  (item.name + " " + (item.sources[0]?.path ?? ""))
                    .toLowerCase()
                    .includes(attachmentQuery.toLowerCase()),
              )
              .sort(
                (a, b) =>
                  Number(view.attachedIds.includes(b.id)) -
                  Number(view.attachedIds.includes(a.id)),
              )
              .slice(0, 40)
              .map((item) => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    checked={view.attachedIds.includes(item.id)}
                    onChange={(event) =>
                      set({
                        attachedIds: event.target.checked
                          ? [...view.attachedIds, item.id]
                          : view.attachedIds.filter((id) => id !== item.id),
                      })
                    }
                  />
                  <span>
                    <strong>{item.name}</strong>
                    <small>
                      {item.kind} · {item.sources[0]?.path ?? item.name}
                    </small>
                  </span>
                </label>
              ))}
          </div>
          <button
            className="primary"
            onClick={() => setAttachmentDialog(false)}
          >
            Done · {view.attachedIds.length} attached
          </button>
        </Modal>
      )}
      {openDialog && (
        <Modal
          title="Open a TypeScript repository"
          onClose={() => {
            setOpenDialog(false);
            setProjectChoice(null);
            pendingLink.current = undefined;
          }}
        >
          {projectChoice ? (
            projectChoice.inferred ? (
              <>
                <p>
                  No TypeScript configuration was found. Analyze source files
                  with an explicitly inferred configuration?
                </p>
                <button
                  className="primary"
                  onClick={() => void open(projectChoice.root, undefined, true)}
                >
                  Use inferred configuration
                </button>
              </>
            ) : (
              <>
                <p>Select one TypeScript project.</p>
                {projectChoice.configs.map((c) => (
                  <button
                    className="project-choice"
                    key={c}
                    onClick={() => void open(projectChoice.root, c)}
                  >
                    {c} →
                  </button>
                ))}
              </>
            )
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void open(root);
              }}
            >
              <label>
                Local repository path
                <input
                  autoFocus
                  aria-label="Repository path"
                  value={root}
                  onChange={(e) => setRoot(e.target.value)}
                  placeholder="/Users/you/projects/application"
                />
              </label>
              <p className="muted">
                Open an app folder directly, or choose an app after opening a
                monorepo. Code analysis excludes unrelated apps and large
                assets.
              </p>
              <button className="primary" disabled={busy || !root}>
                {busy ? "Analyzing…" : "Open repository →"}
              </button>
            </form>
          )}
        </Modal>
      )}
      {shareLink && (
        <Modal
          title="Link to this view"
          onClose={() => setShareLink(undefined)}
        >
          <label>
            Workspace link
            <input
              aria-label="Workspace link"
              value={shareLink}
              readOnly
              onFocus={(event) => event.target.select()}
            />
          </label>
          <p className="muted">
            Open this link in another browser on this machine while Stratum is
            running.
          </p>
        </Modal>
      )}
      {compareDialog && (
        <Modal
          title="Compare Git states"
          onClose={() => setCompareDialog(false)}
        >
          <label>
            Before
            <input
              aria-label="Before ref"
              value={beforeRef}
              onChange={(e) => setBeforeRef(e.target.value)}
              placeholder="HEAD or branch/commit"
            />
          </label>
          <label>
            After
            <input
              aria-label="After ref"
              value={afterRef}
              onChange={(e) => setAfterRef(e.target.value)}
              placeholder="WORKTREE or branch/commit"
            />
          </label>
          <p className="muted">
            Compare exact endpoints, including staged, unstaged, and untracked
            files in WORKTREE.
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void compare()}
          >
            {busy ? "Analyzing both states…" : "Compare architecture →"}
          </button>
        </Modal>
      )}
      {settings && (
        <Modal title="Pi provider settings" onClose={() => setSettings(false)}>
          <p>
            Uses your existing Pi credentials and configured default model.
            Runtime API keys are kept in server memory.
          </p>
          <label>
            Provider
            <input
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              placeholder="anthropic"
            />
          </label>
          <label>
            API key
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <button
            className="primary"
            onClick={() =>
              void safely(async () => {
                await api("credentials", { provider, key });
                setKey("");
                setSettings(false);
              })
            }
          >
            Use for this application session
          </button>
          <p className="muted">
            Select the matching provider and model in the agent panel.
            Restarting the server clears this key.
          </p>
        </Modal>
      )}
    </div>
  );
}
function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="modal"
      >
        <div className="modal-heading">
          <h2>{title}</h2>
          <button onClick={onClose} aria-label="Close dialog">
            ×
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
function renderAnswer(
  text: string,
  graph: WorkspaceState["graph"],
  onSelect: (id: string) => void,
) {
  const files = new Map(
    Object.values(graph.nodes)
      .filter((node) => node.kind === "file")
      .map((node) => [node.sources[0]?.path, node.id]),
  );
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (part.startsWith("**"))
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (!part.startsWith("`")) return part;
    const label = part.slice(1, -1);
    const filename = label
      .replace(/:\d+(?::\d+)?(?:-\d+)?$/, "")
      .replace(/^\.\//, "");
    const matches = [...files].filter(([p]) => p?.endsWith("/" + filename));
    const id =
      files.get(filename) ?? (matches.length === 1 ? matches[0][1] : undefined);
    return id ? (
      <button
        className="answer-source"
        key={index}
        onClick={() => onSelect(id)}
        title="Show this file on the map and open its source"
      >
        {label} ↗
      </button>
    ) : (
      <code key={index}>{label}</code>
    );
  });
}

function projectFocus(state: WorkspaceState) {
  if (!state.configPath?.includes("/")) return undefined;
  const parts = state.configPath.split("/");
  parts.pop();
  return Object.values(state.graph.nodes).find(
    (node) => node.kind === "module" && node.name === parts.at(-1),
  )?.id;
}
