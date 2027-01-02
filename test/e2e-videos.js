'use strict';

/* التنزيل على البرنامج الحقيقي من موقع على نفس الجهاز: الدولاب، قائمة الاختيار، زر الإلغاء، رسائل الفشل،
   النافذة المعزولة، والإغلاق بنص التنزيل. بدون ماوس حقيقي ولا إنترنت.
   التشغيل: npm run test:e2e:videos     (SHOTS=مجلد لحفظ لقطات) */

const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.versions.electron) {
  const { spawn, spawnSync } = require('child_process');
  const { makeFiles, serve } = require('./mediaserver');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-e2e-videos-'));
  (async () => {
    const files = await makeFiles(path.join(dir, 'files'));
    const site = await serve(files);
    const run = (scenario, folder = scenario) =>
      new Promise((resolve) => {
        const userData = path.join(dir, folder);
        const videos = path.join(userData, 'فيديوهات');
        fs.mkdirSync(videos, { recursive: true });
        fs.writeFileSync(path.join(userData, 'prefs.json'), JSON.stringify({ seenIntro: true, downloadDir: videos }));
        const child = spawn(require('electron'), [__filename], {
          env: {
            ...process.env, SCENARIO: scenario, SITE: site.url, VIDEOS: videos,
            CONVERTER_ALLOW_LOCAL: site.host, CONVERTER_USER_DATA: userData, CONVERTER_SKIP_SAVE_DIALOG: '1',
            CONVERTER_TEST_LOG: path.join(userData, 'test.log'),
          },
        });
        let text = '';
        for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', (d) => (text += d));
        const timer = setTimeout(() => child.kill(), 60000);
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ code, text });
        });
      });
    let failed = 0;
    const report = (name, { code, text }) => {
      console.log(`— ${name} —\n${(text.match(/^ {2}(OK|FAIL).*$/gm) || []).join('\n')}`);
      if (code === 0) return;
      failed += 1;
      console.log(`  FAIL خرج بـ ${code}\n${text.slice(-3000)}`);
    };
    const runs = {
      pick: async () => report('pick', await run('pick')),
      cancel: async () => report('cancel', await run('cancel')),
      queue: async () => report('queue', await run('queue')),
      errors: async () => report('errors', await run('errors')),
      // إطفاء البرنامج بنص التنزيل، وبعدها تشغيله من جديد بنفس الإعدادات
      quit: async () => {
        report('quit', await run('quit'));
        await new Promise((r) => setTimeout(r, 1000));
        const ps = `@(Get-CimInstance Win32_Process -Filter "Name='yt-dlp.exe' OR Name='ffmpeg.exe'" | Where-Object { $_.CommandLine -like '*${path.join(path.basename(dir), 'quit')}*' }).Count`;
        const left = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true }).stdout.trim();
        report('بعد الإطفاء', { code: left === '0' ? 0 : 1, text: `  ${left === '0' ? 'OK ' : 'FAIL'} عمليات ضلت شغّالة: ${left}` });
        report('restart', await run('restart', 'quit'));
      },
    };
    await Promise.all(Object.entries(runs).filter(([name]) => !process.argv[2] || name === process.argv[2]).map(([, start]) => start()));
    site.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    console.log(failed ? `❌ فشل ${failed}` : '✅ تنزيل الفيديو شغّال على البرنامج');
    process.exit(failed ? 1 : 0);
  })();
  return;
}

const { app, BrowserWindow, globalShortcut, ipcMain, screen, session, shell } = require('electron');
const { SCENARIO, SITE, VIDEOS, SHOTS } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function assert(cond, label) {
  console.log(`  ${cond ? 'OK ' : 'FAIL'} ${label}`);
  if (!cond) failures += 1;
}

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.getVersion = () => require('../package.json').version;
require('../src/updater').checkForUpdates = async () => ({ current: app.getVersion(), latest: app.getVersion(), available: false, mode: 'installed' });

