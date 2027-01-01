const test = require("node:test");
const assert = require("node:assert/strict");
const { OllamaModel, OBJECTIVE_SCHEMA, createDecisionSchema, buildAgentSystemPrompt, findUnsupportedAcceptanceNumbers, resolveSelfQualifiedAmbiguities, removeContradictoryTestRestrictions, resolveNumCtx } = require("../src/agent/ollama-model");
const { createObjectiveDraft } = require("../src/agent/objective-engine");
const { validateModelDecision } = require("../src/agent/orchestrator");

function fakeResponse(content) {
  return {
    ok: true,
    status: 200,
    async json() { return { message: { content } }; }
  };
}

test("Ollama context window is configurable within safe local bounds", () => {
  assert.equal(resolveNumCtx(undefined), 8192);
  assert.equal(resolveNumCtx("24576"), 24576);
  assert.equal(resolveNumCtx("1000"), 4096);
  assert.equal(resolveNumCtx("99999"), 32768);
  assert.equal(resolveNumCtx("not-a-number"), 8192);
});

test("Ollama performance snapshots record token and timing metadata without prompt text", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => ({ ok: true, async json() { return {
    message: { content: "response" }, load_duration: 2_000_000, prompt_eval_count: 12, prompt_eval_duration: 3_000_000,
    eval_count: 5, eval_duration: 10_000_000, done_reason: "stop"
  }; } });
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    await model.chat([{ role: "user", content: "private prompt text" }], { think: false });
    const snapshot = model.getPerformanceSnapshot();
    assert.equal(snapshot.requestCount, 1);
    assert.equal(snapshot.promptTokens, 12);
    assert.equal(snapshot.generatedTokens, 5);
    assert.equal(snapshot.samples[0].loadMs, 2);
    assert.equal(snapshot.samples[0].promptEvalMs, 3);
    assert.equal(snapshot.samples[0].generationMs, 10);
    assert.equal(snapshot.samples[0].tokensPerSecond, 500);
    assert.equal(snapshot.samples[0].promptChars, "private prompt text".length);
    assert.equal(JSON.stringify(snapshot).includes("private prompt text"), false);
  } finally { global.fetch = previousFetch; }
});

test("large-file range reading has a strict structured tool schema", () => {
  const schema = createDecisionSchema([{ name: "read_file_range" }], {
    objective: { originalRequest: "Inspect the implementation.", constraints: ["Read-only"], exclusions: [], acceptanceCriteria: [{ id: "AC-1" }] }
  });
  const args = schema.oneOf[0].properties.arguments;
  assert.deepEqual(args.required, ["path", "startLine", "endLine"]);
  assert.equal(args.properties.startLine.type, "integer");
  assert.equal(args.properties.startLine.minimum, 1);
  assert.equal(args.properties.endLine.type, "integer");
});

test("large-file prompt directs the agent to focused line ranges", () => {
  const prompt = buildAgentSystemPrompt([{
    name: "read_file_range",
    description: "Read a bounded line range.",
    input: { path: "relative file path", startLine: "1-based first line", endLine: "1-based last line" }
  }], {
    objective: { originalRequest: "Explain a large implementation.", constraints: ["Read-only"], exclusions: [] }
  });
  assert.match(prompt, /read_file_range with a focused 1-based line range/i);
  assert.match(prompt, /no more than 400 lines/i);
});

