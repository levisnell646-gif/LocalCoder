# LocalCoder Progress

## 2026-12-30 — Candidate rollback, no-logging evidence, and repair diagnosis fixes

- **Candidate preservation/rollback:** Added `src/agent/candidate-state.js` (`normalizeStatePath`, `captureCandidateState`, `restoreCandidateState`, `buildCandidateStateQuality`, `assessCandidateRegression`) and integrated it into `AgentRuntime.finishAutonomous`. Before each repair apply, workspace files and expected applied contents are captured; after checks/evidence, test/acceptance/export regressions trigger restoration of modified/deleted/created files, removal of stale observations/checks for the rollback attempt, a `candidate_rollback` observation, and a `rolledBackRepairs` result field. Safety bounds: workspace-relative paths only, symlink refusal, 1 MB file cap, expected-content equality before overwrite. Backup: `src/agent/agent-runtime.js.pre-candidate-rollback-20261230.bak`.
- **Tests for rollback:** `tests/candidate-state.test.js` covers capture/restore, overwrite refusal, and quality regression/progress detection. `tests/candidate-rollback.test.js` runs the mock runtime through failing -> partial -> regressing repair and verifies restoration of the partial passing implementation and `rolledBackRepairs`. The integration test caught that command-level output lacked progress parsing; `parseCheckProgress` now extracts pass/fail counts and titles from Node/TAP output.
- **No-logging evidence fix (longest-run false negative):** `.lc-review23-fresh.json` showed `hold-longestrun` passed tests and examples but left only `ca_4` unverified because `simpleNoLogging` rejected valid `Array.isArray(input)`. Added TypeScript-AST `loggingAnalysis(source)` in `src/agent/repair-evidence.js` (detects console references/aliases/destructuring, process output streams and aliases, logging modules, logger methods; ignores ordinary helpers and `Math.log`). Wired it into the broadened no-logging criterion in `buildAutonomousAcceptanceEvidence`; kept conservative `simpleNoLogging` and its existing tests intact. Backup: `src/agent/repair-evidence.js.pre-nologging-20261230.bak`. Added `tests/no-logging-evidence.test.js` with AST cases and a runtime mock task whose no-logging criterion uses `Array.isArray`.
- **Repair diagnosis fixes:** `src/agent/root-cause-debugger.js` now ignores runtime calls to property methods when checking top-level function declarations (e.g. `a.replace is not a function` is reported as a receiver/type issue, not a missing standalone `a.replace` function), emits `null-access` hypotheses for `Cannot read properties of null/undefined (reading ...)` with bounds/input-guard guidance, detects missing named exports and missing namespace property exports from required modules, tracks top-level variable declarations, and only verifies namespace/import export hypotheses where independently checkable. Backup: `src/agent/root-cause-debugger.js.pre-property-type-fix-20261230.bak`. Extended `tests/root-cause-debugger.test.js` for property-receiver, null-access, and namespace export cases.
- **Required-return contract check:** Added `checkRequiredReturns(request, changes)` in `src/agent/return-contract.js` and wired it into `propose_changes` validation in `src/agent/orchestrator.js`. When a request specifies a return value, proposed JS functions must return a value on every non-throwing path; bare `return;`, `return undefined;`, and missing returns are rejected with correction guidance (e.g. return the grid from bounds/empty guards), while nested callback returns and expression-bodied arrows are ignored. Backups: `src/agent/return-contract.js.pre-required-return-20261230.bak`, `src/agent/orchestrator.js.pre-required-return-20261230.bak`. Regression added in `tests/contract-integrity.test.js`.
- **Verification:** `node --test` → **522 passed, 0 failed, 0 skipped**; focused rollback/repair/contract/no-logging run 25/25 passed. No new live benchmark run was performed, so the latest full 47-task live score remains **22/47 (46.81%)** and the 95% routine target remains unmet. The code-level fixes target the fresh longest-run evidence gap and the anagram/flood-fill v4 failure modes, but fresh live reruns are still needed before claiming improved live accuracy.

## 2026-12-29 — Partial Kilo recovery, controlled 8-task experiments, and reliability fixes

**Recovered partial Kilo run (not a completed benchmark):** The manually stopped Kilo benchmark left `%TEMP%/kilo/exp-configA.json` with 5 completed task lines (comprehension-pricing PASS, bugfix-clamp-range FAIL, planning-mathx-helpers FAIL, algorithm-binary-search PASS, algorithm-palindrome FAIL) and no summary, metrics, or configuration definition. Artifacts are preserved under `benchmark-artifacts/partial-configA-interrupted-20261229.*` with `completedBenchmark: false`. The in-flight `debug-off-by-one` workspace and memory were preserved separately and are not counted. No benchmark subprocesses remained; the idle Kilo CLI processes were left untouched. Partial summary: 2/5 passed (40%), routine 1/3 (33.33%), unfamiliar 1/2 (50%), 2 repair attempts, 0 repaired passes, avg 41.06 s; model calls/tokens not captured.

**Controlled 8-task experiments (live `qwen3.5:4b`, timeout 150 s, candidate repair ON):** Same ordered subset: comprehension-pricing, bugfix-clamp-range, multifile-stats-range, planning-mathx-helpers, algorithm-binary-search, algorithm-palindrome, debug-off-by-one, debug-null-handling. These are NOT full benchmarks; each configuration got one sequential run.
- Exp 1, advisory review ON (`LOCALCODER_LOCAL_REVIEW=1`): 5/8 passed; routine 2/4; unfamiliar 3/4; first-attempt 4/8; 3 repair attempts, 1 repaired pass; 135 agent requests plus 10 review calls; 423,211 prompt tokens; avg 39.82 s; median 36.41 s.
- Exp 2, review OFF (`LOCALCODER_LOCAL_REVIEW=0`): 4/8 passed; routine 2/4; unfamiliar 2/4; first-attempt 3/8; 4 repair attempts, 1 repaired pass; 135 agent requests; 415,130 prompt tokens; avg 25.87 s; median 19.70 s. Review cost 10 calls and about 14 s/task in this pair; the accuracy difference is within single-run variance.
- Improvements from Exp 1/2 failure evidence (backup: `backups/experiment-improvements-20261229/`, SHA-256 manifest; test backups use `.bak` so `node --test` ignores them):
  - `ToolExecutor.resolvePath` recovers `@external/<workspace-name>/<path>` and `@external/./<path>` while still rejecting unknown external folder IDs. `read_file`/`read_file_range` return a clear missing-file error pointing to `propose_changes`; `search_files` rejects a file path with a directory-only message. Tool descriptions warn not to prefix workspace files with `@external`.
  - `AgentOrchestrator` adds a bounded investigation budget for code-change tasks: after 8 tool/blocked actions without a staged proposal it forces a proposal-only turn; a second nudge fires at 16 actions; at most 2 nudges.
  - `buildAutonomousAcceptanceEvidence` now covers test-creation criteria, named test-file coverage wording, unchanged-file "has not been modified" wording, non-return behavior wording, and behavior picks from relevant passing test lines. No-test-edit and test-execution classification use the criterion description, so verification notes such as "Do not modify tests" or "Run the tests" no longer hide behavior evidence. `finishAutonomous` lets derived evidence take precedence over passed model-supplied citations so weak duplicates cannot hide grounded evidence.
  - Tests added for path/message behavior, the investigation budget, evidence wording, and derived-evidence precedence. Full `node --test`: **437 passed, 0 failed**.
- Exp 3, improved v1 with review OFF: 5/8 (routine 2/4, unfamiliar 3/4); first-attempt 5/8; 5 repair attempts, 0 repaired passes; 66 requests; avg 18.18 s. `multifile-stats-range` and `planning-mathx-helpers` now PASS; failures were evidence gaps (model-supplied citations displaced derived evidence; unhandled criterion phrasings).
- Exp 4, improved v2 with review OFF: 6/8 (routine 3/4, unfamiliar 3/4); first-attempt 5/8; 3 repair attempts, 1 repaired pass; 48 requests; avg 16.32 s; median 14.43 s. `comprehension-pricing` and `algorithm-binary-search` now PASS; remaining failures were behavior criteria hidden by verification phrasing.
- Exp 5, improved v3 with review OFF: 6/8; 43 requests; avg 13.72 s; median 13.89 s; 1 false completion claim (`planning-mathx-helpers`: model tests passed but independent verify failed `isPowerOfTwo(0.5) === false`); `bugfix-clamp-range` PASS; `algorithm-palindrome` still had an evidence gap.
- Exp 6, improved v4 with review OFF: 6/8 (routine 3/4, unfamiliar 3/4); first-attempt 5/8; 4 repair attempts, 1 repaired pass; 55 requests; avg 15.75 s; median 12.90 s; 1 false completion claim; 0 regressions. `algorithm-palindrome` PASS; failures were genuine model errors (`planning-mathx-helpers` non-integer edge case with false completion claim; `debug-off-by-one` repair left an empty-array throw and failing tests).
- Artifacts: `benchmark-artifacts/experiment-20261229-controlled-comparison.json` (all six runs), `benchmark-artifacts/experiment-20261229-review-toggle-comparison.json` (Exp 1 vs 2), and per-run `.json`/`.log` files.
- Promising configuration identified: review OFF plus the improved code held 6/8 on three consecutive runs and cut agent requests from 135 to 43–55.
- Full 47-task benchmark (review OFF, improved code, 150 s timeout): **22/47 passed (46.81%)**, routine 6/10 (60%), unfamiliar 16/37 (43.24%), first-attempt 18/47 (38.30%), 33 repair attempts (4 repaired passes, 20%), 558 requests (11.87/task), avg 36.65 s, median 22.01 s, 5 regressions, 5 false completion claims. Original-41 subset: 21/41 (51.22%) vs pre-upgrade baseline 14/41 (34.15%); the prior Phase 7 upgraded run was 17/47 (36.17%) with 1,133 model calls. Report: `benchmark-artifacts/full-qwen35-47-improved-20261229.json`/`.log` (harness exit 1 because live regressions occurred). Failure breakdown: 9 evidence-only failures (verify passed, tests passed, 1–3 criteria unverified), 2 timeouts at 150 s with verification already passed, 5 false completion claims, 5 regressions, and the remainder were genuine model errors or syntax errors. The 95% routine target is still unmet.

## 2026-12-29 — Phases 1–7 reliability upgrade (local Ollama only)

**Scope:** Implemented Phases 1–7 in order with targeted tests, backups, and benchmark evidence. No paid APIs, new dependencies, or cloud inference were added. All changes remain uncommitted; backups are under `backups/phase1-20261229` through `backups/phase7-20261229`.

**Phase 1 — diagnostic output preservation**
- Rewrote bounded output selection in `src/agent/test-diagnostics.js` as line-aware `selectDiagnosticOutput(output, { maxChars })`: preserves error/test-failure blocks at the beginning, middle, or end of very long logs, prioritizes diagnostics over passing output, emits explicit omission markers, and keeps head/tail of oversized single lines. Wired into `diagnoseTestOutput`, `agent-runtime.js`, `independent-verifier.js`, and `self-improvement.js`.
- Added `tests/diagnostic-output.test.js` with long-log regressions; targeted 33/33 passed and full suite at the milestone was 389/389.

**Phase 2 — isolated candidate repairs**
- Added `src/agent/candidate-repair.js`: validates/deduplicates up to three candidate repairs, evaluates each sequentially in disposable workspace copies using the authorized `ToolExecutor` `run_tests` path, rejects disallowed test edits/regressions, and selects deterministically by verified fixed/pass metrics then minimal changed bytes (never model preference or candidate order). Original workspace stays unchanged when no candidate verifies.
- Integrated into `AgentRuntime.finishAutonomous` for hard test failures when a non-mock model/repaired generator is available; enabled via constructor flag or `LOCALCODER_CANDIDATE_REPAIR` (default on; set `0` to disable). Added `tests/candidate-repair.test.js` (5 tests + runtime integration).

**Phase 3 — persistent verified experience memory**
- Added `src/agent/experience-memory.js` (`ExperienceStore`): verified-only persistence, deterministic task categorization, failure signatures, evidence root causes, corrections, failed approaches, reuse history, confidence updates, deduplication, consolidation, and credential screening via shared `safeMemoryText`. Unverified lessons are rejected.
- Runtime retrieves relevant experiences on failures, injects verified guidance into repair/candidate prompts, prevents repeated failed approaches, and records only independently verified completions (with task/request provenance for Phase 6). Added `tests/experience-memory.test.js` (5 tests, including runtime record/retrieve/reuse).

**Phase 4 — evidence-priority context budgeting**
- Rewrote `src/agent/context-manager.js` with explicit priority ordering: current implementation, proposal, relevant dependencies, failure evidence, verified prior solutions, recent actions, then other content. Removes duplicate system messages and stale/duplicate evidence, retains diagnostic-first test output, performs bounded compaction, and includes verified experiences in continuity context while preserving the public API.
- Added `tests/context-budget-priority.test.js`; existing context/browser tests continued to pass.

