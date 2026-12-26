# LocalCoder engineering instructions

- Preserve workspace boundaries, command allowlists, approval gates, recovery snapshots, and existing tests.
- Make focused changes, back up edited files before risky changes, and verify by reading back the result.
- Run targeted tests during development and `node --test` at milestones. Report environment failures separately from product failures.
- Use installed Node.js, Electron, and local Ollama; do not add dependencies or download models without authorization.
- Keep the historical Electron access-violation root cause open until it is attributed, even though current runtime stability has passed two full harness launches. Use `npm run test:electron-health` for the CDP launch harness and `npm run bench:ollama` for local latency samples.
- The Electron health harness includes a test-only workspace sequence hook and actual native Windows picker cancellation/selection. Its native default-path environment variable is test-only; every selected path still goes through canonical-path, private-data, and authorized-folder overlap checks.
- Do not claim AI capability from connectivity tests. Record real AgentRuntime practice tasks with executable acceptance checks.
- Maintain `PROGRESS.md`, `ROADMAP.md`, `ARCHITECTURE.md`, `BENCHMARKS.md`, and `KNOWN-ISSUES.md` as evidence changes.
- Continue with independent work when a task is blocked; document exact blockers and keep the goal active.
