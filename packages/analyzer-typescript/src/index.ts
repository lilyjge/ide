import ts from "typescript";
import path from "node:path";
import {
  hash,
  type CodeGraphSnapshot,
  type SourceSnapshot,
  type GraphNode,
  type GraphEdge,
  type SourceAnchor,
  type NodeKind,
  type Diagnostic,
} from "@arch/core";
export const ANALYZER_VERSION = "typescript-6.0.3/extractor-3";
const supported = /\.(?:[cm]?ts|tsx)$/;
const slash = (p: string) => p.replaceAll("\\", "/");
function globMatch(file: string, pattern: string) {
  let p = slash(pattern).replace(/^\.\//, "").replace(/\/$/, "");
  if (!/[.*?]/.test(p)) return file === p || file.startsWith(p + "/");
  if (!/\.[^/]*$/.test(p)) p += "/**/*";
  const regex = p
    .split("**/")
    .map((part) =>
      part
        .split("**")
        .map((s) =>
          s
            .split("*")
            .map((x) =>
              x.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("?", "."),
            )
            .join("[^/]*"),
        )
        .join(".*"),
    )
    .join("(?:.*/)?");
  return new RegExp("^" + regex + "$").test(file);
}
export class TypeScriptAnalyzer {
  private tokenCache = new Map<string, string>();
  private service?: ts.LanguageService;
  private current?: SourceSnapshot;
  private root = "";
  private parsed?: ts.ParsedCommandLine;
  private configKey = "";
  private serviceRoot = "";
  analyze(
    root: string,
    snapshot: SourceSnapshot,
    workspaceId: string,
    revision = 1,
  ): CodeGraphSnapshot {
    const started = Date.now();
    const profile = (phase: string) => {
      if (process.env.ARCH_PROFILE) console.error(phase, Date.now() - started);
    };
    this.root = path.resolve(ts.sys.realpath?.(root) ?? root);
    this.current = snapshot;
    const abs = (p: string) => path.resolve(this.root, p),
      rel = (p: string) => slash(path.relative(this.root, p));
    const external = (p: string) => {
      const relative = slash(path.relative(this.root, p));
      const outside =
        relative === ".." ||
        relative.startsWith("../") ||
        path.isAbsolute(relative);
      return (
        relative.split("/").includes("node_modules") ||
        (outside && /\/node_modules(?:\/|$)/.test(slash(p))) ||
        p === ts.getDefaultLibFilePath({})
      );
    };
    const read = (p: string) =>
      snapshot.files[rel(p)]?.content ??
      (external(p) ? ts.sys.readFile(p) : undefined);
    const exists = (p: string) =>
      snapshot.files[rel(p)] !== undefined ||
      (external(p) && ts.sys.fileExists(p));
    const files = Object.keys(snapshot.files);
    const directories = new Set<string>();
    for (const filename of files) {
      let dir = path.dirname(abs(filename));
      while (dir.startsWith(this.root) && !directories.has(dir)) {
        directories.add(dir);
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    const directoryExists = (p: string) =>
      directories.has(path.resolve(p)) ||
      (external(p) && ts.sys.directoryExists(p));
    const readDirectory: ts.ParseConfigHost["readDirectory"] = (
      dir,
      extensions,
      exclude,
      include,
    ) =>
      Object.keys(this.current!.files)
        .filter((f) => {
          const r = slash(path.relative(dir, abs(f)));
          return (
            !r.startsWith("../") &&
            (!extensions || extensions.some((e) => f.endsWith(e))) &&
            (!exclude || !exclude.some((g) => globMatch(r, g))) &&
            (!include || include.some((g) => globMatch(r, g)))
          );
        })
        .map(abs);
    const config = snapshot.configPath;
    const parseDiagnostics: Diagnostic[] = [];
    const configKey = hash(
      JSON.stringify(
        files
          .filter((f) => f.endsWith(".json"))
          .map((f) => [f, snapshot.files[f].hash]),
      ) +
        config +
        snapshot.dependencyFingerprint,
    );
    if (
      !this.service ||
      configKey !== this.configKey ||
      this.serviceRoot !== this.root
    ) {
      this.serviceRoot = this.root;
      this.service?.dispose();
      this.configKey = configKey;
      if (config) {
        const configFile = ts.readConfigFile(abs(config), read);
        if (configFile.error)
          parseDiagnostics.push(this.diagnostic(configFile.error));
        this.parsed = ts.parseJsonConfigFileContent(
          configFile.config ?? {},
          {
            useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
            readDirectory,
            fileExists: exists,
            readFile: read,
          },
          path.dirname(abs(config)),
          { noEmit: true },
          abs(config),
        );
      } else
        this.parsed = {
          fileNames: files.filter((f) => supported.test(f)).map(abs),
          options: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.NodeNext,
            moduleResolution: ts.ModuleResolutionKind.NodeNext,
            jsx: ts.JsxEmit.ReactJSX,
            noEmit: true,
          },
          errors: [],
        };
      const self = this;
      const host: ts.LanguageServiceHost = {
        getScriptFileNames: () => self.parsed!.fileNames,
        getProjectVersion: () => self.current!.id,
        getScriptVersion: (f) =>
          self.current!.files[rel(f)]?.hash ?? "external",
        getScriptSnapshot: (f) => {
          const value =
            self.current!.files[rel(f)]?.content ??
            (external(f) ? ts.sys.readFile(f) : undefined);
          return value === undefined
            ? undefined
            : ts.ScriptSnapshot.fromString(value);
        },
        getCurrentDirectory: () => self.root,
        getCompilationSettings: () => self.parsed!.options,
        getDefaultLibFileName: ts.getDefaultLibFilePath,
        fileExists: (f) =>
          !!self.current!.files[rel(f)] ||
          (external(f) && ts.sys.fileExists(f)),
        readFile: (f) =>
          self.current!.files[rel(f)]?.content ??
          (external(f) ? ts.sys.readFile(f) : undefined),
        readDirectory: (...args) =>
          external(args[0])
            ? ts.sys.readDirectory(...args)
            : [
                ...readDirectory(
                  args[0],
                  args[1] ?? [],
                  args[2],
                  args[3] ?? ["**/*"],
                  args[4],
                ),
              ],
        directoryExists,
        // Linked workspace dependencies must share one compiler document. Source
        // reads at their canonical repository paths still come from the snapshot.
        realpath: (filename) =>
          external(filename)
            ? (ts.sys.realpath?.(filename) ?? filename)
            : filename,
        getDirectories: (dir) => {
          if (external(dir)) return ts.sys.getDirectories(dir);
          const prefixes = new Set(
            Object.keys(self.current!.files)
              .map((f) => path.dirname(abs(f)))
              .filter((f) => path.dirname(f) === dir),
          );
          return [...prefixes];
        },
        useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      };
      this.service = ts.createLanguageService(host);
    } else if (config) {
      // Source discovery can change without tsconfig content changing.
      this.parsed = ts.parseJsonConfigFileContent(
        ts.readConfigFile(abs(config), read).config ?? {},
        {
          useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
          readDirectory,
          fileExists: exists,
          readFile: read,
        },
        path.dirname(abs(config)),
        { noEmit: true },
        abs(config),
      );
    } else
      this.parsed!.fileNames = files.filter((f) => supported.test(f)).map(abs);
    profile("host");
    const program = this.service.getProgram();
    profile("program");
    if (!program) throw new Error("TypeScript could not construct a program");
    const checker = program.getTypeChecker(),
      nodes: Record<string, GraphNode> = {},
      edges: Record<string, GraphEdge> = {},
      declarations = new Map<ts.Node, string>();
    const rootId = workspaceId + ":repository";
    const create = (
      id: string,
      kind: NodeKind,
      name: string,
      parentId?: string,
    ): GraphNode =>
      nodes[id] ??
      (nodes[id] = {
        id,
        kind,
        name,
        parentId,
        key: id,
        sources: [],
        exports: [],
        signatureHash: "",
        implementationHash: "",
        textHash: "",
      });
    create(rootId, "repository", path.basename(root));
    const included = new Set(
      this.parsed!.fileNames.map((f) => path.resolve(f)),
    );
    const sourceFiles = program
      .getSourceFiles()
      .filter(
        (f) =>
          included.has(path.resolve(f.fileName)) &&
          snapshot.files[rel(f.fileName)] &&
          supported.test(f.fileName),
      );
    const largeProject = sourceFiles.length > 500;
    const anchor = (
      node: ts.Node,
      sf = node.getSourceFile(),
    ): SourceAnchor => ({
      snapshotId: snapshot.id,
      path: rel(sf.fileName),
      hash: snapshot.files[rel(sf.fileName)].hash,
      start: node.getStart(sf),
      end: node.end,
    });
    const tokens = (s: string) => {
      const cached = this.tokenCache.get(s);
      if (cached !== undefined) return cached;
      const scanner = ts.createScanner(
        ts.ScriptTarget.Latest,
        true,
        ts.LanguageVariant.Standard,
        s,
      );
      let out = "";
      for (
        let token = scanner.scan();
        token !== ts.SyntaxKind.EndOfFileToken;
        token = scanner.scan()
      )
        out += token + ":" + scanner.getTokenText() + "|";
      if (this.tokenCache.size > 100000) this.tokenCache.clear();
      this.tokenCache.set(s, out);
      return out;
    };
    const cleanComment = (text: string) =>
      text
        .replace(/^\s*\/\*+|\*\/\s*$/g, "")
        .split("\n")
        .map((line) => line.replace(/^\s*(?:\*|\/\/) ?/, ""))
        .join("\n")
        .replace(/^\s*@(?:fileoverview|file|module)\b\s*/, "")
        .trim();
    const usableComment = (text: string) =>
      text &&
      !/(?:@license|@copyright|copyright|SPDX-License|@ts-|eslint-|<reference|@generated)/i.test(
        text,
      );
    const documentation = (
      node: ts.Node,
      sf: ts.SourceFile,
    ): string | undefined => {
      const docs = ts
        .getJSDocCommentsAndTags(node)
        .filter(ts.isJSDoc)
        .map((doc) => ts.getTextOfJSDocComment(doc.comment)?.trim())
        .filter((text): text is string => !!text && !!usableComment(text));
      if (docs.length) return docs.join("\n\n").slice(0, 2000);
      // Variable-bound functions carry their leading comments on the statement.
      let owner = node;
      while (
        owner.parent &&
        (ts.isVariableDeclaration(owner) ||
          ts.isVariableDeclarationList(owner) ||
          ts.isArrowFunction(owner) ||
          ts.isFunctionExpression(owner))
      )
        owner = owner.parent;
      const ranges =
        ts.getLeadingCommentRanges(sf.text, owner.getFullStart()) ?? [];
      const comments = ranges
        .map((range) => cleanComment(sf.text.slice(range.pos, range.end)))
        .filter((text) => usableComment(text) && !text.startsWith("@"));
      return comments.length ? comments.join("\n").slice(0, 2000) : undefined;
    };
    const fileId = (f: string) => workspaceId + ":file:" + hash(f);
    const directory = (dir: string): string => {
      if (dir === "." || !dir) return rootId;
      const id = workspaceId + ":module:" + hash(dir);
      create(
        id,
        "module",
        path.posix.basename(dir),
        directory(path.posix.dirname(dir)),
      ).key = workspaceId + ":module:" + dir;
      return id;
    };
    const addEdge = (
      kind: GraphEdge["kind"],
      from: string,
      to: string | undefined,
      source: SourceAnchor,
      metadata: Partial<GraphEdge> = {},
    ) => {
      const id =
        workspaceId +
        ":edge:" +
        hash(
          JSON.stringify([
            kind,
            from,
            to,
            metadata.typeOnly,
            metadata.reexport,
            to ? undefined : metadata.expression,
          ]),
        );
      const edge =
        edges[id] ??
        (edges[id] = {
          id,
          kind,
          from,
          to,
          resolution: to ? "resolved" : "unresolved",
          sources: [],
          ...metadata,
        });
      if (
        !edge.sources.some(
          (a) =>
            a.path === source.path &&
            a.start === source.start &&
            a.end === source.end,
        )
      )
        edge.sources.push(source);
    };
    for (const sf of sourceFiles) {
      const filename = rel(sf.fileName),
        id = fileId(filename),
        file = create(
          id,
          "file",
          path.basename(filename),
          directory(path.posix.dirname(filename)),
        );
      // File documentation must be a header, not the first declaration's JSDoc.
      const header = (ts.getLeadingCommentRanges(sf.text, 0) ?? [])
        .filter((range) => {
          const text = sf.text.slice(range.pos, range.end);
          const next =
            (ts.getLeadingCommentRanges(sf.text, range.end) ?? [])[0]?.pos ??
            sf.statements[0]?.getStart(sf) ??
            sf.end;
          return (
            /@(?:fileoverview|file|module)\b/.test(text) ||
            /\n\s*\n/.test(sf.text.slice(range.end, next))
          );
        })
        .map((range) => cleanComment(sf.text.slice(range.pos, range.end)))
        .filter(usableComment);
      if (header.length)
        file.documentation = header.join("\n\n").slice(0, 2000);
      file.key = workspaceId + ":file:" + filename;
      file.sources = [anchor(sf)];
      file.textHash = hash(sf.text);
      file.implementationHash = hash(tokens(sf.text));
      const walk = (node: ts.Node, parent: string) => {
        let kind: NodeKind | undefined, name: string | undefined;
        if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
          kind = "class";
          name =
            node.name?.text ??
            (ts.isVariableDeclaration(node.parent) &&
            ts.isIdentifier(node.parent.name)
              ? node.parent.name.text
              : "default");
        } else if (ts.isInterfaceDeclaration(node)) {
          kind = "interface";
          name = node.name.text;
        } else if (ts.isFunctionDeclaration(node)) {
          kind = "function";
          name = node.name?.text ?? "default";
        } else if (
          ts.isMethodDeclaration(node) ||
          ts.isMethodSignature(node) ||
          ts.isGetAccessorDeclaration(node) ||
          ts.isSetAccessorDeclaration(node)
        ) {
          kind = "method";
          name = node.name.getText(sf);
        } else if (ts.isConstructorDeclaration(node)) {
          kind = "method";
          name = "constructor";
        } else if (ts.isTypeAliasDeclaration(node)) {
          kind = "type";
          name = node.name.text;
        } else if (ts.isEnumDeclaration(node)) {
          kind = "enum";
          name = node.name.text;
        } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
          kind = "function";
          name =
            ts.isVariableDeclaration(node.parent) ||
            ts.isPropertyDeclaration(node.parent) ||
            ts.isPropertyAssignment(node.parent)
              ? node.parent.name.getText(sf)
              : (node.name?.text ?? "callback@" + node.getStart(sf));
        }
        let owner = parent;
        if (largeProject && name?.startsWith("callback@")) {
          kind = undefined;
          name = undefined;
        }
        if (kind && name) {
          const modifiers = ts.canHaveModifiers(node)
            ? ts.getModifiers(node)
            : undefined;
          const isStatic = modifiers?.some(
            (m) => m.kind === ts.SyntaxKind.StaticKeyword,
          );
          const canonicalKey =
            (nodes[parent]?.key ?? parent) +
            "/" +
            kind +
            ":" +
            (isStatic ? "static:" : "") +
            name;
          const key = workspaceId + ":symbol:" + hash(canonicalKey),
            n = create(key, kind, name, parent);
          n.documentation ??= documentation(node, sf);
          n.key = canonicalKey;
          owner = key;
          declarations.set(node, key);
          if (node.parent && ts.isVariableDeclaration(node.parent))
            declarations.set(node.parent, key);
          if ("name" in node && node.name)
            declarations.set(node.name as ts.Node, key);
          n.sources.push(anchor(node));
          let signature = "";
          if (ts.isFunctionLike(node)) {
            signature = node
              .getText(sf)
              .slice(
                0,
                "body" in node && node.body
                  ? node.body.getStart(sf) - node.getStart(sf)
                  : node.getWidth(sf),
              )
              .trim();
            if ("type" in node && node.type) {
              signature =
                (node.typeParameters?.length
                  ? "<" +
                    node.typeParameters.map((p) => p.getText(sf)).join(", ") +
                    ">"
                  : "") +
                "(" +
                node.parameters.map((p) => p.getText(sf)).join(", ") +
                "): " +
                node.type.getText(sf);
            } else if (!largeProject) {
              const sig = checker.getSignatureFromDeclaration(
                node as ts.SignatureDeclaration,
              );
              if (sig)
                signature = checker.signatureToString(
                  sig,
                  node,
                  ts.TypeFormatFlags.NoTruncation,
                );
            }
          } else if (
            ts.isClassDeclaration(node) ||
            ts.isClassExpression(node)
          ) {
            signature = (node.heritageClauses ?? [])
              .map((c) => c.getText(sf))
              .join(" ");
          } else signature = node.getText(sf);
          const signatureModifiers = (
            ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
          )
            ?.map((m) => m.getText(sf))
            .filter((m) =>
              [
                "public",
                "private",
                "protected",
                "static",
                "abstract",
                "readonly",
                "async",
              ].includes(m),
            )
            .join(" ");
          signature =
            (signatureModifiers ? signatureModifiers + " " : "") +
            ("questionToken" in node && node.questionToken ? "optional " : "") +
            signature;
          n.signature = n.signature
            ? n.signature + "\n" + signature
            : signature;
          n.signatureHash = hash(tokens(n.signature));
          const implementation =
            "body" in node && node.body
              ? (node.body as ts.Node).getText(sf)
              : ts.isClassDeclaration(node) || ts.isClassExpression(node)
                ? ""
                : node.getText(sf);
          n.implementationHash = hash(
            n.implementationHash + tokens(implementation),
          );
          n.textHash = hash(n.textHash + node.getText(sf));
          if (modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
            n.exports.push(name);
        }
        ts.forEachChild(node, (c) => walk(c, owner));
      };
      ts.forEachChild(sf, (n) => walk(n, id));
    }
    profile("declarations");
    const symbolTarget = (
      symbol: ts.Symbol | undefined,
    ): string | undefined => {
      if (!symbol) return;
      let s = symbol;
      if (s.flags & ts.SymbolFlags.Alias) {
        try {
          s = checker.getAliasedSymbol(s);
        } catch {
          return;
        }
      }
      for (const d of s.declarations ?? []) {
        const id =
          declarations.get(d) ??
          ("name" in d && d.name
            ? declarations.get(d.name as ts.Node)
            : undefined);
        if (id) return id;
        const p = rel(d.getSourceFile().fileName);
        if (included.has(path.resolve(d.getSourceFile().fileName)))
          return fileId(p);
      }
      const decl = s.declarations?.[0];
      if (decl) {
        const source = slash(decl.getSourceFile().fileName);
        const match = source.match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/);
        if (match) {
          const name = /\/typescript\/lib\/lib[^/]*\.d\.ts$/.test(source)
            ? "ECMAScript standard library"
            : match[1];
          const id = workspaceId + ":external:" + name;
          create(id, "external", name, rootId);
          return id;
        }
      }
    };
    for (const sf of sourceFiles) {
      const fid = fileId(rel(sf.fileName));
      const moduleSymbol = checker.getSymbolAtLocation(sf);
      if (moduleSymbol)
        for (const e of checker.getExportsOfModule(moduleSymbol)) {
          const target = symbolTarget(e);
          if (target && nodes[target])
            nodes[target].exports = [
              ...new Set([...nodes[target].exports, e.name]),
            ].sort();
        }
      const walk = (node: ts.Node, owner: string) => {
        const own = declarations.get(node) ?? owner;
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier
        ) {
          const spec = node.moduleSpecifier;
          let target = symbolTarget(checker.getSymbolAtLocation(spec));
          if (target && nodes[target]?.kind !== "external") {
            const d = checker.getSymbolAtLocation(spec)?.declarations?.[0];
            if (d) target = fileId(rel(d.getSourceFile().fileName));
          }
          const resolved = !!target;
          const text = ts.isStringLiteral(spec) ? spec.text : spec.getText(sf);
          if (!target && !text.startsWith(".") && !text.startsWith("/")) {
            target =
              workspaceId +
              ":external:" +
              text
                .split("/")
                .slice(0, text.startsWith("@") ? 2 : 1)
                .join("/");
            create(target, "external", text, rootId);
          }
          addEdge("imports", fid, target, anchor(node), {
            typeOnly: ts.isImportDeclaration(node)
              ? node.importClause?.isTypeOnly
              : node.isTypeOnly,
            reexport: ts.isExportDeclaration(node),
            expression: text,
            resolution: resolved ? "resolved" : "unresolved",
            reason: resolved
              ? undefined
              : "Module declaration could not be resolved",
          });
        }
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          const expression = node.expression;
          let target: string | undefined;
          try {
            const sig = largeProject
              ? undefined
              : checker.getResolvedSignature(node);
            if (sig?.declaration) target = declarations.get(sig.declaration);
            if (!largeProject || ts.isIdentifier(expression))
              target ??= symbolTarget(checker.getSymbolAtLocation(expression));
            if (target && nodes[target]?.kind === "file") target = undefined;
          } catch {}
          if (
            expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments?.[0]
          ) {
            const arg = node.arguments[0];
            addEdge(
              "imports",
              fid,
              ts.isStringLiteral(arg)
                ? symbolTarget(checker.getSymbolAtLocation(arg))
                : undefined,
              anchor(node),
              {
                expression: arg.getText(sf),
                reason: "Dynamic import may require runtime evaluation",
              },
            );
          } else
            addEdge("calls", own, target, anchor(node), {
              expression: expression.getText(sf),
              reason: target ? undefined : "No unique supported static target",
            });
        }
        if (ts.isHeritageClause(node)) {
          for (const t of node.types)
            addEdge(
              node.token === ts.SyntaxKind.ImplementsKeyword
                ? "implements"
                : "extends",
              own,
              symbolTarget(checker.getSymbolAtLocation(t.expression)),
              anchor(t),
            );
        }
        if (
          !largeProject &&
          ts.isIdentifier(node) &&
          !declarations.has(node) &&
          (!largeProject ||
            (!ts.isPropertyAccessExpression(node.parent) &&
              !ts.isJsxOpeningElement(node.parent) &&
              !ts.isJsxSelfClosingElement(node.parent) &&
              !ts.isJsxClosingElement(node.parent))) &&
          !ts.isImportSpecifier(node.parent) &&
          !ts.isExportSpecifier(node.parent)
        ) {
          const target = symbolTarget(checker.getSymbolAtLocation(node));
          if (target && target !== own)
            addEdge("references", own, target, anchor(node));
        }
        ts.forEachChild(node, (c) => walk(c, own));
      };
      walk(sf, fid);
    }
    for (const n of Object.values(nodes))
      if (n.parentId) {
        const s = n.sources[0] ?? {
          snapshotId: snapshot.id,
          path: "",
          hash: "",
          start: 0,
          end: 0,
        };
        addEdge("contains", n.parentId, n.id, s);
      }
    profile("relationships");
    const diagnostics = [
      ...parseDiagnostics,
      ...this.parsed!.errors.map((d) => this.diagnostic(d)),
      ...program.getSyntacticDiagnostics().map((d) => this.diagnostic(d)),
      ...(largeProject
        ? []
        : sourceFiles
            .flatMap((sf) => program.getSemanticDiagnostics(sf))
            .map((d) => this.diagnostic(d))),
      ...program.getOptionsDiagnostics().map((d) => this.diagnostic(d)),
    ];
    if (largeProject)
      diagnostics.push({
        category: "warning",
        message:
          "Large project: signatures use declared syntax and calls use symbol resolution; member-call dispatch, symbol-reference edges, anonymous callback nodes, overload selection and full semantic diagnostics are deferred. Run the project type checker for complete type diagnostics.",
      });
    if (this.parsed!.projectReferences?.length)
      diagnostics.push({
        category: "warning",
        message:
          "Project references are not recursively analyzed; select one project.",
      });
    for (const [filename, file] of Object.entries(snapshot.files))
      if (file.binary && supported.test(filename))
        diagnostics.push({
          path: filename,
          category: "warning",
          message: "Binary TypeScript source cannot be analyzed",
        });
    for (const warning of snapshot.warnings)
      diagnostics.push({ category: "warning", message: warning });
    return {
      schemaVersion: 1,
      id: hash(snapshot.id + ANALYZER_VERSION),
      revision,
      workspaceId,
      rootId,
      sourceSnapshotId: snapshot.id,
      analyzerVersion: ANALYZER_VERSION,
      configurationFingerprint: configKey,
      dependencyFingerprint: snapshot.dependencyFingerprint,
      completeness: diagnostics.length ? "partial" : "complete",
      diagnostics,
      nodes,
      edges,
    };
  }
  private diagnostic(d: ts.Diagnostic): Diagnostic {
    return {
      category:
        d.category === ts.DiagnosticCategory.Error ? "error" : "warning",
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
      path: d.file
        ? slash(path.relative(this.root, d.file.fileName))
        : undefined,
      start: d.start,
    };
  }
  dispose() {
    this.service?.dispose();
  }
}
export function analyzeSnapshot(
  root: string,
  snapshot: SourceSnapshot,
  workspaceId: string,
  revision = 1,
) {
  const a = new TypeScriptAnalyzer();
  try {
    return a.analyze(root, snapshot, workspaceId, revision);
  } finally {
    a.dispose();
  }
}
