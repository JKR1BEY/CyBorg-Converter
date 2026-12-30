'use strict';

/** أسباب فشل التنزيل: منصنّف مخرجات yt-dlp، ولكل سبب رسالة عربية واضحة. */

/**
 * بالترتيب: الأدق أولاً. مثلاً "Sign in to confirm you're not a bot" حماية من الموقع مش تسجيل دخول.
 * الفحص على سطر الخطأ بعد حذف الروابط، حتى كلمة login برابط ما تغيّر السبب.
 */
const RULES = [
  ['fragments', /Got error: HTTP Error 4\d\d.{0,80}Giving up/i], // جزء محذوف من الموقع، والباقي شغّال
  ['cookies-locked', /could not copy .*cookie database/i],
  ['cookies-protected', /failed to decrypt with DPAPI/i],
  ['cookies-missing', /could not find .*(?:cookies|profile)|no such (?:browser|profile)/i],
  ['space', /No space left|ENOSPC|disk full|not enough space/i],
  ['denied', /Permission denied|Access is denied|Errno 13|EACCES|EPERM|unable to open for writing|unable to create directory|Read-only file system/i],
  ['path', /File name too long|Errno 36|path too long|Errno 22/i],
  ['drm', /\bDRM\b/i],
  ['piracy', /primarily used for piracy/i],
  ['no-audio', /unable to obtain file audio codec/i],
  ['paid', /requires payment|join this channel|members[- ]only|premium members|(?:only|exclusive).{0,40}(?:subscribers?|members|premium)|(?:must be|need to be) (?:a )?subscri|need to (?:purchase|rent|buy)|paywall/i],
  ['geo', /(?:not|n't).{0,30}available.{0,20}(?:in|from) your (?:country|location|region)|geo.?restrict|in your country|HTTP Error 451|IP address is blocked from accessing this post/i],
  ['blocked', /not a bot|HTTP Error (?:403|429)|too many requests|rate.?limit|captcha|cloudflare|anti-bot|unusual traffic|empty media response|IP address is unable|unexpected response from webpage/i],
  ['upcoming', /will begin in|premieres in|is scheduled for|not started yet|is processing/i],
  ['not-live', /not currently live|livestream has ended|broadcast is no longer/i],
  ['format', /requested format.{0,10}not available/i],
  ['login', /HTTP Error 401|log.?in\b|logged.?(?:in|out)|sign in|registered users|requires? authenti|authentication is required|--cookies|age.?restrict|confirm your age|private|not authorized|protected tweet|password|unreachable|do not have permission/i],
  ['removed', /video unavailable|(?:not|n't|no longer) (?:be )?available|is unavailable|been (?:removed|deleted|suspended)|terminated|HTTP Error (?:404|410)|does not exist|not found\.?\s*$|status code \d+/im],
  ['no-video', /no (?:video|media|formats?)\b.{0,30}found|no video in|is not a video|does not have any videos|unsupported url|no video could be/i],
  ['rejected', /HTTP Error 4\d\d/i],
  ['timeout', /timed out|timeout/i],
  ['host', /HTTP Error 5\d\d/i],
  ['network', /proxy|tunnel|failed to resolve|getaddrinfo|connection|remote end closed|incompleteread|giving up after|network|ssl|unable to download/i],
  ['ffmpeg', /ffmpeg|ffprobe|postprocess|conversion failed/i],
];

const MESSAGES = {
  invalid: 'الرابط مش صالح. انسخه من جديد وجرّب.',
  scheme: 'بس روابط الإنترنت (http و https) بتنزل. ملفات جهازك مش مسموحة هون.',
  internal: 'هالرابط بيوصل لعنوان داخلي (جهازك أو شبكتك)، فانرفض للأمان.',
  offline: 'ما في إنترنت. تأكد من الاتصال وجرّب مرة تانية.',
  host: 'الموقع ما عم يرد. تأكد من الرابط أو جرّب بعد شوي.',
  network: 'انقطع الاتصال بالموقع. تأكد من الإنترنت وجرّب مرة تانية.',
  timeout: 'الموقع تأخر كتير بالرد. جرّب مرة تانية.',
  'no-video': 'ما في فيديو بهالرابط.',
  login: 'الفيديو بده تسجيل دخول.',
  paid: 'الفيديو مدفوع أو للمشتركين بس.',
  drm: 'الفيديو محمي بـ DRM، فما بينحمّل.',
  geo: 'الفيديو مش متاح ببلدك أو من شبكتك.',
  removed: 'الفيديو محذوف أو ما عاد متاح (404).',
  blocked: 'الموقع رفض الطلب هلق. استنى شوي وجرّب مرة تانية.',
  rejected: 'الموقع رفض هالرابط. تأكد إنه كامل وإنه الفيديو لسا موجود.',
  upcoming: 'الفيديو لسا ما انعرض. جرّب بعد ما يبلّش.',
  live: 'هاد بث مباشر لسا شغّال. جرّب بعد ما يخلص.',
  'not-live': 'البث خلص أو مش شغّال هلق.',
  piracy: 'هالموقع مش مدعوم.',
  unsupported: 'الموقع مش مدعوم حالياً. ممكن يشتغل بعد تحديث محرّك التنزيل.',
  format: 'الجودة المطلوبة مش متاحة لهالفيديو. جرّب جودة تانية.',
  'no-audio': 'الفيديو ما فيه صوت.',
  'audio-only': 'هالرابط فيه صوت بس. اختار MP3.',
  nested: 'هاد الخيار قائمة كاملة. اختاره لحاله حتى تشوف شو فيها.',
  incomplete: 'في أجزاء ناقصة من الفيديو عند الموقع نفسه، فما انحفظ.',
  space: 'مساحة القرص ما بتكفي لحفظ الفيديو. فضّي مساحة أو اختار قرص تاني.',
  denied: 'ما عندنا صلاحية نكتب بمجلد الحفظ. اختار مجلد تاني.',
  path: 'مسار الحفظ طويل أو غير صالح. اختار اسم أو مجلد أقصر.',
  ffmpeg: 'صار خطأ بتجهيز الفيديو (ffmpeg). جرّب جودة تانية.',
  tool: 'أداة التنزيل (yt-dlp) ما عم تشتغل. أعد تثبيت البرنامج.',
  'cookies-locked': 'المتصفح مفتوح وقافل على تسجيل الدخول. سكّره وجرّب، أو اختار Firefox من الإعدادات.',
  'cookies-protected': 'هالمتصفح ما بيسمح لبرامج تانية تقرأ تسجيل الدخول. اختار Firefox من الإعدادات.',
  'cookies-missing': 'ما لقينا تسجيل دخول بالمتصفح المختار. غيّره من الإعدادات.',
  unknown: 'ما نزل الفيديو. جرّب مرة تانية.',
};

/** أسباب ما بيفيد معها ولا مرحلة تانية */
const FINAL = new Set([
  'cancelled', 'invalid', 'scheme', 'internal', 'offline', 'drm', 'paid', 'geo', 'removed', 'upcoming', 'live', 'not-live',
  'piracy', 'space', 'denied', 'path', 'tool', 'cookies-locked', 'cookies-protected', 'cookies-missing',
]);

/** إذا فشلت كل المراحل، منعرض السبب الأوضح بينها */
const CLARITY = ['login', 'blocked', 'rejected', 'host', 'unsupported', 'timeout', 'network', 'format', 'no-video', 'unknown'];

class DownloadError extends Error {
  constructor(code, { message, detail = '', ...extra } = {}) {
    super(message || MESSAGES[code] || MESSAGES.unknown);
    Object.assign(this, { code, detail, ...extra });
  }
}

/** أسطر الخطأ بدون روابط (الرابط ممكن يكون فيه رمز خاص) */
function errorLines(stderr) {
  const lines = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter((l) => /^ERROR:/.test(l));
  return (errors.length ? errors : lines.slice(-3)).join('\n').replace(/https?:\/\/\S+/gi, '[رابط]').slice(-1200);
}

/** engineFault: خطأ بكود yt-dlp نفسه (الموقع تغيّر) — ممكن نسخة تانية تحلّه */
function classify(stderr) {
  const detail = errorLines(stderr);
  // الوسيط ما قدر يتصل: yt-dlp بيعتبرها خطأ عنده وبيطلب تبليغ عنها
  const offline = /proxy|tunnel connection/i.test(detail);
  const engineFault = !offline && /please report this issue|unable to extract|unable to solve js/i.test(detail);
  const rule = RULES.find(([, re]) => re.test(detail));
  // فيسبوك وانستغرام: "يا إما بده حساب، يا إما الموقع تغيّر". الأول هو الغالب، والتاني منجرّب معه تحديث الأداة
  if (/without being logged-in/i.test(detail)) return { code: 'login', detail, engineFault };
  // خطأ بكود yt-dlp بيجي معه كلام عام (نصيحة --cookies مثلاً)، فالسبب إنه الموقع تغيّر
  if (engineFault && (!rule || ['login', 'network', 'ffmpeg'].includes(rule[0]))) {
    return { code: 'unsupported', detail, engineFault };
  }
  return { code: rule ? rule[0] : 'unknown', detail, engineFault };
}

function clearest(errors) {
  const rank = (e) => (FINAL.has(e.code) ? -1 : CLARITY.indexOf(e.code) + 1 || 99);
  return [...errors].sort((a, b) => rank(a) - rank(b))[0];
}

module.exports = { DownloadError, MESSAGES, FINAL, classify, clearest };
