'use strict';

/* اختبار التنزيل: الرابط والاسم وأسباب الفشل، وبعدها تنزيل حقيقي بكل المراحل من موقع على نفس الجهاز (بدون إنترنت).
   التشغيل: node test/download.test.js */

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const {
  DOWNLOAD_TARGETS, DownloadSession, downloadArgs, downloadTarget, extractUrl, formatEta, formatSpeed, hostOf, progressReader,
  safeFileBase, saveErrorMessage,
} = require('../src/download');
const { FINAL, MESSAGES, classify, clearest, DownloadError } = require('../src/dlerrors');
const { getFfmpeg, mediaInfo } = require('../src/engine/media');
const { NetGuard } = require('../src/netguard');
const { groupLinks, itemsFrom, mediaLinks, pageInfo, playlistChildren, responseKind, sniffMedia } = require('../src/videofind');
const { BUNDLED_EXE, asciiJson, commonArgs } = require('../src/ytdlp');
const { makeFiles, serve } = require('./mediaserver');

let count = 0;
const ok = (label) => {
  count += 1;
  console.log(`  OK  ${label}`);
};

/* ------------------------------ بدون تنزيل ------------------------------ */

function linkTest() {
  const links = {
    'شوف هذا الفيديو https://youtu.be/dQw4w9WgXcQ?t=10.': 'https://youtu.be/dQw4w9WgXcQ?t=10',
    'https://www.tiktok.com/@user/video/1234567890': 'https://www.tiktok.com/@user/video/1234567890',
    '(https://www.instagram.com/reel/ABC123/)': 'https://www.instagram.com/reel/ABC123/',
    'أي موقع: http://videos.example.org/watch/عربي?id=5': 'http://videos.example.org/watch/عربي?id=5',
    'ما في رابط هنا': '',
    'file:///C:/Windows/win.ini': '',
    '': '',
  };
  for (const [text, url] of Object.entries(links)) assert.strictEqual(extractUrl(text), url);
  assert.strictEqual(hostOf('https://www.youtube.com/watch?v=1'), 'youtube.com');
  assert.strictEqual(hostOf('نص عادي'), '');
  ok('أي رابط http أو https بينقرأ من النص المنسوخ');
}

function targetsTest() {
  assert.strictEqual(DOWNLOAD_TARGETS.map((t) => t.id).join(), 'video1080,video720,video480,video360,video,audio');
  assert.ok(downloadTarget('video1080').ext === 'mp4' && downloadTarget('audio').ext === 'mp3');
  const value = (args, name) => args[args.indexOf(name) + 1];
  const staging = 'D:\\مجلد مع مسافات\\.fctmp-dl-x';
  for (const { id, height, best } of DOWNLOAD_TARGETS) {
    const args = downloadArgs(id, staging);
    if (id === 'audio') assert.ok(args.includes('-x') && value(args, '--audio-format') === 'mp3');
    else {
      assert.strictEqual(value(args, '-S'), `lang,${best ? 'res' : `res:${height}`},fps,vcodec:h264,acodec:aac`);
      assert.strictEqual(value(args, '--merge-output-format'), 'mp4');
    }
    // الاسم النهائي (عربي أو فيه %) ما بيوصل لـ yt-dlp، وكل ملفاته بمجلد مؤقت على قرص الوجهة
    assert.ok(value(args, '-o') === 'media.%(ext)s' && args.includes(`home:${staging}`) && args.includes(`temp:${staging}`));
    assert.ok(args.includes('--no-playlist') && args.includes('--abort-on-unavailable-fragments'));
  }
  const common = commonArgs({ proxy: 'http://127.0.0.1:1', cookies: '' });
  assert.ok(common.includes('--ignore-config') && common.includes('--no-plugin-dirs') && value(common, '--proxy') === 'http://127.0.0.1:1');
  assert.ok(!common.includes('--cookies-from-browser'), 'خيار تسجيل الدخول مطفي');
  assert.strictEqual(value(commonArgs({ cookies: 'firefox' }), '--cookies-from-browser'), 'firefox');
  assert.strictEqual(asciiJson({ a: 'عربي 🎬' }), '{"a":"\\u0639\\u0631\\u0628\\u064a \\ud83c\\udfac"}');
  ok('الخيارات الستة نفسها، والأوامر معزولة عن إعدادات المستخدم');
}

