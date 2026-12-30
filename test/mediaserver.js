'use strict';

/* موقع محلي صغير لاختبارات التنزيل: كل أنواع الروابط بدون إنترنت.
   الفيديوهات بتتولّد بـ ffmpeg أول مرة بمجلد مؤقت. */

const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { getFfmpeg } = require('../src/engine/media');

function ffmpeg(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(getFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd, windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err || `ffmpeg ${code}`))));
  });
}

const source = (size, seconds) => ['-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=${size}:rate=10`, '-f', 'lavfi', '-i', `sine=duration=${seconds}`];
const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-g', '10'];
const HLS = ['-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod'];

async function makeFiles(dir) {
  fs.mkdirSync(dir, { recursive: true });
  await Promise.all([
    ffmpeg([...source('320x240', 2), ...X264, 'clip.mp4'], dir),
    ffmpeg([...source('640x360', 2), ...X264, 'v-360.mp4'], dir),
    ffmpeg([...source('1280x720', 2), ...X264, 'v-720.mp4'], dir),
    ffmpeg([...source('320x240', 2), '-c:v', 'libvpx', '-b:v', '200k', '-c:a', 'libvorbis', 'old.webm'], dir),
    ffmpeg([...source('320x240', 2), '-vn', '-c:a', 'aac', 'song.m4a'], dir),
    ffmpeg([...source('320x240', 2), '-an', ...X264.slice(0, 6), 'silent.mp4'], dir),
    ffmpeg([...source('640x360', 4), ...X264, ...HLS, '-hls_segment_filename', 'h360-%d.ts', 'h360.m3u8'], dir),
    // عمودي: الجودة 720 معناها العرض، مش الارتفاع
    ffmpeg([...source('720x1280', 4), ...X264, ...HLS, '-hls_segment_filename', 'h720-%d.ts', 'h720.m3u8'], dir),
    ffmpeg([...source('320x240', 40), ...X264, ...HLS, '-hls_segment_filename', 'long-%d.ts', 'long.m3u8'], dir),
    ffmpeg([...source('320x240', 2), ...X264, '-f', 'dash', '-seg_duration', '1', 'dash.mpd'], dir),
  ]);
  const text = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'master.m3u8'),
    '#EXTM3U\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2"\nh360.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=720x1280,CODECS="avc1.42c01f,mp4a.40.2"\nh720.m3u8\n'
  );
  fs.writeFileSync(path.join(dir, 'live.m3u8'), text('h360.m3u8').replace('#EXT-X-ENDLIST', '').replace('#EXT-X-PLAYLIST-TYPE:VOD\n', ''));
  // جزء واحد ناقص من 40 (بيتسامح)، ونص الأجزاء ناقصة (بينرفض)
  fs.writeFileSync(path.join(dir, 'gap.m3u8'), text('long.m3u8').replace('long-20.ts', 'gone-20.ts'));
  fs.writeFileSync(path.join(dir, 'broken.m3u8'), text('long.m3u8').replace(/long-(\d*[02468])\.ts/g, 'gone-$1.ts'));
  fs.writeFileSync(
    path.join(dir, 'drm.mpd'),
    text('dash.mpd').replace(/(<AdaptationSet[^>]*>)/g, '$1<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>')
  );
  return dir;
}

