'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/* واجهة الـ HUD (Dynamic Island) المعزولة — شفافة للنقرات إلا أزرار البطاقات. */
contextBridge.exposeInMainWorld('hud', {
  ready() {
    return ipcRenderer.invoke('hud:ready');
  },
  onState(cb) {
    ipcRenderer.on('hud:state', (_e, state) => {
      if (typeof cb === 'function') cb(state);
    });
  },
  /** مكان المؤشر جوّا النافذة، من العملية الرئيسية */
  onCursor(cb) {
    ipcRenderer.on('hud:cursor', (_e, point) => cb(point));
  },
  cancel(key) {
    ipcRenderer.send('hud:cancel', key);
  },
  action(key, id) {
    ipcRenderer.send('hud:action', key, id);
  },
  overButton(over) {
    ipcRenderer.send('hud:over-button', over);
  },
  getFontConfig() {
    return ipcRenderer.invoke('app:font-config');
  },
});
