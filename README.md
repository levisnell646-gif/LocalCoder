# LocalCoder

A local-first desktop coding agent built around locally hosted language models.

## Current foundation

- Windows-friendly Electron desktop shell, workspace picker, project browser and local Ollama chat.
- Bounded workspace context collection with task-relevance ranking.
- Long-task context manager that compacts older tool conversations into a durable continuity note while preserving the exact original request, constraints, plan state, recent tests and bounded source evidence.
- Large-file line-range reader for source files up to 2 MB, with bounded 1-based reads so the agent can inspect large modules without loading them all into one model prompt.
- Long-running orchestration budget of 96 model/tool turns by default, configurable up to 160 turns, with task checkpoints and resume support.
- Objective engine that preserves the exact original request and establishes requirements, constraints, exclusions, ambiguities and verifiable acceptance criteria.
- Project tools for listing, searching and reading files, finding declared symbols and textual references, inspecting imports/tests and common project manifests, mapping resolvable local dependency edges, recommending related tests with an explicit heuristic/fallback label, inspecting Git status/diff statistics, running explicitly approved test commands, and staging changes for review.
- Exact-match targeted edit proposals for existing files, with ambiguity checks and preservation of earlier staged changes.
- Proposal validation by copying the workspace, applying staged changes to that copy, and running explicitly approved tests/checks before human approval. This is a disposable working copy, not an operating-system security sandbox; commands still run with the current user's permissions.
- Multi-step model/tool orchestration exposed through the desktop UI, with structured protocol validation, iteration limits, repeated-call blocking, cancellation state, action history and explicit task states.
- Lightweight language-aware symbol, import and test-file indexing for JavaScript, Python, Rust, Go, Java and C#.
- Review mode keeps file proposals approval-gated. The default autonomous mode applies changes only inside the selected workspace, verifies changed files by reading them back, runs recognized tests/checks, and may attempt up to two repairs.
- Workspace-specific persistent project memory with bounded storage and basic credential-like text screening.
- Read-only web search for research; search results are treated as untrusted input.
- Guarded recovery browser: restores are refused when a file no longer matches the agent's recorded post-change hash, and each restore creates an inverse snapshot.
- Acceptance-evidence verification that treats missing evidence as unverified.
- Local task snapshot persistence under the Electron user-data directory, checkpointed throughout agent activity.
- Workspace boundary checks, symlink restrictions, bounded file/search sizes and command allowlists.
- Permission Center for explicitly authorizing up to 20 additional folders through a native folder picker, listing/revoking grants, and enforcing access through stable `@external/<folder-id>/<relative-path>` aliases. Revocation is rechecked during running tasks and before applying staged changes.
- Pre-apply recovery snapshots of the original bytes for each approved file change, stored separately under LocalCoder's app-data directory. The app-data directory is blocked as a workspace and from additional-folder authorization; persisted legacy grants that overlap it are ignored.
- A separate dependency-install button that runs only the fixed \`npm install\` command after a native confirmation dialog.

## Requirements

- Node.js 20 or newer
- npm
- Ollama installed locally
- A coding model downloaded in Ollama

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

## Agent core

The multi-step agent analyzes the task, investigates the selected workspace, stages changes, and then follows the chosen mode. In review mode, proposed changes wait for human approval. In default autonomous mode, changes are applied only inside the selected workspace, read back for verification, and checked using recognized test/check commands. The model may attempt up to two repairs after a failed check. Autonomous mode does not grant an unrestricted shell.

The earlier one-shot proposal workflow remains available. Turn off Autonomous mode to use the multi-step agent's before/after review panel and approval-gated write path.

## Context and long-running task configuration

The agent compacts older conversation turns when prompt history grows beyond its context budget. The original request and constraints remain pinned, while earlier tool evidence is summarized and recent turns are retained. Before editing, the agent is instructed to re-read current source ranges rather than treating compacted excerpts as authoritative.

- `LOCALCODER_MAX_ITERATIONS`: agent turn budget; default `96`, allowed range `8`–`160`.
- `LOCALCODER_CONTEXT_BUDGET_CHARS`: prompt-history compaction threshold; default `30000` characters (the runtime enforces a minimum of `8000`).
- `LOCALCODER_NUM_CTX`: Ollama context window; default `16384`, bounded to `4096`–`32768` and rounded to 1024-token steps. Larger windows use more system RAM/VRAM and may reduce performance or exceed available memory, so increase gradually.

The default context window is deliberately unchanged for modest hardware. Longer tasks are supported through compacted history and checkpoints rather than attempting to keep every raw tool result in the model prompt.

## Task continuity and controls

The multi-step agent reports live progress, supports cancellation of an in-flight Ollama request or approved test process, and saves task checkpoints. After reopening a workspace, LocalCoder can offer the most recent resumable task belonging to that exact workspace. A task awaiting file approval is intentionally not resumed after an app restart because its temporary approval token is not persisted; regenerate or review a fresh proposal instead.

## Important limitations

This is a substantial working foundation, not production-grade autonomous coding. Full parser-based symbol resolution and dependency graphs remain incomplete. Targeted edits are exact-match text transformations rather than syntax-aware patches. Proposal validation runs checks against a disposable workspace copy, but this is not an OS-level sandbox: project scripts still run with the current user's permissions and may access external files or networks. The normal approved test tool runs checks in the selected workspace. Robust multi-file transactional rollback, automatic test selection, stronger process isolation, and broad end-to-end benchmarks remain incomplete. Recovery snapshots are local, unencrypted copies; LocalCoder exposes no tool for deleting them, but they are not immutable against the computer owner or other software running under the same OS account. Recovery snapshots can be browsed and restored through the desktop UI. Restores verify that target files still match the recorded post-change hash and create an inverse snapshot. Proposal validation in a disposable workspace copy currently does not include changes targeting separately authorized folders; those changes must be reviewed and validated with appropriate project checks before approval. The model's acceptance claims are not trusted by themselves; evidence is recorded and missing evidence remains unverified. Local model quality and behavior must be tested on the actual computer and selected Ollama model.

## Privacy and safety

Inference is sent to the local Ollama loopback endpoint. No paid model API is required. The agent's filesystem tools are restricted to the selected workspace and any additional folders explicitly authorized in Folder Access. Supported files in an authorized folder may be read and indexed by the local Ollama model. Changes to those folders are staged as proposals and still require your approval. Revoking a grant blocks subsequent tool access and prevents pending proposals for that folder from being applied. The agent does not receive an interactive shell or accept arbitrary command strings. It can run fixed allowlisted test/diagnostic commands or a named npm script already declared in the selected project's `package.json`, only when command execution is enabled. Review mode requires a separate native confirmation for test execution; autonomous mode runs its limited test/check allowlist automatically. Npm scripts, their lifecycle hooks, tests and builds may execute arbitrary project code with the current user's permissions and may access files or networks. Dependency installation is a separate, fixed \`npm install\` operation that requires an explicit native confirmation; npm packages may run lifecycle scripts with the current user's permissions. LocalCoder does not request administrator access. Review a project's package metadata and scripts before approving installation or test execution. In review mode, proposed file changes require human approval. Autonomous mode applies changes only within the selected workspace and saves recovery snapshots first. Proposal validation excludes common secret files and symlinks from its disposable copy, but the process is not OS-sandboxed and retains the current user's permissions.