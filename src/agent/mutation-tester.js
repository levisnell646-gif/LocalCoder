'use strict';

// Lightweight mutation testing for LocalCoder.
//
// Without StrykerJS (which requires npm install and admin rights for some
// packages), we implement the core mutant-generation and test-execution loop
// directly:
//
//   1. Parse the source file for mutation points (arithmetic operators,
//      comparison operators, boolean literals, return values).
//   2. Generate mutant source strings — one mutation at a time.
//   3. Write the mutant to a temp file and run the test suite.
//   4. A test suite that passes on a mutant is "killed-by-nothing" — it
//      demonstrates a weak test gap.
//   5. Report killed/survived/timeout mutant counts.
//
// This runs deterministically and without network access.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const MAX_MUTANTS = 40;
const MUTANT_TIMEOUT_MS = 15000;

// ── Mutation operators ────────────────────────────────────────────────────────

// Each operator: { name, pattern (RegExp), replacement (string|fn) }
const MUTATION_OPERATORS = [
  // Arithmetic substitutions
  { name: 'AOR-plus-minus',   pattern: /(?<!\+)\+(?!\+)(?!=)/g,  replacement: '-' },
  { name: 'AOR-minus-plus',   pattern: /(?<!-)-(?!-)(?!=)/g,     replacement: '+' },
  { name: 'AOR-mult-div',     pattern: /\*/g,                    replacement: '/' },
  { name: 'AOR-div-mult',     pattern: /(?<![*])\/(?![\/*=])/g,  replacement: '*' },
  { name: 'AOR-mod-mult',     pattern: /%/g,                     replacement: '*' },

  // Relational operator substitutions
  { name: 'ROR-gt-gte',       pattern: /(?<![=!<>])>(?!=)/g,    replacement: '>=' },
  { name: 'ROR-gte-gt',       pattern: />=/g,                    replacement: '>' },
  { name: 'ROR-lt-lte',       pattern: /(?<![=!<>])<(?!=)/g,    replacement: '<=' },
  { name: 'ROR-lte-lt',       pattern: /<=/g,                    replacement: '<' },
  { name: 'ROR-eq-neq',       pattern: /===/g,                   replacement: '!==' },
  { name: 'ROR-neq-eq',       pattern: /!==/g,                   replacement: '===' },

  // Boolean literal substitutions
  { name: 'LCR-true-false',   pattern: /\btrue\b/g,              replacement: 'false' },
  { name: 'LCR-false-true',   pattern: /\bfalse\b/g,             replacement: 'true' },

  // Return value substitutions
  { name: 'RVR-return-null',  pattern: /\breturn\s+([^;{\n]+)/g, replacement: 'return null' },
  { name: 'RVR-return-zero',  pattern: /\breturn\s+([^;{\n]+)/g, replacement: 'return 0' },
];

// ── Mutant generator ──────────────────────────────────────────────────────────

function generateMutants(sourceCode, maxMutants = MAX_MUTANTS) {
  const mutants = [];
  const lines = sourceCode.split('\n');

  for (const operator of MUTATION_OPERATORS) {
    if (mutants.length >= maxMutants) break;
    const regex = new RegExp(operator.pattern.source, 'g');
    let match;
    while ((match = regex.exec(sourceCode)) !== null) {
      if (mutants.length >= maxMutants) break;

      // Skip mutations inside comments and strings (heuristic)
      const before = sourceCode.slice(0, match.index);
      const linesBefore = before.split('\n');
      const lineIndex = linesBefore.length - 1;
      const lineContent = lines[lineIndex] || '';

      // Skip if inside a line comment
      const commentIdx = lineContent.indexOf('//');
      if (commentIdx >= 0 && commentIdx < (match.index - before.lastIndexOf('\n') - 1)) continue;

      // Skip if inside a string literal (naive: count unescaped quotes)
      const unescapedQuotes = (before.match(/(?<!\\)'/g) || []).length;
      const unescapedDQuotes = (before.match(/(?<!\\)"/g) || []).length;
      const backticks = (before.match(/(?<!\\)`/g) || []).length;
      if (unescapedQuotes % 2 !== 0 || unescapedDQuotes % 2 !== 0 || backticks % 2 !== 0) continue;

      // Build mutant source
      const mutantSource = sourceCode.slice(0, match.index) + operator.replacement + sourceCode.slice(match.index + match[0].length);
      if (mutantSource === sourceCode) continue;

      mutants.push({
        id: 'M' + (mutants.length + 1),
        operator: operator.name,
        original: match[0],
        mutated: operator.replacement,
        line: lineIndex + 1,
        offset: match.index,
        mutantSource
      });
    }
  }

  return mutants;
}

// ── Mutant runner ─────────────────────────────────────────────────────────────

function runTestSuite(cwd,unused,timeout){return require('./restricted-suite').suite(cwd,timeout)}

// ── Main mutation testing entry point ────────────────────────────────────────

async function runMutationTest({ sourceFile, testDir, maxMutants = MAX_MUTANTS, timeoutMs = MUTANT_TIMEOUT_MS } = {}) {
  if (!sourceFile || !testDir) throw new Error('sourceFile and testDir are required.');

  if (path.dirname(fs.realpathSync(sourceFile))!==fs.realpathSync(testDir)||fs.lstatSync(sourceFile).isSymbolicLink()) throw Error('Require a flat candidate workspace');
  const sourceCode = fs.readFileSync(sourceFile, 'utf8');
  const mutants = generateMutants(sourceCode, maxMutants);

  if (!mutants.length) return { supported: true, mutants: 0, killed: 0, survived: 0, timedOut: 0, mutationScore: null, details: [] };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-mutant-'));
  const details = [];
  let killed = 0;
  let survived = 0;
  let timedOut = 0;

  try {
    // Copy all test and dependency files to temp dir
    const files = fs.readdirSync(testDir);
    for (const file of files) {
      const src = path.join(testDir, file);
      const dst = path.join(tmpDir, file);
      if (/\.(?:[cm]?js|json)$/i.test(file)&&!file.startsWith(".")&&fs.lstatSync(src).isFile()) {
        fs.copyFileSync(src, dst);
      }
    }

    if(!runTestSuite(tmpDir,null,timeoutMs*2).passed)return {supported:false,originalFailed:true,error:'Copied test suite did not pass'};
    const sourceBasename = path.basename(sourceFile);

    for (const mutant of mutants) {
      const mutantFile = path.join(tmpDir, sourceBasename);
      fs.writeFileSync(mutantFile, mutant.mutantSource, 'utf8');

      try { new (require('node:vm').Script)(mutant.mutantSource) }
      catch { details.push({id:mutant.id,status:'invalid'});continue }
      const result = runTestSuite(tmpDir, null, timeoutMs);
      let status;
      if (result.timedOut) {
        status = 'timed-out';
        timedOut++;
       } else if(!result.passed && (!/^not ok /m.test(result.output)||/ERR_ACCESS_DENIED|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/.test(result.output))){
        status='inconclusive';
      } else if (!result.passed) {
        status = 'killed';
        killed++;
      } else {
        status = 'survived';
        survived++;
      }

      details.push({
        id: mutant.id,
        operator: mutant.operator,
        original: mutant.original,
        mutated: mutant.mutated,
        line: mutant.line,
        status
      });
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }

  const total = killed + survived + timedOut;
  const mutationScore = total > 0 ? Number((killed / total).toFixed(3)) : null;

  return {
    supported: true,
    inconclusive: details.filter(x=>['invalid','inconclusive'].includes(x.status)).length,
    mutants: mutants.length,
    killed,
    survived,
    timedOut,
    mutationScore,
    grade: mutationScore === null ? 'N/A' : mutationScore >= 0.8 ? 'A' : mutationScore >= 0.6 ? 'B' : mutationScore >= 0.4 ? 'C' : 'D',
    weakTests: details.filter(d => d.status === 'survived').map(d => ({
      operator: d.operator,
      line: d.line,
      original: d.original,
      mutated: d.mutated
    })),
    details
  };
}

// ── Summary formatter ─────────────────────────────────────────────────────────

function formatMutationReport(result) {
  if (!result.supported) return 'Mutation testing not supported.';
  if (result.error) return 'Mutation test error: ' + result.error;
  const lines = [
    'Mutation Score: ' + (result.mutationScore !== null ? (result.mutationScore * 100).toFixed(1) + '%' : 'N/A') + ' (grade: ' + result.grade + ')',
    'Mutants: ' + result.mutants + ' total — ' + result.killed + ' killed, ' + result.survived + ' survived, ' + result.timedOut + ' timed out'
  ];
  if (result.weakTests && result.weakTests.length) {
    lines.push('\nSurviving mutants (weak test gaps):');
    for (const w of result.weakTests.slice(0, 10)) {
      lines.push('  Line ' + w.line + ': ' + w.operator + ' (' + w.original + ' → ' + w.mutated + ')');
    }
  }
  return lines.join('\n');
}

module.exports = { generateMutants, runMutationTest, formatMutationReport };
