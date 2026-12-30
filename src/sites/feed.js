'use strict';

/** قراءة RSS البودكاست ومطابقة الحلقات. الملف ممكن يكون كم ميغا، فبيشتغل بخيط لحاله حتى ما تعلق الواجهة. */

const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

function decode(text) {
  return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name.toLowerCase()] || all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
  });
}

/** للمقارنة: حروف وأرقام بس، بدون تشكيل ولا فرق بين الحروف الكبيرة والصغيرة */
function plain(text) {
  return decode(String(text || '')).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function field(xml, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  if (!m) return '';
  const raw = m[1].trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(raw);
  return (cdata ? decode(cdata[1]) : decode(raw)).trim();
}

/** 3725 أو 62:05 أو 1:02:05 */
function seconds(text) {
  const parts = String(text).split(':').map(Number);
  return parts.length <= 3 && parts.every(Number.isFinite) ? Math.round(parts.reduce((sum, n) => sum * 60 + n, 0)) : 0;
}

/** @returns {{ title: string, episodes: { title, duration, url, type, date }[] }} */
function parseFeed(xml) {
  const first = xml.search(/<item[\s>]/i);
  const head = first < 0 ? xml : xml.slice(0, first);
  const episodes = [];
  for (const [item] of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const tag = (/<enclosure\s[^>]*>/i.exec(item) || [''])[0];
    const attr = (name) => decode((new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag) || []).slice(1).find(Boolean) || '').trim();
    const url = attr('url');
    if (!/^https?:\/\//i.test(url)) continue;
    episodes.push({
      title: field(item, 'title') || field(item, 'itunes:title'),
      duration: seconds(field(item, 'itunes:duration')),
      url,
      type: attr('type').toLowerCase(),
      date: Date.parse(field(item, 'pubDate')) || 0,
    });
  }
  return { title: field(head, 'title'), episodes };
}

/** إعلانات البودكاست بتتركّب وقت التنزيل، فالمدة ممكن تفرق شوي */
const closeEnough = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= Math.max(90, b * 0.05);

/** الحلقة نفسها: العنوان مطابق والمدة قريبة */
function findEpisode({ episodes }, { title, duration }) {
  const wanted = plain(title);
  return wanted ? episodes.find((e) => plain(e.title) === wanted && closeEnough(e.duration, duration)) || null : null;
}

/** @returns {Promise<{ title: string, match: object | null, episodes: object[] }>} episodes بس إذا limit */
function readFeed(body, wanted, limit = 0) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { body, wanted, limit } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`feed worker ${code}`)));
  });
}

if (!isMainThread && workerData && workerData.wanted) {
  const { body, wanted, limit } = workerData;
  const bytes = Buffer.from(body);
  const charset = (/^<\?xml[^>]*encoding=["']([\w-]+)/i.exec(bytes.toString('latin1', 0, 200)) || [])[1] || 'utf-8';
  let xml;
  try {
    xml = new TextDecoder(charset).decode(bytes);
  } catch (_) {
    xml = bytes.toString('utf8');
  }
  const feed = parseFeed(xml);
  parentPort.postMessage({ title: feed.title, total: feed.episodes.length, match: findEpisode(feed, wanted), episodes: feed.episodes.slice(0, limit) });
}

module.exports = { findEpisode, parseFeed, plain, readFeed, seconds };
