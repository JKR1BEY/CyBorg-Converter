'use strict';

/** ضغط الملفات والمجلدات بملف ZIP واحد — بيكتب على القرص أول بأول (بدون برامج خارجية). */

const fs = require('fs/promises');
const path = require('path');
const { ZipWriter, fileChunks } = require('./zipwriter');
const { throwIfCancelled } = require('./cancel');

/** صيغ مضغوطة أصلاً — تخزينها بدون ضغط أسرع بكتير */
const STORE_EXT = new Set([
  'jpg', 'jpeg', 'jpe', 'jfif', 'png', 'webp', 'avif', 'gif', 'heic', 'heif', 'dng',
  'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma',
  'mp4', 'm4v', 'mkv', 'mov', 'avi', 'wmv', 'flv', 'webm', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', '3gp', 'ogv',
  'zip', '7z', 'rar', 'gz', 'bz2', 'xz', 'zst',
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp',
]);

/** حد أمان لفك RAR بالذاكرة (الأرشيفات الضخمة بتاكل رام كتير) */
const MAX_RAR_UNPACKED = 1.5 * 1024 * 1024 * 1024;

const RAR_BAD_MESSAGE = 'ملف RAR تالف أو غير مدعوم — جرّب تفكّه ببرنامج WinRAR.';
const RAR_PASSWORD_MESSAGE = 'ملف RAR محمي بكلمة سر — البرنامج ما بيفتح الأرشيفات المحمية.';
const RAR_BIG_MESSAGE =
  'أرشيف RAR كبير كتير لفكّه بهذه الطريقة — فكّه ببرنامج WinRAR مباشرة.';

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : '';
}

/** تنظيف اسم الملف جوّا الأرشيف: بلا مسار مطلق وبلا .. */
function safeEntry(name) {
  return String(name)
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/');
}

function uniqueEntry(name, used) {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const ext = path.posix.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  let i = 2;
  let candidate = `${base} (${i})${ext}`;
  while (used.has(candidate)) {
    i += 1;
    candidate = `${base} (${i})${ext}`;
  }
  used.add(candidate);
  return candidate;
}

/** المسار الحقيقي ورا الروابط. بعض الأقراص الوهمية والشبكة ما بتعطيه */
const realDir = async (dir) => (await fs.realpath(dir).catch(() => path.resolve(dir))).toLowerCase();

/**
 * كل الملفات والمجلدات تحت root، بالترتيب، بدون الملف الناتج نفسه.
 * الروابط (junction و symlink) بتدخل بمحتواها. inside: المجلدات اللي فوق، حتى رابط لواحد منها ما يعمل حلقة
 */
async function listDir(root, prefix, plan, ctx, inside = []) {
  const real = await realDir(root);
  if (inside.includes(real)) return;
  const st = await fs.stat(root);
  plan.push({ dir: true, name: prefix, date: st.mtime });
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    throwIfCancelled(ctx.signal);
    const abs = path.join(root, entry.name);
    // إذا الحفظ جوّا نفس المجلد، الأرشيف ما لازم يضغط حاله
    if (path.join(real, entry.name).toLowerCase() === ctx.skip) continue;
    const name = `${prefix}${entry.name}`;
    let kind = entry;
    if (!entry.isDirectory() && !entry.isFile()) {
      kind = await fs.stat(abs).catch((err) => {
        if (err.code === 'ENOENT' || err.code === 'ELOOP') return null; // رابط لشي انحذف
        throw err;
      });
      if (!kind) continue;
    }
    if (kind.isDirectory()) await listDir(abs, `${name}/`, plan, ctx, [...inside, real]);
    else if (kind.isFile()) await listFile(abs, name, plan);
  }
}

async function listFile(abs, name, plan) {
  const st = await fs.stat(abs);
  plan.push({ abs, name, date: st.mtime, size: st.size });
}

/**
 * فك ملف RAR وإضافة محتوياته لملف ZIP (بدون WinRAR — مكتبة unrar مدمجة).
 * المحتويات بتنحط جوّا مجلد باسم الأرشيف.
 */
