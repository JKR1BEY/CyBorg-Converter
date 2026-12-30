'use strict';

/** نافذة اختيار الفيديوهات لما الرابط يكون فيه أكتر من واحد. */

const path = require('path');
const { BrowserWindow } = require('electron');
const { formatEta } = require('./download');
const { countText } = require('./limits/messages');
const { showOnTop } = require('./showontop');

const ROW = 88;
const AROUND = 190; // العنوان والأزرار

/** اللي بينعرض بالصف. list: كم فيديو جوّا العنصر إذا كان هو نفسه قائمة */
function shown({ title, thumbnail = '', duration, live, audioOnly, list = 0 }) {
  const note =
    (live && 'بث مباشر لسا شغّال، ما بينحمّل هلق') ||
    (list && `قائمة فيها ${countText(list, 'video')}`) ||
    (audioOnly && 'صوت بس، بينحفظ MP3') ||
    '';
  return { title, thumbnail, time: duration ? formatEta(duration) : '', note, live };
}

/**
 * @param {{ title: string, items: object[], total: number }} found نتيجة DownloadSession.find
 * @param {{ host: string, preview: (item: object) => Promise<object>, signal: AbortSignal }} o
 * @returns {Promise<object[] | null>} المختار، أو null إذا المستخدم سكّرها
 */
function pickVideos({ title, items, total }, { host, preview, signal }) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 640,
      height: Math.min(720, AROUND + items.length * ROW),
      minWidth: 480,
      minHeight: 360,
      useContentSize: true,
      show: false,
      frame: false,
      maximizable: false,
      title: 'اختيار الفيديوهات — محوّل الملفات',
      icon: path.join(__dirname, '..', 'assets', 'icon.png'),
      backgroundColor: '#0b0d14',
      webPreferences: {
        preload: path.join(__dirname, 'preload-picker.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setMenu(null);

    let choice = null;
    const { ipc } = win.webContents; // رسائل هالنافذة لحالها
    ipc.handle('picker:list', () => ({
      summary: [total > items.length ? `أول ${items.length} من ${total}` : countText(items.length, 'video'), title || host].join(' · '),
      items: items.map((item) => ({ ...shown(item), thumbnail: '' })), // الصورة بتيجي مع preview
    }));
    ipc.handle('picker:preview', async (_e, index) => {
      const info = items[index] && (await preview(items[index]));
      return info ? shown(info) : null;
    });
    ipc.on('picker:done', (_e, indexes) => {
      choice = items.filter((item, i) => indexes.includes(i) && !item.live);
      win.close();
    });
    ipc.on('picker:cancel', () => win.close());

    const abort = () => win.destroy();
    signal.addEventListener('abort', abort, { once: true });
    win.on('closed', () => {
      signal.removeEventListener('abort', abort);
      resolve(!signal.aborted && choice && choice.length ? choice : null);
    });
    win.once('ready-to-show', () => showOnTop(win));
    win.loadFile(path.join(__dirname, 'ui', 'picker', 'index.html')).catch(() => win.destroy());
  });
}

module.exports = { pickVideos };
