'use strict';

/* المواقع الخمسة (YouTube و X و Instagram و TikTok و Facebook) لازم تضل متل ما هي بالضبط: نفس أوامر yt-dlp،
   نفس المراحل عند كل فشل، نفس الجودات، ونفس أسماء الملفات. المرجع corefive.snapshot.json مأخوذ من كود 0.3.20، ومعه ‎--keep-fragments.
   التشغيل: node test/corefive.test.js      (بدون إنترنت: yt-dlp مستبدل بمسجّل أوامر)
   SRC=<مجلد src تاني> لفحص نسخة تانية، و WRITE=1 لكتابة المرجع من جديد (بس من نسخة موثوقة). */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.resolve(process.env.SRC || path.join(__dirname, '..', 'src'));
const load = (name) => require(path.join(SRC, name));
const SNAPSHOT = path.join(__dirname, 'corefive.snapshot.json');

// لازم قبل download.js، لأنه بياخد runTool وقت التحميل
const ytdlp = load('ytdlp.js');
const calls = [];
let answer = null;
ytdlp.runTool = async (exe, args, options) => {
  calls.push({ exe, args, input: options.input, timeoutMs: options.timeoutMs || 0, inStaging: !!options.cwd && /\.fctmp-dl-/.test(options.cwd) });
  return answer({ args, options, n: calls.length });
};
const { DOWNLOAD_TARGETS, DownloadSession, downloadTarget, extractUrl, hostOf, safeFileBase } = load('download.js');
const { runVideoJob } = load('videojob.js');
const { NetGuard } = load('netguard.js');
const { getFfmpeg } = load('engine/media.js');
/** النسخ الجديدة بتختار الجلسة حسب الموقع. الخمسة لازم ياخدوا DownloadSession نفسها */
const sites = fs.existsSync(path.join(SRC, 'sites', 'index.js')) ? load('sites/index.js') : null;
const sessionClass = (url) => (sites ? sites.sessionClass(url) : DownloadSession);

