'use strict';

/* وين بينحفظ ناتج التحويل: جنب الملف الأصلي (الافتراضي)، أو منسأل كل مرة.
   إذا المكان ممنوع أو مليان: منوضّح السبب ومنعرض مكان تاني. الفيديوهات إلها مكانها الخاص بـ main. */

const fsp = require('fs').promises;
const path = require('path');
const { TARGETS, TARGET_EXT, kindOf, isArchiveExtraction } = require('./engine/formats');
const { uniquePath } = require('./engine/util');
const { normalizePath, driveLabel, assertWritable, isWriteDenied, deniedMessage } = require('./paths');

const SAVE_MODES = ['same', 'ask'];
const normalizeSaveMode = (value) => (SAVE_MODES.includes(value) ? value : SAVE_MODES[0]);

/** نتأكد إنه اسم الملف بينتهي بامتداد الصيغة المطلوبة */
function withTargetExt(filePath, ext) {
  const clean = normalizePath(filePath);
  if (!ext) return clean;
  const current = path.extname(clean);
  if (current.toLowerCase() === ext.toLowerCase()) return clean;
  if (!current) return clean + ext;
  return clean.slice(0, -current.length) + ext;
}

/** الاسم الافتراضي للناتج (نفس الاسم اللي بيستعمله المحرّك) */
function defaultSaveBase(files, targetId) {
  if ((targetId === 'zip' || targetId === 'rar') && files.length > 1) {
    return path.basename(path.dirname(files[0])) || 'ملفات مضغوطة';
  }
  return path.basename(files[0], path.extname(files[0])) || 'ملف';
}

/** كل الملفات بيصيروا ملف واحد: أرشيف، أو صور بـ PDF أو وورد واحد */
function mergesToOne(files, targetId) {
  if (isArchiveExtraction(files, targetId)) return false;
  if (targetId === 'zip' || targetId === 'rar') return true;
  return (targetId === 'pdf' || targetId === 'docx') && files.every((file) => kindOf(file) === 'image');
}

const isFolder = (dir) => fsp.stat(dir).then((st) => st.isDirectory(), () => false);

/** سبب إنه المجلد ما بينفع، أو '' */
async function placeProblem(dir) {
  try {
    await assertWritable(dir);
    return '';
  } catch (err) {
    if (err.code === 'ENOSPC') return 'full';
    return (await isWriteDenied(err, dir)) ? 'denied' : ''; // غير هيك المحرّك بيعطي الرسالة الصح
  }
}

const reasonText = (problem, dir) =>
  problem === 'full' ? `ما في مساحة كافية على القرص ${driveLabel(dir)} — اختر مكان تاني.` : deniedMessage(dir);

/**
 * @param {object} o
 * @param {Function} o.convert تحويل المحرّك
 * @param {(file: string) => Promise<number>} o.pdfPageCount
 * @param {(kind: 'save' | 'open' | 'message', options: object) => Promise<object>} o.show نافذة من نوافذ ويندوز
 * @param {() => { saveMode: string, lastSaveDir: string }} o.prefs
 * @param {(dir: string) => void} o.remember
 * @param {() => string} o.fallbackDir مكان بيقبل الكتابة عادة، إذا مكان الأصلي ما نفع
 * @param {(event: string, info: object) => void} o.log
 */