test("objective analysis sends a strict schema and explains that project tools can inspect files later", async () => {
  const previousFetch = global.fetch;
  let requestBody;
  const analysis = {
    canonicalObjective: "Inspect the project and summarize its design.",
    requirements: ["Read README.md", "Read package.json"],
    constraints: ["Read-only"],
    exclusions: ["Do not modify files", "Do not run tests"],
    ambiguities: [],
    acceptanceCriteria: [{
      id: "AC-1",
      description: "The project design is summarized from inspected files.",
      verification: "Read the README and package manifest using project tools."
    }]
  };

  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return fakeResponse(JSON.stringify(analysis));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.analyzeObjective(createObjectiveDraft("Read README.md and package.json."));
    assert.equal(result.status, "ready");
    assert.deepEqual(result.acceptanceCriteria.map(item => item.id), ["AC-1"]);
    assert.equal(requestBody.format.properties.canonicalObjective.type, "string");
    assert.ok(requestBody.format.required.includes("acceptanceCriteria"));
    assert.equal(requestBody.format.additionalProperties, false);
    assert.equal(requestBody.think, false);
    assert.equal(requestBody.options.num_predict, 1000);
    assert.match(requestBody.messages[0].content, /selected project workspace will be available.*next stage/i);
    assert.match(requestBody.messages[0].content, /never mark a request ambiguous solely because file contents/i);
    assert.match(requestBody.messages[0].content, /do not turn no-write or no-command restrictions into deliverable criteria/i);
    assert.match(requestBody.messages[0].content, /Do not invent test output, error messages, expected\/actual values/i);
    assert.match(requestBody.messages[0].content, /Acceptance criteria must describe only requested deliverables/i);

    assert.equal(requestBody.think, false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("objective analysis retries when acceptance criteria invent numeric examples", async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  let retrySystemPrompt = "";
  const invented = {
    canonicalObjective: "Fix isEven for even and odd integers.",
    requirements: [], constraints: [], exclusions: [], ambiguities: [],
    acceptanceCriteria: [{
      id: "AC-1",
      description: "isEven returns true for the integer 0 and false for the integer 1.",
      verification: "Check the requested behavior for integer 0 and integer 1."
    }]
  };
  const corrected = {
    ...invented,
    acceptanceCriteria: [{
      id: "AC-1",
      description: "isEven returns true for even integers and false for odd integers, including negative integers.",
      verification: "Inspect the applied implementation and observed project test results."
    }]
  };
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = JSON.parse(options.body);
    if (calls === 2) retrySystemPrompt = body.messages[0].content;
    return fakeResponse(JSON.stringify(calls === 1 ? invented : corrected));
  };
  try {
    const request = "Fix isEven so it returns true for even integers and false for odd integers, including negative integers.";
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.analyzeObjective(createObjectiveDraft(request));
    assert.equal(calls, 2);
    assert.equal(result.status, "ready");
    assert.deepEqual(findUnsupportedAcceptanceNumbers(request, invented.acceptanceCriteria), ["0", "1"]);
    assert.deepEqual(findUnsupportedAcceptanceNumbers(request, result.acceptanceCriteria), []);
    assert.match(retrySystemPrompt, /do not invent specific numeric inputs or outputs/i);
    assert.deepEqual(findUnsupportedAcceptanceNumbers("Make score return 2 for input 6.", [{ description: "score returns 2 for input 6", verification: "Check input 6." }]), []);
  } finally {
    global.fetch = previousFetch;
  }
});

test("objective analysis retries one malformed local-model response with a corrective schema instruction", async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  let retryInstruction = "";
  const valid = {
    canonicalObjective: "Add an average helper.", requirements: ["Add average"], constraints: [], exclusions: [], ambiguities: [],
    acceptanceCriteria: [{ id: "average-export", description: "The average helper is exported.", verification: "Inspect the public export." }]
  };
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = JSON.parse(options.body);
    if (calls === 2) retryInstruction = body.messages[0].content;
    return fakeResponse(calls === 1 ? "not valid json" : JSON.stringify(valid));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.analyzeObjective(createObjectiveDraft("Add an average helper."));
    assert.equal(calls, 2);
    assert.equal(result.status, "ready");
    assert.match(retryInstruction, /previous response was malformed/i);
  } finally { global.fetch = previousFetch; }
});
test("objective analysis retries once when a local model over-reports non-blocking ambiguities", async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  const base = {
    canonicalObjective: "Create a concise project document.",
    requirements: [],
    constraints: [],
    exclusions: [],
    acceptanceCriteria: [{
      id: "AC-1",
      description: "A project document proposal is staged.",
      verification: "Inspect the staged proposal."
    }]
  };
  global.fetch = async () => {
    calls += 1;
    const analysis = calls === 1
      ? { ...base, ambiguities: ["The meaning of concise is not defined."] }
      : { ...base, ambiguities: [] };
    return fakeResponse(JSON.stringify(analysis));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.analyzeObjective(createObjectiveDraft("Create a concise project document."));
    assert.equal(calls, 2);
    assert.equal(result.status, "ready");
    assert.deepEqual(result.ambiguities, []);
  } finally {
    global.fetch = previousFetch;
  }
});

