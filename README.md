# Stratum

An architecture-native IDE for local TypeScript repositories. Talk to Pi about your code while navigating a source-derived map. Questions and change requests use the same conversation; attaching components is optional.

## Run

Requires Node.js 24 and Git. Dependencies are pinned in `package-lock.json`.

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:4317**. Choose **Explore the sample** to create a separate, initialized Git repository in the application data directory, or open your own repository by its absolute path. If several TypeScript configurations exist, choose one. Directories without a configuration require explicit confirmation of inferred settings.

The browser address bar stays in sync with the current repository, TypeScript project, Git comparison or persisted task review, and selected file/component. Copy the URL directly. Open it in another browser on the same machine while Stratum is running, or bookmark it. Explicit link settings take precedence over saved navigation. Commit hashes keep the comparison fixed; branch names and `WORKTREE` resolve when the link opens. Task links also require the original local persistence data.

Links use `repo` (absolute path), `project` (repository-relative tsconfig), optional `before` and `after` Git refs (or `task`), and optional repository-relative `file` and component `symbol` query parameters. They restore navigation without launching an agent task, supplying credentials, or changing a Git checkout. The repository and Git objects must already exist locally.

For the production frontend:

```sh
npm run build
npm start
```

`ARCH_PORT` changes the port. `ARCH_DATA_DIR` changes the persistence directory; the default is `~/.local/share/stratum`. The frontend and Monaco resources are served locally.

The analysis worker has an 8192 MiB heap budget for large repositories; memory is allocated as needed. Set `ARCH_ANALYSIS_HEAP_MB` to adjust it. If the worker exceeds its budget, the error explains how to increase it and the next analysis request starts a new worker.

## Workflow

**Code map** follows the current checkout, including local source edits. **Review changes** compares two Git states and initially shows changed components plus their containing folders; turn off **Only changed components** to see unchanged context. The review header identifies the comparison endpoints. Click them to choose different refs without changing checkout.

The **Checkout** branch picker switches to an existing local branch and returns to the live code map. Switching requires a clean worktree and no active agent task; branches occupied by other worktrees are unavailable. Stratum never forces checkout, stashes changes, overwrites ignored local files, or recursively switches submodules.

Drag the dividers to resize the file tree, side panel, source editor, and review summary. Focus a divider and use arrow keys for keyboard resizing; double-click to reset it. Pane sizes are remembered in the browser. Animated dots indicate loading, with reduced-motion preferences respected.

1. Open an app directory directly, or open a monorepo and choose its TypeScript configuration. The selected app is the initial map scope. Dependencies stay hidden until **Show surrounding dependencies** is enabled.
2. Type a question or change request into Pi and press **Send**. Pi searches paths and source text, reads files, and chooses its tools. No Ask/Implement mode selection is required. The selected provider/model is explicit; an unavailable configured model produces an error rather than a provider fallback.
3. Drag anywhere on the map to pan, pinch or Ctrl/Cmd-scroll to zoom, and use the overview to click, drag, or scroll around the map. Components stay fixed unless **Move components** is enabled. Expansion preserves the camera, and collapse restores displaced components; **Fit View** and **Arrange** are explicit controls.
4. Click a component to select it. Use its **＋** button to add it to Pi chat, and add other components the same way. Remove an attachment with its ×. Use the **Code details** tab to inspect the selected component, expand it on the map, or double-click to enter. **＋ Attach code** also lets you search for files and symbols. Attachments stay in place while you inspect other code. Cards show JSDoc or leading source comments when available, with signatures or paths as fallbacks. Read-only selected source ranges can also be attached. Switch between apps and packages with **Project** in the top bar; one TypeScript project is analyzed at a time.
5. Shell execution requires **Allow shell for this task**. Controlled file edits work without shell. You can keep navigating, queue follow-ups, or stop a run while preserving existing edits.
6. Tasks that change code offer **Review task changes**. Large task diffs load on demand. Unchanged questions do not create empty source/architecture reviews. Marking a result reviewed does not commit, reset, or roll back files.

A sample chat request: “Add query caching with normalized queries and invalidation. Preserve retrieval behavior.” You can attach `RetrievalService` and `QueryRepository` for context, or let Pi find the relevant code.

To create another disposable sample manually:

```sh
npm run demo
# Or choose a new destination:
npm run demo -- /tmp/my-retrieval-demo
```

## Configure Pi

The adapter uses `@earendil-works/pi-coding-agent` **1.6.1** directly. Existing Pi credentials and configured model settings are reused. Select a model in the agent panel, or use the configured default. The settings dialog accepts a provider ID and runtime API key; select a model from that provider. Runtime keys remain in server/agent-process memory and are cleared when the server stops.

The default conversation exposes search, architecture queries, scoped reads, and guarded file editing/writing. Pi is instructed to investigate questions without editing and to change source only when requested. The explicit read-only API mode remains available. Shell tools are available only with task-level trust. Repository instruction files are read as context, including applicable nested `AGENTS.md` files. Repository extensions, skills, and executable plugins are not automatically loaded.

For a paid, real-provider end-to-end smoke run, explicitly opt in using your configured Pi provider:

```sh
ARCH_RUN_LIVE_PI=1 npm run test:pi-live
# Optional model override:
ARCH_RUN_LIVE_PI=1 ARCH_PI_PROVIDER=anthropic ARCH_PI_MODEL=your-model-id npm run test:pi-live
```

This uses a temporary sample repository, sends source context to the provider, and asks Pi to implement caching. Normal tests use deterministic doubles and do not call a paid model.

## Implementation

