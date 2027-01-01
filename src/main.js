const { isMissingScript } = require("./permissions/check-runner");
const { app, BrowserWindow, ipcMain, dialog } = require("electron");
// Avoid blank Electron renderer windows on systems with unstable GPU acceleration.
app.disableHardwareAcceleration();
const path = require("node:path");
const fs = require("node:fs/promises");
const { spawn } = require("node:child_process");
const { AgentEngine } = require("./agent/agent-engine");
const { AgentRuntime } = require("./agent/agent-runtime");
const { buildNpmSpawnSpec, normalizeSpawnCwd } = require("./agent/tool-executor");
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
let e2eWorkspaceSelectionIndex = 0;
const activeAgentRuntimes = new Map();

function logWorkspaceDiagnostic(event, details = {}) {
  try { console.error("[LocalCoder diagnostic] " + event + " " + JSON.stringify(details)); }
  catch { console.error("[LocalCoder diagnostic] " + event); }
}
process.on("uncaughtExceptionMonitor", error => {
  logWorkspaceDiagnostic("uncaught-exception", { message: error?.message, stack: error?.stack });
});
app.on("child-process-gone", (_event, details) => {
  logWorkspaceDiagnostic("child-process-gone", details);
});

async function runAgentWithProgress(runtime, operation) {
  const sendProgress = event => {
    const taskId = event.task?.id;
    if (taskId) activeAgentRuntimes.set(taskId, runtime);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("agent:progress", {
        type: event.type, taskId: taskId || null, status: event.task?.status || null,
        tool: event.tool || null, iteration: event.iteration || null,
        planSummary: event.planSummary?.text || null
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

async function approveAgentCommand(request) {
  const command = typeof request?.command === "string" ? request.command : "an unknown command";
  const purpose = request?.purpose === "project-script" ? "project script" :
    request?.purpose === "proposal-validation" ? "proposal validation" : "test/check command";
  const scriptLines = [];
  if (request?.purpose === "project-script") {
    scriptLines.push("package.json script: " + String(request.scriptBody || "").slice(0, 700));
    if (request.hasPreHook) scriptLines.push("pre" + request.script + ": " + String(request.preScriptBody || "").slice(0, 500));
    if (request.hasPostHook) scriptLines.push("post" + request.script + ": " + String(request.postScriptBody || "").slice(0, 500));
  }
  const scriptDetail = scriptLines.length ? "\n" + scriptLines.join("\n").slice(0, 2200) : "";
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Run this command"], defaultId: 0, cancelId: 0,
    title: "Approve " + purpose + "?",
    message: "Allow LocalCoder to run " + command + "?",
    detail: "This command runs with the permissions of your current operating-system account. Project scripts and tests can read, change or delete accessible files and may use the network. Review the project before approving. LocalCoder will not request administrator access. Approval applies only to this execution." + scriptDetail
  });
  return answer.response === 1;
}

let quitting = false;
app.on("before-quit", () => { quitting = true; });

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 680,
    backgroundColor: "#0b0d12", title: "LocalCoder",
    // Keep Chromium cache and browser state separate from persisted agent data.
    webPreferences: { partition: "localcoder-ui", spellcheck: false, preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  mainWindow.webContents.on("did-start-loading", () => logWorkspaceDiagnostic("renderer-did-start-loading"));
  mainWindow.webContents.on("did-finish-load", () => logWorkspaceDiagnostic("renderer-did-finish-load"));
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    logWorkspaceDiagnostic("renderer-did-fail-load", { code, description, url, isMainFrame });
  });
  const owner = mainWindow;
  let lastRecovery = 0;
  let fallbackAt = 0;
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    logWorkspaceDiagnostic("renderer-process-gone", details);
    if (quitting || owner.isDestroyed() || details.reason === "clean-exit") return;
    for (const [taskId, runtime] of activeAgentRuntimes) runtime.cancel(taskId);
    const now = Date.now();
    const repeated = now - lastRecovery < 60000;
    lastRecovery = now;
    if (!app.isPackaged && process.env.LOCALCODER_E2E !== "1") {
      fs.writeFile(path.join(__dirname, "..", ".last-renderer-exit.json"),
        JSON.stringify({ time: new Date(now), reason: details.reason, exitCode: details.exitCode,
          repeated, workspaceSelected: !!workspaceRoot, electron: process.versions.electron }))
        .catch(() => logWorkspaceDiagnostic("exit-record-unavailable"));
    }
    // Keep only the already authorized root. Never replay a task or reopen the dialog.
    if (repeated) workspaceRoot = null;
    const query = workspaceRoot ? { restored: path.basename(workspaceRoot) } : {};
    setTimeout(() => {
      if (quitting || owner.isDestroyed() || owner !== mainWindow) return;
      if (now - fallbackAt < 60000) {
        dialog.showErrorBox("LocalCoder display crashed again", "Automatic recovery paused. Restart LocalCoder to retry.");
        return;
      }
      if (repeated) {
        fallbackAt = now;
        query.safeWelcome = "1";
      }
      logWorkspaceDiagnostic("renderer-restarting", { restoringWorkspace: !!workspaceRoot });
      owner.loadFile(path.join(__dirname, "index.html"), { query }).catch(error => {
        if (!owner.isDestroyed()) dialog.showErrorBox("LocalCoder recovery failed", error.message);
      });
    }, 250);
  });
  mainWindow.webContents.on("unresponsive", () => logWorkspaceDiagnostic("renderer-unresponsive"));
  mainWindow.webContents.on("console-message", (details, legacyLevel, legacyMessage, legacyLine, legacySource) => {
    logWorkspaceDiagnostic("renderer-console", {
      level: details?.level ?? legacyLevel,
      message: details?.message ?? legacyMessage,
      line: details?.lineNumber ?? legacyLine,
      source: details?.sourceId ?? legacySource
    });
  });
  mainWindow.webContents.on("responsive", () => logWorkspaceDiagnostic("renderer-responsive"));
  mainWindow.on("closed", () => logWorkspaceDiagnostic("browser-window-closed"));
  mainWindow.loadFile(path.join(__dirname, "index.html"));
}

