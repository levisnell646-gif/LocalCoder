const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createObjectiveDraft, establishObjective, assertObjectivePreserved } = require("../src/agent/objective-engine");
const { createInitialPlan, validatePlan } = require("../src/agent/planner");
const { TaskState } = require("../src/agent/task-state");
const { validateModelDecision, AgentOrchestrator, verifyAcceptanceEvidence, requestRequiresCodeProposal, MAX_ITERATIONS, HARD_MAX_ITERATIONS, resolveMaxIterations } = require("../src/agent/orchestrator");
const { ToolExecutor } = require("../src/agent/tool-executor");
const { TaskStore } = require("../src/agent/task-store");

function objective() {
  return establishObjective(createObjectiveDraft("Add a greeting helper and tests."), {
    canonicalObjective: "Add a greeting helper with tests.",
    requirements: ["Export a greeting helper", "Add tests"],
    constraints: ["Use existing project conventions"],
    exclusions: [],
    ambiguities: [],
    acceptanceCriteria: [
      { id: "AC-1", description: "A greeting helper is exported.", verification: "Read the exported module and run its tests." },
      { id: "AC-2", description: "Tests cover normal and empty input.", verification: "Inspect and run the test cases." }
    ]
  });
}

test("long-running task budget is configurable and bounded", () => {
  assert.equal(MAX_ITERATIONS, 32);
  assert.equal(resolveMaxIterations("48"), 48);
  assert.equal(resolveMaxIterations("9999"), HARD_MAX_ITERATIONS);
  assert.equal(resolveMaxIterations("invalid"), 32);
});

test("objective draft preserves exact original request", () => {
  const request = "  Add a helper.\nDo not change other files.  ";
  const draft = createObjectiveDraft(request);
  assert.equal(draft.originalRequest, request);
  assert.equal(draft.canonicalObjective, null);
});

test("objective establishment requires unique criteria and verification methods", () => {
  const draft = createObjectiveDraft("Add feature");
  assert.throws(() => establishObjective(draft, { canonicalObjective: "Add feature", acceptanceCriteria: [{ id: "AC-1", description: "Works" }] }), /verification method/);
  const established = objective();
  assert.equal(assertObjectivePreserved(established), true);
  assert.equal(established.acceptanceCriteria.length, 2);
});

test("objective establishment normalizes empty-string list fields from local models", () => {
  const draft = createObjectiveDraft("Create a new documentation file.");
  const established = establishObjective(draft, {
    canonicalObjective: "Create a new documentation file.",
    requirements: "",
    constraints: [],
    exclusions: "",
    ambiguities: "",
    acceptanceCriteria: [{
      id: "AC-1",
      description: "A new documentation proposal is staged.",
      verification: "Inspect the staged proposal."
    }]
  });
  assert.deepEqual(established.requirements, []);
  assert.deepEqual(established.exclusions, []);
  assert.deepEqual(established.ambiguities, []);
  assert.equal(established.status, "ready");
});

test("objective establishment treats explicit no-ambiguity phrases as empty lists", () => {
  const draft = createObjectiveDraft("Fix the reported bug.");
  const established = establishObjective(draft, {
    canonicalObjective: "Fix the reported bug.", requirements: ["Fix the bug"], constraints: "none",
    exclusions: "none", ambiguities: "No ambiguities", acceptanceCriteria: [{ id: "AC-1", description: "Bug is fixed", verification: "Run the existing test" }]
  });
  assert.deepEqual(established.constraints, []);
  assert.deepEqual(established.exclusions, []);
  assert.deepEqual(established.ambiguities, []);
});

test("planner validates dependencies and rejects cycles", () => {
  const task = objective();
  const plan = createInitialPlan(task);
  assert.equal(validatePlan(plan, task).length, 4);
  const cyclic = plan.map(item => ({ ...item, dependsOn: [...item.dependsOn] }));
  cyclic[0].dependsOn = [cyclic[1].id];
  assert.throws(() => validatePlan(cyclic, task), /cycle/);
});

test("task state records actions and refuses invalid transitions", () => {
  const state = new TaskState(objective());
  state.recordAction({ tool: "read_file", success: true });
  assert.equal(state.snapshot().actions.length, 1);
  assert.throws(() => state.transition("made_up"));
  state.cancel();
  assert.throws(() => state.transition("investigating"));
});

test("model protocol rejects unknown tools and malformed final responses", () => {
  assert.throws(() => validateModelDecision({ type: "tool_call", tool: "delete_everything", arguments: {} }), /unknown tool/);
  assert.throws(() => validateModelDecision({ type: "final", summary: "done", acceptanceEvidence: "bad" }), /array/);
  assert.equal(validateModelDecision({ type: "tool_call", tool: "read_file", arguments: { path: "a.js" } }).tool, "read_file");
  assert.throws(() => validateModelDecision(
    { type: "tool_call", tool: "list_authorized_folders", arguments: {} },
    [{ name: "read_file" }]
  ), /not available for this task/);
});

