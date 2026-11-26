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
