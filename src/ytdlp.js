'use strict';

/**
 * تشغيل yt-dlp: البيئة، الخيارات المشتركة، التشغيل والإيقاف.
 * اختيار الإصدار وتحديثه بـ ytdlpupdate.js.
 */

const path = require('path');
const { spawn } = require('child_process');

/** النسخة المرفقة مع البرنامج */
const BUNDLED_EXE = path.join(__dirname, '..', 'assets', 'bin', 'yt-dlp', 'yt-dlp.exe');

/**
 * يوتيوب بيحتاج JavaScript runtime مع yt-dlp (Node 22 وفوق). بدل ما نرفق واحد، منشغّل ملف
 * البرنامج نفسه كـ Node (ELECTRON_RUN_AS_NODE) — نفس النسخة المرفقة، بدون أي تنزيل إضافي.
 */
function jsRuntimeArgs() {
  return ['--no-js-runtimes', '--js-runtimes', `node:${process.execPath}`];
}

/** tempDir: مجلد خاص بالتشغيلة وبينمسح بعدها — فيه نسخة yt-dlp المؤقتة من cookies المتصفح */
function ytdlpEnv(tempDir) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  if (tempDir) Object.assign(env, { TEMP: tempDir, TMP: tempDir });
  // إعدادات بروكسي بمتغيّرات البيئة كانت بتخلّي ffmpeg يتخطى فحص العناوين، و NODE_OPTIONS بيغيّر الـ runtime
  for (const key of Object.keys(env)) if (/^(?:(?:https?|all|no)_proxy|node_options)$/i.test(key)) delete env[key];
  return env;
}

/**
 * الخيارات المشتركة لكل تشغيلة: بدون إعدادات أو إضافات yt-dlp تبعت المستخدم،
 * وكل الاتصالات عبر وسيط الفحص (netguard).
 */
function commonArgs({ proxy, cookies, headers = {} }) {
  // بدون utf-8 بيطبع بترميز ويندوز وبيحذف أي حرف عربي، حتى من مسار الملف
  const args = ['--ignore-config', '--no-plugin-dirs', '--encoding', 'utf-8', '--color', 'never', ...jsRuntimeArgs()];
  if (proxy) args.push('--proxy', proxy);
  if (cookies) args.push('--cookies-from-browser', cookies);
  for (const [name, value] of Object.entries(headers)) args.push('--add-headers', `${name}:${value}`);
  return args;
}

/** JSON لـ stdin. yt-dlp بيقرأه بترميز ويندوز، فالحروف غير اللاتينية بتنكتب \uXXXX */
function asciiJson(value) {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function cancelError() {
  return Object.assign(new Error('تم إلغاء التنزيل.'), { cancelled: true, code: 'cancelled' });
}

/** نقتل العملية وكل الأبناء (ffmpeg) على ويندوز — بدون أي انتظار متزامن */
function killProcessTree(child) {
  if (!child || !child.pid) return;
  const fallback = () => {
    try {
      child.kill();
    } catch (_) {
      /* تجاهل */
    }
  };
  try {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', fallback);
    killer.on('exit', (code) => code !== 0 && fallback());
    killer.unref();
  } catch (_) {
    fallback();
  }
}

/**
 * يشغّل الأداة ويرجّع { code, stdout, stderr, timedOut }.
 * الإلغاء بيرجّع cancelError بعد ما العملية تسكّر فعلاً (أو بعد 7 ثواني كحد أقصى)،
 * وفشل التشغيل نفسه بيرجّع خطأ فيه spawnFailed.
 */
function runTool(exe, args, { input, cwd, tempDir, signal, timeoutMs = 0, onLine } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(cancelError());
      return;
    }
    let child;
    const spawnFailed = (err) => reject(Object.assign(err, { spawnFailed: true }));
    try {
      child = spawn(exe, args, { windowsHide: true, cwd, env: ytdlpEnv(tempDir) });
    } catch (err) {
      spawnFailed(err);
      return;
    }

    const out = [];
    let stderr = '';
    let pending = '';
    let timedOut = false;
    let stopping = false;
    const timers = [];
    const later = (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      timers.push(timer);
    };

    const settle = (fn) => {
      for (const timer of timers) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', stop);
      fn();
    };
    const finish = (code) =>
      settle(() => {
        if (signal && signal.aborted) reject(cancelError());
        else resolve({ code, stdout: out.join(''), stderr, timedOut });
      });
    function stop() {
      if (stopping) return;
      stopping = true;
      killProcessTree(child);
      later(() => child.kill(), 2000);
      // العملية ما سكّرت؟ منرجّع بدل ما يعلق التنزيل
      later(() => finish(-1), 7000);
    }

    // setEncoding: حرف عربي مقسوم بين دفعتين ما بيخرب
    child.stdout.setEncoding('utf8').on('data', (text) => {
      if (!onLine) {
        out.push(text);
        return;
      }
      const lines = (pending + text).split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) onLine(line);
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr = (stderr + text).slice(-40000);
    });
    child.stdin.on('error', () => {}); // سكّر قبل ما يقرأ
    child.stdin.end(input);
    child.on('error', (err) => settle(() => spawnFailed(err)));
    child.on('close', (code) => {
      if (onLine && pending) onLine(pending);
      finish(typeof code === 'number' ? code : -1);
    });

    if (signal) signal.addEventListener('abort', stop, { once: true });
    if (timeoutMs) {
      later(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
    }
  });
}

module.exports = {
  BUNDLED_EXE,
  jsRuntimeArgs,
  ytdlpEnv,
  commonArgs,
  asciiJson,
  cancelError,
  runTool,
};
