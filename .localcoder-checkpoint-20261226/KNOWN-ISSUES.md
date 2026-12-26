# Known issues

## Electron native folder picker / historical renderer crash

- **State:** Open; original crash is not proven fixed.
- **Evidence:** The launched Electron integration harness kept a renderer alive and responsive at 1, 5, 15, 30, and 60 seconds and passed cancellation, empty-folder, and distinct-root scenarios. Workspace selection in that harness uses the explicit test-only IPC hook.
- **Limit:** The native Windows picker path was not automated in this run. The previous `0xC0000005` report has not been reproduced with a captured native-picker trace or attributed to a root cause.
- **Next verification:** Exercise the actual native picker repeatedly in an interactive Windows session while retaining main/renderer crash logs and checking renderer health afterward.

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
