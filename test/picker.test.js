'use strict';

/* نافذة اختيار الفيديوهات: الصور والمدد، التأكيد قبل القائمة الكاملة، والإلغاء — npm run test:picker (نافذة مخفية) */

const assert = require('assert');
const { app, BrowserWindow, ipcMain } = require('electron');
const { pickVideos } = require('../src/picker');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
const video = (title, extra = {}) => ({ title, duration: 0, thumbnail: '', live: false, audioOnly: false, entry: {}, ...extra });
const videos = (n) => Array.from({ length: n }, (_, i) => video(`فيديو ${i + 1}`, { duration: 60 + i }));

// النافذة ما بتطلع على شاشة المستخدم وقت الاختبار
for (const name of ['show', 'focus', 'setAlwaysOnTop']) BrowserWindow.prototype[name] = () => {};

/** بيفتح النافذة وبيرجّع نتيجتها مع أدوات للتحكم فيها */
async function open(items, { total = items.length, preview = async (item) => item, title = 'قناة' } = {}) {
  const controller = new AbortController();
  const created = new Promise((resolve) => app.once('browser-window-created', (_e, win) => resolve(win)));
  const result = pickVideos({ title, items, total }, { host: 'example.com', preview, signal: controller.signal });
  const win = await created;
  win.webContents.setBackgroundThrottling(false);
  const errors = [];
  win.webContents.on('console-message', (e) => e.level === 'error' && errors.push(e.message));
  const js = (code) => win.webContents.executeJavaScript(code);
  for (let i = 0; i < 100 && !(await js('document.querySelectorAll(".video").length').catch(() => 0)); i += 1) await sleep(30);
  return {
    win,
    js,
    result,
    errors,
    abort: () => controller.abort(),
    click: (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`),
    row: (n) => js(`document.querySelectorAll('.video input')[${n}].click()`),
    key: (key, init = '') => js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, ${init} }))`).catch(() => {}),
    state: () =>
      js(`(() => { const t = (s) => { const e = document.querySelector(s); return e.hidden ? '' : e.textContent; };
        return { done: t('#done'), disabled: document.querySelector('#done').disabled, ask: t('#ask'), cancel: t('#cancel'), sub: t('#sub'), all: document.querySelector('#all').checked,
          checked: document.querySelectorAll('.video input:checked').length }; })()`),
  };
}

