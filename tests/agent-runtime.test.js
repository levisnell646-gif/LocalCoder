const test = require("node:test");
const assert = require("node:assert/strict");
const { assertProviderIdentity } = require("../src/agent/agent-runtime");

test("saved task resume requires a verified provider identity", () => {
  const identity = { provider: "ollama", baseUrl: "http://127.0.0.1:11434", model: "qwen3:4b" };
  assert.throws(() => assertProviderIdentity(identity, null), /no verified model-provider identity/);
});

test("saved task resume rejects a provider, endpoint, or model change", () => {
  const identity = { provider: "ollama", baseUrl: "http://127.0.0.1:11434", model: "qwen3:4b" };
  for (const key of ["provider", "baseUrl", "model"]) {
    const saved = { ...identity, [key]: key === "provider" ? "localai" : key === "baseUrl" ? "http://127.0.0.1:8080" : "other-model" };
    assert.throws(() => assertProviderIdentity(identity, saved), new RegExp("different " + key));
  }
});

test("saved task resume accepts an exact provider identity match", () => {
  const identity = { provider: "localai", baseUrl: "http://127.0.0.1:8080", model: "qwen3:4b" };
  assert.equal(assertProviderIdentity(identity, { ...identity }), true);
});
