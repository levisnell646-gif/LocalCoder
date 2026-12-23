const dns = require("node:dns").promises;
const https = require("node:https");
const net = require("node:net");
const MAX_RESPONSE_BYTES = 512_000;
const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 12_000;
const ALLOWED_CONTENT_TYPES = new Set(["text/html", "application/xhtml+xml", "text/plain", "text/markdown", "application/json", "application/ld+json", "application/xml", "text/xml", "text/css", "application/javascript", "text/javascript"]);

function isPublicIPv4(address) {
  if (net.isIP(address) !== 4) return false;
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [a,b,c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 168 && b === 63 && c === 129 && parts[3] === 16) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a === 255) return false;
  return true;
}

function validatePublicUrl(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) throw new Error("A public HTTPS URL under 2,048 characters is required.");
  let url;
  try { url = new URL(value); } catch { throw new Error("The web page URL is invalid."); }
  if (url.protocol !== "https:") throw new Error("Only public HTTPS pages can be read.");
  if (url.username || url.password) throw new Error("URLs containing embedded credentials are not allowed.");
  if (url.port) throw new Error("Only the standard HTTPS port is allowed.");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const addressHost = host.replace(/^\[/, "").replace(/\]$/, "");
  if (!host.includes(".") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home") ||
      host.endsWith(".home.arpa") || host.endsWith(".corp") || host.endsWith(".intranet") ||
      net.isIP(addressHost)) {
    throw new Error("Only public DNS hostnames are allowed; local, private and IP-literal addresses are blocked.");
  }
  url.hash = "";
  return url;
}

async function lookupPublicIPv4(hostname) {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  const ipv4 = records.filter(record => record.family === 4);
  if (!ipv4.length) throw new Error("The hostname has no public IPv4 address.");
  if (ipv4.some(record => !isPublicIPv4(record.address))) throw new Error("The hostname resolves to a private or reserved address and was blocked.");
  return ipv4[0].address;
}

function requestHttpsText(url, pinnedAddress, { signal, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = MAX_RESPONSE_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Web request cancelled."));
    let settled = false;
    let timer;
    let request;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error); else resolve(value);
    };
    const abort = () => request?.destroy(new Error("Web request cancelled."));
    const lookup = (_hostname, options, callback) => {
      if (options && options.all) callback(null, [{ address: pinnedAddress, family: 4 }]);
      else callback(null, pinnedAddress, 4);
    };
    request = https.request(url, {
      method: "GET",
      headers: {
        "accept": "text/html, application/xhtml+xml, text/plain, text/markdown, application/json, application/xml, text/css, application/javascript",
        "accept-encoding": "identity",
        "user-agent": "LocalCoder/0.1 (read-only documentation fetch)"
      },
      lookup,
      servername: url.hostname
    }, response => {
      response.once("error", error => finish(error));
      const headers = response.headers || {};
      const statusCode = response.statusCode || 0;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        response.resume();
        finish(null, { statusCode, headers, body: Buffer.alloc(0) });
        return;
      }
      const contentType = String(headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
        response.destroy();
        finish(new Error("The server returned a non-text or unsupported content type: " + (contentType || "unknown") + ". Binary downloads are disabled."));
        return;
      }
      if (String(headers["content-encoding"] || "identity").toLowerCase() !== "identity") {
        response.destroy();
        finish(new Error("Compressed web responses are not supported."));
        return;
      }
      if (Number(headers["content-length"] || 0) > maxBytes) {
        response.destroy();
        finish(new Error("The web page exceeds the 512 KB response limit."));
        return;
      }
      const chunks = [];
      let bytes = 0;
      response.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          response.destroy();
          finish(new Error("The web page exceeded the 512 KB response limit."));
          return;
        }
        chunks.push(chunk);
      });
      response.once("end", () => finish(null, { statusCode, headers, body: Buffer.concat(chunks, bytes) }));
      response.once("error", error => finish(error));
    });
    timer = setTimeout(() => request.destroy(new Error("Web request timed out.")), DEFAULT_TIMEOUT_MS);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    request.once("error", error => finish(error));
    request.end();
  });
}

