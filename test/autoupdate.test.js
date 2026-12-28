'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { NsisUpdater } = require('electron-updater/out/NsisUpdater');
const { InstalledUpdater, UpdateScheduler, plainNotes } = require('../src/autoupdate');
const { signatureMessage } = require('../src/updater');
const { INSTALL_MS, markUpdate, clearMark, updateOutcome } = require('../src/updatemark');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'autoupdate-'));
const body = Buffer.from('installer');
const sha = crypto.createHash('sha512').update(body);
const sha512 = sha.digest('base64');

class FakeToken {
  cancel() {
    this.cancelled = true;
    if (this.onCancel) this.onCancel();
  }
}

function setup({ latest = '1.1.0', available = true, checkError, download, file = {}, ...opts } = {}) {
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => {
    if (checkError) throw checkError;
    return {
      isUpdateAvailable: available,
      updateInfo: { version: latest, files: [{ url: `FileConverter-Setup-${latest}.exe`, sha512, size: body.length, ...file }], releaseNotes: '<p>جديد &amp; أسرع</p>' },
    };
  };
  updater.downloadUpdate = download || (async () => {
    const out = path.join(tmp, `FileConverter-Setup-${latest}.exe`);
    fs.writeFileSync(out, body);
    updater.emit('download-progress', { percent: 50, transferred: 5, total: 9, bytesPerSecond: 1 });
    return [out];
  });
  const installed = new InstalledUpdater({ autoUpdater: updater, CancellationToken: FakeToken, currentVersion: '1.0.0', publicKey: '', ...opts });
  return { updater, installed };
}

/** المكتبة الحقيقية، بس بدون ما تشغّل المثبّت فعلاً: spawn بيرجّع شو صار بمحاولة التشغيل */
function realUpdater(spawn) {
  const app = { version: '1.0.0', name: 'x', isPackaged: true, appUpdateConfigPath: path.join(tmp, 'none.yml'), baseCachePath: tmp, whenReady: async () => {}, onQuit() {}, quit() {} };
  const updater = new NsisUpdater({ provider: 'generic', url: 'http://127.0.0.1:1/' }, app);
  const filePath = path.join(tmp, 'FileConverter-Setup-1.1.0.exe');
  fs.writeFileSync(filePath, body);
  updater.downloadedUpdateHelper = { file: filePath, packageFile: null, downloadedFileInfo: {} };
  const runs = [];
  updater.spawnLog = async (cmd, args) => {
    runs.push([path.basename(cmd), ...args]);
    return spawn(cmd);
  };
  const installed = new InstalledUpdater({ autoUpdater: updater, CancellationToken: FakeToken, currentVersion: '1.0.0', installSettleMs: 30 });
  const update = { filePath, size: body.length, integrity: { algorithm: 'sha512', hex: Buffer.from(sha512, 'base64').toString('hex') } };
  return { updater, installed, update, runs };
}

const codeOf = (promise) => promise.then(() => 'OK', (err) => err.code);
const coded = (message, code) => Object.assign(new Error(message), { code });

