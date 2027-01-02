'use strict';

/**
 * تنزيل الفيديو من أي رابط http أو https.
 *
 * find: منجرّب بالترتيب، وأول مرحلة بتلاقي فيديو بتوقف:
 *   1. مستخرج الموقع بـ yt-dlp     2. المستخرج العام (فيديوهات مضمّنة بالصفحة)
 *   3. روابط مباشرة بمصدر الصفحة   4. الصفحة بنافذة معزولة (pagecapture.js)
 * download: بمجلد مؤقت على قرص الوجهة ← MP4 أو MP3 ← نقل للاسم النهائي.
 *
 * الملف مستقل عن Electron عشان ينختبر لحاله.
 */

const path = require('path');
const fsp = require('fs').promises;
const crypto = require('crypto');
const {
  normalizePath,
  driveLabel,
  logError,
  finalizeTempFile,
  ensureDir,
  assertWritable,
  isWriteDenied,
  deniedMessage,
} = require('./paths');
const { ensureMp4, getFfmpeg, snapshot } = require('./engine/media');
const { asciiJson, cancelError, commonArgs, runTool, ytdlpEnv } = require('./ytdlp');
const { DownloadError, FINAL, classify, clearest } = require('./dlerrors');
const { USER_AGENT } = require('./netguard');
const { sniffMedia, pageInfo, mediaLinks, groupLinks, mediaExt, itemsFrom } = require('./videofind');

/** خيارات التنزيل اللي بتطلع بالدولاب — من الأعلى دقة للأقل */
const DOWNLOAD_TARGETS = [
  {
    id: 'video1080',
    label: '1080p',
    group: 'download',
    ext: 'mp4',
    height: 1080,
    desc: 'جودة 1080p — الأفضل للشاشات الكبيرة',
  },
  {
    id: 'video720',
    label: '720p',
    group: 'download',
    ext: 'mp4',
    height: 720,
    desc: 'جودة 720p — توازن بين الجودة والحجم',
  },
  {
    id: 'video480',
    label: '480p',
    group: 'download',
    ext: 'mp4',
    height: 480,
    desc: 'جودة 480p — ملف أصغر',
  },
  {
    id: 'video360',
    label: '360p',
    group: 'download',
    ext: 'mp4',
    height: 360,
    desc: 'جودة 360p — أصغر حجم وأسرع تنزيل',
  },
  {
    id: 'video',
    label: 'MP4',
    group: 'download',
    ext: 'mp4',
    best: true,
    desc: 'أفضل جودة متاحة (ممكن توصل 4K)',
  },
  {
    id: 'audio',
    label: 'MP3',
    group: 'download',
    ext: 'mp3',
    desc: 'الصوت فقط — بصيغة MP3',
  },
];

function downloadTarget(id) {
  return DOWNLOAD_TARGETS.find((t) => t.id === id) || DOWNLOAD_TARGETS[0];
}

/* ------------------------------ الرابط والاسم ------------------------------ */

const URL_RE = /https?:\/\/[^\s<>"'`]+/i;

/**
 * نلاقي أول رابط http/https بالنص المنسوخ.
 * منشيل آخر علامات ترقيم ممكن تكون لصقت بالرابط (نقطة، فاصلة، قوس…).
 */
function extractUrl(text) {
  // حماية: لو انمرّر Promise بالغلط (متل clipboard.readText بالـ Electron الجديد)
  if (text && typeof text.then === 'function') return '';
  const m = URL_RE.exec(String(text || ''));
  if (!m) return '';
  return m[0].replace(/[)\]}>.,;:!?'"]+$/, '');
}

/** اسم الموقع للعرض (youtube.com …) */
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch (_) {
    return '';
  }
}

const MAX_NAME = 110;
const MIN_NAME = 40;

/** اسم ملف آمن لويندوز. مستكشف ويندوز ما بيفتح مسار فوق 259 حرف، فإذا مسار المجلد نفسه طويل بيقصر الاسم */
function safeFileBase(name, dir = '') {
  const maxLength = Math.max(MIN_NAME, Math.min(MAX_NAME, 245 - dir.length));
  const clean = String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    // رموز اتجاه مخفية: بتقلب شكل الاسم والامتداد (العلامات اللي جوّا الكلمات العربية بتضل)
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let base = clean;
  if (base.length > maxLength) {
    base = base.slice(0, maxLength + 1);
    // منقص عند آخر كلمة كاملة إذا قريبة، وما منقسم رمز (إيموجي) بالنص
    const space = base.lastIndexOf(' ');
    base = space > maxLength * 0.6 ? base.slice(0, space) : base.slice(0, maxLength).replace(/[\ud800-\udbff]$/, '');
  }
  base = base.replace(/[. ]+$/, '');
  // أسماء محجوزة بويندوز (CON.mp4 ما بينفتح)
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base)) base = `_${base}`;
  return base || 'فيديو';
}

