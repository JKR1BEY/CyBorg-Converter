'use strict';

/* اختبار القرص غير C: (مثلاً D:) — التحويل، المسارات العربية/المسافات،
   العمليات بين قرصين (نسخ + تحقق + حذف)، والمجلد المؤقت الديناميكي.
   التشغيل:  node test/drives.test.js
   (ممكن تحديد القرص:  FC_TEST_DRIVE=E node test/drives.test.js)  */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { convert } = require('../src/engine');
const {
  normalizePath,
  normalizePaths,
  driveLabel,
  sameDrive,
  createJobTemp,
  removeJobTemp,
  tempSibling,
  writeFileAtomic,
  finalizeTempFile,
  errorInfo,
  quoteWindowsArg,
} = require('../src/paths');

let failures = 0;
function expect(cond, label) {
  if (!cond) {
    failures += 1;
    console.log(`  FAIL ${label}`);
  } else {
    console.log(`  OK   ${label}`);
  }
}

async function check(label, fn) {
  try {
    await fn();
    expect(true, label);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${label}\n       ${String((err && err.message) || err)}`);
  }
}

/** مجلد سطح المكتب الحقيقي — من النظام (بيغطي إعادة التوجيه لـ OneDrive) أو USERPROFILE */
function desktopDir() {
  if (process.env.CONVERTER_TEST_DESKTOP) return process.env.CONVERTER_TEST_DESKTOP;
  const candidates = [];
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Environment]::GetFolderPath("Desktop")',
      ],
      { encoding: 'utf8' }
    );
    candidates.push(out.trim());
  } catch (_) {
    /* PowerShell مش متاح */
  }
  if (process.env.OneDrive) candidates.push(path.join(process.env.OneDrive, 'Desktop'));
  if (process.env.USERPROFILE) candidates.push(path.join(process.env.USERPROFILE, 'Desktop'));
  for (const c of candidates) {
    try {
      if (c && fs.statSync(c).isDirectory()) return c;
    } catch (_) {
      /* جرّب التالي */
    }
  }
  return null;
}

/** أول قرص غير C: قابل للكتابة */
function pickDrive() {  const forced = process.env.FC_TEST_DRIVE;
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

(async () => {
  const driveRoot = pickDrive();
  if (!driveRoot) {
    console.log('ما في قرص غير C: قابل للكتابة — الاختبار ما بينشغّل.');
    process.exit(2);
  }
  console.log(`القرص المستعمل: ${driveRoot} (${driveLabel(driveRoot)})`);

  const stamp = `${process.pid}-${Date.now().toString(36)}`;
  const ROOT = path.join(driveRoot, `fc-drive-${stamp}`);
  const C_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-cross-'));
  const localBase = path.join(ROOT, 'fake-local');
  const oldLocal = process.env.LOCALAPPDATA;
  const oldTemp = process.env.CONVERTER_TEMP_DIR;
  delete process.env.CONVERTER_TEMP_DIR;

  const arabicDir = path.join(ROOT, 'مجلد اختبار مع مسافات');
  const imgSrc = path.join(arabicDir, 'صورة اختبار طويلة الاسم مع مسافات وأرقام ١٢٣.png');
  const audioSrc = path.join(arabicDir, 'مقطع صوتي اختبار.mp3');
  const cImg = path.join(C_TMP, 'c-source صورة.png');

  fs.mkdirSync(arabicDir, { recursive: true });
  fs.mkdirSync(localBase, { recursive: true });

  const sharp = require('sharp');
  await sharp({
    create: { width: 360, height: 240, channels: 4, background: { r: 80, g: 150, b: 230, alpha: 1 } },
  }).png().toFile(imgSrc);
  await sharp({
    create: { width: 200, height: 140, channels: 4, background: { r: 220, g: 90, b: 60, alpha: 1 } },
  }).png().toFile(cImg);
  const ffmpeg = require('ffmpeg-static');
  execFileSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
    '-c:a', 'libmp3lame', '-q:a', '5', audioSrc,
  ]);

  const noTemps = (dir) => {
    const left = fs.readdirSync(dir).filter((n) => n.startsWith('.fctmp-'));
    if (left.length) throw new Error(`ملفات مؤقتة متبقية: ${left.join(', ')}`);
  };

  try {
    console.log('\n— تطبيع المسارات —');
    expect(normalizePath(`"${imgSrc}"`) === imgSrc, 'إزالة الاقتباس من المسار');
    expect(normalizePath(`  "${C_TMP}\\"  `) === C_TMP, 'تطبيع مسار مع سلاش أخير');
    expect(normalizePaths([imgSrc, `"${imgSrc}"`, '', null, cImg]).length === 2, 'إزالة التكرار والفراغات');
    expect(
      driveLabel(imgSrc) === driveLabel(driveRoot) && driveLabel(imgSrc) !== 'C:' && driveLabel(cImg) === 'C:',
      `تمييز الأحرف (${driveLabel(cImg)} و ${driveLabel(imgSrc)})`
    );
    expect(!sameDrive(imgSrc, cImg) && sameDrive(imgSrc, path.join(ROOT, 'x')), 'مقارنة القرص');
    expect(normalizePath('\\\\?\\D:\\a\\b') === 'D:\\a\\b', 'تطبيع بادئة المسار الطويل');
    expect(quoteWindowsArg('D:\\a b\\c.png') === '"D:\\a b\\c.png"', 'اقتباس وسيط فيه مسافة');

    console.log('\n— تحويلات على القرص غير C: —');
    await check('PNG ← JPG (مسار عربي ومسافات، on D:)', async () => {
      const outJpg = path.join(arabicDir, 'نتيجة التحويل إلى JPG.jpg');
      const res = await convert([imgSrc], 'jpg', { outPath: outJpg });
      if (res.errors.length) throw new Error(res.errors[0].message);
      if (!fs.existsSync(outJpg)) throw new Error('ملف JPG مش موجود');
      const meta = await sharp(outJpg).metadata();
      if (meta.width !== 360 || meta.height !== 240) throw new Error(`أبعاد غلط ${meta.width}x${meta.height}`);
      noTemps(arabicDir);
    });

    await check('PNG ← PDF (نفس القرص D:)', async () => {
      const res = await convert([imgSrc], 'pdf');
      if (res.errors.length) throw new Error(res.errors[0].message);
      const out = res.outputs[0];
      if (!fs.existsSync(out) || !/\.pdf$/.test(out)) throw new Error(`الناتج غلط: ${out}`);
      if (fs.statSync(out).size < 500) throw new Error('PDF صغير كتير');
      noTemps(path.dirname(out));
    });

    await check('صورة ← DOCX على D:', async () => {
      const res = await convert([imgSrc], 'docx');
      if (res.errors.length) throw new Error(res.errors[0].message);
      const out = res.outputs[0];
      if (!fs.existsSync(out) || fs.statSync(out).size < 1000) throw new Error(`DOCX غلط: ${out}`);
    });

    await check('DOCX ← PDF مع مجلد مهمة مؤقت على D: (CONVERTER_TEMP_DIR)', async () => {
      const dres = await convert([imgSrc], 'docx');
      if (dres.errors.length) throw new Error(dres.errors[0].message);
      const docxFile = dres.outputs[0];
      const tempRoot = path.join(ROOT, 'job-temp');
      let seenTemp = '';
      process.env.CONVERTER_TEMP_DIR = tempRoot;
      try {
        const res = await convert([docxFile], 'pdf', {
          htmlToPdf: async (html, tmpOpts) => {
            seenTemp = await tmpOpts.getTempDir();
            if (!fs.existsSync(seenTemp)) throw new Error('مجلد المهمة المؤقت مش موجود');
            return Buffer.from('%PDF-1.4\n%mock\n');
          },
        });
        if (res.errors.length) throw new Error(res.errors[0].message);
        if (!seenTemp.toLowerCase().startsWith(tempRoot.toLowerCase())) {
          throw new Error(`المجلد المؤقت مش على القرص المطلوب: ${seenTemp}`);
        }
        if (!fs.existsSync(res.outputs[0])) throw new Error('ملف PDF مش موجود');
      } finally {
        delete process.env.CONVERTER_TEMP_DIR;
      }
    });

    await check('صوت MP3 ← WAV على D: بمسار عربي', async () => {
      const res = await convert([audioSrc], 'wav');
      if (res.errors.length) throw new Error(res.errors[0].message);
      const out = res.outputs[0];
      if (!outsiz(out)) throw new Error('WAV مش موجود أو فاضي');
      noTemps(path.dirname(out));
      function outsiz(p) {
        return fs.existsSync(p) && fs.statSync(p).size > 1000;
      }
    });

    await check('ZIP ثم فك الضغط على D: (أسماء عربية/مسافات)', async () => {
      const outZip = path.join(ROOT, 'أرشيف مضغوط مع مسافات.zip');
      const zres = await convert([imgSrc, audioSrc], 'zip', { outPath: outZip });
      if (zres.errors.length) throw new Error(zres.errors[0].message);
      if (!fs.existsSync(outZip) || fs.statSync(outZip).size < 1000) throw new Error('ZIP غلط');
      noTemps(ROOT);
      const outDir = path.join(ROOT, 'مجلد فك الضغط');
      const xres = await convert([outZip], 'zip', { outDir });
      if (xres.errors.length) throw new Error(xres.errors[0].message);
      if (!xres.outputs.length || !fs.existsSync(xres.outputs[0])) throw new Error('مجلد الفك مش موجود');
      const names = [];
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else names.push(path.relative(xres.outputs[0], p));
        }
      };
      walk(xres.outputs[0]);
      if (path.basename(xres.outputs[0]).indexOf('أرشيف مضغوط مع مسافات') !== 0) {
        throw new Error(`اسم مجلد الفك غلط: ${path.basename(xres.outputs[0])}`);
      }
      if (!names.some((n) => n.indexOf('مقطع صوتي اختبار.mp3') >= 0) || !names.some((n) => /\.png$/i.test(n))) {
        throw new Error(`ملفات الفك ناقصة: ${names.join(', ')}`);
      }
      noTemps(xres.outputs[0]);
    });

    console.log('\n— عمليات بين قرصين (C: ↔ D:) —');
    await check('مصدر على D: ووجهة على C: (كتابة ذرّية)', async () => {
      const outC = path.join(C_TMP, 'cross-drive result صورة.jpg');
      const res = await convert([imgSrc], 'jpg', { outPath: outC });
      if (res.errors.length) throw new Error(res.errors[0].message);
      if (!fs.existsSync(outC) || fs.statSync(outC).size < 200) throw new Error('الناتج على C: مش موجود');
      noTemps(C_TMP);
    });

    await check('مصدر على C: ووجهة على D:', async () => {
      const outD = path.join(arabicDir, 'من C إلى D.jpg');
      const res = await convert([cImg], 'jpg', { outPath: outD });
      if (res.errors.length) throw new Error(res.errors[0].message);
      if (!fs.existsSync(outD) || fs.statSync(outD).size < 200) throw new Error('الناتج على D: مش موجود');
    });

    await check('finalizeTempFile من C: إلى D: (نسخ + تحقق + حذف)', async () => {
      const src = path.join(C_TMP, 'move-me.pdf');
      const dst = path.join(ROOT, 'منقول بين قرصين.pdf');
      fs.writeFileSync(src, Buffer.alloc(4096, 7));
      await finalizeTempFile(src, dst);
      if (fs.existsSync(src)) throw new Error('المصدر لسه موجود بعد النسخ');
      if (!fs.existsSync(dst) || fs.statSync(dst).size !== 4096) throw new Error('الناتج غلط بعد النقل');
    });

    await check('writeFileAtomic على D: (ملف مؤقت شقيق ثم استبدال)', async () => {
      const target = path.join(arabicDir, `long-${'اسم-طويل-'.repeat(12)}.bin`);
      await writeFileAtomic(target, Buffer.from('hello-drive'));
      if (fs.readFileSync(target, 'utf8') !== 'hello-drive') throw new Error('المحتوى غلط');
      const sib = tempSibling(target);
      if (path.dirname(sib) !== path.dirname(target)) throw new Error('المؤقت مش بنفس مجلد الهدف');
      if (path.basename(sib).length > 90) throw new Error('اسم المؤقت طويل — ممكن يتجاوز حد ويندوز');
      noTemps(path.dirname(target));
    });

    await check('اسم مكرر على D: ما يستبدل الملف الموجود', async () => {
      const first = await convert([imgSrc], 'jpg');
      const second = await convert([imgSrc], 'jpg');
      if (first.errors.length || second.errors.length) throw new Error('فشل التحويل');
      if (first.outputs[0] === second.outputs[0]) throw new Error('استبدل الملف الموجود');
      if (!fs.existsSync(first.outputs[0]) || !fs.existsSync(second.outputs[0])) throw new Error('ناتج ناقص');
    });

    console.log('\n— المجلد المؤقت الديناميكي (LocalAppData) —');
    await check('مجلد مؤقت لكل مهمة تحت LocalAppData وبيتنظّف بعدها', async () => {
      process.env.LOCALAPPDATA = localBase;
      let seen = '';
      try {
        const res = await convert([imgSrc], 'jpg', {
          outPath: path.join(arabicDir, 'temp-check.jpg'),
        });
        if (res.errors.length) throw new Error(res.errors[0].message);
        // نجبر استعمال المجلد المؤقت عبر محوّل خارجي وهمي؟ نتحقق من createJobTemp مباشرة:
        const tmp = await createJobTemp('job');
        seen = tmp;
        if (!tmp.toLowerCase().startsWith(path.join(localBase, 'FileConverter', 'Temp').toLowerCase())) {
          throw new Error(`المجلد المؤقت مش تحت LocalAppData: ${tmp}`);
        }
        if (!fs.existsSync(tmp)) throw new Error('المجلد المؤقت مش موجود');
        await removeJobTemp(tmp);
        if (fs.existsSync(tmp)) throw new Error('المجلد المؤقت ما انمسح');
      } finally {
        process.env.LOCALAPPDATA = oldLocal;
      }
      if (!seen) throw new Error('ما انعمل مجلد مؤقت');
    });

    await check('كل مسارات النتائج على القرص غير C: (مش C:)', async () => {
      const res = await convert([imgSrc], 'pdf');
      if (!res.outputs.length) throw new Error('ما في ناتج');
      if (driveLabel(res.outputs[0]) !== driveLabel(imgSrc)) {
        throw new Error(`الناتج راح لقرص غلط: ${res.outputs[0]}`);
      }
    });

    await check('خطأ بملف مش موجود على D: رسالة واضحة', async () => {
      const res = await convert([path.join(arabicDir, 'ما-موجود.png')], 'jpg');
      if (!res.errors.length) throw new Error('المفروض يرجع خطأ');
      if (!/غير موجود/.test(res.errors[0].message)) throw new Error(res.errors[0].message);
    });

    console.log('\n— سطح المكتب (Desktop، مع OneDrive إن كان معاد توجيهه) —');
    const desk = desktopDir();
    if (!desk) {
      console.log('  (ما لقينا مجلد سطح المكتب — تخطّي)');
    } else {
      console.log(`  المجلد: ${desk}`);
      const deskWork = path.join(desk, `fc-desktop-${stamp}`);
      try {
        fs.mkdirSync(deskWork, { recursive: true });
        const deskImg = path.join(deskWork, 'صورة على سطح المكتب مع مسافات.png');
        fs.copyFileSync(imgSrc, deskImg);
        await check('تحويل ملف من سطح المكتب', async () => {
          const res = await convert([deskImg], 'jpg');
          if (res.errors.length) throw new Error(res.errors[0].message);
          const out = res.outputs[0];
          if (!fs.existsSync(out)) throw new Error('الناتج مش موجود');
          if (!out.toLowerCase().startsWith(deskWork.toLowerCase())) {
            throw new Error(`الناتج راح لمكان غلط: ${out}`);
          }
          noTemps(deskWork);
        });
        await check('مسار سطح المكتب بيتطبّع (اقتباس/مسافات/Arabic)', async () => {
          const quoted = `"${deskImg}"`;
          if (normalizePath(quoted) !== deskImg) throw new Error(normalizePath(quoted));
          if (!driveLabel(deskImg)) throw new Error('ما عرفنا قرص سطح المكتب');
        });
      } finally {
        fs.rmSync(deskWork, { recursive: true, force: true });
      }
    }

    console.log('\n— معلومات الخطأ المنظّمة —');
    await check('errorInfo فيه المسار والقرص ورمز الخروج', async () => {
      const err = Object.assign(new Error('فشل'), { code: 3, stderr: 'boom' });
      const info = errorInfo('test', err, { path: imgSrc, exitCode: 3, tool: 'demo.exe' });
      if (
        info.path !== imgSrc ||
        info.drive !== driveLabel(driveRoot) ||
        info.exitCode !== 3 ||
        !/فشل/.test(info.message)
      ) {
        throw new Error(JSON.stringify(info));
      }
    });
  } finally {
    if (oldLocal === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = oldLocal;
    if (oldTemp === undefined) delete process.env.CONVERTER_TEMP_DIR;
    else process.env.CONVERTER_TEMP_DIR = oldTemp;
    fs.rmSync(ROOT, { recursive: true, force: true });
    fs.rmSync(C_TMP, { recursive: true, force: true });
  }

  console.log(failures === 0 ? '\n✅ كل اختبارات الأقراص نجحت' : `\n❌ ${failures} مشكلة`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('DRIVES TEST FAIL', err);
  process.exit(1);
});
