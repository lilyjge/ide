import { useEffect, useMemo, useRef, useState, memo } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  useNodesState,
  type Node,
  type NodeProps,
  type Edge,
  type Connection,
  BackgroundVariant,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkNode } from "elkjs";
import ElkWorker from "elkjs/lib/elk-worker.min.js?worker";
import {
  projectGraph,
  hash,
  type GraphNode,
  type PatchOperation,
  type NodeKind,
  type EdgeKind,
} from "@arch/core";
import { useWorkspace } from "./store";
import { api } from "./api";
import { componentDescriptions } from "./descriptions";
import { DisclosureLayout } from "./layout";
import { LoadingText } from "./LoadingText";
import { componentContents, componentSizes } from "./component-size";
import { changedGraph } from "./review";
import "@xyflow/react/dist/style.css";
const labels: Record<NodeKind, string> = {
  repository: "SYSTEM",
  module: "MODULE",
  file: "SOURCE",
  class: "CLASS",
  interface: "INTERFACE",
  function: "FUNCTION",
  method: "METHOD",
  type: "TYPE",
  enum: "ENUM",
  external: "DEPENDENCY",
};
const symbols: Record<NodeKind, string> = {
  repository: "◈",
  module: "▦",
  file: "⌘",
  class: "◇",
  interface: "◈",
  function: "ƒ",
  method: "ƒ",
  type: "T",
  enum: "≡",
  external: "↗",
};
interface ComponentData extends Record<string, unknown> {
  component: GraphNode;
  expanded: boolean;
  hasChildren: boolean;
  change?: string;
  affected?: number;
  proposed?: boolean;
  internal?: number;
  contents?: number;
  intent?: string;
  description?: string;
}
export const ComponentNode = memo(function ComponentNode({
  data,
}: NodeProps<Node<ComponentData>>) {
  const {
    component: n,
    expanded,
    hasChildren,
    change,
    affected,
    proposed,
  } = data;
  const set = useWorkspace((s) => s.set);
  const toggle = (event: React.MouseEvent) => {
    event.stopPropagation();
    const current = useWorkspace.getState().expanded;
    set({
      expanded: expanded
        ? current.filter((id) => id !== n.id)
        : [...current, n.id],
    });
  };
  return (
    <div
      className={`component ${expanded ? "expanded" : ""} ${proposed ? "proposed" : ""} ${change ?? ""}`}
    >
      <Handle type="target" position={Position.Left} />
      <div className="node-heading">
        <span className="node-symbol">{symbols[n.kind]}</span>
        <span className="node-kind">{labels[n.kind]}</span>
        {change && (
          <span className="node-change">
            {change === "added" ? "+" : change === "removed" ? "−" : "●"}
          </span>
        )}
        {proposed && <span className="node-change">draft</span>}
        {data.intent && <span className="node-change">{data.intent}</span>}
      </div>
      <div className="node-title" title={n.name}>
        {n.name}
      </div>
      {!expanded && (
        <div
          className="node-caption"
          title={data.description}
          data-documentation={data.description ? "true" : undefined}
        >
          {data.description ||
            n.signature?.split("\n")[0] ||
            n.sources[0]?.path ||
            (hasChildren ? "Folder" : "External boundary")}
        </div>
      )}
      <div className="node-actions">
        {hasChildren && (
          <button
            onClick={toggle}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${n.name}`}
          >
            {expanded ? "− Collapse" : "+ Expand"}
          </button>
        )}
        <button
          className="attach-node nodrag"
          aria-label={"Add " + n.name + " to chat"}
          title="Add to Pi chat"
          onClick={(event) => {
            event.stopPropagation();
            set({
              attachedIds: [
                ...new Set([...useWorkspace.getState().attachedIds, n.id]),
              ],
              panel: "agent",
            });
          }}
        >
          ＋
        </button>
        {!!affected && <span className="affected">{affected} changes</span>}
        {!!data.contents && !expanded && (
          <span title="Nested files and declarations. Size is relative to sibling components, using a tapered scale.">
            {data.contents} inside
          </span>
        )}
        {data.internal ? (
          <span title="Relationships contained within this component">
            {data.internal} internal
          </span>
        ) : null}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
});
const nodeTypes = { component: ComponentNode };
const colors: Record<string, string> = {
  imports: "#647b86",
  calls: "#81b8a1",
  extends: "#c6a36e",
  implements: "#a397c4",
  references: "#636d79",
};
function CanvasInner({
  onAddEdge,
  onInspectEdge,
}: {
  onAddEdge: (c: Connection) => void;
  onInspectEdge: (id: string) => void;
}) {
  const { fitView, setCenter, getZoom } = useReactFlow();
  const view = useWorkspace(),
    { workspace, focus, expanded, mode, diff, search, kinds, set } = view;
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<ComponentData>>(
    [],
  );
  const disclosureLayout = useRef(new DisclosureLayout());
  const [arrange, setArrange] = useState(0);
  const [moveComponents, setMoveComponents] = useState(false);
  const [hoveredEdge, setHoveredEdge] = useState<string>();
  const overviewStart = useRef<{ x: number; y: number } | undefined>(undefined);
  const lastLayout = useRef({
    scope: "",
    arrange: 0,
  });
  const [layoutError, setLayoutError] = useState("");
  const [layingOut, setLayingOut] = useState(false);
  const restoring = useRef(false);
  const positions = useRef<Record<string, { x: number; y: number }>>({});
  const [ready, setReady] = useState(false);
  const worker = useRef<InstanceType<typeof ELK> | undefined>(undefined);
  const requestId = useRef(0);
  const graph = mode === "diff" && diff ? diff.graph : workspace?.graph;
  const contents = useMemo(
    () => (graph ? componentContents(graph) : new Map<string, number>()),
    [graph],
  );
  const sizes = useMemo(
    () =>
      graph
        ? componentSizes(graph, contents)
        : new Map<string, { width: number; height: number }>(),
    [graph, contents],
  );
  const descriptions = useMemo(
    () => componentDescriptions(Object.values(graph?.nodes ?? {})),
    [graph],
  );
  const projectionGraph = useMemo(
    () =>
      mode === "diff" && diff && view.reviewChangesOnly
        ? changedGraph(diff)
        : graph,
    [graph, diff, mode, view.reviewChangesOnly],
  );
  const projection = useMemo(
    () =>
      projectionGraph
        ? projectGraph(projectionGraph, {
            focus,
            expanded,
            search,
            kinds,
            limit: 200,
            hideExternal: !view.showDependencies,
            hideContext: !view.showDependencies,
          })
        : undefined,
    [projectionGraph, focus, expanded, search, kinds, view.showDependencies],
  );
  const proposedNodes = useMemo(
    () =>
      mode === "proposals"
        ? (workspace?.patch.operations.filter(
            (op): op is Extract<PatchOperation, { type: "addNode" }> =>
              op.type === "addNode",
          ) ?? [])
        : [],
    [workspace?.patch, mode],
  );
  useEffect(() => {
    worker.current = new ELK({ workerFactory: () => new ElkWorker() });
    return () => worker.current?.terminateWorker();
  }, []);
  useEffect(() => {
    if (!workspace) return;
    positions.current = {};
    setReady(false);
    ++requestId.current;
    void api<{
      state: unknown;
      layouts: Record<string, { x: number; y: number }>;
    }>("state").then((r) => {
      positions.current = r.layouts;
      restoring.current = true;
      setReady(true);
    });
  }, [workspace?.workspaceId]);
  const taskDiff = workspace?.tasks.find((t) => t.status === "running")?.diff;
  const model = useMemo(() => {
    if (!graph || !projection) return [];
    const model: Node<ComponentData>[] = projection.nodes.map((n, i) => ({
      id: n.id,
      selected: view.selected.includes(n.id),
      zIndex: expanded.includes(n.id) ? 0 : 10,
      type: "component",
      position: positions.current[n.id] ?? {
        x: (i % 5) * 280,
        y: Math.floor(i / 5) * 160,
      },
      parentId: projection.nodes.some((p) => p.id === n.parentId)
        ? n.parentId
        : undefined,
      ...(sizes.get(n.id) ?? { width: 240, height: 140 }),
      data: {
        contents: contents.get(n.id) ?? 0,
        component: n,
        description: descriptions.get(n.id),
        expanded: expanded.includes(n.id),
        hasChildren: Object.values(graph.nodes).some(
          (x) => x.parentId === n.id,
        ),
        change:
          mode === "diff"
            ? diff?.nodes[n.id]?.kind
            : taskDiff?.nodes[n.id]?.kind,
        affected:
          mode === "diff" ? diff?.affected[n.id] : taskDiff?.affected[n.id],
        internal: projection.internalCounts[n.id],
        intent:
          mode === "proposals"
            ? workspace?.patch.operations
                .filter((op) => "target" in op && op.target.id === n.id)
                .map((op) =>
                  op.type === "renameNode"
                    ? "rename → " + op.name
                    : op.type === "removeNode"
                      ? "remove proposed"
                      : "instructions",
                )
                .join(" · ")
            : undefined,
      },
    }));
    for (const p of proposedNodes) {
      if (
        p.parent.id !== focus &&
        p.parent.id !== graph.rootId &&
        !model.some((n) => n.id === p.parent.id)
      )
        continue;
      model.push({
        id: p.nodeId,
        type: "component",
        position: positions.current[p.nodeId] ?? {
          x: (model.length % 5) * 280,
          y: Math.floor(model.length / 5) * 160,
        },
        parentId: model.some((n) => n.id === p.parent.id)
          ? p.parent.id
          : undefined,
        width: 240,
        height: 140,
        data: {
          component: {
            id: p.nodeId,
            name: p.name,
            kind: p.kind,
            parentId: p.parent.id,
            key: p.nodeId,
            sources: [],
            exports: [],
            signatureHash: "",
            implementationHash: "",
            textHash: "",
          },
          expanded: false,
          hasChildren: false,
          proposed: true,
        },
      });
    }
    return model.sort((a, b) => {
      const depth = (n: Node) => {
        let d = 0,
          p = n.parentId;
        while (p) {
          d++;
          p = model.find((x) => x.id === p)?.parentId;
          if (d > 20) break;
        }
        return d;
      };
      return depth(a) - depth(b);
    });
  }, [
    graph,
    descriptions,
    contents,
    sizes,
    projection,
    expanded,
    mode,
    diff,
    proposedNodes,
    focus,
    ready,
    workspace?.patch,
    taskDiff,
    view.selected.join("|"),
  ]);
  useEffect(() => {
    setNodes((previous) =>
      model.map((n) => {
        const old = previous.find((p) => p.id === n.id);
        return {
          ...n,
          position: old?.position ?? positions.current[n.id] ?? n.position,
          width: old?.width ?? n.width,
          height: old?.height ?? n.height,
          style: old?.style,
        };
      }),
    );
  }, [model, setNodes]);
  const layoutKey = [
    workspace?.workspaceId,
    proposedNodes.map((n) => n.nodeId).join(","),
    model.map((n) => `${n.id}:${n.width}:${n.height}`).join(","),
    focus,
    expanded.join(","),
    mode,
    search,
    view.showDependencies,
    arrange,
    ready,
  ].join("|");
  useEffect(() => {
    if (!projection || !ready || !worker.current) return;
    const id = ++requestId.current;
    const scope = [workspace?.workspaceId, focus, mode, search].join("|");
    const reset =
      scope !== lastLayout.current.scope ||
      arrange !== lastLayout.current.arrange;
    const childrenOf = (parent?: string): ElkNode[] =>
      model
        .filter((n) => n.parentId === parent)
        .map((n) => ({
          id: n.id,
          width: n.width,
          height: n.height,
          children: childrenOf(n.id),
          layoutOptions: {
            "elk.padding": "[top=100,left=24,bottom=36,right=24]",
          },
        }));
    const elk: ElkNode = {
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "RIGHT",
        "elk.spacing.nodeNode": "45",
        "elk.layered.spacing.nodeNodeBetweenLayers": "90",
        "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      },
      children: childrenOf(),
      edges: projection.edges
        .filter((e) => e.to)
        .map((e) => ({ id: e.id, sources: [e.from], targets: [e.to!] })),
    };
    setLayingOut(true);
    void worker.current
      .layout(elk)
      .then((result) => {
        if (id !== requestId.current) return;
        lastLayout.current = { scope, arrange };
        setLayoutError("");
        const measured = new Map<string, ElkNode>();
        const walk = (n: ElkNode) => {
          measured.set(n.id, n);
          n.children?.forEach(walk);
        };
        walk(result);
        const next = model.map((node) => {
          const box = measured.get(node.id);
          return {
            ...node,
            position:
              reset && restoring.current && positions.current[node.id]
                ? positions.current[node.id]
                : {
                    x: box?.x ?? node.position.x,
                    y: box?.y ?? node.position.y,
                  },
            width: box?.width ?? node.width,
            height: box?.height ?? node.height,
          };
        });
        if (reset) disclosureLayout.current.reset(next);
        const stable = reset
          ? next
          : disclosureLayout.current.layout(next, new Set(expanded));
        setNodes(
          stable.map((node) => {
            positions.current[node.id] = node.position;
            return {
              ...node,
              style: { width: node.width, height: node.height },
            };
          }),
        );
        restoring.current = false;
        if (reset)
          setTimeout(
            () => void fitView({ padding: 0.18, maxZoom: 1, duration: 200 }),
            80,
          );
      })
      .catch((error) => {
        if (id === requestId.current) setLayoutError(String(error));
      })
      .finally(() => {
        if (id === requestId.current) setLayingOut(false);
      });
  }, [layoutKey]);
  const edges: Edge[] = useMemo(() => {
    const list = (projection?.edges ?? []).map((e) => {
      const status =
        mode === "diff"
          ? e.members.map((id) => diff?.edges[id]).find(Boolean)
          : undefined;
      const removing =
        mode === "proposals"
          ? e.members.filter((id) =>
              workspace?.patch.operations.some(
                (op) => op.type === "removeEdge" && op.edgeIds.includes(id),
              ),
            ).length
          : 0;
      const edgeColor = removing
        ? "#c5a570"
        : status === "added"
          ? "#a3d9a5"
          : status === "removed"
            ? "#df8b87"
            : colors[e.kind];
      return {
        id: e.id,
        zIndex: 1,
        interactionWidth: 10,
        source: e.from,
        target: e.to!,
        label:
          hoveredEdge === e.id ||
          e.members.some((id) => view.selected.includes(id))
            ? `${e.kind}${e.count > 1 ? " · " + e.count : ""}${removing ? " · remove " + removing + "/" + e.members.length : ""}`
            : undefined,
        type: "default",
        pathOptions: {
          curvature:
            0.18 +
            projection!.edges
              .filter((other) => other.from === e.from && other.to === e.to)
              .findIndex((other) => other.id === e.id) *
              0.22,
        },
        data: { members: e.members },
        style: {
          stroke: edgeColor,
          strokeWidth: status ? 2.5 : 1.3,
          strokeDasharray:
            removing || e.resolution === "unresolved" || status === "removed"
              ? "6 5"
              : undefined,
        },
        labelStyle: { fill: "#a8b5b3", fontSize: 10 },
        labelBgStyle: { fill: "#171e20", fillOpacity: 0.95 },
        markerEnd: { type: "arrowclosed" as const, color: edgeColor },
      };
    });
    if (mode === "proposals")
      for (const p of workspace?.patch.operations ?? [])
        if (
          p.type === "addEdge" &&
          model.some((n) => n.id === p.from.id) &&
          model.some((n) => n.id === p.to.id)
        )
          list.push({
            id: p.id,
            zIndex: 1,
            interactionWidth: 10,
            source: p.from.id,
            target: p.to.id,
            label: p.relationship + " · proposed",
            type: "default",
            pathOptions: { curvature: 0.2 },
            data: { members: [] },
            style: {
              stroke: "#c5a570",
              strokeWidth: 2,
              strokeDasharray: "7 5",
            },
            labelStyle: { fill: "#c5a570", fontSize: 10 },
            labelBgStyle: { fill: "#171e20", fillOpacity: 0.95 },
            markerEnd: { type: "arrowclosed", color: "#c5a570" },
          });
    return list;
  }, [
    projection,
    mode,
    diff,
    workspace?.patch,
    model,
    hoveredEdge,
    view.selected,
  ]);
  if (!workspace) return null;
  return (
    <div className="canvas-wrap">
      <div className="canvas-toolbar">
        <span className="live-indicator" />
        {mode === "diff"
          ? "Review architecture"
          : mode === "proposals"
            ? "Draft change plan"
            : focus
              ? graph?.nodes[focus]?.name
              : "Code map"}
        <span className="canvas-count">
          {projection?.nodes.length} components · {projection?.edges.length}{" "}
          connections
        </span>
        <label className="move-toggle">
          <input
            type="checkbox"
            checked={moveComponents}
            onChange={(event) => setMoveComponents(event.target.checked)}
          />
          Move components
        </label>
        <button onClick={() => setArrange((x) => x + 1)}>⌘ Arrange</button>
      </div>
      {layingOut && (
        <div className="layout-loading" role="status">
          <LoadingText>Arranging map</LoadingText>
        </div>
      )}
      {layoutError && (
        <div className="canvas-error">
          Layout unavailable. Enable Move components to arrange them.
        </div>
      )}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(e, n) =>
          set({
            selected:
              e.metaKey || e.shiftKey
                ? view.selected.includes(n.id)
                  ? view.selected.filter((id) => id !== n.id)
                  : [...view.selected, n.id]
                : [n.id],
            sourceRange: undefined,
          })
        }
        onNodeDoubleClick={(_e, n) =>
          n.data.hasChildren && set({ focus: n.id, search: "" })
        }
        onEdgeClick={(_e, e) => onInspectEdge(e.id)}
        onEdgeMouseEnter={(_event, edge) => setHoveredEdge(edge.id)}
        onEdgeMouseLeave={() => setHoveredEdge(undefined)}
        onConnect={onAddEdge}
        onNodeDragStop={(_e, n) => {
          positions.current[n.id] = n.position;
          disclosureLayout.current.move(n.id, n.position);
          void api("layouts", positions.current, "PUT");
        }}
        panOnDrag
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        zoomActivationKeyCode={["Meta", "Control"]}
        zoomOnDoubleClick={false}
        selectionOnDrag={false}
        nodeDragThreshold={8}
        minZoom={0.15}
        maxZoom={2}
        elevateEdgesOnSelect={false}
        nodesDraggable={moveComponents}
        nodesConnectable={mode === "proposals"}
        deleteKeyCode={null}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          color="#36413f"
          gap={24}
          size={1}
        />
        <Controls showInteractive={false} />
        <div
          className="map-overview nopan nowheel"
          onPointerDownCapture={(event) => {
            overviewStart.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerUpCapture={(event) => {
            const start = overviewStart.current;
            overviewStart.current = undefined;
            if (
              !start ||
              Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4
            )
              return;
            const svg = event.currentTarget.querySelector("svg");
            const matrix = svg?.getScreenCTM();
            if (!svg || !matrix) return;
            const pointer = svg.createSVGPoint();
            pointer.x = event.clientX;
            pointer.y = event.clientY;
            const point = pointer.matrixTransform(matrix.inverse());
            void setCenter(point.x, point.y, {
              zoom: getZoom(),
              duration: 150,
            });
          }}
        >
          <MiniMap
            className="nopan nowheel"
            pannable
            zoomable
            maskStrokeColor="#b8dcc6"
            maskStrokeWidth={2}
            style={{ width: 145, height: 100 }}
            ariaLabel="Map overview: click to center, drag to pan, scroll to zoom"
            nodeColor={(node) => (node.selected ? "#b8dcc6" : "#45665b")}
            maskColor="#101617a0"
          />
        </div>
      </ReactFlow>
      {projection?.hidden ? (
        <div className="projection-limit">
          {projection.hidden} more components. Search or enter a module to
          narrow the view.
        </div>
      ) : null}
      <div className="canvas-legend">
        <span>— imports</span>
        <span className="legend-call">— calls</span>
        <span className="legend-inherit">— inheritance</span>
        {mode === "proposals" && (
          <span className="legend-proposed">┄ proposed</span>
        )}
      </div>
    </div>
  );
}

export function Canvas(props: {
  onAddEdge: (c: Connection) => void;
  onInspectEdge: (id: string) => void;
}) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
