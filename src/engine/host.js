'use strict';

/* بيشغّل محرّك التحويل بعملية مساعدة وقت الحاجة، وبيسكّرها بعد ما تفضى. نفس واجهة index.js.
   إذا العملية المساعدة ما اشتغلت، التحويل بيكمّل جوّا البرنامج. */

const EventEmitter = require('events');
const path = require('path');
const { logError } = require('../paths');
const { trackChild } = require('./children');

const IDLE_MS = 60 * 1000;

class EngineHost {
  /** @param {{ fork: () => object, print: Function, onLog?: Function, idleMs?: number }} deps */
  constructor({ fork, print, onLog = () => {}, idleMs = IDLE_MS }) {
    this.fork = fork;
    this.print = print;
    this.onLog = onLog;
    this.idleMs = idleMs;
    this.child = null;
    this.calls = new Map(); // id → { child, resolve, reject, onProgress }
    this.nextId = 0;
    this.idleTimer = null;
  }

  /** بينجهّز والدولاب عم يفتح، فأول تحويل ما بيستنى */
  warmUp() {
    clearTimeout(this.idleTimer);
    if (!this.child) this.start();
    this.sleepLater();
  }

  start() {
    let child;
    try {
      child = this.fork();
    } catch (err) {
      logError('engine-start', err);
      return null;
    }
    this.child = child;
    const children = new Map(); // ffmpeg وغيره: منتابعهم من هون حتى يوقفوا مع البرنامج
    child.on('message', (m) => this.receive(child, children, m));
    child.once('exit', (code) => {
      for (const handle of children.values()) {
        handle.kill();
        handle.emit('exit');
      }
      if (this.child === child) this.child = null;
      const lost = [...this.calls].filter(([, call]) => call.child === child);
      if (lost.length) logError('engine-exit', new Error(`محرّك التحويل توقف (${code})`));
      for (const [id, call] of lost) {
        this.calls.delete(id);
        call.reject(new Error('محرّك التحويل توقف فجأة. جرّب مرة تانية.'));
      }
    });
    return child;
  }

  receive(child, children, m) {
    if (m.type === 'log') this.onLog(m.info);
    else if (m.type === 'child') {
      if (m.running) {
        const handle = Object.assign(new EventEmitter(), {
          pid: m.pid,
          kill: () => {
            try {
              process.kill(m.pid);
            } catch (_) {
              /* خلصت لحالها */
            }
          },
        });
        children.set(m.pid, trackChild(handle));
      } else if (children.has(m.pid)) {
        children.get(m.pid).emit('exit');
        children.delete(m.pid);
      }
    } else if (m.type === 'print') {
      this.print(m.html, { tempDir: m.tempDir }).then(
        (pdf) => child.postMessage({ type: 'printed', id: m.id, pdf }),
        (err) => child.postMessage({ type: 'printed', id: m.id, error: String((err && err.message) || err) })
      );
    } else {
      const call = this.calls.get(m.id);
      if (!call) return;
      if (m.type === 'progress') {
        call.onProgress(m.progress);
        return;
      }
      this.calls.delete(m.id);
      if (m.type === 'done') call.resolve(m.result);
      else {
        const { message, name, stack, props, cause } = m.error;
        call.reject(Object.assign(new Error(message), { name, stack }, props, cause && { cause }));
      }
    }
  }

  async call(message, { signal, onProgress = () => {} } = {}) {
    clearTimeout(this.idleTimer);
    const child = this.child || this.start();
    if (!child) return null;
    const id = (this.nextId += 1);
    const abort = () => child.postMessage({ type: 'abort', id });
    try {
      return await new Promise((resolve, reject) => {
        this.calls.set(id, { child, resolve, reject, onProgress });
        child.postMessage({ ...message, id });
        if (signal && signal.aborted) abort();
        else if (signal) signal.addEventListener('abort', abort, { once: true });
      });
    } finally {
      if (signal) signal.removeEventListener('abort', abort);
      this.sleepLater();
    }
  }

  async convert(files, targetId, { signal, onProgress, ...options } = {}) {
    const result = await this.call({ type: 'convert', files, targetId, options }, { signal, onProgress });
    return result || require('./index').convert(files, targetId, { ...options, signal, onProgress, htmlToPdf: this.print });
  }

  async pdfPageCount(file) {
    const n = await this.call({ type: 'pages', file });
    return n === null ? require('./pdf').pdfPageCount(await require('fs/promises').readFile(file)) : n;
  }

  sleepLater() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.calls.size) this.stop();
    }, this.idleMs);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  stop() {
    clearTimeout(this.idleTimer);
    const { child } = this;
    this.child = null; // تحويل بيبلّش وهي عم تسكّر بياخد عملية جديدة
    if (child) child.kill();
  }
}

/** لازم ينطلب بعد app ready */
function createEngine({ print, onLog }) {
  const { utilityProcess } = require('electron');
  return new EngineHost({
    print,
    onLog,
    fork: () => utilityProcess.fork(path.join(__dirname, 'worker.js'), [], { serviceName: 'converter-engine', stdio: 'ignore' }),
  });
}

module.exports = { EngineHost, createEngine };
