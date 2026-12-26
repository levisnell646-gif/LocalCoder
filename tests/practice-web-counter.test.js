"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeGeneration } = require("../scripts/practice-web-counter.cjs");

test("counter benchmark aggregates exact per-request Qwen metrics across attempts", () => {
  const report = summarizeGeneration([
    { attempt: 1, stage: "Generating", tokens: 2400, budget: null, requestTokenCap: 2400, maxDraftChars: 32000, maxRuntimeMs: 300000, context: 8192, requests: 1, requestMs: 12000,
      lastRequest: { requestIndex: 1, requestedNumPredict: 2400, actualEvalCount: 2400, promptEvalCount: 120, doneReason: "length", responseBytes: 1900, candidateBytes: 1750, elapsedMs: 12000, contextTokens: 8192, protocolValid: true, complete: false } },
    { attempt: 1, stage: "Generating", tokens: 4000, budget: null, requestTokenCap: 2400, maxDraftChars: 32000, maxRuntimeMs: 300000, context: 8192, requests: 2, requestMs: 22000,
      lastRequest: { requestIndex: 2, requestedNumPredict: 2400, actualEvalCount: 1600, promptEvalCount: 180, doneReason: "stop", responseBytes: 1400, candidateBytes: 2950, elapsedMs: 10000, contextTokens: 8192, protocolValid: true, complete: false } },
    { attempt: 1, stage: "Preparing repair", tokens: 4000, budget: null, requestTokenCap: 2400, maxDraftChars: 32000, maxRuntimeMs: 300000, context: 8192, requests: 2, requestMs: 22000, error: "Invalid syntax" },
    { attempt: 2, stage: "Repairing", tokens: 1434, budget: null, requestTokenCap: 2400, maxDraftChars: 32000, maxRuntimeMs: 300000, context: 16384, requests: 1, requestMs: 19000,
      lastRequest: { requestIndex: 1, requestedNumPredict: 2400, actualEvalCount: 1434, promptEvalCount: 210, doneReason: "stop", responseBytes: 1100, candidateBytes: 900, elapsedMs: 19000, contextTokens: 16384, protocolValid: true, complete: true } }
  ]);

  assert.deepEqual(report.attempts.map(item => item.attempt), [1, 2]);
  assert.equal(report.attempts[0].tokens, 4000);
  assert.equal(report.attempts[1].tokens, 1434);
  assert.equal(report.totalOutputTokens, 5434);
  assert.equal(report.totalPromptTokens, 510);
  assert.equal(report.totalRequestedTokens, 7200);
  assert.equal(report.totalRequests, 3);
  assert.equal(report.totalRequestMs, 41000);
  assert.equal(report.attempts[1].lastError, null);
  assert.equal(report.attempts[0].cumulativeTokenBudget, null);
  assert.equal(report.attempts[0].requestTokenCap, 2400);
  assert.equal(report.attempts[1].maxDraftChars, 32000);
  assert.equal(report.attempts[1].maxRuntimeMs, 300000);
  assert.deepEqual(report.attempts[0].finishReasons, ["length", "stop"]);
  assert.equal(report.attempts[0].responseBytes, 3300);
  assert.equal(report.attempts[0].candidateBytes, 2950);
  assert.equal(report.attempts[0].requestMetrics.length, 2);
});

test("counter benchmark reports empty telemetry without inventing attempts", () => {
  assert.deepEqual(summarizeGeneration([]), {
    attempts: [],
    totalOutputTokens: 0,
    totalPromptTokens: 0,
    totalRequestedTokens: 0,
    totalRequests: 0,
    totalRequestMs: 0
  });
});

test("counter benchmark preserves failed request diagnostics", () => {
  const report = summarizeGeneration([
    {
      attempt: 1,
      stage: "Request error",
      tokens: 0,
      budget: null,
      requestTokenCap: 2400,
      maxDraftChars: 14000,
      maxRuntimeMs: 300000,
      context: 8192,
      requests: 1,
      requestMs: 90000,
      lastRequest: {
        requestIndex: 1,
        requestedNumPredict: 2400,
        actualEvalCount: null,
        promptEvalCount: null,
        doneReason: null,
        responseBytes: null,
        candidateBytes: 0,
        elapsedMs: 90000,
        contextTokens: 8192,
        requestError: "Ollama request exceeded its deadline"
      }
    }
  ]);

  assert.equal(report.attempts[0].requests, 1);
  assert.equal(report.attempts[0].requestedNumPredict, 2400);
  assert.equal(report.attempts[0].actualEvalTokens, 0);
  assert.equal(report.attempts[0].finishReasons[0], null);
  assert.equal(report.attempts[0].lastError, "Ollama request exceeded its deadline");
});

test("counter benchmark keeps separate editor generations distinct when attempt numbers reset", () => {
  const report = summarizeGeneration([
    {
      generationId: "create-operation",
      attempt: 1,
      stage: "Validated",
      tokens: 120,
      requests: 1,
      requestMs: 900,
      lastRequest: { requestIndex: 1, requestedNumPredict: 2400, actualEvalCount: 120, promptEvalCount: 55, doneReason: "stop", responseBytes: 600, candidateBytes: 400 }
    },
    {
      generationId: "behavior-repair-operation",
      attempt: 1,
      stage: "Validated",
      tokens: 210,
      requests: 2,
      requestMs: 1600,
      lastRequest: { requestIndex: 1, requestedNumPredict: 2400, actualEvalCount: 210, promptEvalCount: 95, doneReason: "stop", responseBytes: 700, candidateBytes: 550 }
    }
  ]);

  assert.equal(report.attempts.length, 2);
  assert.deepEqual(report.attempts.map(item => item.generationId), ["create-operation", "behavior-repair-operation"]);
  assert.deepEqual(report.attempts.map(item => item.attempt), [1, 1]);
  assert.equal(report.totalOutputTokens, 330);
  assert.equal(report.totalRequests, 3);
});

test("counter benchmark derives attempt tokens from every request including a repeated-chunk failure", () => {
  const report = summarizeGeneration([
    { generationId: "g1", attempt: 1, tokens: 280, requests: 7, requestMs: 6312, lastRequest: { requestIndex: 6, actualEvalCount: 27, promptEvalCount: 448, requestedNumPredict: 2400 } },
    { generationId: "g1", attempt: 1, tokens: 280, requests: 7, requestMs: 6312, lastRequest: { requestIndex: 7, actualEvalCount: 27, promptEvalCount: 462, requestedNumPredict: 2400, protocolError: "repeated chunk" } }
  ]);
  assert.equal(report.attempts[0].tokens, 54);
  assert.equal(report.attempts[0].actualEvalTokens, 54);
  assert.equal(report.totalOutputTokens, 54);
  assert.equal(report.totalPromptTokens, 910);
  assert.equal(report.attempts[0].requests, 7);
});

test("counter benchmark preserves separate character and byte limits", () => {
  const report = summarizeGeneration([
    { generationId: "g", attempt: 1, requestTokenCap: 2400, maxDraftChars: 36000, maxDraftBytes: 80000, maxRuntimeMs: 300000, requests: 1, requestMs: 50,
      lastRequest: { requestIndex: 1, requestedNumPredict: 2400, actualEvalCount: 80, promptEvalCount: 200, doneReason: "stop", candidateChars: 30000, candidateBytes: 90000, protocolError: "byte limit" } }
  ]);
  assert.equal(report.attempts[0].maxDraftChars, 36000);
  assert.equal(report.attempts[0].maxDraftBytes, 80000);
  assert.equal(report.attempts[0].candidateBytes, 90000);
});