function insideWorkspace(candidate) {
  if (!workspaceRoot) throw new Error("Choose a workspace first.");
  const resolved = path.resolve(workspaceRoot, candidate || ".");
  const relative = path.relative(workspaceRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("That path is outside the selected workspace.");
  return resolved;
}

// Keep Windows shell extensions and the native dialog loop out of the UI process.
function pickInSeparateProcess() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "native-picker.js")], {
      stdio: ["ignore", "pipe", "inherit"], windowsHide: false
    });
    logWorkspaceDiagnostic("workspace-picker-child-started", { pid: child.pid });
    const owner = mainWindow;
    const stop = () => child.kill();
    owner.once("closed", stop);
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { output += chunk; });
    child.once("error", reject);
    child.once("close", code => {
      owner.removeListener("closed", stop);
      if (owner.isDestroyed()) return resolve({ canceled: true, filePaths: [] });
      try {
        const prefix = "LOCALCODER_PICK:";
        const line = output.split(/\r?\n/).find(item => item.startsWith(prefix));
        if (code !== 0 || !line) throw new Error("Windows folder picker failed (" + code + ").");
        const selected = JSON.parse(line.slice(prefix.length));
        if (selected === null) return resolve({ canceled: true, filePaths: [] });
        if (typeof selected !== "string" || !path.isAbsolute(selected)) throw new Error("Invalid folder selection.");
        resolve({ canceled: false, filePaths: [selected] });
      } catch (error) { reject(error); }
    });
  });
}

