'use strict';

/* اختبار تنزيل الفيديو على التطبيق الحقيقي:
   يفتح دولاب التنزيل من رابط، يختار 1080p، وينتظر التنزيل من سيرفر محلي.

   التشغيل:
     node test/download-e2e.js
     $env:APP_EXE='dist\FileConverter-Portable-0.3.0.exe'; node test/download-e2e.js
*/

const { spawn, execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out', 'download-e2e');
const USER_DATA = path.join(OUT, 'userdata');
const PORT = Number(process.env.PORT || 9232);
const APP_EXE = process.env.APP_EXE ? path.resolve(ROOT, process.env.APP_EXE) : null;
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}

/** بيسكّر بس النسخ اللي شغّلها هالاختبار (بمنفذه)، مش برنامج المستخدم ولا تطبيقات Electron تانية */
function killApp() {
  const ps =
    `$n = 40; while ($n -gt 0) { $p = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*--remote-debugging-port=${PORT}*' }; if (-not $p) { break }; $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 300; $n-- }`;
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      stdio: 'ignore',
    });
  } catch (_) {
    /* ما كان شغّال */
  }
}

async function waitPortFree(timeout = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/json/version`);
      await sleep(250);
    } catch (_) {
      return true;
    }
  }
  return false;
}

async function findTarget(suffix, timeout = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      .then((r) => r.json())
      .catch(() => []);
    const hit = list.find((t) => t.url && t.url.endsWith(suffix) && t.type === 'page');
    if (hit) return hit;
    await sleep(200);
  }
  return null;
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiting = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  return {
    ready,
    close: () => ws.close(),
    send(method, params = {}) {
      const myId = ++id;
      return new Promise((resolve) => {
        waiting.set(myId, resolve);
        ws.send(JSON.stringify({ id: myId, method, params }));
      });
    },
    async eval(expression) {
      const r = await this.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.error) throw new Error(JSON.stringify(r.error));
      if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text);
      return r.result && r.result.result ? r.result.result.value : undefined;
    },
  };
}

function readLog(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

async function waitForEvent(logFile, events, timeout = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const hit = readLog(logFile).find((e) => events.includes(e.event));
    if (hit) return hit;
    await sleep(300);
  }
  return null;
}

async function waitForHudEval(hudCdp, expression, predicate, timeout = 12000) {
  const t0 = Date.now();
  let value = null;
  while (Date.now() - t0 < timeout) {
    value = await hudCdp.eval(expression);
    if (predicate(value)) return value;
    await sleep(250);
  }
  return value;
}

function runPowerShell(script) {
  const full = "$ProgressPreference = 'SilentlyContinue'\n" + script;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
}

/** كل نوافذ ويندوز العلوية الظاهرة: hwnd + الأنماط الموسّعة + العنوان (base64) */
function visibleTopWindows() {
  const script = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class FcWinProbe {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  public static List<string> All() {
    var res = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      string t = sb.ToString();
      if (!string.IsNullOrEmpty(t)) {
        long ex = GetWindowLongPtr(h, -20).ToInt64();
        res.Add(h.ToInt64() + "|" + ex + "|" + Convert.ToBase64String(Encoding.UTF8.GetBytes(t)));
      }
      return true;
    }, IntPtr.Zero);
    return res;
  }
}
"@
[FcWinProbe]::All() | ForEach-Object { Write-Output $_ }
`;
  const out = runPowerShell(script);
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [hwnd, ex, titleB64] = line.split('|');
      let title = '';
      try {
        title = Buffer.from(titleB64 || '', 'base64').toString('utf8');
      } catch (_) {
        title = '';
      }
      return { hwnd: Number(hwnd), ex: Number(ex), title };
    });
}

