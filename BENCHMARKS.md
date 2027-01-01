# LocalCoder benchmark record

## 2026-12-29 — Partial Kilo recovery and controlled 8-task experiments

**Partial Kilo run (recovered, NOT a completed benchmark):** The manually stopped run left 5 completed task lines in `%TEMP%/kilo/exp-configA.json` with no summary, metrics, or configuration definition. Preserved as `benchmark-artifacts/partial-configA-interrupted-20261229.json`/`.log` (`completedBenchmark: false`): 2/5 passed (comprehension-pricing, algorithm-binary-search), routine 1/3, unfamiliar 1/2, 2 repair attempts, 0 repaired passes, avg 41.06 s. Model calls/tokens were not captured. The in-flight `debug-off-by-one` evidence was preserved separately and NOT counted.

**Controlled experiments (live `qwen3.5:4b`, 8 tasks, 150 s timeout, candidate repair ON, one sequential run per configuration):** Subset: comprehension-pricing, bugfix-clamp-range, multifile-stats-range, planning-mathx-helpers, algorithm-binary-search, algorithm-palindrome, debug-off-by-one, debug-null-handling. Full per-task data: `benchmark-artifacts/experiment-20261229-controlled-comparison.json`.

| Run | Config / code | Passed | Routine | Unfamiliar | First-attempt | Repairs (repaired pass) | Agent requests | Avg model calls | Avg time | Median | False claims | Regressions |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Exp 1 | review ON, baseline code | 5/8 | 2/4 | 3/4 | 4/8 | 3 (1) | 135 + 10 review | 18.13 | 39.82 s | 36.41 s | 0 | 0 |
| Exp 2 | review OFF, baseline code | 4/8 | 2/4 | 2/4 | 3/8 | 4 (1) | 135 | 16.88 | 25.87 s | 19.70 s | 0 | 0 |
| Exp 3 | review OFF, improved v1 | 5/8 | 2/4 | 3/4 | 5/8 | 5 (0) | 66 | 8.25 | 18.18 s | 20.54 s | 0 | 0 |
| Exp 4 | review OFF, improved v2 | 6/8 | 3/4 | 3/4 | 5/8 | 3 (1) | 48 | 6.00 | 16.32 s | 14.43 s | 0 | 0 |
| Exp 5 | review OFF, improved v3 | 6/8 | 3/4 | 3/4 | 5/8 | 2 (1) | 43 | 5.38 | 13.72 s | 13.89 s | 1 | 0 |
| Exp 6 | review OFF, improved v4 | 6/8 | 3/4 | 3/4 | 5/8 | 4 (1) | 55 | 6.88 | 15.75 s | 12.90 s | 1 | 0 |

- Review toggle (Exp 1 vs 2, same code): review OFF saved 10 review calls and about 14 s/task; the 5/8 vs 4/8 accuracy difference is within single-run local-model variance. Both runs used 135 agent requests.
- Fixes driven by failures: path alias recovery (`@external/<workspace-name>/<path>`, `@external/./<path>`), clearer missing-file and file-path-for-search errors, workspace-relative tool descriptions, a forced proposal-only turn after 8 investigation actions (second nudge at 16), and acceptance-evidence fixes (test creation, named test file coverage, unchanged-file wording, behavior lines from passing tests, description-only no-test-edit/test-execution classification, derived-evidence precedence over model-supplied citations). Full `node --test`: 437/437.
- Exp 6 result: 6/8 with zero regressions; `algorithm-palindrome` now PASS. Remaining failures were genuine model errors: `planning-mathx-helpers` missed `isPowerOfTwo(0.5) === false` and produced a false completion claim; `debug-off-by-one` ended with a failing test after 3 repairs.
- Promising configuration: review OFF plus the improved code held 6/8 on three consecutive runs and cut agent requests from 135 to 43–55 (~60% fewer).
- Full 47-task run with this configuration (live `qwen3.5:4b`, review OFF, 150 s timeout): **22/47 passed (46.81%)**, routine 6/10 (60%), unfamiliar 16/37 (43.24%), first-attempt 18/47 (38.30%), 33 repair attempts with 4 repaired passes (20%), 558 requests (11.87/task), avg 36.65 s (median 22.01 s), 5 regressions, 5 false completion claims. Original-41 subset: 21/41 (51.22%) vs pre-upgrade baseline 14/41 (34.15%). Report/log: `benchmark-artifacts/full-qwen35-47-improved-20261229.json`/`.log` (exit 1 from live regressions). Nine failures were evidence-only (verify/tests passed, criteria unverified) and two were 150 s timeouts with verification already passed; see `BENCHMARK_RESULTS.md` for the breakdown.

## 2026-12-29 — Phase 7 baseline and expanded metrics

