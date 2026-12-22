# LocalCoder

A local-first desktop coding agent built around locally hosted language models.

## Current foundation

- Windows-friendly Electron desktop shell.
- Workspace picker and basic project file browser.
- Local Ollama connection and installed-model selector.
- Local chat with Ollama at `127.0.0.1:11434`.
- Initial agent proposal engine: reads a bounded source snapshot, asks the local model for a structured plan and complete file replacements, and waits for explicit approval before writing.
- Workspace path validation, symlink checks, file-size limits, expiring approval tokens, and optimistic concurrency checks.
- Tests and Windows CI.

## Requirements

- Node.js 20 or newer
- npm
- Ollama installed locally
- A coding/chat model downloaded in Ollama

## Run

```powershell
npm install
ollama pull qwen2.5-coder:7b
npm start
```

Model size is only an example. Choose a model and quantization that fit the computer's RAM and GPU memory.

## Test

```powershell
npm test
npm run check
```

## How agent changes work

1. Select a project folder.
2. Describe the coding task.
3. LocalCoder reads a limited set of source files and asks Ollama for a structured proposal.
4. Review the plan and complete proposed file contents.
5. Explicitly approve the proposal before LocalCoder writes files.

The model does not get unrestricted shell access. The initial agent milestone does not autonomously run arbitrary commands, install packages, or claim tests passed. These capabilities will be introduced separately with explicit command approvals and verification.

## Privacy and safety

Inference requests go to the local Ollama service on loopback. No paid model API is required. The agent context is bounded by file count and size; common generated/dependency folders are excluded. File changes are constrained to the selected workspace and rejected if the original file changed after the proposal was created.

## Roadmap

1. Desktop shell and local model runtime.
2. Structured task planning and approval-gated edits.
3. Codebase search, symbols, and better context retrieval.
4. Approved test execution and bounded correction loops.
5. Independent verification, audit trail, checkpoints, and rollback.
6. Hardware-aware model setup and optional VS Code integration.
