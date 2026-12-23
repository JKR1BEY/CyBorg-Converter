'use strict';

/* مصفوفة توافق الصيغ الشاملة:
   بتحوّل كل نوع ملف مدعوم لكل الصيغ المنطقية وتصنّف النتيجة:
     OK           — الناتج انكتب وسليم
     UNSUPPORTED  — خطأ عربي واضح (مكتبة/أداة ناقصة أو تحويل مش مدعوم بالتصميم)
     SKIP         — ما قدرنا نجهّز ملف الاختبار على هذا الجهاز
     FAIL         — فشل صامت، استثناء غير متوقع، أو ناتج فاضي/ناقص

   التشغيل:  node test/matrix.test.js
   التقرير بيتكتب كمان بـ test/out/matrix-report.txt  */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { convert } = require('../src/engine');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'out');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-matrix-'));
const FIX = path.join(WORK, 'ملفات الاختبار');
const OUT = path.join(WORK, 'الناتج');
fs.mkdirSync(FIX, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

const rows = [];

// رسائل «غير مدعوم» المقصودة: نقص أداة/مكتبة أو تحويل غير متاح بالتصميم
const UNSUPPORTED_PATTERNS = [
  /يحتاج/,
  /غير متوفرة/,
  /مش متوفرة/,
  /غير متوفر/,
  /ثبّت/,
  /أداة خارجية/,
  /WinRAR/,
  /غير مدعوم/,
  /مش مدعوم/,
  /ما بيدعم/,
  /لا يدعم/,
];

const EXT = {
  pdf: 'pdf',
  png: 'png',
  jpg: 'jpg',
  docx: 'docx',
  heic: 'heic',
  dng: 'dng',
  zip: 'zip',
  rar: 'rar',
  mp3: 'mp3',
  wav: 'wav',
};

let counter = 0;
function safeName(label) {
  counter += 1;
  return `case-${String(counter).padStart(3, '0')}-${label.replace(/[^\w\u0600-\u06FF]+/g, '_').slice(0, 40)}`;
}

const isUnsupportedMessage = (m) => UNSUPPORTED_PATTERNS.some((re) => re.test(String(m || '')));

// حالات مش ممكنة خارج التطبيق (مثلاً طباعة PDF بتحتاج Chromium شغال)
const SKIP_PATTERNS = [/لازم البرنامج يكون شغّال/];
const isSkipMessage = (m) => SKIP_PATTERNS.some((re) => re.test(String(m || '')));

/** مشكلة بالناتج؟ (بيدعم ملفات ومجلدات — فك الأرشيف بيرجّع مجلد)
    يرجّع '' إذا الناتج سليم */
function outputProblem(p) {
  if (!fs.existsSync(p)) return 'مفقود';
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.size > 0 ? '' : 'ملف فاضي';
  let count = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(dir, e.name));
      else count += 1;
    }
  };
  try {
    walk(p);
  } catch (_) {
    return 'مجلد غير قابل للقراءة';
  }
  return count > 0 ? '' : 'مجلد فاضي';
}

/**
 * يشغّل حالة تحويل واحدة ويصنّفها.
 * mode: 'file' (outPath) أو 'dir' (outDir لفك الأرشيف)
 */
async function runCase(label, files, target, { mode = 'file', opts = {} } = {}) {
  const name = safeName(`${label}-${target}`);
  const extra = mode === 'dir' ? { outDir: path.join(OUT, name) } : { outPath: path.join(OUT, `${name}.${EXT[target] || target}`) };
  let row;
  try {
    const res = await convert(files, target, { ...extra, ...opts });
    const errors = (res && res.errors) || [];
    const outputs = (res && res.outputs) || [];

    if (!errors.length && outputs.length) {
      const bad = outputs
        .map((p) => ({ p, problem: outputProblem(p) }))
        .filter((x) => x.problem);
      if (bad.length) {
        row = { status: 'FAIL', detail: `ناتج مفقود أو فاضي: ${bad.map((x) => `${path.basename(x.p)} (${x.problem})`).join(', ')}` };
      } else {
        row = { status: 'OK', detail: outputs.map((p) => path.basename(p)).join(', ') };
      }
    } else if (!errors.length) {
      row = { status: 'FAIL', detail: 'بدون ناتج وبدون خطأ (فشل صامت)' };
    } else {
      const msgs = errors.map((e) => (e && e.message) || String(e));
      if (msgs.every(isSkipMessage)) row = { status: 'SKIP', detail: msgs.join(' | ') };
      else if (msgs.every(isUnsupportedMessage)) row = { status: 'UNSUPPORTED', detail: msgs.join(' | ') };
      else row = { status: 'FAIL', detail: msgs.join(' | ') };
    }
  } catch (err) {
    const m = String((err && err.message) || err);
    row = isSkipMessage(m)
      ? { status: 'SKIP', detail: m }
      : isUnsupportedMessage(m)
        ? { status: 'UNSUPPORTED', detail: m }
        : { status: 'FAIL', detail: `استثناء غير متوقع: ${m}` };
  }
  rows.push({ label: `${label} → ${target}`, ...row });
  const mark = { OK: '✓', UNSUPPORTED: '~', SKIP: '-', FAIL: '✗' }[row.status];
  console.log(`  ${mark} ${row.status.padEnd(11)} ${label} → ${target}  ${row.status === 'FAIL' ? `\n        ${row.detail}` : ''}`);
  return row;
}