test("objective analysis records a model-stated likely interpretation instead of blocking", async () => {
  const previousFetch = global.fetch;
  const base = {
    canonicalObjective: "Add the requested average function and coverage.",
    requirements: ["Add average", "Cover empty, positive, and mixed-number inputs"],
    constraints: [], exclusions: [],
    ambiguities: ["The term may be unclear, but context suggests it likely means numeric values of mixed kinds."],
    acceptanceCriteria: [{ id: "tests", description: "Tests cover the requested input groups.", verification: "Inspect passing test results and source." }]
  };
  global.fetch = async () => fakeResponse(JSON.stringify(base));
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.analyzeObjective(createObjectiveDraft("Add an average function and tests for mixed-number inputs."));
    assert.equal(result.status, "ready");
    assert.deepEqual(result.ambiguities, []);
    assert.match(result.constraints[0], /Recorded non-blocking assumption/);
    assert.match(result.constraints[0], /mixed kinds/);
  } finally { global.fetch = previousFetch; }
});

test("objective analysis retains explicit user-blocking ambiguity", () => {
  const result = resolveSelfQualifiedAmbiguities({
    constraints: [],
    ambiguities: ["This requires the user to choose between two conflicting output formats."]
  });
  assert.equal(result.ambiguities.length, 1);
  assert.deepEqual(result.constraints, []);
});

test("objective analysis defers project-discoverable details instead of asking the user", () => {
  const result = resolveSelfQualifiedAmbiguities({ constraints: [], ambiguities: [
    "The exact location of the test case in the named file.",
    "Whether the test suite includes additional tests that need preservation.",
    "The definition of running the test suite in terms of execution method."
  ] });
  assert.deepEqual(result.ambiguities, []);
  assert.equal(result.constraints.length, 3);
  assert.ok(result.constraints.every(item => /project inspection/.test(item)));
});

test("objective analysis does not invent numeric acceptance examples beyond number words in the request", () => {
  assert.deepEqual(findUnsupportedAcceptanceNumbers("Return zero for empty input.", [
    { description: "Return 0 for empty input.", verification: "Check the result is 0." }
  ]), []);
  assert.deepEqual(findUnsupportedAcceptanceNumbers("Handle empty input.", [
    { description: "Return 0 for empty input.", verification: "Check the result is 0." }
  ]), ["0"]);
  // Count and quantifier phrases are not invented data examples; concrete values still fail closed.
  assert.deepEqual(findUnsupportedAcceptanceNumbers("Fix both functions in strings.js so the tests pass.", [
    { description: "Both functions in strings.js are fixed.", verification: "Verify zero test failures and two functions updated." }
  ]), []);
  assert.deepEqual(findUnsupportedAcceptanceNumbers("Fix both functions in strings.js so the tests pass.", [
    { description: "Both functions are fixed.", verification: "Return 42 for two functions and zero failures." }
  ]), ["42"]);
  assert.deepEqual(findUnsupportedAcceptanceNumbers("Add tests for empty, positive, and mixed-sign input.", [
    { description: "The test file covers three specific scenarios: empty, positive, and mixed-sign input.", verification: "Inspect the test file." }
  ]), []);
});

