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

/* ----------------------------- المجلد المؤقت ------------------------------ */

function tempBases() {
  const bases = [];
  const add = (p) => {
    const n = normalizePath(stripOuterQuotes(p));
    if (!n) return;
    const key = n.toLowerCase();
    if (!bases.some((b) => b.toLowerCase() === key)) bases.push(n);
  };
  if (process.env.CONVERTER_TEMP_DIR) add(process.env.CONVERTER_TEMP_DIR);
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
  for (const key of Object.keys(extra)) {
    if (!(key in info) && extra[key] !== undefined) info[key] = extra[key];
  }
  return info;
}

function logError(context, err, extra = {}) {
  const info = errorInfo(context, err, extra);
  try {
    console.error(`[FileConverter] ${JSON.stringify(info)}`);
  } catch (_) {
    /* تجاهل */
  }
  return info;
}

async function replaceFile(from, to) {
  try {
    await fsp.rename(from, to);
    return;
  } catch (err) {
    if (!['EEXIST', 'EPERM', 'EACCES', 'EXDEV'].includes(err.code)) throw err;
  }
  // بديل آمن: نسخ فوق الهدف ثم التحقق من الحجم ثم حذف المصدر
  const src = await fsp.stat(from);
  await fsp.copyFile(from, to);
  const dst = await fsp.stat(to);
  if (!dst.isFile() || dst.size !== src.size) {
    throw new Error(`التحقق من النسخ فشل: ${to}`);
  }
  await fsp.unlink(from).catch(() => {});
}

/** يكتب ملفاً كاملاً عبر ملف مؤقت بنفس مجلد الهدف ثم يستبدل الهدف بعد التحقق */
async function writeFileAtomic(targetPath, data, options) {
  const target = normalizePath(targetPath);
  if (!target) throw new Error('مسار الحفظ فاضي');
  const dir = path.dirname(target);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = tempSibling(target);
  try {
    await fsp.writeFile(tmp, data, options);
    const expected = Buffer.isBuffer(data)
      ? data.length
      : Buffer.byteLength(String(data), (options && options.encoding) || 'utf8');
    const st = await fsp.stat(tmp);
    if (!st.isFile() || st.size !== expected) {
      throw new Error(`التحقق من الكتابة فشل (${st.size} ≠ ${expected})`);
    }
    await replaceFile(tmp, target);
    return target;
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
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

/** يثبّت ملفاً مؤقتاً أنشأته أداة خارجية على نفس القرص إلى مساره النهائي */
async function finalizeTempFile(tempPath, targetPath) {
  const from = normalizePath(tempPath);
  const target = normalizePath(targetPath);
  if (!from || !target) throw new Error('مسار الناتج فاضي');
  try {
    const st = await fsp.stat(from);
    if (!st.isFile() || st.size <= 0) throw new Error('الناتج فاضي أو غير موجود');
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await replaceFile(from, target);
    const out = await fsp.stat(target);
    if (!out.isFile() || out.size !== st.size) {
      throw new Error('التحقق من الناتج فشل بعد النقل');
    }
    return target;
  } catch (err) {
    await fsp.unlink(from).catch(() => {});
    throw enrichError(err, target);
  }
}

module.exports = {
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
