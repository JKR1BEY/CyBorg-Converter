'use strict';

const sharp = require('sharp');
const fs = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { trackChild } = require('./children');
const {
  createJobTemp,
  removeJobTemp,
  logError,
  driveLabel,
  normalizePath,
} = require('../paths');

/* ------------------------------- ترميز الصور ------------------------------- */

/** sharp ما بيقرأ BMP، فمنفكّها بمحرّك الرسم المرفق (تبع صفحات PDF). التالفة بترجع متل ما هي وبتفشل عند sharp */
async function decodeBmp(buffer) {
  if (buffer.toString('latin1', 0, 2) !== 'BM') return buffer;
  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  try {
    const image = await loadImage(buffer);
    const canvas = createCanvas(image.width, image.height);
    canvas.getContext('2d').drawImage(image, 0, 0);
    return await canvas.encode('png');
  } catch (err) {
    logError('bmp-decode', err);
    return buffer;
  }
}

/** يرمّز صورة (Buffer) إلى الصيغة المطلوبة ويرجّع Buffer */
async function encodeImage(input, target, opts = {}) {
  const quality = opts.quality ?? 90;
  const inputBuffer = await decodeBmp(input);

  if (target === 'heic') {
    try {
      return await encodeHeicSharp(inputBuffer, quality);
    } catch (sharpErr) {
      let source = inputBuffer;
      if (isSpecialImage(opts.inputPath, inputBuffer)) {
        try {
          source = await decodeWithExternalTool(inputBuffer, opts.inputPath, sharpErr, opts);
        } catch (_) {
          /* نكمّل ونحاول الترميز بالأداة الخارجية */
        }
      } else {
        try {
          source = await sharp(inputBuffer, { failOn: 'none' }).rotate().png().toBuffer();
        } catch (_) {
          /* تجاهل */
        }
      }
      try {
        return await encodeWithExternalTool(source, 'heic', opts);
      } catch (_) {
        throw new Error(
          'تحويل الصور إلى HEIC يحتاج مكتبة HEIF/HEVC غير متوفرة على هذا الجهاز. ' +
            'ثبّت ImageMagick (مع دعم HEIC) أو أداة heif-enc ثم أعد المحاولة.'
        );
      }
    }
  }

  if (target === 'dng') {
    let source = inputBuffer;
    if (isSpecialImage(opts.inputPath, inputBuffer)) {
      source = await decodeWithExternalTool(inputBuffer, opts.inputPath, null, opts);
    }
    try {
      source = await sharp(source, { failOn: 'none' }).rotate().png().toBuffer();
    } catch (_) {
      /* نجرّب الأداة الخارجية على البافر الأصلي */
    }
    try {
      return await encodeWithExternalTool(source, 'dng', opts);
    } catch (_) {
      throw new Error(
        'تحويل الصور إلى DNG (RAW) يحتاج أداة خارجية تدعم LibRaw/Adobe DNG مثل ImageMagick مع LibRaw. ' +
          'ثبّتها ثم أعد المحاولة.'
      );
    }
  }

  try {
    return await encodeDirect(inputBuffer, target, { quality });
  } catch (err) {
    const ext = specialExtOf(opts.inputPath, inputBuffer);
    if (!ext) throw err;
    // يمكن أن يكون sharp قرأ الترويسة بس فشل بفك الترميز (HEIC/HEVC أو DNG خام)
    const decoded = await decodeWithExternalTool(inputBuffer, opts.inputPath, err, opts);
    return encodeDirect(decoded, target, { quality });
  }
}

async function encodeDirect(inputBuffer, target, opts = {}) {
  const quality = opts.quality ?? 90;
  // failOn:'none' عشان الملفات التالفة جزئياً ما توقف العملية
  const base = sharp(inputBuffer, { failOn: 'none', animated: false }).rotate();

  switch (target) {
    case 'png':
      return base.png({ compressionLevel: 9 }).toBuffer();
    case 'jpg':
      return base
        .flatten({ background: '#ffffff' })
        .jpeg({ quality, chromaSubsampling: '4:4:4' })
        .toBuffer();
    case 'webp':
      return base.webp({ quality, effort: 4 }).toBuffer();
    case 'avif':
      return base.avif({ quality: Math.min(quality, 65), effort: 4 }).toBuffer();
    case 'tiff':
      return base.tiff({ quality: 92 }).toBuffer();
    case 'gif':
      return base.gif().toBuffer();
    case 'bmp':
      return toBmp(base);
    default:
      throw new Error(`صيغة غير مدعومة للصور: ${target}`);
  }
}

