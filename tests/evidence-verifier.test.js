const test = require("node:test");
const assert = require("node:assert/strict");
const { verifyAcceptanceEvidence } = require("../src/agent/orchestrator");

const objective = {
  acceptanceCriteria: [{
    id: "AC-1",
    description: "The README heading is identified correctly.",
    verification: "Quote the heading from read_file output."
  }]
};

test("model claims repeated in verification feedback do not count as observed evidence", () => {
  const evidence = [{ criterionId: "AC-1", status: "passed", evidence: "Getting Started" }];
  const observations = [{
    type: "verification_feedback",
    evidence: [{ criterionId: "AC-1", status: "passed", evidence: "Getting Started" }]
  }];
  const result = verifyAcceptanceEvidence(objective, evidence, [], observations);
  assert.equal(result.complete, false);
  assert.equal(result.criteria[0].status, "unverified");
  assert.equal(result.criteria[0].evidenceObserved, false);
});

test("exact excerpts from actual read tool results count as observed evidence", () => {
  const evidence = [{ criterionId: "AC-1", status: "passed", evidence: "# LocalCoder" }];
  const observations = [{
    type: "tool_result",
    tool: "read_file",
    result: { content: "# LocalCoder\n\nProject description." }
  }];
  const result = verifyAcceptanceEvidence(objective, evidence, [], observations);
  assert.equal(result.complete, true);
  assert.equal(result.criteria[0].evidenceObserved, true);
});

test("exact excerpts from a successful test result count as observed evidence", () => {
  const evidence = [{ criterionId: "AC-1", status: "passed", evidence: "2 tests passed" }];
  const result = verifyAcceptanceEvidence(objective, evidence, [{
    command: "npm test",
    passed: true,
    output: "2 tests passed"
  }], []);
  assert.equal(result.complete, true);
  assert.equal(result.criteria[0].evidenceObserved, true);
});

test("proposal content excerpts count as observed evidence only after staging", () => {
  const evidence = [{ criterionId: "AC-1", status: "passed", evidence: "module.exports = answer;" }];
  const observations = [{
    type: "proposal_staged",
    files: [{ path: "answer.js", contentExcerpt: "module.exports = answer;" }]
  }];
  const result = verifyAcceptanceEvidence(objective, evidence, [], observations, {
    proposalRequired: true,
    proposalPresent: true
  });
  assert.equal(result.complete, true);
});

test("the same observed quote cannot verify multiple acceptance criteria", () => {
  const multiCriterionObjective = {
    acceptanceCriteria: [
      { id: "AC-1", description: "The project description is correct." },
      { id: "AC-2", description: "The architecture is documented." }
    ]
  };
  const repeatedEvidence = [
    { criterionId: "AC-1", status: "passed", evidence: "# LocalCoder" },
    { criterionId: "AC-2", status: "passed", evidence: "# LocalCoder" }
  ];
  const observations = [{
    type: "tool_result",
    tool: "read_file",
    result: { content: "# LocalCoder\n\nProject description and architecture." }
  }];
  const result = verifyAcceptanceEvidence(multiCriterionObjective, repeatedEvidence, [], observations);
  assert.equal(result.criteria[0].status, "passed");
  assert.equal(result.criteria[1].status, "unverified");
  assert.equal(result.criteria[1].evidenceReused, true);
  assert.equal(result.complete, false);
});

test("distinct staged proposal path and content can verify separate acceptance criteria", () => {
  const multiCriterionObjective = {
    acceptanceCriteria: [
      { id: "AC-PATH", description: "The proposal targets LOCALCODER_TEST.txt." },
      { id: "AC-CONTENT", description: "The proposed content matches exactly." }
    ]
  };
  const evidence = [
    { criterionId: "AC-PATH", status: "passed", evidence: "LOCALCODER_TEST.txt" },
    { criterionId: "AC-CONTENT", status: "passed", evidence: "Live proposal test passed." }
  ];
  const observations = [{
    type: "proposal_staged",
    files: [{ path: "LOCALCODER_TEST.txt", contentExcerpt: "Live proposal test passed." }]
  }];
  const result = verifyAcceptanceEvidence(multiCriterionObjective, evidence, [], observations, {
    proposalRequired: true,
    proposalPresent: true
  });
  assert.equal(result.complete, true);
  assert.equal(result.criteria[0].status, "passed");
  assert.equal(result.criteria[0].evidenceObserved, true);
  assert.equal(result.criteria[1].status, "passed");
  assert.equal(result.criteria[1].evidenceObserved, true);
  assert.equal(result.criteria[1].evidenceReused, false);
});
