// Standalone Electron entry point. No renderer, workspace access or agent IPC.
const { app, dialog } = require("electron");
const path = require("node:path");
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const testPickPath = process.env.LOCALCODER_E2E === "1" && typeof process.env.LOCALCODER_E2E_NATIVE_PICK_PATH === "string" &&
    path.isAbsolute(process.env.LOCALCODER_E2E_NATIVE_PICK_PATH) ? process.env.LOCALCODER_E2E_NATIVE_PICK_PATH : undefined;
  const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"], ...(testPickPath ? { defaultPath: testPickPath } : {}) });
  process.stdout.write("LOCALCODER_PICK:" + JSON.stringify(result.canceled ? null : result.filePaths[0]) + "\n", () => app.exit(0));
}).catch(error => {
  console.error(error.message);
  app.exit(1);
});
