# Architecture

## 2026-12-29 — Phase 1–7 reliability subsystems

- `src/agent/test-diagnostics.js` — shared line-aware `selectDiagnosticOutput` preserves failure diagnostics anywhere in long logs and is used by runtime, verifier, and self-improvement paths (Phase 1).
- `src/agent/candidate-repair.js` — generates up to three distinct complete-file repair candidates, validates paths/test-edit constraints, evaluates sequentially in disposable workspace copies through `ToolExecutor` authorized tests, rejects regressions, and selects deterministically from verified checks plus minimal changed bytes (Phase 2).
- `src/agent/experience-memory.js` — `ExperienceStore` persists verified-only lessons with task category, failure signature, evidence root cause, correction, failed approaches, verification, confidence/reuse history, dedupe fingerprint, and credential screening; runtime retrieval/recording feeds repair prompts and learns across tasks (Phase 3).
- `src/agent/context-manager.js` — evidence-priority context budgeting (implementation, proposal, dependencies, failure evidence, verified prior solutions, recent actions, other), duplicate/stale evidence removal, bounded compaction, and diagnostic-first output (Phase 4).
- `src/agent/local-review.js` — advisory-only sequential local-model review through `ModelOrchestrator` (primary `qwen3.5:4b`, alternative `qwen2.5-coder:7b`, optional `gpt-oss:20b` hard reasoning). Structured findings cover logic, edge cases, requirements, security, and test coverage; reviewer results never replace functional tests (Phase 5).
- `src/agent/feedback-export.js` + `scripts/export-feedback.js` — verified-experience feedback exporter producing deterministic schema-v1 JSONL for GEPA and Unsloth with disjoint train/validation groups, credential re-screening, and permanently held-out benchmark task exclusion (prompts only, no answers/fixtures) (Phase 6).
- `scripts/benchmark-suite.js` — now 47 tasks (37 unfamiliar) with added DOM, persistent-storage, local-fixture API, async, error-handling, and regression-prevention coverage; records first-attempt success, final verified success, successful repair rate, regression rate, model calls, completion time, and false completion claims, and preserves a baseline-comparable original-41 subset summary (Phase 7).
- Runtime safety boundaries remain unchanged: workspace-root validation, command allowlists, approval gates, recovery snapshots, read-back verification, and independent executable benchmark verify functions continue to govern all changes and evaluations.

## 2026-12-29 — Experiment-driven reliability fixes

- `src/agent/tool-executor.js` — `resolvePath` retries `@external/<workspace-name>/<path>` and `@external/./<path>` alias shapes inside the workspace while still rejecting unknown external folder IDs. `read_file`/`read_file_range` return an actionable missing-file error pointing to `propose_changes`; `search_files` rejects a file path with a directory-only message.
- `src/agent/tool-registry.js` — workspace file tools state that workspace paths must not use the `@external` prefix; the alias is reserved for separately authorized external folders.
- `src/agent/orchestrator.js` — code-change tasks get a bounded investigation budget: a proposal-only turn is forced after 8 tool/blocked actions without a staged proposal, a second nudge fires at 16 actions, and at most 2 nudges occur.
- `src/agent/agent-runtime.js` — `buildAutonomousAcceptanceEvidence` adds test-creation, named test-file coverage, unchanged-file, and non-return behavior evidence; no-test-edit and test-execution classification use the criterion description rather than verification notes; relevant passing test lines are preferred for behavior claims; `finishAutonomous` gives derived evidence precedence over passed model-supplied citations.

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

## Verification, diagnostics, planning, self-improvement, and research

