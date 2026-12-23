'use strict';

/* اختبار نافذة الإعدادات: العرض، التحديد، الاختصارات، منع الحفظ الفاضي، والحفظ.
   التشغيل:  npx electron test/settings.smoke.js                        */

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

app.disableHardwareAcceleration();

const PRELOAD = path.join(__dirname, '..', 'src', 'preload.js');
const PAGE = path.join(__dirname, '..', 'src', 'ui', 'settings', 'index.html');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const formats = [
  { id: 'pdf', label: 'PDF', group: 'docs', desc: 'مستند PDF — صور أو وورد' },
  { id: 'docx', label: 'DOC', group: 'docs', desc: 'مستند وورد (docx) قابل للتعديل' },
  { id: 'png', label: 'PNG', group: 'images', desc: 'صورة بدقة كاملة مع شفافية' },
  { id: 'jpg', label: 'JPG', group: 'images', desc: 'صورة JPG/JPEG مضغوطة وحجم أصغر' },
  { id: 'heic', label: 'HEIC', group: 'images', desc: 'صور Apple/HEIF عالية الكفاءة' },
  { id: 'dng', label: 'DNG', group: 'images', desc: 'ملف خام RAW Adobe DNG' },
  { id: 'zip', label: 'ZIP', group: 'archive', desc: 'ضغط الملفات بملف ZIP واحد' },
  { id: 'rar', label: 'RAR', group: 'archive', desc: 'ضغط الملفات بملف RAR (بيحتاج WinRAR)' },
  { id: 'mp3', label: 'MP3', group: 'audio', desc: 'صوت MP3 — من فيديو أو صوت' },
  { id: 'wav', label: 'WAV', group: 'audio', desc: 'صوت WAV بجودة عالية' },
];

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}