- Preserved pre-upgrade 41-task live baseline for `qwen3.5:4b`: `benchmark-artifacts/baseline-qwen35-41-20261228.txt` — **14/41 passed (34.15%)**, routine 7/10 (70%), unfamiliar 7/31 (22.58%), first-attempt 9/41 (21.95%), successful repair rate 5/31 tasks (16.13%), 48 repair attempts, 485 requests (11.83/task), 31.86 s/task, 5 regressions (12.20%). False completion claims were not captured in that baseline log.
- `scripts/benchmark-suite.js` now reports first-attempt success, final verified success, successful repair rate, regression rate, average/median completion time, average model calls (agent + local review), and false completion claims, with explicit definitions and an original-41 `baselineComparable` summary.
- Suite expanded to 47 tasks (37 unfamiliar) with DOM, persistent storage, local-fixture API, async, error-handling, and regression-prevention coverage. Mock harness: 46/47 (known `refactor-remove-dead-code` acceptance-evidence limitation; 6/6 added coverage tasks pass). Upgraded live `qwen3.5:4b` run results appended when complete; mock mode is never counted as model capability.

## Browser single-file calculator (2026-12-26)

Frozen user prompt: “Build a fully functional calculator with a professional dark theme, rounded buttons, keyboard support, calculation history, and error handling. Include all HTML, CSS and JavaScript in this single file. Do not use eval().”

| Attempt | Qwen output | Deterministic checks | Isolated browser behavior | Result |
|---|---|---|---|---|
| Initial | Reached 6,000-token bounded budget without a complete document; no file was saved | Fail: incomplete HTML | Not run | **Fail** |
| After concise-output and body-boundary continuation changes | 15,625 bytes; 3,155 output tokens; 2 requests; 32.9 s; 8,192 context | Pass: complete document, inline JavaScript syntax, self-contained page; saved via recovery snapshot and read back byte-for-byte | Blocked: Electron child process creation returned Windows `spawn EPERM` | **Unverified / not a pass** |

The practice harness `scripts/practice-web-calculator.cjs` uses a fresh temporary project and fixed checks for keyboard arithmetic, decimal arithmetic, history, visible division-by-zero feedback, error recovery, dark/rounded styling, keypad controls, and browser console errors. It deletes only its own temporary fixture. No answer was manually written or repaired. The second run reached the runtime harness, but the environment blocked Electron before any interaction check could execute; no calculator behavior is claimed.

## Context-window experiment

Ollama `qwen3:4b` Q4_K_M, identical 19-token prompt and 128-token cap:

| Context | Wall | Load | Generation | Rate | GPU memory observation |
|---:|---:|---:|---:|---:|---:|
| 8,192 | 3.530 s | 2.326 s | 1.077 s | 118.84 tok/s | Later loaded-model sample: 3.9 GB Ollama VRAM; 5,795 MiB total device use |
| 16,384 | 4.427 s | 3.266 s | 1.082 s | 118.35 tok/s | Concurrent sample: Ollama `size_vram` 5.09 GB; `nvidia-smi` 6,937/8,151 MiB, 96% utilization |

16K context did not improve generation throughput and added about 0.9 s to load time while using roughly 1.2 GB more VRAM. It is selected only when large existing source plus repair context requires it; ordinary generation stays at 8K. The GPU reading is a single observed workload, not a universal peak guarantee.

## Current local model

Model: Ollama `qwen3:4b`; context default now follows `OLLAMA_CONTEXT_LENGTH` or 8192. No other model was downloaded.

## Inference latency

The reusable script is `npm run bench:ollama`; it explicitly unloads before the first sample and reports server load, prompt evaluation, generation and output truncation.

| Run | Wall | Load | Prompt | Generation | Rate | Output |
|---|---:|---:|---:|---:|---:|---|
| Explicit cold unload, 23 prompt tokens, 128-token cap | 5.69 s | 4.38 s | 71 ms | 1.23 s | 104.0 tok/s | 128 tokens; cap reached; verbose |
| Warm sample 1 | 1.23 s | 5 ms | 10 ms | 1.20 s | about 106 tok/s | cap reached |
| Warm sample 2 | 1.22 s | 5 ms | 12 ms | 1.19 s | 107.7 tok/s | cap reached |

These are performance samples, not answer-quality passes. Previous 80.82-second smoke request generated 230 tokens for a short exact response; it was not directly comparable to the capped samples. Objective prompts now set `think:false` and a 700-token cap. Actual agent calls remain much slower than simple API samples due to multiple long structured requests and tool loop iterations.

## Real AgentRuntime practice

Harness: `npm run bench:agent`. Each run creates an isolated temporary workspace under the project, uses actual `AgentRuntime` and Ollama, snapshots original tests, executes the fixture's `npm test`, independently checks behavior, then removes fixture/task data. Latest result JSON: `.localcoder-last-run.json`.

| Task | Category | Time | Existing tests preserved | Independent behavior | Agent status | Result |
|---|---|---:|---|---|---|---|
| Repair clamp lower/upper/in-range bug | Single-file bug fix | 28.2 s | Yes | Pass | completed | **Pass** |
| Add `average` in `stats.js`, export from `index.js`, add edge-case tests | Multi-file feature | 44.7 s | N/A (test creation requested) | Code pass; required new tests absent | partially_completed | **Fail** |
| Same explicit multi-file feature after bounded acceptance-repair changes | Multi-file feature | 14.2 s | No files changed | Not reached | needs_clarification | **Fail** |
| Same task with explicit unmet-criteria repair prompt | Multi-file feature | 56.0 s | No test changes | Fail (public export binding undefined) | partially_completed | **Fail** |
| Same task with deterministic repair objective preserving original criteria | Multi-file feature | 19.9 s | No test changes | Code correct; required tests absent | partially_completed | **Fail** |

