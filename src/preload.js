const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("localcoder", {
  chooseWorkspace: () => ipcRenderer.invoke("workspace:choose"),
  listWorkspace: path => ipcRenderer.invoke("workspace:list", path),
  readFile: path => ipcRenderer.invoke("workspace:read", path),
  ollamaStatus: () => ipcRenderer.invoke("ollama:status"),
  chat: payload => ipcRenderer.invoke("ollama:chat", payload),
  propose: payload => ipcRenderer.invoke("agent:propose", payload),
  runAgent: payload => ipcRenderer.invoke("agent:run", payload),
  resumeAgent: payload => ipcRenderer.invoke("agent:resume", payload),
  cancelAgent: taskId => ipcRenderer.invoke("agent:cancel", taskId),
  listResumableTasks: () => ipcRenderer.invoke("agent:list-resumable"),
  onAgentProgress: callback => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("agent:progress", listener);
    return () => ipcRenderer.removeListener("agent:progress", listener);
  },
  applyProposal: token => ipcRenderer.invoke("agent:apply", token),
  discardProposal: token => ipcRenderer.invoke("agent:discard", token),
  listRecoverySnapshots: () => ipcRenderer.invoke("recovery:list"),
  restoreRecoverySnapshot: id => ipcRenderer.invoke("recovery:restore", id),
  runCommand: command => ipcRenderer.invoke("terminal:run", command),
  installDependencies: () => ipcRenderer.invoke("dependencies:install"),
  listAuthorizedFolders: () => ipcRenderer.invoke("folders:list"),
  addAuthorizedFolder: () => ipcRenderer.invoke("folders:add"),
  revokeAuthorizedFolder: id => ipcRenderer.invoke("folders:revoke", id)
});