ipcMain.handle("workspace:choose", async () => {
  logWorkspaceDiagnostic("workspace-choose-entered");
  try {
    const sequence = process.env.LOCALCODER_E2E_WORKSPACES;
    const e2eWorkspace = process.env.LOCALCODER_E2E === "1" && sequence
      ? JSON.parse(sequence)[e2eWorkspaceSelectionIndex++]
      : process.env.LOCALCODER_E2E === "1" ? process.env.LOCALCODER_E2E_WORKSPACE : null;
    if (e2eWorkspace === null && process.env.LOCALCODER_E2E === "1" && sequence) return null;
    const useNativePicker = process.env.LOCALCODER_E2E === "1" && e2eWorkspace === "__LOCALCODER_E2E_NATIVE_DIALOG__";
    if (e2eWorkspace && !useNativePicker && process.env.LOCALCODER_E2E === "1") {
      const selectedRoot = await fs.realpath(e2eWorkspace);
      const privateRoot = await resolveCanonicalPath(userDataDirectory);
      if (pathsOverlap(selectedRoot, privateRoot)) throw new Error("LocalCoder private application data cannot be opened as a coding workspace.");
      assertWorkspaceDoesNotOverlapGrants(selectedRoot, await folderPermissions.list());
      workspaceRoot = selectedRoot;
      logWorkspaceDiagnostic("workspace-e2e-selected", { selectedRoot });
      return { path: workspaceRoot, name: path.basename(workspaceRoot) };
    }
    if (useNativePicker) logWorkspaceDiagnostic("workspace-e2e-native-picker-requested");
    await fs.mkdir(userDataDirectory, { recursive: true });
    const result = process.platform === "win32" && !app.isPackaged
      ? await pickInSeparateProcess()
      : await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
    logWorkspaceDiagnostic("workspace-dialog-returned", { canceled: result.canceled, pathCount: result.filePaths?.length || 0 });
    if (result.canceled || !result.filePaths[0]) return null;
    const selectedPath = result.filePaths[0];
    const selectedRoot = await fs.realpath(selectedPath);
    logWorkspaceDiagnostic("workspace-realpath-resolved", { selectedPath, selectedRoot });
    const privateRoot = await resolveCanonicalPath(userDataDirectory);
    if (pathsOverlap(selectedRoot, privateRoot)) {
      throw new Error("LocalCoder private application data cannot be opened as a coding workspace.");
    }
    const grants = await folderPermissions.list();
    assertWorkspaceDoesNotOverlapGrants(selectedRoot, grants);
    workspaceRoot = selectedRoot;
    logWorkspaceDiagnostic("workspace-root-set", { workspaceRoot });
    return { path: workspaceRoot, name: path.basename(workspaceRoot) };
  } catch (error) {
    logWorkspaceDiagnostic("workspace-choose-error", { message: error.message, stack: error.stack });
    throw error;
  }
});

ipcMain.handle("workspace:list", async (_event, relativePath = ".") => {
  logWorkspaceDiagnostic("workspace-list-entered", { relativePath, workspaceRoot });
  try {
    const directory = insideWorkspace(relativePath);
    const realDirectory = await fs.realpath(directory);
    insideWorkspace(path.relative(workspaceRoot, realDirectory));
    const entries = await fs.readdir(realDirectory, { withFileTypes: true });
    const visibleEntries = entries.filter(entry => !["node_modules", ".git", "dist", "build"].includes(entry.name))
      .map(entry => ({ name: entry.name, type: entry.isDirectory() ? "directory" : "file" }))
      .sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1);
    logWorkspaceDiagnostic("workspace-list-complete", { relativePath, entryCount: visibleEntries.length });
    return visibleEntries;
  } catch (error) {
    logWorkspaceDiagnostic("workspace-list-error", { relativePath, message: error.message, stack: error.stack });
    throw error;
  }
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
    body: JSON.stringify({ model: payload.model, stream: false, ...(payload.model === "gpt-oss:20b" ? {think:"low", options:{num_ctx:8192}} : {}), messages: [{ role: "user", content: payload.message }] }),
    signal: AbortSignal.timeout(120000)
  });
  if (!response.ok) throw new Error("Ollama request failed: " + response.status);
  const data = await response.json();
  return data.message?.content || "";
});

ipcMain.handle("folders:list", async () => {
  logWorkspaceDiagnostic("authorized-folders-list-entered");
  const folders = await folderPermissions.list();
  logWorkspaceDiagnostic("authorized-folders-list-complete", { count: folders.length });
  return folders;
});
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
    modelAdapter: payload.localPair === true ? require("./agent/local-pair").createPair() : undefined,
    taskDirectory: path.join(app.getPath("userData"), "tasks"),
    allowTests: payload.autonomous === true || payload.allowTests === true,
    autonomous: payload.autonomous === true, memoryDirectory: path.join(userDataDirectory, "project-memory"), proposalEngine: agentEngine,
    authorizedRoots: await folderPermissions.list(), authorizedRootsProvider: () => folderPermissions.list(),
    commandApprovalProvider: approveAgentCommand,
    localReview: process.env.LOCALCODER_LOCAL_REVIEW !== "0",
    localReviewHardReasoning: process.env.LOCALCODER_REVIEW_HARD_REASONING === "1"
  });
  return runAgentWithProgress(runtime, options => runtime.run(payload.request, options));
});

