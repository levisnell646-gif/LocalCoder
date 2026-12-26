const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const port = 9321 + Math.floor(Math.random() * 500);
const logs = [];
const errors = [];
const workspaces = [];
let child;
let socket;
let userDataDirectory;
let nextId = 1;
const pending = new Map();

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function json(url) { const response = await fetch(url); if (!response.ok) throw new Error(`${url}: ${response.status}`); return response.json(); }
async function cdp(method, params = {}) {
  const id = nextId++;
  const response = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  socket.send(JSON.stringify({ id, method, params }));
  const result = await response;
  if (result.error) throw new Error(result.error.message);
  return result.result;
}
function failIfDead() {
  if (child.exitCode !== null) throw new Error(`Electron exited with ${child.exitCode}\n${logs.join("").slice(-8000)}`);
  if (errors.length) throw new Error(`Renderer exceptions: ${errors.join("\n")}`);
}

function pickerProcessIds() {
  const matches = [...logs.join("").matchAll(/workspace-picker-child-started\s+\{"pid":(\d+)\}/g)];
  return matches.map(match => Number(match[1]));
}

async function waitForNativePickerProcessId(previousCount) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    failIfDead();
    const matches = pickerProcessIds();
    if (matches.length > previousCount) return matches.at(-1);
    await delay(50);
  }
  throw new Error("Native picker subprocess did not start after the application requested it.");
}

function cancelForegroundWindowsDialog(pickerPid) {
  const script = String.raw`
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LocalCoderDialogProbe {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder text, int count);
}
"@
$pickerPid = ${Number(pickerPid)}
$deadline = [DateTime]::UtcNow.AddSeconds(10)
while ([DateTime]::UtcNow -lt $deadline) {
  $process = Get-Process -Id $pickerPid -ErrorAction SilentlyContinue
  if ($null -eq $process) { throw "Native picker process exited before the dialog was handled." }
  $hwnd = [IntPtr]$process.MainWindowHandle
  $className = [System.Text.StringBuilder]::new(128)
  if ($hwnd -ne [IntPtr]::Zero) { [void][LocalCoderDialogProbe]::GetClassName($hwnd, $className, $className.Capacity) }
  if ($className.ToString() -eq "#32770") {
    [void][LocalCoderDialogProbe]::PostMessage($hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
    Write-Output "LOCALCODER_NATIVE_DIALOG_CANCELLED"
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
throw "The native picker process did not expose a standard folder dialog window."
exit 2
`;
  return spawnSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 15000, windowsHide: true });
}

function selectForegroundWindowsFolder(pickerPid) {
  const script = String.raw`
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LocalCoderSelectionProbe {
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
}
"@
$pickerPid = ${Number(pickerPid)}
$deadline = [DateTime]::UtcNow.AddSeconds(10)
while ([DateTime]::UtcNow -lt $deadline) {
  $process = Get-Process -Id $pickerPid -ErrorAction SilentlyContinue
  if ($null -eq $process) { throw "Native picker process exited before the dialog was handled." }
  $hwnd = [IntPtr]$process.MainWindowHandle
  $className = [System.Text.StringBuilder]::new(128)
  if ($hwnd -ne [IntPtr]::Zero) { [void][LocalCoderSelectionProbe]::GetClassName($hwnd, $className, $className.Capacity) }
  if ($className.ToString() -eq "#32770") {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    $buttons = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
    foreach ($button in $buttons) {
      if ($button.Current.Name -notin @("Select Folder", "Select", "Open")) { continue }
      $invoke = $null
      if ($button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
        $invoke.Invoke()
        Write-Output ("LOCALCODER_NATIVE_DIALOG_SELECTED:" + $button.Current.Name)
        exit 0
      }
    }
    [void][LocalCoderSelectionProbe]::PostMessage($hwnd, 0x0111, [IntPtr]1, [IntPtr]::Zero)
    Write-Output "LOCALCODER_NATIVE_DIALOG_SELECTED:IDOK"
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
throw "The native folder dialog did not become the foreground window."
`;
  return spawnSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 15000, windowsHide: true });
}