async function encodeHeicSharp(inputBuffer, quality) {
  const base = sharp(inputBuffer, { failOn: 'none', animated: false }).rotate();
  if (typeof base.heif !== 'function') throw new Error('sharp لا يدعم ترميز HEIC');
  return base
    .heif({ compression: 'hevc', quality, effort: 4 })
    .toBuffer();
}

/* ------------------------ HEIC / DNG عبر أدوات خارجية ----------------------- */

function isHeicExt(ext) {
  return ext === 'heic' || ext === 'heif';
}

function isRegularImageBuffer(buffer) {
  if (!buffer || buffer.length < 4) return false;
  const b = buffer;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // PNG
  if (b[0] === 0xff && b[1] === 0xd8) return true; // JPEG
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return true; // GIF
  if (b[0] === 0x42 && b[1] === 0x4d) return true; // BMP
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return true;
  if (b.toString('ascii', 4, 8) === 'ftyp' && b.toString('ascii', 8, 12) === 'avif') return true;
  // TIFF عادي (مش DNG) — منتحقق إنه ما فيه بصمة DNG
  if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) {
    const head = b.subarray(0, Math.min(b.length, 65536));
    return !head.includes(Buffer.from('DNG'));
  }
  return false;
}

/** يحدّد إن كان الملف HEIC/HEIF أو DNG (من ترويسة الملف أولاً، وبعدها الامتداد) */
function specialExtOf(filePath, buffer) {
  if (buffer && buffer.length > 12) {
    if (buffer.toString('ascii', 4, 8) === 'ftyp') {
      const brand = buffer.toString('ascii', 8, 12);
      if (/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(brand)) return 'heic';
    }
    // DNG هو TIFF-based؛ نتأكد من وجود بصمة DNG قرب البداية
    if ((buffer[0] === 0x49 && buffer[1] === 0x49) || (buffer[0] === 0x4d && buffer[1] === 0x4d)) {
      const head = buffer.subarray(0, Math.min(buffer.length, 65536));
      if (head.includes(Buffer.from('DNG'))) return 'dng';
    }
  }
  const ext = path.extname(filePath || '').slice(1).toLowerCase();
  if (ext === 'heic' || ext === 'heif' || ext === 'dng') {
    // إذا البافر صورة عادية مفكوكة أصلاً (مثلاً HEIC انفكّ لـ PNG) ما نعامله كملف خاص
    if (!buffer || !buffer.length || !isRegularImageBuffer(buffer)) return ext;
  }
  return '';
}

function isSpecialImage(filePath, buffer) {
  return !!specialExtOf(filePath, buffer);
}

