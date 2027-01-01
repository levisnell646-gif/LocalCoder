'use strict';

const path = require('node:path');
const { verifyBehaviorAssertions } = require('./independent-verifier');

let typescript = null;
function parser() {
  if (!typescript) typescript = require('../../.lc-analysis/node_modules/typescript');
  return typescript;
}

const ORACLE_CRITERION_PREFIX = 'REQ-ORACLE-';
const STOPWORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'they', 'their', 'them',
  'and', 'or', 'but', 'for', 'with', 'without', 'from', 'into', 'onto', 'of', 'to', 'in', 'on',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'do', 'does', 'did', 'have', 'has', 'had',
  'can', 'will', 'would', 'should', 'must', 'may', 'might', 'not', 'no', 'all', 'any', 'each',
  'every', 'both', 'some', 'such', 'same', 'other', 'new', 'only', 'also', 'when', 'where',
  'while', 'if', 'then', 'than', 'as', 'at', 'by', 'return', 'returns', 'returning', 'function',
  'functions', 'method', 'methods', 'implement', 'create', 'write', 'add', 'file', 'files', 'test',
  'tests', 'code', 'implementation', 'value', 'values', 'number', 'numbers', 'string', 'strings',
  'array', 'arrays', 'input', 'inputs', 'output', 'outputs', 'result', 'results', 'true', 'false'
]);

function isTestFilePath(value) {
  const normalized = String(value || '').replace(/\\/g, '/').toLowerCase();
  return /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)/.test(normalized) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(normalized) ||
    /(?:^|\/)test_[^/]+\.py$/.test(normalized);
}

