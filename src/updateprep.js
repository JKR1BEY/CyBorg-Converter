'use strict';

/**
 * تجهيز التحديث قبل الضغطة: المثبّت بيفك النسخة الجديدة بمجلد جنب مجلد البرنامج، والبرنامج شغّال وما انلمس.
 * عند الضغطة منتحقق إنه ولا بايت تغيّر، والمثبّت بيبدّل المجلدين بس (build/installer.nsh).
 */

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { compareVersions } = require('./updater');
const { writeFileAtomicSync } = require('./paths');

const READY_FILE = 'update-ready.ini'; // بيكتبه المثبّت آخر شي
const PREPARE_MS = 10 * 60 * 1000;
const PREFLIGHT_MS = 60 * 1000;
const PREFLIGHT_DATA = 'FileConverter-preflight'; // بيانات مؤقتة للتجربة
const HASHERS = 3;

/** @returns {Promise<{ exitCode?: number, hashes?: string[], error?: string, code?: string }>} */
function inWorker(workerData, { onSpawn = () => {}, timeoutMs = 0 } = {}) {
  return new Promise((resolve) => {
    const worker = new Worker(path.join(__dirname, 'update-worker.js'), { workerData });
    let pid = 0;
    let timer = null;
    const finish = (result) => {
      clearTimeout(timer);
      resolve(result);
      worker.terminate();
    };
    if (timeoutMs) {
      timer = setTimeout(() => {
        try {
          if (pid) process.kill(pid);
        } catch (_) {
          /* خلصت لحالها */
        }
        finish({ error: 'timed out', code: 'TIMEOUT' });
      }, timeoutMs);
    }
    worker.on('message', (m) => {
      if (m.type === 'spawn') {
        pid = m.pid;
        onSpawn(pid);
      } else finish(m);
    });
    worker.once('error', (err) => finish({ error: err.message, code: err.code || '' }));
  });
}

const runFile = (file, args, { env = {}, detached = false, ...options } = {}) => inWorker({ task: 'run', file, args, env, detached }, options);

/** بصمات كذا ملف بنفس الوقت، والأكبر أول حتى ما يستنى الكل ملف واحد */
async function hashFiles(files, algorithm = 'sha256') {
  const lanes = Array.from({ length: HASHERS }, () => ({ size: 0, files: [] }));
  for (const file of [...files].sort((a, b) => b.size - a.size)) {
    const lane = lanes.reduce((min, l) => (l.size < min.size ? l : min));
    lane.size += file.size;
    lane.files.push(file.path);
  }
  const out = new Map();
  await Promise.all(
    lanes.filter((l) => l.files.length).map(async (lane) => {
      const { hashes, error, code } = await inWorker({ task: 'hash', files: lane.files, algorithm });
      if (!hashes) throw Object.assign(new Error(error), { code });
      lane.files.forEach((file, i) => out.set(file, hashes[i]));
    })
  );
  return out;
}

async function listTree(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true, recursive: true });
  const files = entries.filter((e) => !e.isDirectory()).map((e) => path.join(e.parentPath, e.name));
  return Promise.all(files.map(async (file) => ({ path: file, name: path.relative(dir, file), size: (await fsp.stat(file)).size })));
}

class UpdatePrep {
  /**
   * @param {object} o
   * @param {string} o.exe البرنامج الشغّال
   * @param {string} o.version إصداره
   * @param {string} o.stateFile بصمات النسخة المجهّزة، بمجلد بيانات المستخدم
   * @param {(event: string, data: object) => void} [o.log]
   * @param {typeof runFile} [o.run]
   */
  constructor({ exe, version, stateFile, log = () => {}, run = runFile }) {
    this.run = run;
    this.currentVersion = version;
    this.exeName = path.basename(exe);
    this.stageDir = `${path.dirname(exe)}.fc-update`;
    this.previousDir = `${path.dirname(exe)}.fc-previous`;
    this.stateFile = stateFile;
    this.log = log;
    this.pid = 0;
    this.urgent = false;
  }

