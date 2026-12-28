'use strict';

/* اختبار الاختصارات على قرص غير C: (مثلاً D:):
   - نحدّد ملفات من "المستكشف" على قرص غير C: (عبر خطاف الاختبار CONVERTER_TEST_SELECTION)
   - نرسل اختصار تحديد المستكشف الحقيقي Ctrl+Alt+C بـ SendInput
   - واختصار التحويل المخصّص (Ctrl+Shift+K) كمان
   - ونتأكد إن الدولاب فتح بالملفات الصح من نفس القرص، والتحويل كتب الناتج جنب الأصل على D:

   التشغيل:  node test/e2e-drive.js
   قرص تاني:  FC_TEST_DRIVE=E node test/e2e-drive.js
   ملاحظة: ما تلمس الماوس/الكيبورد وانت شغّله. */

const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const PORT = Number(process.env.PORT || 9250);
const APP_EXE = process.env.APP_EXE ? path.resolve(ROOT, process.env.APP_EXE) : null;
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const LOG = path.join(OUT, 'drive-events.log');
const USER_DATA = path.join(OUT, 'userdata-drive');
const VERBOSE = !!process.env.VERBOSE;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}

/** بيسكّر بس النسخ اللي شغّلها هالاختبار (بمنفذه)، مش برنامج المستخدم ولا تطبيقات Electron تانية */
function killApp() {
  const ps =
    `$n = 40; while ($n -gt 0) { $p = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*--remote-debugging-port=${PORT}*' }; if (-not $p) { break }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 300; $n-- }`;
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { stdio: 'ignore' });
  } catch (_) {
    /* ما كان شغّال */
  }
}

function injectChord(chord) {
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'inject.ps1'), '-Action', 'chord', '-Chord', chord],
    { encoding: 'utf8' }
  ).trim();
}

/** أول قرص غير C: قابل للكتابة */
function pickDrive() {
  const forced = process.env.FC_TEST_DRIVE;
  const letters = forced ? [forced.replace(/:.*$/, '').toUpperCase()] : ['D', 'E', 'F', 'G'];
  for (const letter of letters) {
    if (letter === 'C') continue;
    const root = `${letter}:\\`;
    try {
      if (!fs.existsSync(root)) continue;
      const probe = fs.mkdtempSync(path.join(root, 'fc-probe-'));
      fs.rmSync(probe, { recursive: true, force: true });
      return root;
    } catch (_) {
      /* جرّب القرص التالي */
    }
  }
  return null;
}

const readLog = () => {
  try {
    return fs
      .readFileSync(LOG, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch (_) {
    return [];
  }
};
const events = (name) => readLog().filter((e) => e.event === name);

async function targets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

async function findTarget(suffix, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const list = await targets().catch(() => []);
    const hit = list.find((t) => t.url && t.url.endsWith(suffix) && t.type === 'page');
    if (hit) return hit;
    await sleep(200);
  }
  return null;
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiting = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  return {
    ready,
    close: () => ws.close(),
    send(method, params = {}) {
      const myId = ++id;
      return new Promise((resolve) => {
        waiting.set(myId, resolve);
        ws.send(JSON.stringify({ id: myId, method, params }));
      });
    },
    async eval(expression) {
      const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text);
      return r.result && r.result.result ? r.result.result.value : undefined;
    },
  };
}

async function waitFor(fn, timeout = 8000, step = 200) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
}

