# Known issues

## Controlled experiment findings (2026-12-29)

- **Code fixes pending live rerun (2026-12-30, unit/integration verified only):** Added candidate-state rollback for regressing repairs, AST-based logging analysis for no-logging acceptance evidence (resolves the `Array.isArray` false negative), corrected root-cause handling for property/null-access and missing-export failures, and required-return validation against bare early returns. `node --test` is 522/522. The latest full live result is still 22/47 (46.81%); longest-run, anagram, and flood-fill have not been re-benchmarked since these changes.
- **Review toggle:** In the 8-task comparison, advisory local review ON added 10 review calls and about 14 s/task versus review OFF. Accuracy changed by one task (5/8 vs 4/8), which is within single-run local-model variance. Review remains optional and advisory-only.
- **Fixed causes (tests and experiments):** Workspace path alias failures (`@external/<workspace-name>/<path>`, `@external/./<path>`), unclear missing-file and file-as-search-directory errors, stalled investigation loops (now a forced proposal-only turn after 8 actions), weak model-supplied citations displacing derived evidence, and verification notes ("Do not modify tests", "Run the tests") hiding behavior evidence were addressed. Full `node --test`: 437/437. Improved runs reached 6/8 on the 8-task subset with agent requests cut from 135 to 43–55.
- **Still open:** `qwen3.5:4b` still makes genuine logic errors that model-authored tests miss (`planning-mathx-helpers` returned true for `0.5` in `isPowerOfTwo`, flagged as a false completion claim), and a bounded repair sequence can still end with a failing test (`debug-off-by-one`, Exp 6). Passing and failing tasks vary across single runs due to local-model variability. Unseen acceptance-evidence phrasings remain a false-negative risk. The 95% routine target is not met (best 8-task subset result: 3/4 routine).
- **Kilo partial artifacts:** Five completed task lines were recovered from the manually stopped Kilo benchmark (2/5 passed); no summary, metrics, or configuration was recorded. This is partial recovery only and must not be counted as a completed benchmark. The in-flight `debug-off-by-one` verification was excluded from partial scoring.
- **Full improved 47-task run (2026-12-29):** 22/47 passed (46.81%); routine 6/10 (60%), unfamiliar 16/37 (43.24%); 558 requests (11.87/task, vs 24.11 in the prior upgraded run); avg 36.65 s; 5 regressions; 5 false completion claims. Evidence-only failures remain the largest recoverable gap: 9 tasks passed independent verification and tests but left 1–3 criteria unverified. Two tasks timed out at 150 s after independent verification passed (`algorithm-rotate-array`, `dom-render-list`). Regressions: `app-todo`, `algorithm-rotate-array`, `dom-render-list`, `storage-json-store`, `async-retry-operation`. False completion claims: `app-generation-queue`, `planning-mathx-helpers`, `translate-python-to-js`, `algorithm-fibonacci`, `refactor-extract-function`. Full details in `BENCHMARK_RESULTS.md`; the 95% routine target remains unmet.

## Live benchmark baseline (qwen3.5:4b) — well below the 95% routine target

- **State:** The preserved pre-upgrade 41-task held-out baseline (11 routine, 30 unfamiliar) scored **14/41 passed (34.15%)**: routine 7/10 (70%), unfamiliar 7/31 (22.58%); first-attempt success 9/41 (21.95%), 31 tasks attempted repair, 5 repaired tasks verified (16.13% task-level), 48 repair attempts, 31.86 s/task, 5 regressions (12.20%). False completion claims were not recorded in the preserved baseline log.
- **Evidence:** `benchmark-artifacts/baseline-qwen35-41-20261228.txt` (single-attempt live `qwen3.5:4b` run). The earlier 11-task subset result (6/11) remains in `BENCHMARK_RESULTS.md`.
- **Impact:** The 95% routine coding reliability target is NOT met. Mock-mode validation passes 46/47 on the expanded 47-task suite (40/41 on the original 41 subset; known `refactor-remove-dead-code` acceptance-evidence limitation). Live completion remains limited by acceptance-evidence derivation, multi-file symbol wiring, refactoring, application creation, and 4B model reasoning.
- **Update (2026-12-29):** Controlled 8-task experiments and the improved full-suite run are recorded in `BENCHMARKS.md` and `BENCHMARK_RESULTS.md`; see the controlled experiment findings above. The 95% routine target remains open.

## Unfamiliar benchmark tasks beyond 4B model scale