- `src/agent/independent-verifier.js` — Independent verification distinct from agent self-assessment. Never trusts agent-provided observations. Re-reads files from disk, re-executes behavior assertions using structured validated function calls (never arbitrary model-generated JavaScript), and runs `node --test` independently. Isolated child process with path traversal and symlink protection. Exports `independentlyVerifyTask`, `verifyBehaviorAssertions`, `verifyFileExistence`, `runNodeTest`, `safeReadFile`, `validateLiteral`, `validateFunctionName`.
- `src/agent/root-cause-debugger.js` — Hypothesis-driven root-cause analysis. Independently reads source files, builds symbol/export/import maps, classifies errors, ranks hypotheses by confidence, suggests fixes, verifies hypotheses independently. Handles reference errors, type errors, assertion mismatches, module-not-found, syntax errors, timeouts, and logic errors.
- `src/agent/deterministic-objective.js` — Generates acceptance criteria directly from request text using pattern matching, without model invention. Detects task type, extracts mentioned files/symbols/numbers from the request (never invents new ones). Produces per-type criteria with verification paths. Used as fallback when the model invents unsupported numeric examples.
- `src/agent/planner.js` — Tracks step progress with failure counts, failure history, and last failure. Supports `trackStepFailure`, `shouldReplanStep`, `generateAlternativeStep`, `markStepBlocked`, `getBlockedSteps`, `getStepFailureHistory` for adaptive replanning.
- `src/agent/autonomous-self-improvement.js` — Autonomous self-improvement loop wrapping `SelfImprovementEvaluator`. Analyzes source for improvement candidates, runs baseline → candidate evaluation cycles in isolated copies, tracks improvement log (accepted/rejected/pending). Human approval gate preserved via `requestApproval`/`applyToActive`. No automatic self-modification.
- `src/agent/researcher.js` — Research capability: hypothesis generation from source analysis, hypothesis criticism with risk/feasibility scoring, controlled experiments (baseline → candidate → comparison → independent verification), result retention in `.localcoder-research/`. Lists results and computes validation rates.
- `src/agent/test-diagnostics.js` — Parses Node test/TAP/Jest-Mocha/pytest/generic failures and builds repair guidance; repeated failure signatures add alternative-strategy requirements.
- `src/agent/acceptance-verifier.js` — Acceptance criteria with evidence; read-back verification; latest-result handling for repaired checks.
- `src/agent/objective-engine.js`, `src/agent/planner.js`, `src/agent/context-manager.js` — Structure objectives, plans, and bounded conversation context.
- `tool-registry.js` defines tool schemas, `tool-executor.js` validates and executes workspace tools, `project-index.js` maps source symbols/imports/tests, and `project-memory.js` stores workspace-scoped facts.
- `ollama-model.js` provides local model requests. No cloud inference is required.
- `agent-engine.js` validates/stages file proposals and creates recoverable snapshots; `permissions/` contains workspace grants, fixed command/check policy, dependency-install confirmation, and recovery storage.

## Important limits

The Electron integration path does not automate the native Windows picker. Its renderer survival results do not establish that the historical native-picker access violation is fixed. Proposal validation runs commands in a disposable copy but is not an OS process sandbox. See `KNOWN-ISSUES.md` and `PROGRESS.md` for current evidence.

## Browser generation path (updated 2026-12-26)

`scripts/local-chat.cjs` serves the loopback browser interface and routes `/draft` to `scripts/web-edits.cjs`. HTML and other text source requests use Ollama's local raw-generation endpoint with an adaptive 2.4K/4K/6K output ceiling and an 8K context by default. Large source/repair prompts may use 16K. When Ollama ends a chunk with `done_reason: length`, the generator appends the next response to retained output; a completed HTML body can be finalized at that boundary. One bounded repair request receives the exact deterministic failure and previous draft. JavaScript and JSON receive syntax checks. Generation status is content-free and served at `/status` for the browser progress display.

Writes remain staged: the browser user reviews the draft, the server issues a one-use ticket, checks the original has not changed, snapshots recovery data, applies within the selected root, and verifies by reading the file back. Static checks reject incomplete HTML, invalid inline JavaScript, duplicate IDs, and remote script/style dependencies. The runtime calculator harness is isolated but was not executable in the current restricted host because Electron child-process creation returned `spawn EPERM`.


## 2026-12-26 — Browser verification
The verifyPage option runs scripts/page-probe.cjs after static HTML validation. A sandboxed isolated renderer gets the draft over IPC, with CSP and session request filtering. No Node bridge. A failed interaction can trigger one script-only repair and a final page repair within the existing deadline. Draft approval and recovery are unchanged.


## 2026-12-26 — Terminal assistant builder
--assistant creates projects/name.cjs profiles via constrained Ollama JSON. scripts/assistant-builder.cjs validates data and renders a fixed launcher. scripts/assistant-runtime.cjs owns explicit commands and bounded session history, reusing project-browser and web-edits.


