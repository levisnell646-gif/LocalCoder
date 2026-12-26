// Run with Electron. Exercise a real renderer termination in a disposable workspace.
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const root = fs.mkdtempSync(path.join(__dirname, "..", ".recovery-test-"));
const project = path.join(root, "fixture");
fs.mkdirSync(project);
fs.mkdirSync(path.join(root, "profile"));
app.setPath("userData", path.join(root, "profile"));
fs.writeFileSync(path.join(project, "sample.js"), "module.exports = 1;");
process.env.LOCALCODER_E2E = "1";
process.env.LOCALCODER_E2E_WORKSPACES = JSON.stringify([project, null]);
require("../src/main.js");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function verify() {
  await app.whenReady();
  const page = BrowserWindow.getAllWindows()[0].webContents;
  const waitTree = async () => {
    for (let i = 0; i < 60; i++) {
      if (await page.executeJavaScript('document.getElementById("file-tree")?.textContent.includes("sample.js")')) return;
      await delay(100);
    }
    throw Error("Missing file tree");
  };
  await page.executeJavaScript('document.getElementById("welcome-open").click()');
  await waitTree();
  const loaded = new Promise(resolve => page.once("did-finish-load", resolve));
  const pid = page.getOSProcessId();
  page.forcefullyCrashRenderer();
  await loaded;
  assert.notEqual(page.getOSProcessId(), pid);
  await waitTree();
  await delay(2000);
  assert.equal(await page.executeJavaScript('document.getElementById("workspace-name").textContent'), "fixture");
  const fallback = new Promise(resolve => page.once("did-finish-load", resolve));
  page.forcefullyCrashRenderer();
  await fallback;
  assert.equal(await page.executeJavaScript('!document.getElementById("welcome").hidden && !document.getElementById("welcome-open").disabled && location.search.includes("safeWelcome=1")'), true);
  console.log("PASS: second failure returned to welcome");
  console.log("PASS: new renderer restored the selected workspace and file tree");
}
setTimeout(() => app.exit(2), 25000);
verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
