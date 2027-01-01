const $ = id => document.getElementById(id);
let pendingProposalToken = null;
let lastTestOutput = "";
let resumableTaskId = null;
let activeTaskId = null;
let agentProgressUnsubscribe = null;
let workspaceSelectionInProgress = false;

function showAgentProgress(progress) {
  if (progress.taskId) activeTaskId = progress.taskId;
  const label = progress.tool ? "Working with " + progress.tool :
    progress.type === "iteration" ? "Thinking · step " + progress.iteration :
    progress.type === "task_started" ? "Starting task…" :
    progress.type === "objective_analysis" ? "Analyzing your request…" :
    progress.type === "checkpoint" ? "Checkpoint saved" : progress.status || "Working…";
  $("agent-progress").textContent = label + (progress.planSummary ? " · " + progress.planSummary : "");
  $("agent-progress").hidden = false;
  if (["completed", "partially_completed", "failed", "cancelled"].includes(progress.status)) {
    $("cancel-agent").hidden = true;
    activeTaskId = null;
  }
}

async function cancelAgent() {
  if (!activeTaskId) return;
  $("cancel-agent").disabled = true;
  try {
    const result = await window.localcoder.cancelAgent(activeTaskId);
    if (result.cancelled) $("agent-progress").textContent = "Cancellation requested…";
    else $("agent-progress").textContent = result.reason || "Task is no longer active.";
  } catch (error) { addMessage("Could not cancel task: " + error.message, "assistant"); }
  finally { $("cancel-agent").disabled = false; }
}

function updateResumeControl(task) {
  if (!task?.id || !Array.isArray(task.conversation) || !task.conversation.length ||
      !["failed", "partially_completed", "investigating", "testing", "recovering", "executing", "cancelled"].includes(task.status)) return;
  resumableTaskId = task.id;
  $("resume-agent").hidden = false;
  $("resume-agent").title = "Resume task " + task.id;
}

async function resumeAgent() {
  const localPair = $("model-select").value === "local-pair";
  const model = localPair ? "qwen2.5-coder:7b" : $("model-select").value;
  if (!model || !resumableTaskId) return;
  $("resume-agent").disabled = true;
  $("run-agent").disabled = true;
  $("cancel-agent").hidden = false;
  try {
    const result = await window.localcoder.resumeAgent({ model, localPair, taskId: resumableTaskId, autonomous: $("autonomous-mode").checked });
    updateResumeControl(result.task);
    if (result.reviewProposal) renderProposal(result.reviewProposal);
    if (result.autonomous) { await renderTree("."); await refreshRecoverySnapshots(); }
    addMessage((result.summary || "Resumed task stopped with status: " + result.status) +
      (result.error ? "\\nError: " + result.error : "") + "\\nStatus: " + result.status, "assistant");
    if (["completed", "awaiting_approval"].includes(result.status)) {
      resumableTaskId = null;
      $("resume-agent").hidden = true;
    }
  } catch (error) { addMessage("Could not resume task: " + error.message, "assistant"); }
  finally { $("resume-agent").disabled = false; $("run-agent").disabled = false; $("cancel-agent").hidden = true; activeTaskId = null; }
}

async function refreshRuntime() {
  $("runtime-label").textContent = "Checking Ollama…";
  const status = await window.localcoder.ollamaStatus();
  $("runtime-dot").classList.toggle("online", status.connected);
  $("runtime-label").textContent = status.connected ? "Ollama connected" : "Ollama not running";
  $("runtime-detail").textContent = status.connected ? status.models.length + " local model(s) available" : "Start Ollama to connect";
  const select = $("model-select");
  const previousModel = select.value;
  select.replaceChildren();
  const models = status.models.length ? status.models : [""];
  const pair = models.includes("qwen3.5:4b") && models.includes("qwen2.5-coder:7b");
  if (pair) {
    const option = document.createElement("option");
    option.value = "local-pair";
    option.textContent = "Local pair · Qwen 3.5 4B + Coder 7B";
    select.append(option);
  }
  for (const model of models) {
    const option = document.createElement("option");
    option.value = model;
    option.textContent = model || "No local model found";
    select.append(option);
  }
  if (previousModel && models.includes(previousModel)) select.value = previousModel;
  else if (pair) select.value = "local-pair";
  else if (models.includes("gpt-oss:20b")) select.value = "gpt-oss:20b";
}

