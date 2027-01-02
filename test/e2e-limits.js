'use strict';

/* الحدود على البرنامج الحقيقي: السحب، الحفظ، الإلغاء، الإغلاق المفاجئ، الإشعار، والبطاقة.
   التحويل حقيقي؛ تنزيل الفيديو وهمي (بدون إنترنت).
   التشغيل: npm run test:e2e:limits     (SHOTS=مجلد لحفظ لقطات) */

const fs = require('fs');
const os = require('os');
const path = require('path');

const RUNS = [
  // [السيناريو، متغيرات البيئة، بنفس مجلد الإعدادات تبع]
  ['member', { CONVERTER_LIMITS: '1' }],
  ['crash', { CONVERTER_LIMITS: '1', CONVERTER_RANK: 'supporter' }],
  ['recovered', { CONVERTER_LIMITS: '1', CONVERTER_RANK: 'supporter' }, 'crash'],
  ['dev', { CONVERTER_LIMITS: '1', CONVERTER_RANK: 'dev' }],
  ['off', {}],
];

if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-e2e-limits-'));
  let failed = 0;
  const only = process.argv[2];
  for (const [name, env, reuse] of RUNS.filter(([id]) => !only || id === only)) {
    const userData = path.join(dir, reuse || name);
    fs.mkdirSync(userData, { recursive: true });
    if (!reuse) fs.writeFileSync(path.join(userData, 'prefs.json'), '{"seenIntro":true}');
    console.log(`— ${name} —`);
    const clean = { ...process.env };
    delete clean.CONVERTER_LIMITS;
    delete clean.CONVERTER_RANK;
    const res = spawnSync(require('electron'), [__filename], {
      env: {
        ...clean, ...env, SCENARIO: name, WORK: path.join(dir, `work-${name}`),
        CONVERTER_USER_DATA: userData, CONVERTER_OPEN_SETTINGS: '1', CONVERTER_SKIP_SAVE_DIALOG: '1', CONVERTER_TOOL_FORMATS: 'heic,dng,rar',
        CONVERTER_TEST_LOG: path.join(dir, `${name}.log`),
      },
      encoding: 'utf8',
      timeout: 60000,
    });
    process.stdout.write((res.stdout.match(/^ {2}(OK|FAIL).*$/gm) || []).join('\n') + '\n');
    // سيناريو crash بيقتل حاله عن قصد
    const ok = name === 'crash' ? /^ {2}OK.*بينقطع فجأة/m.test(res.stdout) && !/FAIL/.test(res.stdout) : res.status === 0;
    if (!ok) {
      failed += 1;
      console.log(`  FAIL خرج بـ ${res.status}\n${res.stderr.slice(0, 2500)}`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  console.log(failed ? `❌ فشل ${failed}` : '✅ الحدود شغّالة على البرنامج');
  process.exit(failed ? 1 : 0);
}

const { app, BrowserWindow, ipcMain, globalShortcut } = require('electron');
const { DOWNLOAD_TARGETS, DownloadSession } = require('../src/download');
const { SiteSession } = require('../src/sites/session');
const { DownloadError } = require('../src/dlerrors');
const updater = require('../src/updater');

const { SCENARIO, WORK, SHOTS } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function assert(cond, label) {
  console.log(`  ${cond ? 'OK ' : 'FAIL'} ${label}`);
  if (!cond) failures += 1;
}

// نافذة مغطية بنافذة تانية بتوقف رسمها، فاللقطة بتطلع قديمة
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.getVersion = () => require('../package.json').version;
updater.checkForUpdates = async () => ({ current: app.getVersion(), latest: app.getVersion(), available: false, mode: 'installed' });
let downloads = 0;
let downloadResult = 'ok'; // ok | fail | hang
DownloadSession.prototype.find = async () => ({ title: '', items: [{ title: 'فيديو' }], total: 1 });
SiteSession.prototype.find = DownloadSession.prototype.find;
DownloadSession.prototype.download = async function (_item, { outFile }) {
  downloads += 1;
  if (downloadResult === 'fail') throw new DownloadError('blocked');
  if (downloadResult === 'hang') {
    await new Promise((_resolve, reject) => {
      this.signal.addEventListener('abort', () => reject(Object.assign(new Error('أُلغي'), { cancelled: true })));
    });
  }
  return { file: outFile, missing: 0 };
};

// اختصار التنزيل: منمسك دالته الحقيقية بدون ما نسجّل اختصار على الجهاز، والحافظة وهمية
const hotkeys = new Map();
globalShortcut.register = (accel, fn) => { hotkeys.set(accel, fn); return true; };
require('../src/clipboard').readClipboardText = async () => 'https://example.com/v';

require('../src/main.js');

const windowOf = (name) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(`/ui/${name}/`));
const js = (name, code) => windowOf(name).webContents.executeJavaScript(code);
const card = () => js('settings', `(() => {
  const t = (id) => document.getElementById(id);
  const row = (id) => [t(id).title, ...[...t(id).querySelectorAll('.dot')].map((d) => d.dataset.state), ...(t(id).querySelector('.usage-note').hidden ? [] : ['خلص'])].join(' | ');
  return {
    loaded: 'rank' in t('usagePanel').dataset, rank: t('usageRank').hidden ? '' : t('usageRank').textContent, reset: t('usageReset').textContent,
    infinity: t('usagePanel').querySelectorAll('.infinity').length,
    convert: row('usageConvert'),
    download: row('usageDownload'),
    upgrade: !t('upgradeBtn').hidden,
  };
})()`);
/** كم مرة ومضت كل نقطة غير محدودة: [إجمالي غير متوقع، تحويل، تنزيل] */
const watchFlashes = () => js('settings', `(() => {
  window.flashed = [0, 0, 0];
  const real = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const row = options.pseudoElement === '::after' ? this.closest('.usage-row') : null;
    window.flashed[row ? ['', 'usageConvert', 'usageDownload'].indexOf(row.id) : 0] += 1;
    return real.call(this, frames, options);
  };
})()`);
const flashes = () => js('settings', 'window.flashed');
const usageFile = () => path.join(process.env.CONVERTER_USER_DATA, 'usage-dev.json');
const usage = () => JSON.parse(fs.readFileSync(usageFile(), 'utf8'));
const events = (name) => fs.readFileSync(process.env.CONVERTER_TEST_LOG, 'utf8').split('\n').filter((l) => l.includes(`"event":"${name}"`)).length;
async function until(fn, ms = 8000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(80)) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
  }
  return null;
}
/** نفس رسالة الدولاب لما ينفلت عليه ملف */
const drop = (files, target = 'jpg') => ipcMain.emit('overlay:drop', {}, { files, target });
/** الاختصار ← الدولاب ← اختيار الجودة */
async function startDownload() {
  await [...hotkeys].find(([accel]) => /Shift\+V$/.test(accel))[1]();
  await sleep(100);
  ipcMain.emit('overlay:pick', {}, DOWNLOAD_TARGETS[0].id);
}
const notice = () => until(async () => {
  const w = windowOf('notice');
  return w && w.isVisible() && (await w.webContents.executeJavaScript('document.body.innerText')).replace(/\s+/g, ' ').trim();
});
async function shot(name, file) {
  if (!SHOTS) return;
  if (name === 'settings') await until(() => js(name, `document.getElementById('updatePill').dataset.phase === 'latest'`));
  await sleep(500);
  windowOf(name).webContents.invalidate();
  await sleep(400);
  fs.mkdirSync(SHOTS, { recursive: true });
  for (let i = 0; i < 6; i += 1) {
    try {
      fs.writeFileSync(path.join(SHOTS, `${file}.png`), (await windowOf(name).webContents.capturePage()).toPNG());
      return;
    } catch (_) {
      await sleep(300);
    }
  }
}

