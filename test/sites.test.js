'use strict';

/* مسار المواقع الأخرى: تنظيف الروابط، مهلة كل محاولة، الفيديو الأساسي، فحص الملف، وبودكاست Spotify.
   بدون إنترنت. التشغيل: node test/sites.test.js */

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { DownloadSession } = require('../src/download');
const { getFfmpeg, mediaInfo } = require('../src/engine/media');
const { NetGuard } = require('../src/netguard');
const { mainItems } = require('../src/sites/choose');
const { findEpisode, parseFeed, plain, seconds } = require('../src/sites/feed');
const { isCore, openLink, sessionClass, instagram } = require('../src/sites');
const { cleanLink } = require('../src/sites/links');
const { SiteSession } = require('../src/sites/session');
const { findPodcast, parseLink } = require('../src/sites/spotify');
const { sourceHasAudio, verifyFile } = require('../src/sites/verify');
const { DownloadError } = require('../src/dlerrors');
const { BUNDLED_EXE } = require('../src/ytdlp');
const { makeFiles, serve } = require('./mediaserver');

let count = 0;
const ok = (label) => {
  count += 1;
  console.log(`  OK  ${label}`);
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-sites-'));
const failure = (promise) => promise.then(() => null, (e) => e);

async function linksTest() {
  for (const url of ['https://www.youtube.com/watch?v=1&si=x&utm_source=y', 'https://youtu.be/1?si=x', 'https://x.com/a/status/1?s=20', 'https://vm.tiktok.com/Z/', 'https://www.instagram.com/reel/A/?igsh=1', 'https://m.facebook.com/watch?v=1&fbclid=2', 'https://fb.watch/a/']) {
    assert.ok(isCore(url) && sessionClass(url) === DownloadSession, url);
    assert.strictEqual(cleanLink(url), url, 'رابط المواقع الأساسية ما بينلمس');
  }
  for (const url of ['https://notyoutube.com/a', 'https://x.com.evil.org/a', 'https://vimeo.com/1']) assert.strictEqual(sessionClass(url), SiteSession, url);
  const cleaned = {
    'https://vimeo.com/1?utm_source=a&share=copy&fbclid=z': 'https://vimeo.com/1?share=copy',
    'https://e.com/v?q=a+b%20c&t=1': 'https://e.com/v?q=a+b%20c&t=1',
    'https://e.com/v/1،': 'https://e.com/v/1',
    'https://e.com/v/1؟': 'https://e.com/v/1',
    'https://e.com/wiki/A_(b': 'https://e.com/wiki/A_(b)',
    'https://jujanon.tumblr.com/post/159704441298/my-baby?source=share': 'https://www.tumblr.com/jujanon/159704441298',
    'https://www.bilibili.com/video/BV1?spm_id_from=333&p=2&vd_source=x': 'https://www.bilibili.com/video/BV1?p=2',
  };
  for (const [url, want] of Object.entries(cleaned)) assert.strictEqual(cleanLink(url), want);
  const guard = { get: async () => ({ url: 'https://www.reddit.com/r/a/comments/1/t/?share_id=x&utm_name=y', body: Buffer.from('') }) };
  assert.strictEqual(await openLink('https://redd.it/1', { guard }), 'https://www.reddit.com/r/a/comments/1/t/');
  assert.strictEqual(await openLink('https://www.reddit.com/r/a/s/AbC', { guard }), 'https://www.reddit.com/r/a/comments/1/t/');
  assert.strictEqual(await openLink('https://t.co/1', { guard: { get: async () => ({ url: 'https://t.co/1', body: Buffer.from('<META http-equiv="refresh" content="0;URL=https://youtu.be/1?si=a">') }) } }), 'https://youtu.be/1?si=a');
  assert.strictEqual(await openLink('https://bit.ly/1', { guard: { get: async () => { throw new Error('x'); } } }), 'https://bit.ly/1');
  assert.strictEqual(await openLink('https://vimeo.com/1', { guard: null }), 'https://vimeo.com/1', 'رابط عادي ما بيحتاج طلب زيادة');
  ok('تنظيف الروابط، وفتح المختصرة، والمواقع الأساسية ما بتنلمس');
}

function instagramTest() {
  const { postLink, explain } = instagram;
  const direct = 'https://www.instagram.com/p/Chunk8-jurw/';
  for (const url of [
    direct,
    'https://www.instagram.com/p/Chunk8-jurw',
    'https://instagram.com/p/Chunk8-jurw/?utm_source=ig_web_button_share_sheet&igsh=a%3D%3D',
    'http://m.instagram.com/reel/Chunk8-jurw/?igsh=abc==',
    'https://www.instagram.com/reels/Chunk8-jurw/',
    'https://www.instagram.com/tv/Chunk8-jurw/#x',
    'https://www.instagram.com/some.user_1/p/Chunk8-jurw/?img_index=2',
    'https://www.instagram.com/some.user_1/reel/Chunk8-jurw/',
    'https://www.instagram.com/accounts/login/?next=%2Fp%2FChunk8-jurw%2F%3Figsh%3D1',
    'https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fwww.instagram.com%2Freel%2FChunk8-jurw%2F',
  ]) assert.strictEqual(postLink(url), direct, url);
  for (const url of [
    'https://www.instagram.com/some.user/saved/',
    'https://www.instagram.com/some.user/saved/all-posts/',
    'https://www.instagram.com/some.user/saved/my-list/17890000000000000/?hl=ar',
    'https://www.instagram.com/explore/saved',
    'https://www.instagram.com/accounts/login/?next=%2Fsome.user%2Fsaved%2Fall-posts%2F',
  ]) {
    assert.throws(() => postLink(url), (e) => e instanceof DownloadError && e.message === 'افتح الفيديو نفسه ثم أعد المحاولة', url);
  }
  // ما فيها رمز منشور، فبتضل متل ما هي
  for (const url of [
    'https://www.instagram.com/some.user/', 'https://www.instagram.com/saved.by.me/', 'https://www.instagram.com/reels/', 'https://www.instagram.com/reels/audio/123456789/',
    'https://www.instagram.com/share/reel/BAabc123/', 'https://www.instagram.com/stories/some.user/123456/', 'https://www.youtube.com/p/Chunk8-jurw/',
    'https://instagram.com.evil.org/p/Chunk8-jurw/', 'https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fevil.org%2Fp%2FChunk8-jurw%2F', 'مش رابط',
  ]) assert.strictEqual(postLink(url), url, url);
  const login = new DownloadError('login', { detail: 'x' });
  const said = explain(direct, login);
  assert.deepStrictEqual([said.code, said.detail, said.message], ['login', 'x', 'هذا الفيديو من حساب خاص ولا يمكن تحميله']);
  assert.strictEqual(explain('https://x.com/a/status/1', login), login, 'باقي المواقع رسالتها متل ما هي');
  const blocked = new DownloadError('blocked');
  assert.strictEqual(explain(direct, blocked), blocked);
  ok('Instagram: كل أشكال المنشور، وصفحة المحفوظات، والحساب الخاص');
}

function chooseTest() {
  const item = (url, duration = 0) => ({ url, duration, entry: { formats: [{ url }] } });
  const pick = (...items) => mainItems(items).map((i) => i.url);
  const long = item('https://c.com/v/main.mp4', 600);
  assert.deepStrictEqual(pick(item('https://c.com/v/x.mp4', 15), long), [long.url], 'التمهيدي القصير');
  assert.deepStrictEqual(pick(item('https://c.com/ads/1.mp4'), item('https://c.com/v/a.mp4')), ['https://c.com/v/a.mp4'], 'إعلان بلا مدة');
  assert.deepStrictEqual(pick(item('https://x.doubleclick.net/a.mp4', 600), item('https://c.com/v/a.mp4', 5)), ['https://c.com/v/a.mp4']);
  assert.deepStrictEqual(pick(item('https://c.com/v/intro.mp4', 9), item('https://c.com/v/a.mp4', 20)), ['https://c.com/v/a.mp4']);
  assert.strictEqual(pick(item('https://c.com/intro-to-python.mp4', 60), item('https://c.com/b.mp4', 70)).length, 2, 'اسم درس مش تمهيدي');
  assert.strictEqual(pick(item('https://c.com/a.mp4', 300), item('https://c.com/b.mp4', 900)).length, 2, 'فيديوهين حقيقيين: قائمة');
  assert.strictEqual(pick(item('https://c.com/a.mp4', 300), item('https://c.com/b.mp4')).length, 2, 'مدة مش معروفة: قائمة');
  assert.strictEqual(pick(item('https://c.com/ads/a.mp4'), item('https://c.com/ads/b.mp4')).length, 2);
  const whole = item('https://packaged-media.redd.it/abc123/pb/m2-res_480p.mp4', 12);
  assert.deepStrictEqual(pick(item('https://v.redd.it/abc123/DASH_600_K', 12), whole), [whole.url], 'نفس فيديو Reddit من رابطين');
  assert.strictEqual(pick(item('https://v.redd.it/one/HLSPlaylist.m3u8', 12), item('https://v.redd.it/two/HLSPlaylist.m3u8', 12)).length, 2, 'فيديوهين مختلفين من Reddit');
  ok('الإعلان والتمهيدي بينشالوا، والأساسي بيتختار بس إذا واضح');
}

/* -------------------------------- Spotify -------------------------------- */

const ID = 'a'.repeat(22);
const RSS = `<?xml version="1.0"?><rss><channel><title>برنامج</title>
  <item><title><![CDATA[#2 &#8211; ضيف & حوار]]></title><enclosure url="https://cdn.org/2.mp3?a=1&amp;b=2" length="1" type="audio/mpeg"/><itunes:duration>1:00:20</itunes:duration></item>
  <item><title>#1 بداية</title><enclosure type='audio/x-m4a' url='https://cdn.org/1.m4a'/><itunes:duration>1800</itunes:duration></item>
  <item><title>بلا ملف</title></item></channel></rss>`;

async function spotifyTest() {
  const kinds = {
    [`https://open.spotify.com/episode/${ID}?si=1`]: 'episode', [`https://open.spotify.com/intl-ar/track/${ID}`]: 'track', [`https://open.spotify.com/embed/show/${ID}`]: 'show',
    [`https://open.spotify.com/user/abc/playlist/${ID}`]: 'playlist', 'https://open.spotify.com/': '',
  };
  for (const [url, type] of Object.entries(kinds)) assert.strictEqual(parseLink(url).type, type, url);
  assert.strictEqual(parseLink('https://spotify.com.evil.org/episode/1'), null);

  const feed = parseFeed(RSS);
  assert.deepStrictEqual(feed.episodes.map((e) => [e.title, e.duration, e.url]), [['#2 – ضيف & حوار', 3620, 'https://cdn.org/2.mp3?a=1&b=2'], ['#1 بداية', 1800, 'https://cdn.org/1.m4a']]);
  assert.deepStrictEqual([seconds('62:05'), seconds('x'), plain('الحَلْقة  ١: Été!')], [3725, 0, 'الحلقة ١ ete']);
  assert.strictEqual(findEpisode(feed, { title: '#1 بداية', duration: 900 }), null, 'نفس العنوان ومدة تانية: مش نفس الحلقة');

  const asked = [];
  const embed = (entity) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity } } } } })}</script>`;
  const net = ({ title = '#2 – ضيف & حوار', duration = 3600000, results = [{ collectionName: 'برنامج', feedUrl: 'https://f.org/rss' }] } = {}) => async (url) => {
    asked.push(url);
    const reply = (text) => ({ status: 200, body: Buffer.from(text) });
    if (/spotify\.com/.test(url)) return reply(embed({ type: 'episode', title, subtitle: 'برنامج', duration }));
    if (/itunes/.test(url)) return reply(JSON.stringify({ results: [{ collectionName: 'برنامج تاني', feedUrl: 'https://wrong.org/rss' }, ...results] }));
    return reply(RSS);
  };
  const link = (type) => parseLink(`https://open.spotify.com/${type}/${ID}`);
  const one = await findPodcast(link('episode'), net());
  assert.ok(one.formats[0].url === 'https://cdn.org/2.mp3?a=1&b=2' && one.formats[0].vcodec === 'none' && one.title === '#2 – ضيف & حوار');
  assert.ok(!asked.includes('https://wrong.org/rss'), 'برنامج باسم تاني ما بينفتح');
  const show = await findPodcast(link('show'), net());
  assert.deepStrictEqual([show.title, show.entries.length, show.playlist_count], ['برنامج', 2, 2]);

  for (const type of ['track', 'album', 'playlist', 'artist']) {
    asked.length = 0;
    const err = await failure(findPodcast(link(type), net()));
    assert.ok(err.code === 'spotify-music' && err.message === 'أغاني Spotify محمية ولا يمكن تحميلها' && err.open === `https://open.spotify.com/${type}/${ID}`);
    assert.strictEqual(asked.length, 0, 'الأغاني: ولا طلب واحد');
  }
  for (const options of [{ results: [] }, { duration: 1000 }, { title: 'حلقة تانية' }]) {
    const err = await failure(findPodcast(link('episode'), net(options)));
    assert.ok(err.code === 'spotify-only' && err.message === 'هذه الحلقة متاحة على Spotify فقط', JSON.stringify(options));
  }
  ok('Spotify: حلقة وبرنامج من RSS بعد المطابقة، والأغاني بترفض بدون أي طلب');
}

