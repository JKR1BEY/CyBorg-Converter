'use strict';

/** عمليات التحويل الخارجية (ffmpeg / Rar.exe) — حتى ما تضل شغّالة بعد إغلاق البرنامج */

const running = new Set();

function trackChild(child) {
  if (!child || typeof child.once !== 'function') return child;
  running.add(child);
  const drop = () => running.delete(child);
  child.once('exit', drop);
  child.once('error', drop);
  return child;
}

function killChildren() {
  for (const child of running) {
    try {
      child.kill();
    } catch (_) {
      /* تجاهل */
    }
  }
}

module.exports = { trackChild, killChildren };
