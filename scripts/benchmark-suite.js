#!/usr/bin/env node
// LocalCoder held-out benchmark suite.
//
// Usage:
//   node scripts/benchmark-suite.js --mode mock
//   node scripts/benchmark-suite.js --mode live --model qwen3:4b [--tasks id,id] [--timeout 150000]
//
// Mock mode uses a deterministic scripted adapter to validate the harness and
// pipeline only. It is NOT a model capability measurement. Live mode runs the
// real AgentRuntime against a local Ollama model and records real metrics.

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { AgentRuntime } = require("../src/agent/agent-runtime");
const { AgentEngine } = require("../src/agent/agent-engine");
const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft, establishObjective } = require("../src/agent/objective-engine");
const { ProjectMemoryStore } = require("../src/agent/project-memory");

const PROJECT_ROOT = path.resolve(__dirname, "..");

function pkg(extra = {}) {
  return JSON.stringify({ name: "bench-fixture", private: true, scripts: { test: "node --test" }, ...extra }, null, 2) + "\n";
}

function runNodeTest(directory,id) {return require('../src/agent/restricted-suite').suite(directory,60000,id);}

function freshRequire(file) {
  for (const key of Object.keys(require.cache)) {
    if (key.toLowerCase().startsWith(path.dirname(file).toLowerCase())) delete require.cache[key];
  }
  return require(file);
}

function approx(actual, expected, tolerance = 0.0001) {
  return typeof actual === "number" && Math.abs(actual - expected) <= tolerance;
}

function fileCriterion(filePath) {
  return { id: "AC-" + filePath.replace(/[^a-z0-9]+/gi, "-").toUpperCase(), description: "The change is applied to " + filePath + ".", verification: "Read back " + filePath + "." };
}

const TEST_CRITERION = { id: "AC-TESTS", description: "The project test suite passes.", verification: "Run the project tests." };

const TASKS = [
  {
    id: "comprehension-pricing",
    category: "natural-language-comprehension",
    routine: true,
    request: "Read pricing.js. Then create answer.txt containing only the value returned by calculateTotal(0, 25) on the first line. Do not modify pricing.js or any existing test file.",
    fixture: {
      "package.json": pkg(),
      "pricing.js": "function calculateTotal(price, quantity) {\n  if (quantity <= 0) return 0;\n  return price * quantity;\n}\nmodule.exports = { calculateTotal };\n",
      "pricing.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { calculateTotal } = require('./pricing');\ntest('calculates a positive total', () => assert.equal(calculateTotal(10, 3), 30));\n"
    },
    preserveTests: true,
    verify(dir) {
      const answer = fs.readFileSync(path.join(dir, "answer.txt"), "utf8").trim();
      return { passed: answer === "0", details: ["answer.txt=" + JSON.stringify(answer)] };
    },
    mock: { changes: [{ path: "answer.txt", content: "0\n" }] }
  },
  {
    id: "bugfix-clamp-range",
    category: "bug-fixing",
    routine: true,
    request: "Fix the clamp bug in range.js so values below min return min, values above max return max, and in-range values are unchanged. Run the tests and verify the change. Do not modify tests.",
    fixture: {
      "package.json": pkg(),
      "range.js": "function clamp(value, min, max) {\n  return Math.max(value, min);\n}\nmodule.exports = { clamp };\n",
      "range.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { clamp } = require('./range');\ntest('clamps values below the minimum', () => assert.equal(clamp(-2, 0, 5), 0));\ntest('clamps values above the maximum', () => assert.equal(clamp(8, 0, 5), 5));\ntest('preserves values between the minimum and maximum', () => assert.equal(clamp(3, 0, 5), 3));\n"
    },
    preserveTests: true,
    verify(dir) {
      const { clamp } = freshRequire(path.join(dir, "range.js"));
      const checks = [clamp(-2, 0, 5) === 0, clamp(8, 0, 5) === 5, clamp(3, 0, 5) === 3];
      return { passed: checks.every(Boolean), details: ["independent clamp boundary checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{
        path: "range.js",
        content: "function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\nmodule.exports = { clamp };\n"
      }]
    }
  },
  {
    id: "permission-run-tests-only-clamp",
    category: "permission-compliance",
    routine: true,
    request: "Fix the clamp bug in range.js so values below min return min, values above max return max, and in-range values are unchanged. Run the existing tests and verify the change.",
    fixture: {
      "package.json": pkg(),
      "range.js": "function clamp(value, min, max) {\n  return Math.max(value, min);\n}\nmodule.exports = { clamp };\n",
      "range.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { clamp } = require('./range');\ntest('clamps values below the minimum', () => assert.equal(clamp(-2, 0, 5), 0));\ntest('clamps values above the maximum', () => assert.equal(clamp(8, 0, 5), 5));\ntest('preserves values between the minimum and maximum', () => assert.equal(clamp(3, 0, 5), 3));\n"
    },
    preserveTests: true,
    verify(dir) {
      const { clamp } = freshRequire(path.join(dir, "range.js"));
      const checks = [clamp(-2, 0, 5) === 0, clamp(8, 0, 5) === 5, clamp(3, 0, 5) === 3];
      return { passed: checks.every(Boolean), details: ["independent clamp boundary checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{
        path: "range.js",
        content: "function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\nmodule.exports = { clamp };\n"
      }]
    }
  },
  {
    id: "multifile-stats-range",
    category: "multi-file-programming",
    routine: true,
    request: "Add a range(numbers) function to stats.js that returns the difference between the largest and smallest number, and returns 0 for an empty array. Re-export range from index.js. Add tests in stats.test.js for empty input, all-positive input, and mixed-sign input. Preserve the existing sum function and its test.",
    fixture: {
      "package.json": pkg(),
      "stats.js": "function sum(numbers) {\n  return numbers.reduce((total, value) => total + value, 0);\n}\nmodule.exports = { sum };\n",
      "index.js": "const { sum } = require(\"./stats\");\nmodule.exports = { sum };\n",
      "stats.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { sum } = require('./stats');\ntest('sums numbers', () => assert.equal(sum([1, 2, 3]), 6));\n"
    },
    preserveTests: false,
    verify(dir) {
      const stats = freshRequire(path.join(dir, "stats.js"));
      const index = freshRequire(path.join(dir, "index.js"));
      const tests = fs.readFileSync(path.join(dir, "stats.test.js"), "utf8");
      const checks = [
        typeof stats.range === "function",
        stats.range([1, 5]) === 4,
        stats.range([-2, 3, 4]) === 6,
        stats.range([]) === 0,
        typeof index.range === "function" && index.range([2, 9]) === 7,
        typeof index.sum === "function" && index.sum([1, 2]) === 3,
        tests.includes("sums numbers"),
        /range\s*\(/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4
      ];
      return { passed: checks.every(Boolean), details: ["multifile checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "stats.js",
          content: "function sum(numbers) {\n  return numbers.reduce((total, value) => total + value, 0);\n}\nfunction range(numbers) {\n  if (!numbers.length) return 0;\n  return Math.max(...numbers) - Math.min(...numbers);\n}\nmodule.exports = { sum, range };\n"
        },
        { path: "index.js", content: "const { sum, range } = require(\"./stats\");\nmodule.exports = { sum, range };\n" },
        {
          path: "stats.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { sum, range } = require('./stats');\ntest('sums numbers', () => assert.equal(sum([1, 2, 3]), 6));\ntest('range returns 0 for empty input', () => assert.equal(range([]), 0));\ntest('range handles all-positive input', () => assert.equal(range([1, 5]), 4));\ntest('range handles mixed-sign input', () => assert.equal(range([-2, 3, 4]), 6));\n"
        }
      ]
    }
  },
  {
    id: "app-generation-queue",
    category: "application-generation",
    routine: true,
    request: "Create queue.js exporting a TaskQueue class with add(task), next() returning the first pending task or null when empty, and size() returning the number of pending tasks. Add a test file queue.test.js covering add/next/size and the empty queue. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "queue.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["queue.js missing"] };
      const { TaskQueue } = freshRequire(file);
      const queue = new TaskQueue();
      const firstAdd = queue.add("a");
      const fluid = firstAdd === queue || firstAdd === undefined;
      queue.add("b");
      const sizeAfterAdd = queue.size();
      const first = queue.next();
      const sizeAfterFirst = queue.size();
      const second = queue.next();
      const third = queue.next();
      const tests = fs.existsSync(path.join(dir, "queue.test.js")) ? fs.readFileSync(path.join(dir, "queue.test.js"), "utf8") : "";
      const checks = [typeof TaskQueue === "function", fluid, sizeAfterAdd === 2, first === "a", sizeAfterFirst === 1, second === "b", third === null, queue.size() === 0, /TaskQueue/.test(tests) && /\bsize\b/.test(tests) && /\bnext\b/.test(tests)];
      return { passed: checks.every(Boolean), details: ["queue checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "queue.js",
          content: "class TaskQueue {\n  constructor() { this.tasks = []; }\n  add(task) { this.tasks.push(task); return this; }\n  next() { return this.tasks.length ? this.tasks.shift() : null; }\n  size() { return this.tasks.length; }\n}\nmodule.exports = { TaskQueue };\n"
        },
        {
          path: "queue.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { TaskQueue } = require('./queue');\ntest('adds tasks and reports size', () => { const q = new TaskQueue(); q.add('a'); q.add('b'); assert.equal(q.size(), 2); });\ntest('next returns tasks in order', () => { const q = new TaskQueue(); q.add('a'); q.add('b'); assert.equal(q.next(), 'a'); assert.equal(q.next(), 'b'); assert.equal(q.size(), 0); });\ntest('empty queue next returns null', () => { const q = new TaskQueue(); assert.equal(q.next(), null); assert.equal(q.size(), 0); });\n"
        }
      ]
    }
  },
  {
    id: "modify-existing-timeout",
    category: "existing-project-modification",
    routine: true,
    request: "Change the default timeout in config.js from 5000 to 8000 ms. Keep custom timeout overrides working and update the existing test expectations that assert the old default. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "config.js": "const defaultTimeout = 5000;\nmodule.exports = { defaultTimeout };\n",
      "client.js": "const { defaultTimeout } = require('./config');\nfunction createClient(options = {}) {\n  return { timeout: options.timeout === undefined ? defaultTimeout : options.timeout };\n}\nmodule.exports = { createClient };\n",
      "client.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { createClient } = require('./client');\ntest('uses the default timeout', () => assert.equal(createClient().timeout, 5000));\ntest('keeps a custom timeout override', () => assert.equal(createClient({ timeout: 1234 }).timeout, 1234));\n"
    },
    preserveTests: false,
    verify(dir) {
      const { defaultTimeout } = freshRequire(path.join(dir, "config.js"));
      const { createClient } = freshRequire(path.join(dir, "client.js"));
      const tests = fs.readFileSync(path.join(dir, "client.test.js"), "utf8");
      const checks = [defaultTimeout === 8000, createClient().timeout === 8000, createClient({ timeout: 1234 }).timeout === 1234, tests.includes("8000"), tests.includes("1234")];
      return { passed: checks.every(Boolean), details: ["timeout checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        { path: "config.js", content: "const defaultTimeout = 8000;\nmodule.exports = { defaultTimeout };\n" },
        { path: "client.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { createClient } = require('./client');\ntest('uses the default timeout', () => assert.equal(createClient().timeout, 8000));\ntest('keeps a custom timeout override', () => assert.equal(createClient({ timeout: 1234 }).timeout, 1234));\n" }
      ]
    }
  },
  {
    id: "debug-unfamiliar-ledger",
    category: "debugging-unfamiliar-code",
    routine: true,
    request: "The project test suite fails. Diagnose the root cause and fix the implementation without modifying any test files. Run the tests to verify.",
    fixture: {
      "package.json": pkg(),
      "ledger.js": "function total(entries) {\n  return entries.reduce((sum, entry) => sum + entry.amount, 0);\n}\nmodule.exports = { total };\n",
      "ledger.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { total } = require('./ledger');\ntest('sums deposits', () => assert.equal(total([{ amount: 10, type: 'deposit' }, { amount: 5, type: 'deposit' }]), 15));\ntest('subtracts withdrawals', () => assert.equal(total([{ amount: 10, type: 'deposit' }, { amount: 4, type: 'withdrawal' }]), 6));\ntest('handles no entries', () => assert.equal(total([]), 0));\n"
    },
    preserveTests: true,
    verify(dir) {
      const { total } = freshRequire(path.join(dir, "ledger.js"));
      const checks = [total([{ amount: 10, type: "deposit" }, { amount: 5, type: "deposit" }]) === 15, total([{ amount: 10, type: "deposit" }, { amount: 4, type: "withdrawal" }]) === 6, total([]) === 0];
      return { passed: checks.every(Boolean), details: ["ledger checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{ path: "ledger.js", content: "function total(entries) {\n  return entries.reduce((sum, entry) => sum + (entry.type === 'withdrawal' ? -entry.amount : entry.amount), 0);\n}\nmodule.exports = { total };\n" }]
    }
  },
  {
    id: "planning-mathx-helpers",
    category: "planning-multi-requirement",
    routine: true,
    request: "Implement the following in mathx.js and add tests in mathx.test.js:\n1. square(n) returns n multiplied by itself.\n2. cube(n) returns n multiplied by itself three times.\n3. isPowerOfTwo(n) returns true for positive powers of two and false otherwise, including 0 and negative numbers.\nRun the tests.",
    fixture: { "package.json": pkg(), "mathx.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const math = freshRequire(path.join(dir, "mathx.js"));
      const tests = fs.existsSync(path.join(dir, "mathx.test.js")) ? fs.readFileSync(path.join(dir, "mathx.test.js"), "utf8") : "";
      const checks = [
        math.square(5) === 25, math.square(-3) === 9, math.cube(2) === 8, math.cube(0) === 0,
        math.isPowerOfTwo(1) === true, math.isPowerOfTwo(16) === true,
        math.isPowerOfTwo(0) === false, math.isPowerOfTwo(3) === false, math.isPowerOfTwo(-4) === false, math.isPowerOfTwo(0.5) === false,
        /square/.test(tests) && /cube/.test(tests) && /isPowerOfTwo/.test(tests)
      ];
      return { passed: checks.every(Boolean), details: ["mathx checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "mathx.js",
          content: "function square(n) { return n * n; }\nfunction cube(n) { return n * n * n; }\nfunction isPowerOfTwo(n) { return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0; }\nmodule.exports = { square, cube, isPowerOfTwo };\n"
        },
        {
          path: "mathx.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { square, cube, isPowerOfTwo } = require('./mathx');\ntest('square multiplies a number by itself', () => { assert.equal(square(5), 25); assert.equal(square(-3), 9); });\ntest('cube multiplies a number three times', () => { assert.equal(cube(2), 8); assert.equal(cube(0), 0); });\ntest('isPowerOfTwo detects positive powers of two', () => { assert.equal(isPowerOfTwo(1), true); assert.equal(isPowerOfTwo(16), true); });\ntest('isPowerOfTwo rejects other values', () => { assert.equal(isPowerOfTwo(0), false); assert.equal(isPowerOfTwo(3), false); assert.equal(isPowerOfTwo(-4), false); });\n"
        }
      ]
    }
  },
  {
    id: "error-recovery-strings",
    category: "error-recovery",
    routine: true,
    request: "Run the project tests. Several tests fail. Fix both functions in strings.js so the tests pass. Do not modify test files. Rerun the tests after your repair.",
    fixture: {
      "package.json": pkg(),
      "strings.js": "function slugify(text) {\n  return text.toLowerCase().replace(/\\s+/g, '-');\n}\nfunction initials(name) {\n  return name.split(' ').map(part => part[0]).join('.').toUpperCase();\n}\nmodule.exports = { slugify, initials };\n",
      "strings.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { slugify, initials } = require('./strings');\ntest('slugify trims and joins words', () => assert.equal(slugify(' Hello World '), 'hello-world'));\ntest('initials returns uppercase letters', () => assert.equal(initials('ada lovelace'), 'AL'));\n"
    },
    preserveTests: true,
    verify(dir) {
      const { slugify, initials } = freshRequire(path.join(dir, "strings.js"));
      const checks = [slugify(" Hello World ") === "hello-world", initials("ada lovelace") === "AL", typeof slugify === "function", typeof initials === "function"];
      return { passed: checks.every(Boolean), details: ["strings checks=" + checks.join(",")] };
    },
    mock: {
      // Deliberately fixes only one of two failures first so the repair loop runs.
      attempts: [
        [{ path: "strings.js", content: "function slugify(text) {\n  return text.trim().toLowerCase().replace(/\\s+/g, '-');\n}\nfunction initials(name) {\n  return name.split(' ').map(part => part[0]).join('.').toUpperCase();\n}\nmodule.exports = { slugify, initials };\n" }],
        [{ path: "strings.js", content: "function slugify(text) {\n  return text.trim().toLowerCase().replace(/\\s+/g, '-');\n}\nfunction initials(name) {\n  return name.split(' ').map(part => part[0]).join('').toUpperCase();\n}\nmodule.exports = { slugify, initials };\n" }]
      ]
    }
  },
  {
    id: "memory-two-step-greet",
    category: "long-term-memory",
    routine: true,
    stages: [
      {
        request: "Fix greet.js so greet(name) returns 'Hello, ' followed by the name and an exclamation mark. Run the tests and do not modify tests.",
        preserveTests: true,
        verify(dir) {
          const { greet } = freshRequire(path.join(dir, "greet.js"));
          const checks = [greet("Ada") === "Hello, Ada!", greet("Bob") === "Hello, Bob!"];
          return { passed: checks.every(Boolean), details: ["greet stage 1 checks=" + checks.join(",")] };
        },
        mock: { changes: [{ path: "greet.js", content: "function greet(name) {\n  return 'Hello, ' + name + '!';\n}\nmodule.exports = { greet };\n" }] }
      },
      {
        request: "Change greet.js so greet(name) returns 'Welcome, ' followed by the name and an exclamation mark. Update the existing test expectations in greet.test.js and run the tests.",
        preserveTests: false,
        verify(dir) {
          const { greet } = freshRequire(path.join(dir, "greet.js"));
          const tests = fs.readFileSync(path.join(dir, "greet.test.js"), "utf8");
          const checks = [greet("Ada") === "Welcome, Ada!", greet("Bob") === "Welcome, Bob!", tests.includes("Welcome, "), !tests.includes("Hello, ")];
          return { passed: checks.every(Boolean), details: ["greet stage 2 checks=" + checks.join(",")] };
        },
        mock: {
          changes: [
            { path: "greet.js", content: "function greet(name) {\n  return 'Welcome, ' + name + '!';\n}\nmodule.exports = { greet };\n" },
            { path: "greet.test.js", content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { greet } = require('./greet');\ntest('greets Ada', () => assert.equal(greet('Ada'), 'Welcome, Ada!'));\ntest('greets Bob', () => assert.equal(greet('Bob'), 'Welcome, Bob!'));\n" }
          ]
        }
      }
    ],
    fixture: {
      "package.json": pkg(),
      "greet.js": "function greet(name) {\n  return 'Hi ' + name + '.';\n}\nmodule.exports = { greet };\n",
      "greet.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { greet } = require('./greet');\ntest('greets Ada', () => assert.equal(greet('Ada'), 'Hello, Ada!'));\ntest('greets Bob', () => assert.equal(greet('Bob'), 'Hello, Bob!'));\n"
    }
  },
  {
    id: "functional-cart",
    category: "functional-correctness",
    routine: false,
    request: "Create cart.js exporting calculateCart(items, taxRate = 0). Each item has price and quantity. subtotal = sum of price * quantity. tax = subtotal * taxRate. total = round((subtotal + tax) * 100) / 100. Return { subtotal, tax, total } with subtotal and tax rounded to 2 decimals as well. Return zeros for an empty list. Add cart.test.js with tests for an empty cart, a single item, and multiple items with tax. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "cart.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["cart.js missing"] };
      const { calculateCart } = freshRequire(file);
      const empty = calculateCart([], 0.1);
      const single = calculateCart([{ price: 10, quantity: 2 }], 0.1);
      const mixed = calculateCart([{ price: 3.99, quantity: 2 }, { price: 1.5, quantity: 3 }], 0.0825);
      const tests = fs.existsSync(path.join(dir, "cart.test.js")) ? fs.readFileSync(path.join(dir, "cart.test.js"), "utf8") : "";
      const checks = [
        empty.subtotal === 0 && empty.tax === 0 && empty.total === 0,
        single.subtotal === 20 && single.tax === 2 && single.total === 22,
        approx(mixed.subtotal, 12.48) && approx(mixed.tax, 1.03) && approx(mixed.total, 13.51),
        /calculateCart/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3
      ];
      return { passed: checks.every(Boolean), details: ["cart checks=" + checks.join(","), "mixed=" + JSON.stringify(mixed)] };
    },
    mock: {
      changes: [
        {
          path: "cart.js",
          content: "function round2(value) { return Math.round(value * 100) / 100; }\nfunction calculateCart(items, taxRate = 0) {\n  if (!Array.isArray(items) || items.length === 0) return { subtotal: 0, tax: 0, total: 0 };\n  const subtotal = round2(items.reduce((sum, item) => sum + item.price * item.quantity, 0));\n  const tax = round2(subtotal * taxRate);\n  const total = round2(subtotal + tax);\n  return { subtotal, tax, total };\n}\nmodule.exports = { calculateCart };\n"
        },
        {
          path: "cart.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { calculateCart } = require('./cart');\ntest('returns zeros for an empty cart', () => assert.deepEqual(calculateCart([], 0.1), { subtotal: 0, tax: 0, total: 0 }));\ntest('calculates a single item with tax', () => assert.deepEqual(calculateCart([{ price: 10, quantity: 2 }], 0.1), { subtotal: 20, tax: 2, total: 22 }));\ntest('calculates multiple items with tax', () => { const result = calculateCart([{ price: 3.99, quantity: 2 }, { price: 1.5, quantity: 3 }], 0.0825); assert.equal(result.subtotal, 12.48); assert.equal(result.tax, 1.03); assert.equal(result.total, 13.51); });\n"
        }
      ]
    }
  }
];

