import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { SourceSnapshot, FileRecord } from "@arch/core";
const exec = promisify(execFile);
export const digest = (x: string | Buffer) =>
  createHash("sha256").update(x).digest("hex");
export async function git(root: string, args: string[]): Promise<string> {
  return (
    await exec(
      "git",
      [
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-C",
        root,
        ...args,
      ],
      {
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    )
  ).stdout;
}
async function gitBlobs(
  root: string,
  ids: string[],
): Promise<Map<string, Buffer>> {
  if (!ids.length) return new Map();
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn(
      "git",
      ["--no-optional-locks", "-C", root, "cat-file", "--batch"],
      {
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const chunks: Buffer[] = [];
    let total = 0,
      stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 210 * 1024 * 1024) {
        child.kill();
        reject(new Error("Historical snapshot exceeds 200 MiB"));
      } else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString().slice(0, 1000);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(chunks))
        : reject(new Error(stderr || "Git object read failed")),
    );
    child.stdin.on("error", reject);
    child.stdin.end(ids.join("\n") + "\n");
  });
  const result = new Map<string, Buffer>();
  let offset = 0;
  for (const expected of ids) {
    const newline = bytes.indexOf(10, offset);
    if (newline < 0) throw new Error("Incomplete Git object header");
    const [id, kind, sizeText] = bytes
        .subarray(offset, newline)
        .toString()
        .split(" "),
      size = Number(sizeText);
    if (
      id !== expected ||
      kind !== "blob" ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > 20 * 1024 * 1024
    )
      throw new Error("Unsupported or oversized historical object");
    offset = newline + 1;
    if (offset + size > bytes.length) throw new Error("Incomplete Git blob");
    result.set(id, bytes.subarray(offset, offset + size));
    offset += size + 1;
  }
  return result;
}
export async function maybeGit(root: string, args: string[]) {
  try {
    return await git(root, args);
  } catch {
    return "";
  }
}
export async function repositoryRoot(input: string) {
  const canonical = await fs.realpath(path.resolve(input));
  if (!(await fs.stat(canonical)).isDirectory())
    throw new Error("Choose a directory");
  return (
    (await maybeGit(canonical, ["rev-parse", "--show-toplevel"])).trim() ||
    canonical
  );
}
const ignored = (p: string) =>
  p
    .split("/")
    .some((v) =>
      [
        ".git",
        "node_modules",
        "dist",
        "build",
        "coverage",
        ".next",
        ".arch-data",
      ].includes(v),
    );