Earlier runs of this same task failed due malformed objective arrays, incorrect code, attempted test changes, and incomplete evidence. Those do not count toward diversity. Only one task category has a current pass; the required initial 4/5 diverse-task gate is not met. No 100-case held-out semantic benchmark has been run.

The multi-file task independently confirmed correct `average` behavior and public re-export, but Qwen did not add tests despite the request. The existing single `sum` test passed, which did not verify the new feature. The autonomous acceptance repair loop repeated the implementation proposal and reran tests without satisfying the missing test criteria. The runtime now filters unchanged proposals to stop this ineffective retry pattern. This multi-file attempt is a failure, not a pass.

The latest prompted repair attempt changed `index.js` to export `average` without importing/binding it. The existing test command caught the `ReferenceError`; a bounded repair did not recover. No test file was changed. This is recorded as a distinct failure mode: cross-file symbol wiring and repair from a runtime stack trace.

## Integrity rules

- A pass requires agent status `completed`, passing project checks, unchanged tests unless edits were explicitly requested, and independent behavioral assertions.
- Tests that are rewritten to bless incorrect behavior do not count.
- Record model failures and partial completions; do not adapt criteria after seeing a failing result.
- Keep development tasks separate from future held-out tasks.

## 2026-12-26 verified multi-file coverage result

| Task | Category | Time | Applied/read-back | Checks | Independent gate | Agent | Result |
|---|---|---:|---:|---:|---|---|---|
| Add/export `average`, preserve `sum`, and add empty/positive/mixed-sign tests | Multi-file feature | 20.8 s | 3/3 | `npm test`: 4/4 passed | Correct behavior; exact original `sum` declaration preserved; each requested test class found in an asserted test case | completed, 0 repairs | **Pass** |

Method: actual LocalCoder `AgentRuntime` + local Ollama `qwen3:4b` in an isolated practice workspace. The runtime discovered `stats.test.js`, ran a test-only coverage pass, applied the merged proposal, read back each changed file, and ran the practice project's test command. The fixture checks positive and negative values semantically and does not require the model to use a predetermined sample array.

The external structural/test coverage gate was corrected after the earlier run: it previously required specific numeric samples and incorrectly failed the agent's valid `[-1, 0, 1]` test. The latest run passes both LocalCoder acceptance verification and the independent fixture. Earlier failed multi-file runs remain listed above and are not erased.

Current diverse practice evidence is two distinct tasks: clamp bug repair and this multi-file feature. Repeated attempts at the same multi-file feature are not counted as additional diverse tasks. The initial 4/5 gate and 100-case held-out comprehension target remain unmet.

## 2026-12-26 continuation: runtime and inference evidence

| Task | Category | Model | Time | Checks / independent gate | Result |
|---|---|---|---:|---|---|
| Fix `loadProfile` to return the async result and propagate rejection | Async bug fix | qwen3:4b | 30.0 s | 2/2 tests; independent resolved and rejected behavior passed; tests unchanged | **Pass** |
| Correct only the requested expected value; preserve implementation and empty-list assertion | Test repair | qwen3:4b | 28.6 s | 2/2 tests; independent file-content assertions passed; runtime acceptance evidence complete | **Pass** |
| Explain a small three-file request path, including not-found behavior, without edits | Architecture explanation | qwen3:4b | 10.7 s | no files changed; LocalCoder repeated incomplete final response; requested explanation not recovered | **Fail** |

The test-repair run exposed a verifier gap: reading `sum.js` without editing it was accepted as evidence for preserved behavior. Runtime verification now additionally requires a passing assertion in a test that imports the named module. Focused regression tests and the live test-repair task pass with this evidence. The architecture task remains a failure even though its workspace was unchanged.

## Ollama latency sample

Comparable prompt, deterministic decode, `think:false`, `num_predict:128`, after an explicit model unload:

| Sample | Wall | Load | Prompt eval | Generation | Rate | Tokens |
|---|---:|---:|---:|---:|---:|---:|
| Cold after unload | 4.894 s | 3.591 s | 84 ms | 1.213 s | 105.53 tok/s | 128 (cap reached) |
| Warm 1 | 1.225 s | 4 ms | 10 ms | 1.200 s | 106.66 tok/s | 128 (cap reached) |
| Warm 2 | 1.232 s | 5 ms | 8 ms | 1.207 s | 106.02 tok/s | 128 (cap reached) |

