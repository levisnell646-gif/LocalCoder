"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");

const SCRIPT_FOR = { "npm test": "test", "npm run check": "check" };

// True only when an npm check command has nothing to run in this folder.
async function isMissingScript(root, command) {
  const script = SCRIPT_FOR[command];
  if (!script) return false;
  let text;
  try {
    text = await fs.readFile(path.join(root, "package.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
  const value = JSON.parse(text.replace(/^\uFEFF/, ""))?.scripts?.[script];
  return typeof value !== "string" || !value.trim();
}

module.exports = { isMissingScript };
