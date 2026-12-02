import { afterEach, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { git } from "../../apps/server/src/repository.ts";
import { Workspace } from "../../apps/server/src/workspace.ts";
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-branches-"));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  await fs.mkdir(repo);
  await fs.writeFile(
    path.join(repo, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { types: [], noEmit: true },
      include: ["*.ts"],
    }),
  );
  await fs.writeFile(
    path.join(repo, "main.ts"),
    "export function baseline() {return 1;}",
  );
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["add", "."]);
  const commit = async () =>
    git(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@local",
      "commit",
      "-am",
      "fixture",
    ]);
  await commit();
  await git(repo, ["switch", "-c", "feature"]);
  await fs.writeFile(
    path.join(repo, "main.ts"),
    "export function feature() {return 2;}",
  );
  await commit();
  await git(repo, ["switch", "main"]);
  const workspace = new Workspace(path.join(root, "data"), true);
  cleanups.push(() => workspace.close());
  await workspace.open(repo);
  return { root, repo, workspace };
}
it("switches a clean checkout and replaces the analyzed graph with the selected branch", async () => {
  const { repo, workspace } = await fixture();
  const before = await workspace.branches();
  expect(before.current).toBe("main");
  expect(before.dirty).toBe(false);
  expect(before.reviewRefs).toContain("feature");
  const result = await workspace.switchBranch("feature");
  expect((await git(repo, ["branch", "--show-current"])).trim()).toBe(
    "feature",
  );
  expect(result.state?.branch).toBe("feature");
  expect(
    Object.values(result.state!.graph.nodes).some((n) => n.name === "feature"),
  ).toBe(true);
  expect(
    Object.values(result.state!.graph.nodes).some((n) => n.name === "baseline"),
  ).toBe(false);
  await workspace.refresh();
  expect(workspace.require().branch).toBe("feature");
});
it("preserves tracked and untracked user work and refuses unknown branches", async () => {
  const { repo, workspace } = await fixture();
  await expect(workspace.switchBranch("missing")).rejects.toThrow(
    "existing local branch",
  );
  await fs.appendFile(path.join(repo, "main.ts"), "\n// unfinished work");
  await fs.writeFile(path.join(repo, "notes.txt"), "keep me");
  const status = await git(repo, ["status", "--porcelain"]);
  expect((await workspace.branches()).dirty).toBe(true);
  await expect(workspace.switchBranch("feature")).rejects.toThrow(
    "Commit or stash",
  );
  expect(await git(repo, ["status", "--porcelain"])).toBe(status);
  expect((await git(repo, ["branch", "--show-current"])).trim()).toBe("main");
  expect(await fs.readFile(path.join(repo, "notes.txt"), "utf8")).toBe(
    "keep me",
  );
  expect(await fs.readFile(path.join(repo, "main.ts"), "utf8")).toContain(
    "unfinished work",
  );
  await git(repo, ["restore", "main.ts"]);
  await expect(workspace.switchBranch("feature")).rejects.toThrow(
    "Commit or stash",
  );
  expect(await fs.readFile(path.join(repo, "notes.txt"), "utf8")).toBe(
    "keep me",
  );
});
it("marks occupied worktree branches unavailable and refuses to switch to them", async () => {
  const { repo, root, workspace } = await fixture();
  await git(repo, ["worktree", "add", path.join(root, "other"), "feature"]);
  expect(
    (await workspace.branches()).branches.find((b) => b.name === "feature")
      ?.checkedOutElsewhere,
  ).toBe(true);
  await expect(workspace.switchBranch("feature")).rejects.toThrow(
    "another worktree",
  );
  expect((await git(repo, ["branch", "--show-current"])).trim()).toBe("main");
});
it("does not overwrite ignored local files when a target branch tracks the same path", async () => {
  const { repo, workspace } = await fixture();
  await git(repo, ["switch", "feature"]);
  await fs.writeFile(path.join(repo, "local.cache"), "tracked on feature");
  await git(repo, ["add", "local.cache"]);
  await git(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@local",
    "commit",
    "-m",
    "track cache",
  ]);
  await git(repo, ["switch", "main"]);
  await fs.writeFile(path.join(repo, ".git/info/exclude"), "local.cache\n");
  await fs.writeFile(
    path.join(repo, "local.cache"),
    "preserve local ignored contents",
  );
  await workspace.open(repo);
  expect((await workspace.branches()).dirty).toBe(false);
  await expect(workspace.switchBranch("feature")).rejects.toThrow(
    "would be overwritten",
  );
  expect(await fs.readFile(path.join(repo, "local.cache"), "utf8")).toBe(
    "preserve local ignored contents",
  );
  expect((await git(repo, ["branch", "--show-current"])).trim()).toBe("main");
  await workspace.refresh();
  expect(workspace.require().branch).toBe("main");
});
it("refuses checkout during a running agent task", async () => {
  const { repo, workspace } = await fixture();
  await workspace.start({
    mode: "ask",
    prompt: "[test:slow] explain",
    selectedIds: [],
    shellTrusted: false,
  });
  await expect(workspace.switchBranch("feature")).rejects.toThrow(
    "active task",
  );
  expect((await git(repo, ["branch", "--show-current"])).trim()).toBe("main");
  await workspace.cancel();
});

it("lists recent commits across branches with readable metadata without changing checkout", async () => {
  const { repo, workspace } = await fixture();
  const commits = await workspace.commits();
  expect(commits).toHaveLength(2);
  expect(new Set(commits.map((c) => c.hash)).size).toBe(2);
  for (const commit of commits) {
    expect(commit.hash).toMatch(/^[a-f0-9]{40}$/);
    expect(commit.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(commit.subject).toBe("fixture");
  }
  expect((await git(repo, ["branch", "--show-current"])).trim()).toBe("main");
});
