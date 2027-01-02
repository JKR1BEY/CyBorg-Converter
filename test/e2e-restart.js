'use strict';

/* إعادة تشغيل البرنامج الحقيقي: من زر الإعدادات ومن أيقونة الساعة، ومع تحويل شغّال، وتغييرات ما انحفظت،
   ونافذة معلّقة أو منهارة، وتحديث عم يتثبّت.
   إعادة التشغيل حقيقية: العملية القديمة بتنتهي وElectron بيرجع يفتح هالملف. الأسئلة بس وهمية (ما في مين يكبس).
   التشغيل: npm run test:e2e:restart     (أو سيناريو واحد: node test/e2e-restart.js frozen) */

if (process.env.CONVERTER_TOOL_FORMATS === undefined) process.env.CONVERTER_TOOL_FORMATS = 'heic,dng,rar'; // كل الصيغ ظاهرة، شو ما كان على الجهاز
const fs = require('fs');
const os = require('os');
const path = require('path');

const NAMES = ['frozen', 'recovers', 'crashed', 'normal', 'job', 'dirty', 'installing', 'tray'];
const AT_ONCE = 4;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(80)) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
  }
  return null;
}
/** سجل السيناريو: كل نسخة من البرنامج بتكتب فيه، والنسخة اللي بعدها بتقراه */
const readLog = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

