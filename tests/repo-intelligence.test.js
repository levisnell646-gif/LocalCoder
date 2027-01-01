'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { RepositoryMap, extractExports } = require('../src/agent/repo-intelligence');

function tmpDir() {
  const dir = path.join(os.tmpdir(), 'lc-repo-' + crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeFile(dir, relPath, content) {
  const full = path.join(dir, relPath.replace(/\//g, path.sep));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

describe('extractExports', () => {
  test('extracts module.exports object keys', () => {
    const exports = extractExports('foo.js', "module.exports = { add, subtract };");
    assert.ok(exports.includes('add'));
    assert.ok(exports.includes('subtract'));
  });

  test('extracts exports.name = assignments', () => {
    const exports = extractExports('foo.js', "exports.greet = function() {};\nexports.farewell = function() {};");
    assert.ok(exports.includes('greet'));
    assert.ok(exports.includes('farewell'));
  });

  test('extracts ES module exports', () => {
    const exports = extractExports('foo.mjs', "export function foo() {} \nexport const BAR = 1;");
    assert.ok(exports.includes('foo'));
    assert.ok(exports.includes('BAR'));
  });

  test('returns empty array for file with no exports', () => {
    const exports = extractExports('foo.js', "const x = 1;\nconst y = 2;");
    assert.equal(exports.length, 0);
  });
});

describe('RepositoryMap.build', () => {
  test('indexes files in a workspace', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/add.js', "'use strict';\nfunction add(a, b) { return a + b; }\nmodule.exports = { add };");
    writeFile(dir, 'src/multiply.js', "'use strict';\nconst { add } = require('./add');\nfunction multiply(a, b) { return a * b; }\nmodule.exports = { multiply };");
    const map = new RepositoryMap();
    const result = await map.build(dir);
    assert.ok(result.filesIndexed >= 2);
    const stats = map.stats();
    assert.ok(stats.files >= 2);
    assert.ok(stats.symbols >= 1);
  });

  test('skips node_modules and .git', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/main.js', 'function main() {}');
    writeFile(dir, 'node_modules/lodash/index.js', 'module.exports = {};');
    writeFile(dir, '.git/config', '[core]');
    const map = new RepositoryMap();
    await map.build(dir);
    const stats = map.stats();
    // Should not have indexed node_modules or .git
    for (const f of map._files.keys()) {
      assert.ok(!f.includes('node_modules'), 'Should not index node_modules: ' + f);
      assert.ok(!f.includes('.git'), 'Should not index .git: ' + f);
    }
  });

  test('is idempotent — rebuilding does not duplicate entries', async () => {
    const dir = tmpDir();
    writeFile(dir, 'foo.js', 'function foo() {} module.exports = { foo };');
    const map = new RepositoryMap();
    await map.build(dir);
    const count1 = map.stats().files;
    await map.build(dir);
    const count2 = map.stats().files;
    assert.equal(count1, count2);
  });
});

describe('RepositoryMap.selectContext', () => {
  test('prioritizes explicitly mentioned files', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/auth.js', "function login(user) {} module.exports = { login };");
    writeFile(dir, 'src/util.js', "function format(s) {} module.exports = { format };");
    const map = new RepositoryMap();
    await map.build(dir);
    const ranked = map.selectContext('update the auth module', { mentionedFiles: ['src/auth.js'] });
    assert.ok(ranked.length >= 1);
    assert.equal(ranked[0].relPath, 'src/auth.js');
  });

  test('scores symbols mentioned in request', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/calculator.js', "function calculateTotal(items) { return items.reduce((a,b) => a+b, 0); } module.exports = { calculateTotal };");
    writeFile(dir, 'src/unrelated.js', "function unrelatedHelper() {} module.exports = { unrelatedHelper };");
    const map = new RepositoryMap();
    await map.build(dir);
    const ranked = map.selectContext('fix the calculateTotal function');
    const calFile = ranked.find(r => r.relPath === 'src/calculator.js');
    const unrelFile = ranked.find(r => r.relPath === 'src/unrelated.js');
    if (calFile && unrelFile) {
      assert.ok(calFile.score > unrelFile.score, 'calculator.js should score higher');
    } else {
      assert.ok(calFile, 'calculator.js should appear in results');
    }
  });

  test('respects maxFiles limit', async () => {
    const dir = tmpDir();
    for (let i = 0; i < 20; i++) writeFile(dir, `src/file${i}.js`, `function fn${i}() {} module.exports = { fn${i} };`);
    const map = new RepositoryMap();
    await map.build(dir);
    const ranked = map.selectContext('fix the bug', { maxFiles: 5 });
    assert.ok(ranked.length <= 5);
  });

  test('returns structured objects', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/foo.js', "function foo() {} module.exports = { foo };");
    const map = new RepositoryMap();
    await map.build(dir);
    const ranked = map.selectContext('call foo');
    for (const r of ranked) {
      assert.ok(typeof r.relPath === 'string');
      assert.ok(typeof r.score === 'number');
      assert.ok(typeof r.reason === 'string');
    }
  });
});

