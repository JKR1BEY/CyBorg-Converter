'use strict';

/* اختبار وحدة التنزيل: قراءة الرابط من الكليبورد، أوامر yt-dlp، رسائل الخطأ،
   وتنزيل حقيقي من سيرفر محلي (بدون إنترنت).
   التشغيل: node test/download.test.js */

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  DOWNLOAD_TARGETS,
  downloadTarget,
  extractUrl,
  hostOf,
  safeFileBase,
  formatSelector,
  patternFrom,
  buildArgs,
  buildDownloadArgs,
  friendlyError,
  saveErrorMessage,
  downloadVideo,
  ytdlpPath,
} = require('../src/download');

/** أول قرص غير C: قابل للكتابة (مثل D: أو E:) — يمكن فرضه بـ FC_TEST_DRIVE */
function pickDrive() {
  const forced = process.env.FC_TEST_DRIVE;
  const letters = forced ? [forced.replace(/:.*$/, '').toUpperCase()] : ['D', 'E', 'F', 'G'];
  for (const letter of letters) {
    if (letter === 'C') continue;
    const root = `${letter}:\\`;
    try {
      if (!fs.existsSync(root)) continue;
      const probe = fs.mkdtempSync(path.join(root, 'fc-dl-probe-'));
      fs.rmSync(probe, { recursive: true, force: true });
      return root;
    } catch (_) {
      /* جرّب القرص التالي */
    }
  }
  return null;
}

/** هل بقي أي مجلد/ملف مؤقت تابع للتنزيل أو الكاش؟ */
function hasStagingResidue(dir) {
  if (!fs.existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.fctmp-dl-') || ent.name === 'cache') return true;
      if (ent.isDirectory()) stack.push(path.join(cur, ent.name));
    }
  }
  return false;
}

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}

