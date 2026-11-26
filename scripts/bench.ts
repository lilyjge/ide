import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SnapshotStore } from "../apps/server/src/repository.ts";
import { TypeScriptAnalyzer } from "@arch/analyzer-typescript";
import { projectGraph } from "@arch/core";
import ELK from "elkjs/lib/elk.bundled.js";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-bench-"));
const repo = path.join(root, "repo");
await fs.mkdir(path.join(repo, "src"), { recursive: true });
await fs.writeFile(
  path.join(repo, "tsconfig.json"),
  JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
    },
    include: ["src"],
  }),
);
for (let i = 0; i < 500; i++) {
  const methods = Array.from(
    { length: 96 },
    (_, j) => `  method${j}(value: number): number { return value + ${j}; }`,
  ).join("\n");
  await fs.writeFile(
    path.join(repo, `src/component-${i}.ts`),
    `${i ? `import { Component${i - 1} } from './component-${i - 1}';\n` : ""}export class Component${i} {\n${methods}\n${i ? `  previous() { return new Component${i - 1}().method0(1); }` : "  previous() { return 0; }"}\n}\n`,
  );
}
const store = new SnapshotStore(path.join(root, "data")),
  analyzer = new TypeScriptAnalyzer();
try {
  let t = performance.now();
  const snapshot = await store.capture(repo, "tsconfig.json"),
    g = analyzer.analyze(repo, snapshot, "bench");
  const cold = performance.now() - t,
    warm: number[] = [],
    captures: number[] = [],
    analyses: number[] = [];
  for (let i = 0; i < 10; i++) {
    await fs.appendFile(
      path.join(repo, "src/component-499.ts"),
      `\n// edit ${i}`,
    );
    t = performance.now();
    const s = await store.capture(repo, "tsconfig.json");
    captures.push(performance.now() - t);
    const analysisStart = performance.now();
    analyzer.analyze(repo, s, "bench", i + 2);
    analyses.push(performance.now() - analysisStart);
    warm.push(performance.now() - t);
  }
  t = performance.now();
  const projection = projectGraph(g, {
    expanded: [
      ...Object.values(g.nodes)
        .filter((n) => n.kind === "module")
        .map((n) => n.id),
    ],
    limit: 200,
  });
  const elk = new ELK();
  await elk.layout({
    id: "root",
    layoutOptions: { "elk.algorithm": "layered" },
    children: projection.nodes.map((n) => ({
      id: n.id,
      width: 240,
      height: 140,
    })),
    edges: projection.edges.map((e) => ({
      id: e.id,
      sources: [e.from],
      targets: [e.to!],
    })),
  });
  const layout = performance.now() - t;
  warm.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpu: os.cpus()[0].model,
        files: 500,
        lines: 50000,
        nodes: Object.keys(g.nodes).length,
        coldMs: Math.round(cold),
        warmP95Ms: Math.round(warm[Math.ceil(warm.length * 0.95) - 1]),
        projectionAndLayoutMs: Math.round(layout),
        visibleNodes: projection.nodes.length,
        meanSnapshotMs: Math.round(
          captures.reduce((a, b) => a + b) / captures.length,
        ),
        meanAnalysisMs: Math.round(
          analyses.reduce((a, b) => a + b) / analyses.length,
        ),
      },
      null,
      2,
    ),
  );
} finally {
  analyzer.dispose();
  await fs.rm(root, { recursive: true, force: true });
}
