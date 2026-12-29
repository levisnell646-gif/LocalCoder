const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");

const LIMITS = Object.freeze({
  maxSnapshotBytes: 256 * 1024 * 1024,
  maxFiles: 30000,
  maxDirectories: 5000,
  maxFileBytes: 24 * 1024 * 1024,
  maxOutputBytes: 128 * 1024,
  maxInputBytes: 16 * 1024,
  maxInputSteps: 32,
  maxTimeoutMs: 300000
});
const EXCLUDED_DIRECTORIES = new Set([
  ".git", ".ssh", ".aws", ".gnupg", ".kube", ".config", ".docker",
  "coverage", "venv", ".venv"
]);
const EXCLUDED_FILES = new Set([
  ".npmrc", ".pypirc", ".netrc", "credentials", "credentials.json",
  "id_rsa", "id_ed25519", "known_hosts", "authorized_keys"
]);
const SECRET_NAME = /(?:secret|credential|password|token|api[_-]?key)/i;
const SECRET_EXTENSION = /\.(?:pem|key|p12|pfx|p7b|p7c|der|keystore|jks)$/i;
const PINNED_IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:+-]*@sha256:[a-f0-9]{64}$/i;
const PROGRAM_NAME = /^(?:[A-Za-z0-9_./+-]{1,256})$/;

function validateLocalDockerEndpoint(endpoint) {
  if (typeof endpoint !== "string" || !endpoint.trim()) return false;
  const value = endpoint.trim().toLowerCase();
  if (value.startsWith("unix://")) return true;
  // Docker Desktop's documented local Windows engine pipe is rooted at
  // \\\\.\\pipe\\docker_engine. Do not treat arbitrary npipe hosts as local:
  // npipe can address a remote Windows named pipe as well.
  if (/^npipe:\/{4}\.\/pipe\/docker_engine$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "tcp:" && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
  } catch { return false; }
}

function validatePinnedImage(image) {
  if (typeof image !== "string" || !PINNED_IMAGE.test(image)) {
    throw new Error("Set LOCALCODER_SANDBOX_IMAGE to a pre-pulled image pinned by its full sha256 digest (repository@sha256:<64 hex characters>).");
  }
  return image;
}

function normalizeInputSequence(sequence, timeoutMs, limits = LIMITS) {
  if (sequence === undefined) return [];
  if (!Array.isArray(sequence) || sequence.length > limits.maxInputSteps) {
    throw new Error("inputSequence must be an array with no more than " + limits.maxInputSteps + " steps.");
  }
  let previousDelay = -1;
  let totalBytes = 0;
  return sequence.map((step, index) => {
    if (!step || typeof step !== "object" || Array.isArray(step) ||
        typeof step.text !== "string" || step.text.includes("\u0000") ||
        !Number.isInteger(step.delayMs) || step.delayMs < previousDelay ||
        step.delayMs < 0 || step.delayMs >= timeoutMs) {
      throw new Error("Invalid inputSequence step at index " + index + ".");
    }
    previousDelay = step.delayMs;
    totalBytes += Buffer.byteLength(step.text, "utf8");
    if (totalBytes > limits.maxInputBytes) {
      throw new Error("Application stdin input exceeds " + limits.maxInputBytes + " bytes.");
    }
    return { delayMs: step.delayMs, text: step.text };
  });
}

const ASSERTION_TYPES = new Set(["exit_code", "stdout_equals", "stdout_contains", "stderr_equals", "stderr_contains"]);