- **State:** Three unfamiliar tasks added (`algorithm-flood-fill`, `translate-python-to-js`, `refactor-preserve-behavior`) all fail with `qwen3.5:4b`. This is expected — they measure genuine reasoning (algorithm synthesis, code translation, behavior-preserving refactoring) beyond memorization.
- **Evidence:** Live full 14-task suite: 10/11 routine passed (90.9%); 0/3 unfamiliar passed. Flood-fill failed on out-of-bounds edge case; trailing-zeros passed 6/7 checks; refactor passed 8/9 checks.
- **Impact:** These tasks correctly fail at current model scale. They are not counted as regressions — they measure capability gaps honestly.
- **Next:** Wider model comparison (qwen3:4b, qwen2.5-coder:7b) on unfamiliar tasks; targeted improvement of algorithmic reasoning.

## Browser calculator runtime benchmark and local launch

- **State:** Candidate generation and save verification work; requested calculator runtime behavior is unverified.
- **Evidence:** The frozen prompt generated 15,625 bytes in two Ollama requests, 3,155 output tokens and 32.9 seconds at 8K context. HTML/inline-JS checks passed, and the temporary project file read back exactly after a recovery snapshot. The isolated Electron verifier then failed before launch with Windows `spawn EPERM`. The first attempt also exhausted its 6,000-token cap; the later completion followed a generic concise-output prompt and close-body boundary handling.
- **Impact:** No pass is counted for arithmetic, keyboard, decimal behavior, history, divide-by-zero handling, recovery, theme, or browser interaction. Do not present the candidate as proven functional.
- **Additional quality evidence:** The updated browser server on 3179 returned HTTP 200 and local Qwen returned an HTTP 200 chat response, but the short reply included irrelevant reasoning. This verifies connectivity only; response quality remains weak on that smoke prompt.
- **Next:** Re-run `node scripts/practice-web-calculator.cjs` where the OS permits child-process creation. The updated browser server is running at 3179. The default 3178 port remains occupied by an older instance whose owner cannot be inspected in this permission context.

## Electron native folder picker / historical renderer crash

- **State:** No crash reproduced in current integration runs; the historical access violation is not root-caused, so stability is not claimed as conclusively fixed.
- **Evidence:** Two independent full Electron launches passed renderer checks at 1/5/15/30/60 seconds. Each run opened the actual detached Windows native picker, canceled it, opened it again and selected a populated practice workspace; synthetic cancellation, switching to an empty workspace, and switching back through the native picker also passed. Renderer remained responsive and no renderer exception/process crash was captured.
- **Limit:** Two runs are useful runtime evidence, not extended stress coverage. The previous `0xC0000005` report was not reproduced, so its cause remains unknown.
- **Next verification:** Repeat native selection/cancellation over more launches and collect Windows crash/event evidence if the historical failure recurs.

## Read-only architecture response completeness

- **State:** Reproduced in an actual Qwen practice task; LocalCoder returned a repeated-incomplete-response status instead of the requested explanation.
- **Evidence:** Isolated three-file fixture remained unchanged. LocalCoder now preserves its last answer while keeping verification incomplete. Qwen still omitted the involved function names and exact response statuses; it also described an absent user as a not-found result although the fixture returns status 200 with a null body. See `BENCHMARKS.md`.
- **Next work:** Improve source-grounded multi-file explanation and evidence selection; retain the strict incomplete state until the actual behavior is described correctly.

## Qwen task latency and coding consistency

- **State:** Partly measured; broad reliability remains below the roadmap goal.
- **Evidence:** Comparable cold API sample was 4.894 s and warm samples were 1.225/1.232 s at a 128-token cap; actual agent tasks took roughly 20.8–30.0 s for passing multi-file, async, and test-repair tasks. The distinct architecture task failed. Earlier valid and failed multi-file attempts are retained in `BENCHMARKS.md`.
- **Limit:** The historical 80.82 s request was not reproduced with the same prompt and options. The 100-case held-out comprehension target has not been evaluated.

## Verification scope

- **State:** Current deterministic suite passes; complete product validation remains unfinished.
- **Evidence:** Latest `node --test --test-reporter=spec` passed 179/179. Electron health and Ollama numbers are recorded in `PROGRESS.md` and `BENCHMARKS.md`.
- **Limit:** Passing unit tests and simulated selection do not prove native picker stability, and a 4/5 small practice sample is not a statistically broad coding benchmark.


## 2026-12-26 — Browser verification
Browser probes use synchronous interactions and conventional DOM selectors. They can miss delayed failures or reject alternate controls. Other HTML requests only check startup. Edited drafts need rechecking. No guarantee of general correctness.


## 2026-12-26 — Terminal assistant builder
Orbit depends on LocalCoder scripts and local qwen3:4b. Session memory only. /test designs cases without execution. /ask uses a single excerpt.


## 2026-12-26 — Planned CommonJS generation
Model reviews can reject correct code or overlook defects. Plans guide whole-file generation. Terminal programs are not automatically executed. Only named pure functions have optional behavioral cases.