  /** المثبّت اتحقق من بصمته قبل ما يوصل لهون. false = ما زبط، والتحديث بيضل ممكن بالتثبيت العادي */
  async prepare({ filePath, version, integrity }) {
    await this.cleanup();
    const started = Date.now();
    await fsp.rm(this.stateFile, { force: true });
    const res = await this.run(filePath, ['--updated', '/S', '--prepare-update'], {
      timeoutMs: PREPARE_MS,
      onSpawn: (pid) => {
        this.pid = pid;
        this.setPriority();
      },
    });
    this.pid = 0;
    if (res.error || res.exitCode !== 0) {
      this.log('update-prepare-failed', { version, exitCode: res.exitCode, code: res.code || '', message: res.error || '' });
      return false;
    }
    const files = await listTree(this.stageDir);
    const hashes = await hashFiles(files);
    const unpackedMs = Date.now() - started;
    // تجربة إنه النسخة الجديدة بتقلع، وبنفس الوقت برنامج الحماية بيفحص ملفاتها من هلأ مش وقت الضغطة
    const probe = await this.run(path.join(this.stageDir, this.exeName), ['--preflight'], { timeoutMs: PREFLIGHT_MS });
    await fsp.rm(path.join(os.tmpdir(), PREFLIGHT_DATA), { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    if (probe.error || probe.exitCode !== 0) {
      this.log('update-prepare-failed', { version, step: 'preflight', exitCode: probe.exitCode, code: probe.code || '', message: probe.error || '' });
      await this.discard();
      return false;
    }
    const state = { version, installer: integrity.hex, files: files.map((f) => [f.name, f.size, hashes.get(f.path)]) };
    writeFileAtomicSync(this.stateFile, JSON.stringify(state));
    this.log('update-prepared', { version, files: files.length, unpackedMs, ms: Date.now() - started });
    return true;
  }

  setPriority() {
    if (!this.pid) return;
    try {
      os.setPriority(this.pid, this.urgent ? os.constants.priority.PRIORITY_NORMAL : os.constants.priority.PRIORITY_LOW);
    } catch (_) {
      /* خلص لحاله */
    }
  }

  /** المستخدم ضغط والتجهيز لسا ماشي: ما عاد في داعي يمشي على مهله */
  hurry() {
    this.urgent = true;
    this.setPriority();
  }

  /** نفس الملفات اللي فكّها المثبّت، لا ناقص ولا زايد ولا متغيّر */
  async isReady({ version, integrity }) {
    await this.cleanup();
    try {
      const state = JSON.parse(await fsp.readFile(this.stateFile, 'utf8'));
      if (state.version !== version || state.installer !== integrity.hex) return false;
      const files = await listTree(this.stageDir);
      const expected = new Map(state.files.map(([name, size, hash]) => [name, { size, hash }]));
      if (!expected.has(READY_FILE) || files.length !== expected.size) return false;
      if (!files.every((f) => expected.has(f.name) && expected.get(f.name).size === f.size)) return false;
      const hashes = await hashFiles(files);
      return files.every((f) => hashes.get(f.path) === expected.get(f.name).hash);
    } catch (_) {
      return false;
    }
  }

  async discard() {
    await fsp.rm(this.stateFile, { force: true }).catch(() => {});
    await fsp.rm(this.stageDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }

  /** مرة وحدة بكل تشغيل: النسخة السابقة ما عاد إلها لزوم، ومجهّزة قديمة ما رح تتثبّت */
  cleanup() {
    if (!this.cleaned) this.cleaned = this.removeLeftovers();
    return this.cleaned;
  }

  async removeLeftovers() {
    await fsp.rm(this.previousDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    let version = '';
    try {
      ({ version } = JSON.parse(await fsp.readFile(this.stateFile, 'utf8')));
    } catch (_) {
      /* ما في نسخة مجهّزة */
    }
    if (!version || compareVersions(version, this.currentVersion) <= 0) await this.discard();
  }
}

module.exports = { UpdatePrep, runFile, hashFiles, READY_FILE, PREFLIGHT_DATA };
