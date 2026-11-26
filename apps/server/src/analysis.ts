import { Worker } from "node:worker_threads";
import { hash, type CodeGraphSnapshot, type SourceSnapshot } from "@arch/core";
export class AnalysisWorker {
  private worker: Worker;
  private serial = 0;
  private cached?: { key: string; graph: CodeGraphSnapshot };
  private pending = new Map<
    number,
    { resolve: (g: CodeGraphSnapshot) => void; reject: (e: Error) => void }
  >();
  constructor() {
    this.worker = new Worker(
      new URL(
        "../../../packages/analyzer-typescript/src/worker-entry.mjs",
        import.meta.url,
      ),
      { execArgv: [] },
    );
    this.worker.on("message", ({ id, graph, error }) => {
      const p = this.pending.get(id);
      this.pending.delete(id);
      if (error) p?.reject(new Error(error));
      else p?.resolve(graph);
    });
    this.worker.on("exit", (code) => {
      for (const p of this.pending.values())
        p.reject(new Error("Analysis worker exited: " + code));
      this.pending.clear();
    });
    this.worker.on("error", (e) => {
      for (const p of this.pending.values()) p.reject(e);
      this.pending.clear();
    });
  }
  analyze(
    root: string,
    snapshot: SourceSnapshot,
    workspaceId: string,
    revision: number,
  ) {
    const key = hash(
      root +
        workspaceId +
        snapshot.configPath +
        snapshot.dependencyFingerprint +
        JSON.stringify(
          Object.entries(snapshot.files).map(([p, f]) => [p, f.hash]),
        ) +
        JSON.stringify(snapshot.warnings),
    );
    if (this.cached?.key === key)
      return Promise.resolve({ ...this.cached.graph, revision });
    const id = ++this.serial;
    return new Promise<CodeGraphSnapshot>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (graph) => {
          this.cached = { key, graph };
          resolve(graph);
        },
        reject,
      });
      this.worker.postMessage({ id, root, snapshot, workspaceId, revision });
    });
  }
  async close() {
    for (const p of this.pending.values())
      p.reject(new Error("Analyzer closed"));
    this.pending.clear();
    await this.worker.terminate();
  }
}