/* -------------------------------- الأوامر -------------------------------- */

const NETWORK_ARGS = ['--socket-timeout', '20', '--no-check-formats'];

/**
 * bv*+ba/b: أفضل فيديو مع أفضل صوت. الترتيب: لغة الفيديو الأصلية، أقرب دقة للمطلوب
 * (أصغر ضلع، فالعمودي بيزبط)، وبنفس الدقة H.264 و AAC لأنهم بينحفظوا MP4 بدون إعادة ترميز.
 */
function selectionArgs(target) {
  if (target.id === 'audio') return ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0'];
  const res = target.height ? `res:${target.height}` : 'res';
  return ['-f', 'bv*+ba/b', '-S', `lang,${res},fps,vcodec:h264,acodec:aac`, '--merge-output-format', 'mp4'];
}

/**
 * home و temp داخل المجلد المؤقت على قرص الوجهة، وباسم بسيط. الاسم النهائي
 * (عربي/رموز/طويل) بينكتب بالنقل بعد ما يخلص التنزيل.
 */
function downloadArgs(targetId, stagingDir) {
  return [
    '--no-playlist',
    '--no-mtime',
    ...NETWORK_ARGS,
    '--concurrent-fragments', '16',
    '--buffer-size', '4M',
    '--retries', '5',
    '--fragment-retries', '5',
    '--retry-sleep', 'http:linear=1:3',
    '--retry-sleep', 'fragment:linear=1:3',
    // بدونها، انقطاع الإنترنت بيطلّع فيديو ناقص وكأنه نجح
    '--abort-on-unavailable-fragments',
    '--keep-fragments', // لازمة لـ rewindParts
    ...selectionArgs(downloadTarget(targetId)),
    '--ffmpeg-location', getFfmpeg(),
    '--paths', `home:${stagingDir}`,
    '--paths', `temp:${stagingDir}`,
    '-o', 'media.%(ext)s',
    '--newline',
    '--progress',
    '--progress-delta', '0.2',
    '--progress-template', 'download:FC_P:%(info.format_id)j:%(progress.{_percent,speed,eta,fragment_count})j',
    '--progress-template', 'postprocess:FC_S:%(progress.postprocessor)s',
    '--no-simulate',
    '--print', 'before_dl:FC_F:%(requested_formats.:.{format_id,filesize,filesize_approx,tbr,vcodec})j',
    '--print', 'after_move:FC_OUT:%(filepath)s',
  ];
}

/** مشاكل إلها حل بمحاولة تانية بتستعمل الأجزاء النازلة */
const SECOND_TRY = {
  // جزء محذوف من الموقع نفسه: منتخطاه ومنعد كم واحد
  fragments: ['--no-abort-on-unavailable-fragments', '--fragment-retries', '1', '--no-quiet'],
  // ترميز ما بينحط جوّا MP4: مندمج MKV، و ensureMp4 بيحوّله
  ffmpeg: ['--merge-output-format', 'mkv'],
  // في مواقع بتعرض نفس الفيديو بصيغ محمية وصيغ عادية: منختار من العادية
  drm: ['--check-formats'],
};
/** أكتر من هيك الفيديو بيكون مقطّع فعلاً، فما منحفظه */
const MAX_MISSING = 0.03;
/** انقطع الإنترنت بنص التنزيل: منستنى يرجع ومنكمّل من مكان ما وقفنا */
const MAX_RESUMES = 5;

/* --------------------------------- التقدّم --------------------------------- */

