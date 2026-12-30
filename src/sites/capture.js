'use strict';

/**
 * نفس pagecapture.js بس للمواقع الأخرى، منفصلة عنه حتى مسار المواقع الخمسة الأساسية ما يتغيّر.
 * الزيادة: لغة ثابتة، المشغّلات المخفية بـ shadow DOM، وسبب الصفحة اللي ما فيها فيديو.
 *
 * آخر مرحلة بالتنزيل: منفتح الصفحة بنافذة معزولة ومنلتقط رابط الفيديو من طلبات الشبكة لما يشتغل.
 * أول شي مخفية وبنحاول نشغّله لحالنا، وإذا في مشغّل وما اشتغل منعرضها حتى المستخدم يشغّله.
 *
 * العزل: جلسة بالذاكرة بتنمسح، بلا Node ولا preload، بلا صلاحيات ولا تنزيلات ولا نوافذ منبثقة،
 * وكل الطلبات عبر وسيط الفحص (netguard)، فالصفحة ما بتوصل لجهاز المستخدم ولا لشبكته.
 */

const path = require('path');
const crypto = require('crypto');
const { BrowserWindow, WebContentsView, session } = require('electron');
const { USER_AGENT } = require('../netguard');
const { showOnTop } = require('../showontop');
const { cancelError } = require('../ytdlp');
const { mediaExt, pageInfo, playlistChildren, responseKind } = require('../videofind');

const HEADER = 72;
const HIDDEN_MS = 15000;
const QUIET_MS = 4000; // الصفحة هديت وما فيها مشغّل
const PLAYER_MS = 7000; // فيها مشغّل بس ما اشتغل لحاله
const SETTLE_MS = 2500; // بعد أول فيديو، ممكن يكون في غيره
const VISIBLE_MS = 5 * 60 * 1000;
const MAX_MEDIA = 12;

const PLAY = [
  '.vjs-big-play-button', '.plyr__control--overlaid', '.jw-display-icon-container', 'button[aria-label*="play" i]',
  'button[title*="play" i]', '[class*="play-button" i]', '[class*="playbutton" i]', '[class*="play_btn" i]', '[aria-label*="تشغيل"]',
].join(',');
const PLAYER = `video,iframe[allowfullscreen],iframe[allow*="fullscreen"],iframe[src*="embed"],iframe[src*="player"],${PLAY}`;

/** بيشتغل جوّا كل إطار بالصفحة: بيشغّل الفيديو (بلا صوت) وبيرجّع شو في */
const LOOK = `((play, player, press) => {
  window.print = () => {};
  // Reddit وغيره بيحطوا المشغّل جوّا shadow DOM، و querySelector ما بتشوفه
  const roots = [document];
  for (const root of roots) for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const videos = all('video');
  for (const v of videos) { v.muted = true; if (v.paused) v.play().catch(() => {}); }
  if (press && !videos.some((v) => v.currentTime > 0)) {
    const button = all(play).find((b) => b.getClientRects().length && !b.closest('a[href]:not([href^="#"])'));
    if (button) button.click();
  }
  const main = videos.sort((a, b) => b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight)[0];
  return { player: all(player).length > 0, duration: main && isFinite(main.duration) ? main.duration : 0, poster: main ? main.poster : '' };
})`;

const look = (press) => `${LOOK}(${JSON.stringify(PLAY)}, ${JSON.stringify(PLAYER)}, ${press})`;

function lockDown(ses, guard) {
  // بدون لغة ثابتة، عنوان الفيديو بيجي مخلوط بلغة بلد الشبكة
  ses.setUserAgent(USER_AGENT, 'en-US,en');
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
  return ses.setProxy({ proxyRules: guard.url, proxyBypassRules: '<-loopback>' });
}