function namesTest() {
  const names = {
    'Me at the zoo': 'Me at the zoo',
    'a/b\\c:d*e?f"g<h>i|j': 'a b c d e f g h i j',
    '   ': 'فيديو',
    'رحلة الشمال: الجزء ١ / كامل؟ 🎬': 'رحلة الشمال الجزء ١ كامل؟ 🎬',
    'CON': '_CON',
    'aux.tutorial': '_aux.tutorial',
    'خلص...': 'خلص',
    '\u202Egpj.exe\u200F': 'gpj.exe',
    'سطر\nتاني\tهون': 'سطر تاني هون',
  };
  for (const [title, name] of Object.entries(names)) assert.strictEqual(safeFileBase(title), name);
  const long = safeFileBase('كلمة '.repeat(60));
  assert.ok(long.length <= 110 && long.endsWith('كلمة'), 'القص عند آخر كلمة كاملة');
  assert.ok(!/[\ud800-\udbff]$/.test(safeFileBase('🎬'.repeat(80))), 'الإيموجي ما بينقسم');
  const deep = `D:\\${'مجلد طويل\\'.repeat(18)}`;
  assert.ok(`${deep}${safeFileBase('كلمة '.repeat(60), deep)} (12).mp4`.length < 260, 'مجلد مساره طويل: الاسم بيقصر حتى ينفتح الملف من ويندوز');
  ok('اسم الملف: الرموز الممنوعة، العربي، الأسماء المحجوزة، والطويل');
}

function progressTest() {
  const seen = [];
  const { onLine, out } = progressReader((p) => seen.push(p));
  onLine('FC_F:[{"format_id":"137","filesize":900,"vcodec":"avc1"},{"format_id":"140","filesize":100,"vcodec":"none"}]');
  onLine('FC_P:"137":{"_percent":50,"speed":3565158,"eta":42,"fragment_count":null}');
  onLine('FC_P:"137":{"_percent":100,"speed":1000,"eta":0,"fragment_count":null}');
  onLine('FC_P:"140":{"_percent":50,"speed":1000,"eta":3,"fragment_count":null}');
  onLine('FC_P:"140":{"_percent":10,"speed":1000,"eta":3,"fragment_count":null}');
  onLine('FC_S:Merger');
  onLine('FC_OUT:D:\\x\\media.mp4');
  onLine('كلام تاني');
  assert.deepStrictEqual(seen.map((p) => p.percent), [45, 90, 95, 95, 99]); // نسبة وحدة، وما بترجع لورا
  assert.strictEqual(`${seen[0].speed} ${seen[0].eta}`, '3.4 MB/s 0:42');
  assert.ok(/دمج/.test(seen[4].note) && out.file === 'D:\\x\\media.mp4');
  assert.deepStrictEqual([formatSpeed(0), formatSpeed(900), formatEta(3725), formatEta(NaN)], ['', '900 B/s', '1:02:05', '']);
  ok('النسبة والسرعة والوقت المتبقي');
}