async function main() {
  console.log('قراءة الرابط:');
  assert(
    extractUrl('شوف هذا الفيديو https://youtu.be/dQw4w9WgXcQ?t=10.') ===
      'https://youtu.be/dQw4w9WgXcQ?t=10',
    'رابط يوتيوب مع علامات ترقيم'
  );
  assert(
    extractUrl('https://www.tiktok.com/@user/video/1234567890') ===
      'https://www.tiktok.com/@user/video/1234567890',
    'رابط تيك توك'
  );
  assert(
    extractUrl('(https://www.instagram.com/reel/ABC123/)') ===
      'https://www.instagram.com/reel/ABC123/',
    'رابط انستغرام بين أقواس'
  );
  assert(extractUrl('ما في رابط هنا') === '', 'نص بدون رابط');
  assert(extractUrl('') === '', 'نص فاضي');
  assert(hostOf('https://www.youtube.com/watch?v=1') === 'youtube.com', 'اسم الموقع');
  assert(hostOf('نص عادي') === '', 'اسم موقع غير صالح');

  console.log('\nأوامر التنزيل:');
  const args720 = buildArgs('video720', 'C:\\Videos\\اسم الفيديو.mp4', { ffmpegDir: 'C:\\ff' });
  assert(args720.indexOf('-f') >= 0 && /height<=\?720/.test(args720[args720.indexOf('-f') + 1]), 'اختيار جودة 720p مع قبول الارتفاع المجهول');
  assert(args720.indexOf('--merge-output-format') >= 0, 'دمج الفيديو والصوت');
  assert(args720.indexOf('--ffmpeg-location') >= 0, 'تمرير مسار ffmpeg');
  assert(args720.indexOf('--no-playlist') >= 0, 'رابط واحد بس مش قائمة تشغيل');
  assert(
    args720.indexOf('--concurrent-fragments') >= 0 && Number(args720[args720.indexOf('--concurrent-fragments') + 1]) >= 16,
    'أجزاء تنزيل متوازية أكتر للسرعة'
  );
  assert(
    args720.indexOf('--http-chunk-size') >= 0 && args720.indexOf('--buffer-size') >= 0,
    'أحجام مخزن/أجزاء أسرع'
  );
  assert(
    args720.indexOf('--no-check-formats') >= 0,
    'تخطّي فحص الصيغ بعد التنزيل (أسرع)'
  );
  assert(
    args720.indexOf('C:\\Videos\\اسم الفيديو.%(ext)s') >= 0,
    'اسم الملف اللي اختاره المستخدم'
  );

  const args1080 = buildArgs('video1080', 'C:\\Videos\\v.mp4', { ffmpegDir: '' });
  assert(/height<=\?1080/.test(args1080[args1080.indexOf('-f') + 1]), 'خيار 1080p');
  assert(/vcodec\^=avc1/.test(args1080[args1080.indexOf('-f') + 1]), 'تفضيل H.264 المتوافق');
  assert(/ext=mp4/.test(formatSelector(1080)), 'احتياط MP4');
  const args480 = buildArgs('video480', 'C:\\Videos\\v.mp4', { ffmpegDir: '' });
  assert(/height<=\?480/.test(args480[args480.indexOf('-f') + 1]), 'خيار 480p');
  const args360 = buildArgs('video360', 'C:\\Videos\\v.mp4', { ffmpegDir: '' });
  assert(/height<=\?360/.test(args360[args360.indexOf('-f') + 1]), 'خيار 360p');

  const argsAudio = buildArgs('audio', 'C:\\Videos\\v.mp3', { ffmpegDir: '' });
  assert(argsAudio.indexOf('-x') >= 0 && argsAudio.indexOf('mp3') >= 0, 'تحويل الصوت لـ MP3');

  const argsBest = buildArgs('video', 'C:\\Videos\\v.mp4', { ffmpegDir: '' });
  const bestSel = argsBest[argsBest.indexOf('-f') + 1];
  assert(/bv\*\[ext=mp4\]\+ba\[ext=m4a\]/.test(bestSel), 'أفضل جودة مع تفضيل MP4');
  assert(/bv\*\+ba\/b/.test(bestSel), 'أفضل جودة متاحة كاحتياط');
  assert(argsBest.indexOf('--merge-output-format') >= 0, 'أفضل جودة بصيغة MP4');

  const argsPercent = buildArgs('video', 'C:\\Videos\\100% done.mp4', { ffmpegDir: '' });
  assert(
    argsPercent.indexOf('C:\\Videos\\100%% done.%(ext)s') >= 0,
    'تهريب علامة % في اسم الملف'
  );
  assert(patternFrom('C:\\Videos\\v.mp4') === 'C:\\Videos\\v.%(ext)s', 'نمط الملف العادي');

  // مسار تخزين مؤقت على نفس قرص الوجهة (بدون أي مسار ثابت على C:)
  const stage720 = 'D:\\مجلد التحميل مع مسافات\\.fctmp-dl-test';
  const stageArgs = buildDownloadArgs('video720', 'D:\\مجلد التحميل مع مسافات\\فيديو 100%.mp4', {
    stagingDir: stage720,
    ffmpegDir: 'C:\\ff',
  });
  assert(
    stageArgs.indexOf('media.%(ext)s') >= 0 &&
      !stageArgs.some((a) => /فيديو 100%|100%%/.test(a)),
    'اسم الملف النهائي (عربي/رموز/%) ما ينمرّر مباشرة لـ yt-dlp'
  );
  const pathFlags = stageArgs.reduce((acc, a, i) => (a === '--paths' ? acc.concat(stageArgs[i + 1]) : acc), []);
  assert(
    pathFlags.includes(`home:${stage720}`) && pathFlags.includes(`temp:${stage720}`),
    'كل مسارات yt-dlp (home/temp) داخل مجلد مؤقت على قرص الوجهة'
  );
  assert(
    stageArgs[stageArgs.indexOf('--cache-dir') + 1] === path.join(stage720, 'cache'),
    'كاش yt-dlp على قرص الوجهة بدل C:'
  );
  assert(
    stageArgs.indexOf('--no-playlist') >= 0 &&
      stageArgs[stageArgs.indexOf('-o') + 1] === 'media.%(ext)s',
    'الناتج المؤقت باسم بسيط داخل مجلد الوجهة'
  );
  assert(DOWNLOAD_TARGETS.length === 6, `6 خيارات تنزيل (${DOWNLOAD_TARGETS.length})`);
  assert(
    DOWNLOAD_TARGETS.map((t) => t.id).join(',') ===
      'video1080,video720,video480,video360,video,audio',
    'ترتيب الخيارات من الأعلى دقة'
  );
  assert(downloadTarget('video1080').ext === 'mp4' && downloadTarget('audio').ext === 'mp3', 'امتداد كل خيار');

  console.log('\nأسماء الملفات:');
  assert(safeFileBase('Me at the zoo') === 'Me at the zoo', 'اسم عادي');
  assert(safeFileBase('a/b\\c:d*e?f"g<h>i|j') === 'a b c d e f g h i j', 'حذف رموز ويندوز الممنوعة');
  assert(safeFileBase('   ') === 'فيديو', 'اسم احتياطي');
  assert(safeFileBase('x'.repeat(200)).length <= 110, 'قص الاسم الطويل');

  console.log('\nرسائل الخطأ:');
  assert(/تسجيل دخول/.test(friendlyError('ERROR: Sign in to confirm your age')), 'رسالة تسجيل الدخول');
  assert(/إنترنت/.test(friendlyError('ERROR: Unable to download webpage: timed out')), 'رسالة الإنترنت');
  assert(/مش مدعوم/.test(friendlyError('ERROR: Unsupported URL: https://x.y')), 'رسالة رابط غير مدعوم');
  assert(/404/.test(friendlyError('ERROR: HTTP Error 404: Not Found')), 'رسالة 404');
  assert(
    /جودة/.test(friendlyError('ERROR: Requested format is not available')),
    'رسالة جودة غير متاحة'
  );
  assert(
    /مساحة القرص/.test(friendlyError('ERROR: ffmpeg: No space left on device')),
    'رسالة مساحة القرص حتى لو ذكر الخطأ ffmpeg'
  );
  assert(
    /صلاحية/.test(friendlyError('ERROR: unable to open for writing: Permission denied')),
    'رسالة صلاحية الكتابة'
  );
  assert(
    /طويل|غير صالح/.test(friendlyError('ERROR: File name too long')),
    'رسالة المسار الطويل'
  );
  const enospc = saveErrorMessage(Object.assign(new Error('no space'), { code: 'ENOSPC' }), 'D:\\Videos\\x.mp4');
  assert(/D:/.test(enospc) && /مساحة القرص/.test(enospc), 'رسالة خطأ الحفظ توضّح القرص (D:)');
  const eacces = saveErrorMessage(Object.assign(new Error('denied'), { code: 'EACCES' }), 'E:\\مجلد\\x.mp4');
  assert(/E:\\مجلد/.test(eacces) && /صلاحية/.test(eacces), 'رسالة خطأ الحفظ توضّح المسار عند انعدام الصلاحية');

  /* --------------------- تنزيل حقيقي من سيرفر محلي --------------------- */

  const bin = ytdlpPath();
  if (!fs.existsSync(bin)) {
    console.log('\nتخطّي اختبار التنزيل: yt-dlp مش موجود');
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-dl-'));
    const src = path.join(tmp, 'sample.mp4');

    let haveVideo = false;
    try {
      const ffmpeg = require('ffmpeg-static');
      execFileSync(
        ffmpeg,
        ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-pix_fmt', 'yuv420p', src],
        { stdio: 'ignore', timeout: 60000 }
      );
      haveVideo = fs.existsSync(src) && fs.statSync(src).size > 0;
    } catch (_) {
      haveVideo = false;
    }

    if (!haveVideo) {
      console.log('\nتخطّي اختبار التنزيل: ما قدرنا نولّد فيديو تجريبي');
    } else {
      const server = http.createServer((req, res) => {
        if (!/\.mp4(\?|$)/.test(req.url)) {
          res.writeHead(404).end();
          return;
        }
        const data = fs.readFileSync(src);
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': data.length });
        res.end(data);
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;
      const url = `http://127.0.0.1:${port}/sample.mp4`;
      const outDir = path.join(tmp, 'out');

      console.log('\nتنزيل حقيقي (سيرفر محلي):');
      let last = {};
      try {
        const result = await downloadVideo({
          url,
          outDir,
          targetId: 'video',
          onProgress: (p) => {
            last = p;
          },
        });
        const file = result.outputs[0];
        assert(fs.existsSync(file), `الملف نزل (${path.basename(file)})`);
        assert(!/\.mp4\.mp4$/i.test(file), 'امتداد واحد بدون تكرار');
        assert(fs.statSync(file).size > 0, 'الملف فيه بيانات');
        assert(last.percent > 0, `التقدّم وصل (${Math.round(last.percent)}%)`);
      } catch (err) {
        assert(false, `التنزيل فشل: ${(err && err.message) || err}`);
      } finally {
        server.close();
      }

      /* -------------------- إلغاء التنزيل وتنظيف البقايا -------------------- */
      console.log('\nإلغاء التنزيل (AbortSignal):');
      const totalBytes = 8 * 1024 * 1024;
      const chunk = Buffer.alloc(64 * 1024, 7);
      const slowServer = http.createServer((req, res) => {
        if (!/\.mp4(\?|$)/.test(req.url)) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': totalBytes });
        let sent = 0;
        const timer = setInterval(() => {
          if (res.destroyed) {
            clearInterval(timer);
            return;
          }
          if (sent >= totalBytes) {
            clearInterval(timer);
            res.end();
            return;
          }
          const n = Math.min(chunk.length, totalBytes - sent);
          res.write(chunk.subarray(0, n));
          sent += n;
        }, 35);
        req.on('close', () => clearInterval(timer));
      });
      await new Promise((r) => slowServer.listen(0, '127.0.0.1', r));
      const slowUrl = `http://127.0.0.1:${slowServer.address().port}/slow.mp4`;
      const cancelDir = path.join(tmp, 'cancel');
      fs.mkdirSync(cancelDir, { recursive: true });
      // ملف قديم بنفس البادئة لازم يضل موجود بعد التنظيف
      const keepFile = path.join(cancelDir, 'clip.keep.txt');
      fs.writeFileSync(keepFile, 'keep-me');
      const controller = new AbortController();
      let sawProgress = false;
      let cancelErr = null;
      let cancelElapsed = 0;
      const cancelStarted = Date.now();
      try {
        await Promise.race([
          downloadVideo({
            url: slowUrl,
            outFile: path.join(cancelDir, 'clip.mp4'),
            targetId: 'video',
            signal: controller.signal,
            onProgress: (p) => {
              if (p && p.percent > 0) sawProgress = true;
              if (sawProgress && !controller.signal.aborted) controller.abort();
            },
          }),
          new Promise((_, rej) =>
            setTimeout(() => rej(new Error('timeout')), 20000)
          ),
        ]);
      } catch (err) {
        cancelErr = err;
      } finally {
        cancelElapsed = Date.now() - cancelStarted;
        slowServer.close();
      }
      assert(!!cancelErr && /إلغاء/.test(String(cancelErr.message)), `الإلغاء رجّع خطأ إلغاء (${cancelErr && cancelErr.message})`);
      assert(cancelElapsed < 10000, `الإلغاء كان سريع (${cancelElapsed}ms)`);
      const cancelList = fs.readdirSync(cancelDir);
      const leftovers = cancelList.filter((n) => n.startsWith('clip.') && n !== 'clip.keep.txt');
      assert(leftovers.length === 0, `ما في ملفات ناقصة بعد الإلغاء (${leftovers.join(', ') || 'نظيف'})`);
      assert(!hasStagingResidue(cancelDir), 'المجلد المؤقت للتنزيل انحذف بعد الإلغاء');
      assert(fs.existsSync(keepFile), 'الملفات القديمة بنفس البادئة ما انلمست');

      /* ------------------- تنزيل حقيقي على قرص غير C: ------------------- */
      console.log('\nتنزيل على قرص غير C: (مسافات/عربي/رموز/اسم طويل):');
      const driveRoot = pickDrive();
      if (!driveRoot) {
        console.log('  تخطّي: ما في قرص غير C: قابل للكتابة');
      } else {
        console.log(`  القرص المستعمل: ${driveRoot}`);
        const driveTmp = path.join(driveRoot, `fc-dl-drive-${process.pid}-${Date.now().toString(36)}`);
        const driveServer = http.createServer((req, res) => {
          if (!/\.mp4(\?|$)/.test(req.url) || /missing/.test(req.url)) {
            res.writeHead(404).end();
            return;
          }
          const data = fs.readFileSync(src);
          res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': data.length });
          res.end(data);
        });
        await new Promise((r) => driveServer.listen(0, '127.0.0.1', r));
        const driveUrl = `http://127.0.0.1:${driveServer.address().port}/sample.mp4`;
        try {
          // 1) اسم ملف فيه عربي ومسافات وأقواس ورموز و%
          const dir1 = path.join(driveTmp, 'مجلد التحميل مع مسافات');
          const wanted = path.join(dir1, "فيديو تجربة (1) 100% 'اقتباس'.mp4");
          let pct = 0;
          const r1 = await downloadVideo({
            url: driveUrl,
            outFile: wanted,
            targetId: 'video',
            onProgress: (p) => {
              if (p && p.percent) pct = p.percent;
            },
          });
          const f1 = r1.outputs[0];
          assert(
            path.resolve(f1).toLowerCase() === path.resolve(wanted).toLowerCase() &&
              fs.existsSync(f1) &&
              fs.statSync(f1).size > 0,
            `نزل بالاسم النهائي على ${driveRoot} (${path.basename(f1)})`
          );
          assert(pct >= 100, `تقدّم التنزيل وصل 100% (${Math.round(pct)}%)`);
          const left1 = fs.readdirSync(dir1);
          assert(
            left1.length === 1 && left1[0] === path.basename(wanted) && !hasStagingResidue(dir1),
            `ما في بقايا مؤقتة أو كاش على ${driveRoot} (${left1.join(', ')})`
          );

          // 2) اسم ملف طويل
          const longName = `${'A'.repeat(120)}.mp4`;
          const dir2 = path.join(driveTmp, 'اسم طويل');
          const r2 = await downloadVideo({
            url: driveUrl,
            outFile: path.join(dir2, longName),
            targetId: 'video',
          });
          assert(
            fs.existsSync(r2.outputs[0]) &&
              path.basename(r2.outputs[0]) === longName &&
              !hasStagingResidue(dir2),
            'اسم ملف طويل ينحفظ صح على القرص غير C:'
          );

          // 3) وضع المجلد (outDir) في مجلد عربي
          const dir3 = path.join(driveTmp, 'مجلد فيديو عربي');
          const r3 = await downloadVideo({ url: driveUrl, outDir: dir3, targetId: 'video' });
          const f3 = r3.outputs[0];
          assert(
            /\.mp4$/i.test(f3) &&
              f3.toLowerCase().startsWith(dir3.toLowerCase()) &&
              fs.existsSync(f3) &&
              fs.statSync(f3).size > 0,
            `وضع المجلد على ${driveRoot} ينزل الفيديو داخل المجلد (${path.basename(f3)})`
          );
          assert(!hasStagingResidue(dir3), 'وضع المجلد ما يخلّي بقايا مؤقتة');

          // 4) مسار حفظ غير صالح (المسار ملف مو مجلد) → رسالة واضحة فيها القرص
          const blocker = path.join(driveTmp, 'ملف-مو-مجلد');
          fs.writeFileSync(blocker, 'x');
          let badErr = null;
          try {
            await downloadVideo({
              url: driveUrl,
              outFile: path.join(blocker, 'x.mp4'),
              targetId: 'video',
            });
          } catch (err) {
            badErr = err;
          }
          assert(
            !!badErr &&
              /تعذّر حفظ|مجلد الحفظ/.test(String(badErr.message)) &&
              String(badErr.message).includes(driveRoot),
            `رسالة خطأ واضحة عند مسار حفظ غير صالح (${badErr && badErr.message})`
          );

          // 5) فشل 404 على القرص غير C: → رسالة مفهومة وبدون بقايا
          const dir5 = path.join(driveTmp, 'فشل 404');
          let err404 = null;
          try {
            await downloadVideo({
              url: `http://127.0.0.1:${driveServer.address().port}/missing.mp4`,
              outFile: path.join(dir5, 'x.mp4'),
              targetId: 'video',
            });
          } catch (err) {
            err404 = err;
          }
          assert(
            !!err404 && /404|تعذّر/.test(String(err404.message)) && !hasStagingResidue(dir5),
            `فشل 404 على ${driveRoot} برسالة مفهومة وبدون بقايا (${err404 && err404.message})`
          );
        } catch (err) {
          assert(false, `اختبار القرص غير C: فشل: ${(err && err.message) || err}`);
        } finally {
          driveServer.close();
          try {
            fs.rmSync(driveTmp, { recursive: true, force: true });
          } catch (_) {
            /* تجاهل */
          }
        }
      }
    }

    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (_) {
      /* تجاهل */
    }
  }

  console.log(failures === 0 ? '\nالتنزيل سليم' : `\n${failures} مشكلة`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('TEST FAIL', e);
  process.exit(1);
});