// اختصار التنزيل: منمسك دالته الحقيقية بدون ما نسجّل اختصار على الجهاز، والحافظة وهمية
const hotkeys = new Map();
globalShortcut.register = (accel, fn) => { hotkeys.set(accel, fn); return true; };
let copied = '';
require('../src/clipboard').readClipboardText = async () => copied;
// كل مرة الشريط صار شفاف للنقرات (true) أو بينكبس (false)
const passThrough = [];
const realIgnore = BrowserWindow.prototype.setIgnoreMouseEvents;
BrowserWindow.prototype.setIgnoreMouseEvents = function (ignore, options) {
  if (this === windowOf('hud')) passThrough.push(ignore);
  return realIgnore.call(this, ignore, options);
};

require('../src/main.js');

const windowOf = (name) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(`/ui/${name}/`));
const js = (name, code) => windowOf(name).webContents.executeJavaScript(code);
const logFile = process.env.CONVERTER_TEST_LOG;
const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const count = (event) => log().filter((e) => e.event === event).length;
const last = (event) => log().filter((e) => e.event === event).pop();
const saved = () => fs.readdirSync(VIDEOS).sort();
async function until(fn, ms = 30000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(60)) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
  }
  return null;
}
/** كل البطاقات بالترتيب، و hud() آخر وحدة */
const cards = () => js('hud', `[...document.querySelectorAll('.island')].map((c) => { const t = (name) => c.querySelector('.' + name); return { status: c.dataset.status, title: t('hud-title').textContent, sub: t('hud-sub').textContent, detail: t('hud-detail').textContent,
  percent: t('hud-percent').textContent, fill: parseFloat(t('hud-fill').style.width), thumb: t('lead-thumb').hidden ? 0 : t('lead-thumb').naturalWidth, actions: [...c.querySelectorAll('.hud-action')].map((b) => b.textContent).join(),
  cancel: !t('hud-cancel').hidden, box: JSON.parse(JSON.stringify(t('hud-cancel').getBoundingClientRect())),
  cut: t('hud-detail').scrollHeight > t('hud-detail').clientHeight + 1 }; })`);
const hud = async () => (await cards()).pop();
async function shot(name, file) {
  if (!SHOTS) return;
  await sleep(400);
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, `${file}.png`), (await windowOf(name).webContents.capturePage()).toPNG());
}
/** نسخ الرابط ← الاختصار ← الدولاب ← الجودة */
async function start(link, targetId = 'video1080', { wait = true } = {}) {
  if (wait) await until(() => log().filter((e) => /^download-(?:done|error|cancel|cancelled)$/.test(e.event)).length >= count('download'));
  await sleep(150);
  copied = `شوف هاد ${link}`;
  await [...hotkeys].find(([accel]) => /Shift\+V$/.test(accel))[1]();
  await until(() => windowOf('radial').isVisible(), 5000);
  ipcMain.emit('overlay:pick', {}, targetId);
}
/** المؤشر وهمي: البرنامج بيسأل ويندوز عن مكانه، مش أحداث الصفحة */
let cursor = null;
const mouse = (type, box, extra = {}) => {
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  const window = windowOf('hud').getBounds();
  cursor = { x: window.x + x, y: window.y + y };
  windowOf('hud').webContents.sendInputEvent({ type, x, y, ...extra });
};

