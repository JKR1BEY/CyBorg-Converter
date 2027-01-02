'use strict';

/* التحديث على البرنامج الحقيقي: رسالة أول تشغيل بعده (زبط، انفتح مرتين سوا، فشل، والمثبّت لسا شغّال)،
   فشل التنزيل من الإعدادات، والتحديث وفي فيديو عم يتنزّل، كبسولة الإصدار (ما في تحديث، بدون إنترنت، في تحديث)،
   التنزيل بالخلفية، والإعدادات اللي ما انحفظت.
   (التنزيل وتشغيل المثبّت نفسه بـ test/autoupdate.test.js)
   التشغيل: npm run test:e2e:update     (SHOTS=مجلد لحفظ لقطات) */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { version } = require('../package.json');
const RUNS = [
  // [السيناريو، آخر إصدار اشتغل، أثر التحديث، وسائط المثبّت]
  ['updated', '0.0.1', { from: '0.0.1', to: version }, ['--updated']],
  ['twice', '0.0.1', { from: '0.0.1', to: version }, ['--updated']],
  ['failed', version, { from: version, to: '99.0.0' }, ['--update-failed']],
  ['running', version, { from: version, to: '99.0.0' }, []],
  ['offline', version, null, []],
  ['busy', version, null, []],
  ['pill', version, null, []],
  ['background', version, null, []],
  ['restored', version, null, ['--updated']],
];

if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-e2e-update-'));
  let failed = 0;
  for (const [name, lastVersion, mark, args] of RUNS) {
    const userData = path.join(dir, name);
    fs.mkdirSync(path.join(userData, 'updates'), { recursive: true });
    fs.writeFileSync(path.join(userData, 'prefs.json'), JSON.stringify({ seenIntro: true, lastVersion }));
    if (mark) fs.writeFileSync(path.join(userData, 'updates', 'update-pending.json'), JSON.stringify({ ...mark, at: Date.now() - 40000 }));
    if (name === 'restored') fs.writeFileSync(path.join(userData, 'updates', 'settings-open.json'), JSON.stringify({ at: Date.now(), draft: { enabled: ['pdf'] } }));
    console.log(`— ${name} —`);
    const res = spawnSync(require('electron'), [__filename, ...args], {
      env: { ...process.env, SCENARIO: name, CONVERTER_USER_DATA: userData },
      encoding: 'utf8',
      timeout: 40000,
    });
    process.stdout.write((res.stdout.match(/^ {2}(OK|FAIL).*$/gm) || []).join('\n') + '\n');
    if (res.status !== 0) {
      failed += 1;
      console.log(`  FAIL خرج بـ ${res.status}\n${res.stderr.slice(0, 2500)}`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  console.log(failed ? `❌ فشل ${failed}` : '✅ البرنامج بيعرف شو صار بالتحديث');
  process.exit(failed ? 1 : 0);
}

const { app, BrowserWindow, ipcMain, dialog, globalShortcut } = require('electron');
const clipboard = require('../src/clipboard');
const { DownloadSession } = require('../src/download');
const { SiteSession } = require('../src/sites/session');
const updater = require('../src/updater');

const { SCENARIO, SHOTS, CONVERTER_USER_DATA } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function assert(cond, label) {
  console.log(`  ${cond ? 'OK ' : 'FAIL'} ${label}`);
  if (!cond) failures += 1;
}

app.getVersion = () => version;
const shortcuts = {};
globalShortcut.register = (accelerator, press) => {
  shortcuts[accelerator] = press;
  return true;
};
let pickers = 0;
dialog.showOpenDialog = async () => {
  pickers += 1;
  return { canceled: true, filePaths: [] };
};

const NEW_VERSION = { current: version, latest: '99.0.0', available: true, mode: 'installed' };
let checks = 0;
let answerCheck = async () => NEW_VERSION;
updater.checkForUpdates = () => {
  checks += 1;
  return answerCheck();
};
let downloads = 0;
updater.downloadUpdate = async () => {
  downloads += 1;
  if (SCENARIO === 'offline') throw new updater.UpdateError('NETWORK', 'net::ERR_INTERNET_DISCONNECTED');
  return { version: '99.0.0', name: 'update.exe', filePath: 'update.exe', size: 1, integrity: {} };
};
let installs = 0;
updater.applyUpdate = async () => {
  installs += 1;
  return { ok: true };
};
let finishVideo = null;
DownloadSession.prototype.find = async () => ({ title: '', items: [{ title: 'فيديو' }], total: 1 });
SiteSession.prototype.find = DownloadSession.prototype.find;
DownloadSession.prototype.download = (_item, { outFile }) => new Promise((resolve) => {
  finishVideo = () => resolve({ file: outFile, missing: 0 });
});
if (SCENARIO === 'busy') {
  clipboard.readClipboardText = async () => 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  process.env.CONVERTER_SKIP_SAVE_DIALOG = '1';
}
if (['busy', 'pill', 'background'].includes(SCENARIO)) {
  process.env.PORTABLE_EXECUTABLE_FILE = path.join(CONVERTER_USER_DATA, 'portable.exe'); // من المصدر ما في مثبّت، فمنمشي بمسار Portable
}
if (SCENARIO === 'twice') {
  // مساعد النسخ القديمة والمثبّت بيفتحوا البرنامج سوا، وويندوز بيسلّم الفتحة التانية بنص إنشاء نافذة الإشعار
  app.once('browser-window-created', () => openAgain());
  const later = setTimeout;
  global.setTimeout = (fn, ms, ...args) => later(fn, ms === 15000 ? 3000 : ms, ...args);
}

require('../src/main.js');

const windowsOf = (name) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.getURL().includes(`/ui/${name}/`));
const windowOf = (name) => windowsOf(name)[0];
async function until(fn, ms = 8000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(80)) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
  }
  return null;
}
const notice = (ms) => until(async () => {
  const w = windowOf('notice');
  return w && w.isVisible() && (await w.webContents.executeJavaScript('document.body.innerText')).replace(/\s+/g, ' ').trim();
}, ms);
async function shot(file) {
  if (!SHOTS) return;
  await sleep(500);
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, `${file}.png`), (await windowOf('notice').webContents.capturePage()).toPNG());
}
async function updateFromSettings() {
  ipcMain.emit('notice:action', {}, 'settings');
  await until(async () => ['available', 'error'].includes(await pill('.dataset.phase')));
  await pill('.click()');
}
const pill = (code) => windowOf('settings').webContents.executeJavaScript(`document.getElementById('updatePill')${code}`);
const STATE_FILE = path.join(CONVERTER_USER_DATA, 'updates', 'settings-open.json');
const pending = () => fs.existsSync(path.join(CONVERTER_USER_DATA, 'updates', 'update-pending.json'));
const openAgain = () => app.emit('second-instance', {}, [], '');

