'use strict';

/* Update pipeline: GitHub Releases check, resumable-safe verified download,
   and detached PowerShell helper launch.
   Kept free of Electron imports so it can be unit-tested with plain Node. */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO = { owner: 'JKR1BEY', repo: 'CyBorg-Converter' };
const DEFAULT_API_BASE = 'https://api.github.com';
const USER_AGENT = 'CyBorg-Converter-Updater';

/** المفتاح العام للتحقق من توقيع التحديثات (بيولّده scripts/sign-release.js --init) */
const PUBLIC_KEY_FILE = path.join(__dirname, '..', 'assets', 'update-key.pem');

class UpdateError extends Error {
  constructor(code, message, cause) {
    super(message || code);
    this.name = 'UpdateError';
    this.code = code || 'UPDATE';
    if (cause) this.cause = cause;
  }
}

function defaultFetch(...args) {
  return globalThis.fetch(...args);
}

function normalizeVersion(value) {
  return String(value || '')
    .trim()
    .replace(/^[vV]/, '')
    .replace(/\s+/g, '');
}

function isValidVersion(value) {
  return /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(normalizeVersion(value));
}

function parseVersion(value) {
  const clean = normalizeVersion(value);
  const [coreAndPre] = clean.split('+');
  const parts = coreAndPre.split('-');
  const core = parts[0].split('.').map((n) => parseInt(n, 10) || 0);
  while (core.length < 4) core.push(0);
  return { core, prerelease: parts.slice(1).join('-') };
}