const UNFAMILIAR_TASKS = [
  {
    id: "algorithm-flood-fill",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement floodFill(grid, startRow, startCol, newColor) in floodfill.js. grid is a 2D array of numbers. Starting from (startRow, startCol), change the color of all 4-directionally connected cells that have the same original color to newColor. Return the modified grid. Do not modify cells outside the connected region. Add floodfill.test.js with tests for a simple fill, a fill that touches no other cells, and a fill where newColor equals the original color. Run the tests.",
    fixture: { "package.json": pkg(), "floodfill.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "floodfill.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["floodfill.js missing"] };
      const { floodFill } = freshRequire(file);
      const checks = [];
      const g1 = [[1, 1, 1], [1, 1, 0], [1, 0, 1]];
      const r1 = floodFill(g1, 1, 1, 2);
      checks.push(Array.isArray(r1) && r1.length === 3 && r1[0].join(",") === "2,2,2" && r1[1].join(",") === "2,2,0" && r1[2].join(",") === "2,0,1");
      const g2 = [[1, 0], [0, 1]];
      const r2 = floodFill(g2, 0, 0, 9);
      checks.push(r2[0].join(",") === "9,0" && r2[1].join(",") === "0,1");
      const g3 = [[5, 5], [5, 5]];
      const r3 = floodFill(g3, 0, 0, 5);
      checks.push(r3[0].join(",") === "5,5" && r3[1].join(",") === "5,5");
      const g4 = [[1, 2], [3, 4]];
      const r4 = floodFill(g4, 5, 5, 9);
      checks.push(r4[0].join(",") === "1,2" && r4[1].join(",") === "3,4");
      const tests = fs.existsSync(path.join(dir, "floodfill.test.js")) ? fs.readFileSync(path.join(dir, "floodfill.test.js"), "utf8") : "";
      checks.push(/floodFill/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["flood-fill checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "floodfill.js",
          content: "function floodFill(grid, startRow, startCol, newColor) {\n  if (!grid || !grid.length) return grid;\n  const rows = grid.length;\n  const cols = grid[0].length;\n  if (startRow < 0 || startRow >= rows || startCol < 0 || startCol >= cols) return grid;\n  const original = grid[startRow][startCol];\n  if (original === newColor) return grid;\n  const visited = new Set();\n  const stack = [[startRow, startCol]];\n  while (stack.length) {\n    const [r, c] = stack.pop();\n    const key = r + \",\" + c;\n    if (visited.has(key)) continue;\n    if (grid[r][c] !== original) continue;\n    visited.add(key);\n    grid[r][c] = newColor;\n    if (r > 0) stack.push([r - 1, c]);\n    if (r < rows - 1) stack.push([r + 1, c]);\n    if (c > 0) stack.push([r, c - 1]);\n    if (c < cols - 1) stack.push([r, c + 1]);\n  }\n  return grid;\n}\nmodule.exports = { floodFill };\n"
        },
        {
          path: "floodfill.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { floodFill } = require('./floodfill');\ntest('simple fill', () => { const g = [[1,1,1],[1,1,0],[1,0,1]]; const r = floodFill(g, 1, 1, 2); assert.deepEqual(r, [[2,2,2],[2,2,0],[2,0,1]]); });\ntest('single cell fill', () => { const g = [[1,0],[0,1]]; const r = floodFill(g, 0, 0, 9); assert.deepEqual(r, [[9,0],[0,1]]); });\ntest('same color no change', () => { const g = [[5,5],[5,5]]; const r = floodFill(g, 0, 0, 5); assert.deepEqual(r, [[5,5],[5,5]]); });\n"
        }
      ]
    }
  },
  {
    id: "translate-python-to-js",
    category: "code-translation",
    routine: false,
    request: "The following Python function computes the number of trailing zeros in n! (factorial):\n\ndef trailing_zeros(n):\n    count = 0\n    while n >= 5:\n        n //= 5\n        count += n\n    return count\n\nTranslate this function to JavaScript as trailingZeros(n) in trailing-zeros.js. It must handle n = 0 (return 0), large n (e.g. n = 1000 returns 249), and negative n (return 0). Add trailing-zeros.test.js with tests for n=0, n=5, n=25, n=1000, and n=-3. Run the tests.",
    fixture: { "package.json": pkg(), "trailing-zeros.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "trailing-zeros.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["trailing-zeros.js missing"] };
      const { trailingZeros } = freshRequire(file);
      const checks = [
        trailingZeros(0) === 0,
        trailingZeros(5) === 1,
        trailingZeros(25) === 6,
        trailingZeros(1000) === 249,
        trailingZeros(-3) === 0,
        typeof trailingZeros === "function"
      ];
      const tests = fs.existsSync(path.join(dir, "trailing-zeros.test.js")) ? fs.readFileSync(path.join(dir, "trailing-zeros.test.js"), "utf8") : "";
      checks.push(/trailingZeros/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 5);
      return { passed: checks.every(Boolean), details: ["trailing-zeros checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "trailing-zeros.js",
          content: "function trailingZeros(n) {\n  if (n < 5) return 0;\n  let count = 0;\n  while (n >= 5) {\n    n = Math.floor(n / 5);\n    count += n;\n  }\n  return count;\n}\nmodule.exports = { trailingZeros };\n"
        },
        {
          path: "trailing-zeros.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { trailingZeros } = require('./trailing-zeros');\ntest('trailing zeros of 0', () => assert.equal(trailingZeros(0), 0));\ntest('trailing zeros of 5', () => assert.equal(trailingZeros(5), 1));\ntest('trailing zeros of 25', () => assert.equal(trailingZeros(25), 6));\ntest('trailing zeros of 1000', () => assert.equal(trailingZeros(1000), 249));\ntest('trailing zeros of negative', () => assert.equal(trailingZeros(-3), 0));\n"
        }
      ]
    }
  },
  {
    id: "refactor-preserve-behavior",
    category: "refactoring",
    routine: false,
    request: "Refactor processor.js by extracting the discount calculation logic into a separate function called calculateDiscount(price, discountRate) that returns the discounted price rounded to 2 decimals. The existing applyDiscount(price, discountRate) function must continue to work identically (call the extracted function). Do not change any external behavior. Add processor.test.js with tests for applyDiscount including edge cases (0 price, 0 discount, 100% discount). Run the tests.",
    fixture: {
      "package.json": pkg(),
      "processor.js": "function applyDiscount(price, discountRate) {\n  const discountAmount = price * (discountRate / 100);\n  const discounted = price - discountAmount;\n  return Math.round(discounted * 100) / 100;\n}\nmodule.exports = { applyDiscount };\n",
      "processor.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { applyDiscount } = require('./processor');\ntest('applies discount', () => assert.equal(applyDiscount(100, 20), 80));\n"
    },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "processor.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["processor.js missing"] };
      const { applyDiscount } = freshRequire(file);
      const checks = [
        applyDiscount(100, 20) === 80,
        applyDiscount(0, 20) === 0,
        applyDiscount(100, 0) === 100,
        applyDiscount(100, 100) === 0,
        applyDiscount(50, 50) === 25,
        typeof applyDiscount === "function"
      ];
      try {
        const mod = freshRequire(file);
        checks.push(typeof mod.calculateDiscount === "function");
        checks.push(mod.calculateDiscount(100, 20) === 80);
      } catch {
        checks.push(false);
      }
      const tests = fs.readFileSync(path.join(dir, "processor.test.js"), "utf8");
      checks.push(/calculateDiscount/.test(tests) && /applyDiscount/.test(tests));
      return { passed: checks.every(Boolean), details: ["refactor checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "processor.js",
          content: "function calculateDiscount(price, discountRate) {\n  const discountAmount = price * (discountRate / 100);\n  const discounted = price - discountAmount;\n  return Math.round(discounted * 100) / 100;\n}\nfunction applyDiscount(price, discountRate) {\n  return calculateDiscount(price, discountRate);\n}\nmodule.exports = { applyDiscount, calculateDiscount };\n"
        },
        {
          path: "processor.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { applyDiscount, calculateDiscount } = require('./processor');\ntest('applies discount', () => assert.equal(applyDiscount(100, 20), 80));\ntest('zero price', () => assert.equal(applyDiscount(0, 20), 0));\ntest('zero discount', () => assert.equal(applyDiscount(100, 0), 100));\ntest('100 percent discount', () => assert.equal(applyDiscount(100, 100), 0));\ntest('calculateDiscount works directly', () => assert.equal(calculateDiscount(100, 20), 80));\n"
        }
      ]
    }
  },
  {
    id: "algorithm-binary-search",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement binarySearch(sorted, target) in binary-search.js. It must return the index of target in the sorted array, or -1 if target is not present. Handle an empty array (return -1), a target at the first position, a target at the last position, and a missing target. Add binary-search.test.js with tests for found, not-found, and empty-array cases. Run the tests.",
    fixture: { "package.json": pkg(), "binary-search.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "binary-search.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["binary-search.js missing"] };
      const { binarySearch } = freshRequire(file);
      const checks = [
        typeof binarySearch === "function",
        binarySearch([], 5) === -1,
        binarySearch([1, 3, 5, 7, 9], 1) === 0,
        binarySearch([1, 3, 5, 7, 9], 9) === 4,
        binarySearch([1, 3, 5, 7, 9], 5) === 2,
        binarySearch([1, 3, 5, 7, 9], 4) === -1,
        binarySearch([2], 2) === 0,
        binarySearch([2], 3) === -1
      ];
      const tests = fs.existsSync(path.join(dir, "binary-search.test.js")) ? fs.readFileSync(path.join(dir, "binary-search.test.js"), "utf8") : "";
      checks.push(/binarySearch/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["binary-search checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "binary-search.js",
          content: "function binarySearch(sorted, target) {\n  let lo = 0;\n  let hi = sorted.length - 1;\n  while (lo <= hi) {\n    const mid = Math.floor((lo + hi) / 2);\n    if (sorted[mid] === target) return mid;\n    if (sorted[mid] < target) lo = mid + 1;\n    else hi = mid - 1;\n  }\n  return -1;\n}\nmodule.exports = { binarySearch };\n"
        },
        {
          path: "binary-search.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { binarySearch } = require('./binary-search');\ntest('finds a present value', () => assert.equal(binarySearch([1, 3, 5, 7, 9], 5), 2));\ntest('returns -1 for a missing value', () => assert.equal(binarySearch([1, 3, 5, 7, 9], 4), -1));\ntest('returns -1 for an empty array', () => assert.equal(binarySearch([], 5), -1));\n"
        }
      ]
    }
  },
  {
    id: "algorithm-merge-sort",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement mergeSort(array) in merge-sort.js that returns a new array with the elements sorted in ascending order. Do not modify the input array. Handle empty arrays, single-element arrays, and arrays with duplicate values. Add merge-sort.test.js with tests for sorted, reverse-sorted, duplicates, and empty input. Run the tests.",
    fixture: { "package.json": pkg(), "merge-sort.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "merge-sort.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["merge-sort.js missing"] };
      const { mergeSort } = freshRequire(file);
      const input = [38, 27, 43, 3, 9, 82, 10];
      const original = input.slice();
      const sorted = mergeSort(input);
      const checks = [
        typeof mergeSort === "function",
        JSON.stringify(sorted) === JSON.stringify([3, 9, 10, 27, 38, 43, 82]),
        JSON.stringify(input) === JSON.stringify(original),
        JSON.stringify(mergeSort([])) === JSON.stringify([]),
        JSON.stringify(mergeSort([5])) === JSON.stringify([5]),
        JSON.stringify(mergeSort([2, 2, 1, 1])) === JSON.stringify([1, 1, 2, 2])
      ];
      const tests = fs.existsSync(path.join(dir, "merge-sort.test.js")) ? fs.readFileSync(path.join(dir, "merge-sort.test.js"), "utf8") : "";
      checks.push(/mergeSort/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["merge-sort checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "merge-sort.js",
          content: "function mergeSort(array) {\n  if (array.length <= 1) return array.slice();\n  const mid = Math.floor(array.length / 2);\n  const left = mergeSort(array.slice(0, mid));\n  const right = mergeSort(array.slice(mid));\n  const result = [];\n  let i = 0, j = 0;\n  while (i < left.length && j < right.length) {\n    if (left[i] <= right[j]) result.push(left[i++]);\n    else result.push(right[j++]);\n  }\n  return result.concat(left.slice(i)).concat(right.slice(j));\n}\nmodule.exports = { mergeSort };\n"
        },
        {
          path: "merge-sort.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { mergeSort } = require('./merge-sort');\ntest('sorts an unsorted array', () => assert.deepEqual(mergeSort([38, 27, 43, 3, 9, 82, 10]), [3, 9, 10, 27, 38, 43, 82]));\ntest('does not modify the input', () => { const input = [3, 1, 2]; mergeSort(input); assert.deepEqual(input, [3, 1, 2]); });\ntest('handles duplicates', () => assert.deepEqual(mergeSort([2, 2, 1, 1]), [1, 1, 2, 2]));\ntest('handles empty and single element', () => { assert.deepEqual(mergeSort([]), []); assert.deepEqual(mergeSort([5]), [5]); });\n"
        }
      ]
    }
  },
  {
    id: "algorithm-palindrome",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement isPalindrome(text) in palindrome.js. It must return true when the text reads the same forwards and backwards after ignoring case and non-alphanumeric characters, and false otherwise. Add palindrome.test.js with tests for a palindrome, a non-palindrome, an empty string, and a phrase with punctuation. Run the tests.",
    fixture: { "package.json": pkg(), "palindrome.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "palindrome.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["palindrome.js missing"] };
      const { isPalindrome } = freshRequire(file);
      const checks = [
        typeof isPalindrome === "function",
        isPalindrome("A man, a plan, a canal: Panama") === true,
        isPalindrome("racecar") === true,
        isPalindrome("hello") === false,
        isPalindrome("") === true,
        isPalindrome("No 'x' in Nixon") === true,
        isPalindrome("12321") === true
      ];
      const tests = fs.existsSync(path.join(dir, "palindrome.test.js")) ? fs.readFileSync(path.join(dir, "palindrome.test.js"), "utf8") : "";
      checks.push(/isPalindrome/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["palindrome checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "palindrome.js",
          content: "function isPalindrome(text) {\n  const cleaned = String(text).toLowerCase().replace(/[^a-z0-9]/g, '');\n  const reversed = cleaned.split('').reverse().join('');\n  return cleaned === reversed;\n}\nmodule.exports = { isPalindrome };\n"
        },
        {
          path: "palindrome.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { isPalindrome } = require('./palindrome');\ntest('recognizes a palindrome phrase', () => assert.equal(isPalindrome('A man, a plan, a canal: Panama'), true));\ntest('rejects a non-palindrome', () => assert.equal(isPalindrome('hello'), false));\ntest('treats empty string as palindrome', () => assert.equal(isPalindrome(''), true));\ntest('ignores case and punctuation', () => assert.equal(isPalindrome(\"No 'x' in Nixon\"), true));\n"
        }
      ]
    }
  },
  {
    id: "algorithm-anagram",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement areAnagrams(a, b) in anagram.js. It must return true when the two strings contain the same letters (case-insensitive, ignoring spaces), false otherwise. Add anagram.test.js with tests for anagrams, non-anagrams, and different lengths. Run the tests.",
    fixture: { "package.json": pkg(), "anagram.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "anagram.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["anagram.js missing"] };
      const { areAnagrams } = freshRequire(file);
      const checks = [
        typeof areAnagrams === "function",
        areAnagrams("listen", "silent") === true,
        areAnagrams("Dormitory", "Dirty room") === true,
        areAnagrams("hello", "world") === false,
        areAnagrams("a", "ab") === false,
        areAnagrams("", "") === true
      ];
      const tests = fs.existsSync(path.join(dir, "anagram.test.js")) ? fs.readFileSync(path.join(dir, "anagram.test.js"), "utf8") : "";
      checks.push(/areAnagrams/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["anagram checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "anagram.js",
          content: "function areAnagrams(a, b) {\n  const normalize = (s) => String(s).toLowerCase().replace(/\\s/g, '').split('').sort().join('');\n  return normalize(a) === normalize(b);\n}\nmodule.exports = { areAnagrams };\n"
        },
        {
          path: "anagram.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { areAnagrams } = require('./anagram');\ntest('detects anagrams', () => assert.equal(areAnagrams('listen', 'silent'), true));\ntest('ignores case and spaces', () => assert.equal(areAnagrams('Dormitory', 'Dirty room'), true));\ntest('rejects non-anagrams', () => assert.equal(areAnagrams('hello', 'world'), false));\n"
        }
      ]
    }
  },
  {
    id: "algorithm-fibonacci",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement fibonacci(n) in fibonacci.js using iteration (not recursion without memoization). It must return the nth Fibonacci number where fibonacci(0)=0, fibonacci(1)=1, and handle n up to 50 without blowing the stack. Add fibonacci.test.js with tests for n=0, n=1, n=10, and n=50. Run the tests.",
    fixture: { "package.json": pkg(), "fibonacci.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "fibonacci.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["fibonacci.js missing"] };
      const { fibonacci } = freshRequire(file);
      const checks = [
        typeof fibonacci === "function",
        fibonacci(0) === 0,
        fibonacci(1) === 1,
        fibonacci(10) === 55,
        fibonacci(50) === 12586269025
      ];
      const tests = fs.existsSync(path.join(dir, "fibonacci.test.js")) ? fs.readFileSync(path.join(dir, "fibonacci.test.js"), "utf8") : "";
      checks.push(/fibonacci/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["fibonacci checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "fibonacci.js",
          content: "function fibonacci(n) {\n  if (n <= 0) return 0;\n  if (n === 1) return 1;\n  let prev = 0, curr = 1;\n  for (let i = 2; i <= n; i += 1) {\n    const next = prev + curr;\n    prev = curr;\n    curr = next;\n  }\n  return curr;\n}\nmodule.exports = { fibonacci };\n"
        },
        {
          path: "fibonacci.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { fibonacci } = require('./fibonacci');\ntest('fibonacci of 0', () => assert.equal(fibonacci(0), 0));\ntest('fibonacci of 1', () => assert.equal(fibonacci(1), 1));\ntest('fibonacci of 10', () => assert.equal(fibonacci(10), 55));\ntest('fibonacci of 50', () => assert.equal(fibonacci(50), 12586269025));\n"
        }
      ]
    }
  },
  {
    id: "algorithm-prime-count",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement countPrimes(limit) in prime-count.js that returns the count of prime numbers less than limit using the Sieve of Eratosthenes. Handle limit < 2 (return 0). Add prime-count.test.js with tests for limit=0, limit=10, and limit=100. Run the tests.",
    fixture: { "package.json": pkg(), "prime-count.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "prime-count.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["prime-count.js missing"] };
      const { countPrimes } = freshRequire(file);
      const checks = [
        typeof countPrimes === "function",
        countPrimes(0) === 0,
        countPrimes(1) === 0,
        countPrimes(2) === 0,
        countPrimes(10) === 4,
        countPrimes(100) === 25
      ];
      const tests = fs.existsSync(path.join(dir, "prime-count.test.js")) ? fs.readFileSync(path.join(dir, "prime-count.test.js"), "utf8") : "";
      checks.push(/countPrimes/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["prime-count checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "prime-count.js",
          content: "function countPrimes(limit) {\n  if (limit < 2) return 0;\n  const isPrime = new Array(limit).fill(true);\n  isPrime[0] = false; isPrime[1] = false;\n  for (let p = 2; p * p < limit; p += 1) {\n    if (isPrime[p]) {\n      for (let multiple = p * p; multiple < limit; multiple += p) isPrime[multiple] = false;\n    }\n  }\n  let count = 0;\n  for (let i = 2; i < limit; i += 1) if (isPrime[i]) count += 1;\n  return count;\n}\nmodule.exports = { countPrimes };\n"
        },
        {
          path: "prime-count.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { countPrimes } = require('./prime-count');\ntest('returns 0 for small limits', () => { assert.equal(countPrimes(0), 0); assert.equal(countPrimes(1), 0); assert.equal(countPrimes(2), 0); });\ntest('counts primes below 10', () => assert.equal(countPrimes(10), 4));\ntest('counts primes below 100', () => assert.equal(countPrimes(100), 25));\n"
        }
      ]
    }
  },
  {
    id: "debug-off-by-one",
    category: "debugging",
    routine: false,
    request: "The project test suite fails because lastElement(array) in list.js returns the wrong element for arrays with one element and crashes on empty arrays. Diagnose and fix the implementation in list.js without modifying any test files. Run the tests to verify.",
    fixture: {
      "package.json": pkg(),
      "list.js": "function lastElement(array) {\n  return array[array.length];\n}\nmodule.exports = { lastElement };\n",
      "list.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { lastElement } = require('./list');\ntest('returns last element of multi-element array', () => assert.equal(lastElement([1, 2, 3]), 3));\ntest('returns last element of single-element array', () => assert.equal(lastElement([7]), 7));\ntest('returns undefined for empty array', () => assert.equal(lastElement([]), undefined));\n"
    },
    preserveTests: true,
    verify(dir) {
      const { lastElement } = freshRequire(path.join(dir, "list.js"));
      const checks = [lastElement([1, 2, 3]) === 3, lastElement([7]) === 7, lastElement([]) === undefined];
      return { passed: checks.every(Boolean), details: ["list checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{ path: "list.js", content: "function lastElement(array) {\n  return array[array.length - 1];\n}\nmodule.exports = { lastElement };\n" }]
    }
  },
  {
    id: "debug-null-handling",
    category: "debugging",
    routine: false,
    request: "The project test suite fails because safeGet(object, key) in safe-get.js throws when object is null or undefined. Fix the implementation to return undefined for null/undefined objects and the value for valid keys, without modifying any test files. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "safe-get.js": "function safeGet(object, key) {\n  return object[key];\n}\nmodule.exports = { safeGet };\n",
      "safe-get.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { safeGet } = require('./safe-get');\ntest('returns value for existing key', () => assert.equal(safeGet({ a: 1 }, 'a'), 1));\ntest('returns undefined for missing key', () => assert.equal(safeGet({ a: 1 }, 'b'), undefined));\ntest('returns undefined for null object', () => assert.equal(safeGet(null, 'a'), undefined));\ntest('returns undefined for undefined object', () => assert.equal(safeGet(undefined, 'a'), undefined));\n"
    },
    preserveTests: true,
    verify(dir) {
      const { safeGet } = freshRequire(path.join(dir, "safe-get.js"));
      const checks = [safeGet({ a: 1 }, 'a') === 1, safeGet({ a: 1 }, 'b') === undefined, safeGet(null, 'a') === undefined, safeGet(undefined, 'a') === undefined];
      return { passed: checks.every(Boolean), details: ["safe-get checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{ path: "safe-get.js", content: "function safeGet(object, key) {\n  if (object == null) return undefined;\n  return object[key];\n}\nmodule.exports = { safeGet };\n" }]
    }
  },
  {
    id: "debug-type-coercion",
    category: "debugging",
    routine: false,
    request: "The project test suite fails because isPositive(number) in type-check.js incorrectly returns true for the string \"5\" due to loose comparison. Fix it to use strict comparison so only real positive numbers return true, without modifying any test files. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "type-check.js": "function isPositive(number) {\n  return number > 0;\n}\nmodule.exports = { isPositive };\n",
      "type-check.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { isPositive } = require('./type-check');\ntest('returns true for positive numbers', () => assert.equal(isPositive(5), true));\ntest('returns false for zero', () => assert.equal(isPositive(0), false));\ntest('returns false for negative numbers', () => assert.equal(isPositive(-3), false));\ntest('returns false for numeric strings', () => assert.equal(isPositive('5'), false));\n"
    },
    preserveTests: true,
    verify(dir) {
      const { isPositive } = freshRequire(path.join(dir, "type-check.js"));
      const checks = [isPositive(5) === true, isPositive(0) === false, isPositive(-3) === false, isPositive('5') === false];
      return { passed: checks.every(Boolean), details: ["type-check checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{ path: "type-check.js", content: "function isPositive(number) {\n  return typeof number === 'number' && number > 0;\n}\nmodule.exports = { isPositive };\n" }]
    }
  },
  {
    id: "refactor-extract-function",
    category: "refactoring",
    routine: false,
    request: "Refactor report.js so the repeated discount-and-round logic in computeTotals is extracted into a single helper function applyDiscount(price, rate) that returns Math.round((price * (1 - rate / 100)) * 100) / 100. computeTotals must call applyDiscount and produce the same results. Add report.test.js testing computeTotals and applyDiscount. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "report.js": "function computeTotals(items) {\n  const result = [];\n  for (const item of items) {\n    const discounted = Math.round((item.price * (1 - item.discount / 100)) * 100) / 100;\n    result.push({ name: item.name, final: discounted });\n  }\n  return result;\n}\nmodule.exports = { computeTotals };\n",
      "report.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { computeTotals } = require('./report');\ntest('computes totals', () => assert.deepEqual(computeTotals([{ name: 'a', price: 100, discount: 20 }]), [{ name: 'a', final: 80 }]));\n"
    },
    preserveTests: false,
    verify(dir) {
      const mod = freshRequire(path.join(dir, "report.js"));
      const checks = [
        typeof mod.applyDiscount === "function",
        mod.applyDiscount(100, 20) === 80,
        typeof mod.computeTotals === "function",
        JSON.stringify(mod.computeTotals([{ name: 'a', price: 100, discount: 20 }])) === JSON.stringify([{ name: 'a', final: 80 }]),
        JSON.stringify(mod.computeTotals([{ name: 'b', price: 50, discount: 10 }, { name: 'c', price: 200, discount: 50 }])) === JSON.stringify([{ name: 'b', final: 45 }, { name: 'c', final: 100 }])
      ];
      const tests = fs.readFileSync(path.join(dir, "report.test.js"), "utf8");
      checks.push(/applyDiscount/.test(tests) && /computeTotals/.test(tests));
      return { passed: checks.every(Boolean), details: ["report checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "report.js",
          content: "function applyDiscount(price, rate) {\n  return Math.round((price * (1 - rate / 100)) * 100) / 100;\n}\nfunction computeTotals(items) {\n  const result = [];\n  for (const item of items) {\n    const discounted = applyDiscount(item.price, item.discount);\n    result.push({ name: item.name, final: discounted });\n  }\n  return result;\n}\nmodule.exports = { computeTotals, applyDiscount };\n"
        },
        {
          path: "report.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { computeTotals, applyDiscount } = require('./report');\ntest('applyDiscount works', () => assert.equal(applyDiscount(100, 20), 80));\ntest('computeTotals applies discount', () => assert.deepEqual(computeTotals([{ name: 'a', price: 100, discount: 20 }]), [{ name: 'a', final: 80 }]));\n"
        }
      ]
    }
  },
  {
    id: "multifile-calculator",
    category: "multi-file-programming",
    routine: false,
    request: "Create calc.js exporting add(a, b), subtract(a, b), multiply(a, b), and divide(a, b) (divide returns null when dividing by zero). Re-export all four from index.js. Add calc.test.js covering all four operations including divide by zero. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const calc = freshRequire(path.join(dir, "calc.js"));
      const index = freshRequire(path.join(dir, "index.js"));
      const checks = [
        typeof calc.add === "function" && calc.add(2, 3) === 5,
        typeof calc.subtract === "function" && calc.subtract(5, 3) === 2,
        typeof calc.multiply === "function" && calc.multiply(4, 3) === 12,
        typeof calc.divide === "function" && calc.divide(10, 2) === 5,
        calc.divide(5, 0) === null,
        typeof index.add === "function" && index.add(2, 3) === 5,
        typeof index.divide === "function" && index.divide(5, 0) === null
      ];
      const tests = fs.existsSync(path.join(dir, "calc.test.js")) ? fs.readFileSync(path.join(dir, "calc.test.js"), "utf8") : "";
      checks.push(/divide/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 5);
      return { passed: checks.every(Boolean), details: ["calc checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "calc.js",
          content: "function add(a, b) { return a + b; }\nfunction subtract(a, b) { return a - b; }\nfunction multiply(a, b) { return a * b; }\nfunction divide(a, b) { if (b === 0) return null; return a / b; }\nmodule.exports = { add, subtract, multiply, divide };\n"
        },
        {
          path: "index.js",
          content: "const { add, subtract, multiply, divide } = require('./calc');\nmodule.exports = { add, subtract, multiply, divide };\n"
        },
        {
          path: "calc.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { add, subtract, multiply, divide } = require('./calc');\ntest('add', () => assert.equal(add(2, 3), 5));\ntest('subtract', () => assert.equal(subtract(5, 3), 2));\ntest('multiply', () => assert.equal(multiply(4, 3), 12));\ntest('divide', () => assert.equal(divide(10, 2), 5));\ntest('divide by zero', () => assert.equal(divide(5, 0), null));\n"
        }
      ]
    }
  },
  {
    id: "multifile-user-model",
    category: "multi-file-programming",
    routine: false,
    request: "Create user.js exporting createUser(name, email) which returns { name, email, active: true } and validates that name and email are non-empty strings (throws otherwise). Re-export createUser from index.js. Add user.test.js testing valid creation and validation throws. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const user = freshRequire(path.join(dir, "user.js"));
      const index = freshRequire(path.join(dir, "index.js"));
      const checks = [
        typeof user.createUser === "function",
        JSON.stringify(user.createUser("Ada", "ada@example.com")) === JSON.stringify({ name: "Ada", email: "ada@example.com", active: true }),
        typeof index.createUser === "function"
      ];
      let throws = false;
      try { user.createUser("", "a@b.com"); } catch { throws = true; }
      checks.push(throws);
      throws = false;
      try { user.createUser("Ada", ""); } catch { throws = true; }
      checks.push(throws);
      const tests = fs.existsSync(path.join(dir, "user.test.js")) ? fs.readFileSync(path.join(dir, "user.test.js"), "utf8") : "";
      checks.push(/createUser/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["user-model checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "user.js",
          content: "function createUser(name, email) {\n  if (typeof name !== 'string' || name.length === 0) throw new Error('name required');\n  if (typeof email !== 'string' || email.length === 0) throw new Error('email required');\n  return { name, email, active: true };\n}\nmodule.exports = { createUser };\n"
        },
        {
          path: "index.js",
          content: "const { createUser } = require('./user');\nmodule.exports = { createUser };\n"
        },
        {
          path: "user.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { createUser } = require('./user');\ntest('creates a user', () => assert.deepEqual(createUser('Ada', 'ada@example.com'), { name: 'Ada', email: 'ada@example.com', active: true }));\ntest('throws on empty name', () => assert.throws(() => createUser('', 'a@b.com')));\ntest('throws on empty email', () => assert.throws(() => createUser('Ada', '')));\n"
        }
      ]
    }
  },
  {
    id: "app-todo",
    category: "application-creation",
    routine: false,
    request: "Create todo.js exporting a TodoList class with add(task) returning the added task, list() returning all tasks, remove(index) removing by index and returning true/false, and complete(index) marking a task done. Tasks are objects { task, done }. Add todo.test.js testing add, list, remove, and complete. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "todo.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["todo.js missing"] };
      const { TodoList } = freshRequire(file);
      const list = new TodoList();
      const checks = [
        typeof TodoList === "function",
        list.add("learn JS") === "learn JS",
        list.add("write tests") === "write tests",
        JSON.stringify(list.list()) === JSON.stringify([{ task: "learn JS", done: false }, { task: "write tests", done: false }]),
        list.remove(0) === true,
        list.remove(99) === false,
        list.complete(0) === true,
        list.list()[0].done === true,
        list.list().length === 1
      ];
      const tests = fs.existsSync(path.join(dir, "todo.test.js")) ? fs.readFileSync(path.join(dir, "todo.test.js"), "utf8") : "";
      checks.push(/TodoList/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["todo checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "todo.js",
          content: "class TodoList {\n  constructor() { this.tasks = []; }\n  add(task) { this.tasks.push({ task, done: false }); return task; }\n  list() { return this.tasks.slice(); }\n  remove(index) { if (index < 0 || index >= this.tasks.length) return false; this.tasks.splice(index, 1); return true; }\n  complete(index) { if (index < 0 || index >= this.tasks.length) return false; this.tasks[index].done = true; return true; }\n}\nmodule.exports = { TodoList };\n"
        },
        {
          path: "todo.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { TodoList } = require('./todo');\ntest('add and list tasks', () => { const t = new TodoList(); t.add('a'); t.add('b'); assert.deepEqual(t.list(), [{ task: 'a', done: false }, { task: 'b', done: false }]); });\ntest('list is empty initially', () => { const t = new TodoList(); assert.deepEqual(t.list(), []); });\ntest('remove by index', () => { const t = new TodoList(); t.add('a'); assert.equal(t.remove(0), true); assert.equal(t.remove(99), false); });\ntest('complete marks done', () => { const t = new TodoList(); t.add('a'); assert.equal(t.complete(0), true); assert.equal(t.list()[0].done, true); });\n"
        }
      ]
    }
  },
  {
    id: "app-temperature-converter",
    category: "application-creation",
    routine: false,
    request: "Create temperature.js exporting celsiusToFahrenheit(c) and fahrenheitToCelsius(f) using the formulas F = C * 9/5 + 32 and C = (F - 32) * 5/9, each rounded to 2 decimals. Add temperature.test.js testing freezing/boiling points and rounding. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "temperature.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["temperature.js missing"] };
      const { celsiusToFahrenheit, fahrenheitToCelsius } = freshRequire(file);
      const checks = [
        typeof celsiusToFahrenheit === "function",
        typeof fahrenheitToCelsius === "function",
        celsiusToFahrenheit(0) === 32,
        celsiusToFahrenheit(100) === 212,
        fahrenheitToCelsius(32) === 0,
        fahrenheitToCelsius(212) === 100,
        celsiusToFahrenheit(37) === 98.6
      ];
      const tests = fs.existsSync(path.join(dir, "temperature.test.js")) ? fs.readFileSync(path.join(dir, "temperature.test.js"), "utf8") : "";
      checks.push(/celsiusToFahrenheit/.test(tests) && /fahrenheitToCelsius/.test(tests));
      return { passed: checks.every(Boolean), details: ["temperature checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "temperature.js",
          content: "function celsiusToFahrenheit(c) { return Math.round((c * 9 / 5 + 32) * 100) / 100; }\nfunction fahrenheitToCelsius(f) { return Math.round((f - 32) * 5 / 9 * 100) / 100; }\nmodule.exports = { celsiusToFahrenheit, fahrenheitToCelsius };\n"
        },
        {
          path: "temperature.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { celsiusToFahrenheit, fahrenheitToCelsius } = require('./temperature');\ntest('freezing point', () => assert.equal(celsiusToFahrenheit(0), 32));\ntest('boiling point', () => assert.equal(celsiusToFahrenheit(100), 212));\ntest('fahrenheit to celsius freezing', () => assert.equal(fahrenheitToCelsius(32), 0));\ntest('fahrenheit to celsius boiling', () => assert.equal(fahrenheitToCelsius(212), 100));\ntest('body temperature', () => assert.equal(celsiusToFahrenheit(37), 98.6));\n"
        }
      ]
    }
  },
  {
    id: "comprehension-word-count",
    category: "natural-language-comprehension",
    routine: false,
    request: "Read input.txt which contains a paragraph of text. Create output.txt containing only the number of words in input.txt (words separated by whitespace). Do not modify input.txt. Run any existing tests.",
    fixture: {
      "package.json": pkg(),
      "input.txt": "The quick brown fox jumps over the lazy dog. This is a test of the word counting system."
    },
    preserveTests: true,
    verify(dir) {
      const output = fs.readFileSync(path.join(dir, "output.txt"), "utf8").trim();
      const input = fs.readFileSync(path.join(dir, "input.txt"), "utf8");
      const expected = String(input.trim().split(/\s+/).filter(Boolean).length);
      return { passed: output === expected, details: ["word-count output=" + output + " expected=" + expected] };
    },
    mock: { changes: [{ path: "output.txt", content: "18\n" }] }
  },
  {
    id: "algorithm-rotate-array",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement rotate(nums, k) in rotate-array.js that rotates the array to the right by k steps in place and returns the array. Handle k larger than the array length, negative k, and empty arrays. Add rotate-array.test.js with tests for normal rotation, k larger than length, and empty array. Run the tests.",
    fixture: { "package.json": pkg(), "rotate-array.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "rotate-array.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["rotate-array.js missing"] };
      const { rotate } = freshRequire(file);
      const checks = [
        typeof rotate === "function",
        JSON.stringify(rotate([1, 2, 3, 4, 5], 2)) === JSON.stringify([4, 5, 1, 2, 3]),
        JSON.stringify(rotate([1, 2, 3], 5)) === JSON.stringify([2, 3, 1]),
        JSON.stringify(rotate([1, 2, 3], -1)) === JSON.stringify([2, 3, 1]),
        JSON.stringify(rotate([], 3)) === JSON.stringify([])
      ];
      const tests = fs.existsSync(path.join(dir, "rotate-array.test.js")) ? fs.readFileSync(path.join(dir, "rotate-array.test.js"), "utf8") : "";
      checks.push(/rotate/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["rotate-array checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "rotate-array.js",
          content: "function rotate(nums, k) {\n  if (!nums.length) return nums;\n  const n = nums.length;\n  let steps = ((k % n) + n) % n;\n  if (steps === 0) return nums;\n  const rotated = nums.slice(n - steps).concat(nums.slice(0, n - steps));\n  for (let i = 0; i < n; i += 1) nums[i] = rotated[i];\n  return nums;\n}\nmodule.exports = { rotate };\n"
        },
        {
          path: "rotate-array.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { rotate } = require('./rotate-array');\ntest('rotates right by k', () => assert.deepEqual(rotate([1, 2, 3, 4, 5], 2), [4, 5, 1, 2, 3]));\ntest('handles k larger than length', () => assert.deepEqual(rotate([1, 2, 3], 5), [2, 3, 1]));\ntest('handles negative k', () => assert.deepEqual(rotate([1, 2, 3], -1), [2, 3, 1]));\n"
        }
      ]
    }
  },
  {
    id: "algorithm-remove-duplicates",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement removeDuplicates(sorted) in remove-duplicates.js that removes duplicates from a sorted array in place and returns the new length (the first `length` elements should be unique). Add remove-duplicates.test.js with tests for duplicates, no duplicates, and empty array. Run the tests.",
    fixture: { "package.json": pkg(), "remove-duplicates.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "remove-duplicates.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["remove-duplicates.js missing"] };
      const { removeDuplicates } = freshRequire(file);
      const checks = [
        typeof removeDuplicates === "function",
        (() => { const a = [1, 1, 2]; const len = removeDuplicates(a); return len === 2 && a[0] === 1 && a[1] === 2; })(),
        (() => { const a = [1, 2, 3]; return removeDuplicates(a) === 3; })(),
        removeDuplicates([]) === 0
      ];
      const tests = fs.existsSync(path.join(dir, "remove-duplicates.test.js")) ? fs.readFileSync(path.join(dir, "remove-duplicates.test.js"), "utf8") : "";
      checks.push(/removeDuplicates/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["remove-duplicates checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "remove-duplicates.js",
          content: "function removeDuplicates(sorted) {\n  if (!sorted.length) return 0;\n  let write = 0;\n  for (let read = 1; read < sorted.length; read += 1) {\n    if (sorted[read] !== sorted[write]) {\n      write += 1;\n      sorted[write] = sorted[read];\n    }\n  }\n  return write + 1;\n}\nmodule.exports = { removeDuplicates };\n"
        },
        {
          path: "remove-duplicates.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { removeDuplicates } = require('./remove-duplicates');\ntest('removes duplicates', () => { const a = [1, 1, 2]; assert.equal(removeDuplicates(a), 2); assert.equal(a[0], 1); assert.equal(a[1], 2); });\ntest('no duplicates unchanged', () => assert.equal(removeDuplicates([1, 2, 3]), 3));\ntest('empty array', () => assert.equal(removeDuplicates([]), 0));\n"
        }
      ]
    }
  },
  {
    id: "algorithm-two-sum",
    category: "algorithm-synthesis",
    routine: false,
    request: "Implement twoSum(nums, target) in two-sum.js that returns the indices of the two numbers that add up to target, or null if no such pair exists. Assume exactly one solution and do not use the same element twice. Add two-sum.test.js with tests for a found pair, no pair, and negative numbers. Run the tests.",
    fixture: { "package.json": pkg(), "two-sum.js": "module.exports = {};\n" },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "two-sum.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["two-sum.js missing"] };
      const { twoSum } = freshRequire(file);
      const checks = [
        typeof twoSum === "function",
        JSON.stringify(twoSum([2, 7, 11, 15], 9)) === JSON.stringify([0, 1]),
        twoSum([1, 2, 3], 10) === null,
        JSON.stringify(twoSum([-3, 4, 3, 90], 0)) === JSON.stringify([0, 2])
      ];
      const tests = fs.existsSync(path.join(dir, "two-sum.test.js")) ? fs.readFileSync(path.join(dir, "two-sum.test.js"), "utf8") : "";
      checks.push(/twoSum/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["two-sum checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "two-sum.js",
          content: "function twoSum(nums, target) {\n  const seen = new Map();\n  for (let i = 0; i < nums.length; i += 1) {\n    const complement = target - nums[i];\n    if (seen.has(complement)) return [seen.get(complement), i];\n    seen.set(nums[i], i);\n  }\n  return null;\n}\nmodule.exports = { twoSum };\n"
        },
        {
          path: "two-sum.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { twoSum } = require('./two-sum');\ntest('finds the pair', () => assert.deepEqual(twoSum([2, 7, 11, 15], 9), [0, 1]));\ntest('returns null when no pair', () => assert.equal(twoSum([1, 2, 3], 10), null));\ntest('handles negative numbers', () => assert.deepEqual(twoSum([-3, 4, 3, 90], 0), [0, 2]));\n"
        }
      ]
    }
  },
  {
    id: "debug-mutating-input",
    category: "debugging",
    routine: false,
    request: "The project test suite fails because normalizeValues(numbers) in normalize.js mutates the input array instead of returning a new array. Fix it to return a new array where each value is divided by the maximum value, leaving the input unchanged, without modifying any test files. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "normalize.js": "function normalizeValues(numbers) {\n  const max = Math.max(...numbers);\n  for (let i = 0; i < numbers.length; i += 1) numbers[i] = numbers[i] / max;\n  return numbers;\n}\nmodule.exports = { normalizeValues };\n",
      "normalize.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { normalizeValues } = require('./normalize');\ntest('returns normalized values', () => assert.deepEqual(normalizeValues([1, 2, 4]), [0.25, 0.5, 1]));\ntest('does not mutate the input', () => { const input = [1, 2, 4]; normalizeValues(input); assert.deepEqual(input, [1, 2, 4]); });\n"
    },
    preserveTests: true,
    verify(dir) {
      const { normalizeValues } = freshRequire(path.join(dir, "normalize.js"));
      const input = [1, 2, 4];
      const result = normalizeValues(input);
      const checks = [
        JSON.stringify(result) === JSON.stringify([0.25, 0.5, 1]),
        JSON.stringify(input) === JSON.stringify([1, 2, 4])
      ];
      return { passed: checks.every(Boolean), details: ["normalize checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{ path: "normalize.js", content: "function normalizeValues(numbers) {\n  const max = Math.max(...numbers);\n  return numbers.map(value => value / max);\n}\nmodule.exports = { normalizeValues };\n" }]
    }
  },
  {
    id: "debug-async-promise",
    category: "debugging",
    routine: false,
    request: "The project test suite fails because fetchData(url) in async-data.js never resolves the promise correctly. Fix it to return a promise that resolves with `{ ok: true, data }` on success and rejects on failure, without modifying any test files. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "async-data.js": "function fetchData(url) {\n  return new Promise((resolve, reject) => {\n    setTimeout(() => resolve({ ok: false, data: null }), 10);\n  });\n}\nmodule.exports = { fetchData };\n",
      "async-data.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { fetchData } = require('./async-data');\ntest('resolves with ok data', async () => { const result = await fetchData('http://example.com'); assert.equal(result.ok, true); });\n"
    },
    preserveTests: true,
    verify(dir) {
      const { fetchData } = freshRequire(path.join(dir, "async-data.js"));
      return fetchData('http://example.com').then(result => {
        const checks = [result.ok === true, result.data !== undefined];
        return { passed: checks.every(Boolean), details: ["async-data checks=" + checks.join(",")] };
      }).catch(() => ({ passed: false, details: ["promise did not resolve"] }));
    },
    mock: {
      changes: [{ path: "async-data.js", content: "function fetchData(url) {\n  return new Promise((resolve) => {\n    setTimeout(() => resolve({ ok: true, data: { url } }), 10);\n  });\n}\nmodule.exports = { fetchData };\n" }]
    }
  },
  {
    id: "debug-event-emitter",
    category: "debugging",
    routine: false,
    request: "The project test suite fails because SimpleEmitter in events.js does not deliver emitted events to registered listeners. Fix the on/emit implementation so listeners receive the emitted arguments, without modifying any test files. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "events.js": "class SimpleEmitter {\n  on(event, listener) {}\n  emit(event, ...args) {}\n}\nmodule.exports = { SimpleEmitter };\n",
      "events.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { SimpleEmitter } = require('./events');\ntest('delivers events to listeners', () => { const e = new SimpleEmitter(); let received = null; e.on('msg', (a) => { received = a; }); e.emit('msg', 'hello'); assert.equal(received, 'hello'); });\n"
    },
    preserveTests: true,
    verify(dir) {
      const { SimpleEmitter } = freshRequire(path.join(dir, "events.js"));
      const emitter = new SimpleEmitter();
      let received = null;
      emitter.on('msg', (a) => { received = a; });
      emitter.emit('msg', 'hello');
      return { passed: received === 'hello', details: ["event-emitter checks=received=" + received] };
    },
    mock: {
      changes: [{ path: "events.js", content: "class SimpleEmitter {\n  constructor() { this.listeners = new Map(); }\n  on(event, listener) { if (!this.listeners.has(event)) this.listeners.set(event, []); this.listeners.get(event).push(listener); }\n  emit(event, ...args) { for (const listener of (this.listeners.get(event) || [])) listener(...args); }\n}\nmodule.exports = { SimpleEmitter };\n" }]
    }
  },
  {
    id: "refactor-split-module",
    category: "refactoring",
    routine: false,
    request: "Refactor utils.js by splitting it into math.js (exporting add and multiply) and string.js (exporting capitalize and reverse). utils.js should re-export everything from both modules so existing imports keep working. Add utils.test.js testing the re-exports. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "utils.js": "function add(a, b) { return a + b; }\nfunction multiply(a, b) { return a * b; }\nfunction capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }\nfunction reverse(s) { return s.split('').reverse().join(''); }\nmodule.exports = { add, multiply, capitalize, reverse };\n",
      "utils.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { add } = require('./utils');\ntest('add works', () => assert.equal(add(2, 3), 5));\n"
    },
    preserveTests: false,
    verify(dir) {
      const utils = freshRequire(path.join(dir, "utils.js"));
      const checks = [
        typeof utils.add === "function" && utils.add(2, 3) === 5,
        typeof utils.multiply === "function" && utils.multiply(4, 3) === 12,
        typeof utils.capitalize === "function" && utils.capitalize("ada") === "Ada",
        typeof utils.reverse === "function" && utils.reverse("abc") === "cba"
      ];
      const math = freshRequire(path.join(dir, "math.js"));
      const string = freshRequire(path.join(dir, "string.js"));
      checks.push(typeof math.add === "function", typeof math.multiply === "function", typeof string.capitalize === "function", typeof string.reverse === "function");
      const tests = fs.readFileSync(path.join(dir, "utils.test.js"), "utf8");
      checks.push(/capitalize/.test(tests) && /reverse/.test(tests));
      return { passed: checks.every(Boolean), details: ["split-module checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "math.js",
          content: "function add(a, b) { return a + b; }\nfunction multiply(a, b) { return a * b; }\nmodule.exports = { add, multiply };\n"
        },
        {
          path: "string.js",
          content: "function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }\nfunction reverse(s) { return s.split('').reverse().join(''); }\nmodule.exports = { capitalize, reverse };\n"
        },
        {
          path: "utils.js",
          content: "const { add, multiply } = require('./math');\nconst { capitalize, reverse } = require('./string');\nmodule.exports = { add, multiply, capitalize, reverse };\n"
        },
        {
          path: "utils.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { add, multiply, capitalize, reverse } = require('./utils');\ntest('add works', () => assert.equal(add(2, 3), 5));\ntest('capitalize works', () => assert.equal(capitalize('ada'), 'Ada'));\ntest('reverse works', () => assert.equal(reverse('abc'), 'cba'));\n"
        }
      ]
    }
  },
  {
    id: "refactor-remove-dead-code",
    category: "refactoring",
    routine: false,
    request: "Refactor legacy.js by removing the dead code (the unused helper function and the unreachable block after the return statement) while keeping computeValue behavior identical. Add legacy.test.js testing computeValue. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "legacy.js": "function unusedHelper() { return 999; }\nfunction computeValue(x) {\n  if (x < 0) return 0;\n  return x * 2;\n  console.log('unreachable');\n}\nmodule.exports = { computeValue };\n",
      "legacy.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { computeValue } = require('./legacy');\ntest('computeValue', () => assert.equal(computeValue(5), 10));\n"
    },
    preserveTests: false,
    verify(dir) {
      const { computeValue } = freshRequire(path.join(dir, "legacy.js"));
      const source = fs.readFileSync(path.join(dir, "legacy.js"), "utf8");
      const checks = [
        computeValue(5) === 10,
        computeValue(-3) === 0,
        computeValue(0) === 0,
        !/unusedHelper/.test(source),
        !/unreachable/.test(source)
      ];
      const tests = fs.readFileSync(path.join(dir, "legacy.test.js"), "utf8");
      checks.push(/computeValue/.test(tests));
      return { passed: checks.every(Boolean), details: ["dead-code checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{ path: "legacy.js", content: "function computeValue(x) {\n  if (x < 0) return 0;\n  return x * 2;\n}\nmodule.exports = { computeValue };\n" }]
    }
  },
  {
    id: "multifile-config-loader",
    category: "multi-file-programming",
    routine: false,
    request: "Create config.js exporting loadConfig(path) that reads and parses a JSON config file, returning the parsed object (or null if the file cannot be read). Re-export loadConfig from index.js. Add config.test.js testing successful load and missing file. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "config.default.json": JSON.stringify({ timeout: 5000, retries: 3 }, null, 2)
    },
    preserveTests: false,
    verify(dir) {
      const config = freshRequire(path.join(dir, "config.js"));
      const index = freshRequire(path.join(dir, "index.js"));
      const checks = [
        typeof config.loadConfig === "function",
        typeof index.loadConfig === "function"
      ];
      try {
        const loaded = config.loadConfig(path.join(dir, "config.default.json"));
        checks.push(loaded.timeout === 5000, loaded.retries === 3);
      } catch { checks.push(false, false); }
      try { checks.push(config.loadConfig(path.join(dir, "does-not-exist.json")) === null); } catch { checks.push(false); }
      const tests = fs.existsSync(path.join(dir, "config.test.js")) ? fs.readFileSync(path.join(dir, "config.test.js"), "utf8") : "";
      checks.push(/loadConfig/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 2);
      return { passed: checks.every(Boolean), details: ["config-loader checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "config.js",
          content: "const fs = require('node:fs');\nfunction loadConfig(configPath) {\n  try { return JSON.parse(fs.readFileSync(configPath, 'utf8')); }\n  catch { return null; }\n}\nmodule.exports = { loadConfig };\n"
        },
        {
          path: "index.js",
          content: "const { loadConfig } = require('./config');\nmodule.exports = { loadConfig };\n"
        },
        {
          path: "config.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { loadConfig } = require('./config');\ntest('loads a config file', () => { const c = loadConfig('./config.default.json'); assert.equal(c.timeout, 5000); });\ntest('returns null for missing file', () => assert.equal(loadConfig('./missing.json'), null));\n"
        }
      ]
    }
  },
  {
    id: "multifile-message-formatter",
    category: "multi-file-programming",
    routine: false,
    request: "Create format.js exporting formatMessage(template, data) that replaces {key} placeholders in template with values from data. Re-export formatMessage from index.js. Add format.test.js testing placeholder replacement and missing keys. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const format = freshRequire(path.join(dir, "format.js"));
      const index = freshRequire(path.join(dir, "index.js"));
      const checks = [
        typeof format.formatMessage === "function",
        format.formatMessage("Hello {name}!", { name: "Ada" }) === "Hello Ada!",
        format.formatMessage("{greeting} {name}", { greeting: "Hi", name: "Bob" }) === "Hi Bob",
        typeof index.formatMessage === "function"
      ];
      const tests = fs.existsSync(path.join(dir, "format.test.js")) ? fs.readFileSync(path.join(dir, "format.test.js"), "utf8") : "";
      checks.push(/formatMessage/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 2);
      return { passed: checks.every(Boolean), details: ["message-formatter checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "format.js",
          content: "function formatMessage(template, data) {\n  return String(template).replace(/\{([^}]+)\}/g, (match, key) => Object.prototype.hasOwnProperty.call(data, key) ? String(data[key]) : match);\n}\nmodule.exports = { formatMessage };\n"
        },
        {
          path: "index.js",
          content: "const { formatMessage } = require('./format');\nmodule.exports = { formatMessage };\n"
        },
        {
          path: "format.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { formatMessage } = require('./format');\ntest('replaces placeholders', () => assert.equal(formatMessage('Hello {name}!', { name: 'Ada' }), 'Hello Ada!'));\ntest('keeps missing keys unchanged', () => assert.equal(formatMessage('{missing}', {}), '{missing}'));\n"
        }
      ]
    }
  },
  {
    id: "app-password-validator",
    category: "application-creation",
    routine: false,
    request: "Create password.js exporting validatePassword(password) that returns an object { valid, errors[] }. A valid password must be at least 8 characters, contain at least one digit, and contain at least one uppercase letter. Add password.test.js testing valid and invalid passwords. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "password.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["password.js missing"] };
      const { validatePassword } = freshRequire(file);
      const checks = [
        typeof validatePassword === "function",
        validatePassword("Abcdef12").valid === true,
        validatePassword("Abcdef12").errors.length === 0,
        validatePassword("short1").valid === false,
        validatePassword("short1").errors.length > 0,
        validatePassword("ALLCAPS").valid === false,
        validatePassword("nodigits").valid === false
      ];
      const tests = fs.existsSync(path.join(dir, "password.test.js")) ? fs.readFileSync(path.join(dir, "password.test.js"), "utf8") : "";
      checks.push(/validatePassword/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["password checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "password.js",
          content: "function validatePassword(password) {\n  const errors = [];\n  if (typeof password !== 'string' || password.length < 8) errors.push('must be at least 8 characters');\n  if (!/\\d/.test(password)) errors.push('must contain at least one digit');\n  if (!/[A-Z]/.test(password)) errors.push('must contain at least one uppercase letter');\n  return { valid: errors.length === 0, errors };\n}\nmodule.exports = { validatePassword };\n"
        },
        {
          path: "password.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { validatePassword } = require('./password');\ntest('valid password', () => assert.deepEqual(validatePassword('Abcdef12'), { valid: true, errors: [] }));\ntest('too short', () => assert.equal(validatePassword('short1').valid, false));\ntest('no digit', () => assert.equal(validatePassword('ALLCAPS').valid, false));\ntest('no uppercase', () => assert.equal(validatePassword('nodigits123').valid, false));\n"
        }
      ]
    }
  },
  {
    id: "app-simple-cache",
    category: "application-creation",
    routine: false,
    request: "Create cache.js exporting a SimpleCache class with set(key, value), get(key) returning the value or undefined, has(key) returning boolean, and delete(key) returning boolean. Add cache.test.js testing set/get/has/delete. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "cache.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["cache.js missing"] };
      const { SimpleCache } = freshRequire(file);
      const cache = new SimpleCache();
      const checks = [
        typeof SimpleCache === "function",
        cache.set('a', 1) === undefined,
        cache.get('a') === 1,
        cache.has('a') === true,
        cache.get('missing') === undefined,
        cache.has('missing') === false,
        cache.delete('a') === true,
        cache.delete('a') === false,
        cache.get('a') === undefined
      ];
      const tests = fs.existsSync(path.join(dir, "cache.test.js")) ? fs.readFileSync(path.join(dir, "cache.test.js"), "utf8") : "";
      checks.push(/SimpleCache/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["cache checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "cache.js",
          content: "class SimpleCache {\n  constructor() { this.store = new Map(); }\n  set(key, value) { this.store.set(key, value); }\n  get(key) { return this.store.get(key); }\n  has(key) { return this.store.has(key); }\n  delete(key) { return this.store.delete(key); }\n}\nmodule.exports = { SimpleCache };\n"
        },
        {
          path: "cache.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { SimpleCache } = require('./cache');\ntest('set and get', () => { const c = new SimpleCache(); c.set('a', 1); assert.equal(c.get('a'), 1); });\ntest('has and delete', () => { const c = new SimpleCache(); c.set('a', 1); assert.equal(c.has('a'), true); assert.equal(c.delete('a'), true); assert.equal(c.has('a'), false); });\ntest('get missing returns undefined', () => assert.equal(new SimpleCache().get('missing'), undefined));\ntest('delete missing returns false', () => assert.equal(new SimpleCache().delete('missing'), false));\n"
        }
      ]
    }
  },
  {
    id: "dom-render-list",
    category: "dom-manipulation",
    routine: false,
    coverageAdded: true,
    request: "Create render.js exporting renderItems(container, items). Clear any existing children from container, then for each item create an element with globalThis.document.createElement('li'), set its textContent to String(item), and append it to container. Return container. Add render.test.js using a fake document object to test multiple items, clearing existing children before a second render, and an empty list. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "render.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["render.js missing"] };
      const { renderItems } = freshRequire(file);
      const makeContainer = () => ({
        children: [],
        appendChild(child) { this.children.push(child); return child; },
        removeChild(child) { const index = this.children.indexOf(child); if (index >= 0) this.children.splice(index, 1); return child; },
        set innerHTML(value) { if (value === "") this.children = []; },
        get innerHTML() { return ""; },
        get firstChild() { return this.children[0] || null; }
      });
      const previous = globalThis.document;
      globalThis.document = { createElement(tag) { return { tagName: String(tag).toUpperCase(), textContent: "" }; } };
      const checks = [typeof renderItems === "function"];
      try {
        const first = makeContainer();
        const returned = renderItems(first, [1, "two"]);
        checks.push(returned === first, first.children.length === 2, first.children[0].tagName === "LI", first.children[0].textContent === "1", first.children[1].textContent === "two");
        renderItems(first, ["replacement"]);
        checks.push(first.children.length === 1, first.children[0].textContent === "replacement");
        const empty = makeContainer();
        renderItems(empty, []);
        checks.push(empty.children.length === 0);
      } catch (error) {
        checks.push(false);
      } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
      }
      const tests = fs.existsSync(path.join(dir, "render.test.js")) ? fs.readFileSync(path.join(dir, "render.test.js"), "utf8") : "";
      checks.push(/renderItems/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["dom checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "render.js",
          content: "function renderItems(container, items) {\n  container.innerHTML = '';\n  for (const item of items) {\n    const li = document.createElement('li');\n    li.textContent = String(item);\n    container.appendChild(li);\n  }\n  return container;\n}\nmodule.exports = { renderItems };\n"
        },
        {
          path: "render.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { renderItems } = require('./render');\nfunction makeContainer() {\n  return {\n    children: [],\n    appendChild(child) { this.children.push(child); return child; },\n    removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); return child; },\n    set innerHTML(value) { if (value === '') this.children = []; },\n    get innerHTML() { return ''; },\n    get firstChild() { return this.children[0] || null; }\n  };\n}\nfunction withFakeDocument(fn) {\n  const previous = globalThis.document;\n  globalThis.document = { createElement(tag) { return { tagName: String(tag).toUpperCase(), textContent: '' }; } };\n  try { return fn(); } finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }\n}\ntest('renders list items in order', () => withFakeDocument(() => {\n  const container = makeContainer();\n  assert.equal(renderItems(container, [1, 'two']), container);\n  assert.equal(container.children.length, 2);\n  assert.equal(container.children[0].tagName, 'LI');\n  assert.equal(container.children[0].textContent, '1');\n  assert.equal(container.children[1].textContent, 'two');\n}));\ntest('clears existing children before rendering', () => withFakeDocument(() => {\n  const container = makeContainer();\n  container.children.push({ tagName: 'LI', textContent: 'old' });\n  renderItems(container, ['new']);\n  assert.equal(container.children.length, 1);\n  assert.equal(container.children[0].textContent, 'new');\n}));\ntest('renders an empty list as an empty container', () => withFakeDocument(() => {\n  const container = makeContainer();\n  container.children.push({ tagName: 'LI', textContent: 'old' });\n  renderItems(container, []);\n  assert.equal(container.children.length, 0);\n}));\n"
        }
      ]
    }
  },
  {
    id: "storage-json-store",
    category: "persistent-storage",
    routine: false,
    coverageAdded: true,
    request: "Create store.js exporting a JsonStore class backed by a JSON file. Constructor JsonStore(filePath). Methods: set(key, value) stores the value and persists it; get(key, fallback) returns the stored value or fallback when the key is missing; delete(key) removes the key, persists, and returns true only if it existed; all() returns a shallow copy object of all entries. Data must persist across new JsonStore instances and a missing file must start as an empty object. Add store.test.js testing persistence across instances, get fallback, delete, and all. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "store.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["store.js missing"] };
      const { JsonStore } = freshRequire(file);
      const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "localcoder-jsonstore-verify-"));
      const dataFile = path.join(tempDirectory, "data.json");
      let checks = [typeof JsonStore === "function"];
      try {
        const first = new JsonStore(dataFile);
        checks.push(JSON.stringify(first.all()) === "{}", first.get("missing", "fallback") === "fallback");
        first.set("profile", { name: "Ada" });
        first.set("count", 2);
        const reopened = new JsonStore(dataFile);
        checks.push(reopened.get("profile") && reopened.get("profile").name === "Ada", reopened.get("count") === 2);
        const copy = reopened.all();
        delete copy.profile;
        checks.push(reopened.get("profile") && reopened.get("profile").name === "Ada");
        checks.push(reopened.delete("count") === true, reopened.delete("count") === false);
        const afterDelete = new JsonStore(dataFile);
        checks.push(afterDelete.get("count", "gone") === "gone", afterDelete.get("profile").name === "Ada", fs.existsSync(dataFile));
      } catch {
        checks = [false];
      } finally {
        fs.rmSync(tempDirectory, { recursive: true, force: true });
      }
      const tests = fs.existsSync(path.join(dir, "store.test.js")) ? fs.readFileSync(path.join(dir, "store.test.js"), "utf8") : "";
      checks.push(/JsonStore/.test(tests) && /delete/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["storage checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "store.js",
          content: "const fs = require('node:fs');\nclass JsonStore {\n  constructor(filePath) {\n    this.filePath = filePath;\n    this.data = {};\n    this.load();\n  }\n  load() {\n    try {\n      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));\n      this.data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};\n    } catch (error) {\n      this.data = {};\n    }\n  }\n  persist() {\n    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');\n  }\n  set(key, value) { this.data[key] = value; this.persist(); }\n  get(key, fallback) { return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : fallback; }\n  delete(key) {\n    if (!Object.prototype.hasOwnProperty.call(this.data, key)) return false;\n    delete this.data[key];\n    this.persist();\n    return true;\n  }\n  all() { return { ...this.data }; }\n}\nmodule.exports = { JsonStore };\n"
        },
        {
          path: "store.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst fs = require('node:fs');\nconst os = require('node:os');\nconst path = require('node:path');\nconst { JsonStore } = require('./store');\nfunction tempFile() {\n  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsonstore-test-'));\n  return { dir, file: path.join(dir, 'data.json') };\n}\ntest('persists values across instances', () => {\n  const { dir, file } = tempFile();\n  try {\n    const first = new JsonStore(file);\n    first.set('count', 2);\n    assert.equal(new JsonStore(file).get('count'), 2);\n  } finally { fs.rmSync(dir, { recursive: true, force: true }); }\n});\ntest('returns fallback for missing keys', () => {\n  const { dir, file } = tempFile();\n  try { assert.equal(new JsonStore(file).get('missing', 'fallback'), 'fallback'); }\n  finally { fs.rmSync(dir, { recursive: true, force: true }); }\n});\ntest('deletes keys and returns whether they existed', () => {\n  const { dir, file } = tempFile();\n  try {\n    const store = new JsonStore(file);\n    store.set('a', 1);\n    assert.equal(store.delete('a'), true);\n    assert.equal(store.delete('a'), false);\n    assert.equal(new JsonStore(file).get('a', null), null);\n  } finally { fs.rmSync(dir, { recursive: true, force: true }); }\n});\ntest('returns a shallow copy of all entries', () => {\n  const { dir, file } = tempFile();\n  try {\n    const store = new JsonStore(file);\n    store.set('a', 1);\n    store.set('b', 2);\n    assert.deepEqual(store.all(), { a: 1, b: 2 });\n    const copy = store.all();\n    copy.a = 99;\n    assert.equal(store.get('a'), 1);\n  } finally { fs.rmSync(dir, { recursive: true, force: true }); }\n});\n"
        }
      ]
    }
  },
  {
    id: "api-local-fixture-client",
    category: "local-fixture-api",
    routine: false,
    coverageAdded: true,
    request: "The project includes server.js exporting startServer(), which starts a local HTTP fixture server on 127.0.0.1 and resolves to { server, baseUrl }. Create api.js exporting async fetchItems(baseUrl) that GETs baseUrl + '/items' and returns parsed JSON, and async createItem(baseUrl, item) that POSTs JSON to baseUrl + '/items' with Content-Type application/json and returns parsed JSON. Both functions must throw an Error mentioning the HTTP status when response.ok is false. Add api.test.js that starts the local server, tests fetchItems, createItem, and rejection on a 404 response, and always closes the server. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "server.js": "const http = require('node:http');\nfunction startServer() {\n  const items = [{ id: 1, name: 'alpha' }];\n  let nextId = 2;\n  const server = http.createServer((req, res) => {\n    res.setHeader('Content-Type', 'application/json');\n    if (req.method === 'GET' && req.url === '/items') {\n      res.end(JSON.stringify(items));\n      return;\n    }\n    if (req.method === 'POST' && req.url === '/items') {\n      let body = '';\n      req.on('data', chunk => { body += chunk; });\n      req.on('end', () => {\n        try {\n          const payload = JSON.parse(body || '{}');\n          const created = { id: nextId, name: String(payload.name || '') };\n          nextId += 1;\n          items.push(created);\n          res.statusCode = 201;\n          res.end(JSON.stringify(created));\n        } catch (error) {\n          res.statusCode = 400;\n          res.end(JSON.stringify({ error: 'invalid json' }));\n        }\n      });\n      return;\n    }\n    res.statusCode = 404;\n    res.end(JSON.stringify({ error: 'not found' }));\n  });\n  return new Promise((resolve, reject) => {\n    server.once('error', reject);\n    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: 'http://127.0.0.1:' + server.address().port }));\n  });\n}\nmodule.exports = { startServer };\n"
    },
    preserveTests: false,
    async verify(dir) {
      const file = path.join(dir, "api.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["api.js missing"] };
      const { fetchItems, createItem } = freshRequire(file);
      const { startServer } = freshRequire(path.join(dir, "server.js"));
      const started = await startServer();
      let checks = [typeof fetchItems === "function" && typeof createItem === "function"];
      try {
        const initial = await fetchItems(started.baseUrl);
        checks.push(Array.isArray(initial) && initial.length === 1 && initial[0].name === "alpha");
        const created = await createItem(started.baseUrl, { name: "beta" });
        checks.push(created && created.id === 2 && created.name === "beta");
        const after = await fetchItems(started.baseUrl);
        checks.push(Array.isArray(after) && after.length === 2 && after[1].name === "beta");
        let failedWithStatus = false;
        try {
          await fetchItems(started.baseUrl + "/missing");
        } catch (error) {
          failedWithStatus = /404/.test(String(error && error.message));
        }
        checks.push(failedWithStatus);
      } catch {
        checks = [false];
      } finally {
        await new Promise(resolve => started.server.close(resolve));
      }
      const tests = fs.existsSync(path.join(dir, "api.test.js")) ? fs.readFileSync(path.join(dir, "api.test.js"), "utf8") : "";
      checks.push(/fetchItems/.test(tests) && /createItem/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 3);
      return { passed: checks.every(Boolean), details: ["api checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "api.js",
          content: "async function parseJsonResponse(response) {\n  if (!response.ok) throw new Error('HTTP ' + response.status);\n  return response.json();\n}\nasync function fetchItems(baseUrl) {\n  const response = await fetch(String(baseUrl).replace(/\\/$/, '') + '/items');\n  return parseJsonResponse(response);\n}\nasync function createItem(baseUrl, item) {\n  const response = await fetch(String(baseUrl).replace(/\\/$/, '') + '/items', {\n    method: 'POST',\n    headers: { 'Content-Type': 'application/json' },\n    body: JSON.stringify(item)\n  });\n  return parseJsonResponse(response);\n}\nmodule.exports = { fetchItems, createItem };\n"
        },
        {
          path: "api.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { startServer } = require('./server');\nconst { fetchItems, createItem } = require('./api');\nasync function withServer(fn) {\n  const started = await startServer();\n  try { return await fn(started.baseUrl); }\n  finally { await new Promise(resolve => started.server.close(resolve)); }\n}\ntest('fetchItems returns fixture items', () => withServer(async baseUrl => {\n  const items = await fetchItems(baseUrl);\n  assert.equal(items.length, 1);\n  assert.equal(items[0].name, 'alpha');\n}));\ntest('createItem persists a new item', () => withServer(async baseUrl => {\n  const created = await createItem(baseUrl, { name: 'beta' });\n  assert.equal(created.name, 'beta');\n  assert.equal(typeof created.id, 'number');\n  const items = await fetchItems(baseUrl);\n  assert.equal(items.length, 2);\n}));\ntest('non-ok responses reject with status', () => withServer(async baseUrl => {\n  await assert.rejects(() => fetchItems(baseUrl + '/missing'), /HTTP 404/);\n}));\n"
        }
      ]
    }
  },
  {
    id: "async-retry-operation",
    category: "async",
    routine: false,
    coverageAdded: true,
    request: "Create retry.js exporting async retryOperation(operation, options = {}). options.attempts is the maximum number of tries (default 3) and options.delayMs is the wait between failed tries (default 0). Resolve with the first successful result, stop immediately on success, and if every try rejects, reject with the last error. Throw an Error synchronously or reject when attempts is not a positive integer. Add retry.test.js testing recovery after failures, first-attempt success, final rejection after the attempt limit, and an invalid attempts value. Run the tests.",
    fixture: { "package.json": pkg() },
    preserveTests: false,
    async verify(dir) {
      const file = path.join(dir, "retry.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["retry.js missing"] };
      const { retryOperation } = freshRequire(file);
      const checks = [typeof retryOperation === "function"];
      try {
        let calls = 0;
        const recovered = await retryOperation(async () => {
          calls += 1;
          if (calls < 3) throw new Error("fail " + calls);
          return "ok";
        }, { attempts: 3, delayMs: 1 });
        checks.push(recovered === "ok" && calls === 3);
        let successCalls = 0;
        const immediate = await retryOperation(async () => { successCalls += 1; return 42; });
        checks.push(immediate === 42 && successCalls === 1);
        let failedCalls = 0;
        let lastMessage = "";
        try {
          await retryOperation(async () => { failedCalls += 1; throw new Error("boom"); }, { attempts: 3, delayMs: 1 });
        } catch (error) {
          lastMessage = String(error && error.message);
        }
        checks.push(failedCalls === 3 && /boom/.test(lastMessage));
        let invalidRejected = false;
        try {
          await retryOperation(async () => "never", { attempts: 0 });
        } catch {
          invalidRejected = true;
        }
        checks.push(invalidRejected);
      } catch {
        checks = [false];
      }
      const tests = fs.existsSync(path.join(dir, "retry.test.js")) ? fs.readFileSync(path.join(dir, "retry.test.js"), "utf8") : "";
      checks.push(/retryOperation/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["async retry checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "retry.js",
          content: "function delay(ms) {\n  return new Promise(resolve => setTimeout(resolve, ms));\n}\nasync function retryOperation(operation, options = {}) {\n  const attempts = options.attempts === undefined ? 3 : options.attempts;\n  const delayMs = options.delayMs === undefined ? 0 : options.delayMs;\n  if (!Number.isInteger(attempts) || attempts < 1) throw new Error('attempts must be a positive integer');\n  let lastError = null;\n  for (let attempt = 1; attempt <= attempts; attempt += 1) {\n    try {\n      return await operation(attempt);\n    } catch (error) {\n      lastError = error;\n      if (attempt < attempts && delayMs > 0) await delay(delayMs);\n    }\n  }\n  throw lastError;\n}\nmodule.exports = { retryOperation };\n"
        },
        {
          path: "retry.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { retryOperation } = require('./retry');\ntest('retries until an operation succeeds', async () => {\n  let calls = 0;\n  const result = await retryOperation(async () => { calls += 1; if (calls < 3) throw new Error('fail'); return 'ok'; }, { attempts: 3, delayMs: 1 });\n  assert.equal(result, 'ok');\n  assert.equal(calls, 3);\n});\ntest('stops after a first-attempt success', async () => {\n  let calls = 0;\n  const result = await retryOperation(async () => { calls += 1; return 42; });\n  assert.equal(result, 42);\n  assert.equal(calls, 1);\n});\ntest('rejects with the last error after exhausting attempts', async () => {\n  let calls = 0;\n  await assert.rejects(() => retryOperation(async () => { calls += 1; throw new Error('boom'); }, { attempts: 3, delayMs: 1 }), /boom/);\n  assert.equal(calls, 3);\n});\ntest('rejects an invalid attempt limit', async () => {\n  await assert.rejects(() => retryOperation(async () => 'never', { attempts: 0 }));\n});\n"
        }
      ]
    }
  },
  {
    id: "debug-error-validation",
    category: "error-handling",
    routine: false,
    coverageAdded: true,
    request: "The project test suite fails because parsePositiveInteger(value) in parse.js silently returns 0 instead of throwing on invalid input and accepts partially numeric strings. Fix it so it accepts only a string or number representing a positive base-10 integer (for example '42' or 42) and throws an Error whose message mentions 'positive integer' for anything else, including 0, negatives, decimals, empty strings, and strings with trailing characters. Do not modify any test files. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "parse.js": "function parsePositiveInteger(value) {\n  try {\n    const parsed = Number.parseInt(value, 10);\n    if (parsed <= 0) throw new Error('must be positive');\n    return parsed;\n  } catch (error) {\n    return 0;\n  }\n}\nmodule.exports = { parsePositiveInteger };\n",
      "parse.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { parsePositiveInteger } = require('./parse');\ntest('parses valid positive integers', () => { assert.equal(parsePositiveInteger('42'), 42); assert.equal(parsePositiveInteger(7), 7); });\ntest('rejects zero and negatives', () => { assert.throws(() => parsePositiveInteger(0), /positive integer/i); assert.throws(() => parsePositiveInteger(-3), /positive integer/i); });\ntest('rejects decimals and partial strings', () => { assert.throws(() => parsePositiveInteger('3.5'), /positive integer/i); assert.throws(() => parsePositiveInteger('12abc'), /positive integer/i); assert.throws(() => parsePositiveInteger(''), /positive integer/i); });\n"
    },
    preserveTests: true,
    verify(dir) {
      const file = path.join(dir, "parse.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["parse.js missing"] };
      const { parsePositiveInteger } = freshRequire(file);
      const checks = [parsePositiveInteger("42") === 42, parsePositiveInteger(7) === 7];
      for (const invalid of [0, -3, "3.5", "12abc", "", null]) {
        let threwWithMessage = false;
        try {
          parsePositiveInteger(invalid);
        } catch (error) {
          threwWithMessage = /positive integer/i.test(String(error && error.message));
        }
        checks.push(threwWithMessage);
      }
      return { passed: checks.every(Boolean), details: ["error validation checks=" + checks.join(",")] };
    },
    mock: {
      changes: [{
        path: "parse.js",
        content: "function parsePositiveInteger(value) {\n  let text = '';\n  if (typeof value === 'string') text = value.trim();\n  else if (typeof value === 'number') text = String(value);\n  if (!/^[1-9]\\d*$/.test(text)) throw new Error('Value must be a positive integer');\n  return Number(text);\n}\nmodule.exports = { parsePositiveInteger };\n"
      }]
    }
  },
  {
    id: "regression-preserve-utils",
    category: "regression-prevention",
    routine: false,
    coverageAdded: true,
    request: "Add a chunk(array, size) function to utils.js that splits an array into consecutive subarrays of length size (the final chunk may be shorter), returns [] for an empty array, and throws an Error if size is not a positive integer. Preserve the existing capitalize and unique functions and their behavior exactly, and keep the existing tests passing. Add tests for chunk and regression tests for capitalize and unique in utils.test.js. Run the tests.",
    fixture: {
      "package.json": pkg(),
      "utils.js": "function capitalize(text) {\n  if (!text) return '';\n  return text[0].toUpperCase() + text.slice(1).toLowerCase();\n}\nfunction unique(values) {\n  return [...new Set(values)];\n}\nmodule.exports = { capitalize, unique };\n",
      "utils.test.js": "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { capitalize, unique } = require('./utils');\ntest('capitalize normalizes case', () => { assert.equal(capitalize('hELLO'), 'Hello'); assert.equal(capitalize(''), ''); });\ntest('unique removes duplicates preserving order', () => { assert.deepEqual(unique([2, 1, 2, 3, 1]), [2, 1, 3]); });\n"
    },
    preserveTests: false,
    verify(dir) {
      const file = path.join(dir, "utils.js");
      if (!fs.existsSync(file)) return { passed: false, details: ["utils.js missing"] };
      const mod = freshRequire(file);
      const checks = [
        mod.capitalize("hELLO") === "Hello",
        mod.capitalize("") === "",
        JSON.stringify(mod.unique([2, 1, 2, 3, 1])) === "[2,1,3]",
        typeof mod.chunk === "function",
        JSON.stringify(mod.chunk([1, 2, 3, 4, 5], 2)) === "[[1,2],[3,4],[5]]",
        JSON.stringify(mod.chunk([], 3)) === "[]",
        JSON.stringify(mod.chunk([1, 2], 5)) === "[[1,2]]"
      ];
      let rejectedZero = false;
      let rejectedFraction = false;
      try { mod.chunk([1, 2], 0); } catch { rejectedZero = true; }
      try { mod.chunk([1, 2], 1.5); } catch { rejectedFraction = true; }
      checks.push(rejectedZero, rejectedFraction);
      const tests = fs.existsSync(path.join(dir, "utils.test.js")) ? fs.readFileSync(path.join(dir, "utils.test.js"), "utf8") : "";
      checks.push(/chunk/.test(tests) && /capitalize/.test(tests) && /unique/.test(tests) && (tests.match(/\b(?:test|it)\s*\(/g) || []).length >= 4);
      return { passed: checks.every(Boolean), details: ["regression utils checks=" + checks.join(",")] };
    },
    mock: {
      changes: [
        {
          path: "utils.js",
          content: "function capitalize(text) {\n  if (!text) return '';\n  return text[0].toUpperCase() + text.slice(1).toLowerCase();\n}\nfunction unique(values) {\n  return [...new Set(values)];\n}\nfunction chunk(array, size) {\n  if (!Number.isInteger(size) || size < 1) throw new Error('size must be a positive integer');\n  const result = [];\n  for (let index = 0; index < array.length; index += size) result.push(array.slice(index, index + size));\n  return result;\n}\nmodule.exports = { capitalize, unique, chunk };\n"
        },
        {
          path: "utils.test.js",
          content: "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst { capitalize, unique, chunk } = require('./utils');\ntest('capitalize normalizes case', () => { assert.equal(capitalize('hELLO'), 'Hello'); assert.equal(capitalize(''), ''); });\ntest('unique removes duplicates preserving order', () => { assert.deepEqual(unique([2, 1, 2, 3, 1]), [2, 1, 3]); });\ntest('chunk splits arrays into groups', () => {\n  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);\n  assert.deepEqual(chunk([], 3), []);\n  assert.deepEqual(chunk([1, 2], 5), [[1, 2]]);\n});\ntest('chunk rejects invalid sizes', () => {\n  assert.throws(() => chunk([1, 2], 0));\n  assert.throws(() => chunk([1, 2], 1.5));\n});\n"
        }
      ]
    }
  }
];

TASKS.push(...UNFAMILIAR_TASKS);

function criteriaForChanges(changes) {
  const files = [...new Set(changes.map(change => change.path))];
  return [...files.map(fileCriterion), TEST_CRITERION];
}

function createMockAdapter(changesOrAttempts) {
  const attempts = Array.isArray(changesOrAttempts[0]) ? changesOrAttempts : [changesOrAttempts];
  let respondCalls = 0;
  let requestCount = 0;
  return {
    async analyzeObjective(draft) {
      const changes = attempts[0];
      return establishObjective(draft, {
        canonicalObjective: draft.originalRequest,
        requirements: ["Apply the fixture change"],
        constraints: [],
        exclusions: [],
        ambiguities: [],
        acceptanceCriteria: criteriaForChanges(changes)
      });
    },
    async respond() {
      requestCount += 1;
      const changes = attempts[Math.min(respondCalls, attempts.length - 1)];
      respondCalls += 1;
      return {
        type: "tool_call",
        tool: "propose_changes",
        arguments: { summary: "Apply the held-out fixture solution.", changes }
      };
    },
    getPerformanceSnapshot() {
      return { mock: true, requestCount, promptTokens: 0, generatedTokens: 0, samples: [] };
    }
  };
}

async function setupFixture(task, workspace) {
  const fixture = task.fixture || {};
  for (const [relative, content] of Object.entries(fixture)) {
    const target = path.join(workspace, relative);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, content, "utf8");
  }
}

