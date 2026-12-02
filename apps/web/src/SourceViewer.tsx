import Editor, { DiffEditor, loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { api } from "./api";
import { LoadingText } from "./LoadingText";
import type {
  SourceAnchor,
  GraphDiff,
  GraphNode,
  FileChange,
} from "@arch/core";
import { useWorkspace } from "./store";
(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};
loader.config({ monaco });
// Monaco requires the diff model to be detached before its source models are disposed.
// The React wrapper disposes these in the opposite order with Monaco 0.55.
function ManagedDiff(props: React.ComponentProps<typeof DiffEditor>) {
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  useLayoutEffect(
    () => () => {
      const instance = editor.current;
      const models = instance?.getModel();
      instance?.setModel(null);
      models?.original.dispose();
      models?.modified.dispose();
      editor.current = null;
    },
    [],
  );
  return (
    <DiffEditor
      {...props}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(instance) => {
        editor.current = instance;
      }}
    />
  );
}
export default function SourceViewer({
  node,
  diff,
  fileChange,
  sourceAnchor,
}: {
  node?: GraphNode;
  diff?: GraphDiff;
  fileChange?: FileChange;
  sourceAnchor?: SourceAnchor;
}) {
  const [content, setContent] = useState(""),
    [original, setOriginal] = useState(""),
    [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const sourceEditor = useRef<monaco.editor.IStandaloneCodeEditor | undefined>(
    undefined,
  );
  useEffect(() => {
    const editor = sourceEditor.current;
    if (editor && content && anchorForReveal()) {
      const position = editor
        .getModel()
        ?.getPositionAt(anchorForReveal()!.start);
      if (position) {
        editor.revealLineInCenter(position.lineNumber);
        editor.setPosition(position);
      }
    }
  }, [content, node?.id]);
  function anchorForReveal() {
    return sourceAnchor ?? node?.sources[0];
  }
  const set = useWorkspace((s) => s.set);
  const anchor =
    fileChange?.after ?? fileChange?.before ?? sourceAnchor ?? node?.sources[0];
  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setContent("");
    setOriginal("");
    setError("");
    const load = async () => {
      if (!anchor) return;
      let after: SourceAnchor | undefined = anchor,
        before: SourceAnchor | undefined;
      if (fileChange) {
        before = fileChange.before;
        after = fileChange.after;
      } else if (diff && node) {
        const change = diff.nodes[node.id];
        before = diff.before.nodes[change?.beforeId ?? node.id]?.sources[0];
        after =
          diff.after.nodes[
            change?.afterId ?? diff.correspondence[node.id] ?? node.id
          ]?.sources[0];
      }
      const [a, b] = await Promise.all([
        after
          ? api<{ content: string }>("source", after)
          : Promise.resolve({ content: "" }),
        before
          ? api<{ content: string }>("source", before)
          : Promise.resolve({ content: "" }),
      ]);
      if (!disposed) {
        setContent(a.content);
        setOriginal(b.content);
        setLoading(false);
      }
    };
    void load().catch((e) => setError(e.message));
    return () => {
      disposed = true;
    };
  }, [node?.id, anchor?.hash, diff, fileChange]);
  if (fileChange?.binary)
    return (
      <div className="source-error">
        Binary file changed. Source text is not available.
      </div>
    );
  if (error) return <div className="source-error">{error}</div>;
  if (loading)
    return (
      <div className="loading" role="status">
        <LoadingText>Loading source</LoadingText>
      </div>
    );
  const options = {
    readOnly: true,
    minimap: { enabled: false },
    fontSize: 12,
    lineNumbersMinChars: 3,
    scrollBeyondLastLine: false,
    automaticLayout: true,
    padding: { top: 15 },
    renderLineHighlight: "gutter" as const,
  };
  return (
    <div className="source-editor">
      {diff || fileChange ? (
        <ManagedDiff
          loading={<LoadingText>Loading editor</LoadingText>}
          theme="vs-dark"
          language="typescript"
          original={original}
          modified={content}
          options={{ ...options, renderSideBySide: true }}
        />
      ) : (
        <Editor
          loading={<LoadingText>Loading editor</LoadingText>}
          theme="vs-dark"
          language="typescript"
          value={content}
          options={options}
          onMount={(editor) => {
            sourceEditor.current = editor;
            if (anchor) {
              const p = editor.getModel()?.getPositionAt(anchor.start);
              if (p) {
                editor.revealLineInCenter(p.lineNumber);
                editor.setPosition(p);
              }
            }
            editor.onDidChangeCursorSelection(() => {
              const selection = editor.getSelection(),
                model = editor.getModel();
              if (selection && model && anchor && !selection.isEmpty())
                set({
                  sourceRange: {
                    ...anchor,
                    start: model.getOffsetAt(selection.getStartPosition()),
                    end: model.getOffsetAt(selection.getEndPosition()),
                  },
                });
            });
          }}
        />
      )}
    </div>
  );
}
