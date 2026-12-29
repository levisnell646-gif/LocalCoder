# LocalCoder roadmap

This roadmap tracks implementation status from repository evidence. A check mark means implemented in this branch; a local-runtime claim still requires the relevant Windows/Qwen test.

## Provider and inference foundation

- [x] Preserve the existing Ollama chat path and structured `format` requests.
- [x] Add one provider factory and explicit Ollama/LocalAI selection through `LOCALCODER_PROVIDER`.
- [x] Route model listing, chat, one-shot proposals and multi-step tasks through the selected loopback runtime.
- [x] Bound both streamed NDJSON and buffered JSON chat responses on the shared Ollama-compatible transport, with strict UTF-8/JSON decoding, a 2 MiB response-byte cap, cancellation, and explicit final completion validation.
- [ ] Add a provider capability contract for structured outputs and native function-tool round trips; test each capability against actual installed models. The current multi-step agent still uses its validated JSON tool-decision envelope rather than native `message.tool_calls`.
- [ ] Add optional LocalAI authentication for a loopback server when authentication is explicitly enabled, without storing secrets in project files.

## Application execution and sandboxing

- [ ] Define a runner interface with explicit lifecycle, stdin, stdout, stderr, exit code, timeout, cancellation and cleanup.
- [ ] Implement a real OS/container isolation backend with network disabled, bounded CPU/memory/processes, read-only base files and an isolated writable output area.
- [ ] Detect supported isolation backends at startup. Fail closed when unavailable; never describe a temporary directory or disposable copy as a security sandbox.
- [ ] Exercise multiple input sequences and verify application behavior against acceptance criteria.

## Autonomous repair

- [ ] Close the loop from generated files to syntax checks, isolated execution, interaction, diagnosis, targeted patch, retest and final independent acceptance.
- [ ] Add bounded retry classification, no-progress detection, project-context compaction, recovery checkpoints and rollback tests.
- [ ] Preserve the original request and constraints throughout repairs; never let model assertions substitute for captured execution evidence.

## Coding quality and self-improvement

- [ ] Benchmark Qwen3:4B on the target machine with frozen, held-out multi-file, interactive, regression and complex-constraint tasks.
- [ ] Report semantic coverage, functional behavior, repair success, time, token use, memory and failures separately.
- [ ] Treat 95% as an unachieved target until a sufficiently large final-version held-out suite supports it.
- [ ] Permit self-modification only as a reviewed proposal with verified backup, regression suite, approval, rollback and independent post-change checks.

## Release gates

- Existing unit tests and syntax checks pass on Windows, Linux and macOS CI.
- No workspace, approval, command, network or recovery safeguard is weakened.
- Live Qwen benchmarks use the actual local model and retain all failed/time-out cases.
- OS-level sandbox execution is independently verified on every supported platform before generated applications are run automatically.