async function refreshResumableTasks() {
  try {
    const tasks = await window.localcoder.listResumableTasks();
    if (!tasks.length) {
      resumableTaskId = null;
      $("resume-agent").hidden = true;
      return false;
    }
    resumableTaskId = tasks[0].id;
    $("resume-agent").hidden = false;
    $("resume-agent").textContent = tasks.length > 1 ? "Resume latest saved task (" + tasks.length + ")" : "Resume saved task";
    $("resume-agent").title = String(tasks[0].originalRequest || "Saved task").slice(0, 180);
    return true;
  } catch (error) {
    console.error("[LocalCoder] could not load saved tasks", error);
    return false;
  }
}

function renderAuthorizedFolders(folders) {
  const list = $("authorized-folder-list");
  list.replaceChildren();
  if (!folders.length) {
    list.textContent = "No additional folders authorized.";
    return;
  }
  for (const folder of folders) {
    const row = document.createElement("div");
    row.className = "authorized-folder";
    const details = document.createElement("div");
    details.className = "authorized-folder-details";
    const name = document.createElement("strong");
    name.textContent = folder.name;
    const location = document.createElement("small");
    location.textContent = folder.path;
    location.title = folder.path;
    details.append(name, location);
    const revoke = document.createElement("button");
    revoke.className = "text-button";
    revoke.textContent = "Revoke";
    revoke.title = "Revoke access to " + folder.name;
    revoke.addEventListener("click", async () => {
      revoke.disabled = true;
      try { renderAuthorizedFolders(await window.localcoder.revokeAuthorizedFolder(folder.id)); }
      catch (error) { alert(error.message); }
      finally { revoke.disabled = false; }
    });
    row.append(details, revoke);
    list.append(row);
  }
}
async function refreshAuthorizedFolders() {
  try { renderAuthorizedFolders(await window.localcoder.listAuthorizedFolders()); }
  catch (error) { $("authorized-folder-list").textContent = "Could not load folder permissions: " + error.message; }
}
async function addAuthorizedFolder() {
  const button = $("add-authorized-folder");
  button.disabled = true;
  try { renderAuthorizedFolders(await window.localcoder.addAuthorizedFolder()); }
  catch (error) { alert(error.message); }
  finally { button.disabled = false; }
}

async function openWorkspace() {
  if (workspaceSelectionInProgress) return;
  workspaceSelectionInProgress = true;
  $("choose-workspace").disabled = true;
  $("welcome-open").disabled = true;
  console.info("[LocalCoder] workspace selection started");
  try {
    const workspace = await window.localcoder.chooseWorkspace();
    console.info("[LocalCoder] workspace selection returned", workspace ? workspace.name : "cancelled");
    if (!workspace) return;
    await showSelectedWorkspace(workspace);
  } catch (error) {
    console.error("[LocalCoder] workspace initialization failed", error);
    alert(error.message);
  } finally {
    workspaceSelectionInProgress = false;
    $("choose-workspace").disabled = false;
    $("welcome-open").disabled = false;
  }
}

async function showSelectedWorkspace(workspace) {
  // A newly selected workspace must not inherit a resumable task from the previous one.
  resumableTaskId = null;
  $("file-view").hidden = true;
  $("workspace-name").textContent = workspace.name;
  $("top-workspace").textContent = workspace.name;
  $("welcome").hidden = true;
  $("chat-panel").hidden = false;
  console.info("[LocalCoder] loading root file tree");
  await renderTree(".");
  console.info("[LocalCoder] root file tree loaded");
  $("resume-agent").hidden = false;
  $("resume-agent").textContent = "Load saved tasks";
  $("resume-agent").title = "Load saved tasks for this workspace";
  console.info("[LocalCoder] workspace initialization complete");
}