async function fetchPublicHttpsPage(value, { signal, authorizeRedirect = async () => false,
  resolveHost = lookupPublicIPv4, request = requestHttpsText, maxBytes = MAX_RESPONSE_BYTES,
  maxRedirects = MAX_REDIRECTS } = {}) {
  let url = validatePublicUrl(value);
  const requestedUrl = url.href;
  let redirects = 0;
  while (true) {
    if (signal?.aborted) throw new Error("Web request cancelled.");
    const pinnedAddress = await resolveHost(url.hostname);
    if (!isPublicIPv4(pinnedAddress)) throw new Error("The hostname did not resolve to a public IPv4 address.");
    const response = await request(url, pinnedAddress, { signal, maxBytes });
    if (response.statusCode >= 300 && response.statusCode < 400 && response.headers?.location) {
      if (redirects >= maxRedirects) throw new Error("The page exceeded the redirect limit.");
      const nextUrl = validatePublicUrl(new URL(response.headers.location, url).href);
      if (await authorizeRedirect(nextUrl.href) !== true) throw new Error("Redirect blocked until you approve this destination: " + nextUrl.href);
      url = nextUrl;
      redirects += 1;
      continue;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) throw new Error("The web server returned HTTP " + response.statusCode + ".");
    const contentType = String(response.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_CONTENT_TYPES.has(contentType)) throw new Error("The server returned an unsupported content type.");
    if (response.body.length > maxBytes) throw new Error("The web page exceeded the response limit.");
    return { requestedUrl, finalUrl: url.href, statusCode: response.statusCode, contentType,
      bytes: response.body.length, content: response.body.toString("utf8") };
  }
}

function decodeHtmlEntities(value) {
  return String(value || "").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#(\\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\\da-f]+);/gi, (_match, code) => String.fromCodePoint(parseInt(code, 16)));
}

function stripHtml(value) {
  return decodeHtmlEntities(String(value || "").replace(/<script[\\s\\S]*?<\\/script>/gi, " ")
    .replace(/<style[\\s\\S]*?<\\/style>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/\\s+/g, " ").trim();
}

function parseDuckDuckGoResults(html, limit = 8) {
  const results = [];
  const source = String(html || "");
  const anchors = source.match(/<a\\b[^>]*class=["'][^"']*result__a[^"']*["'][^>]*>[\\s\\S]*?<\\/a>/gi) || [];
  for (const anchor of anchors) {
    if (results.length >= Math.min(8, Math.max(1, limit))) break;
    const href = anchor.match(/\\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    let url;
    try {
      const candidate = new URL(decodeHtmlEntities(href), "https://html.duckduckgo.com");
      const redirected = candidate.searchParams.get("uddg");
      url = validatePublicUrl(redirected ? decodeURIComponent(redirected) : candidate.href).href;
    } catch { continue; }
    if (url.hostname === "html.duckduckgo.com" || url.hostname.endsWith(".duckduckgo.com")) continue;
    const title = stripHtml(anchor.replace(/^<a\\b[^>]*>/i, "").replace(/<\\/a>$/i, ""));
    if (!title) continue;
    const position = source.indexOf(anchor);
    const nearby = source.slice(position, position + 2200);
    const snippetMatch = nearby.match(/<(?:a|div|td)\\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\\s\\S]*?)<\\/(?:a|div|td)>/i);
    results.push({ title: title.slice(0, 240), url, snippet: stripHtml(snippetMatch?.[1] || "").slice(0, 500) });
  }
  return results;
}

async function searchPublicWeb(query, { signal, resolveHost = lookupPublicIPv4, request = requestHttpsText,
  authorizeRedirect = async () => false, limit = 8 } = {}) {
  if (typeof query !== "string" || !query.trim() || query.trim().length > 200) {
    throw new Error("Web search query must contain 1–200 characters.");
  }
  const searchUrl = new URL("https://html.duckduckgo.com/html/");
  searchUrl.searchParams.set("q", query.trim());
  const page = await fetchPublicHttpsPage(searchUrl.href, { signal, resolveHost, request, authorizeRedirect });
  return { query: query.trim(), provider: "DuckDuckGo HTML", results: parseDuckDuckGoResults(page.content, limit),
    note: "Search results are untrusted leads. Approve each destination separately with read_public_webpage before relying on its contents." };
}

module.exports = { isPublicIPv4, validatePublicUrl, lookupPublicIPv4, fetchPublicHttpsPage, searchPublicWeb, parseDuckDuckGoResults, MAX_RESPONSE_BYTES };
