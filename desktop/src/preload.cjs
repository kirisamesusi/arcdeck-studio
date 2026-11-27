// Electron compatibility bridge. The renderer never uses this directly: it is
// wrapped by the "electron" adapter in transport.js (window.arcdeckHost).
const { contextBridge, ipcRenderer } = require("electron");
const allowed = new Set([
  "ports",
  "inventory",
  "bind-board",
  "connect",
  "disconnect",
  "action",
  "export-config",
  "import-config",
  "export-csv",
  "choose-firmware",
  "install-firmware",
  "enter-boot",
  "load-preferences",
  "save-preferences",
  "toggle-maximize",
  "com-capabilities",
  "com-current",
  "com-preview",
  "com-apply",
  "migrate-binding",
]);
const events = new Set([
  "snapshot",
  "connection",
  "fault",
  "update-result",
  "window-state",
  "com-status",
  "lighting-status",
]);
contextBridge.exposeInMainWorld("arcdeckHost", {
  call: (name, ...args) => {
    if (!allowed.has(name)) return Promise.reject(Error("当前宿主不支持此操作"));
    return ipcRenderer.invoke(name, ...args);
  },
  on: (name, fn) => {
    if (events.has(name)) ipcRenderer.on(name, (_event, data) => fn(data));
  },
});