**Phase 5 — advisory local independent review**
- Added `src/agent/local-review.js`: `reviewWithLocalModels` uses `ModelOrchestrator` to load local review models sequentially (primary `qwen3.5:4b`, alternative `qwen2.5-coder:7b` on failure/concerns/blocking risk, optional `gpt-oss:20b` for hard reasoning when explicitly enabled and installed). Reviews logic, edge cases, requirements, security, and test coverage into structured findings. Results are always `advisoryOnly: true` and `functionalTestingReplaced: false`; reviewer output never overrides functional testing or acceptance verification.
- Integrated into verified completed autonomous runs with applied files; unreachable/failed review becomes `verdict: "unavailable"` without blocking. Added `tests/local-review.test.js` (8 tests); `ModelOrchestrator.ensureLoaded` supports explicit models and avoids redundant reloading. Live browser/main/benchmark wiring enables review unless `LOCALCODER_LOCAL_REVIEW=0`; hard reasoning is opt-in via `LOCALCODER_REVIEW_HARD_REASONING=1`.

**Phase 6 — feedback dataset pipeline (GEPA / Unsloth)**
- Added `src/agent/feedback-export.js` and CLI `scripts/export-feedback.js` (`npm run export:feedback`): exports verified experiences only into deterministic schema-v1 JSONL with `messages` (Unsloth conversational format), `gepa.task`/`gepa.reference_output`/`gepa.feedback`, input evidence, expected correction, metadata, and manifest. Splits are deterministic and disjoint by task/request group; credential-like text is re-screened at export; permanently held-out benchmark tasks (default: entire `TASKS` suite) are excluded from train/validation and `heldout.jsonl` contains evaluation prompts only with `answer_included: false`, no answers/fixtures/scripts.
- Added `taskId`/`request` provenance to experience records and runtime recording. Added `tests/feedback-export.test.js` (5 tests covering verified-only filtering, credentials, held-out exclusion by ID/request, disjoint deterministic splits, no-answer manifest, and CLI).

**Phase 7 — benchmark metrics, coverage, and live comparison**
- Extended `scripts/benchmark-suite.js` to record and summarize first-attempt success, final verified success, successful repair rate, regression rate, average model calls (agent + advisory review calls), average/median completion time, and false completion claims. Reports include explicit metric definitions and `baselineComparable` summary for the original 41 tasks.
- Added six unfamiliar coverage tasks (47 total, 37 unfamiliar) covering DOM rendering (`dom-render-list`), persistent JSON storage (`storage-json-store`), local-fixture HTTP API (`api-local-fixture-client`), async retry (`async-retry-operation`), error handling (`debug-error-validation`), and regression prevention (`regression-preserve-utils`). Original 41 tasks remain identifiable via `baselineTask`.
- Added `tests/benchmark-metrics.test.js` (4 tests, including end-to-end false-completion-claim detection). Mock harness: **46/47** (same known acceptance-evidence limitation on existing `refactor-remove-dead-code`; original 41 subset 40/41, all 6 coverage tasks pass without false claims).
- Preserved original full live baseline raw output at `benchmark-artifacts/baseline-qwen35-41-20261228.txt` (41 tasks, `qwen3.5:4b`, single attempt): **14/41 passed (34.15%)**, routine 7/10 (70%), unfamiliar 7/31 (22.58%), first-attempt success 9/41 (21.95%), 31 tasks had repair attempts with 5 eventually verified (task-level successful repair rate 16.13%), 48 repair attempts total, 485 agent requests (11.83/task), 1,306,457 ms total (31.86 s/task), 5 benchmark regressions (12.20%). Baseline false-completion claims were not recorded in the preserved log and are not fabricated.
- `BENCHMARKS.md`, `BENCHMARK_RESULTS.md`, `KNOWN-ISSUES.md`, `ARCHITECTURE.md`, and `ROADMAP.md` record the phase evidence and honest limitations. Live upgraded comparison run is tracked in `benchmark-artifacts/` and appended to `BENCHMARK_RESULTS.md`; only measured results are reported.

**Verification (as of Phase 6/7 code freeze before live run)**
- `node --test`: **419 tests, 419 passed, 0 failed, 0 skipped**.
- `npm run check` (invoked via `cmd /c` because PowerShell execution policy blocks the `.ps1` shim): **PASS** for all edited/new source and scripts.

Last updated: 2026-12-29

## 2026-12-28 — Multi-model orchestration, model-driven self-improvement, and 30+ unfamiliar benchmarks

**Scope:** Added Phase 3 model-driven self-improvement loop and Phase 4 multi-model orchestration; expanded Phase 5 benchmark suite to 30 unfamiliar tasks (41 total); recorded live baseline with qwen3.5:4b.

**Files changed:**
- `src/agent/model-orchestrator.js` — NEW. ModelOrchestrator manages role-based model routing (planner, coder, critic, verifier, reasoner) with sequential load/unload via Ollama keep_alive so at most one model resides in VRAM at a time (8 GB VRAM / 16 GB RAM). Falls back to the default model when a specialized model is unavailable. Lists installed models, detects capabilities via /api/show, and tracks per-role performance metrics without storing prompt text.
- `src/agent/ollama-model.js` — Integrated optional ModelOrchestrator: when attached, `chat` delegates to `chatViaOrchestrator` (ensureLoaded + sequential load/unload) and `resolveModelForRole` reports the orchestrator's role model. Backward compatible when no orchestrator is attached. Added critic/verifier/reasoner role model config (LOCALCODER_CRITIC_MODEL, LOCALCODER_VERIFIER_MODEL, LOCALCODER_REASONER_MODEL).
- `src/agent/autonomous-self-improvement.js` — Rewrote the self-improvement loop to generate REAL model-driven candidate code changes (not placeholders): read the weak file, ask the local model for a complete replacement via a strict JSON schema, validate the candidate, evaluate baseline vs candidate in isolated disposable copies, compare results, reject regressions, retain verified discoveries, and issue a human approval token before any active write. `evaluateProposedCandidate` and `applyApprovedCandidate` preserve the approval-token gate.
- `scripts/benchmark-suite.js` — Expanded UNFAMILIAR_TASKS from 3 to 30 tasks (41 total including 11 routine), covering algorithm-synthesis, debugging, refactoring, multi-file programming, application creation, and natural-language comprehension. Each task has an independent executable `verify()` (freshRequire + direct assertions, never trusting agent output) and a mock reference solution. Fixed runStage to await async verify functions.
- `tests/model-orchestrator.test.js` — NEW. 16 tests covering role routing, sequential unload, installed-model listing, capability detection, and OllamaModel delegation.
- `tests/autonomous-self-improvement-model.test.js` — NEW. 10 tests covering candidate generation, baseline comparison, regression rejection, protected-path rejection, pending-without-model, and approval-token flow.
- `tests/model-orchestrator.test.js` expanded with OllamaModel integration tests.

**Mock benchmark:** 40/41 tasks pass (routine 10/10 = 100%). The single failure (refactor-remove-dead-code) is a genuine agent acceptance-evidence limitation, correctly measured, not a harness bug.

**Live baseline (qwen3.5:4b, 11-task subset, real AgentRuntime + independent verification): 6/11 passed (54.5%). Routine 3/4 (75%); unfamiliar 3/7 (42.9%). Passed: bugfix-clamp-range, multifile-stats-range, algorithm-binary-search, debug-off-by-one, comprehension-pricing, algorithm-palindrome. Failed: refactor-extract-function, app-todo, planning-mathx-helpers, multifile-calculator, app-password-validator. Far below the 95% routine target; refactoring, application creation, planning, and multifile are clear improvement targets.**

**Unit tests:** Full `node --test` suite passes (350 passed, 0 failed). `node --check` passes on all edited source.

**Ollama performance (qwen3:4b):** cold ~6.4s load, warm ~1.2s, ~107 tok/s at 8K context.

Last updated: 2026-12-28

## 2026-12-28 — Agent intelligence and self-improvement expansion

**Scope:** Expanded LocalCoder into a more capable local AI coding agent with independent verification, root-cause debugging, deterministic objective analysis, adaptive planning, autonomous self-improvement, research capability, and unfamiliar benchmark tasks.

**Files changed:**
- `src/agent/independent-verifier.js` — NEW. Independent verification module distinct from agent self-assessment. Never trusts agent-provided observations. Re-reads files from disk, re-executes behavior assertions using structured validated function calls (never arbitrary model-generated expressions), and runs `node --test` independently. Uses isolated child process with path traversal and symlink protection. Exports `independentlyVerifyTask`, `verifyBehaviorAssertions`, `verifyFileExistence`, `runNodeTest`, `safeReadFile`, `isTestPath`, `validateLiteral`, `validateFunctionName`.
- `src/agent/independent-verifier.test.js` — NEW. 18 tests covering behavior assertions (correct/incorrect clamp), file existence, test-summary parsing (tap and default reporters), approx, end-to-end passing/failing task verification, literal validation, function-name validation, path traversal rejection.
- `src/agent/root-cause-debugger.js` — NEW. Hypothesis-driven root-cause analysis. Independently reads source files, builds symbol/export/import maps, classifies errors, ranks hypotheses by confidence (high/medium/low), suggests fixes, and verifies hypotheses independently. Handles reference errors, type errors, assertion mismatches, module-not-found, syntax errors, timeouts, and logic errors when no error pattern matches.
- `src/agent/root-cause-debugger.test.js` — NEW. Tests for declaration/export extraction, require extraction, reference-error hypotheses, type-error hypotheses, assertion-mismatch hypotheses, path/type detection, and safe file reading.
- `src/agent/deterministic-objective.js` — NEW. Generates acceptance criteria directly from request text using pattern matching, without model invention. Detects task type (bug-fix, feature, test-add, modify, explain, general). Extracts mentioned files, symbols, and numbers from the request (never invents new ones). Produces per-type criteria with verification paths. Falls back to deterministic criteria when the model invents unsupported numeric examples.
- `src/agent/deterministic-objective.test.js` — NEW. Tests for task type detection, number/file/symbol extraction, criteria building for all types, objective creation, no-invented-numbers guarantee.
- `src/agent/adaptive-planning.js` enhancements in `src/agent/planner.js` — Added `failureCount`, `failureHistory`, `lastFailure` to plan steps; `trackStepFailure`, `shouldReplanStep`, `generateAlternativeStep`, `markStepBlocked`, `getBlockedSteps`, `getStepFailureHistory`, `STEP_FAILURE_MAX`.
- `src/agent/planner.test.js` enhancements in `tests/adaptive-planning.test.js` — NEW. 24 tests covering plan creation, failure tracking, replanning decisions, alternative steps, blocking, and history queries.
- `src/agent/autonomous-self-improvement.js` — NEW. Autonomous self-improvement loop wrapping `SelfImprovementEvaluator`. Analyzes source for improvement candidates, runs baseline/candidate evaluation cycles, tracks improvement log (accepted/rejected/pending). Human approval gate preserved via `requestApproval`/`applyToActive`.
- `src/agent/autonomous-self-improvement.test.js` — NEW. Tests for candidate path filtering, weakness-to-candidate generation, loop construction, empty-cycle behavior, summary statistics.
- `src/agent/researcher.js` — NEW. Research capability: hypothesis generation from source analysis, hypothesis criticism with risk/feasibility scoring, controlled experiments (baseline → candidate → comparison → independent verification), and result retention in `.localcoder-research/`. Lists results and computes validation rates.
- `src/agent/researcher.test.js` — NEW. Tests for hypothesis generation, hypothesis criticism, risk scoring, and empty result listing.
- `src/agent/agent-runtime.js` — Integrated root-cause analysis into the repair loop. Runs when test commands fail or when acceptance criteria remain unverified (using synthetic checks from unmet criteria). Records observations on persistent task state across cycles.
- `src/agent/ollama-model.js` — Integrated `createDeterministicObjective` as fallback when the model invents unsupported numeric examples after retries or returns `needs_clarification`.
- `scripts/benchmark-suite.js` — Added 3 unfamiliar tasks measuring genuine intelligence: `algorithm-flood-fill` (2D flood fill), `translate-python-to-js` (Python trailing-zeros → JS), `refactor-preserve-behavior` (extract function preserving behavior). Also `scripts/unfamiliar-tasks.json` data fixture.
- `tests/unfamiliar-tasks.test.js` — Not needed; tasks validated through mock and live benchmark.

**Live benchmark results (qwen3.5:4b, full 14-task suite):**
- 10/11 passed on the original 11 routine tasks (90% routine), up from baseline 50% (1/2 on clamp+comprehension).
- Only `permission-run-tests-only-clamp` failed — independent verification passed (clamp checks true,true,true) but acceptance evidence was incomplete.
- 3 unfamiliar tasks all FAIL with qwen3.5:4b (expected for a 4B model on novel algorithm/translation/refactoring tasks): flood-fill failed on out-of-bounds edge case; trailing-zeros passed 6/7 checks (missing 5th test call); refactor passed 8/9 checks (missing calculateDiscount in test references).
- No regressions reported.

**Unit tests:** Full `node --test` suite passes (all test files, 0 failures). Mock benchmark: 14/14 passed (harness validation only).

**Security fixes in independent-verifier.js:**
- No arbitrary model-generated JavaScript execution. Behavior assertions use `functionName` + validated `args` literals only, executed in an isolated child process.
- Path traversal rejection: `../` segments and absolute paths rejected.
- Symlink protection: `fs.realpath` used; symlink targets outside workspace rejected.
- File size limit (200 KB) and regular-file-only enforcement.
- No module loading into the main agent process; all code execution is in isolated children.

**Next:** Wider repeated live benchmarking, 95% routine task target, Stage 2+ roadmap items, and continued documentation maintenance.

Last updated: 2026-12-28

**Current stage:** Stage 1/2 foundations; browser generation and execution reliability.

