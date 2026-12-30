'use strict';

/** صفحة فيها أكتر من فيديو: منشيل الإعلانات والمقاطع التمهيدية، ومنختار الأساسي إذا كان واضح. */

const path = require('path');

const AD_HOST =
  /(?:^|\.)(?:doubleclick\.net|googlesyndication\.com|googleadservices\.com|2mdn\.net|adnxs\.com|adform\.net|moatads\.com|adsrvr\.org|amazon-adsystem\.com|serving-sys\.com|flashtalking\.com|teads\.tv|taboola\.com|outbrain\.com|spotxchange\.com|springserve\.com|innovid\.com|smartadserver\.com|pubmatic\.com|rubiconproject\.com|exoclick\.com|trafficjunky\.net|adsafeprotected\.com|yandexadexchange\.net)$/i;
const AD_PATH = /(?:^|[/_.-])(?:ads?|adverts?|advertisements?|commercials?|sponsors?|vast|vpaid|(?:pre|mid|post)-?roll)(?=[/_.-]|\d*$)/i;
/** اسم الملف كله، حتى ما ننخدع بـ intro-to-python.mp4 */
const CLIP_NAME = /(?:^|[_-])(?:intro|outro|bumper|trailer|teaser|promo)[_-]?\d*\.\w+$/i;

/** الإعلان والتمهيدي قصار. فيديو طويل باسم ملف فيه intro بيضل */
const SHORT_S = 90;
/** الباقي لازم يكون أقصر بكتير حتى نعتبر الأطول هو الأساسي */
const CLEAR = 0.34;

function linksOf({ entry }) {
  return [entry.url, ...(entry.formats || []).map((f) => f.url)].filter((url) => /^https?:/i.test(url || ''));
}

function isAd(item) {
  const links = linksOf(item).map((url) => new URL(url));
  if (links.some((u) => AD_HOST.test(u.hostname))) return true;
  return links.length > 0 && (!item.duration || item.duration <= SHORT_S) && links.every((u) => AD_PATH.test(u.pathname) || CLIP_NAME.test(path.posix.basename(u.pathname)));
}

/** Reddit بيحمّل نفس الفيديو من رابطين: ملف كامل، وصورة بلا صوت (DASH_600_K). منخلّي الكامل */
function oneOfEach(items) {
  const best = new Map();
  for (const item of items) {
    const link = linksOf(item).map((url) => new URL(url)).find((u) => /(?:^|\.)redd\.it$/i.test(u.hostname));
    const key = link ? link.pathname.split('/')[1] : item;
    const silent = !!link && /\/DASH_\w+(?:\.mp4)?$/i.test(link.pathname);
    if (!best.has(key) || (best.get(key).silent && !silent)) best.set(key, { item, silent });
  }
  return [...best.values()].map(({ item }) => item);
}

/**
 * @param {object[]} items عناصر نفس الصفحة، ومددهم معروفة قد ما بنقدر
 * @returns {object[]} واحد = الأساسي، وأكتر = مش واضح والمستخدم بيختار
 */
function mainItems(items) {
  const real = oneOfEach(items.filter((item) => !isAd(item)));
  if (!real.length) return items; // كلهم شكلهم إعلانات؟ التخمين غلط
  if (real.length === 1) return real;
  const known = real.filter((item) => item.duration > 0);
  if (known.length < real.length) return real;
  const [longest, second] = [...known].sort((a, b) => b.duration - a.duration);
  return second.duration <= SHORT_S && second.duration <= longest.duration * CLEAR ? [longest] : real;
}

module.exports = { AD_HOST, mainItems };
