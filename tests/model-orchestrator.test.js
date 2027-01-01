const test = require("node:test");
const assert = require("node:assert/strict");
const { ModelOrchestrator, ROLE_PRIORITY } = require("../src/agent/model-orchestrator");
const { OllamaModel } = require("../src/agent/ollama-model");

function fakeChatResponse(content, { loadMs = 2_000_000, promptTokens = 12, promptEvalMs = 3_000_000, generatedTokens = 5, generationMs = 10_000_000, doneReason = "stop" } = {}) {
  return {
    ok: true,
    status: 200,
    async json() { return {
      message: { content },
      load_duration: loadMs,
      prompt_eval_count: promptTokens,
      prompt_eval_duration: promptEvalMs,
      eval_count: generatedTokens,
      eval_duration: generationMs,
      done_reason: doneReason
    }; }
  };
}

test("ModelOrchestrator requires a default model", () => {
  assert.throws(() => new ModelOrchestrator({ defaultModel: null }), /default local model is required/);
  assert.throws(() => new ModelOrchestrator({}), /default local model is required/);
});

test("ModelOrchestrator stores the default model and role routing", () => {
  const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
  assert.equal(orchestrator.getLoadedModel(), null);
  assert.equal(orchestrator.roleModel.get("planner"), "qwen3:4b");
  assert.equal(orchestrator.roleModel.get("coder"), "qwen3:4b");
  assert.deepEqual(ROLE_PRIORITY, ["planner", "coder", "critic", "verifier", "reasoner"]);
});

test("setRoleModel routes a specialized model for a role and falls back to default", () => {
  const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
  const result = orchestrator.setRoleModel("coder", "qwen2.5-coder:7b");
  assert.equal(result.role, "coder");
  assert.equal(result.model, "qwen2.5-coder:7b");
  assert.equal(result.fallback, false);
  assert.equal(orchestrator.roleModel.get("coder"), "qwen2.5-coder:7b");
  assert.equal(orchestrator.roleModel.get("planner"), "qwen3:4b");
});

test("resetRoleModel returns a role to the default model", () => {
  const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
  orchestrator.setRoleModel("coder", "qwen2.5-coder:7b");
  const result = orchestrator.resetRoleModel("coder");
  assert.equal(result.model, "qwen3:4b");
  assert.equal(result.fallback, true);
});

test("rejects unknown roles", () => {
  const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
  assert.throws(() => orchestrator.setRoleModel("architect", "qwen3:4b"), /Unknown model role/);
  assert.throws(() => orchestrator.resetRoleModel("architect"), /Unknown model role/);
});

test("reports installed models through Ollama /api/tags", async () => {
  const previousFetch = global.fetch;
  const models = ["qwen3:4b", "qwen2.5-coder:7b", "gpt-oss:20b"];
  global.fetch = async () => ({ ok: true, async json() { return { models: models.map(name => ({ name })) }; } });
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    const result = await orchestrator.listInstalledModels();
    assert.equal(result.error, null);
    assert.deepEqual(result.models, models);
  } finally { global.fetch = previousFetch; }
});

test("reports an error when Ollama /api/tags is unreachable", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => { throw new Error("connection refused"); };
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    const result = await orchestrator.listInstalledModels();
    assert.equal(result.models.length, 0);
    assert.ok(result.error);
  } finally { global.fetch = previousFetch; }
});

test("detectCapabilities reads context length and metadata from /api/show", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => ({ ok: true, async json() { return {
    model_info: { "general.architecture": "llama", "llama.context_length": 32768 },
    capabilities: ["completion", "tools"],
    details: { parameter_size: "4.0B" }
  }; } });
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    const info = await orchestrator.detectCapabilities("qwen3:4b");
    assert.equal(info.contextLength, 32768);
    assert.equal(info.architecture, "llama");
    assert.equal(info.parameterSize, "4.0B");
    assert.ok(info.capabilities.includes("completion"));
    assert.equal(info.source, "ollama-show");
    // cached on second call
    const info2 = await orchestrator.detectCapabilities("qwen3:4b");
    assert.equal(info2, info);
  } finally { global.fetch = previousFetch; }
});

test("unload issues keep_alive: 0 and clears the loaded model", async () => {
  const previousFetch = global.fetch;
  let unloadBody = null;
  global.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.keep_alive === 0) unloadBody = body;
    return { ok: true, async json() { return {}; } };
  };
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    orchestrator.loadedModel = "qwen3:4b";
    const result = await orchestrator.unload("qwen3:4b");
    assert.equal(result.unloaded, true);
    assert.equal(orchestrator.getLoadedModel(), null);
    assert.equal(unloadBody.model, "qwen3:4b");
    assert.equal(unloadBody.keep_alive, 0);
  } finally { global.fetch = previousFetch; }
});