async function walk(root: string, dir = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(path.join(root, dir), {
    withFileTypes: true,
  })) {
    const p = path.posix.join(dir, e.name);
    if (ignored(p)) continue;
    if (e.isDirectory()) out.push(...(await walk(root, p)));
    else if (e.isFile()) out.push(p);
  }
  return out;
}
export async function listFiles(root: string) {
  const isGit = !!(await maybeGit(root, ["rev-parse", "--git-dir"])).trim();
  return isGit
    ? (
        await git(root, [
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
        ])
      )
        .split("\0")
        .filter(Boolean)
        .filter((p) => !ignored(p))
    : [...(await walk(root))];
}
// Snapshots cover the selected app and shared workspace source, not unrelated apps
// or asset/data archives. Apply the same rule to working and historical states.
export { snapshotIncludes } from "@arch/core/paths";
import { snapshotIncludes } from "@arch/core/paths";
export async function discoverConfigs(root: string) {
  return (await listFiles(root))
    .filter((f) => /(^|\/)tsconfig(?:\.[^/]*)?\.json$/.test(f))
    .sort();
}
export { safePath } from "@arch/core/paths";
import { safePath } from "@arch/core/paths";
export async function atomicJson(filename: string, value: unknown) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temp = filename + "." + randomUUID() + ".tmp";
  await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(temp, filename);
}
export class SnapshotStore {
  constructor(public directory: string) {}
  async save(snapshot: SourceSnapshot) {
    await fs.mkdir(path.join(this.directory, "blobs"), { recursive: true });
    const files: SourceSnapshot["files"] = {};
    for (const [p, file] of Object.entries(snapshot.files)) {
      try {
        await fs.writeFile(
          path.join(this.directory, "blobs", file.hash + ".json"),
          JSON.stringify({ content: file.content, binary: file.binary }),
          { flag: "wx", mode: 0o600 },
        );
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      files[p] = { hash: file.hash, mode: file.mode, content: "" };
    }
    await atomicJson(
      path.join(this.directory, "snapshots", snapshot.id + ".json"),
      { ...snapshot, files, blobFormat: 1 },
    );
    return snapshot;
  }
  async get(id: string): Promise<SourceSnapshot> {
    if (!/^[a-f0-9-]+$/.test(id)) throw new Error("Invalid snapshot ID");
    const snapshot = JSON.parse(
      await fs.readFile(
        path.join(this.directory, "snapshots", id + ".json"),
        "utf8",
      ),
    );
    if (snapshot.blobFormat === 1)
      for (const file of Object.values(snapshot.files) as FileRecord[]) {
        if (!/^[a-f0-9]{64}$/.test(file.hash))
          throw new Error("Invalid source blob");
        Object.assign(
          file,
          JSON.parse(
            await fs.readFile(
              path.join(this.directory, "blobs", file.hash + ".json"),
              "utf8",
            ),
          ),
        );
        if (
          digest(
            file.binary ? Buffer.from(file.binary, "base64") : file.content,
          ) !== file.hash
        )
          throw new Error("Snapshot blob checksum failed");
      }
    return snapshot;
  }
  async file(id: string, filename: string): Promise<FileRecord> {
    if (!/^[a-f0-9-]+$/.test(id)) throw new Error("Invalid snapshot ID");
    const manifest = JSON.parse(
      await fs.readFile(
        path.join(this.directory, "snapshots", id + ".json"),
        "utf8",
      ),
    );
    const metadata = manifest.files[filename] as FileRecord | undefined;
    if (!metadata)
      throw new Error("Source file is not in the recorded snapshot");
    if (manifest.blobFormat !== 1) return metadata;
    if (!/^[a-f0-9]{64}$/.test(metadata.hash))
      throw new Error("Invalid source blob");
    const file = {
      ...metadata,
      ...JSON.parse(
        await fs.readFile(
          path.join(this.directory, "blobs", metadata.hash + ".json"),
          "utf8",
        ),
      ),
    } as FileRecord;
    if (
      digest(
        file.binary ? Buffer.from(file.binary, "base64") : file.content,
      ) !== file.hash
    )
      throw new Error("Snapshot blob checksum failed");
    return file;
  }
  async capture(root: string, configPath?: string): Promise<SourceSnapshot> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await this.readWorking(root, configPath),
        after = await this.readWorking(root, configPath);
      if (this.fingerprint(before) === this.fingerprint(after))
        return this.save(after);
    }
    throw new Error(
      "Files changed while capturing the baseline; wait for writes to finish and retry",
    );
  }
  private fingerprint(s: SourceSnapshot) {
    return digest(
      JSON.stringify([
        Object.entries(s.files).map(([p, f]) => [p, f.hash, f.mode]),
        s.head,
        s.status,
        s.indexFingerprint,
      ]),
    );
  }
  private async readWorking(
    root: string,
    configPath?: string,
  ): Promise<SourceSnapshot> {
    const files: SourceSnapshot["files"] = {};
    const allPaths = [...new Set(await listFiles(root))].sort();
    const paths = allPaths.filter((p) => snapshotIncludes(p, configPath));
    let omitted = allPaths.length - paths.length;
    let total = 0;
    for (const p of paths) {
      const full = await safePath(root, p, true);
      let stat;
      try {
        stat = await fs.lstat(full);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw e;
      }
      if (stat.isSymbolicLink()) continue;
      if (!stat.isFile()) continue;
      if (
        stat.size > 20 * 1024 * 1024 ||
        (p.endsWith(".json") && stat.size > 1024 * 1024)
      ) {
        if (/\.[cm]?tsx?$/.test(p))
          throw new Error("Source file exceeds 20 MiB: " + p);
        omitted++;
        continue;
      }
      total += stat.size;
      if (total > 200 * 1024 * 1024)
        throw new Error("Workspace exceeds the MVP snapshot limit (200 MiB)");
      const bytes = await fs.readFile(full);
      const binary =
        bytes.includes(0) ||
        !Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes);
      files[p] = {
        content: binary ? "" : bytes.toString("utf8"),
        mode: stat.mode,
        hash: digest(bytes),
        ...(binary ? { binary: bytes.toString("base64") } : {}),
      } as FileRecord;
    }
    const [head, branch, status, index] = await Promise.all([
      maybeGit(root, ["rev-parse", "HEAD"]),
      maybeGit(root, ["branch", "--show-current"]),
      maybeGit(root, ["status", "--porcelain=v1"]),
      maybeGit(root, ["ls-files", "--stage", "-z"]),
    ]);
    const lock = Object.entries(files)
      .filter(([p]) =>
        /(^|\/)(package-lock.json|pnpm-lock.yaml|yarn.lock|package.json)$/.test(
          p,
        ),
      )
      .map(([p, f]) => [p, f.hash]);
    let dependencyStamp = "";
    for (const file of [".package-lock.json", ".pnpm/lock.yaml"])
      try {
        dependencyStamp += digest(
          await fs.readFile(path.join(root, "node_modules", file)),
        );
      } catch {}
    try {
      dependencyStamp += String(
        (await fs.stat(path.join(root, "node_modules"))).mtimeMs,
      );
    } catch {}
    return {
      id: randomUUID(),
      files,
      head: head.trim() || undefined,
      branch: branch.trim() || undefined,
      status,
      indexFingerprint: digest(index),
      dependencyFingerprint: digest(JSON.stringify(lock) + dependencyStamp),
      createdAt: new Date().toISOString(),
      configPath,
      warnings: [
        ...(omitted
          ? [
              `Code review scope: ${omitted} unrelated, asset, generated, or oversized data files are excluded. Source comparisons and task baselines cover captured files only.`,
            ]
          : []),
        ...(!head.trim()
          ? [
              "This directory has no Git HEAD; commit comparisons are unavailable.",
            ]
          : []),
      ],
    };
  }
  async commit(
    root: string,
    ref: string,
    configPath?: string,
  ): Promise<SourceSnapshot> {
    if (!ref || ref.startsWith("-")) throw new Error("Invalid Git reference");
    const commit = (
      await git(root, ["rev-parse", "--verify", ref + "^{commit}"])
    ).trim();
    const entries = (
      await git(root, ["ls-tree", "-rzl", "--full-tree", commit])
    )
      .split("\0")
      .filter(Boolean)
      .map((entry) => {
        const tab = entry.indexOf("\t"),
          [mode, type, oid, size] = entry.slice(0, tab).trim().split(/\s+/);
        return {
          mode,
          type,
          oid,
          size: Number(size),
          filename: entry.slice(tab + 1),
        };
      })
      .filter(
        (e) =>
          e.type === "blob" &&
          snapshotIncludes(e.filename, configPath) &&
          e.mode !== "120000" &&
          e.size <= 20 * 1024 * 1024 &&
          (!e.filename.endsWith(".json") || e.size <= 1024 * 1024),
      );
    const blobs = await gitBlobs(root, [...new Set(entries.map((e) => e.oid))]);
    const files: SourceSnapshot["files"] = {};
    for (const { mode, oid, filename } of entries) {
      const bytes = blobs.get(oid)!;
      const binary =
        bytes.includes(0) ||
        !Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes);
      files[filename] = {
        content: binary ? "" : bytes.toString("utf8"),
        hash: digest(bytes),
        mode: parseInt(mode, 8),
        ...(binary ? { binary: bytes.toString("base64") } : {}),
      };
    }
    const current = await this.readWorking(root, configPath);
    const lockFingerprint = (f: SourceSnapshot["files"]) =>
      digest(
        JSON.stringify(
          Object.entries(f)
            .filter(([p]) =>
              /(^|\/)(package.json|package-lock.json|pnpm-lock.yaml|yarn.lock)$/.test(
                p,
              ),
            )
            .map(([p, v]) => [p, v.hash])
            .sort(),
        ),
      );
    return this.save({
      id: randomUUID(),
      files,
      head: commit,
      status: "",
      indexFingerprint: "historical",
      dependencyFingerprint:
        lockFingerprint(files) === lockFingerprint(current.files)
          ? current.dependencyFingerprint
          : lockFingerprint(files),
      createdAt: new Date().toISOString(),
      configPath,
      warnings:
        lockFingerprint(files) === lockFingerprint(current.files)
          ? []
          : [
              "Historical dependency metadata differs from the installed environment; resolution may be incomplete.",
            ],
    });
  }
}
