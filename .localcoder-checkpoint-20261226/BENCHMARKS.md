# LocalCoder benchmark record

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
