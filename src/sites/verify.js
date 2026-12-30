'use strict';

/** فحص الملف النهائي قبل «تم»: بينفتح، وفيه صورة وصوت، ومش مقصوص. */

const { spawn } = require('child_process');
const { getFfmpeg, mediaInfo } = require('../engine/media');
const { DownloadError } = require('../dlerrors');

/** منفك ثانيتين من مكان بالملف. @returns {Promise<string>} '' = طلعت صور أو صوت فعلاً */
function decode(file, at, signal) {
  return new Promise((resolve) => {
    // التحذيرات العادية (توقيت مش مرتّب) ما بتعني إنه خربان، فمنعد الإطارات اللي انفكت
    const args = ['-v', 'error', '-nostdin', ...(at > 0 ? ['-ss', at.toFixed(2)] : []), '-i', file, '-t', '2', '-f', 'framecrc', '-'];
    const child = spawn(getFfmpeg(), args, { windowsHide: true, timeout: 30000, signal });
    let text = '';
    let frames = 0;
    child.stdout.setEncoding('latin1').on('data', (d) => (frames += (d.match(/^\d/gm) || []).length));
    child.stderr.on('data', (d) => (text = (text + d).slice(-4000)));
    child.on('error', (err) => (text = text || err.message)); // close بتيجي بعدها
    child.on('close', () => resolve(frames ? '' : text || 'no frames'));
  });
}

/** المصدر نفسه فيه صوت؟ true أو false، و null = الموقع ما بيقول */
function sourceHasAudio(entry) {
  const formats = (entry.formats || [entry]).filter((f) => f.format_note !== 'storyboard' && f.ext !== 'mhtml');
  if (formats.some((f) => f.acodec && f.acodec !== 'none')) return true;
  return formats.length > 0 && formats.every((f) => f.acodec === 'none') ? false : null;
}

const broken = (detail, message = 'الملف نزل خربان من الموقع، فما انحفظ. جرّب مرة تانية أو جودة تانية.') => new DownloadError('incomplete', { message, detail });

/**
 * @param {string} file
 * @param {{ audioOnly: boolean, duration: number, hasAudio: boolean | null, signal?: AbortSignal }} want
 */
async function verifyFile(file, { audioOnly, duration, hasAudio, signal }) {
  const info = await mediaInfo(file, signal);
  if (audioOnly ? !info.audio : !info.video) throw broken(`no ${audioOnly ? 'audio' : 'video'} stream`);
  // الفيديو الصامت من مصدره سليم، فمنرفض بس إذا الموقع قال إنه في صوت
  if (!audioOnly && !info.audio && hasAudio) throw broken('audio missing', 'الفيديو نزل بلا صوت مع إنه فيه صوت بالموقع، فما انحفظ. جرّب جودة تانية.');
  if (duration > 20 && info.duration > 0 && info.duration < duration * 0.8) {
    throw broken(`short ${Math.round(info.duration)}/${Math.round(duration)}`, 'الموقع عطانا جزء بس من الفيديو، فما انحفظ.');
  }
  const ends = info.duration > 6 ? [0, info.duration - 3] : [0];
  const errors = (await Promise.all(ends.map((at) => decode(file, at, signal)))).filter(Boolean);
  if (errors.length) throw broken(`decode: ${errors[0].slice(0, 300)}`);
}

module.exports = { sourceHasAudio, verifyFile };