test("objective analysis removes model-invented bans that contradict requested test creation", () => {
  const analysis = removeContradictoryTestRestrictions({
    constraints: ["Do not run tests", "Do not modify existing test files"],
    exclusions: ["Do not add new test files", "Do not add documentation"]
  }, "Add tests for empty and mixed-sign inputs.");
  assert.deepEqual(analysis.constraints, ["Do not run tests"]);
  assert.deepEqual(analysis.exclusions, ["Do not add documentation"]);
  const unrelated = removeContradictoryTestRestrictions({ exclusions: ["Do not change existing tests"] }, "Fix the average implementation.");
  assert.deepEqual(unrelated.exclusions, ["Do not change existing tests"]);
  const runOnly = removeContradictoryTestRestrictions({ constraints: ["Do not modify tests"] }, "Fix the bug in range.js. Run the existing tests and verify the change.");
  assert.deepEqual(runOnly.constraints, ["Do not modify tests"]);
});

test("coding tasks cannot return final before staging a proposal", () => {
  const baseTask = {
    objective: {
      originalRequest: "Create docs/agent-live-test.md with a project description.",
      constraints: [],
      exclusions: [],
      acceptanceCriteria: [{ id: "AC-1" }]
    },
    proposedChanges: [],
    observations: [],
    testResults: []
  };
  const beforeProposal = createDecisionSchema([{ name: "read_file" }, { name: "propose_changes" }], baseTask);
  assert.equal(beforeProposal.oneOf.length, 2);
  assert.deepEqual(beforeProposal.oneOf.map(item => item.properties.tool.enum[0]), ["read_file", "propose_changes"]);
  assert.equal(beforeProposal.oneOf[0].properties.arguments.properties.path.type, "string");
  assert.equal(beforeProposal.oneOf[0].properties.arguments.properties.path.minLength, 1);
  assert.match(beforeProposal.oneOf[0].properties.arguments.properties.path.pattern, /^(?!\/)(?!\[A-Za-z]:)/);

  const afterProposal = createDecisionSchema([{ name: "read_file" }], {
    ...baseTask,
    proposedChanges: [{ path: "docs/agent-live-test.md", content: "# LocalCoder" }]
  });
  assert.equal(afterProposal.oneOf.length, 2);
  assert.deepEqual(afterProposal.oneOf[1].properties.type.enum, ["final"]);

  const readOnly = createDecisionSchema([{ name: "read_file" }], {
    ...baseTask,
    objective: { ...baseTask.objective, originalRequest: "Explain how the project works." }
  });
  assert.equal(readOnly.oneOf.length, 2);
});

test("agent responses use a schema that constrains tool calls and final evidence", async () => {
  const previousFetch = global.fetch;
  let requestBody;
  const decision = { type: "tool_call", tool: "read_file", arguments: { path: "README.md" } };
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return fakeResponse(JSON.stringify(decision));
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const raw = await model.respond({
      messages: [{ role: "user", content: "Read README.md." }],
      tools: [{ name: "read_file" }, { name: "list_files" }, { name: "propose_changes" }]
    });
    assert.deepEqual(validateModelDecision(raw), decision);
    assert.equal(requestBody.format.oneOf.length, 4);
    assert.equal(requestBody.think, false);
    assert.equal(requestBody.options.num_predict, 1800);
    assert.equal(requestBody.options.num_ctx, 8192);
    assert.deepEqual(requestBody.format.oneOf.slice(0, 3).map(item => item.properties.tool.enum[0]), ["read_file", "list_files", "propose_changes"]);
    const readSchema = requestBody.format.oneOf.find(item => item.properties.tool?.enum?.[0] === "read_file");
    const listSchema = requestBody.format.oneOf.find(item => item.properties.tool?.enum?.[0] === "list_files");
    assert.deepEqual(readSchema.properties.arguments.required, ["path"]);
    assert.deepEqual(listSchema.properties.arguments.required, ["path"]);
    assert.match(requestBody.messages[0].content, /exact destination and complete content for a new file.*stage the supplied content directly/i);
    const finalSchema = requestBody.format.oneOf.at(-1);
    assert.deepEqual(finalSchema.properties.acceptanceEvidence.items.required, ["criterionId", "status", "evidence"]);
    assert.deepEqual(finalSchema.required, ["type", "summary", "acceptanceEvidence"]);
  } finally {
    global.fetch = previousFetch;
  }
});

