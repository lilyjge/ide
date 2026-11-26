import { promises as fs } from "node:fs";
import path from "node:path";
import {
  CONFIG_DIR_NAME,
  getAgentDir,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";

// Read configuration without the SDK's file-locking storage: merely asking a
// question must not require write permission to global or repository settings.
export async function configuredModel(root?: string) {
  let provider: string | undefined, id: string | undefined;
  for (const filename of [
    path.join(getAgentDir(), "settings.json"),
    ...(root ? [path.join(root, CONFIG_DIR_NAME, "settings.json")] : []),
  ]) {
    let text: string;
    try {
      text = await fs.readFile(filename, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new Error("Cannot read Pi settings: " + filename);
    }
    let settings;
    try {
      settings = JSON.parse(text);
    } catch {
      throw new Error("Invalid Pi settings JSON: " + filename);
    }
    if (typeof settings.defaultProvider === "string")
      provider = settings.defaultProvider;
    if (typeof settings.defaultModel === "string") id = settings.defaultModel;
  }
  return provider && id ? { provider, id } : undefined;
}
export async function resolveAgentModel(
  runtime: ModelRuntime,
  root: string,
  provider?: string,
  id?: string,
) {
  const selection =
    provider && id ? { provider, id } : await configuredModel(root);
  if (!selection)
    throw new Error(
      "Choose a Pi model before sending. No provider will be selected automatically.",
    );
  const model = runtime.getModel(selection.provider, selection.id);
  if (!model)
    throw new Error(
      `Pi model ${selection.provider}/${selection.id} is unavailable. Choose an available model; Stratum will not switch providers automatically.`,
    );
  return model;
}