function countDownloadProcesses(dirPart) {
  const script = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$list = Get-CimInstance Win32_Process -Filter "Name='yt-dlp.exe' OR Name='ffmpeg.exe' OR Name='ffprobe.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${dirPart}') }
Write-Output ("COUNT=" + @($list).Count)
`;
  const out = runPowerShell(script);
  const m = /COUNT=(\d+)/.exec(out);
  return m ? Number(m[1]) : -1;
}

/** ضغطة Esc حقيقية على مستوى النظام حتى يشوفها الخطاف العام (uiohook) */
function sendSystemEscape() {
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FcKey {
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
"@
[FcKey]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 60
[FcKey]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero)
Write-Output 'ESC_SENT'
`;
  const out = runPowerShell(script);
  return /ESC_SENT/.test(out);
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA, { recursive: true });
  const videos = path.join(OUT, 'videos');
  fs.mkdirSync(videos, { recursive: true });

  killApp();
  await waitPortFree();

  const logFile = path.join(OUT, 'test.log');

  // فيديو تجريبي صغير
  const sample = path.join(OUT, 'sample.mp4');
  try {
    const ffmpeg = require('ffmpeg-static');
    execFileSync(
      ffmpeg,
      ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-pix_fmt', 'yuv420p', sample],
      { stdio: 'ignore', timeout: 60000 }
    );
  } catch (e) {
    console.log('  FAIL  ما قدرنا نولّد فيديو تجريبي');
    process.exit(1);
  }

  const server = http.createServer((req, res) => {
    if (/^\/slow\.mp4(\?|$)/.test(req.url)) {
      // ملف يكفي لثواني تنزيل: رأس MP4 حقيقي + بايتات صفرية بطيئة
      const head = fs.readFileSync(sample);
      const total = 64 * 1024 * 1024;
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': total });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': total });
      res.write(head);
      let sent = head.length;
      const chunk = Buffer.alloc(64 * 1024, 0);
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        if (sent >= total) {
          clearInterval(timer);
          res.end();
          return;
        }
        const n = Math.min(chunk.length, total - sent);
        res.write(n === chunk.length ? chunk : chunk.subarray(0, n));
        sent += n;
      }, 60);
      req.on('close', () => clearInterval(timer));
      res.on('close', () => clearInterval(timer));
      return;
    }
    if (!/\.mp4(\?|$)/.test(req.url)) {
      res.writeHead(404).end();
      return;
    }
    const data = fs.readFileSync(sample);
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': data.length });
    res.end(data);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  // النسخة المبنية بترفض أي عنوان محلي مهما كان، فبدها فيديو من الإنترنت
  const url = APP_EXE ? 'https://media.w3.org/2010/05/sintel/trailer.mp4' : `${baseUrl}/sample.mp4`;
  const slowUrl = APP_EXE ? 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8' : `${baseUrl}/slow.mp4`;

  fs.writeFileSync(
    path.join(USER_DATA, 'prefs.json'),
    JSON.stringify({ downloadDir: videos, seenIntro: true }, null, 2)
  );

  const env = {
    ...process.env,
    CONVERTER_USER_DATA: USER_DATA,
    CONVERTER_DOWNLOAD_URL: url,
    CONVERTER_ALLOW_LOCAL: new URL(baseUrl).host,
    CONVERTER_SKIP_SAVE_DIALOG: '1',
    CONVERTER_TEST_LOG: logFile,
  };

  let child = null;
  let cdp = null;
  let child2 = null;
  let cdp2 = null;
  try {
    child = spawn(
      APP_EXE || ELECTRON,
      APP_EXE ? [`--remote-debugging-port=${PORT}`] : ['.', `--remote-debugging-port=${PORT}`],
      { cwd: ROOT, stdio: 'ignore', env }
    );

    const target = await findTarget('/ui/radial/index.html');
    if (!target) throw new Error('الدولاب ما فتح');
    cdp = connect(target.webSocketDebuggerUrl);
    await cdp.ready;

    console.log('— دولاب التنزيل —');
    let chips = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      chips = (await cdp.eval(`[...document.querySelectorAll('.chip')].map(c => c.dataset.id)`)) || [];
      if (chips.length) break;
      await sleep(200);
    }
    assert(
      chips.join(',') === 'video1080,video720,video480,video360,video,audio',
      `خيارات التنزيل (${chips.join(',')})`
    );

    const hub = await cdp.eval(`(() => {
      // لو المؤشر صادف فوق أول زر بيظهر وصف الجودة بدل اسم الموقع — نرجّع عرض الموقع
      const c = document.querySelector('.chip');
      if (c) c.dispatchEvent(new MouseEvent('mouseleave'));
      return { title: document.getElementById('hubTitle').textContent, sub: document.getElementById('hubSub').textContent };
    })()`);
    assert(hub.title === 'تنزيل فيديو', `عنوان الدولاب: ${hub.title}`);
    assert(hub.sub.includes(new URL(url).hostname), `الموقع بالوسط: ${hub.sub}`);

    await cdp.eval(`document.querySelector('.chip[data-id="video1080"]').click(); true`);

    console.log('— التنزيل —');
    const done = await waitForEvent(logFile, ['download-done', 'download-error'], 120000);
    assert(!!done && done.event === 'download-done', `التنزيل خلص (${done ? done.event : 'ما وصل شي'})`);

    const files = fs.readdirSync(videos).filter((f) => f.toLowerCase().endsWith('.mp4'));
    assert(files.length === 1, `ملف MP4 بالناتج (${files.join(', ')})`);
    if (files.length) {
      const size = fs.statSync(path.join(videos, files[0])).size;
      assert(size > 0, `حجم الملف ${size} بايت`);
    }

    console.log('— نافذة Dynamic-Island HUD شفافة للنقرات —');
    const logs1 = readLog(logFile);
    const hudShowEv = logs1.find((e) => e.event === 'hud-show');
    assert(
      !!hudShowEv && hudShowEv.bounds && hudShowEv.bounds.width === 460 && hudShowEv.bounds.height === 112 && hudShowEv.bounds.y <= 30,
      `نافذة الـ HUD ظهرت أعلى منتصف الشاشة (${JSON.stringify(hudShowEv && hudShowEv.bounds)})`
    );
    const modeEv = logs1.find((e) => e.event === 'download-progress-mode');
    assert(
      !!modeEv && modeEv.hud === true && modeEv.clickThrough === true && modeEv.focused === false && modeEv.focusable === false,
      `الـ HUD شفاف للنقرات وغير قابل للتركيز وما سحب التركيز (${JSON.stringify(modeEv || null)})`
    );

    /* --------------------- إلغاء التنزيل بـ Esc --------------------- */
    console.log('— إلغاء التنزيل بـ Esc وتنظيف البقايا —');
    try { cdp.close(); } catch (_) {}
    cdp = null;
    try { child.kill(); } catch (_) {}
    child = null;
    killApp();
    await waitPortFree();

    const videosCancel = path.join(OUT, 'videos-cancel');
    fs.mkdirSync(videosCancel, { recursive: true });
    fs.writeFileSync(
      path.join(USER_DATA, 'prefs.json'),
      JSON.stringify({ downloadDir: videosCancel, seenIntro: true }, null, 2)
    );
    const logFile2 = path.join(OUT, 'test-cancel.log');
    try { fs.unlinkSync(logFile2); } catch (_) {}
    const env2 = {
      ...env,
      CONVERTER_DOWNLOAD_URL: slowUrl,
      CONVERTER_TEST_LOG: logFile2,
    };
    child2 = spawn(
      APP_EXE || ELECTRON,
      APP_EXE ? [`--remote-debugging-port=${PORT}`] : ['.', `--remote-debugging-port=${PORT}`],
      { cwd: ROOT, stdio: 'ignore', env: env2 }
    );
    const target2 = await findTarget('/ui/radial/index.html');
    if (!target2) throw new Error('الدولاب ما فتح (٢)');
    cdp2 = connect(target2.webSocketDebuggerUrl);
    await cdp2.ready;
    let chips2 = [];
    const t2 = Date.now();
    while (Date.now() - t2 < 15000) {
      chips2 = (await cdp2.eval(`[...document.querySelectorAll('.chip')].map(c => c.dataset.id)`)) || [];
      if (chips2.length) break;
      await sleep(200);
    }
    assert(chips2.length === 6, `دولاب التنزيل فتح مرة تانية (${chips2.join(',')})`);
    await cdp2.eval(`document.querySelector('.chip[data-id="video1080"]').click(); true`);
    const lowerUiState = await cdp2.eval(`(() => {
      const veil = document.getElementById('veil');
      const hint = document.getElementById('hint');
      const card = document.getElementById('card');
      const vr = veil.getBoundingClientRect();
      const cs = (el) => getComputedStyle(el);
      return {
        cardHidden: card.hidden,
        cardDisplay: cs(card).display,
        hintHidden: hint.hidden,
        hintDisplay: cs(hint).display,
        veilHidden: veil.hidden,
        veilDisplay: cs(veil).display,
        veilVisibility: cs(veil).visibility,
        veilOpacity: cs(veil).opacity,
        veilRect: { w: vr.width, h: vr.height },
        bodyBg: cs(document.body).backgroundColor,
      };
    })()`);
    assert(
      !!lowerUiState &&
        lowerUiState.cardHidden === true &&
        lowerUiState.cardDisplay === 'none' &&
        lowerUiState.hintHidden === true &&
        lowerUiState.hintDisplay === 'none' &&
        lowerUiState.veilHidden === true &&
        lowerUiState.veilDisplay === 'none' &&
        lowerUiState.veilRect.w === 0 &&
        lowerUiState.veilRect.h === 0 &&
        /rgba\(0, 0, 0, 0\)|transparent/.test(lowerUiState.bodyBg),
      `لا توجد خلفية معتمة/تمويه ولا بطاقة ولا شريط سفلي أثناء التنزيل (${JSON.stringify(lowerUiState)})`
    );
    const progressMode = await waitForEvent(logFile2, ['download-progress-mode'], 30000);
    assert(!!progressMode && progressMode.hud === true, 'التنزيل بدأ ووضع الـ HUD انفعّل');
    const hudTarget = await findTarget('/ui/hud/index.html', 15000);
    assert(!!hudTarget, 'صفحة الـ Dynamic Island HUD موجودة');
    const hudCdp = hudTarget ? connect(hudTarget.webSocketDebuggerUrl) : null;
    if (hudCdp) await hudCdp.ready;
    await sleep(900);
    const hudInfo = hudCdp
      ? await hudCdp.eval(`(() => ({
          visible: document.querySelector('.island').classList.contains('is-visible'),
          status: document.querySelector('.island').dataset.status,
          title: document.querySelector('.hud-title').textContent,
          fillWidth: document.querySelector('.hud-fill').style.width,
          percent: document.querySelector('.hud-percent').textContent,
          detail: document.querySelector('.hud-detail').textContent,
        }))()`)
      : null;
    assert(
      !!hudInfo && hudInfo.visible && (hudInfo.status === 'downloading' || hudInfo.status === 'preparing'),
      `الـ HUD ظاهر بحالة التنزيل (${JSON.stringify(hudInfo)})`
    );
    if (hudCdp) {
      const livePercent = await waitForHudEval(
        hudCdp,
        `(() => ({
          percent: document.querySelector('.hud-percent').textContent,
          fill: document.querySelector('.hud-fill').style.width,
          detail: document.querySelector('.hud-detail').textContent,
        }))()`,
        (v) => v && /^[1-9]\d*%$/.test(String(v.percent || '')) && Number.parseFloat(v.fill) > 0,
        12000
      );
      assert(
        !!livePercent && /^[1-9]\d*%$/.test(String(livePercent.percent || '')),
        `نسبة التقدّم الحقيقية ظهرت على الـ HUD (${JSON.stringify(livePercent || null)})`
      );
    }

    /* ------------- أنماط نافذة الـ HUD على ويندوز + اختفاء الطبقة السفلية ------------- */
    const topWindows = visibleTopWindows();
    const hudWindows = topWindows.filter((w) => w.title.includes('تنزيل الفيديو'));
    const hudWin = hudWindows[0] || null;
    const ex = hudWin ? hudWin.ex : 0;
    const hudFlags = {
      noActivate: !!(ex & 0x08000000),
      transparent: !!(ex & 0x00000020),
      topmost: !!(ex & 0x00000008),
      layered: !!(ex & 0x00080000),
    };
    assert(
      !!hudWin && hudFlags.noActivate && hudFlags.transparent && hudFlags.topmost && hudFlags.layered,
      `نمط نافذة الـ HUD: NOACTIVATE + TRANSPARENT + TOPMOST + LAYERED (ex=0x${(ex >>> 0).toString(16).padStart(8, '0')} ${JSON.stringify(hudFlags)})`
    );
    assert(
      !topWindows.some((w) => w.title.includes('اختر الصيغة')),
      'نافذة الدولاب السفلية مخفية بالكامل وما ظلت فوق سطح المكتب'
    );
    const lowerAgain = await cdp2.eval(`(() => {
      const veil = document.getElementById('veil');
      const hint = document.getElementById('hint');
      const card = document.getElementById('card');
      return {
        veil: getComputedStyle(veil).display,
        hint: getComputedStyle(hint).display,
        card: getComputedStyle(card).display,
      };
    })()`);
    assert(
      !!lowerAgain && lowerAgain.veil === 'none' && lowerAgain.hint === 'none' && lowerAgain.card === 'none',
      `الخلفية والبطانة السفلية ضلّوا مخفيين خلال التنزيل (${JSON.stringify(lowerAgain)})`
    );

    /* --------------------- إلغاء التنزيل بـ Esc عبر الخطاف العام --------------------- */
    const cancelStarted = Date.now();
    const escSent = sendSystemEscape();
    assert(escSent, 'إرسال ضغطة Esc نظامية');
    const cancelAbort = await waitForEvent(logFile2, ['download-abort-request'], 10000);
    assert(
      !!cancelAbort && cancelAbort.source === 'hook-escape',
      `الخطاف العام التقط Esc وطلب الإلغاء (${JSON.stringify(cancelAbort || null)})`
    );
    if (hudCdp) {
      try { hudCdp.close(); } catch (_) {}
    }
    const cancelDone = await waitForEvent(logFile2, ['download-cancelled', 'download-error'], 25000);
    const cancelElapsed = Date.now() - cancelStarted;
    assert(
      !!cancelDone && cancelDone.event === 'download-cancelled',
      `إلغاء التنزيل بـ Esc اشتغل (${cancelDone ? cancelDone.event : 'ما وصل شي'})`
    );
    assert(cancelElapsed < 10000, `الإلغاء كان سريع بدون تعليق (${cancelElapsed}ms)`);
    const logs2 = readLog(logFile2);
    assert(
      logs2.some((e) => e.event === 'hud-hide'),
      'الـ HUD اختفى بعد الإلغاء'
    );
    await sleep(500);
    const leftovers = fs.readdirSync(videosCancel);
    assert(
      leftovers.length === 0,
      `ما في ملفات ناقصة بعد الإلغاء (${leftovers.join(', ') || 'نظيف'})`
    );
    const stray = countDownloadProcesses('videos-cancel');
    assert(stray === 0, `ما في عمليات yt-dlp/ffmpeg معلّقة بعد الإلغاء (${stray})`);
  } catch (err) {
    assert(false, `الاختبار فشل: ${(err && err.message) || err}`);
  } finally {
    try {
      if (cdp) cdp.close();
    } catch (_) {
      /* تجاهل */
    }
    try {
      if (cdp2) cdp2.close();
    } catch (_) {
      /* تجاهل */
    }
    try {
      if (child) child.kill();
    } catch (_) {
      /* تجاهل */
    }
    try {
      if (child2) child2.kill();
    } catch (_) {
      /* تجاهل */
    }
    server.close();
    killApp();
  }

  console.log(failures === 0 ? '\nتنزيل الفيديو شغّال على التطبيق' : `\n${failures} مشكلة`);
  process.exit(failures === 0 ? 0 : 1);
})();
