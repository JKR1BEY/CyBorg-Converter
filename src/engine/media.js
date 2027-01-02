'use strict';

/** فيديو/صوت ← MP3 أو WAV عبر ffmpeg المرفق مع البرنامج. */

const path = require('path');
const { spawn } = require('child_process');
const {
  normalizePath,
  driveLabel,
  logError,
  formatCommand,
  ensureDir,
} = require('../paths');
const { trackChild } = require('./children');
const { cancelError, throwIfCancelled } = require('./cancel');

let ffmpegPath;
function getFfmpeg() {
  if (ffmpegPath === undefined) {
    try {
      ffmpegPath = require('ffmpeg-static');
    } catch (_) {
      ffmpegPath = null;
    }
  }
  if (!ffmpegPath) throw new Error('محرّك الصوت (ffmpeg) غير موجود');
  return ffmpegPath;
}

function runFfmpeg(args, meta = {}) {
  return new Promise((resolve, reject) => {
    let err = '';
    let child;
    const exe = getFfmpeg();
    const options = { windowsHide: true };
    if (meta.cwd) options.cwd = meta.cwd;
    try {
      child = trackChild(spawn(exe, args, options));
    } catch (e) {
      logError('ffmpeg-spawn', e, {
        tool: exe,
        path: meta.path || '',
        drive: meta.path ? driveLabel(meta.path) : '',
        cwd: meta.cwd || '',
      });
      reject(e);
      return;
    }
    const onAbort = () => child.kill();
    if (meta.signal) {
      if (meta.signal.aborted) onAbort();
      else meta.signal.addEventListener('abort', onAbort, { once: true });
      child.once('close', () => meta.signal.removeEventListener('abort', onAbort));
    }
    if (typeof meta.onTime === 'function') {
      // -progress pipe:1 → سطور out_time_us=<ميكروثانية>
      child.stdout.on('data', (d) => {
        const all = [...String(d).matchAll(/out_time_us=(\d+)/g)];
        if (all.length) meta.onTime(Number(all[all.length - 1][1]) / 1e6);
      });
    } else {
      child.stdout.resume();
    }
    child.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 8000) err = err.slice(-8000);
    });
    child.on('error', (e) => {
      logError('ffmpeg-process', e, {
        tool: exe,
        path: meta.path || '',
        drive: meta.path ? driveLabel(meta.path) : '',
        stderr: err,
        cwd: meta.cwd || '',
        command: formatCommand(exe, args).slice(0, 800),
      });
      reject(e);
    });
    child.on('close', (code) => {
      if (meta.signal && meta.signal.aborted) {
        reject(cancelError());
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      const error = new Error(cleanFfmpegError(err, code));
      error.exitCode = code;
      error.code = code;
      error.stderr = err;
      if (meta.path) {
        error.path = meta.path;
        error.drive = driveLabel(meta.path);
      }
      logError('ffmpeg-failed', error, {
        tool: exe,
        path: meta.path || '',
        drive: meta.path ? driveLabel(meta.path) : '',
        exitCode: code,
        stderr: err,
        cwd: meta.cwd || '',
        command: formatCommand(exe, args).slice(0, 800),
      });
      reject(error);
    });
  });
}

function cleanFfmpegError(stderr, code) {
  const lines = String(stderr || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const last = lines.length ? lines[lines.length - 1] : '';
  if (/matches no streams|does not contain any stream|Output file .* does not contain/i.test(stderr)) {
    return 'الملف ما بيحتوي صوت';
  }
  if (/Invalid data found|moov atom not found|could not find codec/i.test(stderr)) {
    return 'الملف تالف أو غير مدعوم';
  }
  if (/No space left/i.test(stderr)) return 'ما في مساحة كافية على القرص'; // index.js بيعرفها من النص
  return last || `فشل تحويل الصوت (رمز ${code})`;
}

function durationIn(text) {
  const time = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  return time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : 0;
}

/**
 * لقطة من فيديو على الإنترنت ومدته بدون ما ينزل. env لازم يكون فيها http_proxy (وسيط فحص العناوين).
 * @returns {Promise<{ image: Buffer, duration: number }>} image فاضية = ما قدرنا
 */
function snapshot(url, { env, headers = {}, signal }) {
  const args = [
    '-hide_banner', '-nostdin', '-protocol_whitelist', 'http,https,httpproxy,tcp,tls,crypto', '-rw_timeout', '10000000',
    '-headers', Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join(''),
    '-ss', '1', '-i', url, '-frames:v', '1', '-vf', 'scale=320:-2', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
  ];
  return new Promise((resolve) => {
    const chunks = [];
    let text = '';
    const child = trackChild(spawn(getFfmpeg(), args, { windowsHide: true, env, timeout: 20000, signal, killSignal: 'SIGKILL' }));
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => {
      if (text.length < 64000) text += d.toString();
    });
    child.on('error', () => {}); // close بتيجي بعدها
    child.on('close', () => resolve({ image: Buffer.concat(chunks), duration: Math.round(durationIn(text)) }));
  });
}

