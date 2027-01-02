'use strict';

/* البرنامج الحقيقي بدون أدوات HEIC/DNG/RAR وبعدها مع WinRAR بس: شو بيبيّن بالإعدادات والدولاب، وشو بينحفظ.
   بيفتح نوافذ البرنامج ثواني، وبدون ماوس ولا كيبورد.
   التشغيل: npm run test:e2e:formats     (SHOTS=مجلد لحفظ لقطات) */

const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-formats-'));
  const userData = path.join(dir, 'user');
  fs.mkdirSync(userData);
  fs.writeFileSync(path.join(userData, 'prefs.json'), JSON.stringify({ seenIntro: true, formatsVersion: 1, wheelOrder: ['rar', 'pdf', 'docx', 'png', 'jpg', 'heic', 'dng', 'mp3', 'wav', 'zip'] }));
  const file = path.join(dir, 'صورة.png');
  fs.copyFileSync(path.join(__dirname, '..', 'assets', 'icon.png'), file);
  let failed = 0;
  for (const [tools, name] of [['', 'none'], ['rar', 'winrar']]) {
    const res = spawnSync(require('electron'), [__filename], {
      env: { ...process.env, SCENARIO: name, CONVERTER_USER_DATA: userData, CONVERTER_TOOL_FORMATS: tools, CONVERTER_OPEN_SETTINGS: '1', CONVERTER_TEST_FILES: file },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
    });
    console.log(`— ${name} —\n${(res.stdout.match(/^ {2}(OK|FAIL).*$/gm) || []).join('\n')}`);
    if (res.status !== 0) {
      failed += 1;
      console.log(`  FAIL خرج بـ ${res.status}\n${res.stderr.slice(0, 2500)}`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  console.log(failed ? `❌ فشل ${failed}` : '✅ الصيغ بدون أداتها مخفية، والاختيار محفوظ');
  process.exit(failed ? 1 : 0);
}

const { app, BrowserWindow, globalShortcut, Tray } = require('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(cond, label) {
  console.log(`  ${cond ? 'OK ' : 'FAIL'} ${label}`);
  if (!cond) failures += 1;
}
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
globalShortcut.register = () => true;
Tray.prototype.displayBalloon = () => {};
require('../src/main.js');

const windowOf = (name) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(`/ui/${name}/`));
const js = (name, code) => windowOf(name).webContents.executeJavaScript(code);
const prefs = () => JSON.parse(fs.readFileSync(path.join(process.env.CONVERTER_USER_DATA, 'prefs.json'), 'utf8'));
async function until(fn, ms = 15000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(60)) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
  }
  return null;
}
const cards = (checked = '') => js('settings', `[...document.querySelectorAll('#grid .fmt')].filter((c) => !${JSON.stringify(checked)} || c.querySelector('input').checked).map((c) => c.dataset.id).join()`);

const SCENARIOS = {
  async none() {
    check((await cards()) === 'pdf,docx,png,jpg,mp3,wav,zip', `الإعدادات بدون HEIC و DNG و RAR (${await cards()})`);
    const wheel = await until(() => js('radial', `[...document.querySelectorAll('.chip')].map((c) => c.dataset.id).join()`));
    check(wheel === 'pdf,docx,jpg,zip', `الدولاب لصورة PNG (${wheel})`);
    await js('settings', `moveFormat('zip', 'pdf'); document.querySelector('#grid .fmt[data-id="wav"] input').click(); true`);
    check(await until(() => prefs().wheelOrder.join() === 'rar,zip,pdf,docx,png,heic,dng,jpg,mp3,wav'), `السحب حفظ الترتيب والمخفيين مكانهم (${prefs().wheelOrder})`);
    await js('settings', `setTimeout(() => document.getElementById('save').click(), 50); true`);
    check(await until(() => (prefs().wheelFormats || []).join() === 'rar,zip,pdf,docx,png,heic,dng,jpg,mp3'), `الحفظ شال WAV بس، والمخفيين ضلوا مختارين (${prefs().wheelFormats})`);
  },
  async winrar() {
    check((await cards()) === 'rar,zip,pdf,docx,png,jpg,mp3,wav', `RAR رجعت لمكانها (${await cards()})`);
    check((await cards('checked')) === 'rar,zip,pdf,docx,png,jpg,mp3', `ومختارة متل قبل (${await cards('checked')})`);
    const wheel = await until(() => js('radial', `[...document.querySelectorAll('.chip')].map((c) => c.dataset.id).join()`));
    check(wheel === 'rar,zip,pdf,docx,jpg', `وبالدولاب (${wheel})`);
  },
};

app.whenReady().then(async () => {
  await until(() => js('settings', `document.querySelectorAll('#grid .fmt').length > 0`));
  await until(() => windowOf('settings').isVisible());
  await sleep(700);
  const fit = await js('settings', `({ content: document.documentElement.scrollHeight, view: innerHeight, out: [...document.querySelectorAll('button, .fmt')].filter((e) => e.offsetParent && e.getBoundingClientRect().bottom > innerHeight).length })`);
  check(fit.content <= fit.view && fit.out === 0, `كل المحتوى ظاهر بدون تمرير (${fit.content} ≤ ${fit.view})`);
  if (process.env.SHOTS) {
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    fs.writeFileSync(path.join(process.env.SHOTS, `settings-${process.env.SCENARIO}.png`), (await windowOf('settings').webContents.capturePage()).toPNG());
  }
  await SCENARIOS[process.env.SCENARIO]();
  app.on('will-quit', () => app.exit(failures ? 1 : 0));
  app.quit();
}).catch((err) => {
  console.error(err);
  app.exit(2);
});