const tests = {
  'المستخدم بيقرر: لا تنزيل ولا تثبيت تلقائي': () => {
    const { updater } = setup();
    assert.equal(updater.autoDownload, false);
    assert.equal(updater.autoInstallOnAppQuit, false);
    updater.emit('error', new Error('x')); // ما بيوقّع البرنامج
  },
  'فحص وتنزيل': async () => {
    const { updater, installed } = setup();
    const result = await installed.check();
    assert.equal(result.available, true);
    assert.equal(result.latest, '1.1.0');
    assert.equal(result.notes, 'جديد & أسرع');
    assert.equal(result.integrity.hex, Buffer.from(sha512, 'base64').toString('hex'));
    const seen = [];
    const done = await installed.download({ checkResult: result, onProgress: (p) => seen.push(p.percent) });
    assert.deepEqual(seen, [50, 100]);
    assert.equal(done.size, body.length);
    assert.equal(updater.listenerCount('download-progress'), 0);
  },
  'بصمة ناقصة بـ latest.yml مرفوضة': async () => {
    assert.equal(await codeOf(setup({ file: { sha512: '' } }).installed.check()), 'INTEGRITY');
  },
  'تصنيف الأخطاء': async () => {
    const cases = [
      [coded('Unable to find latest version: net::ERR_INTERNET_DISCONNECTED', 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND'), 'NETWORK'],
      [coded('no file', 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND'), 'NO_RELEASE'],
      [coded('sha512 checksum mismatch', 'ERR_CHECKSUM_MISMATCH'), 'INTEGRITY'],
      [coded('full', 'ENOSPC'), 'DISK'],
    ];
    for (const [checkError, want] of cases) assert.equal(await codeOf(setup({ checkError }).installed.check()), want);
  },
  'تنزيل متوقف وإلغاء': async () => {
    const hang = (token) => new Promise((_, reject) => (token.onCancel = () => reject(new Error('cancelled'))));
    const { installed } = setup({ download: hang, stallTimeoutMs: 30 });
    const checkResult = await installed.check();
    assert.equal(await codeOf(installed.download({ checkResult })), 'TIMEOUT');
    const abort = new AbortController();
    const task = codeOf(setup({ download: hang }).installed.download({ checkResult, signal: abort.signal }));
    abort.abort();
    assert.equal(await task, 'ABORTED');
  },
  'توقيع Ed25519 لما يكون مفعّل': async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const name = 'FileConverter-Setup-1.1.0.exe';
    const message = signatureMessage({ version: '1.1.0', name, sha512: Buffer.from(sha512, 'base64').toString('hex') });
    const good = crypto.sign(null, message, privateKey).toString('base64');
    for (const [signature, want] of [[good, 'OK'], [Buffer.alloc(64).toString('base64'), 'SIGNATURE']]) {
      const { installed } = setup({ publicKey: publicKey.export({ type: 'spki', format: 'pem' }), fetchImpl: async () => new Response(signature) });
      assert.equal(await codeOf(installed.download({ checkResult: await installed.check() })), want);
      assert.equal(fs.existsSync(path.join(tmp, name)), want === 'OK');
    }
  },
  'خريطة أجزاء قديمة بتنمسح قبل التنزيل': async () => {
    const { updater, installed } = setup();
    updater.getOrCreateDownloadHelper = async () => ({ cacheDir: tmp });
    fs.writeFileSync(path.join(tmp, 'current.blockmap'), 'old');
    await installed.download({ checkResult: await installed.check() });
    assert.equal(fs.existsSync(path.join(tmp, 'current.blockmap')), false);
  },
  'التثبيت: صامت وبيرجع يفتح البرنامج': async () => {
    const { updater, installed, update, runs } = realUpdater(async () => true);
    const listeners = updater.listenerCount('error');
    await installed.install(update);
    assert.deepEqual(runs, [['FileConverter-Setup-1.1.0.exe', '--updated', '/S', '--force-run']]);
    assert.equal(updater.listenerCount('error'), listeners);
  },
  'المثبّت ما اشتغل: خطأ واضح وإعادة المحاولة بتزبط': async () => {
    let blocked = true;
    const { installed, update, runs } = realUpdater(async () => {
      if (blocked) throw coded('spawn EPERM', 'EPERM');
      return true;
    });
    assert.equal(await codeOf(installed.install(update)), 'INSTALLER');
    blocked = false;
    assert.equal(await codeOf(installed.install(update)), 'OK');
    assert.equal(runs.length, 2);
  },
  'المثبّت انحذف أو تغيّر بعد التنزيل: ما منشغّله': async () => {
    const { installed, update, runs } = realUpdater(async () => true);
    fs.writeFileSync(update.filePath, Buffer.alloc(body.length));
    assert.equal(await codeOf(installed.install(update)), 'INTEGRITY');
    fs.rmSync(update.filePath);
    assert.equal(await codeOf(installed.install(update)), 'INTEGRITY');
    assert.equal(runs.length, 0);
  },
  'أول تشغيل بعد التحديث بيعرف إذا زبط': () => {
    const status = (opts) => (updateOutcome(tmp, { now: 5000, ...opts }) || {}).status;
    assert.equal(status({ version: '1.0.0' }), undefined); // ما كان في تحديث
    markUpdate(tmp, { from: '1.0.0', to: '1.1.0' }, 1000);
    assert.equal(status({ version: '1.1.0' }), 'done');
    assert.equal(status({ version: '1.2.0' }), 'done');
    assert.equal(status({ version: '1.0.0', gaveUp: true }), 'failed');
    assert.equal(status({ version: '1.0.0', now: 1000 + INSTALL_MS }), 'failed');
    const early = updateOutcome(tmp, { version: '1.0.0', now: 5000 }); // المثبّت ممكن لسا شغّال
    assert.deepEqual([early.status, early.waitMs, early.ms], ['running', INSTALL_MS - 4000, 4000]);
    assert.equal(status({ version: '1.0.0', now: 0 }), 'failed'); // ساعة الجهاز رجعت لورا
    fs.writeFileSync(path.join(tmp, 'update-pending.json'), '{ خربان');
    assert.equal(status({ version: '1.0.0' }), undefined);
    clearMark(tmp);
    clearMark(tmp); // ما بيزعل إذا مش موجود
  },
  'المؤقّت: كل كم ساعة، إعادة أسرع بعد الفشل، و«لاحقاً»': async () => {
    let now = 0;
    let result = { ok: true, available: true, latest: '1.1.0' };
    let checks = 0;
    const notified = [];
    const s = new UpdateScheduler({
      now: () => now,
      check: async () => (checks++, result),
      notify: (r) => notified.push(r.latest),
      intervalMs: 100, retryMs: 10, snoozeMs: 1000,
    });
    await s.tick();
    await s.tick(); // لسا ما إجا الوقت
    assert.deepEqual([checks, notified.length], [1, 1]);
    s.later('1.1.0');
    now = 100;
    await s.tick();
    assert.deepEqual([checks, notified.length], [2, 1]);
    result = { ok: true, available: true, latest: '1.2.0' };
    now = 200;
    await s.tick();
    assert.deepEqual(notified, ['1.1.0', '1.2.0']);
    result = { ok: false };
    now = 300;
    await s.tick();
    now = 310;
    await s.tick();
    assert.equal(checks, 5);
    result = { ok: true, available: true, latest: '1.1.0' };
    now = 1200;
    await s.tick();
    assert.equal(notified.length, 3);
  },
  'ملاحظات غير نصية': () => assert.equal(plainNotes(null), ''),
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try {
      await fn();
      console.log(`✓ ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`✗ ${name}\n${err.stack}`);
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
