# LocalCoder roadmap

Status is based on checked-in implementation; a code path is not marked production-verified until live execution evidence exists.

## Local model providers

- [ ] Complete CI and real Ollama control tests for PR #4.
- [ ] Exercise LocalAI `/api/tags`, plain chat, JSON-schema output, timeouts and cancellation on a local installation.
- [ ] Implement bounded NDJSON streaming with exact accumulated-response validation and cancellation.
- [ ] Add a provider capability contract for structured output and native function-tool calls; probe capabilities against the actual selected model.

## Application execution

- [x] Add an opt-in per-scenario Linux Docker runner using a pre-pulled digest-pinned image.
- [x] Require a local Docker endpoint and Linux container engine; never pull images or fall back to host execution.
- [x] Build a bounded sanitized workspace snapshot; exclude hidden configuration, credentials, key files and symlinks.
- [x] Bind one-run native approval to a frozen workspace-plus-proposal SHA-256 manifest and exact execution scenario.
- [x] Disable container network; make root filesystem and workspace read-only; run non-root with capabilities dropped, no-new-privileges, PID/memory/CPU/tmpfs/FD/time/stdin/output limits.
- [x] Capture stdout, stderr, exit status, timeout/cancellation and support scripted stdin interaction.
- [x] Require bounded native-approved expected-behavior assertions; process exit code zero alone never constitutes an application pass.
- [ ] Build and validate independent scenario oracles grounded in the original user requirements; do not rely on model-invented expectations alone.
- [ ] Verify the runner on LeviPC with Docker Desktop and a deliberately pinned image; run calculator, stdin terminal app, runtime-crash and timeout fixtures.
- [ ] Consider stronger VM-backed isolation for adversarial/untrusted code. Docker shares the host kernel and is not a VM.

## Autonomous debugging and repair

- [ ] Add an execution-feedback plan: generate, syntax-check, run isolated scenarios, compare outputs with criteria, classify failures, patch targeted files, and retest.
- [ ] Add bounded repair count, no-progress detection, task-context compaction, rollback after failed candidate runs, and final abort/deadline checks.
- [ ] Retain complete process evidence in task state; model assertions must never substitute for captured exit code/stdout/stderr.
- [ ] Add independently verified multi-scenario acceptance tests, including interactive and multi-file programs.

## Qwen3:4B reliability

- [ ] Measure on the target RTX 5060 Ti machine with actual local inference; separate semantic clause coverage from functional behavior.
- [ ] Use compact structured tool decisions, retrieval and deterministic validation to compensate for small-model limits.
- [ ] Build a preregistered held-out task suite covering calculator, terminal interaction, multi-file apps, deliberate repairs, runtime failures, local inference clients, and complex constraints.
- [ ] Report reliability, repair success, time, token usage, memory and all failed/time-out cases. The 95% goal remains unachieved until the held-out evidence supports it.

## Controlled self-improvement

- [ ] Keep self-edits proposal-only until separate approval; require pre-change backup, regression tests, rollback and independent verification.
- [ ] Ensure self-modification cannot edit provider/approval/sandbox policy to bypass constraints.

## Release gates

- Full test and syntax CI on Windows, Ubuntu and macOS / Node 20 and 22.
- Local runtime smoke tests for Ollama and LocalAI.
- Real Docker isolation tests on Windows Docker Desktop; verify no network, host writes, credential visibility or orphaned processes.
- No paid APIs, automatic image pulls, public tunnels, or weakened approvals.


## Pre-implementation application acceptance oracle

- [x] Remove model-authored expected stdout/stderr values and exit codes from the objective-analysis schema.
- [x] Deterministically extract only explicitly typed literal expectations from the original request (stdout/stderr contains/equal, explicit numeric exit code/status), with exact source offsets and negative-phrase rejection.
- [x] Freeze the oracle into TaskState before planning/code execution and persist it across task snapshots/resume using a SHA-256 digest.
- [x] Restrict `run_application` to selecting assertion IDs from that frozen oracle; reject arbitrary post-hoc assertion values.
- [x] Verify the selected values and source spans against the original request and bind the objective digest plus selected-ID digest into native approval.
- [x] Require complete selection of every explicit user oracle before `acceptanceVerified` can become true; partial runs are diagnostic only.
- [ ] Verify the complete change on the six-platform CI matrix for the exact PR head.
- [ ] Validate the parser against additional natural-language phrasings and false-positive/negation cases with the local model disconnected.
- [ ] Live Docker Desktop run after the Windows companion reconnects; verify the actual app behavior against the frozen oracle.