/** رسائل حقيقية من yt-dlp */
const REASONS = [
  ['blocked', '[youtube] x: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication'],
  ['login', '[youtube] x: Sign in to confirm your age. This video may be inappropriate for some users.'],
  ['login', "[youtube] x: Private video. Sign in if you've been granted access to this video"],
  ['paid', '[youtube] x: Join this channel to get access to members-only content like this video, and other exclusive perks.'],
  ['paid', '[youtube] x: This video is only available to Music Premium members'],
  ['paid', '[youtube] x: This video requires payment to watch.'],
  ['geo', '[youtube] x: The uploader has not made this video available in your country'],
  ['removed', '[youtube] x: Video unavailable'],
  ['removed', '[youtube] x: Video unavailable. This video has been removed by the uploader'],
  ['removed', '[youtube] x: Video unavailable. This video is no longer available because the YouTube account associated with this video has been terminated.'],
  ['upcoming', '[youtube] x: This live event will begin in 3 hours.'],
  ['login', '[facebook] 367: No video found. Check if this post is accessible in your browser without being logged-in. If it is not, then use --cookies-from-browser or --cookies for the authentication. Otherwise, if the post is accessible in browser without being logged-in, please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out'],
  ['login', '[Instagram] a: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in. If it is not, then use --cookies-from-browser or --cookies for the authentication. Otherwise, if the post is accessible in browser without being logged-in, please report this issue on'],
  ['blocked', '[Instagram] a: The webpage request was redirected to the login page. You have exceeded the rate-limit for accessing posts anonymously. Use --cookies-from-browser or --cookies for the authentication'],
  ['login', '[Reddit] 6rrwyj: Account authentication is required. Use --cookies-from-browser or --cookies'],
  ['removed', '[dailymotion] x2iuewm: Not found.'],
  ['geo', '[TikTok] 674: Your IP address is blocked from accessing this post'],
  ['removed', '[TikTok] 674: Video not available, status code 10231; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling'],
  ['login', '[TikTok] 674: You do not have permission to view this post. Log into an account that has access. Use --cookies'],
  ['login', '[vimeo] 76979871: The web client only works when logged-in. Use --cookies, --cookies-from-browser'],
  ['login', '[generic] Unable to download webpage: HTTP Error 401: Unauthorized (caused by <HTTPError 401: Unauthorized>)'],
  ['blocked', '[vimeo] 54469442: Got HTTP Error 403 when using impersonate target chrome; please report this issue on'],
  ['no-video', '[twitter] 1: No video could be found in this tweet'],
  ['no-video', '[Instagram] a: There is no video in this post'],
  ['login', '[twitter] 1: NSFW tweet requires authentication. Use --cookies'],
  ['no-video', 'Unsupported URL: https://example.com/login/cookies'],
  ['drm', '[x] a: This video is DRM protected'],
  ['drm', '[DRM] The requested site is known to use DRM protection. It will NOT be supported.'],
  ['unsupported', '[foo] a: Unable to extract video data; please report this issue on  https://github.com/yt-dlp/yt-dlp/issues?q= , filling out'],
  ['network', "[generic] Unable to download webpage: ('Unable to connect to proxy', OSError('Tunnel connection failed: 502 Bad Gateway'))"],
  ['rejected', '[Bluesky] 3l4: Unable to download JSON metadata: HTTP Error 400: Bad Request (caused by <HTTPError 400: Bad Request>)'],
  ['host', '[generic] Unable to download webpage: HTTP Error 503: Service Unavailable (caused by <HTTPError 503: Service Unavailable>)'],
  ['timeout', 'Unable to download webpage: timed out'],
  ['removed', '[generic] Unable to download webpage: HTTP Error 404: Not Found'],
  ['format', '[youtube] x: Requested format is not available. Use --list-formats'],
  ['space', 'ffmpeg: No space left on device'],
  ['denied', 'unable to open for writing: Permission denied'],
  ['path', 'File name too long'],
  ['no-audio', 'Postprocessing: WARNING: unable to obtain file audio codec with ffprobe'],
  ['no-video', '[generic] x: No video formats found!; please report this issue on'],
  ['cookies-protected', 'Failed to decrypt with DPAPI. See  https://github.com/yt-dlp/yt-dlp/issues/10927  for more info'],
  ['cookies-locked', 'Could not copy Chrome cookie database. See  https://github.com/yt-dlp/yt-dlp/issues/7271  for more info'],
];

async function reasonsTest() {
  for (const [code, text] of REASONS) assert.strictEqual(classify(`WARNING: x\nERROR: ${text}`).code, code, text);
  // الأسباب المطلوبة كلها إلها رسالة خاصة فيها
  const needed = { 'no-video': /ما في فيديو/, login: /تسجيل دخول/, drm: /DRM/, geo: /بلدك/, removed: /محذوف/, offline: /ما في إنترنت/, unsupported: /مش مدعوم/ };
  for (const [code, text] of Object.entries(needed)) assert.ok(text.test(MESSAGES[code]), code);
  for (const code of FINAL) assert.ok(code === 'cancelled' || MESSAGES[code], code);
  const { detail } = classify('ERROR: [x] https://site.com/v?token=SECRET: Unsupported URL: https://site.com/v?token=SECRET');
  assert.ok(!/SECRET|site\.com/.test(detail), 'الرابط ما بينكتب بالسجل');
  assert.strictEqual(clearest(['no-video', 'login', 'unknown'].map((c) => new DownloadError(c))).code, 'login');
  const full = await saveErrorMessage(Object.assign(new Error('x'), { code: 'ENOSPC' }), 'D:\\Videos\\x.mp4');
  assert.ok(/D:/.test(full) && /مساحة القرص/.test(full));
  ok(`${REASONS.length} رسالة حقيقية من yt-dlp، وكل وحدة طلع سببها الصحيح`);
}