const idle = (n) => until(() => !usage().reservations.length && (n === undefined || usage().used.convert === n));

const SCENARIOS = {
  async member(files) {
    const first = await until(async () => { const c = await card(); return c.loaded && c; });
    assert(first.rank === 'عضو' && first.convert === 'باقي 2 من تحويلين اليوم | ready | ready' && first.download === 'باقي 1 من تحميل واحد اليوم | ready' && /منتصف الليل/.test(first.reset) && !first.upgrade,
      `بطاقة العضو، وزر الترقية مخفي (${JSON.stringify(first)})`);
    await shot('settings', 'member');

    drop(files.slice(0, 3));
    const many = await notice();
    assert(/اخترت 3 ملفات وباقي لك تحويلين/.test(many) && !fs.existsSync(path.join(WORK, '0.jpg')), `ملفات أكتر من الرصيد: ${many}`);
    await shot('notice', 'notice-insufficient');

    fs.writeFileSync(files[3], 'مش صورة');
    drop([files[3]]);
    assert(await until(() => events('error') === 1) && await idle(0), 'التحويل الفاشل رجّع الرصيد');

    drop(files.slice(0, 1));
    assert(await idle(1), 'تحويل ناجح انحسب');
    assert(fs.existsSync(path.join(WORK, '0.jpg')), 'الملف طلع');
    assert(await until(async () => (await card()).convert === 'باقي 1 من تحويلين اليوم | ready | spent'), 'نقطة انطفت لحالها والنافذة مفتوحة');

    downloadResult = 'fail';
    await startDownload();
    assert(await until(() => events('download-error') === 1) && await idle() && usage().used.download === 0, 'التنزيل الفاشل رجّع الرصيد');
    downloadResult = 'hang';
    await startDownload();
    assert(await until(() => downloads === 2 && usage().reservations.length === 1), 'التنزيل محجوز وهو شغّال');
    assert(await until(async () => (await card()).download === 'باقي 0 من تحميل واحد اليوم | held'), 'نقطة التنزيل الشغّال بتبيّن محجوزة');
    ipcMain.emit('hud:cancel', {}, 'download-2');
    assert(await until(() => events('download-cancelled') === 1) && await idle() && usage().used.download === 0, 'التنزيل الملغي رجّع الرصيد');
    assert(await until(async () => (await card()).download === 'باقي 1 من تحميل واحد اليوم | ready'), 'ورجعت نقطته ضوّت');
    downloadResult = 'ok';
    await startDownload();
    assert(await until(() => usage().used.download === 1), 'تنزيل ناجح انحسب');
    await sleep(300);
    await startDownload();
    assert(await until(async () => /خلصت تحميلاتك لليوم/.test(await notice())) && downloads === 3, 'التنزيل التاني انمنع قبل ما يبلّش');

    drop([files[1]]);
    assert(await idle(2), 'التحويل التاني انحسب');
    await sleep(300);
    drop([files[2]]);
    const done = await until(async () => { const t = await notice(); return /خلصت تحويلاتك لليوم/.test(t) && t; });
    assert(done && /منتصف الليل/.test(done) && !fs.existsSync(path.join(WORK, '2.jpg')), `إشعار انتهاء الحد: ${done}`);
    assert(!/ترقية/.test(done), 'زر الترقية مخفي بالإشعار');
    await shot('notice', 'notice-exhausted');
    await sleep(300);
    const empty = await card();
    assert(empty.convert === 'باقي 0 من تحويلين اليوم | spent | spent | خلص' && empty.download === 'باقي 0 من تحميل واحد اليوم | spent | خلص', `البطاقة عند انتهاء الحد (${JSON.stringify(empty)})`);
    await shot('settings', 'member-empty');
    const api = await js('settings', `Object.keys(window.api).filter((k) => /limit|rank|usage|upgrade/i.test(k)).sort().join()`);
    assert(api === 'getLimits,onLimitsChanged,openUpgradePage', `الواجهة بتقرأ بس (${api})`);
  },

  async crash(files) {
    drop(files.slice(0, 2));
    assert(await idle(2), 'تحويلين للداعم');
    await sleep(300);
    downloadResult = 'hang';
    await startDownload();
    assert(await until(() => usage().reservations.length === 1), 'تنزيل محجوز، وهلأ البرنامج بينقطع فجأة');
    process.kill(process.pid, 'SIGKILL');
  },

  async recovered() {
    const c = await until(async () => { const v = await card(); return v.loaded && v; });
    assert(c.rank === 'داعم' && c.convert === 'باقي 3 من 5 تحويلات اليوم | ready | ready | ready | spent | spent' && c.download === 'باقي 3 من 3 تحميلات اليوم | ready | ready | ready', `بعد الإغلاق المفاجئ: الحجز رجع والمستخدم محسوب (${JSON.stringify(c)})`);
    await shot('settings', 'supporter');
  },

  async dev(files) {
    await watchFlashes();
    drop(files.slice(0, 3));
    assert(await idle(3), 'المطور حوّل 3 ملفات');
    assert(await until(async () => (await flashes()).join() === '0,1,0'), 'نجح التحويل: نقطته ومضت، ونقطة التحميل لا');
    await startDownload();
    assert(await until(async () => (await flashes()).join() === '0,1,1'), 'نجح التنزيل: نقطته ومضت');
    downloadResult = 'fail';
    await startDownload();
    assert(await until(() => events('download-error') === 1) && await idle(), 'تنزيل فشل');
    await sleep(300);
    assert((await flashes()).join() === '0,1,1', 'العملية الفاشلة ما بتومض');
    const c = await card();
    assert(c.rank === 'مطور' && c.convert === 'تحويلات غير محدودة | ready' && c.download === 'تحميلات غير محدودة | ready' && c.infinity === 2 && c.reset === '', `بطاقة المطور: نقطة مضيئة و∞ (${JSON.stringify(c)})`);
    await shot('settings', 'dev');
  },

  async off(files) {
    await watchFlashes();
    drop(files.slice(0, 3));
    assert(await until(() => fs.existsSync(path.join(WORK, '2.jpg'))), '3 تحويلات بدون حد');
    assert(await until(async () => (await flashes()).join() === '0,1,0'), 'نقطة التحويل ومضت');
    const c = await card();
    assert(c.rank === '' && c.convert === 'تحويلات غير محدودة | ready' && c.download === 'تحميلات غير محدودة | ready' && c.infinity === 2 && c.reset === '' && !c.upgrade, `البطاقة بلا شارة رتبة (${JSON.stringify(c)})`);
    assert(!windowOf('notice') && !fs.existsSync(usageFile()), 'ولا إشعار ولا ملف استخدام');
    await shot('settings', 'limits-off');
  },
};

app.whenReady().then(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  const png = await require('sharp')({ create: { width: 40, height: 40, channels: 3, background: '#468' } }).png().toBuffer();
  const files = [0, 1, 2, 3].map((i) => path.join(WORK, `${i}.png`));
  for (const f of files) fs.writeFileSync(f, png);
  await until(() => js('settings', `document.querySelectorAll('#grid .fmt').length === 10`));
  await sleep(700);
  const win = windowOf('settings');
  const fits = await js('settings', `(() => { const s = document.getElementById('scroll'); return s.scrollHeight <= s.clientHeight + 1; })()`);
  assert(win.isVisible() && fits, `نافذة الإعدادات ${win.getBounds().width}×${win.getBounds().height}`);
  await SCENARIOS[SCENARIO](files);
  // إغلاق عادي متل البرنامج: app.exit لحالها بتتخطى إيقاف مراقبة الماوس
  app.on('will-quit', () => app.exit(failures ? 1 : 0));
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(2);
});
