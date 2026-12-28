'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { InstalledUpdater, UpdateScheduler, plainNotes } = require('../src/autoupdate');
const { signatureMessage } = require('../src/updater');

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