function scanTest() {
  const html = `<title>عنوان &amp; تاني</title><meta property="og:image" content="/t.jpg"><base href="https://cdn.example.com/v/">
    <a href="a-360.mp4?x=1&amp;y=2"></a><script>{"u":"https:\\/\\/cdn.example.com\\/v\\/a-720.mp4","p":"https:\\/\\/x.com\\/preview\\/s.mp4","m":"https%3A%2F%2Fe.org%2Flive%2Findex.m3u8"}</script>`;
  const links = mediaLinks(html, 'https://example.com/page');
  assert.deepStrictEqual(links, ['https://cdn.example.com/v/a-360.mp4?x=1&y=2', 'https://cdn.example.com/v/a-720.mp4', 'https://e.org/live/index.m3u8']);
  assert.deepStrictEqual(groupLinks(links).map((g) => [g.files.map((f) => f.height).join(), g.manifest]), [['360,720', ''], ['', 'https://e.org/live/index.m3u8']]);
  assert.deepStrictEqual(pageInfo(html, 'https://example.com/page'), { title: 'عنوان & تاني', thumbnail: 'https://example.com/t.jpg' });

  const bytes = (text) => Buffer.from(text.padEnd(300, '\0'), 'latin1');
  const types = { '\0\0\0\x20ftypisom': 'video', '\0\0\0\x20ftypM4A ': 'audio', '\x1a\x45\xdf\xa3': 'video', '#EXTM3U\n': 'hls', '<?xml version="1.0"?><MPD ': 'dash', '%PDF-1.4': '', '<!doctype html>': '', ID3: 'audio' };
  for (const [head, type] of Object.entries(types)) assert.strictEqual(sniffMedia(bytes(head)), type, JSON.stringify(head));

  const kind = (url, contentType, resourceType, size) => responseKind({ url, contentType, resourceType, size });
  assert.strictEqual(kind('https://e.com/a', 'application/x-mpegURL', 'xhr'), 'hls');
  assert.strictEqual(kind('https://e.com/a.mp4', 'video/mp4', 'media', 5e6), 'video');
  assert.strictEqual(kind('https://e.com/seg-1.m4s', 'video/mp4', 'xhr', 5e6), '', 'جزء من بث');
  assert.strictEqual(kind('https://e.com/a.mp4', 'video/mp4', 'media', 900), '', 'فيديو فاضي');
  assert.strictEqual(kind('https://x.doubleclick.net/a.mp4', 'video/mp4', 'media', 5e6), '', 'إعلان');
  const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="au.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/v.m3u8\n';
  assert.deepStrictEqual(playlistChildren(master, 'https://e.com/x/m.m3u8').sort(), ['https://e.com/x/au.m3u8', 'https://e.com/x/low/v.m3u8']);

  const items = itemsFrom({
    _type: 'playlist', title: 'قناة',
    entries: [
      { _type: 'url', url: 'https://e.com/1', title: 'أول', duration: 61.4, thumbnails: [{ url: 'https://e.com/s.jpg', width: 100 }, { url: 'https://e.com/m.jpg', width: 320 }] },
      { _type: 'url', url: 'https://e.com/2', title: '[Private video]' },
      { _type: 'url', url: 'https://e.com/3', live_status: 'is_live' },
      null,
      { _type: 'playlist', entries: [{ title: 'جوّا', formats: [{ vcodec: 'none' }] }] },
    ],
  });
  assert.deepStrictEqual(items.map((i) => [i.title, i.duration, i.thumbnail, i.live, i.audioOnly]), [
    ['أول', 61, 'https://e.com/m.jpg', false, false],
    ['قناة 3', 0, '', true, false],
    ['جوّا', 0, '', false, true],
  ]);
  ok('قراءة الصفحة ونوع الملف والقوائم');
}

