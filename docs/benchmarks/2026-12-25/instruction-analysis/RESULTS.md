# Complex instruction analysis: bounded experiment

Date: 2026-12-25. Existing independent cloud execution workspace; no LeviPC access, new cloud machine, paid model/API or download. Runtime: Ollama 0.40.26, Qwen3:4B local model, CPU only, 4,096-token context; manifest SHA-256 `359d7dd4bcdab3d86b87d73ac27966f4dbb9f5efdfcc75d34a8764a09474fae7`.

## Method

- Reconstructed the exact PR #3 tree (`ed8eb498e76076a1c20987fec66580778384d985`) and confirmed 116/116 tests.
- Baseline PR code completed its first existing live case in 35.223 s. Earlier timeout in a different cloud machine was not reproduced on this request. It is not a controlled speed comparison.
- Initial compact/batched implementation: 20 new two-clause requests frozen before the live run; scored the model-generated interpretation only, excluding verbatim clause copies. No fixtures fed back into the model. Each case also records interpretation, suggested verification, constraints, elapsed time, and any lexical misses.
- The lexical rubric is deliberately strict and can produce both false negatives and false positives. Manual comparison of the recorded text against the requested meaning is independent of Qwen, but not an external blinded evaluation. Suggested verification and constraint retention were reviewed separately.
- Regression retests probe observed defects after additional prompt and constraint-retention changes. They are not new held-out observations, except the explicitly labeled six-clause stress request. Do not pool their scores with the initial benchmark.

## Initial live result

- Structural coverage: 20/20 (100%).
- Frozen lexical interpretation rubric: 17/20 (85%); misses were cases 13, 19 and 20.
- Inference errors/timeouts: 0/20. Mean elapsed time 18.241 s, range 14.442–26.764 s, total 364.829 s.
- Manual conservative interpretation-only review: 18/20 (90%). Case 13 is a reasonable equivalent paraphrase (“output disabled if dry-run flag active”); case 19's interpretation omits the explicit instruction against claiming success (although its verification includes it), and case 20's “continue to work” is weaker than identical behavior (its verification preserves unchanged behavior). These are not proven semantic failures of the entire analysis, because the original clauses are retained, but they do not receive full interpretation credit.
- Verification gaps include cases 2 (explanation not verified), 6 (ordering not verified), 8 (does not show an empty-array test was newly added), 17 (documentation scope and isolation not verified), 18 (proposal itself not verified), 19 (test execution incorrectly checked for no errors rather than execution after approval), and 20 (first check omits optional color argument). Constraint arrays omitted explicit ordering/approval conditions in cases 4, 6, 14 and 19. These issues are not hidden by structural success.

The target of at least 95% semantic comprehension is **not established**. The sample is small, synthetic, and largely two-clause instructions; passing it would not prove arbitrary complex instruction comprehension or task execution reliability.

## Changes and safety

- Process at most four clauses per call, retaining the full original request and globally unique instruction IDs. Validate each batch and the complete result, with no partial objective returned.
- Disable thinking for this structured analysis, request concise interpretations/checks, cap per-call generation, bound each call at 60 seconds and total analysis at 180 seconds, retry malformed output once, split a timed-out batch into two smaller groups once, and propagate caller cancellation and transport failures.
- Preserve explicit ordering, approval, conditional and scope cues in the constraints array even when model classification is wrong.
- Existing single-clause analysis path is unchanged; compound single-sentence instructions are not covered by this benchmark.
- Existing permission, workspace, approval, and command-execution modules are unchanged. No coding tasks or commands requested by the synthetic prompts were executed.
- 125/125 unit tests passed, including nine new regression tests; syntax checks and git diff whitespace checks passed. Unit tests simulate timeout and cancellation; no natural live timeout occurred in the 20-case run.

## Intermediate retest

After adding deterministic approval/ordering retention and changing the prompt, all 5 repeat requests passed the lexical interpretation screen, and the three tested previously missing ordering/approval constraints were retained. However, 4 of the 5 had at least one circular instruction-text check. The six-clause stress request completed in 86.399 s with all six original clauses, but failed the rubric because “regression test” was generalized to “test.” The final implementation changed the check prompt again and rejects known circular text-matching checks. The intermediate JSONL is preserved because these are not final-code results.

## Final code live retest

- Explanation regression: passed lexical rubric in 30.770 s, now asks for evidence that the cache explanation was provided, rather than matching instruction text.
- Ordering regression: passed lexical rubric in 19.701 s, retained both source constraints, but the model said “before editing” rather than “before proposing edits,” and its check did not prove the required timing.
- Six-clause stress: completed in 81.780 s, all six clauses retained, no timeout. Failed the frozen lexical rubric (same/unchanged synonym and loss of “regression” test specificity). It also suggested “Edits staged in Git,” which is not the same as staging a LocalCoder proposal. Native approval and execution restrictions were not changed.
- Final targeted result: 2/3 lexical passes, 3/3 structural passes. These cases were not held out; the 20-case suite was not rerun in full after the two targeted prompt/validation revisions. No 95% claim.

Reproduce with existing Ollama and Qwen3:4B: `node scripts/instruction-heldout.js` and `node scripts/instruction-retest.js`. Optional retest arguments select named cases. No synthetic prompt is executed as a coding task; these scripts only call objective analysis.

The draft should remain unmerged until a larger final-version held-out benchmark, a real task-execution benchmark, and the remaining ordering/specificity/verification defects are addressed.
