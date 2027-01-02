'use strict';

/* اختبار واجهة الدولاب: التخطيط، وضع المنيو، وضع السحب، وحالات النتيجة.
   التشغيل:  npx electron test/ui.smoke.js                       */

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

app.disableHardwareAcceleration();

const PRELOAD = path.join(__dirname, '..', 'src', 'preload.js');
const UI = path.join(__dirname, '..', 'src', 'ui');

const menuItems = [
  { id: 'pdf', label: 'PDF', group: 'docs', desc: 'مستند PDF — صور أو وورد' },
  { id: 'docx', label: 'DOC', group: 'docs', desc: 'مستند وورد (docx) قابل للتعديل' },
  { id: 'png', label: 'PNG', group: 'images', desc: 'صورة بدقة كاملة مع شفافية' },
  { id: 'jpg', label: 'JPG', group: 'images', desc: 'صورة مضغوطة وحجم أصغر' },
  { id: 'zip', label: 'ZIP', group: 'archive', desc: 'ضغط الملفات بملف ZIP واحد' },
  { id: 'rar', label: 'RAR', group: 'archive', desc: 'ضغط الملفات بملف RAR (بيحتاج WinRAR)' },
  { id: 'mp3', label: 'MP3', group: 'audio', desc: 'صوت MP3 — من فيديو أو صوت' },
  { id: 'wav', label: 'WAV', group: 'audio', desc: 'صوت WAV بجودة عالية' },
];

const dropItems = menuItems;

const { DOWNLOAD_TARGETS: downloadItems } = require('../src/download');

const W = 1400;
const H = 900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}

