'use strict';

/* اختبار النافذة المعزولة: التقاط الفيديو من صفحة محلية، والعزل. النوافذ ما بتبيّن على الشاشة.
   التشغيل: node test/capture.test.js */

const fs = require('fs');
const os = require('os');
const path = require('path');

if (!process.versions.electron) {
  // المجلد بينمسح من هون: إذا Electron مسح بياناته وهو عم يطفي، بيعلّق
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-capture-'));
  // نسخة المواقع الأساسية، ونسخة المواقع الأخرى
  const run = (name) =>
    new Promise((resolve) => {
      const dir = path.join(root, name.replace('/', '-'));
      fs.mkdirSync(dir);
      const child = require('child_process').spawn(require('electron'), [__filename], { env: { ...process.env, CAPTURE_ROOT: dir, CAPTURE: name } });
      let text = '';
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (d) => (text += d));
      child.on('close', (status) => {
        console.log(`— ${name} —\n${text}`);
        resolve(status === 0);
      });
    });
  Promise.all(['pagecapture', 'sites/capture'].map(run)).then((all) => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    process.exit(all.every(Boolean) ? 0 : 1);
  });
  return;
}

const { app, BrowserWindow, webContents } = require('electron');
const { NetGuard } = require('../src/netguard');
const { DownloadSession } = require('../src/download');
const { capturePage } = require(`../src/${process.env.CAPTURE}`);
const { mediaInfo } = require('../src/engine/media');
const { BUNDLED_EXE } = require('../src/ytdlp');
const { makeFiles, serve } = require('./mediaserver');

const root = process.env.CAPTURE_ROOT;
app.setName(require('../package.json').build.productName); // متل النسخة المبنية: الاسم العربي بيدخل بالـ user agent
app.setPath('userData', path.join(root, 'ud'));
app.on('window-all-closed', () => {});
app.commandLine.appendSwitch('disable-gpu');

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}

const tools = { exe: BUNDLED_EXE, version: 'test', update: async () => false, older: () => false, broken: () => false, worked() {} };

app.whenReady().then(async () => {
  let shown = 0;
  BrowserWindow.prototype.show = () => {
    shown += 1;
  };
  const files = await makeFiles(path.join(root, 'files'));
  const site = await serve(files);
  const home = await serve(files); // جهاز المستخدم: مش مسموح
  const newGuard = () => new NetGuard({ allow: [site.host] });
  const direct = async (route, options = {}) => {
    const guard = newGuard();
    await guard.start();
    try {
      return { ...(await capturePage(site.url + route, { guard, ...options })), guard };
    } catch (err) {
      return { cancelled: err.cancelled, err };
    } finally {
      guard.stop();
    }
  };

  await Promise.all([
    (async () => {
      // المسار الكامل: كل المراحل بتفشل إلا النافذة
      const stages = [];
      const guard = newGuard();
      const session = await new DownloadSession({
        guard,
        tools,
        tempRoot: path.join(root, 'tmp'),
        onStage: (s) => stages.push(s),
        capture: (url) => capturePage(url, { guard }),
      }).open();
      const found = await session.find(`${site.url}/player`);
      const { file } = await session.download(found.items[0], { outFile: path.join(root, 'player.mp4'), targetId: 'video' });
      const info = await mediaInfo(file);
      assert(stages.join() === 'site,generic,direct,page', `المراحل بالترتيب (${stages})`);
      assert(found.items.length === 1 && found.items[0].title === 'مشغّل بيبني الرابط', `انلقط الفيديو بعنوان الصفحة (${found.items[0].title})`);
      assert(info.video === 'h264' && info.duration > 1.5, `ونزل كامل (${info.video}، ${info.duration}s)`);
      await session.close();
    })(),
    (async () => {
      const t = Date.now();
      const res = await direct('/empty');
      assert(res.reason === 'no-video' && Date.now() - t < 9000, `صفحة بلا فيديو: جواب سريع وبلا نافذة (${res.reason}، ${Date.now() - t}ms)`);
    })(),
    (async () => {
      if (process.env.CAPTURE !== 'sites/capture') return;
      const res = await direct('/shadow');
      assert(res.media && res.media.length === 1, `مشغّل جوّا shadow DOM (${res.reason || res.media.length})`);
      assert(site.hits.every((h) => /^en-US/i.test(h.headers['accept-language'] || 'en-US')), 'لغة ثابتة للعناوين');
    })(),
    (async () => {
      const res = await direct(`/spy?target=${encodeURIComponent(home.url)}`);
      assert(res.title === 'ممنوع' && home.hits.length === 0, `الصفحة ما بتوصل لجهاز المستخدم (${res.title}، ${home.hits.length})`);
      assert(res.media.length === 1, 'والفيديو تبعها انلقط عادي');
    })(),
    (async () => {
      const res = await direct('/click', {
        onVisible: async () => {
          let view = null;
          while (!view || view.isLoading()) {
            await new Promise((r) => setTimeout(r, 100));
            view = webContents.getAllWebContents().find((wc) => wc.getURL().endsWith('/click'));
          }
          const prefs = view.getLastWebPreferences();
          assert(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && !prefs.preload, 'الصفحة بلا Node وبلا preload وبـ sandbox');
          const node = await view.executeJavaScript('typeof require + typeof process + typeof module');
          assert(node === 'undefinedundefinedundefined', `ولا أي أثر لـ Node جوّاها (${node})`);
          view.executeJavaScript('document.getElementById("go").click()', true);
        },
      });
      assert(shown === 1, `النافذة بتنعرض بس لما الفيديو يحتاج كبسة (${shown})`);
      assert(res.media && res.media.length === 2 && res.media[0].manifest.endsWith('/guarded/master.m3u8'), `كبسة المستخدم لقطت الفيديو (${(res.media || []).length})`);
      const guard = newGuard();
      const session = await new DownloadSession({ guard, tools, tempRoot: path.join(root, 'tmp') }).open();
      const info = await session.fromMedia(res.media.slice(0, 1), res).catch((err) => err);
      assert(info.formats && info.formats.length === 2, `cookie الصفحة وصلت لطلب الفيديو (${info.code || info.formats.length})`);
      await session.close();
    })(),
    (async () => {
      const abort = new AbortController();
      setTimeout(() => abort.abort(), 1500);
      const res = await direct('/click', { signal: abort.signal });
      assert(res.cancelled === true, 'الإلغاء بيسكّر النافذة فوراً');
    })(),
  ]).catch((err) => assert(false, err.stack));

  assert(BrowserWindow.getAllWindows().length === 0 && webContents.getAllWebContents().length === 0, `كل النوافذ تسكّرت (${webContents.getAllWebContents().length})`);
  assert(!fs.existsSync(path.join(root, 'ud', 'Partitions')), 'جلسة النافذة ما انحفظت على القرص');
  const agents = [...new Set(site.hits.map((h) => h.headers['user-agent']))];
  assert(!agents.some((ua) => /electron|[^\x20-\x7e]/i.test(ua)), `المواقع ما بتشوف اسم البرنامج (${agents.join(' | ')})`);
  site.close();
  home.close();
  console.log(failures === 0 ? '\nالتقاط الفيديو سليم' : `\n${failures} مشكلة`);
  app.exit(failures === 0 ? 0 : 1);
});