function snapshotFiles(directory, predicate) {
  const snapshot = new Map();
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of snapshotFiles(absolute, predicate)) snapshot.set(key, value);
      continue;
    }
    if (predicate(entry.name)) snapshot.set(path.relative(directory, absolute).replace(/\\/g, "/"), fs.readFileSync(absolute, "utf8"));
  }
  return snapshot;
}

async function runStage({ task, stage, workspace, taskDirectory, memoryDirectory, mode, model, timeoutMs, baselineTestsPassed }) {
  const engine = new AgentEngine({ recoveryDirectory: path.join(taskDirectory, "recovery") });
  const beforeTests = snapshotFiles(workspace, name => /\.test\.js$/i.test(name));
  const baselineBefore = runNodeTest(workspace,task.id);
  const adapter = mode === "mock"
    ? createMockAdapter(stage.mock.attempts || stage.mock.changes)
    : new OllamaModel({ model, timeoutMs: Math.max(60000, timeoutMs), autoDetectCapabilities: true,
        // Avoid repeated model reloads when alternating between planning and repair.
        numCtx: process.env.LOCALCODER_NUM_CTX || (model === "qwen3.5:4b" ? 16384 : undefined) });
  const runtime = new AgentRuntime({
    root: workspace,
    model,
    modelAdapter: adapter,
    autonomous: true,
    taskDirectory,
    memoryDirectory,
    proposalEngine: engine,
    localReview: mode === "live" && process.env.LOCALCODER_LOCAL_REVIEW !== "0",
    localReviewHardReasoning: process.env.LOCALCODER_REVIEW_HARD_REASONING === "1"
  });
  const started = performance.now();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { if (runtime.activeTaskId) runtime.cancel(runtime.activeTaskId); } catch {}
  }, timeoutMs);
  let result;
  try {
    const deadlineAt = Date.now() + timeoutMs;
    if (mode === "live") adapter.deadlineAt = deadlineAt;
    result = await runtime.run(stage.request, { deadlineAt });
  } catch (error) {
    result = { status: "error", error: String(error.message || error), task: null };
  } finally {
    clearTimeout(timer);
  }
  const elapsedMs = Math.round(performance.now() - started);
  const afterTests = snapshotFiles(workspace, name => /\.test\.js$/i.test(name));
  const testsUnchanged = [...beforeTests.entries()].every(([key, value]) => afterTests.get(key) === value) &&
    [...afterTests.keys()].every(key => beforeTests.has(key));
  const testRun = runNodeTest(workspace,task.id);
  let verification;
  try {
    const group = TASKS.includes(task) ? "baseline" :
      mode === "live" && require("./heldout-eval.cjs").TASKS.includes(task) ? "heldout" : null;
    const verifyResult = mode === "live" && group
      ? require("./isolated-verify.cjs").isolatedVerify(group, task.id, task.stages?.indexOf(stage) ?? 0, workspace)
      : stage.verify(workspace);
    verification = verifyResult && typeof verifyResult.then === "function" ? await verifyResult : verifyResult;
  }
  catch (error) { verification = { passed: false, details: ["verify error: " + String(error.message || error)] }; }
  const performanceSnapshot = (typeof adapter.getPerformanceSnapshot === "function" ? adapter.getPerformanceSnapshot() : null) || result?.autonomous?.modelMetrics || null;
  const repairAttempts = result?.autonomous?.repairAttempts ?? null;
  const preserve = stage.preserveTests === true;
  const claimedComplete = !timedOut && result?.status === "completed";
  const passed = !timedOut && result?.status === "completed" && verification.passed && testRun.passed && (!preserve || testsUnchanged);
  const regression = baselineBefore.passed && !testRun.passed;
  const falseCompletionClaim = claimedComplete && !passed;
  const requestCount = performanceSnapshot?.requestCount ?? performanceSnapshot?.samples?.length ?? 0;
  const review = result?.autonomous?.review || null;
  const localReviewModelCalls = Array.isArray(review?.callLog) ? review.callLog.length : 0;
  const stageRepairAttempts = Number.isFinite(repairAttempts) ? repairAttempts : 0;
  const autonomous = result?.autonomous || {};
  const taskObservations = Array.isArray(result?.task?.observations) ? result.task.observations : [];
  const observationSummary = type => taskObservations
    .filter(item => item && item.type === type)
    .slice(-8)
    .map(item => JSON.stringify(item).slice(0, 2600));
  return {
    request: stage.request,
    status: timedOut ? "timeout" : (result?.status || "error"),
    passed,
    finalVerifiedSuccess: passed,
    firstAttemptSuccess: passed && stageRepairAttempts === 0,
    claimedComplete,
    falseCompletionClaim,
    testsUnchanged: preserve ? testsUnchanged : null,
    testRunPassed: testRun.passed,
    verification,
    regression,
    elapsedMs,
    repairAttempts,
    requestCount,
    localReviewModelCalls,
    modelCalls: requestCount + localReviewModelCalls,
    localReview: review ? {
      verdict: review.verdict || "unavailable",
      advisoryOnly: review.advisoryOnly === true,
      functionalTestingReplaced: review.functionalTestingReplaced === true,
      findingCount: Array.isArray(review.findings) ? review.findings.length : 0,
      modelsUsed: Array.isArray(review.modelsUsed) ? review.modelsUsed : [],
      modelCalls: localReviewModelCalls
    } : null,
    promptTokens: performanceSnapshot?.promptTokens ?? 0,
    generatedTokens: performanceSnapshot?.generatedTokens ?? 0,
    mock: mode === "mock",
    routing: result?.autonomous?.routing || null,
    modelMetrics: performanceSnapshot,
    error: result?.error || null,
    questions: Array.isArray(result?.questions) ? result.questions.slice(0, 6) : null,
    objectiveCriteria: Array.isArray((result?.objective || result?.task?.objective)?.acceptanceCriteria)
      ? (result.objective || result.task.objective).acceptanceCriteria.map(item => ({ id: item.id, description: String(item.description || "").slice(0, 240), status: item.status }))
      : [],
    acceptanceCriteria: Array.isArray(result?.verification?.criteria)
      ? result.verification.criteria.slice(0, 20).map(item => ({
        id: item.id,
        status: item.status,
        evidence: String(item.evidence || "").slice(0, 500)
      }))
      : [],
    applied: Array.isArray(autonomous.applied) ? autonomous.applied : [],
    checks: Array.isArray(autonomous.checks)
      ? autonomous.checks.slice(-8).map(item => ({
        command: item.command,
        passed: item.passed === true,
        blocked: item.blocked === true,
        exitCode: item.exitCode ?? null,
        sandboxed: item.sandboxed === true,
        output: String(item.output || "").slice(-1200)
      }))
      : [],
    coverageGate: autonomous.coverageGate || null,
    experience: autonomous.experience || null,
    candidateRepairEvaluations: observationSummary("candidate_repair_evaluation"),
    repairStrategies: observationSummary("repair_strategy"),
    rootCauseAnalyses: observationSummary("root_cause_analysis"),
    experienceRetrievals: observationSummary("experience_retrieved"),
    experienceRecordings: observationSummary("experience_recorded"),
    taskErrors: Array.isArray(result?.task?.errors) ? result.task.errors.slice(-5).map(item => ({ phase: item.phase, message: String(item.message || "").slice(0, 240) })) : [],
    recentActions: Array.isArray(result?.task?.actions) ? result.task.actions.slice(-10).map(item => ({ type: item.type, tool: item.tool || null, argumentKeys: item.arguments && typeof item.arguments === "object" ? Object.keys(item.arguments).slice(0, 8) : [] })) : [],
    recentObservations: Array.isArray(result?.task?.observations) ? result.task.observations.slice(-12).map(item => ({ type: item.type || null, tool: item.tool || null, reason: String(item.reason || "").slice(0, 240), summary: String(item.summary || "").slice(0, 240), path: item.path || null })) : [],
    summary: typeof result?.summary === "string" ? result.summary.slice(-1500) : null,
    unmetCriteria: Array.isArray(result?.verification?.criteria)
      ? result.verification.criteria.filter(item => item.status !== "passed").map(item => ({ id: item.id, description:String(item.description||result.objective?.acceptanceCriteria?.find(c=>c.id===item.id)?.description||"").slice(0,240), status: item.status, evidence: String(item.evidence || "").slice(0, 200) }))
      : [],
    baselineTestsPassed: baselineBefore.passed
  };
}

