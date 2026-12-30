'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  list: () => ipcRenderer.invoke('picker:list'),
  preview: (index) => ipcRenderer.invoke('picker:preview', index),
  done: (indexes) => ipcRenderer.send('picker:done', indexes),
  cancel: () => ipcRenderer.send('picker:cancel'),
  getFontConfig: () => ipcRenderer.invoke('app:font-config'),
});