const page = (title, body, head = '') =>
  `<!doctype html><html lang="ar"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

const TYPES = { mp4: 'video/mp4', webm: 'video/webm', m4a: 'audio/mp4', m3u8: 'application/vnd.apple.mpegurl', mpd: 'application/dash+xml', ts: 'video/mp2t', m4s: 'video/iso.segment' };

/**
 * @param {string} dir مجلد فيه ملفات makeFiles
 * @returns {Promise<{ url: string, host: string, hits: object[], expire: Function, close: Function }>}
 */
function serve(dir) {
  const hits = [];
  let key = 1;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const { pathname } = url;
    hits.push({ path: pathname, headers: req.headers });
    const html = (text, status = 200) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(text);
    const file = (name, type = TYPES[name.split('.').pop()]) => {
      const full = path.join(dir, name);
      if (!fs.existsSync(full)) {
        res.writeHead(404).end();
        return;
      }
      const data = fs.readFileSync(full);
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const from = range ? Number(range[1]) : 0;
      const to = range && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
      res.writeHead(range ? 206 : 200, {
        'content-type': type,
        'content-length': to - from + 1,
        'accept-ranges': 'bytes',
        ...(range ? { 'content-range': `bytes ${from}-${to}/${data.length}` } : {}),
      });
      res.end(data.subarray(from, to + 1));
    };
    const slow = (name, delay) => setTimeout(() => file(name), delay);

    const routes = {
      '/embed': () => html(page('صفحة فيها فيديو', '<video src="/media/clip.mp4" poster="/p.jpg"></video>')),
      // yt-dlp ما بيشوف هالروابط، بس بمصدر الصفحة
      '/config': () => html(page('فيديو من الإعدادات', `<div id="player"></div><script>window.conf={"src":"http:\\/\\/${req.headers.host}\\/media\\/master.m3u8"}</script>`)),
      '/variants': () => html(page('نفس الفيديو بجودتين', '<div data-low="/media/v-360.mp4" data-high="/media/v-720.mp4"></div>')),
      '/two': () => html(page('فيديوهين', '<div data-a="/media/clip.mp4"></div><div data-b="/media/v-360.mp4"></div>')),
      // إعلان قصير قبل الفيديو الأساسي
      '/with-ad': () => html(page('الفيديو الأساسي', '<div data-a="/media/clip.mp4"></div><div data-b="/media/long.m3u8"></div>')),
      '/hang': () => {}, // ما بيرد أبداً
      '/hiccup': () => (hits.filter((h) => h.path === '/hiccup').length < 2 ? req.socket.destroy() : html(page('بعد انقطاع', '<video src="/media/clip.mp4"></video>'))),
      '/short-link': () => res.writeHead(302, { location: '/media/clip.mp4?utm_source=x' }).end(),
      '/empty': () => html(page('مقال عادي', '<p>نص بدون أي فيديو.</p><img src="/a.png">')),
      '/player': () =>
        html(page('مشغّل بيبني الرابط', '<video id="v" width="640" height="360"></video><script>setTimeout(()=>{v.src=["/me","dia/cl","ip.m","p4"].join("");v.play()},300)</script>')),
      // المشغّل جوّا shadow DOM وبيستنى تشغيل
      '/shadow': () => html(page('مشغّل مخفي', '<div id="h"></div><script>const v=document.createElement("video");v.preload="none";h.attachShadow({mode:"open"}).append(v);v.src=["/me","dia/cl","ip.m","p4"].join("")</script>')),
      // زر ما بينعرف إنه تشغيل، فالمستخدم لازم يكبسه. وقائمة الفيديو بتحتاج cookie من الصفحة
      '/click': () => {
        res.setHeader('set-cookie', 'pass=42; Path=/');
        html(page('فيديو بكبسة', '<video id="v" width="640" height="360"></video><p id="go" style="position:fixed;inset:0">اضغط هون</p><script>go.onclick=()=>{go.remove();fetch("/guarded/master.m3u8");v.src=["/me","dia/cl","ip.m","p4"].join("");v.play()}</script>'));
      },
      '/guarded/master.m3u8': () => (/pass=42/.test(req.headers.cookie || '') ? file('master.m3u8') : res.writeHead(403).end()),
      '/spy': () => html(page('صفحة فضولية', '<video id="v"></video><script>fetch(new URLSearchParams(location.search).get("target")+"/empty").then(()=>document.title="وصلت",()=>document.title="ممنوع");window.open("https://example.com");v.src="/media/clip.mp4"</script>')),
      '/download.php': () => file('clip.mp4', 'video/mp4'),
      '/bin': () => file('clip.mp4', 'application/octet-stream'),
      '/doc.pdf': () => res.writeHead(200, { 'content-type': 'application/pdf' }).end(`%PDF-1.4\n${'x'.repeat(4000)}`),
      '/login-wall': () => html('ممنوع', 403),
      '/members': () => html('سجّل دخولك', 401),
      // رابط الملف بينتهي: expire() بتبطّل كل الروابط اللي طلعت قبل
      '/expiring': () => html(page('رابط مؤقت', `<video src="/signed/${key}/clip.mp4"></video>`)),
      '/to-internal': () => res.writeHead(302, { location: 'http://127.0.0.1:9/secret.mp4' }).end(),
      '/hop': () => res.writeHead(302, { location: '/media/clip.mp4' }).end(),
      '/media/slow.mp4': () => {
        // 40 ميغا على مهل، للإلغاء وانقطاع الإنترنت
        const total = 40 * 1024 * 1024;
        const from = Number((/^bytes=(\d+)-/.exec(req.headers.range || '') || [0, 0])[1]);
        res.writeHead(from || req.headers.range ? 206 : 200, {
          'content-type': 'video/mp4',
          'content-length': total - from,
          'accept-ranges': 'bytes',
          'content-range': `bytes ${from}-${total - 1}/${total}`,
        });
        const chunk = Buffer.alloc(64 * 1024, 7);
        let left = total - from;
        const timer = setInterval(() => {
          if (res.destroyed || left <= 0) {
            clearInterval(timer);
            res.end();
            return;
          }
          res.write(chunk.subarray(0, Math.min(chunk.length, left)));
          left -= chunk.length;
        }, 30);
      },
    };
    if (routes[pathname]) routes[pathname]();
    else if (/^\/media\/long-\d+\.ts$/.test(pathname)) slow(pathname.slice(7), 400);
    else if (pathname.startsWith('/signed/') && pathname.split('/')[2] !== String(key)) res.writeHead(403).end();
    else if (/^\/(?:media|guarded|signed)\//.test(pathname)) file(path.basename(pathname));
    else res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const host = `127.0.0.1:${server.address().port}`;
      resolve({
        url: `http://${host}`,
        host,
        hits,
        expire: () => (key += 1),
        close: () => {
          server.close();
          server.closeAllConnections();
        },
      });
    });
  });
}

module.exports = { makeFiles, serve };
