const path = require("node:path").posix;
const { isBuiltin } = require("node:module");

// Static feedback for a new standalone web bundle. Never execute draft code.
function inspectWebDraft(changes) {
  const issues = [];
  const byPath = new Map(changes.map(f => [f.path, f.content]));
  const tests = /(?:^|[./_-])(?:tests?|spec)(?:[./_-]|$)/i;
  const scripts = changes.filter(f => /\.[cm]?js$/i.test(f.path));
  const apps = scripts.filter(f => !tests.test(path.basename(f.path)));
  const html = changes.filter(f => /\.html?$/i.test(f.path));
  const issue = (file, reason) => issues.push({file, reason:reason.slice(0,220)});
  for (const {path:file,content} of html) {
    for (const [tag,attr,ext] of [["script","src",/\.js$|\.mjs$/i],["link","href",/\.css$/i]]) {
      for (const [element] of content.matchAll(new RegExp("<"+tag+"\\b[^>]*>","gi"))) {
        const ref = element.match(new RegExp("\\b"+attr+"\\s*=\\s*['\"]([^'\"]+)","i"))?.[1].split(/[?#]/)[0];
        if (!ref || /^(?:\/|[a-z]+:)/i.test(ref) || !ext.test(ref)) continue;
        if (!byPath.has(path.join(path.dirname(file),ref))) {
          const options = changes.filter(f => ext.test(f.path) && !tests.test(path.basename(f.path)));
          issue(file,"Missing asset "+ref+". Match the actual draft: "+options.map(f=>path.relative(path.dirname(file),f.path)).join(", "));
        }
      }
    }
  }
  for (const {path:file,content} of scripts) {
    const isTest = tests.test(path.basename(file));
    let linked = false;
    for (const [,name] of content.matchAll(/(?:\brequire\s*\(\s*|\bfrom\s+|\bimport\s*(?:\(\s*)?)['"]([^'"]+)['"]/g)) {
      if (isBuiltin(name)) continue;
      if (name.startsWith(".")) {
        const dest = path.join(path.dirname(file),name);
        if (apps.some(f=>[dest,dest+".js",dest+".cjs",dest+"/index.js"].includes(f.path))) linked=true;
        else if (![dest,dest+".js",dest+".cjs",dest+"/index.js"].some(p=>byPath.has(p))) issue(file,"Missing relative import "+name);
      } else if (name==="jsdom" || name==="happy-dom" || name==="jest") {
        try { require.resolve(name); }
        catch { issue(file,"Unavailable package "+name+". Use node:test and node:assert/strict with injected browser dependencies."); }
      }
    }
    if (isTest) {
      if (!linked && !apps.some(f=>content.includes(path.basename(f.path)) && /readFile/.test(content)))
        issue(file,"Import the actual application module. Do not copy its implementation into tests.");
      if (/catch\s*\([^)]*\)\s*\{\s*console\.(?:log|error)\([^{}]*?\);?\s*\}/.test(content))
        issue(file,"Do not swallow failures. Let node:test report assertion errors.");
      if (/\.(?:update|delete|toggle)\w*\(\s*Date\.now\(\)/.test(content))
        issue(file,"Use the ID returned by creation instead of a new timestamp.");
    } else {
      // Restrict detection to ordinary class methods at the same indentation.
      let methods = null;
      for (const line of content.split(/\r?\n/)) {
        if (/^\s*(?:export\s+)?class\s+\w+/.test(line)) methods = new Set();
        const m = line.match(/^(\s+)((?:static\s+)?)(?:async\s+)?([$\w]+)\s*\([^)]*\)\s*\{/);
        if (!methods || !m || /^(?:if|for|while|catch|switch)$/.test(m[3])) continue;
        const key = m[1]+m[2]+m[3];
        if (methods.has(key)) issue(file,"Duplicate method "+m[3]+" overrides an earlier definition. Merge the handlers.");
        methods.add(key);
      }
      for (const [,id] of content.matchAll(/document\.getElementById\(['"]([\w-]+)['"]\)\.(?:value|addEventListener)\b/g)) {
        if (html.length && !html.some(f=>new RegExp("\\bid\\s*=\\s*['\"]"+id+"['\"]","i").test(f.content)) &&
            !content.includes(".id =") && !content.includes("innerHTML")) issue(file,"Missing HTML id "+id);
      }
    }
  }
  return [...new Map(issues.map(i=>[i.file+" "+i.reason,i])).values()].slice(0,12);
}
module.exports = { inspectWebDraft };
