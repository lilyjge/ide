export const SCHEMA_VERSION = 1 as const;
export type NodeKind =
  | "repository"
  | "module"
  | "file"
  | "class"
  | "interface"
  | "function"
  | "method"
  | "type"
  | "enum"
  | "external";
export type EdgeKind =
  | "contains"
  | "imports"
  | "calls"
  | "extends"
  | "implements"
  | "references";
export type Resolution = "resolved" | "unresolved";
export interface SourceAnchor {
  snapshotId: string;
  path: string;
  hash: string;
  start: number;
  end: number;
}
export interface GraphNode {
  id: string;
  kind: NodeKind;
  name: string;
  parentId?: string;
  key: string;
  sources: SourceAnchor[];
  signature?: string;
  documentation?: string;
  signatureHash: string;
  implementationHash: string;
  textHash: string;
  exports: string[];
}
export interface GraphEdge {
  id: string;
  kind: EdgeKind;
  from: string;
  to?: string;
  resolution: Resolution;
  sources: SourceAnchor[];
  typeOnly?: boolean;
  reexport?: boolean;
  expression?: string;
  reason?: string;
}
export interface Diagnostic {
  path?: string;
  message: string;
  category: "error" | "warning";
  start?: number;
}
export interface CodeGraphSnapshot {
  schemaVersion: 1;
  id: string;
  revision: number;
  workspaceId: string;
  rootId: string;
  sourceSnapshotId: string;
  analyzerVersion: string;
  configurationFingerprint: string;
  dependencyFingerprint: string;
  completeness: "complete" | "partial" | "stale";
  diagnostics: Diagnostic[];
  nodes: Record<string, GraphNode>;
  edges: Record<string, GraphEdge>;
}
export type ChangeKind = "added" | "removed" | "modified" | "unknown";
export interface NodeChange {
  kind: ChangeKind;
  reasons: string[];
  beforeId?: string;
  afterId?: string;
}
export interface FileChange {
  path: string;
  kind: ChangeKind;
  before?: SourceAnchor;
  after?: SourceAnchor;
  binary?: boolean;
}
export interface GraphDiff {
  schemaVersion: 1;
  before: CodeGraphSnapshot;
  after: CodeGraphSnapshot;
  graph: CodeGraphSnapshot;
  nodes: Record<string, NodeChange>;
  edges: Record<string, ChangeKind>;
  affected: Record<string, number>;
  correspondence: Record<string, string>;
  warnings: string[];
  files?: FileChange[];
}
export interface ProjectedEdge extends GraphEdge {
  members: string[];
  count: number;
}
export interface GraphProjection {
  schemaVersion: 1;
  nodes: GraphNode[];
  edges: ProjectedEdge[];
  hidden: number;
  internalCounts: Record<string, number>;
}
export interface EntityRef {
  id: string;
  proposed?: boolean;
  anchor?: SourceAnchor;
}
export type PatchOperation =
  | {
      id: string;
      type: "addNode";
      nodeId: string;
      kind: NodeKind;
      name: string;
      parent: EntityRef;
      intendedFile?: string;
    }
  | { id: string; type: "removeNode"; target: EntityRef }
  | { id: string; type: "renameNode"; target: EntityRef; name: string }
  | {
      id: string;
      type: "addEdge";
      from: EntityRef;
      to: EntityRef;
      relationship: Exclude<EdgeKind, "contains">;
    }
  | { id: string; type: "removeEdge"; edgeIds: string[] }
  | { id: string; type: "annotate"; target: EntityRef; instructions: string };
export interface ArchitecturePatch {
  schemaVersion: 1;
  id: string;
  baseRevision: number;
  revision: number;
  operations: PatchOperation[];
  instructions: string;
}
export type ReconciliationStatus =
  | "present"
  | "already-satisfied"
  | "missing"
  | "conflicted"
  | "uncertain";