function createSavePlace({ convert: run, pdfPageCount, show, prefs, remember, fallbackDir, log }) {
  /** كم ملف رح يطلع؟ واحد = نافذة "حفظ باسم"، أكتر = اختيار مجلد */
  async function countPlannedOutputs(files, targetId) {
    if (isArchiveExtraction(files, targetId)) return 2;
    if (mergesToOne(files, targetId)) return 1;
    if (files.length > 1) return files.length;
    if (kindOf(files[0]) === 'pdf' && (targetId === 'png' || targetId === 'jpg')) {
      try {
        const n = await pdfPageCount(files[0]);
        if (Number.isFinite(n) && n > 0) return n;
      } catch (_) {
        /* ما قدرنا نقرأ عدد الصفحات — منفترض إنه أكتر من صفحة */
      }
      return 2;
    }
    return 1;
  }

  /** نافذة ويندوز بتفتح على آخر مكان. @returns {Promise<{ outPath: string } | { outDir: string } | null>} null = إلغاء */
  async function ask(files, targetId, badDir = '') {
    const { lastSaveDir } = prefs();
    const sourceDir = path.dirname(files[0]);
    const usable = async (dir) => !!dir && dir !== badDir && (await isFolder(dir));
    let startDir = fallbackDir();
    if (await usable(lastSaveDir)) startDir = lastSaveDir;
    else if (await usable(sourceDir)) startDir = sourceDir;

    const ext = TARGET_EXT[targetId] || '';
    const count = await countPlannedOutputs(files, targetId);
    const single = count <= 1;
    let chosen = '';
    if (single) {
      const res = await show('save', {
        title: 'احفظ الملف باسم ومكان جديدين',
        buttonLabel: 'حفظ',
        defaultPath: uniquePath(startDir, defaultSaveBase(files, targetId), ext, null, 1),
        filters: ext ? [{ name: (TARGETS[targetId] || {}).label || targetId, extensions: [ext.slice(1)] }] : undefined,
      });
      if (!res.canceled && res.filePath) chosen = withTargetExt(res.filePath, ext);
    } else {
      let title = `اختر مجلد الحفظ — رح يطلع ${count} ملفات`;
      if (isArchiveExtraction(files, targetId)) {
        title = files.length > 1 ? 'اختر مجلد الحفظ — كل أرشيف بينفك بمجلد لحاله' : 'اختر مجلد الحفظ — بينفك بمجلد باسم الأرشيف';
      }
      const res = await show('open', {
        title,
        buttonLabel: 'حفظ هنا',
        defaultPath: startDir,
        properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
      });
      if (!res.canceled && res.filePaths && res.filePaths.length) chosen = normalizePath(res.filePaths[0]);
    }

    const mode = single ? 'file' : 'folder';
    if (!chosen) {
      log('save-cancel', { target: targetId, mode });
      return null;
    }
    const dir = single ? path.dirname(chosen) : chosen;
    log('save-target', { target: targetId, mode, dir });
    remember(dir);
    return single ? { outPath: chosen } : { outDir: chosen };
  }

  /** منوضّح السبب، وبعدها مكان تاني. null = ألغى */
  async function askAnother(problem, dir, files, targetId) {
    log('save-blocked', { target: targetId, problem, dir });
    const answer = await show('message', {
      type: 'warning',
      title: 'مكان الحفظ',
      message: await reasonText(problem, dir),
      buttons: ['اختيار مكان تاني', 'إلغاء'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (answer.response !== 0) {
      log('save-cancel', { target: targetId, mode: 'blocked' });
      return null;
    }
    return ask(files, targetId, dir);
  }

  /** قبل التحويل. @returns {Promise<object | null>} مكان الحفظ للمحرّك؛ {} = جنب الأصلي، null = إلغاء */
  async function choose(files, targetId) {
    if (prefs().saveMode === 'ask') return ask(files, targetId);
    const sources = mergesToOne(files, targetId) ? files.slice(0, 1) : files;
    for (const dir of new Set(sources.map((file) => path.dirname(file)))) {
      const problem = await placeProblem(dir);
      if (problem) return askAnother(problem, dir, files, targetId);
    }
    return {};
  }

  /**
   * التحويل نفسه. إذا المكان امتلى أو انمنع بالنص، الملفات اللي ما انحفظت بتكمّل بمكان تاني.
   * @param {(open: boolean) => void} onAsk نافذة السؤال فتحت أو سكّرت
   * @returns {Promise<{ outputs: string[], errors: object[], declined?: boolean }>} declined = ما بدو مكان تاني
   */
  async function convert(files, targetId, dest, options, onAsk = () => {}) {
    const outputs = [];
    const errors = [];
    let left = files;
    let place = dest;
    for (;;) {
      let blocked;
      try {
        const result = await run(left, targetId, { ...options, ...place });
        outputs.push(...result.outputs);
        errors.push(...result.errors.filter((e) => !e.place));
        blocked = result.errors.filter((e) => e.place);
      } catch (err) {
        if (err.cancelled) {
          const before = files.length - left.length - errors.length;
          throw Object.assign(err, { outputs: [...outputs, ...(err.outputs || [])], completed: before + (err.completed || 0) });
        }
        if (!err.place && !outputs.length) throw err;
        blocked = left.map((file) => ({ file, message: err.message, place: err.place }));
        if (!err.place) return { outputs, errors: [...errors, ...blocked] };
      }
      if (!blocked.length) return { outputs, errors };

      left = blocked.map((e) => e.file);
      const dir = place.outDir || path.dirname(place.outPath || left[0]);
      onAsk(true);
      const next = await askAnother(blocked[0].place, dir, left, targetId).finally(() => onAsk(false));
      if (!next) return { outputs, errors: [...errors, ...blocked], declined: true };
      place = next;
    }
  }

  return { choose, convert };
}

module.exports = { createSavePlace, normalizeSaveMode, withTargetExt };
