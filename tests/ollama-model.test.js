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

test("objective analysis requests a structured schema and literal pre-implementation application oracles", async () => {
  const model = new OllamaModel({ model: "qwen3:4b" });
  let opts, systemPrompt;
  model.chat = async (messages, options) => {
    opts = options;
    systemPrompt = messages[0].content;
    return JSON.stringify(validAnalysis({ canonicalObjective: "Fix multiply." }));
  };
  await model.analyzeObjective(createObjectiveDraft("Fix multiply."));
  assert.equal(opts.think, false);
  assert.equal(opts.format.type, "object");
  assert.ok(opts.format.required.includes("canonicalObjective"));
  assert.ok(opts.format.required.includes("acceptanceCriteria"));
  assert.equal(opts.format.properties.applicationAssertions.maxItems, 16);
  assert.deepEqual(opts.format.properties.applicationAssertions.items.required, ["id", "criterionId", "type", "value"]);
  assert.match(systemPrompt, /only for exact stdout\\/stderr literals or exit codes explicitly stated in the original user request/);
  assert.match(systemPrompt, /never invent expected output/);
});
