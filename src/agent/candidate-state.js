'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateRelativePath } = require('./agent-engine');

function normalizeStatePath(value) {
  return String(value || '').replace(/\\/g, '/').toLowerCase();
}

async function resolveInsideWorkspace(realRoot, relativePath) {
  const safe = validateRelativePath(relativePath);
  const absolute = path.resolve(realRoot, safe);
  const relative = path.relative(realRoot, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Path escapes the selected workspace: ' + relativePath);
  }
  return absolute;
}

async function captureCandidateState(root, paths) {
  const realRoot = await fs.realpath(root);
  const snapshot = new Map();
  const list = Array.isArray(paths) ? paths : [];
  for (const rawPath of list) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    const key = normalizeStatePath(rawPath);
    if (snapshot.has(key)) continue;
    const absolute = await resolveInsideWorkspace(realRoot, rawPath);
    try {
      const leaf = await fs.lstat(absolute);
      if (leaf.isSymbolicLink()) throw new Error('Refusing to snapshot through a symbolic link: ' + rawPath);
      const real = await fs.realpath(absolute);
      const realRelative = path.relative(realRoot, real);
      if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
        throw new Error('Snapshot target escapes the selected workspace: ' + rawPath);
      }
      const stat = await fs.stat(real);
      if (!stat.isFile() || stat.size > 1_000_000) {
        throw new Error('Snapshot target is not a safe regular file: ' + rawPath);
      }
      snapshot.set(key, { path: rawPath, existed: true, content: await fs.readFile(real, 'utf8') });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      snapshot.set(key, { path: rawPath, existed: false, content: null });
    }
  }
  return snapshot;
}

async function restoreCandidateState(root, snapshot, { expected = null } = {}) {
  const realRoot = await fs.realpath(root);
  const restored = [];
  const deleted = [];
  const failed = [];
  for (const [key, item] of snapshot.entries()) {
    try {
      const absolute = await resolveInsideWorkspace(realRoot, item.path);
      let current = null;
      try {
        const leaf = await fs.lstat(absolute);
        if (leaf.isSymbolicLink()) throw new Error('Refusing to restore through a symbolic link: ' + item.path);
        const real = await fs.realpath(absolute);
        const realRelative = path.relative(realRoot, real);
        if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
          throw new Error('Restore target escapes the selected workspace: ' + item.path);
        }
        const stat = await fs.stat(real);
        if (!stat.isFile() || stat.size > 1_000_000) {
          throw new Error('Restore target is not a safe regular file: ' + item.path);
        }
        current = await fs.readFile(real, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (expected && expected.has(key) && current !== expected.get(key)) {
        throw new Error('File changed after the repair was applied: ' + item.path);
      }
      if (!item.existed) {
        if (current !== null) {
          await fs.unlink(absolute);
          deleted.push(item.path);
        }
        continue;
      }
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      const temporary = absolute + '.localcoder-rollback-' + crypto.randomUUID() + '.tmp';
      try {
        await fs.writeFile(temporary, item.content, { encoding: 'utf8', flag: 'wx' });
        await fs.rename(temporary, absolute);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => {});
      }
      restored.push(item.path);
    } catch (error) {
      failed.push({ path: item.path, reason: String(error.message || error) });
    }
  }
  return { ok: failed.length === 0, restored, deleted, failed };
}