function formatSpeed(bytes) {
  if (!(bytes > 0)) return '';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.round(seconds);
  const pad = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

const STEP_NOTES = {
  Merger: 'جارٍ دمج الفيديو والصوت…',
  ExtractAudio: 'جارٍ تحويل الصوت إلى MP3…',
};

/**
 * بيقرأ سطور yt-dlp وبيرجّع نسبة وحدة للفيديو والصوت مع بعض (كل واحد ملف لحاله وبيعد من الصفر).
 * out: { file, skipped, fragments } بعد ما تخلص التشغيلة.
 */
function progressReader(report) {
  const parts = new Map(); // format_id → { weight, percent }
  const out = { file: '', skipped: 0, fragments: 0 };
  let percent = 0;

  const plan = (formats) => {
    const size = (f) => f.filesize || f.filesize_approx || f.tbr || 0;
    const known = formats.every(size);
    for (const f of formats) parts.set(f.format_id, { weight: known ? size(f) : f.vcodec === 'none' ? 1 : 9, percent: 0 });
  };

  const onLine = (line) => {
    const m = /^(FC_[FPS]|FC_OUT):(.*)$/.exec(line);
    if (!m) {
      if (/Skipping fragment \d+/.test(line)) out.skipped += 1;
      return;
    }
    const [, kind, body] = m;
    if (kind === 'FC_OUT') {
      out.file = body.trim();
      return;
    }
    if (kind === 'FC_S') {
      if (STEP_NOTES[body]) report({ percent: 99, note: STEP_NOTES[body] });
      return;
    }
    try {
      if (kind === 'FC_F') {
        plan(JSON.parse(body));
        return;
      }
      const cut = body.indexOf(':{');
      const id = JSON.parse(body.slice(0, cut));
      const p = JSON.parse(body.slice(cut + 1));
      if (!parts.has(id)) parts.set(id, { weight: 1, percent: 0 });
      if (p._percent !== null) parts.get(id).percent = p._percent;
      out.fragments = Math.max(out.fragments, p.fragment_count || 0);
      const all = [...parts.values()];
      const total = all.reduce((sum, part) => sum + part.weight, 0);
      // تقدير الحجم بيتغيّر وقت التنزيل، والنسبة ما لازم ترجع لورا
      percent = Math.max(percent, Math.min(99, all.reduce((sum, part) => sum + part.weight * part.percent, 0) / total));
      report({ percent, known: p._percent !== null, speed: formatSpeed(p.speed), eta: formatEta(p.eta) });
    } catch (_) {
      /* سطر مش كامل أو NA (صيغة وحدة) */
    }
  };
  return { out, onLine };
}

/* -------------------------------- الحفظ -------------------------------- */

/** رسالة واضحة لأخطاء الحفظ/النقل على قرص الوجهة (صلاحيات، مساحة، مسار) */
async function saveErrorMessage(err, targetPath, dir = targetPath) {
  const code = err && err.code;
  const where = targetPath || '';
  const drive = driveLabel(where);
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return `مساحة القرص ${drive || ''} ما تكفي لحفظ الفيديو — فضِّ مساحة أو اختر قرصاً ثاني.`.replace(/\s+/g, ' ');
  }
  if (await isWriteDenied(err, dir)) return deniedMessage(where);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') {
    return `ويندوز منع حفظ ${where} مع إن المجلد مسموح — ممكن ملف بنفس الاسم مفتوح ببرنامج تاني (${code}).`;
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return `مجلد الحفظ مش موجود: ${where}`;
  }
  return `تعذّر حفظ الفيديو في ${where || drive}: ${(err && err.message) || err}`;
}

async function saveError(err, targetPath, dir) {
  const code = err.code === 'ENOSPC' || err.code === 'EDQUOT' ? 'space' : 'denied';
  return new DownloadError(code, { message: await saveErrorMessage(err, targetPath, dir), cause: err });
}

// ملف لسا مقفول من عملية سكّرت هلق؟ maxRetries بتستنى شوي
const REMOVE = { recursive: true, force: true, maxRetries: 8, retryDelay: 60 };
const inDir = async (dir, pattern) => (await fsp.readdir(dir)).filter((name) => pattern.test(name));
const removeAll = (dir, names) => Promise.all(names.map((name) => fsp.rm(path.join(dir, name), REMOVE)));

/**
 * قبل ما نكمّل فيديو مقسّم لأجزاء. ملف ‎.ytdl بيقول لأي جزء وصلنا، بس yt-dlp مع التنزيل المتوازي ممكن يكتب فيه
 * رقم أكبر من الحقيقي، وبيتخطى الأجزاء اللي بينهم بصمت. بدون الملف المجمّع بيرجع يجمّع من أول جزء،
 * والأجزاء النازلة محفوظة وما بتتنزّل مرة تانية.
 */
async function rewindParts(dir) {
  const states = await inDir(dir, /\.ytdl$/);
  await removeAll(dir, states.map((name) => name.replace(/ytdl$/, 'part')));
}

/** خلص التنزيل وبلّش الدمج: الأجزاء ما عاد إلها لزوم، وما منترك الفيديو مرتين على القرص */
const dropParts = async (dir) => removeAll(dir, await inDir(dir, /\.part-Frag\d+$/));

async function removeDir(dir) {
  try {
    await fsp.rm(dir, REMOVE);
  } catch (err) {
    logError('download-cleanup', err, { path: dir });
  }
}

/* -------------------------------- الجلسة -------------------------------- */

/** أكتر من هيك ما منعرض بالقائمة */
const LIST_LIMIT = 200;
/**
 * بهالمواقع صفحة الفيديو بلا تسجيل دخول بتشغّل فيديوهات تانية، فالمراحل العامة بتنزّل الغلط
 * وكأنها نجحت. منوقف عند سبب مستخرج الموقع نفسه (بعد ما نجرّب تحديث الأداة).
 */
