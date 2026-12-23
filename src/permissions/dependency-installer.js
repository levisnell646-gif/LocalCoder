const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");

const MAX_OUTPUT = 200000;
const DEFAULT_TIMEOUT_MS = 600000;

async function runNpmInstall({ root, platform = process.platform, spawnImpl = spawn, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (typeof root !== "string" || !root.trim()) throw new Error("A project directory is required.");
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > DEFAULT_TIMEOUT_MS) throw new Error("Invalid dependency installation timeout.");
  const cwd = await fs.realpath(path.resolve(root));
  const stat = await fs.stat(cwd);
  if (!stat.isDirectory()) throw new Error("The selected workspace is not a directory.");
  return new Promise((resolve, reject) => {
    // The executable and arguments are fixed; no model/user-provided command string is interpreted.
    const child = spawnImpl("npm", ["install"], {
      cwd, windowsHide: true, shell: platform === "win32", stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    let truncated = false;
    let settled = false;
    const collect = chunk => {
      const value = chunk.toString();
      const remaining = Math.max(0, MAX_OUTPUT - output.length);
      if (value.length > remaining) truncated = true;
      if (remaining > 0) output += value.slice(0, remaining);
    };
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ ...result, output: output + (truncated ? "\n[Output truncated]" : "") });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(null, { code: null, timedOut: true });
    }, timeoutMs);
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", error => finish(error));
    child.once("close", code => finish(null, { code, timedOut: false }));
  });
}

module.exports = { runNpmInstall, DEFAULT_TIMEOUT_MS, MAX_OUTPUT };