function commandKey(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function missingExportKey(item) {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return String(item || '');
  if (item.reason) return String(item.reason);
  return normalizeStatePath(item.path || '') + ':' + String(item.symbol || '');
}

function parseCheckProgress(output) {
  const lines = String(output || '').split(/\r?\n/);
  let passCount = null;
  let failCount = null;
  const passingTitles = new Set();
  const failingTitles = new Set();
  const cleanTitle = value => String(value || '').replace(/\s+\([\d.]+m?s\)\s*$/, '').trim();
  for (const raw of lines) {
    const line = raw.trim();
    let match = /(?:\u2139|#|^)\s*pass\s+(\d+)\b/i.exec(line);
    if (match) passCount = Number(match[1]);
    match = /(?:\u2139|#|^)\s*fail\s+(\d+)\b/i.exec(line);
    if (match) failCount = Number(match[1]);
    match = /^[\u2714\u2713]\s+(.+)$/.exec(line);
    if (match) {
      const title = cleanTitle(match[1]);
      if (title) passingTitles.add(title);
    }
    match = /^[\u2716\u2717\u2718\u00d7]\s+(.+)$/.exec(line);
    if (match) {
      const title = cleanTitle(match[1]);
      if (title && title.toLowerCase() !== 'failing tests:') failingTitles.add(title);
    }
    match = /^ok\s+\d+\s+-\s+(.+)$/.exec(line);
    if (match) {
      const title = cleanTitle(match[1]);
      if (title) passingTitles.add(title);
    }
    match = /^not ok\s+\d+\s+-\s+(.+)$/.exec(line);
    if (match) {
      const title = cleanTitle(match[1]);
      if (title) failingTitles.add(title);
    }
  }
  return {
    passCount,
    failCount: failCount === null && failingTitles.size ? failingTitles.size : failCount,
    passingTitles: [...passingTitles].sort(),
    failingTitles: [...failingTitles].sort()
  };
}

function buildCandidateStateQuality({ checks = [], missingExports = [], unmetCriteria = [], checksPassed = null } = {}) {
  const commands = (Array.isArray(checks) ? checks : []).map(check => {
    const progress = parseCheckProgress(check?.output);
    return {
      command: commandKey(check?.command),
      passed: check?.passed === true,
      blocked: check?.blocked === true,
      passCount: progress.passCount,
      failCount: progress.failCount,
      passingTitles: progress.passingTitles,
      failingTitles: progress.failingTitles
    };
  });
  const failedCommands = commands.filter(item => !item.passed && !item.blocked).map(item => item.command);
  const blockedCommands = commands.filter(item => item.blocked).map(item => item.command);
  const exports = [...new Set((Array.isArray(missingExports) ? missingExports : []).map(missingExportKey).filter(Boolean))].sort();
  const passed = checksPassed === null ? commands.length > 0 && commands.every(item => item.passed) : checksPassed === true;
  return {
    commands,
    failedCommands,
    blockedCommands,
    missingExports: exports,
    unmetCriteriaIds: passed ? [...new Set((Array.isArray(unmetCriteria) ? unmetCriteria : []).map(item => String(item?.id ?? item)))].sort() : null,
    checksPassed: passed
  };
}

function assessCandidateRegression(previous, current) {
  if (!previous || !current) return { regressed: false, reasons: [] };
  const reasons = [];
  const previousByCommand = new Map((previous.commands || []).map(item => [item.command, item]));
  for (const check of current.commands || []) {
    const before = previousByCommand.get(check.command);
    if (before && before.passed && !before.blocked && !check.passed) {
      reasons.push('Previously passing check no longer passes: ' + check.command);
    }
    if (check.blocked && !(before && before.blocked)) {
      reasons.push('Check became blocked: ' + check.command);
    }
    if (before && !before.blocked && !check.blocked) {
      const previouslyFailing = new Set(before.failingTitles || []);
      const newFailures = (check.failingTitles || []).filter(title => !previouslyFailing.has(title));
      for (const title of newFailures.slice(0, 5)) reasons.push('New failing test appeared: ' + title);
      if (typeof before.failCount === 'number' && typeof check.failCount === 'number' && check.failCount > before.failCount) {
        reasons.push('Failing test count increased from ' + before.failCount + ' to ' + check.failCount + '.');
      }
    }
  }
  for (const before of previous.commands || []) {
    if (!before.passed || before.blocked) continue;
    const after = (current.commands || []).find(item => item.command === before.command);
    if (!after) {
      reasons.push('Previously passing check is missing: ' + before.command);
    }
  }
  if ((current.failedCommands || []).length > (previous.failedCommands || []).length) {
    reasons.push('Failing check count increased from ' + (previous.failedCommands || []).length + ' to ' + (current.failedCommands || []).length + '.');
  }
  if ((current.blockedCommands || []).length > (previous.blockedCommands || []).length) {
    reasons.push('Blocked check count increased from ' + (previous.blockedCommands || []).length + ' to ' + (current.blockedCommands || []).length + '.');
  }
  const previousExports = new Set(previous.missingExports || []);
  for (const missing of current.missingExports || []) {
    if (!previousExports.has(missing)) reasons.push('Export contract regressed: ' + missing);
  }
  if (Array.isArray(previous.unmetCriteriaIds) && Array.isArray(current.unmetCriteriaIds)) {
    const previousUnmet = new Set(previous.unmetCriteriaIds);
    for (const id of current.unmetCriteriaIds) {
      if (!previousUnmet.has(id)) reasons.push('Acceptance criterion regressed to unverified: ' + id);
    }
    if (current.unmetCriteriaIds.length > previous.unmetCriteriaIds.length) {
      reasons.push('Unverified acceptance criteria count increased from ' + previous.unmetCriteriaIds.length + ' to ' + current.unmetCriteriaIds.length + '.');
    }
  }
  const unique = [...new Set(reasons)];
  return { regressed: unique.length > 0, reasons: unique };
}

module.exports = {
  normalizeStatePath,
  captureCandidateState,
  restoreCandidateState,
  buildCandidateStateQuality,
  assessCandidateRegression
};
