const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("localcoder", {
  chooseWorkspace: () => ipcRenderer.invoke("workspace:choose"),
  listWorkspace: path => ipcRenderer.invoke("workspace:list", path),
  readFile: path => ipcRenderer.invoke("workspace:read", path),
  ollamaStatus: () => ipcRenderer.invoke("ollama:status"),
  chat: payload => ipcRenderer.invoke("ollama:chat", payload),
  propose: payload => ipcRenderer.invoke("agent:propose", payload),\n  runAgent: payload => ipcRenderer.invoke("agent:run", payload),
  applyProposal: token => ipcRenderer.invoke("agent:apply", token),
  discardProposal: token => ipcRenderer.invoke("agent:discard", token),
  runCommand: command => ipcRenderer.invoke("terminal:run", command)
});