const SCENARIOS = {
  async pick() {
    await start(`${SITE}/embed`);
    assert(await until(() => count('download-done') === 1), 'صفحة فيها فيديو مضمّن نزلت');
    assert(saved().join() === 'صفحة فيها فيديو.mp4', `الاسم من عنوان الصفحة (${saved()})`);
    const done = await hud();
    assert(done.status === 'done' && done.title === 'تم تنزيل الفيديو' && !done.cancel && done.actions === 'فتح الملف,فتح المجلد', `نتيجة الشريط (${JSON.stringify(done)})`);

    // أكتر من فيديو
    await start(`${SITE}/two`);
    const picker = await until(() => windowOf('picker'));
    assert(!!picker && (await cards()).every((c) => c.status === 'done'), 'فيديوهين بالصفحة: طلعت القائمة وبطاقتها اختفت');
    const rows = await until(() => js('picker', `(() => { const r = [...document.querySelectorAll('.video')].map((e) => [e.querySelector('.name').textContent, e.querySelector('.time').textContent, e.querySelector('img').naturalWidth > 100]); return r.length === 2 && r.every((x) => x[2]) && r; })()`), 15000);
    assert(JSON.stringify(rows) === '[["فيديوهين 1","0:02",true],["فيديوهين 2","0:02",true]]', `كل فيديو بصورته ومدته (${JSON.stringify(rows)})`);
    await shot('picker', 'picker');
    assert(count('download-done') === 1 && saved().length === 1, 'ما نزل شي قبل الاختيار');
    await js('picker', `document.getElementById('all').click(); document.getElementById('done').click()`);
    assert(/متأكد/.test(await js('picker', `document.getElementById('ask').textContent`)), 'القائمة الكاملة بتسأل قبل');
    js('picker', `document.getElementById('done').click()`).catch(() => {});
    assert(await until(() => count('download-done') === 2) && saved().includes('فيديوهين 1.mp4') && saved().includes('فيديوهين 2.mp4'), `نزلوا الاتنين (${saved()})`);
    const both = await hud();
    assert(both.title === 'نزل فيديوهين' && last('download-done').outputs === 2, `النتيجة (${JSON.stringify(both)})`);

    // فيديو ما بيبين إلا لما الصفحة تشتغل
    await start(`${SITE}/player`, 'audio');
    assert(await until(() => saved().includes('مشغّل بيبني الرابط.mp3')), `النافذة المعزولة لقطته، و MP3 (${saved()})`);
  },

  async cancel() {
    await start(`${SITE}/media/slow.mp4`);
    const running = await until(async () => { const h = await hud(); return h.percent && /\d.*[KM]?B\/s/.test(h.detail) && h; });
    assert(running && running.cancel && /^\d+%$/.test(running.percent), `النسبة والسرعة وزر الإلغاء (${JSON.stringify(running)})`);
    await shot('hud', 'hud-running');
    assert(passThrough.length && passThrough.every(Boolean), 'الشريط شفاف للنقرات');
    mouse('mouseMove', running.box);
    assert(await until(() => passThrough.includes(false), 3000), 'والماوس فوق الزر: الزر بينكبس');
    mouse('mouseMove', { x: 5, y: 100, width: 0, height: 0 });
    assert(await until(() => passThrough[passThrough.length - 1] === true, 3000), 'وبعد ما يبعد: رجع شفاف');
    mouse('mouseMove', running.box);
    mouse('mouseDown', running.box, { button: 'left', clickCount: 1 });
    mouse('mouseUp', running.box, { button: 'left', clickCount: 1 });
    const pressed = Date.now();
    assert(await until(() => count('download-cancelled') === 1, 8000), `الزر لغى التنزيل (${Date.now() - pressed}ms)`);
    await sleep(300);
    assert(passThrough[passThrough.length - 1] === true && !windowOf('hud').isVisible() && !saved().length, `الشريط اختفى وما ضل ملف (${saved()})`);
  },

  async queue() {
    // البطاقة مع اللصق، قبل اختيار الجودة. وإذا الدولاب تسكّر بتروح
    copied = `${SITE}/embed`;
    await [...hotkeys].find(([accel]) => /Shift\+V$/.test(accel))[1]();
    const early = await until(async () => { const c = await hud(); return c && c.title === 'صفحة فيها فيديو' && c; });
    assert(early && early.status === 'preparing' && count('download') === 0, `العنوان بيّن قبل اختيار الجودة (${JSON.stringify(early)})`);
    ipcMain.emit('overlay:cancel', {});
    assert(await until(() => !windowOf('hud').isVisible(), 3000), 'تسكّر الدولاب بدون اختيار: البطاقة راحت');

    for (let i = 0; i < 3; i += 1) await start(`${SITE}/media/slow.mp4?n=${i}`, 'video1080', { wait: false });
    const states = async () => (await cards()).map((c) => c.status).join();
    assert(await until(async () => (await states()) === 'downloading,downloading,queued', 15000), `اتنين مع بعض والتالت بالدور (${await states()})`);
    await until(async () => (await cards()).slice(0, 2).every((c) => c.percent));
    await shot('hud', 'hud-queue');
    assert(windowOf('hud').getBounds().height > 112, `الشريط كبر حتى يوسعهم (${windowOf('hud').getBounds().height})`);
    // زر إلغاء البطاقة التانية بيلغيها هي بس
    const [, second] = await cards();
    mouse('mouseMove', second.box);
    await until(() => passThrough[passThrough.length - 1] === false, 3000);
    mouse('mouseDown', second.box, { button: 'left', clickCount: 1 });
    mouse('mouseUp', second.box, { button: 'left', clickCount: 1 });
    assert(await until(() => count('download-cancelled') === 1, 8000) && await until(async () => (await states()) === 'downloading,downloading'), `انلغت التانية بس، والتالتة بلّشت (${await states()})`);
    assert(saved().length === 2, `ملفات مؤقتة للاتنين الشغّالين بس (${saved().length})`);
    // النسبة ما بترجع لورا
    let last = 0;
    let back = false;
    for (let i = 0; i < 20; i += 1) {
      const [{ fill }] = await cards();
      if (fill < last) back = true;
      last = fill;
      await sleep(80);
    }
    assert(!back && last > 0, `النسبة بتزيد بس (${last}%)`);
    require('uiohook-napi').uIOhook.emit('keydown', { keycode: 1 });
    assert(await until(() => count('download-cancelled') === 2, 8000), 'Esc لآخر واحد');
    ipcMain.emit('overlay:cancel', {});
    assert(await until(() => count('download-cancelled') === 3 && !windowOf('hud').isVisible(), 8000) && !saved().length, `انلغى الكل وما ضل شي (${saved()})`);

    // أزرار النتيجة
    const opened = [];
    shell.openPath = async (file) => (opened.push(file), '');
    shell.showItemInFolder = (file) => opened.push(`folder:${file}`);
    for (const [index, name] of ['file', 'folder'].entries()) {
      await start(`${SITE}/media/clip.mp4`);
      await until(() => count('download-done') === index + 1);
      if (!index) await shot('hud', 'hud-done');
      await until(() => js('hud', `document.querySelector('.hud-action[data-action="${name}"]').click(); true`));
      await until(() => opened.length === index + 1, 3000);
    }
    assert(opened.join() === `${path.join(VIDEOS, 'clip.mp4')},folder:${path.join(VIDEOS, 'clip.mp4')}`, `فتح الملف وفتح المجلد (${opened})`);
  },

  async errors() {
    for (const [link, text] of [[`${SITE}/empty`, 'ما في فيديو بهالرابط.'], ['http://192.168.1.1/a.mp4', /عنوان داخلي/], [`${SITE}/members`, 'هذا الفيديو خاص ولا يمكن تحميله'], [`${SITE}/media/drm.mpd`, /DRM/]]) {
      const n = count('download-error');
      await start(link);
      await until(async () => count('download-error') === n + 1 && (await hud()).status === 'error');
      const h = await hud();
      assert(h.status === 'error' && !h.cut && (text instanceof RegExp ? text.test(h.detail) : h.detail === text), `${new URL(link).pathname}: ${h.detail}`);
      if (text === 'ما في فيديو بهالرابط.') await shot('hud', 'hud-error');
    }
    // انقطاع الإنترنت: كل اتصال بيمر من proxy ما بيرد، وشبكة الجهاز ما بتنلمس
    session.defaultSession.resolveProxy = async () => 'PROXY 127.0.0.1:9';
    await start('https://example.com/video');
    await until(() => count('download-error') === 5);
    await until(async () => (await hud()).detail.startsWith('ما في إنترنت'));
    assert((await hud()).detail === 'ما في إنترنت. تأكد من الاتصال وجرّب مرة تانية.', `بلا إنترنت: ${(await hud()).detail}`);
    assert(!saved().length, 'الفاشل ما ترك شي');
  },

  async quit() {
    await start(`${SITE}/media/slow.mp4`);
    assert(await until(async () => /^[1-9]\d*%$/.test((await hud()).percent)) && saved().length === 1, 'التنزيل شغّال، وهلأ البرنامج بينطفي');
  },

  async restart() {
    const temp = path.join(process.env.CONVERTER_USER_DATA, 'download-temp');
    assert(await until(() => !saved().length && !fs.existsSync(temp), 5000), 'التشغيل الجديد نظّف بقايا التنزيل المقطوع');
  },
};

app.whenReady().then(async () => {
  const realCursor = screen.getCursorScreenPoint.bind(screen);
  screen.getCursorScreenPoint = () => cursor || realCursor();
  await until(() => windowOf('radial') && hotkeys.size);
  await sleep(500);
  await SCENARIOS[SCENARIO]();
  app.on('will-quit', () => app.exit(failures ? 1 : 0));
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(2);
});
