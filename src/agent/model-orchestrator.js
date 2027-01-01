'use strict';

// Multi-model orchestration for modest local hardware (8 GB VRAM / 16 GB RAM).
//
// ModelManager keeps at most one Ollama model loaded at a time by issuing
// keep_alive: 0 unload requests before loading the next role-specific model.
// Role-based routing lets separate specialized models handle planning, coding,
// criticism, and verification without assuming any specialized model is
// installed: every role falls back to the default model when its specialized
// model is unavailable or incompatible.
//
// All inference stays local through the loopback Ollama endpoint. No cloud
// inference is used.

const ROLE_MODELS = {
  planner: process.env.LOCALCODER_PLANNER_MODEL || null,
  coder: process.env.LOCALCODER_CODER_MODEL || null,
  critic: process.env.LOCALCODER_CRITIC_MODEL || null,
  verifier: process.env.LOCALCODER_VERIFIER_MODEL || null,
  reasoner: process.env.LOCALCODER_REASONER_MODEL || null
};

const ROLE_PRIORITY = ["planner", "coder", "critic", "verifier", "reasoner"];

function normalizeBaseUrl(baseUrl = "http://127.0.0.1:11434") {
  try {
    const url = new URL(baseUrl);
    if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) {
      throw new Error("ModelOrchestrator only supports a loopback Ollama endpoint.");
    }
    return url.origin;
  } catch (error) {
    if (error.message && error.message.includes("loopback")) throw error;
    return "http://127.0.0.1:11434";
  }
}

function resolveRoleModel(role, defaultModel) {
  const configured = ROLE_MODELS[role];
  if (typeof configured === "string" && configured.trim()) return configured.trim();
  return defaultModel;
}

class ModelOrchestrator {
  constructor({
    baseUrl = "http://127.0.0.1:11434",
    defaultModel,
    maxContextTokens = 32768,
    timeoutMs = 180000,
    sequentialUnload = true
  } = {}) {
    if (!defaultModel || typeof defaultModel !== "string") {
      throw new Error("A default local model is required.");
    }
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.defaultModel = defaultModel;
    this.maxContextTokens = Math.min(32768, Math.max(4096, Number.isFinite(Number(maxContextTokens)) ? Number(maxContextTokens) : 32768));
    this.timeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 180000;
    this.sequentialUnload = sequentialUnload === false ? false : true;
    this.loadedModel = null;
    this.capabilities = new Map();
    this.requestMetrics = [];
    this.roleModel = new Map();
    for (const role of ROLE_PRIORITY) this.roleModel.set(role, resolveRoleModel(role, defaultModel));
  }

  getLoadedModel() { return this.loadedModel; }

  setRoleModel(role, model) {
    if (!ROLE_PRIORITY.includes(role)) throw new Error("Unknown model role: " + role);
    if (!model || typeof model !== "string" || !model.trim()) throw new Error("A model name is required for role " + role);
    this.roleModel.set(role, model.trim());
    if (this.loadedModel && this.loadedModel !== model.trim()) {
      // The next request will unload the stale model before loading the new one.
    }
    return { role, model: model.trim(), fallback: model.trim() === this.defaultModel };
  }

  resetRoleModel(role) {
    if (!ROLE_PRIORITY.includes(role)) throw new Error("Unknown model role: " + role);
    this.roleModel.set(role, this.defaultModel);
    return { role, model: this.defaultModel, fallback: true };
  }

