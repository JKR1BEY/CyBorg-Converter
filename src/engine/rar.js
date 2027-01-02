'use strict';

/**
 * ضغط الملفات والمجلدات بملف RAR واحد.
 *
 * صيغة RAR مغلقة، فما في طريقة نعملها لحالنا — منستعمل Rar.exe تبع WinRAR
 * إذا كان منصّب على الجهاز. إذا ما كان منصّب، منرجّع رسالة عربية واضحة،
 * والمستخدم بيقدر يستعمل ZIP بدلاً منه.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const {
  normalizePath,
  normalizePaths,
  driveLabel,
  logError,
  formatCommand,
  ensureDir,
  systemTool,
} = require('../paths');
const { trackChild } = require('./children');
const { cancelError, throwIfCancelled } = require('./cancel');

const RAR_MISSING_MESSAGE =
  'ضغط RAR بيحتاج برنامج WinRAR منصّب على الجهاز. ' +
  'نزّله من rarlab.com وجرّب مرة تانية — أو اختار ZIP بدل RAR.';

/** آخر نتيجة بحث (ما نكرّر البحث كل مرة) */
let cached = { at: 0, exe: null };

function cleanEnvPath(value) {
  return String(value || '').trim().replace(/^"+|"+$/g, '');
}

function candidatePaths() {
  const out = [];
  if (process.env.WINRAR_EXE) out.push(normalizePath(process.env.WINRAR_EXE));
  if (process.env.RAR_EXE) out.push(normalizePath(process.env.RAR_EXE));

  // مسارات البرامج من متغيّرات البيئة الفعلية (ما في مسار ثابت على C:)
  const pf = cleanEnvPath(process.env.ProgramFiles || process.env.ProgramW6432);
  const pf86 = cleanEnvPath(process.env['ProgramFiles(x86)']);
  if (pf) out.push(path.join(pf, 'WinRAR', 'Rar.exe'));
  if (pf86 && pf86.toLowerCase() !== pf.toLowerCase()) {
    out.push(path.join(pf86, 'WinRAR', 'Rar.exe'));
  }
  if (process.env.LOCALAPPDATA) {
    out.push(path.join(cleanEnvPath(process.env.LOCALAPPDATA), 'Programs', 'WinRAR', 'Rar.exe'));
  }

  // مسار الـ PATH (لو حاطط WinRAR بالمسار)
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const d = cleanEnvPath(dir);
    if (d) out.push(path.join(d, 'Rar.exe'));
  }
  return [...new Set(out.filter(Boolean).map((p) => p.toLowerCase()))].map((l) => {
    return out.find((p) => p.toLowerCase() === l);
  });
}

function regQuery(key, value) {
  return new Promise((resolve) => {
    execFile(
      systemTool('reg.exe'),
      ['query', key, '/v', value],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err) return resolve(null);
        const m = /REG_[A-Z_]+\s+(.+?)\s*$/m.exec(String(stdout));
        resolve(m ? m[1].trim() : null);
      }
    );
  });
}

/** يدوّر على Rar.exe — بيرجّع المسار أو null */
async function findRarExe(opts = {}) {
  const now = Date.now();
  const maxAge = opts.refresh ? 0 : 30000;
  if (cached.exe && now - cached.at < maxAge) return cached.exe;

  for (const p of candidatePaths()) {
    try {
      if (p && fs.existsSync(p)) {
        cached = { at: now, exe: p };
        return p;
      }
    } catch (_) {
      /* تجاهل */
    }
  }

  // الريجستري: WinRAR → exe64 / exe32 = مسار WinRAR.exe
  for (const key of ['HKLM\\SOFTWARE\\WinRAR', 'HKLM\\SOFTWARE\\WOW6432Node\\WinRAR', 'HKCU\\SOFTWARE\\WinRAR']) {
    for (const value of ['exe64', 'exe32']) {
      const exe = await regQuery(key, value);
      if (!exe) continue;
      const rar = path.join(path.dirname(normalizePath(exe)), 'Rar.exe');
      try {
        if (fs.existsSync(rar)) {
          cached = { at: now, exe: rar };
          return rar;
        }
      } catch (_) {
        /* تجاهل */
      }
    }
  }

  cached = { at: now, exe: null };
  return null;
}

/** أقصى مجلد مشترك بين مجموعة مجلدات (نفس القرص) */
function commonDir(dirs) {
  if (!dirs.length) return null;
  const roots = new Set(dirs.map((d) => path.parse(d).root.toLowerCase()));
  if (roots.size !== 1) return null;

  let parts = null;
  for (const d of dirs) {
    const parsed = path.parse(d);
    const cur = d
      .slice(parsed.root.length)
      .split(path.sep)
      .filter(Boolean);
    if (!parts) {
      parts = cur;
      continue;
    }
    let i = 0;
    while (i < parts.length && i < cur.length && parts[i].toLowerCase() === cur[i].toLowerCase()) {
      i += 1;
    }
    parts = parts.slice(0, i);
  }

  const root = path.parse(dirs[0]).root;
  if (!parts || !parts.length) return root;
  return path.join(root, ...parts);
}

