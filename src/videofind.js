'use strict';

/**
 * قراءة الصفحات والملفات بدون yt-dlp: نوع الملف من أول بايتاته، روابط الفيديو المكتوبة
 * بمصدر الصفحة، وتحويل نتيجة yt-dlp لقائمة فيديوهات نعرضها.
 */

/* ------------------------------ نوع الملف ------------------------------ */

const ascii = (buf, from, to) => buf.toString('latin1', from, to);

/** 'video' أو 'audio' أو 'hls' أو 'dash' أو '' من أول بايتات الملف (الامتداد ونوع السيرفر ممكن يكذبوا) */
function sniffMedia(buf) {
  if (!buf || buf.length < 12) return '';
  const text = buf.toString('utf8', 0, 2048).replace(/^\uFEFF/, '').trimStart();
  if (text.startsWith('#EXTM3U')) return 'hls';
  if (/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<MPD[\s>]/.test(text)) return 'dash';
  const box = ascii(buf, 4, 8);
  if (box === 'ftyp') return /^M4[AB] /.test(ascii(buf, 8, 12)) ? 'audio' : 'video';
  if (['moov', 'mdat', 'wide', 'free', 'skip', 'styp', 'moof'].includes(box)) return 'video';
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return 'video'; // webm و mkv
  if (ascii(buf, 0, 3) === 'FLV') return 'video';
  if (ascii(buf, 0, 4) === 'RIFF') return { 'AVI ': 'video', WAVE: 'audio' }[ascii(buf, 8, 12)] || '';
  if (buf[0] === 0x47 && buf.length > 188 && buf[188] === 0x47) return 'video'; // mpeg-ts
  if (['ID3', 'fLa', 'Ogg'].includes(ascii(buf, 0, 3))) return 'audio';
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0) return 'audio'; // mp3
  return '';
}

/* ----------------------------- مصدر الصفحة ----------------------------- */

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

function decodeEntities(text) {
  return String(text || '').replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    const code = hex ? parseInt(hex, 16) : Number(dec);
    if (name) return ENTITIES[name.toLowerCase()] || all;
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  });
}

function metaContent(html, names) {
  for (const tag of html.match(/<meta\s[^>]*>/gi) || []) {
    const name = /(?:property|name)\s*=\s*["']?([\w:.-]+)/i.exec(tag);
    if (!name || !names.includes(name[1].toLowerCase())) continue;
    const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (content) return decodeEntities(content[1] || content[2] || '').trim();
  }
  return '';
}

/** عنوان الصفحة وصورتها */
function pageInfo(html, pageUrl) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  let thumbnail = '';
  try {
    thumbnail = new URL(metaContent(html, ['og:image', 'twitter:image']), pageUrl).href;
  } catch (_) {
    /* بلا صورة */
  }
  return {
    title: metaContent(html, ['og:title', 'twitter:title']) || decodeEntities(title ? title[1] : '').replace(/\s+/g, ' ').trim(),
    thumbnail: thumbnail === pageUrl ? '' : thumbnail,
  };
}

const EXT = '(?:mp4|m4v|webm|mov|m3u8|mpd)';
const QUOTED_RE = new RegExp(`["'(]([^"'()\\s<>]+?\\.${EXT}(?:\\?[^"'()\\s<>]*)?)["')]`, 'gi');
const PLAIN_RE = new RegExp(`https?://[^"'()\\s<>]+?\\.${EXT}(?:\\?[^"'()\\s<>]*)?(?=$|["'()\\s<>])`, 'gi');
const ENCODED_RE = new RegExp(`https?%3A%2F%2F[^"'()\\s<>&]+?\\.${EXT}(?:%3F[^"'()\\s<>&]*)?(?=$|["'()\\s<>&])`, 'gi');
/** مقاطع المعاينة الصغيرة اللي بتشتغل لما الماوس يمر فوق الصورة */
const PREVIEW_RE = /(?:^|[/_.-])(?:thumbs?|sprites?|preview|hover|teaser)(?=[/_.-])/i;
const QUALITY_RE = /(^|[^a-z\d])(2160|1440|1080|720|540|480|360|240|144)p?(?=[^a-z\d]|$)/i;

function mediaExt(url) {
  const m = new RegExp(`\\.(${EXT})$`, 'i').exec(new URL(url).pathname);
  return m ? m[1].toLowerCase() : '';
}

