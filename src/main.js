const { app, BrowserWindow, ipcMain, dialog } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const { spawn } = require("node:child_process");
const { AgentEngine } = require("./agent/agent-engine");
const { AgentRuntime } = require("./agent/agent-runtime");
const { TaskStore } = require("./agent/task-store");
const { runNpmInstall } = require("./permissions/dependency-installer");
const { FolderPermissionStore, pathsOverlap, resolveCanonicalPath, assertWorkspaceDoesNotOverlapGrants } = require("./permissions/folder-permissions");
const userDataDirectory = app.getPath("userData");
const agentEngine = new AgentEngine({ recoveryDirectory: path.join(userDataDirectory, "recovery") });
const folderPermissions = new FolderPermissionStore(
  path.join(userDataDirectory, "permissions", "authorized-folders.json"),
  { protectedRoots: [userDataDirectory] }
);
let mainWindow;
let workspaceRoot = null;
const activeAgentRuntimes = new Map();

async function runAgentWithProgress(runtime, operation) {
  const sendProgress = event => {
    const taskId = event.task?.id;
    if (taskId) activeAgentRuntimes.set(taskId, runtime);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("agent:progress", {
        type: event.type, taskId: taskId || null, status: event.task?.status || null,
        tool: event.tool || null, iteration: event.iteration || null
      });
    }
  };
  try {
    const result = await operation({ onEvent: sendProgress });
    if (result.task?.id) activeAgentRuntimes.delete(result.task.id);
    return result;
  } catch (error) {
    for (const [id, active] of activeAgentRuntimes) if (active === runtime) activeAgentRuntimes.delete(id);
    throw error;
  }
}

async function approveAgentNetwork(request) {
  const url = typeof request?.url === "string" ? request.url : "an unknown URL";
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Fetch this page"], defaultId: 0, cancelId: 0,
    title: "Approve public web request?",
    message: "Allow LocalCoder to read " + url + "?",
    detail: "This is a read-only HTTPS request. The page is limited to 512 KB of text. Local/private/reserved addresses, nonstandard ports, binary downloads and execution are blocked. Redirects require separate approval."
  });
  return answer.response === 1;
}