function skip(label, target, detail) {
  rows.push({ label: `${label} → ${target}`, status: 'SKIP', detail });
}

async function makeFixtures() {
  const sharp = require('sharp');
  const ffmpeg = require('ffmpeg-static');

  const png = path.join(FIX, 'صورة اختبار شفافة.png');
  await sharp({
    create: { width: 320, height: 200, channels: 4, background: { r: 80, g: 150, b: 230, alpha: 0.6 } },
  }).png().toFile(png);

  // صورة فيها EXIF orientation (المفروض تنقلب عند التحويل)
  const rotJpg = path.join(FIX, 'صورة بدوران exif.jpg');
  await sharp({ create: { width: 300, height: 160, channels: 3, background: { r: 220, g: 120, b: 40 } } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toFile(rotJpg);

  const mp3 = path.join(FIX, 'مقطع صوتي.mp3');
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6',
    '-c:a', 'libmp3lame', '-q:a', '5', mp3,
  ]);
  const wav = path.join(FIX, 'مقطع صوتي.wav');
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=0.6', wav,
  ]);
  const mp4 = path.join(FIX, 'فيديو قصير.mp4');
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=550:duration=1',
    '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', mp4,
  ]);

  const pdf = path.join(OUT, 'fixture.pdf');
  let r = await convert([png], 'pdf', { outPath: pdf });
  const pdfFile = r.outputs && r.outputs[0];

  const docx = path.join(OUT, 'fixture.docx');
  r = await convert([png], 'docx', { outPath: docx });
  const docxFile = r.outputs && r.outputs[0];

  const zip = path.join(OUT, 'fixture.zip');
  r = await convert([png, mp3], 'zip', { outPath: zip });
  const zipFile = r.outputs && r.outputs[0];

  // ملفات HEIC/DNG للمدخل: عيّنة HEIC محفوظة بالاختبارات، أو ترميز حقيقي لو الأداة متاحة
  let heic = path.join(__dirname, 'fixtures', 'sample.heic');
  if (!fs.existsSync(heic)) heic = null;
  if (!heic) {
    r = await convert([png], 'heic', { outPath: path.join(OUT, 'fixture.heic') });
    if (!r.errors.length && r.outputs.length && fs.existsSync(r.outputs[0])) heic = r.outputs[0];
  }

  let dng = null;
  r = await convert([png], 'dng', { outPath: path.join(OUT, 'fixture.dng') });
  if (!r.errors.length && r.outputs.length && fs.existsSync(r.outputs[0])) dng = r.outputs[0];

  // ملف HEIC تالف — لازم يعطي رسالة واضحة مش كراش
  const badHeic = path.join(FIX, 'تالف.heic');
  fs.writeFileSync(badHeic, Buffer.from('not a real heic file'));

  return { png, rotJpg, mp3, wav, mp4, pdfFile, docxFile, zipFile, heic, dng, badHeic };
}