## Terminal worker verification
Simulated CLI is not native Node. 240 ms per turn, 5 s per worker. Async tasks, native modules, streams, real Ollama and filesystem semantics are not covered. Generated tests may be incomplete.

## 2026-12-27 — Browser agent endpoint limits

- **Existing test-edit phrasing heuristic:** A real autonomous clamp run with the prompt ending "Run the existing tests and verify the change." was classified by the existing `AgentRuntime` heuristics as both allowing test edits and requesting test coverage. The coverage pass modified `clamp.test.js`, and the run ended `partially_completed`. Adding "Do not modify tests." made the request explicitly forbid test edits, and the next successful run changed only `src/range.js` with tests unchanged. The runtime heuristic was not changed here. Evidence: `.localcoder-browser-agent-e2e-clamp-attempt1.json`.
- **Qwen variability:** `qwen3:4b` is not deterministic. One async prompt run stopped at objective analysis with clarifying questions (`needs_clarification`), and one range run hit the iteration limit after guessing paths under `src/` that did not exist. Putting the fixture in `src/` and naming `src/range.js` in the request produced a verified completion. Browser autonomous runs inherit this model variability.
- **Browser UI and live checks:** The Agent/Autonomous controls are covered by HTTP/fixture tests and static page/script parsing, and the endpoint E2E confirmed the served page contains Agent mode. No real browser click-through was run because Chrome is not available and Electron automation was not used for this task. `GET /agent/status` is polled during runs; there is no browser endpoint for cancelling an active run.

## 2026-12-27 — Reliability follow-up and qwen3.5 integration

**Resolved in this session:**

- **Test-edit phrasing false positive:** “Run the existing tests and verify the change.” no longer authorizes test edits or requests new test coverage. Shared helper `src/agent/request-intent.js` is used by `agent-runtime.js` and `ollama-model.js`. Live `qwen3:4b` permission-compliance task passed (19.8 s, tests unchanged); regression tests added.
- **Generated-project test failures:** `projects/test-debug.js` (invalid `const module` redeclaration) and `projects/test-task-manager.js` (`getTasks` export overwritten; stale search-result assertion) now pass. Tests were fixed, not removed or weakened.
- **Browser cancellation:** `POST /agent/cancel` now cancels the active runtime; Stop calls it. Covered by an HTTP test with a hanging model.
- **`qwen3.5:4b`:** Verified compatible with `AgentRuntime`; added to browser model choices. Live success 3/4 tasks and browser E2E `completed` on attempt 3.
- **Behavior evidence path bug:** File paths such as `src/range.js` no longer inject “range” as a behavior keyword; evidence for multiple criteria is no longer duplicated as whole test output.

**Still open:**

- **Conservative evidence false negatives:** Browser E2E attempt 2 left AC-05 unverified although behavior was independently correct; attempt 3 passed after the phrasing update. Model-generated criteria using words such as “match expectations” without a concrete literal can still fail closed. Need a collected phrase corpus before widening rules.
- **Dynamic computed values (R-11):** Criteria such as “contains only the value returned by `calculateTotal(0, 25)`” still need safe bounded evaluation or a non-trusting evidence path.
- **Duplicate generic evidence (R-12):** Root-cause and implementation-fixed criteria still collide on a shared file path.
- **Model variability:** `qwen3.5:4b` diagnosed the clamp bug in the permission task but never proposed the fix; `qwen3:4b` and `qwen3.5:4b` are non-deterministic on small samples.
- **Model benchmark coverage:** Live samples are 1–4 attempts per model; TTFT, GPU/RAM per task and the full 11-task suite are not measured yet. `gpt-oss:20b` (13.8 GB) is slow on 8 GB VRAM and is no longer auto-selected over installed Qwen models.
- **Browser UI:** The new cancel/model controls are covered by HTTP/fixture and script-parse tests, not by a real browser click-through.
- **No OS process sandbox** for project check commands; historical Electron native-picker access violation is still unattributed.


### Autonomous unchanged proposal recovery

Root discovery included an archived _phase2-backup-20261227/reliability-core.test.js assertion (349/350 during development). Active tests passed. Unchanged proposal feedback cannot guarantee semantic correctness.


### Repair evidence — 2026-12-27

Single-line comparisons only. Clamp live run passed behavior but reported partial completion and attempted unchanged edits. Archived test still fails under default discovery.

### 2026-12-28 — R-11/R-12 evidence implementation and default test discovery

**Resolved in code with deterministic tests** (live re-run recorded in `BENCHMARK_RESULTS.md`):