/** مدة الملف (0 = غير معروفة)، نوع الحاوية، وترميز أول فيديو وأول صوت ('' = ما في) */
function mediaInfo(input, signal) {
  return new Promise((resolve) => {
    let text = '';
    let child;
    const none = { duration: 0, container: '', video: '', audio: '' };
    try {
      child = trackChild(spawn(getFfmpeg(), ['-hide_banner', '-nostdin', '-i', input], { windowsHide: true, timeout: 15000 }));
    } catch (_) {
      resolve(none);
      return;
    }
    const onAbort = () => child.kill();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.resume();
    child.stderr.on('data', (d) => {
      if (text.length < 64000) text += d.toString();
    });
    child.on('error', () => resolve(none));
    child.on('close', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      const first = (re) => (re.exec(text) || ['', ''])[1];
      resolve({
        duration: durationIn(text),
        container: first(/^Input #0, (.+), from /m),
        // غلاف الصوت (صورة) بيبين كـ Video مع attached pic، ومش فيديو
        video: first(/^\s*Stream #0:\d+.*?: Video: (\w+)(?!.*attached pic)/m),
        audio: first(/^\s*Stream #0:\d+.*?: Audio: (\w+)/m),
      });
    });
  });
}

/**
 * @param {string} inputPath
 * @param {'mp3'|'wav'} target
 * @param {string} outPath مسار مؤقت على نفس قرص/مجلد الوجهة النهائي
 * @param {{signal?: AbortSignal, onPercent?: (p: number) => void}} opts
 */
async function mediaToAudio(inputPath, target, outPath, { signal, onPercent } = {}) {
  const input = normalizePath(inputPath);
  const output = normalizePath(outPath);
  if (!input || !output) throw new Error('مسار الملف أو الناتج فاضي');
  await ensureDir(path.dirname(output));
  const base = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input, '-vn'];
  const codec =
    target === 'mp3'
      ? ['-map', '0:a:0', '-c:a', 'libmp3lame', '-q:a', '2']
      : ['-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2'];
  const { duration } = onPercent ? await mediaInfo(input, signal) : { duration: 0 };
  throwIfCancelled(signal);
  const progress = duration > 0 ? ['-progress', 'pipe:1'] : [];
  await runFfmpeg([...progress, ...base, ...codec, output], {
    cwd: path.dirname(output),
    path: output,
    signal,
    onTime: duration > 0 ? (t) => onPercent(Math.min(99, (t / duration) * 100)) : undefined,
  });
}

/* هدول بينحطوا جوّا MP4 متل ما هن، وويندوز بيشغّلهم */
const MP4_VIDEO = new Set(['h264', 'hevc', 'vp9', 'av1', 'mpeg4']);
const MP4_AUDIO = new Set(['aac', 'mp3', 'opus', 'ac3', 'eac3', 'alac']);

/**
 * بيرجّع نفس الملف إذا كان MP4 جاهز، وإلا بيعمل واحد جنبه.
 * الترميز بينعاد بس للي ما بيزبط جوّا MP4 (متل VP8)، والباقي نسخ بدون خسارة.
 * @returns {Promise<string>} '' إذا الملف ما فيه فيديو
 */
async function ensureMp4(file, { signal, onPercent } = {}) {
  const info = await mediaInfo(file, signal);
  throwIfCancelled(signal);
  if (!info.video) return '';
  const copyVideo = MP4_VIDEO.has(info.video);
  const copyAudio = !info.audio || MP4_AUDIO.has(info.audio);
  if (copyVideo && copyAudio && /\bmp4\b/.test(info.container) && /\.mp4$/i.test(file)) return file;

  const output = file.replace(/(?:\.[^.\\/]*)?$/, '.ready.mp4');
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-i', file,
    '-map', '0:v:0', '-map', '0:a:0?',
    ...(copyVideo
      ? ['-c:v', 'copy', ...(info.video === 'hevc' ? ['-tag:v', 'hvc1'] : [])]
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2']),
    ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
    '-movflags', '+faststart', output,
  ];
  await runFfmpeg(args, {
    cwd: path.dirname(file),
    path: output,
    signal,
    onTime: (t) => onPercent && info.duration > 0 && onPercent(Math.min(99, (t / info.duration) * 100)),
  });
  return output;
}

module.exports = { mediaToAudio, getFfmpeg, mediaInfo, snapshot, ensureMp4 };