| Area | Implementation |
| --- | --- |
| `apps/web` | React, React Flow, ELK worker layout, Zustand, local read-only Monaco source/diff viewers |
| `apps/server` | Fastify API, token-protected loopback session, SSE, filesystem watching, Git snapshots, task lifecycle and persistence |
| `packages/core` | Versioned graph/patch/event contracts and JSON schemas; pure projection, comparison, matching, and reconciliation |
| `packages/analyzer-typescript` | TypeScript **6.0.3** Language Service and compiler-host adapter in a worker thread |
| `packages/pi-adapter` | Versioned adapter, Pi SDK child process, scoped file tools, graph queries, session persistence and cancellation |
| `fixtures` | Runnable retrieval application and language-relationship fixture; temporary Git histories are created in integration tests |

Actual graph data, canvas projection, proposals, and diff presentation are distinct. Symbol identity uses repository-relative paths and lexical declaration names, not line numbers or implementation hashes. Overloads share a callable identity. Conservative correspondence handles Git-backed file moves and uniquely matched callable renames; ambiguous matches remain explicit additions/removals.

Snapshots use SHA-256 content-addressed blobs and versioned manifests outside the source repository. Historical files are read with `git cat-file --batch`; comparisons never check out another commit or modify the index. Source anchors resolve to the recorded file/hash and UTF-16 offsets. The analyzer reuses Language Service programs but initially extracts the complete selected project on each debounced update. Superseded results are discarded.

The local API supplies `/api/state`, `/api/graph`, `/api/nodes/:encodedId`, `/api/source`, `/api/compare`, `/api/patch`, `/api/tasks`, `/api/followups`, `/api/cancel`, and `/api/events`. Call `/api/bootstrap` from the same origin to establish the HttpOnly session cookie and obtain the request token; mutations require `x-arch-token`. Clients reload authoritative state after an SSE replay gap. Shared schemas live in `packages/core/src/schemas.ts`.

Comparison and task-diff HTTP responses use the versioned `stratum.diff/1` transfer format. `decodeDiff` from `@arch/core` restores the complete `GraphDiff`, including its merged graph and historical source anchors. This avoids sending a third copy of the graph and repeating file metadata on every relationship.

## Verify

```sh
npm run format:check
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm run bench
```

Integration tests cover provenance, aliases, overloads, heritage, stable identities, implementation-only diffs, historical source isolation, partial analysis, bounded projection, external changes, dirty-worktree preservation, reconciliation, source-path checks, concurrent-write rejection, queued tasks, cancellation, and restart persistence. A separate contract test exercises the real pinned Pi SDK with an injected model stream to verify tool calls, events, session history, and abort handling.

The browser test opens a real temporary Git repository, expands to a method, opens Monaco, asks a contextual question, checks pan/zoom and stable expansion, attaches several components, runs a deterministic caching implementation through chat, and reviews source diffs. The test double is available only when the server is explicitly started with `ARCH_TEST_AGENT=1`; the interface displays a TEST AGENT badge.

Latest scale measurements on an Apple M4, Node 24.20.0, with 500 files, approximately 50,000 lines and 49,502 graph entities:

| Operation | Measured | Target |
| --- | ---: | ---: |
| Cold snapshot + analysis | 1.98 s | 5 s |
| Warm snapshot + analysis, p95 over 10 edits | 1.71 s | 1.5 s |
| 200-node projection + layout | 227 ms | 500 ms |

Warm refresh remains above the target. The generated scale fixture deliberately contains many small declarations; selective extraction is the next performance improvement if this size is common. Measurements exclude filesystem-watch debounce, process transport, and rendering. These figures are development measurements, not cross-platform guarantees.

## Boundaries

- One selected TypeScript project; no recursive monorepo/project-reference analysis. The analyzer is intentionally pinned to the pre-native TypeScript API. Newer unsupported syntax or missing dependencies produces diagnostics and partial analysis.
- Relationships represent source analysis, not complete runtime dispatch, dependency injection, data flow, or functional correctness. Missing facts during incomplete analysis are unknown, not confirmed removals.
- Historical resolution may use currently installed dependency declarations. Metadata differences are disclosed; historical dependencies are not automatically installed or executed.
- Snapshots capture the selected app, shared workspace source, and configuration metadata. Unrelated apps, common binary assets, generated outputs, and JSON data archives over 1 MiB are excluded with a visible scope notice. The 20 MiB source-file and 200 MiB captured-code limits remain. Controlled writes enforce this scope; trusted shell can cross it, so its attribution remains uncertain. Baselines and comparisons cover captured files only. Snapshots and sessions currently require manual retention management.
- Projects over 500 source files use declared signatures and conservative symbol-based call resolution. Anonymous callback nodes, member dispatch, symbol-reference edges, overload selection, and full semantic diagnostics are deferred and explicitly reported as partial analysis. Imports, named declarations, source inspection, and agent source search remain available. Large projects use scoped polling instead of exhausting native file watchers.
- Guarded file tools reject escaping paths, symlink targets, ignored/generated files, and stale reads, and journal controlled writes. Trusted shell execution runs on the host with filesystem/network access; it is not an OS sandbox. Changes during shell execution or concurrent external edits can have uncertain attribution. There is no automatic undo, stash, checkout, commit, or destructive Git operation.
- Linux CI is configured. Live-provider execution is opt-in and separate from deterministic test results.

Collapsed map components use nested component counts normalized among their siblings, with logarithmic compression and a smooth taper toward minimum and maximum dimensions. Counts and sizes include the full source context even when review filters hide unchanged components. This is a navigation cue, not a measure of complexity or importance.

Comparison dropdowns list branches, local files and the 100 most recent commits across local refs by date and subject. Manual refs remain available. Analysis warnings expand from compact notes next to the change counts. Files/components, changed files and relationship filters each have a draggable horizontal divider; sizes persist across reloads.
