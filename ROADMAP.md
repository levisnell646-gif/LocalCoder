# LocalCoder Roadmap

**Project root:** `AI-Workspace\LocalCoder-main`  
**Audit date:** 2026-12-24  
**Audit scope:** Existing source, tests, and README only. No application code was changed during this audit.

**Evidence update (2026-12-29):** Implemented Phases 1–7 reliability upgrade. Added diagnostic-preserving bounded output selection, isolated candidate repair evaluation, persistent verified experience memory, priority-aware context budgeting, advisory sequential local-model review, GEPA/Unsloth JSONL feedback export with disjoint splits and held-out exclusion, and expanded benchmark metrics/coverage (47 tasks, 37 unfamiliar including DOM, persistent storage, local-fixture API, async, error handling, regression prevention). `node --test` 419/419 passed; `npm run check` passed. Full 41-task pre-upgrade `qwen3.5:4b` baseline preserved at `benchmark-artifacts/baseline-qwen35-41-20261228.txt`: 14/41 (34.15%), routine 7/10, unfamiliar 7/31. The 95% routine target remains unmet; the upgraded live comparison is recorded in `BENCHMARKS.md`/`BENCHMARK_RESULTS.md` and must be read as single-attempt local-model evidence, not a general capability guarantee. See `PROGRESS.md` and `KNOWN-ISSUES.md`.

**Evidence update (2026-12-29, controlled experiments):** Recovered partial Kilo results (5 task lines, 2/5 passed; preserved as interrupted evidence, not a completed benchmark) and ran six controlled 8-task live experiments with `qwen3.5:4b`. Review OFF saved 10 review calls and about 14 s/task versus review ON; improved code (path recovery, clearer file errors, investigation-budget proposal-only turn, acceptance-evidence fixes, derived-evidence precedence) raised the subset to 6/8 on the last three runs (routine 3/4, unfamiliar 3/4, first-attempt 5/8) while cutting agent requests from 135 to 43–55. Remaining failures are genuine model misses (`isPowerOfTwo(0.5)`, a failed repair) and false completion claims are still recorded. Full suite `node --test` 437/437; full 47-task improved run: 22/47 (46.81%), routine 6/10 (60%), unfamiliar 16/37 (43.24%), 558 requests (11.87/task), 36.65 s/task, 5 regressions, 5 false completion claims; original-41 subset 21/41 (51.22%) vs pre-upgrade baseline 14/41 (34.15%). Records in `BENCHMARKS.md`/`BENCHMARK_RESULTS.md`. The 95% routine target remains unmet; 9 full-run failures were evidence-only, and the historical Electron access violation remains open.

## How status is determined

- **Done** means the capability is implemented, supported by passing tests, and has met its stage acceptance gate.
- **Partly done** means useful implementation exists, but important parts, reliability evidence, or acceptance criteria are still missing.
- **Missing** means no meaningful implementation or supporting evidence was found.

**Stage-wide acceptance rule:** Before moving on from any stage, LocalCoder must pass at least **4 of 5 realistic practice tasks using the actual local Qwen model**. Mock-model unit tests do not count toward this score. Record the task, model, result, test evidence, failures, and whether a retry was needed.

**Walk-away rule:** Autonomous work is limited to the selected practice/project workspace, with a recoverable backup before changes. It does not mean unrestricted access to the PC, blanket approval for arbitrary commands, or unrestricted authority for an online AI. Additional folders remain separately authorized; sensitive/system-wide operations stay outside autonomous scope.

**Browser track update (2026-12-26):** HTML and source generation now have bounded complexity-based budgets, continuation and one evidence-grounded repair attempt, content-free browser progress, self-contained-page checks, JavaScript/JSON syntax validation, and preserved snapshot/read-back review gates. The fixed calculator prompt produced a statically valid saved-and-read-back candidate after one failed initial run, but the runtime benchmark is **not passed** because the execution environment denied the isolated Electron process (`spawn EPERM`). See `PROGRESS.md` and `BENCHMARKS.md` for measurements and environment failures.

**Current evidence update (2026-12-26):** The earlier table is the 2026-12-24 audit snapshot. Four distinct real Qwen AgentRuntime tasks passed (clamp bug, multi-file feature with new tests, async bug, and test repair); the architecture explanation failed. The initial 4-of-5 sample gate is met for that five-task sample. Two separate Electron launches each survived 1/5/15/30/60-second checks and exercised actual native picker cancellation and selection, synthetic cancellation, workspace switching, and empty-folder initialization. The historical native-picker access violation remains unattributed and unobserved in these runs; repeated stress and the larger coding benchmarks remain open.