- **R-11 dynamic computed values:** `src/agent/computed-value.js` extracts literal-argument calls from acceptance criteria and evaluates the referenced workspace module in a child Node process with the permission model enabled (read-only workspace, no child processes/workers/network), hard timeout, and only when the on-disk module matches observed read-back content. It emits a distinct `computed_value_evaluation` observation; a wrong file value stays unverified. Wired into `finishAutonomous`; tests in `tests/evidence-reliability-r11-r12.test.js`.
- **R-12 distinct diagnosis evidence:** Root-cause criteria cite the recorded diagnosis, implementation criteria cite changed lines, and test criteria cite runner summary lines; a generic "Fix the bug." diagnosis and an unchanged implementation remain unverified. Tests in `tests/evidence-reliability-r11-r12.test.js`.
- **Diagnosis-only recovery:** one bounded proposal-only turn when the model diagnoses but never proposes; stops if it still returns no proposal (`tests/evidence-reliability-r11-r12.test.js`).
- **Repair context:** expected/actual pairs preserve direction for Node/TAP/Jest output and stay bounded so separate failures are not bridged (`tests/repair-context.test.js`).
- **Unchanged proposal recovery:** identical autonomous proposals receive one recovery hint before staging (`tests/autonomous-no-change.test.js`).
- **Default test discovery:** archived snapshot test copies under `_phase2-backup-20261227/` and `.localcoder-checkpoint-20261226/tests/`, plus the new pre-edit backup copy in `_phase3-evidence-backup-20261228/`, were renamed to `.bak` (no files deleted) so `node --test` no longer treats them as active tests. Root `node --test` now passes 317/317; `node --test tests/` passes 311/311.
- **Evidence wording from live suite:** gerund export phrasing ("a file named queue.js exporting ...") and test-file coverage phrasing ("test file ... covering ... operations ...") now route to export/test-coverage evidence; regression in `tests/evidence-reliability-phase2.test.js`. Targeted `qwen3.5:4b` `app-generation-queue` rerun passed with `unmetCriteria=[]`. Other unseen phrasings remain a false-negative risk.

**Still open:** live confirmation of the dynamic-value path, repeated full-suite rates, TTFT/GPU/RAM metrics, browser pause/resume and history, OS-level process isolation, and the heuristic-verifier false-negative risk for unseen phrasings.


## 2026-12-29 stabilization

Earlier targeted live report still has four unresolved cases (todo constructor, unresolved promise, missing store.js, async retry timeout). No rerun of those cases in this stabilization pass.


## 2026-12-30 browser Auto routing

Routing uses English keywords and can misclassify mixed requests. Dependency hints are partial, limited to already-read files. Five passes do not establish general accuracy or isolate the effect of routing.


## 2026-12-30 web project continuation

Web continuation requires a first proposal and a recognized separate-file request. Only local sibling dependencies are supported. Static checks and generated tests cannot establish complete UI behavior.


## 2026-12-30 — New verifier findings
- Fixed conservative explicit old/new numeric transitions, counted CommonJS named-source re-export evidence, and named scenario coverage with separate observed/executed cases. Other syntax and phrasing remain unverified; these are bounded rules, not a general semantic proof. Full tests 481/481.
- Live binary search passed 9 independent checks and tests but failed strict completion due duplicate coverage evidence in one run and a 45 s deadline in another. New coverage fix is deterministic-tested only; final paraphrase change was not live rerun.
- In post-change reruns, timeout modification regressed and calculator reported completion despite failed independent behavior; investigate exact failed public interface check and remaining false-positive paths. No claim of improved overall model accuracy.
- Driver registry reports 8 GB class VRAM, not 16 GB. Qwen3.5 9B installed but no demonstrated strict advantage over 4B; avoid changing default. No OS sandbox added.


## 2026-12-31 verification and timing
Math helper live Qwen3.5 4B timed out twice at 100 seconds. First attempt failed fractional handling. Retry passed all 11 independent checks but did not finalize. Do not promote either attempt. Named test analysis supports direct assertions and inline for-of pairs. Other forms can need manual verification. Non-mutation source fallback is limited to a simple numeric maximum normalization with corroborating passing tests. Full process isolation remains open.


## 2026-12-31 reliability review

The HTTP ClientRequest ECONNREFUSED was reproduced and contained. The generated client still failed on that attempt. DOM timed out. Some generated tests conflict with working implementations. The latest code has not passed all live retries. Prior 43-task scores cannot be merged with changed revisions.


## Verification work on LeviPC, 2026-12-31

Node permissions do not guarantee OS isolation. The HTTP fixture enables network access. Mutation coverage, browser interaction, generalized routing and full held-out scores remain open. See VERIFICATION-SESSION.md.


See ADAPTIVE-RESULTS.md for the opt-in routing experiment, verified candidate ranking, paired results and remaining limitations. Keep adaptive routing optional pending more evidence.
