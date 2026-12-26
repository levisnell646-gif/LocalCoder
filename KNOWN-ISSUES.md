# Known issues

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