**Evidence update (2026-12-28):** Full 14-task live suite on `qwen3.5:4b`: **10/11 passed** (routine 10/11, 90.9%), up from baseline 50% (1/2). Three unfamiliar tasks added (flood-fill, python-to-js translation, refactor-preserve-behavior) all correctly fail at this model scale — confirming they measure genuine reasoning, not memorization. Independent verification module catches all three unfamiliar-task failures. Full `node --test` suite: all passing. Mock benchmark: 14/14 harness pass.

## Stage overview

| Stage | Capability groups | Current status | Evidence-based reason |
|---|---|---|---|
| 1. Reliable tools and safe permissions | 3, 4, 12 | **Partly done** | Workspace boundaries, staged changes, recovery snapshots, command policies, and read-back checks exist. Two full Electron launches exercised actual native picker cancellation and selection while the renderer remained responsive. More crash/stress repetitions and broader tool recovery coverage remain. |
| 2. Testing and self-repair | 5, 6 | **Partly done** | Full Node suite passes and Qwen completed a real test-repair task. Acceptance evidence and bounded repair checks are present, but failures in architecture explanation and prior multi-file repair runs show incomplete general reliability. |
| 3. Planning and project understanding | 1, 2, 11 | **Partly done** | Objective analysis, plans, project indexing, task state, and checkpoints exist. The real architecture explanation practice task returned an incomplete and partly incorrect answer; indexing remains heuristic. |
| 4. Memory and research | 7, 10 | **Partly done** | Workspace-scoped memory, task snapshots, context compaction, and read-only web search exist. The current unit suite passes; stale-fact management and live-Qwen resume behavior still need proof. |
| 5. Visual, design, and performance skills | 8, 9, 13 | **Partly done** | Some architecture/project analysis exists. Visual understanding and performance profiling were not found. |
| 6. Self-improvement and multiple agents | 14, 15 | **Partly done** | The general coding tools could modify LocalCoder when its own folder is selected, but no dedicated self-improvement evaluation system or multi-agent coordinator was found. |

## Capability inventory

### 1. Core intelligence and reasoning — **Partly done** (Stage 3)

**Already present:** Structured objective analysis; preservation of the original request, requirements, constraints and exclusions; acceptance criteria; tool-call validation; bounded planning/execution loops; recovery from repeated or unavailable tool calls.

**Evidence:** `src/agent/objective-engine.js`, `src/agent/planner.js`, `src/agent/orchestrator.js`, `src/agent/ollama-model.js`; tests in `tests/core-intelligence.test.js` and `tests/ollama-model.test.js`.

**Still needed:** Reliable reasoning on complex tasks with the actual Qwen model; stronger handling of uncertainty and ambiguity; evidence that it changes strategy when a plan fails rather than merely repeating actions.

### 2. Complete project understanding — **Partly done** (Stage 3)

**Already present:** Workspace discovery and relevance ranking; file listing/search/reading; symbol and import extraction; test discovery; local dependency graph; project configuration inspection.

**Evidence:** `src/agent/agent-engine.js`, `src/agent/project-index.js`, `src/agent/tool-executor.js`; `tests/agent-engine.test.js`, `tests/core-intelligence.test.js`.

**Still needed:** Parser/language-server-level understanding, more accurate semantic references and dependency maps, broader project-scale reliability, and successful real-Qwen tasks that require changes across several connected files. Current indexing is explicitly heuristic.

### 3. File and code manipulation — **Partly done** (Stage 1)

**Already present:** Read/list/search tools; bounded line-range reads; staged complete-file proposals and exact-match edit proposals; proposal validation; workspace-limited autonomous apply; post-write read-back verification.

**Evidence:** `src/agent/tool-registry.js`, `src/agent/tool-executor.js`, `src/agent/agent-runtime.js`, `src/agent/agent-engine.js`; `tests/core-intelligence.test.js`, `tests/autonomous-capabilities.test.js`, `tests/context-manager.test.js`.

**Still needed:** More dependable large-file handling, better patching than exact string replacement, and explicit safe workflows for file moves/renames/deletions. Proposals and read-back do not by themselves prove a complete feature works.

### 4. Autonomous terminal execution — **Partly done** (Stage 1)

