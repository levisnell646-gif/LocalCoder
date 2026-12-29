const test = require("node:test");
const assert = require("node:assert/strict");
const { OllamaModel } = require("../src/agent/ollama-model");
const { createObjectiveDraft, assertObjectivePreserved } = require("../src/agent/objective-engine");

function ndjsonResponse(records, chunkSize = 3) {
  const bytes = new TextEncoder().encode(records.map(item => JSON.stringify(item)).join("\n") + "\n");
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          controller.enqueue(bytes.slice(offset, offset + chunkSize));
        }
        controller.close();
      }
    })
  };
}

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

test("streamed chat accumulates exact NDJSON content across split UTF-8 chunks and only completes at done", async () => {
  const previousFetch = global.fetch;
  const expected = JSON.stringify({
    type: "tool_call", tool: "read_file", arguments: { path: "src/café-🧪.js" }
  });
  const records = [
    { message: { content: expected.slice(0, 47) } },
    { message: { content: expected.slice(47) } },
    { done: true, done_reason: "stop" }
  ];
  const chunks = [];
  let request;
  global.fetch = async (url, options) => {
    request = { url: String(url), options, body: JSON.parse(options.body) };
    return ndjsonResponse(records, 2);
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.chat([{ role: "user", content: "Return one tool decision." }], {
      stream: true, onChunk: chunk => chunks.push(chunk)
    });
    assert.equal(result, expected);
    assert.equal(chunks.join(""), result);
    assert.equal(request.url, "http://127.0.0.1:11434/api/chat");
    assert.equal(request.options.redirect, "error");
    assert.equal(request.body.stream, true);
    assert.equal(request.body.format, "json");
  } finally { global.fetch = previousFetch; }
});
test("streamed chat rejects truncated, malformed and output-limit responses", async () => {
  const previousFetch = global.fetch;
  const cases = [
    { name: "missing done marker", response: [{ message: { content: "partial" } }], expected: /without an explicit done:true/ },
    { name: "malformed record", response: ["not-json"], expected: /malformed NDJSON/ },
    { name: "length finish", response: [{ message: { content: "partial" } }, { done: true, done_reason: "length" }], expected: /output-token limit/ }
  ];
  try {
    for (const item of cases) {
      global.fetch = async () => item.response[0] === "not-json"
        ? {
            ok: true,
            body: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("not-json\n")); controller.close(); } })
          }
        : ndjsonResponse(item.response, 7);
      const model = new OllamaModel({ model: "qwen3:4b" });
      await assert.rejects(model.chat([{ role: "user", content: "test" }], { stream: true }), item.expected, item.name);
    }
    global.fetch = async () => ndjsonResponse([{ message: { content: "x".repeat(256) } }, { done: true }], 64);
    const model = new OllamaModel({ model: "qwen3:4b" });
    await assert.rejects(model.chat([{ role: "user", content: "test" }], { stream: true, maxResponseBytes: 128 }), /response limit/);
  } finally { global.fetch = previousFetch; }
});

test("stream cancellation stops before a partial decision can be returned", async () => {
  const previousFetch = global.fetch;
  const controller = new AbortController();
  const prefix = JSON.stringify({ type: "final", summary: "partial" }).slice(0, 9);
  global.fetch = async () => ndjsonResponse([{ message: { content: prefix } }, { done: true }], 5);
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    await assert.rejects(model.chat([{ role: "user", content: "test" }], {
      stream: true, signal: controller.signal,
      onChunk: () => controller.abort(new Error("cancelled in stream callback"))
    }), /cancelled in stream callback/);
  } finally { global.fetch = previousFetch; }
});

test("respond uses streamed structured output and preserves the exact accumulated decision", async () => {
  const previousFetch = global.fetch;
  const expected = JSON.stringify({
    type: "final", summary: "No proposal was required.",
    acceptanceEvidence: [{ criterionId: "AC-1", status: "unverified", evidence: "No independent evidence." }]
  });
  const chunks = [];
  let requestBody;
  global.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return ndjsonResponse([
      { message: { content: expected.slice(0, 31) } },
      { message: { content: expected.slice(31) } },
      { done: true, done_reason: "stop" }
    ], 4);
  };
  try {
    const model = new OllamaModel({ model: "qwen3:4b" });
    const result = await model.respond({
      messages: [{ role: "user", content: "Finish the task." }],
      tools: [],
      onChunk: chunk => chunks.push(chunk)
    });
    assert.equal(result, expected);
    assert.equal(chunks.join(""), expected);
    assert.equal(requestBody.stream, true);
    assert.equal(requestBody.format, "json");
  } finally { global.fetch = previousFetch; }
});

test("plain chat can omit structured output and inference options", async () => {
  const previousFetch = global.fetch;
  let request;
  global.fetch = async (_url, options) => {
    request = options;
    return new Response(JSON.stringify({ done: true, done_reason: "stop", message: { content: "hello" } }));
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

test("non-stream chat bounds response bytes and requires an explicit completed response", async () => {
  const previousFetch = global.fetch;
  try {
    global.fetch = async () => new Response(JSON.stringify({
      done: true, done_reason: "stop", message: { content: "x".repeat(256) }
    }));
    const model = new OllamaModel({ model: "qwen3:4b" });
    await assert.rejects(
      model.chat([{ role: "user", content: "test" }], { maxResponseBytes: 128 }),
      /exceeded the 128 byte response limit/
    );

    for (const item of [
      { payload: { done: false, message: { content: "partial" } }, expected: /without an explicit done:true/ },
      { payload: { done: true, done_reason: "length", message: { content: "partial" } }, expected: /output-token limit/ },
      { payload: { done: true, done_reason: "stop", message: { content: "ok" } }, expected: null }
    ]) {
      global.fetch = async () => new Response(JSON.stringify(item.payload));
      if (item.expected) {
        await assert.rejects(model.chat([{ role: "user", content: "test" }]), item.expected);
      } else {
        assert.equal(await model.chat([{ role: "user", content: "test" }]), "ok");
      }
    }
  } finally { global.fetch = previousFetch; }
});

test("non-stream chat rejects malformed JSON and invalid UTF-8 without accepting content", async () => {
  const previousFetch = global.fetch;
  const model = new OllamaModel({ model: "qwen3:4b" });
  try {
    global.fetch = async () => new Response("{not-json");
    await assert.rejects(model.chat([{ role: "user", content: "test" }]), /malformed JSON/);

    global.fetch = async () => new Response(Buffer.from([0xff, 0xfe, 0xfd]));
    await assert.rejects(model.chat([{ role: "user", content: "test" }]), /invalid UTF-8/);
  } finally { global.fetch = previousFetch; }
});

test("non-stream chat propagates cancellation while reading the response body", async () => {
  const previousFetch = global.fetch;
  const controller = new AbortController();
  const model = new OllamaModel({ model: "qwen3:4b" });
  global.fetch = async (_url, options) => ({
    ok: true,
    body: new ReadableStream({
      pull(stream) {
        options.signal.addEventListener("abort", () => {
          stream.error(options.signal.reason || new Error("cancelled while reading response"));
        }, { once: true });
      }
    })
  });
  try {
    const pending = model.chat([{ role: "user", content: "test" }], { signal: controller.signal });
    setTimeout(() => controller.abort(new Error("cancelled while reading response")), 10);
    await assert.rejects(pending, /cancelled while reading response/);
  } finally { global.fetch = previousFetch; }
});