## 2026-12-26 — Planned CommonJS generation
scripts/planned-code.cjs requests local structured requirements and steps, then a standalone implementation. Qwen2.5-Coder 7B writes and Qwen3 4B reviews by default. --4b swaps roles. Static checks precede review. --cases JSON runs named pure exports in sandboxed Electron without Node. Up to three attempts. Existing ticket and save workflow.

## 2026-12-26 — Planned code retry
Third attempt swaps writer and reviewer and omits previous source. Syntax feedback adds location. 237/237 tests passed. Live assistant task triggered swap and failed. Separate rerun passed static review first attempt (4423 characters). No execution or save, memory unverified.

## Terminal worker verification
Append --terminal to --plan to generate interactions before drafting, or append --terminal [{"input":"hi","expect":"HI"}] for fixed steps. Each step checks a case-sensitive substring and denies writes except an optional write basename. Chromium runs source in a disposable worker with virtual readline, flat files and mock fetch. Errors enter the existing bounded repair loop.

## 2026-12-27 — Agent reliability, intelligence, memory, model performance, specialists, self-improvement, benchmarks

- **Response and tool recovery:** `src/agent/response-parser.js` conservatively recovers fenced/prose/trailing-comma/smart-quote JSON and fails closed otherwise. `src/agent/tool-arguments.js` normalizes aliases and numeric strings and produces canonical call signatures (used by `ToolExecutor` and orchestrator loop detection). After repeated malformed model responses the orchestrator performs a bounded compact-context reset instead of failing immediately.
- **Diagnosis and evidence:** `src/agent/test-diagnostics.js` parses Node test/TAP/Jest-Mocha/pytest/generic failures and builds repair guidance; repeated failure signatures add an alternative-strategy requirement. `finishAutonomous` judges only the latest check per command and uses the latest verified read-back per path. Test-preservation phrasing and past-tense test-run criteria route to write-audit/test evidence; duplicate generic evidence is still rejected by `verifyAcceptanceEvidence`.
- **Index and planning:** `project-index.js` extracts exports and builds file indexes incrementally; `ToolExecutor` caches the index per executor. `planner.js` tracks step progress, next-runnable steps and concise summaries; the orchestrator emits `plan_updated` events and the runtime forwards `planSummary` to the renderer.
- **Memory:** `project-memory.js` supports typed entries (`fact`, `solution`, `failure`, `preference`, `decision`), relevance/recency ranking, correction by superseding, consolidation, richer outcome records, and stronger credential screening.
- **Ollama (`ollama-model.js`):** prompt-aware `chooseNumCtx`, `trimMessagesToFit` overflow prevention, optional capability detection via `/api/show`, objective response cache, planner/coder routing (`LOCALCODER_PLANNER_MODEL`, `LOCALCODER_CODER_MODEL`), and `chatStream`. Defaults remain backward compatible (8192 context for small prompts).
- **Specialists:** `specialists.js` defines seven roles (architect, programmer, debugger, reviewer, tester, researcher, optimizer). `SpecialistCoordinator` runs roles sequentially against one loaded model with isolated role contexts, strict JSON output and a shared bounded result bag. Opt-in via `specialists: true` or `LOCALCODER_SPECIALISTS=1`; currently used for an optional debugger pass in autonomous repair.
- **Self-improvement:** `self-improvement.js` analyzes sources, rejects protected-path changes, evaluates candidates in an isolated temporary copy with baseline/candidate checks, and applies only with an approval token after backup plus read-back. `scripts/self-improve.js` is analysis/evaluation only and never applies automatically.
- **Benchmarks:** `scripts/benchmark-suite.js` runs 10 held-out tasks with independent executable verifiers in mock (harness validation only) or live Ollama mode, writing `.localcoder-benchmark-suite-*.json` with completion, timing, repairs, requests, token and regression metrics. Results and limitations are in `BENCHMARK_RESULTS.md`.

## 2026-12-27 — Browser agent endpoint and AgentRuntime bridge

