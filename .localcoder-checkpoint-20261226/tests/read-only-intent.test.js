const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createObjectiveDraft, establishObjective } = require("../src/agent/objective-engine");
const { AgentOrchestrator, formatIncompleteFinalSummary, requestRequiresCodeProposal } = require("../src/agent/orchestrator");
const { ToolExecutor } = require("../src/agent/tool-executor");

test("incomplete read-only verification preserves the model answer and labels its status", () => {
  const answer = "GET /users reaches routeRequest and then calls findUser.";
  const formatted = formatIncompleteFinalSummary(answer);
  assert.ok(formatted.startsWith(answer));
  assert.match(formatted, /task remains incomplete/);
  assert.equal(formatIncompleteFinalSummary(""), "LocalCoder could not verify every acceptance criterion, so this task remains incomplete.");
});

function readOnlyObjective() {
  const request = "Inspect README.md and summarize it. This is read-only: do not propose or modify files.";
  return establishObjective(createObjectiveDraft(request), {
    canonicalObjective: "Inspect README.md and summarize it.",
    requirements: ["Read README.md", "Summarize README.md"],
    constraints: ["Read-only"],
    exclusions: ["Do not propose or modify files"],
    ambiguities: [],
    acceptanceCriteria: [{
      id: "AC-1",
      description: "The README is inspected and summarized.",
      verification: "The read_file result is recorded as observed evidence."
    }]
  });
}

test("read-only instructions do not accidentally require a code proposal", () => {
  assert.equal(requestRequiresCodeProposal(readOnlyObjective()), false);
});

test("a positive documentation edit still requires a proposal when source files are excluded", () => {
  const objective = {
    originalRequest: "Update README.md with installation instructions, but do not modify source files.",
    constraints: ["Do not modify source files"],
    exclusions: []
  };
  assert.equal(requestRequiresCodeProposal(objective), true);
});

test("a read-only agent task can finish with observed tool evidence and no proposal", async () => {
  const objective = readOnlyObjective();
  const decisions = [
    {
      type: "final",
      summary: "I need to inspect the README before summarizing it.",
      acceptanceEvidence: [{ criterionId: "AC-1", status: "unverified", evidence: "Not read yet." }]
    },
    { type: "tool_call", tool: "read_file", arguments: { path: "README.md" } },
    {
      type: "final",
      summary: "The README describes a local-first coding agent powered by Ollama.",
      acceptanceEvidence: [{
        criterionId: "AC-1",
        status: "passed",
        evidence: "This project uses local Ollama."
      }]
    }
  ];
  const executed = [];
  const executor = {
    proposal: null,
    async execute(tool, args) {
      executed.push({ tool, args });
      assert.equal(tool, "read_file");
      assert.equal(args.path, "README.md");
      const result = { content: "This project uses local Ollama." };
      this.taskState.recordObservation({ type: "tool_result", tool, result });
      return result;
    }
  };
  let calls = 0;
  const model = {
    async respond({ messages }) {
      calls += 1;
      if (calls === 2) {
        const feedback = messages.at(-1).content;
        assert.match(feedback, /read-only project tools/i);
        assert.match(feedback, /Do not stage proposals/i);
      }
      return decisions.shift();
    }
  };

  const orchestrator = new AgentOrchestrator({ model, executor });
  const result = await orchestrator.run(objective);

  assert.equal(calls, 3);
  assert.equal(result.status, "completed");
  assert.equal(result.verification.complete, true);
  assert.equal(result.verification.proposalRequired, false);
  assert.equal(result.proposal, null);
  assert.deepEqual(executed.map(item => item.tool), ["read_file"]);
});



