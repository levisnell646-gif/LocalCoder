const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("localcoder", {
  chooseWorkspace: () => ipcRenderer.invoke("workspace:choose"),
  listWorkspace: path => ipcRenderer.invoke("workspace:list", path),
  readFile: path => ipcRenderer.invoke("workspace:read", path),
  ollamaStatus: () => ipcRenderer.invoke("ollama:status"),
  chat: payload => ipcRenderer.invoke("ollama:chat", payload),
  runCommand: command => ipcRenderer.invoke("terminal:run", command)
});