function extractModuleHints(request) {
  const found = [];
  const seen = new Set();
  const text = String(request || '').replace(/[`'"]/g, '');
  for (const match of text.matchAll(/\b[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.[A-Za-z0-9]{1,12}\b/g)) {
    const candidate = match[0].replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    if (!/\.[cm]?js$/.test(candidate) || isTestFilePath(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    found.push(candidate);
  }
  return found;
}

function splitRequestSegments(request) {
  const text = String(request || '');
  const numbered = [];
  for (const match of text.matchAll(/^\s*\d+[.)]\s+(.+)$/gm)) {
    const item = match[1].trim();
    if (item) numbered.push(item);
  }
  if (numbered.length > 0) return numbered;
  const segments = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    for (const sentence of trimmed.split(/(?<=[.!?])\s+/)) {
      if (sentence.trim()) segments.push(sentence.trim());
    }
  }
  return segments;
}

function parseParameters(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  const params = [];
  for (const part of text.split(',')) {
    const value = part.trim();
    const identifier = /^([A-Za-z_$][\w$]*)/.exec(value);
    if (!identifier || (STOPWORDS.has(identifier[1]) && identifier[1] !== value)) return null;
    if (/^(?:true|false|null|this|function|for|if|while|return|new|in|with)$/.test(identifier[1])) return null;
    if (!params.includes(identifier[1])) params.push(identifier[1]);
  }
  return params;
}

function findSignature(segment) {
  const text = String(segment || '').replace(/`/g, '');
  const patterns = [
    /\b(?:implement|create|write|define|add|exporting)\s+(?:a\s+|the\s+)?(?:function\s+)?([A-Za-z_$][\w$]*)\s*\(([^()\n]{0,120})\)/i,
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(([^()\n]{0,120})\)/i,
    /^\s*([A-Za-z_$][\w$]*)\s*\(([^()\n]{0,120})\)\s+(?:returns?|must|should|takes?|accepts?|computes?|calculates?|sorts?|checks?|finds?)\b/i
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const name = match[1];
    if (STOPWORDS.has(name.toLowerCase())) continue;
    const params = parseParameters(match[2]);
    if (params) return { name, params };
  }
  return null;
}

function buildFunctionGroups(request) {
  const groups = new Map();
  let current = null;
  for (const segment of splitRequestSegments(request)) {
    const signature = findSignature(segment);
    if (signature) current = signature;
    if (!current) continue;
    let group = groups.get(current.name);
    if (!group) {
      group = { functionName: current.name, params: current.params, texts: [] };
      groups.set(current.name, group);
    } else if (current.params.length > group.params.length) {
      group.params = current.params;
    }
    group.texts.push(segment);
  }
  return [...groups.values()];
}

function normalizeAnagram(value, contract) {
  let text = String(value);
  if (contract.caseInsensitive) text = text.toLowerCase();
  if (contract.ignoreSpaces) text = text.replace(/\s+/g, '');
  return text.split('').sort().join('');
}

function palindromeNormalize(value, contract) {
  let text = String(value);
  if (contract.caseInsensitive) text = text.toLowerCase();
  if (contract.ignoreNonAlphanumeric) text = text.replace(/[^a-z0-9]/gi, '');
  if (contract.ignoreSpaces) text = text.replace(/\s+/g, '');
  return text;
}

function evaluateContract(contract, args) {
  const values = Array.isArray(args) ? args : [];
  switch (contract.kind) {
    case 'spreadRange': {
      const a=values[0];
      if(!Array.isArray(a)||!a.every(Number.isFinite)||a.length>10000)return {supported:false};
      return {supported:true,expected:a.length?Math.max(...a)-Math.min(...a):0};
    }
    case 'pricedItems': {
      const [items,rate=0]=values;
      if(!Array.isArray(items)||!Number.isFinite(rate)||items.some(i=>!Number.isFinite(i?.price)||!Number.isFinite(i?.quantity)))return {supported:false};
      const subtotal=items.reduce((n,i)=>n+i.price*i.quantity,0),tax=subtotal*rate;
      const cents=n=>Math.round(n*100)/100;
      return {supported:true,expected:{subtotal:cents(subtotal),tax:cents(tax),total:cents(subtotal+tax)}};
    }
    case 'clampRange': {
      const [x,min,max]=values;
      if(![x,min,max].every(Number.isFinite)||min>max)return {supported:false};
      return {supported:true,expected:x<min?min:x>max?max:x};
    }
    case 'stableUnique': {
      const a=values[0];
      if(!Array.isArray(a)||a.some(x=>typeof x!=='number'||!Number.isFinite(x)))return {supported:false};
      return {supported:true,expected:a.filter((x,i)=>a.indexOf(x)===i)};
    }
    case 'fill4': {
      const [grid,row,col,color] = values;
      if (!Array.isArray(grid) || !Number.isInteger(row) || !Number.isInteger(col) || !Number.isFinite(color) ||
          !grid.every(line=>Array.isArray(line) && line.every(Number.isFinite)) || grid[row]?.[col]===undefined) return {supported:false};
      const expected=grid.map(line=>line.slice());
      const before=grid[row][col];
      const cells=[[row,col]];
      while (cells.length && before!==color) {
        const [r,c]=cells.pop();
        if (expected[r]?.[c]!==before) continue;
        expected[r][c]=color;
        cells.push([r-1,c],[r+1,c],[r,c-1],[r,c+1]);
      }
      return {supported:true,expected};
    }
    case 'multiply': {
      if (!values.length || typeof values[0] !== 'number' || !Number.isFinite(values[0])) return { supported: false };
      return { supported: true, expected: Math.pow(values[0], contract.exponent) };
    }
    case 'powerOfTwo': {
      if (!values.length || typeof values[0] !== 'number' || !Number.isFinite(values[0])) return { supported: false };
      const n = values[0];
      return { supported: true, expected: Number.isInteger(n) && n > 0 && (BigInt(n) & (BigInt(n)-1n)) === 0n };
    }
    case 'anagram': {
      if (values.length < 2 || typeof values[0] !== 'string' || typeof values[1] !== 'string') return { supported: false };
      return { supported: true, expected: normalizeAnagram(values[0], contract) === normalizeAnagram(values[1], contract) };
    }
    case 'sortedCopy': {
      if (!values.length || !Array.isArray(values[0]) || !values[0].every(value => typeof value === 'number' && Number.isFinite(value))) return { supported: false };
      const sorted = values[0].slice().sort((a, b) => contract.descending ? b - a : a - b);
      return { supported: true, expected: sorted };
    }
    case 'fibonacci': {
      if (!values.length || typeof values[0] !== 'number' || !Number.isInteger(values[0]) || values[0] < 0 || values[0] > 90) return { supported: false };
      let a = 0;
      let b = 1;
      for (let i = 0; i < values[0]; i += 1) {
        const next = a + b;
        a = b;
        b = next;
      }
      if (!Number.isSafeInteger(a)) return { supported: false };
      return { supported: true, expected: a };
    }
    case 'palindrome': {
      if (!values.length || typeof values[0] !== 'string') return { supported: false };
      const normalized = palindromeNormalize(values[0], contract);
      return { supported: true, expected: normalized === normalized.split('').reverse().join('') };
    }
    default:
      return { supported: false };
  }
}

function assertion(functionName, kind, index, args, expected) {
  return {
    name: 'requirement:' + functionName + ':' + kind + ':' + index,
    functionName,
    args,
    expected
  };
}

function semanticsForGroup(group, fullRequest) {
  const text = group.texts.join(' ').replace(/`/g, '');
  const { functionName, params } = group;
  if (params.length < 1) return [];
  const contracts = [];
  if(params.length===1&&/returns the difference between the largest and smallest (?:number|value)/i.test(text)&&/returns 0 for an empty array/i.test(text)){
    const c={kind:'spreadRange',functionName,params,sourceText:text};
    c.assertions=[[],[4],[2,9,3],[-5,4,2],[-6,-2],[3,3]].map((a,i)=>assertion(functionName,c.kind,i,[a],evaluateContract(c,[a]).expected));
    contracts.push(c);
  }
  if(params.length===2&&/subtotal\s*=\s*sum of price\s*\*\s*quantity/i.test(text)&&/tax\s*=\s*subtotal\s*\*\s*taxRate/i.test(text)&&/total\s*=\s*round\(\(subtotal\s*\+\s*tax\)\s*\*\s*100\)\s*\/\s*100/i.test(text)&&/subtotal and tax rounded to 2 decimals/i.test(text)&&/taxRate\s*=\s*0/i.test(text)&&/zeros for an empty/i.test(text)){
    const contract={functionName,params,kind:'pricedItems',sourceText:text};
    contract.assertions=[[[]],[[{price:7,quantity:3}]],[[{price:2,quantity:3},{price:4,quantity:1}],0.25],[[{price:1.234,quantity:2}],0.08]].map((a,i)=>assertion(functionName,contract.kind,i,a,evaluateContract(contract,a).expected));
    contracts.push(contract);
  }
  if(params.length===1 && /remove(?:s)? duplicates in first[- ]seen order/i.test(text) && !/case.insensitive|by key|objects|strings only|sorted|in place/i.test(text)){
    const contract={functionName,params,kind:'stableUnique',sourceText:text};
    contract.assertions=[[],[3,2,3,4,2],[0,0,-1,0],[8]].map((a,i)=>assertion(functionName,contract.kind,i,[a],evaluateContract(contract,[a]).expected));
    contracts.push(contract);
  }

  if (params.length === 4 && /\b(?:4|four)[- ]directionally connected\b/i.test(text) &&
      /\bsame original colo[u]?r\b/i.test(text) && /\breturn the modified grid\b/i.test(text) &&
      !/\b(?:diagonal|wrap|one[- ]based)\w*/i.test(text)) {
    const cases = [
      [[[[1,1,0],[0,1,0],[1,0,1]],0,0,2], [[2,2,0],[0,2,0],[1,0,1]]],
      [[[[0,3,0],[1,0,1]],0,1,7], [[0,7,0],[1,0,1]]],
      [[[[0,0],[1,0]],0,0,3], [[3,3],[1,3]]],
      [[[[5,5]],0,1,5], [[5,5]]],
      [[[[0,1,1],[1,1,0]],1,0,4], [[0,4,4],[4,4,0]]]
    ];
    if (!/\b(?:throw|reject|invalid|out[- ]of[- ]bounds)\b/i.test(text)) {
      for (const [r,c] of [[-1,0],[2,0],[0,-1],[0,3]]) {
        cases.push([[[[1,0,1],[2,2,1]],r,c,8],[[1,0,1],[2,2,1]]]);
      }
    }
    contracts.push({functionName,params,kind:'fill4',sourceText:text,
      assertions:cases.map(([args,out],i)=>assertion(functionName,'fill4',i,args,out))});
  }

  if (params.length === 2 && /\bindex of .{1,40}in the sorted array/i.test(text) &&
      /empty array\s*\(return -1\)/i.test(text) && /-1 if .{1,30}not present/i.test(text)) {
    const inputs = [[[], 4], [[-2,0,8], -2], [[-2,0,8], 8], [[-2,0,8], 3], [[-2,0,8], 0]];
    contracts.push({functionName, params, kind:'indexSearch', sourceText:text,
      assertions: inputs.map((args,i) => assertion(functionName,'indexSearch',i,args,args[0].indexOf(args[1])))});
  }
  if (params.length === 1 && /\bpassword\b/i.test(text) && /\bvalid,\s*errors\[\]/i.test(text) &&
      /at least 8 characters, contain at least one digit, and contain at least one uppercase letter\./i.test(text) &&
      !/special character|symbol|lowercase|maximum|at most/i.test(text)) {
    const cases = [['Xa123456',true],['Xa12345',false],['xa123456',false],['Xabcdefg',false],['',false]];
    contracts.push({functionName,params,kind:'validationShape',sourceText:text,
      assertions:cases.map(([input,valid],i)=>({...assertion(functionName,'validationShape',i,[input],valid), validationShape:true}))});
  }
  if (params.length===2 && /rotates the array to the right by \w+ steps in place and returns the array/i.test(text) && /negative \w+/i.test(text)) {
    const assertions=[[[2,3,4,5],1],[[1,2,3],-1],[[2,5],5],[[],2],[[7,3],0]].map(([list,k],i)=>{
      const cut=list.length ? ((-k%list.length)+list.length)%list.length : 0;
      return {...assertion(functionName,'rotateRight',i,[list,k],list.slice(cut).concat(list.slice(0,cut))),sameArray:true};
    });
    contracts.push({functionName,params,kind:'rotateRight',sourceText:text,assertions});
  }
  const multiplyMatch = /\b(?:multiplied\s+by\s+itself|multiplies?\s+(?:the\s+)?(?:number|value|input|argument|it)\s+by\s+itself)\b/i.exec(text);
  if (multiplyMatch) {
    const exponent = /\b(?:three|3)\s+times\b|\bthrice\b/i.test(text.slice(multiplyMatch.index)) ? 3 : 2;
    const contract = { functionName, params, kind: 'multiply', exponent, sourceText: text, assertions: [] };
    const inputs = [0, 1, -2, 3, 2.5, -1.5];
    contract.assertions = inputs.map((n, i) => assertion(functionName, 'multiply', i, [n], Math.pow(n, exponent)));
    contracts.push(contract);
  }

  if (/\bpower(?:s)?\s+of\s+(?:two|2)\b/i.test(text) &&
      /\breturn(?:s)?\b/i.test(text) && /\btrue\b/i.test(text) && /\bfalse\b/i.test(text) &&
      !/\bsum\s+of\s+power/i.test(text)) {
    const contract = { functionName, params, kind: 'powerOfTwo', sourceText: text, assertions: [] };
    const trueCases = [1, 2, 4, 8, 16, 1024];
    const falseCases = [0, -1, -2, -4, 3, 5, 6, 7, 10, 0.5, 1.5, 100];
    contract.assertions = [
      ...trueCases.map((n, i) => assertion(functionName, 'powerOfTwo', i, [n], true)),
      ...falseCases.map((n, i) => assertion(functionName, 'powerOfTwo', trueCases.length + i, [n], false))
    ];
    contracts.push(contract);
  }

  if (/\b(?:anagram(?:s|ic)?|same\s+letters)\b/i.test(text) &&
      /\breturn(?:s)?\s+true\b|\btrue\s+when\b/i.test(text) && /\bfalse\b/i.test(text) &&
      params.length >= 2) {
    const contract = {
      functionName,
      params,
      kind: 'anagram',
      caseInsensitive: /\bcase[-\s]insensitive\b/i.test(fullRequest) || /\bcase[-\s]insensitive\b/i.test(text),
      ignoreSpaces: /\bignor(?:e|es|ing)\s+(?:all\s+)?(?:spaces?|whitespace)\b/i.test(fullRequest) || /\bignor(?:e|es|ing)\s+(?:all\s+)?(?:spaces?|whitespace)\b/i.test(text),
      sourceText: text,
      assertions: []
    };
    const pairs = [
      ['abc', 'cba', true],
      ['aabbcc', 'cbacba', true],
      ['abc', 'abd', false],
      ['aabb', 'abbb', false],
      ['abc', 'ab', false],
      ['', 'a', false]
    ];
    if (contract.caseInsensitive && contract.ignoreSpaces) {
      pairs.push(['AbC dEf', 'f E d C b a', true], ['AbC', 'a b d', false]);
    } else if (contract.caseInsensitive) {
      pairs.push(['AbCd', 'dCbA', true], ['AbCd', 'dCbE', false]);
    } else if (contract.ignoreSpaces) {
      pairs.push(['ab c', 'c ba', true], ['ab c', 'd ba', false]);
    }
    contract.assertions = pairs.map(([a, b, expected], i) => assertion(functionName, 'anagram', i, [a, b], expected));
    contracts.push(contract);
  }

  if (/\breturns?\b[^.]{0,90}\b(?:new\s+array|copy)\b[^.]{0,90}\bsort(?:ed)?\b/i.test(text) &&
      /\b(?:ascending|increasing|non[-\s]?decreasing|descending|decreasing|non[-\s]?increasing)\b/i.test(text) &&
      Array.isArray(params) && params.length >= 1) {
    const ascending = !/\b(?:descending|decreasing|non[-\s]?increasing)\b/i.test(text) ||
      /\b(?:ascending|increasing|non[-\s]?decreasing)\b/i.test(text);
    const contract = { functionName, params, kind: 'sortedCopy', descending: !ascending, sourceText: text, assertions: [] };
    const arrays = [[3, 1, 2], [], [5], [2, 1, 2, -3, 0], [10, 9, 8, 7, -1, 0], [1, 1, 1]];
    contract.assertions = arrays.map((arr, i) => assertion(
      functionName,
      'sortedCopy',
      i,
      [arr],
      arr.slice().sort((a, b) => ascending ? a - b : b - a)
    ));
    for (const item of contract.assertions) item.newArray = true;
    contracts.push(contract);
  }

  const fibPattern = new RegExp('\\b' + functionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(\\s*0\\s*\\)\\s*(?:=|===)\\s*0\\b', 'i');
  const fibOnePattern = new RegExp('\\b' + functionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(\\s*1\\s*\\)\\s*(?:=|===)\\s*1\\b', 'i');
  if (/\bfibonacci\b/i.test(text) && fibPattern.test(fullRequest) && fibOnePattern.test(fullRequest)) {
    const contract = { functionName, params, kind: 'fibonacci', sourceText: text, assertions: [] };
    const inputs = [0, 1, 2, 3, 4, 5, 10, 15, 20];
    contract.assertions = inputs.map((n, i) => assertion(functionName, 'fibonacci', i, [n], evaluateContract(contract, [n]).expected));
    contracts.push(contract);
  }

  if (/\bpalin(?:drome|dromic)\b/i.test(text) &&
      /\breturn(?:s)?\s+true\b|\btrue\s+when\b/i.test(text) && /\bfalse\b/i.test(text) &&
      params.length >= 1) {
    const contract = {
      functionName,
      params,
      kind: 'palindrome',
      caseInsensitive: /\bcase[-\s]insensitive\b/i.test(text) || /\bignor(?:e|es|ing)\s+case\b/i.test(text),
      ignoreNonAlphanumeric: /\bnon[-\s]?alphanumeric\b/i.test(text) || /\b(?:ignor(?:e|es|ing)|strip(?:ping)?|remov(?:e|ing))\b[^.]{0,50}\b(?:punctuation|symbols?|characters?)\b/i.test(text),
      ignoreSpaces: /\bignor(?:e|es|ing)\s+(?:all\s+)?(?:spaces?|whitespace)\b/i.test(text),
      sourceText: text,
      assertions: []
    };
    const pairs = [['racecar', true], ['hello', false], ['', true], ['abcba', true], ['abca', false]];
    if (contract.caseInsensitive) pairs.push(['AbBa', true]);
    if (contract.ignoreNonAlphanumeric && contract.caseInsensitive) pairs.push(['AbC, cBa!', true], ['AbC, cBd!', false]);
    contract.assertions = pairs.map(([value, expected], i) => assertion(functionName, 'palindrome', i, [value], expected));
    contracts.push(contract);
  }

  return contracts;
}

function deriveRequirementContracts(request) {
  const text = String(request || '');
  const moduleHints = extractModuleHints(text);
  const contracts = [];
  if(/\bclamp\b/i.test(text)&&/below min(?:imum)? return min/i.test(text)&&/above max(?:imum)? return max/i.test(text)&&/in[- ]range values (?:are |remain )?unchanged/i.test(text)&&moduleHints.length===1&&!/integer.only|round|exclusive|descending|throw|reverse/i.test(text)){
    const cases=[[-5,-2,4],[-2,-2,4],[0,-2,4],[4,-2,4],[7,-2,4],[2,2,2],[3.5,1,6]];
    contracts.push({kind:'clampRange',functionName:'clamp',sourceText:text,moduleHints,params:['value','min','max'],assertions:cases.map((args,i)=>assertion('clamp','bounds',i,args,evaluateContract({kind:'clampRange'},args).expected))});
  }
  for (const group of buildFunctionGroups(text)) {
    for (const contract of semanticsForGroup(group, text)) {
      contract.moduleHints = moduleHints;
      contract.params = group.params;
      contract.assertions = contract.assertions.slice(0, 60);
      contracts.push(contract);
    }
  }
  return contracts;
}

function criterionIdFor(index) {
  return ORACLE_CRITERION_PREFIX + (index + 1);
}

function criterionDescription(contract) {
  const maxLength = 600;
  const source = String(contract.sourceText || '').replace(/\s+/g, ' ').trim();
  const hint = contract.kind === 'powerOfTwo' ? ' Check positive integer membership before any bitwise coercion. Reject fractional inputs. Number bitwise operations truncate to 32 bits, so use exact integer arithmetic for larger numbers.' :
    contract.kind === 'fill4' ? ' Before reading the starting cell, return the unchanged grid if either starting coordinate is out of bounds unless invalid inputs have a specified policy. Stop when the replacement already matches.' : '';
  return ('Behavior derived directly from the original request for ' + contract.functionName + ':' + hint + ' ' + source).slice(0, maxLength);
}

function extractExplicitRequirementCriteria(request) {
  return deriveRequirementContracts(request).map((contract, index) => ({
    id: criterionIdFor(index),
    description: criterionDescription(contract),
    verification: 'Independently execute ' + contract.assertions.length + ' requirement-derived behavior assertions against ' + contract.functionName + ' using literal inputs from the stated contract.',
    requirementOracle: true
  }));
}

function augmentObjectiveWithRequirementCriteria(objective, request) {
  if (!objective || typeof objective !== 'object') return objective;
  const existing = Array.isArray(objective.acceptanceCriteria) ? objective.acceptanceCriteria : [];
  const known = new Set(existing.map(item => String(item?.id || '')));
  const extra = extractExplicitRequirementCriteria(request).filter(item => !known.has(item.id));
  if (!extra.length) return objective;
  return { ...objective, acceptanceCriteria: [...existing, ...extra] };
}

function normalizeFiles(files) {
  const result = new Map();
  if (!files) return result;
  const entries = files instanceof Map ? [...files.entries()] : Array.isArray(files) ? files.map(item => [item.path, item.content]) : Object.entries(files);
  for (const [filePath, content] of entries) {
    if (typeof filePath !== 'string' || typeof content !== 'string') continue;
    const key = filePath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
    result.set(key, { path: filePath.replace(/\\/g, '/').replace(/^\.\//, ''), content });
  }
  return result;
}

function contentMentionsFunction(content, functionName) {
  const escaped = functionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('\\b' + escaped + '\\s*(?:\\(|=|:)', 'm').test(String(content || ''));
}

function chooseModule(contract, files) {
  for (const hint of contract.moduleHints || []) {
    if (files.has(hint) && !isTestFilePath(hint)) return files.get(hint);
  }
  const candidates = [...files.values()].filter(file =>
    !isTestFilePath(file.path) && contentMentionsFunction(file.content, contract.functionName));
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) {
    const exact = candidates.find(file => path.basename(file.path).toLowerCase() === contract.functionName.toLowerCase() + '.js');
    return exact || candidates[0];
  }
  return null;
}

// Bounded, reproducible inputs derived from recognized contracts, never model code.
async function generatedAssertions(contract) {
  const fc = require('fast-check');
  const integer = fc.integer({min:-100,max:100});
  let arb;
  switch(contract.kind) {
    case 'multiply': arb=integer.map(n=>[n]); break;
    case 'powerOfTwo': arb=fc.oneof(integer,fc.integer({min:0,max:30}).map(n=>2**n)).map(n=>[n]); break;
    case 'sortedCopy': arb=fc.array(integer,{maxLength:12}).map(a=>[a]); break;
    case 'fibonacci': arb=fc.integer({min:0,max:20}).map(n=>[n]); break;
    default: return [];
  }
  const seen=new Set(contract.assertions.map(a=>JSON.stringify(a.args)));
  return Array.from(await fc.sample(arb,{seed:17381,numRuns:12})).flatMap((args,i)=>{
    const key=JSON.stringify(args);
    if(seen.has(key)) return [];
    seen.add(key);
    const result=evaluateContract(contract,args);
    if(!result.supported) return [];
    return [{...assertion(contract.functionName,contract.kind+':generated',i,args,result.expected),...(contract.kind==='sortedCopy'?{newArray:true}:{})}];
  });
}

async function runRequirementOracle({ root, request, files, verify = verifyBehaviorAssertions, propertyOptions, savedFailures } = {}) {
  const contracts = deriveRequirementContracts(request);
  if (!contracts.length) return { attempted: false, passed: true, criteria: [], checks: [], contracts: [] };
  const normalizedFiles = normalizeFiles(files);
  const criteria = [];
  const checks = [];
  for (let index = 0; index < contracts.length; index += 1) {
    const contract = contracts[index];
    const criterionId = criterionIdFor(index);
    const moduleFile = chooseModule(contract, normalizedFiles);
    if (!moduleFile) {
      criteria.push({
        criterionId,
        functionName: contract.functionName,
        passed: false,
        assertionCount: contract.assertions.length,
        evidence: 'Requirement-derived oracle could not locate a source file defining or exporting ' + contract.functionName + '.',
        failures: ['source module for ' + contract.functionName + ' was not found among observed source files']
      });
      continue;
    }
    const assertions = [...contract.assertions, ...await generatedAssertions(contract)];
    let results = [];
    let guards; let property = null; let verifyError = null;
    try {
      if(contract.kind==='powerOfTwo'&&!/32[- ]bit|bounded|at most|maximum/i.test(contract.sourceText)){
        const n=await require('./symbolic-verifier').bitwiseWitness();
        assertions.push(assertion(contract.functionName,'z3',0,[n],evaluateContract(contract,[n]).expected));
        const extra=await require('./symbolic-verifier').bitwiseWitness(true);
        for(const [i,v] of [extra,2**35,2**51+1,2**50-1,2**34+16,2**32+1].entries()){
          assertions.push(assertion(contract.functionName,'z3-boundary',i,[v],evaluateContract(contract,[v]).expected));
        }
      }
      const recoveryKey=JSON.stringify([contract.functionName,contract.kind,moduleFile.path]);
      for(const [i,a] of (savedFailures?.get(recoveryKey)||[]).entries())assertions.unshift({...a,name:'replay:'+i});
      guards={preserveInput:/do not mutate input/i.test(contract.sourceText),syncOnly:/synchronous/i.test(contract.sourceText)&&!/asynchronous/i.test(contract.sourceText),noOutput:/do not (?:mutate input or )?log output/i.test(contract.sourceText)};
      for(const item of assertions)Object.assign(item,guards);
      results = await verify(root, moduleFile.path, assertions);
      if(results.length!==assertions.length||assertions.some((a,i)=>results[i]?.name!==a.name))throw Error('Missing or mismatched assertion evidence');
      if(verify===verifyBehaviorAssertions || propertyOptions){
        const {checks:extra,...report}=await require('./contract-properties').check(contract,evaluateContract,items=>verify(root,moduleFile.path,items.map(a=>({...a,...guards}))),propertyOptions);
        property=report;
        results=results.concat(extra);
        if(savedFailures){
          const failed=results.filter(r=>r.passed===false&&!r.error);
          if(report.counterexample)failed.unshift(report.counterexample);
          const unique=new Map();
          for(const r of failed){
            const key=JSON.stringify(r.args);
            if(!unique.has(key))unique.set(key,{functionName:contract.functionName,args:r.args,expected:r.expected,newArray:contract.kind==='sortedCopy',sameArray:contract.kind==='rotateRight',validationShape:contract.kind==='validationShape'});
          }
          if(unique.size)savedFailures.set(recoveryKey,[...unique.values()].slice(0,8));
        }
        if(report.counterexample)results=[report.counterexample,...results.filter(x=>x!==report.counterexample)];
      }
    } catch (error) {
      verifyError = String(error?.message || error).slice(0, 400);
      results = assertions.map(item => ({
        name: item.name,
        functionName: item.functionName,
        args: item.args,
        expected: item.expected,
        actual: null,
        passed: false,
        error: verifyError
      }));
    }
    const failures = results.filter(item => item.passed !== true);
    for (const result of results) checks.push({ ...result, criterionId, module: moduleFile.path });
    const passed = failures.length === 0 && results.length >= assertions.length;
    let evidence;
    if (passed) {
      const sample = results.slice(0, contract.kind==='validationShape' ? 4 : 3).map(item => item.functionName + '(' + item.args.map(value => JSON.stringify(value)).join(', ') + ') = ' + JSON.stringify(item.expected)).join('; ');
      evidence = 'Independent requirement oracle passed ' + results.length + ' literal behavior assertions for ' + contract.functionName + ' in ' + moduleFile.path + ' (' + sample + ').';
    } else {
      const lines = failures.slice(0, 6).map(item =>
        item.functionName + '(' + item.args.map(value => JSON.stringify(value)).join(', ') + ') expected ' +
        JSON.stringify(item.expected) + ' but got ' + (item.error ? 'error ' + item.error : 'actual=' + JSON.stringify(item.actual)));
      evidence = 'Independent requirement oracle failed for ' + contract.functionName + ' in ' + moduleFile.path + ':\n' + lines.join('\n');
    }
    criteria.push({
      criterionId,
      functionName: contract.functionName,
      module: moduleFile.path,
      facts:passed?require('./behavior-facts').facts({...contract,guards},results):{},kind: contract.kind, descending:contract.descending, property, guards,
      passed,
      assertionCount: results.length,
      evidence: property?.counterexample ? "Repair the general rule. Replay seed "+property.seed+" path "+property.path+"; "+evidence : evidence,
      failures: failures.slice(0, 12).map(item => ({
        functionName: item.functionName,
        args: item.args,
        expected: item.expected,
        actual: item.actual,
        error: item.error || null
      }))
    });
  }
  return {
    attempted: true,
    passed: criteria.every(item => item.passed === true),
    criteria,
    checks,
    contracts: contracts.map((contract, index) => ({
      criterionId: criterionIdFor(index),
      functionName: contract.functionName,
      kind: contract.kind,
      assertionCount: contract.assertions.length
    }))
  };
}

function literalFromNode(node, ts) {
  if (!node) return null;
  if (ts.isParenthesizedExpression(node)) return literalFromNode(node.expression, ts);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { ok: true, value: node.text };
  if (ts.isNumericLiteral(node)) return { ok: true, value: Number(node.text) };
  if (ts.isPrefixUnaryExpression(node)) {
    const inner = literalFromNode(node.operand, ts);
    if (!inner?.ok || typeof inner.value !== 'number') return null;
    if (node.operator === ts.SyntaxKind.MinusToken) return { ok: true, value: -inner.value };
    if (node.operator === ts.SyntaxKind.PlusToken) return { ok: true, value: inner.value };
    return null;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { ok: true, value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { ok: true, value: false };
  if (node.kind === ts.SyntaxKind.NullKeyword) return { ok: true, value: null };
  if (ts.isArrayLiteralExpression(node)) {
    const values = [];
    for (const element of node.elements) {
      if (ts.isSpreadElement(element)) return null;
      const item = literalFromNode(element, ts);
      if (!item?.ok) return null;
      values.push(item.value);
    }
    return { ok: true, value: values };
  }
  return null;
}

function sameLiteral(actual, expected) {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === expected.length && actual.every((value, index) => sameLiteral(value, expected[index]));
  }
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    const aKeys = Object.keys(actual);
    const eKeys = Object.keys(expected);
    return aKeys.length === eKeys.length && aKeys.every(key => Object.prototype.hasOwnProperty.call(expected, key) && sameLiteral(actual[key], expected[key]));
  }
  return Object.is(actual, expected);
}

function calleeName(node, ts) {
  if (!node) return '';
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return '';
}

function diagnoseGeneratedTestExpectations(request, files) {
  const contracts = deriveRequirementContracts(request);
  const normalizedFiles = normalizeFiles(files);
  if (!contracts.length || !normalizedFiles.size) return { checked: false, mismatches: [], text: '' };
  const byFunction = new Map(contracts.map(contract => [contract.functionName, contract]));
  const ts = parser();
  const mismatches = [];
  const seen = new Set();
  for (const file of normalizedFiles.values()) {
    if (!isTestFilePath(file.path)) continue;
    const tree = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    if (tree.parseDiagnostics.length) continue;
    const lines = file.content.split(/\r?\n/);
    const visit = node => {
      if (ts.isCallExpression(node) && /^assert(?:\.(?:equal|strictEqual|deepEqual|deepStrictEqual))$/.test(node.expression.getText(tree))) {
        // Resolve simple immutable fixtures only within the same straight-line test block.
        const locals=new Map();
        const block=node.parent?.parent;
        if(ts.isExpressionStatement(node.parent)&&block&&ts.isBlock(block)){
          for(const st of block.statements){
            if(st===node)break;
            if(st===node.parent)break;
            if(!ts.isVariableStatement(st)||!(st.declarationList.flags&(ts.NodeFlags.Const|ts.NodeFlags.Let))){locals.clear();continue}
            for(const d of st.declarationList.declarations){
              const v=d.initializer;
              if(!v||!ts.isIdentifier(d.name)){locals.clear();continue}
              if(ts.isCallExpression(v)&&ts.isIdentifier(v.expression)&&byFunction.get(v.expression.text)?.kind==='fill4'){
                const args=v.arguments.map(a=>ts.isIdentifier(a)?locals.get(a.text):a);
                if(args.every(a=>a&&literalFromNode(a,ts)?.ok))locals.set(d.name.text,{call:v,args});
                if(ts.isIdentifier(v.arguments[0]))locals.delete(v.arguments[0].text);
              }else if(literalFromNode(v,ts)?.ok)locals.set(d.name.text,v);
              else locals.clear();
            }
          }
        }
        const resolve=n=>n&&ts.isIdentifier(n)&&locals.has(n.text)?locals.get(n.text):n;
        const left=resolve(node.arguments[0]),right=resolve(node.arguments[1]);
        const first=left?.call||left,second=right?.call||right;
        if(!first||!second)return;
        let call = null;
        let expectedNode = null;
        if (ts.isCallExpression(first) && ts.isIdentifier(first.expression) && second) {
          call = first;
          expectedNode = second;
        } else if (ts.isCallExpression(second) && ts.isIdentifier(second.expression) && first) {
          call = second;
          expectedNode = first;
        }
        const contract = call && byFunction.get(call.expression.text);
        if (contract) {
          const args = [];
          let supportedArgs = true;
          for (const arg of (left?.args||right?.args||call.arguments.map(resolve))) {
            const literal = literalFromNode(arg, ts);
            if (!literal?.ok) {
              supportedArgs = false;
              break;
            }
            args.push(literal.value);
          }
          const expectedLiteral = literalFromNode(expectedNode, ts);
          if (supportedArgs && expectedLiteral?.ok) {
            const evaluated = evaluateContract(contract, args);
            if (evaluated.supported && !sameLiteral(expectedLiteral.value, evaluated.expected)) {
              const line = tree.getLineAndCharacterOfPosition(call.getStart(tree)).line + 1;
              const key = file.path + ':' + line + ':' + contract.functionName + ':' + JSON.stringify(args);
              if (!seen.has(key)) {
                seen.add(key);
                mismatches.push({
                  path: file.path,
                  line,
                  functionName: contract.functionName,
                  args,
                  expectedByRequirement: evaluated.expected,
                  expectedByTest: expectedLiteral.value,
                  snippet: (lines[line - 1] || '').trim().slice(0, 220)
                });
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  if (!mismatches.length) return { checked: true, mismatches: [], text: '' };
  const text = [
    'REQUIREMENT-DERIVED TEST DIAGNOSIS (authoritative: derived from the original task contract, not from generated tests):',
    ...mismatches.slice(0, 8).map(item =>
      '- ' + item.path + ':' + item.line + ': ' + item.functionName + '(' + item.args.map(value => JSON.stringify(value)).join(', ') +
      ') is required by the original task to return ' + JSON.stringify(item.expectedByRequirement) +
      ', but the generated test asserts ' + JSON.stringify(item.expectedByTest) + ' [line: ' + item.snippet + ']'),
    'If the original task permits editing this generated test, correct the wrong test expectation while preserving all other assertions and implementation behavior. Do not change correct implementation logic to match a mistaken generated expectation.'
  ].join('\n');
  return { checked: true, mismatches, text };
}

function checkGridAccess(request,files) {
  if (!/directionally connected/i.test(request)) return;
  for (const contract of deriveRequirementContracts(request)) {
    if (contract.kind!=='fill4' || /invalid|out[- ]of[- ]bounds|throw/i.test(contract.sourceText)) continue;
    const ts=parser();
    for (const [path,content] of files) {
      if (isTestFilePath(path)) continue;
      const tree=ts.createSourceFile(path,content,ts.ScriptTarget.Latest,true);
      for (const fn of tree.statements) {
        if (!ts.isFunctionDeclaration(fn) || fn.name?.text!==contract.functionName || !fn.body) continue;
        const [grid,row,col]=fn.parameters.map(p=>p.name.getText(tree));
        const first=fn.body.statements[0];
        if (!first || !ts.isVariableStatement(first)) continue;
        const init=first.declarationList.declarations[0]?.initializer;
        if (init && init.getText(tree).replace(/\s/g,'')===grid+'['+row+']['+col+']') {
          throw Object.assign(new Error('The first statement reads the grid before validating the starting row and column. Guard both coordinates first, returning the grid unchanged if outside it. Check neighbor bounds too. Only cells reachable via equal original colors change, so an isolated start changes exactly one cell. Preserve all cases. Resubmit complete source and tests.'),{code:'RETURN_CONTRACT'});
        }
      }
    }
  }
}
function checkLiteralIdentity(changes) {
  for (const change of changes || []) {
    if (!isTestFilePath(change.path) || !change.content) continue;
    const ts = parser();
    const file = ts.createSourceFile(change.path, change.content, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node) && /^assert(?:\.ok)?$/.test(node.expression.getText(file))) {
        const expr = node.arguments[0];
        if (expr && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
            [expr.left, expr.right].some(x => ts.isObjectLiteralExpression(x) || ts.isArrayLiteralExpression(x))) {
          throw Object.assign(Error('A fresh object or array cannot match by identity. Use assert.deepStrictEqual for contents or compare with the original reference. Preserve existing tests.'), {code:'RETURN_CONTRACT'});
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
}
function changedPair(before, after, strict=false) {
  const ts=parser();
  function bodies(source) {
    const file=ts.createSourceFile('input.js',source,ts.ScriptTarget.Latest,true);
    if(file.parseDiagnostics.length)return [];
    return file.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&n.body)
      .map(n=>[n.name.text,ts.createPrinter({removeComments:true}).printNode(ts.EmitHint.Unspecified,n.body,file),n.body.getText(file)]);
  }
  if(strict){
    const outside=source=>{
      const file=ts.createSourceFile('input.js',source,ts.ScriptTarget.Latest,true);
      for(const node of [...file.statements].reverse()){
        if(ts.isFunctionDeclaration(node)&&node.body)source=source.slice(0,node.body.getStart(file))+source.slice(node.body.end);
      }
      return source;
    };
    if(outside(before)!==outside(after))return;
  }
  const old=bodies(before), current=bodies(after);
  if(old.length!==2||current.length!==2||new Set(current.map(x=>x[0])).size!==2)return;
  const changed=current.every(([name,body])=>old.some(([n,b])=>n===name&&b!==body));
  if(changed)return current[0][2].split(/\r?\n/).map(l=>l.trim()).find(l=>l.length>12&&!before.includes(l));
}
module.exports = {
  changedPair,
  checkLiteralIdentity,
  checkGridAccess,
  ORACLE_CRITERION_PREFIX,
  extractModuleHints,
  deriveRequirementContracts,
  augmentObjectiveWithRequirementCriteria,
  extractExplicitRequirementCriteria,
  runRequirementOracle,
  evaluateContract,
  diagnoseGeneratedTestExpectations,
  normalizeAnagram,
  isTestFilePath
};
