'use strict';

/* تنظيف البقايا، مفاتيح التعديل العالقة، وعمليات التحويل الخارجية — npm run test:lifecycle */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { StagingRegistry, cleanupJobTemps } = require('../src/staging');
const { ModifierTracker } = require('../src/modifiers');
const { trackChild, killChildren } = require('../src/engine/children');
const { FileProbe } = require('../src/fileprobe');
const { EXPLORER_SELECTION_SCRIPT, parseSelectionOutput } = require('../src/selection');
const { BUNDLED_EXE, jsRuntimeArgs, launchPath, runTool, ytdlpEnv } = require('../src/ytdlp');

async function stagingTest(root) {
  const reg = new StagingRegistry(path.join(root, 'staging.json'));
  const make = (name) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'video.part'), 'x');
    return dir;
  };
  const stale = make('.fctmp-dl-12-abc-0a1b2c3d');
  const unlisted = make('.fctmp-dl-13-abc-0a1b2c3d');
  const user = make('my videos');
  reg.add(stale);
  reg.add(user); // حتى لو السجل خربان ما منمسح مجلد مش إلنا
  reg.add(path.join(root, '.fctmp-dl-14-abc-0a1b2c3d')); // مش موجود
  assert.strictEqual(await reg.cleanup(), 1);
  assert(!fs.existsSync(stale) && fs.existsSync(unlisted) && fs.existsSync(user));
  assert.deepStrictEqual(reg.list(), []);

  const live = make('.fctmp-dl-15-abc-0a1b2c3d');
  reg.add(live);
  reg.done(live);
  assert.deepStrictEqual(reg.list(), [live], 'لسا موجود = بيضل مسجّل');
  fs.rmSync(live, { recursive: true });
  reg.done(live);
  assert.deepStrictEqual(reg.list(), []);

  const base = path.join(root, 'Temp');
  fs.mkdirSync(path.join(base, 'job-aB12cd'), { recursive: true });
  fs.mkdirSync(path.join(base, 'job-Zz99zz'));
  fs.mkdirSync(path.join(base, 'something else'));
  const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  fs.utimesSync(path.join(base, 'job-aB12cd'), old, old);
  fs.utimesSync(path.join(base, 'something else'), old, old);
  assert.strictEqual(await cleanupJobTemps(Date.now(), [base]), 1);
  assert.deepStrictEqual(fs.readdirSync(base).sort(), ['job-Zz99zz', 'something else']);
}

function modifierTest() {
  const shift = { shiftKey: true };
  const m = new ModifierTracker();
  m.key('Shift', true); // وضاع الـ keyup
  let since = m.snapshot();
  m.merge(shift);
  assert.strictEqual(m.state(shift).shift, true);
  m.reconcile(0, since);
  m.merge(shift); // علم uiohook لسا عالق
  assert.strictEqual(m.state(shift).shift, false, 'المفتاح العالق لازم ينتسى');
  m.key('Shift', true);
  assert.strictEqual(m.state({}).shift, true, 'ضغطة حقيقية بترجع تشتغل');

  since = m.snapshot();
  m.reconcile(4, since);
  assert.strictEqual(m.state({}).shift, true, 'مضغوط فعلاً = ما منلمسه');

  m.key('Shift', false);
  since = m.snapshot();
  m.key('Shift', true);
  m.reconcile(0, since);
  assert.strictEqual(m.state({}).shift, true, 'انضغط بعد السؤال = ما منلمسه');
}

async function childTest() {
  const child = trackChild(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }));
  const exited = new Promise((r) => child.once('exit', r));
  killChildren();
  await exited;
}

async function probeTest() {
  const events = [];
  const probe = new FileProbe({ onLog: (event) => events.push(event) });
  const untilReady = async () => {
    const t0 = Date.now();
    while (!probe.ready && Date.now() - t0 < 25000) await new Promise((r) => setTimeout(r, 50));
    assert(probe.ready, `مساعد الفحص ما جهز: ${events.join(', ')}`);
  };
  probe.start();
  try {
    // جهاز مضغوط ممكن يتأخر عن مهلة الفحص، وساعتها null مقصودة والمساعد بيعيد تشغيل حاله
    let res = null;
    for (let attempt = 0; attempt < 3 && res === null; attempt++) {
      await untilReady();
      const order = [];
      res = await probe.probe(1, 1, (mask) => order.push(mask));
      if (res !== null) assert(order.length === 1 && Number.isInteger(order[0]), 'حالة المفاتيح لازم توصل قبل النتيجة');
    }
    assert(typeof res === 'boolean', `نتيجة الفحص: ${res} (${events.join(', ')})`);
  } finally {
    probe.stop();
  }
}

