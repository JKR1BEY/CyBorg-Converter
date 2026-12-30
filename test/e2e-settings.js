'use strict';

/* اختبار الإعدادات على التطبيق الحقيقي:
   prefs.json → صيغ الدولاب، حفظ الإعدادات من الواجهة، والاحتفاظ فيها بعد إعادة التشغيل.

   التشغيل: node test/e2e-settings.js
*/

const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const USER_DATA = path.join(OUT, 'userdata-settings');
const PORT = Number(process.env.PORT || 9231);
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

async function targets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

async function findTarget(suffix, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const list = await targets().catch(() => []);
    const hit = list.find((t) => t.url && t.url.endsWith(suffix) && t.type === 'page');
    if (hit) return hit;
    await sleep(200);
  }
  return null;
}

async function waitFor(fn, timeout = 6000, step = 200) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(step);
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

function launch() {
  const env = {
    ...process.env,
    CONVERTER_USER_DATA: USER_DATA,
    CONVERTER_TEST_FILES: 'C:/x/photo.jpg',
    CONVERTER_OPEN_SETTINGS: '1',
    CONVERTER_SKIP_SAVE_DIALOG: '1',
  };
  // نافذة مغطية بنافذة تانية بتوقف رسمها، فالقياس بيصير حسب شو مفتوح على الشاشة
  const args = [`--remote-debugging-port=${PORT}`, '--disable-features=CalculateNativeWinOcclusion'];
  return spawn(APP_EXE || ELECTRON, APP_EXE ? args : ['.', ...args], {
    cwd: ROOT,
    stdio: 'ignore',
    env,
  });
}

async function openApp() {
  const child = launch();
  const t = await findTarget('/ui/radial/index.html', 45000);
  if (!t) throw new Error('الدولاب ما فتح');
  const cdp = connect(t.webSocketDebuggerUrl);
  await cdp.ready;
  return { child, cdp };
}

async function waitChips(cdp, timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const chips = await cdp.eval(`[...document.querySelectorAll('.chip')].map(c => c.dataset.id)`);
    if (chips && chips.length) return chips;
    await sleep(200);
  }
  return [];
}

function readPrefs() {
  try {
    return JSON.parse(fs.readFileSync(path.join(USER_DATA, 'prefs.json'), 'utf8'));
  } catch (_) {
    return null;
  }
}

