const { extractJson } = require("./agent-engine");
const { establishObjective } = require("./objective-engine");

class OllamaModel {
  constructor({ baseUrl = "http://127.0.0.1:11434", model, timeoutMs = 180000 } = {}) {
    if (!model || typeof model !== "string") throw new Error("An Ollama model name is required.");
    const url = new URL(baseUrl);
    if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new Error("LocalCoder only supports a loopback Ollama endpoint.");
    this.baseUrl = url.origin;
    this.model = model;
    this.timeoutMs = timeoutMs;
  }

  async chat(messages, { signal } = {}) {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const response = await fetch(this.baseUrl + "/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: this.model, stream: false, format: "json", messages, options: { temperature: 0.1 } }),
      signal: requestSignal
    });
    if (!response.ok) throw new Error("Ollama request failed: " + response.status);
    const payload = await response.json();
    const content = payload.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("Ollama returned an empty response.");
    return content;
  }

  async analyzeObjective(draft, { signal } = {}) {
    const raw = await this.chat([
      { role: "system", content: "Analyze coding requests conservatively. Preserve the user's intended scope; do not invent features. Return JSON with canonicalObjective, requirements (string[]), constraints (string[]), exclusions (string[]), ambiguities (string[]), and acceptanceCriteria (array of {id, description, verification}). Each criterion must be observable and have a practical verification method. If a critical ambiguity prevents safe implementation, list it in ambiguities. Do not claim to have inspected the project. Never stop after a directory listing or other superficial inspection. If the request requires code changes and no proposal has been staged, continue investigating and use the proposal tools. If acceptance criteria remain unverified, continue working instead of returning a premature final response; a final response is terminal only when every criterion has exact observed evidence and required validation has passed." },
      { role: "user", content: "Exact original request (preserve its meaning):\n" + draft.originalRequest }
    ], { signal });
    return establishObjective(draft, extractJson(raw));
  }

  async respond({ messages, tools, signal }) {
    return this.chat([
      { role: "system", content: "You are the decision engine for LocalCoder. Your priority is completing the user's original task, not modifying yourself. First investigate and use existing project capabilities. Change LocalCoder's own agent infrastructure only when a concrete missing capability or defect blocks the requested task or materially prevents reliable future task completion; explain that reason in the proposal summary, keep the change narrowly scoped, test it, and then resume the original task. Do not self-modify merely to appear productive. Prefer propose_edits for precise, minimal changes to existing files and propose_changes for new files or deliberate full-file replacements. Return exactly one JSON object. To use a tool return {\"type\":\"tool_call\",\"tool\":\"tool_name\",\"arguments\":{...}}. To finish return {\"type\":\"final\",\"summary\":\"...\",\"acceptanceEvidence\":[{\"criterionId\":\"AC-1\",\"status\":\"passed|failed|unverified\",\"evidence\":\"...\"}]}. Never claim a tool ran unless its result appears in the conversation. For every passed acceptance criterion, the evidence string must be an exact short excerpt present in a tool result, staged proposal excerpt, or test output; otherwise mark it unverified. Use propose_edits for precise existing-file edits and propose_changes for new files or deliberate full-file replacements; both only stage changes and never write files. Use map_dependencies, find_symbol, find_references, and inspect_imports when they help establish the affected code paths. After staging a proposal, select_relevant_tests can identify likely related tests, but its result is heuristic and must not replace the full project test suite. When test-command approval is enabled, call validate_proposal after staging changes with an appropriate fixed command from this allowlist: npm test, npm run check, python -m pytest, python3 -m pytest, pytest, cargo test, go test ./..., mvn test, or dotnet test. Run the full applicable suite where practical. Use failures to revise the proposal and validate again before finishing. Available tools: " + JSON.stringify(tools) },
      ...messages
    ], { signal });
  }
}

module.exports = { OllamaModel };
