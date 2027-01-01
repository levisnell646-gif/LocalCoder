// Conservative JSON recovery for local-model responses.
// Models sometimes wrap valid JSON in prose or code fences, or add trailing
// commas, unescaped newlines inside strings, or typographic quotes. Every
// repair here stays syntactically conservative: the output is still parsed
// with JSON.parse, so a response that is truly broken still fails closed.

function stripCodeFence(value) {
  const text = String(value);
  const fenced = /```(?:json|jsonc)?[ \t]*\r?\n?([\s\S]*?)```/i.exec(text);
  if (fenced && fenced[1].trim()) return fenced[1].trim();
  return text;
}

function extractBalancedObjects(text) {
  const candidates = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) inString = false;
      continue;
    }
    if (char === '"' || char === "'") { inString = true; quote = char; continue; }
    if (char === "{" || char === "[") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === "}" || char === "]") {
      if (depth > 0) depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(text.slice(start, index + 1));
        start = -1;
      }
    }
  }
  return candidates;
}

function repairOutsideStrings(text, transform) {
  // Walk the text and apply the character transform only outside JSON strings.
  let output = "";
  let inString = false;
  let quote = "";
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) { output += char; escaped = false; continue; }
      if (char === "\\") { output += char; escaped = true; continue; }
      if (char === quote) { inString = false; output += char; continue; }
      output += char;
      continue;
    }
    if (char === '"' || char === "'") { inString = true; quote = char; output += char; continue; }
    output += transform(char, output);
  }
  return output;
}

function removeTrailingCommas(text) {
  let output = "";
  let inString = false;
  let escaped = false;
  let pendingComma = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; output += char; pendingComma = false; continue; }
    if (char === ",") { pendingComma = true; output += char; continue; }
    if (pendingComma && /\s/.test(char)) { output += char; continue; }
    if (pendingComma && (char === "}" || char === "]")) {
      // Drop the comma immediately before the closing delimiter.
      output = output.replace(/,\s*$/, "");
      pendingComma = false;
      output += char;
      continue;
    }
    pendingComma = false;
    output += char;
  }
  return output;
}

function escapeControlCharactersInStrings(text) {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (!inString) {
      if (char === '"') inString = true;
      output += char;
      continue;
    }
    if (escaped) { output += char; escaped = false; continue; }
    if (char === "\\") { output += char; escaped = true; continue; }
    if (char === '"') { inString = false; output += char; continue; }
    if (char === "\n") { output += "\\n"; continue; }
    if (char === "\r") { output += "\\r"; continue; }
    if (char === "\t") { output += "\\t"; continue; }
    if (char.charCodeAt(0) < 0x20) { output += "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"); continue; }
    output += char;
  }
  return output;
}

function replaceSmartDoubleQuotes(text) {
  // Convert curly double quotes used as JSON delimiters. Curly quotes that
  // appear inside an already quoted string are kept as string content.
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) { output += char; escaped = false; continue; }
      if (char === "\\") { output += char; escaped = true; continue; }
      if (char === "\u201D") {
        const rest = text.slice(index + 1).replace(/^\s+/, "");
        if (!rest || /^[,}\]\:]/.test(rest)) { output += '"'; inString = false; continue; }
      }
      if (char === '"') { inString = false; output += char; continue; }
      output += char;
      continue;
    }
    if (char === '"') { inString = true; output += char; continue; }
    if (char === "\u201C" || char === "\u201D") { inString = true; output += '"'; continue; }
    output += char;
  }
  return output;
}

function attemptParse(candidate) {
  try { return { ok: true, value: JSON.parse(candidate) }; }
  catch { return { ok: false }; }
}

function parseModelJson(raw) {
  if (typeof raw !== "string") throw new Error("The model returned no text.");
  const cleaned = raw.replace(/^\uFEFF/, "").trim();
  if (!cleaned) throw new Error("The model returned no text.");

  const direct = attemptParse(cleaned);
  if (direct.ok) return direct.value;

  const unfenced = stripCodeFence(cleaned);
  if (unfenced !== cleaned) {
    const parsed = attemptParse(unfenced);
    if (parsed.ok) return parsed.value;
  }

  const candidates = [];
  for (let index = unfenced.indexOf("{"); index >= 0; index = unfenced.indexOf("{", index + 1)) {
    const balanced = extractBalancedObjects(unfenced.slice(index));
    if (balanced.length) { candidates.push(balanced[0]); break; }
  }
  if (unfenced.includes("[")) {
    const arrayStart = unfenced.indexOf("[");
    const balancedArray = extractBalancedObjects(unfenced.slice(arrayStart));
    if (balancedArray.length) candidates.push(balancedArray[0]);
  }
  // Fall back to the widest brace range when balanced scanning did not help.
  const firstBrace = unfenced.indexOf("{");
  const lastBrace = unfenced.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(unfenced.slice(firstBrace, lastBrace + 1));

  for (const candidate of candidates) {
    if (!candidate) continue;
    const variants = [
      candidate,
      removeTrailingCommas(candidate),
      escapeControlCharactersInStrings(candidate),
      removeTrailingCommas(escapeControlCharactersInStrings(candidate)),
      replaceSmartDoubleQuotes(candidate),
      removeTrailingCommas(replaceSmartDoubleQuotes(escapeControlCharactersInStrings(candidate)))
    ];
    for (const variant of variants) {
      const parsed = attemptParse(variant);
      if (parsed.ok) return parsed.value;
    }
  }

  throw new Error("The model did not return valid JSON. Ask it again with a more specific request.");
}

module.exports = {
  parseModelJson,
  stripCodeFence,
  extractBalancedObjects,
  removeTrailingCommas,
  escapeControlCharactersInStrings,
  replaceSmartDoubleQuotes
};