These capped outputs are performance measurements, not answer-quality passes. During sampling, `ollama ps` reported qwen3:4b at 100% GPU with an 8192-token context; `nvidia-smi` reported 6,537/8,151 MiB allocated and 17% utilization. The earlier 80.82-second request was a different 230-token verbose response. Excessive generated/reasoning tokens are a plausible contributor, but these samples do not isolate that historical request's exact cause. Objective prompts use `think:false` and a bounded generation limit; whole-agent requests still incur multiple structured calls.

The Node suite passed after the preceding changes (177 tests at that checkpoint); the latest full spec run after telemetry and response-retention regressions passed 179/179. The Electron CDP harness passed renderer checks at 1/5/15/30/60 seconds, cancellation, distinct-root switching, and empty workspace initialization. Native Windows picker behavior remains unverified because that scenario uses the explicit test-only IPC hook.

## Agent request-cost telemetry

`OllamaModel` now retains a bounded, content-free request ledger (request wall time, model load, prompt/generation token counts and durations, throughput, character counts, context size, and finish reason). It does not store prompt or response text. A regression verifies the metadata and absence of prompt content.

| Actual AgentRuntime task | Requests | Prompt tokens | Generated tokens | Sum of request wall times | Task wall |
|---|---:|---:|---:|---:|---:|
| Architecture explanation (incomplete) | 6 | 10,674 | 931 | 11.97 s | 12.0 s |
| Test repair (completed) | 8 | 19,019 | 804 | 11.58 s | 12.1 s |

The multi-call task ledger shows repeated structured prompts are a meaningful cost: each task used 6–8 requests and 10.7k–19.0k prompt tokens, even though generated output totaled fewer tokens. Per-request generation in these agent runs was about 70–89 tok/s, lower than the isolated capped API samples. This is measured request cost, not proof that prompt reduction preserves quality. Next optimization should reduce redundant model/tool turns while keeping the frozen practice acceptance gates.

## Prompt-trimming experiment

Removed parameter prose from the tool catalogue while retaining the strict JSON argument schema, then reran the same frozen test-repair fixture. The task passed in both runs, but the change did not reduce prompt tokens and added a model request:

| Variant | Result | Requests | Prompt tokens | Generated tokens | Request wall sum | Task wall |
|---|---|---:|---:|---:|---:|---:|
| Original tool catalogue | completed | 8 | 19,019 | 804 | 11.58 s | 12.1 s |
| Trimmed tool catalogue | completed | 9 | 19,036 | 1,453 | 18.24 s | 18.8 s |

The prompt change was reverted. The evidence shows that this duplicated prose was not the dominant token cost; keep the measured baseline reports and target repeated agent turns or schema/context composition in the next experiment.

## Electron native-picker runtime repetition

`node scripts/electron-health.js` completed twice in separate launches. Each run passed renderer checks at 1/5/15/30/60 seconds, synthetic cancel, actual native dialog cancel, switch to an empty workspace, then actual native dialog selection back to the populated workspace. The default picker path was configured only by the E2E environment; selected paths still went through the application’s normal canonical-path, private-data, and grant-overlap checks. No renderer exceptions or process crashes were captured. This does not identify why the historical `0xC0000005` occurred.


## 2026-12-26T19:47:16.896Z counter-module repair-context rerun

- Model: local Ollama `qwen3:4b`.
- Frozen task: CommonJS `createCounter(initial = 0)` with get/increment/decrement/reset, repeated updates, and negative initial values.
- Baseline failure before repair-context change: 108.353 s; first/repair attempts ended in syntax-invalid output (`Unexpected token '...'`); nothing saved.
- Post-change targeted test evidence: 14/14 browser/editor regressions passed, including new checks that repair context is normalized, omits reasoning text, and preserves the complete failed source including its tail.
- Full repository Node regression suite after the change: 199/199 passed.
- Live post-change run after reconnect: **TIMEOUT / UNVERIFIED**. Terminal execution runner terminated the process at 120 seconds. No benchmark PASS/FAIL report, behavior assertions, recovery snapshot result or final aggregate token report was collected. Excluded from task-success rate.
- The practice harness created an empty temporary directory `projects/.practice-web-counter-LKtzIF` before termination. It produced no saved counter source.
- Existing `.trial-counter*.txt` files are historical drafts, not evidence from this timeout.
- The 95% held-out task-success target remains unmet/unmeasured.


## 2026-12-26T20:06:12.021Z counter module live attempt — model failure

- Model: local Ollama `qwen3:4b`, frozen task: complete CommonJS module exporting `createCounter(initial = 0)` with get/increment/decrement/reset; repeated transitions; negative initial values.
- **Result: FAIL** after 143,794 ms. No file saved; runtime behavior assertions, recovery snapshot and exact read-back were not achieved.
- Attempt 1: 5,022 generated tokens, 3 requests, 52,393 ms request time, 8,192 context; nominal attempt budget 4,000 tokens was exceeded and generation terminated with `Source response reached the 4000 token safety budget.`
- Attempt 2: 3,528 generated tokens, 2 requests, 37,576 ms request time, 16,384 context; failed JavaScript syntax validation with `Unexpected identifier 'createCounter'` at an embedded English explanation line.
- Total: **8,550 generated tokens**, **5 requests**, **89,969 ms summed request time**, **143,794 ms wall time**.
- The failure report now aggregates both attempts, not only the last progress event. A regression covers per-attempt and aggregate tokens/requests/time and empty telemetry.
- Targeted regressions 16/16 pass; full Node suite 201/201 pass; direct package syntax checks 21/21 pass. These unit/syntax tests do not count as live coding-task passes.
- Prior counter attempts remain recorded separately: baseline invalid-JS failure; one lost-session/unverified run; one 120 s terminal-runner timeout; one 52.8 s failure on documentation-style pseudocode; this run failed on embedded explanatory prose. No live counter pass yet.
- No 95% task-success claim. Failures/timeouts/unverified runs remain in the reliability history.