/* ------------------------------ تنزيل حقيقي ------------------------------ */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-dl-'));
const tempRoot = path.join(root, 'temp');
const out = path.join(root, 'فيديوهات');
let site;
let cdn;

const noTools = { exe: BUNDLED_EXE, version: 'test', update: async () => false, older: () => false, broken: () => false, worked() {} };

async function withSession(options, fn) {
  const guard = options.guard || new NetGuard({ allow: [site.host, cdn.host.replace('127.0.0.1', 'localhost')] });
  const stages = [];
  const logs = [];
  const session = await new DownloadSession({
    tools: noTools,
    tempRoot,
    onStage: (stage) => stages.push(stage),
    log: (event, data) => logs.push(JSON.stringify([event, data])),
    ...options,
    guard,
  }).open();
  try {
    return await fn(session, { stages, logs, guard });
  } finally {
    await session.close();
  }
}

/** دقة الفيديو وترميزه من الملف نفسه */
async function look(file) {
  const { video, audio, container, duration } = await mediaInfo(file);
  const text = spawnSync(getFfmpeg(), ['-hide_banner', '-i', file], { encoding: 'utf8', windowsHide: true }).stderr;
  return { video, audio, mp4: /\bmp4\b/.test(container), duration: Math.round(duration), size: (/Video: .*?\b(\d{2,5}x\d{2,5})\b/.exec(text) || [])[1] };
}

const leftovers = (dir) => fs.readdirSync(dir).filter((name) => name.startsWith('.fctmp'));

/** رابط ← ملف محفوظ. expected: المرحلة، العنوان، والمواصفات */
async function saves(route, targetId, expected) {
  await withSession({}, async (session, { stages }) => {
    const { items } = await session.find(site.url + route);
    assert.strictEqual(items.length, 1, route);
    const dir = path.join(out, `${route.replace(/\W+/g, '-')}${targetId}`);
    const seen = [];
    const { file, missing } = await session.download(items[0], { outFile: path.join(dir, `ملف.${downloadTarget(targetId).ext}`), targetId, onProgress: (p) => seen.push(p) });
    const got = { stage: stages[stages.length - 1], title: items[0].title, missing, ...(await look(file)) };
    for (const [name, value] of Object.entries(expected)) assert.deepStrictEqual(got[name], value, `${route} ${name}: ${JSON.stringify(got)}`);
    assert.strictEqual(seen[seen.length - 1].percent, 100, route);
    assert.deepStrictEqual(fs.readdirSync(dir), [path.basename(file)], 'ما ضل غير الملف');
  });
}

/** رابط لازم يفشل بهالسبب */
async function fails(link, code, targetId = 'video') {
  const dir = path.join(out, `fail-${link.replace(/\W+/g, '-').slice(-40)}`);
  const err = await withSession({}, async (session) => {
    const { items } = await session.find(link.startsWith('/') ? site.url + link : link);
    await session.download(items[0], { outFile: path.join(dir, `x.${downloadTarget(targetId).ext}`), targetId });
  }).then(() => null, (e) => e);
  assert.ok(err instanceof DownloadError && err.code === code, `${link}: ${err && (err.code || err.stack)}`);
  assert.ok(!fs.existsSync(dir) || !fs.readdirSync(dir).length, `${link}: ضل ملف`);
}

/** وسيط بينقطع عنه الإنترنت لما بدنا، بدون ما نلمس شبكة الجهاز */
class Flaky extends NetGuard {
  cut() {
    this.down = true;
    for (const socket of this.sockets) if (socket.remotePort === Number(site.host.split(':')[1])) socket.destroy();
  }

  async connect(host, port) {
    if (!this.down) return super.connect(host, port);
    this.lastFailure = { host, code: 'ENOTFOUND' };
    if (this.onFailure) this.onFailure();
    throw Object.assign(new Error('offline'), { code: 'ENOTFOUND' });
  }

