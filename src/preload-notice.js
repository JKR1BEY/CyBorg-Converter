'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getFontConfig: () => ipcRenderer.invoke('app:font-config'),
});

contextBridge.exposeInMainWorld('notice', {
  ready: () => ipcRenderer.invoke('notice:ready'),
  onState(cb) {
    ipcRenderer.on('notice:state', (_e, state) => cb(state));
  },
  resize: (height) => ipcRenderer.send('notice:resize', height),
  /** @param {'update'|'later'|'hide'|'page'|'upgrade'|'settings'} action */
  action(action) {
    ipcRenderer.send('notice:action', action);
  },
});