/** إعدادات الأمان لأي صفحة غريبة، مخفية كانت أو معروضة */
function secure(wc) {
  wc.setAudioMuted(true);
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const webOnly = (event) => {
    if (!/^https?:/i.test(event.url)) event.preventDefault();
  };
  wc.on('will-navigate', webOnly);
  wc.on('will-redirect', webOnly);
  // بلا هالسطر أول شهادة بجهاز المستخدم بتنبعت للموقع لحالها
  wc.on('select-client-certificate', (event, _url, _list, choose) => {
    event.preventDefault();
    choose();
  });
}

/** نافذة بثيم البرنامج: فوق شريط بيشرح، وتحته الصفحة */
function visibleWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 640,
    minHeight: 480,
    show: false,
    frame: false,
    title: 'التقاط الفيديو — محوّل الملفات',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    backgroundColor: '#0b0d14',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.setMenu(null);
  return win;
}

/** @returns {{ title: string, thumbnail: string, duration: number, media: object[] } | { reason: string, status?: number, url?: string, title?: string }} */
async function capturePage(url, { guard, signal, onVisible = () => {} }) {
  if (signal && signal.aborted) throw cancelError();
  const ses = session.fromPartition(`capture-${crypto.randomUUID()}`);
  await lockDown(ses, guard);

  const found = new Map(); // الرابط بلا query → الميديا
  let firstAt = 0;
  let drm = false;
  let status = 0;
  ses.webRequest.onHeadersReceived((d, done) => {
    done({});
    if (d.resourceType === 'mainFrame') status = d.statusCode;
    if (/widevine|playready|fairplay|drm.?license/i.test(d.url)) drm = true;
    if (d.statusCode !== 200 && d.statusCode !== 206) return;
    const headers = Object.fromEntries(Object.entries(d.responseHeaders || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const size = Number((/\/(\d+)$/.exec(headers['content-range'] || '') || [])[1] || headers['content-length'] || 0);
    const kind = responseKind({ url: d.url, contentType: headers['content-type'], resourceType: d.resourceType, size });
    const key = d.url.split(/[?#]/)[0];
    if (!kind || found.has(key)) return;
    found.set(key, { url: d.url, kind, size, referer: d.referrer || url });
    firstAt = firstAt || Date.now();
  });

  const webPreferences = {
    session: ses,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    disableDialogs: true,
    autoplayPolicy: 'no-user-gesture-required',
    backgroundThrottling: false,
  };
  let win = null;
  let wc = null;
  let closed = false;
  const use = (window, contents) => {
    win = window;
    wc = contents;
    win.on('closed', () => {
      closed = closed || win === window;
    });
    secure(wc);
  };
  const onAbort = () => {
    closed = true;
    if (win) win.destroy();
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  try {
    // نافذة عادية مخفية مش WebContentsView: جوّا نافذة مخفية الـ view ما بترسم، ومواقع متل Reddit بتوقف بالنص
    const hidden = new BrowserWindow({ width: 1100, height: 690, show: false, webPreferences });
    use(hidden, hidden.webContents);

    let state = { player: false, duration: 0, poster: '' };
    const inspect = async (press) => {
      const frames = wc.mainFrame ? wc.mainFrame.framesInSubtree : [];
      const all = await Promise.all(frames.map((f) => f.executeJavaScript(look(press), true).catch(() => null)));
      for (const s of all.filter(Boolean)) {
        state = {
          player: state.player || s.player === true,
          duration: Math.max(state.duration, Number(s.duration) || 0),
          poster: state.poster || String(s.poster || ''),
        };
      }
    };
    /** @returns {Promise<boolean>} true = لقطنا فيديو */
    const watch = async (limitMs, { quiet }) => {
      let idleSince = 0;
      for (let round = 0, end = Date.now() + limitMs; Date.now() < end; round += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (closed) throw cancelError();
        if (firstAt && Date.now() - firstAt >= SETTLE_MS) return true;
        // كل ثانيتين، وكبسة زر التشغيل بس بأول محاولتين (الكبسة التانية ممكن توقفه)
        if (quiet && round % 4 === 1) await inspect(round > 4 && round < 14 && !firstAt);
        idleSince = wc.isLoading() ? 0 : idleSince || Date.now();
        if (quiet && !firstAt && idleSince && Date.now() - idleSince > (state.player ? PLAYER_MS : QUIET_MS)) return false;
      }
      return firstAt > 0;
    };

    wc.loadURL(url).catch(() => {}); // الفشل ببين من status والميديا
    if (!(await watch(HIDDEN_MS, { quiet: true }))) {
      if (drm) return { reason: 'drm' };
      // 403 ممكن تكون صفحة تحقّق بيقدر المستخدم يحلها بنفسه
      if (!state.player && ![403, 429, 503].includes(status)) return { reason: 'no-video', status, url: wc.getURL(), title: wc.getTitle() };
      const visible = visibleWindow();
      const view = new WebContentsView({ webPreferences });
      use(visible, view.webContents);
      hidden.destroy();
      visible.contentView.addChildView(view);
      const layout = () => {
        const { width, height } = visible.getContentBounds();
        view.setBounds({ x: 0, y: HEADER, width, height: Math.max(0, height - HEADER) });
      };
      visible.on('resize', layout);
      layout();
      await visible.loadFile(path.join(__dirname, '..', 'ui', 'capture', 'index.html'), { query: { host: new URL(url).hostname } }).catch(() => {});
      if (closed) throw cancelError();
      showOnTop(visible);
      onVisible();
      wc.loadURL(url).catch(() => {});
      if (!(await watch(VISIBLE_MS, { quiet: false }))) return { reason: drm ? 'drm' : 'no-video' };
    }
    win.hide();
    await inspect(false);
    const html = await wc.executeJavaScript('document.head ? document.head.outerHTML.slice(0, 500000) : ""').catch(() => '');
    const info = pageInfo(String(html), wc.getURL() || url);
    return {
      title: info.title,
      thumbnail: info.thumbnail || (/^https?:/i.test(state.poster) ? state.poster : ''),
      duration: Math.round(state.duration),
      media: await describe([...found.values()], { ses, guard, signal }),
    };
  } catch (err) {
    throw closed ? cancelError() : err;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    if (win && !win.isDestroyed()) win.destroy();
    if (wc && !wc.isDestroyed()) wc.close();
    ses.webRequest.onHeadersReceived(null);
    await ses.clearStorageData().catch(() => {});
    await ses.closeAllConnections().catch(() => {});
  }
}

/** الميديا الملتقطة بصيغة DownloadSession.fromMedia، بلا الجودات المكررة لنفس الفيديو */
async function describe(list, { ses, guard, signal }) {
  const full = await Promise.all(
    list.map(async (m) => ({
      ...m,
      // جلسة النافذة بس. cookies متصفح المستخدم ما إلها علاقة هون
      cookies: (await ses.cookies.get({ url: m.url })).map((c) => `${c.name}=${c.value}`).join('; '),
    }))
  );
  const children = new Set();
  await Promise.all(
    full.filter((m) => m.kind === 'hls').map(async (m) => {
      const headers = { Referer: m.referer, ...(m.cookies ? { Cookie: m.cookies } : {}) };
      const res = await guard.get(m.url, { headers, signal }).catch(() => null);
      for (const child of res ? playlistChildren(res.body.toString('utf8'), res.url) : []) children.add(child.split(/[?#]/)[0]);
    })
  );
  const hasVideo = full.some((m) => m.kind !== 'audio');
  const order = { hls: 0, dash: 0, video: 1, audio: 2 };
  return full
    .filter((m) => !children.has(m.url.split(/[?#]/)[0]) && !(hasVideo && m.kind === 'audio'))
    .sort((a, b) => order[a.kind] - order[b.kind] || b.size - a.size)
    .slice(0, MAX_MEDIA)
    .map(({ kind, url, referer, cookies }) => ({
      referer,
      cookies,
      ...(kind === 'hls' || kind === 'dash' ? { manifest: url, files: [] } : { files: [{ url, ext: mediaExt(url) }] }),
    }));
}

module.exports = { capturePage };
