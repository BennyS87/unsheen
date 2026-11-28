// Unsheen - preload bridge (safe, minimal API for the renderer)
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('unsheenNative', {
  platform: process.platform,
  pathFor: (file) => { try { return webUtils.getPathForFile(file) || null; } catch (e) { return null; } },
  saveFile: (opts) => ipcRenderer.invoke('save-file', opts),
  saveProject: (opts) => ipcRenderer.invoke('save-project', opts),
  loadLinked: (opts) => ipcRenderer.invoke('load-linked', opts),
  openAudio: (opts) => ipcRenderer.invoke('open-audio', opts || {}),
  openProject: () => ipcRenderer.invoke('open-project-file'),
  chooseFolder: (opts) => ipcRenderer.invoke('choose-folder', opts || {}),
  writeInFolder: (opts) => ipcRenderer.invoke('write-in-folder', opts),
  confirm: (opts) => ipcRenderer.invoke('confirm', opts),
  setDirty: (d) => ipcRenderer.send('set-dirty', d),
  setTitle: (t) => ipcRenderer.send('set-title', t),
  setRepresented: (p) => ipcRenderer.send('set-represented', p),
  closeNow: () => ipcRenderer.send('close-now'),
  reveal: (p) => ipcRenderer.send('reveal', p),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
  onOpenProject: (cb) => ipcRenderer.on('open-project', (_e, payload) => cb(payload))
});