async function renderTree(path) {
  console.info("[LocalCoder] renderTree started", path);
  const tree = $("file-tree");
  tree.replaceChildren();
  const entries = await window.localcoder.listWorkspace(path);
  console.info("[LocalCoder] renderTree received entries", entries.length);
  for (const entry of entries) {
    const item = document.createElement("div");
    item.className = "tree-item";
    item.style.paddingLeft = (8 + path.split("/").filter(Boolean).length * 12) + "px";
    const icon = document.createElement("span");
    icon.className = "tree-icon";
    icon.textContent = entry.type === "directory" ? "▸" : "·";
    item.append(icon, document.createTextNode(entry.name));
    item.title = entry.name;
    item.addEventListener("click", async () => {
      const relative = path === "." ? entry.name : path + "/" + entry.name;
      if (entry.type === "directory") {
        const children = await window.localcoder.listWorkspace(relative);
        for (const child of children) {
          const childItem = document.createElement("div");
          childItem.className = "tree-item";
          childItem.style.paddingLeft = "28px";
          childItem.textContent = (child.type === "directory" ? "▸ " : "· ") + child.name;
          childItem.addEventListener("click", async () => {
            if (child.type === "file") await showFile(relative + "/" + child.name);
          });
          tree.insertBefore(childItem, item.nextSibling);
        }
      } else await showFile(relative);
    });
    tree.append(item);
  }
  if (!entries.length) tree.textContent = "This folder is empty.";
}

async function showFile(path) {
  try {
    $("file-title").textContent = path;
    $("file-content").textContent = await window.localcoder.readFile(path);
    $("file-view").hidden = false;
    $("chat-panel").hidden = true;
  } catch (error) { alert(error.message); }
}

function addMessage(text, kind) {
  const node = document.createElement("div");
  node.className = kind === "user" ? "user-message" : "assistant-message";
  if (kind === "assistant") {
    const avatar = document.createElement("span");
    avatar.className = "message-avatar";
    avatar.textContent = "L";
    const body = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = "LocalCoder";
    const content = document.createElement("p");
    content.textContent = text;
    body.append(title, content);
    node.append(avatar, body);
  } else node.textContent = text;
  $("messages").append(node);
  node.scrollIntoView({ block: "end", behavior: "smooth" });
}

async function discardProposal() {
  if (pendingProposalToken) await window.localcoder.discardProposal(pendingProposalToken);
  pendingProposalToken = null;
  $("proposal-panel").hidden = true;
}

