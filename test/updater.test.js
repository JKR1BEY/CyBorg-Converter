'use strict';

/* اختبارات وحدة لمسار التحديث (فحص GitHub، التحميل والتحقق، تشغيل المساعد).
   التشغيل: node test/updater.test.js                       */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const U = require('../src/updater');

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  OK  ${name}`);
    }, (err) => {
      console.error(`  FAIL ${name}: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    });
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function makeStreamResponse(chunks, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k] || headers[String(k).toLowerCase()] || null },
    body: (async function* () {
      for (const c of chunks) yield c;
    })(),
  };
}

function tempDir(prefix = 'converter-updater-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
}

function sha512Hex(buf) {
  return crypto.createHash('sha512').update(buf).digest('hex');
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

(async () => {
  console.log('— updater: الإصدارات والأصول —');

  await test('normalizeVersion / isValidVersion / compareVersions', () => {
    assert.strictEqual(U.normalizeVersion('  v0.3.6  '), '0.3.6');
    assert.strictEqual(U.isValidVersion('0.3.6'), true);
    assert.strictEqual(U.isValidVersion('v0.3.6-beta.1'), true);
    assert.strictEqual(U.isValidVersion('latest'), false);
    assert.strictEqual(U.isValidVersion(''), false);
    assert.strictEqual(U.compareVersions('0.3.6', '0.3.5'), 1);
    assert.strictEqual(U.compareVersions('v0.3.5', '0.3.6'), -1);
    assert.strictEqual(U.compareVersions('0.3.6', 'V0.3.6'), 0);
    assert.strictEqual(U.compareVersions('0.3.10', '0.3.9'), 1);
    assert.strictEqual(U.compareVersions('0.3.6-beta.1', '0.3.6'), -1);
    assert.strictEqual(U.compareVersions('0.3.6+build.5', '0.3.6'), 0);
  });

  await test('resolveUpdateMode / assetNameFor', () => {
    assert.strictEqual(U.resolveUpdateMode({ PORTABLE_EXECUTABLE_FILE: 'C:\\a\\FileConverter.exe' }), 'portable');
    assert.strictEqual(U.resolveUpdateMode({}), 'installed');
    assert.strictEqual(U.assetNameFor('installed', 'v0.3.6'), 'FileConverter-Setup-0.3.6.exe');
    assert.strictEqual(U.assetNameFor('portable', '0.3.6'), 'FileConverter-Portable-0.3.6.exe');
  });

  await test('parseDigest و parseLatestYml', () => {
    const hex64 = 'a'.repeat(64);
    const hex128 = 'b'.repeat(128);
    assert.deepStrictEqual(U.parseDigest(`sha256:${hex64}`), { algorithm: 'sha256', hex: hex64 });
    assert.deepStrictEqual(U.parseDigest(`SHA512:${hex128}`), { algorithm: 'sha512', hex: hex128 });
    assert.strictEqual(U.parseDigest('sha256:short'), null);
    assert.strictEqual(U.parseDigest(`sha512:${hex64}`), null);
    assert.strictEqual(U.parseDigest(null), null);

    const yml = [
      'version: 0.3.6',
      'path: FileConverter-Setup-0.3.6.exe',
      'sha512: ' + Buffer.from(hex128, 'hex').toString('base64'),
      'size: 123456',
      'files:',
      '  - url: FileConverter-Setup-0.3.6.exe',
      '    sha512: ' + Buffer.from(hex128, 'hex').toString('base64'),
      '    size: 123456',
      '  - url: FileConverter-Portable-0.3.6.exe',
      '    sha512: ' + Buffer.from('c'.repeat(128), 'hex').toString('base64'),
      '    size: 654321',
    ].join('\n');
    const parsed = U.parseLatestYml(yml);
    assert.strictEqual(parsed.version, '0.3.6');
    assert.strictEqual(parsed.path, 'FileConverter-Setup-0.3.6.exe');
    assert.strictEqual(parsed.sha512, Buffer.from(hex128, 'hex').toString('base64'));
    assert.strictEqual(parsed.size, 123456);
    assert.strictEqual(parsed.files.length, 2);
    assert.strictEqual(parsed.files[1].size, 654321);
  });

  console.log('— updater: فحص إصدار GitHub —');

  const payload = {
    tag_name: 'v0.3.6',
    name: 'محوّل الملفات v0.3.6',
    html_url: 'https://github.com/JKR1BEY/CyBorg-Converter/releases/tag/v0.3.6',
    body: 'تحديثات',
    assets: [
      {
        name: 'FileConverter-Setup-0.3.6.exe',
        browser_download_url: 'https://example.test/setup.exe',
        size: 100,
        digest: `sha256:${sha256Hex(Buffer.from('setup-bytes'))}`,
      },
      {
        name: 'FileConverter-Setup-0.3.6.exe.blockmap',
        browser_download_url: 'https://example.test/setup.blockmap',
        size: 10,
      },
      { name: 'latest.yml', browser_download_url: 'https://example.test/latest.yml', size: 20 },
    ],
  };

  await test('checkForUpdates يختار أصل التثبيت ويستخرج البصمة', async () => {
    const res = await U.checkForUpdates({ currentVersion: '0.3.5', mode: 'installed', release: payload });
    assert.strictEqual(res.available, true);
    assert.strictEqual(res.latest, '0.3.6');
    assert.strictEqual(res.asset.name, 'FileConverter-Setup-0.3.6.exe');
    assert.strictEqual(res.asset.url, 'https://example.test/setup.exe');
    assert.strictEqual(res.integrity.algorithm, 'sha256');
    assert.strictEqual(res.integrity.hex, sha256Hex(Buffer.from('setup-bytes')));
    assert.strictEqual(res.latestYmlUrl, 'https://example.test/latest.yml');
  });

  await test('checkForUpdates يستخدم latest.yml لاستكمال البصمة عند غيابها', async () => {
    const ymlText = [
      'version: 0.3.6',
      'files:',
      '  - url: FileConverter-Portable-0.3.6.exe',
      '    sha512: ' + Buffer.from(sha512Hex(Buffer.from('portable')), 'hex').toString('base64'),
      '    size: 8',
    ].join('\n');
    const release = {
      tag_name: 'v0.3.6',
      assets: [
        { name: 'FileConverter-Portable-0.3.6.exe', browser_download_url: 'https://example.test/portable.exe', size: 8 },
        { name: 'latest.yml', browser_download_url: 'https://example.test/latest.yml' },
      ],
    };
    const fetchImpl = async (url) => {
      if (String(url).endsWith('releases/latest')) return jsonResponse(release);
      return { ok: true, status: 200, text: async () => ymlText };
    };
    const res = await U.checkForUpdates({ currentVersion: '0.3.5', mode: 'portable', fetchImpl });
    assert.strictEqual(res.available, true);
    assert.strictEqual(res.asset.name, 'FileConverter-Portable-0.3.6.exe');
    const expected = await U.resolveExpectedIntegrity({ ...res, fetchImpl });
    assert.strictEqual(expected.algorithm, 'sha512');
    assert.strictEqual(expected.hex, sha512Hex(Buffer.from('portable')));
    assert.strictEqual(expected.size, 8);
  });

  await test('checkForUpdates يرجع available=false بدون أصل عند تساوي الإصدارات', async () => {
    const res = await U.checkForUpdates({ currentVersion: '0.3.6', mode: 'installed', release: { tag_name: 'v0.3.6', assets: [] } });
    assert.strictEqual(res.available, false);
    assert.strictEqual(res.asset, null);
  });

  await test('checkForUpdates يرفض إصداراً أحدث بلا أصل مناسب', async () => {
    await assert.rejects(
      () => U.checkForUpdates({ currentVersion: '0.3.5', mode: 'portable', release: payload }),
      (err) => err instanceof U.UpdateError && err.code === 'ASSET_MISSING'
    );
  });

  await test('fetchReleaseJson يعالج 404 و HTTP و JSON الفاسد', async () => {
    await assert.rejects(
      () => U.checkForUpdates({ currentVersion: '0.3.5', fetchImpl: async () => jsonResponse({}, 404) }),
      (err) => err instanceof U.UpdateError && err.code === 'NO_RELEASE'
    );
    await assert.rejects(
      () => U.checkForUpdates({ currentVersion: '0.3.5', fetchImpl: async () => ({ ok: false, status: 500 }) }),
      (err) => err instanceof U.UpdateError && err.code === 'HTTP'
    );
    await assert.rejects(
      () => U.checkForUpdates({ currentVersion: '0.3.5', fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) }),
      (err) => err instanceof U.UpdateError && err.code === 'BAD_RELEASE'
    );
    await assert.rejects(
      () => U.checkForUpdates({ currentVersion: 'nope', release: payload }),
      (err) => err instanceof U.UpdateError && err.code === 'BAD_VERSION'
    );
  });

  console.log('— updater: التحميل والتحقق —');

  await test('downloadUpdate يتدفّق ويتحقق من الحجم والبصمة ثم يعيد التسمية الذرية', async () => {
    const dir = tempDir();
    try {
      const bytes = Buffer.from('FileConverter setup payload — 0.3.6');
      const hex = sha512Hex(bytes);
      const checkResult = {
        latest: '0.3.6',
        asset: { name: 'FileConverter-Setup-0.3.6.exe', url: 'https://example.test/setup.exe', size: bytes.length },
        integrity: { algorithm: 'sha512', hex },
      };
      const progress = [];
      const fetchImpl = async () => makeStreamResponse([bytes.subarray(0, 10), bytes.subarray(10)], { headers: { 'content-length': String(bytes.length) } });
      const result = await U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, fetchImpl, onProgress: (p) => progress.push(p) });
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.reused, false);
      assert.strictEqual(result.size, bytes.length);
      assert.strictEqual(result.filePath, path.join(dir, 'FileConverter-Setup-0.3.6.exe'));
      assert.deepStrictEqual(fs.readFileSync(result.filePath), bytes);
      assert(!fs.existsSync(`${result.filePath}.part`), 'ملف .part انحذف بعد التسمية');
      assert(progress.length >= 1 && progress[progress.length - 1].percent === 100, 'تقدّم التحميل وصل 100%');
    } finally {
      removeDir(dir);
    }
  });

  await test('توقيع التحديث: سليم بينقبل، وناقص أو غلط أو لإصدار تاني بينرفض', async () => {
    const dir = tempDir();
    try {
      const publicFile = path.join(dir, 'pub.pem');
      const oldKey = process.env.CONVERTER_SIGN_KEY;
      process.env.CONVERTER_SIGN_KEY = path.join(dir, 'private.pem');
      const { init, sign } = require('../scripts/sign-release');
      if (oldKey === undefined) delete process.env.CONVERTER_SIGN_KEY;
      else process.env.CONVERTER_SIGN_KEY = oldKey;
      init(publicFile);
      assert.throws(() => init(publicFile), 'ما لازم يستبدل مفتاح موجود');

      const name = 'FileConverter-Setup-0.3.6.exe';
      const bytes = Buffer.from('signed payload');
      fs.writeFileSync(path.join(dir, name), bytes);
      fs.writeFileSync(path.join(dir, 'FileConverter-Portable-0.3.6.exe'), 'p');
      await sign(dir, '0.3.6', publicFile);
      const good = fs.readFileSync(path.join(dir, `${name}.sig`), 'utf8');

      const release = (data) => ({
        tag_name: 'v0.3.6',
        assets: [
          { name, size: data.length, browser_download_url: 'https://example.test/setup.exe', digest: `sha512:${sha512Hex(data)}` },
          { name: `${name}.sig`, size: 89, browser_download_url: 'https://example.test/setup.exe.sig' },
        ],
      });
      const attempt = async (out, { data = bytes, sig = good, change = {} } = {}) => {
        const checkResult = { ...(await U.checkForUpdates({ currentVersion: '0.3.5', release: release(data) })), ...change };
        return U.downloadUpdate({
          checkResult,
          destDir: path.join(dir, out),
          publicKey: fs.readFileSync(publicFile, 'utf8'),
          fetchImpl: async (url) =>
            url.endsWith('.sig') ? { ok: true, status: 200, text: async () => sig } : makeStreamResponse([data]),
        });
      };
      assert.strictEqual((await attempt('ok')).reused, false);
      assert.strictEqual((await attempt('ok')).reused, true);
      const isSig = (err) => err.code === 'SIGNATURE';
      await assert.rejects(() => attempt('ok', { change: { signatureUrl: '' } }), isSig, 'الملف المنزّل من قبل بينفحص كمان');
      const bad = {
        'ملف مبدّل': { data: Buffer.from('evil payload!!') },
        'بدون توقيع': { change: { signatureUrl: '' } },
        'توقيع فاضي': { sig: '' },
        'إصدار تاني': { change: { latest: '0.3.9' } },
      };
      for (const [label, opts] of Object.entries(bad)) {
        await assert.rejects(() => attempt('bad', opts), isSig, label);
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'bad')), [], `${label}: ضل ملف`);
      }
    } finally {
      removeDir(dir);
    }
  });

  await test('downloadUpdate يعيد استخدام ملف متحقق منه بدون تنزيل', async () => {
    const dir = tempDir();
    try {
      const bytes = Buffer.from('already-downloaded');
      const hex = sha256Hex(bytes);
      const dest = path.join(dir, 'FileConverter-Setup-0.3.6.exe');
      fs.writeFileSync(dest, bytes);
      const checkResult = {
        latest: '0.3.6',
        asset: { name: 'FileConverter-Setup-0.3.6.exe', url: 'https://example.test/setup.exe', size: bytes.length },
        integrity: { algorithm: 'sha256', hex },
      };
      let calls = 0;
      const result = await U.downloadUpdate({ publicKey: '',
        checkResult,
        destDir: dir,
        fetchImpl: async () => { calls += 1; throw new Error('should not fetch'); },
      });
      assert.strictEqual(result.reused, true);
      assert.strictEqual(calls, 0);
    } finally {
      removeDir(dir);
    }
  });

  await test('downloadUpdate يرفض عدم تطابق الحجم وينظّف .part', async () => {
    const dir = tempDir();
    try {
      const bytes = Buffer.from('short');
      const checkResult = {
        latest: '0.3.6',
        asset: { name: 'FileConverter-Setup-0.3.6.exe', url: 'https://example.test/setup.exe', size: 999 },
        integrity: { algorithm: 'sha512', hex: sha512Hex(bytes) },
      };
      await assert.rejects(
        () => U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, fetchImpl: async () => makeStreamResponse([bytes]) }),
        (err) => err instanceof U.UpdateError && err.code === 'SIZE'
      );
      const files = fs.readdirSync(dir);
      assert.deepStrictEqual(files, [], `ما بقي ملفات ناقصة (${files.join(',')})`);
    } finally {
      removeDir(dir);
    }
  });

  await test('downloadUpdate يرفض عدم تطابق البصمة ويحذف الملف الناقص', async () => {
    const dir = tempDir();
    try {
      const bytes = Buffer.from('tampered');
      const checkResult = {
        latest: '0.3.6',
        asset: { name: 'FileConverter-Setup-0.3.6.exe', url: 'https://example.test/setup.exe', size: bytes.length },
        integrity: { algorithm: 'sha512', hex: '0'.repeat(128) },
      };
      await assert.rejects(
        () => U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, fetchImpl: async () => makeStreamResponse([bytes]) }),
        (err) => err instanceof U.UpdateError && err.code === 'INTEGRITY'
      );
      assert.deepStrictEqual(fs.readdirSync(dir), []);
    } finally {
      removeDir(dir);
    }
  });

  await test('downloadUpdate ينظّف أصول قديمة ويتوقف عند الإلغاء', async () => {
    const dir = tempDir();
    try {
      fs.writeFileSync(path.join(dir, 'FileConverter-Setup-0.3.5.exe'), 'stale');
      fs.writeFileSync(path.join(dir, 'older.part'), 'stale');
      const bytes = Buffer.from('cancel-me');
      const checkResult = {
        latest: '0.3.6',
        asset: { name: 'FileConverter-Setup-0.3.6.exe', url: 'https://example.test/setup.exe', size: bytes.length },
        integrity: { algorithm: 'sha256', hex: sha256Hex(bytes) },
      };
      const controller = new AbortController();
      const fetchImpl = async () => {
        controller.abort();
        return makeStreamResponse([bytes]);
      };
      await assert.rejects(
        () => U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, fetchImpl, signal: controller.signal }),
        (err) => err instanceof U.UpdateError && err.code === 'ABORTED'
      );
      assert.deepStrictEqual(fs.readdirSync(dir), []);
    } finally {
      removeDir(dir);
    }
  });

  await test('downloadUpdate يمرّر خطأ HTTP ويفشل بوضوح', async () => {
    const dir = tempDir();
    try {
      const checkResult = {
        latest: '0.3.6',
        asset: { name: 'FileConverter-Setup-0.3.6.exe', url: 'https://example.test/setup.exe', size: 1 },
        integrity: { algorithm: 'sha256', hex: sha256Hex(Buffer.from('x')) },
      };
      await assert.rejects(
        () => U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, fetchImpl: async () => makeStreamResponse([], { status: 503 }) }),
        (err) => err instanceof U.UpdateError && err.code === 'HTTP'
      );
    } finally {
      removeDir(dir);
    }
  });

  await test('downloadUpdate بيوقف لحاله إذا انقطع وصول البيانات، وما بيوقف تنزيل بطيء شغّال', async () => {
    const dir = tempDir();
    const bytes = Buffer.from('0123456789');
    let hang = true;
    const server = require('http').createServer((req, res) => {
      res.writeHead(200, { 'content-length': bytes.length });
      if (hang) {
        res.write(bytes.subarray(0, 3)); // وبعدها سكوت
        return;
      }
      let i = 0;
      const timer = setInterval(() => {
        res.write(bytes.subarray(i, i + 1));
        i += 1;
        if (i >= bytes.length) {
          clearInterval(timer);
          res.end();
        }
      }, 80);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const checkResult = {
        latest: '0.3.6',
        asset: { name: 'FileConverter-Setup-0.3.6.exe', url: `http://127.0.0.1:${server.address().port}/a`, size: bytes.length },
        integrity: { algorithm: 'sha256', hex: sha256Hex(bytes) },
      };
      await assert.rejects(
        () => U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, stallTimeoutMs: 400 }),
        (err) => err instanceof U.UpdateError && err.code === 'TIMEOUT'
      );
      assert.deepStrictEqual(fs.readdirSync(dir), [], 'ضل ملف ناقص');

      const controller = new AbortController();
      setTimeout(() => controller.abort(), 200);
      const t0 = Date.now();
      await assert.rejects(
        () => U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, stallTimeoutMs: 20000, signal: controller.signal }),
        (err) => err.code === 'ABORTED'
      );
      assert(Date.now() - t0 < 5000, 'الإلغاء لازم يشتغل حتى والبيانات واقفة');

      hang = false; // المدة الكلية (~800ms) أطول من المهلة، بس البيانات عم توصل
      const ok = await U.downloadUpdate({ publicKey: '', checkResult, destDir: dir, stallTimeoutMs: 400 });
      assert.deepStrictEqual(fs.readFileSync(ok.filePath), bytes);
    } finally {
      if (server.closeAllConnections) server.closeAllConnections();
      server.close();
      removeDir(dir);
    }
  });

  await test('نسخة NoInstall بتنعرف وما بتطلب ملف Setup', async () => {
    const dir = tempDir();
    try {
      const exe = path.join(dir, 'محوّل الملفات.exe');
      fs.writeFileSync(exe, 'x');
      assert.strictEqual(U.resolveUpdateMode({}, exe), 'manual');
      assert.strictEqual(U.resolveUpdateMode({ PORTABLE_EXECUTABLE_FILE: exe }, exe), 'portable');
      fs.writeFileSync(path.join(dir, 'Uninstall محوّل الملفات.exe'), 'x');
      assert.strictEqual(U.resolveUpdateMode({}, exe), 'installed');
      assert.strictEqual(U.resolveUpdateMode({}, ''), 'installed');
      const res = await U.checkForUpdates({
        currentVersion: '0.3.5',
        mode: 'manual',
        release: { tag_name: 'v0.3.6', html_url: 'https://example.test/r', assets: [] },
      });
      assert.strictEqual(res.available, true);
      assert.strictEqual(res.mode, 'manual');
    } finally {
      removeDir(dir);
    }
  });

  console.log('— updater: مساعد النسخة المحمولة —');

  await test('helperArgs يبني وسائط PowerShell الصحيحة', () => {
    const args = U.helperArgs({
      pid: 1234,
      assetPath: 'C:\\data\\updates\\setup.exe',
      targetExe: 'C:\\apps\\FileConverter.exe',
      runningExe: 'C:\\apps\\FileConverter.exe',
      version: 'v0.3.6',
      resultFile: 'C:\\data\\updates\\result.json',
      logFile: 'C:\\data\\updates\\update.log',
      integrity: { algorithm: 'sha512', hex: 'f'.repeat(128) },
      size: 42,
      helperPath: 'C:\\app\\update-helper.ps1',
      noRestart: true,
      noUi: true,
    });
    assert.strictEqual(args[args.indexOf('-File') + 1], 'C:\\app\\update-helper.ps1');
    assert.strictEqual(args[args.indexOf('-WaitPid') + 1], '1234');
    assert.strictEqual(args[args.indexOf('-RunningExe') + 1], 'C:\\apps\\FileConverter.exe');
    assert.strictEqual(args[args.indexOf('-Version') + 1], '0.3.6');
    assert.strictEqual(args[args.indexOf('-IntegrityAlgorithm') + 1], 'sha512');
    assert.strictEqual(args[args.indexOf('-IntegrityValue') + 1], 'f'.repeat(128));
    assert.strictEqual(args[args.indexOf('-ExpectedSize') + 1], '42');
    assert(args.includes('-NoRestart') && args.includes('-NoUi'));
    assert(!args.includes('-SpawnDetached'));
  });

  await test('applyUpdate يشغّل بوت WMI ويرجّع PID المساعد المنفصل بعد تأكيد بدء التشغيل', async () => {
    const dir = tempDir();
    try {
      const assetPath = path.join(dir, 'FileConverter-Setup-0.3.6.exe');
      fs.writeFileSync(assetPath, 'bytes');
      const helperPath = path.join(__dirname, '..', 'src', 'update-helper.ps1');
      let spawnOpts = null;
      const fakeChild = new EventEmitter();
      fakeChild.pid = 777;
      fakeChild.unref = () => {};
      const spawnImpl = (cmd, args, options) => {
        spawnOpts = { cmd, args, options };
        const infoIndex = args.indexOf('-SpawnInfoFile');
        const infoFile = infoIndex >= 0 ? args[infoIndex + 1] : '';
        setTimeout(() => {
          if (infoFile) {
            fs.writeFileSync(infoFile, JSON.stringify({ ok: true, pid: 4321, time: 'now' }), 'utf8');
          }
          fakeChild.emit('exit', 0, null);
        }, 15);
        return fakeChild;
      };
      const result = await U.applyUpdate({
        version: '0.3.6',
        assetPath,
        targetExe: 'C:\\apps\\FileConverter.exe',
        runningExe: 'C:\\apps\\FileConverter.exe',
        userDataDir: dir,
        integrity: { algorithm: 'sha256', hex: sha256Hex(Buffer.from('bytes')) },
        size: 5,
        helperPath,
        spawnImpl,
        pid: 555,
        pollIntervalMs: 10,
        detachTimeoutMs: 2000,
      });
      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.pid, 4321);
      assert.strictEqual(spawnOpts.options.detached, false, 'بوت WMI يعمل ملتصقاً مؤقتاً لأن detached:true يُخرج PowerShell بدون تنفيذ على ويندوز');
      assert.strictEqual(spawnOpts.options.windowsHide, true);
      assert.strictEqual(spawnOpts.options.stdio, 'ignore');
      assert(spawnOpts.args.includes('-SpawnDetached'), 'بوت WMI يستخدم وضع SpawnDetached');
      assert(spawnOpts.args.includes('-SpawnInfoFile'), 'بوت WMI يكتب ملف تأكيد التشغيل');
      assert.strictEqual(spawnOpts.args[spawnOpts.args.indexOf('-WaitPid') + 1], '555');
      assert.strictEqual(spawnOpts.args[spawnOpts.args.indexOf('-RunningExe') + 1], 'C:\\apps\\FileConverter.exe');
      assert(fs.existsSync(path.join(dir, 'updates')), 'مجلد التحديثات اتعمل');
      assert.strictEqual(result.resultFile, path.join(dir, 'updates', 'update-result.json'));
      assert.strictEqual(result.logFile, path.join(dir, 'updates', 'update.log'));
      assert.strictEqual(result.args[result.args.indexOf('-IntegrityValue') + 1], sha256Hex(Buffer.from('bytes')));
      assert(!result.args.includes('-SpawnDetached'), 'وسائط المساعد الفعلي بدون SpawnDetached');
    } finally {
      removeDir(dir);
    }
  });

  await test('المساعد الحقيقي بيبدّل ملف النسخة المحمولة وبيشغّلها، وبيرجّع القديمة إذا الملف خربان', async () => {
    const dir = tempDir();
    try {
      const tiny = path.join(process.env.SystemRoot, 'System32', 'rundll32.exe'); // بدون وسائط بيطلع فوراً وبلا نافذة
      const bytes = fs.readFileSync(tiny);
      const run = async (name, hex) => {
        const root = path.join(dir, name);
        fs.mkdirSync(root);
        const assetPath = path.join(root, 'جديد.exe');
        const targetExe = path.join(root, `محمول-${name}.exe`);
        fs.writeFileSync(assetPath, bytes);
        fs.writeFileSync(targetExe, 'old');
        const res = await U.applyUpdate({ version: '0.3.6', assetPath, targetExe, pid: 0, userDataDir: root, integrity: { algorithm: 'sha256', hex }, size: bytes.length, extraArgs: ['-NoUi'] });
        assert.strictEqual(res.ok, true, res.error);
        for (let i = 0; i < 200 && !fs.existsSync(res.resultFile); i += 1) await new Promise((r) => setTimeout(r, 100));
        return { status: JSON.parse(fs.readFileSync(res.resultFile, 'utf8')).status, target: fs.readFileSync(targetExe) };
      };
      const [good, bad] = await Promise.all([run('good', sha256Hex(bytes)), run('bad', '0'.repeat(64))]);
      assert.strictEqual(good.status, 'success');
      assert(good.target.equals(bytes));
      assert.strictEqual(bad.status, 'error');
      assert.strictEqual(bad.target.toString(), 'old');
    } finally {
      removeDir(dir);
    }
  });

  await test('المساعد بيشتغل بدون نافذة: تسكيرها كان بيقتل التحديث بالنص', () => {
    const helper = fs.readFileSync(path.join(__dirname, '..', 'src', 'update-helper.ps1'), 'utf8');
    assert(/ProcessStartupInformation = \$startup /.test(helper) && /ShowWindow = \[uint16\]0/.test(helper));
  });

  await test('applyUpdate يرجع HELPER_SPAWN إذا فشل بوت WMI أو لم يؤكد التشغيل', async () => {
    const dir = tempDir();
    try {
      const assetPath = path.join(dir, 'FileConverter-Setup-0.3.6.exe');
      fs.writeFileSync(assetPath, 'bytes');
      const helperPath = path.join(__dirname, '..', 'src', 'update-helper.ps1');
      const failBoot = (cmd, args) => {
        const fake = new EventEmitter();
        fake.pid = 778;
        fake.unref = () => {};
        const infoIndex = args.indexOf('-SpawnInfoFile');
        const infoFile = infoIndex >= 0 ? args[infoIndex + 1] : '';
        setTimeout(() => {
          if (infoFile) fs.writeFileSync(infoFile, JSON.stringify({ ok: false, error: 'WMI denied' }), 'utf8');
          fake.emit('exit', 1, null);
        }, 10);
        return fake;
      };
      const denied = await U.applyUpdate({
        version: '0.3.6',
        assetPath,
        userDataDir: dir,
        helperPath,
        spawnImpl: failBoot,
        pollIntervalMs: 10,
        detachTimeoutMs: 1000,
      });
      assert.strictEqual(denied.ok, false);
      assert.strictEqual(denied.errorCode, 'HELPER_SPAWN');
      assert(/WMI denied/.test(denied.error));

      const silentBoot = (cmd, args) => {
        const fake = new EventEmitter();
        fake.pid = 779;
        fake.unref = () => {};
        setTimeout(() => fake.emit('exit', 0, null), 10);
        return fake;
      };
      const silent = await U.applyUpdate({
        version: '0.3.6',
        assetPath,
        userDataDir: dir,
        helperPath,
        spawnImpl: silentBoot,
        pollIntervalMs: 10,
        detachTimeoutMs: 80,
      });
      assert.strictEqual(silent.ok, false);
      assert.strictEqual(silent.errorCode, 'HELPER_SPAWN');
    } finally {
      removeDir(dir);
    }
  });

  await test('applyUpdate يرجع أخطاء منظمة عند غياب الملف أو المساعد أو المسار', async () => {
    const dir = tempDir();
    try {
      const missing = await U.applyUpdate({ assetPath: path.join(dir, 'nope.exe'), userDataDir: dir });
      assert.strictEqual(missing.errorCode, 'ASSET_MISSING');
      const assetPath = path.join(dir, 'setup.exe');
      fs.writeFileSync(assetPath, 'x');
      const noHelper = await U.applyUpdate({ assetPath, userDataDir: dir, helperPath: path.join(dir, 'no.ps1') });
      assert.strictEqual(noHelper.errorCode, 'HELPER_MISSING');
      const noDir = await U.applyUpdate({ assetPath, helperPath: path.join(__dirname, '..', 'src', 'update-helper.ps1') });
      assert.strictEqual(noDir.errorCode, 'BAD_PATH');
    } finally {
      removeDir(dir);
    }
  });

  console.log(`\nUPDATER TESTS: ${passed} passed${process.exitCode ? ' (WITH FAILURES)' : ''}`);
})();
