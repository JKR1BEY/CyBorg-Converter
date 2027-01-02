'use strict';

const fs = require('fs/promises');
const path = require('path');
const { kindOf, extOf, optionsFor, isArchiveExtraction, TARGETS, ORDER, KIND_TARGETS, TARGET_EXT } = require('./formats');
const { encodeImage, ensureDecodable } = require('./images');
const { imagesToPdf, pdfToImages, pdfTextPages } = require('./pdf');
const { imagesToDocx, pdfTextToDocx, docxToHtml } = require('./docx');
const { zipPaths } = require('./zip');
const { createRar } = require('./rar');
const { extractArchiveTo } = require('./extract');
const { mediaToAudio } = require('./media');
const { baseName, uniquePath, uniqueDir } = require('./util');
const { throwIfCancelled } = require('./cancel');
const {
  normalizePath,
  normalizePaths,
  driveLabel,
  createJobTemp,
  removeJobTemp,
  tempSibling,
  ensureDir,
  assertWritable,
  isWriteDenied,
  deniedMessage,
  finalizeTempFile,
  writeFileAtomic,
  logError,
} = require('../paths');

/** ملف ظهر بنفس اسم الناتج خلال التحويل ما بينكتب فوقه */
const KEEP = { keepExisting: true };

/**
 * يحوّل مجموعة ملفات إلى صيغة معيّنة.
 * افتراضياً بيحفظ الناتج بجانب الملف الأصلي، أو بالمسار/المجلد اللي بيحدده المستخدم
 * (outPath لناتج واحد، outDir لأكتر من ناتج).
 *
 * @param {string[]} filesInput مسارات مطلقة
 * @param {string} targetId مثل 'pdf' أو 'docx' أو 'zip'
 * @param {{ quality?: number, pageSize?: 'image'|'a4', pdfScale?: number,
 *           outPath?: string, outDir?: string, tempDir?: string,
 *           htmlToPdf?: (html: string, opts?: {getTempDir: () => Promise<string>}) => Promise<Buffer>,
 *           signal?: AbortSignal,
 *           onProgress?: (p: {done:number,total:number,file?:string,note?:string,percent?:number}) => void }} opts
 *   الإلغاء (signal) بيرمي خطأ فيه cancelled=true و outputs و completed = اللي خلص قبل الإلغاء
 *   اسم موجود ما بينكتب فوقه: بياخد (1) وبعدها (2)
 * @returns {Promise<{outputs: string[], errors: {file:string,message:string,place?:'denied'|'full'}[]}>}
 *   place = المشكلة بمكان الحفظ مش بالملف (موجودة كمان على الخطأ المرمي)
 */