if (!process.versions.electron) {
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-e2e-restart-'));
  // نفس برنامج ffmpeg بس مش تبع المحوّل: لازم يضل شغّال
  const stranger = spawn(require('ffmpeg-static'), ['-loglevel', 'quiet', '-re', '-f', 'lavfi', '-i', 'anullsrc', '-f', 'null', '-'], { windowsHide: true, stdio: 'ignore' });
  let failed = 0;

  async function run(name) {
    const work = path.join(dir, name);
    const log = path.join(work, 'log.txt');
    fs.mkdirSync(path.join(work, 'user'), { recursive: true });
    fs.writeFileSync(path.join(work, 'user', 'prefs.json'), '{"seenIntro":true}');
    let errors = '';
    const child = spawn(require('electron'), [__filename], {
      env: {
        ...process.env, SCENARIO: name, WORK: work, STRANGER: String(stranger.pid),
        CONVERTER_USER_DATA: path.join(work, 'user'), CONVERTER_SKIP_SAVE_DIALOG: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr.on('data', (d) => { errors += d; });
    const ended = await until(() => readLog(log).some((l) => l.end), 75000);
    const lines = readLog(log);
    const pids = lines.filter((l) => l.start).map((l) => l.start);
    await until(() => !pids.some(alive), 5000);
    for (const pid of pids.filter(alive)) process.kill(pid);
    const checks = lines.filter((l) => l.label);
    const { page } = lines.find((l) => l.page) || {};
    if (page) {
      checks.push({ ok: await until(() => !alive(page), 3000), label: 'الخروج والنافذة معلّقة: عمليتها انتهت' });
      if (alive(page)) process.kill(page);
    }
    const ok = ended && checks.length && checks.every((c) => c.ok);
    if (!ok) failed += 1;
    console.log([`— ${name} —`, ...checks.map((c) => `  ${c.ok ? 'OK ' : 'FAIL'} ${c.label}`), ...(ok ? [] : [`  FAIL ${ended ? '' : 'ما خلص'}\n${errors.slice(0, 2500)}`])].join('\n'));
  }

  (async () => {
    const queue = process.argv[2] ? [process.argv[2]] : [...NAMES];
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      while (queue.length) await run(queue.shift());
    }));
    stranger.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    console.log(failed ? `❌ فشل ${failed}` : '✅ إعادة التشغيل شغّالة');
    process.exit(failed ? 1 : 0);
  })();
} else {
  const childProcess = require('child_process');
  const { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain } = require('electron');
  const { SCENARIO, WORK, STRANGER } = process.env;
  const LOG = path.join(WORK, 'log.txt');
  const note = (line) => fs.appendFileSync(LOG, `${JSON.stringify(line)}\n`);
  const previous = readLog(LOG);
  const RUN = previous.filter((l) => l.start).length;
  note({ start: process.pid });
  const assert = (ok, label) => note({ ok: !!ok, label });

  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  globalShortcut.register = () => true;

  const spawned = [];
  const { spawn } = childProcess;
  childProcess.spawn = (command, args, options) => {
    const child = spawn(command, args, options);
    spawned.push({ pid: child.pid });
    return child;
  };

  let tray = [];
  const build = Menu.buildFromTemplate;
  Menu.buildFromTemplate = (template) => {
    if (template.some((item) => item.label === 'الإعدادات')) tray = template;
    return build(template);
  };
  const trayItem = (label) => tray.find((item) => item.label === label);

  /** كل سؤال بيضل مفتوح لحد ما يجاوب الاختبار، أو تلغيه العملية الرئيسية بالـ signal متل الحوار الحقيقي */
  const questions = [];
  dialog.showMessageBox = (...args) => new Promise((resolve) => {
    const options = args[args.length - 1];
    const question = { ...options, owned: args.length > 1, cancelled: false, answer: (label) => resolve({ response: options.buttons.indexOf(label) }) };
    if (options.signal) {
      options.signal.addEventListener('abort', () => {
        question.cancelled = true;
        resolve({ response: options.cancelId });
      });
    }
    questions.push(question);
  });
  const question = (n, ms) => until(() => questions[n - 1], ms);

  if (SCENARIO === 'installing') {
    const updater = require('../src/updater');
    process.env.PORTABLE_EXECUTABLE_FILE = path.join(WORK, 'portable.exe'); // من المصدر ما في مثبّت، فمنمشي بمسار Portable
    updater.checkForUpdates = async () => ({ current: app.getVersion(), latest: '99.0.0', available: true, mode: 'portable' });
    updater.downloadUpdate = async () => ({ version: '99.0.0', name: 'update.exe', filePath: 'update.exe', size: 1, integrity: {} });
    updater.applyUpdate = () => new Promise((resolve) => { failInstall = () => resolve({ ok: false, error: 'فشل تجريبي', errorCode: 'HELPER_SPAWN' }); });
  }
  let failInstall = null;

  require('../src/main.js');
  app.on('quit', () => process.kill(process.pid)); // متل النسخة المبنية

  const settings = () => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/ui/settings/'));
  const js = (code) => settings().webContents.executeJavaScript(code);
  const ready = () => until(async () => settings().isVisible() && await js(`document.querySelectorAll('#grid .fmt').length === 10`));
  const press = () => js(`document.getElementById('restart').click()`);
  const button = () => js(`(() => { const b = document.getElementById('restart'); return { disabled: b.disabled, spins: b.classList.contains('is-restarting') }; })()`);
  const toggle = () => js(`document.querySelector('input[data-id="jpg"]').click()`);
  const isOn = () => js(`document.querySelector('input[data-id="jpg"]').checked`);
  const hang = (ms) => { js(`const t = Date.now(); while (Date.now() - t < ${ms}); 1`).catch(() => {}); };
  async function openSettings() {
    await until(() => trayItem('الإعدادات'));
    trayItem('الإعدادات').click();
    await ready();
    await sleep(600);
  }
  /** قبل كل إعادة تشغيل: عمليات هالنسخة، حتى تتأكد اللي بعدها إنها انتهت */
  const remember = () => note({ processes: [...app.getAppMetrics().map((m) => m.pid), ...spawned.map((c) => c.pid).filter(alive), ...require('../src/engine/children').childPids()], at: Date.now() });

  async function checkRestarted() {
    const before = previous.filter((l) => l.processes).pop();
    const left = await until(() => !before.processes.some(alive), 3000) ? [] : before.processes.filter(alive);
    assert(app.hasSingleInstanceLock() && !left.length, `نسخة جديدة وحدة، والقديمة وعملياتها الـ ${before.processes.length} انتهت (${left})`);
    assert(alive(Number(STRANGER)), 'برنامج غريب بنفس اسم ffmpeg ضل شغّال');
    return before;
  }
  async function checkReopened() {
    const before = await checkRestarted();
    assert(await ready(), `نافذة الإعدادات رجعت انفتحت (خلال ${((Date.now() - before.at) / 1000).toFixed(1)} ثانية)`);
    assert(process.argv.filter((a) => a === '--open-settings').length === 1 && !questions.length, 'بلا أسئلة ولا وسائط مكررة');
  }

  const wav = path.join(WORK, 'long.wav');
  // ffmpeg بينشغل من العملية المساعدة، والبرنامج بيتابعه من children
  const { encoderPid } = require('./encoder');
  const encoder = () => {
    const pid = encoderPid();
    return pid ? { pid } : null;
  };

  const SCENARIOS = {
    normal: [
      async () => {
        await openSettings();
        remember();
        await press();
      },
      async () => {
        await checkReopened();
        remember();
        await press();
      },
      checkReopened,
    ],

    job: [
      async () => {
        await openSettings();
        // ساعات من الصمت: ملف كبير بينعمل فوراً، وتحويله بياخد وقت
        const size = 300 * 1024 * 1024;
        const header = Buffer.alloc(44);
        header.write('RIFF', 0);
        header.writeUInt32LE(size - 8, 4);
        header.write('WAVEfmt ', 8);
        header.writeUInt32LE(16, 16);
        header.writeUInt16LE(1, 20);
        header.writeUInt16LE(1, 22);
        header.writeUInt32LE(8000, 24);
        header.writeUInt32LE(16000, 28);
        header.writeUInt16LE(2, 32);
        header.writeUInt16LE(16, 34);
        header.write('data', 36);
        header.writeUInt32LE(size - 44, 40);
        fs.writeFileSync(wav, header);
        fs.truncateSync(wav, size);
        ipcMain.emit('overlay:drop', {}, { files: [wav], target: 'mp3' });
        const child = await until(encoder);
        assert(child, 'في تحويل حقيقي شغّال');

        await press();
        const first = await question(1);
        assert(first && first.owned && /في تحويل شغّال/.test(first.detail) && first.buttons.join() === 'إعادة التشغيل,إلغاء', `السؤال: ${first && first.detail}`);
        const waiting = await button();
        first.answer('إلغاء');
        await sleep(300);
        const after = await button();
        assert(waiting.disabled && !waiting.spins && !after.disabled && alive(child.pid), 'إلغاء: التحويل مكمّل والزر رجع يشتغل');

        await press();
        (await question(2)).answer('إعادة التشغيل');
        remember();
      },
      async () => {
        await checkReopened();
        assert(fs.readdirSync(WORK).filter((f) => f.startsWith('long')).join() === 'long.wav', 'التحويل المقطوع ما ترك ملف ناقص');
      },
    ],

    dirty: [
      async () => {
        await openSettings();
        const was = await isOn();
        await toggle();
        await press();
        const first = await question(1);
        assert(first && first.owned && /تغييرات بالإعدادات ما انحفظت/.test(first.detail) && !/تحويل/.test(first.detail), `السؤال: ${first && first.detail}`);
        first.answer('إلغاء');
        await sleep(200);
        assert((await isOn()) === !was, 'إلغاء: التغييرات ضلت بالنافذة');
        await toggle();
        await toggle();
        await press();
        note({ was });
        (await question(2)).answer('إعادة التشغيل');
        remember();
      },
      async () => {
        await checkReopened();
        assert((await isOn()) === previous.find((l) => 'was' in l).was, 'رجعت على آخر إعدادات محفوظة');
        await toggle();
        await toggle();
        remember();
        await press(); // رجّع التغيير بإيده = ما في شي يضيع
      },
      checkReopened,
    ],

    frozen: [
      async () => {
        await openSettings();
        await toggle();
        hang(600000);
        const t0 = Date.now();
        const first = await question(1, 20000);
        assert(first && first.owned && /معلّقة/.test(first.message) && /ما انحفظت/.test(first.detail) && first.buttons.join() === 'إعادة التشغيل,انتظار', `انكشف التعليق خلال ${Math.round((Date.now() - t0) / 1000)} ثانية: ${first && first.message}`);
        first.answer('انتظار');
        await sleep(3000);
        assert(questions.length === 1, 'انتظار: ما بينسأل فوراً');
        const second = await question(2, 15000);
        assert(second, 'لسا معلّقة: السؤال رجع');
        remember();
        second.answer('إعادة التشغيل');
      },
      checkReopened,
    ],

    recovers: [
      async () => {
        await openSettings();
        hang(16000);
        const first = await question(1, 20000);
        assert(first && !first.cancelled, 'انكشف التعليق');
        assert(await until(() => first.cancelled, 12000), 'رجعت النافذة تستجيب: الرسالة اختفت لحالها');
        await sleep(4500);
        assert(questions.length === 1 && !(await button()).disabled, 'والبرنامج مكمّل بدون أسئلة زيادة');
        // معلّقة وطلع من البرنامج: عمليتها ما بتضل شغّالة
        hang(600000);
        await sleep(1000);
        note({ page: settings().webContents.getOSProcessId() });
        app.prependListener('quit', () => process.kill(process.pid)); // النسخة المبنية بتنهي حالها هون فوراً
      },
    ],

    crashed: [
      async () => {
        await openSettings();
        settings().webContents.forcefullyCrashRenderer();
        const first = await question(1);
        assert(first && first.owned && /توقفت فجأة/.test(first.message) && first.buttons.join() === 'إعادة التشغيل,انتظار', `انكشف الانهيار: ${first && first.message}`);
        first.answer('انتظار');
        assert(await until(() => !settings()), 'انتظار: النافذة الميتة تسكّرت');
        await openSettings();
        assert(settings() && settings().isVisible(), 'والبرنامج شغّال وبيفتح الإعدادات من جديد');
        hang(600000);
        const second = await question(2, 20000);
        settings().webContents.forcefullyCrashRenderer();
        const third = await question(3);
        assert(/معلّقة/.test(second.message) && second.cancelled && third && /توقفت فجأة/.test(third.message) && !third.cancelled, 'انهارت وهي معلّقة: سؤال الانهيار بيحل محل سؤال التعليق');
        remember();
        third.answer('إعادة التشغيل');
      },
      checkReopened,
    ],

    installing: [
      async () => {
        await openSettings();
        const phase = () => js(`document.getElementById('updatePill').dataset.phase`);
        await until(async () => (await phase()) === 'available');
        await js(`document.getElementById('updatePill').click()`);
        assert(await until(() => failInstall), 'التحديث عم يتثبّت');
        const during = await button();
        const refused = await js(`window.api.restartApp()`);
        trayItem('إعادة تشغيل البرنامج').click();
        await sleep(300);
        assert(during.disabled && !during.spins && refused === false && trayItem('إعادة تشغيل البرنامج').enabled === false && !questions.length, 'إعادة التشغيل معطّلة من الزر ومن أيقونة الساعة');
        failInstall();
        assert(await until(async () => (await phase()) === 'error' && !(await button()).disabled && trayItem('إعادة تشغيل البرنامج').enabled), 'فشل التثبيت: إعادة التشغيل رجعت');
      },
    ],

    tray: [
      async () => {
        await until(() => trayItem('إعادة تشغيل البرنامج'));
        await sleep(1500);
        remember();
        trayItem('إعادة تشغيل البرنامج').click();
      },
      async () => {
        await checkRestarted();
        await sleep(2000);
        assert(!settings() && !questions.length && !process.argv.includes('--open-settings'), 'من أيقونة الساعة والإعدادات مسكّرة: بيرجع بالخلفية متل ما كان');
      },
    ],
  };

  app.whenReady().then(async () => {
    const steps = SCENARIOS[SCENARIO];
    await steps[RUN]();
    if (RUN < steps.length - 1) {
      await sleep(12000);
      assert(false, 'البرنامج ما سكّر');
    }
    app.on('will-quit', () => note({ end: true }));
    app.quit();
  }).catch((err) => {
    assert(false, String((err && err.stack) || err));
    note({ end: true });
    app.exit(2);
  });
}
