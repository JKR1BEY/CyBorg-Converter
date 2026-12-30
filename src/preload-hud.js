'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/* واجهة الـ HUD (Dynamic Island) المعزولة — شفافة للنقرات إلا زر الإلغاء. */
contextBridge.exposeInMainWorld('hud', {
  ready() {
    return ipcRenderer.invoke('hud:ready');
  },
  onState(cb) {
    ipcRenderer.on('hud:state', (_e, state) => {
      if (typeof cb === 'function') cb(state);
    });
  },
  cancel() {
    ipcRenderer.send('hud:cancel');
  },
  overButton(over) {
    ipcRenderer.send('hud:over-button', over);
  },
  dismiss() {
    ipcRenderer.send('hud:dismiss');
  },
  reveal(filePath) {
    ipcRenderer.send('hud:reveal', filePath || '');
  },
  getFontConfig() {
    return ipcRenderer.invoke('app:font-config');
  },
});