function normalizeAssertions(assertions, limits = LIMITS) {
  if (assertions === undefined) return [];
  if (!Array.isArray(assertions) || assertions.length > 16) throw new Error("assertions must be an array containing no more than 16 checks.");
  const expectedExitCodes = new Set(assertions.filter(item => item?.type === "exit_code").map(item => item.value));
  if (expectedExitCodes.size > 1) throw new Error("Application assertions cannot require contradictory exit codes.");
  let totalBytes = 0;
  return assertions.map((assertion, index) => {
    if (!assertion || typeof assertion !== "object" || Array.isArray(assertion) || !ASSERTION_TYPES.has(assertion.type)) {
      throw new Error("Invalid application assertion at index " + index + ".");
    }
    if (assertion.type === "exit_code") {
      if (!Number.isInteger(assertion.value) || assertion.value < 0 || assertion.value > 255) throw new Error("An exit_code assertion must contain an integer from 0 to 255.");
      return { type: assertion.type, value: assertion.value };
    }
    if (typeof assertion.value !== "string" || assertion.value.includes("\0") || Buffer.byteLength(assertion.value, "utf8") > 8192) {
      throw new Error("A text assertion must contain a NUL-free string of no more than 8 KB.");
    }
    if (assertion.type.endsWith("_contains") && assertion.value.length === 0) {
      throw new Error("A contains assertion must specify a non-empty expected string.");
    }
    totalBytes += Buffer.byteLength(assertion.value, "utf8");
    if (totalBytes > 16384) throw new Error("Application assertions exceed the 16 KB combined text limit.");
    return { type: assertion.type, value: assertion.value };
  });
}
function normalizeAcceptanceOracle(oracle, assertions) {
  if (oracle === undefined || oracle === null) return null;
  if (!oracle || typeof oracle !== "object" || Array.isArray(oracle) || oracle.version !== 1 ||
      typeof oracle.originalRequest !== "string" || !oracle.originalRequest.trim() || oracle.originalRequest.length > 8000 ||
      typeof oracle.canonicalObjective !== "string" || oracle.canonicalObjective.length > 8000 ||
      !Array.isArray(oracle.criteria) || !oracle.criteria.length || oracle.criteria.length > 30 ||
      !Array.isArray(oracle.applicationAssertions) || oracle.applicationAssertions.length > 16 ||
      typeof oracle.digest !== "string") {
    throw new Error("Invalid frozen pre-implementation application oracle.");
  }
  const criteria = oracle.criteria.map(item => {
    if (!item || typeof item.id !== "string" || !item.id.trim() ||
        typeof item.description !== "string" || !item.description.trim() ||
        typeof item.verification !== "string" || !item.verification.trim()) {
      throw new Error("Frozen application oracle criteria are incomplete.");
    }
    const provenance = item.provenance || "objective-analysis";
    if (!["objective-analysis", "original-user-request"].includes(provenance)) {
      throw new Error("Frozen application oracle criterion has invalid provenance.");
    }
    return { id: item.id, description: item.description, verification: item.verification, provenance };
  });
  const criterionIds = new Set(criteria.map(item => item.id));
  if (criterionIds.size !== criteria.length) throw new Error("Frozen application oracle contains duplicate criterion IDs.");
  const applicationAssertions = oracle.applicationAssertions.map(item => {
    if (!item || typeof item.id !== "string" || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/i.test(item.id) ||
        typeof item.criterionId !== "string" || !criterionIds.has(item.criterionId) ||
        item.provenance !== "original-user-request" ||
        !Number.isSafeInteger(item.sourceStart) || !Number.isSafeInteger(item.sourceEnd) ||
        item.sourceStart < 0 || item.sourceEnd <= item.sourceStart ||
        item.sourceEnd > oracle.originalRequest.length ||
        !["exit_code", "stdout_equals", "stdout_contains", "stderr_equals", "stderr_contains"].includes(item.type)) {
      throw new Error("Frozen application oracle contains an invalid assertion or source span.");
    }
    if (item.type === "exit_code") {
      if (!Number.isInteger(item.value) || item.value < 0 || item.value > 255) throw new Error("Frozen application oracle has an invalid exit code.");
    } else if (typeof item.value !== "string" || !item.value.trim() || item.value.includes("\0") || Buffer.byteLength(item.value, "utf8") > 8192) {
      throw new Error("Frozen application oracle has an invalid text expectation.");
    }
    if (oracle.originalRequest.slice(item.sourceStart, item.sourceEnd) !== String(item.value)) {
      throw new Error("Frozen application oracle source span does not exactly match its expectation.");
    }
    return {
      id: item.id, criterionId: item.criterionId, type: item.type, value: item.value,
      provenance: item.provenance, sourceStart: item.sourceStart, sourceEnd: item.sourceEnd
    };
  });
  if (new Set(applicationAssertions.map(item => item.id)).size !== applicationAssertions.length) {
    throw new Error("Frozen application oracle contains duplicate assertion IDs.");
  }
  const payload = {
    version: 1,
    originalRequest: oracle.originalRequest,
    canonicalObjective: oracle.canonicalObjective,
    criteria,
    applicationAssertions
  };
  const expectedDigest = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  if (oracle.digest !== expectedDigest) throw new Error("Frozen application oracle digest does not match the task objective.");
  const selectedIds = oracle.selectedAssertionIds === undefined ? [] : oracle.selectedAssertionIds;
  if (!Array.isArray(selectedIds) || selectedIds.length !== assertions.length ||
      selectedIds.some(id => typeof id !== "string") || new Set(selectedIds).size !== selectedIds.length) {
    throw new Error("Selected application assertion IDs do not match the frozen scenario checks.");
  }
  const byId = new Map(applicationAssertions.map(item => [item.id, item]));
  const selectedAssertions = selectedIds.map((id, index) => {
    const item = byId.get(id);
    if (!item || item.type !== assertions[index]?.type || item.value !== assertions[index]?.value) {
      throw new Error("A scenario check differs from its frozen pre-implementation application assertion.");
    }
    return item;
  });
  const completeSelection = selectedIds.length === applicationAssertions.length &&
    applicationAssertions.every(item => selectedIds.includes(item.id));
  const selectedAssertionIds = [...selectedIds];
  const selectionDigest = crypto.createHash("sha256").update(JSON.stringify({
    objectiveDigest: expectedDigest, selectedAssertionIds
  })).digest("hex");
  return deepFreeze({
    ...payload, digest: expectedDigest, selectedAssertionIds, selectedAssertions,
    completeSelection, selectionDigest
  });
}