(async () => {
  await app.whenReady();

  const logs = [];
  let picked = null;
  let dropped = null;
  let cancelled = 0;
  let noFiles = 0;
  let payload = null;

  ipcMain.handle('overlay:ready', () => payload);
  ipcMain.on('overlay:pick', (_e, id) => { picked = id; });
  ipcMain.on('overlay:drop', (_e, d) => { dropped = d; });
  ipcMain.on('overlay:cancel', () => { cancelled += 1; });
  ipcMain.on('overlay:noFiles', () => { noFiles += 1; });
  ipcMain.on('app:reveal', () => {});
  ipcMain.handle('app:font-config', () => ({
    family: 'IBM Plex Sans Arabic',
    fallback: '"Segoe UI", "Tahoma", "Arial", sans-serif',
    stack: '"IBM Plex Sans Arabic", "Segoe UI", "Tahoma", "Arial", sans-serif',
    available: true,
    source: 'bundled',
    custom: false,
    files: [],
  }));
  ipcMain.handle('hud:ready', () => ({ cards: [] }));
  ipcMain.on('hud:cancel', () => {});
  ipcMain.on('hud:action', () => {});

  const makeWin = async (p) => {
    payload = p;
    const win = new BrowserWindow({
      width: W, height: H, x: 0, y: 0, show: true, frame: false,
      backgroundColor: '#0b0d14',
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: false },
    });
    win.webContents.on('console-message', (...args) => {
      const ev = args[0];
      if (ev && typeof ev === 'object' && 'message' in ev) {
        if (/error/i.test(String(ev.level))) logs.push(ev.message);
      }
    });
    await win.loadFile(path.join(UI, 'radial', 'index.html'));
    await win.webContents.insertCSS('*{animation:none!important;transition:none!important}');
    await sleep(500);
    return win;
  };

  /* ------------------------- 1) وضع المنيو (اختيار) ------------------------- */
  const win = await makeWin({
    mode: 'menu', cx: 700, cy: 420, width: W, height: H, scale: 1,
    files: ['C:/x/a-transparent.png'], items: menuItems, kinds: ['image'],
  });

  const geo = await win.webContents.executeJavaScript(`(() => {
    const r = (el) => { const b = el.getBoundingClientRect(); return {x:Math.round(b.x),y:Math.round(b.y),w:Math.round(b.width),h:Math.round(b.height)}; };
    const chips = [...document.querySelectorAll('.chip')].map((c) => ({ id: c.dataset.id, ...r(c) }));
    const hub = r(document.querySelector('.hub'));
    const hc = { x: hub.x + hub.w/2, y: hub.y + hub.h/2 };
    return {
      chips, hub,
      hubTitle: document.getElementById('hubTitle').textContent,
      hubSub: document.getElementById('hubSub').textContent,
      hint: document.getElementById('hint').textContent,
      overshoot: chips.filter(c => c.x < 0 || c.y < 0 || c.x + c.w > innerWidth || c.y + c.h > innerHeight).map(c => c.id),
      overlapHub: chips.filter(c => Math.hypot(c.x + c.w/2 - hc.x, c.y + c.h/2 - hc.y) < hub.w/2 + 6).map(c => c.id),
      chipSize: chips[0] ? chips[0].w : 0,
    };
  })()`);

  console.log('وضع المنيو (8 صيغ):');
  assert(geo.chips.length === 8, 'عدد الأقراص 8');
  assert(geo.chipSize === 86, `حجم القرص 86px (طلع ${geo.chipSize})`);
  assert(geo.overshoot.length === 0, 'ولا قرص طلع برّا الشاشة');
  assert(geo.overlapHub.length === 0, 'ولا قرص راكب على الدائرة الوسطى');
  assert(geo.overshoot.length === 0 && geo.hint.length > 0, 'التلميح ظاهر');
  assert(geo.hubTitle === 'a-transparent.png', 'اسم الملف بالوسط');

  const radialFont = await win.webContents.executeJavaScript(`new Promise((resolve) => {
    const t0 = Date.now();
    (function wait() {
      if (document.documentElement.dataset.fontsReady === '1' || Date.now() - t0 > 3000) {
        resolve({
          ready: document.documentElement.dataset.fontsReady,
          available: document.documentElement.dataset.fontAvailable,
          family: getComputedStyle(document.body).fontFamily,
          loaded: !!(document.fonts && document.fonts.check('700 14px "IBM Plex Sans Arabic"', 'أبج')),
        });
      } else setTimeout(wait, 40);
    })();
  })`);
  assert(
    radialFont.ready === '1' && radialFont.available === '1' &&
      /IBM Plex Sans Arabic/.test(radialFont.family) && radialFont.loaded,
    `خط الواجهة مطبّق على الدولاب (${JSON.stringify(radialFont)})`
  );

  await win.webContents.executeJavaScript(`document.querySelector('.chip[data-id="docx"]').click(); true`);
  await sleep(250);
  assert(picked === 'docx', `الاختيار وصل (${picked})`);
  const working = await win.webContents.executeJavaScript(`(() => ({
    card: !document.getElementById('card').hidden,
    menu: document.getElementById('menu').hidden,
    title: document.getElementById('cardTitle').textContent,
  }))()`);
  assert(working.card && working.menu, 'بطاقة التقدّم ظهرت');
  assert(/DOC/.test(working.title), `العنوان: ${working.title}`);

  win.webContents.send('job:progress', { done: 1, total: 3, file: 'C:/x/photo-two.png' });
  await sleep(180);
  // Esc خلال التحويل = طلب إلغاء؛ ونقرة برّا البطاقة ما بتلغي
  const cancelledBefore = cancelled;
  await win.webContents.executeJavaScript(`document.getElementById('veil').click(); true`);
  await sleep(80);
  assert(cancelled === cancelledBefore, 'نقرة برّا البطاقة ما بتلغي التحويل');
  await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true`);
  await sleep(80);
  assert(cancelled === cancelledBefore + 1, 'Esc بيلغي التحويل');
  cancelled = cancelledBefore;
  const prog = await win.webContents.executeJavaScript(`(() => ({
    file: document.getElementById('cardFile').textContent,
    title: document.getElementById('cardTitle').textContent,
  }))()`);
  assert(prog.file === 'photo-two.png', `اسم الملف الحالي: ${prog.file}`);
  assert(prog.title.indexOf('2 من 3') >= 0, `العدّاد: ${prog.title}`);

  win.webContents.send('job:done', {
    outputs: ['C:/x/photo.png', 'C:/x/second.png', 'C:/x/third.png', 'C:/x/fourth.png'],
    errors: [{ file: 'y', message: 'تالف' }],
    targetLabel: 'PNG',
  });
  await sleep(350);
  const done = await win.webContents.executeJavaScript(`(() => ({
    title: document.getElementById('cardTitle').textContent,
    rows: [...document.querySelectorAll('#list li')].map(l => l.textContent.trim()),
    buttons: [...document.querySelectorAll('#cardActions .btn')].map(b => b.textContent),
    ok: document.getElementById('mark').classList.contains('ok'),
  }))()`);
  assert(/تم التحويل/.test(done.title), `بطاقة النجاح: ${done.title}`);
  assert(done.rows.some((r) => r.indexOf('ملف آخر') >= 0), 'سطر "+ ملف آخر"');
  assert(done.rows.some((r) => r.indexOf('تعذّر') >= 0), 'تحذير الفشل');
  assert(done.buttons.indexOf('فتح المجلد') >= 0 && done.buttons.indexOf('تم') >= 0, 'الأزرار موجودة');
  assert(!done.ok, 'نجاح جزئي = أيقونة تحذير مش نجاح كامل');
  assert(done.rows.some((r) => r.indexOf('تالف') >= 0), 'سبب الفشل ظاهر');

  const readCard = () => win.webContents.executeJavaScript(`(() => {
    const f = document.getElementById('cardFile');
    return {
      mark: document.getElementById('mark').className,
      title: document.getElementById('cardTitle').textContent,
      file: f.textContent,
      cut: f.scrollWidth > f.clientWidth + 1,
      listHidden: document.getElementById('list').hidden,
      rows: [...document.querySelectorAll('#list li')].map(l => l.textContent.trim()),
    };
  })()`);
  const longMessage = 'ملف ZIP تالف — محتواه متغيّر عن الأصل، فما فكّينا منه شي. جرّب تنزّله أو تنسخه من جديد.';
  win.webContents.send('job:error', { message: longMessage, errors: [{ file: 'C:/x/a.zip', message: longMessage }] });
  await sleep(200);
  const err1 = await readCard();
  assert(err1.mark === 'mark err' && err1.file === longMessage && !err1.cut && err1.listHidden,
    `فشل ملف واحد: السبب كامل (${JSON.stringify(err1)})`);
  win.webContents.send('job:error', {
    message: 'تالف',
    errors: [{ file: 'C:/x/a.png', message: 'تالف' }, { file: 'C:/x/<b>.png', message: 'محمي' }],
  });
  await sleep(200);
  const err2 = await readCard();
  assert(err2.rows.length === 2 && /a\.png.*تالف/.test(err2.rows[0]) && /<b>\.png.*محمي/.test(err2.rows[1]),
    `فشل أكتر من ملف: سبب لكل ملف (${JSON.stringify(err2)})`);
  win.webContents.send('job:done', { outputs: ['C:/x/photo.png'], errors: [], targetLabel: 'PNG' });
  await sleep(200);
  const ok1 = await readCard();
  assert(ok1.mark === 'mark ok' && /تم التحويل/.test(ok1.title), 'نجاح كامل = أيقونة النجاح');

  await win.webContents.executeJavaScript(
    `[...document.querySelectorAll('#cardActions .btn')].find(b => b.textContent === 'تم').click(); true`
  );
  await sleep(200);
  assert(cancelled === 1, 'زر تم بيسكّر');

  /* --------------------------- 2) وضع السحب --------------------------- */
  const win2 = await makeWin({
    mode: 'drop', cx: 700, cy: 430, width: W, height: H, scale: 1,
    files: [], items: dropItems, kinds: [],
  });
  const drop = await win2.webContents.executeJavaScript(`(() => ({
    chips: [...document.querySelectorAll('.chip')].map(c => c.dataset.id),
    dropMode: document.body.classList.contains('drop-mode'),
    hubTitle: document.getElementById('hubTitle').textContent,
    hubSub: document.getElementById('hubSub').textContent,
    numsVisible: [...document.querySelectorAll('.chip .num')].some(n => getComputedStyle(n).display !== 'none'),
    hint: document.getElementById('hint').textContent,
  }))()`);
  assert(drop.chips.length === 8, `8 صيغ بالدولاب (${drop.chips.join(',')})`);
  assert(drop.dropMode, 'وضع السحب مفعّل');
  assert(drop.hubTitle === 'أفلت ملفاً', `نص الوسط: ${drop.hubTitle}`);
  assert(!drop.numsVisible, 'أرقام لوحة المفاتيح مخفية بوضع السحب');
  assert(drop.hint.indexOf('أفلت') >= 0, `تلميح الإفلات: ${drop.hint}`);

  // إفلات بدون ملفات لازم يطلب إغلاق (noFiles) مش تحويل
  await win2.webContents.executeJavaScript(`(() => {
    const chip = document.querySelector('.chip[data-id="pdf"]');
    const r = chip.getBoundingClientRect();
    const ev = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clientX', { value: r.left + r.width / 2 });
    Object.defineProperty(ev, 'clientY', { value: r.top + r.height / 2 });
    Object.defineProperty(ev, 'dataTransfer', { value: { types: ['text/plain'], files: [], dropEffect: 'copy' } });
    window.dispatchEvent(ev);
    return true;
  })()`);
  // إفلات بدون ملفات: منستنى شوي (900ms) قبل ما يقرر إنه مش ملفات
  for (let i = 0; i < 80 && noFiles < 1; i += 1) await sleep(100); // والجهاز المشغول بيأخّر المؤقّت
  assert(noFiles >= 1, 'السحب بدون ملفات ما بيعمل تحويل');

  /* ------------------- 3) إفلات حقيقي فوق قرص ------------------- */
  const target = 'C:/x/a-transparent.png';
  const realDrop = await win2.webContents.executeJavaScript(`(() => {
    const chip = document.querySelector('.chip[data-id="pdf"]');
    const r = chip.getBoundingClientRect();
    const ev = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clientX', { value: r.left + r.width / 2 });
    Object.defineProperty(ev, 'clientY', { value: r.top + r.height / 2 });
    Object.defineProperty(ev, 'dataTransfer', { value: { types: ['Files'], files: [${JSON.stringify({ path: target })}], dropEffect: 'copy' } });
    window.dispatchEvent(ev);
    return {
      menuHidden: document.getElementById('menu').hidden,
      cardVisible: !document.getElementById('card').hidden,
    };
  })()`);
  await sleep(300);
  assert(realDrop.menuHidden && realDrop.cardVisible, 'الدولاب اختفى وبطاقة التقدّم ظهرت');
  assert(dropped && dropped.target === 'pdf', `الصيغة والملفات وصلوا للمين (${JSON.stringify(dropped)})`);
  assert(dropped && dropped.files[0] === target, 'مسار الملف وصل صح');

  /* -------------------------- 4) صيغة غير مدعومة ------------------------- */
  const win3 = await makeWin({
    mode: 'menu', cx: 700, cy: 430, width: W, height: H, scale: 1,
    files: ['C:/x/x.docx'], items: [], kinds: ['unknown'],
  });
  const unsup = await win3.webContents.executeJavaScript(`(() => ({
    title: document.getElementById('cardTitle').textContent,
    rows: document.querySelectorAll('#list li').length,
    menuHidden: document.getElementById('menu').hidden,
  }))()`);
  assert(/غير مدعومة/.test(unsup.title), `رسالة غير مدعومة: ${unsup.title}`);
  assert(unsup.menuHidden && unsup.rows === 4, 'قائمة الصيغ المدعومة ظاهرة');

  /* --------------------- 5) الدولاب عند حافة الشاشة --------------------- */
  const win4 = await makeWin({
    mode: 'menu', cx: 12, cy: 880, width: W, height: H, scale: 1,
    files: ['C:/x/a.png'], items: menuItems, kinds: ['image'],
  });
  const edge = await win4.webContents.executeJavaScript(`(() => {
    const b = [...document.querySelectorAll('.chip')].map(c => c.getBoundingClientRect());
    return b.filter(r => r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight).length;
  })()`);
  assert(edge === 0, 'الدولاب بيتزحزح جوّا الشاشة عند الحافة');

  /* ------------------ 5ب) إفلات أرشيف بين الأقراص = فك ضغط ------------------ */
  const win5b = await makeWin({
    mode: 'drop', cx: 700, cy: 430, width: W, height: H, scale: 1,
    files: [], items: menuItems, kinds: [],
  });
  dropped = null;
  await win5b.webContents.executeJavaScript(`(() => {
    const ev = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clientX', { value: 700 });
    Object.defineProperty(ev, 'clientY', { value: 430 });
    Object.defineProperty(ev, 'dataTransfer', {
      value: { types: ['Files'], files: [{ path: 'C:/x/archive.zip' }], dropEffect: 'copy' },
    });
    window.dispatchEvent(ev);
    return true;
  })()`);
  await sleep(300);
  assert(dropped && dropped.target === 'zip', `إفلات أرشيف بين الأقراص = فك (${dropped && dropped.target})`);
  assert(dropped && dropped.files[0] === 'C:/x/archive.zip', 'مسار الأرشيف وصل');
  const archiveCard = await win5b.webContents.executeJavaScript(
    `document.getElementById('cardTitle').textContent`
  );
  assert(/فك الضغط/.test(archiveCard), `بطاقة فك الضغط: ${archiveCard}`);

  /* ------------------------ 6) دولاب تنزيل الفيديو ------------------------ */
  const win5 = await makeWin({
    mode: 'download', cx: 700, cy: 430, width: W, height: H, scale: 1,
    files: [], items: downloadItems, kinds: [], url: 'https://www.youtube.com/watch?v=abc123', host: 'youtube.com',
  });
  const dlWheel = await win5.webContents.executeJavaScript(`(() => ({
    chips: [...document.querySelectorAll('.chip')].map(c => c.dataset.id),
    hubTitle: document.getElementById('hubTitle').textContent,
    hubSub: document.getElementById('hubSub').textContent,
    cats: [...document.querySelectorAll('.chip .cat')].map(c => c.textContent),
    hint: document.getElementById('hint').textContent,
  }))()`);
  assert(
    dlWheel.chips.join(',') === 'video1080,video720,video480,video360,video,audio',
    `دولاب التنزيل 6 خيارات (${dlWheel.chips.join(',')})`
  );
  assert(dlWheel.hubTitle === 'تنزيل فيديو', `عنوان دولاب التنزيل: ${dlWheel.hubTitle}`);
  assert(/youtube\.com/.test(dlWheel.hubSub), `الموقع بالوسط: ${dlWheel.hubSub}`);
  assert(dlWheel.cats.every((c) => c === 'تنزيل'), `تصنيف الخيارات: ${dlWheel.cats.join(',')}`);

  picked = null;
  await win5.webContents.executeJavaScript(`document.querySelector('.chip[data-id="video1080"]').click(); true`);
  await sleep(200);
  assert(picked === 'video1080', `اختيار التنزيل وصل (${picked})`);
  const readDownloadUi = () =>
    win5.webContents.executeJavaScript(`(() => {
      const card = document.getElementById('card');
      const hint = document.getElementById('hint');
      const veil = document.getElementById('veil');
      const cs = (el) => getComputedStyle(el);
      return {
        cardHidden: card.hidden,
        cardDisplay: cs(card).display,
        hintHidden: hint.hidden,
        hintDisplay: cs(hint).display,
        hintText: hint.textContent,
        veilHidden: veil.hidden,
        veilDisplay: cs(veil).display,
      };
    })()`);
  const dlAfterPick = await readDownloadUi();
  assert(
    dlAfterPick.cardHidden && dlAfterPick.cardDisplay === 'none' &&
      dlAfterPick.hintHidden && dlAfterPick.hintDisplay === 'none' &&
      dlAfterPick.veilHidden && dlAfterPick.veilDisplay === 'none',
    `بعد اختيار التنزيل: لا خلفية معتمة ولا بطاقة ولا تلميح سفلي (${JSON.stringify(dlAfterPick)})`
  );

  win5.webContents.send('job:progress', { percent: 42, title: 'فيديو تجريبي', file: '' });
  await sleep(180);
  const dlProgress = await readDownloadUi();
  assert(
    dlProgress.cardHidden && dlProgress.cardDisplay === 'none' &&
      dlProgress.hintDisplay === 'none' && dlProgress.veilDisplay === 'none',
    `تقدّم التنزيل ما يرجّع البطاقة السفلية (${JSON.stringify(dlProgress)})`
  );

  win5.webContents.send('job:done', {
    outputs: ['C:/Videos/فيديو تجريبي [abc123].mp4'], errors: [], title: 'تم تنزيل الفيديو', targetLabel: 'MP4',
  });
  await sleep(250);
  const dlDone = await readDownloadUi();
  assert(
    dlDone.cardHidden && dlDone.cardDisplay === 'none' && dlDone.hintDisplay === 'none',
    `نجاح التنزيل ما يفتح بطاقة سفلية (${JSON.stringify(dlDone)})`
  );

  win5.webContents.send('job:error', { message: 'ما قدرنا نوصل للإنترنت' });
  await sleep(200);
  const dlErr = await readDownloadUi();
  assert(
    dlErr.cardHidden && dlErr.cardDisplay === 'none' && dlErr.hintDisplay === 'none',
    `خطأ التنزيل ما يفتح بطاقة سفلية (${JSON.stringify(dlErr)})`
  );

  /* ------------------------- 7) الخط الموحّد على الـ HUD ------------------------- */
  const hudWin = new BrowserWindow({
    width: 520, height: 140, show: true, frame: false, transparent: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'preload-hud.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  await hudWin.loadFile(path.join(UI, 'hud', 'index.html'));
  const hudFont = await hudWin.webContents.executeJavaScript(`new Promise((resolve) => {
    const t0 = Date.now();
    (function wait() {
      if (document.documentElement.dataset.fontsReady === '1' || Date.now() - t0 > 3000) {
        resolve({
          ready: document.documentElement.dataset.fontsReady,
          available: document.documentElement.dataset.fontAvailable,
          family: getComputedStyle(document.body).fontFamily,
          loaded: !!(document.fonts && document.fonts.check('600 12px "IBM Plex Sans Arabic"', 'أبج')),
        });
      } else setTimeout(wait, 40);
    })();
  })`);
  assert(
    hudFont.ready === '1' && hudFont.available === '1' &&
      /IBM Plex Sans Arabic/.test(hudFont.family) && hudFont.loaded,
    `خط الواجهة مطبّق على الـ HUD (${JSON.stringify(hudFont)})`
  );
  const showCards = (...cards) => hudWin.webContents.send('hud:state', { cards: cards.map((c, i) => ({ key: `k${i}`, ...c })) });
  showCards({ status: 'downloading', title: 'اسم طويل جداً ليي '.repeat(20), sub: 'MP3', detail: 'a.mp4', percent: 40 });
  await sleep(150);
  const longTitle = await hudWin.webContents.executeJavaScript(`(() => {
    const el = document.querySelector('.hud-title');
    const s = getComputedStyle(el);
    return { cut: el.scrollWidth > el.clientWidth, dots: s.textOverflow, y: s.overflowY };
  })()`);
  assert(longTitle.cut && longTitle.dots === 'ellipsis' && longTitle.y === 'visible', `العنوان الطويل بينقص بنقط بدون قص الحروف من تحت (${JSON.stringify(longTitle)})`);
  showCards({ status: 'downloading', title: 'جارٍ التحويل (2 من 3)', sub: 'MP3', detail: 'a.mp4', percent: 40, escHint: 'مرتين للإلغاء' });
  await sleep(150);
  const hudJob = await hudWin.webContents.executeJavaScript(`(() => ({
    title: document.querySelector('.hud-title').textContent,
    esc: document.querySelector('.hud-esc').textContent,
    percent: document.querySelector('.hud-percent').textContent,
  }))()`);
  assert(/2 من 3/.test(hudJob.title) && /Esc مرتين للإلغاء/.test(hudJob.esc) && hudJob.percent === '40%',
    `تقدّم التحويل على الشريط العلوي (${JSON.stringify(hudJob)})`);
  // زر الإلغاء: للتنزيل بس، والصفحة بتعرف من مكان المؤشر إذا تحته زر
  const hudCalls = [];
  for (const channel of ['hud:over-button', 'hud:cancel', 'hud:action']) hudWin.webContents.ipc.on(channel, (_e, ...values) => hudCalls.push(values.join(':')));
  const hudCancel = (code = '') => hudWin.webContents.executeJavaScript(`(() => { const b = document.querySelector('.hud-cancel'); ${code}; return b.hidden; })()`);
  const noCancel = await hudCancel();
  const running = { status: 'downloading', title: 'جارٍ تنزيل الفيديو…', detail: '3.4 MB/s', percent: 40, canCancel: true };
  showCards(running);
  await sleep(100);
  const cursorAt = async (selector) => {
    const point = selector ? await hudWin.webContents.executeJavaScript(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`) : { x: 1, y: 139 };
    const before = hudCalls.length;
    hudWin.webContents.send('hud:cursor', point);
    for (let i = 0; i < 100 && hudCalls.length === before; i += 1) await sleep(20);
  };
  await cursorAt('.hud-cancel');
  await cursorAt('');
  const shown = !(await hudCancel('b.click()'));
  await sleep(100);
  assert(noCancel && !shown && hudCalls.join() === 'true,false,k0', `زر الإلغاء للتنزيل بس، وبينكبس مرة وحدة (${hudCalls})`);
  showCards({ status: 'error', title: 'تعذّر تنزيل الفيديو', detail: 'سبب طويل '.repeat(12), wrap: true });
  await sleep(100);
  const lines = await hudWin.webContents.executeJavaScript(`Math.round(document.querySelector('.hud-detail').offsetHeight / parseFloat(getComputedStyle(document.querySelector('.hud-detail')).lineHeight))`);
  assert(lines >= 2, `سبب الفشل بيلف على أكتر من سطر (${lines})`);
  // كذا تنزيل: بطاقة لكل واحد، والزر بيبعت مفتاح بطاقته هو
  hudCalls.length = 0;
  const waits = { status: 'queued', title: 'فيديو', detail: 'بالانتظار', canCancel: true, esc: false };
  showCards(running, waits, { status: 'done', title: 'تم تنزيل الفيديو', detail: 'a.mp4', actions: [{ id: 'file', label: 'فتح الملف' }, { id: 'folder', label: 'فتح المجلد' }] }, waits, waits, waits);
  await sleep(150);
  const many = await hudWin.webContents.executeJavaScript(`(() => {
    const all = [...document.querySelectorAll('.island')];
    all[1].querySelector('.hud-cancel').click();
    // ويندوز أحياناً بيوصّل «رفع الزر» لحاله. والنقرة الكاملة (رفع + click) بتنحسب مرة
    for (const b of all[2].querySelectorAll('.hud-action')) b.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    all[2].querySelector('.hud-action').click();
    all[2].querySelector('.hud-action').dispatchEvent(new MouseEvent('mouseup', { button: 2 }));
    return { cards: all.length, more: document.getElementById('hudMore').textContent, esc: all.map((c) => !c.querySelector('.hud-esc').hidden).join(), labels: all[2].querySelector('.hud-actions').innerText };
  })()`);
  await sleep(100);
  assert(many.cards === 4 && /^و2 /.test(many.more) && many.esc === 'true,false,false,false', `بطاقة لكل تنزيل، والزيادة بسطر (${JSON.stringify(many)})`);
  assert(/فتح الملف/.test(many.labels) && /فتح المجلد/.test(many.labels) && hudCalls.join() === 'k1,k2:file,k2:folder', `كل زر لبطاقته (${hudCalls})`);
  hudWin.destroy();

  console.log('LOGS', JSON.stringify(logs));
  console.log(failures === 0 ? '\nالواجهة سليمة' : `\n${failures} مشكلة`);
  app.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('SMOKE FAIL', e);
  app.exit(1);
});