function runRar(exe, args, cwd, meta = {}) {
  return new Promise((resolve, reject) => {
    const options = { windowsHide: true, maxBuffer: 4 * 1024 * 1024 };
    if (cwd) options.cwd = cwd;
    const child = execFile(exe, args, options, (err, stdout, stderr) => {
      if (meta.signal) meta.signal.removeEventListener('abort', onAbort);
      if (meta.signal && meta.signal.aborted) return reject(cancelError());
      if (!err) return resolve();
      const code = typeof err.code === 'number' ? err.code : -1;
      const detail = String(stderr || stdout || err.message || '').trim().slice(0, 600);
      const message =
        code === 1
          ? 'WinRAR خلّص بس مع تحذير — يمكن في ملف ما انضاف للأرشيف.'
          : code === 6
            ? 'WinRAR ما قدر يفتح ملف من الملفات — ممكن مفتوح ببرنامج تاني. سكّره وجرّب مرة تانية.'
            : `WinRAR ما قدر يضغط الملفات (رمز الخروج ${code}).`;
      const out = new Error(message);
      out.code = code;
      out.exitCode = code;
      out.detail = detail;
      out.stderr = detail;
      if (meta.outPath) {
        out.path = meta.outPath;
        out.drive = driveLabel(meta.outPath);
      }
      logError('rar-process', out, {
        tool: exe,
        path: meta.outPath || '',
        drive: meta.outPath ? driveLabel(meta.outPath) : '',
        exitCode: code,
        stderr: detail,
        cwd: cwd || '',
        command: formatCommand(exe, args).slice(0, 800),
      });
      reject(out);
    });
    trackChild(child);
    const onAbort = () => child.kill();
    if (meta.signal) {
      if (meta.signal.aborted) onAbort();
      else meta.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * ينشئ ملف RAR واحد من ملفات/مجلدات.
 *
 * @param {string[]} pathsInput مسارات مطلقة
 * @param {string} outPathInput مسار ملف .rar
 * @param {{onNote?: (note: string) => void}} opts
 * @returns {Promise<{files: number, bytes: number}>}
 */
async function createRar(pathsInput, outPathInput, opts = {}) {
  const paths = normalizePaths(Array.isArray(pathsInput) ? pathsInput : []);
  if (!paths.length) throw new Error('ما في ملفات للضغط');
  const outPath = normalizePath(outPathInput);
  if (!outPath) throw new Error('مسار أرشيف RAR فاضي');
  const onNote = opts.onNote || (() => {});

  const exe = await findRarExe();
  if (!exe) {
    const err = new Error(RAR_MISSING_MESSAGE);
    err.code = 'ENOENT';
    logError('rar-missing', err, {
      tool: 'Rar.exe',
      path: outPath,
      drive: driveLabel(outPath),
    });
    throw err;
  }

  const stats = [];
  for (const p of paths) {
    try {
      stats.push(await fsp.stat(p));
    } catch (err) {
      err.path = err.path || p;
      err.drive = driveLabel(p);
      logError('rar-input-missing', err, { path: p, drive: driveLabel(p), tool: exe });
      throw new Error(`الملف غير موجود: ${path.basename(p)}`);
    }
  }

  const abs = paths.map((p) => path.resolve(p));
  const dirs = abs.map((p) => path.dirname(p));
  const common = commonDir(dirs);
  const allFiles = stats.every((s) => s.isFile());

  // إذا كل المدخلات ملفات، منشيل اسم المجلد من داخل الأرشيف (زي ZIP: أسماء الملفات بس).
  // إذا في مجلدات، منحافظ على اسم المجلد ومساره النسبي (نفس سلوك ZIP).
  const flatten = allFiles ? ['-ep1'] : [];
  // بدون -r: المجلدات بتنضاف بمحتواها أصلاً، أما -r فبيدوّر على أسماء الملفات بكل المجلدات
  // الفرعية وبيضيف ملفات المستخدم ما اختارها. و -- بيحمي الأسماء اللي بتبدأ بـ "-".
  let args;
  if (common) {
    const rel = abs.map((p) => path.relative(common, p));
    args = ['a', '-idq', '-m3', '-y', ...flatten, '--', outPath, ...rel];
  } else {
    // مدخلات على أقراص مختلفة — منخلي RAR يستعمل أسماء الملفات بس
    args = ['a', '-idq', '-m3', '-y', '-ep1', '--', outPath, ...abs];
  }

  // مجلد العمل دايماً موجود على قرص الوجهة (أو المصدر لو نفس القرص) — بدون الاعتماد على cwd التطبيق
  await ensureDir(path.dirname(outPath));
  const cwd = common || path.dirname(outPath);

  throwIfCancelled(opts.signal);
  onNote('ضغط الملفات بملف RAR…');
  try {
    await runRar(exe, args, cwd, { outPath, signal: opts.signal });
    const st = await fsp.stat(outPath);
    if (!st.size) throw new Error('ملف RAR طلع فاضي');
    return { files: paths.length, bytes: st.size };
  } catch (err) {
    await fsp.unlink(outPath).catch(() => {});
    if (err && err.detail) console.error('WinRAR:', err.detail);
    throw err;
  }
}

module.exports = {
  createRar,
  findRarExe,
  RAR_MISSING_MESSAGE,
};