async function approveAgentCommand(request) {
  const command = typeof request?.command === "string" ? request.command : "an unknown command";
  const purpose = request?.purpose === "project-script" ? "project script" :
    request?.purpose === "proposal-validation" ? "proposal validation" :
    request?.purpose === "sandbox-execution" ? "sandboxed application" : "test/check command";
  const scriptLines = [];
  if (request?.purpose === "project-script") {
    scriptLines.push("package.json script: " + String(request.scriptBody || "").slice(0, 700));
    if (request.hasPreHook) scriptLines.push("pre" + request.script + ": " + String(request.preScriptBody || "").slice(0, 500));
    if (request.hasPostHook) scriptLines.push("post" + request.script + ": " + String(request.postScriptBody || "").slice(0, 500));
  }
  const scriptDetail = scriptLines.length ? "\n" + scriptLines.join("\n").slice(0, 2200) : "";
  const sandboxInput = request?.purpose === "sandbox-execution" ? (request.inputSequence || []) : [];
  const sandboxInputBytes = sandboxInput.reduce((sum,item) => sum + Buffer.byteLength(String(item?.text || ""), "utf8"), 0);
  const sandboxAssertions = request?.purpose === "sandbox-execution" && Array.isArray(request.assertions) ? request.assertions : [];
  const sandboxOracle = request?.purpose === "sandbox-execution" ? request.acceptanceOracle : null;
  const sandboxSelectedAssertions = Array.isArray(sandboxOracle?.selectedAssertions) ? sandboxOracle.selectedAssertions : [];
  const sandboxDetail = request?.purpose === "sandbox-execution" ? [
    "Executable: " + String(request.program || ""),
    "Arguments: " + JSON.stringify(Array.isArray(request.args) ? request.args : []),
    "Timeout: " + String(request.timeoutMs) + " ms",
    "Pinned image: " + String(request.image || ""),
    "Snapshot SHA-256: " + String(request.snapshot?.digest || "unavailable"),
    "Snapshot: " + String(request.snapshot?.files ?? "?") + " files, " + String(request.snapshot?.bytes ?? "?") + " bytes",
    "Staged files: " + JSON.stringify(Array.isArray(request.snapshot?.proposedFiles) ? request.snapshot.proposedFiles : []),
    "Original user request (oracle source): " + String(sandboxOracle?.originalRequest || "No frozen task oracle").slice(0, 800),
    "Pre-implementation objective SHA-256: " + String(sandboxOracle?.digest || "unavailable"),
    "Selected oracle IDs SHA-256: " + String(sandboxOracle?.selectionDigest || "unavailable"),
    "Complete original-request oracle selected: " + String(sandboxOracle?.completeSelection === true),
    "Selected pre-code checks: " + (sandboxSelectedAssertions.length
      ? JSON.stringify(sandboxSelectedAssertions.map(item => { const criterion = sandboxOracle?.criteria?.find(entry => entry.id === item.criterionId); return { id: item.id, criterionId: item.criterionId, provenance: item.provenance, originalRequestSpan: [item.sourceStart, item.sourceEnd], criterion: criterion?.description || "Criterion description unavailable", verification: criterion?.verification || "Verification method unavailable", type: item.type, value: item.value }; })).slice(0, 1800)
      : "None; this run is diagnostic and cannot claim behavior acceptance."),
    "Expected behavior checks SHA-256: " + String(request.assertionDigest || "unavailable"),
    "Expected behavior checks: " + JSON.stringify(sandboxAssertions).slice(0, 1200),
    "Stdin: " + sandboxInput.length + " step(s), " + sandboxInputBytes + " UTF-8 bytes; SHA-256 " + String(request.inputDigest || "unavailable") + "; " + JSON.stringify(sandboxInput.map(item => ({ delayMs: item.delayMs, text: String(item.text || "").slice(0, 120) }))).slice(0, 900),
    "Approval is bound to the exact snapshot, original task oracle, selected checks, and scenario."
  ].join("\n") : "";
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Run this command"], defaultId: 0, cancelId: 0,
    title: "Approve " + purpose + "?",
    message: "Allow LocalCoder to run " + command + "?",
    detail: request?.purpose === "sandbox-execution" ?
      "This executes inside a local Linux Docker container, not as a host process. It uses the exact pre-pulled digest-pinned image and immutable sanitized workspace snapshot, with network disabled, non-root execution, dropped capabilities, no-new-privileges and bounded resources. Filename-based secret exclusions are best-effort, not a guarantee. Docker is a trusted host service; containers are not VMs. This approval applies only to this exact snapshot and scenario.\\n\\n" + sandboxDetail :
      "This command runs with the permissions of your current operating-system account. Project scripts and tests can read, change or delete accessible files and may use the network. Review the project before approving. LocalCoder will not request administrator access. Approval applies only to this execution." + scriptDetail
  });
  return answer.response === 1;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 680,
    backgroundColor: "#0b0d12", title: "LocalCoder",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  mainWindow.loadFile(path.join(__dirname, "index.html"));
}

function insideWorkspace(candidate) {
  if (!workspaceRoot) throw new Error("Choose a workspace first.");
  const resolved = path.resolve(workspaceRoot, candidate || ".");
  const relative = path.relative(workspaceRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("That path is outside the selected workspace.");
  return resolved;
}

ipcMain.handle("workspace:choose", async () => {
  await fs.mkdir(userDataDirectory, { recursive: true });
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
  if (result.canceled || !result.filePaths[0]) return null;
  const selectedRoot = await fs.realpath(result.filePaths[0]);
  if (pathsOverlap(selectedRoot, await resolveCanonicalPath(userDataDirectory))) {
    throw new Error("LocalCoder private application data cannot be opened as a coding workspace.");
  }
  assertWorkspaceDoesNotOverlapGrants(selectedRoot, await folderPermissions.list());
  workspaceRoot = selectedRoot;
  return { path: workspaceRoot, name: path.basename(workspaceRoot) };
});

ipcMain.handle("workspace:list", async (_event, relativePath = ".") => {
  const directory = insideWorkspace(relativePath);
  const realDirectory = await fs.realpath(directory);
  insideWorkspace(path.relative(workspaceRoot, realDirectory));
  const entries = await fs.readdir(realDirectory, { withFileTypes: true });
  return entries.filter(entry => !["node_modules", ".git", "dist", "build"].includes(entry.name))
    .map(entry => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" }))
    .sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1);
});

ipcMain.handle("workspace:read", async (_event, relativePath) => {
  const file = insideWorkspace(relativePath);
  const realFile = await fs.realpath(file);
  insideWorkspace(path.relative(workspaceRoot, realFile));
  const stat = await fs.stat(realFile);
  if (!stat.isFile() || stat.size > 1_000_000) throw new Error("Only files under 1 MB can be opened in this view.");
  return fs.readFile(realFile, "utf8");
});

ipcMain.handle("ollama:status", async () => {
  try {
    const response = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error("Ollama returned " + response.status);
    const data = await response.json();
    return { connected: true, models: (data.models || []).map(model => model.name) };
  } catch (error) { return { connected: false, models: [], error: error.message }; }
});

ipcMain.handle("ollama:chat", async (_event, payload) => {
  if (!payload || typeof payload.model !== "string" || typeof payload.message !== "string") throw new Error("A model and message are required.");
  const response = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: payload.model, stream: false, messages: [{ role: "user", content: payload.message }] }),
    signal: AbortSignal.timeout(120000)
  });
  if (!response.ok) throw new Error("Ollama request failed: " + response.status);
  const data = await response.json();
  return data.message?.content || "";
});

