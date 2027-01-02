'use strict';

/**
 * تحديث النسخة المثبّتة (Setup) عبر electron-updater: فحص GitHub Releases، تنزيل
 * (الأجزاء المتغيّرة بس إذا أمكن)، التحقق من sha512، وتشغيل المثبّت بصمت.
 * نفس شكل نتائج updater.js، لأن نسخة Portable ما بيدعمها electron-updater وبتضل على المسار القديم.
 */

const fs = require('fs');
const path = require('path');
const { REPO, UpdateError, embeddedPublicKey, requireSignature } = require('./updater');
const { hashFiles, runFile } = require('./updateprep');

const NETWORK = /net::|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|socket hang up/i;

function mapError(err) {
  if (err instanceof UpdateError) return err;
  const message = String((err && err.message) || err);
  const code = String((err && err.code) || '');
  // الشبكة أول: electron-updater بيلف خطأ الإنترنت جوّا "ما لقينا إصدار"
  if (NETWORK.test(message) || NETWORK.test(code)) return new UpdateError('NETWORK', message, err);
  if (code === 'ERR_CHECKSUM_MISMATCH' || /checksum mismatch/i.test(message)) return new UpdateError('INTEGRITY', message, err);
  if (/LATEST_VERSION_NOT_FOUND|CHANNEL_FILE_NOT_FOUND|NO_PUBLISHED_VERSIONS/.test(code)) return new UpdateError('NO_RELEASE', message, err);
  if (['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'EROFS', 'EBUSY'].includes(code)) return new UpdateError('DISK', message, err);
  return new UpdateError(code || 'DOWNLOAD', message, err);
}

/** ملاحظات الإصدار من GitHub بتيجي HTML */
function plainNotes(notes) {
  return String(typeof notes === 'string' ? notes : '')
    .replace(/<\/(p|li|h\d|ul|ol)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

class InstalledUpdater {
  /**
   * @param {{autoUpdater: object, CancellationToken: Function, currentVersion: string,
   *          log?: Function, publicKey?: string, fetchImpl?: Function, checkTimeoutMs?: number, stallTimeoutMs?: number,
   *          run?: Function}} deps
   */
  constructor({ autoUpdater, CancellationToken, currentVersion, log = () => {}, publicKey, fetchImpl, checkTimeoutMs = 12000, stallTimeoutMs = 60000, run = runFile }) {
    this.updater = autoUpdater;
    this.CancellationToken = CancellationToken;
    this.currentVersion = currentVersion;
    this.publicKey = publicKey;
    this.fetchImpl = fetchImpl;
    this.checkTimeoutMs = checkTimeoutMs;
    this.stallTimeoutMs = stallTimeoutMs;
    this.runFile = run;
    // المستخدم هو اللي بيقرر، وما منثبّت شي ما تحققنا منه
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.logger = {
      info: (m) => log('info', m),
      warn: (m) => log('warn', m),
      error: (m) => log('error', m),
      debug: () => {},
    };
    // بدون مستمع، EventEmitter بيرمي الخطأ ويوقّع البرنامج (الأخطاء بتوصلنا من الـ promise)
    autoUpdater.on('error', () => {});
  }

  async check({ timeoutMs = this.checkTimeoutMs } = {}) {
    let timer;
    try {
      const res = await Promise.race([
        this.updater.checkForUpdates(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new UpdateError('TIMEOUT', 'Update check timed out')), timeoutMs);
        }),
      ]);
      if (!res || !res.updateInfo) throw new UpdateError('BAD_RELEASE', 'Updater is not active');
      const info = res.updateInfo;
      const file = (info.files || []).find((f) => /\.exe$/i.test(f.url)) || null;
      const base = `https://github.com/${REPO.owner}/${REPO.repo}/releases`;
      const name = file ? path.posix.basename(decodeURIComponent(file.url)) : '';
      const sha512 = file ? Buffer.from(String(file.sha512 || ''), 'base64') : Buffer.alloc(0);
      if (res.isUpdateAvailable && sha512.length !== 64) throw new UpdateError('INTEGRITY', 'latest.yml has no valid checksum');
      return {
        ok: true,
        current: this.currentVersion,
        latest: info.version,
        available: !!res.isUpdateAvailable,
        notes: plainNotes(info.releaseNotes),
        releaseUrl: `${base}/tag/v${info.version}`,
        mode: 'installed',
        asset: file ? { name, size: Number(file.size) || 0 } : null,
        integrity: { algorithm: 'sha512', hex: sha512.toString('hex') },
        signatureUrl: file ? `${base}/download/v${info.version}/${encodeURIComponent(name)}.sig` : '',
      };
    } catch (err) {
      throw mapError(err);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * خريطة الأجزاء المحفوظة (current.blockmap) لازم توصف المثبّت اللي جنبها، بس التثبيت اليدوي بيبدّل المثبّت لحاله.
   * وقتها التنزيل الجزئي بيكمّل للآخر، بتفشل البصمة، وبيرجع ينزّل كل شي من الأول. بدونها بتتنزّل الخريطة الصح (صغيرة).
   */
  async dropCachedBlockmap() {
    try {
      const { cacheDir } = await this.updater.getOrCreateDownloadHelper();
      await fs.promises.rm(path.join(cacheDir, 'current.blockmap'), { force: true });
    } catch (_) {
      /* أسوأ شي بيصير تنزيل كامل */
    }
  }

  async download({ checkResult, onProgress = () => {}, signal } = {}) {
    const token = new this.CancellationToken();
    let stopError = null;
    let stall = null;
    const stop = (err) => {
      stopError = stopError || err;
      token.cancel();
    };
    const alive = () => {
      clearTimeout(stall);
      stall = setTimeout(() => stop(new UpdateError('TIMEOUT', 'Update download stalled')), this.stallTimeoutMs);
    };
    const onAbort = () => stop(new UpdateError('ABORTED', 'Download aborted'));
    const progress = (p) => {
      alive();
      onProgress({ percent: Math.min(99.9, p.percent || 0), transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond });
    };
    if (signal) {
      if (signal.aborted) throw new UpdateError('ABORTED', 'Download aborted');
      signal.addEventListener('abort', onAbort, { once: true });
    }
    this.updater.on('download-progress', progress);
    alive();
    try {
      await this.dropCachedBlockmap();
      if (stopError) throw stopError; // انلغى قبل ما يبلّش
      const [filePath] = await this.updater.downloadUpdate(token);
      if (stopError) throw stopError;
      clearTimeout(stall);
      try {
        await requireSignature({
          filePath,
          checkResult,
          publicKey: this.publicKey === undefined ? embeddedPublicKey() : this.publicKey,
          fetchImpl: this.fetchImpl,
          signal,
        });
      } catch (err) {
        await fs.promises.rm(filePath, { force: true });
        throw err;
      }
      const { size } = await fs.promises.stat(filePath);
      onProgress({ percent: 100, transferred: size, total: size, bytesPerSecond: 0 });
      return { ok: true, filePath, name: path.basename(filePath), size, version: checkResult.latest, integrity: checkResult.integrity };
    } catch (err) {
      throw stopError || mapError(err);
    } finally {
      clearTimeout(stall);
      this.updater.removeListener('download-progress', progress);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  /** قبل التشغيل مباشرة بتنحسب البصمة مرة تانية مهما كان: ممكن مرق وقت طويل من التنزيل */
  async verify({ filePath, size, integrity }) {
    const [hash, stat] = await Promise.all([
      hashFiles([{ path: filePath, size }], integrity.algorithm).then((m) => m.get(filePath), () => ''),
      fs.promises.stat(filePath).catch(() => null),
    ]);
    if (!stat || (size && stat.size !== size) || hash !== integrity.hex) {
      throw new UpdateError('INTEGRITY', `Installer is missing or changed after the download: ${filePath}`);
    }
  }

  /** بيشغّل المثبّت بصمت وبيطلب منه يرجع يفتح البرنامج بعدها، والتسكير على اللي بينادينا */
  async start({ filePath }) {
    // ‎/NCRC: المثبّت ما بيعيد فحص CRC لحاله، لأن verify توّها تأكدت من sha512 للملف كله
    const res = await this.runFile(filePath, ['/NCRC', '--updated', '/S', '--force-run'], { detached: true });
    if (res.error) throw new UpdateError('INSTALLER', `Could not start the installer: ${res.error}`);
  }
}

/** رقم آخر إصدار من تحويلة صفحة releases/latest: طلب واحد صغير بدل تلاتة، للتأكد السريع وقت الضغطة */
async function latestTag({ timeoutMs, fetchImpl = fetch, url = `https://github.com/${REPO.owner}/${REPO.repo}/releases/latest` }) {
  const res = await fetchImpl(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  const [, tag] = /\/releases\/tag\/v?(\d+\.\d+\.\d+[\w.-]*)$/.exec(res.headers.get('location') || '') || [];
  if (!tag) throw new UpdateError('BAD_RELEASE', `No release tag (HTTP ${res.status})`);
  return tag;
}

const HOUR = 60 * 60 * 1000;

/** فحص بعد التشغيل وبعدها كل كم ساعة. بنفحص الوقت الفعلي كل ربع ساعة، لأن المؤقتات بتوقف وقت النوم */
class UpdateScheduler {
  constructor({ check, notify, now = Date.now, firstDelayMs = 20000, intervalMs = 4 * HOUR, retryMs = HOUR / 2, snoozeMs = 24 * HOUR }) {
    Object.assign(this, { check, notify, now, firstDelayMs, intervalMs, retryMs, snoozeMs });
    this.nextAt = 0;
    this.snoozed = { version: '', until: 0 };
    this.running = false;
    this.timers = [];
  }

  start() {
    const first = setTimeout(() => this.tick(), this.firstDelayMs);
    const poll = setInterval(() => this.nextAt && this.tick(), Math.min(this.intervalMs, HOUR / 4));
    this.timers = [first, poll];
    for (const t of this.timers) if (t.unref) t.unref();
  }

  stop() {
    clearTimeout(this.timers[0]);
    clearInterval(this.timers[1]);
  }

  async tick() {
    if (this.running || this.now() < this.nextAt) return;
    this.running = true;
    try {
      const result = await this.check();
      this.nextAt = this.now() + (result && result.ok && !result.retry ? this.intervalMs : this.retryMs);
      if (result && result.ok && result.available && !this.isSnoozed(result.latest)) this.notify(result);
    } catch (_) {
      this.nextAt = this.now() + this.retryMs;
    } finally {
      this.running = false;
    }
  }

  isSnoozed(version) {
    return this.snoozed.version === version && this.now() < this.snoozed.until;
  }

  /** «لاحقاً»: ما منزعج المستخدم بنفس الإصدار لبكرا (أو للتشغيل الجاي) */
  later(version) {
    this.snoozed = { version, until: this.now() + this.snoozeMs };
  }
}

module.exports = { InstalledUpdater, UpdateScheduler, latestTag, mapError, plainNotes };