test("final response schema restricts evidence to actual tool output and known criterion IDs", () => {
  const schema = createDecisionSchema([{ name: "read_file" }], {
    objective: { acceptanceCriteria: [{ id: "AC-1" }] },
    observations: [
      { type: "verification_feedback", evidence: [{ evidence: "invented answer" }] },
      { type: "tool_result", result: { content: "# LocalCoder\n\nProject description." } }
    ],
    testResults: []
  });
  const evidence = schema.oneOf.at(-1).properties.acceptanceEvidence.items.properties;
  assert.deepEqual(evidence.criterionId.enum, ["AC-1"]);
  assert.ok(evidence.evidence.enum.includes("# LocalCoder"));
  assert.ok(!evidence.evidence.enum.includes("invented answer"));
});

test("final response schema exposes staged proposal paths and content as separate evidence options", () => {
  const schema = createDecisionSchema([{ name: "read_file" }], {
    objective: {
      originalRequest: "Create LOCALCODER_TEST.txt.",
      constraints: [],
      exclusions: [],
      acceptanceCriteria: [
        { id: "AC-PATH", description: "The proposal targets the requested file." },
        { id: "AC-CONTENT", description: "The proposed file contains the exact requested text." }
      ]
    },
    proposedChanges: [{ path: "LOCALCODER_TEST.txt", content: "Live proposal test passed." }],
    observations: [{
      type: "proposal_staged",
      files: [{ path: "LOCALCODER_TEST.txt", contentExcerpt: "Live proposal test passed." }]
    }],
    testResults: []
  });
  const evidenceOptions = schema.oneOf.at(-1).properties.acceptanceEvidence.items.properties.evidence.enum;
  assert.ok(evidenceOptions.includes("LOCALCODER_TEST.txt"));
  assert.ok(evidenceOptions.includes("Live proposal test passed."));
  assert.notEqual(evidenceOptions.indexOf("LOCALCODER_TEST.txt"), evidenceOptions.indexOf("Live proposal test passed."));
});


test("tool instructions expose exact names, descriptions and path rules to the model", () => {
  const prompt = buildAgentSystemPrompt([{
    name: "search_files",
    description: "Search text in supported source files.",
    input: { query: "non-empty string, up to 300 characters", path: "optional relative directory" }
  }], {
    objective: {
      originalRequest: "Inspect the project. Do not modify files.",
      constraints: ["Read-only"],
      exclusions: []
    }
  });
  assert.match(prompt, /search_files: Search text in supported source files/);
  assert.ok(prompt.includes("Arguments: {query: non-empty string, up to 300 characters; path: optional relative directory}"));
  assert.match(prompt, /Never invent aliases such as pattern/);
  assert.match(prompt, /Do not inspect dependency\/build\/output folders such as node_modules/);
  assert.match(prompt, /3–6 relevant files/);
});

test("post-proposal prompt tells the model to finalize instead of exploring again", () => {
  const prompt = buildAgentSystemPrompt([], {
    objective: {
      originalRequest: "Fix the bug.",
      constraints: [],
      exclusions: [],
      acceptanceCriteria: [{ id: "AC-1" }]
    },
    proposedChanges: [{ path: "math.js", content: "function add(a, b) { return a + b; }" }],
    observations: [{
      type: "proposal_staged",
      files: [{ path: "math.js", contentExcerpt: "function add(a, b) { return a + b; }" }]
    }]
  });
  assert.match(prompt, /POST-PROPOSAL FINALIZATION/);
  assert.match(prompt, /No tools are available; return a final response now/);
  assert.match(prompt, /distinguish proposed changes from applied changes/i);
  assert.match(prompt, /EVIDENCE SELECTION/);
  assert.match(prompt, /A filename by itself is not evidence/i);
  assert.match(prompt, /Never reuse the same evidence string/i);
});


test("strict single-file prompt accepts wording without 'any' and requires read_file first", () => {
  const prompt = buildAgentSystemPrompt([{ name: "read_file", description: "Read a file.", input: { path: "relative path" } }], {
    objective: {
      originalRequest: "Read src/agent/agent-runtime.js. Explain how it works. Do not inspect other files. Do not modify files.",
      constraints: ["Read-only"],
      exclusions: []
    }
  });
  assert.match(prompt, /first action MUST be a read_file call/i);
  assert.match(prompt, /single named implementation file/i);
  assert.match(prompt, /explicitly named file\(s\); do not broaden the scope/i);
  assert.doesNotMatch(prompt, /Normally 3–6 relevant files are enough/);
});