const WALLED = /(?:^|\.)(?:youtube\.com|youtu\.be|instagram\.com|facebook\.com|fb\.watch|tiktok\.com|twitter\.com|x\.com)$/;
/** امتدادات منعرفها. غيرها (رابط .php أو PDF) لازم نشوف أول بايتاته */
const KNOWN_EXT = /^(?:mp4|m4v|webm|mov|mkv|avi|flv|ts|mpe?g|wmv|3gp|ogv|mp3|m4a|aac|ogg|opus|wav|flac)$/;

/** اسم الفيديو من رابط الملف نفسه */
function fileTitle(url) {
  const name = path.posix.basename(new URL(url).pathname).replace(/\.\w{2,4}$/, '');
  try {
    return decodeURIComponent(name);
  } catch (_) {
    return name;
  }
}

const isLink = (entry) => entry._type === 'url' || entry._type === 'url_transparent';

/** أول count مهام مع بعض، والباقي بالدور */
async function inParallel(list, count, fn) {
  const queue = [...list.entries()];
  const out = new Array(list.length);
  await Promise.all(
    Array.from({ length: Math.min(count, list.length) }, async () => {
      while (queue.length) {
        const [i, value] = queue.shift();
        out[i] = await fn(value, i);
      }
    })
  );
  return out;
}

class DownloadSession {
  /**
   * @param {object} o
   * @param {import('./netguard').NetGuard} o.guard
   * @param {{ exe: string, version: string, update: Function, older: Function, broken: Function, worked: Function }} o.tools YtdlpUpdater.tools()
   * @param {string} o.tempRoot مجلد ضمن بيانات المستخدم
   * @param {(url: string) => Promise<object>} [o.capture] المرحلة الرابعة
   * @param {AbortSignal} [o.signal]
   * @param {(stage: string) => void} [o.onStage]
   * @param {(event: string, data: object) => void} [o.log]
   * @param {number} [o.offlineWaitMs] قديش منستنى الإنترنت يرجع بنص التنزيل
   */
  constructor({ guard, tools, tempRoot, capture = null, signal = null, onStage = () => {}, log = () => {}, offlineWaitMs = 60000 }) {
    Object.assign(this, { guard, tools, capture, onStage, log, offlineWaitMs });
    this.closing = new AbortController(); // صور القائمة ممكن تكون لسا عم تيجي لما نخلص
    this.signal = signal ? AbortSignal.any([signal, this.closing.signal]) : this.closing.signal;
    this.tempDir = path.join(tempRoot, crypto.randomUUID());
  }

  async open() {
    await fsp.mkdir(this.tempDir, { recursive: true });
    await this.guard.start();
    return this;
  }

  async close() {
    this.closing.abort();
    this.guard.stop();
    await removeDir(this.tempDir);
  }

  /* ------------------------------ تشغيل الأداة ------------------------------ */

  async run(args, { headers, ...options }) {
    const { guard, tools } = this;
    const internal = guard.internalHits;
    guard.lastFailure = null;
    const all = [
      ...commonArgs({ proxy: guard.url, headers }),
      '--cache-dir', path.join(this.tempDir, 'cache'),
      ...args,
    ];
    let res;
    try {
      res = await runTool(tools.exe, all, { cwd: this.tempDir, tempDir: this.tempDir, signal: this.signal, ...options });
    } catch (err) {
      if (!err.spawnFailed) throw err;
      if (tools.broken()) return this.run(args, { headers, ...options });
      throw new DownloadError('tool', { cause: err });
    }
    if (res.code === 0 || (options.acceptPartial && options.acceptPartial(res))) return res;
    throw await this.explain(res, guard.internalHits > internal);
  }

  /** سبب الفشل. حالة الشبكة عند الوسيط أدق من كلام yt-dlp */
  async explain({ stderr, timedOut }, internal) {
    const found = classify(stderr);
    if (internal) return new DownloadError('internal', { detail: found.detail });
    if (timedOut || ['network', 'host', 'timeout', 'unknown'].includes(found.code)) {
      const failure = this.guard.lastFailure;
      if (timedOut) found.code = 'timeout';
      if (failure && !(await this.guard.isOnline())) found.code = 'offline';
      else if (failure && failure.host === this.host) found.code = 'host';
    }
    return new DownloadError(found.code, found);
  }

