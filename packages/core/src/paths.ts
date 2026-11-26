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
