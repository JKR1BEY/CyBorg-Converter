'use strict';

/**
 * نسخة yt-dlp: المواقع بتتغيّر باستمرار، فالأداة بتتحدّث لحالها وبدون تحديث البرنامج.
 * المصدر الوحيد هو الـ Release الرسمي على GitHub مع فحص SHA-256، وكل نسخة إلها مجلد ببيانات المستخدم.
 * منستعمل أحدث نسخة شغّالة. إذا فشلت منرجع للي قبلها، والمرفقة مع البرنامج هي الاحتياط الأخير.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { extractZipTo } = require('./engine/extract');
const { normalizePath, writeFileAtomicSync } = require('./paths');
const { testEnv } = require('./testenv');
const { UpdateError, compareVersions, downloadUpdate, fetchReleaseJson } = require('./updater');
const { BUNDLED_EXE, cancelError, commonArgs, runTool } = require('./ytdlp');
const { downloadArgs } = require('./download');
const BUNDLED = require('../assets/bin/yt-dlp.json');

const REPO = { owner: 'yt-dlp', repo: 'yt-dlp' };
const DOWNLOADS = `https://github.com/${REPO.owner}/${REPO.repo}/releases/download`;
const VERSION = /^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/;
const HOUR = 60 * 60 * 1000;

const versionsIn = (list) => (Array.isArray(list) ? list.filter((v) => VERSION.test(v)) : []);

class YtdlpUpdater {
  /** @param {{ root: string, fetchImpl?: Function, log?: Function, now?: () => number, apiBase?: string, downloads?: string }} o */
  constructor({ root, fetchImpl = globalThis.fetch, log = () => {}, now = Date.now, apiBase, downloads = DOWNLOADS }) {
    Object.assign(this, { root, fetchImpl, log, now, apiBase, downloads });
    this.stateFile = path.join(root, 'state.json');
    this.running = null;
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) || {};
    } catch (_) {
      /* أول تشغيل أو ملف تالف: المرفقة بتكفي لحد أول تحديث */
    }
    this.state = {
      installed: versionsIn(saved.installed),
      bad: versionsIn(saved.bad),
      proven: String(saved.proven || ''), // نجحت بتحميل حقيقي، فما منتركها بسبب موقع واحد
      checkedAt: Number(saved.checkedAt) || 0,
    };
  }

  save(changes) {
    Object.assign(this.state, changes);
    try {
      writeFileAtomicSync(this.stateFile, JSON.stringify(this.state, null, 2));
    } catch (err) {
      this.log('ytdlp-state-error', { message: err.message });
    }
  }

  exeOf(version) {
    return path.join(this.root, version, 'yt-dlp.exe');
  }

  /** النسخ الصالحة، الأحدث أول */
  versions() {
    if (testEnv.CONVERTER_YTDLP) return [{ version: 'custom', exe: normalizePath(testEnv.CONVERTER_YTDLP) }];
    const bundled = { version: BUNDLED.version, exe: BUNDLED_EXE };
    const own = this.state.installed.filter((v) => v !== bundled.version).map((version) => ({ version, exe: this.exeOf(version) }));
    const good = [bundled, ...own.filter(({ exe }) => fs.existsSync(exe))].filter(({ version }) => !this.state.bad.includes(version));
    return good.length ? good.sort((a, b) => compareVersions(b.version, a.version)) : [bundled];
  }

  markBad(version, reason) {
    this.log('ytdlp-rolled-back', { version, reason });
    this.save({ bad: [...this.state.bad.filter((v) => v !== version), version].slice(-10) });
  }

  /**
   * بيفحص وبينزّل الأحدث إذا موجود. مرة باليوم، أو بالساعة إذا فشل تحميل (force).
   * @returns {Promise<{ ok: boolean, installed: boolean }>} ok: false = ما قدرنا نفحص أو ننزّل
   */
  check({ force = false } = {}) {
    if (this.running) return this.running;
    const age = this.now() - this.state.checkedAt;
    if (testEnv.CONVERTER_YTDLP || (age >= 0 && age < (force ? HOUR : 24 * HOUR))) return Promise.resolve({ ok: true, installed: false });
    this.running = this.update()
      .then((installed) => ({ ok: true, installed }))
      .catch((err) => {
        this.log('ytdlp-update-failed', { code: err.code, message: err.message });
        return { ok: false, installed: false };
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  async update() {
    const release = await fetchReleaseJson({ repo: REPO, apiBase: this.apiBase, fetchImpl: this.fetchImpl, timeoutMs: 15000 });
    this.save({ checkedAt: this.now() });
    const version = String(release.tag_name);
    if (!VERSION.test(version)) throw new UpdateError('BAD_RELEASE', `Unexpected yt-dlp tag: ${version}`);
    if (this.state.bad.includes(version) || compareVersions(version, this.versions()[0].version) <= 0) return false;
    await this.install(version);
    this.log('ytdlp-updated', { version });
    return true;
  }

  async install(version) {
    const dir = path.join(this.root, version);
    const downloadDir = path.join(this.root, 'download');
    const base = `${this.downloads}/${version}`; // الرابط منبنيه نحنا، ما مناخده من الرد
    try {
      const sums = await this.fetchImpl(`${base}/SHA2-256SUMS`, { signal: AbortSignal.timeout(15000) });
      if (!sums.ok) throw new UpdateError('HTTP', `SHA2-256SUMS: HTTP ${sums.status}`);
      const line = (await sums.text()).split(/\r?\n/).find((l) => l.endsWith(` ${BUNDLED.asset}`)) || '';
      const [hex] = /^[0-9a-f]{64}(?= )/i.exec(line) || [];
      if (!hex) throw new UpdateError('INTEGRITY', `No SHA-256 for ${BUNDLED.asset}`);
      const { filePath } = await downloadUpdate({
        checkResult: {
          latest: version,
          asset: { name: BUNDLED.asset, url: `${base}/${BUNDLED.asset}` },
          integrity: { algorithm: 'sha256', hex },
        },
        destDir: downloadDir,
        fetchImpl: this.fetchImpl,
        publicKey: '', // توقيعنا إلنا بس. هون الفحص بالـ SHA-256
      });
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.mkdir(dir, { recursive: true });
      await extractZipTo(filePath, dir);
      await this.probe(version);
      // المجلد ما بينحسب نسخة لحد هالسطر، فالتحديث المقطوع بالنص ما بيضر
      this.save({ installed: [...this.state.installed.filter((v) => v !== version), version] });
    } finally {
      await fsp.rm(downloadDir, { recursive: true, force: true }).catch(() => {});
      await this.cleanup();
    }
  }

  /** بتشتغل على هالجهاز وبتعرف كل خياراتنا؟ (--version آخر شي، فالخيارات اللي قبلها بتنفحص) */
  async probe(version) {
    let problem = '';
    try {
      const dir = path.join(this.root, version);
      const res = await runTool(this.exeOf(version), [...commonArgs({}), ...downloadArgs('video', dir), '--version'], { cwd: dir, timeoutMs: 60000 });
      if (res.code !== 0 || res.stdout.trim() !== version) problem = `exit ${res.code}: ${(res.stderr || res.stdout).trim().slice(-300)}`;
    } catch (err) {
      problem = err.message;
    }
    if (!problem) return;
    this.markBad(version, problem);
    throw new UpdateError('PROBE', `yt-dlp ${version} does not work here: ${problem}`);
  }

  /** منحتفظ بالمستعملة واللي قبلها بس. أي مجلد مش مسجّل هو بقايا تحديث ما كمل */
  async cleanup() {
    const keep = this.versions().slice(0, 2).map(({ version }) => version);
    const installed = this.state.installed.filter((v) => keep.includes(v));
    if (installed.length !== this.state.installed.length) this.save({ installed });
    const entries = await fsp.readdir(this.root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || installed.includes(entry.name)) continue;
      await fsp.rm(path.join(this.root, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }

  /** النسخة المستعملة بتنزيلة وحدة، والتنقّل بين النسخ لما وحدة تفشل */
  tools() {
    const updater = this;
    let list = updater.versions();
    let used = list[0];
    let failed = ''; // نسخة ما زبطت، وعم نجرّب اللي قبلها
    const use = (next) => {
      used = next;
      return true;
    };
    return {
      get exe() {
        return used.exe;
      },
      get version() {
        return used.version;
      },
      /** ما اشتغلت أبداً: انمسحت أو مضاد الفيروسات منعها */
      broken() {
        list = list.filter((v) => v !== used);
        if (!list.length) return false;
        updater.markBad(used.version, 'could not start');
        return use(list[0]);
      },
      /** اشتغلت بس ما عرفت الموقع. @returns {Promise<boolean>} true = في نسخة أحدث نجرّبها */
      async update(signal) {
        const { installed } = await untilAborted(updater.check({ force: true }), signal);
        if (!installed) return false;
        list = updater.versions();
        failed = '';
        return use(list[0]);
      },
      /** مرة وحدة بس، وإذا ما نفعت منرجع للأحدث */
      older() {
        if (failed || list.length < 2) {
          use(list[0]);
          failed = '';
          list = [used];
          return false;
        }
        failed = used.version;
        return use(list[1]);
      },
      /** نزل فيديو كامل بهالنسخة */
      worked() {
        if (failed && updater.state.proven !== failed) updater.markBad(failed, `${used.version} works where it failed`);
        else if (!failed && updater.state.proven !== used.version) updater.save({ proven: used.version });
      },
    };
  }
}

/** إلغاء المستخدم ما بيستنى التحديث، والتحديث بيكمّل بالخلفية */
function untilAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelError());
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

module.exports = { YtdlpUpdater };
