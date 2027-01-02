'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { InstalledUpdater, UpdateScheduler, latestTag, plainNotes } = require('../src/autoupdate');
const { UpdatePrep, READY_FILE } = require('../src/updateprep');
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

/** مثبّت منزّل، بس بدون ما يشتغل فعلاً: run بيرجّع شو صار بمحاولة التشغيل */
function downloaded(run = async () => ({})) {
  const filePath = path.join(tmp, 'FileConverter-Setup-1.1.0.exe');
  fs.writeFileSync(filePath, body);
  const runs = [];
  const { installed } = setup({
    run: async (file, args, options) => {
      runs.push([path.basename(file), ...args, options.detached]);
      return run();
    },
  });
  return { installed, runs, update: { version: '1.1.0', filePath, size: body.length, integrity: { algorithm: 'sha512', hex: Buffer.from(sha512, 'base64').toString('hex') } } };
}

/** مثبّت وهمي: بيكتب النسخة الجديدة بمجلد التجهيز، والتجربة بترجّع probe */
function preparer({ probe = { exitCode: 0 }, version = '1.0.0' } = {}) {
  const root = fs.mkdtempSync(path.join(tmp, 'prep-'));
  const exe = path.join(root, 'app', 'app.exe');
  const stage = path.join(root, 'app.fc-update');
  const previous = path.join(root, 'app.fc-previous');
  const calls = [];
  const create = () => new UpdatePrep({
    exe,
    version,
    stateFile: path.join(root, 'prepared.json'),
    run: async (file, args) => {
      calls.push(args.join(' '));
      if (args.includes('--preflight')) return probe;
      fs.mkdirSync(path.join(stage, 'resources'), { recursive: true });
      fs.writeFileSync(path.join(stage, 'app.exe'), 'new exe');
      fs.writeFileSync(path.join(stage, 'resources', 'main.js'), 'code');
      fs.writeFileSync(path.join(stage, READY_FILE), 'version=1.1.0');
      return { exitCode: 0 };
    },
  });
  return { create, stage, previous, calls, update: { version: '1.1.0', filePath: 'setup.exe', integrity: { hex: 'abc' } } };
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
    const { installed, update, runs } = downloaded();
    await installed.verify(update);
    await installed.start(update);
    assert.deepEqual(runs, [['FileConverter-Setup-1.1.0.exe', '/NCRC', '--updated', '/S', '--force-run', true]]);
  },
  'المثبّت ما اشتغل: خطأ واضح': async () => {
    const { installed, update } = downloaded(async () => ({ error: 'spawn EPERM' }));
    assert.equal(await codeOf(installed.start(update)), 'INSTALLER');
  },
  'المثبّت انحذف أو تغيّر بعد التنزيل: مرفوض': async () => {
    const { installed, update } = downloaded();
    assert.equal(await codeOf(installed.verify(update)), 'OK');
    fs.writeFileSync(update.filePath, Buffer.alloc(body.length));
    assert.equal(await codeOf(installed.verify(update)), 'INTEGRITY');
    fs.rmSync(update.filePath);
    assert.equal(await codeOf(installed.verify(update)), 'INTEGRITY');
  },
  'التجهيز: مرة وحدة، وبيضل جاهز بعد إعادة التشغيل': async () => {
    const { create, update, calls } = preparer();
    assert.equal(await create().isReady(update), false);
    assert.equal(await create().prepare(update), true);
    assert.deepEqual(calls, ['--updated /S --prepare-update', '--preflight']);
    assert.equal(await create().isReady(update), true);
    assert.equal(await create().isReady({ ...update, version: '1.2.0' }), false);
    assert.equal(await create().isReady({ ...update, integrity: { hex: 'other' } }), false);
  },
  'نسخة مجهّزة ناقصها ملف أو زايد أو متغيّر ما بتنستعمل': async () => {
    const changes = [
      (dir) => fs.writeFileSync(path.join(dir, 'app.exe'), 'bad exe'), // نفس الحجم
      (dir) => fs.writeFileSync(path.join(dir, 'extra.dll'), 'x'),
      (dir) => fs.rmSync(path.join(dir, 'resources', 'main.js')),
      (dir) => fs.rmSync(path.join(dir, READY_FILE)),
    ];
    for (const change of changes) {
      const { create, update, stage } = preparer();
      const prep = create();
      await prep.prepare(update);
      change(stage);
      assert.equal(await prep.isReady(update), false);
    }
  },
  'نسخة جديدة ما بتقلع: ما بتنعتمد وبتنمسح': async () => {
    const { create, update, stage } = preparer({ probe: { exitCode: 1 } });
    const prep = create();
    assert.equal(await prep.prepare(update), false);
    assert.equal(await prep.isReady(update), false);
    assert.equal(fs.existsSync(stage), false);
  },
  'بعد التحديث: النسخة السابقة وبقايا التجهيز بينمسحوا': async () => {
    const old = preparer();
    await old.create().prepare(old.update);
    fs.mkdirSync(old.previous);
    await old.create().cleanup();
    assert.deepEqual([fs.existsSync(old.previous), fs.existsSync(old.stage)], [false, true]); // لسا ما تثبّتت
    const now = preparer({ version: '1.1.0' });
    await now.create().prepare(now.update);
    await now.create().cleanup();
    assert.equal(fs.existsSync(now.stage), false);
  },
  'آخر إصدار من تحويلة GitHub': async () => {
    const reply = (location) => async () => new Response(null, { status: 302, headers: { location } });
    assert.equal(await latestTag({ timeoutMs: 100, fetchImpl: reply('https://github.com/a/b/releases/tag/v1.2.3') }), '1.2.3');
    assert.equal(await codeOf(latestTag({ timeoutMs: 100, fetchImpl: reply('https://github.com/a/b/releases') })), 'BAD_RELEASE');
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
    result = { ok: true, available: false, retry: true }; // لقى تحديث وما قدر ينزّله
    now = 320;
    await s.tick();
    now = 330;
    await s.tick();
    assert.equal(checks, 7);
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