async function addRar(absPath, addBuffer) {
  let createExtractorFromData;
  try {
    ({ createExtractorFromData } = require('node-unrar-js'));
  } catch (_) {
    throw new Error('محرّك فك RAR غير مثبّت — أعد تثبيت البرنامج.');
  }

  const buf = await fs.readFile(absPath);
  const data = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  let extractor;
  try {
    extractor = await createExtractorFromData({ data });
  } catch (_) {
    throw new Error(RAR_BAD_MESSAGE);
  }

  let headers = [];
  let headerEncrypted = false;
  try {
    const list = extractor.getFileList();
    headers = [...list.fileHeaders];
    headerEncrypted = !!(list.arcHeader && list.arcHeader.flags && list.arcHeader.flags.headerEncrypted);
  } catch (_) {
    throw new Error(RAR_BAD_MESSAGE);
  }

  if (headerEncrypted || headers.some((h) => h.flags && h.flags.encrypted)) {
    throw new Error(RAR_PASSWORD_MESSAGE);
  }

  const total = headers.reduce((n, h) => n + (Number(h.unpSize) || 0), 0);
  if (total > MAX_RAR_UNPACKED) throw new Error(RAR_BIG_MESSAGE);

  const rootName = path.basename(absPath, path.extname(absPath)) || 'أرشيف';
  try {
    const res = extractor.extract();
    for (const file of res.files) {
      const header = file && file.fileHeader;
      if (!header) continue;
      if (header.flags && header.flags.directory) continue;
      if (!file.extraction) continue;
      const entry = safeEntry(header.name);
      if (!entry) continue;
      const when = header.time ? new Date(header.time) : null;
      await addBuffer(
        `${rootName}/${entry}`,
        Buffer.from(file.extraction),
        when && !isNaN(when.getTime()) ? when : new Date()
      );
    }
  } catch (err) {
    // إلغاء أو خطأ قرص — مش مشكلة بالأرشيف
    if (err && (err.cancelled || err.syscall)) throw err;
    if (/password|şifre|encrypt/i.test(String((err && err.message) || err))) {
      throw new Error(RAR_PASSWORD_MESSAGE);
    }
    throw new Error(RAR_BAD_MESSAGE);
  }
}

/**
 * @param {string[]} paths ملفات أو مجلدات (.rar بينفك تلقائياً)
 * @param {string} outPath
 * @param {{onFile?: (name: string, count: number, percent: number) => void, signal?: AbortSignal}} opts
 * @returns {Promise<{files: number, bytes: number}>}
 */
async function zipPaths(paths, outPath, opts = {}) {
  const { signal } = opts;
  const onFile = opts.onFile || (() => {});
  const plan = [];
  const skip = path.join(await realDir(path.dirname(outPath)), path.basename(outPath)).toLowerCase();
  for (const p of paths) {
    const st = await fs.stat(p);
    if (st.isDirectory()) {
      await listDir(p, `${path.basename(p) || 'مجلد'}/`, plan, { signal, skip });
    } else if (extOf(p) === 'rar') {
      plan.push({ rar: p, size: st.size });
    } else {
      await listFile(p, path.basename(p), plan);
    }
  }
  if (!plan.length) throw new Error('ما في ملفات للضغط');

  const total = plan.reduce((n, item) => n + (item.size || 0), 0);
  const used = new Set();
  let files = 0;
  let read = 0;
  let current = '';
  const progress = () => onFile(current, files, total > 0 ? Math.min(99, (read / total) * 100) : 0);

  const writer = await ZipWriter.create(outPath, { signal });
  try {
    const add = async (name, source, { date, size, onBytes }) => {
      current = uniqueEntry(safeEntry(name), used);
      files += 1;
      progress();
      await writer.addStream(current, source, {
        date,
        sizeHint: size,
        store: STORE_EXT.has(extOf(current)),
        onBytes,
      });
    };

    for (const item of plan) {
      throwIfCancelled(signal);
      if (item.dir) {
        const name = safeEntry(item.name);
        if (!used.has(`${name}/`)) {
          used.add(`${name}/`);
          await writer.addDirectory(name, item.date);
        }
      } else if (item.rar) {
        await addRar(item.rar, (name, data, date) => add(name, [data], { date, size: data.length }));
        read += item.size;
        progress();
      } else {
        await add(item.name, fileChunks(item.abs), {
          date: item.date,
          size: item.size,
          onBytes: (n) => {
            read += n;
            progress();
          },
        });
      }
    }
    return { files, bytes: await writer.finish() };
  } finally {
    await writer.close();
  }
}

module.exports = {
  zipPaths,
  RAR_BAD_MESSAGE,
  RAR_PASSWORD_MESSAGE,
  RAR_BIG_MESSAGE,
};
