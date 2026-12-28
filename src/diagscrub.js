'use strict';

/**
 * تنظيف سجل التشخيص من بيانات خاصة كانت الإصدارات القديمة تكتبها:
 * أول نص الحافظة (head)، ومكان كل نقرة ماوس.
 */

const CLICK_EVENT = /"event":"(?:mouse-down|mouse-up|filecheck|filecheck-fallback|filecheck-skip)"/;

function isPrivateLine(line) {
  if (line.includes('"head":"')) return true;
  if (line.includes('"event":"mouse-down"')) return true;
  return CLICK_EVENT.test(line) && line.includes('"x":');
}

function scrubDiagText(text) {
  const lines = String(text).split('\n');
  // قص السجل ممكن يترك نص سطر بالبداية — ما منعرف شو كان فيه فمنشيله
  if (lines.length && lines[0] && !lines[0].startsWith('{')) lines.shift();
  return lines.filter((line) => !isPrivateLine(line)).join('\n');
}

module.exports = { scrubDiagText };