/** Returns 1 if a > b, -1 if a < b, 0 if equal. */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 4; i += 1) {
    const da = pa.core[i] || 0;
    const db = pb.core[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  const preA = pa.prerelease;
  const preB = pb.prerelease;
  if (preA && !preB) return -1;
  if (!preA && preB) return 1;
  if (preA && preB) {
    if (preA === preB) return 0;
    return preA > preB ? 1 : -1;
  }
  return 0;
}

/** المثبّت بيحط ملف إزالة التثبيت جنب البرنامج؛ نسخة NoInstall المفكوكة ما فيها إياه */
function hasUninstaller(exePath) {
  try {
    return fs.readdirSync(path.dirname(exePath)).some((name) => /^uninstall .*\.exe$/i.test(name));
  } catch (_) {
    return true; // ما قدرنا نقرأ المجلد — منخلي سلوك النسخة المثبّتة
  }
}

/**
 * portable / installed / manual.
 * manual = نسخة NoInstall: ما بتحدّث حالها، بس منفتح صفحة التنزيل.
 * exePath فاضي (تشغيل من المصدر) = ما منفحص.
 */
function resolveUpdateMode(env = process.env, exePath = '') {
  if (env && env.PORTABLE_EXECUTABLE_FILE) return 'portable';
  if (exePath && !hasUninstaller(exePath)) return 'manual';
  return 'installed';
}

function assetNameFor(mode, version) {
  const v = normalizeVersion(version);
  if (mode === 'manual') return `FileConverter-NoInstall-${v}.zip`;
  return mode === 'portable'
    ? `FileConverter-Portable-${v}.exe`
    : `FileConverter-Setup-${v}.exe`;
}

function stripYamlScalar(value) {
  let s = String(value || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

/** Minimal parser for electron-builder latest.yml (version/path/sha512/size/files). */
function parseLatestYml(text) {
  const out = { version: '', path: '', sha512: '', size: 0, files: [] };
  const lines = String(text || '').split(/\r?\n/);
  let inFiles = false;
  let current = null;
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indented = /^\s/.test(raw);
    const line = raw.trim();
    if (!indented && /^files\s*:/.test(line)) {
      inFiles = true;
      continue;
    }
    if (!indented && inFiles && !/^files\s*:/.test(line)) inFiles = false;

    if (inFiles) {
      const item = line.match(/^-\s*url\s*:\s*(.+)$/i);
      if (item) {
        current = { url: stripYamlScalar(item[1]), sha512: '', size: 0 };
        out.files.push(current);
        continue;
      }
      if (current) {
        const sha = line.match(/^sha512\s*:\s*(.+)$/i);
        if (sha) {
          current.sha512 = stripYamlScalar(sha[1]);
          continue;
        }
        const sz = line.match(/^size\s*:\s*(.+)$/i);
        if (sz) {
          current.size = parseInt(stripYamlScalar(sz[1]), 10) || 0;
          continue;
        }
      }
      continue;
    }

    const ver = line.match(/^version\s*:\s*(.+)$/i);
    if (ver) {
      out.version = stripYamlScalar(ver[1]);
      continue;
    }
    const p = line.match(/^path\s*:\s*(.+)$/i);
    if (p) {
      out.path = stripYamlScalar(p[1]);
      continue;
    }
    const sha = line.match(/^sha512\s*:\s*(.+)$/i);
    if (sha) {
      out.sha512 = stripYamlScalar(sha[1]);
      continue;
    }
    const sz = line.match(/^size\s*:\s*(.+)$/i);
    if (sz) {
      out.size = parseInt(stripYamlScalar(sz[1]), 10) || 0;
    }
  }
  return out;
}

function parseDigest(digest) {
  const m = String(digest || '').trim().match(/^(sha256|sha512):([0-9a-f]{64,128})$/i);
  if (!m) return null;
  const algorithm = m[1].toLowerCase();
  const hex = m[2].toLowerCase();
  if (algorithm === 'sha256' && hex.length !== 64) return null;
  if (algorithm === 'sha512' && hex.length !== 128) return null;
  return { algorithm, hex };
}

function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  let timer = null;
  const external = options.signal;
  const abortFromExternal = () => {
    try {
      controller.abort();
    } catch (_) {
      /* ignore */
    }
  };
  if (external) {
    if (external.aborted) abortFromExternal();
    else external.addEventListener('abort', abortFromExternal, { once: true });
  }
  const useTimeout = Number(timeoutMs) > 0;
  if (useTimeout) {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch (_) {
        /* ignore */
      }
    }, timeoutMs);
    if (timer && timer.unref) timer.unref();
  }

  const cleanup = (keepExternal = false) => {
    clearTimeout(timer);
    if (keepExternal) return; // الإلغاء لازم يضل واصل لجسم الرد وهو عم ينزل
    if (external && external.removeEventListener) external.removeEventListener('abort', abortFromExternal);
  };

  return Promise.resolve()
    .then(() => fetchImpl(url, { ...options, signal: controller.signal }))
    .then(
      (res) => {
        cleanup(true);
        return res;
      },
      (err) => {
        cleanup();
        if (external && external.aborted) throw new UpdateError('ABORTED', 'Download aborted', err);
        if (err && err.name === 'AbortError') throw new UpdateError('TIMEOUT', 'Request timed out', err);
        throw new UpdateError('NETWORK', (err && err.message) || 'Network error', err);
      }
    );
}

async function fetchReleaseJson({ repo = REPO, apiBase = DEFAULT_API_BASE, fetchImpl = defaultFetch, token, timeoutMs } = {}) {
  const url = `${String(apiBase).replace(/\/$/, '')}/repos/${repo.owner}/${repo.repo}/releases/latest`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetchWithTimeout(fetchImpl, url, { headers, redirect: 'follow' }, timeoutMs);
  } catch (err) {
    if (err instanceof UpdateError) throw err;
    throw new UpdateError('NETWORK', (err && err.message) || 'Network error', err);
  }
  if (res.status === 404) throw new UpdateError('NO_RELEASE', 'No published release found');
  if (!res.ok) throw new UpdateError('HTTP', `GitHub API responded with HTTP ${res.status}`);
  try {
    return await res.json();
  } catch (err) {
    throw new UpdateError('BAD_RELEASE', 'Invalid GitHub release payload', err);
  }
}

