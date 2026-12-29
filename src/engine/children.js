'use strict';

/** عمليات التحويل الخارجية (ffmpeg / Rar.exe) — حتى ما تضل شغّالة بعد إغلاق البرنامج */

const running = new Set();
let listener = null;

/** المحرّك بعملية لحاله: البرنامج لازم يعرف شو شغّل، حتى يوقفه معه */
function onChild(fn) {
  listener = fn;
}

function trackChild(child) {
  if (!child || typeof child.once !== 'function') return child;
  running.add(child);
  if (listener && child.pid) listener(child.pid, true);
  const drop = () => {
    if (running.delete(child) && listener && child.pid) listener(child.pid, false);
  };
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

/** أرقام العمليات الشغّالة هلأ */
const childPids = () => [...running].map((child) => child.pid);

module.exports = { trackChild, killChildren, onChild, childPids };