ipcMain.handle("folders:list", async () => folderPermissions.list());
ipcMain.handle("folders:add", async () => {
  const consent = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Choose folder"], defaultId: 0, cancelId: 0,
    title: "Authorize an additional folder?",
    message: "Allow LocalCoder to access another folder?",
    detail: "The local agent can read supported files in the folder and prepare changes there. Applying changes still requires your approval. The folder path is stored in LocalCoder settings. You can revoke access at any time."
  });
  if (consent.response !== 1) return folderPermissions.list();
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"], title: "Choose a folder to authorize for LocalCoder"
  });
  if (result.canceled || !result.filePaths[0]) return folderPermissions.list();
  return folderPermissions.add(result.filePaths[0], workspaceRoot);
});
ipcMain.handle("folders:revoke", async (_event, id) => {
  const folders = await folderPermissions.list();
  const folder = folders.find(item => item.id === id);
  if (!folder) throw new Error("That folder permission no longer exists.");
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Revoke access"], defaultId: 0, cancelId: 0,
    title: "Revoke folder access?",
    message: "Remove LocalCoder's access to " + folder.name + "?",
    detail: folder.path + "\nNew agent operations will no longer be allowed to access this folder. Proposals waiting for approval will also be blocked."
  });
  if (answer.response !== 1) return folders;
  return folderPermissions.revoke(id);
});

ipcMain.handle("agent:run", async (_event, payload) => {
  if (!workspaceRoot) throw new Error("Choose a workspace first.");
  if (!payload || typeof payload.model !== "string" || typeof payload.request !== "string") throw new Error("A local model and task request are required.");
  const runtime = new AgentRuntime({
    root: workspaceRoot, model: payload.model,
    taskDirectory: path.join(app.getPath("userData"), "tasks"),
    allowTests: payload.allowTests === true, allowNetwork: payload.allowNetwork === true, proposalEngine: agentEngine,
    authorizedRoots: await folderPermissions.list(), authorizedRootsProvider: () => folderPermissions.list(),
    commandApprovalProvider: approveAgentCommand, networkApprovalProvider: approveAgentNetwork
  });
  return runAgentWithProgress(runtime, options => runtime.run(payload.request, options));
});

ipcMain.handle("agent:resume", async (_event, payload) => {
  if (!workspaceRoot) throw new Error("Choose a workspace first.");
  if (!payload || typeof payload.model !== "string" || typeof payload.taskId !== "string") throw new Error("A model and saved task ID are required.");
  const runtime = new AgentRuntime({
    root: workspaceRoot, model: payload.model,
    taskDirectory: path.join(app.getPath("userData"), "tasks"),
    allowTests: payload.allowTests === true, allowNetwork: payload.allowNetwork === true, proposalEngine: agentEngine,
    authorizedRoots: await folderPermissions.list(), authorizedRootsProvider: () => folderPermissions.list(),
    commandApprovalProvider: approveAgentCommand, networkApprovalProvider: approveAgentNetwork
  });
  return runAgentWithProgress(runtime, options => runtime.resume(payload.taskId, options));
});