const CASES = {
  async 'الصفوف: عنوان ومدة وصورة، والبث الشغّال ما بينختار'() {
    const items = [
      video('عنوان <b>طويل</b>', { duration: 3725 }),
      video('بث', { live: true }),
      video('حلقة', { audioOnly: true }),
      video('Playlists'),
      video('طلع بث'),
    ];
    const asked = [];
    const preview = async (item) => {
      asked.push(items.indexOf(item));
      if (item === items[3]) return { ...item, list: 25 };
      if (item === items[4]) return { ...item, live: true };
      return { ...item, thumbnail: PIXEL, duration: item.duration || 31 };
    };
    const w = await open(items, { total: 300, preview });
    // المعاينات بتيجي وحدة وحدة، والجهاز المشغول بياخد أكتر من لحظة
    const ready = `[...document.querySelectorAll('.video img')].filter((i) => i.naturalWidth).length >= 2 && document.querySelectorAll('.video input:disabled').length >= 2`;
    for (let i = 0; i < 100 && !(await w.js(ready)); i += 1) await sleep(50);
    await sleep(300);
    const rows = await w.js(`[...document.querySelectorAll('.video')].map((r) => [r.querySelector('.name').textContent, r.querySelector('.time').textContent,
      r.querySelector('.note').textContent, r.querySelector('img').naturalWidth, r.querySelector('input').disabled])`);
    assert.deepStrictEqual(rows, [
      ['عنوان <b>طويل</b>', '1:02:05', '', 1, false],
      ['بث', '', 'بث مباشر لسا شغّال، ما بينحمّل هلق', 0, true],
      ['حلقة', '0:31', 'صوت بس، بينحفظ MP3', 1, false],
      ['Playlists', '', 'قائمة فيها 25 فيديو', 0, false],
      ['طلع بث', '', 'بث مباشر لسا شغّال، ما بينحمّل هلق', 0, true],
    ]);
    assert.deepStrictEqual(asked.sort(), [0, 2, 3, 4]);
    const state = await w.state();
    assert.ok(state.sub === 'أول 5 من 300 · قناة' && state.disabled && state.checked === 0, 'ولا فيديو مختار من البداية');
    await w.row(2);
    assert.strictEqual((await w.state()).done, 'تنزيل');
    w.click('#done').catch(() => {});
    assert.deepStrictEqual(await w.result, [items[2]]);
    assert.deepStrictEqual(w.errors, []);
  },
  async 'القائمة الكاملة ما بتنزل بدون تأكيد'() {
    const items = videos(4);
    const w = await open(items);
    await w.click('#all');
    assert.strictEqual((await w.state()).done, 'تنزيل 4');
    await w.click('#done');
    let state = await w.state();
    assert.ok(/كل القائمة \(4\)/.test(state.ask) && state.done === 'إي، حمّل 4' && state.cancel === 'رجوع', JSON.stringify(state));
    await w.click('#cancel');
    state = await w.state();
    assert.ok(!state.ask && state.checked === 4 && state.cancel === 'إلغاء');
    // تغيير الاختيار بيلغي السؤال، وجزء من القائمة بينزل فوراً
    await w.click('#done');
    await w.row(0);
    state = await w.state();
    assert.ok(!state.ask && !state.all && state.done === 'تنزيل 3');
    w.click('#done').catch(() => {});
    assert.deepStrictEqual(await w.result, items.slice(1));
  },
  async 'عدد كبير بيسأل كمان، و Enter المضغوط ما بيأكّد'() {
    const items = videos(30);
    const w = await open(items);
    for (let i = 0; i < 11; i += 1) await w.row(i);
    await w.key('Enter');
    assert.ok(/فيديوهات كتير \(11\)/.test((await w.state()).ask));
    await w.key('Enter', 'repeat: true');
    assert.ok((await w.state()).ask, 'لسا عم يسأل');
    w.key('Enter');
    assert.strictEqual((await w.result).length, 11);
  },
  async 'الصور بتنطلب بس للي ظاهر'() {
    const asked = new Set();
    const w = await open(videos(200), { preview: async (item) => asked.add(item.title) && item });
    await sleep(300);
    assert.ok(asked.size >= 5 && asked.size < 20, `${asked.size}`);
    await w.js(`document.getElementById('list').scrollTo(0, 1e6)`);
    await sleep(300);
    assert.ok(asked.has('فيديو 200') && asked.size < 40, `${asked.size}`);
    w.win.close();
    assert.strictEqual(await w.result, null);
  },
  async 'الإغلاق و Esc وإلغاء التنزيل من برّا: ما بينزل شي'() {
    const closers = [(w) => w.click('#close'), (w) => w.click('#cancel'), (w) => w.key('Escape'), (w) => w.win.close(), (w) => w.abort()];
    for (const close of closers) {
      const w = await open(videos(2));
      await w.row(0);
      Promise.resolve(close(w)).catch(() => {});
      assert.strictEqual(await w.result, null);
      assert.ok(w.win.isDestroyed());
    }
  },
};

(async () => {
  await app.whenReady();
  app.on('window-all-closed', () => {});
  ipcMain.handle('app:font-config', () => ({ family: 'IBM Plex Sans Arabic', stack: 'sans-serif', available: false, files: [] }));
  let count = 0;
  for (const [label, run] of Object.entries(CASES)) {
    await run();
    count += 1;
    console.log(`  OK  ${label}`);
  }
  console.log(`✅ نافذة الاختيار سليمة (${count})`);
  app.exit(0);
})().catch((err) => {
  console.error('❌', err);
  app.exit(1);
});