const LINKS = {
  'https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PLzH6n4zXuckpfMu&si=AbC&utm_source=x': 'Youtube',
  'https://youtu.be/dQw4w9WgXcQ?si=track&t=5': 'Youtube',
  'https://www.youtube.com/shorts/BGQWPY4IigY?feature=share': 'Youtube',
  'https://m.youtube.com/watch?v=jNQXAC9IVRw': 'Youtube',
  'https://x.com/SpaceX/status/2077785645645209727?s=20&t=abc': 'Twitter',
  'https://twitter.com/CTVJLaidlaw/status/1600649710662213632': 'Twitter',
  'https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc==&utm_source=ig_web_copy_link': 'Instagram',
  'https://www.tiktok.com/@hankgreen1/video/7047596209028074758?is_from_webapp=1&sender_device=pc': 'TikTok',
  'https://vm.tiktok.com/ZMabc123/': 'TikTok',
  'https://www.facebook.com/reel/1195289147628387?mibextid=abc&fbclid=xyz': 'Facebook',
  'https://fb.watch/abc123/': 'Facebook',
};
const TITLE = 'فيديو: تجربة / الجزء 1؟ 🎬 100%';
const info = (key) => ({
  id: 'id1', title: TITLE, duration: 61, extractor_key: key, webpage_url: 'https://example.com/v', thumbnail: '',
  formats: [{ format_id: '137', url: 'https://cdn.example.com/v', vcodec: 'avc1', acodec: 'none', ext: 'mp4', height: 1080 }],
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-core-'));
const clip = path.join(__dirname, 'out-core.tmp.mp4');

/** المسارات والمنافذ بتتغيّر كل تشغيلة */
const clean = (value) =>
  String(value)
    .replaceAll(getFfmpeg(), '<ffmpeg>')
    .replaceAll(process.execPath, '<node>')
    .replace(/http:\/\/[^@\s]*@?127\.0\.0\.1:\d+/g, '<proxy>')
    .replace(/(home:|temp:)?[A-Z]:\\[^\n]*?\.fctmp-dl-[^\\\s]*/g, (_, kind = '') => `${kind}<staging>`)
    .replace(/[A-Z]:\\[^\n]*?\\cache$/g, '<cache>');
const recorded = () => calls.splice(0).map((c) => ({ ...c, args: c.args.map(clean), input: c.input ? clean(c.input) : c.input || '' }));

async function job(link, targetId, reply, tools = {}) {
  answer = reply;
  calls.length = 0;
  const url = extractUrl(`شوف ${link} حلو`);
  const stages = [];
  const captured = [];
  const names = [];
  const Session = sessionClass(url);
  assert.strictEqual(Session, DownloadSession, `${link}: لازم يضل على المسار الأصلي`);
  const session = await new Session({
    guard: new NetGuard(),
    tools: { exe: 'yt-dlp.exe', version: 't', update: async () => false, older: () => false, broken: () => false, worked() {}, ...tools },
    tempRoot: path.join(root, 'temp'),
    onStage: (s) => stages.push(s),
    capture: async (u) => (captured.push(u), { reason: 'no-video' }),
  }).open();
  const dir = fs.mkdtempSync(path.join(root, 'out-'));
  let result;
  try {
    const done = await runVideoJob({
      url, targetId, session, signal: new AbortController().signal, reserve: async () => true,
      ui: {
        pick: async (found) => found.items,
        folder: async () => dir,
        saveAs: async (title, ext) => {
          names.push(`${safeFileBase(title, 'D:\\Videos')}.${ext}`);
          return path.join(dir, names[0]);
        },
        progress() {},
      },
    });
    result = done.files.map((f) => path.basename(f));
  } catch (err) {
    result = err.code;
  } finally {
    await session.close();
  }
  return { url, host: hostOf(url), result, names, stages, captured, calls: recorded() };
}

/** find بيرجّع بيانات، و download بيكتب ملف حقيقي صغير */
const works = (key) => ({ args, options }) => {
  if (args.includes('-J')) return { code: 0, stdout: JSON.stringify(info(key)), stderr: '' };
  const audio = args.includes('-x');
  const file = path.join(options.cwd, `media.${audio ? 'mp3' : 'mp4'}`);
  fs.copyFileSync(clip, file);
  options.onLine(`FC_OUT:${file}`);
  return { code: 0, stdout: '', stderr: '' };
};
const failsWith = (stderr) => () => ({ code: 1, stdout: '', stderr: `ERROR: ${stderr}` });

const FAILURES = {
  login: '[Instagram] a: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in. If it is not, then use --cookies',
  private: '[youtube] x: Private video. Sign in if you have been granted access to this video',
  bot: '[youtube] x: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication',
  removed: '[youtube] x: Video unavailable. This video has been removed by the uploader',
  'no-video': '[twitter] 1: No video could be found in this tweet',
  changed: '[TikTok] 1: Unable to extract webpage video data; please report this issue on https://github.com/yt-dlp',
};

(async () => {
  const { spawnSync } = require('child_process');
  spawnSync(getFfmpeg(), ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=d=1:s=64x64', '-f', 'lavfi', '-i', 'sine=d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip], { windowsHide: true });
  const got = { targets: DOWNLOAD_TARGETS, downloads: {}, failures: {}, names: {} };

  // كل موقع بكل الجودات
  for (const [link, key] of Object.entries(LINKS)) {
    for (const { id } of DOWNLOAD_TARGETS) got.downloads[`${id} ${link}`] = await job(link, id, works(key));
  }
  // كل سبب فشل على رابط من كل موقع: شو المراحل، وكم محاولة
  const perSite = Object.keys(LINKS).filter((l, i, all) => all.findIndex((x) => LINKS[x] === LINKS[l]) === i);
  for (const link of perSite) {
    for (const [name, text] of Object.entries(FAILURES)) {
      const r = await job(link, 'video1080', failsWith(text), { older: ((left) => () => left-- > 0)(1) });
      got.failures[`${name} ${link}`] = { ...r, calls: r.calls.map((c) => c.args) };
    }
  }
  // التنزيل نفسه فشل وبعدها نجح: خيارات المحاولة التانية
  for (const [name, text] of Object.entries({ fragments: 'fragment 3: Got error: HTTP Error 404: Not Found. Giving up after 5 retries', drm: 'This video is DRM protected', ffmpeg: 'Postprocessing: Conversion failed!' })) {
    let failed = false;
    got.failures[`retry ${name}`] = await job(perSite[0], 'video1080', (call) => {
      if (call.args.includes('-J') || failed) return works('Youtube')(call);
      failed = true;
      return failsWith(text)();
    });
  }
  for (const name of [TITLE, 'CON', 'سطر\nتاني', 'a/b:c', 'كلمة '.repeat(60)]) got.names[name] = [safeFileBase(name), safeFileBase(name, `D:\\${'م'.repeat(180)}`)];
  got.extensions = DOWNLOAD_TARGETS.map((t) => downloadTarget(t.id).ext);

  const plain = JSON.parse(JSON.stringify(got));
  if (process.env.WRITE) {
    fs.writeFileSync(SNAPSHOT, `${JSON.stringify(plain, null, 1)}\n`);
    console.log(`انكتب المرجع (${Object.keys(plain.downloads).length} تنزيلة)`);
    return;
  }
  const want = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  for (const group of ['downloads', 'failures', 'names']) {
    assert.deepStrictEqual(Object.keys(plain[group]), Object.keys(want[group]));
    for (const key of Object.keys(want[group])) assert.deepStrictEqual(plain[group][key], want[group][key], key);
  }
  assert.deepStrictEqual(plain, want);
  console.log(`✅ المواقع الخمسة متل المرجع بالضبط: ${Object.keys(want.downloads).length} تنزيلة و ${Object.keys(want.failures).length} حالة فشل`);
})()
  .catch((err) => {
    console.error('❌', err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(clip, { force: true });
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
