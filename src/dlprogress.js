'use strict';

/** نسبة وحدة من أول التنزيل لآخره، وما بترجع لورا: التنزيل لحد 95، والدمج والتجهيز والفحص للباقي. */

const { formatEta } = require('./download');

const DOWNLOAD_END = 95;
const MERGE = 96;
/** قبل هالوقت السرعة لسا ما استقرت */
const SETTLE_MS = 3000;
const WINDOW_MS = 12000;

/**
 * @param {{ now?: () => number }} [o]
 * @returns {(p: { percent?: number, known?: boolean, note?: string, speed?: string, eta?: string, total?: number }) => { percent: number, eta: string }}
 */
function smoothProgress({ now = Date.now } = {}) {
  let shown = 0;
  let marks = [];

  const place = ({ percent = 0, known, note, total = 1 }) => {
    // كذا فيديو: runVideoJob بيحسب النسبة على الكل
    if (percent >= 100 || total > 1) return Math.min(100, percent);
    // تحويل لـ MP4 بيعد من الصفر، والدمج بيجي 99
    if (note && known) return MERGE + percent * 0.03;
    if (note && percent >= 99) return MERGE;
    return percent * (DOWNLOAD_END / 100);
  };

  return (p) => {
    const at = now();
    shown = Math.max(shown, place(p));
    const moving = !!p.speed && shown > 0;
    if (!moving) {
      marks = []; // انقطاع أو دمج: الوقت اللي مرّ ما بينحسب من السرعة
      return { percent: shown, eta: '' };
    }
    marks.push({ at, shown });
    marks = marks.filter((m) => at - m.at <= WINDOW_MS);
    const [first] = marks;
    const rate = (shown - first.shown) / (at - first.at);
    // yt-dlp بيعطي وقت الملف الحالي بس، والصوت بيجي بعد الفيديو. منحسبه من الشريط كله
    const eta = at - first.at >= SETTLE_MS && rate > 0 ? formatEta(Math.max(0, DOWNLOAD_END - shown) / rate / 1000) : p.eta || '';
    return { percent: shown, eta };
  };
}

module.exports = { smoothProgress };