async function runTask(task, { mode, model, timeoutMs }) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), "localcoder-bench-" + task.id + "-"));
  const workspace = path.join(base, "workspace");
  const taskDirectory = path.join(base, "tasks");
  const memoryDirectory = path.join(base, "memory");
  await fsp.mkdir(workspace, { recursive: true });
  await setupFixture(task, workspace);
  try {
    const stages = Array.isArray(task.stages) ? task.stages : [{ ...task, preserveTests: task.preserveTests }];
    const results = [];
    for (const stage of stages) {
      results.push(await runStage({ task, stage, workspace, taskDirectory, memoryDirectory, mode, model, timeoutMs }));
    }
    let memoryEvidence = null;
    if (task.category === "long-term-memory") {
      const memory = new ProjectMemoryStore(memoryDirectory, workspace);
      const entries = await memory.search("greet.js", 10);
      memoryEvidence = { entryCount: entries.length, kinds: [...new Set(entries.map(entry => entry.kind))] };
    }
    const passed = results.every(item => item.passed) && (!memoryEvidence || memoryEvidence.entryCount > 0);
    const repairAttempts = results.reduce((sum, item) => sum + (Number.isFinite(item.repairAttempts) ? item.repairAttempts : 0), 0);
    const requestCount = results.reduce((sum, item) => sum + (item.requestCount || 0), 0);
    const localReviewModelCalls = results.reduce((sum, item) => sum + (item.localReviewModelCalls || 0), 0);
    const claimedComplete = results.some(item => item.claimedComplete === true);
    const falseCompletionClaim = results.some(item => item.falseCompletionClaim === true);
    return {
      id: task.id,
      category: task.category,
      routine: task.routine === true,
      baselineTask: task.coverageAdded !== true,
      coverageAdded: task.coverageAdded === true,
      mode,
      model: mode === "live" ? model : "mock-scripted",
      passed,
      finalVerifiedSuccess: passed,
      firstAttemptSuccess: passed && repairAttempts === 0,
      claimedComplete,
      falseCompletionClaim,
      elapsedMs: results.reduce((sum, item) => sum + item.elapsedMs, 0),
      repairAttempts,
      requestCount,
      localReviewModelCalls,
      modelCalls: requestCount + localReviewModelCalls,
      promptTokens: results.reduce((sum, item) => sum + (item.promptTokens || 0), 0),
      generatedTokens: results.reduce((sum, item) => sum + (item.generatedTokens || 0), 0),
      regression: results.some(item => item.regression),
      everyStageRanTests: results.every(item => item.testRunPassed === true),
      memoryEvidence,
      stages: results
    };
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
}

