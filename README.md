# LocalCoder

A local-first desktop coding agent built around locally hosted language models.

## Current foundation

- Windows-friendly Electron desktop shell, workspace picker, project browser and local Ollama chat.
- Bounded workspace context collection with task-relevance ranking.
- Objective engine that preserves the exact original request and establishes requirements, constraints, exclusions, ambiguities and verifiable acceptance criteria.
- Project tools for listing, searching and reading files, reading common project manifests, inspecting Git status/diff statistics, running explicitly approved test commands, and staging changes for review.
- Exact-match targeted edit proposals for existing files, with ambiguity checks and preservation of earlier staged changes.
- Proposal validation by copying the workspace, applying staged changes to that copy, and running explicitly approved tests/checks before human approval. This is a disposable working copy, not an operating-system security sandbox; commands still run with the current user's permissions.
- Multi-step model/tool orchestration exposed through the desktop UI, with structured protocol validation, iteration limits, repeated-call blocking, cancellation state, action history and explicit task states.
- Lightweight language-aware symbol, import and test-file indexing for JavaScript, Python, Rust, Go, Java and C#.
- Approval-gated file proposals; the tool framework never writes proposed files directly.
- Acceptance-evidence verification that treats missing evidence as unverified.
- Local task snapshot persistence under the Electron user-data directory, checkpointed throughout agent activity.
- Workspace boundary checks, symlink restrictions, bounded file/search sizes and command allowlists.

## Requirements

- Node.js 20 or newer
- npm
- Ollama installed locally
- A coding model downloaded in Ollama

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

## Agent core

The main-process API exposes `localcoder.runAgent({ model, request, allowTests })` through the preload bridge. The agent first analyzes the request, then investigates the selected workspace through tools, iterates with Ollama, and can stage proposed file contents for human review. Test execution is disabled unless the caller explicitly sets `allowTests: true`; only `npm test` and `npm run check` are permitted by the executor. Proposed changes are not written by the tool loop.

The earlier one-shot proposal workflow remains available. The multi-step runtime is available through the Run multi-step agent button. Runtime-generated proposals enter the same before/after review panel and approval-gated write path.

## Important limitations

This is a substantial core foundation, not a claim of production-grade autonomous coding. Full parser-based symbol resolution and dependency graphs remain incomplete. Targeted edits are exact-match text transformations rather than syntax-aware patches. Proposal validation can run tests against a disposable workspace copy, and the model can revise a staged proposal and validate again, but this is not a fully autonomous, OS-sandboxed repair environment. Resuming a task from a checkpoint, robust transactional rollback, automatic test selection, streaming progress/cancellation controls, and broad end-to-end benchmarks remain incomplete. The model's acceptance claims are not trusted by themselves; evidence is recorded and missing evidence remains unverified. Local model quality and behavior must be tested on the user's actual machine and model.

## Privacy and safety

Inference is sent to the local Ollama loopback endpoint. No paid model API is required. The agent's filesystem tools are restricted to the selected workspace and bounded in size. It does not receive arbitrary shell access or install packages. Proposed changes require human approval. Approved test commands run in a disposable workspace copy with common secret files and symlinks excluded, but the process is not OS-sandboxed and retains the current user's permissions.
