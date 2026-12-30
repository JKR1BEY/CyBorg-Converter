'use strict';

/**
 * تنزيلة كاملة من الرابط للملف: إيجاد الفيديو، الاختيار إذا في أكتر من واحد، مكان الحفظ، والتنزيل.
 * الواجهة كلها (ui) بتيجي من برّا، فبينفحص بدون نوافذ.
 */

const path = require('path');
const { DownloadError } = require('./dlerrors');
const { downloadTarget, safeFileBase } = require('./download');
const { uniquePath } = require('./engine/util');
const { cancelError } = require('./ytdlp');

/** مشاكل بتصير مع كل فيديو بعدها كمان، فما بيفيد نكمّل القائمة */
const STOP = new Set(['offline', 'space', 'denied', 'path', 'tool']);

/**
 * @param {object} o
 * @param {string} o.url
 * @param {string} o.targetId الجودة من دولاب التنزيل
 * @param {import('./download').DownloadSession} o.session
 * @param {AbortSignal} o.signal
 * @param {object} [o.staging] سجل المجلدات المؤقتة
 * @param {(count: number) => Promise<boolean>} o.reserve حجز رصيد لما نعرف إنه في أكتر من فيديو
 * @param {object} o.ui
 *   pick(found, preview) → العناصر المختارة أو null
 *   saveAs(title, ext) → مسار الملف أو null
 *   folder(count) → مجلد أو null
 *   progress({ percent, note, speed, eta, name, index, total, audio })
 * @returns {Promise<{ files: string[], failed: { title: string, error: Error }[], missing: number, cancelled?: boolean } | null>}
 *   null = المستخدم لغى قبل ما ينزل شي
 */
async function runVideoJob({ url, targetId, session, signal, staging, reserve, ui }) {
  const check = () => {
    if (signal.aborted) throw cancelError();
  };
  const choose = async (found) => {
    const previews = session.previews();
    try {
      return await ui.pick(found, previews.get);
    } finally {
      previews.stop();
      check();
    }
  };
  // رابط صوت بس (متل SoundCloud): ما في فيديو، فأي جودة بتصير MP3
  const targetOf = (item) => downloadTarget(item.audioOnly ? 'audio' : targetId);

  let found = await session.find(url);
  let picked = found.items;
  // اللي اخترناه ممكن يكون هو نفسه قائمة (قناة فيها قوائم)
  while (found.items.length > 1) {
    picked = await choose(found);
    if (!picked) return null;
    if (picked.length > 1) break;
    found = await session.resolve(picked[0]);
    picked = found.items;
  }

  if (picked.length === 1) {
    const [item] = picked;
    const target = targetOf(item);
    const outFile = await ui.saveAs(item.title, target.ext);
    check();
    if (!outFile) return null;
    const show = (p) => ui.progress({ ...p, name: path.basename(outFile), index: 0, total: 1, audio: target.id === 'audio' });
    show({ percent: 0 });
    const { file, missing } = await session.download(item, { outFile, targetId: target.id, staging, onProgress: show });
    return { files: [file], failed: [], missing };
  }

  if (!(await reserve(picked.length))) return null;
  const dir = await ui.folder(picked.length);
  check();
  if (!dir) return null;
  const result = { files: [], failed: [], missing: 0 };
  const taken = new Set();
  for (const [index, choice] of picked.entries()) {
    const show = (p) => ui.progress({ ...p, percent: ((index + (p.percent || 0) / 100) / picked.length) * 100, name: choice.title, index, total: picked.length });
    show({ note: 'جارٍ تجهيز الرابط…' });
    try {
      const { items } = await session.resolve(choice);
      if (items.length > 1) throw new DownloadError('nested');
      const target = targetOf(items[0]);
      const outFile = uniquePath(dir, safeFileBase(items[0].title, dir), target.ext, taken);
      const { file, missing } = await session.download(items[0], { outFile, targetId: target.id, staging, onProgress: show });
      result.files.push(file);
      result.missing += missing;
    } catch (err) {
      if (err.cancelled) return { ...result, cancelled: true };
      result.failed.push({ title: choice.title, error: err });
      if (STOP.has(err.code)) break;
    }
  }
  if (!result.files.length) throw result.failed[0].error;
  return result;
}

module.exports = { runVideoJob };
