const test = require("node:test");
const assert = require("node:assert/strict");
const {
  OllamaModel,
  estimateMessagesTokens,
  chooseNumCtx,
  trimMessagesToFit
} = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");

function fakeResponse(content) {
  return {
    ok: true,
    status: 200,
    async json() { return { message: { content }, eval_count: 4, prompt_eval_count: 9, eval_duration: 8_000_000, done_reason: "stop" }; }
  };
}

test("context selection keeps small prompts at the preferred window and grows for large prompts", () => {
  assert.equal(chooseNumCtx({ promptTokens: 1200, numPredict: 1800, preferred: 8192 }), 8192);
  assert.equal(chooseNumCtx({ promptTokens: 9000, numPredict: 1000, preferred: 8192 }), 11264);
  assert.equal(chooseNumCtx({ promptTokens: 9000, numPredict: 1000, preferred: 8192, modelMax: 16384 }), 11264);
  assert.equal(chooseNumCtx({ promptTokens: 30000, numPredict: 1000, preferred: 8192, modelMax: 16384 }), 16384);
  assert.equal(chooseNumCtx({ promptTokens: 100, numPredict: 100, preferred: 24576 }), 24576);
});

test("message trimming keeps system context, the pinned objective, and recent evidence", () => {
  const messages = [
    { role: "system", content: "system rules" },
    { role: "user", content: "original objective" },
    ...Array.from({ length: 12 }, (_, index) => ({ role: "user", content: "turn " + index + " " + "x".repeat(3000) })),
    { role: "user", content: "latest tool result" }
  ];
  assert.ok(estimateMessagesTokens(messages) > 2000);
  const trimmed = trimMessagesToFit(messages, { maxPromptTokens: 1800 });
  assert.ok(trimmed.trimmed > 0);
  assert.ok(estimateMessagesTokens(trimmed.messages) <= 1800);
  assert.equal(trimmed.messages[0].role, "system");
  assert.equal(trimmed.messages[1].content, "original objective");
  assert.ok(trimmed.messages.some(message => message.content.includes("contextOverflowPrevention")));
  assert.equal(trimmed.messages.at(-1).content, "latest tool result");
});

test("chat grows the context window for large prompts while keeping the default for small ones", async () => {
  const previousFetch = global.fetch;
  const bodies = [];
  global.fetch = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return fakeResponse(JSON.stringify({ ok: true }));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    await model.chat([{ role: "user", content: "small prompt" }], { think: false, options: { num_predict: 100 } });
    assert.equal(bodies[0].options.num_ctx, 8192);

    const large = "word ".repeat(9000); // ~11,250 estimated tokens
    await model.chat([{ role: "user", content: large }], { think: false, options: { num_predict: 500 } });
    assert.ok(bodies[1].options.num_ctx > 8192, "large prompt should grow the context window");
    assert.ok(bodies[1].options.num_ctx <= 32768);
    assert.equal(model.getPerformanceSnapshot().samples.at(-1).contextTokens, bodies[1].options.num_ctx);
  } finally {
    global.fetch = previousFetch;
  }
});