ipcMain.handle("agent:list-resumable", async () => {
  if (!workspaceRoot) return [];
  const store = new TaskStore(path.join(app.getPath("userData"), "tasks"));
  const ids = await store.list();
  const resumable = new Set(["failed", "partially_completed", "investigating", "testing", "recovering", "executing", "cancelled", "planning", "ready"]);
  const tasks = [];
  for (const id of ids) {
    try {
      const snapshot = await store.load(id);
      if (snapshot.workspaceRoot !== path.resolve(workspaceRoot) || !resumable.has(snapshot.status) ||
          !Array.isArray(snapshot.conversation) || !snapshot.conversation.length) continue;
      tasks.push({ id, status: snapshot.status, originalRequest: snapshot.objective?.originalRequest || "Saved task",
        updatedAt: snapshot.updatedAt || snapshot.createdAt || "" });
    } catch {}
  }
  return tasks.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
});

ipcMain.handle("agent:cancel", async (_event, taskId) => {
  if (typeof taskId !== "string") throw new Error("A task ID is required.");
  const runtime = activeAgentRuntimes.get(taskId);
  if (!runtime) return { cancelled: false, reason: "Task is no longer active." };
  const cancelled = runtime.cancel(taskId);
  return { cancelled };
});

ipcMain.handle("agent:propose", async (_event, payload) => {
  if (!workspaceRoot) throw new Error("Choose a workspace first.");
  return agentEngine.propose({ root: workspaceRoot, model: payload?.model, request: payload?.request });
});
ipcMain.handle("agent:apply", async (_event, token) => {
  const result = await agentEngine.apply(token, await folderPermissions.list());
  return result;
});
ipcMain.handle("agent:discard", async (_event, token) => agentEngine.discard(token));
ipcMain.handle("recovery:list", async () => {
  if (!workspaceRoot || !agentEngine.recoveryStore) return [];
  return agentEngine.recoveryStore.list({ workspaceRoot });
});
ipcMain.handle("recovery:restore", async (_event, id) => {
  if (!workspaceRoot || !agentEngine.recoveryStore) throw new Error("Choose a workspace first.");
  const snapshot = (await agentEngine.recoveryStore.list({ workspaceRoot })).find(item => item.id === id);
  if (!snapshot || snapshot.unavailable || !snapshot.fileCount || !snapshot.restorable) throw new Error(snapshot?.reason || "That recovery snapshot is unavailable or cannot be restored safely.");
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Restore original files"], defaultId: 0, cancelId: 0,
    title: "Restore this recovery snapshot?",
    message: "Restore " + snapshot.fileCount + " file(s) to their original state?",
    detail: snapshot.files.map(item => (item.existedBefore ? "Restore " : "Remove newly created ") + item.path).join("\n") +
      "\n\nRestoration is refused if a file changed after the snapshot."
  });
  if (answer.response !== 1) return { cancelled: true, restored: [] };
  return agentEngine.recoveryStore.restore(id, { workspaceRoot, authorizedRoots: await folderPermissions.list() });
});

ipcMain.handle("dependencies:install", async () => {
  const root = insideWorkspace(".");
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Install dependencies"], defaultId: 0, cancelId: 0,
    title: "Install project dependencies?",
    message: "Allow npm install in this workspace?",
    detail: "This downloads packages and may execute package lifecycle scripts with the permissions of your Windows account. Review the project and its package.json first. LocalCoder will not request administrator access."
  });
  if (answer.response !== 1) return { cancelled: true, output: "" };
  return runNpmInstall({ root });
});

const SAFE_COMMANDS = new Set(["npm test", "npm run check", "git status --short", "git diff --check", "git diff --stat"]);
ipcMain.handle("terminal:run", async (_event, command) => {
  if (typeof command !== "string" || !SAFE_COMMANDS.has(command)) throw new Error("This command is not in the initial approved command list.");
  return new Promise((resolve, reject) => {
    const parts = command.split(" ");
    const child = spawn(parts[0], parts.slice(1), { cwd: insideWorkspace("."), shell: process.platform === "win32" && parts[0] === "npm", windowsHide: true });
    let output = "";
    let truncated = false;
    const timeout = setTimeout(() => child.kill(), 180000);
    const collect = chunk => {
      if (output.length < 200000) output += chunk.toString().slice(0, 200000 - output.length);
      else truncated = true;
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", error => { clearTimeout(timeout); reject(error); });
    child.on("close", code => {
      clearTimeout(timeout);
      resolve({ code, output: output + (truncated ? "\n[Output truncated]" : "") });
    });
  });
});

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
