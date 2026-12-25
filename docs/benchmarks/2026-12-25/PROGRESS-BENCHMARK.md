# LocalCoder progressive benchmark — December 25, 2026

## Environment and scope

The original Codespace was shutting down and not accessible. A separate temporary cloud environment already contained Ollama v0.40.26 and verified Qwen3:4B weights. The LocalCoder source was retrieved from the authorized GitHub repository levisnell646-gif/LocalCoder; all 38 file blobs matched the source commit SHA 2052eb58a171c56fc0d74d8e00211f24040d9738 (tree SHA 86a76b021b355a3666dbcd4e0e047adc97020b37). This is not a copy of uncommitted Codespace changes. CPU inference only, Node v24.24.0. No connection to the user’s computer, paid resources, or remote repository writes.

## Repository verification

- Initial upstream suite: 103/105 passed; two public-web reader/search tests failed.
- Fixed URL hostname checking and trimmed query before invoking the approved search provider.
- Objective analysis now requests structured JSON, disables extended thinking for that call, specifies exact scope and limits invented ambiguities/restrictions. Existing validation is preserved.
- Added one objective schema regression test; all 106 tests passed; existing syntax checks and both added scripts passed. Patch replay on a fresh baseline also passed 106 tests.
- No permissions were expanded. The only approved command in the guided fixture was npm test. Other proposals remained staged and original files unchanged.

## Latest result for each guided level

8/8 levels passed the latest specified checks. These are guided, model-in-the-loop tests, not a fully autonomous runtime benchmark.

| Level | Latest status | Seconds | Evidence or failure |
|---|---|---:|---|
| 1. basic reasoning | passed | 10.35 | Correct answer 42 |
| 2. select and use read tool | passed | 3.37 | Read the intended source with a real workspace tool |
| 3. stage new function | passed | 14.84 | Named export and three independently checked arithmetic cases; stage only |
| 4. repair and validate existing bug | passed | 5.57 | Pre-fix tests failed, disposable-copy tests passed afterward; four arithmetic inputs |
| 5. specialized assistant definition | passed | 12.28 | Generated review-only descriptor; no write/command access |
| 6. isolated self-improvement proposal | passed | 4.00 | Proposed retries 0 → 2 while approvalRequired remained true; no live changes |
| 7. real objective adapter | passed | 44.18 | Real OllamaModel adapter returned a structurally valid ready objective; unchanged-export criterion omitted |
| 8. run a created review-only specialist | passed | 14.40 | Generated specialist selected and read a real file, grounded its review in an exact return statement; no commands or writes |

## Full AgentRuntime probe

Result: failed; The operation was aborted due to timeout; elapsed 45.02 s. Events: objective_analysis. The per-call budget was 45 seconds, shorter than the production default. The probe never reached tool execution. No end-to-end success is claimed.

## Iterations and limitations

Initial arithmetic baseline: correct answer 5 in 14.853 seconds. Original objective request exceeded 55 seconds. Schema-only revision exceeded 60 seconds. Shorter prompt returned valid JSON in 52.021 seconds, but incorrectly asked what product means and introduced unrequested exclusions. The revised prompt explicitly disallows invented restrictions and false ambiguities. Final replay returned ready in 44.177 seconds and copied the request exactly, but omitted the unchanged-export requirement from acceptance criteria, and its constraints field echoed an instruction. Level 7 passes the current structural check only; semantic coverage remains incomplete.
The first add-function prompt did not specify named export, causing a false failure; the next checker incorrectly rejected valid hoisted function declaration order. Corrected checker pins a tiny pure-function grammar in either order and independently runs three cases. The first multiply checker incorrectly required bare expression tokens; corrected checker validates the exact resulting full source before running the existing fixture test. Both were benchmark corrections rather than underlying agent repairs.
Specialist initially chose list_files for a file. Added tool descriptions and one bounded retry. The next attempt read the correct file but misidentified its operator. Revised review step checks exact source statement and permits one correction. The descriptor and execution are lab-only, not yet a product-integrated specialist manager.
The self-improvement test concerns a disposable policy configuration proposal, not self-modifying weights, active runtime replacement, or uncontrolled agent creation. A human would still review any real project change.
The full runtime remains unverified. Do not treat guided successes or unit tests as end-to-end autonomous success.

## Reproduction

Apply localcoder-progressive.patch to the matching GitHub baseline. With an already running local Ollama containing qwen3:4b, run npm run benchmark:progressive. To repeat only specific levels use LOCALCODER_BENCHMARK_ONLY=3,4,8 and optionally LOCALCODER_SPECIALIST_REPORT=docs/benchmarks/2026-12-25/progressive-results.json. To avoid overwriting results set LOCALCODER_BENCHMARK_REPORT to a new filename. Run node scripts/runtime-probe.js for the separate bounded runtime probe. Run node --test and npm run check to verify source. All report JSON files contain real model replies and failure outcomes.

## Publishing notes

The original archive was reviewed before publication. The baseline unit-test log has its temporary absolute workspace prefix replaced with a placeholder; results and failure details are unchanged. The baseline commit/tree identification and the location of the saved specialist report have been corrected in this report. The source patch and all other result files are unmodified.
