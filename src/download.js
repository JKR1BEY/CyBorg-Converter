'use strict';

/**
 * تنزيل الفيديو من رابط منسوخ — باستخدام yt-dlp المدمج.
 * بيدعم يوتيوب وتيك توك وانستغرام وفيس بوك وأغلب المواقع (1000+ موقع).
 *
 * الملف ده مستقل عن Electron عشان ينختبر لحاله.
 */

const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { spawn } = require('child_process');
const {
  normalizePath,
  driveLabel,
  logError,
  finalizeTempFile,
  ensureDir,
  assertWritable,
  isWriteDenied,
  deniedMessage,
} = require('./paths');
const { uniquePath } = require('./engine/util');

/** خيارات التنزيل اللي بتطلع بالدولاب — من الأعلى دقة للأقل */
const DOWNLOAD_TARGETS = [
  {
    id: 'video1080',
    label: '1080p',
    group: 'download',
    ext: 'mp4',
    height: 1080,
    desc: 'جودة 1080p — الأفضل للشاشات الكبيرة',
  },
  {
    id: 'video720',
    label: '720p',
    group: 'download',
    ext: 'mp4',
    height: 720,
    desc: 'جودة 720p — توازن بين الجودة والحجم',
  },
  {
    id: 'video480',
    label: '480p',
    group: 'download',
    ext: 'mp4',
    height: 480,
    desc: 'جودة 480p — ملف أصغر',
  },
  {
    id: 'video360',
    label: '360p',
    group: 'download',
    ext: 'mp4',
    height: 360,
    desc: 'جودة 360p — أصغر حجم وأسرع تنزيل',
  },
  {
    id: 'video',
    label: 'MP4',
    group: 'download',
    ext: 'mp4',
    best: true,
    desc: 'أفضل جودة متاحة (ممكن توصل 4K)',
  },
  {
    id: 'audio',
    label: 'MP3',
    group: 'download',
    ext: 'mp3',
    desc: 'الصوت فقط — بصيغة MP3',
  },
];

function downloadTarget(id) {
  return DOWNLOAD_TARGETS.find((t) => t.id === id) || DOWNLOAD_TARGETS[0];
}

const URL_RE = /https?:\/\/[^\s<>"'`]+/i;

/**
 * نلاقي أول رابط http/https بالنص المنسوخ.
 * منشيل آخر علامات ترقيم ممكن تكون لصقت بالرابط (نقطة، فاصلة، قوس…).
 */
function extractUrl(text) {
  // حماية: لو انمرّر Promise بالغلط (متل clipboard.readText بالـ Electron الجديد)
  if (text && typeof text.then === 'function') return '';
  const m = URL_RE.exec(String(text || ''));
  if (!m) return '';
  return m[0].replace(/[)\]}>.,;:!?'"]+$/, '');
}

/** اسم الموقع للعرض (youtube.com …) */
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch (_) {
    return '';
  }
}

/** اسم ملف آمن لويندوز */
function safeFileBase(name, fallback = 'فيديو') {
  let s = String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .trim();
  if (!s) s = fallback;
  if (s.length > 110) s = s.slice(0, 110).trim();
  return s;
}

/** مسار yt-dlp: جنب ملفات البرنامج، أو من متغيّر بيئة للاختبار */
function ytdlpPath() {
  if (process.env.CONVERTER_YTDLP) return normalizePath(process.env.CONVERTER_YTDLP);
  return path.join(__dirname, '..', 'assets', 'bin', 'yt-dlp.exe');
}

/** مجلد ffmpeg (النسخة المدمجة) — yt-dlp بيحتاجه للدمج وتحويل الصوت */
function ffmpegDir() {
  if (process.env.CONVERTER_FFMPEG) return path.dirname(path.resolve(process.env.CONVERTER_FFMPEG));
  try {
    const ffmpeg = require('ffmpeg-static');
    if (ffmpeg && fs.existsSync(ffmpeg)) return path.dirname(ffmpeg);
  } catch (_) {
    /* تجاهل — يشتغل بدون دمج لو الصيغة أصلية */
  }
  return '';
}

/** نهرب علامة % حتى ما يفسّرها yt-dlp كحقل قالب بالاسم */
function escapePercent(value) {
  return String(value || '').replace(/%/g, '%%');
}

