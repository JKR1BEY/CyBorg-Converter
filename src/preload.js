'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');
const shortcuts = require('./shortcuts');

contextBridge.exposeInMainWorld('api', {
  /* مسار الملف الحقيقي من كائن File */
  pathForFile(file) {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file);
      }
    } catch (_) {
      /* fallback */
    }
    return file.path || '';
  },

  /* الطبقة (دولاب / منيو) */
  overlayReady() {
    return ipcRenderer.invoke('overlay:ready');
  },
  onShow(cb) {
    ipcRenderer.on('overlay:show', (_e, d) => cb(d));
  },
  onHide(cb) {
    ipcRenderer.on('overlay:hide', () => cb());
  },
  pick(targetId) {
    ipcRenderer.send('overlay:pick', targetId);
  },
  drop(files, target) {
    ipcRenderer.send('overlay:drop', { files, target });
  },
  noFiles() {
    ipcRenderer.send('overlay:noFiles');
  },
  cancel() {
    ipcRenderer.send('overlay:cancel');
  },
  onWheelMouseUp(cb) {
    ipcRenderer.on('wheel:mouseup', () => cb());
  },
  onProgress(cb) {
    ipcRenderer.on('job:progress', (_e, d) => cb(d));
  },
  onDone(cb) {
    ipcRenderer.on('job:done', (_e, d) => cb(d));
  },
  onError(cb) {
    ipcRenderer.on('job:error', (_e, d) => cb(d));
  },

  /* الإعدادات */
  getWheelSettings() {
    return ipcRenderer.invoke('settings:get');
  },
  saveWheelFormats(ids) {
    return ipcRenderer.invoke('settings:save', ids);
  },
  saveSettings(payload) {
    return ipcRenderer.invoke('settings:save', payload);
  },
  reorderFormats(order) {
    return ipcRenderer.invoke('settings:reorder', order);
  },
  shortcutDefaults() {
    return { ...shortcuts.DEFAULT_SHORTCUTS };
  },
  formatShortcut(value) {
    return shortcuts.formatShortcut(value);
  },
  closeSettings() {
    ipcRenderer.send('settings:close');
  },
  /** @param {object|null} draft التغييرات اللي ما انحفظت، أو null */
  setSettingsDraft(draft) {
    ipcRenderer.send('settings:dirty', draft);
  },
  restartApp() {
    return ipcRenderer.invoke('app:restart');
  },
  onRestarting(cb) {
    ipcRenderer.on('app:restarting', () => cb());
  },
  windowControl(action) {
    ipcRenderer.send('settings:window', action);
  },
  setContentHeight(height) {
    ipcRenderer.send('settings:content-height', height);
  },
  setShortcutRecording(recording) {
    ipcRenderer.send('settings:recording', !!recording);
  },
  onCapturedMouseButton(cb) {
    ipcRenderer.on('settings:capture-mouse', (_e, d) => cb(d));
  },
  onSettingsShown(cb) {
    ipcRenderer.on('settings:shown', () => {
      if (typeof cb === 'function') cb();
    });
  },

  /* حدود الاستخدام — قراءة بس */
  getLimits() {
    return ipcRenderer.invoke('limits:get');
  },
  onLimitsChanged(cb) {
    ipcRenderer.on('limits:changed', (_e, succeeded) => cb(succeeded));
  },
  openUpgradePage() {
    ipcRenderer.send('limits:upgrade');
  },

  /* الخط الموحّد (ثمانية) */
  getFontConfig() {
    return ipcRenderer.invoke('app:font-config');
  },

  /* التحديثات */
  getUpdateVersion() {
    return ipcRenderer.invoke('update:current');
  },
  checkForUpdates() {
    return ipcRenderer.invoke('update:check');
  },
  runUpdate() {
    return ipcRenderer.invoke('update:run');
  },
  openUpdatePage() {
    ipcRenderer.send('update:open-page');
  },
  onUpdateStatus(cb) {
    ipcRenderer.on('update:status', (_e, d) => cb(d));
  },

  /* النظام */
  reveal(filePath) {
    ipcRenderer.send('app:reveal', filePath);
  },
  openFile(filePath) {
    ipcRenderer.send('app:open', filePath);
  },
});