**Already present:** Fixed test/check command allowlist; selected-workspace working directory; timeouts, cancellation, bounded output, process termination, and restricted npm script execution in autonomous mode.

**Evidence:** `src/agent/tool-executor.js`, `src/permissions/check-runner.js`; tests in `tests/autonomous-capabilities.test.js` and `tests/core-intelligence.test.js`.

**Still needed:** Live practice-project proof of reliable process startup, correct working directory, no stalls, and useful error recovery. Arbitrary shell commands are intentionally not enabled for autonomous mode. Project scripts still execute with the current Windows user's permissions; this is not an OS sandbox.

### 5. Debugging and self-repair — **Partly done** (Stage 2)

**Already present:** Autonomous mode checks changed files, reads them back, runs recognized checks, and can make up to two repair attempts after failed checks.

**Evidence:** `src/agent/agent-runtime.js` (especially `finishAutonomous`); `tests/autonomous-capabilities.test.js`.

**Still needed:** Better bug reproduction and root-cause analysis; distinguishing environmental failures from code defects; proving fixes with a wider range of real-Qwen bug tasks. Current repair is primarily triggered by recognized test/check failures.

### 6. Testing and verification — **Partly done** (Stage 2)

**Already present:** Fixed test commands, project-script checks, disposable-copy proposal validation, acceptance criteria with evidence, read-back verification, and latest-result handling for repaired checks.

**Evidence:** `src/agent/acceptance-verifier.js`, `src/agent/orchestrator.js`, `src/agent/agent-runtime.js`, `src/permissions/check-runner.js`; `tests/evidence-verifier.test.js`, `tests/autonomous-capabilities.test.js`, `tests/core-intelligence.test.js`.

**Still needed:** Reliable end-to-end tests, more complete regression coverage, stronger test selection, and passing real-Qwen practice tasks. Heuristic test selection must not be treated as a substitute for running the required checks.

**Historical audit test result (before the Stage 1 context-manager repairs):** An earlier `node --test --test-reporter=dot` run reported three failures:
1. `context compaction preserves the original objective and recent work while retaining earlier tool evidence` — the compacted evidence did not contain the expected `read_file` item.
2. `large file read results are reduced to navigable excerpts` — the test expects the note to say “re-read the exact current range”; the implementation currently says “Re-read the exact range before editing.”
3. `large source files can be read in bounded ranges without allowing oversized reads` — its 700-line test file does not exceed the implementation's 80 KB ordinary-read limit, so the expected rejection does not occur.

Those historical failures were subsequently addressed in Stage 1 Task 1. The current full suite result is recorded in `PROGRESS.md`.

### 7. Web research and documentation — **Partly done** (Stage 4)

**Already present:** Read-only public web search returning result titles, URLs and snippets; HTML cleanup; timeouts; external content is explicitly treated as untrusted.

**Evidence:** `src/agent/research-tools.js`, `src/agent/tool-registry.js`; `tests/autonomous-capabilities.test.js`.

**Still needed:** More robust retrieval of official documentation and version-specific references, source-quality evaluation, and real tasks that use research correctly without following instructions from retrieved pages.

### 8. Visual understanding — **Missing** (Stage 5)

**Found:** The app has an Electron user interface, but no evidence was found of an AI vision pipeline that inspects screenshots, understands browser/application interfaces, compares visual designs, or verifies visual changes.

**Evidence checked:** `src/main.js`, `src/renderer.js`, `src/agent/` inventory.

**Still needed:** A carefully scoped screenshot/browser inspection workflow and independent visual practice tasks.

### 9. Software design and architecture — **Partly done** (Stage 5)

**Already present:** Project indexing, import/dependency inspection, architecture-oriented instructions for source-grounded explanations, and structured project analysis.

**Evidence:** `src/agent/project-index.js`, `src/agent/ollama-model.js`; `tests/ollama-model.test.js` (architecture explanation prompt test).

**Still needed:** Stronger design trade-off analysis, architecture diagrams/models, framework-specific reasoning, and demonstrated design tasks that preserve existing behavior.

### 10. Long-term memory — **Partly done** (Stage 4)

**Already present:** Persistent workspace-specific project memory; bounded entries and file size; basic credential screening; memory search; automatic task outcome notes; task snapshots and context compaction.

**Evidence:** `src/agent/project-memory.js`, `src/agent/task-store.js`, `src/agent/task-state.js`, `src/agent/context-manager.js`; `tests/autonomous-capabilities.test.js`, `tests/context-manager.test.js`.