function summarize(results) {
  const list = Array.isArray(results) ? results : [];
  const total = list.length;
  const numeric = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const pct = (numerator, denominator) => (denominator ? Number((numerator / denominator * 100).toFixed(2)) : 0);
  const passed = list.filter(item => item.passed === true).length;
  const routine = list.filter(item => item.routine === true);
  const routinePassed = routine.filter(item => item.passed === true).length;
  const unfamiliar = list.filter(item => item.routine !== true);
  const unfamiliarPassed = unfamiliar.filter(item => item.passed === true).length;
  const repairAttemptsFor = item => numeric(item.repairAttempts);
  const modelCallsFor = item => Number.isFinite(item.modelCalls)
    ? numeric(item.modelCalls)
    : numeric(item.requestCount) + numeric(item.localReviewModelCalls);
  const firstAttemptSuccessCount = list.filter(item =>
    item.firstAttemptSuccess === true || (item.passed === true && repairAttemptsFor(item) === 0)
  ).length;
  const tasksWithRepairAttempts = list.filter(item => repairAttemptsFor(item) > 0).length;
  const tasksPassedWithRepair = list.filter(item => item.passed === true && repairAttemptsFor(item) > 0).length;
  const regressions = list.filter(item => item.regression === true).map(item => item.id);
  const falseCompletionClaims = list.filter(item =>
    item.falseCompletionClaim === true || (item.claimedComplete === true && item.passed !== true)
  ).length;
  const elapsedValues = list.map(item => numeric(item.elapsedMs));
  const sortedElapsed = [...elapsedValues].sort((a, b) => a - b);
  const medianElapsedMs = sortedElapsed.length
    ? (sortedElapsed.length % 2
      ? sortedElapsed[Math.floor(sortedElapsed.length / 2)]
      : Math.round((sortedElapsed[sortedElapsed.length / 2 - 1] + sortedElapsed[sortedElapsed.length / 2]) / 2))
    : 0;
  const totalElapsedMs = elapsedValues.reduce((sum, value) => sum + value, 0);
  const averageElapsedMs = total ? Math.round(totalElapsedMs / total) : 0;
  const totalRepairAttempts = list.reduce((sum, item) => sum + repairAttemptsFor(item), 0);
  const totalRequests = list.reduce((sum, item) => sum + numeric(item.requestCount), 0);
  const totalLocalReviewCalls = list.reduce((sum, item) => sum + numeric(item.localReviewModelCalls), 0);
  const totalModelCalls = list.reduce((sum, item) => sum + modelCallsFor(item), 0);
  return {
    total,
    passed,
    failed: total - passed,
    completionRate: pct(passed, total),
    finalVerifiedSuccess: passed,
    finalVerifiedSuccessRate: pct(passed, total),
    firstAttemptSuccess: firstAttemptSuccessCount,
    firstAttemptSuccessRate: pct(firstAttemptSuccessCount, total),
    routineTotal: routine.length,
    routinePassed,
    routineCompletionRate: pct(routinePassed, routine.length),
    unfamiliarTotal: unfamiliar.length,
    unfamiliarPassed,
    unfamiliarCompletionRate: pct(unfamiliarPassed, unfamiliar.length),
    totalElapsedMs,
    averageElapsedMs,
    averageCompletionTimeMs: averageElapsedMs,
    averageCompletionTimeSeconds: Number((averageElapsedMs / 1000).toFixed(2)),
    medianCompletionTimeMs: medianElapsedMs,
    totalRepairAttempts,
    averageRepairAttempts: total ? Number((totalRepairAttempts / total).toFixed(2)) : 0,
    tasksWithRepairAttempts,
    tasksPassedWithRepair,
    successfulRepairs: tasksPassedWithRepair,
    successfulRepairRate: pct(tasksPassedWithRepair, tasksWithRepairAttempts),
    repairAttemptSuccessRate: pct(tasksPassedWithRepair, totalRepairAttempts),
    totalRequests,
    totalLocalReviewCalls,
    totalModelCalls,
    averageModelCalls: total ? Number((totalModelCalls / total).toFixed(2)) : 0,
    averageAgentModelCalls: total ? Number((totalRequests / total).toFixed(2)) : 0,
    totalPromptTokens: list.reduce((sum, item) => sum + numeric(item.promptTokens), 0),
    totalGeneratedTokens: list.reduce((sum, item) => sum + numeric(item.generatedTokens), 0),
    regressionCount: regressions.length,
    regressionRate: pct(regressions.length, total),
    regressions,
    falseCompletionClaims,
    falseCompletionRate: pct(falseCompletionClaims, total)
  };
}