  async isOnline() {
    return !this.down;
  }
}

const CASES = {
  'رابط ملف مباشر (mp4) بأفضل جودة': () => saves('/media/clip.mp4', 'video', { stage: 'site', title: 'clip', video: 'h264', audio: 'aac', mp4: true, duration: 2 }),
  'رابط بلا امتداد معروف وملف بنوع غلط': async () => {
    await saves('/download.php', 'video', { video: 'h264', mp4: true });
    await saves('/bin', 'video', { video: 'h264', mp4: true });
    await saves('/hop', 'video', { video: 'h264', title: 'clip' });
  },
  'صفحة عادية فيها فيديو مضمّن': () => saves('/embed', 'video720', { title: 'صفحة فيها فيديو', size: '320x240', mp4: true }),
  'فيديو مكتوب بإعدادات المشغّل بس (المرحلة التالتة)': () => saves('/config', 'video', { stage: 'direct', title: 'فيديو من الإعدادات', size: '720x1280', duration: 4 }),
  'نفس الفيديو بكذا جودة بيبين مرة وحدة وبتزبط الجودة': async () => {
    await saves('/variants', 'video360', { stage: 'direct', size: '640x360' });
    await saves('/variants', 'video', { size: '1280x720' });
  },
  'HLS: الجودة المطلوبة، و MP3': async () => {
    await saves('/media/master.m3u8', 'video360', { size: '640x360', video: 'h264', mp4: true, duration: 4 });
    await saves('/media/master.m3u8', 'video720', { size: '720x1280' });
    await saves('/media/master.m3u8', 'audio', { audio: 'mp3', video: '' });
  },
  'DASH (mpd)': () => saves('/media/dash.mpd', 'video', { video: 'h264', audio: 'aac', mp4: true, duration: 2 }),
  'ترميز ما بينحط بـ MP4 (VP8) بيتحوّل لوحده': () => saves('/media/old.webm', 'video', { video: 'h264', audio: 'aac', mp4: true }),
  'رابط صوت، وفيديو بلا صوت': async () => {
    await saves('/media/song.m4a', 'audio', { audio: 'mp3' });
    await saves('/media/silent.mp4', 'video', { video: 'h264', audio: '' });
    await fails('/media/silent.mp4', 'no-audio', 'audio');
  },
  'جزء واحد ناقص عند الموقع بينحفظ مع تنبيه، ونص الفيديو ناقص بينرفض': async () => {
    await saves('/media/gap.m3u8', 'video', { missing: 1 });
    await fails('/media/broken.m3u8', 'incomplete');
  },
  'صفحة بلا فيديو، ورابط PDF': async () => {
    await fails('/empty', 'no-video');
    await fails('/doc.pdf', 'no-video');
  },
  'سبب واضح لكل فشل: محذوف، مرفوض، بث مباشر، DRM، تسجيل دخول': async () => {
    await fails('/media/gone.mp4', 'removed');
    await fails('/login-wall', 'blocked');
    await fails('/media/live.m3u8', 'live');
    await fails('/media/drm.mpd', 'drm');
    await fails('/members', 'login');
  },
  'العناوين الداخلية و file:// مرفوضة، حتى عن طريق redirect': async () => {
    await fails('/to-internal', 'internal');
    await fails('http://192.168.1.1/video.mp4', 'internal');
    await fails('http://localhost:9/video.mp4', 'internal');
    await fails('file:///C:/Windows/win.ini', 'scheme');
  },
  'أكتر من فيديو: قائمة فيها صورة ومدة، وكل واحد بينزل لحاله': () =>
    withSession({}, async (session) => {
      const found = await session.find(`${site.url}/two`);
      assert.deepStrictEqual(found.items.map((i) => i.title), ['فيديوهين 1', 'فيديوهين 2']);
      const previews = session.previews();
      const shown = await Promise.all(found.items.map(previews.get));
      for (const { duration, thumbnail } of shown) assert.ok(duration === 2 && thumbnail.startsWith('data:image/jpeg;base64,'));
      previews.stop();
      assert.strictEqual(await previews.get(found.items[0]), null);
      const { items } = await session.resolve(found.items[1]);
      const { file } = await session.download(items[0], { outFile: path.join(out, 'two', 'x.mp4'), targetId: 'video' });
      assert.strictEqual((await look(file)).size, '640x360');
    }),
  'رابط الملف انتهت مدته: بينجاب واحد جديد': () =>
    withSession({}, async (session) => {
      const { items } = await session.find(`${site.url}/expiring`);
      site.expire();
      const notes = new Set();
      const { file } = await session.download(items[0], { outFile: path.join(out, 'expiring', 'x.mp4'), targetId: 'video', onProgress: (p) => notes.add(p.note) });
      assert.ok(fs.existsSync(file) && [...notes].some((n) => /نجدّد/.test(n || '')));
    }),
  'تسجيل دخول من المتصفح: للموقع نفسه بس، وبدون أي أثر': async () => {
    const link = `${site.url}/members?cdn=${encodeURIComponent(cdn.url.replace('127.0.0.1', 'localhost'))}`;
    await withSession({ browser: 'firefox' }, async (session, { stages, logs }) => {
      const { items } = await session.find(link);
      const { file } = await session.download(items[0], { outFile: path.join(out, 'members', 'x.mp4'), targetId: 'video' });
      assert.ok(fs.existsSync(file) && stages.includes('login') && items[0].title === 'للأعضاء');
      const files = fs.readdirSync(tempRoot, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
      for (const name of files) assert.ok(!fs.readFileSync(name).includes('secret-42'), `cookie محفوظة: ${name}`);
      assert.ok(!logs.join().includes('secret-42'));
    });
    const sent = (server, test) => server.hits.filter((h) => test(h) && /secret-42/.test(h.headers.cookie || '')).length;
    assert.ok(sent(site, (h) => h.path === '/members') > 0);
    assert.strictEqual(sent(cdn, () => true), 0, 'cookie راحت لموقع تاني');
    assert.strictEqual(sent(site, (h) => h.path !== '/members'), 0, 'cookie انبعتت بدون ما الموقع يطلب تسجيل دخول');
  },
  'الإلغاء سريع وما بيترك شي، والملفات القديمة ما بتنلمس': () => {
    const controller = new AbortController();
    const dir = path.join(out, 'cancel');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'clip.keep.txt'), 'x');
    return withSession({ signal: controller.signal }, async (session) => {
      const { items } = await session.find(`${site.url}/media/slow.mp4`);
      let at = 0;
      const err = await session
        .download(items[0], {
          outFile: path.join(dir, 'clip.mp4'),
          targetId: 'video',
          onProgress: (p) => {
            if (p.percent > 0 && !at) {
              at = Date.now();
              controller.abort();
            }
          },
        })
        .then(() => null, (e) => e);
      assert.ok(err && err.cancelled && Date.now() - at < 5000, `${err} ${Date.now() - at}ms`);
      assert.deepStrictEqual(fs.readdirSync(dir), ['clip.keep.txt']);
    });
  },
  'الإنترنت انقطع ورجع: بيكمّل لحاله بدون نقص': () =>
    withSession({ guard: new Flaky({ allow: [site.host] }) }, async (session, { guard }) => {
      const { items } = await session.find(`${site.url}/media/long.m3u8`);
      let highest = 0;
      const { file, missing } = await session.download(items[0], {
        outFile: path.join(out, 'resume', 'x.mp4'),
        targetId: 'video',
        onProgress: ({ percent = 0 }) => {
          assert.ok(percent === 0 || percent >= highest - 1 || guard.wasCut, 'النسبة رجعت لورا');
          highest = Math.max(highest, percent);
          if (guard.wasCut || percent < 25) return;
          guard.wasCut = true;
          guard.cut();
          setTimeout(() => (guard.down = false), 3000);
        },
      });
      assert.ok(guard.wasCut && missing === 0 && (await look(file)).duration === 40);
    }),
  'الإنترنت انقطع وما رجع: رسالة واضحة بدون بقايا': async () => {
    const dir = path.join(out, 'offline');
    const offline = new Flaky({ allow: [site.host] });
    const err = await withSession({ guard: offline, offlineWaitMs: 1000 }, async (session, { guard }) => {
      const { items } = await session.find(`${site.url}/media/long.m3u8`);
      await session.download(items[0], { outFile: path.join(dir, 'x.mp4'), targetId: 'video', onProgress: ({ percent }) => percent > 20 && !guard.down && guard.cut() });
    }).then(() => null, (e) => e);
    assert.ok(err && err.code === 'offline' && err.message === MESSAGES.offline, String(err && err.stack));
    assert.deepStrictEqual(fs.readdirSync(dir), []);
    const start = new Flaky();
    start.down = true;
    const first = await withSession({ guard: start }, (session) => session.find('https://example.com/watch')).then(() => null, (e) => e);
    assert.strictEqual(first.code, 'offline');
  },
  'قرص تاني غير C: بمجلد عربي واسم طويل فيه رموز': async () => {
    const drive = ['D', 'E', 'F', 'G'].map((letter) => `${letter}:\\`).find((dir) => {
      try {
        fs.rmdirSync(fs.mkdtempSync(path.join(dir, 'fc-dl-')));
        return true;
      } catch (_) {
        return false;
      }
    });
    if (!drive) return 'تخطّي: ما في قرص تاني';
    const base = fs.mkdtempSync(path.join(drive, 'fc-dl-'));
    try {
      await withSession({}, async (session) => {
        const { items } = await session.find(`${site.url}/media/clip.mp4`);
        const wanted = path.join(base, 'مجلد التحميل مع مسافات', `فيديو تجربة (1) 100% 'اقتباس' ${'ط'.repeat(80)}.mp4`);
        const { file } = await session.download(items[0], { outFile: wanted, targetId: 'video' });
        assert.ok(file === wanted && fs.statSync(file).size > 0 && !leftovers(path.dirname(file)).length);
        // مسار الحفظ ملف مش مجلد
        const blocker = path.join(base, 'ملف-مو-مجلد');
        fs.writeFileSync(blocker, 'x');
        const err = await session.download(items[0], { outFile: path.join(blocker, 'x.mp4'), targetId: 'video' }).then(() => null, (e) => e);
        assert.ok(err && /تعذّر حفظ|مجلد الحفظ/.test(err.message) && err.message.includes(drive), String(err));
      });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
    return drive;
  },
};

