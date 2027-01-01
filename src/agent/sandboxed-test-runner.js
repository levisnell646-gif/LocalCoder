'use strict';

// Security boundary for candidate-repair test evaluation.
//
// A disposable workspace copy isolates the active project from accidental
// writes, but it is not a security sandbox: test code runs with the user's OS
// privileges unless the runtime itself is constrained. This module runs only
// explicit local Node scripts under Node's permission model with:
//   - filesystem read/write restricted to the disposable workspace and a
//     dedicated temporary directory,
//   - network access denied (no --allow-net),
//   - child processes, workers, native addons, FFI, WASI and inspector denied.
//
// Unsupported scripts fail closed rather than executing unsandboxed.

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const SHELL_META = /[;&|`$><\r\n]/;
const SAFE_ARG = /^[A-Za-z0-9._:/=+-]+$/;

function tokenizeSimpleCommand(scriptBody) {
  if (typeof scriptBody !== 'string') return null;
  const text = scriptBody.trim();
  if (!text || SHELL_META.test(text)) return null;
  const tokens = [];
  let index = 0;
  let token = '';
  let quote = null;
  let hasToken = false;
  const push = () => {
    if (!hasToken) return true;
    tokens.push(token);
    token = '';
    hasToken = false;
    return true;
  };
  for (index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    token += ch;
    hasToken = true;
  }
  if (quote) return null;
  push();
  return tokens;
}

function parseNodeScript(scriptBody) {
  const tokens = tokenizeSimpleCommand(scriptBody);
  if (!tokens || tokens.length < 2) return null;
  if (!/^node(?:\.exe)?$/i.test(tokens[0])) return null;
  if (tokens[1] === '--test') {
    if (tokens.length !== 2) return null;
    // Discovery mode is required because Node's permission model rejects
    // explicit test paths in `node --test <file>` on Windows.
    return { kind: 'node-test', args: ['--test', '--test-isolation=none'] };
  }
  const scriptPath = tokens[1];
  if (!/\.(?:c?js|mjs)$/i.test(scriptPath) || path.isAbsolute(scriptPath) || scriptPath.includes('..')) return null;
  const args = tokens.slice(2);
  if (args.some(arg => arg.startsWith('-') || !SAFE_ARG.test(arg))) return null;
  return { kind: 'node-script', scriptPath, args };
}

function sanitizeSandboxEnvironment(tempRoot) {
  const source = process.env;
  const env = {
    TMP: tempRoot,
    TEMP: tempRoot,
    TMPDIR: tempRoot,
    HOME: tempRoot,
    USERPROFILE: tempRoot
  };
  for (const key of ['SYSTEMROOT', 'SystemRoot', 'WINDIR', 'windir', 'LANG', 'LC_ALL']) {
    if (typeof source[key] === 'string' && source[key]) env[key] = source[key];
  }
  return env;
}

function nodePermissionArgs(root, spec, tempRoot) {
  const allowRoots = [root, tempRoot];
  const args = ['--permission'];
  for (const allowed of allowRoots) args.push('--allow-fs-read=' + allowed);
  for (const allowed of allowRoots) args.push('--allow-fs-write=' + allowed);
  const nodeArgs = spec.kind === 'node-script' ? [spec.scriptPath, ...spec.args] : spec.args;
  return [...args, ...nodeArgs];
}

async function resolveNodeScriptPath(root, scriptPath) {
  const realRoot = await fs.realpath(root);
  const candidate = path.resolve(realRoot, scriptPath);
  const relative = path.relative(realRoot, candidate);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Sandboxed script path escapes the candidate workspace: ' + scriptPath);
  }
  const realScript = await fs.realpath(candidate);
  const realRelative = path.relative(realRoot, realScript);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new Error('Sandboxed script symlink escapes the candidate workspace: ' + scriptPath);
  }
  const stat = await fs.stat(realScript);
  if (!stat.isFile()) throw new Error('Sandboxed script is not a regular file: ' + scriptPath);
  return realRoot;
}

// Build a spawn plan for a package.json test/check script. Only direct local
// Node test commands are accepted; anything else throws a fail-closed error.
async function buildNodeSandboxExecution(root, scriptBody) {
  const spec = parseNodeScript(scriptBody);
  if (!spec) {
    const error = new Error('Sandboxed candidate evaluation supports only direct local Node test/check scripts (for example "node --test" or "node check.js"); refusing to run: ' + String(scriptBody || '').slice(0, 200));
    error.code = 'SANDBOX_UNSUPPORTED';
    throw error;
  }
  const realRoot = await resolveNodeScriptPath(root, spec.kind === 'node-script' ? spec.scriptPath : 'package.json');
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'localcoder-sandbox-tmp-'));
  const args = nodePermissionArgs(realRoot, spec, tempRoot);
  const env = sanitizeSandboxEnvironment(tempRoot);
  return {
    kind: spec.kind,
    args,
    env,
    tempRoot,
    sandbox: {
      type: 'node-permission-model',
      osSandboxed: true,
      failClosed: true,
      allowedReadRoots: [realRoot, tempRoot],
      allowedWriteRoots: [realRoot, tempRoot],
      network: false,
      childProcess: false,
      workers: false,
      nativeAddons: false,
      workerThreads: false,
      tempRoot
    },
    async cleanup() {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    }
  };
}

module.exports = {
  parseNodeScript,
  sanitizeSandboxEnvironment,
  nodePermissionArgs,
  buildNodeSandboxExecution
};
