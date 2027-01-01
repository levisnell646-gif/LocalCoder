'use strict';
const path = require('node:path').posix;
const crypto = require('node:crypto');
let ts;
function analyze(file, source) {
  ts ||= require('../../.lc-analysis/node_modules/typescript');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const names = new Set(), imports = new Set(), definitions = [], calls = [];
  const line = n => tree.getLineAndCharacterOfPosition(n.getStart(tree)).line + 1;
  const key = n => n && (ts.isIdentifier(n) || ts.isStringLiteral(n)) ? n.text : null;
  const moduleObject = n => ts.isPropertyAccessExpression(n) && n.expression.getText(tree) === 'module' && n.name.text === 'exports';
  let attached = true, forwarded = null;
  for (const stmt of tree.statements) {
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) {
      if (stmt.moduleSpecifier) imports.add(stmt.moduleSpecifier.text);
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause))
        for (const e of stmt.exportClause.elements) if (!stmt.isTypeOnly && !e.isTypeOnly) names.add(e.name.text);
    }
    if (stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) &&
        !stmt.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) names.add(key(stmt.name));
      if (ts.isVariableStatement(stmt)) for (const d of stmt.declarationList.declarations) names.add(key(d.name));
    }
    if (!ts.isExpressionStatement(stmt)) continue;
    const exp = stmt.expression;
    if (ts.isBinaryExpression(exp) && exp.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const l = exp.left, r = exp.right;
      if (moduleObject(l)) {
        names.clear();
        forwarded = ts.isCallExpression(r) && r.expression.getText(tree)==='require' &&
          r.arguments.length===1 && ts.isStringLiteral(r.arguments[0]) ? r.arguments[0].text : null;
        attached = false;
        if (ts.isObjectLiteralExpression(r)) for (const p of r.properties) {
          const name = p.name && ts.isComputedPropertyName(p.name) ?
            (ts.isStringLiteral(p.name.expression) ? p.name.expression.text : null) : key(p.name);
          if (name) names.add(name);
        }
      } else if (l.getText(tree) === 'exports') {
        attached = moduleObject(r);
      } else if ((ts.isPropertyAccessExpression(l) || ts.isElementAccessExpression(l)) &&
          (moduleObject(l.expression) || (attached && l.expression.getText(tree) === 'exports'))) {
        if (l.name) names.add(l.name.text);
        else if (ts.isStringLiteral(l.argumentExpression)) names.add(l.argumentExpression.text);
      }
    }
  }
  function visit(n) {
    if (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isMethodDeclaration(n) || ts.isVariableDeclaration(n)) {
      if (key(n.name)) definitions.push({name:key(n.name),line:line(n),args:n.parameters?.map(p=>p.name.getText(tree))});
    }
    if (ts.isCallExpression(n)) {
      if (n.expression.getText(tree)==='require' && n.arguments.length===1 && ts.isStringLiteral(n.arguments[0])) imports.add(n.arguments[0].text);
      const name = key(n.expression.name || n.expression);
      if (name) calls.push({name,line:line(n)});
    }
    ts.forEachChild(n,visit);
  }
  visit(tree);
  return {forwarded,exports:[...names].filter(Boolean),imports:[...imports],definitions,calls,
    errors:tree.parseDiagnostics.map(d=>({line:tree.getLineAndCharacterOfPosition(d.start||0).line+1,message:ts.flattenDiagnosticMessageText(d.messageText,' ')}))};
}
function createIndex() {
  const cache = new Map();
  return function update(files) {
    const entries = new Map(), reverse = new Map(), edges = new Map();
    let reused=0;
    for (const f of cache.keys()) if (!files.has(f)) cache.delete(f);
    for (const [f,source] of files) {
      const hash=crypto.createHash('sha256').update(source).digest('hex');
      if (cache.get(f)?.hash===hash) reused++;
      else cache.set(f,{hash,data:analyze(f,source)});
      entries.set(f,cache.get(f).data);
    }
    for (const [f,a] of entries) {
      const deps=[];
      for (const spec of a.imports.filter(s=>s.startsWith('.'))) {
        const base=path.join(path.dirname(f),spec);
        const dep=['','.js','.cjs','.mjs','.ts','.tsx','/index.js','/index.ts'].map(s=>base+s).find(s=>entries.has(s));
        if (!dep) continue;
        deps.push(dep);
        if(!reverse.has(dep)) reverse.set(dep,new Set());
        reverse.get(dep).add(f);
      }
      edges.set(f,deps);
    }
    const cycles=[], seen=new Set(), stack=[], active=new Set();
    function walk(f) {
      if(active.has(f)){cycles.push([...stack.slice(stack.indexOf(f)),f]);return;}
      if(seen.has(f))return;
      seen.add(f);stack.push(f);active.add(f);
      for(const dep of edges.get(f)) walk(dep);
      active.delete(f);stack.pop();
    }
    for(const f of entries.keys())walk(f);
    return {entries,edges,cycles,reused,affected(f){
      const out=new Set([f]);
      for(const k of out)for(const caller of reverse.get(k)||[])out.add(caller);
      return [...out];
    },lookup(symbol){
      return [...entries].flatMap(([file,a])=>['definitions','calls'].flatMap(kind=>a[kind].filter(d=>d.name===symbol).map(d=>({file,kind,...d}))));
    }};
  };
}
function numericAssertions(source) {
  ts ||= require('../../.lc-analysis/node_modules/typescript');
  const tree = ts.createSourceFile('checks.js',String(source||''),ts.ScriptTarget.Latest,true);
  if(tree.parseDiagnostics.length)return [];
  const out=[];
  function visit(n){
    if(ts.isCallExpression(n) && n.arguments.length>=2 && n.arguments.length<=3 &&
       /^assert\.(?:strictEqual|equal|deepStrictEqual)$/.test(n.expression.getText(tree))){
      const [actual,expected]=n.arguments;
      const value=expected.getText(tree);
      if(/^-?\d+(?:\.\d+)?$/.test(value) && !ts.isNumericLiteral(actual) && !ts.isStringLiteral(actual)){
        const subject=ts.createPrinter({removeComments:true}).printNode(ts.EmitHint.Expression,actual,tree);
        const start=tree.getLineAndCharacterOfPosition(n.getStart(tree)).line;
        const end=tree.getLineAndCharacterOfPosition(n.end).line;
        const line=start===end?tree.text.split(/\r?\n/)[start].trim():n.getText(tree);
        out.push({line,subject,observed:Number(value)});
      }
    }
    ts.forEachChild(n,visit);
  }
  visit(tree);
  return out;
}
function inspectFunction(source, functionName) {
  ts ||= require('../../.lc-analysis/node_modules/typescript');
  const targetName = String(functionName || '').trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(targetName)) return { found: false, error: 'invalid_function_name' };
  const tree = ts.createSourceFile('function.js', String(source || ''), ts.ScriptTarget.Latest, true);
  let fn = null;
  function find(node) {
    if (fn) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === targetName) {
      fn = node;
      return;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === targetName &&
        node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      fn = node.initializer;
      return;
    }
    ts.forEachChild(node, find);
  }
  find(tree);
  if (!fn) return { found: false, name: targetName };
  let hasLoop = false;
  let loopLine = null;
  let recursive = false;
  const lineOf = node => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
  function visit(node) {
    if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) ||
        ts.isWhileStatement(node) || ts.isDoStatement(node)) {
      hasLoop = true;
      if (loopLine === null) loopLine = lineOf(node);
    }
    if (ts.isCallExpression(node) && node.expression && ts.isIdentifier(node.expression) &&
        node.expression.text === targetName) {
      recursive = true;
    }
    ts.forEachChild(node, visit);
  }
  if (fn.body) visit(fn.body);
  const line = lineOf(fn);
  const lines = String(source || '').split(/\r?\n/);
  const snippet = line >= 1 && line <= lines.length ? lines[line - 1].trim() : '';
  return {
    found: true,
    name: targetName,
    line,
    snippet,
    hasLoop,
    loopLine,
    loopSnippet: loopLine ? String(lines[loopLine - 1] || '').trim() : null,
    recursive
  };
}

module.exports={analyze,createIndex,numericAssertions,inspectFunction};