test("chat trims oversized histories instead of silently overflowing the context", async () => {
  const previousFetch = global.fetch;
  let sentBody = null;
  global.fetch = async (_url, options) => {
    sentBody = JSON.parse(options.body);
    return fakeResponse(JSON.stringify({ ok: true }));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b", numCtx: 4096, maxContextTokens: 4096 });
    const messages = [
      { role: "system", content: "rules" },
      { role: "user", content: "pinned objective" },
      ...Array.from({ length: 10 }, (_, index) => ({ role: "user", content: "history " + index + " " + "y".repeat(4000) })),
      { role: "user", content: "final evidence" }
    ];
    await model.chat(messages, { think: false, options: { num_predict: 300 } });
    assert.ok(sentBody.messages.length < messages.length);
    assert.equal(sentBody.messages[0].content, "rules");
    assert.equal(sentBody.messages[1].content, "pinned objective");
    assert.equal(sentBody.messages.at(-1).content, "final evidence");
    assert.ok(model.getPerformanceSnapshot().samples.at(-1).trimmedMessages > 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test("objective analysis responses are cached for identical requests", async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  const analysis = {
    canonicalObjective: "Add a helper.", requirements: [], constraints: [], exclusions: [], ambiguities: [],
    acceptanceCriteria: [{ id: "AC-1", description: "Helper exists.", verification: "Inspect the file." }]
  };
  global.fetch = async () => { calls += 1; return fakeResponse(JSON.stringify(analysis)); };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const draft = { id: "draft-1", originalRequest: "Add a helper.", canonicalObjective: null, requirements: [], constraints: [], exclusions: [], acceptanceCriteria: [], ambiguities: [], status: "needs_analysis" };
    await model.analyzeObjective(draft);
    await model.analyzeObjective({ ...draft, id: "draft-2" });
    assert.equal(calls, 1);
    assert.equal(model.getPerformanceSnapshot().cacheStats.hits, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test("capability detection reads Ollama metadata and caches it", async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = async (url, options) => {
    calls += 1;
    assert.match(String(url), /\/api\/show$/);
    assert.equal(JSON.parse(options.body).model, "qwen3:4b");
    return { ok: true, async json() { return { model_info: { "qwen3.context_length": 32768, "general.architecture": "qwen3" }, capabilities: ["completion", "tools"], details: { parameter_size: "4.0B" } }; } };
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const info = await model.detectCapabilities();
    assert.equal(info.contextLength, 32768);
    assert.deepEqual(info.capabilities, ["completion", "tools"]);
    assert.equal(info.parameterSize, "4.0B");
    await model.detectCapabilities();
    assert.equal(calls, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test("model routing selects configured planner and coder models without changing the default", async () => {
  const previousFetch = global.fetch;
  const models = [];
  global.fetch = async (_url, options) => {
    models.push(JSON.parse(options.body).model);
    return fakeResponse(JSON.stringify({ type: "final", summary: "ok", acceptanceEvidence: [] }));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b", plannerModel: "plan-model", coderModel: "code-model" });
    await model.chat([{ role: "user", content: "plan" }], { role: "planner", think: false });
    await model.chat([{ role: "user", content: "code" }], { role: "coder", think: false });
    await model.chat([{ role: "user", content: "default" }], { think: false });
    assert.deepEqual(models, ["plan-model", "code-model", "qwen3:4b"]);
  } finally {
    global.fetch = previousFetch;
  }
});

test("streaming chat assembles tokens and records bounded metrics", async () => {
  const previousFetch = global.fetch;
  let requestBody = null;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    const chunks = [
      '{"message":{"content":"Hel"},"done":false}\n',
      '{"message":{"content":"lo"},"done":false}\n',
      '{"message":{"content":"!"},"done":true,"eval_count":3,"prompt_eval_count":7,"eval_duration":6000000,"done_reason":"stop"}\n'
    ];
    return { ok: true, status: 200, body: (async function* () { for (const chunk of chunks) yield Buffer.from(chunk, "utf8"); })() };
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const tokens = [];
    const content = await model.chatStream([{ role: "user", content: "say hello" }], { think: false, onToken: token => tokens.push(token) });
    assert.equal(requestBody.stream, true);
    assert.equal(content, "Hello!");
    assert.deepEqual(tokens, ["Hel", "lo", "!"]);
    const sample = model.getPerformanceSnapshot().samples.at(-1);
    assert.equal(sample.streamed, true);
    assert.equal(sample.generatedTokens, 3);
    assert.equal(sample.promptTokens, 7);
  } finally {
    global.fetch = previousFetch;
  }
});

test("objective analysis retries once then falls back to a deterministic objective when invented numeric examples persist", async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  const base = { canonicalObjective: "Handle empty input.", requirements: [], constraints: [], exclusions: [], ambiguities: [] };
  const invented = { ...base, acceptanceCriteria: [{ id: "AC-1", description: "Return 0 for empty input.", verification: "Check the result is 0." }] };
  const corrected = { ...base, acceptanceCriteria: [{ id: "AC-1", description: "Return the documented empty-input result.", verification: "Inspect the implementation and tests." }] };
  global.fetch = async () => {
    calls += 1;
    return fakeResponse(JSON.stringify(calls < 3 ? invented : corrected));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.analyzeObjective(createObjectiveDraft("Handle empty input."));
    // First attempt + one corrective retry; no third call is made when numbers
    // persist, so the deterministic fallback is used instead.
    assert.equal(calls, 2);
    assert.equal(result.status, "ready");
    assert.ok(result._modelFallback === true);
    assert.doesNotMatch(result.acceptanceCriteria[0].description, /\b0\b/);
  } finally {
    global.fetch = previousFetch;
  }
});