(async () => {
  await app.whenReady();

  let saved = null;
  let closed = 0;
  let failNext = false;

  ipcMain.handle('settings:get', () => ({
    formats,
    enabled: ['pdf', 'png', 'zip', 'mp3'],
  }));
  ipcMain.handle('settings:save', (_e, payload) => {
    if (failNext) return { ok: false, error: 'تعذّر الحفظ للتجربة' };
    saved = Array.isArray(payload)
      ? { formats: payload, shortcuts: null }
      : { formats: payload.formats, shortcuts: payload.shortcuts || null };
    return { ok: true, enabled: saved.formats, shortcuts: saved.shortcuts };
  });
  ipcMain.on('settings:close', () => { closed += 1; });
  ipcMain.handle('update:current', () => '0.3.0');
  ipcMain.handle('update:check', () => ({
    ok: true,
    current: '0.3.0',
    latest: '0.3.0',
    available: false,
    notes: '',
  }));
  ipcMain.handle('update:download', () => ({ ok: true }));
  ipcMain.on('update:install', () => {});

  const win = new BrowserWindow({
    width: 640,
    height: 760,
    show: true,
    frame: false,
    backgroundColor: '#0b0d14',
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: false },
  });

  await win.loadFile(PAGE);
  await sleep(400);

  const initial = await win.webContents.executeJavaScript(`(() => {
    const version = document.getElementById('appVersion');
    const updateBtn = document.getElementById('updateBtn');
    return {
      cards: document.querySelectorAll('.fmt').length,
      names: [...document.querySelectorAll('.fmt-name')].map((n) => n.textContent),
      checked: [...document.querySelectorAll('input[data-id]:checked')].map((i) => i.dataset.id),
      counter: document.getElementById('counter').textContent,
      errorHidden: document.getElementById('error').hidden,
      saveText: document.getElementById('save').textContent,
      refreshText: document.getElementById('refresh').textContent,
      heading: document.querySelector('h1').textContent,
      subtitle: document.querySelector('.head-text p') ? document.querySelector('.head-text p').textContent : '',
      descCount: document.querySelectorAll('.fmt-desc').length,
      oldDlNote: !!document.querySelector('.note.dl'),
      shortcutRows: document.querySelectorAll('.shortcut-row').length,
      shortcutConvert: document.getElementById('shortcutConvert').textContent,
      shortcutDownload: document.getElementById('shortcutDownload').textContent,
      versionText: version.textContent,
      versionNextToUpdate: !!(version && updateBtn && version.parentElement === updateBtn.parentElement),
      updateBtnText: updateBtn.textContent,
      innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
      footerBottom: Math.round(document.querySelector('.foot').getBoundingClientRect().bottom),
    };
  })()`);

  assert(initial.heading === 'الإعدادات', `عنوان النافذة: ${initial.heading}`);
  assert(initial.subtitle === '', 'ما في كلام تحت كلمة الإعدادات');
  assert(initial.descCount === 10, `كل صيغة إلها وصف (${initial.descCount})`);
  assert(!initial.oldDlNote, 'شريط التنزيل القديم (note.dl) انحذف');
  assert(initial.shortcutRows === 2, `قسم الاختصارات فيه صفين (${initial.shortcutRows})`);
  assert(/Left Click \+ Shift/.test(initial.shortcutConvert), `اختصار التحويل الافتراضي: ${initial.shortcutConvert}`);
  assert(initial.shortcutDownload.indexOf('Ctrl+Shift+V') >= 0, `اختصار التنزيل الافتراضي: ${initial.shortcutDownload}`);
  assert(initial.saveText.indexOf('حفظ الإعدادات') >= 0, `زر الحفظ: ${initial.saveText}`);
  assert(initial.refreshText === 'Refresh', `زر التحديث: ${initial.refreshText}`);
  assert(initial.versionText === 'v0.3.0', `إصدار البرنامج: ${initial.versionText}`);
  assert(initial.versionNextToUpdate, 'شارة الإصدار جنب زر فحص التحديثات');
  assert(initial.updateBtnText === 'فحص التحديثات', `زر فحص التحديث: ${initial.updateBtnText}`);
  assert(initial.cards === 10, `10 بطاقات صيغ (${initial.cards})`);
  assert(initial.names.indexOf('PDF') >= 0 && initial.names.indexOf('WAV') >= 0, 'أسماء الصيغ ظاهرة');
  assert(initial.names.indexOf('HEIC') >= 0 && initial.names.indexOf('DNG') >= 0, 'HEIC و DNG ظاهرين');
  assert(initial.names.indexOf('تحسين') < 0, 'صيغة التحسين محذوفة');
  assert(initial.checked.join(',') === 'pdf,png,zip,mp3', `المحدد مبدئياً: ${initial.checked.join(',')}`);
  assert(initial.counter.indexOf('4') >= 0, `العدّاد: ${initial.counter}`);
  assert(initial.errorHidden, 'ما في رسالة خطأ بالبداية');
  assert(
    initial.scrollHeight <= initial.innerHeight + 1,
    `كل المحتوى ظاهر بدون تمرير (${initial.scrollHeight} ≤ ${initial.innerHeight})`
  );
  assert(initial.footerBottom <= initial.innerHeight, 'أزرار الحفظ ظاهرة داخل النافذة');

  const logo = await win.webContents.executeJavaScript(`new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ ok: true, width: img.naturalWidth });
    img.onerror = () => resolve({ ok: false, width: 0 });
    img.src = '../../../assets/logo.png';
  })`);
  assert(logo.ok && logo.width === 512, `شعار البرنامج بيوصل للواجهة (${logo.width}px)`);

  await win.webContents.executeJavaScript(`document.getElementById('updateBtn').click(); true`);
  await sleep(350);
  const updateUi = await win.webContents.executeJavaScript(`(() => ({
    status: document.getElementById('updateStatus').textContent,
    button: document.getElementById('updateBtn').textContent,
  }))()`);
  assert(/آخر إصدار/.test(updateUi.status), `فحص التحديث: ${updateUi.status}`);
  assert(updateUi.button === 'فحص التحديثات', `زر التحديث بعد الفحص: ${updateUi.button}`);

  /* --------------------------- تسجيل الاختصارات --------------------------- */
  const shortcutUi = await win.webContents.executeJavaScript(`(() => {
    const kd = (key, code, mods = {}) => window.dispatchEvent(new KeyboardEvent('keydown', {
      key, code, bubbles: true, cancelable: true, ...mods,
    }));
    const ku = (key, code, mods = {}) => window.dispatchEvent(new KeyboardEvent('keyup', {
      key, code, bubbles: true, cancelable: true, ...mods,
    }));

    // 1) اختصار تحويل من الكيبورد
    document.getElementById('convertChange').click();
    const recording1 = document.getElementById('shortcutConvert').classList.contains('recording');
    kd('Control', 'ControlLeft', { ctrlKey: true });
    kd('Shift', 'ShiftLeft', { ctrlKey: true, shiftKey: true });
    kd('K', 'KeyK', { ctrlKey: true, shiftKey: true });
    ku('K', 'KeyK');
    ku('Shift', 'ShiftLeft', { ctrlKey: true });
    ku('Control', 'ControlLeft');
    const afterKey = document.getElementById('shortcutConvert').textContent;

    // 2) اختصار تنزيل من الكيبورد
    document.getElementById('downloadChange').click();
    const recording2 = document.getElementById('shortcutDownload').classList.contains('recording');
    kd('Alt', 'AltLeft', { altKey: true });
    kd('V', 'KeyV', { altKey: true });
    ku('V', 'KeyV');
    ku('Alt', 'AltLeft');
    const afterDownload = document.getElementById('shortcutDownload').textContent;

    // 3) اختصار تحويل بزر الماوس الأيمن + Shift
    document.getElementById('convertChange').click();
    kd('Shift', 'ShiftLeft', { shiftKey: true });
    window.dispatchEvent(new MouseEvent('mousedown', {
      button: 2, shiftKey: true, bubbles: true, cancelable: true,
    }));
    window.dispatchEvent(new MouseEvent('mouseup', {
      button: 2, shiftKey: true, bubbles: true, cancelable: true,
    }));
    ku('Shift', 'ShiftLeft');
    const afterMouse = document.getElementById('shortcutConvert').textContent;

    return { recording1, recording2, afterKey, afterDownload, afterMouse };
  })()`);
  assert(shortcutUi.recording1, 'زر تغيير اختصار التحويل دخل وضع التسجيل');
  assert(shortcutUi.afterKey === 'Ctrl+Shift+K', `تسجيل اختصار كيبورد للتحويل: ${shortcutUi.afterKey}`);
  assert(shortcutUi.recording2, 'زر تغيير اختصار التنزيل دخل وضع التسجيل');
  assert(shortcutUi.afterDownload === 'Alt+V', `تسجيل اختصار التنزيل: ${shortcutUi.afterDownload}`);
  assert(shortcutUi.afterMouse === 'Right Click + Shift', `تسجيل زر ماوس + Shift: ${shortcutUi.afterMouse}`);

  // ننتظر انتهاء كتم نقرة التسجيل قبل التفاعل مع الواجهة من جديد
  await sleep(60);

  /* ------------------------------ زر Refresh ------------------------------ */
  await win.webContents.executeJavaScript(`document.querySelector('input[data-id="wav"]').click(); true`);
  await sleep(150);
  const changed = await win.webContents.executeJavaScript(
    `[...document.querySelectorAll('input[data-id]:checked')].map(i => i.dataset.id).join(',')`
  );
  assert(changed.indexOf('wav') >= 0, `تغيير قبل التحديث (${changed})`);

  await win.webContents.executeJavaScript(`document.getElementById('refresh').click(); true`);
  await sleep(400);
  const refreshed = await win.webContents.executeJavaScript(`(() => ({
    checked: [...document.querySelectorAll('input[data-id]:checked')].map(i => i.dataset.id).join(','),
    text: document.getElementById('refresh').textContent,
    shortcutConvert: document.getElementById('shortcutConvert').textContent,
  }))()`);
  assert(
    refreshed.checked === 'pdf,png,zip,mp3',
    `Refresh رجّع الإعدادات المحفوظة (${refreshed.checked})`
  );
  assert(
    refreshed.text === 'تم التحديث' || refreshed.text === 'Refresh',
    `حالة زر التحديث: ${refreshed.text}`
  );
  assert(
    /Left Click \+ Shift/.test(refreshed.shortcutConvert),
    `Refresh رجّع الاختصار المحفوظ (${refreshed.shortcutConvert})`
  );

  failNext = true;
  await win.webContents.executeJavaScript(`document.getElementById('save').click(); true`);
  await sleep(250);
  const failed = await win.webContents.executeJavaScript(`(() => ({
    error: document.getElementById('error').textContent,
    errorHidden: document.getElementById('error').hidden,
    saveDisabled: document.getElementById('save').disabled,
  }))()`);
  assert(
    !failed.errorHidden && /تعذّر/.test(failed.error),
    `رسالة فشل الحفظ بتضل ظاهرة (${failed.error})`
  );
  assert(!failed.saveDisabled && saved === null && closed === 0, 'بعد الفشل بتقدر تجرّب من جديد');
  failNext = false;

  await win.webContents.executeJavaScript(`document.getElementById('clearAll').click(); true`);
  await sleep(150);
  const cleared = await win.webContents.executeJavaScript(`(() => ({
    checked: document.querySelectorAll('input[data-id]:checked').length,
    error: document.getElementById('error').textContent,
    errorHidden: document.getElementById('error').hidden,
    counter: document.getElementById('counter').textContent,
  }))()`);
  assert(cleared.checked === 0, 'مسح الكل بيشيل كل العلامات');
  assert(!cleared.errorHidden && /وحدة على الأقل/.test(cleared.error), 'تنبيه عند مسح الكل');

  await win.webContents.executeJavaScript(`document.getElementById('save').click(); true`);
  await sleep(250);
  assert(saved === null && closed === 0, 'ما بينحفظ ولا بتنسكّر النافذة بدون صيغة');

  await win.webContents.executeJavaScript(`document.getElementById('selectAll').click(); true`);
  await sleep(120);
  const allCount = await win.webContents.executeJavaScript(
    `document.querySelectorAll('input[data-id]:checked').length`
  );
  assert(allCount === 10, `تحديد الكل بيختار 10 صيغ (${allCount})`);
  await win.webContents.executeJavaScript(`document.querySelector('input[data-id="rar"]').click(); true`);
  await sleep(150);
  const beforeSave = await win.webContents.executeJavaScript(`(() => ({
    checked: [...document.querySelectorAll('input[data-id]:checked')].map((i) => i.dataset.id),
    errorHidden: document.getElementById('error').hidden,
  }))()`);
  assert(beforeSave.checked.length === 9 && beforeSave.checked.indexOf('rar') < 0, 'إلغاء RAR من التحديد');
  assert(beforeSave.errorHidden, 'رسالة الخطأ اختفت بعد التحديد');

  // نسجّل الاختصارات مرة تانية قبل الحفظ النهائي عشان نتأكد إنها بتنحفظ مع الصيغ
  await win.webContents.executeJavaScript(`(() => {
    const kd = (key, code, mods = {}) => window.dispatchEvent(new KeyboardEvent('keydown', {
      key, code, bubbles: true, cancelable: true, ...mods,
    }));
    document.getElementById('convertChange').click();
    kd('Shift', 'ShiftLeft', { shiftKey: true });
    window.dispatchEvent(new MouseEvent('mousedown', {
      button: 2, shiftKey: true, bubbles: true, cancelable: true,
    }));
    window.dispatchEvent(new MouseEvent('mouseup', {
      button: 2, shiftKey: true, bubbles: true, cancelable: true,
    }));
    return true;
  })()`);
  await sleep(60);
  await win.webContents.executeJavaScript(`(() => {
    const kd = (key, code, mods = {}) => window.dispatchEvent(new KeyboardEvent('keydown', {
      key, code, bubbles: true, cancelable: true, ...mods,
    }));
    document.getElementById('downloadChange').click();
    kd('Alt', 'AltLeft', { altKey: true });
    kd('V', 'KeyV', { altKey: true });
    return true;
  })()`);
  await sleep(100);

  await win.webContents.executeJavaScript(`document.getElementById('save').click(); true`);
  await sleep(300);
  assert(saved && saved.formats && saved.formats.length === 9 && saved.formats.indexOf('rar') < 0, `الحفظ وصل: ${JSON.stringify(saved)}`);
  assert(saved && saved.formats.indexOf('pdf') >= 0 && saved.formats.indexOf('wav') >= 0, 'باقي الصيغ محفوظة');
  assert(
    saved && saved.shortcuts && saved.shortcuts.convert === 'RightClick+Shift',
    `اختصار التحويل انحفظ: ${saved && JSON.stringify(saved.shortcuts)}`
  );
  assert(
    saved && saved.shortcuts && saved.shortcuts.download === 'Alt+V',
    `اختصار التنزيل انحفظ: ${saved && JSON.stringify(saved.shortcuts)}`
  );
  assert(closed === 1, 'النافذة بتنسكّر بعد الحفظ');

  console.log(failures === 0 ? '\nالإعدادات سليمة' : `\n${failures} مشكلة`);
  app.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('SETTINGS SMOKE FAIL', e);
  app.exit(1);
});