/* ------------------------------ جلسة حقيقية ------------------------------ */

let site;
const tools = { exe: BUNDLED_EXE, version: 'test', update: async () => false, older: () => false, broken: () => false, worked() {} };

async function withSession(options, fn) {
  const stages = [];
  const session = await new SiteSession({ guard: new NetGuard({ allow: [site.host] }), tools, tempRoot: path.join(root, 'temp'), onStage: (s) => stages.push(s), ...options }).open();
  try {
    return await fn(session, stages);
  } finally {
    await session.close();
  }
}

const CASES = {
  'إعلان قصير مع فيديو أساسي: بيتختار الأساسي وبعنوان الصفحة': () =>
    withSession({}, async (session) => {
      const { items } = await session.find(`${site.url}/with-ad`);
      assert.deepStrictEqual(items.map((i) => [i.title, i.duration]), [['الفيديو الأساسي', 40]]);
    }),
  'فيديوهين متل بعض: قائمة': () => withSession({}, async (session) => assert.strictEqual((await session.find(`${site.url}/two`)).items.length, 2)),
  'موقع ما بيرد: كل محاولة إلها مهلة، وما بيعلق': () =>
    withSession({ limits: { site: 2500, generic: 2500, direct: 1500 }, capture: async () => ({ reason: 'no-video', status: 0 }) }, async (session, stages) => {
      const started = Date.now();
      const err = await failure(session.find(`${site.url}/hang`));
      assert.ok(err.code === 'timeout' && Date.now() - started < 12000, `${err.code} ${Date.now() - started}ms`);
      assert.deepStrictEqual(stages, ['site', 'generic', 'direct', 'page']);
      assert.ok(!session.signal.aborted, 'المهلة ما بتلغي الجلسة');
    }),
  'انقطاع لحظي: بيعيد المحاولة لحاله': () => withSession({}, async (session) => assert.strictEqual((await session.find(`${site.url}/hiccup`)).items[0].title, 'بعد انقطاع')),
  'سبب نهائي: بيوقف من أول محاولة': () =>
    withSession({}, async (session, stages) => {
      for (const [route, code] of [['/media/gone.mp4', 'removed'], ['/media/drm.mpd', 'drm']]) {
        stages.length = 0;
        assert.strictEqual((await failure(session.find(site.url + route))).code, code);
        assert.deepStrictEqual(stages, ['site'], route);
      }
    }),
  'السبب من الصفحة نفسها أدق من كلام «بده تسجيل دخول»': async () => {
    const ask = (page) => withSession({ capture: async () => page }, async (session) => (await failure(session.find(`${site.url}/members`))).code);
    assert.strictEqual(await ask({ reason: 'no-video', status: 200, url: 'https://e.com/post', title: '[deleted by user] : r/a' }), 'removed');
    assert.strictEqual(await ask({ reason: 'no-video', status: 200, url: 'https://e.com/login_required/a' }), 'login');
    assert.notStrictEqual(await ask({ reason: 'no-video', status: 200, url: 'https://e.com/post' }), 'login');
    assert.strictEqual(await ask({ reason: 'no-video', status: 401, url: 'https://e.com/post' }), 'login');
  },
  'الإلغاء وقت البحث فوري': () => {
    const controller = new AbortController();
    return withSession({ signal: controller.signal }, async (session) => {
      const started = Date.now();
      setTimeout(() => controller.abort(), 500);
      const err = await failure(session.find(`${site.url}/hang`));
      assert.ok(err.cancelled && Date.now() - started < 4000, String(err));
    });
  },
  'تنزيل كامل مع الفحص، وملف صامت من مصدره مقبول': () =>
    withSession({}, async (session) => {
      for (const [name, target] of [['clip.mp4', 'video1080'], ['silent.mp4', 'video'], ['song.m4a', 'audio']]) {
        const { items } = await session.find(`${site.url}/media/${name}`);
        const outFile = path.join(root, `${name}.${target === 'audio' ? 'mp3' : 'mp4'}`);
        const { file } = await session.download(items[0], { outFile, targetId: target });
        assert.ok(fs.statSync(file).size > 0);
      }
    }),
  'ملف ناقص: محاولة تانية وحدة، وبعدها رسالة وما بيضل ملف': () =>
    withSession({}, async (session) => {
      const { items } = await session.find(`${site.url}/media/clip.mp4`);
      items[0].duration = 600; // الموقع بيقول عشر دقايق والملف ثانيتين
      let renewed = 0;
      const { renew } = items[0];
      items[0].renew = () => ((renewed += 1), renew());
      const dir = path.join(root, 'cut');
      const err = await failure(session.download(items[0], { outFile: path.join(dir, 'x.mp4'), targetId: 'video' }));
      assert.ok(err.code === 'incomplete' && /جزء بس/.test(err.message) && renewed === 1, `${err.code} ${renewed}`);
      assert.deepStrictEqual(fs.readdirSync(dir), []);
    }),
  'VK بينزل عبر HLS لأن ملفاته المباشرة بطيئة، وغيره لأ': async () => {
    const seen = [];
    const real = DownloadSession.prototype.run;
    DownloadSession.prototype.run = async (args) => seen.push(args[1]);
    try {
      await withSession({}, async (session) => {
        for (const host of ['vkvideo.ru', 'vimeo.com']) {
          session.host = host;
          await session.run(['-S', 'lang,res:720,fps,vcodec:h264,acodec:aac'], {});
        }
      });
    } finally {
      DownloadSession.prototype.run = real;
    }
    assert.deepStrictEqual(seen, ['lang,res:720,fps,proto:m3u8_native,vcodec:h264,acodec:aac', 'lang,res:720,fps,vcodec:h264,acodec:aac']);
  },
};