async function main() {
  userDataDirectory = await fs.mkdtemp(path.join(root, ".localcoder-e2e-data-"));
  for (const label of ["populated-a", "empty-b"]) {
    const dir = await fs.mkdtemp(path.join(root, `.localcoder-e2e-${label}-`));
    workspaces.push(dir);
    if (label === "populated-a") await fs.writeFile(path.join(dir, "hello.js"), "module.exports = 42;\n");
  }
  const nativePickerSentinel = "__LOCALCODER_E2E_NATIVE_DIALOG__";
  const env = { ...process.env, LOCALCODER_E2E: "1", LOCALCODER_E2E_NATIVE_PICK_PATH: workspaces[0],
    LOCALCODER_E2E_WORKSPACES: JSON.stringify([workspaces[0], null, nativePickerSentinel, workspaces[1], nativePickerSentinel]) };
  child = spawn(path.join(root, "node_modules", "electron", "dist", "electron.exe"),
    [root, `--remote-debugging-port=${port}`, "--user-data-dir=" + userDataDirectory],
    { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", x => logs.push(x.toString()));
  child.stderr.on("data", x => { const line = x.toString(); logs.push(line); if (/uncaught|render-process-gone|renderer-process-gone|error/i.test(line)) errors.push(line.trim()); });
  child.on("exit", (code, signal) => { if (code !== 0) errors.push(`Electron exited: ${code}/${signal}`); });
  const until = Date.now() + 30000;
  let page;
  while (Date.now() < until) {
    failIfDead();
    try { page = (await json(`http://127.0.0.1:${port}/json`)).find(x => x.type === "page" && x.webSocketDebuggerUrl); if (page) break; } catch {}
    await delay(200);
  }
  assert.ok(page, "Electron did not expose a renderer debugging target");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = event => { const msg = JSON.parse(event.data); if (msg.id) { const p = pending.get(msg.id); if (p) { pending.delete(msg.id); p.resolve(msg); } } else if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.text); };
  await cdp("Runtime.enable"); await cdp("Page.enable");
  const evaluate = async expression => (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  const chooseButtonDisabled = () => evaluate('document.getElementById("choose-workspace").disabled');
  const triggerWorkspacePicker = async () => {
    const before = await evaluate('({disabled:document.getElementById("choose-workspace").disabled, ready:document.readyState})');
    if (before.disabled) throw new Error("Workspace picker was still disabled before a new selection.");
    const chooseCount = (logs.join("").match(/workspace-choose-entered/g) || []).length;
    await evaluate('document.getElementById("choose-workspace").click()');
    const until = Date.now() + 3000;
    while (Date.now() < until) {
      failIfDead();
      if (await chooseButtonDisabled() || (logs.join("").match(/workspace-choose-entered/g) || []).length > chooseCount) return;
      await delay(50);
    }
    const after = await evaluate('({disabled:document.getElementById("choose-workspace").disabled, name:document.getElementById("workspace-name").textContent})');
    throw new Error("Workspace picker did not enter its single-flight state: " + JSON.stringify({ before, after, logs: logs.join("").slice(-2500) }));
  };
  const waitForWorkspacePickerIdle = async (timeoutMs = 10000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      failIfDead();
      if (!(await chooseButtonDisabled())) return;
      await delay(50);
    }
    throw new Error("Workspace picker did not finish before the timeout.");
  };
  await cdp("Page.bringToFront");
  const readyAt = Date.now() + 15000;
  while (Date.now() < readyAt && !(await evaluate('document.readyState === "complete" && !!window.localcoder'))) await delay(100);
  assert.equal(await evaluate('document.readyState === "complete" && !!window.localcoder'), true, "renderer/preload did not become ready");
  await evaluate('document.getElementById("welcome-open").click()');
  const healthSeconds = (process.env.LOCALCODER_E2E_HEALTH_SECONDS || "1,5,15,30,60").split(",").map(Number);
  assert.ok(healthSeconds.length && healthSeconds.every(seconds => Number.isInteger(seconds) && seconds > 0), "health checkpoint values must be positive integers");
  for (const seconds of healthSeconds) {
    await delay(seconds === 1 ? 1000 : (seconds - (globalThis.lastCheck || 1)) * 1000);
    globalThis.lastCheck = seconds;
    failIfDead();
    const state = await evaluate('({ready:document.readyState, name:document.getElementById("workspace-name").textContent, tree:document.getElementById("file-tree").textContent, ping:typeof window.localcoder.listWorkspace === "function"})');
    assert.equal(state.ready, "complete"); assert.equal(state.name, path.basename(workspaces[0])); assert.equal(state.ping, true);
    console.log(`renderer health ${seconds}s: ${JSON.stringify(state)}`);
  }
  await triggerWorkspacePicker();
  await waitForWorkspacePickerIdle();
  let state = await evaluate('({name:document.getElementById("workspace-name").textContent, tree:document.getElementById("file-tree").textContent})');
  assert.equal(state.name, path.basename(workspaces[0]), "cancelled selection must retain current workspace");
  const pickerProcessesBeforeCancel = pickerProcessIds().length;
  await triggerWorkspacePicker();
  const nativeCancel = cancelForegroundWindowsDialog(await waitForNativePickerProcessId(pickerProcessesBeforeCancel));
  assert.equal(nativeCancel.status, 0, `native dialog cancellation failed: ${nativeCancel.stderr || nativeCancel.stdout}\nElectron diagnostics: ${logs.join("").slice(-4000)}`);
  assert.match(nativeCancel.stdout, /LOCALCODER_NATIVE_DIALOG_CANCELLED/);
  await waitForWorkspacePickerIdle();
  const nativeCancelledAt = Date.now() + 5000;
  while (Date.now() < nativeCancelledAt) {
    state = await evaluate('({name:document.getElementById("workspace-name").textContent, tree:document.getElementById("file-tree").textContent})');
    if (state.name === path.basename(workspaces[0])) break;
    await delay(100);
  }
  assert.equal(state.name, path.basename(workspaces[0]), "native dialog cancellation should retain the current workspace");
  failIfDead();
  await triggerWorkspacePicker();
  const switchedAt = Date.now() + 5000;
  while (Date.now() < switchedAt) {
    state = await evaluate('({name:document.getElementById("workspace-name").textContent, tree:document.getElementById("file-tree").textContent})');
    if (state.name === path.basename(workspaces[1])) break;
    await delay(100);
  }
  assert.equal(state.name, path.basename(workspaces[1]), `second workspace should replace the first; diagnostics: ${logs.join("").slice(-4000)}`);
  assert.match(state.tree, /empty/i, "empty workspace should render its empty state");
  failIfDead();
  const pickerProcessesBeforeSelect = pickerProcessIds().length;
  await triggerWorkspacePicker();
  const nativeSelection = selectForegroundWindowsFolder(await waitForNativePickerProcessId(pickerProcessesBeforeSelect));
  assert.equal(nativeSelection.status, 0, `native dialog selection failed: ${nativeSelection.stderr || nativeSelection.stdout}`);
  assert.match(nativeSelection.stdout, /LOCALCODER_NATIVE_DIALOG_SELECTED/);
  await waitForWorkspacePickerIdle();
  state = await evaluate('({name:document.getElementById("workspace-name").textContent, tree:document.getElementById("file-tree").textContent})');
  assert.equal(state.name, path.basename(workspaces[0]), "native folder selection should restore the populated workspace");
  assert.match(state.tree, /hello\.js/, "native folder selection should load the selected workspace tree");
  failIfDead();
  console.log("synthetic cancellation, actual native dialog cancellation and selection, distinct-root switching, and empty-workspace scenarios passed");
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; }).finally(async () => {
  try { socket?.close(); } catch {}
  if (child && child.exitCode === null) {
    const closed = new Promise(resolve => child.once("close", resolve));
    child.kill();
    await Promise.race([closed, delay(3000)]);
  }
  await Promise.all(workspaces.map(dir => fs.rm(dir, { recursive: true, force: true })));
  if (userDataDirectory) await fs.rm(userDataDirectory, { recursive: true, force: true });
});
