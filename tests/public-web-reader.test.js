const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ToolExecutor } = require("../src/agent/tool-executor");
const { isPublicIPv4, validatePublicUrl, fetchPublicHttpsPage, parseDuckDuckGoResults } = require("../src/agent/public-web-reader");

test("public HTTPS URL validation rejects non-HTTPS, local hosts, credentials and custom ports", () => {
  assert.throws(() => validatePublicUrl("http://example.com"), /HTTPS/);
  assert.throws(() => validatePublicUrl("https://localhost"), /public DNS/);
  assert.throws(() => validatePublicUrl("https://service.local"), /public DNS/);
  assert.throws(() => validatePublicUrl("https://user:pass@example.com"), /credentials/);
  assert.throws(() => validatePublicUrl("https://example.com:8443"), /standard HTTPS port/);
  assert.throws(() => validatePublicUrl("https://127.0.0.1"), /public DNS/);
  assert.equal(validatePublicUrl("https://example.com/docs#section").href, "https://example.com/docs");
});

test("public IPv4 checker rejects private, loopback, link-local, documentation, platform and multicast ranges", () => {
  for (const address of ["10.0.0.1", "127.0.0.1", "169.254.1.2", "172.16.0.1",
    "192.168.1.1", "100.64.0.1", "198.18.0.1", "192.0.2.1", "203.0.113.1",
    "224.0.0.1", "168.63.129.16"]) {
    assert.equal(isPublicIPv4(address), false, address);
  }
  assert.equal(isPublicIPv4("93.184.216.34"), true);
});

test("public webpage reader pins a vetted public address and returns bounded text", async () => {
  let requestedAddress = null;
  let requestedUrl = null;
  const result = await fetchPublicHttpsPage("https://example.com/docs", {
    resolveHost: async host => { assert.equal(host, "example.com"); return "93.184.216.34"; },
    request: async (url, address) => {
      requestedAddress = address; requestedUrl = url.href;
      return { statusCode: 200, headers: { "content-type": "text/plain; charset=utf-8" }, body: Buffer.from("Documentation text") };
    }
  });
  assert.equal(requestedAddress, "93.184.216.34");
  assert.equal(requestedUrl, "https://example.com/docs");
  assert.equal(result.content, "Documentation text");
  assert.equal(result.finalUrl, "https://example.com/docs");
});

test("public webpage reader blocks private DNS results before connecting", async () => {
  let connected = false;
  await assert.rejects(fetchPublicHttpsPage("https://example.com", {
    resolveHost: async () => "10.1.2.3",
    request: async () => { connected = true; throw new Error("must not connect"); }
  }), /public IPv4/);
  assert.equal(connected, false);
});

test("public webpage reader requires separate approval for redirects and revalidates destinations", async () => {
  let requests = 0;
  const resolver = async host => host === "example.com" ? "93.184.216.34" : "1.1.1.1";
  await assert.rejects(fetchPublicHttpsPage("https://example.com/start", {
    resolveHost: resolver,
    request: async () => {
      requests += 1;
      return { statusCode: 302, headers: { location: "https://docs.example.com/page" }, body: Buffer.alloc(0) };
    },
    authorizeRedirect: async () => false
  }), /Redirect blocked/);
  assert.equal(requests, 1);
  requests = 0;
  const approved = await fetchPublicHttpsPage("https://example.com/start", {
    resolveHost: resolver,
    request: async url => {
      requests += 1;
      return url.hostname === "example.com"
        ? { statusCode: 302, headers: { location: "https://docs.example.com/page" }, body: Buffer.alloc(0) }
        : { statusCode: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("OK") };
    },
    authorizeRedirect: async url => url === "https://docs.example.com/page"
  });
  assert.equal(approved.content, "OK");
  assert.equal(approved.finalUrl, "https://docs.example.com/page");
  assert.equal(requests, 2);
});

test("public webpage reader rejects binary response types and oversized content", async () => {
  await assert.rejects(fetchPublicHttpsPage("https://example.com/archive", {
    resolveHost: async () => "93.184.216.34",
    request: async () => ({ statusCode: 200, headers: { "content-type": "application/octet-stream" }, body: Buffer.from([0, 1, 2]) })
  }), /unsupported content type/);
  await assert.rejects(fetchPublicHttpsPage("https://example.com/large", {
    resolveHost: async () => "93.184.216.34",
    maxBytes: 4,
    request: async () => ({ statusCode: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("012345") })
  }), /response limit/);
});

test("agent web tool requires opt-in and requests approval again for each redirect", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-web-tool-"));
  const approvals = [];
  const fetches = [];
  try {
    const disabled = new ToolExecutor({ root, publicWebReader: async () => { throw new Error("should not fetch"); } });
    await assert.rejects(disabled.execute("read_public_webpage", { url: "https://example.com" }), /disabled/);

    const enabled = new ToolExecutor({
      root,
      networkApproval: async ({ url }) => { approvals.push(url); return true; },
      publicWebReader: async (url, options) => {
        fetches.push(url);
        await options.authorizeRedirect("https://docs.example.com/next");
        return { finalUrl: url, content: "read-only" };
      }
    });
    const result = await enabled.execute("read_public_webpage", { url: "https://example.com/start" });
    assert.equal(result.content, "read-only");
    assert.deepEqual(approvals, ["https://example.com/start", "https://docs.example.com/next"]);
    assert.deepEqual(fetches, ["https://example.com/start"]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("agent web tool rejects an invalid URL before showing an approval prompt", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-web-invalid-"));
  let approvals = 0;
  try {
    const executor = new ToolExecutor({
      root,
      networkApproval: async () => { approvals += 1; return true; }
    });
    await assert.rejects(executor.execute("read_public_webpage", { url: "http://127.0.0.1" }), /HTTPS/);
    assert.equal(approvals, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


test("DuckDuckGo parser extracts bounded public result links and snippets", () => {
  const html = '<a class="result__a" href="https://example.org/docs">Example Docs</a><a class="result__snippet">Official documentation</a>' +
    '<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fdeveloper.example.com%2Fguide">Developer Guide</a>';
  const results = parseDuckDuckGoResults(html, 8);
  assert.equal(results.length, 2);
  assert.equal(results[0].title, "Example Docs");
  assert.equal(results[0].url, "https://example.org/docs");
  assert.equal(results[0].snippet, "Official documentation");
  assert.equal(results[1].url, "https://developer.example.com/guide");
});

test("web search tool is opt-in, validates query length and requires provider approval", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-web-search-"));
  const approvals = [];
  const searches = [];
  try {
    const disabled = new ToolExecutor({ root, publicWebSearcher: async () => { throw new Error("must not search"); } });
    await assert.rejects(disabled.execute("search_public_web", { query: "local coding agent" }), /disabled/);

    const enabled = new ToolExecutor({
      root,
      networkApproval: async ({ url }) => { approvals.push(url); return true; },
      publicWebSearcher: async (query, options) => {
        searches.push(query);
        await options.authorizeRedirect("https://html.duckduckgo.com/redirect");
        return { query, results: [{ title: "Docs", url: "https://example.org", snippet: "Relevant" }] };
      }
    });
    const result = await enabled.execute("search_public_web", { query: "  node.js fetch API  " });
    assert.equal(result.query, "node.js fetch API");
    assert.deepEqual(searches, ["node.js fetch API"]);
    assert.equal(approvals.length, 2);
    assert.match(approvals[0], /^https:\/\/html\.duckduckgo\.com\/html\//);
    await assert.rejects(enabled.execute("search_public_web", { query: "x".repeat(201) }), /1–200/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