/** كل روابط الفيديو المكتوبة بمصدر الصفحة، بدون تكرار */
function mediaLinks(html, pageUrl) {
  // روابط JSON بتيجي \/ و \u002F و \u0026، وروابط HTML بتيجي &amp;
  const text = String(html || '')
    .replace(/\\u([\da-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\(["'/])/g, '$1')
    .replace(/&amp;/gi, '&');
  const base = /<base\s[^>]*href\s*=\s*["']([^"']+)/i.exec(text);
  const found = [
    ...[...text.matchAll(QUOTED_RE)].map((m) => m[1]),
    ...(text.match(PLAIN_RE) || []),
    ...(text.match(ENCODED_RE) || []).map((link) => {
      try {
        return decodeURIComponent(link);
      } catch (_) {
        return '';
      }
    }),
  ];
  const out = new Set();
  for (const link of found) {
    if (/%3A%2F%2F/i.test(link) && !/^https?:/i.test(link)) continue;
    try {
      const url = new URL(link, new URL(base ? base[1] : '', pageUrl));
      url.hash = '';
      if (/^https?:$/.test(url.protocol) && mediaExt(url.href)) out.add(url.href);
    } catch (_) {
      /* مش رابط */
    }
  }
  const list = [...out];
  const real = list.filter((url) => !PREVIEW_RE.test(new URL(url).pathname));
  return real.length ? real : list;
}

/**
 * نفس الفيديو بكذا جودة أو صيغة (video-360.mp4 و video-720.mp4 و video.m3u8) بيصير فيديو واحد.
 * @returns {{ manifest: string, files: { url: string, ext: string, height?: number }[] }[]}
 */
function groupLinks(links) {
  const groups = new Map();
  for (const url of links) {
    const { host, pathname } = new URL(url);
    const ext = mediaExt(url);
    const stem = pathname.slice(0, -ext.length - 1);
    const quality = QUALITY_RE.exec(stem);
    const key = host + stem.replace(QUALITY_RE, '$1').replace(/[^a-z\d]+$/i, '');
    const group = groups.get(key) || { manifest: '', files: [] };
    if (ext === 'm3u8' || ext === 'mpd') group.manifest = group.manifest || url;
    else group.files.push({ url, ext, ...(quality ? { height: Number(quality[2]) } : {}) });
    groups.set(key, group);
  }
  return [...groups.values()];
}

/* ------------------------- طلبات النافذة المعزولة ------------------------- */

/** إعلانات قبل الفيديو */
const AD_HOST = /(?:^|\.)(?:doubleclick\.net|googlesyndication\.com|2mdn\.net|adnxs\.com|adform\.net|moatads\.com)$/i;
/** مواقع بتشغّل فيديو فاضي (كم كيلو) حتى الشاشة ما تطفي */
const MIN_FILE = 20 * 1024;

/**
 * نوع الرد: 'hls' أو 'dash' أو 'video' أو 'audio'، أو '' إذا مش فيديو كامل
 * (أجزاء البث اللي بيطلبها المشغّل، أصوات صغيرة، إعلانات).
 */
function responseKind({ url, contentType = '', resourceType = '', size = 0 }) {
  if (AD_HOST.test(new URL(url).hostname)) return '';
  const type = contentType.toLowerCase();
  const ext = mediaExt(url);
  if (type.includes('mpegurl') || ext === 'm3u8') return 'hls';
  if (type.includes('dash+xml') || ext === 'mpd') return 'dash';
  // المتصفح بيطلب ملف <video> كـ media، والأجزاء بتيجي fetch
  if (resourceType !== 'media' || (size > 0 && size < MIN_FILE)) return '';
  if (type.startsWith('audio/')) return 'audio';
  return type.startsWith('video/') || ext ? 'video' : '';
}

/** روابط الجودات والصوت المكتوبة جوّا قائمة HLS رئيسية، حتى ما تنعرض كأنها فيديوهات لحالها */
function playlistChildren(text, url) {
  if (!/#EXT-X-STREAM-INF/.test(text)) return [];
  const links = [...text.matchAll(/^(?!#)\s*(\S+)\s*$/gm), ...text.matchAll(/^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF):.*?URI="([^"]+)"/gm)];
  return links.flatMap((m) => {
    try {
      return [new URL(m[1], url).href];
    } catch (_) {
      return [];
    }
  });
}

/* --------------------------- نتيجة yt-dlp --------------------------- */

const isList = (info) => info._type === 'playlist' || info._type === 'multi_video';

/** أصغر صورة عرضها مناسب للقائمة، وإلا الصورة الأساسية */
function thumbnailOf(info) {
  const list = (info.thumbnails || []).filter((t) => t && /^https?:/i.test(t.url || ''));
  const sized = list.filter((t) => t.width >= 160).sort((a, b) => a.width - b.width);
  const url = (sized[0] || {}).url || info.thumbnail || (list[list.length - 1] || {}).url || '';
  return /^https?:/i.test(url) ? url : '';
}

function itemFrom(info, fallbackTitle) {
  const formats = info.formats || [];
  return {
    title: String(info.title || fallbackTitle || '').trim(),
    duration: Number(info.duration) > 0 ? Math.round(Number(info.duration)) : 0,
    thumbnail: thumbnailOf(info),
    live: info.is_live === true || info.live_status === 'is_live',
    audioOnly: (formats.length ? formats : [info]).every((f) => f.vcodec === 'none'),
    entry: info,
  };
}

/** قائمة الفيديوهات من نتيجة yt-dlp: فيديو واحد أو قائمة (والقوائم اللي جوّا بعض بتنفرد) */
function itemsFrom(info) {
  if (!info) return [];
  if (!isList(info)) {
    const item = itemFrom(info, info.id);
    // المستخرج العام بيرقّم الفيديو الوحيد بالصفحة: "العنوان (1)"
    if (/^(?:Generic|HTML5MediaEmbed)$/.test(info.extractor_key)) item.title = item.title.replace(/ \(1\)$/, '');
    return [item];
  }
  const entries = (info.entries || []).filter(Boolean);
  return entries.flatMap((entry, i) => {
    if (isList(entry) && entry.entries) return itemsFrom(entry);
    // فيديوهات محذوفة أو خاصة جوّا القائمة
    if (/^\[(?:private|deleted) video\]$/i.test(entry.title || '')) return [];
    return [itemFrom(entry, `${info.title || 'فيديو'} ${i + 1}`)];
  });
}

module.exports = { sniffMedia, pageInfo, mediaLinks, groupLinks, mediaExt, responseKind, playlistChildren, itemsFrom };
