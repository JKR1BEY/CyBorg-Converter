'use strict';

/**
 * أثر التحديث: البرنامج بيسكّر خلال التثبيت، فقبل ما يسكّر بيكتب لأي إصدار رايح،
 * وأول تشغيل بعدها بيعرف منه إذا التحديث زبط أو لا — حتى لو المثبّت انقطع بالنص وما لحق يخبّر حدا.
 */

const fs = require('fs');
const path = require('path');
const { compareVersions } = require('./updater');
const { writeFileAtomicSync } = require('./paths');

const INSTALL_MS = 3 * 60 * 1000; // أكثر من أبطأ تثبيت شفناه (حوالي دقيقة)

const markFile = (dir) => path.join(dir, 'update-pending.json');

function markUpdate(dir, { from, to }, now = Date.now()) {
  writeFileAtomicSync(markFile(dir), JSON.stringify({ from, to, at: now }));
}

function clearMark(dir) {
  fs.rmSync(markFile(dir), { force: true });
}

/**
 * done = صرنا على الإصدار الجديد. failed = لسا على القديم والمثبّت وقف.
 * running = لسا على القديم بس ممكن المثبّت شغّال (المستخدم فتح البرنامج بإيده)، فمنرجع نسأل بعد waitMs.
 * @param {{version: string, gaveUp?: boolean, now?: number}} opts gaveUp: المثبّت نفسه قال إنه ما زبط
 */
function updateOutcome(dir, { version, gaveUp = false, now = Date.now() }) {
  let mark;
  try {
    mark = JSON.parse(fs.readFileSync(markFile(dir), 'utf8'));
  } catch (_) {
    return null;
  }
  const age = now - Number(mark.at);
  const info = { from: String(mark.from || ''), to: String(mark.to || ''), ms: age };
  if (compareVersions(version, info.to) >= 0) return { ...info, status: 'done' };
  if (!gaveUp && age >= 0 && age < INSTALL_MS) return { ...info, status: 'running', waitMs: INSTALL_MS - age };
  return { ...info, status: 'failed' };
}

module.exports = { INSTALL_MS, markUpdate, clearMark, updateOutcome };
