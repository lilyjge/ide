import { promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
import { createHash } from "node:crypto";
import path from "node:path";
import { safePath, snapshotIncludes } from "@arch/core/paths";
export interface MutationRecord {
  path: string;
  beforeHash: string | null;
  afterHash: string;
  before?: string;
  after: string;
}
const digest = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");
export class GuardedWorkspaceFiles {
  private readHashes = new Map<string, string>();
  private queue = Promise.resolve();
  constructor(
    private root: string,
    private onMutation: (record: MutationRecord) => void,
    private configPath?: string,
  ) {}
  async readFile(requested: string) {
    const full = await safePath(this.root, requested);
    const bytes = await fs.readFile(full);
    this.readHashes.set(full, digest(bytes));
    return bytes;
  }
  async readForEdit(requested: string) {
    const full = await safePath(this.root, requested),
      bytes = await fs.readFile(full);
    if (this.readHashes.get(full) !== digest(bytes))
      throw new Error(
        "Read this file again before editing; its content is new or changed.",
      );
    return bytes;
  }
  async access(requested: string) {
    const full = await safePath(this.root, requested);
    await fs.access(full);
  }
  async mkdir(requested: string) {
    const full = await safePath(this.root, requested, true);
    await fs.mkdir(full, { recursive: true });
  }
  async writeFile(requested: string, content: string) {
    const operation = async () => {
      const full = await safePath(this.root, requested, true);
      const relative = path.relative(this.root, full);
      if (
        !snapshotIncludes(relative.replaceAll("\\", "/"), this.configPath) ||
        (relative.endsWith(".json") && Buffer.byteLength(content) > 1024 * 1024)
      )
        throw new Error(
          "This file is outside the selected project code snapshot scope.",
        );
      if (
        relative
          .split(path.sep)
          .some((part) =>
            [
              "node_modules",
              "dist",
              "build",
              "coverage",
              ".next",
              ".arch-data",
            ].includes(part),
          )
      )
        throw new Error(
          "This generated or dependency path is outside the snapshotted editing scope",
        );
      try {
        await exec("git", [
          "--no-optional-locks",
          "-C",
          this.root,
          "check-ignore",
          "--quiet",
          "--",
          relative,
        ]);
        throw new Error(
          "Ignored files are outside the snapshotted editing scope",
        );
      } catch (error) {
        const code = (error as { code?: number | string }).code;
        if (code !== 1 && code !== 128) throw error;
      }
      let ancestor = this.root;
      for (const segment of relative.split(path.sep)) {
        ancestor = path.join(ancestor, segment);
        try {
          if ((await fs.lstat(ancestor)).isSymbolicLink())
            throw new Error(
              "Edit the canonical source path instead of a symlink",
            );
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      if (Buffer.byteLength(content) > 20 * 1024 * 1024)
        throw new Error("File exceeds the 20 MiB snapshot limit");
      let before: Buffer | undefined;
      try {
        before = await fs.readFile(full);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (before && this.readHashes.get(full) !== digest(before))
        throw new Error(
          "File changed or has not been read: " +
            path.relative(this.root, full) +
            ". Read it again before editing.",
        );
      await fs.mkdir(path.dirname(full), { recursive: true });
      await safePath(this.root, full, true);
      await fs.writeFile(full, content);
      const after = await fs.readFile(full);
      this.readHashes.set(full, digest(after));
      this.onMutation({
        path: path.relative(this.root, full),
        beforeHash: before ? digest(before) : null,
        afterHash: digest(after),
        before: before?.toString("utf8"),
        after: after.toString("utf8"),
      });
    };
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    await result;
  }
}