## 2026-12-26T20:21:33.051Z — Structured source-envelope and precise per-request telemetry

- Ollama compatibility check: local server `0.40.26`, local model `qwen3:4b`; `/api/generate` with a JSON schema for exactly `source_chunk:string` and `complete:boolean` returned a valid envelope, `done:true`, `done_reason:"stop"`, `eval_count:17`, `prompt_eval_count:35`. This was a minimal protocol probe, not a code-task result.
- HTML/JS generation now requires this schema on each request and JSON-decodes once. Envelope shape errors fail closed. No heuristic extraction of prose, markdown or thinking text occurs; candidate bytes are validated exactly.
- Per-request telemetry: requested output cap, actual eval count, prompt eval count, finish reason, response bytes, accumulated candidate bytes, elapsed milliseconds, context and protocol/request errors. Failed HTTP/transport, protocol, short-repeat, size-limit and final syntax results are included.
- Generation remains multi-request without a cumulative output-token ceiling; per-request `num_predict=2400`, finite context, max wall deadline, character-size limit, cancellation and no-progress controls remain.
- Regression verification: targeted 26/26; full Node suite 211/211; direct syntax checks 25/25.
- **Live frozen counter result after this protocol change: NOT YET RUN.** No live pass is implied by the unit suite or compatibility probe. The next run will use unchanged independent behavior checks, and success requires a valid saved source, recovery snapshot, exact read-back and runtime assertions.


## 2026-12-26T20:24:52.534Z pre-benchmark generation invocation attribution

- Added invocation ID to each generated file operation's progress events. The benchmark summary now groups each editor invocation separately by generation ID and local attempt number; initial create and subsequent behavior-repair attempt 1 are no longer merged.
- Tests after grouping change: targeted 27/27, full Node suite 212/212, direct syntax checks 25/25.
- Current full-source hashes are recorded in local PROGRESS.md and collaboration Message 007.
- **Frozen live counter with the strict JSON schema: pending.** Original fixture/independent assertions unchanged. Next result must include per-invocation request telemetry, actual behavior, recovery snapshot and exact read-back.


## 2026-12-26T20:42:28.327Z — Frozen Qwen3:4b counter benchmark PASS after diagnostic repair update

- **Model:** local Ollama `qwen3:4b`; frozen CommonJS counter task and independent behavior assertions unchanged.
- **Result: PASS** in 4,763 ms. Final `counter.js` was 307 bytes, SHA-256 `5b571ea708c8d0fd8a86264a353d0510228416b9946eeef727c68fc580b6695d`.
- **Independent behavior:** PASS for `module.exports.createCounter` named function, initial value, repeated increment/decrement, reset to initial, and negative initial value.
- **Persistence/recovery:** exact saved file read-back verified; recovery snapshot IDs `my4vyeba-aea32ccd-088f-4c5a-bdd0-67842c685b31` and `my4vyf5j-a78b7c13-b27c-483c-8b33-63d94b621555` recorded.
- **Generation accounting:** 3 requests, 7,200 requested output-token slots (2,400/request), 217 actual output tokens, 1,632 prompt tokens, 4,741 ms summed request time. All three responses reported `done_reason=stop`; each request’s protocol envelope was valid and final source completed.
- **Invocations:** initial generation ID `72c45755-6857-4a29-be38-cb280a9eb0f5`: first candidate was incomplete JavaScript (25 output tokens, 2,794 ms), followed by syntax repair (88 tokens, 869 ms). Separate behavior-repair invocation ID `3bfc4d7a-73c2-4354-b090-e0dfcf372ccd`: 104 tokens, 1,078 ms; final independent checks passed. One harness-level behavior repair was used.
- **Targeted regressions after current diagnostic and escaped-string edits:** 34/34 passed.
- **Full repository Node suite after current edits:** 223/223 passed.
- **Syntax verification:** 25/25 package plus edited scripts/tests parsed successfully.
- Earlier counter FAIL/TIMEOUT attempts remain part of the reliability record; this is the first observed frozen counter PASS, not evidence of 95% success on varied held-out tasks.


## 2026-12-26 — Browser verification
Local qwen3:4b, web editor only. 228/228 automated tests passed. Live toggle passed first draft. Counter passed after repair including initial zero, output element and both buttons. Calculator passed click addition but failed keyboard subtraction in three attempts with null addEventListener target. Rejected before save. These are practice prompts, not a held-out accuracy estimate.