(async () => {
  // حارس وقت: لو علق أي انتظار، منفشل الاختبار بدل ما يضل مفتوح للأبد
  const watchdog = setTimeout(() => {
    console.error('E2E SETTINGS TIMEOUT');
    killApp();
    process.exit(1);
  }, 300000);
  watchdog.unref();

  fs.mkdirSync(USER_DATA, { recursive: true });

  killApp();
  await waitPortFree();

  console.log('— قراءة صيغ الدولاب من الإعدادات —');
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA, { recursive: true });
  fs.writeFileSync(
    path.join(USER_DATA, 'prefs.json'),
    JSON.stringify({ wheelFormats: ['pdf', 'zip'], formatsVersion: 3, seenIntro: true }, null, 2)
  );

  let app1 = null;
  let app2 = null;
  try {
    app1 = await openApp();
    const chips1 = await waitChips(app1.cdp);
    assert(chips1.join(',') === 'pdf,zip', `الدولاب فيه الصيغ المختارة بس (${chips1.join(',')})`);

    const info = await app1.cdp.eval(`window.api.getWheelSettings()`);
    assert(info && info.formats.length === 10, `الواجهة بتعرف 10 صيغ (${info && info.formats.length})`);
    assert(
      info && info.shortcuts && info.shortcuts.convert === 'LeftClick+Shift' && info.shortcuts.download === 'Ctrl+Shift+V',
      `الاختصارات الافتراضية (${JSON.stringify(info && info.shortcuts)})`
    );
    assert(info && info.enabled.join(',') === 'pdf,zip', `الواجهة بتقرأ المختار (${info && info.enabled.join(',')})`);

    const bad = await app1.cdp.eval(`window.api.saveWheelFormats([])`);
    assert(bad && bad.ok === false, 'حفظ بدون أي صيغة مرفوض');

    const st = await findTarget('/ui/settings/index.html', 20000);
    assert(!!st, 'نافذة الإعدادات فتحت');
    if (!st) throw new Error('ما فتحت نافذة الخيارات');

    const scdp = connect(st.webSocketDebuggerUrl);
    await scdp.ready;
    await sleep(400);
    // ننتظر ما تخلص قراءة الإعدادات وترسم الصيغ (القراءة عبر IPC غير متزامنة)، وتاخد النافذة ارتفاعها النهائي
    for (let i = 0; i < 40; i += 1) {
      if (await scdp.eval(`document.querySelectorAll('.fmt').length === 10 && outerHeight - innerHeight < 24`)) break;
      await sleep(150);
    }
    const settingsUi = await scdp.eval(`(() => {
      const tb = document.getElementById('titlebar');
      const tr = tb ? tb.getBoundingClientRect() : null;
      const closeBtn = document.getElementById('winClose');
      const cr = closeBtn ? closeBtn.getBoundingClientRect() : null;
      const style = tb ? getComputedStyle(tb) : null;
      const btnStyle = closeBtn ? getComputedStyle(closeBtn) : null;
      const win = { iw: innerWidth, ih: innerHeight, ow: outerWidth, oh: outerHeight, sx: screenX, sy: screenY };
      return {
        cards: document.querySelectorAll('.fmt').length,
        checked: [...document.querySelectorAll('input[data-id]:checked')].map((i) => i.dataset.id),
        hasCounter: !!document.getElementById('counter'),
        hasOldNote: !!document.querySelector('p.note, .note'),
        hasFmtDesc: !!document.querySelector('.fmt-desc'),
        hasShortcutDesc: !!document.querySelector('.shortcut-desc'),
        hasShortcutTip: !!document.getElementById('shortcutTip'),
        saveIconNamed: (() => {
          const btn = document.getElementById('save');
          return !!(btn && btn.textContent.trim() === '' && btn.getAttribute('aria-label') === 'حفظ' && btn.querySelector('svg'));
        })(),
        innerHeight,
        innerWidth,
        scrollHeight: document.documentElement.scrollHeight,
        scrollWidth: document.documentElement.scrollWidth,
        footerBottom: Math.round(document.querySelector('.foot').getBoundingClientRect().bottom),
        win,
        titlebar: tb && tr ? {
          top: Math.round(tr.top), left: Math.round(tr.left), width: Math.round(tr.width), height: Math.round(tr.height),
          text: tb.textContent.trim(),
          drag: style.webkitAppRegion || style.getPropertyValue('-webkit-app-region'),
          direction: style.direction,
          bg: style.backgroundImage,
          buttons: ['winMin', 'winClose'].filter((id) => !!document.getElementById(id)).length,
          noMax: !document.getElementById('winMax'),
          btnNoDrag: btnStyle ? (btnStyle.webkitAppRegion || btnStyle.getPropertyValue('-webkit-app-region')) : '',
          closeInside: !!cr && cr.left >= tr.left && cr.right <= tr.right && cr.top >= tr.top && cr.bottom <= tr.bottom,
          closeRight: cr ? Math.round(innerWidth - cr.right) : -1,
          btnOrder: ['winMin', 'winClose'].map((id) => {
            const el = document.getElementById(id);
            return el ? Math.round(el.getBoundingClientRect().left) : -1;
          }),
        } : null,
        wheelPreview: (() => {
          const eye = document.getElementById('previewWheelBtn');
          const modal = document.getElementById('wheelPreviewModal');
          const er = eye ? eye.getBoundingClientRect() : null;
          return {
            hasEye: !!eye,
            eyeVisible: !!er && er.width > 0 && er.height > 0,
            noMiniWheel: !document.getElementById('miniWheel'),
            modalHidden: !!(modal && modal.hidden),
          };
        })(),
      };
    })()`);
    assert(settingsUi.cards === 10, `نافذة الخيارات فيها 10 صيغ (${settingsUi.cards})`);
    assert(settingsUi.checked.join(',') === 'pdf,zip', `النافذة بتعرض المختار (${settingsUi.checked.join(',')})`);
    assert(
      !settingsUi.hasCounter && !settingsUi.hasOldNote && !settingsUi.hasFmtDesc &&
        !settingsUi.hasShortcutDesc && !settingsUi.hasShortcutTip && settingsUi.saveIconNamed,
      `واجهة الإعدادات نظيفة: بلا عدّاد/أوصاف/تلميحات وزر الحفظ أيقونة بتسمية (${JSON.stringify({
        hasCounter: settingsUi.hasCounter,
        hasOldNote: settingsUi.hasOldNote,
        hasFmtDesc: settingsUi.hasFmtDesc,
        hasShortcutDesc: settingsUi.hasShortcutDesc,
        hasShortcutTip: settingsUi.hasShortcutTip,
        saveIconNamed: settingsUi.saveIconNamed,
      })})`
    );
    assert(
      settingsUi.scrollHeight <= settingsUi.innerHeight + 1,
      `كل المحتوى ظاهر بدون تمرير (${settingsUi.scrollHeight} ≤ ${settingsUi.innerHeight})`
    );
    assert(settingsUi.footerBottom <= settingsUi.innerHeight, 'أزرار الحفظ ظاهرة داخل النافذة');

    /* ------------------------- شريط العنوان المخصّص ------------------------- */
    const tb = settingsUi.titlebar;
    assert(!!tb, 'شريط العنوان المخصّص موجود');
    if (tb) {
      assert(
        tb.top === 0 && tb.left === 0 && Math.abs(tb.width - settingsUi.innerWidth) <= 1 && tb.height >= 36 && tb.height <= 52,
        `الشريط ممتد أعلى النافذة (${tb.width}×${tb.height})`
      );
      assert(tb.text === '', 'الشريط بلا شعار ولا نص');
      assert(tb.drag === 'drag' && tb.btnNoDrag === 'no-drag', `السحب ${tb.drag} / الأزرار ${tb.btnNoDrag}`);
      assert(
        tb.buttons === 2 &&
          tb.noMax &&
          tb.closeInside &&
          tb.direction === 'ltr' &&
          tb.closeRight >= 0 &&
          tb.closeRight <= 20 &&
          tb.btnOrder[0] < tb.btnOrder[1],
        `زرّي تصغير/إغلاق فقط داخل الشريط بجهة اليمين وبترتيب قياسي (${tb.direction}، هامش ${tb.closeRight}، ${tb.btnOrder.join(' < ')})`
      );
      assert(tb.bg === 'none', 'الشريط مدموج مع خلفية النافذة');
      assert(
        settingsUi.win.oh - settingsUi.win.ih < 24 && settingsUi.win.ow - settingsUi.win.iw < 24,
        `نافذة بلا إطار نظام (${settingsUi.win.ow}×${settingsUi.win.oh} / ${settingsUi.win.iw}×${settingsUi.win.ih})`
      );
    }
    assert(settingsUi.scrollWidth <= settingsUi.innerWidth + 1, `بدون تمرير أفقي (${settingsUi.scrollWidth} ≤ ${settingsUi.innerWidth})`);

    // نافذة ثابتة الحجم: بلا زر تكبير وبلا dblclick maximize
    const fixedBefore = await scdp.eval(`({ w: outerWidth, h: outerHeight, maxBtn: !!document.getElementById('winMax'), maxed: document.body.classList.contains('is-maximized') })`);
    await scdp.eval(`document.getElementById('titlebar').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })); true`);
    await sleep(350);
    const fixedAfter = await scdp.eval(`({ w: outerWidth, h: outerHeight, maxed: document.body.classList.contains('is-maximized') })`);
    assert(!fixedBefore.maxBtn, 'زر التكبير غير موجود (نافذة ثابتة)');
    assert(!fixedBefore.maxed && !fixedAfter.maxed, 'النافذة ما بتتكبّر');
    assert(Math.abs(fixedAfter.w - fixedBefore.w) <= 2 && Math.abs(fixedAfter.h - fixedBefore.h) <= 2, `الحجم ثابت بعد dblclick (${fixedAfter.w}×${fixedAfter.h})`);
    assert(
      settingsUi.wheelPreview && settingsUi.wheelPreview.hasEye && settingsUi.wheelPreview.eyeVisible &&
        settingsUi.wheelPreview.noMiniWheel && settingsUi.wheelPreview.modalHidden,
      `أيقونة معاينة الدولاب ظاهرة والمعاينة مغلقة ابتدائياً (${JSON.stringify(settingsUi.wheelPreview)})`
    );
    const previewUi = await scdp.eval(`(() => {
      const modal = document.getElementById('wheelPreviewModal');
      document.getElementById('previewWheelBtn').click();
      const open = !!(modal && !modal.hidden);
      const slices = [...document.querySelectorAll('.full-slice')];
      const ids = slices.map((el) => el.dataset.id);
      const allDraggable = ids.length > 0 && slices.every((el) => el.draggable);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      const closed = !!(modal && modal.hidden);
      return { open, ids, allDraggable, closed };
    })()`);
    assert(
      previewUi.open && previewUi.ids.join(',') === 'pdf,zip' && previewUi.allDraggable && previewUi.closed,
      `معاينة الدولاب الكامل تعرض المختار وتنسكّر بـ Esc (${JSON.stringify(previewUi)})`
    );

    const picked = await scdp.eval(`(() => {
      const set = (id, on) => {
        const i = document.querySelector('input[data-id="' + id + '"]');
        if (!i) return false;
        if (i.checked !== on) i.click();
        return i.checked === on;
      };
      const ok = set('pdf', false) && set('zip', false) && set('png', true) && set('mp3', true);
      return { ok, checked: [...document.querySelectorAll('input[data-id]:checked')].map((i) => i.dataset.id) };
    })()`);
    assert(picked.ok && picked.checked.join(',') === 'png,mp3', `التعديل من النافذة (${picked.checked.join(',')})`);

    // رتّب MP3 قبل PNG بالسحب والإفلات ثم تحقق الحفظ الفوري
    const reordered = await scdp.eval(`(async () => {
      function dnd(sourceSelector, targetSelector) {
        const src = document.querySelector(sourceSelector);
        const dst = document.querySelector(targetSelector);
        const dt = new DataTransfer();
        dt.effectAllowed = 'move';
        dt.dropEffect = 'move';
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      }
      dnd('.fmt[data-id="mp3"]', '.fmt[data-id="pdf"]');
      dnd('.fmt[data-id="mp3"]', '.fmt[data-id="docx"]');
      await new Promise((r) => setTimeout(r, 250));
      const order = [...document.querySelectorAll('.fmt')].map((el) => el.dataset.id);
      const checked = [...document.querySelectorAll('.fmt input:checked')].map((i) => i.dataset.id);
      const wheel = (() => {
        document.getElementById('previewWheelBtn').click();
        const ids = [...document.querySelectorAll('.full-slice')].map((el) => el.dataset.id);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        return ids;
      })();
      const hasMoves = !!document.querySelector('[data-move]');
      return { order, checked, wheel, hasMoves };
    })()`);
    assert(!reordered.hasMoves, 'أزرار الأسهم القديمة غير موجودة');
    assert(
      reordered.order[2] === 'mp3' && reordered.order[3] === 'png',
      `السحب رتّب MP3 قبل PNG (${reordered.order.slice(0, 5).join(',')})`
    );
    assert(
      reordered.checked.join(',') === 'mp3,png' && reordered.wheel.join(',') === 'mp3,png',
      `الدولاب الكامل والاختيار تبعوا الترتيب فوراً (${reordered.checked.join(',')} / ${reordered.wheel.join(',')})`
    );
    const prefsDuringDrag = readPrefs();
    assert(
      prefsDuringDrag && Array.isArray(prefsDuringDrag.wheelOrder) && prefsDuringDrag.wheelOrder[2] === 'mp3',
      `الترتيب انحفظ فوراً بـ prefs بدون زر حفظ (${prefsDuringDrag && prefsDuringDrag.wheelOrder && prefsDuringDrag.wheelOrder.slice(0,5).join(',')})`
    );

    // تسجيل الدخول من المتصفح: مطفي من البداية، واسم المتصفح بس بينكتب على القرص
    const browser = await scdp.eval(`(() => {
      const select = document.getElementById('cookiesBrowser');
      const first = select.value;
      select.selectedIndex = select.length - 1;
      select.dispatchEvent(new Event('change'));
      return { first, picked: select.value };
    })()`);

    await scdp.eval(`document.getElementById('save').click(); true`);
    const closed = await waitFor(async () => {
      const list = await targets().catch(() => []);
      return list.some((t) => t.url && t.url.endsWith('/ui/settings/index.html')) ? null : true;
    }, 6000);
    assert(!!closed, 'نافذة الخيارات بتنسكّر بعد الحفظ');
    scdp.close();

    await waitFor(async () => {
      const p = readPrefs();
      return p && p.wheelFormats && p.wheelFormats.join(',') === 'mp3,png' ? p : null;
    }, 5000);
    const prefs1 = readPrefs();
    assert(
      prefs1 && prefs1.wheelFormats.join(',') === 'mp3,png',
      `prefs.json اتحدّث بترتيب مختار (${prefs1 && prefs1.wheelFormats.join(',')})`
    );
    assert(
      prefs1 && Array.isArray(prefs1.wheelOrder) && prefs1.wheelOrder[2] === 'mp3' && prefs1.wheelOrder.length === 10,
      `ترتيب الصيغ انحفظ كامل (${prefs1 && prefs1.wheelOrder && prefs1.wheelOrder.slice(0, 5).join(',')})`
    );

    assert(
      browser.first === '' && prefs1 && prefs1.cookiesBrowser === browser.picked,
      `خيار المتصفح كان مطفي، وانحفظ اسمه بس (${prefs1 && prefs1.cookiesBrowser})`
    );
    await app1.cdp.eval(`window.api.saveWheelFormats(${JSON.stringify({ formats: ['mp3', 'png'], order: prefs1.wheelOrder, cookiesBrowser: 'firefox --exec calc' })})`);
    assert((await waitFor(async () => readPrefs().cookiesBrowser === '', 5000)) === true, 'اسم متصفح غريب بيرجّع الخيار مطفي');

    app1.cdp.close();
    try { app1.child.kill(); } catch (_) {}
    app1 = null;
    killApp();
    await waitPortFree();

    console.log('\n— الاحتفاظ بالخيارات بعد إعادة التشغيل —');
    app2 = await openApp();
    const chips2 = await waitChips(app2.cdp);
    assert(chips2.join(',') === 'png', `الدولاب احترم الاختيار الجديد (${chips2.join(',')})`);
    const info2 = await app2.cdp.eval(`window.api.getWheelSettings()`);
    assert(
      info2 && info2.enabled.join(',') === 'mp3,png',
      `الترتيب المخصّص عاش بعد إعادة التشغيل (${info2 && info2.enabled.join(',')})`
    );
    assert(
      info2 && info2.formats[2].id === 'mp3' && info2.formats[3].id === 'png',
      `قائمة الصيغ رجعت بترتيب المستخدم (${info2 && info2.formats.slice(0, 5).map((f) => f.id).join(',')})`
    );

    const st2 = await findTarget('/ui/settings/index.html', 20000);
    assert(!!st2, 'نافذة الإعدادات فتحت (٢)');
    if (st2) {
      const s2 = connect(st2.webSocketDebuggerUrl);
      await s2.ready;
      await waitFor(async () => (await s2.eval(`document.querySelectorAll('.fmt').length === 10 && outerHeight - innerHeight < 24`)) || null, 8000);
      const tb2 = await s2.eval(`(() => {
        const tb = document.getElementById('titlebar');
        const btn = document.getElementById('winClose');
        const r = btn ? btn.getBoundingClientRect() : null;
        return { ok: !!tb, close: r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null, iw: innerWidth, ih: innerHeight, sh: document.documentElement.scrollHeight };
      })()`);
      assert(tb2.ok && tb2.sh <= tb2.ih + 1, `شريط العنوان بدون تمرير (${tb2.sh} ≤ ${tb2.ih})`);
      // ضغطة ماوس حقيقية على زر الإغلاق المخصّص
      // (ما مننتظر رد mouseReleased — النافذة بتنسكّر وبتقطع الاتصال قبل ما يوصل الرد)
      const sendNoWait = (method, params) => Promise.race([s2.send(method, params), sleep(1500)]);
      if (tb2.close) {
        const press = { x: Math.round(tb2.close.x), y: Math.round(tb2.close.y), button: 'left', clickCount: 1 };
        await sendNoWait('Input.dispatchMouseEvent', { type: 'mousePressed', ...press });
        await sendNoWait('Input.dispatchMouseEvent', { type: 'mouseReleased', ...press });
      }
      const closed2 = await waitFor(async () => {
        const list = await targets().catch(() => []);
        return list.some((t) => t.url && t.url.endsWith('/ui/settings/index.html')) ? null : true;
      }, 5000);
      assert(!!closed2, 'زر الإغلاق المخصّص سكّر نافذة الإعدادات');
      s2.close();
    }
    // النافذة الأم (الدولاب) لازم تضل فاتحة بعد إغلاق الإعدادات
    const stillThere = await app2.cdp.eval(`document.visibilityState !== null`);
    assert(stillThere !== false, 'التطبيق ضل شغّال بعد إغلاق الإعدادات');

    app2.cdp.close();
    try { app2.child.kill(); } catch (_) {}
    app2 = null;
  } finally {
    try { if (app1 && app1.cdp) app1.cdp.close(); } catch (_) {}
    try { if (app2 && app2.cdp) app2.cdp.close(); } catch (_) {}
    killApp();
    await waitPortFree();
  }

  console.log(failures === 0 ? '\nالإعدادات شغّالة على التطبيق' : `\n${failures} مشكلة`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('E2E SETTINGS FAIL', e);
  killApp();
  process.exit(1);
});