  /** بيانات الفيديو أو القائمة. source: رابط، أو عنصر من قائمة سابقة */
  async extract(source, { args = [], headers, cookies, timeoutMs = 90000 } = {}) {
    const fromUrl = typeof source === 'string';
    // cookies النافذة المعزولة بتمر عبر stdin، لأن سطر الأوامر بيبين لباقي البرامج
    const config = cookies ? `--add-headers "Cookie:${cookies.replace(/["\\]/g, '\\$&')}"` : '';
    const res = await this.run(
      [
        '-J', '--flat-playlist', '--no-playlist', '-I', `1:${LIST_LIMIT}`,
        ...NETWORK_ARGS, ...args,
        ...(config ? ['--config-locations', '-'] : []),
        ...(fromUrl ? ['--', source] : ['--load-info-json', '-']),
      ],
      {
        headers,
        timeoutMs,
        input: fromUrl ? config : asciiJson(source),
        // فيديو واحد خربان جوّا قائمة ما بيلغي الباقي
        acceptPartial: ({ stdout }) => stdout.startsWith('{'),
      }
    );
    const info = JSON.parse(res.stdout || 'null');
    if (!info) throw new DownloadError('no-video');
    return this.checkDirect(info);
  }

  /** المستخرج العام بيعتبر أي ملف مش HTML فيديو، حتى PDF. منشوف أول بايتاته */
  async checkDirect(info) {
    const [format] = info.formats || [info];
    if (!info.direct || KNOWN_EXT.test(format.ext)) return info;
    const { body } = await this.fetch(format.url, { headers: { ...format.http_headers, Range: 'bytes=0-4095' }, maxBytes: 4096 });
    const type = sniffMedia(body);
    if (type !== 'video' && type !== 'audio') throw new DownloadError('no-video');
    const known = type === 'video' ? { ext: 'mp4' } : { ext: 'mp3', vcodec: 'none' };
    return { ...info, ...known, ...(info.formats ? { formats: [{ ...format, ...known }] } : {}) };
  }

  async fetch(url, options) {
    try {
      return await this.guard.get(url, { signal: this.signal, ...options });
    } catch (err) {
      if (this.signal.aborted) throw cancelError();
      throw new DownloadError(err.code === 'EINTERNAL' ? 'internal' : 'network', { cause: err });
    }
  }

  /* ------------------------------ إيجاد الفيديو ------------------------------ */

  /** @returns {Promise<{ title: string, items: object[], total: number }>} */
  async find(link) {
    const { ok, url, reason } = this.guard.check(link);
    if (!ok) throw new DownloadError(reason);
    this.host = new URL(url).hostname.toLowerCase();
    const errors = [];
    const stages = [
      ['site', () => this.fromSite(url)],
      // إذا ما في مستخرج مخصص، المرحلة الأولى كانت هي نفسها العامة
      ['generic', () => (errors.some((e) => e.generic) ? null : this.extract(url, { args: ['--force-generic-extractor'] }))],
      ['direct', () => this.fromSource(url)],
      ['page', () => this.capture && this.fromPage(url)],
    ];
    for (const [stage, start] of stages) {
      this.onStage(stage);
      try {
        const found = await this.load(start, stage);
        if (!found) continue;
        const [{ entry }] = found.items;
        this.log('video-found', { stage, host: this.host, extractor: entry.extractor_key || entry.ie_key, count: found.items.length, tool: this.tools.version });
        return found;
      } catch (err) {
        if (err.cancelled) throw err;
        const known = err instanceof DownloadError ? err : new DownloadError('unknown', { detail: String(err.message), cause: err });
        this.log('video-stage-failed', { stage, host: this.host, code: known.code, detail: known.detail, tool: this.tools.version });
        if (FINAL.has(known.code) || WALLED.test(this.host)) throw known;
        known.generic = /\[generic\]|Unsupported URL/.test(known.detail);
        errors.push(known);
      }
    }
    throw clearest(errors);
  }

  /** 1. المستخرج المخصص للموقع (وyt-dlp لحاله بيرجع للعام إذا الموقع مش معروف) */
  async fromSite(url) {
    try {
      return await this.extract(url);
    } catch (err) {
      if (err.engineFault && (await this.otherTool())) return this.fromSite(url);
      throw err;
    }
  }

  /** الموقع تغيّر أو النسخة الجديدة من yt-dlp خربانة: منجرّب الأحدث إذا موجودة، وإلا اللي قبلها */
  async otherTool() {
    this.onStage('update');
    return (await this.tools.update(this.signal)) || this.tools.older();
  }

