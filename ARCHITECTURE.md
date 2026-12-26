# Architecture

## Desktop boundary

- `src/main.js` owns Electron startup, native workspace selection, renderer lifecycle, and main-process IPC handlers.
- `src/preload.js` exposes the narrow IPC surface to the renderer; `src/renderer.js` and `src/index.html` implement workspace, task, and activity UI; `src/styles.css` contains presentation.
- Renderer workspace initialization uses the main-process-selected root and loads a bounded file tree. The E2E selection path is gated by a test-only environment switch and still runs normal workspace permission validation.

## Agent pipeline

- `src/agent/agent-runtime.js` coordinates objective analysis, proposal staging/application, read-back, project checks, bounded repair, and acceptance verification.
- `src/agent/orchestrator.js` runs the model/tool loop and tracks `TaskState`; `objective-engine.js`, `planner.js`, and `context-manager.js` structure objectives, plans, and bounded conversation context.
- `tool-registry.js` defines tool schemas, `tool-executor.js` validates and executes workspace tools, `project-index.js` maps source symbols/imports/tests, and `project-memory.js` stores workspace-scoped facts.
- `ollama-model.js` provides local model requests. No cloud inference is required.
- `agent-engine.js` validates/stages file proposals and creates recoverable snapshots; `permissions/` contains workspace grants, fixed command/check policy, dependency-install confirmation, and recovery storage.

## Verification and diagnostics

- `node --test` runs deterministic unit/regression tests.
- `scripts/electron-health.js` launches the real Electron app and monitors its renderer through CDP at 1/5/15/30/60 seconds, then checks cancellation, switching, and empty workspace cases using the explicitly gated IPC test hook.
- `scripts/renderer-recovery.js` exercises renderer replacement after forced termination.
- `scripts/ollama-benchmark.js` samples cold/warm API timings.
- `scripts/practice-*.js` create isolated disposable fixtures and run the actual `AgentRuntime` with local Ollama plus deterministic independent assertions.

## Important limits

The Electron integration path does not automate the native Windows picker. Its renderer survival results do not establish that the historical native-picker access violation is fixed. Proposal validation runs commands in a disposable copy but is not an OS process sandbox. See `KNOWN-ISSUES.md` and `PROGRESS.md` for current evidence.

## Browser generation path (updated 2026-12-26)

`scripts/local-chat.cjs` serves the loopback browser interface and routes `/draft` to `scripts/web-edits.cjs`. HTML and other text source requests use Ollama's local raw-generation endpoint with an adaptive 2.4K/4K/6K output ceiling and an 8K context by default. Large source/repair prompts may use 16K. When Ollama ends a chunk with `done_reason: length`, the generator appends the next response to retained output; a completed HTML body can be finalized at that boundary. One bounded repair request receives the exact deterministic failure and previous draft. JavaScript and JSON receive syntax checks. Generation status is content-free and served at `/status` for the browser progress display.

Writes remain staged: the browser user reviews the draft, the server issues a one-use ticket, checks the original has not changed, snapshots recovery data, applies within the selected root, and verifies by reading the file back. Static checks reject incomplete HTML, invalid inline JavaScript, duplicate IDs, and remote script/style dependencies. The runtime calculator harness is isolated but was not executable in the current restricted host because Electron child-process creation returned `spawn EPERM`.
