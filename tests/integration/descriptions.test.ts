import { it, expect } from "vitest";
import type { GraphNode } from "@arch/core";
import { componentDescriptions } from "../../apps/web/src/descriptions";
const node = (
  id: string,
  kind: GraphNode["kind"],
  extra: Partial<GraphNode> = {},
): GraphNode => ({
  id,
  kind,
  name: id,
  key: id,
  sources: [],
  exports: [],
  signatureHash: "",
  implementationHash: "",
  textHash: "",
  ...extra,
});
it("uses labeled exported comments on files without headers", () => {
  const file = node("file", "file");
  const helper = node("helper", "function", {
    parentId: "file",
    documentation: "Internal helper.",
  });
  const exported = node("search", "function", {
    parentId: "file",
    documentation: "Retrieves matching records.",
    exports: ["search"],
  });
  const result = componentDescriptions([file, helper, exported]);
  expect(result.get("file")).toBe("search: Retrieves matching records.");
  expect(result.get("search")).toBe("Retrieves matching records.");
  expect(file.documentation).toBeUndefined();
  expect(
    componentDescriptions([
      { ...file, documentation: "File header." },
      exported,
    ]).get("file"),
  ).toBe("File header.");
});
it("keeps multiple comments attributed and does not invent missing comments", () => {
  const file = node("file", "file");
  const nodes = [
    file,
    ...["a", "b", "c", "d"].map((id) =>
      node(id, "function", {
        parentId: "file",
        documentation: `Comment ${id}.`,
      }),
    ),
  ];
  expect(componentDescriptions(nodes).get("file")).toBe(
    "a: Comment a.\n\nb: Comment b.\n\nc: Comment c.",
  );
  expect(
    componentDescriptions([
      file,
      node("nested", "method", {
        parentId: "unrelated",
        documentation: "Nested implementation detail.",
      }),
    ]).get("file"),
  ).toBeUndefined();
});
