'use strict';

/* محمّل الخطوط المركزي:
   - يقرأ بيان الخط الوحيد assets/fonts/fonts.json (أو CONVERTER_FONT_MANIFEST)
   - يدعم مجلدًا بديلاً CONVERTER_FONT_DIR أو ملفًا واحدًا CONVERTER_FONT_FILE
   - يبني عائلة CSS الاحتياطية بأمان إذا الملفات ناقصة
   - يسجّل ملفات الخط على ويندوز (AddFontResourceEx) بشكل غير معطّل للواجهة.
   خالٍ من Electron عشان ينختبر بـ Node مباشرة. */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { systemTool } = require('./paths');

const DEFAULT_FAMILY = 'IBM Plex Sans Arabic';
const DEFAULT_FALLBACK = '"Segoe UI", "Tahoma", "Arial", sans-serif';
const FONT_EXT_RE = /\.(otf|ttf|ttc|woff2?)$/i;
const WEIGHT_TOKENS = [
  ['Black', 900],
  ['Heavy', 900],
  ['ExtraBold', 800],
  ['Extra Bold', 800],
  ['SemiBold', 600],
  ['Semi Bold', 600],
  ['Bold', 700],
  ['Medium', 500],
  ['Regular', 400],
  ['Normal', 400],
  ['Book', 400],
  ['Light', 300],
  ['Thin', 100],
];