const SCENARIOS = {
  async updated() {
    const text = await notice();
    assert(/تم التحديث/.test(text) && text.includes(`v${version}`), `الإشعار: ${text}`);
    await shot('notice-updated');
    assert(!pending(), 'أثر التحديث انمسح');
    openAgain();
    await sleep(300);
    assert(pickers === 0 && /تم التحديث/.test(await notice()), 'فتحة تانية من مساعد النسخ القديمة ما بتطلّع نافذة اختيار ملفات');
    ipcMain.emit('notice:action', {}, 'settings');
    assert(await until(() => windowOf('settings') && windowOf('settings').isVisible() && !windowOf('notice')), 'زر الإشعار بيفتح الإعدادات');
  },
  async twice() {
    await notice();
    assert(windowsOf('notice').length === 1, `إشعار واحد بس (طلع ${windowsOf('notice').length})`);
    assert(await until(() => !windowsOf('notice').length), 'وبيختفي لحاله');
  },
  async failed() {
    const text = await notice();
    assert(/ما تم التحديث/.test(text) && /نسختك الحالية ضلت شغّالة/.test(text) && /جرّب مرة تانية/.test(text), `الإشعار: ${text}`);
    await shot('notice-failed');
    assert(!pending(), 'ما بينعاد الإشعار بكل تشغيل');
    openAgain();
    assert(await until(() => pickers === 1), 'فتح البرنامج مرة تانية بيطلّع نافذة اختيار الملفات متل العادة');
  },
  async running() {
    assert(!(await notice(2500)) && pending(), 'المثبّت ممكن لسا شغّال: ولا رسالة، ومنرجع نفحص بعدين');
  },
  async offline() {
    await updateFromSettings();
    const text = await notice();
    assert(/انقطع الاتصال/.test(text) && /نسختك الحالية ضلت شغّالة/.test(text), `السبب بيبين والإعدادات مفتوحة: ${text}`);
    assert(/^error .*اضغط لإعادة المحاولة/.test(`${await pill('.dataset.phase')} ${await pill('.title')}`) && downloads === 2, `والكبسولة بتعرض إعادة المحاولة (${downloads})`);
  },
  async busy() {
    const { exit } = app;
    let quits = 0;
    app.exit = () => {
      quits += 1;
    };
    shortcuts[await until(() => Object.keys(shortcuts).find((k) => k.endsWith('+V')))]();
    await until(() => windowOf('radial').isVisible());
    ipcMain.emit('overlay:pick', {}, 'video1080');
    assert(await until(() => finishVideo), 'في فيديو عم يتنزّل');
    await updateFromSettings();
    assert(await until(async () => (await pill('.dataset.phase')) === 'waiting'), `التحديث جاهز والكبسولة: ${await pill('.title')}`);
    await sleep(1500);
    assert(installs === 0 && quits === 0, 'ما تثبّت ولا سكّر البرنامج والفيديو شغّال');
    finishVideo();
    assert(await until(() => installs === 1 && quits === 1), 'أول ما خلص الفيديو تثبّت وسكّر لحاله');
    app.exit = exit;
  },
  async pill() {
    const { exit } = app;
    let quits = 0;
    app.exit = () => {
      quits += 1;
    };
    const look = async () => `${await pill('.dataset.phase')} | ${await pill('.title')}`;
    const becomes = (phase) => until(async () => (await pill('.dataset.phase')) === phase && look());
    const press = () => pill('.click()');

    answerCheck = async () => ({ current: version, latest: version, available: false, mode: 'installed' });
    ipcMain.emit('notice:action', {}, 'settings');
    await becomes('latest');
    const before = checks;
    let release = null;
    answerCheck = () => new Promise((resolve) => { release = () => resolve({ current: version, latest: version, available: false, mode: 'installed' }); });
    await press();
    const during = await becomes('checking');
    await press();
    await sleep(200);
    release();
    const latest = await becomes('latest');
    assert(checks === before + 1 && during && /البرنامج محدّث/.test(latest), `ما في تحديث: فحص واحد رغم الضغط المكرر (${latest})`);

    answerCheck = async () => { throw new updater.UpdateError('NETWORK', 'net::ERR_INTERNET_DISCONNECTED'); };
    await press();
    const offline = await becomes('error');
    assert(/انقطع الاتصال/.test(offline), `بدون إنترنت: ${offline}`);

    answerCheck = async () => NEW_VERSION;
    await Promise.all([press(), press(), press()]);
    assert(await until(() => installs === 1 && quits === 1), 'رجع الإنترنت: ضغطة وحدة فحصت ونزّلت وثبّتت، والبرنامج بيسكّر ليرجع يفتح');
    assert(downloads === 1, 'والضغط المكرر ما عمل تنزيل تاني');
    app.exit = exit;
  },
  async background() {
    const { exit } = app;
    let quits = 0;
    app.exit = () => {
      quits += 1;
    };
    ipcMain.emit('notice:action', {}, 'settings');
    assert(await until(async () => downloads === 1 && (await pill('.dataset.phase')) === 'available'), `نزل لحاله بالخلفية: ${await pill('.title')}`);
    await sleep(500);
    assert(installs === 0 && quits === 0 && !windowOf('notice'), 'وما تثبّت ولا طلّع شي بدون ضغطة');
    await windowOf('settings').webContents.executeJavaScript(`document.querySelector('input[data-id="rar"]').click()`);
    await pill('.click()');
    assert(await until(() => installs === 1 && quits === 1) && downloads === 1, 'الضغطة ثبّتته بدون تنزيل تاني');
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    assert(state.draft && Array.isArray(state.draft.enabled), 'والتغييرات اللي ما انحفظت محفوظة للتشغيل الجاي');
    app.exit = exit;
  },
  async restored() {
    const settings = await until(() => windowOf('settings') && windowOf('settings').isVisible() && windowOf('settings'));
    const picked = () => settings.webContents.executeJavaScript(`[...document.querySelectorAll('input[data-id]')].filter((i) => i.checked).map((i) => i.dataset.id).join()`);
    assert(await until(async () => (await picked()) === 'pdf'), 'الإعدادات رجعت انفتحت مع التغييرات اللي ما انحفظت');
    assert(!fs.existsSync(STATE_FILE), 'ومرة وحدة بس');
  },
};

app.whenReady().then(async () => {
  await SCENARIOS[SCENARIO]();
  app.on('will-quit', () => app.exit(failures ? 1 : 0));
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(2);
});