test("orchestrator completes a tool loop and returns an approval-gated proposal", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-runtime-"));
  try {
    await fs.writeFile(path.join(root, "index.js"), "module.exports = 1;\n");
    const stateHolder = { testResults: [], recordAction() {}, recordObservation() {}, recordError() {} };
    const executor = new ToolExecutor({ root, taskState: stateHolder });
    const decisions = [
      { type: "tool_call", tool: "read_file", arguments: { path: "index.js" } },
      { type: "tool_call", tool: "propose_changes", arguments: { summary: "Add greeting helper and tests", changes: [
        { path: "greeting.js", content: `function greet(name = '') { return 'Hello, ' + name + '!'; }\nmodule.exports = greet;\n` },
        { path: "greeting.test.js", content: `const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst greet = require('./greeting');\ntest('normal input', () => assert.equal(greet('A'), 'Hello, A!'));\ntest('empty input', () => assert.equal(greet(''), 'Hello, !'));\n` }
      ] } },
      { type: "final", summary: "The greeting helper and tests are prepared for review.", acceptanceEvidence: [
        { criterionId: "AC-1", status: "passed", evidence: "module.exports = greet;" },
        { criterionId: "AC-2", status: "passed", evidence: "assert.equal(greet(''), 'Hello, !')" }
      ] }
    ];
    const toolMenus = [];
    const model = { async respond({ tools }) { toolMenus.push(tools.map(tool => tool.name)); return decisions.shift(); } };
    const orchestrator = new AgentOrchestrator({ model, executor });
    const result = await orchestrator.run(objective());
    assert.deepEqual(toolMenus[2], [], "after staging, the model must finalize without further exploration tools");
    assert.equal(result.status, "awaiting_approval");
    assert.equal(result.verification.complete, true);
    assert.equal(result.proposal.changes[0].path, "greeting.js");
    assert.equal(await fs.readFile(path.join(root, "index.js"), "utf8"), "module.exports = 1;\n");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("reading every explicitly named task file switches the model directly to proposal tools", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-explicit-file-handoff-"));
  try {
    const request = "Read math.js and math.test.js, explain the cause, then propose the smallest fix. Do not change the test.";
    const taskObjective = establishObjective(createObjectiveDraft(request), {
      canonicalObjective: "Inspect the two named math files and propose a minimal fix.",
      requirements: ["Read math.js", "Read math.test.js", "Explain the subtraction bug", "Propose a fix only to math.js"],
      constraints: ["Do not change math.test.js"],
      exclusions: [],
      ambiguities: [],
      acceptanceCriteria: [
        { id: "AC-CAUSE", description: "The cause is explained using the current math.js implementation.", verification: "Quote the subtraction expression from read_file output." },
        { id: "AC-FIX", description: "The proposal changes math.js to add the two inputs.", verification: "Quote the addition expression from the staged proposal." }
      ]
    });
    await fs.writeFile(path.join(root, "math.js"), "function add(a, b) { return a - b; }\nmodule.exports = { add };\n");
    await fs.writeFile(path.join(root, "math.test.js"), "test('adds numbers', () => assert.strictEqual(add(2, 3), 5));\n");
    const after = "function add(a, b) { return a + b; }\nmodule.exports = { add };\n";
    const decisions = [
      { type: "tool_call", tool: "read_file", arguments: { path: "math.js" } },
      { type: "tool_call", tool: "read_file", arguments: { path: "math.test.js" } },
      { type: "tool_call", tool: "propose_changes", arguments: { summary: "Fix addition in math.js without changing the test.", changes: [{ path: "math.js", content: after }] } },
      { type: "final", summary: "math.js subtracts the inputs, so the test receives -1 instead of 5. The proposed fix changes subtraction to addition and leaves the test unchanged.", acceptanceEvidence: [
        { criterionId: "AC-CAUSE", status: "passed", evidence: "return a - b;" },
        { criterionId: "AC-FIX", status: "passed", evidence: "function add(a, b) { return a + b; }" }
      ] }
    ];
    const menus = [];
    const executor = new ToolExecutor({ root });
    const model = { async respond({ tools }) { menus.push(tools.map(tool => tool.name)); return decisions.shift(); } };
    const result = await new AgentOrchestrator({ model, executor }).run(taskObjective);
    assert.deepEqual(menus[2].sort(), ["propose_changes", "propose_edits"]);
    assert.deepEqual(menus[3], []);
    assert.equal(result.status, "awaiting_approval");
    assert.equal(result.verification.complete, true);
    assert.equal(result.proposal.changes.length, 1);
    assert.equal(result.proposal.changes[0].path, "math.js");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a staged proposal leaves only one optional disposable-copy validation tool", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-post-proposal-tools-"));
  try {
    const executor = new ToolExecutor({ root, commandApproval: true });
    const content = "module.exports = greet;";
    const testContent = "assert.equal(greet(''), 'Hello, !');";
    const decisions = [
      {
        type: "tool_call",
        tool: "propose_changes",
        arguments: { summary: "Stage the helper.", changes: [
          { path: "greeting.js", content },
          { path: "greeting.test.js", content: testContent }
        ] }
      },
      {
        type: "final",
        summary: "The proposal is staged for review.",
        acceptanceEvidence: [
          { criterionId: "AC-1", status: "passed", evidence: content },
          { criterionId: "AC-2", status: "passed", evidence: testContent }
        ]
      }
    ];
    const menus = [];
    const model = { async respond({ tools }) { menus.push(tools.map(tool => tool.name)); return decisions.shift(); } };
    const result = await new AgentOrchestrator({ model, executor }).run(objective());
    assert.deepEqual(menus[1], ["validate_proposal"]);
    assert.equal(result.status, "awaiting_approval");
    assert.equal(result.proposal.changes[0].content, content);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("orchestrator preserves the first staged proposal when the model tries to replace it", async () => {
  const taskObjective = objective();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-proposal-preserve-"));
  try {
    const executor = new ToolExecutor({ root });
    const firstGreeting = "module.exports = greet;";
    const firstTest = "assert.equal(greet(''), 'Hello, !');";
    const decisions = [
      {
        type: "tool_call",
        tool: "propose_changes",
        arguments: {
          summary: "Stage the requested greeting implementation.",
          changes: [
            { path: "greeting.js", content: firstGreeting },
            { path: "greeting.test.js", content: firstTest }
          ]
        }
      },
      {
        type: "tool_call",
        tool: "propose_changes",
        arguments: {
          summary: "Attempt to replace the original proposal.",
          changes: [{ path: "greeting.js", content: "module.exports = wrong;" }]
        }
      },
      {
        type: "final",
        summary: "The first staged proposal is ready for review.",
        acceptanceEvidence: [
          { criterionId: "AC-1", status: "passed", evidence: firstGreeting },
          { criterionId: "AC-2", status: "passed", evidence: firstTest }
        ]
      }
    ];
    let calls = 0;
    const orchestrator = new AgentOrchestrator({
      model: { async respond() { calls += 1; return decisions.shift(); } },
      executor
    });
    const result = await orchestrator.run(taskObjective);
    assert.equal(result.status, "awaiting_approval");
    assert.equal(calls, 3);
    assert.equal(result.proposal.changes.find(item => item.path === "greeting.js").content, firstGreeting);
    assert.ok(result.task.actions.some(item => item.type === "blocked_tool" && item.tool === "propose_changes"));
    assert.equal(result.verification.complete, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a staged proposal remains available for review when the model stalls afterward", async () => {
  const taskObjective = objective();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-proposal-stall-"));
  try {
    const originalContent = "# Proposed feature\\n\\nA clear implementation proposal.\\n";
    const decisions = [
      {
        type: "tool_call",
        tool: "propose_changes",
        arguments: { summary: "Stage the requested feature.", changes: [{ path: "docs/feature.md", content: originalContent }] }
      },
      { type: "tool_call", tool: "propose_changes", arguments: { summary: "Repeat a proposal after it has already been staged.", changes: [{ path: "docs/feature.md", content: "# Replacement" }] } },
      { type: "tool_call", tool: "propose_changes", arguments: { summary: "Repeat the unavailable proposal tool.", changes: [{ path: "docs/feature.md", content: "# Another replacement" }] } }
    ];
    const executor = new ToolExecutor({ root });
    const orchestrator = new AgentOrchestrator({ model: { async respond() { return decisions.shift(); } }, executor });
    const result = await orchestrator.run(taskObjective);
    assert.equal(result.status, "awaiting_approval");
    assert.equal(result.task.status, "awaiting_approval");
    assert.equal(result.proposal.changes[0].content, originalContent);
    assert.equal(result.verification.complete, false);
    assert.equal(result.verification.criteria.every(item => item.status === "unverified"), true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("orchestrator continues after a premature final response with unverified criteria", async () => {
  const taskObjective = objective();
  const decisions = [
    {
      type: "final",
      summary: "I have only listed the project files.",
      acceptanceEvidence: taskObjective.acceptanceCriteria.map(item => ({
        criterionId: item.id, status: "unverified", evidence: "Not inspected."
      }))
    },
    { type: "tool_call", tool: "read_file", arguments: { path: "src/greeting.js" } },
    {
      type: "tool_call",
      tool: "propose_changes",
      arguments: {
        summary: "Add greeting helper",
        changes: [{ path: "greeting.js", content: "module.exports = greet;" }]
      }
    },
    {
      type: "final",
      summary: "The requested greeting helper and tests are verified.",
      acceptanceEvidence: [
        { criterionId: "AC-1", status: "passed", evidence: "module.exports = greet;" },
        { criterionId: "AC-2", status: "passed", evidence: "assert.equal(greet('A'), 'Hello, A!')" }
      ]
    }
  ];
  const executor = {
    proposal: null,
    async execute(tool, args) {
      if (tool === "read_file") {
        assert.equal(args.path, "src/greeting.js");
        const result = { content: "module.exports = greet;\\nassert.equal(greet('A'), 'Hello, A!');" };
        this.taskState.recordObservation({ type: "tool_result", tool, result });
        return result;
      }
      assert.equal(tool, "propose_changes");
      this.proposal = { summary: args.summary, changes: args.changes };
      this.taskState.recordObservation({ type: "proposal_staged", files: [{ path: "greeting.js", contentExcerpt: args.changes[0].content }] });
      return { staged: true };
    }
  };
  let calls = 0;
  const orchestrator = new AgentOrchestrator({
    model: { async respond() { calls += 1; return decisions.shift(); } },
    executor
  });
  const result = await orchestrator.run(taskObjective);
  assert.ok(calls >= 3);
  assert.equal(result.status, "awaiting_approval");
  assert.ok(result.task.observations.some(item => item.type === "verification_feedback"));
});

test("coding requests require a staged proposal before completion", () => {
  const coding = objective();
  assert.equal(requestRequiresCodeProposal(coding), true);
  const evidence = [
    { criterionId: "AC-1", status: "passed", evidence: "File inspected" },
    { criterionId: "AC-2", status: "passed", evidence: "Tests passed" }
  ];
  const observations = [{ type: "tool_result", result: { content: "File inspected Tests passed" } }];
  const withoutProposal = verifyAcceptanceEvidence(coding, evidence, [], observations, {
    proposalRequired: true, proposalPresent: false
  });
  assert.equal(withoutProposal.complete, false);
  assert.equal(withoutProposal.missingProposal, true);
  const withProposal = verifyAcceptanceEvidence(coding, evidence, [], observations, {
    proposalRequired: true, proposalPresent: true
  });
  assert.equal(withProposal.complete, true);
});

test("orchestrator never reports a coding task complete without a proposal", async () => {
  const taskObjective = objective();
  const prematureFinal = {
    type: "final",
    summary: "The requested implementation is complete.",
    acceptanceEvidence: [
      { criterionId: "AC-1", status: "passed", evidence: "module.exports = greet;" },
      { criterionId: "AC-2", status: "passed", evidence: "assert.equal(greet('A'), 'Hello, A!')" }
    ]
  };
  const decisions = [
    { type: "tool_call", tool: "read_file", arguments: { path: "src/greeting.js" } },
    prematureFinal,
    prematureFinal
  ];
  const executor = {
    proposal: null,
    async execute(tool, args) {
      assert.equal(tool, "read_file");
      assert.equal(args.path, "src/greeting.js");
      const result = { content: "module.exports = greet;\\nassert.equal(greet('A'), 'Hello, A!')" };
      this.taskState.recordObservation({ type: "tool_result", tool, result });
      return result;
    }
  };
  const orchestrator = new AgentOrchestrator({
    model: { async respond() { return decisions.shift(); } },
    executor
  });
  const result = await orchestrator.run(taskObjective);
  assert.equal(result.status, "partially_completed");
  assert.equal(result.verification.missingProposal, true);
  assert.equal(result.verification.complete, false);
  assert.equal(result.proposal, null);
});

test("a successful root listing is removed from the next model tool menu", async () => {
  const taskObjective = objective();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-tool-menu-"));
  try {
    await fs.writeFile(path.join(root, "sample.js"), "module.exports = 1;\n");
    const toolMenus = [];
    const decisions = [
      { type: "tool_call", tool: "list_files", arguments: { path: "." } },
      {
        type: "final",
        summary: "The workspace was listed; remaining work is unverified.",
        acceptanceEvidence: taskObjective.acceptanceCriteria.map(item => ({
          criterionId: item.id, status: "unverified", evidence: "Not verified."
        }))
      },
      {
        type: "final",
        summary: "The workspace was listed; remaining work is unverified.",
        acceptanceEvidence: taskObjective.acceptanceCriteria.map(item => ({
          criterionId: item.id, status: "unverified", evidence: "Not verified."
        }))
      }
    ];
    const orchestrator = new AgentOrchestrator({
      model: { async respond({ tools }) { toolMenus.push(tools.map(item => item.name)); return decisions.shift(); } },
      executor: new ToolExecutor({ root })
    });
    const result = await orchestrator.run(taskObjective);
    assert.equal(result.status, "partially_completed");
    assert.ok(toolMenus[0].includes("list_files"));
    assert.ok(!toolMenus[0].includes("list_authorized_folders"));
    assert.ok(!toolMenus[1].includes("list_files"));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("orchestrator continues after the model repeats an unavailable tool following compact recovery", async () => {
  const taskObjective = objective();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-repeat-recovery-"));
  try {
    await fs.writeFile(path.join(root, "sample.js"), "module.exports = 1;\n");
    const decisions = [
      { type: "tool_call", tool: "list_files", arguments: { path: "." } },
      { type: "tool_call", tool: "list_files", arguments: { path: "." } },
      { type: "tool_call", tool: "list_files", arguments: { path: "." } },
      { type: "tool_call", tool: "list_files", arguments: { path: "." } },
      { type: "tool_call", tool: "read_file", arguments: { path: "sample.js" } },
      {
        type: "tool_call",
        tool: "propose_changes",
        arguments: {
          summary: "Add a greeting helper and tests.",
          changes: [
            { path: "greeting.js", content: 'function greet(name = "") { return "Hello, " + name + "!"; }\nmodule.exports = greet;\n' },
            { path: "greeting.test.js", content: "const assert = require('node:assert/strict');\nconst greet = require('./greeting');\nassert.equal(greet(''), 'Hello, !');\n" }
          ]
        }
      },
      {
        type: "final",
        summary: "The greeting helper and tests are staged.",
        acceptanceEvidence: [
          { criterionId: "AC-1", status: "passed", evidence: "module.exports = greet;" },
          { criterionId: "AC-2", status: "passed", evidence: "assert.equal(greet(''), 'Hello, !');" }
        ]
      }
    ];
    const snapshots = [];
    let calls = 0;
    const orchestrator = new AgentOrchestrator({
      model: {
        async respond({ messages, tools }) {
          calls += 1;
          snapshots.push({ messages: structuredClone(messages), tools: tools.map(item => item.name) });
          return decisions.shift();
        }
      },
      executor: new ToolExecutor({ root })
    });
    const result = await orchestrator.run(taskObjective);
    assert.equal(calls, 7);
    assert.equal(result.status, "awaiting_approval");
    assert.equal(result.verification.complete, true);
    assert.ok(result.proposal?.changes?.some(item => item.path === "greeting.js"));
    assert.equal(result.task.observations.filter(item => item.type === "recovery_context_reset").length, 2);
    assert.equal(result.task.actions.filter(item => item.type === "blocked_tool").length, 3);
    const recoveryPayload = JSON.parse(snapshots[3].messages[0].content);
    assert.equal(recoveryPayload.recoveryMode, "compact_after_repeated_tool_call");
    assert.ok(recoveryPayload.completedToolResults.some(item => item.tool === "list_files"));
    assert.ok(recoveryPayload.suppressedTools.includes("list_files"));
    assert.ok(!snapshots[3].tools.includes("list_files"));
    assert.ok(!snapshots[3].tools.includes("list_authorized_folders"));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("orchestrator suppresses an identical read action but continues with a different proposal tool", async () => {
  const taskObjective = objective();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-repeat-read-suppression-"));
  try {
    await fs.writeFile(path.join(root, "sample.js"), "module.exports = 1;\n");
    const decisions = [
      { type: "tool_call", tool: "read_file", arguments: { path: "sample.js" } },
      { type: "tool_call", tool: "read_file", arguments: { path: "sample.js" } },
      { type: "tool_call", tool: "read_file", arguments: { path: "sample.js" } },
      { type: "tool_call", tool: "read_file", arguments: { path: "sample.js" } },
      {
        type: "tool_call",
        tool: "propose_changes",
        arguments: {
          summary: "Add a greeting helper and tests.",
          changes: [
            { path: "greeting.js", content: "module.exports = function greet() { return 'Hello'; };\n" },
            { path: "greeting.test.js", content: "assert.equal(require('./greeting')(), 'Hello');\n" }
          ]
        }
      },
      {
        type: "final",
        summary: "The proposal is staged.",
        acceptanceEvidence: [
          { criterionId: "AC-1", status: "passed", evidence: "module.exports = function greet()" },
          { criterionId: "AC-2", status: "passed", evidence: "assert.equal(require('./greeting')(), 'Hello');" }
        ]
      }
    ];
    const menus = [];
    let calls = 0;
    const orchestrator = new AgentOrchestrator({
      model: {
        async respond({ tools }) {
          calls += 1;
          menus.push(tools.map(item => item.name));
          return decisions.shift();
        }
      },
      executor: new ToolExecutor({ root })
    });
    const result = await orchestrator.run(taskObjective);
    assert.equal(calls, 6);
    assert.equal(result.status, "awaiting_approval");
    assert.ok(result.proposal?.changes?.some(item => item.path === "greeting.js"));
    assert.ok(result.task.observations.some(item => item.type === "tool_suppressed" && item.tool === "read_file"));
    assert.ok(!menus[3].includes("read_file"));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("orchestrator forces a proposal-only turn after a bounded investigation loop", async () => {
  const taskObjective = objective();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-investigation-budget-"));
  try {
    const files = ["a.js", "b.js", "c.js", "d.js", "e.js", "f.js", "g.js", "h.js"];
    for (const file of files) await fs.writeFile(path.join(root, file), "module.exports = 1;\n");
    const decisions = [
      ...files.map(file => ({ type: "tool_call", tool: "read_file", arguments: { path: file } })),
      {
        type: "tool_call",
        tool: "propose_changes",
        arguments: {
          summary: "Add a greeting helper and tests.",
          changes: [
            { path: "greeting.js", content: 'function greet(name = "") { return "Hello, " + name + "!"; }\nmodule.exports = greet;\n' },
            { path: "greeting.test.js", content: "const assert = require('node:assert/strict');\nconst greet = require('./greeting');\nassert.equal(greet(''), 'Hello, !');\n" }
          ]
        }
      },
      {
        type: "final",
        summary: "The greeting helper and tests are staged.",
        acceptanceEvidence: [
          { criterionId: "AC-1", status: "passed", evidence: "module.exports = greet;" },
          { criterionId: "AC-2", status: "passed", evidence: "assert.equal(greet(''), 'Hello, !');" }
        ]
      }
    ];
    const snapshots = [];
    const orchestrator = new AgentOrchestrator({
      model: {
        async respond({ messages, tools }) {
          snapshots.push({ messages: structuredClone(messages), tools: tools.map(item => item.name) });
          return decisions.shift();
        }
      },
      executor: new ToolExecutor({ root })
    });
    const result = await orchestrator.run(taskObjective);
    assert.equal(snapshots.length, 10);
    assert.ok(snapshots.slice(0, 8).every(snapshot => snapshot.tools.includes("read_file")));
    assert.deepEqual([...snapshots[8].tools].sort(), ["propose_changes", "propose_edits"]);
    const nudge = JSON.parse(snapshots[8].messages.at(-1).content);
    assert.equal(nudge.investigationBudgetReached, true);
    assert.equal(nudge.actionsWithoutProposal, 8);
    const budgetObservation = result.task.observations.find(item => item.type === "investigation_budget_reached");
    assert.equal(budgetObservation.actions, 8);
    assert.equal(result.status, "awaiting_approval");
    assert.ok(result.proposal?.changes?.some(item => item.path === "greeting.js"));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("identical successful tool calls are blocked immediately but failed calls can retry", async () => {
  const taskObjective = objective();
  let reads = 0;
  let failFirst = true;
  const executor = {
    proposal: null,
    taskState: null,
    async execute(tool) {
      assert.equal(tool, "read_file");
      reads += 1;
      if (failFirst) {
        failFirst = false;
        throw new Error("Temporary read error.");
      }
      const result = { content: "Observed source line." };
      this.taskState.recordObservation({ type: "tool_result", tool, result });
      return result;
    }
  };
  const decisions = [
    { type: "tool_call", tool: "read_file", arguments: { path: "src/a.js" } },
    { type: "tool_call", tool: "read_file", arguments: { path: "src/a.js" } },
    { type: "tool_call", tool: "read_file", arguments: { path: "src/a.js" } },
    {
      type: "final",
      summary: "Inspection stopped with the remaining criterion unverified.",
      acceptanceEvidence: taskObjective.acceptanceCriteria.map(item => ({
        criterionId: item.id, status: "unverified", evidence: "Not verified."
      }))
    }
  ];
  const orchestrator = new AgentOrchestrator({
    model: { async respond() { return decisions.shift(); } },
    executor
  });
  const result = await orchestrator.run(taskObjective);
  assert.equal(reads, 2);
  assert.ok(result.task.actions.some(item => item.type === "blocked_tool" && item.tool === "read_file"));
});

test("read-only requests do not require a code proposal", () => {
  const readOnly = establishObjective(createObjectiveDraft("Explain how the objective engine works."), {
    canonicalObjective: "Explain the objective engine.",
    requirements: [], constraints: [], exclusions: [], ambiguities: [],
    acceptanceCriteria: [{ id: "AC-1", description: "Explain the objective engine.", verification: "Cite inspected source." }]
  });
  assert.equal(requestRequiresCodeProposal(readOnly), false);
});

test("acceptance verifier never marks missing evidence as passed", () => {
  const task = objective();
  const result = verifyAcceptanceEvidence(task, [{ criterionId: "AC-1", status: "passed", evidence: "File inspected" }], []);
  assert.equal(result.complete, false);
  assert.equal(result.criteria[1].status, "unverified");
});

test("read-only tasks hide write and command-execution tools", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-command-tool-visibility-"));
  try {
    const readOnly = establishObjective(createObjectiveDraft("Explain how sample.js works."), {
      canonicalObjective: "Explain how sample.js works.",
      requirements: [], constraints: ["Read-only"], exclusions: [], ambiguities: [],
      acceptanceCriteria: [{ id: "AC-1", description: "The explanation is grounded in inspected source.", verification: "Read sample.js." }]
    });
    const menus = [];
    const executor = new ToolExecutor({ root, commandApproval: false });
    const orchestrator = new AgentOrchestrator({
      executor,
      model: {
        async respond({ tools }) {
          menus.push(tools.map(tool => tool.name));
          return {
            type: "final",
            summary: "The source has not yet been inspected.",
            acceptanceEvidence: [{ criterionId: "AC-1", status: "unverified", evidence: "Not inspected." }]
          };
        }
      }
    });
    await orchestrator.run(readOnly);
    assert.ok(menus.length > 0);
    for (const menu of menus) {
      assert.ok(menu.includes("read_file"));
      assert.ok(!menu.includes("propose_changes"));
      assert.ok(!menu.includes("propose_edits"));
      assert.ok(!menu.includes("run_tests"));
      assert.ok(!menu.includes("run_project_script"));
      assert.ok(!menu.includes("validate_proposal"));
    }
    assert.equal(executor.isToolAvailable("run_tests"), false);
    assert.equal(executor.isToolAvailable("run_project_script"), false);
    assert.equal(executor.isToolAvailable("validate_proposal"), false);
    const approved = new ToolExecutor({ root, commandApproval: true });
    assert.equal(approved.isToolAvailable("run_tests"), true);
    assert.equal(approved.isToolAvailable("run_project_script"), true);
    assert.equal(approved.isToolAvailable("validate_proposal"), true);
    const callbackApproved = new ToolExecutor({ root, commandApproval: async () => true });
    assert.equal(callbackApproved.isToolAvailable("validate_proposal"), true);
    const autonomous = new ToolExecutor({ root, autonomous: true });
    assert.equal(autonomous.isToolAvailable("run_tests"), true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("tool executor prevents workspace traversal and requires test approval", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-tools-"));
  try {
    await fs.writeFile(path.join(root, "a.js"), "const value = 1;\n");
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    await fs.mkdir(path.join(root, "node_modules", "sample"), { recursive: true });
    await fs.writeFile(path.join(root, "node_modules", "sample", "package.json"), "{ }");
    const executor = new ToolExecutor({ root });
    await assert.rejects(executor.execute("read_file", { path: "../outside" }));
    await assert.rejects(executor.execute("read_file", { path: "node_modules/sample/package.json" }), /ignored dependency\/build directory node_modules/i);
    await assert.rejects(executor.execute("run_tests", { command: "npm test" }), /approval/);
    const found = await executor.execute("search_files", { query: "value" });
    assert.equal(found.matches.length, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("task store saves and reloads task snapshots", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-store-"));
  try {
    const store = new TaskStore(root);
    const snapshot = { id: "task-123", status: "investigating" };
    await store.save(snapshot);
    assert.deepEqual(await store.load("task-123"), snapshot);
    assert.deepEqual(await store.list(), ["task-123"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

const { extractSymbols, extractImports, isTestFile } = require("../src/agent/project-index");

test("project index extracts supported symbols and imports", () => {
  const symbols = extractSymbols("src/sample.js", "export class UserService {}\nexport function authenticate() {}");
  assert.deepEqual(symbols.map(item => item.name), ["UserService", "authenticate"]);
  const imports = extractImports("src/sample.js", 'const fs = require("node:fs");\nimport thing from "./thing.js";');
  assert.deepEqual(imports.map(item => item.source), ["node:fs", "./thing.js"]);
});

test("project index recognizes common test file layouts", () => {
  assert.equal(isTestFile("tests/auth.test.js"), true);
  assert.equal(isTestFile("src/test_auth.py"), true);
  assert.equal(isTestFile("src/auth.js"), false);
});

test("acceptance evidence must quote an observed tool result", () => {
  const task = objective();
  const observations = [{ type: "tool_result", result: { content: "export function greet() { return 'hello'; }" } }];
  const result = verifyAcceptanceEvidence(task, [
    { criterionId: "AC-1", status: "passed", evidence: "export function greet()" },
    { criterionId: "AC-2", status: "passed", evidence: "Tests all pass" }
  ], [], observations);
  assert.equal(result.criteria[0].status, "passed");
  assert.equal(result.criteria[1].status, "unverified");
  assert.equal(result.complete, false);
});


test("targeted edit proposals require exact matches and never write files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-edits-"));
  try {
    const target = path.join(root, "src");
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "app.js"), "const greeting = 'hello';\nmodule.exports = greeting;\n");
    const executor = new ToolExecutor({ root });
    const proposal = await executor.execute("propose_edits", {
      summary: "Correct the greeting constant.",
      changes: [{ path: "src/app.js", edits: [{ find: "hello", replace: "hi" }] }]
    });
    assert.equal(proposal.editMode, "targeted");
    assert.equal(proposal.stagedForHumanReview, true);
    assert.match(executor.proposal.changes[0].content, /'hi'/);
    assert.match(await fs.readFile(path.join(target, "app.js"), "utf8"), /'hello'/);
    await assert.rejects(executor.execute("propose_edits", {
      summary: "Ambiguous edit.",
      changes: [{ path: "src/app.js", edits: [{ find: "greeting", replace: "salutation" }] }]
    }), /expected 1 occurrence/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("proposal validation runs only in a disposable copy", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-validate-"));
  try {
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    await fs.mkdir(path.join(root, "tests"));
    await fs.writeFile(path.join(root, "tests", "sample.test.js"), "const test = require('node:test'); const assert = require('node:assert/strict'); test('sample', () => assert.equal(1 + 1, 2));\n");
    const executor = new ToolExecutor({ root, commandApproval: true });
    await executor.execute("propose_changes", { summary: "Add a test file", changes: [{ path: "new.txt", content: "staged" }] });
    const result = await executor.execute("validate_proposal", { command: "npm test" });
    assert.equal(result.workspaceCopy, true);
    assert.equal(result.osSandboxed, false);
    assert.match(result.warning, /current user's operating-system permissions/);
    assert.equal(result.realWorkspaceModified, false);
    await assert.rejects(fs.access(path.join(root, "new.txt")));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("successful repair validation supersedes an earlier failed attempt", () => {
  const task = objective();
  const result = verifyAcceptanceEvidence(task, [], [
    { command: "npm test", passed: false, output: "initial failure" },
    { command: "npm test", passed: true, output: "all tests passed" }
  ]);
  assert.equal(result.testsFailed, false);
});


test("orchestrator emits durable task snapshots during execution", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-events-"));
  try {
    await fs.writeFile(path.join(root, "sample.js"), "module.exports = 1;\\n");
    const events = [];
    const stateHolder = { testResults: [], recordAction() {}, recordObservation() {}, recordError() {} };
    const executor = new ToolExecutor({ root, taskState: stateHolder });
    const model = { async respond() { return { type: "final", summary: "Inspected.", acceptanceEvidence: [{ criterionId: "AC-1", status: "unverified", evidence: "Not checked." }, { criterionId: "AC-2", status: "unverified", evidence: "Not checked." }] }; } };
    const orchestrator = new AgentOrchestrator({ model, executor });
    await orchestrator.run(objective(), { onEvent: event => events.push(event) });
    assert.ok(events.some(event => event.type === "task_started" && event.task?.id));
    assert.ok(events.some(event => event.type === "iteration" && event.task?.iteration === 1));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("task snapshots preserve conversation and can resume interrupted work", () => {
  const task = new TaskState(objective());
  task.conversation = [{ role: "user", content: "original request" }];
  task.transition("investigating");
  const restored = TaskState.restore(task.snapshot());
  assert.equal(restored.id, task.id);
  assert.deepEqual(restored.conversation, task.conversation);
  assert.equal(restored.status, "investigating");
  const completed = task.snapshot();
  completed.status = "completed";
  assert.throws(() => TaskState.restore(completed), /not resumable/);
});


test("orchestrator cancellation aborts an in-flight model request cleanly", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-cancel-"));
  try {
    const executor = new ToolExecutor({ root });
    const controller = new AbortController();
    const model = {
      async respond({ signal }) {
        return new Promise((resolve, reject) => {
          if (signal.aborted) return reject(new Error("aborted"));
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      }
    };
    const orchestrator = new AgentOrchestrator({ model, executor });
    const result = await orchestrator.run(objective(), {
      signal: controller.signal,
      onEvent: event => { if (event.type === "task_started") controller.abort(); }
    });
    assert.equal(result.status, "cancelled");
    assert.equal(result.task.status, "cancelled");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("a user-cancelled task can be explicitly restored for later resumption", () => {
  const task = new TaskState(objective());
  task.conversation = [{ role: "user", content: "resume me" }];
  task.cancel();
  const restored = TaskState.restore(task.snapshot());
  assert.equal(restored.status, "investigating");
  assert.equal(restored.cancelled, false);
  assert.equal(restored.id, task.id);
});


test("runtime lists resumable tasks only for their original workspace", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-runtime-list-"));
  const other = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-runtime-other-"));
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-runtime-tasks-"));
  try {
    const store = new TaskStore(storage);
    const good = new TaskState(objective());
    good.conversation = [{ role: "user", content: "task context" }];
    good.transition("investigating");
    await store.save({ ...good.snapshot(), workspaceRoot: path.resolve(root) });
    const foreign = new TaskState(objective());
    foreign.conversation = [{ role: "user", content: "other workspace" }];
    foreign.transition("investigating");
    await store.save({ ...foreign.snapshot(), workspaceRoot: path.resolve(other) });
    const { AgentRuntime } = require("../src/agent/agent-runtime");
    const runtime = new AgentRuntime({ root, taskDirectory: storage, modelAdapter: {} });
    const listed = await runtime.listResumableTasks();
    assert.deepEqual(listed.map(item => item.id), [good.id]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(other, { recursive: true, force: true });
    await fs.rm(storage, { recursive: true, force: true });
  }
});


test("find_references returns bounded textual matches with source locations", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-references-"));
  try {
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src", "one.js"), "function greet() {}\ngreet();\n");
    await fs.writeFile(path.join(root, "src", "two.js"), "const action = greet;\n");
    const executor = new ToolExecutor({ root });
    const result = await executor.execute("find_references", { query: "greet" });
    assert.equal(result.semantic, false);
    assert.equal(result.matches.length, 3);
    assert.deepEqual(result.matches.map(item => item.path), ["src/one.js", "src/one.js", "src/two.js"]);
    assert.deepEqual(result.matches.map(item => item.line), [1, 2, 1]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("runtime resumes a saved task conversation and keeps its workspace binding", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-resume-root-"));
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-resume-store-"));
  try {
    const task = new TaskState(objective());
    task.conversation = [{ role: "user", content: "Continue the saved investigation." }];
    task.transition("investigating");
    const store = new TaskStore(storage);
    await store.save({ ...task.snapshot(), workspaceRoot: path.resolve(root) });
    let modelCalls = 0;
    const modelAdapter = {
      async respond({ messages }) {
        if (modelCalls++ === 0) assert.deepEqual(messages, task.conversation);
        return {
          type: "final",
          summary: "The saved investigation was resumed.",
          acceptanceEvidence: task.objective.acceptanceCriteria.map(item => ({
            criterionId: item.id, status: "unverified", evidence: "Not verified in this run."
          }))
        };
      }
    };
    const runtime = new (require("../src/agent/agent-runtime").AgentRuntime)({
      root, taskDirectory: storage, modelAdapter
    });
    const result = await runtime.resume(task.id);
    assert.equal(modelCalls, 2);
    assert.equal(result.status, "partially_completed");
    assert.equal(result.task.id, task.id);
    const saved = await store.load(task.id);
    assert.equal(saved.workspaceRoot, path.resolve(root));
    assert.equal(saved.status, "partially_completed");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(storage, { recursive: true, force: true });
  }
});

const { buildDependencyGraph, selectRelevantTests } = require("../src/agent/project-index");

test("dependency graph resolves local imports and identifies reverse dependents", () => {
  const files = [
    { path: "src/service.js", content: "module.exports = 1;" },
    { path: "src/main.js", content: 'const service = require("./service");' },
    { path: "tests/service.test.js", content: 'const service = require("../src/service.js");' }
  ];
  const graph = buildDependencyGraph(files);
  assert.deepEqual(graph.edges.map(edge => [edge.from, edge.to]), [
    ["src/main.js", "src/service.js"],
    ["tests/service.test.js", "src/service.js"]
  ]);
  assert.deepEqual(graph.dependents["src/service.js"], ["src/main.js", "tests/service.test.js"]);
});

test("relevant test selection prefers resolved imports and falls back to full discovery", () => {
  const files = [
    { path: "src/service.js", content: "module.exports = 1;" },
    { path: "tests/service.test.js", content: 'require("../src/service");' },
    { path: "tests/other.test.js", content: "assert.equal(1, 1);" }
  ];
  const selected = selectRelevantTests(files, ["src/service.js"]);
  assert.deepEqual(selected.files, ["tests/service.test.js"]);
  assert.equal(selected.fallbackToAllTests, false);
  const fallback = selectRelevantTests(files, ["src/unknown.js"]);
  assert.deepEqual(fallback.files, ["tests/service.test.js", "tests/other.test.js"]);
  assert.equal(fallback.fallbackToAllTests, true);
});

test("relevant test selection follows transitive local imports", () => {
  const files = [
    { path: "src/service.js", content: "module.exports = 1;" },
    { path: "src/main.js", content: 'const service = require("./service");' },
    { path: "tests/main.test.js", content: 'const main = require("../src/main");' }
  ];
  const selected = selectRelevantTests(files, ["src/service.js"]);
  assert.deepEqual(selected.files, ["tests/main.test.js"]);
  assert.deepEqual(selected.reasons[0].relatedFiles, ["src/service.js"]);
  assert.equal(selected.reasons[0].method, "resolved-import-graph");
});

test("task restore rejects malformed or oversized conversation snapshots", () => {
  const task = new TaskState(objective());
  task.conversation = [{ role: "user", content: "continue" }];
  task.transition("investigating");
  const invalidRole = task.snapshot();
  invalidRole.conversation[0].role = "tool";
  assert.throws(() => TaskState.restore(invalidRole), /invalid message/);
  const oversized = task.snapshot();
  oversized.conversation = Array.from({ length: 501 }, () => ({ role: "user", content: "x" }));
  assert.throws(() => TaskState.restore(oversized), /message limit/);
  const invalidStatus = task.snapshot();
  invalidStatus.status = "completed";
  assert.throws(() => TaskState.restore(invalidStatus), /not resumable/);
});

test("task store rejects snapshots larger than its storage bound", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-store-limit-"));
  try {
    const store = new TaskStore(root);
    await assert.rejects(store.save({ id: "task-large", content: "x".repeat(5 * 1024 * 1024) }), /5 MB/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("process-tree termination handles missing child processes without throwing", () => {
  const { terminateProcessTree } = require("../src/agent/tool-executor");
  assert.doesNotThrow(() => terminateProcessTree(null));
  assert.doesNotThrow(() => terminateProcessTree({}));
});

test("runtime can cancel while the objective is still being analyzed", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-objective-cancel-"));
  try {
    const { AgentRuntime } = require("../src/agent/agent-runtime");
    const runtime = new AgentRuntime({
      root,
      modelAdapter: {
        async analyzeObjective(_draft, { signal }) {
          return new Promise((resolve, reject) => {
            if (signal.aborted) return reject(new Error("aborted"));
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        }
      }
    });
    const events = [];
    const result = await runtime.run("Add a safe test helper.", {
      onEvent: event => {
        events.push(event);
        if (event.type === "objective_analysis") assert.equal(runtime.cancel(event.task.id), true);
      }
    });
    assert.ok(events.some(event => event.type === "task_cancelled"));
    assert.equal(result.status, "cancelled");
    assert.equal(result.task.status, "cancelled");
    assert.deepEqual(result.task.conversation, []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("runtime refuses to resume a task from a different workspace", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-workspace-bound-"));
  const foreign = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-workspace-foreign-"));
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-workspace-store-"));
  try {
    const task = new TaskState(objective());
    task.conversation = [{ role: "user", content: "foreign workspace task" }];
    task.transition("investigating");
    const store = new TaskStore(storage);
    await store.save({ ...task.snapshot(), workspaceRoot: path.resolve(foreign) });
    const { AgentRuntime } = require("../src/agent/agent-runtime");
    const runtime = new AgentRuntime({ root, taskDirectory: storage, modelAdapter: {} });
    await assert.rejects(runtime.resume(task.id), /different or unverified workspace/);
    assert.equal(runtime.activeController, null);
    assert.equal(runtime.cancel(task.id), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(foreign, { recursive: true, force: true });
    await fs.rm(storage, { recursive: true, force: true });
  }
});

test("runtime clears its cancellation handle after a completed run", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-runtime-cleanup-"));
  try {
    const { AgentRuntime } = require("../src/agent/agent-runtime");
    const { establishObjective } = require("../src/agent/objective-engine");
    const runtime = new AgentRuntime({
      root,
      modelAdapter: {
        async analyzeObjective(draft) {
          return establishObjective(draft, {
            canonicalObjective: "Inspect this workspace.",
            requirements: [], constraints: [], exclusions: [], ambiguities: [],
            acceptanceCriteria: [{ id: "AC-1", description: "The workspace is inspected.", verification: "Provide observed evidence." }]
          });
        },
        async respond() {
          return { type: "final", summary: "Not verified.", acceptanceEvidence: [{ criterionId: "AC-1", status: "unverified", evidence: "No observed evidence." }] };
        }
      }
    });
    const result = await runtime.run("Explain the workspace.");
    assert.equal(result.status, "partially_completed");
    assert.equal(runtime.activeController, null);
    assert.equal(runtime.activeTaskId, null);
    assert.equal(runtime.cancel(result.task.id), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("runtime clears its cancellation handle when objective analysis fails", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-runtime-error-cleanup-"));
  try {
    const { AgentRuntime } = require("../src/agent/agent-runtime");
    const runtime = new AgentRuntime({ root, modelAdapter: { async analyzeObjective() { throw new Error("model unavailable"); } } });
    await assert.rejects(runtime.run("Explain the workspace."), /model unavailable/);
    assert.equal(runtime.activeController, null);
    assert.equal(runtime.activeTaskId, null);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

 
test("orchestrator recovers when the model invents an acceptance criterion ID", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-invalid-evidence-"));
  try {
    await fs.writeFile(path.join(root, "README.md"), "Workspace overview.\\n");
    const taskObjective = establishObjective(createObjectiveDraft("Explain this workspace."), {
      canonicalObjective: "Explain this workspace.",
      requirements: [], constraints: [], exclusions: [], ambiguities: [],
      acceptanceCriteria: [{ id: "AC-1", description: "The workspace is inspected.", verification: "Use observed workspace evidence." }]
    });
    let calls = 0;
    const model = {
      async respond() {
        calls += 1;
        if (calls === 1) return { type: "final", summary: "Done.", acceptanceEvidence: [
          { criterionId: "AC-99", status: "passed", evidence: "invented" }
        ] };
        if (calls === 2) return { type: "tool_call", tool: "list_files", arguments: {} };
        return { type: "final", summary: "The workspace was inspected.", acceptanceEvidence: [
          { criterionId: "AC-1", status: "passed", evidence: "README.md" }
        ] };
      }
    };
    const executor = new ToolExecutor({ root });
    const result = await new AgentOrchestrator({ model, executor }).run(taskObjective);
    assert.equal(calls, 3);
    assert.equal(result.status, "completed");
    assert.ok(result.task.observations.some(item => item.type === "invalid_model_evidence"));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("proposal staging rejects malformed CommonJS JavaScript without executing it", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-syntax-"));
  try {
    const executor = new ToolExecutor({ root });
    await assert.rejects(executor.execute("propose_changes", {
      summary: "Add malformed utility",
      changes: [{ path: "text-utils.js", content: "function normalizeWhitespace(value) { return value.replace(/\\s+/g, ' '; }" }]
    }), /JavaScript syntax error/);
    assert.equal(executor.proposal, null);
    const valid = await executor.execute("propose_changes", {
      summary: "Add valid utility",
      changes: [{ path: "text-utils.js", content: "function normalizeWhitespace(value) { return value.replace(/\\s+/g, ' ').trim(); }\nmodule.exports = { normalizeWhitespace };\n" }]
    });
    assert.equal(valid.stagedForHumanReview, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

 
test("new file proposals can target nested directories that do not exist yet", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-nested-proposal-"));
  try {
    const executor = new ToolExecutor({ root });
    const proposal = await executor.execute("propose_changes", {
      summary: "Create a nested utility",
      changes: [{ path: "src/new/deep/helper.js", content: "module.exports = 7;" }]
    });
    assert.equal(proposal.stagedForHumanReview, true);
    assert.deepEqual(proposal.files.map(file => file.split(String.fromCharCode(92)).join("/")), ["src/new/deep/helper.js"]);
    await assert.rejects(fs.access(path.join(root, "src", "new", "deep", "helper.js")));
    const engine = new (require("../src/agent/agent-engine").AgentEngine)();
    const token = "nested-apply-test";
    engine.pending.set(token, {
      root, snapshots: [{ path: "src/new/deep/helper.js", content: "module.exports = 7;", originalHash: null, originalContent: null }],
      expiresAt: Date.now() + 60000
    });
    const applied = await engine.apply(token);
    assert.deepEqual(applied.applied.map(file => file.split(String.fromCharCode(92)).join("/")), ["src/new/deep/helper.js"]);
    assert.equal(await fs.readFile(path.join(root, "src", "new", "deep", "helper.js"), "utf8"), "module.exports = 7;");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
