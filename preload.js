'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nexo', {
  state: () => ipcRenderer.invoke('nexo:state'),
  action: (input) => ipcRenderer.invoke('nexo:action', input),
  layout: (bounds) => ipcRenderer.send('nexo:layout', bounds),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('nexo:state', listener);
    return () => ipcRenderer.removeListener('nexo:state', listener);
  },
  onShortcut: (callback) => {
    const listener = (_event, action) => callback(action);
    ipcRenderer.on('nexo:shortcut', listener);
    return () => ipcRenderer.removeListener('nexo:shortcut', listener);
  }
});
