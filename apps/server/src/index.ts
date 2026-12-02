import Fastify from "fastify";
import type { ServerResponse } from "node:http";
import { createServer as createViteServer } from "vite";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { promises as fs } from "node:fs";
import { git } from "./repository.ts";
import { randomBytes } from "node:crypto";
import { Type } from "typebox";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { configuredModel } from "@arch/pi-adapter";
import { Workspace } from "./workspace.ts";
import {
  CodeGraphSnapshotSchema,
  PatchSchema,
  TaskRequestSchema,
  AnchorSchema,
} from "../../../packages/core/src/schemas.ts";
import {
  encodeDiff,
  type ArchitecturePatch,
  type SourceAnchor,
} from "@arch/core";
export async function createApp(
  options: {
    dataDir?: string;
    testAgent?: boolean;
    staticFiles?: boolean;
  } = {},
) {
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  const streams = new Set<ServerResponse>();
  const workspace = new Workspace(
    options.dataDir ??
      process.env.ARCH_DATA_DIR ??
      path.join(os.homedir(), ".local/share/stratum"),
    options.testAgent ?? process.env.ARCH_TEST_AGENT === "1",
  );
  const token = randomBytes(32).toString("hex");
  app.addHook("onRequest", async (req, reply) => {
    const host = req.headers.host ?? "";
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) {
      reply.code(403);
      throw new Error("Only loopback hosts are accepted");
    }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}`) {
      reply.code(403);
      throw new Error("Origin is not authorized");
    }
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("X-Frame-Options", "DENY");
    if (req.url.startsWith("/api/") && !req.url.startsWith("/api/bootstrap")) {
      if (
        req.headers.cookie
          ?.split(";")
          .map((c) => c.trim())
          .includes("arch_session=" + token) !== true
      ) {
        reply.code(401);
        throw new Error("Reload the application to establish a local session");
      }
      if (
        !["GET", "HEAD"].includes(req.method) &&
        req.headers["x-arch-token"] !== token
      ) {
        reply.code(403);
        throw new Error("Missing request token");
      }
    }
  });
  app.setErrorHandler((error, req, reply) => {
    reply
      .code(
        (error as { statusCode?: number }).statusCode ??
          (reply.statusCode >= 400 ? reply.statusCode : 400),
      )
      .send({ error: error instanceof Error ? error.message : String(error) });
  });
  app.get("/api/bootstrap", async (req, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header(
        "Set-Cookie",
        `arch_session=${token}; HttpOnly; SameSite=Strict; Path=/`,
      );
    return {
      token,
      demoPath: fileURLToPath(
        new URL("../../../fixtures/retrieval", import.meta.url),
      ),
      testAgent: workspace.testAgent,
    };
  });
  app.post("/api/demo", async () => {
    const demo = path.join(workspace.dataDir, "demo-retrieval");
    await fs.mkdir(workspace.dataDir, { recursive: true });
    try {
      await fs.access(demo);
    } catch {
      await fs.cp(
        fileURLToPath(new URL("../../../fixtures/retrieval", import.meta.url)),
        demo,
        { recursive: true },
      );
      await git(demo, ["init"]);
      await git(demo, ["add", "."]);
      await git(demo, [
        "-c",
        "user.name=Stratum Demo",
        "-c",
        "user.email=demo@localhost",
        "commit",
        "-m",
        "Initial retrieval application",
      ]);
    }
    return workspace.open(demo);
  });
  app.get("/api/state", async () => ({
    state: workspace.publicState(),
    layouts: workspace.getLayouts(),
  }));
  app.get<{ Querystring: { before?: string; after?: string } }>(
    "/api/commits",
    {
      schema: {
        querystring: Type.Object({
          before: Type.Optional(Type.String()),
          after: Type.Optional(Type.String()),
        }),
      },
    },
    async (req) =>
      workspace.commits([req.query.before ?? "", req.query.after ?? ""]),
  );
  app.get("/api/branches", async () => workspace.branches());
  app.post<{ Body: { branch: string } }>(
    "/api/branches/switch",
    {
      schema: { body: Type.Object({ branch: Type.String({ minLength: 1 }) }) },
    },
    async (req) => workspace.switchBranch(req.body.branch),
  );
  app.get<{ Querystring: { q?: string } }>("/api/search", async (req) =>
    workspace.search(req.query.q ?? ""),
  );
  app.get(
    "/api/graph",
    { schema: { response: { 200: CodeGraphSnapshotSchema } } },
    async () => workspace.require().graph,
  );
  app.get<{ Params: { id: string } }>("/api/tasks/:id/diff", async (req) =>
    workspace.taskDiff(req.params.id).then(encodeDiff),
  );
  app.get<{ Params: { id: string } }>("/api/nodes/:id", async (req, reply) => {
    const g = workspace.require().graph;
    const node = g.nodes[req.params.id];
    if (!node) return reply.code(404).send({ error: "Component not found" });
    return {
      revision: g.revision,
      completeness: g.completeness,
      node,
      relationships: Object.values(g.edges).filter(
        (e) =>
          e.kind !== "contains" && (e.from === node.id || e.to === node.id),
      ),
    };
  });
  app.post<{ Body: { path: string; configPath?: string; inferred?: boolean } }>(
    "/api/open",
    {
      schema: {
        body: Type.Object({
          path: Type.String({ minLength: 1 }),
          configPath: Type.Optional(Type.String()),
          inferred: Type.Optional(Type.Boolean()),
        }),
      },
    },
    async (req) =>
      workspace.open(req.body.path, req.body.configPath, req.body.inferred),
  );
  app.post("/api/refresh", async () => {
    await workspace.refresh();
    return { ok: true };
  });
  app.post<{ Body: SourceAnchor }>(
    "/api/source",
    { schema: { body: AnchorSchema } },
    async (req) => workspace.source(req.body),
  );
  app.post<{ Body: { before: string; after: string } }>(
    "/api/compare",
    {
      schema: {
        body: Type.Object({
          before: Type.String({ minLength: 1 }),
          after: Type.String({ minLength: 1 }),
        }),
      },
    },
    async (req) =>
      encodeDiff(await workspace.compare(req.body.before, req.body.after)),
  );
  app.put<{ Body: ArchitecturePatch }>(
    "/api/patch",
    { schema: { body: PatchSchema } },
    async (req) => workspace.updatePatch(req.body),
  );
  app.put<{ Body: Record<string, unknown> }>(
    "/api/layouts",
    { schema: { body: Type.Record(Type.String(), Type.Unknown()) } },
    async (req) => {
      await workspace.setLayouts(req.body);
      return { ok: true };
    },
  );
  app.post<{ Body: Parameters<Workspace["start"]>[0] }>(
    "/api/tasks",
    { schema: { body: TaskRequestSchema } },
    async (req, reply) => {
      const task = await workspace.start(req.body);
      reply.code(202);
      return task;
    },
  );
  app.post<{ Body: Parameters<Workspace["start"]>[0] }>(
    "/api/followups",
    { schema: { body: TaskRequestSchema } },
    async (req, reply) => {
      reply.code(202);
      return workspace.enqueue(req.body);
    },
  );
  app.post("/api/cancel", async () => {
    await workspace.cancel();
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/tasks/:id/review", async (req) => {
    await workspace.review(req.params.id);
    return { ok: true };
  });
  app.get("/api/models", async () => {
    if (workspace.testAgent)
      return {
        models: [
          {
            provider: "test",
            id: "deterministic-fixture",
            name: "Deterministic test agent",
          },
        ],
      };
    const runtime = await ModelRuntime.create();
    return {
      configured: await configuredModel(workspace.state?.root),
      models: runtime
        .getModels()
        .map((m) => ({ provider: m.provider, id: m.id, name: m.name })),
    };
  });
  app.post<{ Body: { provider: string; key: string } }>(
    "/api/credentials",
    {
      schema: {
        body: Type.Object({
          provider: Type.String({ minLength: 1 }),
          key: Type.String({ minLength: 1 }),
        }),
      },
    },
    async (req) => {
      workspace.setApiKey(req.body.provider, req.body.key);
      return { ok: true };
    },
  );
  app.get("/api/events", async (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const unsub = workspace.subscribe(
      (e) =>
        reply.raw.write(`id: ${e.sequence}\ndata: ${JSON.stringify(e)}\n\n`),
      Number(req.headers["last-event-id"]) || undefined,
    );
    const keepalive = setInterval(
      () => reply.raw.write(": heartbeat\n\n"),
      15000,
    );
    streams.add(reply.raw);
    req.raw.on("close", () => {
      streams.delete(reply.raw);
      clearInterval(keepalive);
      unsub();
    });
  });
  let vite: Awaited<ReturnType<typeof createViteServer>> | undefined;
  if (options.staticFiles !== false) {
    if (process.env.NODE_ENV === "production") {
      await app.register(fastifyStatic, {
        root: fileURLToPath(new URL("../../../dist/web", import.meta.url)),
        wildcard: false,
      });
      app.setNotFoundHandler((req, reply) =>
        req.url.startsWith("/api/")
          ? reply.code(404).send({ error: "Unknown API endpoint" })
          : reply.sendFile("index.html"),
      );
    } else {
      vite = await createViteServer({
        configFile: fileURLToPath(
          new URL("../../web/vite.config.ts", import.meta.url),
        ),
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.setNotFoundHandler(async (req, reply) => {
        if (req.url.startsWith("/api/"))
          return reply.code(404).send({ error: "Unknown API endpoint" });
        reply.hijack();
        vite!.middlewares(req.raw, reply.raw, () => {
          reply.raw.statusCode = 404;
          reply.raw.end("Not found");
        });
      });
    }
  }
  app.addHook("preClose", async () => {
    for (const stream of streams) stream.end();
    await vite?.close();
  });
  app.addHook("onClose", async () => {
    await workspace.close();
  });
  return { app, workspace, token };
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { app } = await createApp();
  const port = Number(process.env.ARCH_PORT ?? 4317);
  await app.listen({ host: "127.0.0.1", port });
  console.log(`Stratum is ready at http://127.0.0.1:${port}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => void app.close().then(() => process.exit(0)));
}