## 2026-12-26 — Terminal assistant builder
232/232 node tests passed. Live Orbit CLI listed src/main.js, answered Electron from excerpt, corrected add subtraction, recalled add and drafted double then discarded without leaving a file. Web editor and CLI practice only.


## 2026-12-26 — Planned CommonJS generation
236/236 Node tests passed. Live duration conversion passed four sandbox examples and model review, but parseInt accepts trailing junk by inspection. Independent assistant task repeated a syntax error and was rejected before execution or save. No Orbit scaffolding used. No AgentRuntime stage qualification.

## 2026-12-26 — Planned code retry
Third attempt swaps writer and reviewer and omits previous source. Syntax feedback adds location. 237/237 tests passed. Live assistant task triggered swap and failed. Separate rerun passed static review first attempt (4423 characters). No execution or save, memory unverified.

## Dependency policy update
Reinforced built-in constraints during planning and retries. Live independent assistant attempt 3 passed static model review but had a misspelled API URL variable. No execution or save. Added request constant typo heuristic with regression test.

## Terminal worker verification
243/243 unit suite. Live tally passed 4 fixed steps on attempt 3. Automatic tests remain unreliable. Uppercase failed syntax, automatic tally did not finish in connector time. Controlled repair test passed with scripted candidate responses and real sandbox execution. Worker tests observed timeout, child_process denial, virtual file I/O and fixture chat.

## Raw JavaScript generation
Removed mandatory JSON encoding of source for planned code. 244 tests passed. Live assistant retry reached simulated terminal but failed search. No verified assistant.

## 2026-12-28 — Session 3 live suite and targeted reruns

- Full 11-task `qwen3.5:4b` suite (`.localcoder-benchmark-suite-live-phase2-qwen35-full6.json`), single attempt per task: **6/11 passed; routine 6/10 (60%)**; 9 repair attempts; 110 requests; 313,028 prompt / 15,434 generated tokens; 275.7 s total; flagged regression `functional-cart`. `app-generation-queue` passed all 9 independent checks but failed on an evidence phrase gap (fixed; targeted rerun below). `planning-mathx-helpers` failed `isPowerOfTwo(0.5) === false`; `error-recovery-strings` failed `slugify(" Hello World ")`; `functional-cart` behavior checks passed but the model-authored test failed `npm test` after 1 repair. Full per-task table in `BENCHMARK_RESULTS.md`.
- Targeted reruns: `qwen2.5-coder:7b` `comprehension-pricing` **PASS** 17.7 s, 0 repairs, 4 requests, 7,870/525 tokens, `answer.txt="0"` (`.localcoder-benchmark-suite-live-phase2-7b-r4.json`); `qwen3.5:4b` `app-generation-queue` **PASS** 28.6 s, 0 repairs, 5 requests, 9,786/1,863 tokens (`.localcoder-benchmark-suite-live-phase2-qwen35-queue5.json`).
- Still not measured: true TTFT through the streaming path, peak GPU/RAM per task, and repeated full-suite attempts per model.

## 2026-12-27 — Browser agent endpoint autonomous E2E (local Qwen3:4b)

- **Harness:** Temporary HTTP server from `scripts/local-chat.cjs` with real `createBrowserAgent` and an isolated fixture; POST `/agent` (`X-LocalCoder-Model: qwen`, `autonomous: true`) plus independent file, behavior, and `node --test` checks. Reports: `.localcoder-browser-agent-e2e.json` (pass) and `.localcoder-browser-agent-e2e-clamp-attempt1.json` (retained failed attempt). This is a practice E2E, not a held-out benchmark.
- **PASS — final range task:** Prompt: `Fix the clamp bug in src/range.js so values below min return min, values above max return max, and in-range values are unchanged. Run the existing tests and verify the change. Do not modify tests.` HTTP 200, status `completed`, 14.2 s, applied `["src/range.js"]`, tests unchanged, `npm test` exit 0, read-back verified 1 file, repair attempts 0, all 4 acceptance criteria passed (`verification.complete=true`). Independent boundary checks `clamp(-2,0,5)=0`, `clamp(8,0,5)=5`, `clamp(3,0,5)=3` all passed; independent test exit 0; served page contains Agent mode. Task `e256b00e-81c1-4770-9788-8ba409697fef`.
- **Retained attempts:** (1) `clamp.js` prompt without "Do not modify tests." ended `partially_completed` after 73.8 s: the existing test-edit heuristic let the coverage pass modify `clamp.test.js`, and two read-backs left the behavior criteria unverified even though `clamp.js` was fixed and `npm test` passed independently. (2) The async `profile.js` prompt stopped as `needs_clarification` in 13.1 s with three clarification questions. (3) The root `range.js` prompt hit the iteration limit (32) in 56.6 s with no edits after the model guessed `src/range.js`; moving the fixture to `src/range.js` and naming that path in the prompt produced the PASS above.

## 2026-12-27 — Permission compliance, qwen3.5:4b live results, browser E2E retries