- **Transport:** `scripts/browser-agent.cjs` exports `createBrowserAgent`, `agentModelForHeader`, `defaultDataDirectory`, `publicAgentResult`, and `stageForEvent`. It wraps the existing `AgentRuntime` without changing objective analysis, planning, tool policy, staging, read-back, repair, or acceptance verification. `scripts/local-chat.cjs` exports `createServer({ agent })` and adds GET `/agent/status`, POST `/agent`, POST `/agent/apply`, and POST `/agent/discard`; the default server export stays compatible.
- **Permissions and approvals:** Browser-created runtimes lock the workspace to the selected project root with `authorizedRoots: []`. Non-autonomous browser runs keep commands and tests disabled (`allowTests: false`) and return a staged proposal for review. `/agent/apply` applies a single-use token through `AgentEngine` with its existing hash/stale checks, recovery snapshots, backups, and read-back; `/agent/discard` drops it. Autonomous mode is explicit, confirmed in the UI, and inherits the existing allowlisted test/check execution and bounded repair path. Mutating routes require same-origin, JSON content type, local Host, exact body fields, and bounded request length; valid models are limited to `qwen`/`qwen3:4b` and `gpt-oss:20b`.
- **Browser UI:** The chat page adds an Agent mode (on by default) and an Autonomous toggle (enabled only with Agent mode, confirmed before use). The page shows live `/agent/status` stages and renders proposals for Approve/Discard; the quick direct `/chat` path remains when Agent mode is off. Existing slash commands remain unchanged.
- **Storage:** Browser task, project-memory, and recovery data default to the Electron userData directory (`%APPDATA%\localcoder` on Windows) or `LOCALCODER_BROWSER_DATA_DIR`, keeping desktop and browser state under the same local app-data scheme.

## 2026-12-27 — Request intent, evidence tokens, browser cancel and qwen3.5

- **Test-edit intent:** `src/agent/request-intent.js` is the single conservative source for `requestExplicitlyAllowsTestEdits`, `requestExplicitlyRequestsTestCoverage` and `requestExplicitlyForbidsAllTestEdits`. `agent-runtime.js` re-exports them; `ollama-model.js` uses the coverage helper for contradiction cleanup. Edit permission requires an edit verb directly targeting tests or a named test file; test execution and “the change”/“the fix” references do not count.
- **Evidence builder:** `behaviorTokens` strips file paths before anchor matching so `src/range.js` does not contribute “range”. Test-execution criteria accept intervening words between “tests” and “pass”.
- **Browser transport:** `POST /agent/cancel` with `{}` calls `agent.cancel()` and returns `{cancelled:boolean}`; it is reachable while a run holds the busy lock. The Stop control calls this endpoint before aborting the request.
- **Browser models:** Browser allowlist maps `qwen`/`qwen3:4b` → `qwen3:4b`, `qwen3.5`/`qwen3.5:4b` → `qwen3.5:4b`, `gpt-oss:20b` → `gpt-oss:20b`. `/models` reports installed allowlisted models; the selector hides unavailable options and prefers installed Qwen models over auto-selecting the larger `gpt-oss:20b`.
- **Benchmarks:** `scripts/benchmark-suite.js` adds `permission-run-tests-only-clamp` (11 tasks total) with `preserveTests: true`.


### Autonomous unchanged proposal recovery

Before staging, the autonomous executor checks regular files within its read budget. On the first identical proposal it sends feedback. For eligible coding requests the orchestrator focuses the next decision on proposal tools. The final unchanged-file filter still applies.


### Repair evidence — 2026-12-27

Test diagnostics extract up to three adjacent expected/actual or received pairs. Runtime passes these and up to three 1000-character verified-at-apply excerpts separately from the objective to the repair orchestrator.

## Multi-model orchestration (2026-12-28)

- `src/agent/model-orchestrator.js` — ModelOrchestrator manages role-based model routing (planner, coder, critic, verifier, reasoner) with sequential load/unload via Ollama's `keep_alive` so at most one model resides in VRAM at a time, accommodating 8 GB VRAM / 16 GB RAM. Falls back to the default model when a specialized model is unavailable or incompatible; does not assume any specialized model is installed. Lists installed models, detects capabilities via `/api/show`, and tracks per-role performance metrics without storing prompt text.
- `src/agent/ollama-model.js` — Accepts an optional `orchestrator`. When attached, `chat` delegates to `chatViaOrchestrator` (ensureLoaded + sequential load/unload) and `resolveModelForRole` reports the orchestrator's role model. Fully backward compatible when no orchestrator is attached. Added critic/verifier/reasoner role model config (`LOCALCODER_CRITIC_MODEL`, `LOCALCODER_VERIFIER_MODEL`, `LOCALCODER_REASONER_MODEL`).

