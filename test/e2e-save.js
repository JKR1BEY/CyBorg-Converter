'use strict';

/* مكان الحفظ وأزرار «فتح الملف» و«فتح المجلد» على البرنامج الحقيقي. نوافذ ويندوز والمستكشف وهميين، بدون ماوس ولا إنترنت.
   التشغيل: npm run test:e2e:save     (SHOTS=مجلد لحفظ لقطات، APP_ROOT=مجلد resources/app لنسخة مبنية) */

if (process.env.CONVERTER_TOOL_FORMATS === undefined) process.env.CONVERTER_TOOL_FORMATS = 'heic,dng,rar'; // كل الصيغ ظاهرة، شو ما كان على الجهاز
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = process.env.APP_ROOT || path.join(__dirname, '..');
const RUNS = [['same'], ['buttons'], ['ask'], ['restart', 'ask']]; // [السيناريو، بنفس إعدادات]

if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-e2e-save-'));
  let failed = 0;
  for (const [name, reuse] of RUNS) {
    const userData = path.join(dir, reuse || name);
    fs.mkdirSync(userData, { recursive: true });
    if (!reuse) fs.writeFileSync(path.join(userData, 'prefs.json'), '{"seenIntro":true}');
    const env = { ...process.env, SCENARIO: name, WORK: path.join(dir, `ملفات ${name}`), CONVERTER_USER_DATA: userData, CONVERTER_TEST_LOG: path.join(dir, `${name}.log`), CONVERTER_LIMITS: '1', CONVERTER_RANK: name === 'buttons' ? 'dev' : 'supporter', CONVERTER_OPEN_SETTINGS: '1' };
    delete env.CONVERTER_SKIP_SAVE_DIALOG;
    const res = spawnSync(process.env.APP_EXE || require('electron'), process.env.APP_EXE ? [] : [__filename], { env, encoding: 'utf8', timeout: 60000 });
    console.log(`— ${name} —\n${(res.stdout.match(/^ {2}(OK|FAIL).*$/gm) || []).join('\n')}`);
    // النسخة المبنية بتنهي حالها بإيدها، فرمز خروجها مش 0
    if (res.status !== 0 && !(process.env.APP_EXE && /النهاية: 0/.test(res.stdout))) {
      failed += 1;
      console.log(`  FAIL خرج بـ ${res.status}\n${res.stderr.slice(0, 2500)}`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  console.log(failed ? `❌ فشل ${failed}` : '✅ مكان الحفظ والأزرار شغّالين على البرنامج');
  process.exit(failed ? 1 : 0);
}

const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, shell, Tray } = require('electron');
const src = (name) => require(path.join(ROOT, 'src', name));
const { SCENARIO, WORK, SHOTS } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function assert(cond, label) {
  console.log(`  ${cond ? 'OK ' : 'FAIL'} ${label}`);
  if (!cond) failures += 1;
}

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.getVersion = () => require(path.join(ROOT, 'package.json')).version;
src('updater').checkForUpdates = async () => ({ current: app.getVersion(), latest: app.getVersion(), available: false, mode: 'installed' });
const { DownloadSession, DOWNLOAD_TARGETS } = src('download');
const { SiteSession } = src('sites/session');
DownloadSession.prototype.find = async () => ({ title: '', items: [{ title: 'فيديو (1) & 100%' }], total: 1 });
SiteSession.prototype.find = DownloadSession.prototype.find;
DownloadSession.prototype.download = async (_item, { outFile }) => {
  fs.writeFileSync(outFile, 'video');
  return { file: outFile, missing: 0 };
};
const hotkeys = new Map();
globalShortcut.register = (accel, fn) => { hotkeys.set(accel, fn); return true; };
src('clipboard').readClipboardText = async () => 'https://example.com/v';

const balloons = [];
let tray = null;
Tray.prototype.displayBalloon = function (options) {
  tray = this;
  balloons.push(options);
};
let menu = [];
const realMenu = Menu.buildFromTemplate;
Menu.buildFromTemplate = (template) => {
  if (template.some((item) => item.label === 'الإعدادات')) menu = template;
  return realMenu.call(Menu, template);
};

const opened = [];
shell.showItemInFolder = (file) => opened.push(`select ${file}`);
shell.openPath = async (file) => (opened.push(`open ${file}`), '');
const asked = [];
let answers = [];
for (const [method, kind] of [['showSaveDialog', 'save'], ['showOpenDialog', 'open'], ['showMessageBox', 'message']]) {
  dialog[method] = async (...args) => {
    const parent = args.length > 1 ? args[0] : null;
    const options = args[args.length - 1];
    asked.push({ kind, ...options, visibleParent: !!parent && parent.isVisible() });
    if (!answers.length) return kind === 'message' ? { response: options.cancelId || 0 } : { canceled: true, filePaths: [] };
    const answer = answers.shift();
    return typeof answer === 'function' ? answer() : answer;
  };
}

require(path.join(ROOT, 'src', 'main.js'));

const windowOf = (name) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(`/ui/${name}/`));
const js = (name, code) => windowOf(name).webContents.executeJavaScript(code);
const log = () => fs.readFileSync(process.env.CONVERTER_TEST_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const count = (event) => log().filter((e) => e.event === event).length;
const diagText = () => fs.readFileSync(path.join(process.env.CONVERTER_USER_DATA, 'diagnostics.log'), 'utf8');
const prefsFile = () => JSON.parse(fs.readFileSync(path.join(process.env.CONVERTER_USER_DATA, 'prefs.json'), 'utf8'));
const left = () => js('settings', `(() => { const d = [...document.querySelectorAll('#usageConvert .dot')]; return d.filter((x) => x.dataset.state === 'ready').length + '/' + d.length; })()`);
const LIMITED = !app.isPackaged; // النسخة المبنية بلا حدود
async function until(fn, ms = 10000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(60)) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
  }
  return null;
}
async function shot(name, file) {
  if (!SHOTS) return;
  await sleep(500);
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, `${file}.png`), (await windowOf(name).webContents.capturePage()).toPNG());
}
const idle = () => until(() => !windowOf('radial').isVisible());
/** نفس رسالة الدولاب لما ينفلت عليه ملف، وبيستنى النتيجة أو الإلغاء */
async function drop(files, target, ...replies) {
  windowOf('radial').showInactive();
  asked.length = 0;
  answers = replies;
  const ended = () => count('done') + count('error') + count('save-cancel');
  const before = ended();
  ipcMain.emit('overlay:drop', {}, { files, target });
  await until(() => ended() > before);
  await sleep(150);
}
const closeCard = async () => {
  ipcMain.emit('overlay:cancel', {});
  await idle();
};
const names = () => fs.readdirSync(WORK).sort().join();