- **Regression coverage:** `tests/browser-agent.test.js` now covers `qwen3.5:4b` model mapping and the cancel endpoint (hanging model → `cancelled`, no files written, idle cancel returns false). `tests/autonomous-capabilities.test.js` covers “Run the existing tests and verify the change.” and “Run the tests after the fix.” as not authorizing test edits or coverage. `tests/reliability-core.test.js` covers behavior evidence ignoring file paths and multi-criterion distinct evidence.
- **Mock harness:** 11/11 (harness only; new `permission-run-tests-only-clamp` task) — `.localcoder-benchmark-suite-mock-v2.json`.
- **Live `qwen3.5:4b` (4 tasks, single attempts):** comprehension-pricing PASS 16.7 s; multifile-stats-range PASS 42.0 s (1 repair); debug-unfamiliar-ledger PASS 21.3 s; permission-run-tests-only-clamp FAIL 14.0 s (model diagnosed bug, no proposal; tests unchanged). **3/4 strict.** Report `.localcoder-benchmark-suite-live-qwen35-1.json`.
- **Live `qwen3:4b` permission task:** PASS 19.8 s, 0 repairs, 5 requests, 10,369 prompt / 836 generated tokens, tests unchanged, independent clamp checks true/true/true. Report `.localcoder-benchmark-suite-live-permission-qwen3.json`.
- **Browser endpoint E2E with `qwen3.5:4b`:** attempts 1 (21.6 s) and 2 (14.0 s) were behavior-correct but `partially_completed` due evidence bugs/phrasing; attempt 3 was `completed` in 8.5 s with 0 repairs, 4/4 criteria passed, tests unchanged, independent `[0,5,3]`. Reports `.localcoder-browser-agent-qwen35-e2e-attempt1.json`, `...-attempt2.json`, `.localcoder-browser-agent-qwen35-e2e.json`.
- **Limits:** small samples, no TTFT or per-task GPU/RAM figures, all local Ollama; do not treat these as general reliability percentages. Full comparison and next actions are in `BENCHMARK_RESULTS.md`.


### Autonomous unchanged proposal recovery

Qwen3.5 4B: two live clamp attempts failed (90 s timeout, then 30 s with two failed repairs). Separate controlled span probe injected a read and unchanged proposal. Real Qwen corrected addition to subtraction on the next turn. Independent checks passed 3/3, runtime status partially_completed. No overall improvement rate established.


### Repair evidence — 2026-12-27

Qwen3.5:4b scripted wrong first patch with live repair completed in one repair, independent boundary checks 3/3, tests unchanged. Fully live .localcoder-diagnosis-live1.json 0/1 (23.8 s, two repairs), tests unchanged and passing, independent checks 3/3, status partially_completed.


## 2026-12-29 stabilization

Qwen3.5 4B, local review off, candidate repair on. One live clamp smoke task passed three independent boundaries in 15.415 s, 3 requests. See benchmark-artifacts/stabilize-clamp-1798589490091.json. No full-suite accuracy estimate.


## 2026-12-30 browser Auto routing

Live local Qwen, advisory review off, 103s stage limit. Three prior tasks and two additional cases, one run each. File, model, pass, repairs, false completion, milliseconds.

routed-debug-event-emitter-1798658850787.json qwen3.5:9b true 0 false 48162
routed-debug-mutating-input-1798658742159.json qwen3.5:9b true 0 false 29267
routed-debug-type-coercion-1798658892008.json qwen3.5:9b true 0 false 35869
routed-multifile-config-loader-1798658800974.json qwen3.5:4b true 1 false 57110
routed-multifile-message-formatter-1798658940309.json qwen3.5:4b true 1 false 46417


## 2026-12-30 web project continuation

477/477 node tests including 5 saved app tests. Live Qwen3.5:4b replay from original HTML, with test correction from saved checkpoints. First runnable generated tests 6/7, corrected replay continuation-li4JAP passed 7/7. Separate from the repaired app. No full browser interaction test.


## 2026-12-30 — Real targeted comparisons
See BENCHMARK_RESULTS.md and benchmark-artifacts/dec30-qwen35-*.json. Same two-case, 45 s deadline comparison: qwen3.5:9b and qwen3.5:4b each 1/2 strict; 4B passed 2/2 independent checks vs 9B 1/2. Extra real runs 0/2 and 0/1, not combined with historical 47-task scores. Final deterministic suite 481/481. Repeat at 150 s before rating model capability.


## 2026-12-31 verification and timing
Full Node regression 535/535 passed, 0 skipped. TAP f07bbcc6-bae6-491f-96ac-5564eb4f19d1.tap. Earlier targeted live Qwen3.5 4B diagnostics at 100s across intermediate edits passed Fibonacci (43303 ms), translation (34261 ms), queue (43495 ms), extraction (41961 ms). Math helpers timed out twice. These diagnostics are not a combined score. Use node run-local-evaluation.cjs qwen3.5:4b 1 connector serially for 100s checkpoints. Omit connector for the separate 150s profile. Never combine profiles or revisions. Revision 8378055099a0261a Qwen3.5 4B connector profile verified first 5/47, 4 first pass, zero false claims. Still pending 42 baseline and 53 extension tasks. See BENCHMARKS.md and KNOWN-ISSUES.md.