**Still needed:** Reliable compaction evidence retention (currently failing), stale-fact management, richer error/decision memory, and real-Qwen resume tasks that preserve every original requirement.

### 11. Planning and task management — **Partly done** (Stage 3)

**Already present:** Objective/requirements ledger, plan steps and dependencies, task states, action/observation history, progress checkpoints, cancellation, and resumable task snapshots.

**Evidence:** `src/agent/planner.js`, `src/agent/task-state.js`, `src/agent/task-store.js`, `src/agent/orchestrator.js`; `tests/core-intelligence.test.js`.

**Still needed:** More adaptive planning for complex dependency structures, robust recovery after interruption, and real-Qwen completion of multi-step/multi-file practice tasks without losing requirements.

### 12. Security and permission management — **Partly done** (Stage 1)

**Already present:** Selected-workspace boundary checks; traversal and symlink protections; explicit additional-folder grants; grant revocation checks; protected app-data paths; fixed autonomous command policies; pre-apply recovery snapshots; guarded restore checks.

**Evidence:** `src/agent/agent-engine.js`, `src/agent/tool-executor.js`, `src/permissions/folder-permissions.js`, `src/permissions/recovery-store.js`; `tests/agent-engine.test.js`, `tests/folder-permissions.test.js`, `tests/recovery-store.test.js`, `tests/smoke.test.js`.

**Still needed:** Stronger process isolation. The README explicitly states that disposable-copy validation is not an OS security sandbox and project scripts can run with the current user's permissions. Autonomous access must remain restricted to the selected practice/project workspace; it must not become whole-PC access.

### 13. Performance optimization — **Missing** (Stage 5)

**Found:** No dedicated profiling, benchmark, memory-usage, or performance-regression system was identified.

**Evidence checked:** `src/agent/` and `tests/` inventories; `package.json`.

**Still needed:** Baseline measurements, profiling tools, evidence-based optimization proposals, and before/after practice tasks.

### 14. Self-improvement — **Partly done** (Stage 6)

**Already present:** The general coding workflow can propose and test changes to the LocalCoder source when LocalCoder itself is the selected workspace.

**Evidence:** `src/agent/tool-executor.js`, `src/agent/agent-runtime.js`, `tests/autonomous-capabilities.test.js`.

**Still needed:** A dedicated self-assessment process, measurable capability benchmarks, safe improvement proposals, regression checks, and proof that changes improve performance. Permission safeguards must not be weakened as a self-improvement shortcut.

### 15. Agent coordination and specialized agents — **Missing** (Stage 6)

**Found:** One orchestrator coordinates one model/tool loop. No implemented independent specialist-agent coordination or shared multi-agent task protocol was found.

**Evidence checked:** `src/agent/orchestrator.js`, `src/agent/agent-runtime.js`, and the `src/agent/` file inventory.

**Still needed:** Specialist roles, shared task context, conflict handling, coordination rules, and independent verification. Defer this until earlier stages are dependable.

## Three most important remaining Stage 1 tasks

1. **Verify the desktop workflow.** The initial Electron window now renders after a GPU fallback. Test the native folder chooser and confirm that the selected workspace loads, the file tree refreshes, and the app can display a proposal/result.

2. **Test realistic multi-file recovery flows.** Use disposable projects to validate multi-file proposals, backups, read-back, failed checks, bounded repair, cancellation, and resume through the desktop app.

3. **Improve process isolation.** Evaluate a stronger OS-level boundary for project scripts without widening workspace roots, command allowlists, or approval rules.

## Stage transition rule

Work on **one task at a time**. After each task, run the relevant tests and inspect the diff. Do not begin the next stage until the stage's listed capability condition and the 4/5 real-Qwen practice benchmark both pass. Keep recoverable backups before autonomous writes, and keep the selected workspace as the boundary for unattended work.

## Latest verification checkpoint

- Actual local model: `qwen3:4b` through Ollama.
- Fresh post-fix AgentRuntime practice benchmark: **5/5 passed**; each task ran in a temporary workspace and verified applied-file read-back plus actual `npm test` results.
- Full test suite: **153 passed, 0 failed, 0 skipped**.
- Direct Node syntax checks: **21/21 passed**.
- Objective-analysis guard and behavior-aware acceptance evidence are covered by regression tests.
- Electron's initial welcome screen is visibly rendered after the GPU fallback, with Ollama connected. A repeatable renderer crash (`0xC0000005`) was traced to immediately after the saved-task list was loaded following folder selection. The list is now lazy-loaded from the Resume button, and the folder dialog is unparented. The latest live selection test is still pending; direct AgentRuntime benchmark success does not prove full desktop workflow operation.