function sanitizeFamily(value) {
  const clean = String(value || '')
    .replace(/["'\\;{}<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return clean || DEFAULT_FAMILY;
}

function sanitizeFallback(value) {
  if (Array.isArray(value)) {
    const parts = value.map((v) => sanitizeFamily(v)).filter(Boolean);
    if (parts.length) return parts.map((p) => `"${p}"`).join(', ');
  }
  const clean = String(value || '')
    .replace(/[^0-9A-Za-z\u0600-\u06FF\s"',-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  return clean || DEFAULT_FALLBACK;
}

function formatFromFile(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (ext === '.otf') return 'opentype';
  if (ext === '.ttf' || ext === '.ttc') return 'truetype';
  if (ext === '.woff2') return 'woff2';
  if (ext === '.woff') return 'woff';
  return 'opentype';
}

function weightFromFileName(file) {
  const base = path.basename(String(file || ''), path.extname(String(file || '')));
  const lower = base.toLowerCase();
  for (const [token, weight] of WEIGHT_TOKENS) {
    if (lower.indexOf(token.toLowerCase().replace(/\s+/g, '')) >= 0 ||
        lower.indexOf(token.toLowerCase()) >= 0) {
      return { weight, label: token.replace(/\s+/g, '') };
    }
  }
  return { weight: 400, label: 'Regular' };
}

function readManifest(manifestPath) {
  try {
    if (!manifestPath) return null;
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function resolveFontFile(dir, filePath) {
  const resolved = path.resolve(dir, String(filePath || ''));
  try {
    const st = fs.statSync(resolved);
    if (!st.isFile()) return null;
    if (!FONT_EXT_RE.test(resolved)) return null;
    return resolved;
  } catch (_) {
    return null;
  }
}

function buildFileEntry(resolved, { weight, style, label } = {}) {
  const base = path.basename(resolved);
  let w = Number(weight);
  let lbl = label;
  if (!(w >= 100 && w <= 900)) {
    const guessed = weightFromFileName(base);
    w = guessed.weight;
    if (!lbl) lbl = guessed.label;
  }
  if (!lbl) lbl = weightFromFileName(base).label;
  const safeLabel = String(lbl).replace(/[^0-9A-Za-z\u0600-\u06FF\s-]/g, '').trim().slice(0, 30) || 'Regular';
  return {
    file: base,
    path: resolved,
    url: pathToFileURL(resolved).href,
    format: formatFromFile(resolved),
    weight: w,
    style: style === 'italic' ? 'italic' : 'normal',
    label: safeLabel,
  };
}

/**
 * يبني إعداد الخط من البيان/البيئة مع رجوع آمن لخط النظام.
 */
function loadFontConfig(options = {}) {
  const env = options.env || process.env;
  const appRoot = options.appRoot || path.join(__dirname, '..');
  const bundledDir = path.resolve(options.bundledDir || path.join(appRoot, 'assets', 'fonts'));

  let dir = bundledDir;
  let manifestPath = path.join(dir, 'fonts.json');
  let source = 'bundled';
  let custom = false;
  let singleFile = '';

  if (options.manifestPath) {
    manifestPath = path.resolve(options.manifestPath);
    dir = path.dirname(manifestPath);
    source = 'manifest-override';
    custom = true;
  } else if (env.CONVERTER_FONT_MANIFEST) {
    manifestPath = path.resolve(env.CONVERTER_FONT_MANIFEST);
    dir = path.dirname(manifestPath);
    source = 'manifest-override';
    custom = true;
  } else if (env.CONVERTER_FONT_FILE) {
    singleFile = path.resolve(env.CONVERTER_FONT_FILE);
    dir = path.dirname(singleFile);
    manifestPath = '';
    source = 'file-override';
    custom = true;
  } else if (env.CONVERTER_FONT_DIR) {
    dir = path.resolve(env.CONVERTER_FONT_DIR);
    manifestPath = path.join(dir, 'fonts.json');
    source = 'dir-override';
    custom = true;
  }

  const manifest = readManifest(manifestPath);
  const family = sanitizeFamily(
    (manifest && manifest.family) || env.CONVERTER_FONT_FAMILY || DEFAULT_FAMILY
  );
  const fallback = sanitizeFallback((manifest && manifest.fallback) || DEFAULT_FALLBACK);
  const files = [];
  const seen = new Set();

  const pushFile = (resolved, meta = {}) => {
    if (!resolved || seen.has(resolved)) return;
    seen.add(resolved);
    files.push(buildFileEntry(resolved, meta));
  };

  if (singleFile) {
    pushFile(resolveFontFile(dir, path.basename(singleFile)), {
      weight: Number(env.CONVERTER_FONT_WEIGHT) || 400,
      style: 'normal',
      label: 'Regular',
    });
  } else if (manifest && Array.isArray(manifest.files) && manifest.files.length) {
    for (const item of manifest.files) {
      const rel = typeof item === 'string' ? item : (item && (item.file || item.path));
      if (!rel) continue;
      const resolved = resolveFontFile(dir, rel);
      if (!resolved) continue;
      pushFile(resolved, {
        weight: item && item.weight,
        style: item && item.style,
        label: item && item.label,
      });
    }
  } else {
    // ما في بيان أو البيان فاضي: نلتقط أي ملفات خط موجودة بالمجلد
    try {
      const names = fs.readdirSync(dir);
      for (const name of names) {
        if (name.startsWith('.')) continue;
        if (!FONT_EXT_RE.test(name)) continue;
        const resolved = resolveFontFile(dir, name);
        if (resolved) pushFile(resolved, {});
      }
    } catch (_) {
      /* المجلد غير موجود → رجوع آمن */
    }
  }

  files.sort((a, b) => (a.weight - b.weight) || a.file.localeCompare(b.file));
  const available = files.length > 0;
  const stack = available ? `"${family}", ${fallback}` : fallback;

  return {
    family,
    fallback,
    stack,
    available,
    source,
    custom,
    dir,
    manifestPath,
    files,
  };
}

function psQuote(value) {
  return `'${String(value == null ? '' : value).replace(/'/g, "''")}'`;
}

/** يبني سكربت PowerShell لتسجيل الخطوط للمستخدم الحالي (AddFontResourceEx + WM_FONTCHANGE). */
function buildWindowsFontRegisterScript(config) {
  const files = (config && Array.isArray(config.files)) ? config.files : [];
  const family = sanitizeFamily(config && config.family);
  const entries = files.map((f) => ({
    path: f.path,
    name: `${family} ${f.label || 'Regular'} (OpenType)`,
    leaf: f.file,
  }));
  const entriesPs = entries
    .map((e) => `  @{ Source = ${psQuote(e.path)}; Name = ${psQuote(e.name)}; Leaf = ${psQuote(e.leaf)} }`)
    .join(',\n');

  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$entries = @(\n${entriesPs}\n)`,
    "if (-not $entries -or $entries.Count -eq 0) { exit 0 }",
    "$fontDir = Join-Path $env:LOCALAPPDATA 'Microsoft\\Windows\\Fonts'",
    "New-Item -ItemType Directory -Path $fontDir -Force | Out-Null",
    "$regPath = 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'",
    "if (-not (Test-Path -LiteralPath $regPath)) { New-Item -Path $regPath -Force | Out-Null }",
    "$sig = @'",
    '[DllImport("gdi32.dll", CharSet = CharSet.Unicode)] public static extern int AddFontResourceEx(string lpszFilename, uint fl, IntPtr pdv);',
    '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);',
    "'@",
    "$native = Add-Type -MemberDefinition $sig -Name 'NativeFonts' -Namespace 'CyBorgFonts' -PassThru",
    "$destPaths = @()",
    // خط معروف وممكن يكون المستخدم مركّبه لحاله، فما منكتب فوق ملف موجود
    "foreach ($e in $entries) {",
    "  $dest = Join-Path $fontDir $e.Leaf",
    "  try {",
    "    if ($e.Source -and -not (Test-Path -LiteralPath $dest) -and (Test-Path -LiteralPath $e.Source)) { Copy-Item -LiteralPath $e.Source -Destination $dest -ErrorAction Stop }",
    "  } catch { }",
    "  if (Test-Path -LiteralPath $dest) {",
    "    $destPaths += $dest",
    "    try { $existing = Get-ItemPropertyValue -Path $regPath -Name $e.Name -ErrorAction SilentlyContinue } catch { $existing = $null }",
    "    if (-not $existing) { New-ItemProperty -Path $regPath -Name $e.Name -Value $dest -PropertyType String -Force | Out-Null }",
    "  }",
    "}",
    "foreach ($p in $destPaths) { try { [void]$native::AddFontResourceEx($p, 0, [IntPtr]::Zero) } catch { } }",
    "$result = [IntPtr]::Zero",
    "try { [void]$native::SendMessageTimeout([IntPtr]0xffff, 0x001D, [IntPtr]::Zero, [IntPtr]::Zero, 2, 1000, [ref]$result) } catch { }",
    "exit 0",
  ].join('\n');
}

/**
 * يسجّل الخطوط على ويندوز في الخلفية بدون نافذة. غير حاجب ولا يرمي أخطاء.
 */
function registerFontsWindows(config, options = {}) {
  const platform = options.platform || process.platform;
  const files = config && Array.isArray(config.files) ? config.files : [];
  if (platform !== 'win32') {
    return Promise.resolve({ ok: false, skipped: true, reason: 'not-windows' });
  }
  if (!files.length) {
    return Promise.resolve({ ok: false, skipped: true, reason: 'no-fonts' });
  }
  const spawnImpl = options.spawnImpl || spawn;
  const powershell = options.powershell || systemTool('powershell.exe');
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000;
  const script = buildWindowsFontRegisterScript(config);
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const args = [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-EncodedCommand',
    encoded,
  ];

  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    try {
      child = spawnImpl(powershell, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: options.env || process.env,
      });
    } catch (err) {
      finish({ ok: false, error: (err && err.message) || String(err) });
      return;
    }
    if (!child || typeof child.once !== 'function') {
      finish({ ok: false, error: 'Could not start font registrar' });
      return;
    }
    child.once('error', (err) => {
      finish({ ok: false, error: (err && err.message) || String(err) });
    });
    child.once('spawn', () => {
      try {
        child.unref();
      } catch (_) {
        /* ignore */
      }
      finish({ ok: true, pid: child.pid, files: files.length });
    });
    timer = setTimeout(() => {
      try {
        if (child && child.unref) child.unref();
      } catch (_) {
        /* ignore */
      }
      finish({ ok: true, pid: child.pid, files: files.length, timedOut: true });
    }, timeoutMs);
    if (timer.unref) timer.unref();
  });
}

module.exports = {
  DEFAULT_FAMILY,
  DEFAULT_FALLBACK,
  sanitizeFamily,
  sanitizeFallback,
  formatFromFile,
  weightFromFileName,
  loadFontConfig,
  buildWindowsFontRegisterScript,
  registerFontsWindows,
};
