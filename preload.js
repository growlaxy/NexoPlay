'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('nexo', {
  state: () => ipcRenderer.invoke('nexo:state'),
  action: (input) => ipcRenderer.invoke('nexo:action', input),
  dropExtension: (file,id,group) => {
    const filename=webUtils.getPathForFile(file);
    return ipcRenderer.invoke('nexo:action',{type:'extension-add',id,value:{mode:'drop',filename,group:group===true}});
  },
  layout: (bounds) => ipcRenderer.send('nexo:layout', bounds),
  onMetrics: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('nexo:metrics', listener);
    return () => ipcRenderer.removeListener('nexo:metrics', listener);
  },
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
