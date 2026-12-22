# LocalCoder

A local-first desktop coding agent designed to inspect, plan, edit, test, and verify software projects using locally hosted language models.

## Current foundation

The first milestone is a Windows-friendly Electron desktop shell with:
- A workspace picker and basic project file browser.
- A local Ollama connection check and installed-model selector.
- A chat panel that sends prompts directly to Ollama on `127.0.0.1`.
- A context-isolated Electron preload bridge and restrictive Content Security Policy.
- A small smoke-test suite.

This is a foundation, not yet a full autonomous coding agent. It does not currently edit project files or run arbitrary shell commands.

## Requirements

- Node.js 20 or newer
- npm
- Ollama installed locally
- A locally downloaded chat/coding model in Ollama

## Run

```powershell
npm install
ollama pull qwen2.5-coder:7b
npm start
```

The model above is an example, not a hardware-optimized recommendation. Choose model size and quantization based on available system RAM and GPU memory.

## Test

```powershell
npm test
npm run check
```

## Privacy and safety

Prompts are sent to the local Ollama service at `127.0.0.1:11434`. The application does not require a paid model API. The initial terminal bridge intentionally permits only a small set of read-oriented verification commands; file editing and broader command execution are not implemented yet.

Workspace operations are restricted to the explicitly selected folder. Future write and execution features must use visible previews, approval gates, bounded execution, and an audit trail.

## Roadmap

1. Desktop shell and local runtime connection.
2. Reliable codebase indexing and retrieval.
3. Structured task planning and agent orchestration.
4. Approval-gated patch application and rollback.
5. Controlled terminal/test execution and independent verification.
6. Hardware-aware local model setup and optional VS Code integration.
