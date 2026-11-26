# Stratum

An architecture-native IDE for local TypeScript repositories. Explore code-derived components, stage architectural intent, ask Pi to implement it, and review architecture and source changes against an immutable task baseline.

## Run

Requires Node.js 24 and Git. Dependencies are pinned in `package-lock.json`.

```sh
npm ci
npm run dev
```

Open **http://127.0.0.1:4317**. Choose **Explore the sample** to create a separate, initialized Git repository in the application data directory, or open your own repository by its absolute path. If several TypeScript configurations exist, choose one. Directories without a configuration require explicit confirmation of inferred settings.

For the production frontend:

```sh
npm run build
npm start
```

`ARCH_PORT` changes the port. `ARCH_DATA_DIR` changes the persistence directory; the default is `~/.local/share/stratum`. The frontend and Monaco resources are served locally.

## Workflow

1. Expand a directory, file, class, or function to expose its children. Double-click a component to enter it; use breadcrumbs to return. Wheel zoom changes magnification without expanding the graph.
2. Select a component or relationship. The inspector shows provenance, signatures, children, and statically resolved relationships. Open the read-only source viewer; select code to include a particular range in a Pi question.
3. Choose **Propose component** and select its parent and optional intended file. Drag between connection handles or use **Propose relationship** to select explicit endpoints and a relationship type. Existing components support staged renames, removals, and instructions; relationships support staged removal and instructions.
4. Add behavioral instructions and choose **Implement proposal**. The task preview shows existing working-tree changes. Optional shell trust applies to that task only; scoped file tools work without shell trust.
5. Continue inspecting while Pi works. Tool activity and source-driven graph updates are streamed. Follow-ups can be queued, and each later task captures a new baseline. **Stop** cancels execution and queued work while preserving existing edits.
6. Choose **Review task changes** for its graph and source diff. Changed files outside the selected TypeScript project also appear in the review. Structural reconciliation identifies present, already-satisfied, missing, or uncertain intent; it does not verify behavior.
7. **Mark reviewed** records review and archives unchanged, satisfied proposal operations. It does not commit, reset, or roll back files. Git comparisons accept exact branch/commit endpoints and `WORKTREE`, including staged, unstaged, and nonignored untracked files.

A sample task: add `CacheService` under the services module with `src/services/cache-service.ts` as its intended file; connect `RetrievalService` to it with **calls**; request caching by normalized query, invalidation, and preservation of existing retrieval behavior.

To create another disposable sample manually:

```sh
npm run demo
# Or choose a new destination:
npm run demo -- /tmp/my-retrieval-demo
```

## Configure Pi

The adapter uses `@earendil-works/pi-coding-agent` **1.6.1** directly. Existing Pi credentials and configured model settings are reused. Select a model in the agent panel, or use the configured default. The settings dialog accepts a provider ID and runtime API key; select a model from that provider. Runtime keys remain in server/agent-process memory and are cleared when the server stops.

Questions expose architecture queries and workspace-scoped reads. Implementation tasks additionally expose guarded file editing/writing and, when trusted, Pi's shell tool. Repository instruction files are read as context, including applicable nested `AGENTS.md` files. Repository extensions, skills, and executable plugins are not automatically loaded.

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

The browser test opens a real temporary Git repository, expands to a method, opens Monaco, asks a contextual question, stages a cache component and typed relationship, runs a deterministic implementation, and reviews reconciliation and source diffs. The test double is available only when the server is explicitly started with `ARCH_TEST_AGENT=1`; the interface displays a TEST AGENT badge.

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
- Snapshots include supported workspace files, exclude dependencies/generated directories, reject escaping symlinks, and enforce limits of 20 MiB per file and 200 MiB per snapshot. Binary changes are recorded but not displayed as source text. Application snapshots and sessions currently require manual retention management.
- Guarded file tools reject escaping paths, symlink targets, ignored/generated files, and stale reads, and journal controlled writes. Trusted shell execution runs on the host with filesystem/network access; it is not an OS sandbox. Changes during shell execution or concurrent external edits can have uncertain attribution. There is no automatic undo, stash, checkout, commit, or destructive Git operation.
- Linux CI is configured. Live-provider execution is opt-in and separate from deterministic test results.