/** نحوّل المسار اللي اختاره المستخدم لنمط yt-dlp (بيغيّر الامتداد حسب الناتج) */
function patternFrom(outFile) {
  const base = escapePercent(
    String(outFile || '').replace(/\.(mp4|mkv|webm|mp3|m4a|opus|wav)$/i, '')
  );
  return `${base}.%(ext)s`;
}

/**
 * سلسلة اختيار الجودة: نفضّل H.264 + AAC داخل MP4 (أوسع توافق على ويندوز)،
 * وبعدها أي MP4، وبعدها أي صيغة متاحة بنفس الحد الأقصى للارتفاع.
 */
function formatSelector(height) {
  // علامة ? مع المقارنة تسمح بالصيغ اللي ارتفاعها غير معروف (مثل الروابط المباشرة)
  // بدون ما نسمح بصيغة ارتفاعها معروف وأكبر من الحد المطلوب.
  const cap = height ? `[height<=?${height}]` : '';
  return [
    `bv*${cap}[vcodec^=avc1]+ba[acodec^=mp4a]`,
    `bv*${cap}[ext=mp4]+ba[ext=m4a]`,
    `b${cap}[ext=mp4]`,
    `bv*${cap}+ba/b${cap}`,
    `b${cap}`,
  ].join('/');
}

/**
 * يوتيوب بيحتاج JavaScript runtime مع yt-dlp. بدل ما نرفق واحد، منشغّل ملف البرنامج نفسه
 * كـ Node (ELECTRON_RUN_AS_NODE) — نفس النسخة المرفقة، بدون أي تنزيل إضافي.
 */
function jsRuntimeArgs() {
  return ['--js-runtimes', `node:${process.execPath}`];
}

function ytdlpEnv() {
  return { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', ELECTRON_RUN_AS_NODE: '1' };
}

/** نبني أوامر yt-dlp حسب الخيار المختار */
function buildArgs(targetId, outFile, opts = {}) {
  const target = downloadTarget(targetId);

  const args = [
    '--no-playlist',
    '--newline',
    // --print بيضمّن --quiet، فهذا بيرجّع سطور التقدّم الحقيقية للـ Dynamic Island
    '--progress',
    '--windows-filenames',
    '--no-mtime',
    // سرعة أعلى: أجزاء متوازية أكتر + مخزن مؤقت أكبر + إعادة محاولة أوسع
    '--concurrent-fragments',
    '16',
    '--http-chunk-size',
    '10M',
    '--buffer-size',
    '4M',
    '--retries',
    '15',
    '--fragment-retries',
    '15',
    '--socket-timeout',
    '20',
    '--no-check-formats',
    '--no-simulate',
    '--print',
    'before_dl:FC_TITLE:%(title)s',
    '--print',
    'after_move:FC_OUT:%(filepath)s',
    '-o',
    opts.pattern || patternFrom(outFile),
  ];

  const ff = opts.ffmpegDir === undefined ? ffmpegDir() : opts.ffmpegDir;
  if (ff) args.push('--ffmpeg-location', ff);

  if (target.id === 'audio') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else if (target.best) {
    // أفضل جودة متاحة، مع تفضيل MP4 عشان يفتح على كل المشغّلات
    args.push('-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b');
    args.push('--merge-output-format', 'mp4');
  } else {
    // H.264 + AAC أولاً: مضمونة الفتح على ويندوز وكل المشغّلات
    args.push('-f', formatSelector(target.height));
    args.push('--merge-output-format', 'mp4');
  }

  return args;
}

/**
 * أوامر التنزيل الكاملة مع مجلد مؤقت على قرص الوجهة نفسه:
 * home/temp/cache كلها داخل stagingDir عشان ما نلمس C: أبداً، والناتج
 * النهائي بينتقل للاسم اللي اختاره المستخدم عبر finalizeTempFile.
 */
function buildDownloadArgs(targetId, outFile, opts = {}) {
  const stagingDir = opts.stagingDir || '';
  const stagePattern = outFile ? 'media.%(ext)s' : '%(title)s [%(id)s].%(ext)s';
  const args = buildArgs(targetId, outFile, {
    pattern: stagePattern,
    ffmpegDir: opts.ffmpegDir,
  });
  if (stagingDir) {
    args.push(
      '--paths',
      `home:${stagingDir}`,
      '--paths',
      `temp:${stagingDir}`,
      '--cache-dir',
      path.join(stagingDir, 'cache')
    );
  }
  return args;
}

/** نقرأ آخر سطر خطأ ونحوّله لرسالة عربية مفهومة */
function friendlyError(text, { writeDenied = true } = {}) {
  const s = String(text || '');
  if (/Sign in to confirm|login required|log in|Log in|requires authentication|cookies/i.test(s)) {
    return 'الفيديو بدّه تسجيل دخول — جرّب رابط فيديو عام.';
  }
  if (/Unsupported URL/i.test(s)) {
    return 'هذا الرابط مش مدعوم للتنزيل. جرّب رابط فيديو من يوتيوب أو تيك توك أو انستغرام أو فيسبوك.';
  }
  if (/Requested format is not available|No video formats found|Requested format not available/i.test(s)) {
    return 'الجودة المطلوبة مش متاحة لهذا الفيديو — جرّب جودة تانية.';
  }
  if (/Private video|is private|Video unavailable|This video is not available/i.test(s)) {
    return 'الفيديو مش متاح أو خاص (Private).';
  }
  if (/HTTP Error 404/i.test(s)) {
    return 'الرابط ما لقى الفيديو (404) — تأكد إنه الرابط صح.';
  }
  if (/Unable to download webpage|getaddrinfo|ENOTFOUND|timed out|Connection|network/i.test(s)) {
    return 'ما قدرنا نوصل للإنترنت — تأكد من الاتصال وجرّب مرة تانية.';
  }
  if (/No space left|ENOSPC|disk full|not enough space/i.test(s)) {
    return 'مساحة القرص ما تكفي لحفظ الفيديو — فضِّ مساحة أو اختر قرصاً ثاني.';
  }
  if (writeDenied && /Permission denied|Access is denied|Errno 13|EACCES|EPERM|unable to open for writing|unable to create directory|Read-only file system/i.test(s)) {
    return 'ما عندنا صلاحية نكتب في مجلد الحفظ — اختر مجلداً ثاني.';
  }
  if (/File name too long|Errno 36|path too long|Invalid argument|Errno 22/i.test(s)) {
    return 'مسار الحفظ طويل أو غير صالح — اختر اسماً أو مجلداً أقصر.';
  }
  if (/ffmpeg|ffprobe/i.test(s)) {
    return 'صار خطأ بمحرّك الصوت/الفيديو (ffmpeg) — جرّب جودة تانية.';
  }

  const lines = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\[download\]\s+\d/.test(l));
  const last = lines.length ? lines[lines.length - 1] : '';
  return last ? `تعذّر التنزيل: ${last}` : 'تعذّر التنزيل — جرّب مرة تانية.';
}

