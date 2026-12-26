const test = require("node:test");
const assert = require("node:assert/strict");
const { getModelProviderConfig, createModelProvider, normalizeLoopbackBaseUrl } = require("../src/agent/model-provider");

test("Ollama remains the default local model provider", () => {
  const config = getModelProviderConfig({});
  assert.deepEqual(config, { provider: "ollama", displayName: "Ollama", baseUrl: "http://127.0.0.1:11434" });
});

test("LocalAI selects its loopback endpoint without changing the model interface", () => {
  const config = getModelProviderConfig({ LOCALCODER_PROVIDER: "localai" });
  assert.deepEqual(config, { provider: "localai", displayName: "LocalAI", baseUrl: "http://127.0.0.1:8080" });
});

test("explicit loopback base URL overrides the selected provider default", () => {
  const config = getModelProviderConfig({ LOCALCODER_PROVIDER: "localai", LOCALCODER_BASE_URL: "http://localhost:9090" });
  assert.equal(config.baseUrl, "http://localhost:9090");
});

test("unsupported provider names fail rather than silently falling back", () => {
  assert.throws(() => getModelProviderConfig({ LOCALCODER_PROVIDER: "cloud-provider" }), /Unsupported local model provider/);
});

test("provider URLs cannot escape loopback or carry credentials and URL suffixes", () => {
  for (const value of ["http://192.168.1.5:8080", "https://example.com", "http://user:password@127.0.0.1:8080", "http://127.0.0.1:8080/api", "http://127.0.0.1:8080?token=secret", "file:///tmp/localai"]) {
    assert.throws(() => normalizeLoopbackBaseUrl(value));
  }
});

test("LocalAI uses the shared Ollama-compatible chat and structured-format contract", async () => {
  const previousFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return { ok: true, json: async () => ({ message: { content: "{\"ok\":true}" } }) };
  };
  try {
    const model = createModelProvider({ provider: "localai", model: "qwen3:4b" });
    const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
    const result = await model.chat([{ role: "user", content: "Return a JSON object." }], { format: schema, think: false });
    assert.equal(result, "{\"ok\":true}");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "http://127.0.0.1:8080/api/chat");
    const body = JSON.parse(requests[0].options.body);
    assert.equal(body.model, "qwen3:4b");
    assert.equal(body.stream, false);
    assert.deepEqual(body.format, schema);
    assert.deepEqual(body.messages, [{ role: "user", content: "Return a JSON object." }]);
  } finally { global.fetch = previousFetch; }
});