(async () => {
  console.log('— تجهيز ملفات الاختبار —');
  const f = await makeFixtures();
  console.log(`  الملفات جاهزة بـ ${WORK}`);
  if (!f.heic) console.log('  (ما في ملف HEIC حقيقي — الجهاز ما فيه أداة ترميز HEIC)');
  if (!f.dng) console.log('  (ما في ملف DNG حقيقي — الجهاز ما فيه أداة ترميز DNG)');

  console.log('\n— صور (PNG/JPG) ← كل الصيغ —');
  const IMAGE_TARGETS = ['pdf', 'png', 'jpg', 'docx', 'heic', 'dng', 'zip', 'rar'];
  for (const [label, file] of [['PNG', f.png], ['JPG', f.rotJpg]]) {
    for (const t of IMAGE_TARGETS) await runCase(label, [file], t);
  }

  console.log('\n— HEIC ← كل الصيغ —');
  for (const t of ['pdf', 'png', 'jpg', 'docx', 'zip']) {
    if (f.heic) await runCase('HEIC', [f.heic], t);
    else skip('HEIC', t, 'ما قدرنا ننشئ ملف HEIC على هذا الجهاز');
  }

  console.log('\n— DNG ← كل الصيغ —');
  for (const t of ['pdf', 'png', 'jpg', 'docx', 'zip']) {
    if (f.dng) await runCase('DNG', [f.dng], t);
    else skip('DNG', t, 'ما قدرنا ننشئ ملف DNG على هذا الجهاز');
  }

  console.log('\n— HEIC تالف ← JPG (رسالة واضحة بدل كراش) —');
  await runCase('HEIC تالف', [f.badHeic], 'jpg');

  console.log('\n— PDF ← صور —');
  if (f.pdfFile) {
    for (const t of ['png', 'jpg']) await runCase('PDF', [f.pdfFile], t);
  }

  console.log('\n— وورد ← PDF وPDF ← وورد —');
  if (f.docxFile) await runCase('DOCX', [f.docxFile], 'pdf');
  if (f.pdfFile) await runCase('PDF', [f.pdfFile], 'docx');

  console.log('\n— صوت وفيديو —');
  await runCase('MP3', [f.mp3], 'wav');
  await runCase('WAV', [f.wav], 'mp3');
  await runCase('MP4', [f.mp4], 'mp3');
  await runCase('MP4', [f.mp4], 'wav');

  console.log('\n— أرشيفات —');
  if (f.zipFile) {
    await runCase('ZIP فك', [f.zipFile], 'zip', { mode: 'dir' });
    await runCase('ZIP ← RAR', [f.zipFile], 'rar');
    // RAR للفك بيتولد بس لو WinRAR منصّب
    let rarFile = null;
    try {
      const r = await convert([f.png], 'rar', { outPath: path.join(OUT, 'fixture.rar') });
      if (r.outputs && r.outputs[0] && fs.existsSync(r.outputs[0])) rarFile = r.outputs[0];
    } catch (_) {
      /* ما في WinRAR */
    }
    if (rarFile) await runCase('RAR فك', [rarFile], 'rar', { mode: 'dir' });
    else skip('RAR فك', 'rar', 'WinRAR مش منصّب — ما قدرنا ننشئ ملف RAR للاختبار');
  }

  console.log('\n— أكتر من ملف —');
  await runCase('PNG+JPG', [f.png, f.rotJpg], 'pdf');
  await runCase('PNG+JPG', [f.png, f.rotJpg], 'docx');
  await runCase('PNG+MP3', [f.png, f.mp3], 'zip');

  /* ------------------------- فحوصات جودة إضافية ------------------------- */
  console.log('\n— فحوصات جودة (شفافية/اتجاه/امتداد) —');
  const sharp = require('sharp');
  const extraFails = [];
  const check = async (label, fn) => {
    try {
      await fn();
      rows.push({ label, status: 'OK', detail: '' });
      console.log(`  ✓ OK          ${label}`);
    } catch (err) {
      extraFails.push(label);
      rows.push({ label, status: 'FAIL', detail: String((err && err.message) || err) });
      console.log(`  ✗ FAIL        ${label}\n        ${String((err && err.message) || err)}`);
    }
  };
  await check('PNG شفاف ← JPG بدون قناة شفافية', async () => {
    const res = await convert([f.png], 'jpg', { outPath: path.join(OUT, 'alpha.jpg') });
    const meta = await sharp(res.outputs[0]).metadata();
    if (meta.hasAlpha) throw new Error('JPG لسا فيه شفافية');
  });
  await check('JPG مع EXIF orientation ← PNG بيدور صح', async () => {
    const res = await convert([f.rotJpg], 'png', { outPath: path.join(OUT, 'rotated.png') });
    const meta = await sharp(res.outputs[0]).metadata();
    if (meta.width !== 160 || meta.height !== 300) {
      throw new Error(`الأبعاد بعد الدوران غلط: ${meta.width}x${meta.height} (المفروض 160x300)`);
    }
  });
  await check('امتداد الناتج مطابق للصيغة المطلوبة', async () => {
    for (const [target, ext] of [['jpg', '.jpg'], ['pdf', '.pdf'], ['zip', '.zip'], ['wav', '.wav']]) {
      const src = target === 'wav' ? f.mp3 : f.png;
      const res = await convert([src], target, { outPath: path.join(OUT, `ext-check.${ext.slice(1)}`) });
      if (!res.outputs[0].toLowerCase().endsWith(ext)) throw new Error(`${target}: ${res.outputs[0]}`);
    }
  });

  /* ------------------------------- التقرير ------------------------------- */
  const counts = { OK: 0, UNSUPPORTED: 0, SKIP: 0, FAIL: 0 };
  for (const r of rows) counts[r.status] += 1;

  const lines = [];
  lines.push('مصفوفة توافق الصيغ');
  lines.push('='.repeat(60));
  for (const r of rows) {
    lines.push(`${r.status.padEnd(11)} ${r.label}${r.detail ? `  — ${r.detail}` : ''}`);
  }
  lines.push('');
  lines.push(`المجموع: ${rows.length} — نجح ${counts.OK} · غير مدعوم ${counts.UNSUPPORTED} · تخطّي ${counts.SKIP} · فشل ${counts.FAIL}`);
  const report = lines.join('\n');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'matrix-report.txt'), report);

  console.log('\n' + '='.repeat(60));
  console.log(`المجموع: ${rows.length} — نجح ${counts.OK} · غير مدعوم ${counts.UNSUPPORTED} · تخطّي ${counts.SKIP} · فشل ${counts.FAIL}`);
  console.log(`التقرير الكامل: ${path.join(OUT_DIR, 'matrix-report.txt')}`);

  fs.rmSync(WORK, { recursive: true, force: true });
  process.exit(counts.FAIL === 0 ? 0 : 1);
})().catch((err) => {
  console.error('MATRIX FAIL', err);
  try { fs.rmSync(WORK, { recursive: true, force: true }); } catch (_) {}
  process.exit(1);
});