/** سكربت التحديد لازم يترجم ويخلص بدون أخطاء (بدون ما نعتمد على شو محدد حالياً) */
function selectionTest() {
  const out = require('child_process').execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', EXPLORER_SELECTION_SCRIPT],
    { encoding: 'utf8', windowsHide: true }
  );
  assert(/FC_OK/.test(out), 'سكربت التحديد ما خلص');
  assert.deepStrictEqual(parseSelectionOutput(out).errors, []);
}

/** yt-dlp لازم يتعرّف على ملف البرنامج كـ JavaScript runtime (رابط محلي مسكّر، بدون إنترنت) */
function runtimeTest() {
  const res = require('child_process').spawnSync(
    BUNDLED_EXE,
    ['--ignore-config', '--verbose', ...jsRuntimeArgs(), '--simulate', '--', 'http://127.0.0.1:9/x'],
    { encoding: 'utf8', env: ytdlpEnv(), windowsHide: true }
  );
  assert(/JS runtimes: .*node-\d+/.test(res.stderr), 'yt-dlp ما لقى JavaScript runtime');
}

/** مسار الأداة فيه حروف عربية: بتشتغل من مسار لاتيني لنفس الملف، والمسار العادي ما بيتغيّر عليه شي */
async function launchPathTest(root) {
  const ascii = /^[\x20-\x7e]+$/;
  const tool = (name) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(process.env.ComSpec, path.join(dir, 'yt-dlp.exe')); // نسخة من cmd بدل الأداة
    return path.join(dir, 'yt-dlp.exe');
  };
  const never = async () => assert.fail('المسار العادي ما بيحتاج أي شغل');
  assert.strictEqual(await launchPath('C:\\Program Files (x86)\\a\\yt-dlp.exe', root, never), 'C:\\Program Files (x86)\\a\\yt-dlp.exe');

  const exe = tool('أداة & 100% (1)');
  const temp = path.join(root, 'run');
  fs.mkdirSync(temp);
  const short = await launchPath(exe, temp);
  assert(ascii.test(short) && fs.existsSync(short), short);

  // قرص بدون أسماء قصيرة: وصلة بمجلد التشغيلة، ونفسها للأمر التاني
  const same = async (p) => p;
  const linked = await launchPath(exe, temp, same);
  assert(ascii.test(linked) && linked.startsWith(temp) && fs.existsSync(linked), linked);
  assert.strictEqual(await launchPath(exe, temp, same), linked);
  assert.notStrictEqual(await launchPath(tool('أداة أحدث'), temp, same), linked, 'النسخة المحدّثة إلها وصلة لحالها');
  assert.strictEqual(await launchPath(exe, '', same), exe);
  assert.strictEqual(await launchPath(exe, path.join(root, 'مؤقت'), same), exe);

  const { code, stdout } = await runTool(exe, ['/d', '/c', 'echo ok'], { cwd: temp, tempDir: temp });
  assert.deepStrictEqual([code, stdout.trim()], [0, 'ok']);
  await assert.rejects(runTool(path.join(root, 'مش موجود', 'yt-dlp.exe'), [], { cwd: temp, tempDir: temp }), { spawnFailed: true });

  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 }); // متل download.js: مسح مجلد التشغيلة ما لازم يمسح الأداة نفسها
  assert(!fs.existsSync(temp) && fs.existsSync(exe));
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-lifecycle-'));
  try {
    await stagingTest(root);
    modifierTest();
    await childTest();
    await probeTest();
    selectionTest();
    runtimeTest();
    await launchPathTest(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log('✅ التنظيف والمفاتيح والعمليات الخارجية سليمة');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