describe('RepositoryMap.analyzeImpact', () => {
  test('identifies direct and transitive dependents', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/base.js', "function base() {} module.exports = { base };");
    writeFile(dir, 'src/mid.js', "const { base } = require('./base'); function mid() {} module.exports = { mid };");
    writeFile(dir, 'src/top.js', "const { mid } = require('./mid'); function top() {} module.exports = { top };");
    const map = new RepositoryMap();
    await map.build(dir);
    const impact = map.analyzeImpact(['src/base.js']);
    assert.ok(impact.direct.includes('src/base.js'));
    // mid and/or top should be in transitive
    assert.ok(impact.transitive.length >= 1 || impact.total >= 1);
  });

  test('returns expected shape', async () => {
    const dir = tmpDir();
    writeFile(dir, 'x.js', 'function x() {}');
    const map = new RepositoryMap();
    await map.build(dir);
    const impact = map.analyzeImpact(['x.js']);
    assert.ok(Array.isArray(impact.direct));
    assert.ok(Array.isArray(impact.transitive));
    assert.ok(typeof impact.total === 'number');
  });
});

describe('RepositoryMap.resolveSymbol', () => {
  test('finds definitions and usages', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/util.js', "function computeHash(data) { return data.length; } module.exports = { computeHash };");
    writeFile(dir, 'src/main.js', "const { computeHash } = require('./util'); console.log(computeHash('test'));");
    const map = new RepositoryMap();
    await map.build(dir);
    const result = map.resolveSymbol('computeHash');
    assert.ok(result.definitions.length >= 1 || result.usages.length >= 1);
  });

  test('empty symbol name returns empty', async () => {
    const map = new RepositoryMap();
    const result = map.resolveSymbol('');
    assert.equal(result.definitions.length, 0);
    assert.equal(result.usages.length, 0);
  });
});

describe('RepositoryMap.buildContextWindow', () => {
  test('returns non-empty string for valid files', async () => {
    const dir = tmpDir();
    writeFile(dir, 'src/foo.js', "function foo() { return 42; } module.exports = { foo };");
    const map = new RepositoryMap();
    await map.build(dir);
    const ranked = map.selectContext('call foo');
    const context = map.buildContextWindow(ranked, { maxChars: 5000 });
    assert.equal(typeof context, 'string');
    assert.ok(context.length > 0);
  });

  test('respects maxChars budget', async () => {
    const dir = tmpDir();
    for (let i = 0; i < 10; i++) {
      writeFile(dir, `src/big${i}.js`, 'x'.repeat(2000) + '\nmodule.exports = {};');
    }
    const map = new RepositoryMap();
    await map.build(dir);
    const ranked = map.selectContext('update big files');
    const context = map.buildContextWindow(ranked, { maxChars: 3000 });
    assert.ok(context.length <= 3000 * 1.1, 'context window too large');
  });
});