/** ملف Firefox وهمي فيه تسجيل دخول واحد. متصفح المستخدم الحقيقي ما بينقرأ */
function fakeFirefox() {
  process.env.APPDATA = path.join(root, 'appdata');
  process.env.LOCALAPPDATA = process.env.APPDATA;
  const profile = path.join(process.env.APPDATA, 'Mozilla', 'Firefox', 'Profiles', 'x.default');
  fs.mkdirSync(profile, { recursive: true });
  const db = new DatabaseSync(path.join(profile, 'cookies.sqlite'));
  db.exec('CREATE TABLE moz_cookies (host TEXT, name TEXT, value TEXT, path TEXT, expiry INTEGER, isSecure INTEGER)');
  db.exec("INSERT INTO moz_cookies VALUES ('127.0.0.1', 'session', 'secret-42', '/', 4102444800, 0)");
  db.close();
}

(async () => {
  linkTest();
  targetsTest();
  namesTest();
  progressTest();
  await reasonsTest();
  scanTest();

  fakeFirefox();
  const files = await makeFiles(path.join(root, 'files'));
  site = await serve(files);
  cdn = await serve(files);
  fs.mkdirSync(out);
  const queue = Object.entries(CASES);
  const failed = [];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      while (queue.length) {
        const [label, run] = queue.shift();
        await run().then((note) => ok(`${label}${note ? ` (${note})` : ''}`), (err) => {
          failed.push(label);
          console.log(`  FAIL ${label}\n${err.stack}\n${err.detail || ''}`);
        });
      }
    })
  );
  assert.deepStrictEqual(fs.readdirSync(tempRoot), [], 'ملفات الجلسات المؤقتة انمسحت');
  if (failed.length) throw new Error(`فشل ${failed.length}`);
  console.log(`✅ التنزيل سليم (${count})`);
})()
  .catch((err) => {
    console.error('❌', err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (site) site.close();
    if (cdn) cdn.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