test("search_files schema requires query and rejects invented parameter names", () => {
  const schema = createDecisionSchema([{ name: "search_files" }], {
    objective: { originalRequest: "Explain the project.", constraints: ["Read-only"], exclusions: [], acceptanceCriteria: [{ id: "AC-1" }] }
  });
  const args = schema.oneOf[0].properties.arguments;
  assert.deepEqual(args.required, ["query"]);
  assert.deepEqual(Object.keys(args.properties), ["query", "path"]);
  assert.equal(args.additionalProperties, false);
  assert.equal(args.properties.query.minLength, 1);
  assert.match(args.properties.path.pattern, /\(\?!\/\)/);
});


test("array-shaped project inspection results are included in the model evidence options", () => {
  const schema = createDecisionSchema([{ name: "read_file" }], {
    objective: { originalRequest: "Explain the project.", acceptanceCriteria: [{ id: "AC-1" }] },
    observations: [{
      type: "tool_result",
      tool: "read_project_config",
      result: [
        { path: "package.json", content: "{\n  \"name\": \"localcoder\"\n}" },
        { path: "README.md", content: "# Local-first coding agent\nUses Ollama." }
      ]
    }],
    testResults: []
  });
  const finalSchema = schema.oneOf.at(-1);
  const evidence = finalSchema.properties.acceptanceEvidence.items.properties.evidence.enum;
  assert.ok(evidence.includes("# Local-first coding agent"));
  assert.ok(evidence.includes("Uses Ollama."));
  assert.ok(evidence.includes("README.md"));
});

test("architecture explanation prompts require implementation reads and exact observed evidence", () => {
  const prompt = buildAgentSystemPrompt([{ name: "read_file", description: "Read a file.", input: { path: "relative path" } }], {
    objective: { originalRequest: "Explain how the agent works.", constraints: ["Read-only"], exclusions: [] },
    observations: [{ type: "tool_result", tool: "read_project_config", result: [{ path: "README.md", content: "# Project uses Ollama" }] }],
    testResults: []
  });
  assert.match(prompt, /Read the actual implementation files/);
  assert.match(prompt, /copy one exact string/);
  assert.ok(prompt.includes("# Project uses Ollama"));
});

test("objective analysis fills a missing canonical objective from the exact request without a retry", async () => {
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return fakeResponse(JSON.stringify({
      requirements: ["Create the requested file"], constraints: [], exclusions: [], ambiguities: [],
      acceptanceCriteria: [{ id: "AC-1", description: "The requested file is created.", verification: "Read the file back." }]
    }));
  };
  try {
    const request = "Create a file named hello.txt containing hello.";
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.analyzeObjective(createObjectiveDraft(request));
    assert.equal(calls, 1);
    assert.equal(result.status, "ready");
    assert.equal(result.canonicalObjective, request);
    assert.equal(result.acceptanceCriteria.length, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test("algorithm and debugging prompts request independent expected values without authorizing test changes", () => {
  const tools = [{name:"read_file"},{name:"propose_changes"}];
  const prompt = buildAgentSystemPrompt(tools,{objective:{originalRequest:"Implement a numeric validation algorithm. Do not modify tests.",constraints:["Do not modify tests."],exclusions:[]},observations:[],testResults:[]});
  assert.match(prompt,/Derive expected outcomes from the request independently of the proposed code/);
  assert.match(prompt,/Do not create or modify tests unless authorized/);
  const readOnly = buildAgentSystemPrompt(tools,{objective:{originalRequest:"Explain the algorithm. Read-only.",constraints:["Read-only"],exclusions:[]},observations:[],testResults:[]});
  assert.doesNotMatch(readOnly,/Derive expected outcomes from the request independently of the proposed code/);
});