**Changes:** `scripts/web-edits.cjs` now selects bounded 2,400/4,000/6,000-token budgets by request complexity, chooses 8K or 16K context from source/request size, continues `done_reason: length` responses using retained output for HTML and source files, completes an HTML page when its closing body arrives, and gives failed drafts plus exact static-validation diagnostics to one bounded repair attempt. It rejects repeated output without progress, duplicate HTML IDs, and external script/stylesheet dependencies; JavaScript and JSON drafts receive syntax validation. A chunk-boundary whitespace regression was found and fixed before completion. Progress reports contain token counts, request counts, elapsed request time, and context without prompt/code text. `scripts/local-chat.cjs` exposes that status to the browser and can select an alternate localhost port using `LOCALCODER_PORT` if the default is already occupied. Save still requires the existing reviewed draft, single-use ticket, recovery snapshot, stale-content check, and byte-for-byte read-back.

**Backups:** `scripts/web-edits.cjs.before-continuation-20261226.bak`, `scripts/web-edits.cjs.before-source-continuation-20261226.bak`, `scripts/local-chat.cjs.before-generation-status-20261226.bak`, `scripts/local-chat.cjs.before-port-20261226.bak`, `tests/generation-retry.test.js.before-continuation-20261226.bak`, `tests/web-html.test.js.before-validation-20261226.bak`, and the five `*.before-web-continuation-20261226.bak` documentation copies.

