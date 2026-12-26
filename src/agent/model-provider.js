const { OllamaModel } = require("./ollama-model");

const PROVIDERS = Object.freeze({
  ollama: Object.freeze({ displayName: "Ollama", baseUrl: "http://127.0.0.1:11434" }),
  localai: Object.freeze({ displayName: "LocalAI", baseUrl: "http://127.0.0.1:8080" })
});

function normalizeLoopbackBaseUrl(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error("The local model base URL must be a valid URL."); }
  if (!["http:", "https:"].includes(url.protocol) ||
      !["127.0.0.1", "localhost"].includes(url.hostname.toLowerCase()) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Local model providers must use an HTTP(S) loopback URL without credentials, path, query, or fragment.");
  }
  return url.origin;
}

function getModelProviderConfig(env = process.env) {
  const provider = String(env.LOCALCODER_PROVIDER || "ollama").trim().toLowerCase();
  if (!Object.hasOwn(PROVIDERS, provider)) {
    throw new Error("Unsupported local model provider: " + provider + ". Choose ollama or localai.");
  }
  const definition = PROVIDERS[provider];
  const baseUrl = normalizeLoopbackBaseUrl(env.LOCALCODER_BASE_URL || definition.baseUrl);
  return { provider, displayName: definition.displayName, baseUrl };
}

function createModelProvider({ provider, baseUrl, model, timeoutMs } = {}) {
  // Explicit provider selection must not inherit a stale endpoint override from another runtime.
  const env = provider === undefined && baseUrl === undefined ? process.env : {
    LOCALCODER_PROVIDER: provider || process.env.LOCALCODER_PROVIDER || "ollama",
    ...(baseUrl === undefined ? {} : { LOCALCODER_BASE_URL: baseUrl })
  };
  const config = getModelProviderConfig(env);
  const instance = new OllamaModel({
    model: model || null,
    baseUrl: config.baseUrl,
    ...(timeoutMs === undefined ? {} : { timeoutMs })
  });
  instance.providerIdentity = Object.freeze({ provider: config.provider, baseUrl: config.baseUrl, model: model || null });
  instance.displayName = config.displayName;
  return instance;
}

module.exports = { PROVIDERS, normalizeLoopbackBaseUrl, getModelProviderConfig, createModelProvider };
