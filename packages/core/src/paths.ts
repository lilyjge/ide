import { promises as fs } from "node:fs";
import path from "node:path";
export async function safePath(
  root: string,
  requested: string,
  allowMissing = false,
) {
  const canonicalRoot = await fs.realpath(root);
  const target = path.resolve(root, requested),
    relative = path.relative(root, target);
  if (
    relative.startsWith(".." + path.sep) ||
    relative === ".." ||
    path.isAbsolute(relative) ||
    relative.split(path.sep).includes(".git")
  )
    throw new Error(
      "Path is outside the authorized workspace or targets Git metadata",
    );
  let ancestor = target;
  while (true) {
    try {
      const real = await fs.realpath(ancestor);
      const r = path.relative(canonicalRoot, real);
      if (r === ".." || r.startsWith(".." + path.sep) || path.isAbsolute(r))
        throw new Error("Symlink escapes the workspace");
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" || !allowMissing)
        throw e;
      const next = path.dirname(ancestor);
      if (next === ancestor) throw e;
      ancestor = next;
    }
  }
  return target;
}

export function snapshotIncludes(filename: string, configPath?: string) {
  if (
    filename
      .split("/")
      .some((part) =>
        [
          ".git",
          "node_modules",
          "dist",
          "build",
          "coverage",
          ".next",
          ".arch-data",
        ].includes(part),
      )
  )
    return false;
  const scope = configPath ? path.posix.dirname(configPath) : ".";
  if (
    scope !== "." &&
    !filename.startsWith(scope + "/") &&
    filename.includes("/")
  ) {
    if (!filename.startsWith("packages/"))
      return /(^|\/)(?:tsconfig[^/]*\.json|package\.json)$/.test(filename);
    return (
      /\.(?:[cm]?tsx?|[cm]?jsx?)$/.test(filename) ||
      /(^|\/)(?:[^/]*config[^/]*\.json|package\.json)$/.test(filename)
    );
  }
  return !/\.(?:svg|png|jpe?g|gif|webp|ico|pdf|zip|gz|mp[34]|mov|woff2?|ttf|map|tsbuildinfo)$/i.test(
    filename,
  );
}
