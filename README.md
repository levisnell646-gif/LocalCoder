# LocalCoder

A local-first desktop coding agent built around locally hosted language models.

## Current foundation

- Windows-friendly Electron desktop shell, workspace picker, project browser and local Ollama chat.
- Bounded workspace context collection with task-relevance ranking.
- Objective engine that preserves the exact original request and establishes requirements, constraints, exclusions, ambiguities and verifiable acceptance criteria.
- Project tools for listing, searching and reading files, finding declared symbols and textual references, inspecting imports/tests and common project manifests, mapping resolvable local dependency edges, recommending related tests with an explicit heuristic/fallback label, inspecting Git status/diff statistics, running explicitly approved test commands, and staging changes for review. Multi-step proposals automatically include bounded, workspace-only heuristic test recommendations in the review panel; they never execute automatically.
- Exact-match targeted edit proposals for existing files, with ambiguity checks and preservation of earlier staged changes.
- Proposal validation by copying the workspace, applying staged changes to that copy, and running explicitly approved tests/checks before human approval. This remains a disposable working copy, not an operating-system security sandbox.
- An opt-in `run_application` tool that executes one stdin/stdout/stderr scenario in a per-run Linux Docker container using a pre-pulled digest-pinned image. It uses no network, a non-root UID, a read-only sanitized workspace snapshot, dropped capabilities, no-new-privileges, CPU/memory/process limits, bounded stdin/output/time, and native per-scenario approval. It fails closed when Docker/Linux containers or the exact cached image are unavailable; it never falls back to host execution.
- Multi-step model/tool orchestration exposed through the desktop UI, with structured protocol validation, iteration limits, repeated-call blocking, cancellation state, action history and explicit task states.
- Lightweight language-aware symbol, import and test-file indexing for JavaScript, Python, Rust, Go, Java and C#.
- Approval-gated file proposals; the tool framework never writes proposed files directly.
- Acceptance-evidence verification that treats missing evidence as unverified.
- Local task snapshot persistence under the Electron user-data directory, checkpointed throughout agent activity.
- Workspace boundary checks, symlink restrictions, bounded file/search sizes and command allowlists.
- Permission Center for explicitly authorizing up to 20 additional folders through a native folder picker, listing/revoking grants, and enforcing access through stable `@external/<folder-id>/<relative-path>` aliases. Revocation is rechecked during running tasks and before applying staged changes.
- Pre-apply recovery snapshots of original file bytes plus hashes of the approved post-change contents, stored separately under LocalCoder's app-data directory. The Recovery Snapshots panel lists snapshots for the selected workspace and offers a confirmation-gated restore that verifies file hashes, refuses conflicts, and removes files that were newly created by the proposal. The app-data directory is blocked as a workspace and from additional-folder authorization; persisted legacy grants that overlap it are ignored.
- A separate dependency-install button that runs only the fixed \`npm install\` command after a native confirmation dialog.

## Requirements

- Node.js 20 or newer
- npm
- Ollama installed locally
- A coding model downloaded in Ollama
- Docker Desktop or Docker Engine configured for Linux containers, plus an already-pulled image pinned by digest (only needed for application execution)

## Run

\`\`\`powershell
npm install
ollama pull qwen2.5-coder:7b
npm start
\`\`\`

Model size is only an example. Choose a model and quantization that fit the computer's RAM and GPU memory.

## Test

\`\`\`powershell
npm test
npm run check
\`\`\`

## Isolated application execution

`run_application` is an optional tool for one bounded execution scenario. It requires the `Allow test execution` agent control and a separate native approval for each scenario. Configure `LOCALCODER_SANDBOX_IMAGE` to an image that is already present locally and pinned by its complete repository digest, for example `node:22-bookworm-slim@sha256:<64-hex-digest>` after independently obtaining and pulling the exact image. LocalCoder never pulls or updates the image.

The runner first resolves and verifies a local Docker endpoint and Linux container engine, then verifies the exact cached image digest in `RepoDigests`. Every subsequent Docker CLI call is pinned to the verified endpoint rather than re-reading mutable context/host overrides. It creates a sanitized copy of the selected workspace; all dotenv files (including `.env.example`), hidden configuration, secret-named files/directories, hardlinks and symlinks are omitted. File reads and the final manifest are bounded, paths that collide on case-insensitive filesystems are rejected, and file hashes plus sizes are combined into a snapshot SHA-256. Any staged proposal is applied only inside this disposable snapshot, and the digest covers the staged content; the real workspace remains unchanged. The snapshot is frozen before native consent, which displays the image digest, snapshot digest, executable, exact arguments, timeout and a bounded stdin summary before one-run approval. The exact local image is also rejected if its metadata declares Docker volumes, avoiding implicit writable volume mounts outside the bounded workspace and temporary paths. The container has no network, runs as UID 65532, drops capabilities, disables privilege escalation, has a read-only root filesystem, bounded tmpfs, PID, memory, CPU, file-descriptor, timeout, stdin and output limits, and is removed after the scenario. `inputSequence` can provide delayed stdin steps for scripted terminal interactions; repeated calls can test different scenarios. A zero exit code alone is not application acceptance: each scenario must include one or more bounded expected-behavior assertions (`exit_code`, exact stdout/stderr, or stdout/stderr substring checks). LocalCoder reports `processSucceeded`, `acceptanceVerified`, each assertion result, and a separate overall `passed` value; missing assertions, mismatches, or truncated output cannot pass. The exact assertions and their SHA-256 digest are shown in the native approval dialog before the run. Assertions should be derived from the original user requirements and reviewed in that dialog; model-proposed assertions are deterministic oracles, but are not independently authoritative just because they passed.

Example PowerShell setup after Docker is already installed and the exact image digest has been deliberately pulled:

```powershell
$env:LOCALCODER_SANDBOX_IMAGE = "node:22-bookworm-slim@sha256:<64-hex-digest>"
npm start
```

This is Linux-container isolation, not a virtual machine or protection against Docker daemon/kernel vulnerabilities. It does not expose the Docker socket, host filesystem, external-folder grants or network to the container. A missing Docker engine/image is a hard error; LocalCoder does not execute the application on the host instead. The runner has mocked regression tests, but must still be exercised on the target Windows/Docker Desktop installation before it is considered production-verified.

## Live Ollama agent benchmark

Run a controlled end-to-end coding task against the model installed in your local Ollama instance:

\`\`\`powershell
npm run benchmark:agent -- qwen3:4b
\`\`\`

The benchmark creates a temporary project with an intentionally failing multiplication function and two tests. LocalCoder must inspect it, stage a code proposal, validate that proposal in a disposable copy after a separate test-command approval, and apply it only to the temporary fixture. It then runs the fixture tests again and prints a JSON report with elapsed time, tool calls, validation and test results. The temporary files are removed automatically; pass `--keep` after the model name to retain them for inspection. The default model is `qwen3:4b`, overridable with `LOCALCODER_MODEL` or a model argument. This benchmark checks one controlled task, not general coding ability or production reliability.

## Optional public internet research

The multi-step agent has an opt-in **Allow public web research** control. When enabled, Qwen can use `search_public_web` to search the public web through DuckDuckGo HTML (up to eight results), then use `read_public_webpage` to read selected results. The search provider request and every redirect require individual native confirmation; every result destination must also be approved separately before it is read. Search results and page contents are untrusted data, never instructions.

Page requests are read-only HTTPS GETs pinned to a vetted public IPv4 address, limited to standard port 443, 512 KB of uncompressed text, and three redirects. Local/private/reserved addresses, embedded credentials, unsupported content types, compressed responses, binary downloads and execution are blocked. This provides opt-in web search and webpage reading, not unrestricted internet access, arbitrary downloads, or permission to execute remote code.

## Agent core

The main-process API exposes \`localcoder.runAgent({ model, request, allowTests })\` through the preload bridge. The agent first analyzes the request, then investigates the selected workspace through tools, iterates with Ollama, and can stage proposed file contents for human review. Test execution is disabled unless the caller explicitly sets \`allowTests: true\`; only fixed commands for npm, Python pytest, Cargo, Go, Maven, and dotnet are permitted by the executor. Proposed changes are not written by the tool loop.

The earlier one-shot proposal workflow remains available. The multi-step runtime is available through the Run multi-step agent button. Runtime-generated proposals enter the same before/after review panel and approval-gated write path.

## Task continuity and controls

The multi-step agent reports live progress, supports cancellation of an in-flight Ollama request or approved test process, and saves task checkpoints. After reopening a workspace, LocalCoder can offer the most recent resumable task belonging to that exact workspace. A task awaiting file approval is intentionally not resumed after an app restart because its temporary approval token is not persisted; regenerate or review a fresh proposal instead.

## Important limitations

This is a substantial working foundation, not production-grade autonomous coding. Full parser-based symbol resolution and dependency graphs remain incomplete. Targeted edits are exact-match text transformations rather than syntax-aware patches. Proposal validation runs checks against a disposable workspace copy, but this is not an OS-level sandbox: project scripts still run with the current user's permissions and may access external files or networks. The normal approved test tool runs checks in the selected workspace. Multi-file application now attempts reverse-order rollback if a later file write fails, and a regression test covers a simulated mid-apply failure. This is best-effort recovery rather than a filesystem-wide atomic transaction: rollback itself can fail because of permissions, disk errors, or external interference, and such failures are reported. Heuristic test recommendations are available but do not reliably replace human review or a full applicable test run. Stronger operating-system process isolation and broad multi-project benchmarks remain incomplete; the included live Ollama benchmark covers one controlled coding task. Recovery snapshots are local, unencrypted copies; LocalCoder exposes no tool for deleting them, but they are not immutable against the computer owner or other software running under the same OS account. The recovery browser and restore workflow are implemented, but snapshots remain local, unencrypted files and are not protected against deletion by the computer owner or other software running under the same OS account. Restore is guarded by content hashes and workspace/folder authorization checks; it is not a substitute for a separate backup. Proposal validation in a disposable workspace copy currently does not include changes targeting separately authorized folders; those changes must be reviewed and validated with appropriate project checks before approval. The model's acceptance claims are not trusted by themselves; evidence is recorded and missing evidence remains unverified. Local model quality and behavior must be tested on the actual computer and selected Ollama model.

## Privacy and safety

Inference is sent to the local Ollama loopback endpoint. No paid model API is required. The agent's filesystem tools are restricted to the selected workspace and any additional folders explicitly authorized in Folder Access. Supported files in an authorized folder may be read and indexed by the local Ollama model. Changes to those folders are staged as proposals and still require your approval. Revoking a grant blocks subsequent tool access and prevents pending proposals for that folder from being applied. The agent does not receive an interactive shell or accept arbitrary command strings. It can run fixed allowlisted test/diagnostic commands or a named npm script already declared in the selected project's `package.json`, only when command execution is enabled. Each execution requires a separate native confirmation. Npm scripts, their lifecycle hooks, tests and builds may execute arbitrary project code with the current user's permissions and may access files or networks. Dependency installation is a separate, fixed \`npm install\` operation that requires an explicit native confirmation; npm packages may run lifecycle scripts with the current user's permissions. LocalCoder does not request administrator access. Review a project's package metadata and scripts before approving installation or test execution. Proposed file changes require human approval. Proposal validation excludes common secret files and symlinks from its disposable copy, but the process is not OS-sandboxed and retains the current user's permissions.