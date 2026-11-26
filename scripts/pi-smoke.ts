import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Workspace } from "../apps/server/src/workspace.ts";
import { git } from "../apps/server/src/repository.ts";
if (process.env.ARCH_RUN_LIVE_PI !== "1")
  throw new Error(
    "Set ARCH_RUN_LIVE_PI=1 to explicitly authorize a real-provider run against the disposable fixture.",
  );
const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-live-pi-")),
  repo = path.join(root, "repo");
await fs.cp(path.resolve("fixtures/retrieval"), repo, { recursive: true });
await git(repo, ["init"]);
await git(repo, ["add", "."]);
await git(repo, [
  "-c",
  "user.name=Smoke Test",
  "-c",
  "user.email=smoke@localhost",
  "commit",
  "-m",
  "baseline",
]);
const workspace = new Workspace(path.join(root, "workspace"));
try {
  await workspace.open(repo);
  const s = workspace.require(),
    parent = Object.values(s.graph.nodes).find(
      (n) => n.name === "services" && n.kind === "module",
    )!,
    service = Object.values(s.graph.nodes).find(
      (n) => n.name === "RetrievalService",
    )!,
    proposed = "proposed:smoke-cache";
  await workspace.updatePatch({
    ...s.patch,
    revision: s.patch.revision + 1,
    operations: [
      {
        id: "cache",
        type: "addNode",
        nodeId: proposed,
        kind: "class",
        name: "CacheService",
        parent: { id: parent.id },
        intendedFile: "src/services/cache-service.ts",
      },
      {
        id: "calls",
        type: "addEdge",
        from: { id: service.id },
        to: { id: proposed, proposed: true },
        relationship: "calls",
      },
    ],
    instructions:
      "Cache retrieval results by normalized query. Expose invalidation. Preserve the existing query history and empty-query behavior.",
  });
  const task = await workspace.start({
    mode: "implement",
    prompt:
      "Implement the proposed CacheService. Use architecture to inspect the relevant symbols first. Expose RetrievalService.invalidate(query?: string). Keep the fixture compatible with Node.js native TypeScript type stripping (no parameter properties or enum syntax). Read files before editing. You have no shell tool; the smoke harness will run the existing tests.",
    selectedIds: [service.id],
    shellTrusted: false,
    provider: process.env.ARCH_PI_PROVIDER,
    model: process.env.ARCH_PI_MODEL,
  });
  const end = Date.now() + 180000;
  while (task.status === "running") {
    if (Date.now() > end) {
      await workspace.cancel();
      throw new Error("Real-provider smoke timed out");
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (task.status !== "completed") throw new Error(task.error ?? task.status);
  if (
    !task.reconciliation?.results.every(
      (r) => r.status === "present" || r.status === "already-satisfied",
    )
  )
    throw new Error(
      "Pi completed but the requested structure could not be confirmed",
    );
  const exec = promisify(execFile);
  await exec(process.execPath, [
    "--experimental-strip-types",
    "--test",
    path.join(repo, "src/services/retrieval.test.ts"),
  ]);
  console.log(
    "Real-provider smoke passed: Pi implementation, graph update, task diff, reconciliation, and fixture tests.",
  );
} finally {
  await workspace.close();
  await fs.rm(root, { recursive: true, force: true });
}