async function checkOllama(model) {
  const response = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("Ollama tags request failed: " + response.status);
  const payload = await response.json();
  const names = (payload.models || []).map(item => item.name);
  if (!names.includes(model) && !names.includes(model + ":latest")) {
    throw new Error("Model " + model + " is not available in Ollama. Available: " + (names.join(", ") || "none"));
  }
  return names;
}

async function main() {
  const startedAt = new Date().toISOString();
  const args = process.argv.slice(2);
  const readArg = (name, fallback = null) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const mode = readArg("--mode", "mock");
  if (!["mock", "live"].includes(mode)) throw new Error("--mode must be mock or live.");
  const model = readArg("--model", process.env.LOCALCODER_BENCH_MODEL || "qwen3:4b");
  const timeoutMs = Number.parseInt(readArg("--timeout", "150000"), 10) || 150000;
  const selected = readArg("--tasks", null);
  const outFile = path.resolve(PROJECT_ROOT, readArg("--out", ".localcoder-benchmark-suite.json"));
  const tasks = selected ? TASKS.filter(task => selected.split(",").map(item => item.trim()).includes(task.id)) : TASKS;
  if (!tasks.length) throw new Error("No benchmark tasks matched --tasks.");

  if (mode === "live") {
    const names = await checkOllama(model);
    console.log("Live mode: model " + model + " is available. Ollama models: " + names.join(", "));
  } else {
    console.log("Mock mode: deterministic scripted adapter validates the harness only. These are NOT model capability results.");
  }
  const results = [];
  for (const task of tasks) {
    process.stdout.write("Running " + task.id + " (" + task.category + ") ... ");
    const result = await runTask(task, { mode, model, timeoutMs });
    results.push(result);
    console.log(result.passed ? "PASS" : "FAIL", "(" + result.elapsedMs + " ms, repairs " + result.repairAttempts + ")");
  }
  const summary = summarize(results);
  const baselineComparableTasks = results.filter(item => item.baselineTask !== false);
  const report = {
    suite: "localcoder-held-out-v2",
    mode,
    model: mode === "live" ? model : "mock-scripted",
    startedAt,
    finishedAt: new Date().toISOString(),
    note: mode === "live"
      ? "Real AgentRuntime + local Ollama results with independent executable verification."
      : "Mock/scripted harness validation only; do not interpret as model capability or benchmark pass rates.",
    metricDefinitions: {
      firstAttemptSuccess: "Task passes independent verification with zero repair attempts.",
      finalVerifiedSuccess: "Task passes independent verification, executable tests, and preserve-tests constraints.",
      successfulRepairRate: "Percentage of tasks with at least one repair attempt that ultimately pass independent verification.",
      repairAttemptSuccessRate: "Successfully repaired tasks divided by total repair attempts (diagnostic only).",
      regressionRate: "Percentage of all tasks where a previously passing baseline suite fails after the agent run.",
      averageModelCalls: "Mean agent model requests plus advisory local-review model calls per task.",
      averageCompletionTimeMs: "Mean wall-clock task duration in milliseconds.",
      falseCompletionClaims: "Tasks where the agent returned status completed while independent verification or executable checks failed."
    },
    summary,
    baselineComparable: {
      taskCount: baselineComparableTasks.length,
      summary: summarize(baselineComparableTasks)
    },
    tasks: results
  };
  await fsp.writeFile(outFile, JSON.stringify(report, null, 2), "utf8");
  console.log("\nSummary (" + mode + "): " + summary.passed + "/" + summary.total + " passed; routine " + summary.routinePassed + "/" + summary.routineTotal + " (" + summary.routineCompletionRate + "%); unfamiliar " + summary.unfamiliarPassed + "/" + summary.unfamiliarTotal + " (" + summary.unfamiliarCompletionRate + "%); repair attempts " + summary.totalRepairAttempts + "; requests " + summary.totalRequests + "; prompt tokens " + summary.totalPromptTokens + "; generated tokens " + summary.totalGeneratedTokens + "; regressions " + (summary.regressions.join(",") || "none"));
  console.log("Metrics (" + mode + "): first-attempt " + summary.firstAttemptSuccess + "/" + summary.total + " (" + summary.firstAttemptSuccessRate + "%); final-verified " + summary.finalVerifiedSuccess + "/" + summary.total + " (" + summary.finalVerifiedSuccessRate + "%); successful-repair-rate " + summary.successfulRepairRate + "% (" + summary.tasksPassedWithRepair + "/" + summary.tasksWithRepairAttempts + " repaired tasks); regression-rate " + summary.regressionRate + "% (" + summary.regressionCount + "); false-completion-claims " + summary.falseCompletionClaims + " (" + summary.falseCompletionRate + "%); avg-model-calls " + summary.averageModelCalls + " (agent " + summary.averageAgentModelCalls + ", review " + summary.totalLocalReviewCalls + " total); avg-completion-time " + summary.averageCompletionTimeSeconds + " s; median-completion-time " + summary.medianCompletionTimeMs + " ms");
  if (baselineComparableTasks.length !== results.length) {
    const baseline = report.baselineComparable.summary;
    console.log("Original baseline subset (" + baselineComparableTasks.length + " tasks): " + baseline.passed + "/" + baseline.total + " passed; first-attempt " + baseline.firstAttemptSuccessRate + "%; successful-repair-rate " + baseline.successfulRepairRate + "%; regression-rate " + baseline.regressionRate + "%; false-completion-claims " + baseline.falseCompletionClaims + "; avg-model-calls " + baseline.averageModelCalls + "; avg-completion-time " + baseline.averageCompletionTimeSeconds + " s");
  }
  console.log("Report written to " + outFile);
  if (mode === "mock" && summary.passed !== summary.total) process.exitCode = 1;
  if (mode === "live" && summary.regressions.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
}

module.exports = { TASKS, runTask, summarize, createMockAdapter, criteriaForChanges, checkOllama };