  async detectCapabilities(model = this.defaultModel) {
    if (this.capabilities.has(model)) return this.capabilities.get(model);
    const info = { model, contextLength: null, capabilities: [], architecture: null, parameterSize: null, source: "unavailable" };
    try {
      const response = await fetch(this.baseUrl + "/api/show", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(10000)
      });
      if (response.ok) {
        const payload = await response.json();
        const modelInfo = payload?.model_info && typeof payload.model_info === "object" ? payload.model_info : {};
        const contextEntry = Object.entries(modelInfo).find(([key]) => key.endsWith(".context_length"));
        const parsedContext = Number(contextEntry?.[1]);
        info.contextLength = Number.isFinite(parsedContext) && parsedContext >= 1024 ? parsedContext : null;
        info.capabilities = Array.isArray(payload?.capabilities) ? payload.capabilities.filter(item => typeof item === "string").slice(0, 12) : [];
        info.architecture = typeof modelInfo["general.architecture"] === "string" ? modelInfo["general.architecture"] : null;
        info.parameterSize = typeof payload?.details?.parameter_size === "string" ? payload.details.parameter_size : null;
        info.source = "ollama-show";
      }
    } catch {}
    this.capabilities.set(model, info);
    return info;
  }

  async listInstalledModels() {
    try {
      const response = await fetch(this.baseUrl + "/api/tags", { signal: AbortSignal.timeout(10000) });
      if (!response.ok) return { models: [], error: "Ollama returned HTTP " + response.status };
      const payload = await response.json();
      return { models: Array.isArray(payload.models) ? payload.models.map(item => item.name).filter(Boolean) : [], error: null };
    } catch (error) {
      return { models: [], error: String(error.message || error) };
    }
  }

  async unload(model = this.loadedModel || this.defaultModel) {
    try {
      const response = await fetch(this.baseUrl + "/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, keep_alive: 0, prompt: "" }),
        signal: AbortSignal.timeout(30000)
      });
      await response.json();
    } catch {}
    if (this.loadedModel === model) this.loadedModel = null;
    return { model, unloaded: true };
  }

  async load(model = this.defaultModel) {
    if (this.sequentialUnload && this.loadedModel && this.loadedModel !== model) {
      await this.unload(this.loadedModel);
    }
    const started = performance.now();
    // A minimal keep_alive probe forces Ollama to load the model into memory
    // without generating tokens. The real request follows with the model warm.
    try {
      await fetch(this.baseUrl + "/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, keep_alive: "10m", prompt: "", stream: false }),
        signal: AbortSignal.timeout(60000)
      });
    } catch {}
    const loadMs = Math.round(performance.now() - started);
    this.loadedModel = model;
    return { model, loadMs, previouslyLoaded: this.loadedModel === model };
  }

  async ensureLoaded(role = null, explicitModel = null) {
    const model = explicitModel || (role ? this.roleModel.get(role) || this.defaultModel : this.defaultModel);
    if (this.loadedModel !== model) await this.load(model);
    return { model, loaded: true };
  }

  async chat({ messages, role = null, format = "json", think = false, options = {}, model = null, cache = false, signal = null } = {}) {
    const selectedModel = model || (role ? this.roleModel.get(role) || this.defaultModel : this.defaultModel);
    if (this.loadedModel !== selectedModel) await this.ensureLoaded(null, selectedModel);
    const started = performance.now();
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
    const capability = this.capabilities.get(selectedModel);
    const modelMax = capability?.contextLength || 32768;
    const preferredCtx = Number.isFinite(Number(options.num_ctx)) ? Number(options.num_ctx) : 8192;
    const contextTokens = Math.min(this.maxContextTokens, modelMax, Math.ceil(preferredCtx / 1024) * 1024 || 8192);
    const requestBody = {
      model: selectedModel,
      stream: false,
      format: selectedModel === "gpt-oss:20b" && format?.oneOf ? "json" : format,
      messages: Array.isArray(messages) ? messages : [],
      options: { temperature: 0.1, num_ctx: contextTokens, ...options }
    };
    if (selectedModel === "gpt-oss:20b") requestBody.think = "low";
    else if (typeof think === "boolean") requestBody.think = think;
    const response = await fetch(this.baseUrl + "/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(requestBody),
      signal: requestSignal
    });
    if (!response.ok) throw new Error("Ollama request failed: " + response.status);
    const payload = await response.json();
    const content = payload.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new Error("Ollama returned an empty response.");
    const generationNs = Number(payload.eval_duration) || 0;
    const wallMs = Math.round(performance.now() - started);
    const sample = {
      model: selectedModel,
      role: role || null,
      wallMs,
      loadMs: Math.round((Number(payload.load_duration) || 0) / 1e6),
      promptTokens: Number(payload.prompt_eval_count) || 0,
      promptEvalMs: Math.round((Number(payload.prompt_eval_duration) || 0) / 1e6),
      generatedTokens: Number(payload.eval_count) || 0,
      generationMs: Math.round(generationNs / 1e6),
      tokensPerSecond: generationNs ? Number(((Number(payload.eval_count) || 0) / generationNs * 1e9).toFixed(2)) : null,
      contextTokens: requestBody.options.num_ctx,
      doneReason: payload.done_reason || null,
      responseChars: content.length
    };
    this.requestMetrics.push(sample);
    if (this.requestMetrics.length > 256) this.requestMetrics.splice(0, this.requestMetrics.length - 256);
    return { content, metrics: sample };
  }

  getPerformanceSnapshot() {
    const samples = this.requestMetrics.map(item => ({ ...item }));
    const byRole = {};
    for (const sample of samples) {
      const key = sample.role || "default";
      if (!byRole[key]) byRole[key] = [];
      byRole[key].push(sample);
    }
    return {
      defaultModel: this.defaultModel,
      loadedModel: this.loadedModel,
      sequentialUnload: this.sequentialUnload,
      roleModels: Object.fromEntries(this.roleModel),
      requestCount: samples.length,
      wallMs: samples.reduce((sum, item) => sum + item.wallMs, 0),
      promptTokens: samples.reduce((sum, item) => sum + item.promptTokens, 0),
      generatedTokens: samples.reduce((sum, item) => sum + item.generatedTokens, 0),
      byRole: Object.fromEntries(Object.entries(byRole).map(([role, items]) => [
        role,
        { count: items.length, wallMs: items.reduce((s, i) => s + i.wallMs, 0), generatedTokens: items.reduce((s, i) => s + i.generatedTokens, 0) }
      ])),
      samples
    };
  }

  async shutdown() {
    if (this.loadedModel) await this.unload(this.loadedModel);
    this.loadedModel = null;
    return { shutdown: true };
  }
}

module.exports = { ModelOrchestrator, ROLE_PRIORITY, normalizeBaseUrl, resolveRoleModel };
