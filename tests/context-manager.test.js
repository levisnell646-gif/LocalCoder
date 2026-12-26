const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ToolExecutor } = require("../src/agent/tool-executor");
const {
  compactConversation,
  compactToolResult,
  estimateTokensFromCharacters
} = require("../src/agent/context-manager");

function jsonMessage(role, value) {
  return { role, content: JSON.stringify(value) };
}

test("context compaction preserves the original objective and recent work while retaining earlier tool evidence", () => {
  const objective = {
    originalRequest: "Refactor the project safely and preserve all behavior.",
    canonicalObjective: "Refactor the project safely.",
    requirements: ["Preserve behavior", "Keep tests passing"],
    constraints: ["Do not access files outside the project"],
    exclusions: ["Do not install dependencies"],
    acceptanceCriteria: [{ id: "AC-1", description: "The refactor is verified.", verification: "Inspect source and run tests." }]
  };

  const messages = [jsonMessage("user", { originalRequest: objective.originalRequest })];
  for (let index = 0; index < 18; index += 1) {
    messages.push(jsonMessage("assistant", {
      type: "tool_call",
      tool: "read_file",
      arguments: { path: "src/module-" + index + ".js" }
    }));
    messages.push(jsonMessage("user", {
      toolResult: {
        tool: "read_file",
        result: {
          path: "src/module-" + index + ".js",
          content: ("// important architecture detail " + index + "\n").repeat(170),
          bytes: 7000
        }
      }
    }));
  }
  messages.push(jsonMessage("assistant", { type: "tool_call", tool: "git_status", arguments: {} }));
  messages.push(jsonMessage("user", { toolResult: { tool: "git_status", result: { clean: true, branch: "main" } } }));

  const result = compactConversation(messages, {
    objective,
    plan: [{ id: "STEP-1", title: "Inspect project", status: "completed", requirementIds: ["AC-1"] }],
    testResults: [{ command: "npm test", passed: true, output: "tests 135\npass 135" }],
    maxChars: 8_000,
    keepRecentMessages: 8
  });

  assert.equal(result.compacted, true);
  assert.ok(result.afterChars < result.beforeChars);
  assert.ok(result.retainedEvidence > 0);
  assert.deepEqual(result.messages[0], messages[0]);

  const continuity = result.messages.map(message => {
    if (message.role !== "user") return null;
    try { return JSON.parse(message.content); } catch { return null; }
  }).find(value => value?.contextCompactionVersion === 1);

  assert.ok(continuity);
  assert.equal(continuity.objective.originalRequest, objective.originalRequest);
  assert.deepEqual(continuity.objective.constraints, objective.constraints);
  assert.equal(continuity.plan[0].status, "completed");
  assert.equal(continuity.latestTestResults[0].passed, true);
  assert.ok(continuity.evidence.some(item => item.tool === "read_file"));
  assert.match(continuity.instruction, /re-read exact current source before editing/i);
  assert.ok(result.messages.some(message => message.content.includes("git_status")));
});

test("short conversations are left untouched", () => {
  const messages = [
    { role: "user", content: "Keep this original request." },
    { role: "assistant", content: "A short answer." }
  ];
  const result = compactConversation(messages);
  assert.equal(result.compacted, false);
  assert.deepEqual(result.messages, messages);
});

test("large file read results are reduced to navigable excerpts", () => {
  const content = Array.from({ length: 100 }, (_, index) => "line " + (index + 1)).join("\n");
  const result = compactToolResult("read_file_range", {
    path: "src/large.js",
    startLine: 1,
    endLine: 100,
    totalLines: 500,
    content
  });
  assert.equal(result.path, "src/large.js");
  assert.equal(result.lineCount, 500);
  assert.match(result.excerpt, /line 1/);
  assert.match(result.excerpt, /line 100/);
  assert.match(result.note, /re-read the exact current range/i);
});

test("character-based context estimates are stable and positive", () => {
  assert.equal(estimateTokensFromCharacters(""), 0);
  assert.ok(estimateTokensFromCharacters("a".repeat(360)) >= 100);
});


test("large source files can be read in bounded ranges without allowing oversized reads", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-range-read-"));
  try {
    const padding = "x".repeat(140);
    const lines = Array.from({ length: 700 }, (_, index) => "const line" + (index + 1) + " = " + (index + 1) + "; // " + padding);
    const source = lines.join("\n") + "\n";
    assert.ok(Buffer.byteLength(source, "utf8") > 80_000, "fixture must exceed the ordinary-read size limit");
    await fs.writeFile(path.join(root, "large.js"), source);
    const executor = new ToolExecutor({ root });

    await assert.rejects(executor.execute("read_file", { path: "large.js" }), /read_file_range/i);

    const result = await executor.execute("read_file_range", {
      path: "large.js",
      startLine: 301,
      endLine: 315
    });
    assert.equal(result.path, "large.js");
    assert.equal(result.startLine, 301);
    assert.equal(result.endLine, 315);
    assert.equal(result.totalLines, 701);
    assert.match(result.content, /const line301 = 301;/);
    assert.match(result.content, /const line315 = 315;/);
    assert.doesNotMatch(result.content, /const line300 = 300;/);

    await assert.rejects(executor.execute("read_file_range", {
      path: "large.js",
      startLine: 1,
      endLine: 401
    }), /limited to 400 lines/i);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