const SCENARIOS = {
  async same([one, two]) {
    const look = await js('settings', `[...document.querySelectorAll('#saveMode input')].map((i) => i.value + i.checked).join()`);
    assert(look === 'sametrue,askfalse', `الافتراضي جنب الأصلي (${look})`);
    await shot('settings', 'save-same');
    await drop([one], 'jpg');
    await drop([one], 'jpg');
    await drop([one, two], 'jpg');
    assert(names() === 'أ 1.jpg,أ 1 (1).jpg,أ 1 (2).jpg,أ 1.png,ب.jpg,ب.png'.split(',').sort().join() && !asked.length, `جنب الأصلي بدون سؤال، والمكرر (1) و(2) (${names()})`);
    const wanted = LIMITED ? '1/5' : '1/1';
    assert(await until(async () => (await left()) === wanted), `الرصيد نقص 4، والمبنية بلا حدود (${await left()})`);
  },

  async buttons([one]) {
    const click = async (code, n = opened.length) => {
      await js('radial', code);
      return until(() => opened.length > n, 1500);
    };
    const button = `[...document.querySelectorAll('#cardActions .btn')].find((b) => b.textContent === 'فتح المجلد').click(); true`;
    await drop([one], 'jpg');
    await until(() => js('radial', `!!document.querySelector('#cardActions .primary')`));
    const out = path.join(WORK, 'أ 1.jpg');
    await click(button);
    fs.rmSync(out);
    await click(button);
    assert(opened.join() === `select ${out},open ${WORK}`, `بطاقة التحويل: الملف محدد، وإذا انحذف بينفتح مجلده (${opened})`);
    fs.renameSync(WORK, `${WORK}-`);
    await click(button);
    assert(opened.length === 2 && balloons.length === 1 && balloons[0].content === 'الملف لم يعد موجودًا', 'المجلد انحذف: الملف لم يعد موجودًا');
    fs.renameSync(`${WORK}-`, WORK);
    await closeCard();

    // الدولاب مسكّر لما خلص التحويل: النتيجة بإشعار، ونقرته بتفتح المجلد
    opened.length = 0;
    ipcMain.emit('overlay:drop', {}, { files: [one], target: 'jpg' });
    windowOf('radial').hide();
    await until(() => balloons.length === 2);
    tray.emit('balloon-click');
    assert((await until(() => opened.length)) && opened[0] === `select ${out}`, `الإشعار كمان: ${balloons[1].title}`);

    // بطاقة «تم تنزيل الفيديو»
    opened.length = 0;
    const videos = path.join(WORK, 'فيديوهات');
    fs.mkdirSync(videos);
    for (const [i, prepare] of [() => {}, () => {}, (f) => fs.rmSync(f), (f) => fs.rmSync(f), () => fs.rmSync(videos, { recursive: true })].entries()) {
      if (!fs.existsSync(videos)) fs.mkdirSync(videos);
      answers = [{ canceled: false, filePath: path.join(videos, `فيديو ${i} & 100%.mp4`) }];
      await [...hotkeys].find(([accel]) => /Shift\+V$/.test(accel))[1]();
      await sleep(150);
      ipcMain.emit('overlay:pick', {}, DOWNLOAD_TARGETS[0].id);
      await until(() => count('download-done') === i + 1);
      const action = i === 0 || i === 2 ? 'file' : 'folder';
      await until(() => js('hud', `!!document.querySelector('.hud-action[data-action="${action}"]')`));
      prepare(path.join(videos, `فيديو ${i} & 100%.mp4`));
      await js('hud', `document.querySelector('.hud-action[data-action="${action}"]').click(); true`);
      const after = await until(() => count('hud-action') === i + 1 && log().filter((e) => e.event === 'hud-action').pop(), 3000);
      const told = await js('hud', `[...document.querySelectorAll('.hud-detail')].pop().textContent`).catch(() => '');
      const gone = i === 2 || i === 4;
      assert(after && after.problem === (gone ? 'الملف لم يعد موجودًا' : '') && (!gone || told === after.problem), `${['فتح الملف', 'فتح المجلد', 'فتح الملف وهو محذوف', 'فتح المجلد والملف محذوف', 'فتح المجلد وهو محذوف'][i]}: ${gone ? told : opened[opened.length - 1].replace(WORK, '…')}`);
      if (gone) {
        if (i === 2) await shot('hud', 'hud-gone');
        await until(() => !windowOf('hud').isVisible(), 7000);
      }
    }
    assert(opened.join() === [`open ${path.join(videos, 'فيديو 0 & 100%.mp4')}`, `select ${path.join(videos, 'فيديو 1 & 100%.mp4')}`, `open ${videos}`].join(), 'المسارات كاملة وصحيحة');
    assert(/open-folder/.test(diagText()) && /"found":"nothing"/.test(diagText()), 'كل ضغطة بالسجل');
  },

  async ask([one, two]) {
    const pick = (value) => js('settings', `document.querySelector('#saveMode input[value="${value}"]').closest('label').click(); document.querySelector('#saveMode input:checked').value`);
    assert((await pick('ask')) === 'ask', 'انختار اسألني كل مرة');
    await shot('settings', 'save-ask');
    await js('settings', `document.getElementById('cancel').click(); true`).catch(() => {});
    await until(() => !windowOf('settings'));
    assert((prefsFile().saveMode || 'same') === 'same', '✗ لغى الاختيار');
    menu.find((item) => item.label === 'الإعدادات').click();
    await until(() => js('settings', `document.querySelectorAll('#grid .fmt').length === 10`));
    await sleep(400);
    await pick('ask');
    await js('settings', `document.getElementById('save').click(); true`).catch(() => {});
    assert(await until(() => prefsFile().saveMode === 'ask'), '✓ حفظ الاختيار');
    await until(() => !windowOf('settings'));

    const place = path.join(WORK, 'مكان تاني');
    fs.mkdirSync(place);
    await drop([one], 'jpg', { canceled: false, filePath: path.join(place, 'جديد.jpg') });
    assert(fs.existsSync(path.join(place, 'جديد.jpg')) && asked.length === 1 && asked[0].kind === 'save' && asked[0].visibleParent, `سأل عن الاسم والمكان قبل التحويل (${asked.map((a) => a.kind)})`);
    await closeCard();

    const before = count('done');
    await drop([one], 'jpg', { canceled: true });
    assert(count('done') === before && (await idle()) && asked[0].defaultPath === path.join(place, 'أ 1.jpg'), `إلغاء: ولا تحويل ولا رسالة، والنافذة فتحت على آخر مكان (${asked[0].defaultPath})`);

    await drop([one, two], 'jpg', { canceled: false, filePaths: [place] });
    assert(asked.length === 1 && asked[0].kind === 'open' && fs.existsSync(path.join(place, 'ب.jpg')), 'كذا ملف: سؤال واحد عن المجلد');
    await closeCard();
    if (!LIMITED) return;
    const usage = JSON.parse(fs.readFileSync(path.join(process.env.CONVERTER_USER_DATA, 'usage-dev.json'), 'utf8'));
    assert(/"convert":3\b/.test(JSON.stringify(usage)), `3 تحويلات محسوبة، والملغي لأ (${JSON.stringify(usage)})`);
  },

  async restart([one]) {
    assert((await js('settings', `document.querySelector('#saveMode input:checked').value`)) === 'ask', 'الاختيار ضل بعد إعادة التشغيل');
    // المكان المختار ممنوع: السبب، وبعده مكان تاني والدولاب مخفي
    const locked = path.join(WORK, 'محمي');
    fs.mkdirSync(locked);
    const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    const { execFileSync } = require('child_process');
    execFileSync('icacls', [locked, '/deny', `${user}:(OI)(CI)(WD,AD)`], { stdio: 'ignore' });
    try {
      await drop([one], 'jpg', { canceled: false, filePath: path.join(locked, 'x.jpg') }, { response: 0 }, () => {
        windowOf('radial').hide();
        return { canceled: false, filePath: path.join(WORK, 'نجح.jpg') };
      });
      assert(asked.map((a) => a.kind).join() === 'save,message,save' && asked[1].message.includes(locked) && asked.every((a) => a.visibleParent), `مكان محمي: ${asked[1] && asked[1].message}`);
      assert(fs.existsSync(path.join(WORK, 'نجح.jpg')), 'وانحفظ بالمكان التاني');
    } finally {
      execFileSync('icacls', [locked, '/remove:d', user], { stdio: 'ignore' });
    }
  },
};

app.whenReady().then(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  const png = await require(path.join(ROOT, 'node_modules', 'sharp'))({ create: { width: 40, height: 40, channels: 3, background: '#468' } }).png().toBuffer();
  const files = ['أ 1.png', 'ب.png'].map((name) => path.join(WORK, name));
  for (const f of files) fs.writeFileSync(f, png);
  await until(() => js('settings', `document.querySelectorAll('#grid .fmt').length === 10`));
  await sleep(700);
  await SCENARIOS[SCENARIO](files);
  console.log(`النهاية: ${failures}`);
  app.on('will-quit', () => app.exit(failures ? 1 : 0));
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(2);
});
