import { Type } from "typebox";
const literalUnion = (values: string[]) =>
  Type.Union(values.map((x) => Type.Literal(x)));
export const NodeKindSchema = literalUnion([
  "repository",
  "module",
  "file",
  "class",
  "interface",
  "function",
  "method",
  "type",
  "enum",
  "external",
]);
export const EdgeKindSchema = literalUnion([
  "imports",
  "calls",
  "extends",
  "implements",
  "references",
]);
export const AnchorSchema = Type.Object({
  snapshotId: Type.String(),
  path: Type.String(),
  hash: Type.String(),
  start: Type.Integer({ minimum: 0 }),
  end: Type.Integer({ minimum: 0 }),
});
const Ref = Type.Object({
  id: Type.String(),
  proposed: Type.Optional(Type.Boolean()),
  anchor: Type.Optional(AnchorSchema),
});
export const PatchSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  id: Type.String(),
  baseRevision: Type.Integer(),
  revision: Type.Integer(),
  instructions: Type.String({ maxLength: 30000 }),
  operations: Type.Array(
    Type.Union([
      Type.Object({
        id: Type.String(),
        type: Type.Literal("addNode"),
        nodeId: Type.String(),
        kind: NodeKindSchema,
        name: Type.String({ minLength: 1, maxLength: 200 }),
        parent: Ref,
        intendedFile: Type.Optional(Type.String()),
      }),
      Type.Object({
        id: Type.String(),
        type: Type.Literal("removeNode"),
        target: Ref,
      }),
      Type.Object({
        id: Type.String(),
        type: Type.Literal("renameNode"),
        target: Ref,
        name: Type.String({ minLength: 1, maxLength: 200 }),
      }),
      Type.Object({
        id: Type.String(),
        type: Type.Literal("addEdge"),
        from: Ref,
        to: Ref,
        relationship: EdgeKindSchema,
      }),
      Type.Object({
        id: Type.String(),
        type: Type.Literal("removeEdge"),
        edgeIds: Type.Array(Type.String(), { minItems: 1 }),
      }),
      Type.Object({
        id: Type.String(),
        type: Type.Literal("annotate"),
        target: Ref,
        instructions: Type.String(),
      }),
    ]),
    { maxItems: 200 },
  ),
});
export const TaskRequestSchema = Type.Object({
  mode: literalUnion(["ask", "implement", "auto"]),
  prompt: Type.String({ minLength: 1, maxLength: 30000 }),
  selectedIds: Type.Array(Type.String(), { maxItems: 100 }),
  sourceRange: Type.Optional(AnchorSchema),
  shellTrusted: Type.Boolean(),
  includeComparison: Type.Optional(Type.Boolean()),
  comparisonTaskId: Type.Optional(Type.String()),
  sessionId: Type.Optional(
    Type.String({ pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" }),
  ),
  provider: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
});

const GraphNodeSchema = Type.Object({
  id: Type.String(),
  kind: NodeKindSchema,
  name: Type.String(),
  parentId: Type.Optional(Type.String()),
  key: Type.String(),
  sources: Type.Array(AnchorSchema),
  signature: Type.Optional(Type.String()),
  signatureHash: Type.String(),
  implementationHash: Type.String(),
  textHash: Type.String(),
  exports: Type.Array(Type.String()),
});
const GraphEdgeSchema = Type.Object({
  id: Type.String(),
  kind: Type.Union([Type.Literal("contains"), EdgeKindSchema]),
  from: Type.String(),
  to: Type.Optional(Type.String()),
  resolution: literalUnion(["resolved", "unresolved"]),
  sources: Type.Array(AnchorSchema),
  typeOnly: Type.Optional(Type.Boolean()),
  reexport: Type.Optional(Type.Boolean()),
  expression: Type.Optional(Type.String()),
  reason: Type.Optional(Type.String()),
});
export const CodeGraphSnapshotSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  id: Type.String(),
  revision: Type.Integer(),
  workspaceId: Type.String(),
  rootId: Type.String(),
  sourceSnapshotId: Type.String(),
  analyzerVersion: Type.String(),
  configurationFingerprint: Type.String(),
  dependencyFingerprint: Type.String(),
  completeness: literalUnion(["complete", "partial", "stale"]),
  diagnostics: Type.Array(
    Type.Object({
      path: Type.Optional(Type.String()),
      message: Type.String(),
      category: literalUnion(["error", "warning"]),
      start: Type.Optional(Type.Integer()),
    }),
  ),
  nodes: Type.Record(Type.String(), GraphNodeSchema),
  edges: Type.Record(Type.String(), GraphEdgeSchema),
});
export const GraphProjectionSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  nodes: Type.Array(GraphNodeSchema),
  edges: Type.Array(
    Type.Intersect([
      GraphEdgeSchema,
      Type.Object({
        members: Type.Array(Type.String()),
        count: Type.Integer(),
      }),
    ]),
  ),
  hidden: Type.Integer(),
  internalCounts: Type.Record(Type.String(), Type.Integer()),
});
const ChangeKindSchema = literalUnion([
  "added",
  "removed",
  "modified",
  "unknown",
]);
export const GraphDiffSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  before: CodeGraphSnapshotSchema,
  after: CodeGraphSnapshotSchema,
  graph: CodeGraphSnapshotSchema,
  nodes: Type.Record(
    Type.String(),
    Type.Object({
      kind: ChangeKindSchema,
      reasons: Type.Array(Type.String()),
      beforeId: Type.Optional(Type.String()),
      afterId: Type.Optional(Type.String()),
    }),
  ),
  edges: Type.Record(Type.String(), ChangeKindSchema),
  affected: Type.Record(Type.String(), Type.Integer()),
  correspondence: Type.Record(Type.String(), Type.String()),
  warnings: Type.Array(Type.String()),
  files: Type.Optional(
    Type.Array(
      Type.Object({
        path: Type.String(),
        kind: ChangeKindSchema,
        before: Type.Optional(AnchorSchema),
        after: Type.Optional(AnchorSchema),
        binary: Type.Optional(Type.Boolean()),
      }),
    ),
  ),
});
export const ReconciliationReportSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  results: Type.Array(
    Type.Object({
      operationId: Type.String(),
      status: literalUnion([
        "present",
        "already-satisfied",
        "missing",
        "conflicted",
        "uncertain",
      ]),
      message: Type.String(),
      nodeId: Type.Optional(Type.String()),
    }),
  ),
  unexpectedNodeIds: Type.Array(Type.String()),
  functionalCorrectness: Type.Literal("not-verified"),
});
export const AgentContextSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  graphRevision: Type.Integer(),
  selectedIds: Type.Array(Type.String()),
  sourceRange: Type.Optional(AnchorSchema),
  summary: Type.String(),
  truncated: Type.Boolean(),
});
export const WorkspaceEventSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  sequence: Type.Integer(),
  type: Type.String(),
  revision: Type.Optional(Type.Integer()),
  taskId: Type.Optional(Type.String()),
  data: Type.Unknown(),
});

export const AgentTaskSchema = Type.Object({
  schemaVersion: Type.Literal(1),
  id: Type.String(),
  sessionId: Type.String(),
  mode: literalUnion(["ask", "implement", "auto"]),
  hasChanges: Type.Optional(Type.Boolean()),
  provider: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  prompt: Type.String(),
  status: literalUnion(["running", "completed", "cancelled", "failed"]),
  baselineId: Type.String(),
  resultId: Type.Optional(Type.String()),
  patch: PatchSchema,
  startedAt: Type.String(),
  endedAt: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
  response: Type.String(),
  activities: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      status: Type.String(),
      detail: Type.Optional(Type.String()),
    }),
  ),
  diff: Type.Optional(GraphDiffSchema),
  reconciliation: Type.Optional(ReconciliationReportSchema),
  attribution: Type.Optional(
    Type.Array(
      Type.Object({
        path: Type.String(),
        classification: literalUnion([
          "controlled",
          "external-or-unattributed",
          "shell-associated",
        ]),
      }),
    ),
  ),
  reviewed: Type.Optional(Type.Boolean()),
});
