# LocalCoder

A fully local coding agent designed to inspect, plan, edit, test, and verify software projects using locally hosted language models.

## Status

Early development. The initial target is Windows, with Ollama as the first local model runtime. Model inference is intended to run on the user's machine; no paid model API is required.

## Core principles

- Restrict all file operations to an explicitly selected workspace.
- Present plans and diffs before applying changes.
- Require approval for file writes and potentially risky terminal commands.
- Keep an auditable record of tool activity and verification results.
- Never report success unless the relevant checks actually ran and passed.

## Planned components

- Desktop application shell
- Local model/runtime adapter
- Workspace inspection and search
- Structured planning and bounded agent loop
- Approval-gated file editing and terminal execution
- Test runner, diff review, and audit log