export interface ReconciliationReport {
  schemaVersion: 1;
  results: {
    operationId: string;
    status: ReconciliationStatus;
    message: string;
    nodeId?: string;
  }[];
  unexpectedNodeIds: string[];
  functionalCorrectness: "not-verified";
}
export interface AgentContext {
  schemaVersion: 1;
  graphRevision: number;
  selectedIds: string[];
  sourceRange?: SourceAnchor;
  summary: string;
  truncated: boolean;
}
export interface AgentTask {
  schemaVersion: 1;
  id: string;
  sessionId: string;
  mode: "ask" | "implement" | "auto";
  hasChanges?: boolean;
  provider?: string;
  model?: string;
  prompt: string;
  status: "running" | "completed" | "cancelled" | "failed";
  baselineId: string;
  resultId?: string;
  patch: ArchitecturePatch;
  startedAt: string;
  endedAt?: string;
  error?: string;
  response: string;
  activities: { id: string; name: string; status: string; detail?: string }[];
  diff?: GraphDiff;
  reconciliation?: ReconciliationReport;
  attribution?: {
    path: string;
    classification:
      | "controlled"
      | "external-or-unattributed"
      | "shell-associated";
  }[];
  reviewed?: boolean;
}
export interface WorkspaceEvent {
  schemaVersion: 1;
  sequence: number;
  type: string;
  revision?: number;
  taskId?: string;
  data: unknown;
}
export interface FileRecord {
  content: string;
  mode: number;
  hash: string;
  binary?: string;
}
export interface SourceSnapshot {
  id: string;
  files: Record<string, FileRecord>;
  head?: string;
  branch?: string;
  status: string;
  indexFingerprint: string;
  dependencyFingerprint: string;
  createdAt: string;
  configPath?: string;
  warnings: string[];
}
export interface WorkspaceState {
  root: string;
  workspaceId: string;
  configPath?: string;
  configs: string[];
  graph: CodeGraphSnapshot;
  patch: ArchitecturePatch;
  tasks: AgentTask[];
  branch?: string;
  status: string;
  error?: string;
  sessions: { id: string; title: string }[];
  queued?: { id: string; prompt: string; mode: "ask" | "implement" | "auto" }[];
  sequence: number;
}
export function hash(text: string): string {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ text.charCodeAt(i);
  }
  return (
    (a >>> 0).toString(16).padStart(8, "0") +
    (b >>> 0).toString(16).padStart(8, "0")
  );
}
export function emptyPatch(revision: number): ArchitecturePatch {
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    revision: 0,
    baseRevision: revision,
    operations: [],
    instructions: "",
  };
}
export function children(graph: CodeGraphSnapshot, id: string) {
  return Object.values(graph.nodes).filter((n) => n.parentId === id);
}
export function ancestors(graph: CodeGraphSnapshot, id: string): string[] {
  const out: string[] = [];
  let n = graph.nodes[id];
  const seen = new Set<string>();
  while (n?.parentId && !seen.has(n.parentId)) {
    seen.add(n.parentId);
    out.push(n.parentId);
    n = graph.nodes[n.parentId];
  }
  return out;
}
export function within(graph: CodeGraphSnapshot, id: string, parent: string) {
  return id === parent || ancestors(graph, id).includes(parent);
}
export function projectGraph(
  graph: CodeGraphSnapshot,
  opts: {
    focus?: string;
    expanded?: string[];
    kinds?: EdgeKind[];
    limit?: number;
    search?: string;
    hideExternal?: boolean;
    hideContext?: boolean;
  } = {},
): GraphProjection {
  const focus = graph.nodes[opts.focus ?? ""] ? opts.focus! : graph.rootId,
    expanded = new Set(opts.expanded ?? []),
    visible = new Map<string, GraphNode>();
  const candidates: GraphNode[] = [];
  const walk = (id: string) => {
    for (const n of children(graph, id).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      candidates.push(n);
      if (expanded.has(n.id)) walk(n.id);
    }
  };
  walk(focus);
  const search = opts.search?.toLowerCase();
  const all = search
    ? Object.values(graph.nodes).filter(
        (n) => n.id !== graph.rootId && n.name.toLowerCase().includes(search),
      )
    : candidates;
  const eligible = all.filter(
    (n) => !opts.hideExternal || n.kind !== "external",
  );
  for (const n of eligible.slice(0, opts.limit ?? 200)) visible.set(n.id, n);
  const representative = (id?: string): string | undefined => {
    if (!id) return;
    return [id, ...ancestors(graph, id)].find((x) => visible.has(x));
  };
  // Preserve immediate surroundings of a focused component as collapsed context nodes.
  if (focus !== graph.rootId && !search && !opts.hideContext) {
    for (const e of Object.values(graph.edges)) {
      if (e.kind === "contains" || !e.to) continue;
      const f = within(graph, e.from, focus),
        t = within(graph, e.to, focus);
      if (f === t) continue;
      let other = graph.nodes[f ? e.to : e.from];
      while (
        other?.parentId &&
        other.parentId !== graph.rootId &&
        other.parentId !== graph.nodes[focus]?.parentId
      )
        other = graph.nodes[other.parentId];
      if (
        other &&
        (!opts.hideExternal || other.kind !== "external") &&
        other.id !== focus &&
        visible.size < (opts.limit ?? 200)
      )
        visible.set(other.id, other);
    }
  }
  const grouped = new Map<string, ProjectedEdge>(),
    internalCounts: Record<string, number> = {};
  for (const e of Object.values(graph.edges)) {
    if (e.kind === "contains" || (opts.kinds && !opts.kinds.includes(e.kind)))
      continue;
    const from = representative(e.from),
      to = representative(e.to);
    if (!from) continue;
    if (from === to) {
      internalCounts[from] = (internalCounts[from] ?? 0) + e.sources.length;
      continue;
    }
    if (!to) continue;
    const key = [
      from,
      to,
      e.kind,
      e.resolution,
      e.typeOnly ?? false,
      e.reexport ?? false,
    ].join("|");
    const prev = grouped.get(key);
    if (prev) {
      prev.members.push(e.id);
      prev.count += Math.max(1, e.sources.length);
    } else
      grouped.set(key, {
        ...e,
        id: "projection:" + hash(key),
        from,
        to,
        members: [e.id],
        count: Math.max(1, e.sources.length),
      });
  }
  return {
    schemaVersion: 1,
    nodes: [...visible.values()],
    edges: [...grouped.values()],
    hidden: Math.max(0, eligible.length - (opts.limit ?? 200)),
    internalCounts,
  };
}
export function compareGraphs(
  before: CodeGraphSnapshot,
  after: CodeGraphSnapshot,
  renames: Record<string, string> = {},
): GraphDiff {
  const correspondence: Record<string, string> = {},
    nodes: GraphDiff["nodes"] = {},
    edges: GraphDiff["edges"] = {},
    affected: Record<string, number> = {};
  const unmatchedBefore = new Set(Object.keys(before.nodes)),
    unmatchedAfter = new Set(Object.keys(after.nodes));
  for (const id of unmatchedBefore)
    if (after.nodes[id]) {
      correspondence[id] = id;
      unmatchedBefore.delete(id);
      unmatchedAfter.delete(id);
    }
  // File rename evidence restricts structural matching to a single known destination file.
  for (const oldId of [...unmatchedBefore]) {
    const n = before.nodes[oldId],
      oldPath = n.sources[0]?.path,
      newPath = renames[oldPath];
    if (!newPath) continue;
    const candidates = [...unmatchedAfter].filter((id) => {
      const x = after.nodes[id];
      return (
        x.kind === n.kind &&
        x.sources[0]?.path === newPath &&
        (x.name === n.name || n.kind === "file") &&
        x.signatureHash === n.signatureHash
      );
    });
    if (candidates.length === 1) {
      correspondence[oldId] = candidates[0];
      unmatchedBefore.delete(oldId);
      unmatchedAfter.delete(candidates[0]);
    }
  }
  // Match a renamed callable only when structural evidence is unique in both directions.
  for (const oldId of [...unmatchedBefore]) {
    const n = before.nodes[oldId];
    if (
      !["function", "method"].includes(n.kind) ||
      n.name.startsWith("callback@")
    )
      continue;
    const parent = correspondence[n.parentId ?? ""] ?? n.parentId;
    const matches = [...unmatchedAfter].filter((id) => {
      const x = after.nodes[id];
      return (
        x.kind === n.kind &&
        x.parentId === parent &&
        x.signatureHash === n.signatureHash &&
        x.implementationHash === n.implementationHash
      );
    });
    if (matches.length !== 1) continue;
    const candidate = after.nodes[matches[0]];
    const reverse = [...unmatchedBefore].filter((id) => {
      const x = before.nodes[id];
      return (
        x.kind === candidate.kind &&
        (correspondence[x.parentId ?? ""] ?? x.parentId) ===
          candidate.parentId &&
        x.signatureHash === candidate.signatureHash &&
        x.implementationHash === candidate.implementationHash
      );
    });
    if (reverse.length === 1) {
      correspondence[oldId] = candidate.id;
      unmatchedBefore.delete(oldId);
      unmatchedAfter.delete(candidate.id);
    }
  }
  const incomplete =
    before.completeness !== "complete" || after.completeness !== "complete";
  for (const id of unmatchedBefore)
    nodes[id] = {
      kind: incomplete ? "unknown" : "removed",
      reasons: [incomplete ? "Analysis coverage is incomplete" : "Removed"],
      beforeId: id,
    };
  for (const id of unmatchedAfter)
    nodes[id] = { kind: "added", reasons: ["Added"], afterId: id };
  for (const [oldId, id] of Object.entries(correspondence)) {
    const a = before.nodes[oldId],
      b = after.nodes[id],
      reasons: string[] = [];
    if (oldId !== id) reasons.push("Moved or renamed");
    if (a.signatureHash !== b.signatureHash) reasons.push("Signature");
    if (a.implementationHash !== b.implementationHash)
      reasons.push("Implementation");
    if (a.textHash !== b.textHash && !reasons.length)
      reasons.push("Source text");
    if (JSON.stringify(a.exports) !== JSON.stringify(b.exports))
      reasons.push("Exports");
    if (reasons.length)
      nodes[id] = { kind: "modified", reasons, beforeId: oldId, afterId: id };
  }
  const edgeKey = (e: GraphEdge, map = false) =>
    [
      map ? (correspondence[e.from] ?? e.from) : e.from,
      map && e.to ? (correspondence[e.to] ?? e.to) : e.to,
      e.kind,
      e.typeOnly,
      e.reexport,
      e.to ? undefined : e.expression,
    ].join("|");
  const afterKeys = new Map(
    Object.values(after.edges).map((e) => [edgeKey(e), e]),
  );
  const matched = new Set<string>();
  for (const e of Object.values(before.edges)) {
    const b = afterKeys.get(edgeKey(e, true));
    if (!b) {
      edges[e.id] = incomplete ? "unknown" : "removed";
    } else {
      matched.add(b.id);
      if (
        e.resolution !== b.resolution ||
        e.sources.length !== b.sources.length
      )
        edges[b.id] = "modified";
    }
  }
  for (const e of Object.values(after.edges))
    if (!matched.has(e.id)) edges[e.id] = "added";
  for (const [id, change] of Object.entries(nodes)) {
    const graph =
      change.kind === "removed" || !after.nodes[id] ? before : after;
    for (const p of ancestors(graph, id)) affected[p] = (affected[p] ?? 0) + 1;
  }
  for (const id of Object.keys(edges)) {
    const e = after.edges[id] ?? before.edges[id];
    if (e.kind === "contains") continue;
    for (const endpoint of [e.from, e.to].filter(Boolean) as string[]) {
      if (!nodes[endpoint])
        nodes[endpoint] = {
          kind: "modified",
          reasons: ["Relationships"],
          beforeId: before.nodes[endpoint] ? endpoint : undefined,
          afterId: after.nodes[endpoint] ? endpoint : undefined,
        };
      const g = after.nodes[endpoint] ? after : before;
      for (const p of ancestors(g, endpoint))
        affected[p] = (affected[p] ?? 0) + 1;
    }
  }
  return {
    schemaVersion: 1,
    before,
    after,
    graph: {
      ...after,
      nodes: { ...before.nodes, ...after.nodes },
      edges: { ...before.edges, ...after.edges },
    },
    nodes,
    edges,
    affected,
    correspondence,
    warnings: [
      ...(incomplete
        ? ["Incomplete analysis: absence is not proof of removal."]
        : []),
      ...(before.dependencyFingerprint !== after.dependencyFingerprint
        ? [
            "Dependency environments differ; historical resolution may be incomplete.",
          ]
        : []),
    ],
  };
}
export function validatePatch(
  patch: ArchitecturePatch,
  graph: CodeGraphSnapshot,
): string[] {
  const errors: string[] = [],
    ids = new Set(Object.keys(graph.nodes)),
    opIds = new Set<string>();
  for (const op of patch.operations) {
    if (opIds.has(op.id)) errors.push("Duplicate operation ID");
    opIds.add(op.id);
    const ref = (r: EntityRef) => {
      if (!ids.has(r.id) && !graph.edges[r.id])
        errors.push("Missing target: " + r.id);
      if (
        r.anchor &&
        (graph.nodes[r.id] ?? graph.edges[r.id]) &&
        !(graph.nodes[r.id] ?? graph.edges[r.id]).sources.some(
          (a) => a.path === r.anchor!.path && a.hash === r.anchor!.hash,
        )
      )
        errors.push("Stale source anchor: " + r.id);
    };
    switch (op.type) {
      case "addNode":
        ref(op.parent);
        if (ids.has(op.nodeId)) errors.push("Duplicate node ID");
        if (!op.name.trim()) errors.push("A component needs a name");
        ids.add(op.nodeId);
        break;
      case "addEdge":
        ref(op.from);
        ref(op.to);
        break;
      case "removeEdge":
        for (const id of op.edgeIds)
          if (!graph.edges[id]) errors.push("Missing relationship: " + id);
        break;
      default:
        ref(op.target);
    }
  }
  return errors;
}
export function reconcile(
  patch: ArchitecturePatch,
  before: CodeGraphSnapshot,
  after: CodeGraphSnapshot,
  diff = compareGraphs(before, after),
): ReconciliationReport {
  const mapping: Record<string, string> = {},
    results: ReconciliationReport["results"] = [],
    claimed = new Set<string>();
  const locate = (id: string) =>
    mapping[id] ??
    diff.correspondence[id] ??
    (after.nodes[id] ? id : undefined);
  for (const op of patch.operations) {
    let status: ReconciliationStatus = "uncertain",
      message = "Requires human review",
      nodeId: string | undefined;
    if (op.type === "addNode") {
      const parent = locate(op.parent.id);
      const matches = Object.values(after.nodes).filter(
        (n) =>
          n.kind === op.kind &&
          n.name === op.name &&
          (n.parentId === parent ||
            (!!parent &&
              ["module", "repository"].includes(after.nodes[parent]?.kind) &&
              within(after, n.id, parent))) &&
          (!op.intendedFile ||
            n.sources.some((s) => s.path === op.intendedFile)),
      );
      if (matches.length === 1) {
        nodeId = matches[0].id;
        mapping[op.nodeId] = nodeId;
        claimed.add(nodeId);
        status = before.nodes[nodeId] ? "already-satisfied" : "present";
        message = "Matching declaration found in intended parent";
      } else {
        status =
          matches.length > 1
            ? "uncertain"
            : after.completeness === "complete"
              ? "missing"
              : "uncertain";
        message =
          matches.length > 1
            ? "Multiple matching declarations"
            : "No unique matching declaration";
      }
    }
    if (op.type === "removeNode") {
      const id = locate(op.target.id);
      status = id
        ? "missing"
        : after.completeness === "complete"
          ? "present"
          : "uncertain";
      message = id
        ? "Component still exists"
        : "Component absent; requires complete analysis";
      if (id) claimed.add(id);
    }
    if (op.type === "renameNode") {
      const old = before.nodes[op.target.id],
        parent = old ? locate(old.parentId ?? "") : undefined;
      const matches = Object.values(after.nodes).filter(
        (n) =>
          n.name === op.name && n.kind === old?.kind && n.parentId === parent,
      );
      if (matches.length === 1) {
        nodeId = matches[0].id;
        mapping[op.target.id] = nodeId;
        claimed.add(nodeId);
        status =
          after.nodes[op.target.id] && op.name !== old?.name
            ? "conflicted"
            : op.name === old?.name
              ? "already-satisfied"
              : "present";
        message =
          status === "conflicted"
            ? "Desired name exists, but the original component still exists"
            : "Renamed declaration found";
      } else {
        status =
          matches.length > 1
            ? "uncertain"
            : after.completeness === "complete"
              ? "missing"
              : "uncertain";
        message = "Rename cannot be confirmed";
      }
    }
    if (op.type === "addEdge") {
      const f = locate(op.from.id),
        t = locate(op.to.id);
      const exists = (g: CodeGraphSnapshot, from?: string, to?: string) =>
        !!from &&
        !!to &&
        Object.values(g.edges).some(
          (e) =>
            e.kind === op.relationship &&
            e.to &&
            e.resolution === "resolved" &&
            within(g, e.from, from) &&
            within(g, e.to, to),
        );
      status = exists(after, f, t)
        ? exists(before, op.from.id, op.to.id)
          ? "already-satisfied"
          : "present"
        : after.completeness === "complete"
          ? "missing"
          : "uncertain";
      message = "Checked resolved relationships between component descendants";
      if (f) claimed.add(f);
      if (t) claimed.add(t);
    }
    if (op.type === "removeEdge") {
      const remaining = op.edgeIds.some((id) => {
        const e = before.edges[id];
        return (
          e &&
          Object.values(after.edges).some(
            (a) =>
              a.kind === e.kind &&
              a.from === locate(e.from) &&
              a.to === locate(e.to ?? ""),
          )
        );
      });
      status = remaining
        ? "missing"
        : after.completeness === "complete"
          ? "present"
          : "uncertain";
      message = remaining
        ? "Relationship still exists"
        : "Relationship no longer found";
    }
    results.push({ operationId: op.id, status, message, nodeId });
  }
  return {
    schemaVersion: 1,
    results,
    unexpectedNodeIds: Object.keys(diff.nodes).filter((id) => !claimed.has(id)),
    functionalCorrectness: "not-verified",
  };
}

export function compareSourceFiles(
  before: SourceSnapshot,
  after: SourceSnapshot,
): FileChange[] {
  return [
    ...new Set([...Object.keys(before.files), ...Object.keys(after.files)]),
  ]
    .filter(
      (p) =>
        before.files[p]?.hash !== after.files[p]?.hash ||
        (before.files[p] ? before.files[p].mode & 0o111 : undefined) !==
          (after.files[p] ? after.files[p].mode & 0o111 : undefined),
    )
    .sort()
    .map((p) => {
      const a = before.files[p],
        b = after.files[p];
      const anchor = (s: SourceSnapshot, f: FileRecord): SourceAnchor => ({
        snapshotId: s.id,
        path: p,
        hash: f.hash,
        start: 0,
        end: f.content.length,
      });
      return {
        path: p,
        kind: !a ? "added" : !b ? "removed" : "modified",
        before: a ? anchor(before, a) : undefined,
        after: b ? anchor(after, b) : undefined,
        binary: !!a?.binary || !!b?.binary,
      };
    });
}

export { encodeDiff, decodeDiff, type DiffTransfer } from "./transport.ts";