test("sequential unload swaps models before a chat request", async () => {
  const previousFetch = global.fetch;
  const bodies = [];
  global.fetch = async (url, opts) => {
    bodies.push(JSON.parse(opts.body));
    return fakeChatResponse("ok");
  };
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    orchestrator.loadedModel = "qwen3:4b";
    orchestrator.setRoleModel("coder", "qwen2.5-coder:7b");
    await orchestrator.chat({ messages: [{ role: "user", content: "hi" }], role: "coder" });
    const keepAliveBodies = bodies.filter(b => b.keep_alive === 0 || b.keep_alive === "10m");
    // unload of qwen3:4b then load of qwen2.5-coder:7b, then the chat
    const unload = keepAliveBodies.find(b => b.model === "qwen3:4b" && b.keep_alive === 0);
    const load = keepAliveBodies.find(b => b.model === "qwen2.5-coder:7b" && b.keep_alive === "10m");
    const chat = bodies.find(b => b.messages && b.model === "qwen2.5-coder:7b");
    assert.ok(unload, "expected an unload of the previous model");
    assert.ok(load, "expected a load of the coder model");
    assert.ok(chat, "expected the chat request with the coder model");
  } finally { global.fetch = previousFetch; }
});

test("chat returns structured content and metrics without storing prompt text", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => fakeChatResponse("the answer is 42");
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    const result = await orchestrator.chat({ messages: [{ role: "user", content: "private prompt text" }] });
    assert.equal(result.content, "the answer is 42");
    assert.equal(result.metrics.model, "qwen3:4b");
    assert.equal(result.metrics.role, null);
    assert.equal(result.metrics.generatedTokens, 5);
    assert.equal(result.metrics.tokensPerSecond, 500);
    const snapshot = orchestrator.getPerformanceSnapshot();
    assert.equal(snapshot.requestCount, 1);
    assert.equal(JSON.stringify(snapshot).includes("private prompt text"), false);
    assert.equal(snapshot.loadedModel, "qwen3:4b");
  } finally { global.fetch = previousFetch; }
});

test("getPerformanceSnapshot groups metrics by role", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => fakeChatResponse("ok");
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    orchestrator.setRoleModel("planner", "qwen3:4b");
    await orchestrator.chat({ messages: [{ role: "user", content: "a" }], role: "planner" });
    await orchestrator.chat({ messages: [{ role: "user", content: "b" }] });
    const snapshot = orchestrator.getPerformanceSnapshot();
    assert.equal(snapshot.byRole.planner.count, 1);
    assert.equal(snapshot.byRole.default.count, 1);
  } finally { global.fetch = previousFetch; }
});

test("rejects non-loopback base URLs", () => {
  assert.throws(() => new ModelOrchestrator({ defaultModel: "qwen3:4b", baseUrl: "https://api.example.com" }), /loopback/);
});

test("shutdown unloads the loaded model", async () => {
  const previousFetch = global.fetch;
  let unloaded = null;
  global.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.keep_alive === 0) unloaded = body.model;
    return { ok: true, async json() { return {}; } };
  };
  try {
    const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
    orchestrator.loadedModel = "qwen3:4b";
    const result = await orchestrator.shutdown();
    assert.equal(result.shutdown, true);
    assert.equal(orchestrator.getLoadedModel(), null);
    assert.equal(unloaded, "qwen3:4b");
  } finally { global.fetch = previousFetch; }
});

test("OllamaModel delegates chat to an attached orchestrator with sequential role loading", async () => {
  const previousFetch = global.fetch;
  const bodies = [];
  let ensureLoadedRole = null;
  const orchestrator = new ModelOrchestrator({ defaultModel: "qwen3:4b" });
  orchestrator.loadedModel = "qwen3:4b";
  const originalEnsureLoaded = orchestrator.ensureLoaded.bind(orchestrator);
  orchestrator.ensureLoaded = async (role) => {
    ensureLoadedRole = role;
    return originalEnsureLoaded(role);
  };
  global.fetch = async (url, opts) => {
    bodies.push(JSON.parse(opts.body));
    return fakeChatResponse("orchestrated answer");
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b", orchestrator });
    orchestrator.setRoleModel("coder", "qwen2.5-coder:7b");
    const content = await model.chat([{ role: "user", content: "private prompt" }], { role: "coder" });
    assert.equal(content, "orchestrated answer");
    assert.equal(ensureLoadedRole, "coder");
    assert.equal(orchestrator.getLoadedModel(), "qwen2.5-coder:7b");
    const chatBody = bodies.find(b => b.messages && b.model === "qwen2.5-coder:7b");
    assert.ok(chatBody, "expected the chat request to use the coder model");
    const snapshot = model.getPerformanceSnapshot();
    assert.ok(snapshot.orchestrator);
    assert.equal(snapshot.routedModels.coder, "qwen2.5-coder:7b");
  } finally { global.fetch = previousFetch; }
});

test("OllamaModel without an orchestrator uses the direct chat path unchanged", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => fakeChatResponse("direct answer");
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    assert.equal(model.orchestrator, null);
    const content = await model.chat([{ role: "user", content: "hi" }]);
    assert.equal(content, "direct answer");
    const snapshot = model.getPerformanceSnapshot();
    assert.equal(snapshot.orchestrator, null);
    assert.equal(snapshot.requestCount, 1);
  } finally { global.fetch = previousFetch; }
});