/** يرسل الاختصار وينتظر الدولاب؛ لو انسكّر فوراً (سباق نادر) بيجرّب مرة تانية */
async function openViaChord(chord) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const shows = events('show').length;
    const hides = events('hide').length;
    injectChord(chord);
    const show = await waitFor(() => events('show')[shows] || null, 8000);
    if (!show) continue;
    await sleep(600);
    if (events('hide').length <= hides) return show;
  }
  return null;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const driveRoot = pickDrive();
  if (!driveRoot) {
    console.log('ما في قرص غير C: قابل للكتابة — الاختبار ما بينشغّل.');
    process.exit(2);
  }

  const WORK = path.join(driveRoot, `fc-shortcut-${process.pid}`);
  const ARABIC_DIR = path.join(WORK, 'مجلد عربي مع مسافات');
  const SRC = path.join(ARABIC_DIR, 'صورة طويلة الاسم مع مسافات ١٢٣.png');
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(ARABIC_DIR, { recursive: true });
  const sharp = require('sharp');
  await sharp({
    create: { width: 300, height: 180, channels: 4, background: { r: 120, g: 80, b: 220, alpha: 1 } },
  }).png().toFile(SRC);
  fs.rmSync(LOG, { force: true });
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA, { recursive: true });
  fs.writeFileSync(
    path.join(USER_DATA, 'prefs.json'),
    JSON.stringify({ seenIntro: true, shortcuts: { convert: 'Ctrl+Shift+K', download: 'Ctrl+Shift+V' } }, null, 2)
  );

  console.log(`— الاختصارات على القرص ${driveRoot} (ملف عربي بمسافات) —`);

  killApp();
  await sleep(1000);

  const env = {
    ...process.env,
    CONVERTER_USER_DATA: USER_DATA,
    CONVERTER_TEST_LOG: LOG,
    CONVERTER_TEST_SELECTION: SRC,
    CONVERTER_SKIP_SAVE_DIALOG: '1',
  };
  const app = APP_EXE
    ? spawn(APP_EXE, [`--remote-debugging-port=${PORT}`], { cwd: ROOT, stdio: 'ignore', env })
    : spawn(ELECTRON, ['.', `--remote-debugging-port=${PORT}`], { cwd: ROOT, stdio: 'ignore', env });

  let cdp = null;
  try {
    const overlay = await findTarget('/ui/radial/index.html', 30000);
    assert(!!overlay, 'التطبيق فتح على القرص غير C:');
    if (!overlay) throw new Error('ما فتح');
    cdp = connect(overlay.webSocketDebuggerUrl);
    await cdp.ready;
    await sleep(800);

    /* ---------- 1) اختصار تحديد المستكشف Ctrl+Alt+C ---------- */
    const chord1 = 'ctrl+alt+c';
    const show1 = await openViaChord(chord1);
    if (VERBOSE) console.log('   [chord1]', chord1);
    assert(!!show1 && show1.mode === 'menu', `Ctrl+Alt+C فتح الدولاب (${show1 && show1.mode})`);
    const sel1 = events('selection').slice(-1)[0];
    assert(
      !!sel1 && sel1.files === 1 && (sel1.drives || []).some((d) => d && d !== 'C:'),
      `التحديد وصل من القرص غير C: (${sel1 ? JSON.stringify(sel1.drives) : 'ما وصل'})`
    );

    let chips = await waitFor(async () => {
      const c = await cdp.eval(`[...document.querySelectorAll('.chip')].map(c => c.dataset.id)`);
      return c && c.length ? c : null;
    }, 8000);
    assert(!!chips && chips.indexOf('jpg') >= 0, `الدولاب فيه خيارات الصورة (${chips ? chips.join(',') : '-'})`);

    await cdp.eval(`document.querySelector('.chip[data-id="jpg"]').click(); true`);
    const done1 = await waitFor(() => events('done')[0] || null, 40000);
    assert(!!done1 && done1.outputs >= 1, `التحويل خلص من الاختصار الأول (${done1 ? done1.outputs : 0} ملف)`);
    await sleep(400);
    const out1 = fs.readdirSync(ARABIC_DIR).filter((f) => /\.jpg$/i.test(f));
    assert(out1.length >= 1, `الناتج JPG انكتب جنب الأصل على ${driveRoot} (${out1.join(', ')})`);
    assert(
      out1.every((f) => fs.statSync(path.join(ARABIC_DIR, f)).size > 300),
      'حجم الناتج معقول'
    );

    /* ---------- 2) اختصار التحويل المخصّص Ctrl+Shift+K ---------- */
    await cdp.eval(`window.api.cancel(); true`).catch(() => {});
    await waitFor(async () => {
      const v = await cdp.eval(`document.body.classList.contains('drop-mode') || !!document.querySelector('.chip')`);
      return v ? null : true;
    }, 5000);
    await sleep(500);

    const show2 = await openViaChord('ctrl+shift+k');
    assert(!!show2 && show2.mode === 'menu', `الاختصار المخصّص Ctrl+Shift+K فتح الدولاب (${show2 && show2.mode})`);
    const sel2 = events('selection').slice(-1)[0];
    assert(
      !!sel2 && sel2.files === 1 && (sel2.drives || []).some((d) => d && d !== 'C:'),
      `التحديد رجع من نفس القرص (${sel2 ? JSON.stringify(sel2.drives) : 'ما وصل'})`
    );

    cdp.close();
    cdp = null;
  } finally {
    try { if (cdp) cdp.close(); } catch (_) {}
    try { app.kill(); } catch (_) {}
    await sleep(800);
    killApp();
    try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(failures === 0 ? '\nالاختصارات شغّالة على القرص غير C:' : `\n${failures} مشكلة`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('DRIVE E2E FAIL', e);
  killApp();
  process.exit(1);
});
