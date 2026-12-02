import { parentPort } from "node:worker_threads";
import { TypeScriptAnalyzer } from "./index.ts";
let analyzer = new TypeScriptAnalyzer();
parentPort!.on("message", ({ id, root, snapshot, workspaceId, revision }) => {
  try {
    parentPort!.postMessage({
      id,
      graph: analyzer.analyze(root, snapshot, workspaceId, revision),
    });
  } catch (error) {
    // Failed compiler state must not poison later refreshes or comparisons.
    try {
      analyzer.dispose();
    } catch {}
    analyzer = new TypeScriptAnalyzer();
    parentPort!.postMessage({
      id,
      error: String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }
});
