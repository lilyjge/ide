import { Worker } from "node:worker_threads";
import { hash, type CodeGraphSnapshot, type SourceSnapshot } from "@arch/core";
export class AnalysisWorker {
  private worker?: Worker;
  private closed = false;
  private serial = 0;
  private cached?: { key: string; graph: CodeGraphSnapshot };
  private pending = new Map<
    number,
    { resolve: (g: CodeGraphSnapshot) => void; reject: (e: Error) => void }
  >();
  private getWorker() {
    if (this.closed) throw new Error("Analyzer closed");
    if (this.worker) return this.worker;
    const heapMb = Number(process.env.ARCH_ANALYSIS_HEAP_MB ?? 8192);
    if (!Number.isSafeInteger(heapMb) || heapMb < 128)
      throw new Error(
        "ARCH_ANALYSIS_HEAP_MB must be an integer of at least 128",
      );
    const worker = new Worker(
      new URL(
        "../../../packages/analyzer-typescript/src/worker-entry.mjs",
        import.meta.url,
      ),
      { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: heapMb } },
    );
    this.worker = worker;
    worker.on("message", ({ id, graph, error, stack }) => {
      const p = this.pending.get(id);
      this.pending.delete(id);
      if (error) {
        const failure = new Error(error);
        if (stack) failure.stack = stack;
        p?.reject(failure);
      } else p?.resolve(graph);
    });
    const failed = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.cached = undefined;
      for (const p of this.pending.values()) p.reject(error);
      this.pending.clear();
    };
    worker.on("exit", (code) =>
      failed(
        new Error(
          "Analysis worker exited: " + code + ". Retry to restart analysis.",
        ),
      ),
    );
    worker.on("error", (error) =>
      failed(
        (error as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY"
          ? new Error(
              `Analysis exceeded its ${heapMb} MiB memory budget. Increase ARCH_ANALYSIS_HEAP_MB and retry.`,
            )
          : error,
      ),
    );
    return worker;
  }
  analyze(
    root: string,
    snapshot: SourceSnapshot,
    workspaceId: string,
    revision: number,
  ) {
    if (this.closed) throw new Error("Analyzer closed");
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
    const worker = this.getWorker();
    const id = ++this.serial;
    return new Promise<CodeGraphSnapshot>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (graph) => {
          this.cached = { key, graph };
          resolve(graph);
        },
        reject,
      });
      worker.postMessage({ id, root, snapshot, workspaceId, revision });
    });
  }
  async close() {
    this.closed = true;
    for (const p of this.pending.values())
      p.reject(new Error("Analyzer closed"));
    this.pending.clear();
    await this.worker?.terminate();
  }
}
