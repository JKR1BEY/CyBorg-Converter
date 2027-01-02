'use strict';

/**
 * صيغ ناتجها بدّه أداة مش مرفقة مع البرنامج: HEIC و DNG (ImageMagick أو heif-enc) و RAR (WinRAR).
 * طول ما أداتها مش موجودة ما منعرضها. اختيار المستخدم وترتيبه إلها بيضلوا محفوظين وبيرجعوا معها.
 */

const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { findRarExe } = require('./engine/rar');
const { createJobTemp, removeJobTemp } = require('./paths');
const { testEnv } = require('./testenv');

const TOOL_FORMATS = ['heic', 'dng', 'rar'];
const REFRESH_MS = 60 * 1000;
/** مربع 64×64 للتجربة */
const SAMPLE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAT0lEQVRo3u3PQQkAAAgEsItkJKMazQi+hcEKLNXzWgQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQELgvgzAE8nM5tvgAAAABJRU5ErkJggg==',
  'base64'
);

/** مكان البرنامج بالـ PATH، أو null */
async function onPath(name) {
  for (const entry of String(process.env.PATH || '').split(path.delimiter)) {
    const dir = entry.trim().replace(/^"+|"+$/g, '');
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    if (await fsp.stat(file).then((st) => st.isFile(), () => false)) return file;
  }
  return null;
}

/** ImageMagick بيكتب أحياناً PNG باسم الصيغة اللي ما بيعرفها، فمنتأكد من المحتوى نفسه */
function isReally(format, data) {
  if (format === 'heic') return data.length > 12 && data.toString('latin1', 4, 8) === 'ftyp';
  // DNG هو TIFF فيه وسم DNGVersion (0xC612)
  const head = data.toString('latin1', 0, 4);
  if (head === 'II*\0') return data.includes(Buffer.from([0x12, 0xc6]));
  return head === 'MM\0*' && data.includes(Buffer.from([0xc6, 0x12]));
}

/** وجود الأداة ما بيكفي: كتير نسخ ImageMagick بتقرا HEIC و DNG بس ما بتكتبهم. فمنجرّب عنجد */
async function canEncode(exe, format) {
  let dir = null;
  try {
    dir = await createJobTemp('probe');
    const input = path.join(dir, 'in.png');
    const output = path.join(dir, `out.${format}`);
    await fsp.writeFile(input, SAMPLE);
    const args = path.basename(exe).toLowerCase() === 'heif-enc.exe' ? [input, '-o', output] : ['-quiet', input, output];
    await new Promise((resolve, reject) => {
      execFile(exe, args, { cwd: dir, windowsHide: true, timeout: 20000 }, (err) => (err ? reject(err) : resolve()));
    });
    return isReally(format, await fsp.readFile(output));
  } catch (_) {
    return false;
  } finally {
    await removeJobTemp(dir);
  }
}

function createToolFormats({ onChange = () => {}, findRar = findRarExe, find = onPath, encode = canEncode } = {}) {
  const fixed = testEnv.CONVERTER_TOOL_FORMATS === undefined ? null : testEnv.CONVERTER_TOOL_FORMATS.split(',');
  const tried = new Map(); // التجربة مرة وحدة لكل أداة
  let available = new Set(fixed || []); // لحد ما يخلص أول فحص: مخفية
  let running = null;
  let lastAt = 0;

  async function encodes(tool, format) {
    const exe = await find(tool);
    if (!exe) return false;
    const key = `${exe.toLowerCase()}|${format}`;
    if (!tried.has(key)) tried.set(key, await encode(exe, format));
    return tried.get(key);
  }

  async function check() {
    const [heic, dng, rar] = await Promise.all([
      encodes('magick.exe', 'heic').then((ok) => ok || encodes('heif-enc.exe', 'heic')),
      encodes('magick.exe', 'dng'),
      findRar().then(Boolean),
    ].map((p) => p.catch(() => false)));
    const next = new Set(Object.entries({ heic, dng, rar }).filter(([, ok]) => ok).map(([id]) => id));
    const changed = next.size !== available.size || [...next].some((id) => !available.has(id));
    available = next;
    lastAt = Date.now();
    if (changed) onChange([...next]);
  }

  /** فحص جديد، أو الشغّال هلق */
  function refresh() {
    if (fixed) return Promise.resolve();
    if (!running) running = check().finally(() => (running = null));
    return running;
  }

  return {
    hidden: () => TOOL_FORMATS.filter((id) => !available.has(id)),
    refresh,
    /** بالخلفية، ومش أكتر من مرة بالدقيقة */
    refreshIfOld: () => {
      if (Date.now() - lastAt > REFRESH_MS) refresh();
    },
  };
}

module.exports = { createToolFormats, canEncode, TOOL_FORMATS };
