# LocalCoder benchmark record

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