ipcMain.handle("agent:resume", async (_event, payload) => {
  if (!workspaceRoot) throw new Error("Choose a workspace first.");
  if (!payload || typeof payload.model !== "string" || typeof payload.taskId !== "string") throw new Error("A model and saved task ID are required.");
  const runtime = new AgentRuntime({
    root: workspaceRoot, model: payload.model,
    modelAdapter: payload.localPair === true ? require("./agent/local-pair").createPair() : undefined,
    taskDirectory: path.join(app.getPath("userData"), "tasks"),
    allowTests: payload.autonomous === true || payload.allowTests === true,
    autonomous: payload.autonomous === true, memoryDirectory: path.join(userDataDirectory, "project-memory"), proposalEngine: agentEngine,
    authorizedRoots: await folderPermissions.list(), authorizedRootsProvider: () => folderPermissions.list(),
    commandApprovalProvider: approveAgentCommand,
    localReview: process.env.LOCALCODER_LOCAL_REVIEW !== "0",
    localReviewHardReasoning: process.env.LOCALCODER_REVIEW_HARD_REASONING === "1"
  });
  return runAgentWithProgress(runtime, options => runtime.resume(payload.taskId, options));
});

ipcMain.handle("agent:list-resumable", async () => {
  logWorkspaceDiagnostic("resumable-list-entered", { workspaceRoot });
  if (!workspaceRoot) return [];
  const store = new TaskStore(path.join(app.getPath("userData"), "tasks"));
  const ids = await store.list();
  logWorkspaceDiagnostic("resumable-list-loaded", { count: ids.length });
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
  logWorkspaceDiagnostic("recovery-list-entered", { workspaceRoot, hasStore: !!agentEngine.recoveryStore });
  if (!workspaceRoot || !agentEngine.recoveryStore) return [];
  const snapshots = await agentEngine.recoveryStore.list(workspaceRoot);
  logWorkspaceDiagnostic("recovery-list-complete", { count: snapshots.length });
  return snapshots;
});
ipcMain.handle("recovery:restore", async (_event, snapshotId) => {
  if (!workspaceRoot || !agentEngine.recoveryStore) throw new Error("Open the original workspace before restoring a snapshot.");
  const snapshots = await agentEngine.recoveryStore.list(workspaceRoot);
  const snapshot = snapshots.find(item => item.id === snapshotId && item.restorable);
  if (!snapshot) throw new Error("That snapshot is not safely restorable in this workspace.");
  const answer = await dialog.showMessageBox(mainWindow, {
    type: "warning", buttons: ["Cancel", "Restore snapshot"], defaultId: 0, cancelId: 0,
    title: "Restore recovery snapshot?",
    message: "Restore " + snapshot.fileCount + " file(s) from " + snapshot.createdAt + "?",
    detail: "LocalCoder will first create an inverse snapshot. Restoration is refused if any target file has changed since the selected snapshot."
  });
  if (answer.response !== 1) return { cancelled: true };
  return agentEngine.recoveryStore.restore(snapshotId, workspaceRoot);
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
  if (await isMissingScript(insideWorkspace("."), command)) return { skipped: true, code: null, output: "Skipped: no such script in package.json." };
  return new Promise((resolve, reject) => {
    const parts = command.split(" ");
    const npmCommand = process.platform === "win32" && parts[0] === "npm" ? buildNpmSpawnSpec(parts.slice(1)) : null;
    const child = spawn(npmCommand ? npmCommand.program : parts[0], npmCommand ? npmCommand.args : parts.slice(1), {
      cwd: normalizeSpawnCwd(insideWorkspace(".")), shell: false, windowsHide: true
    });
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