async function convert(filesInput, targetId, opts = {}) {
  const target = TARGETS[targetId];
  if (!target) throw new Error(`صيغة غير معروفة: ${targetId}`);
  const files = normalizePaths(Array.isArray(filesInput) ? filesInput : []);
  if (!files.length) throw new Error('ما في ملفات للتحويل');

  const onProgress = opts.onProgress || (() => {});
  const { signal } = opts;
  const errors = [];
  const outputs = [];
  const reserved = new Set();
  const total = files.length;
  let done = 0;

  let jobTemp = null;
  let ownsTemp = false;
  const getJobTemp = async () => {
    if (!jobTemp) {
      if (opts.tempDir) {
        jobTemp = normalizePath(opts.tempDir);
        ownsTemp = false;
      } else {
        jobTemp = await createJobTemp('job');
        ownsTemp = true;
      }
      await fs.mkdir(jobTemp, { recursive: true });
    }
    return jobTemp;
  };
  const tempOpts = { getTempDir: getJobTemp };

  const logFileError = (context, err, filePath, extra = {}) =>
    logError(context, err, {
      path: filePath,
      drive: driveLabel(filePath),
      targetId,
      exitCode: err && err.exitCode,
      ...extra,
    });

  // المستخدم اختار اسم/مكان الحفظ من نافذة الحفظ
  const singleOut = opts.outPath ? normalizePath(opts.outPath) : null;
  const outDir = opts.outDir ? normalizePath(opts.outDir) : null;
  let singleUsed = false;
  const saveDir = singleOut ? path.dirname(singleOut) : outDir;
  if (saveDir) {
    try {
      await ensureDir(saveDir);
      await assertWritable(saveDir);
    } catch (err) {
      err.writeDenied = await isWriteDenied(err, saveDir);
      logFileError('save-dir', err, saveDir);
      throw Object.assign(new Error(await cleanError(err, saveDir)), { cause: err, place: placeProblem(err) });
    }
  }

  /**
   * مسار الإخراج حسب اختيار المستخدم:
   * - singleOut: اسم ومسار محددين (ناتج واحد)
   * - outDir: مجلد محدد (أكتر من ناتج، الأسماء الافتراضية)
   * - ولا شي: بجانب الملف الأصلي (السلوك القديم)
   */
  function destFor(sourceDir, base, ext) {
    if (singleOut && !singleUsed) {
      singleUsed = true;
      return uniquePath(path.dirname(singleOut), baseName(singleOut), path.extname(singleOut) || ext, reserved, 1);
    }
    const dir = outDir || (singleOut ? path.dirname(singleOut) : sourceDir);
    return uniquePath(dir, base, ext, reserved, 1);
  }

  const report = (extra = {}) => onProgress({ done, total, ...extra });

  try {
    /* ---------- فك ضغط: أرشيف ZIP/RAR ← مجلد باسم الأرشيف ---------- */
    if (isArchiveExtraction(files, targetId)) {
      // مجلد اسمه بينتهي بـ .zip/.rar بينضغط عادي — الفك للملفات بس
      let extractable = true;
      for (const file of files) {
        const st = await fs.stat(file).catch(() => null);
        if (st && st.isDirectory()) {
          extractable = false;
          break;
        }
      }

      if (extractable) {
        for (const file of files) {
          throwIfCancelled(signal);
          const destRoot = outDir || path.dirname(singleOut || file);
          try {
            await ensureDir(destRoot);
            const folder = uniqueDir(destRoot, baseName(file) || 'أرشيف', reserved, 1);
            await fs.mkdir(folder); // بدون recursive: مجلد موجود بيوقّف، فما منمسح شي مش إلنا إذا الفك فشل
            report({ file, note: 'فك ضغط الأرشيف…' });
            try {
              await extractArchiveTo(file, folder, {
                signal,
                onFile: (name, n, percent) => report({ file, percent, note: `فك ${n}: ${path.basename(name)}` }),
              });
            } catch (err) {
              // ما نترك مجلد نص فاضي إذا الفك فشل
              await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
              throw err;
            }
            outputs.push(folder);
          } catch (err) {
            if (err && err.cancelled) throw err;
            logFileError('extract-file', err, file, { dest: destRoot });
            errors.push({ file, message: await cleanError(err), place: placeProblem(err) });
          }
          done += 1;
          report({ file });
        }

        return { outputs, errors };
      }
    }

    /* ---------- ضغط: كل الملفات ← ملف ZIP أو RAR واحد ---------- */
    if (targetId === 'zip' || targetId === 'rar') {
      const first = files[0];
      const st = await fs.stat(first).catch(() => null);
      if (!st) throw new Error('الملف غير موجود');
      const dir = path.dirname(first);
      const base =
        files.length === 1
          ? baseName(first)
          : path.basename(path.dirname(first)) || 'ملفات مضغوطة';
      const outPath = destFor(dir, base, TARGET_EXT[targetId]);
      const tmpOut = tempSibling(outPath);

      report({ file: first, note: targetId === 'rar' ? 'ضغط الملفات بملف RAR…' : 'ضغط الملفات…' });
      try {
        if (targetId === 'rar') {
          await createRar(files, tmpOut, {
            signal,
            onNote: (note) => report({ file: first, note }),
          });
        } else {
          await zipPaths(files, tmpOut, {
            signal,
            onFile: (name, n, percent) => report({ file: first, percent, note: `ضغط ${n}: ${name}` }),
          });
        }
        outputs.push(await finalizeTempFile(tmpOut, outPath, KEEP));
      } catch (err) {
        await fs.unlink(tmpOut).catch(() => {});
        if (err && err.cancelled) throw err;
        logFileError(`convert-${targetId}`, err, outPath, { exitCode: err && err.exitCode });
        throw err;
      }
      done = total;
      report({ note: 'تم' });
      return { outputs, errors };
    }

    /* ---------- صور ← ملف PDF واحد ---------- */
    if (targetId === 'pdf') {
      const images = files.filter((f) => kindOf(f) === 'image');
      if (images.length === files.length) {
        const buffers = [];
        for (const [i, file] of images.entries()) {
          throwIfCancelled(signal);
          report({ file, note: `قراءة ${i + 1} من ${images.length}` });
          buffers.push(await ensureDecodable(await fs.readFile(file), file, tempOpts));
        }
        report({ note: 'بناء ملف PDF…' });
        const pdfBuffer = await imagesToPdf(buffers, {
          quality: opts.quality,
          pageSize: opts.pageSize || 'image',
        });
        const dir = path.dirname(images[0]);
        const outPath = destFor(dir, baseName(images[0]), TARGET_EXT.pdf);
        throwIfCancelled(signal);
        outputs.push(await writeFileAtomic(outPath, pdfBuffer, KEEP));
        done = total;
        report({ note: 'تم' });
        return { outputs, errors };
      }
    }

    /* ---------- صور ← ملف وورد واحد ---------- */
    if (targetId === 'docx') {
      const images = files.filter((f) => kindOf(f) === 'image');
      if (images.length === files.length) {
        const buffers = [];
        for (const [i, file] of images.entries()) {
          throwIfCancelled(signal);
          report({ file, note: `قراءة ${i + 1} من ${images.length}` });
          buffers.push(await ensureDecodable(await fs.readFile(file), file, tempOpts));
        }
        report({ note: 'بناء مستند وورد…' });
        const docxBuffer = await imagesToDocx(buffers);
        const dir = path.dirname(images[0]);
        const outPath = destFor(dir, baseName(images[0]), TARGET_EXT.docx);
        throwIfCancelled(signal);
        outputs.push(await writeFileAtomic(outPath, docxBuffer, KEEP));
        done = total;
        report({ note: 'تم' });
        return { outputs, errors };
      }
    }

    /* ---------- الحالة العامة: ملف ملف ---------- */
    for (const file of files) {
      throwIfCancelled(signal);
      const kind = kindOf(file);
      try {
        const allowed = (KIND_TARGETS[kind] || []).indexOf(targetId) >= 0;
        if (!allowed) throw new Error('صيغة الملف غير مدعومة لهذا التحويل');

        if (kind === 'image') {
          report({ file, note: 'جارٍ التحويل…' });
          // encodeImage بيتعامل مع HEIC/DNG (يحاول sharp وبعدها أدوات خارجية)
          const input = await fs.readFile(file);
          let out;
          if (targetId === 'docx') out = await imagesToDocx([await ensureDecodable(input, file, tempOpts)]);
          else if (targetId === 'pdf') out = await imagesToPdf([await ensureDecodable(input, file, tempOpts)], { quality: opts.quality, pageSize: opts.pageSize || 'image' });
          else out = await encodeImage(input, targetId, { quality: opts.quality, inputPath: file, ...tempOpts });
          const outPath = destFor(path.dirname(file), baseName(file), TARGET_EXT[targetId]);
          outputs.push(await writeFileAtomic(outPath, out, KEEP));
        } else if (kind === 'pdf') {
          const input = await fs.readFile(file);
          const onPage = (n, of) =>
            report({ file, percent: (n / of) * 100, note: `صفحة ${n + 1} من ${of}` });
          if (targetId === 'docx') {
            report({ file, note: 'قراءة نص PDF…' });
            const pages = await pdfTextPages(input, { signal });
            const chars = pages.reduce((n, lines) => n + lines.join('').length, 0);
            let out;
            if (chars >= 20) {
              out = await pdfTextToDocx({ pages });
            } else {
              // PDF مصوّر (سكانر) — منحط الصفحات كصور بمستند وورد
              report({ file, note: 'PDF مصوّر — تحويل الصفحات لصور…' });
              const imgs = await pdfToImages(input, 'png', { scale: opts.pdfScale || 2, signal, onPage });
              out = await imagesToDocx(imgs.map((p) => p.buffer));
            }
            const outPath = destFor(path.dirname(file), baseName(file), TARGET_EXT.docx);
            outputs.push(await writeFileAtomic(outPath, out, KEEP));
          } else {
            report({ file, note: 'قراءة صفحات PDF…' });
            const pages = await pdfToImages(input, targetId, { scale: opts.pdfScale, signal, onPage });
            // لو الناتج صفحات متعددة، منحفظها بمجلد الحفظ وبأسماء مرقّمة
            const targetDir = outDir || (singleOut ? path.dirname(singleOut) : path.dirname(file));
            const targetBase = singleOut ? baseName(singleOut) : baseName(file);
            if (pages.length <= 1) {
              const outPath = destFor(path.dirname(file), baseName(file), TARGET_EXT[targetId]);
              outputs.push(await writeFileAtomic(outPath, pages[0].buffer, KEEP));
            } else {
              const written = [];
              try {
                for (const p of pages) {
                  throwIfCancelled(signal);
                  const outPath = uniquePath(targetDir, `${targetBase}-صفحة${p.page}`, TARGET_EXT[targetId], reserved, 1);
                  written.push(await writeFileAtomic(outPath, p.buffer, KEEP));
                }
              } catch (err) {
                // المكان امتلى بالنص: الملف كله بينعاد بمكان تاني، فما منترك نص صفحاته هون
                if (placeProblem(err)) for (const page of written.splice(0)) await fs.unlink(page).catch(() => {});
                throw err;
              } finally {
                outputs.push(...written);
              }
            }
          }
        } else if (kind === 'doc') {
          if (targetId === 'pdf') {
            if (typeof opts.htmlToPdf !== 'function') {
              throw new Error('تحويل وورد ← PDF لازم البرنامج يكون شغّال');
            }
            report({ file, note: 'تجهيز مستند وورد…' });
            const html = await docxToHtml(file);
            report({ file, note: 'طباعة PDF…' });
            const out = await opts.htmlToPdf(html, tempOpts);
            throwIfCancelled(signal);
            const outPath = destFor(path.dirname(file), baseName(file), TARGET_EXT.pdf);
            outputs.push(await writeFileAtomic(outPath, out, KEEP));
          } else {
            throw new Error('صيغة الملف غير مدعومة لهذا التحويل');
          }
        } else if (kind === 'media') {
          const note = targetId === 'mp3' ? 'استخراج الصوت MP3…' : 'تحويل إلى WAV…';
          report({ file, note });
          const outPath = destFor(path.dirname(file), baseName(file), TARGET_EXT[targetId]);
          const tmpOut = tempSibling(outPath);
          try {
            await mediaToAudio(file, targetId, tmpOut, {
              signal,
              onPercent: (percent) => report({ file, note, percent }),
            });
            outputs.push(await finalizeTempFile(tmpOut, outPath, KEEP));
          } catch (err) {
            await fs.unlink(tmpOut).catch(() => {});
            throw err;
          }
        } else {
          throw new Error('صيغة الملف غير مدعومة — جرّب ZIP');
        }
      } catch (err) {
        if (err && err.cancelled) throw err;
        logFileError('convert-file', err, file, { targetId });
        errors.push({ file, message: await cleanError(err), place: placeProblem(err) });
      }
      done += 1;
      report({ file });
    }

    return { outputs, errors };
  } catch (err) {
    if (err && err.cancelled) {
      err.outputs = outputs;
      err.completed = done - errors.length; // كم ملف أصلي نجح قبل الإلغاء
    } else if (err) {
      const place = err.place || placeProblem(err);
      const message = await cleanError(err);
      if (message !== err.message) throw Object.assign(new Error(message), { cause: err, place, exitCode: err.exitCode });
      err.place = place;
    }
    throw err;
  } finally {
    if (ownsTemp && jobTemp) await removeJobTemp(jobTemp);
  }
}