  /** 3. الرابط نفسه ملف فيديو، أو روابط mp4/webm/mov/m3u8/mpd مكتوبة بمصدر الصفحة */
  async fromSource(url) {
    const page = await this.fetch(url, { headers: { accept: 'text/html,*/*' }, maxBytes: 3 * 1024 * 1024 });
    const type = sniffMedia(page.body);
    const media = { referer: page.url };
    if (type) {
      const link = type === 'hls' || type === 'dash' ? { manifest: page.url, files: [] } : { files: [{ url: page.url, ext: mediaExt(page.url) }] };
      return this.fromMedia([{ ...media, ...link }], { title: fileTitle(page.url) });
    }
    const head = `${page.headers['content-type'] || ''} ${page.body.toString('latin1', 0, 2048)}`;
    const charset = (/charset\s*=\s*["']?([\w-]+)/i.exec(head) || [])[1] || 'utf-8';
    let html = '';
    try {
      html = new TextDecoder(charset).decode(page.body);
    } catch (_) {
      html = page.body.toString('utf8');
    }
    const groups = groupLinks(mediaLinks(html, page.url)).slice(0, 12);
    return this.fromMedia(groups.map((g) => ({ ...media, ...g })), pageInfo(html, page.url));
  }

  /** 4. الصفحة بنافذة معزولة، والتقاط الفيديو من طلبات الشبكة لما يشتغل */
  async fromPage(url) {
    const page = await this.capture(url);
    if (page.reason) throw new DownloadError(page.reason);
    return this.fromMedia(page.media, page);
  }

  /**
   * بيحوّل روابط ميديا لنتيجة متل نتيجة yt-dlp. كل واحد بينفحص، واللي ما بيشتغل بينشال.
   * @param {{ manifest: string, files: object[], referer: string, cookies?: string }[]} list
   */
  async fromMedia(list, { title = '', thumbnail = '', duration = 0 }) {
    const errors = [];
    const infos = await inParallel(list, 4, async (media) => {
      const headers = { Referer: media.referer, 'User-Agent': USER_AGENT };
      try {
        if (media.manifest) {
          return await this.extract(media.manifest, { args: ['--force-generic-extractor'], headers, cookies: media.cookies });
        }
      } catch (err) {
        if (err.cancelled) throw err;
        errors.push(err);
      }
      return this.fileInfo(media, headers);
    });
    const good = infos.filter(Boolean);
    if (!good.length) throw errors.length ? clearest(errors) : new DownloadError('no-video');
    const entries = good.map((info, i) => ({
      ...info,
      title: title ? (good.length > 1 ? `${title} ${i + 1}` : title) : info.title,
      thumbnail: info.thumbnail || (good.length === 1 ? thumbnail : ''), // صورة الصفحة ما بتميّز بين كذا فيديو
      duration: info.duration || (good.length === 1 ? duration : 0),
      webpage_url: undefined, // رابط الملف لحاله ما بيفيد كاحتياط
    }));
    return entries.length === 1 ? entries[0] : { _type: 'playlist', title, entries };
  }

  /** ملف واحد أو نفس الملف بكذا جودة، بعد التأكد إنه فيديو فعلاً */
  async fileInfo({ files, cookies }, headers) {
    const checked = await inParallel(files, 4, async (file) => {
      try {
        const { body } = await this.guard.get(file.url, { headers: { ...headers, ...(cookies ? { Cookie: cookies } : {}), Range: 'bytes=0-4095' }, maxBytes: 4096, signal: this.signal });
        return { ...file, type: sniffMedia(body) };
      } catch (_) {
        return { ...file, type: '' };
      }
    });
    const formats = checked
      .filter((f) => f.type === 'video' || f.type === 'audio')
      .map((f, i) => ({
        format_id: String(f.height || i),
        url: f.url,
        ext: KNOWN_EXT.test(f.ext) ? f.ext : f.type === 'video' ? 'mp4' : 'mp3',
        height: f.height,
        vcodec: f.type === 'audio' ? 'none' : undefined,
        http_headers: headers,
        cookies: cookies && cookieFields(cookies, f.url),
      }));
    if (!formats.length) return null;
    return { _type: 'video', id: 'video', title: fileTitle(files[0].url), extractor: 'generic', extractor_key: 'Generic', formats };
  }

  /** start بتجيب بيانات الفيديو. منحتفظ فيها لأن روابط الملفات إلها مدة وبتنتهي */
  async load(start, stage) {
    const info = await start();
    if (!info) return null;
    const found = await this.unwrap(info, stage);
    for (const [i, item] of found.items.entries()) {
      item.renew = item.renew || (async () => (await this.unwrap(await start(), stage)).items[i].entry);
    }
    return found;
  }

  /** فيديو واحد أو قائمة. رابط لحاله جوّا قائمة بينفتح لحد ما نوصل للفيديو نفسه */
  async unwrap(info, stage) {
    const items = itemsFrom(info);
    if (!items.length) throw new DownloadError('no-video');
    for (const item of items) item.stage = stage;
    if (items.length === 1) return this.resolve(items[0]);
    // إذا فشل فيديو من القائمة، yt-dlp بيرجع لهالرابط وبينزّل القائمة كلها
    for (const { entry } of items) if (!isLink(entry)) delete entry.webpage_url;
    return { title: String(info.title || ''), items, total: Math.max(items.length, Number(info.playlist_count) || 0) };
  }

  /** بيانات كاملة لعنصر من قائمة. ممكن يطلع هو نفسه قائمة */
  async resolve(item) {
    if (item.live) throw new DownloadError('live');
    if (!isLink(item.entry)) return { title: item.title, items: [item], total: 1 };
    if (!item.resolved) item.resolved = this.load(() => this.extract(item.entry), item.stage);
    item.resolved.catch(() => {
      item.resolved = null; // ممكن تكون مشكلة شبكة مؤقتة
    });
    return item.resolved;
  }

  /* -------------------------------- التنزيل -------------------------------- */

  /**
   * @param {object} item عنصر واحد من find أو resolve
   * @param {{ outFile: string, targetId: string, staging?: object, onProgress?: Function }} o
   * @returns {Promise<{ file: string, missing: number }>} missing: أجزاء صغيرة ناقصة عند الموقع نفسه
   */
  async download(item, { outFile, targetId, staging, onProgress = () => {} }) {
    const target = normalizePath(outFile);
    const dir = path.dirname(target);
    let stagingDir = '';
    // موجود من هلأ = المستخدم وافق على استبداله بنافذة الحفظ. وإذا انعمل خلال التنزيل ما منكتب فوقه
    const keepExisting = !(await fsp.stat(target).then(() => true, () => false));
    try {
      await ensureDir(dir);
      await assertWritable(dir); // منكتشف المنع قبل التنزيل، مش بعد ما يخلص
      stagingDir = path.join(dir, `.fctmp-dl-${process.pid}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`);
      // منسجّله قبل ما ينعمل، حتى ينمسح بالتشغيل الجاي إذا البرنامج انطفى بالنص
      if (staging) staging.add(stagingDir);
      await fsp.mkdir(stagingDir);
    } catch (err) {
      if (staging && stagingDir) staging.done(stagingDir);
      throw await saveError(err, dir, dir);
    }

    try {
      const { file, missing } = await this.fetchMedia(item, targetId, stagingDir, onProgress);
      const ready = targetId === 'audio' ? file : await this.toMp4(file, onProgress);
      const saved = await finalizeTempFile(ready, target, { keepExisting }).catch(async (err) => {
        throw await saveError(err, target, dir);
      });
      if (item.stage === 'site') this.tools.worked();
      onProgress({ percent: 100, known: true });
      return { file: saved, missing };
    } catch (err) {
      const io = { space: 'ENOSPC', denied: 'EACCES' }[err.code];
      if (!io || err.cause) throw err;
      // "Permission denied" بكلام yt-dlp مش دليل إن المجلد ممنوع، فمنفحصه
      throw Object.assign(await saveError(Object.assign(new Error(err.detail), { code: io }), target, dir), { detail: err.detail });
    } finally {
      await removeDir(stagingDir);
      if (staging) staging.done(stagingDir);
    }
  }

  async fetchMedia(item, targetId, stagingDir, report) {
    let input = asciiJson(item.entry);
    let extra = [];
    let out;
    for (let resumes = 0, renewals = 0; !out; ) {
      const reader = progressReader(report);
      let lastLine = Date.now();
      const onLine = (line) => {
        lastLine = Date.now();
        reader.onLine(line);
        if (line.startsWith('FC_S:')) dropParts(stagingDir).catch(() => {});
      };
      // yt-dlp بيعيد المحاولة لحاله كم ثانية، ومنخبر المستخدم ليش النسبة واقفة
      this.guard.onFailure = () => Date.now() - lastLine > 2000 && report({ note: 'انقطع الاتصال، عم نجرّب من جديد…' });
      try {
        await this.run([...downloadArgs(targetId, stagingDir), ...extra, '--load-info-json', '-'], { cwd: stagingDir, input, onLine });
        out = reader.out;
      } catch (err) {
        if (SECOND_TRY[err.code] && !extra.length) extra = SECOND_TRY[err.code];
        else if (await this.canRenew(err, item, renewals)) {
          report({ note: 'عم نجدّد رابط الفيديو…' });
          renewals += 1;
          input = asciiJson(await item.renew());
        } else if (!['offline', 'network', 'host', 'timeout'].includes(err.code) || resumes >= MAX_RESUMES) throw err;
        else if (err.code === 'offline' && !(await this.waitForInternet(report))) throw err;
        else resumes += 1;
        await rewindParts(stagingDir);
      } finally {
        this.guard.onFailure = null;
      }
    }
    if (out.skipped > Math.max(1, out.fragments * MAX_MISSING)) throw new DownloadError('incomplete');
    const size = await fsp.stat(out.file).then((st) => st.size, () => 0);
    if (!size) throw new DownloadError('unknown', { detail: 'no output file' });
    return { file: out.file, missing: out.skipped };
  }

  /** قرينا الصفحة والملف نفسه انرفض: الرابط خلصت مدته، أو الموقع غيّر شي وبدها نسخة تانية من الأداة */
  async canRenew(err, item, times) {
    if (item.stage === 'page' || !(err.engineFault || ['blocked', 'rejected', 'removed'].includes(err.code))) return false;
    if (times === 0) {
      await this.tools.update(this.signal);
      return true;
    }
    return times === 1 && this.tools.older();
  }

  async waitForInternet(report) {
    report({ note: 'انقطع الإنترنت، عم نستنى يرجع…' });
    for (const until = Date.now() + this.offlineWaitMs; Date.now() < until; ) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (this.signal.aborted) throw cancelError();
      if (await this.guard.isOnline()) return true;
    }
    return false;
  }

  async toMp4(file, report) {
    let ready;
    try {
      ready = await ensureMp4(file, {
        signal: this.signal,
        onPercent: (percent) => report({ percent, known: true, note: 'جارٍ تجهيز الفيديو بصيغة MP4…' }),
      });
    } catch (err) {
      if (err.cancelled) throw err;
      throw new DownloadError(/No space left/i.test(err.stderr || '') ? 'space' : 'ffmpeg', { detail: String(err.message) });
    }
    if (!ready) throw new DownloadError('audio-only');
    return ready;
  }

  /* ------------------------------ قائمة الاختيار ------------------------------ */

  /** get بتجيب صورة ومدة عنصر (تلاتة مع بعض بالأكتر)، و stop بتلغي اللي لسا ما بلّش */
  previews() {
    const lanes = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
    let count = 0;
    let stopped = false;
    return {
      get: (item) => {
        const lane = count++ % lanes.length;
        lanes[lane] = lanes[lane].then(() => (stopped ? null : this.preview(item))).catch(() => null);
        return lanes[lane];
      },
      stop: () => {
        stopped = true;
      },
    };
  }

  /** إذا ناقص شي منفتح رابط العنصر نفسه، وإذا ضل ناقص مناخد لقطة من الفيديو. list: كم فيديو جوّاه إذا كان قائمة */
  async preview(item) {
    let one = item;
    if (isLink(item.entry) && !(item.entry.title && item.duration && item.thumbnail)) {
      const inner = await this.resolve(item).catch(() => ({ items: [item] }));
      if (inner.items.length > 1) return { ...item, thumbnail: await this.thumbnail(item.thumbnail || inner.items[0].thumbnail), list: inner.total };
      one = inner.items[0];
    }
    let { duration } = one;
    let thumbnail = await this.thumbnail(one.thumbnail || item.thumbnail);
    const format = (one.entry.formats || [one.entry]).find(
      (f) => f.url && f.vcodec !== 'none' && !f.has_drm && /^(?:https?|m3u8\w*)$/.test(f.protocol || 'https')
    );
    if ((!thumbnail || !duration) && format && !isLink(one.entry)) {
      // بدون cookies: سطر الأوامر بيبين لباقي البرامج
      const headers = Object.fromEntries(Object.entries(format.http_headers || {}).filter(([name]) => !/^cookie$/i.test(name)));
      const env = { ...ytdlpEnv(this.tempDir), http_proxy: this.guard.url };
      const frame = await snapshot(format.url, { env, headers, signal: this.signal });
      duration = duration || frame.duration;
      thumbnail = thumbnail || dataUrl(frame.image);
    }
    return { ...one, duration, thumbnail };
  }

  /** صورة مصغرة كـ data: حتى نافذة الاختيار ما تطلب شي من الإنترنت بنفسها */
  async thumbnail(url) {
    if (!url) return '';
    const { status, body } = await this.fetch(url, { maxBytes: 1024 * 1024, timeoutMs: 10000 }).catch(() => ({}));
    return status === 200 ? dataUrl(body) : '';
  }
}

/** صورة لـ <img>، أو '' إذا مش صورة منعرفها */
function dataUrl(body) {
  const head = body.toString('latin1', 0, 12);
  const type =
    (head.startsWith('\xff\xd8\xff') && 'jpeg') ||
    (head.startsWith('\x89PNG') && 'png') ||
    (head.startsWith('GIF8') && 'gif') ||
    (/^RIFF[\s\S]{4}WEBP/.test(head) && 'webp') ||
    (head.slice(4) === 'ftypavif' && 'avif');
  return type ? `data:image/${type};base64,${body.toString('base64')}` : '';
}

/** Cookie: a=b; c=d ← صيغة yt-dlp المربوطة بمضيف الملف نفسه */
function cookieFields(header, url) {
  const domain = new URL(url).hostname;
  return header.split('; ').map((pair) => `${pair}; Domain=${domain}; Path=/`).join('; ');
}

module.exports = {
  DOWNLOAD_TARGETS,
  downloadTarget,
  extractUrl,
  hostOf,
  safeFileBase,
  downloadArgs,
  progressReader,
  formatSpeed,
  formatEta,
  saveErrorMessage,
  DownloadSession,
};
