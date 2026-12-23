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
      child = spawn(exe, args, options);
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

/**
 * @param {string} inputPath
 * @param {'mp3'|'wav'} target
 * @param {string} outPath مسار مؤقت على نفس قرص/مجلد الوجهة النهائي
 */
async function mediaToAudio(inputPath, target, outPath) {
  const input = normalizePath(inputPath);
  const output = normalizePath(outPath);
  if (!input || !output) throw new Error('مسار الملف أو الناتج فاضي');
  await fs.mkdir(path.dirname(output), { recursive: true });
  const base = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input, '-vn'];
  const codec =
    target === 'mp3'
      ? ['-map', '0:a:0', '-c:a', 'libmp3lame', '-q:a', '2']
      : ['-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2'];
  await runFfmpeg([...base, ...codec, output], {
    cwd: path.dirname(output),
    path: output,
  });
}

module.exports = { mediaToAudio, getFfmpeg };