const DISK_FULL = 'ما في مساحة كافية على القرص';
const IN_USE = 'ما قدرنا نوصل للملف — ممكن مفتوح ببرنامج تاني. سكّره وجرّب مرة تانية.';

/** المشكلة بمكان الحفظ مش بالملف؟ ساعتها مكان تاني بيحلها */
function placeProblem(err) {
  if (err && err.writeDenied) return 'denied';
  return /ENOSPC/i.test(`${err && err.code} ${err && err.message}`) || String(err && err.message).includes(DISK_FULL) ? 'full' : undefined;
}

/** رسالة للمستخدم: رسايلنا العربية متل ما هي، ورسايل ويندوز والمكتبات بالعربي. الأصل بيضل بالسجل */
async function cleanError(err, dir) {
  const msg = String((err && err.message) || err || 'خطأ غير معروف');
  // أخطاء الملفات أولاً: رسالتها فيها المسار، واسم الملف ممكن يكون فيه أي كلمة
  if (err && err.writeDenied) return deniedMessage(dir || (err.path ? path.dirname(err.path) : 'هذا المجلد'));
  if (/ENOENT/.test(msg)) return 'الملف غير موجود';
  if (/EACCES|EPERM|EBUSY/.test(msg)) return IN_USE;
  if (/ENOSPC/i.test(msg)) return DISK_FULL;
  const text = msg.replace(/[a-z]:[\\/][^'"\n]*/gi, '');
  if (/[\u0600-\u06FF]/.test(text)) return msg;
  if (/Permission denied/i.test(text)) return IN_USE; // ffmpeg
  if (/password/i.test(text)) return 'ملف PDF محمي بكلمة سر';
  if (/pixel limit|too large|greater than 2 GiB/i.test(text)) return 'الملف أكبر من اللي بيقدر عليه هالتحويل.';
  if (/Cannot find module 'mammoth'/.test(text)) return 'محرّك وورد غير مثبّت';
  if (/unsupported|corrupt|invalid|is empty|central directory|zip file/i.test(text)) return 'الملف تالف أو غير مدعوم';
  return 'ما قدرنا نحوّل الملف. ممكن يكون تالف أو غير مدعوم.';
}

module.exports = {
  convert,
  optionsFor,
  isArchiveExtraction,
  TARGETS,
  ORDER,
  kindOf,
  extOf,
  TARGET_EXT,
};