function evaluateAssertions(assertions, result, acceptanceOracle = null) {
  const checks = assertions.map(assertion => {
    let passed = false;
    let actualPreview = null;
    switch (assertion.type) {
      case "exit_code": passed = result.exitCode === assertion.value; actualPreview = String(result.exitCode); break;
      case "stdout_equals": passed = result.stdout === assertion.value; actualPreview = result.stdout.slice(0, 300); break;
      case "stdout_contains": passed = result.stdout.includes(assertion.value); actualPreview = result.stdout.slice(0, 300); break;
      case "stderr_equals": passed = result.stderr === assertion.value; actualPreview = result.stderr.slice(0, 300); break;
      case "stderr_contains": passed = result.stderr.includes(assertion.value); actualPreview = result.stderr.slice(0, 300); break;
    }
    return { type: assertion.type, expected: assertion.value, passed, actualPreview };
  });
  const expectedExit = assertions.find(item => item.type === "exit_code");
  const expectedExitCode = expectedExit ? expectedExit.value : 0;
  const completeOutput = !result.stdoutTruncated && !result.stderrTruncated;
  const processSucceeded = Number.isInteger(result.exitCode) &&
    result.exitCode === expectedExitCode && !result.timedOut && !result.cancelled &&
    !result.signal && completeOutput;
  const behaviorAssertions = assertions.filter(item => item.type !== "exit_code");
  const oracleBound = acceptanceOracle !== null && acceptanceOracle.completeSelection === true &&
    acceptanceOracle.selectedAssertions.length === assertions.length && assertions.length > 0;
  const acceptanceVerified = assertions.length > 0 && behaviorAssertions.length > 0 && oracleBound &&
    processSucceeded && checks.every(item => item.passed);
  const reason = assertions.length === 0
    ? "No expected-behavior assertions were supplied; process exit status alone is not application acceptance."
    : !oracleBound
      ? "No matching pre-implementation application oracle was bound to these checks; matching output is diagnostic only."
      : !processSucceeded && result.timedOut
      ? "The application scenario timed out; matching partial output is not a completed behavior pass."
      : !processSucceeded && result.cancelled
        ? "The application scenario was cancelled; matching partial output is not a completed behavior pass."
        : !processSucceeded && result.signal
          ? "The application process terminated by signal; expected output is not a completed behavior pass."
          : !processSucceeded && !completeOutput
            ? "Captured output was truncated, so expected-behavior assertions cannot be accepted."
            : !processSucceeded
              ? "The application process did not complete with its expected exit code."
              : behaviorAssertions.length === 0
                ? "Exit-code assertions alone do not verify application behavior."
                : checks.some(item => !item.passed)
                  ? "One or more expected-behavior assertions failed."
                  : null;
  return {
    assertionResults: checks, processSucceeded, acceptanceVerified, reason,
    acceptanceOracleDigest: oracleBound ? acceptanceOracle.digest : acceptanceOracle?.digest || null,
    acceptanceSelectionDigest: acceptanceOracle?.selectionDigest || null,
    selectedAssertionIds: acceptanceOracle ? [...acceptanceOracle.selectedAssertionIds] : [],
    completeOracleSelection: acceptanceOracle?.completeSelection === true
  };
}
function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function shouldSkipFile(name) {
  const lower = name.toLowerCase();
  return lower.startsWith(".env") || EXCLUDED_FILES.has(lower) ||
    SECRET_NAME.test(name) || SECRET_EXTENSION.test(name) ||
    lower === ".ds_store" || lower === "thumbs.db";
}

function assertSameFileIdentity(expected, actual, filename) {
  if (!expected || !actual || typeof expected.dev !== "bigint" || typeof expected.ino !== "bigint" ||
      typeof actual.dev !== "bigint" || typeof actual.ino !== "bigint" ||
      expected.ino === 0n || actual.ino === 0n) {
    throw new Error("Snapshot cannot prove a stable file identity on this filesystem: " + filename);
  }
  if (expected.dev !== actual.dev || expected.ino !== actual.ino) {
    throw new Error("Snapshot file identity changed while opening or copying: " + filename);
  }
}

async function readHandleBounded(handle, maxBytes, filename) {
  const chunks = [];
  let total = 0;
  while (true) {
    const remaining = maxBytes - total;
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, remaining + 1)));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) throw new Error("Snapshot file grew beyond the per-file limit while reading: " + filename);
    chunks.push(buffer.subarray(0, bytesRead));
  }
  return Buffer.concat(chunks, total);
}

async function makeDirectoriesReadOnly(directory, signal) {
  throwIfAborted(signal);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    throwIfAborted(signal);
    if (entry.isDirectory()) await makeDirectoriesReadOnly(path.join(directory, entry.name), signal);
  }
  throwIfAborted(signal);
  await fs.chmod(directory, 0o555);
}

function validateProposedPath(relativePath) {
  if (typeof relativePath !== "string" || !relativePath.trim() || relativePath.length > 1024 ||
      relativePath.includes(String.fromCharCode(0)) || path.posix.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) {
    throw new Error("Proposed application paths must be non-empty relative paths.");
  }
  const segments = relativePath.split(/[\\/]/);
  const windowsReserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
  if (segments.length > 16 || segments.some(segment => !segment || segment === "." || segment === ".." || segment.includes(":") ||
      segment.endsWith(".") || segment.endsWith(" ") || windowsReserved.test(segment) ||
      segment.startsWith(".") || EXCLUDED_DIRECTORIES.has(segment.toLowerCase()) ||
      SECRET_NAME.test(segment) || SECRET_EXTENSION.test(segment) || EXCLUDED_FILES.has(segment.toLowerCase()))) {
    throw new Error("Proposed application path contains a hidden, sensitive or unsafe path segment.");
  }
  return segments;
}

