'use strict';

/**
 * تشغيل yt-dlp: البيئة، الخيارات المشتركة، التشغيل والإيقاف.
 * اختيار الإصدار وتحديثه بـ ytdlpupdate.js.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { systemTool } = require('./paths');

/** النسخة المرفقة مع البرنامج */
const BUNDLED_EXE = path.join(__dirname, '..', 'assets', 'bin', 'yt-dlp', 'yt-dlp.exe');

/**
 * يوتيوب بيحتاج JavaScript runtime مع yt-dlp (Node 22 وفوق). بدل ما نرفق واحد، منشغّل ملف
 * البرنامج نفسه كـ Node (ELECTRON_RUN_AS_NODE) — نفس النسخة المرفقة، بدون أي تنزيل إضافي.
 */
function jsRuntimeArgs() {
  return ['--no-js-runtimes', '--js-runtimes', `node:${process.execPath}`];
}

/** tempDir: مجلد خاص بالتشغيلة وبينمسح بعدها */
function ytdlpEnv(tempDir) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  if (tempDir) Object.assign(env, { TEMP: tempDir, TMP: tempDir });
  // إعدادات بروكسي بمتغيّرات البيئة كانت بتخلّي ffmpeg يتخطى فحص العناوين، و NODE_OPTIONS بيغيّر الـ runtime
  for (const key of Object.keys(env)) if (/^(?:(?:https?|all|no)_proxy|node_options)$/i.test(key)) delete env[key];
  return env;
}

const isAscii = (text) => /^[\x20-\x7e]*$/.test(text);

/** الاسم القصير لويندوز (8.3) لنفس الملف أو المجلد. القرص ممكن يكون بدون أسماء قصيرة، فبيرجع المسار الأصلي */
function shortPath(target) {
  return new Promise((resolve) => {
    // المسار بمتغيّر بيئة، حتى ما ينفهم أي رمز فيه كأمر
    const options = { windowsHide: true, windowsVerbatimArguments: true, timeout: 5000, env: { ...process.env, FC_LONG: target } };
    execFile(process.env.ComSpec || 'cmd.exe', ['/d /v:off /c for %I in ("%FC_LONG%") do @echo %~sI'], options, (err, stdout) => {
      const short = String(stdout).trim();
      resolve(!err && isAscii(short) && fs.existsSync(short) ? short : target);
    });
  });
}

/**
 * curl جوّا yt-dlp (بيستعمله Instagram و TikTok) ما بيقدر يفتح ملف الشهادات تبعه إذا مسار الأداة فيه
 * حروف غير لاتينية، متل اسم مستخدم عربي. فمنشغّل نفس الملف من مساره القصير، وإذا القرص ما فيه
 * أسماء قصيرة فمن وصلة لمجلد الأداة جوّا مجلد التشغيلة. المسار العادي ما بيتغيّر عليه شي.
 */
async function launchPath(exe, tempDir, toShort = shortPath) {
  if (isAscii(exe)) return exe;
  const short = await toShort(exe);
  if (isAscii(short) || !tempDir) return short;
  try {
    const base = isAscii(tempDir) ? tempDir : await toShort(tempDir);
    if (!isAscii(base)) return exe;
    const dir = path.dirname(exe);
    // اسم لكل نسخة من الأداة، لأنها ممكن تتحدّث بنص التشغيلة
    const link = path.join(base, `tool-${crypto.createHash('sha1').update(dir).digest('hex').slice(0, 8)}`);
    await fs.promises.symlink(dir, link, 'junction').catch((err) => {
      if (err.code !== 'EEXIST') throw err; // موجودة من أمر سابق بنفس التشغيلة
    });
    return path.join(link, path.basename(exe));
  } catch (_) {
    return exe; // باقي المواقع بتشتغل منه
  }
}

/**
 * الخيارات المشتركة لكل تشغيلة: بدون إعدادات أو إضافات yt-dlp تبعت المستخدم،
 * وكل الاتصالات عبر وسيط الفحص (netguard).
 */
function commonArgs({ proxy, headers = {} }) {
  // بدون utf-8 بيطبع بترميز ويندوز وبيحذف أي حرف عربي، حتى من مسار الملف
  const args = ['--ignore-config', '--no-plugin-dirs', '--encoding', 'utf-8', '--color', 'never', ...jsRuntimeArgs()];
  if (proxy) args.push('--proxy', proxy);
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
    const killer = spawn(systemTool('taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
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
async function runTool(exe, args, { input, cwd, tempDir, signal, timeoutMs = 0, onLine } = {}) {
  const file = await launchPath(exe, tempDir);
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(cancelError());
      return;
    }
    let child;
    const spawnFailed = (err) => reject(Object.assign(err, { spawnFailed: true }));
    try {
      child = spawn(file, args, { windowsHide: true, cwd, env: ytdlpEnv(tempDir) });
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
  launchPath,
  runTool,
};
