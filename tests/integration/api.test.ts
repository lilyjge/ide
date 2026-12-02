import { it, expect } from "vitest";
import { createApp } from "../../apps/server/src/index.ts";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
it("requires local origin, session and request token; validates operation shapes", async () => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-api-"));
  const { app } = await createApp({
    dataDir: data,
    testAgent: true,
    staticFiles: false,
  });
  try {
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/state",
          headers: { host: "evil.example" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/state",
          headers: { host: "localhost" },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/bootstrap",
          headers: { host: "localhost", origin: "https://evil.example" },
        })
      ).statusCode,
    ).toBe(403);
    const bootstrap = await app.inject({
        url: "/api/bootstrap",
        headers: { host: "localhost" },
      }),
      token = bootstrap.json().token,
      cookie = bootstrap.headers["set-cookie"]!.toString().split(";")[0];
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/refresh",
          headers: { host: "localhost", cookie },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/patch",
          headers: { host: "localhost", cookie, "x-arch-token": token },
          payload: { schemaVersion: 1, operations: [{ type: "arbitrary" }] },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          url: "/api/state",
          headers: { host: "localhost", cookie },
        })
      ).json().state,
    ).toBe(null);
  } finally {
    await app.close();
    await fs.rm(data, { recursive: true, force: true });
  }
});

it("serves compact comparisons that restore browsable historical and working source", async () => {
  const { git } = await import("../../apps/server/src/repository.ts");
  const { decodeDiff } = await import("@arch/core");
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "stratum-compare-api-"),
  );
  const repo = path.join(directory, "repo");
  await fs.cp(path.resolve("fixtures/retrieval"), repo, { recursive: true });
  await git(repo, ["init"]);
  await git(repo, ["add", "."]);
  await git(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@local",
    "commit",
    "-m",
    "baseline",
  ]);
  const { app, workspace } = await createApp({
    dataDir: path.join(directory, "data"),
    staticFiles: false,
    testAgent: true,
  });
  try {
    await workspace.open(repo);
    const filename = path.join(repo, "src/index.ts");
    const original = await fs.readFile(filename, "utf8");
    await fs.appendFile(
      filename,
      "\nexport function addedForReview() { return 42; }\n",
    );
    const bootstrap = await app.inject({
      url: "/api/bootstrap",
      headers: { host: "localhost" },
    });
    const headers = {
      host: "localhost",
      cookie: bootstrap.headers["set-cookie"]!.toString().split(";")[0],
      "x-arch-token": bootstrap.json().token,
    };
    const response = await app.inject({
      method: "POST",
      url: "/api/compare",
      headers,
      payload: { before: "HEAD", after: "WORKTREE" },
    });
    expect(response.statusCode, response.body).toBe(200);
    const transfer = response.json();
    expect(transfer.format).toBe("stratum.diff/1");
    expect(transfer).not.toHaveProperty("graph");
    const diff = decodeDiff(transfer);
    expect(
      Object.values(diff.graph.nodes).some((n) => n.name === "addedForReview"),
    ).toBe(true);
    const file = diff.files!.find((f) => f.path === "src/index.ts")!;
    const before = await app.inject({
      method: "POST",
      url: "/api/source",
      headers,
      payload: file.before,
    });
    const after = await app.inject({
      method: "POST",
      url: "/api/source",
      headers,
      payload: file.after,
    });
    expect(before.json().content).toBe(original);
    expect(after.json().content).toContain("addedForReview");
  } finally {
    await app.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