async function checkForUpdates({
  currentVersion,
  mode = 'installed',
  repo = REPO,
  apiBase = DEFAULT_API_BASE,
  fetchImpl = defaultFetch,
  token,
  timeoutMs = 30000,
  release,
} = {}) {
  const current = normalizeVersion(currentVersion);
  if (!isValidVersion(current)) throw new UpdateError('BAD_VERSION', `Invalid current version: ${currentVersion}`);
  const data = release || (await fetchReleaseJson({ repo, apiBase, fetchImpl, token, timeoutMs }));
  const latest = normalizeVersion(data.tag_name || data.name || '');
  if (!isValidVersion(latest)) throw new UpdateError('BAD_RELEASE', 'Release tag is not a valid version');

  const available = compareVersions(latest, current) > 0;
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const wantedName = assetNameFor(mode, latest);
  let asset = assets.find((a) => a && a.name === wantedName) || null;
  if (!asset && mode !== 'manual') {
    if (mode === 'portable') {
      asset = assets.find((a) => a && /^FileConverter-Portable-.*\.exe$/i.test(a.name)) || null;
    } else {
      asset = assets.find((a) => a && /^FileConverter-Setup-.*\.exe$/i.test(a.name)) || null;
    }
  }
  const signature = (asset && assets.find((a) => a && a.name === `${asset.name}.sig`)) || null;
  const latestYml = assets.find((a) => a && a.name === 'latest.yml') || null;

  if (available && !asset && mode !== 'manual') {
    throw new UpdateError(
      'ASSET_MISSING',
      `No ${mode === 'portable' ? 'portable ' : ''}update asset found for ${latest}`
    );
  }

  let integrity = null;
  if (asset) {
    integrity = parseDigest(asset.digest);
    if (!integrity && asset.sha512) {
      const buf = Buffer.from(String(asset.sha512), 'base64');
      if (buf.length === 64) integrity = { algorithm: 'sha512', hex: buf.toString('hex') };
    }
  }

  return {
    ok: true,
    current,
    latest,
    available,
    notes: data.body ? String(data.body) : '',
    releaseName: data.name ? String(data.name) : String(data.tag_name || ''),
    releaseUrl: data.html_url ? String(data.html_url) : '',
    mode,
    asset: asset
      ? {
          name: String(asset.name || ''),
          url: String(asset.browser_download_url || asset.url || ''),
          size: Number(asset.size) || 0,
          digest: asset.digest ? String(asset.digest) : '',
        }
      : null,
    integrity,
    latestYmlUrl: latestYml ? String(latestYml.browser_download_url || latestYml.url || '') : '',
    signatureUrl: signature ? String(signature.browser_download_url || signature.url || '') : '',
  };
}

async function resolveExpectedIntegrity({ asset, integrity, latestYmlUrl, fetchImpl = defaultFetch, timeoutMs = 30000 }) {
  if (integrity && (integrity.algorithm === 'sha256' || integrity.algorithm === 'sha512') && /^[0-9a-f]+$/i.test(integrity.hex || '')) {
    return { algorithm: integrity.algorithm, hex: String(integrity.hex).toLowerCase(), size: Number(asset.size) || 0 };
  }
  const fromDigest = parseDigest(asset && asset.digest);
  if (fromDigest) return { algorithm: fromDigest.algorithm, hex: fromDigest.hex, size: Number(asset.size) || 0 };
  if (!latestYmlUrl) throw new UpdateError('INTEGRITY', 'No checksum available for update asset');
  const res = await fetchWithTimeout(
    fetchImpl,
    latestYmlUrl,
    { headers: { 'User-Agent': USER_AGENT, Accept: 'text/yaml,text/plain,*/*' }, redirect: 'follow' },
    timeoutMs
  );
  if (!res.ok) throw new UpdateError('HTTP', `Could not fetch latest.yml (HTTP ${res.status})`);
  const text = await res.text();
  const yml = parseLatestYml(text);
  const assetBase = path.basename(String(asset.name || ''));
  const entry = (yml.files || []).find((f) => path.basename(String(f.url || '')) === assetBase) ||
    (path.basename(yml.path || '') === assetBase ? { sha512: yml.sha512, size: yml.size } : null);
  if (!entry || !entry.sha512) throw new UpdateError('INTEGRITY', 'latest.yml has no checksum for update asset');
  const hashBuf = Buffer.from(String(entry.sha512), 'base64');
  if (hashBuf.length !== 64) throw new UpdateError('INTEGRITY', 'latest.yml checksum is invalid');
  return {
    algorithm: 'sha512',
    hex: hashBuf.toString('hex'),
    size: Number(entry.size) || Number(asset.size) || 0,
  };
}

