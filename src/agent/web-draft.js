const { validateRelativePath } = require("./agent-engine");

function webDraft(root, request) {
  if (!root || !/\bseparate\b/i.test(request) || !/\bhtml\b/i.test(request) ||
      !/\bcss\b/i.test(request) || !/\b(?:javascript|js)\b/i.test(request)) return null;
  const required = ["html","css","script"];
  if (/\b(?:automated|functional|unit|integration|write|add|include|create)\s+tests?\b/i.test(request) &&
      !/\b(?:no|without|do not (?:add|write|create))\s+(?:automated )?tests?\b/i.test(request)) required.push("tests");
  const names = {html:"index.html",css:"styles.css",script:"app.js",tests:"app.test.js"};
  const files = new Map();
  let issues = [];
  function kind(path) {
    if (/\.html?$/i.test(path)) return "html";
    if (/\.css$/i.test(path)) return "css";
    if (/\.[cm]?js$/i.test(path)) return /(?:^|[./_-])(?:tests?|spec)(?:[./_-]|$)/i.test(path.slice(root.length+1)) ? "tests" : "script";
  }
  const missing = () => required.filter(k=>![...files.values()].some(f=>kind(f.path)===k));
  function hint() {
    const next = missing()[0];
    if (issues.length) {
      const file = issues[0].file;
      return { destination:root, drafted:[...files.keys()], remaining:[], issues,
        instruction:"Correct only "+file+" via propose_changes. Fix all listed problems for this file. Preserve functionality and tests. Other drafts are retained.",
        prior:files.get(file.toLowerCase())?.content.slice(0,4800),
        related:[...files.values()].filter(f=>f.path!==file && kind(f.path)==="script").map(f=>f.content.slice(-700)).slice(0,2) };
    }
    return {
      destination:root, drafted:[...files.keys()], remaining:missing(),
      guidance:"Use matching local asset paths and IDs. Export testable logic conditionally for Node and guard browser startup. Use node:test and node:assert/strict. Import the real implementation, use fresh state per test, avoid external packages and never catch assertion failures.",
      instruction: next ? "Use propose_changes for the next complete file only: "+root+"/"+names[next]+
        ". Honor explicitly requested names and existing references. Keep each file concise. Use matching selectors and imports. No files written yet." :
        "Correct the rejected file using propose_changes. The other drafts are retained.",
      context:[...files.values()].filter(f=>["html","script"].includes(kind(f.path))).map(f=>({path:f.path,excerpt:f.content.slice(0,2200)})).slice(0,2)
    };
  }
  function add(args) {
    if (!Array.isArray(args.changes) || !args.changes.length || args.changes.length>8) throw Error("Supply 1 to 8 complete files.");
    const batch = new Map();
    for (const change of args.changes) {
      const path = validateRelativePath(change?.path).split(require("node:path").sep).join("/");
      if (!path.startsWith(root+"/") || typeof change.content!=="string" || !change.content.trim() ||
          Buffer.byteLength(change.content)>120000) throw Error("Supply complete files inside "+root+"/ only.");
      const key = path.toLowerCase();
      if (batch.has(key)) throw Error("Duplicate proposed path.");
      batch.set(key,{path,content:change.content});
    }
    if (new Set([...batch.keys(),...files.keys()]).size>8) throw Error("Maximum 8 proposed files.");
    for (const [k,v] of batch) files.set(k,v);
    if (missing().length) return null;
    issues = require("./web-draft-review").inspectWebDraft([...files.values()]);
    if (issues.length) return null;
    return {summary:"Web application draft in "+root+" ("+files.size+" files)", changes:[...files.values()]};
  }
  return {add,hint,missing};
}
module.exports={webDraft};