function runTool(command, args, timeout = 60000, meta = {}) {
  return new Promise((resolve, reject) => {
    const options = {
      windowsHide: true,
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      encoding: 'buffer',
    };
    if (meta.cwd) options.cwd = meta.cwd;
    const child = execFile(command, args, options, (err, stdout, stderr) => {
      if (err) {
        const errText = stderr ? stderr.toString() : '';
        err.stderr = errText;
        err.tool = command;
        err.exitCode = typeof err.code === 'number' ? err.code : null;
        const info = logError('image-tool', err, {
          tool: command,
          path: meta.path || '',
          drive: meta.path ? driveLabel(meta.path) : meta.drive || '',
          exitCode: err.exitCode,
          stderr: errText,
          cwd: meta.cwd || '',
        });
        err.logged = info;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });
    trackChild(child);
  });
}

/** يجهّز مجلد عمل صغير تحت مجلد المهمة المؤقت (أو ينشئ مهمة مؤقتة لحاله) */
async function withImageTemp(opts, fn) {
  let base = null;
  let ownsBase = false;
  if (opts && typeof opts.getTempDir === 'function') {
    base = normalizePath(await opts.getTempDir());
  } else if (opts && opts.tempDir) {
    base = normalizePath(opts.tempDir);
  } else {
    base = await createJobTemp('img');
    ownsBase = true;
  }
  await fs.mkdir(base, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(base, 'img-'));
  try {
    return await fn(tmp);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    if (ownsBase) await removeJobTemp(base);
  }
}

async function readIfFile(filePath) {
  try {
    const st = await fs.stat(filePath);
    if (st.isFile() && st.size > 0) return await fs.readFile(filePath);
  } catch (_) {
    /* غير موجود */
  }
  return null;
}

function getBundledFfmpeg() {
  try {
    return require('./media').getFfmpeg();
  } catch (_) {
    return null;
  }
}

function decodeSupportError(ext) {
  if (ext === 'dng') {
    return new Error(
      'قراءة ملفات DNG (RAW) تحتاج أداة تدعم LibRaw مثل dcraw أو ImageMagick — ' +
        'ثبّتها ثم أعد المحاولة (أو تأكد أن الملف غير تالف).'
    );
  }
  return new Error(
    'ما قدرنا نقرأ صورة HEIC/HEIF — الملف ممكن يكون تالف أو مشفّر. ' +
      'لو الملف سليم جرّب ثبّت heif-convert أو ImageMagick.'
  );
}

/** يفك ترميز HEIC/DNG إلى PNG (أو PPM) باستعمال أدوات متاحة على الجهاز */
async function decodeWithExternalTool(inputBuffer, inputPath, originalErr, opts = {}) {
  const ext = specialExtOf(inputPath, inputBuffer) || path.extname(inputPath || '').slice(1).toLowerCase() || 'img';
  const isHeic = isHeicExt(ext);
  const isDng = ext === 'dng';
  return withImageTemp(opts, async (tmp) => {
    const inFile = path.join(tmp, `input.${ext}`);
    const outFile = path.join(tmp, 'output.png');
    const meta = { cwd: tmp, path: inputPath, drive: driveLabel(inputPath || tmp) };

    await fs.writeFile(inFile, inputBuffer);

    // 0) فك HEIC المدمج (libheif عبر WebAssembly) — بيشتغل بدون أي أداة خارجية
    if (isHeic) {
      try {
        const heicConvert = require('heic-convert');
        const png = await heicConvert({ buffer: inputBuffer, format: 'PNG' });
        if (png && png.length) return Buffer.from(png);
      } catch (err) {
        logError('heic-wasm-decode', err, {
          path: inputPath || '',
          drive: driveLabel(inputPath || tmp),
          tool: 'heic-convert',
        });
      }
    }

    // 1) ffmpeg المرفق مع البرنامج (يدعم بعض صيغ HEIF/DNG حسب البناء)
    const ffmpeg = getBundledFfmpeg();
    if (ffmpeg) {
      try {
        await runTool(ffmpeg, [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-i', inFile, '-frames:v', '1', outFile,
        ], 60000, { ...meta, tool: 'ffmpeg' });
        const png = await readIfFile(outFile);
        if (png) return png;
      } catch (_) {
        /* غير متاح أو فشل — نكمّل */
      }
    }

    // 2) ImageMagick (مع LibRaw/DNG و HEIC إن كانت مدعومة بالبناء)
    try {
      await runTool('magick', ['-quiet', `${inFile}[0]`, outFile], 60000, { ...meta, tool: 'magick' });
      const png = await readIfFile(outFile);
      if (png) return png;
    } catch (_) {
      /* غير مثبّت أو فشل */
    }

    // 3) heif-convert لصور HEIC/HEIF
    if (isHeic) {
      try {
        await runTool('heif-convert', [inFile, outFile], 60000, { ...meta, tool: 'heif-convert' });
        const png = await readIfFile(outFile);
        if (png) return png;
      } catch (_) {
        /* غير مثبّت أو فشل */
      }
    }

    // 4) dcraw لملفات RAW/DNG (يكتب PPM على stdout)
    if (isDng) {
      try {
        const res = await runTool('dcraw', ['-c', '-w', inFile], 60000, { ...meta, tool: 'dcraw' });
        if (res && res.stdout && res.stdout.length) return res.stdout;
      } catch (_) {
        /* غير مثبّت أو فشل */
      }
      try {
        await runTool('dcraw_emu', ['-T', '-w', '-O', outFile, inFile], 60000, { ...meta, tool: 'dcraw_emu' });
        const tif = await readIfFile(outFile);
        if (tif) return tif;
      } catch (_) {
        /* غير مثبّت أو فشل */
      }
    }

    const finalErr = decodeSupportError(isDng ? 'dng' : isHeic ? 'heic' : ext);
    logError('image-decode-failed', originalErr || finalErr, {
      path: inputPath || '',
      drive: driveLabel(inputPath || tmp),
      tool: 'heif/dng-decoder',
      stderr: finalErr.message,
    });
    throw finalErr;
  });
}

/** يتأكد إن الصورة قابلة للقراءة، ويفك HEIC/DNG عبر أداة خارجية إذا لزم */
async function ensureDecodable(input, inputPath, opts = {}) {
  const inputBuffer = await decodeBmp(input);
  const special = isSpecialImage(inputPath, inputBuffer);
  try {
    if (special) {
      // metadata لحاله ممكن تنجح لبعض الملفات بينما فك البكسلات يفشل (HEVC/DNG خام)
      // فمنجرّب فك مصغّر فعلي قبل ما نعتبرها مدعومة من sharp
      await sharp(inputBuffer, { failOn: 'none' })
        .rotate()
        .resize(8, 8, { fit: 'inside' })
        .raw()
        .toBuffer();
    } else {
      await sharp(inputBuffer, { failOn: 'none' }).metadata();
    }
    return inputBuffer;
  } catch (err) {
    if (!special) return inputBuffer;
    return decodeWithExternalTool(inputBuffer, inputPath, err, opts);
  }
}

async function encodeWithExternalTool(inputBuffer, target, opts = {}) {
  return withImageTemp(opts, async (tmp) => {
    const inFile = path.join(tmp, 'input.png');
    const outFile = path.join(tmp, `output.${target}`);
    const meta = { cwd: tmp, path: tmp, drive: driveLabel(tmp) };
    await fs.writeFile(inFile, inputBuffer);

    if (target === 'heic') {
      try {
        await runTool('magick', ['-quiet', inFile, outFile], 60000, { ...meta, tool: 'magick' });
        const out = await readIfFile(outFile);
        if (out) return out;
      } catch (_) {
        /* جرّب heif-enc */
      }
      try {
        await runTool('heif-enc', [inFile, '-o', outFile, '-q', '85'], 60000, { ...meta, tool: 'heif-enc' });
        const out = await readIfFile(outFile);
        if (out) return out;
      } catch (_) {
        /* لا أداة */
      }
      throw new Error('HEIC encoder unavailable');
    }

    if (target === 'dng') {
      try {
        await runTool('magick', ['-quiet', inFile, outFile], 60000, { ...meta, tool: 'magick' });
        const out = await readIfFile(outFile);
        if (out) return out;
      } catch (_) {
        /* لا أداة */
      }
      throw new Error('DNG encoder unavailable');
    }

    throw new Error(`صيغة غير مدعومة: ${target}`);
  });
}

/** كاتب BMP بسيط (24-bit, غير مضغوط) لأن sharp ما بيدعم الإخراج لـ BMP */
async function toBmp(sharpInstance) {
  const { data, info } = await sharpInstance
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const channels = info.channels;
  const rowSize = Math.floor((24 * width + 31) / 32) * 4;
  const pixelDataSize = rowSize * height;
  const fileSize = 54 + pixelDataSize;
  const out = Buffer.alloc(fileSize);

  out.write('BM', 0, 'ascii');
  out.writeUInt32LE(fileSize, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(0, 30);
  out.writeUInt32LE(pixelDataSize, 34);
  out.writeInt32LE(2835, 38);
  out.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y += 1) {
    const srcRow = (height - 1 - y) * width * channels;
    const dstRow = 54 + y * rowSize;
    for (let x = 0; x < width; x += 1) {
      const s = srcRow + x * channels;
      const d = dstRow + x * 3;
      out[d] = data[s + 2]; // B
      out[d + 1] = data[s + 1]; // G
      out[d + 2] = data[s]; // R
    }
  }
  return out;
}

/** أبعاد الصورة النهائية (بعد تصحيح اتجاه EXIF) */
async function imageSize(inputBuffer) {
  const meta = await sharp(inputBuffer, { failOn: 'none' }).metadata();
  const swapped = meta.orientation >= 5 && meta.orientation <= 8;
  return {
    width: swapped ? meta.height : meta.width,
    height: swapped ? meta.width : meta.height,
  };
}

module.exports = {
  encodeImage,
  ensureDecodable,
  decodeWithExternalTool,
  specialExtOf,
  imageSize,
  toBmp,
};