async function applyProposedFiles(destination, proposedFiles, manifest, summary, limits = LIMITS) {
  if (proposedFiles === undefined) return [];
  if (!Array.isArray(proposedFiles) || proposedFiles.length > 8) {
    throw new Error("At most eight staged application files can be included in one sandbox scenario.");
  }

  // Preflight every overlay before the first staged write.
  const prepared = [];
  const seen = new Set();
  let totalBytes = 0;
  let newFiles = 0;
  for (const change of proposedFiles) {
    if (!change || typeof change !== "object" || typeof change.content !== "string") {
      throw new Error("Each staged application file needs a relative path and text content.");
    }
    const segments = validateProposedPath(change.path);
    const canonicalPath = segments.join("/");
    const key = canonicalPath.toLowerCase();
    if (seen.has(key)) {
      throw new Error("Staged application paths contain duplicate or aliased overlays: " + canonicalPath);
    }
    seen.add(key);
    const existing = manifest.get(key);
    if (existing && existing.path !== canonicalPath) {
      throw new Error("Staged application path collides with an existing case-insensitive snapshot path: " + existing.path);
    }
    if (!existing) newFiles += 1;
    const bytes = Buffer.byteLength(change.content, "utf8");
    totalBytes += bytes;
    if (bytes > 120000 || totalBytes > 480000) {
      throw new Error("Staged application content exceeds its bounded snapshot limit.");
    }
    prepared.push({ change, segments, canonicalPath });
  }
  if (manifest.size + newFiles > limits.maxFiles) {
    throw new Error("Final application snapshot including staged files exceeds the file-count limit.");
  }

  const applied = [];
  for (const { change, segments, canonicalPath } of prepared) {
    const target = path.resolve(destination, ...segments);
    if (!isInside(destination, target)) throw new Error("Staged application path escaped the container snapshot.");
    let parent = destination;
    for (const segment of segments.slice(0, -1)) {
      parent = path.join(parent, segment);
      try {
        const info = await fs.lstat(parent);
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Staged application parent is not a regular directory.");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        if (summary.directories + 1 > limits.maxDirectories) {
          throw new Error("Application snapshot including staged directories exceeds the directory limit.");
        }
        await fs.mkdir(parent, { mode: 0o700 });
        summary.directories += 1;
      }
    }
    let exists = false;
    try {
      const info = await fs.lstat(target);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Staged application target is not a regular file.");
      exists = true;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    if (exists) {
      await fs.chmod(target, 0o600);
      await fs.writeFile(target, change.content, { flag: "w", mode: 0o444 });
      await fs.chmod(target, 0o444);
    } else {
      await fs.writeFile(target, change.content, { flag: "wx", mode: 0o444 });
    }
    applied.push(canonicalPath);
  }
  return applied;
}

async function makeDirectoriesWritable(directory) {
  let entries = [];
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  for (const entry of entries) {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) await makeDirectoriesWritable(child);
    else if (entry.isFile()) await fs.chmod(child, 0o600);
  }
  await fs.chmod(directory, 0o700);
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const reason = signal.reason;
  throw reason instanceof Error ? reason : new Error("Application snapshot was cancelled.");
}

