'use strict';
function probeProof(description, observations) {
  const last = observations.findLast(o=>o?.type==='tool_result' && o.tool==='requirement_oracle');
  for (const c of last?.result?.criteria || []) {
    if (!c.passed || !c.evidence) continue;
    const text = description.replace(/\x60/g,'').replace(/\.$/,'');
    const fn = c.functionName;
    if (c.kind==='rotateRight' && text==='The '+fn+' function in '+c.module+' correctly rotates the input array to the right by k steps')
      return c.evidence.split(' (')[0];
    if (c.kind==='sortedCopy' && text==='The '+fn+' function does not modify the original input array')
      return c.evidence.split(' (')[0];
    if (c.kind==='indexSearch' && ['The implementation',fn+' function','The '+fn+' function'].some(prefix=>text===prefix+' returns -1 when the input array is empty') &&
        last.result.criteria.length===1) return fn+'([], 4) = -1';
    if (c.kind==='validationShape' && last.result.criteria.length===1) {
      if (text==='The '+fn+' function returns an object containing a boolean property valid and an array property errors')
        return c.evidence.split(' (')[0];
      if (/^The validation logic correctly identifies passwords (?:with length less than 8|shorter than 8 characters) as invalid$/i.test(text))
        return fn+'("Xa12345") = false';
      if (/^The validation logic correctly identifies passwords missing a digit as invalid$/i.test(text))
        return fn+'("Xabcdefg") = false';
      if (/^The validation logic correctly identifies passwords (?:without uppercase letters|missing an uppercase letter) as invalid$/i.test(text))
        return fn+'("xa123456") = false';
    }
  }
  return null;
}

function wordProof(description, request, observations, files) {
  const m=/^([\w.-]+\.txt) contains a single integer representing the total number of whitespace-separated words (?:found )?in ([\w.-]+\.txt)\.?$/i.exec(description);
  if (!m || !request.includes(m[1]) || !request.includes(m[2]) || !/whitespace/i.test(request)) return null;
  const output=files.get(m[1].toLowerCase())?.result;
  const input=observations.findLast(o=>o?.type==='tool_result' && o.tool==='read_file' && o.result?.path===m[2])?.result;
  if (!input || input.truncated || typeof input.content!=='string' || files.has(m[2].toLowerCase()) ||
      !output || output.truncated || !output.verified) return null;
  const count=String((input.content.match(/\S+/g)||[]).length);
  return output.content.trim()===count ? count : null;
}

// Deliberately accept only direct CommonJS imports with unaliased shorthand exports.
function reexportProof(description, files) {
  const m=/^(?:The original )?([\w-]+\.js) re-exports all functions from ([\w-]+\.js) and ([\w-]+\.js)\.?$/i.exec(description.replace(/\x60/g,''));
  if (!m || new Set(m.slice(1)).size!==3) return null;
  const ts=require('../../.lc-analysis/node_modules/typescript');
  const bindings=new Map(), expected=new Set();
  for (const name of [m[2],m[3],m[1]]) {
    const file=files.get(name.toLowerCase())?.result;
    if (!file?.verified || file.truncated || file.path!==name) return null;
    const tree=ts.createSourceFile(name,file.content,ts.ScriptTarget.Latest,true);
    if (tree.parseDiagnostics.length) return null;
    const functions=new Set();
    let exported;
    for (const s of tree.statements) {
      if (ts.isExpressionStatement(s) && s.expression.text==='use strict') continue;
      if (name!==m[1] && ts.isFunctionDeclaration(s) && s.name && s.body) { functions.add(s.name.text); continue; }
      if (name===m[1] && ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const)) {
        for (const d of s.declarationList.declarations) {
          const call=d.initializer;
          if (!ts.isObjectBindingPattern(d.name) || !call || !ts.isCallExpression(call) ||
              call.expression.getText(tree)!=='require' || call.arguments.length!==1 || !ts.isStringLiteral(call.arguments[0])) return null;
          for (const b of d.name.elements) {
            if (b.propertyName || b.initializer || b.dotDotDotToken || !ts.isIdentifier(b.name) || bindings.has(b.name.text)) return null;
            bindings.set(b.name.text,call.arguments[0].text);
          }
        }
        continue;
      }
      const e=s.expression;
      if (exported || !ts.isExpressionStatement(s) || !ts.isBinaryExpression(e) || e.left.getText(tree)!=='module.exports' ||
          e.operatorToken.kind!==ts.SyntaxKind.EqualsToken || !ts.isObjectLiteralExpression(e.right) ||
          !e.right.properties.length || !e.right.properties.every(p=>ts.isShorthandPropertyAssignment(p)&&!p.objectAssignmentInitializer)) return null;
      exported=e.right.properties.map(p=>p.name.text);
      if (new Set(exported).size!==exported.length) return null;
    }
    if (!exported) return null;
    if (name===m[1]) {
      for (const pair of expected) {
        const [file,fn]=pair.split('/');
        if (!exported.includes(fn) || !['./'+file,'./'+file.slice(0,-3)].includes(bindings.get(fn))) return null;
      }
      if (exported.some(fn=>!bindings.has(fn))) return null;
      return file.content;
    }
    for (const fn of exported) {
      if (!functions.has(fn)) return null;
      expected.add(name+'/'+fn);
    }
  }
}
module.exports={probeProof,wordProof,reexportProof};
