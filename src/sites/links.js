'use strict';

/** تنظيف الروابط للمواقع الأخرى. المواقع الخمسة الأساسية (isCore) بتضل روابطها متل ما انتسخت بالضبط. */

const CORE = /(?:^|\.)(?:youtube\.com|youtu\.be|youtube-nocookie\.com|instagram\.com|facebook\.com|fb\.watch|tiktok\.com|twitter\.com|x\.com)$/i;

const hostname = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
};

const isCore = (url) => CORE.test(hostname(url));

/** روابط مختصرة: لازم نفتحها حتى نعرف الموقع. t.co وغيره ممكن يوصلوا لموقع أساسي */
const SHORT = /^(?:t\.co|bit\.ly|j\.mp|tinyurl\.com|goo\.gl|is\.gd|v\.gd|ow\.ly|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at|t\.ly|rb\.gy|lnkd\.in|pin\.it|redd\.it|dai\.ly|b23\.tv|tmblr\.co|on\.soundcloud\.com|spotify\.link|spoti\.fi|instagr\.am|fb\.me|dlvr\.it|trib\.al)$/i;
const SHARE = [
  [/(?:^|\.)reddit\.com$/, /^\/(?:r|u|user)\/[^/]+\/s\/\w+/],
  [/(?:^|\.)snapchat\.com$/, /^\/t\/\w+/],
];

function isShort(url) {
  const host = hostname(url);
  return SHORT.test(host) || SHARE.some(([site, route]) => site.test(host) && route.test(new URL(url).pathname));
}

/** معاملات بتتبّع المستخدم وما بتغيّر الصفحة */
const TRACKING =
  /^(?:utm_\w+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|yclid|ttclid|twclid|igshid|igsh|mc_[ce]id|_hs(?:enc|mi)|mkt_tok|vero_id|oly_\w+_id|wickedid|ref_src|ref_url|rdt_cid|share_id|spm_id_from|vd_source|share_source|share_medium|share_plat|share_session_id|share_tag|share_times|trackingid|tracking_id|trk|lipi|_branch_match_id|_branch_referrer)$/i;

function dropTracking(url) {
  const u = new URL(url);
  const drop = [...u.searchParams.keys()].filter((name) => TRACKING.test(name));
  if (!drop.length) return url; // searchParams بتعيد ترميز الباقي، فما منلمس رابط ما بده تنظيف
  for (const name of drop) u.searchParams.delete(name);
  return u.href;
}

/** نفس المنشور بعنوانه الأساسي على الموقع نفسه */
function canonical(url) {
  const u = new URL(url);
  const tumblr = /^(?!www\.|assets\.|api\.)([\w-]+)\.tumblr\.com$/i.exec(u.hostname);
  const post = tumblr && /^\/post\/(\d+)/.exec(u.pathname);
  if (post) return `https://www.tumblr.com/${tumblr[1]}/${post[1]}`;
  return url;
}

/** علامات عربية ورموز مخفية بتلصق بالرابط بنص منسوخ */
const TAIL = /(?:[\u060c\u061b\u061f\u06d4\u00bb\u200b-\u200f\u202a-\u202e\u2026\u201c-\u201d\ufeff]|%E2%80%8[BEF])+$/i;

function trimTail(url) {
  let text = url.replace(TAIL, '');
  // قوس بآخر الرابط إله قوس مفتوح جوّاه (ويكيبيديا): extractUrl بيشيله
  if ((text.match(/\(/g) || []).length === (text.match(/\)/g) || []).length + 1) text += ')';
  return text;
}

/** تنظيف بدون إنترنت */
function cleanLink(url) {
  if (isCore(url)) return url;
  try {
    return canonical(dropTracking(trimTail(url)));
  } catch (_) {
    return url;
  }
}

/**
 * الرابط النهائي: المختصر بينفتح (عبر وسيط الفحص، وكل تحويلة بتنفحص)، وبعدها بينتنظف.
 * إذا ما انفتح منرجّع الرابط نفسه، ومراحل البحث بتجرّب فيه.
 */
async function openLink(link, { guard, signal }) {
  const url = cleanLink(link);
  if (isCore(url) || !isShort(url)) return url;
  try {
    const res = await guard.get(url, { signal, maxBytes: 64 * 1024, timeoutMs: 10000, redirects: 8 });
    if (res.url !== url) return cleanLink(res.url);
    // بعض الخدمات بتحوّل بصفحة مش بـ redirect
    const refresh = /<meta[^>]+http-equiv=["']?refresh["']?[^>]+url=([^"'>\s]+)/i.exec(res.body.toString('utf8'));
    return refresh ? cleanLink(new URL(refresh[1].replace(/&amp;/g, '&'), url).href) : url;
  } catch (_) {
    return url;
  }
}

module.exports = { cleanLink, isCore, openLink };
