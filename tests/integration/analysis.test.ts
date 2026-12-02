import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import type { CodeGraphSnapshot, SourceSnapshot } from "@arch/core";

const { workers } = vi.hoisted(() => ({ workers: [] as unknown[] }));
vi.mock("node:worker_threads", () => ({
  Worker: class extends EventEmitter {
    postMessage = vi.fn();
    terminate = vi.fn(async () => {
      this.emit("exit", 1);
      return 1;
    });
    constructor(
      public url: URL,
      public options: unknown,
    ) {
      super();
      workers.push(this);
    }
  },
}));
import { AnalysisWorker } from "../../apps/server/src/analysis.ts";
import { Worker } from "node:worker_threads";
const snapshot = {
  id: "snapshot",
  files: {},
  dependencyFingerprint: "deps",
  warnings: [],
} as unknown as SourceSnapshot;
const graph = { revision: 1, nodes: {} } as CodeGraphSnapshot;
afterEach(() => {
  workers.length = 0;
  vi.unstubAllEnvs();
});

it("rejects interrupted requests and starts a fresh worker after a memory failure", async () => {
  vi.stubEnv("ARCH_ANALYSIS_HEAP_MB", "4096");
  const analysis = new AnalysisWorker();
  try {
    const first = analysis.analyze("/repo", snapshot, "workspace", 1);
    const second = analysis.analyze("/repo", snapshot, "workspace", 2);
    const failures = [
      expect(first).rejects.toThrow("4096 MiB"),
      expect(second).rejects.toThrow("ARCH_ANALYSIS_HEAP_MB"),
    ];
    const original = workers[0] as Worker;
    original.emit(
      "error",
      Object.assign(new Error("heap"), { code: "ERR_WORKER_OUT_OF_MEMORY" }),
    );
    await Promise.all(failures);
    const retry = analysis.analyze("/repo", snapshot, "workspace", 3);
    expect(workers).toHaveLength(2);
    const replacement = workers[1] as Worker;
    // A late exit from the failed worker must not cancel its replacement.
    original.emit("exit", 1);
    replacement.emit("message", { id: 3, graph });
    await expect(retry).resolves.toEqual(graph);
  } finally {
    await analysis.close();
  }
});

it("rejects analysis after close even when the previous graph was cached", async () => {
  const analysis = new AnalysisWorker();
  const result = analysis.analyze("/repo", snapshot, "workspace", 1);
  (workers[0] as Worker).emit("message", { id: 1, graph });
  await result;
  await analysis.close();
  expect(() => analysis.analyze("/repo", snapshot, "workspace", 2)).toThrow(
    "Analyzer closed",
  );
});