**Tests:** Focused browser-generation tests: 10 passed, 0 failed, using `node --test --test-isolation=none` (Node's default test isolation itself fails to spawn under this environment). Full suite with `node --test --test-isolation=none --test-reporter=dot`: 177 passed, 3 failed because Windows returned `spawn EPERM` to existing tests invoking child processes (`core-intelligence.test.js`, `project-script.test.js`). No tests were skipped or modified to suppress these environment failures. `npm.cmd run check` and direct syntax checks for the edited browser scripts passed. The live browser JavaScript extracted from port 3179 parsed successfully with `new Function`.

**Fixed real-Qwen calculator prompt:** Exact original prompt executed through `web-edits.cjs` in an isolated temporary workspace. Attempt 1 exceeded the 6,000-token safety budget and failed to complete; the failure is retained. After adding a concise generic output target and recognizing a completed `</body>` at a token boundary, the next run generated 15,625 bytes in 2 requests, 3,155 output tokens, 32.9 s request time, at 8,192 context. Deterministic document/JavaScript checks passed; the staged file was saved through the recovery snapshot path and read back exactly. **This is not a benchmark pass:** isolated Electron launch was blocked with Windows `spawn EPERM`, so arithmetic, decimal, history, divide-by-zero, recovery, keyboard, theme, and browser runtime checks did not execute. The disposable fixture was removed by its harness.

**Context experiment:** Local Ollama `qwen3:4b`, Q4_K_M, was measured at 8,192 and 16,384 context with a fixed 128-token prompt. Both yielded approximately 118 tok/s; 16K added about 0.9 s to cold load and used `size_vram` 5.09 GB versus 3.9 GB at 8K. Concurrent `nvidia-smi` observed 6,937/8,151 MiB total GPU memory and 96% utilization during 16K inference. Context remains 8K for ordinary pages and increases to 16K only for large-source repair. This keeps roughly 1.2 GiB device headroom in the observed sample; no claim is made about all concurrent workloads.

**Browser launch:** Port 3178 was already occupied. Its root returned HTTP 200 but its page lacked the current progress client and `/status` returned 403, showing it is an older server instance. Process ownership inspection was denied by Windows. Added `LOCALCODER_PORT` support and started the updated server on 3179 without killing the unidentified listener. Verified HTTP 200, `/status` HTTP 200, progress UI present, and local `qwen3:4b` listed. A chat smoke request returned HTTP 200 from Ollama, but the answer rambled and was not a quality pass. Opened `http://127.0.0.1:3179` in Edge after restarting it with the final code; the server remains running in the active terminal session.

**Next:** Start/verify updated browser server on 3179 and open it if OS process launch allows; run current regression suite again after final changes; resume runtime calculator benchmark when Electron process creation is available. Keep the benchmark failing/unverified until its isolated UI checks pass.

Last updated: 2026-12-24

## Operating rules

- Work only inside `C:\Users\levis\Documents\AI-Workspace\LocalCoder-main`.
- Work one task at a time. Back up existing files before changing them.
- Do not delete files, alter tests to reduce coverage, weaken folder limits, broaden approvals, or change command restrictions.
- Use temporary folders for practice tests; keep their created data inside the test's temporary directory and clean it up from the test.
- Run `node --test` after changes and record the real counts.
- A stage is not complete until the actual local Qwen model passes at least 4 of 5 end-to-end practice tasks. Unit tests alone do not satisfy this gate.
- Unattended work remains confined to the selected project/practice workspace with recovery snapshots. No whole-PC access.

## Stage 1 — Reliable tools and safe permissions

<escape>### Task 1 — Repair the three failing context-manager tests</escape>

**Status:** Complete.

**Files changed:**
- `src/agent/context-manager.js`
- `tests/context-manager.test.js`

**Backups:** Verified copies in `_task1-backup-2026-12-24/`.

**Changes and reasons:**
1. Recent tool-result messages are now compacted by tool type before they are kept verbatim in the recent conversation window. This preserves useful file-read evidence without carrying oversized raw file contents into the next model prompt.
2. The retained-read note now tells the agent to re-read the exact **current** range before editing.
3. The 700-line large-file test fixture now adds padding and explicitly asserts that its byte length exceeds 80,000 bytes. The production 80 KB ordinary-read limit was not changed.

**Results:**
- Focused context-manager tests: 5 passed, 0 failed.
- Full `node --test`: 144 passed, 0 failed, 0 skipped.
- No tests were removed or skipped.

### Task 2 — Verify safe workspace operations in temporary folders

**Status:** Complete for unit/integration validation. The separate post-fix real-Qwen benchmark is recorded below.

**Files changed:**
- `tests/project-script.test.js`
- `tests/recovery-store.test.js`

**Backups:** SHA-256 verified copies and a manifest in `_stage1-task2-backup-2026-12-24/`. Original test files were 4,491 and 4,701 bytes respectively.

**New coverage:**
1. A fixed `npm test` process can be aborted while running; the result records `cancelled: true`, `passed: false`, and a cancellation message.
2. A recovery snapshot restores an existing file's original bytes and removes a file that did not exist before the change.
3. The restore operation creates an inverse snapshot; restoring that inverse returns the workspace to the post-change state.

**Existing coverage verified by the full suite:**
- Workspace path traversal, hidden/absolute paths, symlink boundaries, and explicit external-folder grants/revocation: `tests/agent-engine.test.js`, `tests/folder-permissions.test.js`.
- Multiple files applied after staging, with original bytes snapshotted first and read-back assertions: `tests/recovery-store.test.js`.
- Read-back verification and matching acceptance evidence: `tests/autonomous-capabilities.test.js`.
- Fixed/declared test-command execution, approval requirements, and script rechecking: `tests/project-script.test.js`.
- Cancellation of an in-flight model/task: `tests/core-intelligence.test.js`.

**Results:**
- Focused `node --test tests/project-script.test.js tests/recovery-store.test.js`: 11 passed, 0 failed.
- Full `node --test`: 146 passed, 0 failed, 0 skipped.
- No test was deleted, skipped, or weakened. Workspace size limits, folder limits, command allowlists, and approval behavior were not loosened.
- The new tests use OS temporary directories and clean those temporary directories in their `finally` blocks.

## Stage 1 gate — Real local Qwen

**Status:** Threshold met — 5 of 5 post-fix practice tasks completed successfully using the actual local `qwen3:4b` model through `AgentRuntime` and `OllamaModel`.

**Benchmark method:** Each task used a fresh temporary JavaScript practice project, the real local model, a staged proposal, autonomous application within that temporary workspace, file read-back verification, and the project's existing `npm test` command. Each temporary project was removed in a `finally` block. These were direct AgentRuntime tests, not desktop-UI tests and not mock-model tests.

| Task | Change | Evidence | Result |
|---|---|---|---|
| 1 | Repair `clamp` to enforce inclusive minimum/maximum bounds | One file applied and read back; three boundary tests passed; all acceptance criteria passed | **Pass** |
| 2 | Repair `isEven` for positive and negative integers | One file applied and read back; three tests passed; export preserved; acceptance verification complete | **Pass** |
| 3 | Repair `isOdd` for positive and negative integers | One file applied and read back; three tests passed; export preserved; acceptance verification complete | **Pass** |
| 4 | Repair `isPositive` for positive, zero, and negative inputs | One file applied and read back; three tests passed; acceptance verification complete | **Pass** |
| 5 | Repair `isNegative` for negative, zero, and positive inputs | One file applied and read back; three tests passed; export preserved; acceptance verification complete | **Pass** |

**Score:** 5/5 successful end-to-end AgentRuntime practice tasks. The roadmap's minimum 4/5 real-model threshold is met. These tasks primarily exercised small single-file repairs; more complex multi-file and project-scale tasks still need evaluation.

**Environment:** The local Ollama API at `http://127.0.0.1:11434/api/tags` returned HTTP 200 and listed `qwen3:4b`. Electron 35.7.5 was restored using an already-installed matching local copy. `node node_modules/electron/cli.js --version` returned `v35.7.5`.

**Desktop UI status:** The initial Electron black-screen symptom is no longer reproduced after the GPU fallback described below. The restarted window visibly renders the welcome screen, the preload bridge responds, and Ollama reports `qwen3:4b`. The native folder-selection transition has not yet been exercised end-to-end; the five benchmark tasks invoked AgentRuntime directly.

## Stage 1 objective-analysis and evidence-verification improvements

Early live-Qwen trials exposed two distinct reliability problems: objective analysis invented numeric examples before seeing project files, and the acceptance verifier could not reliably connect behavior-specific test results to behavior criteria.

**Files changed:**
- `src/agent/ollama-model.js`
- `tests/ollama-model.test.js`
- `src/agent/agent-runtime.js`
- `tests/autonomous-capabilities.test.js`

**Changes:**
1. Objective analysis now detects numeric examples in acceptance criteria that do not appear in the original request. It retries once with instructions to keep generalized behavior general; if unsupported examples remain, it does not silently accept them.
2. Autonomous evidence can match behavior criteria to relevant passing test names, while rejecting unrelated passing tests.
3. Export criteria require both a function declaration and a real export line in verified read-back content.
4. Test-suite success uses distinct observed summary evidence, avoiding reuse of individual test-title evidence.
5. Behavior matching distinguishes lower/upper/range, even/odd, and positive/zero/negative cases.

**Backups:** SHA-256 verified backups and manifests were created before changes in:
- `_stage1-task3-backup-2026-12-24/`
- `_stage1-task4-backup-2026-12-24/`
- `_stage1-task5-backup-2026-12-24/`

**Verification after these changes:**
- `node --test tests/ollama-model.test.js`: 16 passed, 0 failed.
- `node --test tests/autonomous-capabilities.test.js`: 13 passed, 0 failed.
- Full `node --test --test-reporter=dot`: 153 passed, 0 failed, 0 skipped.
- Direct `node --check` over the 21 project JavaScript files: 21 passed, 0 failed.

**Windows check-script limitation:** `npm run check` could not be used through the terminal connector because its Windows `cmd.exe` launch received the extended `\\?\\` working-directory path, rejected it, and defaulted to `C:\\Windows`. This was a launch-path error, not a JavaScript syntax error. The equivalent per-file Node syntax checks completed successfully for all 21 files; the package script itself was not changed.

## Electron startup compatibility fix

**Files changed:**
- `src/main.js`
- `tests/smoke.test.js`

**Change:** Added `app.disableHardwareAcceleration()` immediately after importing Electron and before `app.whenReady()`. The installed Electron 35.7.5 type definitions confirm this API is supported and must be called before app readiness. The reason was that an earlier normal-GPU launch lost its renderer, while the first diagnostic window that loaded the interface used GPU-disabled startup.

**Regression test:** Added a smoke test asserting the hardware-acceleration fallback is present before the `app.whenReady()` call.

**Backup:** SHA-256 verified copies and manifest in `_electron-gpu-backup-2026-12-24/`.

**Verification:**
- Focused `node --test tests/smoke.test.js`: 10 passed, 0 failed.
- Full `node --test --test-reporter=dot`: 150 passed, 0 failed, 0 skipped.
- Direct Node syntax checks: 21 of 21 JavaScript files passed.
- Restarted Electron using the updated `src/main.js`. The actual window screenshot shows the complete LocalCoder welcome screen; the page reports `readyState: complete`, the preload bridge is available, and Ollama is connected with `qwen3:4b`.

**Remaining uncertainty:** Initial rendering and Ollama connection are verified, but the workspace-selection transition has a separate renderer crash described below. Do not call workspace opening fixed until a fresh live selection remains stable.

## Workspace-selection renderer crash — diagnosis and current fix

**Observed failure:** The Electron main process remained alive, and the native picker returned a valid selected path. `fs.realpath`, workspace-root assignment, and `workspace:list` all succeeded; the root file tree returned 20–21 entries and rendered. The `agent:list-resumable` handler then loaded 18 saved task records. Immediately afterward, Chromium's renderer exited with Windows access-violation code `-1073741819` (`0xC0000005`). The same crash occurred with explicit `--disable-gpu` and `--disable-gpu-compositing`, so disabling GPU acceleration alone did not solve it.

**Changes now in the code:**
1. `dialog.showOpenDialog` for workspace selection is called without passing `mainWindow` as the dialog owner, to avoid the Electron child-window/native-dialog interaction.
2. Workspace initialization now performs only the required path selection and file-tree load. It no longer automatically calls `listResumableTasks`, refreshes authorized folders, or loads recovery snapshots in the immediate post-dialog path.
3. Saved tasks are loaded only when the user presses the newly labeled `Load saved tasks` / Resume button. `refreshResumableTasks` now reports whether any resumable task was found and bounds the button tooltip text.
4. Recovery snapshots remain loaded on demand when the Recovery panel is opened. Authorized folders are already loaded at application startup.

**Files changed:** `src/main.js`, `src/renderer.js`, `tests/smoke.test.js`.

**Backups:** SHA-256 verified before these changes in `_picker-dialog-fix-backup-2026-12-24/` and `_lazy-task-refresh-backup-2026-12-24/`.

**Verification:**
- `node --test tests/smoke.test.js`: 13 passed, 0 failed.
- Full `node --test --test-reporter=dot`: 153 passed, 0 failed, 0 skipped.
- Direct Node syntax checks across 21 project JavaScript files: 21 passed, 0 failed.

**Live confirmation still pending:** The latest app process (PID 3852) started successfully and its native folder picker was opened. It has not yet logged a folder selection. Do not claim the crash is fixed until the selected workspace remains visible and the renderer stays alive after the transition.

## Next Stage 1 work

1. Verify the latest native folder-picker build remains stable after selecting the workspace; the probable saved-task refresh trigger has been moved to an explicit Resume-button action.
2. Exercise more complex multi-file changes, recovery, cancellation, and resume through the desktop application, not only direct runtime tests.
3. Continue improving process isolation without broadening workspace roots, executable allowlists, or approval boundaries.

Do not mark the entire roadmap complete from the 5/5 benchmark alone. Stage 1's real-Qwen acceptance threshold is met, but desktop integration and stronger process isolation remain open.

## 2026-12-25 workspace reselection reliability checkpoint

**Current stage/objective:** Stage 1 — make repeated workspace selection state-safe while continuing to verify the delayed Electron renderer crash.

**Environment verified in this session:** Node.js `v26.15.1`; Electron `v35.7.5`; Ollama `0.40.26`; local model `qwen3:4b` (about 2.5 GB); `OLLAMA_CONTEXT_LENGTH=8192`; NVIDIA GeForce RTX 5060 Ti (8,151 MiB reported by `nvidia-smi`). WMI queries for CPU and system RAM returned access denied, so those specs were not independently verified. The project root has no `.git` directory. npm's PowerShell shim is blocked by execution policy; no policy setting was changed.

**Change:** `src/renderer.js` now prevents concurrent workspace-picker initialization, re-enables picker buttons in `finally`, and clears the prior workspace's resumable task ID and open-file view after successful reselection. This fixes a stale-task cross-workspace state bug and avoids overlapping renderer tree updates. It does **not** establish that the historical native renderer access violation is fixed.

**Regression coverage:** `tests/smoke.test.js` verifies single-flight selection and stale task/file-view reset. New `tests/workspace-lifecycle.test.js` dynamically executes the renderer's actual `openWorkspace` function with delayed/cancelled picker responses; it verifies overlapping clicks cause only one picker call, reselection clears the stale task, and cancellation restores the picker controls without clearing existing task state. Backups and SHA-256 records for the pre-change renderer and smoke test are in `_workspace-reselection-backup-2026-12-25/`.

**Verification:** `node tests/smoke.test.js` — 14 passed, 0 failed. `node tests/workspace-lifecycle.test.js` — 2 passed, 0 failed. `node --check` passed for the edited JS files. Sequential direct execution of all 14 test files reached 156 tests: 153 passed and 3 failed with `spawn EPERM` in `core-intelligence.test.js` and `project-script.test.js`; these tests require child processes, which this managed execution session denies. The Node test runner itself also fails to spawn its workers, so direct per-file execution was used. No tests were altered to hide these failures.

**Crash status:** Not verified. This session does not provide a usable Electron UI automation/control channel, so it could not select a workspace in the desktop window or observe renderer survival for the requested delayed interval. Existing log evidence still correlates the old crash with saved-task loading after successful tree rendering; lazy loading remains a mitigation, not a proven root-cause fix.

**Current benchmark status:** A real `qwen3:4b` Ollama API smoke request returned the exact expected text `LOCAL_MODEL_READY`; API-reported prompt tokens: 17, generated tokens: 230, wall time: 80.82 seconds. This is a connectivity/latency check, not a coding-capability pass. Existing Stage 1 practice evidence remains the earlier 5/5 direct AgentRuntime benchmark, limited to single-file repairs. No new diverse benchmark tasks were completed in this checkpoint.

**Next:** Complete and record the model smoke result; run an authorized desktop workspace-selection session when UI interaction is available; then build a repeat-selection integration regression that observes the renderer after delayed initialization. Keep the crash open until that runtime evidence exists.

## 2026-12-26 E2E harness and Ollama latency checkpoint

**Queue:** VERIFIED: IPC hook guard regression; Ollama benchmark script syntax and 3 samples; renderer lifecycle unit tests. READY: full Electron scenarios and AgentRuntime coding benchmarks. BLOCKED: Electron process launch was rejected by the environment command policy in the prior session; retry `npm run test:electron-health` in an allowed session. Crash remains unresolved.

**Changes:** Added explicit E2E-hook regression assertions to `tests/smoke.test.js`; added `scripts/electron-health.js` and `npm run test:electron-health`; added `scripts/ollama-benchmark.js` and `npm run bench:ollama`; added `AGENTS.md`. The harness launches the installed Electron binary, uses CDP/WebSocket to inspect renderer state, captures console/runtime/process failures, and checks delayed health at 1/5/15/30/60 seconds. Its workspace selection uses the explicit E2E IPC hook, not the genuine native picker. The harness currently covers initial selection and a repeated selection; cancellation and switch between different workspace roots are not yet covered.

**Ollama results (qwen3:4b, 23 prompt tokens, num_predict=64):** First request wall 5,092 ms, model load 4,353 ms, prompt evaluation 100 ms, generation 592 ms (108.06 tok/s), 64 generated tokens. Warm request wall 587 ms, load 5 ms, prompt 9 ms, generation 558 ms (114.77 tok/s), 64 tokens. Third warm request wall 589 ms, load 5 ms, prompt 8 ms, generation 563 ms (113.78 tok/s), 64 tokens. All returned empty `message.content` because the generation cap was consumed by model reasoning; these samples measure performance only and are not successful answer-quality samples. The earlier 80.82-second call also reported 230 generated tokens for a trivial exact-text request, consistent with excessive Qwen reasoning output, but it was a different request and not directly comparable. No inference behavior was optimized yet.

**Verification:** New IPC smoke regression passed as part of `node tests/smoke.test.js`; harness and benchmark scripts pass `node --check`. Full suite was not rerun after these changes. Electron runtime harness has not been run yet.

**Next:** Fix benchmark response format/cap to get answer-bearing comparable samples; run the Electron harness when process launch is available; extend it to cancel and switch between two roots. Then run diverse AgentRuntime practice tasks and update architecture/issues/benchmark records from evidence.

## 2026-12-26 Electron runtime validation

**Queue:** VERIFIED: Electron launched under the current session; renderer stayed responsive at all requested checkpoints; cancellation, distinct-root switching, and empty workspace passed through the E2E IPC simulation; full Node suite passed. IN PROGRESS: crash root-cause attribution and local AgentRuntime benchmark. BLOCKED: genuine native folder-picker automation is not exercised by CDP; E2E simulation does not prove that native dialog path is stable.

**Harness update:** `scripts/electron-health.js` creates populated and empty directories under the project, launches the actual installed Electron executable with CDP, monitors renderer/preload readiness at 1/5/15/30/60 seconds, observes runtime exceptions/process exits, cancels a selection, switches roots, and asserts empty-folder UI. It uses `LOCALCODER_E2E_WORKSPACES` only with `LOCALCODER_E2E=1`. Main-process simulation retains realpath, private-data overlap, and authorized-folder overlap checks. Native folder selection remains a separate untested scenario.

**Runtime result:** Two actual harness runs passed. The latest run remained healthy through 60 seconds, then passed cancellation retaining the old workspace and switching to a distinct empty workspace. This demonstrates the simulated IPC initialization path is stable in those runs; it does not prove the original native-dialog 0xC0000005 is fixed because the native picker was bypassed.

**Model measurement update:** With `think:false` and a 128-token cap, qwen returned visible text but consumed the full cap and rambled instead of following the one-sentence request. First run: 3,784 ms total, 2,452 ms model load, 74 ms prompt eval, 1,223 ms generation, 104.64 tok/s. Warm runs in the same command were also completed; output was truncated in the terminal capture, so exact values are not recorded here. This provides evidence that verbose output/cap behavior contributes to poor answers; do not treat it as a quality pass. Next benchmark change should request a small JSON/short-answer output with a sufficient cap and record response truncation explicitly.

**Verification:** `node tests/smoke.test.js`: 15/15 passed. Full `node --test --test-reporter=dot` passed after the E2E hook and harness changes.

## 2026-12-26 real AgentRuntime practice and context correction

**Changes:** `resolveNumCtx` now defaults to configured `OLLAMA_CONTEXT_LENGTH` or 8192 instead of silently selecting 16384. Objective calls now explicitly set `think:false` and cap generation at 700 tokens. Objective-list normalization now accepts empty array entries and explicit no-ambiguity/no-constraint phrases; malformed list errors include a bounded offending value for diagnosis. Added tests for these behaviors. Added reusable `scripts/practice-agent.js`, which creates an isolated failing clamp fixture, invokes real `AgentRuntime` with local Qwen, applies changes autonomously, runs the project's test command, and removes temporary fixture/task data.

**Live evaluation:** First run (before objective-output normalization) took 123.4 seconds, performed 46 events, made no code change, and ended partially completed after repeated incomplete finals; 0/2 fixture tests passed. Second run after context cap failed in 7.2 seconds because Qwen returned `ambiguities: [""]`, which strict objective validation rejected. After normalizing that output, a 53.2-second run fixed clamp and passed 2/2 fixture tests, but acceptance evidence remained incomplete. A fourth run took 32.0 seconds, applied a correct clamp, verified read-back and `npm test` (2/2 passed), but still returned `partially_completed`: behavior and test criteria were marked unverified because the acceptance-evidence builder did not derive evidence from the successful test result. This is a real self-verification defect; no benchmark pass is claimed.

**Verification:** `node tests/ollama-model.test.js` 16/16 passed. `node tests/core-intelligence.test.js` passed after the objective normalization change. Full `node --test --test-reporter=dot` passed after these changes. Earlier Electron integration result remains as above; native picker path still unverified.

**Current bottlenecks:** Actual end-to-end coding remains unreliable despite successful simple code generation. Qwen still explores excessively, sometimes emits malformed objective fields, and the runtime verifier fails to connect observed passing behavior tests to behavior criteria. Default context reduction and objective `think:false` did not consistently prevent these failures. Next, repair behavior evidence derivation with focused tests against the actual practice output; then rerun diverse real-model tasks and measure completion, not just code/test success.

**Verifier root cause and current result:** Live test output used real Unicode `✔`/`ℹ` summaries, but `buildAutonomousAcceptanceEvidence` searched for mojibake spellings. Replaced those patterns with Unicode escapes and added a regression using real Node test output (`tests/autonomous-capabilities.test.js`: 14/14 passed). A subsequent live run still failed because Qwen generated a wrong clamp implementation and changed test expectations; the agent's test command passed only after the test was altered. The practice harness now snapshots the test file and independently evaluates three boundary cases, and reports `testsUnchanged` and `independentBehavior` separately. Latest live run failed the external quality gate; no successful AI benchmark pass is claimed. This protects benchmark integrity and revealed that task completion must include preserving tests and independently checked semantics.

**Existing-test protection:** Autonomous application now refuses proposed changes to an existing test file unless the user's original request explicitly asks to add/create/modify/fix/remove tests. New test files remain allowed. Regression checks cover an implementation fix that also stages existing-test tampering, explicitly requested regression-test work, and a negative “do not modify tests” constraint. `tests/autonomous-capabilities.test.js` passes 15/15 and the full suite passed after this guard.

**Subsequent real-model evidence:** With explicit test-preservation and independent behavior assertions, one Qwen run produced correct clamp behavior, retained the original tests, and passed both tests (`testsUnchanged=true`, `independentBehavior=true`) in 43.9 seconds, but LocalCoder still returned partial completion due remaining acceptance criteria. The next run took 50.6 seconds and failed the independent behavior gate (`testsUnchanged=true`, `independentBehavior=false`). This confirms the model remains inconsistent and acceptance verification still needs work; neither is counted as a benchmark pass.

**Autonomous test protection improvement:** The runtime now removes unrequested edits to existing test files from a multi-file staged proposal and restages only safe implementation changes. If the proposal contains only protected test changes, it refuses application. This permits recovery from mixed proposals without allowing test tampering. Regression tests cover path detection, explicit test-edit intent, negative constraints, and filtering. Latest real Qwen run after this guard: 45.5 seconds, `testsUnchanged=true`, `independentBehavior=true`, project test command passed, but runtime status remained partially completed due unresolved acceptance evidence. Thus behavioral implementation passed the fixture's independent check, while end-to-end pipeline completion did not.

**Verifier evidence follow-up:** A captured run with correct code and passing tests identified a second Unicode mismatch in the behavior-specific evidence filter. It is now corrected and a real `✔` output regression passes. The next Qwen run produced an incorrect clamp implementation, its test command failed, and one autonomous repair attempt did not recover; exact result is retained in `.localcoder-last-run.json`. That run took 73.8 seconds, preserved the tests, failed independent behavior, and left behavior/test criteria unverified. Full `node --test --test-reporter=dot` passes after the verifier and runtime-guard changes. Current live-agent completion remains inconsistent and below the benchmark gate.

**Iteration-budget experiment:** Reduced default orchestrator budget from 96 to 32, retaining environment configurability and hard cap 96. Full unit suite passed. The next real Qwen practice run took 52.2 seconds, reported 135 lifecycle events, preserved test source, passed an independent clamp boundary check, and ultimately ended partially completed after one failed then one passed test run; several acceptance criteria remained unverified. Compared with the prior 73.8-second run, elapsed time was about 29% lower, but task conditions/output varied, so this is directional evidence rather than a controlled performance claim. The default budget is no longer 96, but 32 can still permit too much exploration; the agent remains below reliable completion requirements.

**Current real-model pass:** After splitting the practice assertions into distinct below-minimum, above-maximum and in-range test cases, the current Qwen run completed end-to-end in 28.2 seconds: `completed`, no unmet criteria, no test changes, independent behavior passed, project tests passed, 0 repair attempts. This is one single-file bug-fix pass, not sufficient diversity. Full regression suite: `node --test` — 160 passed, 0 failed, 0 skipped. Added `BENCHMARKS.md` with methods, current latency samples, practice result and integrity criteria. Goal remains active; next benchmark must use a different programming task category.

**Multi-file practice:** `scripts/practice-multifile.js` adds a distinct actual-Qwen task: create `average` in `stats.js`, re-export from `index.js`, and add edge-case tests. Qwen implemented correct code and re-export, but omitted tests. Existing tests passed without exercising the new function; independent test-coverage check correctly failed. LocalCoder attempted two acceptance repairs but repeated the same proposal/check sequence. Added a workspace-safe unchanged-proposal filter so repairs stop when staged contents match current files, with regression coverage. This task is an honest failure; real benchmark score remains 1 pass across 2 categories, below the 4/5 initial gate. Full `node --test --test-reporter=dot` now passes after this change.

**Autonomous acceptance repair:** Added bounded acceptance-only repair after successful checks, preserving original constraints and feeding the precise unmet criterion list without spending a second model call on objective re-analysis. A live multi-file retry initially exposed a snapshot/runtime mismatch (`currentResult.task.recordObservation` was a plain object); corrected event recording to use `TaskState`. After that fix, Qwen still omitted requested tests. The newest multi-file attempt returned `needs_clarification` in 14.2 seconds before modifying any files. This is a second distinct failure mode on that task. The practice report now includes the objective details for future diagnosis. No additional benchmark pass is counted.

**Latest verification:** `node --test` — 162 passed, 0 failed. `node --check` passed for the Electron and multi-file benchmark scripts and `agent-runtime.js`. Re-ran `scripts/electron-health.js` after test-data cleanup changes: renderer remained healthy at 1/5/15/30/60 seconds and cancellation, distinct-root switch, and empty-folder simulation passed. Native picker still not exercised.

**Multi-file repair prompt experiment:** Added exact unmet criteria and already-applied paths to acceptance-repair prompts. In the latest 56.0-second Qwen run, the agent changed `index.js` to export `average` without binding/importing it, causing `ReferenceError`; it still did not add the requested tests, and one repair did not recover. Existing checks caught the error; all tests in the LocalCoder repository remain passing. This confirms cross-file symbol wiring and repair quality are still weak. Updated `BENCHMARKS.md` with this failure.

**Deterministic repair objective experiment:** Acceptance repairs now bypass redundant model objective analysis and preserve the original constraints and exact unresolved criteria. Latest multi-file run improved from 56.0 to 19.9 seconds and produced correct implementation/re-export plus passing existing checks, but again omitted the specifically requested tests. The task remains incomplete; no pass counted. `node --test --test-reporter=dot` passed after the repair-loop change.

## 2026-12-26 multi-file coverage and evidence checkpoint

**Queue:** VERIFIED: objective contradiction cleanup, explicit test-coverage preflight, CommonJS binding checks, evidence verification regressions, and a real Qwen multi-file pass. READY: another distinct local-model task and current full suite/Electron harness. IN PROGRESS: expanding the real-task suite and validating current changes. BLOCKED: native folder-picker automation is still not exercised by CDP; genuine picker crash attribution remains open.

**Implementation:** Objective normalization now records model-stated likely interpretations as assumptions, recognizes spelled-out numbers (for example, “zero” and `0`) as equivalent, and removes model-invented restrictions that forbid tests the user explicitly requested. Autonomous completion launches a focused test-file-only pass when an explicit test request is missing from the initial proposal; it discovers existing test paths first and admits only test-path edits from that pass. Acceptance evidence can now ground coverage in passing test source, verify CommonJS re-export binding/source linkage, and avoid duplicate evidence citations. A deterministic CommonJS staged-proposal check rejects undefined exports and mismatched imports before workspace writes. Workspace boundaries and approval flow are unchanged.

**Latest actual Qwen result:** `node scripts/practice-multifile.js` returned `completed` in 20.8 seconds, with 0 repair attempts, 3 applied/read-back files, 4/4 project tests passing, independent average behavior passing, and source verification that the original `sum` declaration is preserved. The fixture now detects empty, all-positive, and mixed-sign test inputs from the test calls rather than expecting one hard-coded sample. This is one successful multi-file task category; together with the clamp fix, only two distinct task categories are currently verified, below the required 4/5 gate.

**Earlier real failures retained:** Qwen omitted tests, asked unnecessary clarification for “mixed-number,” produced an undefined export, and once repaired a valid public export into a broken one. These led to the recorded implementation improvements; they remain failures in the benchmark history, not passes.

**Targeted verification:** `tests/autonomous-capabilities.test.js` 22/22 passed; `tests/ollama-model.test.js` 21/21 passed in the most recent targeted run; `node --check` passed for the edited runtime/model/practice files. The complete `node --test` suite and Electron launch harness have not yet been run against this checkpoint.

**Next objective:** Run complete tests and Electron health harness, then add genuinely distinct actual-Qwen tasks (at minimum architecture explanation, asynchronous bug repair, and test repair/no-change decision) without changing acceptance criteria after seeing results. Keep the Electron native-picker limitation and all benchmark failures visible.

## Renderer recovery, Dec 26
Backups main.js.recovery-26a.bak and renderer.js.recovery-26a.bak. Main now reloads the local UI once after renderer loss, cancels tracked runs and restores the existing workspace tree without replaying tasks. A second crash within 60s stops automatic retries. Node suite passed (174 dots). Electron scripts/renderer-recovery.js forced a real renderer termination with a simulated folder selection and confirmed replacement PID and restored tree. Simulated 60s health, cancellation and root switch passed. Normal launch timed out before any native selection event. Original access violation cause remains open. Test with npm.cmd start and the real Windows picker.

## 2026-12-26 continuation checkpoint

**Queue**

- **VERIFIED:** AgentRuntime evidence regression fix; real Qwen test-repair task; full Node test suite; Electron CDP 1/5/15/30/60-second health; cancellation, empty workspace and distinct-root switching; cold/warm Ollama samples.
- **IN PROGRESS:** Resolve incomplete read-only architecture responses; continue core roadmap implementation and diverse real-agent evaluation.
- **BLOCKED:** Genuine native Windows folder-picker automation/crash attribution is not exercised by the CDP hook. The original access violation is not proven fixed.
- **READY:** Add a distinct real-agent practice task; run Electron recovery and real-picker workflow when available; build broader held-out evaluation and repair remaining tools/intelligence gaps.
- **REQUIRES USER ACTION:** None for current local work.

**Implementation:** Acceptance evidence for preserved behavior now requires an unchanged named implementation plus a passing assertion in a test that imports that module. Added a regression covering this proof path and normalized terminal summary markers. Added `scripts/practice-test-repair.js` and `scripts/practice-architecture.js`, with package commands `bench:agent:test-repair` and `bench:agent:architecture`. No policy or workspace boundary changed.

**Real Qwen practice:** Test repair completed in 28.6 s, changed only `sum.test.js`, left `sum.js` byte-for-byte unchanged, preserved the empty-list assertion, and passed 2/2 tests. The async bug task completed in 30.0 s with 2/2 checks and independent resolution/rejection assertions. The architecture task failed in 10.7 s: workspace unchanged, but LocalCoder repeated an incomplete final response and did not return a usable explanation. Together with prior clamp and multi-file successes this is 4 passes among 5 distinct task categories; initial 4/5 sample gate met, wider reliability not established.

**Verification:** `node --test --test-reporter=dot` passed (177 test markers); `node --check` passed for edited runtime/practice scripts. `node scripts/electron-health.js` passed renderer checks at 1, 5, 15, 30 and 60 s and cancellation/root-switch/empty-folder scenarios through the explicit test IPC hook. Real native dialog remains untested. `node scripts/ollama-benchmark.js`: cold 4.894 s (3.591 s load, 84 ms prompt, 1.213 s generation, 105.53 tok/s); warm 1.225/1.232 s at 106.66/106.02 tok/s. `ollama ps` reported 100% GPU placement; `nvidia-smi` sample reported 6,537/8,151 MiB allocated and 17% utilization.

**Known limits / next work:** The historical 80.82 s request was a different 230-token output; current capped samples suggest generation length/reasoning can account for substantial latency but do not reproduce that exact request. Architecture explanation failed. No 100-case held-out comprehension result exists. Electron's actual native picker and original crash path remain open. Continue with verifier/runtime read-only response behavior, then Stage 1 file patch/recovery and Stage 2 repair reliability; maintain security controls and do not count the architecture failure as a pass.

**Telemetry and response handling:** Ollama requests now expose bounded per-run performance metadata without storing prompt/response content. Live Qwen test-repair used 8 requests, 19,019 prompt tokens, 804 generated tokens, and 11.58 s summed request time (12.1 s task wall). Architecture used 6 requests, 10,674 prompt tokens, 931 generated tokens, and 11.97 s request time (12.0 s task wall). These show structured-prompt/repeated-turn cost. Incomplete final responses now preserve the model answer and still carry an explicit incomplete label. The architecture fixture's latest answer remained semantically wrong/incomplete and is not promoted to a pass.

**Latest exact suite:** `node --test --test-reporter=spec` — 179 passed, 0 failed. Ollama telemetry, response retention, AgentRuntime and practice script syntax checks passed. Stage progress remains active; no completion claim.

**Recovery:** Current source, test, script, package and progress-document checkpoint copied to `.localcoder-checkpoint-20261226/` before continuing roadmap work.

## 2026-12-26 Electron native-picker and prompt-cost continuation

**Queue:** VERIFIED: two separate full Electron launches, actual native picker cancellation and selection, single-flight-aware harness, and 180/180 Node tests. IN PROGRESS: attribute the historical renderer crash and continue general tool/model reliability. BLOCKED: no captured historical `0xC0000005` crash trace is available, and two successful runs do not reveal its cause. READY: repeated stress runs and a measured next prompt/schema optimization. REQUIRES USER ACTION: none for current local work.

**Electron runtime change:** The explicitly test-gated sequence can request the real detached Windows picker. The E2E-only default path opens at a disposable practice directory; it does not select the folder. The harness drives cancellation and selection through the actual native dialog, waits for renderer single-flight state before repeated actions, then verifies the existing workspace is retained or the selected workspace tree is loaded. Ordinary application launches still omit the test default path and use the same existing picker. The actual native selection still traverses canonical-path, private-data, and authorized-grant overlap checks.

**Runtime evidence:** `node scripts/electron-health.js` passed twice, each in a separate Electron launch. Both runs checked renderer health at 1/5/15/30/60 seconds, synthetically canceled a chooser, canceled the actual native picker, switched to an empty workspace, and selected the populated workspace through the actual native picker. No renderer exception or process crash was captured. This materially verifies present stability but does not explain the historical access violation.

**Optimization experiment:** Removed duplicate argument prose from the tool catalogue while retaining JSON schemas, then reran the fixed Qwen test-repair fixture. Both versions completed, but prompt tokens were effectively unchanged (19,019 vs. 19,036), requests rose 8→9, and task wall increased 12.1→18.8 s. Reverted the ineffective prompt change. Preserve these results; next target should reduce redundant turns or improve task context/schema composition, with frozen correctness checks.

**Verification:** `node --test --test-reporter=spec` passed 180/180; Electron main, native picker, harness, and local model syntax checks passed. A regression asserts the native-picker default path is gated by `LOCALCODER_E2E=1`.

**Remaining:** The native-picker path has now run successfully twice, but the old `0xC0000005` is not reproduced or root-caused. Qwen still fails the architecture explanation fixture. The 100-case held-out comprehension benchmark, remaining roadmap work, and extended Electron stress/recovery runs remain outstanding.


## 2026-12-26T19:47:08.888Z terminal-agent repair-context checkpoint

**Scope:** browser/source generation repair after the counter benchmark's invalid-JavaScript failure.

**Changes verified by read-back:**
- `scripts/web-edits.cjs`: JS syntax validation now includes the parser message and source location. Repair now receives the normalized candidate that was actually validated, not raw model output that may contain thinking or explanatory wrappers. The repair prompt requires a complete valid source file and rejects ellipses/TODO/pseudocode/placeholders. The previous silent first-12,000-character truncation is removed. Invalid drafts above 32,000 characters fail explicitly rather than constructing an incomplete repair prompt.
- `tests/generation-retry.test.js`: added regressions proving normalized code is supplied to repair without reasoning text and the entire failed draft (including its tail) is preserved.
- `scripts/practice-web-counter.cjs`: aggregate attempt counters report per-attempt token totals, requests, request time, and aggregate totals.

**Backups:** fresh documentation backups were created and read-back verified before this update: `PROGRESS.md.before-terminal-agent-checkpoint-20261226.bak` and `BENCHMARKS.md.before-terminal-agent-checkpoint-20261226.bak`. Code/test/script backups are recorded above in the collaboration checkpoint and under their respective directories.

**Tests:** focused generation/editor regression suite: 14 passed, 0 failed. Full repository `node --test --test-reporter=spec`: 199 passed, 0 failed. These are regression tests, not live coding-task success measurements.

**Live counter:** the pre-change Qwen baseline failed after 108.353 seconds with invalid JavaScript (`Unexpected token '...'`); no file saved. A post-change run started, but the terminal agent's first session was lost on machine disconnect. After reconnect, the instrumented run was restarted and terminated by the terminal runner at its 120-second execution deadline. No benchmark result JSON or PASS/FAIL assertion report was returned. It is therefore **TIMEOUT / UNVERIFIED**, not a pass. The newly-created temporary fixture directory `projects/.practice-web-counter-LKtzIF` was found empty after termination. Existing `.trial-counter*.txt` artifacts are historical drafts and were not treated as results.

**Environment:** `npm run check` was not verified: the command wrapper mishandled the extended Windows workspace path and launched in `C:\Windows`, producing ENOENT for `C:\Windows\package.json`. This is an execution-wrapper problem, not a source syntax failure. Use a path-safe Node invocation next.

**Next:** inspect current model/process/context telemetry; improve counter task prompting/continuation without widening security or weakening criteria; rerun the frozen live counter with a runner deadline suitable for the measured inference time; then verify independent behavior, recovery snapshot and exact read-back. Afterward, address the hard cumulative output/iteration budgets and full-fidelity desktop events. Do not count the 199 unit tests as autonomous tasks or claim the 95% goal.


## 2026-12-26T20:06:12.021Z — Counter model failure and failure-telemetry checkpoint

**Latest actual Qwen result:** frozen `createCounter(initial = 0)` benchmark failed after 143,794 ms. Aggregate across both attempts: 8,550 generated tokens, 5 Ollama requests, 89,969 ms summed request time. Attempt 1 generated 5,022 tokens across 3 requests at 8,192 context and exceeded its nominal 4,000-token budget; it ended with `Source response reached the 4000 token safety budget.` Attempt 2 generated 3,528 tokens across 2 requests at 16,384 context. Final normalized source failed deterministic JavaScript parsing with `Unexpected identifier 'createCounter'`; the offending line was explanatory prose (`And createCounter should be a function...`) embedded in the code candidate. **Nothing was saved.** No runtime assertions, recovery snapshot or exact save/read-back passed. This is a live Qwen task failure, not infrastructure timeout.

**Cumulative result history:** baseline and later live counter runs have failed or remained unverified; none has passed the frozen behavior gate. Specifically, the reconnected 120-second wrapper run timed out (no report), the 52.8-second run failed on a documentation signature (`get() -> returns value`), and this 143.8-second run failed on embedded explanatory prose. A lost-session attempt remains unverified. Keep these distinct and do not promote old `.trial-counter*.txt` drafts as benchmark artifacts.

**Failure telemetry fix:** `scripts/practice-web-counter.cjs` now calls the same `summarizeGeneration(progress)` helper for both PASS and FAIL reports, returning per-attempt and total generated tokens, request counts, request wall time and last error. This corrects the prior failure-path gap where only the last progress event was reported. It exports that helper so it can be tested without launching a live benchmark.

**Repair prompt hardening:** `scripts/web-edits.cjs` now explicitly prohibits documentation-style signatures and gives `get() -> returns value` as a concrete invalid example; it requires executable JavaScript method syntax. `tests/generation-retry.test.js` checks that the prohibition is present in the repair prompt. This is prompt guidance, not proof that Qwen obeys it.

**New regression:** `tests/practice-web-counter.test.js` verifies aggregation across attempts and the empty-telemetry case. Focused tests: 16/16 passed. Full `node --test --test-reporter=spec`: 201/201 passed. All 21 declared package syntax checks were run directly with Node and passed (21/21). No tests or acceptance criteria were weakened.

**Backups before the documentation update:** `PROGRESS.md.before-counter-final-result-20261226.bak` and `BENCHMARKS.md.before-counter-final-result-20261226.bak`, both created and read-back verified. Earlier code/script/test backups are recorded in prior checkpoints.

**Repository state:** `C:\Users\levis\Documents\AI-Workspace\LocalCoder-main` is not a Git working tree (`git rev-parse HEAD` reports “not a git repository”). There is no local commit SHA or remote branch to cite. The exact changes are identified by source path and backup-relative changes in the shared PR discussion; not yet published to `levisnell646-gif/LocalCoder`.

**Next priority:** remove the fixed cumulative output-token ceilings from browser source and HTML generation while preserving a per-request token cap, finite context, a hard wall-clock deadline, cancellation, continuation-overlap checks, repetition/no-progress detection and the existing file/recovery/save guards. This directly addresses both the 4,000-token exhaustion seen above and the user's no-cumulative-token-limit requirement. Then rerun the frozen counter with unchanged independent assertions. Do not treat longer output as success without valid syntax and behavioral checks.


## 2026-12-26T20:21:33.051Z — Strict Ollama source envelope and request telemetry checkpoint

**Changes:**
- `scripts/web-edits.cjs` now sends the Ollama `/api/generate` request with a JSON-schema response contract: exactly `source_chunk` (string) and `complete` (boolean), no additional properties. The response is JSON-decoded exactly once, shape-checked, then the source suffix is accumulated. Malformed JSON, extra fields, missing/invalid fields and incomplete final records fail closed; no prose/code-fence stripping or source normalization is performed. Existing valid comments and string contents remain byte-for-byte source text.
- HTML and source generation now share the same structured generator and return to deterministic validation only when the model marks the envelope complete. Repair receives the exact failed candidate plus the precise parser/HTML diagnostic and emits the same structured envelope.
- Retained no cumulative token ceiling across source chunks; each Ollama request is limited to 2,400 `num_predict` tokens. Existing finite context, per-request timeout, 5-minute default overall deadline, caller cancellation, 14K/24K/36K candidate character ceilings, short/repeated-chunk detection, path restrictions, single-use save ticket, backup/recovery snapshot and exact read-back gates remain.
- Request telemetry now records each attempt's requested `num_predict`, actual `eval_count`, `prompt_eval_count`, `done_reason`, response bytes, candidate bytes, elapsed time, context and protocol status. HTTP, transport, invalid envelope, repeated chunks, draft-limit errors and final syntax failures are retained in progress events. It stores no prompt/source text in the metrics ledger.
- `scripts/practice-web-counter.cjs` aggregates per-request details, prompt/output tokens, requested capacity, finish reasons, response bytes and request time across both generation and repair attempts, including failed requests.

**Local compatibility probe:** installed Ollama `0.40.26` with local `qwen3:4b` successfully returned a schema-valid `{source_chunk, complete}` response to a small 128-token capability prompt; it reported `done:true`, `done_reason:"stop"`, `eval_count:17` and `prompt_eval_count:35`. This confirms basic API/schema compatibility only; it is not a coding benchmark pass.

**Verification after edits:**
- Targeted generation/editor/benchmark tests: 26 passed, 0 failed.
- Full Node repository suite: 211 passed, 0 failed, 0 skipped.
- Direct syntax checks: all 21 declared package-check files plus 4 additional changed scripts/tests passed (25/25).
- Added coverage: JSON schema shape and fail-closed malformed/extra envelope; source comments/strings preserved; explanatory prose not stripped but rejected/targeted for repair; HTML inline JS repair; multiple suffix chunks; short repeat detection; timeout; exact requested vs actual token accounting; HTTP/transport errors; final validation failure diagnostics.

**Backups:** fresh documentation backups created and read-back verified before this update: `PROGRESS.md.before-json-envelope-checkpoint-20261226.bak` and `BENCHMARKS.md.before-json-envelope-checkpoint-20261226.bak`. Fresh pre-envelope code/test/telemetry backups are `scripts/web-edits.cjs.before-json-envelope-20261226.bak`, `tests/generation-retry.test.js.before-json-envelope-20261226.bak`, `scripts/practice-web-counter.cjs.before-request-metrics-20261226.bak`, and `tests/practice-web-counter.test.js.before-request-metrics-20261226.bak`.

**Next:** run the unchanged frozen counter practice task with the new schema protocol, retaining all behavior assertions and exact save/recovery/read-back requirements. A pass requires the real `createCounter` API and all independent runtime checks; unit tests and schema compatibility do not count as live task success.


## 2026-12-26T20:24:52.534Z — Pre-benchmark generation-invocation telemetry checkpoint

- Added a unique generation invocation ID to every source/HTML generation progress event.
- The counter summarizer now groups by invocation ID plus attempt number. This keeps the initial create operation and a separate behavior-repair operation distinct even though each local generator numbers its first internal attempt as 1.
- Fresh local syntax/tests after this change: targeted generation/editor/telemetry set 27/27 passed; full repository Node suite 212/212 passed; direct package + edited-file syntax checks 25/25 passed.
- Current full-file SHA-256:
  - `scripts/web-edits.cjs`: `78ec017420011af5dba32689bbcf610e33fc2adaf20e0be588b9e55f29f5f60e`
  - `tests/generation-retry.test.js`: `8d4144d5f13d1f9e41de43e8ed7351f320168bda52ffd8f43d1b2d87263466e2`
  - `scripts/practice-web-counter.cjs`: `f9318932cfc29932ae1348686ed67d0dbf12024f83ebccd6ab0909fc62d9c606`
  - `tests/practice-web-counter.test.js`: `decd63b43c05d9c51967e6f699034b6cf694b829edf235bcd74528fc49643d9a`
- Fresh local doc backups before this update: `PROGRESS.md.before-generation-id-checkpoint-20261226.bak` and `BENCHMARKS.md.before-generation-id-checkpoint-20261226.bak`, both read-back verified.
- Next: run unchanged frozen counter task against current schema-based generator. Reviewer edge-case requests (truncated JSON/done_reason length, premature completion, suffix overlap/Unicode, cancel/deadline through repair, and pre-append byte limits) are queued for a separate post-benchmark test/fix checkpoint. Do not count current unit tests as live task success.


## 2026-12-26T20:42:28.327Z — Counter task passes; diagnostic and continuation regression checkpoint

- Recovered LeviPC and the saved `LocalCoder-main` project at the approved workspace root. The latest pre-fix named-export run had failed with the unqualified error `counter is not defined`; its report showed a valid named export shape but behavior checks false.
- Inspected `scripts/practice-web-counter.cjs`: the `module.exports.createCounter` getter/property access occurred outside the verification `try/catch`, so an exception there lost its phase. Moved module evaluation, export inspection, callable check, and all behavioral assertions under phase-specific diagnostics. The acceptance assertions themselves were not changed.
- Tightened only the bounded behavior-repair instruction to require a plain named data-property export (`module.exports = { createCounter }` or equivalent), a locally scoped `let value = initial`, and no getter/setter export or undeclared global. The frozen original counter task remains unchanged.
- Added a regression splitting a JavaScript escaped string exactly between its backslash and quote; final assembled source is checked byte-for-byte. Existing malformed/truncated-envelope, false completion, overlap, Unicode, byte/character limit, cancellation, deadline and save/recovery tests remain.
- Fresh local verification: targeted generation/benchmark tests **34/34**; full Node suite **223/223**; package plus edited script/test syntax checks **25/25**.
- Frozen `qwen3:4b` counter rerun **PASS** in 4,763 ms. Final file 307 bytes, SHA-256 `5b571ea708c8d0fd8a86264a353d0510228416b9946eeef727c68fc580b6695d`; named export verified; all original independent behavior assertions passed; exact saved-file read-back passed; recovery snapshot IDs `my4vyeba-aea32ccd-088f-4c5a-bdd0-67842c685b31` and `my4vyf5j-a78b7c13-b27c-483c-8b33-63d94b621555` recorded.
- Request telemetry: 3 requests, 7,200 requested token slots, 217 actual output tokens, 1,632 prompt tokens, 4,741 ms summed request time; all finish reasons `stop`. Initial syntax repair and separate behavior repair are distinguishable by generation IDs in the report.
- No approval, workspace, allowlist, snapshot, read-back or test-acceptance safeguard was weakened. Earlier failed/unverified benchmark attempts remain recorded. No 95% claim. Workspace is not a Git worktree; no local source commit SHA exists.


## 2026-12-26 — Browser generation reliability
Updated scripts/web-edits.cjs (interaction validation, repetition controls and context-aware retry of truncated JSON), scripts/local-chat.cjs (unknown budget display), scripts/practice-web-calculator.cjs (clicks and diagnostics), tests/control-quality.test.js. 226/226 node tests passed. Real qwen3:4b generated complete drafts in about 21–23 s. One Electron run passed buttons, keyboard and decimals but failed history detection. A fresh run returned 2.1 for 0.1+0.2. No full calculator pass. Next step is isolated behavioral feedback for repair before offering a draft. Existing calculator files untouched. Restart browser server to load edits.


## 2026-12-26 — Browser verification
Added opt-in Test HTML before review in the web UI, a sandboxed Electron check and a focused inline JavaScript repair. 228/228 automated tests passed. Live toggle passed first draft. Counter passed after repair including initial zero, output element and both buttons. Calculator passed click addition but failed keyboard subtraction in three attempts with null addEventListener target. Rejected before save.


## 2026-12-26 — Terminal assistant builder
Built projects/orbit.cjs through /create projects/orbit.cjs --assistant with local Qwen. Launch via node projects/orbit.cjs. Use /help.


## 2026-12-26 — Planned CommonJS generation
Added opt-in /create projects/name.cjs --plan via web editor. Live duration conversion passed four sandbox examples and model review, but parseInt accepts trailing junk by inspection. Independent assistant task repeated a syntax error and was rejected before execution or save. No Orbit scaffolding used.

## 2026-12-26 — Planned code retry
Third attempt swaps writer and reviewer and omits previous source. Syntax feedback adds location. 237/237 tests passed. Live assistant task triggered swap and failed. Separate rerun passed static review first attempt (4423 characters). No execution or save, memory unverified.

## Dependency policy update
Reinforced built-in constraints during planning and retries. Live independent assistant attempt 3 passed static model review but had a misspelled API URL variable. No execution or save. Added request constant typo heuristic with regression test.

## Terminal worker verification
Opt-in CLI simulation is integrated with --plan. Live tally passed 4 fixed steps on attempt 3. Automatic tests remain unreliable. Uppercase failed syntax, automatic tally did not finish in connector time. Controlled repair test passed with scripted candidate responses and real sandbox execution.

## Raw JavaScript generation
Removed mandatory JSON encoding of source for planned code. 244 tests passed. Live assistant retry reached simulated terminal but failed search. No verified assistant.

## 2026-12-27 — Phase 0–10 improvement checkpoint (audit → implementation → benchmark)

- Phase 0 baseline: `npm test` → 247 passed, 0 failed, exit 0 (`baseline-test-output-20261227.log`). Pre-edit backups for 16 files plus SHA-256 manifest in `_phase10-backup-20261227/`. Audit findings in `DEVELOPMENT_AUDIT.md`.
- New modules: `src/agent/response-parser.js` (conservative JSON recovery), `tool-arguments.js` (alias/numeric normalization + canonical call signatures), `test-diagnostics.js` (failure parsing + repair guidance), `specialists.js` (7 sequential roles, strict schema, isolated contexts, shared bounded results), `self-improvement.js` (source analysis, protected paths, isolated-copy evaluation, approval-token apply with backups).
- Modified core: `agent-engine.js` (parser delegation), `tool-executor.js` (argument normalization + incremental index cache), `project-index.js` (exports + incremental builder), `planner.js` (plan progress, next runnable steps, summary), `orchestrator.js` (canonical loop signatures, plan_updated events, bounded compact recovery after repeated malformed responses), `agent-runtime.js` (typed memory outcomes, diagnosis-aware repair prompts, optional debugger specialist, plan updates, acceptance-evidence fixes), `project-memory.js` (typed entries, relevance/recency, corrections, consolidation, stronger secret screening), `ollama-model.js` (adaptive context, overflow trimming, capability detection, cache, routing, streaming, bounded extra objective correction), `main.js`/`renderer.js` (plan summary forwarding/display).
- New CLIs: `scripts/benchmark-suite.js` (10 held-out tasks, mock/live modes, independent verification, JSON metrics), `scripts/self-improve.js` (analysis + candidate evaluation, never applies). New scripts registered in `package.json` (`bench:suite`, `self-improve`); no dependencies added.
- New tests: `tests/reliability-core.test.js`, `tests/model-performance.test.js`, `tests/specialists-self-improve.test.js` (23 tests). Final `npm test`: **270 passed, 0 failed, 0 skipped, exit 0**. `node --check` passed on all edited/new source and scripts.
- Mock benchmark: 10/10 harness validation only (not model capability). It exposed two real post-repair defects, now fixed: duplicate read-backs for one path blocked evidence, and superseded failed checks kept repaired tasks incomplete.
- Live benchmarks (single attempts, small sample): `qwen3:4b` 1/3 strict passes on 3 routine tasks — `bugfix-clamp-range` now passes (11.1 s, 0 repairs); `comprehension-pricing` needs clarification after inventing numeric examples; `multifile-stats-range` repeated an invalid `propose_edits` and stopped safely. `qwen2.5-coder:7b` 0/3 strict passes, but 2/3 were independently correct (comprehension output correct; debug ledger fixed and tests pass) and failed only internal evidence derivation; multifile had a real re-export failure. The 95% routine target is not met. Details and metrics in `BENCHMARK_RESULTS.md`; mock and live numbers are kept separate.
- Additional evidence fixes from live runs: recognize test-preservation wording ("test files remain unaltered/unchanged") while keeping a single preserved test case distinct; recognize past-tense test execution ("tests have been run"); second bounded corrective retry for persistent invented numeric examples (still fail-closed). Existing-suite regression from the wording change was caught and fixed before final verification.
- Coordination documents created: `DEVELOPMENT_AUDIT.md`, `TASKS.md`, `MESSAGES.md` (questions for ChatGPT reviewer), `BENCHMARK_RESULTS.md`. Raw reports: `.localcoder-benchmark-suite-*.json`.
- No commits, pushes, dependency installs, model downloads, deletions or changes outside `LocalCoder-main`. Remaining work: OS-level process isolation, reaching and verifying ≥95% on routine live tasks, evidence for dynamically computed values, distinct evidence for root-cause vs implementation criteria, full 10-task live runs, wiring specialists into the default workflow, archiving legacy backup files.

## 2026-12-27 — Browser agent endpoint integrated with AgentRuntime

**Changes:** Added `scripts/browser-agent.cjs`, which wraps the existing `AgentRuntime` and a shared `AgentEngine` for browser use: model mapping (`qwen`/`qwen3:4b` → `qwen3:4b`, `gpt-oss:20b` → `gpt-oss:20b`), data directories, progress-stage mapping, public result redaction, and `run`/`apply`/`discard`/`cancel`/`status` methods. Updated `scripts/local-chat.cjs` to export `createServer({ agent })` (default export preserved), add GET `/agent/status` and POST `/agent`, `/agent/apply`, `/agent/discard` with Host/Origin/Content-Type checks and bounded validated bodies, and add Agent mode and Autonomous toggle controls plus proposal review UI. Non-autonomous browser runs keep tests/commands disabled and require browser approval through a single-use token; autonomous mode is explicit opt-in and reuses the existing allowlisted checks, read-back, and bounded repair. No new dependencies and no model downloads.

**Backups:** `_browser-agent-backup-20261227/` holds copies of `scripts/local-chat.cjs`, `ARCHITECTURE.md`, `PROGRESS.md`, `ROADMAP.md`, `KNOWN-ISSUES.md`, and `BENCHMARKS.md`, with SHA-256 hashes in `manifest.txt`. Backup hashes were verified.

**Tests:** `tests/browser-agent.test.js` (6 tests) covers model mapping, page/script parsing, request rejection, non-autonomous approve/apply/reject, discard, and autonomous apply/read-back/`npm test` with a temp fixture. `node --test tests/browser-agent.test.js` passed 6/6; `node --test tests/` passed 283/283 with 0 failures; `npm run check` passed; direct `node --check` passed on the new and edited scripts. Plain `node --test` from the repo root still discovers generated user project files `projects/test-debug.js` and `projects/test-task-manager.js`, which fail independently (280/282 at baseline before this change); those files were not changed.

**Real end-to-end autonomous run:** Final run used local `qwen3:4b`, POST `/agent` with `autonomous: true`, against an isolated `src/range.js` clamp fixture. It returned HTTP 200, status `completed`, elapsed 14.2 s, applied `src/range.js` only, tests unchanged and `npm test` exit 0, read-back verified 1 file, repair attempts 0, and all 4 acceptance criteria passed (`verification.complete=true`); independent clamp boundary checks passed true/true/true. Evidence: `.localcoder-browser-agent-e2e.json` (task `e256b00e-81c1-4770-9788-8ba409697fef`). A first attempt without an explicit test-edit prohibition is retained in `.localcoder-browser-agent-e2e-clamp-attempt1.json`: the existing runtime test-edit phrasing heuristic triggered a coverage edit to `clamp.test.js` and ended `partially_completed`; see `KNOWN-ISSUES.md`. Two other attempts did not reach edits: the async prompt returned `needs_clarification`, and a root-range prompt hit the iteration limit after guessing `src/` paths before the fixture was moved to `src/`.

## 2026-12-27 — Reliability fixes, qwen3.5 browser integration, cancel endpoint

**Baseline:** `npm test` — 288 tests, 286 passed, 2 failed (`projects/test-debug.js`, `projects/test-task-manager.js`). Both were generated-project artifacts: a debug script declared `const module` (conflicts with CommonJS wrapper), and `projects/opencode-test.cjs` overwrote its `getTasks` export and returned completed tasks from search. Both were fixed without deleting, skipping or weakening tests; `test-task-manager.js` re-queries search after completion so the original assertion is meaningful.

**Changes:** Added shared `src/agent/request-intent.js` (strict test-edit/coverage intent; “Run the existing tests and verify the change.” and “Run the tests after the fix.” no longer authorize test edits or coverage). `agent-runtime.js` and `ollama-model.js` use it. Fixed behavior evidence token matching so file paths like `src/range.js` do not inject “range” and duplicate whole-output evidence; test-execution criteria now accept intervening words before “pass”. `qwen3.5:4b` verified and added to browser allowlist/selector; `/models` reports installed allowlisted models and no longer auto-selects 13.8 GB `gpt-oss:20b` when Qwen is installed. Added `POST /agent/cancel` and wired Stop to it. Added `permission-run-tests-only-clamp` benchmark task (suite now 11 tasks).

**Backups:** `_phase1-backup-20261227b/` with SHA-256 `manifest.txt` (19/19 verified). Test backup copies use `.bak` names so `node --test` ignores them.

**Verification:** `node --test tests/` 285 passed, 0 failed. `npm test` root 291 passed, 0 failed, exit 0 (`.localcoder-phase1-final-test.log`). `npm run check` exit 0. Mock benchmark 11/11 (harness only). Live: `qwen3.5:4b` 3/4 held-out tasks (75%; comprehension, multifile with 1 repair, debug pass; permission task stalled without proposing a change; tests unchanged). `qwen3:4b` permission task with the previously failing prompt passed in 19.8 s, 0 repairs, tests unchanged, independent clamp checks true/true/true. Browser E2E `qwen3.5:4b` autonomous clamp: attempts 1 and 2 behavior-correct but `partially_completed` (evidence bugs/phrasing), attempt 3 `completed` 8.5 s, 4/4 criteria, tests unchanged, independent `[0,5,3]`.

**Remaining/next:** R-11 dynamic computed-value evidence, R-12 distinct root-cause vs implementation evidence, wider repeated live benchmarks with TTFT/GPU/RAM metrics, browser pause/resume and history UI. Records: `AUTONOMOUS_ROADMAP.md`, `DEVELOPMENT_PROGRESS.md`, `BENCHMARK_RESULTS.md`, `KNOWN-ISSUES.md`, `.localcoder-benchmark-suite-live-qwen35-1.json`, `.localcoder-benchmark-suite-live-permission-qwen3.json`, `.localcoder-browser-agent-qwen35-e2e*.json`. No commit or push.


### Autonomous unchanged proposal recovery

Added one correction turn for unchanged autonomous edits in ToolExecutor and the orchestrator. Four new tests. Active suite passed 308/308.


### Repair evidence — 2026-12-27

Added repair evidence to autonomous check failures. Verified backups in .localcoder-backups/diagnosis-20261228 and read back changes. Active 310/310, discovery 352/353 (old archived reliability-core failure).

### Session 3 — 2026-12-28 evidence reliability, recovery, and test discovery

**Implemented (Dec 27 evening, documented and live-checked now):** R-11 bounded computed-value evidence (`src/agent/computed-value.js`, wired into `agent-runtime.js`); R-12 distinct diagnosis/implementation/test evidence; one bounded proposal-only recovery turn after diagnosis without implementation; expected/actual repair context with direction preserved for Node/TAP/Jest; unchanged-proposal recovery hint. Deterministic coverage: `tests/evidence-reliability-r11-r12.test.js`, `tests/repair-context.test.js`, `tests/autonomous-no-change.test.js`, `tests/evidence-reliability-phase2.test.js`.

**Evidence phrase fix from live suite:** `agent-runtime.js` now routes criterialike "a file named queue.js exporting a TaskQueue class" and "test file named queue.test.js covering add, next, and size operations including the empty queue state" to export and test-coverage evidence. Regression test added using the exact live wording; it also keeps an unexported `TaskQueue` unverified.

**Default test discovery:** five archived snapshot test copies under `_phase2-backup-20261227/` and `.localcoder-checkpoint-20261226/tests/`, plus the new pre-edit backup copy in `_phase3-evidence-backup-20261228/`, were renamed to `.bak` (no files deleted). `node --test` now passes **317/317**; `node --test tests/` passes **311/311**. `package.json` `"test": "node --test"` was left unchanged.

**Backups:** `_final-checkpoint-backup-20261228/` (10 docs with SHA-256 `manifest.txt`); `_phase3-evidence-backup-20261228/` (`agent-runtime.js`, test copy `.bak`, `manifest.txt`).

**Live validation (local Ollama):**
- `qwen3.5:4b` full 11-task suite (`.localcoder-benchmark-suite-live-phase2-qwen35-full6.json`): **6/11 passed, routine 6/10 (60%)**, 9 repairs, 110 requests, 313,028/15,434 tokens, regression `functional-cart`. Real failures: clamp repair/test, `planning-mathx-helpers` (`isPowerOfTwo(0.5) === false`), `error-recovery-strings` (`slugify`), `functional-cart` (model-authored test failed after independent checks passed). Queue was an evidence phrase false negative.
- After the queue wording fix, targeted rerun `qwen3.5:4b` `app-generation-queue`: **PASS** 28.6 s, 0 repairs (`...qwen35-queue5.json`).
- `qwen2.5-coder:7b` `comprehension-pricing` after R-11: **PASS** 17.7 s, 0 repairs, `answer.txt="0"`, `calculateTotal(0, 25)` criterion verified (`...7b-r4.json`).

**Still open:** repeated full-suite runs across models, TTFT/GPU/RAM metrics, evidence heuristic false negatives for unseen phrasings, browser pause/resume/history, OS process isolation, native-picker crash attribution. No commit or push was made.

## 2026-12-29 — Verification of Beam 1.0 handoff changes
**Confirmed in place:** `src/agent/agent-runtime.js` repair budget `repairAttempts >= 3` (was `>= 2`), and the no-candidate branch no longer breaks out of the repair loop; it retains diagnostic evidence and falls through to a genuinely different repair strategy within the remaining budget.
**Verification:** `node --test`: 430 passed, 0 failed, 0 skipped.

**Redundant model-call reduction:** `src/agent/ollama-model.js` `analyzeObjective` now makes at most 2 model calls (first + one corrective retry) instead of 3; when numbers still persist it falls straight to the deterministic objective (never invents unsupported numbers), removing a redundant third call. Updated `tests/model-performance.test.js` to assert 2 calls + deterministic fallback. Added regression test in `tests/candidate-repair.test.js` for failed-candidate recovery (first batch fails, subsequent verified candidate selected).

**Remaining work:** controlled experiments comparing simplified vs advanced agent configurations (live benchmark not currently running); identify highest-accuracy configuration targeting 95% routine and substantial unfamiliar improvement; accumulate independently verified training examples for Unsloth fine-tuning via practice-feedback collection.


## 2026-12-29 stabilization

Reproduced and fixed trace truncation, colored output, test-path misclassification and two export evidence failures. Verified npm test 447/447, npm run check and a live clamp smoke test. Preserved four archived tests with .bak extensions and updated their SHA-256 manifest. Active tests unchanged except new terminal-colors.test.js.

## 2026-12-30 verification and test generation
Fixed post-apply reads being mistaken for original files and supplied a focused coverage criterion when requested tests lack one. Added readback-order regression (red then green). Contract tests 8/8, node --test 456/456, zero skipped. Backup backups/readback-order-1798655730683. Live qwen3.5:4b storage run started before the coverage fix, 0/1, repair cancelled at 90s after 11 calls, regression flagged. Next inspect generated test failure and rerun with both fixes. Report benchmark-artifacts/readback-order-1798655730683.json.

Both fixes live storage rerun in benchmark-artifacts/readback-order-1798655730683-both.json (74.05 s, 14 calls). {"passed":false,"tests":true,"checks":{"passed":true,"details":["storage checks=true,true,true,true,true,true,true,true,true,true,true,true"]},"unmet":[{"id":"AC-FEATURE-IMPLEMENTED","status":"unverified","evidence":"No evidence supplied."}]}

## 2026-12-30 mixed source and test evidence
Separated generated Files mentioned metadata from explicit test-file criteria. Four regression cases. First two live storage attempts cleared implementation but generated tests failed (undefined path, deleted directory). Added per-test fixture example to Ollama prompt. Full suite 460/460. Live Qwen3.5:4b benchmark-artifacts/mixed-fixture-1798656104336.json final pass=true, generated tests=true, independent checks=true, unmet=[]. Backups in backups/mixed-1798656104336. Next repeat on varied tasks.

## 2026-12-30 browser model comparison
Backups/browser9-1798657814300 (directory backups). Added 9B to browser selection, chat, agent, draft and planned writer. Prefer installed Qwen3.5:4b, remember manual selection. 9B direct drafts size context to 8192 or 16384. Live HTTP staged unique function without writing it. Added positive/negative scenario guidance and proposal check, protected-test prompt and existing JSON repair filter for test requests. 467/467 node tests.
Baseline with advisory review, benchmark-artifacts/compare-dec30-{4,9}.json and config-dec30-{4,9}.json: 2/3 each. 4B missed arithmetic evidence despite functional success; extra excerpt prompt failed and was removed. 9B missed required test structure and claimed completion. 9B revised attempt timed out and solo attempt changed fixture. Solo 4B passed in 21s. After adding JSON guard, final-config-dec30-4.json passed 6/6 checks in 45s after one repair. No broad accuracy gain established. Next retest 9B guard and evaluate fresh tasks including evidence-only failures.


## 2026-12-30 browser Auto routing

Browser Auto routing and task guidance added. Node suite 471/471, no skipped tests. Five live AgentRuntime passes, three first attempt. Browser HTTP routing verified with a stand-in agent and actual local model list checked separately. Backups in backups/agent-routing-1798658689325.


## 2026-12-30 web project continuation

Repaired mismatched task manager IDs, controls, layout, storage handling and category escaping. Added web-project continuation before staging in run and resume. Backups in backups/web-cont-1798660133030.


## 2026-12-30 — LeviPC verified evidence and model comparison
- Hardware verified on LeviPC: RTX 5060 Ti driver registry dedicated memory 8,546,942,976 bytes (8 GB class); 17,063,481,344 bytes physical RAM; C: free 649,381,896,192 bytes. NVIDIA CLI unavailable in current PATH; Qwen3.5 9B already installed (6.55 GB model). No downloads or purchases made.
- Fixed strict numeric test expectation transitions (old/new operands, pre-change observation, passed latest checks), counted CommonJS re-exports (source module, function count, public bindings), and named scenario coverage (separate observed assertions, executed matching labels including supported paraphrases, aggregate runner citation). Added prompt guidance to reason about relevant boundaries, independent expected outcomes, and alternate repair hypotheses without permitting test edits.
- New regression tests: tests/evidence-numeric-transition.test.js; added prompt regression in tests/ollama-model.test.js. Existing autonomous-capabilities fixture received one baseline read observation; its existing assertions remain unchanged. Pre-edit copies under backups/ with dec30 names. All changes read back. Final node --test: 481/481, 0 failures, benchmark-artifacts/dec30-verified-final-tests.log. No commit/push.
- Model comparison and actual failures are in BENCHMARK_RESULTS.md. No evidence of higher strict live accuracy yet: 9B 1/2, 4B 1/2 on same two cases. Additional 4B evidence reruns 0/2, binary coverage rerun 0/1 (independent checks and tests passed but timed out at 45 s).
- Next: rerun the 47-task suite at its established 150 s budget, investigate finalization timeout and false-completion claims using independent checks, then compare Qwen2.5-Coder 7B and 9B on a wider identical set. Do not claim 95% routine success.


## December 30, 2026 — verification and source indexing
Revision 23d114196fdf5a34: 505/505 regression tests passed. Original mock 46/47, no false claims, word count had zero tests. Live Qwen3.5 4B pricing and clamp 2/2 verified, 1 first-attempt, 1 after repair. 45 baseline and 53 extension tasks outstanding on this revision. Last complete live comparison remains 22/47. See VERIFICATION-REPORT-DEC31.md for logs, constraints and follow-up.


## Failure review
Live repair diagnostics: 14/23 original strict, 1 false claim. 7/9 previously failed tasks passed at least once over multiple revisions, not a combined score. Flood fill and anagram still unresolved. Fresh longest-run passed examples but incomplete evidence. Full regression 513/513. See FAILURE-REVIEW-23.md.

Latest 514/514 regression tests. Longest-run still incomplete after limited static logging check. See FAILURE-REVIEW-23.md.


## 2026-12-31 verification and timing
Backups in backups/lc-contract-1798732077376. Updated verification, required test coverage, oracle matching and checkpoint timing. 535/535 regression checks passed. On 8378055099a0261a Qwen3.5 4B connector profile verified first 5/47, 4 first pass, zero false claims. Still pending 42 baseline and 53 extension tasks. See BENCHMARKS.md and KNOWN-ISSUES.md.


## 2026-12-31 reliability review

Implemented live verifier process isolation, timed repair budgeting, proposal checks and evidence improvements. Focused tests passed 13/13 and full discovery passed 548/548 with zero skips. Full log cbd75711-a996-42d9-b33d-64d1a5847651.tap. Live results remain partial.


## Verification work on LeviPC, 2026-12-31

666/666 passed with no skips. See VERIFICATION-SESSION.md for exact reports and remaining work.


## Subsequent clamp experiment

Revision 68144e74cdf61316, connector timing qwen3.5:4b, 2 verified of 3 attempted baseline cases, zero false claims. Only 3 of 47 baseline and 0 of 53 held-out cases in this frozen evaluation. The permission clamp case passed independent checks but the planner invented coverage requirements. Updated src/agent/ollama-model.js. Prompt-only retry .lc-permission-retry1.json still missed evidence. Added numeric range properties, scoped evidence mapping and a regression test. Targeted .lc-permission-retry2.json passed after 2 repairs (41.976 s). Different revision, exclude from original score. Final regression 667/667 passing, 27 suites, 0 skipped, 0 cancelled. Log 0e038c18-d5f5-4dd6-b4d6-dd45ebaf4265.tap. No full evaluation running. Start a fresh revision-specific evaluation before reporting accuracy.


See ADAPTIVE-RESULTS.md for the opt-in routing experiment, verified candidate ranking, paired results and remaining limitations. Keep adaptive routing optional pending more evidence.


## Five reliability fixes

Original adaptive baseline remains 16/21. Reused independent checks, required prior failure evidence for diagnosis, checked duplicate sorting evidence, added arithmetic and grid example generation and local constant validation, blocked ineffective repair proposals and adjusted short-budget routing. Adaptive regression 678/678, log 664e4ff0-208f-4e51-ace8-a0cf1117f010.tap. Backups in backups/reliability-*. Live targeted runs used qwen3.5:4b with LOCALCODER_ADAPTIVE=1 and --timeout 100000. Each task passed at least once across evolving revisions. No single frozen repeat of all five or fresh held-out accuracy claim. Further work should repeat on a frozen revision and test fresh paraphrases.

Report | Passed | False claim | ms
---|---|---|---
.retry-1798764753946-error-recovery-strings.json | true | false | 72140
.retry-1798764828010-algorithm-flood-fill.json | false | false | 100020
.retry-1798764930078-functional-cart.json | false | false | 98800
.retry-1798765031423-debug-unfamiliar-ledger.json | false | false | 36057
.retry-1798765070116-algorithm-merge-sort.json | false | false | 100081
.retry-1798765192829-debug-unfamiliar-ledger.json | false | false | 45031
.retry-1798765240409-algorithm-merge-sort.json | false | false | 76052
.retry-1798765318393-algorithm-flood-fill.json | false | false | 82750
.retry-1798765410251-functional-cart.json | false | false | 53198
.retry-1798765506142-debug-unfamiliar-ledger.json | true | false | 47160
.retry-1798765555118-algorithm-merge-sort.json | true | false | 46252
.retry-1798765603574-algorithm-flood-fill.json | false | false | 78706
.retry-1798765683716-functional-cart.json | false | false | 70724
.retry-1798765783987-functional-cart.json | true | false | 60771
.retry-1798765846548-algorithm-flood-fill.json | false | false | 76622
.retry-1798765942050-algorithm-flood-fill.json | false | false | 88642
.retry-1798766062568-algorithm-flood-fill.json | true | false | 52603

## Verified evidence repairs on LeviPC

Adaptive qwen3.5:4b, 100 seconds per task. Frozen eb751d868cda5d7d first 20 scored 8/20, zero false completions. Backups at backups/evidence-eb751d86. Added behavior evidence, range contract, assertion identity preflight, function change checks and traversal guidance. Final optimizer 692/692, log 5f5d97cb-700f-43af-99a8-94b3ecc59171.tap. Selected live reruns span five builds, not a new 20-task score. Build boundaries after attempts 4, 10, 15 and 18. Flood fill remains unresolved. Last independent checks passed but npm test failed twice. Inspect generated tests and repair trace before retesting. Evidence matching remains sensitive to criterion wording. Next run a fresh fixed revision comparison via LOCALCODER_ADAPTIVE=1 and node run-local-evaluation.cjs qwen3.5:4b 20 connector.

## Assertion review and flood fill

703/703 optimizer tests passed (b31724b3-433f-4521-8ad8-31b6d9e4eb65.tap). Backups in backups/assertion-review-1798770162544. Assertion failures now permit independent diagnostics with time and execution guards. Candidate screening checks supported literal expectations, identity comparisons and grid access. Unsupported dynamic tests still require execution. Added zero-color regression and separate acceptance evidence for disconnected cells. Live adaptive qwen3.5:4b flood fill, 100s limit. Final revision 2/2 with no automatic repairs and advisory review concerns. Earlier attempts span revisions. No full-suite coding accuracy estimate.
