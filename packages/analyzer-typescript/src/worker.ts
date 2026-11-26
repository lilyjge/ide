import { parentPort } from "node:worker_threads";
import { TypeScriptAnalyzer } from "./index.ts";
const analyzer = new TypeScriptAnalyzer();
parentPort!.on("message", ({ id, root, snapshot, workspaceId, revision }) => {
  try {
    parentPort!.postMessage({
      id,
      graph: analyzer.analyze(root, snapshot, workspaceId, revision),
    });
  } catch (error) {
    parentPort!.postMessage({ id, error: String(error) });
  }
});