async function hashFile(filePath, algorithm) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function fileMatches(filePath, expected) {
  try {
    const st = await fsp.stat(filePath);
    if (!st.isFile()) return false;
    if (expected.size > 0 && st.size !== expected.size) return false;
    const hash = await hashFile(filePath, expected.algorithm);
    return hash === String(expected.hex || '').toLowerCase();
  } catch (_) {
    return false;
  }
}

/** فاضي = النسخة انبنت بدون مفتاح، فما في توقيع نتحقق منه */
function embeddedPublicKey() {
  try {
    return fs.readFileSync(PUBLIC_KEY_FILE, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return '';
    throw new UpdateError('SIGNATURE', 'Could not read update public key', err);
  }
}

/** النسخة والاسم جزء من التوقيع، حتى ما ينفع نعيد استعمال توقيع إصدار قديم */
function signatureMessage({ version, name, sha512 }) {
  return Buffer.from(`cyborg-converter-update-v1\n${normalizeVersion(version)}\n${name}\n${sha512}\n`, 'utf8');
}

function verifySignature(message, signature, publicKey) {
  const raw = Buffer.from(String(signature || '').trim(), 'base64');
  if (raw.length !== 64) return false;
  try {
    const key = crypto.createPublicKey(publicKey);
    return key.asymmetricKeyType === 'ed25519' && crypto.verify(null, message, key, raw);
  } catch (_) {
    return false;
  }
}

async function requireSignature({ filePath, checkResult, publicKey, fetchImpl, timeoutMs, signal }) {
  if (!publicKey) return;
  if (!checkResult.signatureUrl) throw new UpdateError('SIGNATURE', 'Update is not signed');
  const res = await fetchWithTimeout(
    fetchImpl,
    checkResult.signatureUrl,
    { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow', signal },
    timeoutMs
  );
  if (!res.ok) throw new UpdateError('HTTP', `Could not fetch update signature (HTTP ${res.status})`);
  const signature = await res.text();
  const message = signatureMessage({
    version: checkResult.latest,
    name: checkResult.asset.name,
    sha512: await hashFile(filePath, 'sha512'),
  });
  if (!verifySignature(message, signature, publicKey)) throw new UpdateError('SIGNATURE', 'Update signature is invalid');
}

function unlinkQuiet(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (_) {
    /* ignore */
  }
}

/**
 * Downloads the selected update asset into destDir, streaming progress, verifying size/hash,
 * and only then atomically renaming the .part file into place.
 */
async function downloadUpdate({
  checkResult,
  destDir,
  fetchImpl = defaultFetch,
  onProgress = () => {},
  signal,
  timeoutMs = 30000,
  stallTimeoutMs = 60000,
  cleanupStale = true,
  publicKey = embeddedPublicKey(),
} = {}) {
  if (!checkResult || !checkResult.asset || !checkResult.asset.url) {
    throw new UpdateError('ASSET_MISSING', 'No update asset selected');
  }
  if (!destDir) throw new UpdateError('BAD_PATH', 'Destination directory is required');
  const asset = checkResult.asset;
  const fileName = path.basename(String(asset.name || 'update.exe'));
  const expected = await resolveExpectedIntegrity({
    asset,
    integrity: checkResult.integrity,
    latestYmlUrl: checkResult.latestYmlUrl,
    fetchImpl,
    timeoutMs,
  });
  await fsp.mkdir(destDir, { recursive: true }).catch((err) => {
    throw new UpdateError('DISK', (err && err.message) || 'Could not create update folder', err);
  });
  const destPath = path.join(destDir, fileName);
  const partPath = `${destPath}.part`;

  if (await fileMatches(destPath, expected)) {
    await requireSignature({ filePath: destPath, checkResult, publicKey, fetchImpl, timeoutMs, signal });
    onProgress({ percent: 100, transferred: expected.size || 0, total: expected.size || 0, bytesPerSecond: 0, reused: true });
    return {
      ok: true,
      filePath: destPath,
      name: fileName,
      size: (await fsp.stat(destPath)).size,
      version: checkResult.latest,
      integrity: expected,
      reused: true,
    };
  }

  if (cleanupStale) {
    try {
      const entries = await fsp.readdir(destDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        if (ent.name.endsWith('.part') || (/\.exe$/i.test(ent.name) && ent.name !== fileName)) {
          unlinkQuiet(path.join(destDir, ent.name));
        }
      }
    } catch (_) {
      /* ignore cleanup errors */
    }
  }
  unlinkQuiet(partPath);

  // ما في مهلة كلية (النت البطيء بدّه وقته) — منوقف بس إذا ما وصلت أي بيانات لفترة
  const link = new AbortController();
  let stopError = null;
  let rejectWait = null;
  let stallTimer = null;
  const stop = (error) => {
    if (stopError) return;
    stopError = error;
    link.abort();
    if (rejectWait) rejectWait(error);
  };
  const onAbort = () => stop(new UpdateError('ABORTED', 'Download aborted'));
  /** ينتظر خطوة شبكة وحدة مع مهلة عدم وصول بيانات */
  const waitNetwork = (promise) =>
    new Promise((resolve, reject) => {
      rejectWait = reject;
      stallTimer = setTimeout(
        () => stop(new UpdateError('TIMEOUT', 'Update download stalled')),
        Math.max(1, Number(stallTimeoutMs) || 60000)
      );
      promise.then(resolve, reject);
      if (stopError) reject(stopError);
    }).finally(() => {
      clearTimeout(stallTimer);
      rejectWait = null;
    });
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  let out = null;
  try {
    const res = await waitNetwork(fetchWithTimeout(
      fetchImpl,
      asset.url,
      {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream' },
        redirect: 'follow',
        signal: link.signal,
      },
      0
    ));
    if (!res.ok) throw new UpdateError('HTTP', `Update download failed with HTTP ${res.status}`);
    if (!res.body) throw new UpdateError('DOWNLOAD', 'Update response has no body');

    const total = Number(asset.size) || Number(res.headers && res.headers.get && res.headers.get('content-length')) || expected.size || 0;
    const hash = crypto.createHash(expected.algorithm);
    out = fs.createWriteStream(partPath, { flags: 'w' });
    await new Promise((resolve, reject) => {
      out.once('open', resolve);
      out.once('error', reject);
    });

    let received = 0;
    let lastTime = Date.now();
    let lastBytes = 0;
    let lastEmit = 0;
    const started = Date.now();
    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 100) return;
      lastEmit = now;
      const elapsed = Math.max(1, now - started) / 1000;
      const percent = total > 0 ? Math.min(99.9, (received / total) * 100) : 0;
      onProgress({
        percent,
        transferred: received,
        total,
        bytesPerSecond: Math.max(0, Math.round((received - lastBytes) / Math.max(0.1, (now - lastTime) / 1000)) || Math.round(received / elapsed)),
      });
      lastTime = now;
      lastBytes = received;
    };

    const body = res.body[Symbol.asyncIterator]();
    for (;;) {
      const { value: chunk, done } = await waitNetwork(Promise.resolve(body.next()));
      if (done) break;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!buf.length) continue;
      received += buf.length;
      hash.update(buf);
      if (!out.write(buf)) {
        await new Promise((resolve, reject) => {
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onError = (err) => {
            cleanup();
            reject(err);
          };
          const cleanup = () => {
            out.removeListener('drain', onDrain);
            out.removeListener('error', onError);
          };
          out.once('drain', onDrain);
          out.once('error', onError);
        });
      }
      emitProgress();
    }

    await new Promise((resolve, reject) => {
      out.once('error', reject);
      out.end(resolve);
    });
    out = null;

    if (signal && signal.aborted) throw new UpdateError('ABORTED', 'Download aborted');
    if (expected.size > 0 && received !== expected.size) {
      throw new UpdateError('SIZE', `Update size mismatch (${received} != ${expected.size})`);
    }
    const actualHex = hash.digest('hex');
    if (actualHex !== expected.hex) {
      throw new UpdateError('INTEGRITY', 'Update checksum mismatch');
    }

    await requireSignature({ filePath: partPath, checkResult, publicKey, fetchImpl, timeoutMs, signal });

    unlinkQuiet(destPath);
    await fsp.rename(partPath, destPath);
    onProgress({ percent: 100, transferred: received, total: total || received, bytesPerSecond: 0 });
    return {
      ok: true,
      filePath: destPath,
      name: fileName,
      size: received,
      version: checkResult.latest,
      integrity: expected,
      reused: false,
    };
  } catch (err) {
    if (out) {
      try {
        out.destroy();
      } catch (_) {
        /* ignore */
      }
    }
    unlinkQuiet(partPath);
    if (stopError) throw stopError;
    link.abort(); // ما منترك الاتصال مفتوح بعد الفشل
    if (err instanceof UpdateError) throw err;
    if (signal && signal.aborted) throw new UpdateError('ABORTED', 'Download aborted', err);
    const fsCode = err && err.code ? String(err.code) : '';
    if (['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'EROFS', 'EBUSY'].indexOf(fsCode) >= 0) {
      throw new UpdateError('DISK', (err && err.message) || 'Could not write update file', err);
    }
    throw new UpdateError('DOWNLOAD', (err && err.message) || 'Download failed', err);
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function helperArgs({
  pid,
  assetPath,
  mode,
  targetExe,
  runningExe,
  productName,
  version,
  resultFile,
  logFile,
  integrity,
  size,
  helperPath,
  noRestart = false,
  noUi = false,
}) {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-File',
    helperPath,
    '-WaitPid',
    String(Number(pid) || 0),
    '-AssetPath',
    assetPath,
    '-Mode',
    mode === 'portable' ? 'portable' : 'installed',
    '-TargetExe',
    targetExe || '',
    '-RunningExe',
    runningExe || targetExe || '',
    '-ProductName',
    productName || '',
    '-Version',
    normalizeVersion(version || ''),
    '-ResultFile',
    resultFile,
    '-LogFile',
    logFile,
    '-IntegrityAlgorithm',
    (integrity && integrity.algorithm) || 'sha256',
    '-IntegrityValue',
    (integrity && integrity.hex) || '',
    '-ExpectedSize',
    String(Math.max(0, Number(size) || 0)),
  ];
  if (noRestart) args.push('-NoRestart');
  if (noUi) args.push('-NoUi');
  return args;
}

/**
 * Launches the real update helper through a short-lived PowerShell bootstrap
 * that calls WMI Win32_Process.Create. A process created by WMI lives outside
 * Electron's Windows Job Object, so it survives app.exit()/app.quit() and can
 * wait for every app process to exit, replace files, repair shortcuts and
 * relaunch the updated build. We wait for the bootstrap to report the helper
 * PID via the spawn-info file before resolving.
 */
async function applyUpdate({
  version,
  assetPath,
  mode = 'installed',
  targetExe = '',
  runningExe = '',
  productName = '',
  pid = process.pid,
  userDataDir,
  integrity,
  size = 0,
  helperPath = path.join(__dirname, 'update-helper.ps1'),
  resultFile,
  logFile,
  spawnInfoFile,
  spawnImpl = spawn,
  env = process.env,
  powershell = 'powershell.exe',
  detachTimeoutMs = 8000,
  pollIntervalMs = 40,
  extraArgs = [],
} = {}) {
  if (!assetPath || !fs.existsSync(assetPath)) {
    return { ok: false, errorCode: 'ASSET_MISSING', error: 'Update file not found' };
  }
  if (!helperPath || !fs.existsSync(helperPath)) {
    return { ok: false, errorCode: 'HELPER_MISSING', error: 'Update helper script not found' };
  }
  if (!userDataDir) return { ok: false, errorCode: 'BAD_PATH', error: 'userDataDir is required' };
  const updatesDir = path.join(userDataDir, 'updates');
  try {
    fs.mkdirSync(updatesDir, { recursive: true });
  } catch (err) {
    return { ok: false, errorCode: 'DISK', error: (err && err.message) || 'Could not create updates directory' };
  }
  resultFile = resultFile || path.join(updatesDir, 'update-result.json');
  logFile = logFile || path.join(updatesDir, 'update.log');
  spawnInfoFile = spawnInfoFile || path.join(updatesDir, 'update-spawn.json');
  unlinkQuiet(resultFile);
  unlinkQuiet(spawnInfoFile);

  const args = helperArgs({
    pid,
    assetPath,
    mode,
    targetExe: targetExe || '',
    runningExe: runningExe || targetExe || '',
    productName: productName || '',
    version,
    resultFile,
    logFile,
    integrity,
    size,
    helperPath,
  }).concat(Array.isArray(extraArgs) ? extraArgs : []);
  const bootstrapArgs = args.concat(['-SpawnDetached', '-SpawnInfoFile', spawnInfoFile]);

  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    let timer = null;
    let exited = false;
    let exitCode = null;
    let lastError = 'Detached update helper did not confirm startup';

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (child) {
        try {
          if (typeof child.removeAllListeners === 'function') child.removeAllListeners();
          if (typeof child.unref === 'function') child.unref();
        } catch (_) {
          /* ignore */
        }
      }
      resolve(result);
    };

    const readSpawnInfo = () => {
      try {
        if (!fs.existsSync(spawnInfoFile)) return null;
        const raw = fs.readFileSync(spawnInfoFile, 'utf8');
        if (!raw || !raw.trim()) return null;
        return JSON.parse(raw);
      } catch (_) {
        return null;
      }
    };

    const checkSpawnInfo = () => {
      const info = readSpawnInfo();
      if (!info) return false;
      if (info.ok && Number(info.pid) > 0) {
        finish({ ok: true, pid: Number(info.pid), resultFile, logFile, args, spawnInfoFile });
        return true;
      }
      if (info.ok === false) {
        lastError = info.error || lastError;
        finish({ ok: false, errorCode: 'HELPER_SPAWN', error: lastError });
        return true;
      }
      return false;
    };

    const deadline = Date.now() + Math.max(500, Number(detachTimeoutMs) || 8000);
    const poll = () => {
      if (settled) return;
      if (checkSpawnInfo()) return;
      if (Date.now() >= deadline) {
        if (exited && exitCode !== null && exitCode !== 0) {
          lastError = `${lastError} (launcher exited with code ${exitCode})`;
        } else if (exited) {
          lastError = `${lastError} (launcher exited before reporting)`;
        }
        finish({ ok: false, errorCode: 'HELPER_SPAWN', error: lastError });
        return;
      }
      timer = setTimeout(poll, Math.max(10, Number(pollIntervalMs) || 40));
    };

    try {
      child = spawnImpl(powershell, bootstrapArgs, {
        // Short-lived launcher only: it confirms WMI creation via spawnInfoFile
        // before Electron quits. detached:true makes powershell.exe on Windows
        // exit silently without running the script, so keep it attached.
        detached: false,
        stdio: 'ignore',
        windowsHide: true,
        env,
      });
    } catch (err) {
      finish({ ok: false, errorCode: 'HELPER_SPAWN', error: (err && err.message) || String(err) });
      return;
    }
    if (!child || typeof child.once !== 'function') {
      finish({ ok: false, errorCode: 'HELPER_SPAWN', error: 'Could not start update helper' });
      return;
    }
    child.once('error', (err) => {
      lastError = (err && err.message) || String(err);
      finish({ ok: false, errorCode: 'HELPER_SPAWN', error: lastError });
    });
    child.once('exit', (code) => {
      exited = true;
      exitCode = typeof code === 'number' ? code : null;
      if (!checkSpawnInfo() && settled) return;
      if (!settled) poll();
    });
    timer = setTimeout(poll, Math.max(10, Number(pollIntervalMs) || 40));
  });
}

module.exports = {
  PUBLIC_KEY_FILE,
  embeddedPublicKey,
  requireSignature,
  hashFile,
  signatureMessage,
  verifySignature,
  REPO,
  USER_AGENT,
  UpdateError,
  normalizeVersion,
  isValidVersion,
  compareVersions,
  resolveUpdateMode,
  assetNameFor,
  parseLatestYml,
  parseDigest,
  checkForUpdates,
  resolveExpectedIntegrity,
  downloadUpdate,
  helperArgs,
  applyUpdate,
};