async function createSanitizedSnapshot(root, destination, limits = LIMITS, proposedFiles = [], signal, openFile = fs.open) {
  throwIfAborted(signal);
  const realRoot = await fs.realpath(root);
  if (!(await fs.stat(realRoot)).isDirectory()) throw new Error("The selected application workspace must be a directory.");
  const summary = { files: 0, directories: 0, bytes: 0, skippedSymlinks: 0, skippedHardlinks: 0, skippedSensitive: 0, skippedSpecial: 0 };
  const manifest = new Map();
  const pending = [{ source: realRoot, target: destination }];
  const recordFile = (relative, bytes, mode = 0o444) => {
    const name = relative.split(/[\\/]/).join("/");
    const key = name.toLowerCase();
    const previous = manifest.get(key);
    if (previous && previous.path !== name) throw new Error("Snapshot paths collide on case-insensitive filesystems: " + previous.path + " and " + name);
    manifest.set(key, {
      path: name,
      mode: mode & 0o777,
      bytes: bytes.length,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex")
    });
  };
  await fs.mkdir(destination, { recursive: true, mode: 0o700 });
  while (pending.length) {
    throwIfAborted(signal);
    const current = pending.pop();
    const currentReal = await fs.realpath(current.source);
    if (!isInside(realRoot, currentReal)) throw new Error("Snapshot traversal escaped the selected workspace.");
    const entries = await fs.readdir(currentReal, { withFileTypes: true });
    for (const entry of entries) {
      throwIfAborted(signal);
      const name = entry.name;
      if (!name || name === "." || name === "..") continue;
      if (name.startsWith(".") && name.toLowerCase() !== ".next") { summary.skippedSensitive += 1; continue; }
      if (EXCLUDED_DIRECTORIES.has(name.toLowerCase()) || SECRET_NAME.test(name) || SECRET_EXTENSION.test(name)) { summary.skippedSensitive += 1; continue; }
      const source = path.join(currentReal, name), target = path.join(current.target, name);
      const metadata = await fs.lstat(source);
      if (metadata.isSymbolicLink()) { summary.skippedSymlinks += 1; continue; }
      if (metadata.isDirectory()) {
        summary.directories += 1;
        if (summary.directories > limits.maxDirectories) throw new Error("Application snapshot exceeds the " + limits.maxDirectories + " directory limit.");
        await fs.mkdir(target, { recursive: true, mode: 0o700 });
        pending.push({ source, target });
        continue;
      }
      if (!metadata.isFile()) { summary.skippedSpecial += 1; continue; }
      if (shouldSkipFile(name)) { summary.skippedSensitive += 1; continue; }
      if (metadata.size > limits.maxFileBytes) throw new Error("Snapshot file exceeds the per-file limit: " + name);
      if (summary.files + 1 > limits.maxFiles || summary.bytes + metadata.size > limits.maxSnapshotBytes) throw new Error("Application snapshot exceeds the configured file-count or total-size limit.");
      const realFile = await fs.realpath(source);
      if (!isInside(realRoot, realFile)) throw new Error("Snapshot file resolved outside the selected workspace.");
      const noFollow = typeof fsSync.constants.O_NOFOLLOW === "number" ? fsSync.constants.O_NOFOLLOW : 0;
      const pathIdentity = await fs.lstat(source, { bigint: true });
      if (!pathIdentity.isFile() || pathIdentity.isSymbolicLink()) throw new Error("Snapshot path changed to a non-regular file before opening: " + name);
      const handle = await openFile(source, fsSync.constants.O_RDONLY | noFollow);
      try {
        const openedIdentity = await handle.stat({ bigint: true });
        assertSameFileIdentity(pathIdentity, openedIdentity, name);
        const pathAfterOpen = await fs.lstat(source, { bigint: true });
        if (!pathAfterOpen.isFile() || pathAfterOpen.isSymbolicLink()) throw new Error("Snapshot path became a link or non-file while opening: " + name);
        assertSameFileIdentity(openedIdentity, pathAfterOpen, name);

        const opened = await handle.stat();
        if (!opened.isFile() || opened.size > limits.maxFileBytes) throw new Error("Snapshot encountered an invalid or oversized file: " + name);
        if (opened.size !== metadata.size || opened.mtimeMs !== metadata.mtimeMs ||
            opened.nlink !== metadata.nlink || opened.mode !== metadata.mode) {
          throw new Error("Snapshot file changed between path inspection and opening: " + name);
        }
        if (Number.isInteger(opened.nlink) && opened.nlink > 1) { summary.skippedHardlinks += 1; continue; }
        throwIfAborted(signal);
        const bytes = await readHandleBounded(handle, limits.maxFileBytes, name);
        throwIfAborted(signal);
        if (summary.bytes + bytes.length > limits.maxSnapshotBytes) throw new Error("Application snapshot exceeds its total-size limit.");
        const afterRead = await handle.stat();
        const afterReadIdentity = await handle.stat({ bigint: true });
        assertSameFileIdentity(openedIdentity, afterReadIdentity, name);
        if (afterRead.size !== opened.size || afterRead.mtimeMs !== opened.mtimeMs ||
            afterRead.ctimeMs !== opened.ctimeMs || afterRead.nlink !== opened.nlink) {
          throw new Error("Snapshot file changed while being copied: " + name);
        }
        await fs.writeFile(target, bytes, { flag: "wx", mode: opened.mode & 0o111 ? 0o555 : 0o444 });
        const copiedStat = await fs.stat(target);
        recordFile(path.relative(realRoot, source), bytes, copiedStat.mode);
        summary.files += 1;
        summary.bytes += bytes.length;
      } finally { await handle.close(); }
    }
  }
  const stagedFiles = await applyProposedFiles(destination, proposedFiles, manifest, summary, limits);
  for (const relative of stagedFiles) {
    const target = path.resolve(destination, ...relative.split("/"));
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Staged snapshot target changed before manifesting.");
    const bytes = await fs.readFile(target);
    if (bytes.length > 120000) throw new Error("Staged snapshot file exceeds its verified size limit.");
    const finalInfo = await fs.stat(target);
    recordFile(relative, bytes, finalInfo.mode);
  }
  const manifestEntries = [...manifest.values()].sort((x,y) => x.path.localeCompare(y.path));
  const totalBytes = manifestEntries.reduce((sum,item) => sum + item.bytes, 0);
  if (manifestEntries.length > limits.maxFiles || totalBytes > limits.maxSnapshotBytes) throw new Error("Final snapshot including staged files exceeds its limits.");
  summary.files = manifestEntries.length;
  summary.bytes = totalBytes;
  const digest = crypto.createHash("sha256").update(JSON.stringify(manifestEntries)).digest("hex");
  throwIfAborted(signal);
  await makeDirectoriesReadOnly(destination, signal);
  return { ...summary, proposedFiles: stagedFiles, digest, manifest: manifestEntries };
}

function captureProcess(spawnImpl, program, args, options = {}) {
  const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 10000;
  const maxOutputBytes = Number.isInteger(options.maxOutputBytes) ? options.maxOutputBytes : 32768;
  const signal = options.signal;
  if (signal?.aborted) return Promise.resolve({ exitCode: null, timedOut: false, cancelled: true, stdout: "", stderr: "" });
  return new Promise((resolve, reject) => {
    const stdout = [], stderr = [];
    let stdoutBytes = 0, stderrBytes = 0, stdoutTruncated = false, stderrTruncated = false;
    let timedOut = false, cancelled = false, settled = false, terminating = false, child, timer, killTimer, hardTimer;
    const append = (chunks, buffer, isStdout) => {
      const current = isStdout ? stdoutBytes : stderrBytes;
      const remaining = Math.max(0, maxOutputBytes - current);
      if (remaining) {
        const piece = buffer.subarray(0, remaining);
        chunks.push(piece);
        if (isStdout) stdoutBytes += piece.length; else stderrBytes += piece.length;
      }
      if (buffer.length > remaining) {
        if (isStdout) stdoutTruncated = true; else stderrTruncated = true;
      }
    };
    const terminate = () => {
      if (terminating || settled) return;
      terminating = true;
      try { child?.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => { try { child?.kill("SIGKILL"); } catch {} }, 1000);
      hardTimer = setTimeout(() => { void finish(new Error("Child process did not exit after forced termination.")); }, 5000);
    };
    const abort = () => { cancelled = true; terminate(); };
    const finish = (error, code, closeSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(killTimer); clearTimeout(hardTimer);
      signal?.removeEventListener("abort", abort);
      if (error) return reject(error);
      resolve({
        exitCode: Number.isInteger(code) ? code : null, signal: closeSignal || null,
        timedOut, cancelled,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdoutTruncated, stderrTruncated
      });
    };
    try { child = spawnImpl(program, args, { cwd: options.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], ...(options.env ? { env: options.env } : {}) }); }
    catch (error) { finish(error); return; }
    child.stdout?.on("data", chunk => append(stdout, Buffer.from(chunk), true));
    child.stderr?.on("data", chunk => append(stderr, Buffer.from(chunk), false));
    child.once("error", error => finish(error));
    child.once("close", (code, closeSignal) => finish(null, code, closeSignal));
    timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    try { child.stdin?.end(options.stdin === undefined ? undefined : options.stdin); } catch { try { child.stdin?.end(); } catch {} }
  });
}

