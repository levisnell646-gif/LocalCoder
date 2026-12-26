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
  const definition = PROVIDERS[provider];
  if (!definition) {
    throw new Error("Unsupported local model provider: " + provider + ". Choose ollama or localai.");
  }
  const baseUrl = normalizeLoopbackBaseUrl(env.LOCALCODER_BASE_URL || definition.baseUrl);
  return { provider, displayName: definition.displayName, baseUrl };
}

function createModelProvider({ provider, baseUrl, model, timeoutMs } = {}) {
  const env = {
    ...process.env,
    ...(provider === undefined ? {} : { LOCALCODER_PROVIDER: provider }),
    ...(baseUrl === undefined ? {} : { LOCALCODER_BASE_URL: baseUrl })
  };
  const config = getModelProviderConfig(env);
  return new OllamaModel({
    model,
    baseUrl: config.baseUrl,
    ...(timeoutMs === undefined ? {} : { timeoutMs })
  });
}

module.exports = { PROVIDERS, normalizeLoopbackBaseUrl, getModelProviderConfig, createModelProvider };
