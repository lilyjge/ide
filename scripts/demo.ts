import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { git } from "../apps/server/src/repository.ts";
const directory = process.argv[2]
  ? path.resolve(process.argv[2])
  : await fs.mkdtemp(path.join(os.tmpdir(), "stratum-demo-"));
if (process.argv[2]) {
  try {
    await fs.access(directory);
    throw new Error("Choose a new directory to preserve existing files");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
await fs.cp(path.resolve("fixtures/retrieval"), directory, { recursive: true });
await git(directory, ["init"]);
await git(directory, ["add", "."]);
await git(directory, [
  "-c",
  "user.name=Stratum Demo",
  "-c",
  "user.email=demo@localhost",
  "commit",
  "-m",
  "Initial retrieval application",
]);
console.log(
  `Demo repository: ${directory}\nRun npm run dev, then open this path or use Explore the sample.`,
);
