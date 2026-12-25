'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/* واجهة الـ HUD (Dynamic Island) المعزولة — ما بتلمس أي شي من واجهة الدولاب أو الإعدادات. */
contextBridge.exposeInMainWorld('hud', {
  ready() {
    return ipcRenderer.invoke('hud:ready');
  },
  onState(cb) {
    ipcRenderer.on('hud:state', (_e, state) => {
      if (typeof cb === 'function') cb(state);
    });
  },
  /* يفعّل استقبال النقر فقط فوق زر الإجراء (إلغاء/فتح المجلد/إغلاق) */
  setInteractive(enabled) {
    ipcRenderer.send('hud:interactive', !!enabled);
  },
  cancel() {
    ipcRenderer.send('hud:cancel');
  },
  dismiss() {
    ipcRenderer.send('hud:dismiss');
  },
  reveal(filePath) {
    ipcRenderer.send('hud:reveal', filePath || '');
  },
});
