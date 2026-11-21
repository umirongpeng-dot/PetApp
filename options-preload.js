const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('optApi', {
  getChat: () => ipcRenderer.invoke('opt:chat:get'),
  saveChat: (cfg) => ipcRenderer.invoke('opt:chat:save', cfg),
  chatApi: (req) => ipcRenderer.invoke('opt:chat:api', req),
  chatLocal: (req) => ipcRenderer.invoke('opt:chat:local', req),
  scanModels: () => ipcRenderer.invoke('opt:model:scan'),
  probeLocal: (baseURL) => ipcRenderer.invoke('opt:model:probe', baseURL),
  runTest: (id) => ipcRenderer.invoke('opt:test:run', id),
});
