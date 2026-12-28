'use strict';

/** فيديو/صوت ← MP3 أو WAV عبر ffmpeg المرفق مع البرنامج. */

const fs = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const {
  normalizePath,
  driveLabel,
  logError,
  formatCommand,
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
  if (/No space left/i.test(stderr)) return 'ما في مساحة كافية على القرص';
  return last || `فشل تحويل الصوت (رمز ${code})`;
}

/** مدة الملف بالثواني (0 = غير معروفة) — بس لعرض النسبة */
function mediaDuration(input, signal) {
  return new Promise((resolve) => {
    let text = '';
    let child;
    try {
      child = trackChild(spawn(getFfmpeg(), ['-hide_banner', '-nostdin', '-i', input], { windowsHide: true, timeout: 15000 }));
    } catch (_) {
      resolve(0);
      return;
    }
    const onAbort = () => child.kill();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.resume();
    child.stderr.on('data', (d) => {
      if (text.length < 64000) text += d.toString();
    });
    child.on('error', () => resolve(0));
    child.on('close', () => {
      if (signal) signal.removeEventListener('abort', onAbort);
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
      resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0);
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
  await fs.mkdir(path.dirname(output), { recursive: true });
  const base = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input, '-vn'];
  const codec =
    target === 'mp3'
      ? ['-map', '0:a:0', '-c:a', 'libmp3lame', '-q:a', '2']
      : ['-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2'];
  const duration = onPercent ? await mediaDuration(input, signal) : 0;
  throwIfCancelled(signal);
  const progress = duration > 0 ? ['-progress', 'pipe:1'] : [];
  await runFfmpeg([...progress, ...base, ...codec, output], {
    cwd: path.dirname(output),
    path: output,
    signal,
    onTime: duration > 0 ? (t) => onPercent(Math.min(99, (t / duration) * 100)) : undefined,
  });
}

module.exports = { mediaToAudio, getFfmpeg };