/** رسالة واضحة لأخطاء الحفظ/النقل على قرص الوجهة (صلاحيات، مساحة، مسار) */
async function saveErrorMessage(err, targetPath, dir = targetPath) {
  const code = err && err.code;
  const where = targetPath || '';
  const drive = driveLabel(where);
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return `مساحة القرص ${drive || ''} ما تكفي لحفظ الفيديو — فضِّ مساحة أو اختر قرصاً ثاني.`.replace(/\s+/g, ' ');
  }
  if (await isWriteDenied(err, dir)) return deniedMessage(where);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') {
    return `ويندوز منع حفظ ${where} مع إن المجلد مسموح — ممكن ملف بنفس الاسم مفتوح ببرنامج تاني (${code}).`;
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return `مجلد الحفظ مش موجود: ${where}`;
  }
  return `تعذّر حفظ الفيديو في ${where || drive}: ${(err && err.message) || err}`;
}

/** نقتل العملية وكل الأبناء (ffmpeg/ffprobe) على ويندوز — بدون أي انتظار متزامن */
function killProcessTree(child) {
  if (!child || !child.pid) return;
  const fallback = () => {
    try {
      child.kill();
    } catch (_) {
      /* تجاهل */
    }
  };
  try {
    if (process.platform === 'win32') {
      let killedByTaskkill = false;
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', fallback);
      killer.on('exit', (code) => {
        if (code === 0) killedByTaskkill = true;
        else if (!killedByTaskkill) fallback();
      });
      if (killer.unref) killer.unref();
      return;
    }
  } catch (_) {
    /* نكمّل بالطريقة العادية */
  }
  fallback();
}

