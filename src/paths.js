'use strict';

/**
 * مساعدات المسارات والعمليات على ويندوز:
 * - تطبيع واقتباس المسارات (مسافات، حروف عربية، UNC، مسارات طويلة).
 * - تحديد القرص والمجلد المؤقت الديناميكي (LocalAppData) بدل أي مسار ثابت على C:.
 * - كتابة ذرّية على قرص الوجهة (ملف مؤقت بنفس المجلد ثم إعادة تسمية/نسخ مع تحقق).
 * - سجل أخطاء منظّم يتضمّن المسار والقرص والاستثناء ورمز الخروج.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { testEnv } = require('./testenv');

/* ------------------------------- المسارات -------------------------------- */

function stripOuterQuotes(value) {
  let s = String(value == null ? '' : value).replace(/^\uFEFF/, '').trim();
  // علامات الاقتباس المزدوجة فقط (الاسم على ويندوز ما بيقدر يحتوي ")
  while (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** تطبيع مسار ملف/مجلد: إزالة الاقتباس، بادئة \\?\، وتحويله لمسار مطلق */
function normalizePath(value) {
  let s = stripOuterQuotes(value);
  if (!s) return '';
  if (/^\\\\\?\\UNC\\/i.test(s)) s = '\\\\' + s.slice(8);
  else if (/^\\\\\?\\/i.test(s)) s = s.slice(4);
  // "D:" لحالها معناها عند ويندوز "المجلد الحالي على D" — المستخدم بيقصد جذر القرص
  if (/^[a-z]:$/i.test(s)) s += '\\';
  // مسارات ويندوز تقبل / و \ — path.resolve بيوحّدهم
  return path.resolve(s);
}

/** تطبيع قائمة مسارات وإزالة التكرار (ويندوز ما بيفرّق بحالة الأحرف) */
function normalizePaths(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item !== 'string') continue;
    const p = normalizePath(item);
    if (!p) continue;
    const key = p.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** جذر القرص مثل C:\ أو D:\ أو \\server\share\ */
function driveRoot(value) {
  const p = normalizePath(value);
  if (!p) return '';
  const root = path.parse(p).root || '';
  return root;
}

/** اسم القرص للعرض والسجل: C: أو D: أو UNC */
function driveLabel(value) {
  const root = driveRoot(value);
  if (!root) return '';
  if (/^[a-z]:\\$/i.test(root)) return root.slice(0, 2).toUpperCase();
  return root;
}

function sameDrive(a, b) {
  const ra = driveRoot(a).toLowerCase();
  const rb = driveRoot(b).toLowerCase();
  return !!ra && ra === rb;
}

/** اقتباس وسيط لسطر أوامر ويندوز (للعرض/السجل أو أي أداة تستقبل سطراً) */
function quoteWindowsArg(arg) {
  const s = String(arg == null ? '' : arg);
  if (s && !/[\s"&|<>^()%!]/.test(s)) return s;
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/** اقتباس نص داخل سكربت PowerShell بعلامة ' */
function psQuote(value) {
  return "'" + String(value == null ? '' : value).replace(/'/g, "''") + "'";
}

function formatCommand(command, args) {
  return [command, ...(args || [])].map(quoteWindowsArg).join(' ');
}

/**
 * أداة ويندوز بمسارها الكامل. الاسم لحاله بيندوّر عليه بمجلد العمل أولاً،
 * فملف مزوّر اسمه powershell.exe جنب نسخة Portable كان رح يشتغل بدالها.
 */
function systemTool(name) {
  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  return path.join(system32, ...(name === 'powershell.exe' ? ['WindowsPowerShell', 'v1.0'] : []), name);
}

/* ----------------------------- المجلد المؤقت ------------------------------ */

function tempBases() {
  const bases = [];
  const add = (p) => {
    const n = normalizePath(stripOuterQuotes(p));
    if (!n) return;
    const key = n.toLowerCase();
    if (!bases.some((b) => b.toLowerCase() === key)) bases.push(n);
  };
  if (testEnv.CONVERTER_TEMP_DIR) add(testEnv.CONVERTER_TEMP_DIR);
  if (process.env.LOCALAPPDATA) add(path.join(stripOuterQuotes(process.env.LOCALAPPDATA), 'FileConverter', 'Temp'));
  try {
    add(path.join(os.homedir(), 'AppData', 'Local', 'FileConverter', 'Temp'));
  } catch (_) {
    /* تجاهل */
  }
  add(path.join(os.tmpdir(), 'FileConverter', 'Temp'));
  return bases;
}

/** ينشئ مجلداً مؤقتاً خاصاً بمهمة واحدة تحت LocalAppData (مع بدائل آمنة) */
async function createJobTemp(prefix = 'job') {
  const safePrefix = String(prefix || 'job').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'job';
  let lastErr = null;
  for (const base of tempBases()) {
    try {
      await fsp.mkdir(base, { recursive: true });
      const dir = await fsp.mkdtemp(path.join(base, `${safePrefix}-`));
      return dir;
    } catch (err) {
      lastErr = enrichError(err, base);
    }
  }
  if (lastErr) throw lastErr;
  throw new Error('ما قدرنا نجهّز مجلداً مؤقتاً للعملية');
}

async function removeJobTemp(dir) {
  if (!dir) return;
  const target = normalizePath(dir);
  if (!target) return;
  // حماية: ما نمسح إلا مجلد جوّا أحد المجلدات المؤقتة المسموحة
  const bases = tempBases().map((b) => b.toLowerCase());
  const t = target.toLowerCase();
  const allowed = bases.some((b) => t.startsWith(b + path.sep));
  if (!allowed) return;
  await fsp.rm(target, { recursive: true, force: true }).catch(() => {});
}

/** مسار شقيق مؤقت على نفس قرص/مجلد الهدف (قصير عشان ما يتجاوز حد اسم الملف على ويندوز) */
function tempSibling(targetPath) {
  const abs = normalizePath(targetPath);
  if (!abs) throw new Error('مسار الهدف فاضي');
  const dir = path.dirname(abs);
  const ext = path.extname(abs);
  const token = `${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  return path.join(dir, `.fctmp-${token}${ext}`);
}

/* ---------------------------- الكتابة الآمنة ----------------------------- */

function enrichError(err, targetPath, extra = {}) {
  const e = err instanceof Error ? err : new Error(String(err || 'خطأ غير معروف'));
  if (targetPath) {
    if (!e.path) e.path = normalizePath(targetPath);
    if (!e.drive) e.drive = driveLabel(e.path);
  }
  for (const key of Object.keys(extra)) {
    if (e[key] === undefined) e[key] = extra[key];
  }
  return e;
}

function errorInfo(context, err, extra = {}) {
  const e = err || {};
  const rawPath = extra.path || e.path || '';
  const p = rawPath ? normalizePath(rawPath) : '';
  const numericCode = typeof e.code === 'number' ? e.code : '';
  const exitCode =
    extra.exitCode !== undefined && extra.exitCode !== null && extra.exitCode !== ''
      ? extra.exitCode
      : numericCode;
  const info = {
    t: new Date().toISOString(),
    context,
    message: String(e.message || e || 'خطأ غير معروف'),
    name: e.name || 'Error',
    code: e.code !== undefined && e.code !== null ? e.code : '',
    errno: e.errno !== undefined && e.errno !== null ? e.errno : '',
    syscall: e.syscall || '',
    path: p,
    drive: extra.drive || (p ? driveLabel(p) : ''),
    exitCode,
    tool: extra.tool || '',
    stderr: extra.stderr ? String(extra.stderr).trim().slice(-800) : '',
  };
  // الخطأ الأصلي ورا الرسالة العربية
  if (e.cause) {
    const c = e.cause;
    info.cause = { code: c.code || '', syscall: c.syscall || '', message: String(c.message || c), path: c.path || '', dest: c.dest || '' };
  }
  for (const key of Object.keys(extra)) {
    if (!(key in info) && extra[key] !== undefined) info[key] = extra[key];
  }
  return info;
}

let logSink = null;

/** main بيوصل السجل الدائم هون، حتى أخطاء المحرّك والتنزيل ما تضيع مع الـ console */
function setLogSink(fn) {
  logSink = fn;
}

function logError(context, err, extra = {}) {
  const info = errorInfo(context, err, extra);
  if (logSink) logSink(info);
  try {
    console.error(`[FileConverter] ${JSON.stringify(info)}`);
  } catch (_) {
    /* تجاهل */
  }
  return info;
}

/**
 * يتأكد إن المجلد موجود.
 * mkdir على جذر قرص (D:\) بيرجع EPERM على ويندوز حتى مع recursive وحتى لو الكتابة مسموحة،
 * فمنفحص الوجود أول وما منستدعي mkdir إلا لمجلد ناقص.
 */
async function ensureDir(dirPath) {
  const dir = normalizePath(dirPath);
  try {
    if ((await fsp.stat(dir)).isDirectory()) return dir;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    await fsp.mkdir(dir, { recursive: true });
    return dir;
  }
  throw Object.assign(new Error(`ENOTDIR: not a directory, mkdir '${dir}'`), { code: 'ENOTDIR', syscall: 'mkdir', path: dir });
}

const DENIED_CODES = ['EPERM', 'EACCES', 'EROFS'];

/** تجربة كتابة حقيقية: بترمي الخطأ الأصلي إذا ما قدرنا نعمل ملف بالمجلد */
async function assertWritable(dirPath) {
  const probe = tempSibling(path.join(normalizePath(dirPath), 'probe.tmp'));
  const handle = await fsp.open(probe, 'wx');
  await handle.close();
  await fsp.unlink(probe).catch(() => {});
}

/**
 * هل المشكلة فعلاً صلاحية كتابة بالمجلد؟
 * EPERM/EACCES على ويندوز بيطلعوا كمان لملف مفتوح ببرنامج تاني أو لاسم مجلد، فما منحكم من الكود لحاله.
 */
async function isWriteDenied(err, dirPath) {
  if (!err || !DENIED_CODES.includes(err.code)) return false;
  let dir = normalizePath(dirPath);
  for (;;) {
    try {
      await assertWritable(dir);
      return false;
    } catch (probeErr) {
      if (probeErr.code !== 'ENOENT') return DENIED_CODES.includes(probeErr.code);
      // المجلد نفسه ما انعمل — منفحص أقرب مجلد موجود فوقه
      const parent = path.dirname(dir);
      if (parent === dir) return false;
      dir = parent;
    }
  }
}

/** "الوصول المتحكم به للمجلدات" بويندوز شغّال؟ (بيمنع البرامج غير المسموحة حتى لو الصلاحيات سليمة) */
function controlledFolderAccess() {
  const key = 'HKLM\\SOFTWARE\\Microsoft\\Windows Defender\\Windows Defender Exploit Guard\\Controlled Folder Access';
  return new Promise((resolve) => {
    execFile(systemTool('reg.exe'), ['query', key, '/v', 'EnableControlledFolderAccess'], { windowsHide: true, timeout: 5000 }, (err, stdout) =>
      resolve(!err && /REG_DWORD\s+0x1\b/i.test(stdout))
    );
  });
}

/** رسالة منع الكتابة، وبتذكر حماية ويندوز بس إذا كانت شغّالة فعلاً */
async function deniedMessage(where, protectedFolders = controlledFolderAccess) {
  const base = `ما عندنا صلاحية نكتب في ${where} — اختر مجلداً ثاني.`;
  if (!(await protectedFolders())) return base;
  return `${base} حماية المجلدات بويندوز (Controlled folder access) شغّالة وممكن تكون السبب: اسمح للبرنامج من أمان ويندوز.`;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** نسخ لملف مؤقت جنب الهدف + تحقق من اكتماله، حتى ما يطلع ملف ناقص بالاسم النهائي */
async function copyVerified(from, to) {
  const src = await fsp.stat(from);
  const tmp = tempSibling(to);
  try {
    await fsp.copyFile(from, tmp);
    const handle = await fsp.open(tmp, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    const dst = await fsp.stat(tmp);
    if (dst.size !== src.size) throw new Error(`التحقق من النسخ فشل (${dst.size} ≠ ${src.size}): ${to}`);
    await renameWithRetry(tmp, to);
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
}

/** مضاد الفيروسات أو معاينة الملف أحياناً بيمسكوا الملف للحظة */
async function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await wait(60 * (attempt + 1));
    }
  }
}

async function replaceFile(from, to) {
  try {
    await renameWithRetry(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    // قرصين مختلفين: نسخ + تحقق، وبعدها بس منحذف المصدر
    await copyVerified(from, to);
    await fsp.unlink(from).catch(() => {});
  }
}

/**
 * متل replaceFile، بس ما بتكتب فوق ملف موجود: بتاخد الاسم الفاضي التالي وبترجّعه.
 * uniquePath بتختار الاسم قبل التحويل، وممكن ينعمل ملف فيه لحد ما يخلص. فمنحجز الاسم (wx) وقت النقل نفسه.
 */
async function moveToFreeName(from, to) {
  const { dir, name, ext } = path.parse(to);
  let target = to;
  for (let n = 1; ; n += 1) {
    try {
      await (await fsp.open(target, 'wx')).close();
      break;
    } catch (err) {
      const taken = err.code === 'EEXIST' || (await fsp.lstat(target).then(() => true, () => false)); // مجلد بنفس الاسم بيرجّع EISDIR أو EPERM
      if (!taken || n > 9999) throw err;
      target = path.join(dir, `${name} (${n})${ext}`);
    }
  }
  try {
    await replaceFile(from, target);
  } catch (err) {
    await fsp.unlink(target).catch(() => {});
    throw err;
  }
  return target;
}

/**
 * يكتب ملفاً كاملاً عبر ملف مؤقت بنفس مجلد الهدف ثم يستبدل الهدف بعد التحقق.
 * keepExisting: إذا الاسم مأخوذ بياخد اسم تاني بدل الاستبدال. الراجع هو المسار الفعلي
 */
async function writeFileAtomic(targetPath, data, { keepExisting = false, ...options } = {}) {
  const target = normalizePath(targetPath);
  if (!target) throw new Error('مسار الحفظ فاضي');
  const dir = path.dirname(target);
  await ensureDir(dir);
  const tmp = tempSibling(target);
  try {
    await fsp.writeFile(tmp, data, options);
    const expected = Buffer.isBuffer(data)
      ? data.length
      : Buffer.byteLength(String(data), options.encoding || 'utf8');
    const st = await fsp.stat(tmp);
    if (!st.isFile() || st.size !== expected) {
      throw new Error(`التحقق من الكتابة فشل (${st.size} ≠ ${expected})`);
    }
    if (keepExisting) return await moveToFreeName(tmp, target);
    await replaceFile(tmp, target);
    return target;
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    err.writeDenied = await isWriteDenied(err, dir);
    throw enrichError(err, target);
  }
}

/**
 * نفس الفكرة بشكل متزامن لملفات الإعدادات الصغيرة:
 * انقطاع الكهرباء بنص الكتابة ما بيخرّب النسخة القديمة.
 */
function writeFileAtomicSync(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { flush: true });
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(tmp, targetPath);
        return;
      } catch (err) {
        // مضاد الفيروسات أحياناً بيمسك الملف للحظة
        if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
      }
    }
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** يثبّت ملفاً مؤقتاً أنشأته أداة خارجية على نفس القرص إلى مساره النهائي. keepExisting متل writeFileAtomic */
async function finalizeTempFile(tempPath, targetPath, { keepExisting = false } = {}) {
  const from = normalizePath(tempPath);
  let target = normalizePath(targetPath);
  if (!from || !target) throw new Error('مسار الناتج فاضي');
  try {
    const st = await fsp.stat(from);
    if (!st.isFile() || st.size <= 0) throw new Error('الناتج فاضي أو غير موجود');
    await ensureDir(path.dirname(target));
    if (keepExisting) target = await moveToFreeName(from, target);
    else await replaceFile(from, target);
    const out = await fsp.stat(target);
    if (!out.isFile() || out.size !== st.size) {
      throw new Error('التحقق من الناتج فشل بعد النقل');
    }
    return target;
  } catch (err) {
    await fsp.unlink(from).catch(() => {});
    err.writeDenied = await isWriteDenied(err, path.dirname(target));
    throw enrichError(err, target);
  }
}

module.exports = {
  systemTool,
  ensureDir,
  assertWritable,
  isWriteDenied,
  deniedMessage,
  setLogSink,
  normalizePath,
  normalizePaths,
  driveRoot,
  driveLabel,
  sameDrive,
  quoteWindowsArg,
  psQuote,
  formatCommand,
  tempBases,
  createJobTemp,
  removeJobTemp,
  tempSibling,
  enrichError,
  errorInfo,
  logError,
  writeFileAtomic,
  writeFileAtomicSync,
  finalizeTempFile,
};
