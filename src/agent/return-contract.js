'use strict';

// Only diagnose a simple, unconditional return that contradicts explicit input identity.
function checkReturnContract(request, changes) {
  const match = /\b([A-Za-z_]\w*)\(\s*([A-Za-z_]\w*)\s*\)\s+(?:that\s+)?return(?:s|ing)\s+(?:the\s+)?(?:added|original|input|provided|supplied|inserted)\s+\2(?=\s*[,.;]|$)/i.exec(request);
  if (!match || !Array.isArray(changes)) return;
  const [, method, input] = match;
  const definition = new RegExp("(?:^|[\\n{;])\\s*(?:function\\s+)?" + method + "\\s*\\(\\s*([A-Za-z_]\\w*)\\s*\\)\\s*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}");
  for (const file of changes) {
    if (!/\.c?js$/.test(file?.path) || /\.(?:test|spec)\./.test(file.path)) continue;
    const found = definition.exec(file.content);
    if (!found) continue;
    const [, arg, body] = found;
    if (/\/\/|\/\*|\b(?:if|switch|try|throw|function)\b|=>/.test(body)) continue;
    const shape = /\b(?:are|as)\s+objects?\s*\{([\w,\s]+)\}/i.exec(request);
    const fields = shape?.[1].split(",").map(field => field.trim()) || [];
    if (fields.includes(input) && fields.length > 1 &&
        new RegExp("\\.push\\(\\s*" + arg + "\\s*\\)").test(body) &&
        fields.some(field => field !== input && new RegExp("\\]\\." + field + "\\s*=(?!=)").test(file.content))) {
      throw Object.assign(new Error("Storing the raw input conflicts with later field assignment. Store a new object with fields " + fields.join(", ") + " and return the original input separately. Test with primitive input and check the stored object. Resubmit all files."), {code:"RETURN_CONTRACT"});
    }
    const result = /\breturn\s+([^;\n]+);?\s*$/.exec(body)?.[1]?.trim();
    if (!result || result === arg || new RegExp("\\b(?:const|let|var)\\s+\\w+\\s*=\\s*"+arg+"\\s*(?:;|$)", "m").test(body)) continue;
    if (!/^(?:\{|true$|false$|this\.|[A-Za-z_]\w*$)/.test(result)) continue;
    throw Object.assign(new Error(method+"("+input+") must return its original argument. End the method with return "+arg+"; Keep any internal record separate. Resubmit all files with matching input equality assertions if tests were requested."), {code:"RETURN_CONTRACT"});
  }
}
function checkRequiredReturns(request, changes) {
  if (!Array.isArray(changes)) return;
  const text = String(request || "").replace(/`/g, "");
  const wanted = /\b(?:must\s+|should\s+)?return(?:s|ing)?\s+(?:the\s+|a\s+|an\s+)?(?:modified|updated|new|original|same|filled|changed|sorted|result(?:ing)?|true|false|boolean|length|count|number|string|array|object|value|index|sum|total|grid|matrix|list|promise|[A-Za-z_$]\w*)\b[^.;\n]{0,60}/i.exec(text);
  const declaration = /\b(?:implement|create|write|define)\s+([A-Za-z_$]\w*)\s*\(([^)]*)\)/i.exec(text);
  if (!wanted || !declaration) return;
  const method = declaration[1];
  const params = declaration[2].split(",").map(value => value.trim().split(/\s*=\s*/)[0].trim()).filter(Boolean);
  const phrase = wanted[0].trim().replace(/^Return/, "return");
  const mentioned = (phrase.match(/\b[A-Za-z_$]\w*\b/g) || []).find(word => params.includes(word) && word !== method);
  const ts = (() => { try { return require("../../.lc-analysis/node_modules/typescript"); } catch { return null; } })();
  for (const file of changes) {
    if (!/\.(?:js|cjs|mjs)$/i.test(String(file?.path || "")) || /\.(?:test|spec)\./i.test(file.path)) continue;
    const content = String(file.content || "");
    let target = null;
    if (ts) {
      let tree;
      try { tree = ts.createSourceFile(file.path, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS); } catch { continue; }
      if (tree.parseDiagnostics.length) continue;
      const find = node => {
        if (target) return;
        if (ts.isFunctionDeclaration(node) && node.name?.text === method) target = node;
        else if (ts.isMethodDeclaration(node) && node.name?.getText(tree) === method) target = node;
        else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === method &&
                 node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) target = node.initializer;
        else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
                 node.left.getText(tree).replace(/^(?:module\.)?exports\./i, "") === method &&
                 (ts.isArrowFunction(node.right) || ts.isFunctionExpression(node.right))) target = node.right;
        if (!target) ts.forEachChild(node, find);
      };
      find(tree);
      if (!target || !target.body || !ts.isBlock(target.body)) continue;
      const returns = [];
      const collect = node => {
        if (node !== target && (ts.isFunctionLike(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node))) return;
        if (node !== target && ts.isReturnStatement(node)) returns.push(node);
        ts.forEachChild(node, collect);
      };
      for (const statement of target.body.statements) collect(statement);
      if (!returns.length) {
        throw Object.assign(new Error(method + " must " + phrase + ". Add an explicit return value for normal and edge paths. Resubmit all files."), { code: "RETURN_CONTRACT" });
      }
      const bare = returns.find(item => !item.expression || (ts.isIdentifier(item.expression) && item.expression.text === "undefined"));
      if (!bare) continue;
    } else {
      const fn = new RegExp("(?:function\\s+|\\b)" + method + "\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*)\\}");
      const found = fn.exec(content);
      if (!found) continue;
      if (!/\breturn\b/.test(found[1])) {
        throw Object.assign(new Error(method + " must " + phrase + ". Add an explicit return value for normal and edge paths. Resubmit all files."), { code: "RETURN_CONTRACT" });
      }
      if (!/\breturn\s*;/.test(found[1])) continue;
    }
    const replacement = mentioned ? "return " + mentioned + ";" : "return the required value;";
    throw Object.assign(new Error(method + " must " + phrase + " on every non-throwing path. Replace the bare or undefined early return with " + replacement + " (including bounds, empty-input, and no-op guards). Resubmit all files."), { code: "RETURN_CONTRACT" });
  }
}
function checkAsyncAssertions(changes) {
  if (!Array.isArray(changes)) return;
  const path = require("node:path").posix;
  for (const file of changes) {
    if (!/\.(?:test|spec)\.c?js$/.test(file?.path)) continue;
    for (const imported of String(file.content).matchAll(/^\s*const\s+\{\s*([A-Za-z_]\w*)\s*\}\s*=\s*require\(['"](\.[^'"]+)['"]\)/gm)) {
      const [, name, spec] = imported;
      const target = path.join(path.dirname(file.path),spec);
      const source = changes.find(c => c?.path === target || c?.path === target + ".js");
      if (!source || !new RegExp("^\\s*(?:export\\s+)?async\\s+function\\s+" + name + "\\s*\\(", "m").test(source.content)) continue;
      if (new RegExp("^\\s*assert\\.throws\\(\\s*(?:async\\s*)?\\(\\s*\\)\\s*=>\\s*(?:\\{\\s*)?" + name + "\\s*\\(", "m").test(file.content)) {
        throw Object.assign(new Error(name+" is async. assert.throws cannot catch its rejection. Use an async test callback with await assert.rejects(() => "+name+"(...), Error). Preserve all cases and resubmit all files."), {code:"RETURN_CONTRACT"});
      }
    }
  }
}
function checkHttpTests(request, changes) {
  if (!Array.isArray(changes) || !/\bHTTP\b/i.test(request)) return;
  const reject=message=>{ throw Object.assign(new Error(message+' Preserve all assertions and cases. Resubmit the complete corrected files.'),{code:'RETURN_CONTRACT'}); };
  for (const file of changes) {
    if (typeof file?.content!=='string') continue;
    if (/\bhttps?\.(?:get|request)\s*\(/.test(file.content) &&
        !/\.(?:on|once|addListener)\s*\(\s*['"]error['"]/.test(file.content) &&
        /response\.ok/i.test(request)) {
      reject('Unhandled ClientRequest errors can terminate Node. Use native await fetch with the complete supplied base URL including port. Check response.ok, throw with response.status, and return response.json().');
    }
    if (!/\.(?:test|spec)\.[cm]?js$/i.test(file?.path)) continue;
    const source=file.content;
    if (/\b404\b/.test(request) && /status/i.test(request) && !/HTTP error/i.test(request) &&
        /\.message\.includes\(\s*['"]HTTP error['"]\s*\)/.test(source) &&
        changes.some(f=>/\.js$/.test(f?.path) && !/\.(?:test|spec)\./.test(f.path) && /throw new Error/.test(f.content) && !/HTTP error/.test(f.content))) {
      reject('The generated status assertion assumes a prefix absent from the proposed error. Include HTTP error and the actual response.status in the Error message for both requests. Verify the status with await assert.rejects and /404/.');
    }
    if (!/node:test/.test(source) || !/\.close\s*\(/.test(source)) continue;
    const ts=require('../../.lc-analysis/node_modules/typescript');
    const tree=ts.createSourceFile(file.path,source,ts.ScriptTarget.Latest,true);
    function visit(node) {
      if (ts.isTryStatement(node) && node.finallyBlock && /\.close\s*\(/.test(node.finallyBlock.getText(tree)) &&
          node.tryBlock.statements.some(s=>ts.isExpressionStatement(s)&&ts.isCallExpression(s.expression)&&
            /^(?:it|test)$/.test(s.expression.expression.getText(tree)))) {
        reject('Unawaited test registration can race server cleanup. Start a fresh server inside EACH async test, destructure {server,baseUrl}, await all requests there and await server.close in its own finally.');
      }
      ts.forEachChild(node,visit);
    }
    visit(tree);
  }
}
module.exports = { checkHttpTests, checkReturnContract, checkAsyncAssertions, checkRequiredReturns };