function renderProposal(proposal) {
  pendingProposalToken = proposal.token;
  $("proposal-panel").hidden = false;
  $("proposal-summary").textContent = proposal.summary;
  $("proposal-count").textContent = proposal.fileCount + " file(s)";
  const plan = $("proposal-plan");
  plan.replaceChildren();
  for (const step of proposal.plan) {
    const item = document.createElement("li");
    item.textContent = step;
    plan.append(item);
  }
  const files = $("proposal-files");
  files.replaceChildren();
  for (const change of proposal.changes) {
    const section = document.createElement("section");
    section.className = "proposal-file";
    const heading = document.createElement("strong");
    heading.textContent = change.path;
    const compare = document.createElement("div");
    compare.className = "proposal-compare";
    const beforePane = document.createElement("div");
    beforePane.className = "proposal-pane";
    const beforeLabel = document.createElement("span");
    beforeLabel.textContent = change.before === null ? "NEW FILE" : "BEFORE";
    const beforeCode = document.createElement("pre");
    beforeCode.textContent = change.before === null ? "(File does not exist yet)" : change.before;
    beforePane.append(beforeLabel, beforeCode);
    const afterPane = document.createElement("div");
    afterPane.className = "proposal-pane";
    const afterLabel = document.createElement("span");
    afterLabel.textContent = "PROPOSED";
    const afterCode = document.createElement("pre");
    afterCode.textContent = change.content;
    afterPane.append(afterLabel, afterCode);
    compare.append(beforePane, afterPane);
    section.append(heading, compare);
    files.append(section);
  }
  $("proposal-panel").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

async function requestProposal(message) {
  const localPair = $("model-select").value === "local-pair";
  const model = localPair ? "qwen2.5-coder:7b" : $("model-select").value;
  if (!model) {
    addMessage("No local model is available. Install one with Ollama, then check the connection again.", "assistant");
    return;
  }
  if (pendingProposalToken) await discardProposal();
  addMessage(message, "user");
  $("send-button").disabled = true;
  try {
    const proposal = await window.localcoder.propose({ model, request: message });
    if (!proposal.changes.length) addMessage(proposal.summary, "assistant");
    else {
      addMessage("I prepared a proposal. Review every file below before approving it.", "assistant");
      renderProposal(proposal);
    }
  } catch (error) { addMessage("Agent error: " + error.message, "assistant"); }
  finally { $("send-button").disabled = false; }
}

async function runAgent() {
  const localPair = $("model-select").value === "local-pair";
  const model = localPair ? "qwen2.5-coder:7b" : $("model-select").value;
  const message = $("prompt").value.trim();
  if (!model) { addMessage("No local model is available. Install one with Ollama first.", "assistant"); return; }
  if (!message) { addMessage("Enter a task before starting the agent.", "assistant"); return; }
  if (pendingProposalToken) await discardProposal();
  $("prompt").value = "";
  addMessage(message, "user");
  $("run-agent").disabled = true;
  $("send-button").disabled = true;
  $("cancel-agent").hidden = false;
  try {
    const result = await window.localcoder.runAgent({ model, localPair, request: message, autonomous: $("autonomous-mode").checked });
    updateResumeControl(result.task);
    if (result.reviewProposal) {
      addMessage(result.summary || "The agent prepared changes for review. Nothing has been written.", "assistant");
      renderProposal(result.reviewProposal);
    } else if (result.status === "needs_clarification") {
      addMessage("I need clarification before safely proceeding: " + (result.questions || []).join("; "), "assistant");
    } else {
      if (result.autonomous) { await renderTree("."); await refreshRecoverySnapshots(); }
      addMessage((result.summary || "Agent stopped with status: " + result.status) +
        (result.error ? "\nError: " + result.error : "") +
        (result.status ? "\nStatus: " + result.status : ""), "assistant");
    }
  } catch (error) {
    addMessage("Agent error: " + error.message, "assistant");
  } finally {
    $("run-agent").disabled = false;
    $("send-button").disabled = false;
    $("cancel-agent").hidden = true;
    activeTaskId = null;
  }
}


async function refreshRecoverySnapshots() {
  const panel = $("recovery-panel");
  const list = $("recovery-list");
  try {
    const snapshots = await window.localcoder.listRecoverySnapshots();
    list.replaceChildren();
    if (!snapshots.length) { list.textContent = "No recovery snapshots exist for this workspace yet."; return; }
    for (const snapshot of snapshots) {
      const row = document.createElement("div"); row.className = "recovery-item";
      const details = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = new Date(snapshot.createdAt).toLocaleString() + " · " + snapshot.fileCount + " file(s)";
      const files = document.createElement("small"); files.textContent = (snapshot.files || []).join(", ");
      details.append(title, files);
      const restore = document.createElement("button"); restore.className = "secondary-button";
      restore.textContent = snapshot.restorable ? "Restore" : "Not safely restorable"; restore.disabled = !snapshot.restorable;
      restore.addEventListener("click", async () => {
        restore.disabled = true;
        try {
          const result = await window.localcoder.restoreRecoverySnapshot(snapshot.id);
          if (result.cancelled) return;
          addMessage("Restored " + result.restored.length + " file(s). An inverse snapshot was saved: " + result.inverseSnapshotId, "assistant");
          await renderTree("."); await refreshRecoverySnapshots();
        } catch (error) { addMessage("Recovery restore stopped: " + error.message, "assistant"); await refreshRecoverySnapshots(); }
        finally { restore.disabled = false; }
      });
      row.append(details, restore); list.append(row);
    }
  } catch (error) { list.textContent = "Could not load recovery snapshots: " + error.message; }
}

async function installDependencies() {
  const button = $("install-dependencies");
  button.disabled = true;
  $("terminal-panel").hidden = false;
  $("terminal-status").textContent = "Waiting for dependency-install approval…";
  $("terminal-output").textContent = "Review the confirmation dialog. npm install may run package lifecycle scripts.";
  try {
    const result = await window.localcoder.installDependencies();
    if (result.cancelled) {
      $("terminal-status").textContent = "Installation cancelled";
      $("terminal-output").textContent = "No install command was run.";
    } else {
      $("terminal-status").textContent = result.code === 0 ? "Dependencies installed" : "Dependency installation failed";
      $("terminal-output").textContent = result.output + "\\nExit code: " + result.code;
    }
  } catch (error) {
    $("terminal-status").textContent = "Could not install dependencies";
    $("terminal-output").textContent = error.message;
  } finally { button.disabled = false; }
}

async function runTests() {
  $("run-tests").disabled = true;
  $("terminal-panel").hidden = false;
  $("terminal-status").textContent = "Running project checks…";
  $("terminal-output").textContent = "Running npm test, then npm run check…";
  $("fix-failure").hidden = true;
  try {
    const results = [];
    let ran = 0;
    let skipped = 0;
    let failed = false;
    for (const command of ["npm test", "npm run check"]) {
      const result = await window.localcoder.runCommand(command);
      if (result.skipped) {
        skipped += 1;
        results.push("$ " + command + "\n" + result.output);
        continue;
      }
      ran += 1;
      results.push("$ " + command + "\n" + result.output + "\nExit code: " + result.code);
      if (result.code !== 0) { failed = true; break; }
    }
    lastTestOutput = results.join("\n\n");
    $("terminal-output").textContent = lastTestOutput;
    $("terminal-status").textContent = failed ? "Checks failed" : ran
      ? (skipped ? "Available checks passed · missing scripts skipped" : "Checks passed")
      : "Nothing verified: no test or check script";
    $("fix-failure").hidden = !failed;
  } catch (error) {
    lastTestOutput = error.message;
    $("terminal-output").textContent = lastTestOutput;
    $("terminal-status").textContent = "Could not run checks";
    $("fix-failure").hidden = false;
  } finally { $("run-tests").disabled = false; }
}

$("choose-workspace").addEventListener("click", openWorkspace);
$("add-authorized-folder").addEventListener("click", addAuthorizedFolder);
$("welcome-open").addEventListener("click", openWorkspace);
$("refresh-runtime").addEventListener("click", refreshRuntime);
$("close-file").addEventListener("click", () => {
  $("file-view").hidden = true;
  $("chat-panel").hidden = false;
});
$("reject-proposal").addEventListener("click", discardProposal);
$("approve-proposal").addEventListener("click", async () => {
  if (!pendingProposalToken) return;
  $("approve-proposal").disabled = true;
  try {
    const result = await window.localcoder.applyProposal(pendingProposalToken);
    pendingProposalToken = null;
    $("proposal-panel").hidden = true;
    addMessage("Applied " + result.applied.length + " file change(s): " + result.applied.join(", ") +
      (result.recoverySnapshot ? "\nRecovery snapshot saved: " + result.recoverySnapshot.id : ""), "assistant");
    await renderTree(".");
  } catch (error) { addMessage("Could not apply proposal: " + error.message, "assistant"); }
  finally { $("approve-proposal").disabled = false; }
});
$("chat-form").addEventListener("submit", async event => {
  event.preventDefault();
  await runAgent();
});
$("run-tests").addEventListener("click", runTests);
$("recovery-button").addEventListener("click", async () => {
  $("recovery-panel").hidden = !$("recovery-panel").hidden;
  if (!$("recovery-panel").hidden) await refreshRecoverySnapshots();
});
$("refresh-recovery").addEventListener("click", refreshRecoverySnapshots);
$("install-dependencies").addEventListener("click", installDependencies);
$("run-agent").addEventListener("click", runAgent);
$("resume-agent").addEventListener("click", async () => {
  if (!resumableTaskId) {
    $("resume-agent").disabled = true;
    const loaded = await refreshResumableTasks();
    $("resume-agent").disabled = false;
    if (!loaded) {
      addMessage("No saved tasks are available for this workspace.", "assistant");
      return;
    }
  }
  await resumeAgent();
});
$("cancel-agent").addEventListener("click", cancelAgent);
agentProgressUnsubscribe = window.localcoder.onAgentProgress(showAgentProgress);
$("fix-failure").addEventListener("click", async () => {
  const task = "The project test or check command failed. Diagnose the output and propose a minimal fix. Do not claim tests pass unless verified.\n\n" + lastTestOutput.slice(-16000);
  await requestProposal(task);
});
refreshRuntime();
refreshAuthorizedFolders();

const recoveredName = new URLSearchParams(location.search).get("restored");
if (recoveredName !== null) {
  history.replaceState(null, "", location.href.split("?")[0]);
  showSelectedWorkspace({ name: recoveredName }).then(() => {
    addMessage("LocalCoder recovered after a display crash. Check your files before restarting interrupted work.", "assistant");
  }).catch(error => alert("Could not restore workspace: " + error.message));
}