## 2026-12-28 — Computed-value evidence and evidence routing follow-up

- **Bounded computed-value evaluation:** `src/agent/computed-value.js` extracts literal-argument calls (`name(...)`) from acceptance criteria, spawns `node --permission --allow-fs-read=<workspace> -e <worker>` with a 2-second timeout, and evaluates only a module whose on-disk content matches a verified read-back and that is not a test path. It emits a `computed_value_evaluation` observation; wrong values or ambiguous candidates stay unverified. Only string/number/boolean/object/null literal arguments are accepted.
- **Distinct evidence:** Diagnosis criteria cite the recorded proposal diagnosis only when it is substantive and grounded in observed files; implementation criteria cite changed lines distinct from test/runner evidence.
- **Diagnosis-only recovery:** When a task records a substantive diagnosis but no implementation proposal, `orchestrator.js` allows one proposal-only recovery turn with the recorded diagnosis and observed files; it stops if still no proposal.
- **Repair context:** `test-diagnostics.js` extracts bounded expected/actual pairs with direction for Node/TAP/Jest output (up to three per failure) and avoids bridging separate failures.
- **Evidence wording coverage:** `agent-runtime.js` accepts gerund export phrasing (`exporting`), routes test-file coverage criteria phrased as "test file(s) ... cover/covering/include/contain", and treats generic prose tokens (`project`, `include(s|d|ing)`, `covering`, `operation(s)`, `state`) as non-distinctive coverage stop words. Regression test: live queue wording in `tests/evidence-reliability-phase2.test.js`.
- **Test discovery:** archived snapshot test copies under `_phase2-backup-20261227/` and `.localcoder-checkpoint-20261226/tests/` use `.bak` instead of `.test.js` so `node --test` does not treat them as active tests.


## 2026-12-29 stabilization

Command capture strips terminal control codes before evidence matching. Exit status still controls success. Structural export claims use source evidence. Architecture lookup scans at most 48 pages per route.


## 2026-12-30 browser Auto routing

Auto is opt-in in browser Agent mode. Installed 9B handles debugging keywords, 4B handles other tasks and drafts. Manual selections remain available. task-guidance.js adds an advisory multi-file checklist to the initial plan and import/export hints from up to 12 already-read JS/TS files (24k chars per file). No extra file permissions. No mid-task model switching.


## 2026-12-30 web project continuation

For separate HTML/CSS/JavaScript creation requests naming projects/<folder>, collect local siblings and requested tests from the first proposal. Validate individual files, report file progress, checkpoint via task store and restage via ToolExecutor. Manual approval remains required unless autonomous mode is authorized.


## 2026-12-30 — Evidence and reasoning refinement
buildAutonomousAcceptanceEvidence now has bounded branches for explicit old/new numeric assertion transitions, counted CommonJS re-export contracts, and short hyphenated scenario lists; they require matching observed source and applicable passed latest checks. Scenario lists require distinct executed cases, with a contiguous output citation. Unsupported forms remain unverified rather than broadening generic matching. buildAgentSystemPrompt adds relevant boundary/failure reasoning and independent expected-value guidance for coding tasks, does not authorize additional test edits, and discourages repeated repair hypotheses. Existing permission gates and boundaries untouched; no new dependency or OS sandbox.


## 2026-12-31 verification and timing
The proposal, repair and final verification paths now check explicit JS test targets and a limited subset of numeric input requests. Static checks can veto a proposal. They do not prove test execution. Independent behavior checks compare JSON values and types and require a clean child exit. Added four-direction fill examples and recognized simple parameter names previously excluded as prose.


## 2026-12-31 reliability review

Live baseline and heldout verification use a child process with a 15 second timeout and require clean exit. This contains verifier crashes but is not a security sandbox. The 4B benchmark prefers 16384 context unless configured. Deadline reserves limit optional review and repair generation. Behavior probes now check grid boundaries, new versus in-place arrays, searches and validation. Existing approvals still apply.


## Verification work on LeviPC, 2026-12-31

AgentRuntime sends failed requirement checks to repair and replays saved inputs. Dependency hints use observed sources. Node 26 permissions restrict verifier workers. See VERIFICATION-SESSION.md.


See ADAPTIVE-RESULTS.md for the opt-in routing experiment, verified candidate ranking, paired results and remaining limitations. Keep adaptive routing optional pending more evidence.