/**
 * نجيب عنوان الفيديو قبل التنزيل (عشان نقترح اسم ملف حلو).
 * إذا فشل أو انلغى، منرجع نص فاضي — التنزيل بيكمّل عادي.
 */
function fetchTitle(url, { timeout = 45000, signal } = {}) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve('');
      return;
    }
    const bin = ytdlpPath();
    let child = null;
    let out = '';
    let done = false;
    let timer = null;

    const onAbort = () => finish('');
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (child && child.exitCode === null && child.signalCode === null) {
        try {
          killProcessTree(child);
        } catch (_) {
          /* تجاهل */
        }
      }
      resolve(value);
    };

    timer = setTimeout(() => finish(''), timeout);
    if (timer.unref) timer.unref();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    // فحص وجود الأداة بشكل غير متزامن حتى ما نعلّق خيط الواجهة
    fsp.access(bin).then(() => {
      if (done) return;
      try {
        child = spawn(
          bin,
          [...jsRuntimeArgs(), '--no-playlist', '--no-warnings', '--no-cache-dir', '--skip-download', '--no-check-formats', '--print', '%(title)s', '--', url],
          { windowsHide: true, cwd: path.dirname(bin), env: ytdlpEnv() }
        );
      } catch (_) {
        finish('');
        return;
      }
      child.stdout.on('data', (c) => {
        out += c.toString('utf8');
        if (out.length > 8000) out = out.slice(-8000);
      });
      child.on('error', () => finish(''));
      child.on('close', () => {
        const line = out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('[') && !/^WARNING/i.test(l))
          .pop();
        finish(line || '');
      });
    }).catch(() => finish(''));
  });
}

/**
 * ينزّل الفيديو لمسار معيّن (اسم الملف اللي اختاره المستخدم).
 * onProgress({ percent, title, file }) بينبعت أثناء التنزيل.
 * يرجع { outputs: [filePath], title }.
 */
