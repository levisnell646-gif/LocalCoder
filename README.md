# LocalCoder

A local-first desktop coding agent built around locally hosted language models.

## Current foundation

- Windows-friendly Electron desktop shell, workspace picker, project browser and local Ollama chat.
- Bounded workspace context collection with task-relevance ranking.
- Objective engine that preserves the exact original request and establishes requirements, constraints, exclusions, ambiguities and verifiable acceptance criteria.
- Project tools for listing, searching and reading files, finding declared symbols and textual references, inspecting imports/tests and common project manifests, mapping resolvable local dependency edges, recommending related tests with an explicit heuristic/fallback label, inspecting Git status/diff statistics, running explicitly approved test commands, and staging changes for review. Multi-step proposals automatically include bounded, workspace-only heuristic test recommendations in the review panel; they never execute automatically.
- Exact-match targeted edit proposals for existing files, with ambiguity checks and preservation of earlier staged changes.
- Proposal validation by copying the workspace, applying staged changes to that copy, and running explicitly approved tests/checks before human approval. This is a disposable working copy, not an operating-system security sandbox; commands still run with the current user's permissions.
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
- Ollama or LocalAI installed locally (Ollama is the default)
- A coding model downloaded/configured in the selected local runtime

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

## Optional LocalAI runtime

LocalCoder defaults to Ollama at `http://127.0.0.1:11434`. LocalAI can be selected without replacing the Ollama client because LocalAI provides compatible `/api/chat` and `/api/tags` endpoints. LocalCoder uses this compatibility API for chat and structured JSON output.

With LocalAI already installed and running on the same computer (default port 8080), start LocalCoder from PowerShell with:

\`\`\`powershell
$env:LOCALCODER_PROVIDER = "localai"
$env:LOCALCODER_BASE_URL = "http://127.0.0.1:8080"
npm.cmd start
\`\`\`

Use the model identifier reported by LocalAI in LocalCoder's model selector. In PowerShell, return to Ollama and remove any LocalAI endpoint override with:
```powershell
$env:LOCALCODER_PROVIDER = "ollama"
Remove-Item Env:LOCALCODER_BASE_URL -ErrorAction SilentlyContinue
npm.cmd start
```
When launching LocalCoder from PowerShell, use `npm.cmd start`. The provider and endpoint override must both be cleared/reset; changing the provider alone does not discard a previously set base URL.

Both providers are restricted to loopback HTTP(S) URLs. `LOCALCODER_BASE_URL` may override the provider's default port, but cannot point to another computer, a public host, or a URL containing credentials, a path, query or fragment. LocalCoder does not automatically switch providers when the configured runtime is unavailable.

This first integration deliberately uses LocalAI's Ollama-compatible API. Native OpenAI function-tool round trips and visible streamed token events are separate follow-up work; they are not claimed by this compatibility adapter. LocalCoder's current agent protocol continues to validate its own structured tool-decision envelope. LocalAI authentication is not yet supported by this adapter.

## Multi-step model streaming

The multi-step agent streams responses through the shared Ollama-compatible `/api/chat` client (Ollama remains the default; LocalAI can be selected explicitly). Incremental output is forwarded to the desktop as a bounded partial preview. It is observational only: the agent does not execute a tool or accept a final answer from partial text.

The client decodes NDJSON incrementally with strict UTF-8 handling, a 2 MiB response-byte ceiling, cancellation propagation and an explicit `done: true` completion marker. A `done_reason: "length"`, malformed/truncated stream, invalid UTF-8, oversized response or cancellation is rejected. Only the exact accumulated body from a completed stream reaches the existing structured decision validator.

This does not yet implement native provider function-tool round trips. The multi-step agent continues to use LocalCoder's own validated JSON `tool_call` decision envelope. Streaming and structured JSON request behavior have deterministic tests, but live compatibility with an installed LocalAI server and the target Qwen model remains unverified.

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

The multi-step agent reports live progress, supports cancellation of an in-flight Ollama request or approved test process, and saves task checkpoints. After reopening a workspace, LocalCoder can offer the most recent resumable task belonging to that exact workspace. A task awaiting file approval is intentionally not resumed after an app restart because its temporary approval token is not persisted; regenerate or review a fresh proposal instead. Resumable task checkpoints are also pinned to their original local provider endpoint and model; LocalCoder refuses to resume a checkpoint when that identity is missing or has changed.

## Important limitations

This is a substantial working foundation, not production-grade autonomous coding. Full parser-based symbol resolution and dependency graphs remain incomplete. Targeted edits are exact-match text transformations rather than syntax-aware patches. Proposal validation runs checks against a disposable workspace copy, but this is not an OS-level sandbox: project scripts still run with the current user's permissions and may access external files or networks. The normal approved test tool runs checks in the selected workspace. Multi-file application now attempts reverse-order rollback if a later file write fails, and a regression test covers a simulated mid-apply failure. This is best-effort recovery rather than a filesystem-wide atomic transaction: rollback itself can fail because of permissions, disk errors, or external interference, and such failures are reported. Heuristic test recommendations are available but do not reliably replace human review or a full applicable test run. Stronger operating-system process isolation and broad multi-project benchmarks remain incomplete; the included live Ollama benchmark covers one controlled coding task. Recovery snapshots are local, unencrypted copies; LocalCoder exposes no tool for deleting them, but they are not immutable against the computer owner or other software running under the same OS account. The recovery browser and restore workflow are implemented, but snapshots remain local, unencrypted files and are not protected against deletion by the computer owner or other software running under the same OS account. Restore is guarded by content hashes and workspace/folder authorization checks; it is not a substitute for a separate backup. Proposal validation in a disposable workspace copy currently does not include changes targeting separately authorized folders; those changes must be reviewed and validated with appropriate project checks before approval. The model's acceptance claims are not trusted by themselves; evidence is recorded and missing evidence remains unverified. Local model quality and behavior must be tested on the actual computer and selected Ollama model.

## Privacy and safety

Inference is sent to the configured local Ollama-compatible loopback endpoint (Ollama by default, or LocalAI when explicitly selected). No paid model API is required. The agent's filesystem tools are restricted to the selected workspace and any additional folders explicitly authorized in Folder Access. Supported files in an authorized folder may be read and indexed by the local Ollama model. Changes to those folders are staged as proposals and still require your approval. Revoking a grant blocks subsequent tool access and prevents pending proposals for that folder from being applied. The agent does not receive an interactive shell or accept arbitrary command strings. It can run fixed allowlisted test/diagnostic commands or a named npm script already declared in the selected project's `package.json`, only when command execution is enabled. Each execution requires a separate native confirmation. Npm scripts, their lifecycle hooks, tests and builds may execute arbitrary project code with the current user's permissions and may access files or networks. Dependency installation is a separate, fixed \`npm install\` operation that requires an explicit native confirmation; npm packages may run lifecycle scripts with the current user's permissions. LocalCoder does not request administrator access. Review a project's package metadata and scripts before approving installation or test execution. Proposed file changes require human approval. Proposal validation excludes common secret files and symlinks from its disposable copy, but the process is not OS-sandboxed and retains the current user's permissions.