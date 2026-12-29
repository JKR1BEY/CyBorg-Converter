'use strict';

/* محرّك التحويل بالعملية المساعدة (utilityProcess حقيقية) — npm run test:host */

const { app, utilityProcess } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const sharp = require('sharp');
const { EngineHost } = require('../src/engine/host');
const { childPids, killChildren } = require('../src/engine/children');
const { encoderPid } = require('./encoder');
const { buildDocx } = require('../src/engine/docx');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-host-'));
const at = (name) => path.join(dir, name);
let failed = 0;
const assert = (ok, label) => {
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'OK ' : 'FAIL'} ${label}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(30)) if (await fn()) return true;
  return false;
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (_) {
    return false;
  }
};

async function run() {
  const logs = [];
  const printed = [];
  let forks = 0;
  const host = new EngineHost({
    idleMs: 700,
    onLog: (info) => logs.push(info),
    print: async (html, { tempDir }) => {
      printed.push({ html, tempDir });
      return Buffer.from('%PDF-تجربة');
    },
    fork: () => {
      forks += 1;
      return utilityProcess.fork(path.join(__dirname, '..', 'src', 'engine', 'worker.js'), [], { stdio: 'ignore' });
    },
  });

  const heic = at('صورة هاتف.heic');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'sample.heic'), heic);
  host.warmUp();
  await sleep(500);
  let last = performance.now();
  let frozen = 0;
  const beat = setInterval(() => {
    const now = performance.now();
    frozen = Math.max(frozen, now - last);
    last = now;
  }, 5);
  const steps = [];
  const image = await host.convert([heic], 'jpg', { outPath: at('ناتج.jpg'), onProgress: (p) => steps.push(p) });
  clearInterval(beat);
  assert(image.outputs[0] === at('ناتج.jpg') && (await sharp(at('ناتج.jpg')).metadata()).format === 'jpeg' && steps.pop().done === 1, 'تحويل HEIC وتقدّمه بيوصلوا من العملية المساعدة');
  assert(frozen < 120, `البرنامج ما تجمّد خلال التحويل (أطول توقف ${Math.round(frozen)}ms)`);

  fs.writeFileSync(at('w.docx'), await buildDocx({ text: ['مرحبا'] }));
  const word = await host.convert([at('w.docx')], 'pdf', { outPath: at('w.pdf'), tempDir: dir });
  assert(word.errors.length ? false : printed.length === 1 && printed[0].tempDir === dir && fs.readFileSync(at('w.pdf'), 'utf8') === '%PDF-تجربة', `وورد: الطباعة بتصير بالعملية الرئيسية (${JSON.stringify(word.errors)})`);

  fs.writeFileSync(at('bad.jpg'), 'مش صورة');
  const bad = await host.convert([at('bad.jpg')], 'png', { outDir: dir });
  assert(bad.errors[0].message === 'الملف تالف أو غير مدعوم' && logs.some((l) => l.context === 'convert-file'), 'خطأ الملف ورسالته وسجله بيوصلوا');
  const refused = await host.convert([], 'png', {}).catch((err) => err);
  assert(refused instanceof Error && refused.message === 'ما في ملفات للتحويل', 'الاستثناء بيوصل برسالته');

  execFileSync(require('ffmpeg-static'), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'anoisesrc=r=8000', '-t', '7200', at('long.wav')]);
  const abort = new AbortController();
  const long = () => host.convert([at('long.wav')], 'mp3', { outPath: at('long.mp3'), signal: abort.signal });
  const job = long().catch((err) => err);
  let pid = 0;
  assert(await until(() => (pid = encoderPid())), 'البرنامج بيعرف رقم ffmpeg الشغّال');
  abort.abort();
  const cancelled = await job;
  assert(cancelled.cancelled === true && Array.isArray(cancelled.outputs) && cancelled.completed === 0 && (await until(() => !alive(pid) && !childPids().length)), 'الإلغاء بيوقف ffmpeg وبيوصل كإلغاء');

  assert(forks === 1 && (await until(() => !host.child, 4000)), 'بتسكّر لحالها بعد ما تفضى');

  // إغلاق البرنامج بنص تحويل
  const again = host.convert([at('long.wav')], 'mp3', { outPath: at('long.mp3') }).catch((err) => err);
  let orphan = 0;
  await until(() => (orphan = encoderPid()));
  host.stop();
  killChildren();
  assert(/توقف فجأة/.test((await again).message) && orphan && (await until(() => !alive(orphan))) && forks === 2, 'إغلاقها بنص تحويل: ولا ffmpeg بيضل');

  // تحويل بيبلّش بنفس لحظة الإغلاق
  host.warmUp();
  await sleep(300);
  host.stop();
  const late = await host.convert([heic], 'png', { outPath: at('late.png') }).catch((err) => err);
  assert(late.outputs && late.outputs.length === 1, 'تحويل بلحظة إغلاقها بياخد عملية جديدة');
  host.stop();

  const broken = new EngineHost({ print: null, fork: () => { throw new Error('تجربة'); } });
  const inside = await broken.convert([heic], 'png', { outPath: at('in.png') });
  assert(inside.outputs.length === 1, 'إذا ما اشتغلت العملية المساعدة، التحويل بيكمّل جوّا البرنامج');
}

app.whenReady().then(run).catch((err) => {
  failed += 1;
  console.error(err);
}).finally(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  console.log(failed ? `❌ فشل ${failed}` : '✅ العملية المساعدة شغّالة');
  app.exit(failed ? 1 : 0);
});
