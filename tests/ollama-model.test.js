const test = require("node:test");
const assert = require("node:assert/strict");
const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft, assertObjectivePreserved } = require("../src/agent/objective-engine");

function validAnalysis(overrides = {}) {
  return {
    requirements: ["Keep the exported API unchanged."],
    constraints: [],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: [
      {
        id: "AC-1",
        description: "The requested behavior is implemented.",
        verification: "Run the relevant tests and inspect the changed behavior."
      }
    ],
    ...overrides
  };
}

test("Ollama objective analysis preserves the exact request when a small model omits canonicalObjective", async () => {
  const request = "Fix multiply in src/math.js and keep the existing export unchanged.";
  const model = new OllamaModel({ model: "qwen3:4b" });
  model.chat = async () => JSON.stringify(validAnalysis());

  const objective = await model.analyzeObjective(createObjectiveDraft(request));

  assert.equal(objective.canonicalObjective, request);
  assert.equal(objective.originalRequest, request);
  assert.equal(assertObjectivePreserved(objective), true);
});

test("Ollama objective analysis keeps a valid canonical objective supplied by the model", async () => {
  const request = "Fix multiply in src/math.js.";
  const model = new OllamaModel({ model: "qwen3:4b" });
  model.chat = async () => JSON.stringify(validAnalysis({
    canonicalObjective: "Correct the multiply function in src/math.js."
  }));

  const objective = await model.analyzeObjective(createObjectiveDraft(request));

  assert.equal(objective.canonicalObjective, "Correct the multiply function in src/math.js.");
});

test("Ollama objective analysis still rejects missing acceptance criteria", async () => {
  const request = "Fix multiply in src/math.js.";
  const model = new OllamaModel({ model: "qwen3:4b" });
  model.chat = async () => JSON.stringify({
    requirements: [],
    constraints: [],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: []
  });

  await assert.rejects(
    model.analyzeObjective(createObjectiveDraft(request)),
    /At least one and no more than 30 acceptance criteria/
  );
});

test("objective analysis requests a structured schema and disables thinking for concise output", async () => {
  const model = new OllamaModel({ model: "qwen3:4b" });
  let opts;
  model.chat = async (messages, options) => {
    opts = options;
    return JSON.stringify(validAnalysis({ canonicalObjective: "Fix multiply." }));
  };
  await model.analyzeObjective(createObjectiveDraft("Fix multiply."));
  assert.equal(opts.think, false);
  assert.equal(opts.format.type, "object");
  assert.ok(opts.format.required.includes("canonicalObjective"));
  assert.ok(opts.format.required.includes("acceptanceCriteria"));
});
test("model listing uses the local tags endpoint and rejects redirects", async () => {
  const previousFetch = global.fetch;
  let request;
  global.fetch = async (url, options) => {
    request = { url: String(url), options };
    return { ok: true, json: async () => ({ models: [{ name: "qwen3:4b" }, { name: "" }, {}] }) };
  };
  try {
    const model = new OllamaModel({ model: null });
    assert.deepEqual(await model.listModels(), ["qwen3:4b"]);
    assert.equal(request.url, "http://127.0.0.1:11434/api/tags");
    assert.equal(request.options.redirect, "error");
  } finally { global.fetch = previousFetch; }
});

test("plain chat can omit structured output and inference options", async () => {
  const previousFetch = global.fetch;
  let request;
  global.fetch = async (_url, options) => {
    request = options;
    return { ok: true, json: async () => ({ message: { content: "hello" } }) };
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    assert.equal(await model.chat([{ role: "user", content: "hello" }], { format: null, options: null }), "hello");
    const body = JSON.parse(request.body);
    assert.equal(Object.hasOwn(body, "format"), false);
    assert.equal(Object.hasOwn(body, "options"), false);
    assert.equal(request.redirect, "error");
  } finally { global.fetch = previousFetch; }
});