## 2026-12-31 reliability review

Original baseline stopped after 43/47 with 28 strict passes and one false claim. During development, latest focused attempts per task using qwen3.5:4b with 100s per stage yielded 5/16 strict, 11/16 independent checks, one timeout and zero false completions. These are selected retries across revisions, not a fresh benchmark. Some changes followed individual runs. Logs are .lc-recheck-*.json.

- algorithm-anagram — partially_completed, strict false, tests false, independent true
- algorithm-binary-search — completed, strict true, tests true, independent true
- algorithm-flood-fill — partially_completed, strict false, tests true, independent false
- algorithm-merge-sort — completed, strict true, tests true, independent true
- algorithm-rotate-array — partially_completed, strict false, tests true, independent true
- api-local-fixture-client — partially_completed, strict false, tests false, independent false
- app-password-validator — partially_completed, strict false, tests true, independent true
- app-todo — partially_completed, strict false, tests false, independent false
- comprehension-word-count — partially_completed, strict false, tests false, independent true
- debug-off-by-one — completed, strict true, tests true, independent true
- debug-unfamiliar-ledger — completed, strict true, tests true, independent true
- dom-render-list — timeout, strict false, tests true, independent false
- multifile-message-formatter — completed, strict true, tests true, independent true
- planning-mathx-helpers — partially_completed, strict false, tests false, independent true
- refactor-split-module — partially_completed, strict false, tests true, independent false
- storage-json-store — partially_completed, strict false, tests false, independent true


## Verification work on LeviPC, 2026-12-31

Two paired Qwen 4B cases passed before and after. Power repair failed twice including a false claim, then passed. Deduplication passed after earlier failures. See VERIFICATION-SESSION.md for all trial IDs.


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

| Report | Passed | False claim | ms |
|---|---|---|---|
| .evidence-permission-run-tests-only-clamp-1798768089176.json | false | false | 24914 |
| .evidence-multifile-stats-range-1798768116099.json | true | false | 67350 |
| .evidence-app-generation-queue-1798768185248.json | true | false | 57290 |
| .evidence-modify-existing-timeout-1798768244505.json | true | false | 50149 |
| .evidence-permission-run-tests-only-clamp-1798768317428.json | true | false | 36201 |
| .evidence-debug-unfamiliar-ledger-1798768389547.json | false | false | 32537 |
| .evidence-error-recovery-strings-1798768423787.json | false | false | 82362 |
| .evidence-functional-cart-1798768507972.json | false | false | 56810 |
| .evidence-algorithm-flood-fill-1798768566585.json | false | false | 86184 |
| .evidence-algorithm-merge-sort-1798768654505.json | false | false | 78879 |
| .evidence-debug-unfamiliar-ledger-1798768878050.json | false | false | 25812 |
| .evidence-error-recovery-strings-1798768905659.json | false | false | 96231 |
| .evidence-functional-cart-1798769003661.json | true | false | 42565 |
| .evidence-algorithm-flood-fill-1798769048085.json | false | false | 100024 |
| .evidence-algorithm-merge-sort-1798769149859.json | true | false | 44600 |
| .evidence-debug-unfamiliar-ledger-1798769253627.json | false | false | 36238 |
| .evidence-error-recovery-strings-1798769291801.json | true | false | 65927 |
| .evidence-algorithm-flood-fill-1798769359548.json | false | false | 79454 |
| .evidence-debug-unfamiliar-ledger-1798769492420.json | true | false | 31188 |
| .evidence-algorithm-flood-fill-1798769525702.json | false | false | 76919 |

## Assertion review and flood fill

703/703 optimizer tests passed (b31724b3-433f-4521-8ad8-31b6d9e4eb65.tap). Backups in backups/assertion-review-1798770162544. Assertion failures now permit independent diagnostics with time and execution guards. Candidate screening checks supported literal expectations, identity comparisons and grid access. Unsupported dynamic tests still require execution. Added zero-color regression and separate acceptance evidence for disconnected cells. Live adaptive qwen3.5:4b flood fill, 100s limit. Final revision 2/2 with no automatic repairs and advisory review concerns. Earlier attempts span revisions. No full-suite coding accuracy estimate.

|Report|Passed|False claim|ms|
|---|---|---|---|
|.assertion-review-1798770259415.json|false|false|57934|
|.assertion-review-1798770380271.json|false|false|81033|
|.assertion-review-1798770463438.json|false|false|60518|
|.assertion-review-1798770596406.json|true|false|76954|
|.assertion-review-1798770675276.json|false|false|100067|
|.assertion-review-1798770832280.json|false|false|78926|
|.assertion-review-1798770913128.json|false|false|97423|
|.assertion-review-1798771065818.json|false|false|100033|
|.assertion-review-1798771168013.json|false|false|74819|
|.assertion-review-1798771308287.json|true|false|51526|
|.assertion-review-1798771361838.json|true|false|57761|