async function runCheckedDocker(spawnImpl, args, options = {}) {
  const result = await captureProcess(spawnImpl, "docker", args, options);
  if (result.cancelled) throw new Error("Docker setup was cancelled.");
  if (result.timedOut) throw new Error("Docker setup command timed out.");
  if (result.exitCode !== 0) {
    const detail = (result.stderr || result.stdout).trim().slice(0, 1500);
    throw new Error("Docker command failed (" + String(result.exitCode) + "): " + (detail || "no diagnostic output"));
  }
  return result.stdout.trim();
}

function buildDockerRunArgs({ image, snapshot, containerName, cidfile, program, args }) {
  return [
    "run", "--rm", "--interactive", "--init", "--pull=never",
    "--name", containerName, "--cidfile", cidfile,
    "--network=none", "--read-only", "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--pids-limit=64", "--memory=512m", "--memory-swap=512m", "--cpus=1",
    "--ulimit=nofile=128:128",
    "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m",
    "--env", "HOME=/tmp", "--env", "TMPDIR=/tmp",
    "--workdir", "/workspace", "--user", "65532:65532",
    "--mount", "type=bind,source=" + snapshot + ",target=/workspace,readonly",
    "--entrypoint", program, image, ...args
  ];
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

class SandboxRunner {
  constructor({ image = process.env.LOCALCODER_SANDBOX_IMAGE, spawnImpl = spawn, limits = LIMITS, dockerHost = process.env.DOCKER_HOST, dockerContext = process.env.DOCKER_CONTEXT } = {}) {
    this.image = image;
    this.spawnImpl = spawnImpl;
    this.dockerHost = dockerHost;
    this.dockerContext = dockerContext;
    this.limits = { ...LIMITS, ...limits };
  }

  dockerEnvironment() {
    const env = { ...process.env };
    delete env.DOCKER_CONTEXT;
    delete env.DOCKER_HOST;
    return env;
  }

  pinnedDockerArgs(args, endpoint) {
    if (!validateLocalDockerEndpoint(endpoint)) throw new Error("A verified local Docker endpoint is required for every Docker command.");
    return ["--host", endpoint, ...args];
  }

  async runDocker(args, { endpoint, ...options } = {}) {
    return runCheckedDocker(this.spawnImpl, this.pinnedDockerArgs(args, endpoint), { ...options, env: this.dockerEnvironment() });
  }

  async inspectDocker(signal, configuration = {}) {
    const { dockerHost = this.dockerHost, dockerContext = this.dockerContext } = configuration;
    let endpoint = null;
    if (typeof dockerContext === "string" && dockerContext.trim()) {
      // Docker documents DOCKER_CONTEXT as taking precedence over DOCKER_HOST.
      const rawContext = await runCheckedDocker(this.spawnImpl, ["context", "inspect", dockerContext], { timeoutMs: 10000, signal });
      let contexts;
      try { contexts = JSON.parse(rawContext); } catch { throw new Error("Docker returned an invalid context description."); }
      endpoint = Array.isArray(contexts) ? contexts[0]?.Endpoints?.docker?.Host : null;
    } else if (typeof dockerHost === "string" && dockerHost.trim()) {
      endpoint = dockerHost;
    } else {
      const rawContext = await runCheckedDocker(this.spawnImpl, ["context", "inspect"], { timeoutMs: 10000, signal });
      let contexts;
      try { contexts = JSON.parse(rawContext); } catch { throw new Error("Docker returned an invalid context description."); }
      endpoint = Array.isArray(contexts) ? contexts[0]?.Endpoints?.docker?.Host : null;
    }
    if (!validateLocalDockerEndpoint(endpoint)) {
      throw new Error("LocalCoder application isolation requires the active Docker endpoint to be local (Unix socket, Windows named pipe, or loopback TCP). Remote Docker contexts are not supported.");
    }
    const verifiedEndpoint = endpoint.trim();
    const osType = await this.runDocker(["info", "--format", "{{.OSType}}"], { timeoutMs: 10000, signal, endpoint: verifiedEndpoint });
    if (osType.toLowerCase() !== "linux") throw new Error("LocalCoder application isolation requires a Linux-container Docker engine. No host-execution fallback is available.");
    return verifiedEndpoint;
  }
  async inspectImage(image, signal, endpoint) {
    const raw = await this.runDocker(["image", "inspect", "--format", "{{json .RepoDigests}}", image], { timeoutMs: 10000, signal, endpoint });
    let digests;
    try { digests = JSON.parse(raw); } catch { throw new Error("Docker returned an invalid local image digest list."); }
    if (!Array.isArray(digests) || !digests.includes(image)) throw new Error("The exact digest-pinned sandbox image is not present locally. LocalCoder will not pull images automatically.");

    const rawVolumes = await this.runDocker(["image", "inspect", "--format", "{{json .Config.Volumes}}", image], { timeoutMs: 10000, signal, endpoint });
    let declaredVolumes;
    try { declaredVolumes = JSON.parse(rawVolumes || "null"); }
    catch { throw new Error("Docker returned invalid declared-volume metadata for the sandbox image."); }
    if (declaredVolumes && (typeof declaredVolumes !== "object" || Array.isArray(declaredVolumes) || Object.keys(declaredVolumes).length > 0)) {
      throw new Error("The sandbox image declares writable Docker volumes. LocalCoder requires an image without declared volumes so application writes remain inside explicitly bounded container paths.");
    }
  }

  async stopContainer(containerName, endpoint) {
    try { await this.runDocker(["rm", "--force", containerName], { timeoutMs: 5000, endpoint }); }
    catch { /* --rm may already have removed it. */ }
    const remaining = await this.runDocker(["ps", "-a", "--filter", "name=^/" + containerName + "$", "--format", "{{.Names}}"], { timeoutMs: 5000, endpoint });
    if (remaining.split(/\r?\n/).some(name => name.trim() === containerName)) throw new Error("Docker still reports the application container after forced removal.");
    return { removed: true, verifiedAbsent: true };
  }

  async runContainer({ dockerArgs, containerName, cidfile, inputs, timeoutMs, signal, endpoint }) {
    return new Promise((resolve, reject) => {
      const stdout = [], stderr = [];
      let stdoutBytes = 0, stderrBytes = 0, stdoutTruncated = false, stderrTruncated = false;
      let timedOut = false, cancelled = false, settled = false, terminationRequested = false, inputError = null, child, timer, killTimer, hardTimer, stopPromise;
      const inputTimers = [];
      const clearInputs = () => { for (const timerId of inputTimers) clearTimeout(timerId); inputTimers.length = 0; };
      const stop = () => {
        if (!stopPromise) stopPromise = this.stopContainer(containerName, endpoint).catch(() => {});
        return stopPromise;
      };
      const requestTermination = () => {
        if (terminationRequested || settled) return;
        terminationRequested = true;
        clearInputs();
        void stop();
        killTimer = setTimeout(() => { try { child?.kill("SIGTERM"); } catch {} }, 5500);
        hardTimer = setTimeout(() => {
          try { child?.kill("SIGKILL"); } catch {}
          setTimeout(() => { void finish(new Error("Docker CLI did not exit after forced termination.")); }, 1000);
        }, 7000);
      };
      const endForLimit = () => requestTermination();
      const append = (chunks, chunk, isStdout) => {
        const buffer = Buffer.from(chunk);
        const current = isStdout ? stdoutBytes : stderrBytes;
        const remaining = Math.max(0, this.limits.maxOutputBytes - current);
        if (remaining > 0) {
          const piece = buffer.subarray(0, remaining);
          chunks.push(piece);
          if (isStdout) stdoutBytes += piece.length; else stderrBytes += piece.length;
        }
        if (buffer.length > remaining) {
          if (isStdout) stdoutTruncated = true; else stderrTruncated = true;
          endForLimit();
        }
      };
      const abort = () => {
        cancelled = true;
        requestTermination();
      };
      const finish = async (error, code, closeSignal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); clearTimeout(killTimer); clearTimeout(hardTimer); clearInputs();
        signal?.removeEventListener("abort", abort);
        try {
          await stop();
          // Repeat cleanup after the Docker CLI exits to cover cancellation during container creation.
          await this.stopContainer(containerName, endpoint);
        } catch (cleanupError) {
          error = new Error("Application container cleanup could not be verified: " + cleanupError.message);
        }
        if (error) return reject(error);
        let containerId = "";
        try { containerId = (await fs.readFile(cidfile, "utf8")).trim(); } catch {}
        if (!/^[a-f0-9]{64}$/i.test(containerId)) {
          return reject(new Error("Docker did not confirm that the application container was created. No host-execution fallback is available. " + Buffer.concat(stderr).toString("utf8").slice(0, 1000)));
        }
        resolve({
          containerId, exitCode: Number.isInteger(code) ? code : null, signal: closeSignal || null,
          timedOut, cancelled,
          stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"),
          stdoutTruncated, stderrTruncated
        });
      };
      try { child = this.spawnImpl("docker", this.pinnedDockerArgs(dockerArgs, endpoint), { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: this.dockerEnvironment() }); }
      catch (error) { reject(error); return; }
      child.stdout?.on("data", chunk => append(stdout, chunk, true));
      child.stdin?.on("error", error => {
        if (settled || inputError) return;
        inputError = new Error("Application stdin stream failed: " + error.message);
        requestTermination();
      });
      child.stderr?.on("data", chunk => append(stderr, chunk, false));
      child.once("error", error => { void finish(error); });
      child.once("close", (code, closeSignal) => { void finish(inputError, code, closeSignal); });
      timer = setTimeout(() => {
        timedOut = true;
        requestTermination();
      }, timeoutMs);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      try {
        if (!inputs.length) child.stdin?.end();
        else inputs.forEach((input, index) => {
          const send = () => {
            if (settled || timedOut || cancelled) return;
            try {
              child.stdin?.write(input.text);
              if (index === inputs.length - 1) child.stdin?.end();
            } catch { try { child.stdin?.end(); } catch {} }
          };
          if (input.delayMs === 0) send();
          else inputTimers.push(setTimeout(send, input.delayMs));
        });
      } catch { try { child.stdin?.end(); } catch {} }
    });
  }

  async run({ root, program, args = [], inputSequence, assertions: rawAssertions, acceptanceOracle = null, proposedFiles = [], timeoutMs = 30000, signal, approve } = {}) {
    if (signal?.aborted) throw new Error("Application execution was cancelled before start.");
    if (typeof approve !== "function") throw new Error("A callable native per-scenario approval callback is required.");
    if (!root) throw new Error("A selected application workspace is required.");
    if (typeof program !== "string" || !PROGRAM_NAME.test(program) || program.startsWith("-")) {
      throw new Error("Application program must be an executable name or absolute container path.");
    }
    if (!Array.isArray(args) || args.length > 64 ||
        args.some(value => typeof value !== "string" || value.includes("\u0000") || value.length > 4096) ||
        args.reduce((sum, value) => sum + Buffer.byteLength(value, "utf8"), 0) > 16384) {
      throw new Error("Application arguments must be at most 64 literal strings totalling no more than 16 KB.");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > this.limits.maxTimeoutMs) {
      throw new Error("Application timeout must be between 1,000 and " + this.limits.maxTimeoutMs + " milliseconds.");
    }
    if (proposedFiles !== undefined && (!Array.isArray(proposedFiles) || proposedFiles.length > 8)) {
      throw new Error("At most eight staged application files can be included in one sandbox scenario.");
    }
    const approvedProgram = program;
    const approvedArgs = Object.freeze([...args]);
    const approvedFiles = Object.freeze((proposedFiles || []).map(change => {
      if (!change || typeof change !== "object" || typeof change.path !== "string" || typeof change.content !== "string") {
        throw new Error("Each staged application file needs a relative path and text content.");
      }
      return Object.freeze({ path: change.path, content: change.content });
    }));
    const inputs = deepFreeze(normalizeInputSequence(inputSequence, timeoutMs, this.limits));
    const assertions = deepFreeze(normalizeAssertions(rawAssertions, this.limits));
    const frozenAcceptanceOracle = normalizeAcceptanceOracle(acceptanceOracle, assertions);
    const image = validatePinnedImage(this.image);
    const dockerConfiguration = { dockerHost: this.dockerHost, dockerContext: this.dockerContext };
    const endpoint = await this.inspectDocker(signal, dockerConfiguration);
    await this.inspectImage(image, signal, endpoint);

    const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-sandbox-"));
    const snapshotPath = path.join(temporaryRoot, "workspace");
    const cidfile = path.join(temporaryRoot, "container-id");
    try {
      const snapshot = deepFreeze(await createSanitizedSnapshot(root, snapshotPath, this.limits, approvedFiles, signal));
      const approvalDetails = deepFreeze({
        image, program: approvedProgram, args: approvedArgs, timeoutMs,
        inputSequence: inputs,
        inputBytes: inputs.reduce((sum,item) => sum + Buffer.byteLength(item.text, "utf8"), 0),
        inputDigest: crypto.createHash("sha256").update(JSON.stringify(inputs)).digest("hex"),
        assertions,
        assertionDigest: crypto.createHash("sha256").update(JSON.stringify(assertions)).digest("hex"),
        acceptanceOracle: frozenAcceptanceOracle,
        snapshot
      });
      throwIfAborted(signal);
      if (await approve(approvalDetails) !== true) throw new Error("The user did not approve this exact application snapshot and scenario.");
      throwIfAborted(signal);
      const containerName = "localcoder-" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
      const dockerArgs = buildDockerRunArgs({ image, snapshot: snapshotPath, containerName, cidfile, program: approvedProgram, args: approvedArgs });
      const started = Date.now();
      const run = await this.runContainer({ dockerArgs, containerName, cidfile, inputs, timeoutMs, signal, endpoint });
      const behavioral = evaluateAssertions(assertions, run, frozenAcceptanceOracle);
      const processSucceeded = behavioral.processSucceeded;
      return {
        command: [approvedProgram, ...approvedArgs], containerId: run.containerId,
        exitCode: run.exitCode,
        passed: processSucceeded && behavioral.acceptanceVerified,
        processSucceeded,
        acceptanceVerified: behavioral.acceptanceVerified,
        assertionResults: behavioral.assertionResults,
        acceptanceFailure: behavioral.reason,
        acceptanceOracleDigest: behavioral.acceptanceOracleDigest,
        selectedAssertionIds: behavioral.selectedAssertionIds,
        acceptanceSelectionDigest: behavioral.acceptanceSelectionDigest,
        completeOracleSelection: behavioral.completeOracleSelection,
        timedOut: run.timedOut, cancelled: run.cancelled, signal: run.signal,
        elapsedMs: Date.now() - started,
        stdout: run.stdout, stderr: run.stderr,
        stdoutTruncated: run.stdoutTruncated, stderrTruncated: run.stderrTruncated,
        sandboxed: true, isolation: "docker-linux-container", networkDisabled: true, workspaceReadOnly: true,
        image, snapshot
      };
    } finally {
      await makeDirectoriesWritable(snapshotPath);
      await fs.rm(temporaryRoot, { recursive: true, force: true });
    }
  }
}

module.exports = { SandboxRunner, LIMITS, validatePinnedImage, validateLocalDockerEndpoint, validateProposedPath, normalizeInputSequence, normalizeAssertions, evaluateAssertions, normalizeAcceptanceOracle, createSanitizedSnapshot, applyProposedFiles, buildDockerRunArgs, captureProcess, assertSameFileIdentity };