async function verifyTest(files) {
  const clip = path.join(files, 'clip.mp4');
  const want = { audioOnly: false, duration: 2, hasAudio: true };
  await verifyFile(clip, want);
  const silent = path.join(files, 'silent.mp4');
  await verifyFile(silent, { ...want, hasAudio: null });
  assert.match((await failure(verifyFile(silent, want))).message, /بلا صوت/);
  assert.ok(await failure(verifyFile(silent, { ...want, audioOnly: true })));
  // الترويسة سليمة والصورة نفسها مش موجودة
  const cut = path.join(root, 'cut.mp4');
  spawnSync(getFfmpeg(), ['-v', 'error', '-y', '-i', clip, '-c', 'copy', '-movflags', '+faststart', cut], { windowsHide: true });
  const data = fs.readFileSync(cut);
  fs.writeFileSync(cut, data.subarray(0, data.indexOf('mdat') + 40));
  assert.ok((await mediaInfo(cut)).video, 'الترويسة لحالها بتبين سليمة');
  assert.strictEqual((await failure(verifyFile(cut, want))).code, 'incomplete');
  assert.deepStrictEqual([{ acodec: 'none' }, { acodec: 'aac' }, {}].map((f) => sourceHasAudio({ formats: [f] })), [false, true, null]);
  ok('الملف الخربان أو بلا صوت بينكشف قبل «تم»');
}

(async () => {
  await linksTest();
  instagramTest();
  chooseTest();
  await spotifyTest();
  const files = await makeFiles(path.join(root, 'files'));
  await verifyTest(files);
  site = await serve(files);
  const failed = [];
  const queue = Object.entries(CASES);
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const [label, run] = queue.shift();
        await run().then(() => ok(label), (err) => {
          failed.push(label);
          console.log(`  FAIL ${label}\n${err.stack}\n${err.detail || ''}`);
        });
      }
    })
  );
  if (failed.length) throw new Error(`فشل ${failed.length}`);
  console.log(`✅ المواقع الأخرى سليمة (${count})`);
})()
  .catch((err) => {
    console.error('❌', err);
    process.exitCode = 1;
  })
  .finally(() => {
    if (site) site.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