function downloadVideo({ url, outFile: outFileInput, outDir: outDirInput, targetId, onProgress, signal, staging }) {
  return new Promise((resolve, reject) => {
    const bin = ytdlpPath();
    const outFile = outFileInput ? normalizePath(outFileInput) : '';
    const outDir = outDirInput ? normalizePath(outDirInput) : '';

    // توافق مع النداء القديم (مجلد بس)
    const destDir = outFile ? path.dirname(outFile) : outDir;
    if (!destDir) {
      reject(new Error('ما اخترت وين ينحفظ الفيديو.'));
      return;
    }

    const cancelError = () => {
      const err = new Error('تم إلغاء التنزيل.');
      err.cancelled = true;
      return err;
    };
    if (signal && signal.aborted) {
      reject(cancelError());
      return;
    }

    let child = null;
    let stdout = '';
    let stderr = '';
    let outFileDone = '';
    let title = '';
    let percent = 0;
    let speed = '';
    let eta = '';
    let note = '';
    let stage = 'downloading';
    let hasProgress = false;
    let aborted = false;
    let abortListener = null;
    let settled = false;
    let abortTimers = [];
    // مجلد مؤقت على نفس قرص/مجلد الوجهة: كل كتابات yt-dlp/ffmpeg المؤقتة تصير هناك،
    // وبعد اكتمال الملف ننقله ذرّياً (rename أو copy+verify+delete) للاسم النهائي.
    let stagingDir = '';
    let stageOut = '';
    let stagingRemoved = false;

    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    const removeStaging = async () => {
      if (!stagingDir || stagingRemoved) return;
      const dir = stagingDir;
      await deleteStaging(dir);
      if (staging) staging.done(dir);
    };

    const deleteStaging = async (dir) => {
      for (let attempt = 0; attempt <= 6; attempt += 1) {
        try {
          await fsp.rm(dir, { recursive: true, force: true });
          stagingRemoved = true;
          return;
        } catch (err) {
          if (err && err.code === 'ENOENT') {
            stagingRemoved = true;
            return;
          }
          if (attempt >= 6) {
            logError('yt-dlp-staging-cleanup', err, {
              tool: bin,
              path: dir,
              drive: driveLabel(dir),
              cwd: destDir,
            });
            return;
          }
          await wait(80 + attempt * 40);
        }
      }
    };

    /** المسار النهائي المقصود من ملف مؤقت أنشأه yt-dlp (نفس اسم/امتداد الوجهة) */
    const finalTargetFor = (stagedPath) => {
      const ext = path.extname(stagedPath) || (outFile ? path.extname(outFile) : '');
      if (outFile) {
        if (ext.toLowerCase() === path.extname(outFile).toLowerCase()) return outFile;
        // امتداد غير اللي وافق عليه المستخدم بنافذة الحفظ: ما منستبدل ملف موجود بدون سؤال
        return uniquePath(path.dirname(outFile), path.basename(outFile, path.extname(outFile)), ext);
      }
      return path.join(destDir, path.basename(stagedPath));
    };

    const setStageOutput = (raw) => {
      const p = normalizePath(raw);
      if (!p) return;
      stageOut = p;
      outFileDone = finalTargetFor(p);
    };

    const emit = () => {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress({ percent, title, file: outFileDone, speed, eta, note, stage, hasProgress });
      } catch (_) {
        /* تجاهل */
      }
    };

    const handleLine = (line) => {
      const fcTitle = /^FC_TITLE:(.*)$/.exec(line);
      if (fcTitle) {
        title = fcTitle[1].trim();
        emit();
        return;
      }
      const fcOut = /^FC_OUT:(.*)$/.exec(line);
      if (fcOut) {
        setStageOutput(fcOut[1].trim());
        percent = 100;
        hasProgress = true;
        stage = 'done';
        note = '';
        speed = '';
        eta = '';
        emit();
        return;
      }
      const dl = /^\[download\]\s+(\d{1,3}(?:\.\d+)?)%/.exec(line);
      if (dl) {
        percent = Math.min(99.9, parseFloat(dl[1]));
        hasProgress = true;
        stage = 'downloading';
        note = '';
        const sp = /\bat\s+([0-9.]+\s*[KMG]?i?B\/s)/i.exec(line);
        if (sp) speed = sp[1].replace(/\s+/g, ' ');
        const et = /\bETA\s+([0-9:]+)/i.exec(line);
        if (et) eta = et[1];
        emit();
        return;
      }
      const merge = /^\[Merger\]\s+Merging formats into\s+"?([^"]+)"?/.exec(line);
      if (merge) {
        setStageOutput(merge[1].trim());
        percent = 99;
        hasProgress = true;
        stage = 'merging';
        speed = '';
        eta = '';
        note = 'جارٍ دمج الفيديو والصوت…';
        emit();
        return;
      }
      const destLine = /^\[(?:download|ExtractAudio)\]\s+Destination:\s+"?([^"]+)"?/.exec(line);
      if (destLine) {
        setStageOutput(destLine[1].trim());
        if (/^\[ExtractAudio\]/.test(line)) {
          stage = 'converting';
          percent = 99;
          hasProgress = true;
          note = 'جارٍ تحويل الصوت إلى MP3…';
          speed = '';
          eta = '';
        } else {
          stage = 'downloading';
          note = '';
          speed = '';
          eta = '';
        }
        emit();
      }
    };

    const feed = (chunk, isErr) => {
      const text = chunk.toString('utf8');
      if (isErr) {
        // نحتفظ بكل رسائل الخطأ عشان نعرف السبب الحقيقي
        stderr += text;
        if (stderr.length > 40000) stderr = stderr.slice(-40000);
        return;
      }
      stdout += text;
      const parts = stdout.split(/\r?\n/);
      stdout = parts.pop();
      for (const line of parts) handleLine(line);
    };

    const detachAbort = () => {
      if (signal && abortListener) {
        signal.removeEventListener('abort', abortListener);
        abortListener = null;
      }
    };

    const clearAbortTimers = () => {
      for (const t of abortTimers) clearTimeout(t);
      abortTimers = [];
    };

    // أي إنهاء (نجاح/فشل/إلغاء) يمر من هنا مرة وحدة: نفصل المستمعين وبعدها ننضّف بدون تعليق الخيط
    const finalize = (fn) => {
      if (settled) return;
      settled = true;
      clearAbortTimers();
      detachAbort();
      Promise.resolve()
        .then(fn)
        .catch((err) => {
          try {
            reject(err);
          } catch (_) {
            /* تجاهل */
          }
        });
    };

    const isAborted = () => aborted || !!(signal && signal.aborted);

    const abortNow = () => {
      if (aborted || settled) return;
      aborted = true;
      // نقطع شجرة العمليات (yt-dlp + ffmpeg)؛ التنظيف بيصير لما تخلص العملية
      if (child) killProcessTree(child);
      const force = setTimeout(() => {
        if (child) {
          try {
            child.kill();
          } catch (_) {
            /* تجاهل */
          }
        }
      }, 2000);
      // أمان: لو العملية ما سكّرت خلال 7 ثواني، ننضّف (غير متزامن) ونرجّع إلغاء بدل ما نعلق
      const bail = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearAbortTimers();
        detachAbort();
        if (child) killProcessTree(child);
        removeStaging().then(
          () => reject(cancelError()),
          () => reject(cancelError())
        );
      }, 7000);
      abortTimers.push(force, bail);
      if (force.unref) force.unref();
      if (bail.unref) bail.unref();
    };

    // كل خطوات التحضير والتنظيف غير متزامنة — ما في أي انتظار/شبكة على خيط الواجهة
    (async () => {
      try {
        await fsp.access(bin);
      } catch (_) {
        reject(new Error('أداة التنزيل (yt-dlp) مش موجودة — أعد تثبيت البرنامج.'));
        return;
      }
      if (isAborted()) {
        reject(cancelError());
        return;
      }
      try {
        await ensureDir(destDir);
        // منكتشف المنع قبل التنزيل، مش بعد ما يخلص
        await assertWritable(destDir);
      } catch (err) {
        logError('yt-dlp-mkdir', err, {
          tool: bin,
          path: destDir,
          drive: driveLabel(destDir),
        });
        reject(Object.assign(new Error(await saveErrorMessage(err, destDir)), { cause: err }));
        return;
      }
      if (isAborted()) {
        reject(cancelError());
        return;
      }

      const token = `${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
      stagingDir = path.join(destDir, `.fctmp-dl-${token}`);
      try {
        // منسجّله قبل ما ينعمل، حتى ينمسح بالتشغيل الجاي إذا البرنامج انطفى بالنص
        if (staging) staging.add(stagingDir);
        await fsp.mkdir(stagingDir, { recursive: true });
      } catch (err) {
        logError('yt-dlp-mkdir-staging', err, {
          tool: bin,
          path: stagingDir,
          drive: driveLabel(stagingDir),
          cwd: destDir,
        });
        if (staging) staging.done(stagingDir);
        stagingDir = '';
        reject(Object.assign(new Error(await saveErrorMessage(err, destDir)), { cause: err }));
        return;
      }
      if (isAborted()) {
        await removeStaging();
        reject(cancelError());
        return;
      }

      // نستخدم اسمًا مؤقتًا بسيطًا داخل مجلد على قرص الوجهة؛ الاسم النهائي
      // (عربي/مسافات/رموز/طويل) ينكتب بالنقل الذرّي بعد اكتمال التنزيل.
      const args = buildDownloadArgs(targetId, outFile, { stagingDir });
      args.push(...jsRuntimeArgs(), '--', url);
      try {
        child = spawn(bin, args, {
          windowsHide: true,
          cwd: stagingDir,
          env: ytdlpEnv(),
        });
      } catch (err) {
        logError('yt-dlp-spawn', err, {
          tool: bin,
          path: outFile || destDir,
          drive: driveLabel(outFile || destDir),
          cwd: stagingDir,
          staging: stagingDir,
          args: args.join(' '),
        });
        await removeStaging();
        reject(new Error(`ما قدرنا نشغّل أداة التنزيل: ${(err && err.message) || err}`));
        return;
      }

      child.stdout.on('data', (c) => feed(c, false));
      child.stderr.on('data', (c) => feed(c, true));

      if (signal) {
        abortListener = abortNow;
        if (signal.aborted) abortNow();
        else signal.addEventListener('abort', abortListener, { once: true });
      }

      child.on('error', (err) => {
        finalize(async () => {
          await removeStaging();
          if (isAborted()) {
            reject(cancelError());
            return;
          }
          const outErr = new Error(`ما قدرنا نشغّل أداة التنزيل: ${(err && err.message) || err}`);
          logError('yt-dlp-error', err, {
            tool: bin,
            path: outFile || destDir,
            drive: driveLabel(outFile || destDir),
            cwd: stagingDir || destDir,
            staging: stagingDir,
          });
          reject(outErr);
        });
      });

      child.on('close', (code) => {
        finalize(async () => {
          if (isAborted()) {
            await removeStaging();
            reject(cancelError());
            return;
          }
          if (code !== 0) {
            await removeStaging();
            // رسالة الصلاحية بس إذا المجلد فعلاً ممنوع، مش لأن الكلمة ظهرت بمخرجات yt-dlp
            const writeDenied = await assertWritable(destDir).then(
              () => false,
              (err) => isWriteDenied(err, destDir)
            );
            const outErr = new Error(
              writeDenied ? await deniedMessage(destDir) : friendlyError(stderr || stdout, { writeDenied: false })
            );
            outErr.exitCode = typeof code === 'number' ? code : -1;
            logError('yt-dlp-failed', outErr, {
              tool: bin,
              path: outFile || destDir,
              drive: driveLabel(outFile || destDir),
              cwd: stagingDir || destDir,
              staging: stagingDir,
              exitCode: typeof code === 'number' ? code : -1,
              stderr: (stderr || stdout || '').slice(-1200),
            });
            reject(outErr);
            return;
          }

          // نتحقق إن الناتج المؤقت موجود فعلاً وبحجم غير صفري قبل النقل النهائي
          if (stageOut) {
            try {
              const st = await fsp.stat(stageOut);
              if (!st.isFile() || st.size <= 0) stageOut = '';
            } catch (_) {
              stageOut = '';
            }
          }
          if (!stageOut) {
            // احتياط: نلاقي أحدث ملف داخل المجلد المؤقت (نتجاهل الأجزاء/cache)
            try {
              const names = await fsp.readdir(stagingDir);
              const candidates = [];
              for (const name of names) {
                if (name === 'cache' || /\.(part|ytdl|temp)$/i.test(name)) continue;
                const p = path.join(stagingDir, name);
                try {
                  const st = await fsp.stat(p);
                  if (st.isFile() && st.size > 0) candidates.push({ p, m: st.mtimeMs });
                } catch (_) {
                  /* تجاهل */
                }
              }
              candidates.sort((a, b) => b.m - a.m);
              if (candidates.length) {
                stageOut = candidates[0].p;
                outFileDone = finalTargetFor(stageOut);
              }
            } catch (_) {
              /* تجاهل */
            }
          }

          if (!stageOut) {
            await removeStaging();
            const outErr = new Error('التنزيل خلص بس ما لقينا الملف — جرّب مجلد ثاني.');
            logError('yt-dlp-no-output', outErr, {
              tool: bin,
              path: outFile || destDir,
              drive: driveLabel(outFile || destDir),
              cwd: stagingDir || destDir,
              staging: stagingDir,
              exitCode: code,
              stderr: (stderr || stdout || '').slice(-800),
            });
            reject(outErr);
            return;
          }

          const finalTarget = finalTargetFor(stageOut);
          let finalPath = '';
          try {
            // نقل ذرّي على نفس القرص: rename، وإذا فشل copy + تحقق + حذف المصدر
            finalPath = await finalizeTempFile(stageOut, finalTarget);
          } catch (err) {
            logError('yt-dlp-finalize', err, {
              tool: bin,
              path: finalTarget,
              drive: driveLabel(finalTarget),
              cwd: stagingDir || destDir,
              staging: stagingDir,
              source: stageOut,
              exitCode: code,
              stderr: (stderr || stdout || '').slice(-800),
            });
            await removeStaging();
            const outErr = new Error(await saveErrorMessage(err, finalTarget, path.dirname(finalTarget)));
            outErr.exitCode = typeof code === 'number' ? code : -1;
            outErr.cause = err;
            reject(outErr);
            return;
          }

          await removeStaging();
          outFileDone = finalPath;
          resolve({ outputs: [finalPath], title: title || path.basename(finalPath) });
        });
      });
    })().catch((err) => {
      removeStaging().finally(() => {
        try {
          reject(err);
        } catch (_) {
          /* تجاهل */
        }
      });
    });
  });
}

module.exports = {
  DOWNLOAD_TARGETS,
  downloadTarget,
  extractUrl,
  hostOf,
  safeFileBase,
  ytdlpPath,
  ffmpegDir,
  formatSelector,
  patternFrom,
  buildArgs,
  buildDownloadArgs,
  jsRuntimeArgs,
  ytdlpEnv,
  friendlyError,
  saveErrorMessage,
  fetchTitle,
  downloadVideo,
  killProcessTree,
};
