const $ = id => document.getElementById(id);
async function refreshRuntime() {
  $("runtime-label").textContent = "Checking Ollama…";
  const status = await window.localcoder.ollamaStatus();
  $("runtime-dot").classList.toggle("online", status.connected);
  $("runtime-label").textContent = status.connected ? "Ollama connected" : "Ollama not running";
  $("runtime-detail").textContent = status.connected ? status.models.length + " local model(s) available" : "Start Ollama to connect";
  const select = $("model-select"); select.replaceChildren();
  const models = status.models.length ? status.models : [""];
  for (const model of models) { const option = document.createElement("option"); option.value = model; option.textContent = model || "No local model found"; select.append(option); }
}
async function openWorkspace() {
  try {
    const workspace = await window.localcoder.chooseWorkspace(); if (!workspace) return;
    $("workspace-name").textContent = workspace.name; $("top-workspace").textContent = workspace.name;
    $("welcome").hidden = true; $("chat-panel").hidden = false; await renderTree(".");
  } catch (error) { alert(error.message); }
}
async function renderTree(path) {
  const tree = $("file-tree"); tree.replaceChildren();
  const entries = await window.localcoder.listWorkspace(path);
  for (const entry of entries) {
    const item = document.createElement("div"); item.className = "tree-item";
    item.style.paddingLeft = (8 + path.split("/").filter(Boolean).length * 12) + "px";
    const icon = document.createElement("span"); icon.className = "tree-icon"; icon.textContent = entry.type === "directory" ? "▸" : "·";
    item.append(icon, document.createTextNode(entry.name)); item.title = entry.name;
    item.addEventListener("click", async () => {
      const relative = path === "." ? entry.name : path + "/" + entry.name;
      if (entry.type === "directory") {
        const children = await window.localcoder.listWorkspace(relative);
        for (const child of children) {
          const childItem = document.createElement("div"); childItem.className = "tree-item"; childItem.style.paddingLeft = "28px";
          childItem.textContent = (child.type === "directory" ? "▸ " : "· ") + child.name;
          childItem.addEventListener("click", async () => { if (child.type === "file") await showFile(relative + "/" + child.name); });
          tree.insertBefore(childItem, item.nextSibling);
        }
      } else await showFile(relative);
    }); tree.append(item);
  }
  if (!entries.length) tree.textContent = "This folder is empty.";
}
async function showFile(path) {
  try { $("file-title").textContent = path; $("file-content").textContent = await window.localcoder.readFile(path); $("file-view").hidden = false; $("chat-panel").hidden = true; }
  catch (error) { alert(error.message); }
}
function addMessage(text, kind) {
  const node = document.createElement("div"); node.className = kind === "user" ? "user-message" : "assistant-message";
  if (kind === "assistant") {
    const avatar = document.createElement("span"); avatar.className = "message-avatar"; avatar.textContent = "L";
    const body = document.createElement("div"); const title = document.createElement("strong"); title.textContent = "LocalCoder";
    const content = document.createElement("p"); content.textContent = text; body.append(title, content); node.append(avatar, body);
  } else node.textContent = text;
  $("messages").append(node); node.scrollIntoView({ block: "end", behavior: "smooth" });
}
$("choose-workspace").addEventListener("click", openWorkspace); $("welcome-open").addEventListener("click", openWorkspace);
$("refresh-runtime").addEventListener("click", refreshRuntime);
$("close-file").addEventListener("click", () => { $("file-view").hidden = true; $("chat-panel").hidden = false; });
$("chat-form").addEventListener("submit", async event => {
  event.preventDefault(); const message = $("prompt").value.trim(); const model = $("model-select").value;
  if (!message) return; if (!model) { addMessage("No local model is available. Install one with Ollama, then check the connection again.", "assistant"); return; }
  $("prompt").value = ""; addMessage(message, "user"); $("send-button").disabled = true;
  try { const answer = await window.localcoder.chat({ model, message }); addMessage(answer || "(The model returned an empty response.)", "assistant"); }
  catch (error) { addMessage("Local model error: " + error.message, "assistant"); }
  finally { $("send-button").disabled = false; }
});
refreshRuntime();