test("strict read-only single-file requests expose only the named file and finalize without more tools", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-single-file-read-"));
  try {
    await fs.writeFile(path.join(root, "README.md"), "This project uses local Ollama.\nThe desktop shell is built with Electron.\n");
    await fs.writeFile(path.join(root, "package.json"), "{\"name\":\"should-not-be-read\"}\n");
    const request = "Read README.md using the read_file tool. Do not inspect any other files. Do not modify anything. Do not run commands or tests. After successfully reading README.md, summarize its contents in exactly 5 sentences.";
    const taskObjective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Read only README.md and summarize its contents in exactly five sentences.",
      requirements: ["Read README.md", "Provide a five-sentence summary"],
      constraints: ["Read only README.md", "Do not modify files", "Do not run commands or tests"],
      exclusions: ["Do not inspect any other files"],
      ambiguities: [],
      acceptanceCriteria: [{
        id: "AC-1",
        description: "README.md is read and summarized in exactly five sentences.",
        verification: "Quote an exact excerpt from README.md read_file output."
      }]
    });
    const menus = [];
    const decisions = [
      { type: "tool_call", tool: "read_file", arguments: { path: "README.md" } },
      { type: "final", summary: "The README describes a local Ollama project. It uses Electron for its desktop interface. The file identifies the local model workflow. It describes the project setup. It also documents how to run checks.", acceptanceEvidence: [
        { criterionId: "AC-1", status: "passed", evidence: "This project uses local Ollama." }
      ] }
    ];
    const model = {
      async respond({ tools }) {
        menus.push(tools.map(tool => tool.name));
        return decisions.shift();
      }
    };
    const executor = new ToolExecutor({ root });
    const result = await new AgentOrchestrator({ model, executor }).run(taskObjective);
    assert.equal(result.status, "completed");
    assert.equal(result.verification.complete, true);
    assert.equal(result.task.iteration, 2);
    assert.deepEqual(menus[0], ["read_file"]);
    assert.deepEqual(menus[1], []);
    assert.equal(result.task.actions.filter(action => action.type === "tool").length, 1);
    assert.equal(result.task.observations.filter(item => item.type === "tool_result" && item.tool === "read_file").length, 1);
    assert.equal(result.proposal, null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("single-file read-only scope recognizes 'do not inspect other files' and forces the required read", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-no-any-single-file-"));
  try {
    const source = [
      "class AgentRuntime {",
      "  async run(request) {",
      "    const draft = createObjectiveDraft(request);",
      "    const objective = await this.model.analyzeObjective(draft);",
      "    const orchestrator = new AgentOrchestrator({ model: this.model, executor });",
      "    const result = await orchestrator.run(objective);",
      "    return result;",
      "  }",
      "}"
    ].join("\n");
    await fs.mkdir(path.join(root, "src", "agent"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "agent", "agent-runtime.js"), source);
    await fs.writeFile(path.join(root, "package.json"), "{\"name\":\"must-not-be-read\"}\n");

    const request = "Read src/agent/agent-runtime.js. Explain how a request enters and runs through the runtime. Do not inspect other files. Do not modify files. Do not execute commands.";
    const taskObjective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Explain the request flow in the named AgentRuntime source file.",
      requirements: ["Read src/agent/agent-runtime.js", "Explain how requests enter and run through the runtime"],
      constraints: ["Read-only", "Do not inspect other files", "Do not modify files", "Do not execute commands"],
      exclusions: [],
      ambiguities: [],
      acceptanceCriteria: [{
        id: "AC-1",
        description: "The request flow is explained from the actual source content of src/agent/agent-runtime.js.",
        verification: "The summary is grounded in the source content returned by read_file."
      }]
    });

    const menus = [];
    const decisions = [
      // A small model may try to finalize immediately. The orchestrator must
      // force the explicitly requested read before accepting any final answer.
      { type: "final", summary: "I understand the runtime without reading it.", acceptanceEvidence: [] },
      {
        type: "final",
        summary: "AgentRuntime.run receives the request and creates an objective draft. It analyzes the objective and creates an AgentOrchestrator. The orchestrator runs the task and returns its result.",
        acceptanceEvidence: []
      }
    ];
    const model = {
      async respond({ tools }) {
        menus.push(tools.map(tool => tool.name));
        return decisions.shift();
      }
    };
    const executor = new ToolExecutor({ root });
    const result = await new AgentOrchestrator({ model, executor }).run(taskObjective);

    assert.equal(result.status, "completed");
    assert.equal(result.verification.complete, true);
    assert.deepEqual(menus, [["read_file"], []]);
    assert.deepEqual(result.task.actions.filter(action => action.type === "tool").map(action => action.arguments.path), ["src/agent/agent-runtime.js"]);
    assert.ok(result.task.observations.some(item => item.type === "premature_final_overridden"));
    assert.ok(!JSON.stringify(result.task.observations).includes("must-not-be-read"));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("numbered single-file explanations cannot complete with a generic ungrounded summary", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-numbered-readonly-incomplete-"));
  try {
    const source = [
      "class AgentRuntime {",
      "  async handleUserRequest(input) {",
      "    const objective = await this.objectiveEngine.analyze(input);",
      "    const task = this.taskStore.create(objective);",
      "    const result = await this.orchestrator.run(objective);",
      "    return this.presentResult(result);",
      "  }",
      "}"
    ].join("\n");
    await fs.mkdir(path.join(root, "src", "agent"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "agent", "agent-runtime.js"), source);
    const request = "Read src/agent/agent-runtime.js. Explain: 1. How a user request enters the agent. 2. How tasks are created and managed. 3. How it communicates with the orchestrator. 4. How it returns the final result. Do not inspect other files. Do not modify any files. Do not execute commands.";
    const taskObjective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Explain each numbered part from the single requested source file.",
      requirements: ["Read the requested file", "Explain all four numbered topics"],
      constraints: ["Do not inspect other files", "Do not modify files", "Do not execute commands"],
      exclusions: [],
      ambiguities: [],
      acceptanceCriteria: [{
        id: "AC-1",
        description: "The numbered explanation is grounded in the actual source code.",
        verification: "Each numbered answer includes a distinct exact excerpt from the read_file result."
      }]
    });
    const genericSummary = "The provided code is an AgentRuntime implementation that handles task execution, verification, and task persistence.";
    const decisions = [
      { type: "final", summary: genericSummary, acceptanceEvidence: [] },
      { type: "final", summary: genericSummary, acceptanceEvidence: [] }
    ];
    const executor = new ToolExecutor({ root });
    const result = await new AgentOrchestrator({
      model: { async respond() { return decisions.shift(); } },
      executor
    }).run(taskObjective);

    assert.equal(result.status, "partially_completed");
    assert.equal(result.verification.complete, false);
    assert.equal(result.verification.criteria.at(-1).id, "READ-ONLY-NUMBERED-COVERAGE");
    assert.equal(result.verification.criteria.at(-1).status, "unverified");
    assert.deepEqual(result.task.actions.filter(action => action.type === "tool").map(action => action.arguments.path), ["src/agent/agent-runtime.js"]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("numbered single-file explanations complete only when every answer quotes distinct source code", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-numbered-readonly-complete-"));
  try {
    const source = [
      "class AgentRuntime {",
      "  async handleUserRequest(input) {",
      "    const objective = await this.objectiveEngine.analyze(input);",
      "    const task = this.taskStore.create(objective);",
      "    const result = await this.orchestrator.run(objective);",
      "    return this.presentResult(result);",
      "  }",
      "}"
    ].join("\n");
    await fs.mkdir(path.join(root, "src", "agent"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "agent", "agent-runtime.js"), source);
    const request = "Read src/agent/agent-runtime.js. Explain: 1. How a user request enters the agent. 2. How tasks are created and managed. 3. How it communicates with the orchestrator. 4. How it returns the final result. Do not inspect other files. Do not modify any files. Do not execute commands.";
    const taskObjective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Explain each numbered part from the single requested source file.",
      requirements: ["Read the requested file", "Explain all four numbered topics"],
      constraints: ["Do not inspect other files", "Do not modify files", "Do not execute commands"],
      exclusions: [],
      ambiguities: [],
      acceptanceCriteria: [{
        id: "AC-1",
        description: "The numbered explanation is grounded in the actual source code.",
        verification: "Each numbered answer includes a distinct exact excerpt from the read_file result."
      }]
    });
    const detailedSummary = [
      "1. The request enters the runtime through `async handleUserRequest(input) {`; that method receives the user's input and passes it into objective analysis before task execution.",
      "2. The task is created with `this.taskStore.create(objective);`, which gives the runtime a task record to manage while the request is processed.",
      "3. The runtime hands execution to the orchestrator using `const result = await this.orchestrator.run(objective);`, then receives the orchestrator's task outcome.",
      "4. The result is returned to the presentation layer through `return this.presentResult(result);`, which prepares the outcome for the user interface."
    ].join("\n\n");
    const decisions = [
      { type: "final", summary: "I will read the requested source first.", acceptanceEvidence: [] },
      { type: "final", summary: detailedSummary, acceptanceEvidence: [] }
    ];
    const result = await new AgentOrchestrator({
      model: { async respond() { return decisions.shift(); } },
      executor: new ToolExecutor({ root })
    }).run(taskObjective);

    assert.equal(result.status, "completed");
    assert.equal(result.verification.complete, true);
    assert.equal(result.verification.criteria.at(-1).id, "READ-ONLY-NUMBERED-COVERAGE");
    assert.equal(result.verification.criteria.at(-1).status, "passed");
    assert.deepEqual(result.task.actions.filter(action => action.type === "tool").map(action => action.arguments.path), ["src/agent/agent-runtime.js"]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("strict file-scope guard blocks a different filename before reading it", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-file-scope-guard-"));
  try {
    await fs.writeFile(path.join(root, "README.md"), "Allowed content.\n");
    await fs.writeFile(path.join(root, "package.json"), "Forbidden content.\n");
    const request = "Read README.md. Do not inspect any other files. Do not modify files. Do not run commands.";
    const taskObjective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Read only README.md.",
      requirements: ["Read README.md"],
      constraints: ["Do not inspect any other files", "Do not run commands"],
      exclusions: [],
      ambiguities: [],
      acceptanceCriteria: [{
        id: "AC-1",
        description: "README.md is read.",
        verification: "Quote an exact line from the README."
      }]
    });
    const decisions = [
      { type: "tool_call", tool: "read_file", arguments: { path: "package.json" } },
      { type: "tool_call", tool: "read_file", arguments: { path: "README.md" } },
      { type: "final", summary: "The README contains the allowed content.", acceptanceEvidence: [
        { criterionId: "AC-1", status: "passed", evidence: "Allowed content." }
      ] }
    ];
    const menus = [];
    const model = { async respond({ tools }) { menus.push(tools.map(item => item.name)); return decisions.shift(); } };
    const result = await new AgentOrchestrator({ model, executor: new ToolExecutor({ root }) }).run(taskObjective);
    assert.equal(result.status, "completed");
    assert.deepEqual(menus.slice(0, 2), [["read_file"], ["read_file"]]);
    assert.deepEqual(menus[2], []);
    assert.ok(result.task.observations.some(item => item.type === "scope_violation"));
    assert.equal(result.task.observations.some(item => item.type === "tool_result" && JSON.stringify(item.result).includes("Forbidden content.")), false);
    assert.deepEqual(result.task.actions.filter(action => action.type === "tool").map(action => action.arguments.path), ["README.md"]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("broad read-only tasks stop offering tools after a bounded set of relevant reads", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-readonly-budget-"));
  try {
    for (let index = 1; index <= 8; index += 1) {
      await fs.writeFile(path.join(root, "source-" + index + ".js"), "const marker = \"inspection-marker-" + index + "\";\\n");
    }
    const request = "Inspect the project and explain its source structure. Do not modify any files. Do not run commands or tests.";
    const taskObjective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Inspect relevant source files and explain the project structure without changes.",
      requirements: ["Inspect relevant source files", "Explain project structure"],
      constraints: ["Read-only", "Do not modify files", "Do not run commands or tests"],
      exclusions: ["Do not stage proposals", "Do not run tests or shell commands"],
      ambiguities: [],
      acceptanceCriteria: [
        { id: "AC-READ", description: "The explanation is grounded in source-file observations.", verification: "Quote an exact marker returned by read_file." },
        { id: "AC-NOWRITE", description: "No files are modified during the read-only explanation.", verification: "Cite the system read-only file audit." },
        { id: "AC-NOCOMMAND", description: "No commands or tests are run.", verification: "Cite the system read-only command audit." }
      ]
    });
    const menus = [];
    let nextFile = 1;
    const model = {
      async respond({ tools }) {
        menus.push(tools.map(tool => tool.name));
        if (!tools.length) {
          return {
            type: "final",
            summary: "The inspected project contains source files.",
            acceptanceEvidence: [{ criterionId: "AC-READ", status: "passed", evidence: "inspection-marker-1" }]
          };
        }
        return { type: "tool_call", tool: "read_file", arguments: { path: "source-" + nextFile++ + ".js" } };
      }
    };
    const result = await new AgentOrchestrator({ model, executor: new ToolExecutor({ root }) }).run(taskObjective);
    assert.equal(result.status, "completed");
    assert.equal(result.task.iteration, 7);
    assert.equal(result.task.actions.filter(action => action.type === "tool" && action.tool === "read_file").length, 6);
    assert.deepEqual(menus.at(-1), []);
    assert.equal(result.verification.criteria.find(item => item.id === "AC-NOWRITE").status, "passed");
    assert.equal(result.verification.criteria.find(item => item.id === "AC-NOCOMMAND").status, "passed");
    assert.equal(result.task.actions.some(action => action.tool === "run_tests"), false);
    assert.equal(result.proposal, null);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("single-file read-only verification rejects an incorrect paragraph count and an omitted limitation", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-readonly-paragraph-fail-"));
  try {
    const readme = [
      "# LocalCoder",
      "A local-first desktop coding agent built around locally hosted language models.",
      "",
      "## Important limitations",
      "Full parser-based symbol resolution and dependency graphs remain incomplete."
    ].join("\n");
    await fs.writeFile(path.join(root, "README.md"), readme);
    const request = "Read README.md. Do not inspect any other files. Explain in exactly 2 paragraphs what LocalCoder does and identify at least one current limitation. Do not modify files and do not run commands or tests.";
    const objective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Read README.md and provide exactly two paragraphs including one documented limitation.",
      requirements: ["Explain LocalCoder", "Identify at least one current limitation", "Use exactly two paragraphs"],
      constraints: ["Read only README.md", "Do not modify files", "Do not run commands or tests"],
      exclusions: ["Do not inspect any other files"],
      ambiguities: [],
      acceptanceCriteria: [
        { id: "AC-PARAGRAPHS", description: "The explanation contains exactly two paragraphs.", verification: "Count the answer's paragraphs." },
        { id: "AC-LIMITATION", description: "The second paragraph of the response identifies at least one limitation documented in README.md.", verification: "Count the answer's paragraphs and match the limitation to the source limitations section." }
      ]
    });
    const oneParagraph = "LocalCoder is a local-first desktop coding agent built around locally hosted language models and provides a coding workflow. One limitation is that the desktop coding workspace needs improvement.";
    let initialGuidanceSeen = false;
    let correctionInstruction = "";
    const model = {
      async respond({ tools, messages }) {
        if (tools.length) return { type: "tool_call", tool: "read_file", arguments: { path: "README.md" } };
        const latest = JSON.parse(messages.at(-1).content);
        if (latest.requiredResponseFormat) {
          initialGuidanceSeen = true;
          assert.equal(latest.requiredResponseFormat.exactParagraphCount, 2);
          assert.match(latest.instruction, /exactly 2 paragraphs/i);
          assert.match(latest.instruction, /blank line/i);
          assert.match(latest.limitationSourceExcerpts.join(" "), /parser-based symbol resolution/i);
        } else if (latest.verificationFeedback) {
          correctionInstruction = latest.instruction;
        }
        return { type: "final", summary: oneParagraph, acceptanceEvidence: [] };
      }
    };
    const result = await new AgentOrchestrator({ model, executor: new ToolExecutor({ root }) }).run(objective);
    assert.equal(result.status, "partially_completed");
    assert.equal(initialGuidanceSeen, true);
    assert.match(correctionInstruction, /exactly 2 paragraphs/i);
    assert.match(correctionInstruction, /specific source-backed limitation/i);
    assert.equal(result.verification.criteria.find(item => item.id === "AC-PARAGRAPHS").status, "unverified");
    assert.equal(result.verification.criteria.find(item => item.id === "AC-LIMITATION").status, "unverified");
    const check = result.task.observations.find(item => item.tool === "scoped_read_only_finalization_check").result;
    assert.equal(check.requestedParagraphCount, 2);
    assert.equal(check.paragraphCount, 1);
    assert.equal(check.paragraphCountPassed, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("single-file read-only verification accepts two paragraphs with a source-backed limitation", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-readonly-paragraph-pass-"));
  try {
    const readme = [
      "# LocalCoder",
      "A local-first desktop coding agent built around locally hosted language models.",
      "",
      "## Important limitations",
      "Full parser-based symbol resolution and dependency graphs remain incomplete."
    ].join("\n");
    await fs.writeFile(path.join(root, "README.md"), readme);
    const request = "Read README.md. Do not inspect any other files. Explain in exactly 2 paragraphs what LocalCoder does and identify at least one current limitation. Do not modify files and do not run commands or tests.";
    const objective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Read README.md and provide exactly two paragraphs including one documented limitation.",
      requirements: ["Explain LocalCoder", "Identify at least one current limitation", "Use exactly two paragraphs"],
      constraints: ["Read only README.md", "Do not modify files", "Do not run commands or tests"],
      exclusions: ["Do not inspect any other files"],
      ambiguities: [],
      acceptanceCriteria: [
        { id: "AC-PARAGRAPHS", description: "The explanation contains exactly two paragraphs.", verification: "Count the answer's paragraphs." },
        { id: "AC-LIMITATION", description: "The second paragraph of the response identifies at least one limitation documented in README.md.", verification: "Count the answer's paragraphs and match the limitation to the source limitations section." },
        { id: "AC-SOURCE", description: "The explanation is grounded in actual README.md source content.", verification: "Every sentence has meaningful source overlap." }
      ]
    });
    const twoParagraphs = [
      "LocalCoder is a local-first desktop coding agent built around locally hosted language models.",
      "One documented limitation is that full parser-based symbol resolution and dependency graphs remain incomplete."
    ].join("\n\n");
    let guidanceSeen = false;
    const model = {
      async respond({ tools, messages }) {
        if (tools.length) return { type: "tool_call", tool: "read_file", arguments: { path: "README.md" } };
        const guidance = JSON.parse(messages.at(-1).content);
        assert.equal(guidance.requiredResponseFormat.exactParagraphCount, 2);
        assert.match(guidance.instruction, /exactly 2 paragraphs/i);
        assert.match(guidance.instruction, /specific.*limitation/i);
        guidanceSeen = true;
        return { type: "final", summary: twoParagraphs, acceptanceEvidence: [] };
      }
    };
    const result = await new AgentOrchestrator({ model, executor: new ToolExecutor({ root }) }).run(objective);
    assert.equal(result.status, "completed");
    assert.equal(guidanceSeen, true);
    assert.equal(result.verification.complete, true);
    assert.equal(result.verification.criteria.find(item => item.id === "AC-PARAGRAPHS").status, "passed");
    assert.equal(result.verification.criteria.find(item => item.id === "AC-LIMITATION").status, "passed");
    assert.equal(result.verification.criteria.find(item => item.id === "AC-SOURCE").status, "passed");
    const check = result.task.observations.find(item => item.tool === "scoped_read_only_finalization_check").result;
    assert.equal(check.requestedParagraphCount, 2);
    assert.equal(check.paragraphCount, 2);
    assert.equal(check.paragraphCountPassed, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


test("code method explanations require an exact inline excerpt from the requested file", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-code-quote-"));
  try {
    const source = [
      "class AgentRuntime {",
      "  async run(request, options = {}) {",
      "    const draft = createObjectiveDraft(request);",
      "    return draft;",
      "  }",
      "}"
    ].join("\n");
    await fs.mkdir(path.join(root, "src", "agent"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "agent", "agent-runtime.js"), source);
    const request = "Read only src/agent/agent-runtime.js and explain how AgentRuntime.run works. Do not inspect other files.";
    const objective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Explain AgentRuntime.run using the requested source file.",
      requirements: ["Explain the method's behavior"],
      constraints: ["Read only the named file"],
      exclusions: ["Do not inspect other files"],
      ambiguities: [],
      acceptanceCriteria: [{
        id: "AC-RUN",
        description: "The explanation accurately describes the AgentRuntime.run method.",
        verification: "Use exact evidence from the source implementation."
      }]
    });
    const noQuoteModel = {
      async respond({ tools }) {
        if (tools.length) return { type: "tool_call", tool: "read_file", arguments: { path: "src/agent/agent-runtime.js" } };
        return { type: "final", summary: "AgentRuntime.run receives a request and creates an objective draft.", acceptanceEvidence: [] };
      }
    };
    const noQuote = await new AgentOrchestrator({ model: noQuoteModel, executor: new ToolExecutor({ root }) }).run(objective);
    assert.equal(noQuote.status, "partially_completed");
    assert.equal(noQuote.verification.criteria.find(item => item.id === "READ-ONLY-EXACT-SOURCE-QUOTE").status, "unverified");

    const quoteModel = {
      async respond({ tools }) {
        if (tools.length) return { type: "tool_call", tool: "read_file", arguments: { path: "src/agent/agent-runtime.js" } };
        const tick = String.fromCharCode(96);
        return {
          type: "final",
          summary: "AgentRuntime.run is declared as " + tick + "async run(request, options = {}) {" + tick + " and creates the draft with " + tick + "createObjectiveDraft(request)" + tick + ".",
          acceptanceEvidence: []
        };
      }
    };
    const withQuote = await new AgentOrchestrator({ model: quoteModel, executor: new ToolExecutor({ root }) }).run(objective);
    assert.equal(withQuote.status, "completed");
    assert.equal(withQuote.verification.criteria.find(item => item.id === "READ-ONLY-EXACT-SOURCE-QUOTE").status, "passed");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
