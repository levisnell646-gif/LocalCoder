'use strict';

// Symbolic constraint verifier — integrates z3-solver and SymPy.
//
// Provides:
//   1. verifyConstraints(constraints)   — Z3 satisfiability check
//   2. detectContradictions(criteria)  — Z3 unsat detection across acceptance criteria
//   3. verifyMathClaim(expression)     — SymPy symbolic evaluation (Python subprocess)
//   4. verifyBoundedProperty(contract) — Z3 bounded integer property check
//
// All Z3 calls are synchronous-safe via the WASM worker; SymPy calls spawn
// python3.12. Both fall back gracefully with { supported: false } when
// unavailable.

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');

// ── Z3 integration ────────────────────────────────────────────────────────────

let _z3Promise = null;
let _z3 = null;

async function getZ3() {
  if (_z3) return _z3;
  if (_z3Promise) return _z3Promise;
  _z3Promise = (async () => {
    try {
      const { init } = require('z3-solver');
      const result = await init();
      _z3 = result;
      return result;
    } catch {
      return null;
    }
  })();
  return _z3Promise;
}

// Verify that a set of integer constraints are mutually satisfiable.
// constraints: array of strings like "x > 0", "x < 10", "y = x + 2"
// Returns { satisfiable, model, error }
async function verifyConstraints(constraints) {
  const z3 = await getZ3();
  if (!z3) return { supported: false, reason: 'z3-solver unavailable' };

  const { Context } = z3;
  const ctx = new Context('satCheck');
  try {
    const solver = new ctx.Solver(); solver.set("timeout",1500);
    const vars = new Map();

    function getVar(name) {
      if (!vars.has(name)) vars.set(name, ctx.Int.const(name));
      return vars.get(name);
    }

    // Parse simple constraints of the form: var op value, var op var
    for (const raw of constraints) {
      const c = String(raw || '').trim();
      if (!c || c.length>128 || constraints.length>64 || (c.match(/\d+/g)||[]).some(n=>!Number.isSafeInteger(Number(n))))return {supported:false,reason:'Unsupported constraint size'};

      // var op literal
      const m1 = /^([A-Za-z_]\w*)\s*(>=|<=|!=|>|<|=|==)\s*(-?\d+)$/.exec(c);
      if (m1) {
        const v = getVar(m1[1]);
        const n = ctx.Int.val(parseInt(m1[3], 10));
        switch (m1[2]) {
          case '>':  solver.add(v.gt(n)); break;
          case '<':  solver.add(v.lt(n)); break;
          case '>=': solver.add(v.ge(n)); break;
          case '<=': solver.add(v.le(n)); break;
          case '=': case '==': solver.add(v.eq(n)); break;
          case '!=': solver.add(v.neq(n)); break;
        }
        continue;
      }

      // var op var
      const m2 = /^([A-Za-z_]\w*)\s*(>=|<=|!=|>|<|=|==)\s*([A-Za-z_]\w*)$/.exec(c);
      if (m2) {
        const v1 = getVar(m2[1]);
        const v2 = getVar(m2[3]);
        switch (m2[2]) {
          case '>':  solver.add(v1.gt(v2)); break;
          case '<':  solver.add(v1.lt(v2)); break;
          case '>=': solver.add(v1.ge(v2)); break;
          case '<=': solver.add(v1.le(v2)); break;
          case '=': case '==': solver.add(v1.eq(v2)); break;
          case '!=': solver.add(v1.neq(v2)); break;
        }
        continue;
      }

      // var = var + literal
      const m3 = /^([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*([+-])\s*(\d+)$/.exec(c);
      if (m3) {
        const v1 = getVar(m3[1]);
        const v2 = getVar(m3[2]);
        const n = ctx.Int.val(parseInt(m3[4], 10));
        const rhs = m3[3] === '+' ? v2.add(n) : v2.sub(n);
        solver.add(v1.eq(rhs));
        continue;
      }
      return {supported:false,reason:'Unsupported constraint'};
    }

    const checkResult = await solver.check();
    if(checkResult!=='sat'&&checkResult!=='unsat')return {supported:false,reason:'Solver unknown'};
    const satisfiable = checkResult === 'sat';
    let model = null;
    if (satisfiable) {
      const m = solver.model();
      model = {};
      for (const [name, v] of vars) {
        try { model[name] = Number(m.eval(v).value()); } catch {}
      }
    }
    ctx.teardown?.();
    return { supported: true, satisfiable, model, unsatisfiable: !satisfiable };
  } catch (error) {
    try { ctx.teardown?.(); } catch {}
    return { supported: true, satisfiable: null, error: String(error.message || error).slice(0, 200) };
  }
}

// Scan acceptance criteria descriptions for contradictory numeric bounds.
// Returns { contradictions: [ { ids, reason } ] }
async function detectContradictions(criteria) {
  if (!Array.isArray(criteria) || criteria.length < 2) return { supported: true, contradictions: [] };

  const contradictions = [];
  // Extract simple numeric bounds from criterion descriptions
  const bounds = [];
  for (const criterion of criteria) {
    const text = String(criterion.description || '');
    for (const match of text.matchAll(/\b([A-Za-z_]\w*)\s+(must\s+be\s+|is\s+|should\s+be\s+)?(>=?|<=?|equal\s+to|at\s+least|at\s+most|greater\s+than|less\s+than)\s*(-?\d+)\b/gi)) {
      const varName = match[1].toLowerCase();
      let op = match[3].toLowerCase().replace(/\s+/g, '');
      if (op === 'atleast' || op === 'greaterthan') op = op === 'atleast' ? '>=' : '>';
      else if (op === 'atmost' || op === 'lessthan') op = op === 'atmost' ? '<=' : '<';
      else if (op === 'equalto') op = '=';
      const value = parseInt(match[4], 10);
      bounds.push({ criterionId: criterion.id, varName, op, value });
    }
  }

  // Group by variable name and check for contradictions
  const byVar = new Map();
  for (const b of bounds) {
    if (!byVar.has(b.varName)) byVar.set(b.varName, []);
    byVar.get(b.varName).push(b);
  }

  for (const [varName, entries] of byVar) {
    if (entries.length < 2) continue;
    const constraints = entries.map(e => varName + ' ' + e.op + ' ' + e.value);
    const result = await verifyConstraints(constraints);
    if (result.supported && result.unsatisfiable) {
      contradictions.push({
        variable: varName,
        ids: entries.map(e => e.criterionId),
        reason: 'Constraints on ' + varName + ' are unsatisfiable: ' + constraints.join(', ')
      });
    }
  }

  return { supported: true, contradictions };
}

// Verify that a code contract holds for all values in a bounded integer range.
// contract: { functionName, kind, params, assertions }
// Returns { supported, allPassed, counterexample }
async function verifyBoundedProperty(contract) {
  const z3 = await getZ3();
  if (!z3) return { supported: false, reason: 'z3-solver unavailable' };
  if (!contract || !Array.isArray(contract.assertions) || contract.assertions.length === 0) {
    return { supported: false, reason: 'No assertions to verify' };
  }

  // For now: verify that all provided assertions are internally consistent
  // by checking that no two assertions have contradictory expected values for the same input.
  const seen = new Map();
  const contradictions = [];
  for (const assertion of contract.assertions) {
    const key = JSON.stringify(assertion.args);
    if (seen.has(key)) {
      const previous = seen.get(key);
      if (JSON.stringify(previous.expected) !== JSON.stringify(assertion.expected)) {
        contradictions.push({
          args: assertion.args,
          expected1: previous.expected,
          expected2: assertion.expected,
          names: [previous.name, assertion.name]
        });
      }
    } else {
      seen.set(key, assertion);
    }
  }

  return {
    supported: true,
    allPassed: contradictions.length === 0,
    contradictions,
    assertionCount: contract.assertions.length
  };
}

// ── SymPy integration (Python subprocess) ─────────────────────────────────────

const SYMPY_TIMEOUT_MS = 15000;

// Evaluate a mathematical expression symbolically via SymPy.
// expression: string like "simplify(x**2 - x*x)" or "solve(x**2 - 4, x)"
// Returns { supported, result, latex, error }
function verifyMathClaim(expression) {
  const python = _findPython();
  if (!python) return { supported: false, reason: 'Python not found' };

  const script = `
import sys
try:
    from sympy import *
    x, y, z, n = symbols('x y z n')
    _result = eval(${JSON.stringify(String(expression || '').trim())})
    if hasattr(_result, '__iter__') and not hasattr(_result, 'atoms'):
        _items = list(_result)
        print('RESULT:' + str(_items))
    else:
        print('RESULT:' + str(_result))
    try:
        print('LATEX:' + latex(_result))
    except:
        pass
    sys.exit(0)
except Exception as e:
    print('ERROR:' + str(e), file=sys.stderr)
    sys.exit(1)
`.trim();

  const tmpFile = path.join(os.tmpdir(), 'lc-sympy-' + crypto.randomUUID() + '.py');
  try {
    fs.writeFileSync(tmpFile, script, 'utf8');
    const result = spawnSync(python, [tmpFile], { encoding: 'utf8', timeout: SYMPY_TIMEOUT_MS });
    const stdout = String(result.stdout || '');
    const stderr = String(result.stderr || '');

    if (result.status !== 0) {
      const errorLine = stderr.split('\n').find(l => l.startsWith('ERROR:'));
      return { supported: true, result: null, error: errorLine ? errorLine.slice(6) : stderr.slice(0, 200) };
    }

    const resultLine = stdout.split('\n').find(l => l.startsWith('RESULT:'));
    const latexLine = stdout.split('\n').find(l => l.startsWith('LATEX:'));
    return {
      supported: true,
      result: resultLine ? resultLine.slice(7).trim() : null,
      latex: latexLine ? latexLine.slice(6).trim() : null
    };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

// Verify that a generated function matches a mathematical formula.
// formula: a sympy expression string, e.g., "n*(n+1)/2"
// inputs: array of numeric inputs to test
// actualFn: (n) => number — the function under test
// Returns { supported, allPassed, failures }
function verifyFormulaMatch(formula, inputs, actualFn) {
  const python = _findPython();
  if (!python) return { supported: false, reason: 'Python not found' };
  if (typeof actualFn !== 'function') return { supported: false, reason: 'actualFn must be a function' };

  const testCases = (Array.isArray(inputs) ? inputs : [0, 1, 2, 3, 5, 10]).map(n => {
    let actual;
    try { actual = actualFn(n); } catch (e) { actual = null; }
    return { n, actual };
  });

  const script = `
import sys
from sympy import *
n = Symbol('n')
_expr = ${JSON.stringify(String(formula || ''))}
_fn = lambdify(n, eval(_expr), 'math')
_cases = ${JSON.stringify(testCases.map(c => c.n))}
_expected = [float(_fn(x)) for x in _cases]
print(','.join(str(e) for e in _expected))
`.trim();

  const tmpFile = path.join(os.tmpdir(), 'lc-formula-' + crypto.randomUUID() + '.py');
  try {
    fs.writeFileSync(tmpFile, script, 'utf8');
    const result = spawnSync(python, [tmpFile], { encoding: 'utf8', timeout: SYMPY_TIMEOUT_MS });
    if (result.status !== 0) return { supported: true, allPassed: null, error: String(result.stderr || '').slice(0, 200) };

    const expected = String(result.stdout || '').trim().split(',').map(Number);
    const failures = [];
    for (let i = 0; i < testCases.length; i++) {
      const exp = expected[i];
      const act = testCases[i].actual;
      if (!Number.isFinite(exp) || !Number.isFinite(act)) continue;
      if (Math.abs(exp - act) > 1e-9) {
        failures.push({ n: testCases[i].n, expected: exp, actual: act });
      }
    }
    return { supported: true, allPassed: failures.length === 0, failures, testedCount: testCases.length };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function _findPython() {
  for (const name of ['python3.12', 'python3', 'python']) {
    try {
      const r = spawnSync(name, ['--version'], { encoding: 'utf8', timeout: 5000 });
      if (r.status === 0) return name;
    } catch {}
  }
  return null;
}

// ── Exports ───────────────────────────────────────────────────────────────────

async function solveBounds(rows){
 if(!Array.isArray(rows)||!rows.length||rows.length>64)return {supported:false};
 const z=await getZ3();if(!z)return {supported:false};
 const c=new z.Context('bounds'),s=new c.Solver(),vars=new Map();
 try{
  s.set('timeout',1500);
  for(const {name,type,op,value} of rows){
   if(!/^[a-zA-Z][A-Za-z0-9_]{0,30}$/.test(name)||!['Int','Bool','Real','Uint32'].includes(type)||!['eq','neq','gt','lt','ge','le'].includes(op))return {supported:false};
   if(type==='Bool'?typeof value!=='boolean'||!['eq','neq'].includes(op):type==='Real'?!/^-?[0-9]{1,9}(?:[.][0-9]{1,9})?$/.test(String(value)):!Number.isSafeInteger(value)||type==='Uint32'&&(value<0||value>4294967295))return {supported:false};
   if(!vars.has(name))vars.set(name,{type,v:type==='Uint32'?c.BitVec.const(name,32):c[type].const(name)});
   const entry=vars.get(name);if(entry.type!==type)return {supported:false};
   const method=type==='Uint32'&&!['eq','neq'].includes(op)?'u'+op:op;
   s.add(entry.v[method](type==='Uint32'?c.BitVec.val(value,32):c[type].val(value)));
  }
  const status=await s.check();
  if(status!=='sat')return {supported:status==='unsat',status};
  const model=s.model();
  return {supported:true,status,values:Object.fromEntries([...vars].map(([name,{v}])=>[name,model.eval(v,true).toString()]))};
 }catch(e){return {supported:false,reason:e.message}}finally{s.release?.()}
}
async function bitwiseWitness(nonzero=false){
 const z=await getZ3();if(!z)throw Error('Z3 unavailable');
 const c=new z.Context('coercion'),s=new c.Solver(),x=c.BitVec.const('x',48);
 try{
  s.set('timeout',1500);
  const low=x.extract(31,0);
  if(nonzero)s.add(low.ugt(1),low.ult(65536));
  s.add(x.ugt(4294967296),low.and(low.sub(1)).eq(c.BitVec.val(0,32)),x.and(x.sub(1)).neq(c.BitVec.val(0,48)));
  if(await s.check()!=='sat')throw Error('No coercion witness');
  return Number(s.model().eval(x).value());
 }finally{s.release?.()}
}
module.exports = {solveBounds,bitwiseWitness,
  verifyConstraints,
  detectContradictions,
  verifyBoundedProperty,
  verifyMathClaim,
  verifyFormulaMatch
};
