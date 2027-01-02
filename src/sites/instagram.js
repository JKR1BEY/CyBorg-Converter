'use strict';

/**
 * روابط Instagram: أي شكل فيه رمز منشور بيصير رابط المنشور المباشر. التنزيل نفسه ما بيتغيّر.
 * Instagram بيرد على المنشور الخاص وعلى المحذوف نفس الرد لأي زائر بدون حساب، فما منقدر نميّز بينهم.
 */

const { DownloadError } = require('../dlerrors');

const HOST = /^(?:[\w-]+\.)*instagram\.com$/i;
/** /p/رمز أو /reel/ أو /reels/ أو /tv/، ومعه اسم حساب قبله أو لا. /reels/audio صفحة صوت و /share إله رموز تانية */
const POST = /^(?:\/(?!share\/)[^/]+)?\/(?:p|tv|reels?(?!\/audio(?:\/|$)))\/([\w-]{5,})(?:\/|$)/i;
const SAVED = /^\/(?:[^/]+\/)?saved(?:\/|$)/i;

const OPEN_POST = 'افتح الفيديو نفسه ثم أعد المحاولة';
const PRIVATE = 'هذا الفيديو من حساب خاص ولا يمكن تحميله';

function parse(url) {
  try {
    const u = new URL(url);
    if (!HOST.test(u.hostname)) return null;
    // بدون تسجيل دخول الموقع بيحوّل لصفحة الدخول، والمنشور بيضل بـ next
    const next = /^\/accounts\/login\/?$/i.test(u.pathname) && u.searchParams.get('next');
    if (!next) return u;
    const target = new URL(next, u);
    return HOST.test(target.hostname) ? target : u;
  } catch (_) {
    return null;
  }
}

/** رابط المنشور المباشر، أو الرابط نفسه إذا ما فيه منشور. صفحة المحفوظات لحالها بترمي خطأ واضح */
function postLink(url) {
  const u = parse(url);
  if (!u) return url;
  const post = POST.exec(u.pathname);
  if (post) return `https://www.instagram.com/p/${post[1]}/`;
  if (SAVED.test(u.pathname)) throw new DownloadError('open-post', { message: OPEN_POST });
  return url;
}

/** نفس الخطأ، بس المنشور اللي ما بينفتح بدون حساب إله رسالة أوضح */
function explain(url, err) {
  if (!parse(url) || !(err instanceof DownloadError) || err.code !== 'login') return err;
  const { code, detail, cause } = err;
  return new DownloadError(code, { message: PRIVATE, detail, cause });
}

module.exports = { postLink, explain };