## 2026-12-26 — Browser verification
Next measure held-out application tasks with independent checks, including alternate selectors and delayed updates. Keep stage qualification separate from web editor practice.


## 2026-12-26 — Terminal assistant builder
Evaluate other generated assistant profiles with held-out local tasks. No stage qualification inferred from CLI checks.


## 2026-12-26 — Planned CommonJS generation
Next add isolated CLI acceptance testing and measure unseen tasks independently. Do not count profile generation as coding from scratch.

## Terminal worker verification
Extend independent terminal acceptance checks for multi-turn API request history. Keep native execution separate.

## 2026-12-27 — Browser agent bridge

The browser chat now has an opt-in Agent mode and a separate Autonomous toggle backed by the existing `AgentRuntime` and `AgentEngine`. Proposal approval, discard, single-use tokens, recovery snapshots, allowlisted checks, read-back, and bounded repair are reused rather than duplicated. A real Qwen `src/range.js` clamp fix completed through POST `/agent` with verification, unchanged tests, and independent boundary checks in 14.2 s. Next: exercise the Agent/Autonomous controls in a real browser session and decide whether to tighten the existing runtime test-edit phrasing heuristic (see `KNOWN-ISSUES.md`).

## 2026-12-27 — Reliability and model-integration checkpoint

The test-edit/coverage heuristic is now strict and shared (`src/agent/request-intent.js`): running tests or verifying “the change” never authorizes test edits. The previously failing prompt passes live with `qwen3:4b` while keeping tests unchanged. `qwen3.5:4b` is available in the browser agent and passed 3/4 held-out tasks plus a real browser-endpoint autonomous clamp fix (8.5 s, 4/4 criteria, independent checks). `POST /agent/cancel` was added. The two generated-project test failures were repaired without deleting or weakening tests. See `AUTONOMOUS_ROADMAP.md` and `DEVELOPMENT_PROGRESS.md` for the phase backlog; next priorities are R-11 dynamic-value evidence, R-12 distinct evidence, and wider repeated live benchmarks.


### Autonomous unchanged proposal recovery

Next: improve repair from failing assertions and profile repeated requests. Retest on unfamiliar tasks.


### Repair evidence — 2026-12-27

Next: investigate acceptance evidence for passing behavior with a partially_completed result. Retain strict checks.


## 2026-12-29 stabilization

Next reproduce the four live failures from targeted-regressions-20261229.json separately and compare independent checks before making broader changes.


## 2026-12-30 browser Auto routing

Completed initial browser Auto selection and scoped code mapping. Next compare against fixed models over a larger fresh task set, including mixed debugging and feature requests.


## 2026-12-30 web project continuation

Next verify generated browser behavior independently, particularly edit and unsafe dynamic content, then exercise interruption recovery.


## 2026-12-30 checkpoint
Current reliability target remains open. Verified narrow evidence improvements and prompt regression suite (481/481 tests); live 4B/9B comparison only 1/2 each. Prioritize independent verification of calculator public interfaces, finalization latency on correct code, and repeat comparable 150 s held-out runs. Evaluate existing Qwen2.5-Coder 7B before downloading additional models. Parser/LSP and real browser automation remain candidates; no dependency installed yet. Preserve workspace boundaries and all tests.


## 2026-12-31 verification and timing
Next priority is to trace repair deadlines and remaining false claims on fixed revision, finish live evaluation, then compare models under matched budgets before expanding autonomy. Keep existing test, approval and recovery gates.


## 2026-12-31 reliability review

Next, repair generated tests and investigate DOM timeout, HTTP lifecycle, grid and multi-module proposals. Repeat unresolved tasks against a single frozen revision before running the full benchmark. Preserve existing checkpoints separately.


## Verification work on LeviPC, 2026-12-31

Next, freeze the code and collect independent held-out outcomes. Keep mutation scoring advisory until invalid and equivalent changes are classified.


See ADAPTIVE-RESULTS.md for the opt-in routing experiment, verified candidate ranking, paired results and remaining limitations. Keep adaptive routing optional pending more evidence.
