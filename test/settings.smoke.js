'use strict';

/* اختبار نافذة الإعدادات: العرض، التحديد، الاختصارات، منع الحفظ الفاضي، والحفظ.
   التشغيل:  npx electron test/settings.smoke.js                        */

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { usageText } = require('../src/limits/messages');

app.disableHardwareAcceleration();
// نافذة مغطية بنافذة تانية بتنحسب مخفية وبتوقف حركتها، فالنتيجة بتصير حسب شو مفتوح على الشاشة
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// سيرفرات GitHub مطفية فيها حركة ويندوز. فحص تقليل الحركة بيفعّلها لحاله تحت
app.commandLine.appendSwitch('force-prefers-no-reduced-motion');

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
  let draft = null; // تغييرات رجعت من قبل التحديث
  let reordered = null;
  const windowActions = [];
  let checkCalls = 0;
  let runCalls = 0;
  let contentHeight = 0;
  let mockCheck = {
    ok: true,
    current: '0.3.0',
    latest: '0.3.0',
    available: false,
    notes: '',
  };

  ipcMain.handle('app:font-config', () => ({
    family: 'IBM Plex Sans Arabic',
    fallback: '"Segoe UI", "Tahoma", "Arial", sans-serif',
    stack: '"IBM Plex Sans Arabic", "Segoe UI", "Tahoma", "Arial", sans-serif',
    available: true,
    source: 'bundled',
    custom: false,
    files: [],
  }));
  ipcMain.handle('settings:get', () => ({
    formats,
    enabled: ['pdf', 'png', 'zip', 'mp3'],
    draft,
  }));
  ipcMain.handle('settings:save', (_e, payload) => {
    if (failNext) return { ok: false, error: 'تعذّر الحفظ للتجربة' };
    saved = Array.isArray(payload)
      ? { formats: payload, order: null, shortcuts: null }
      : {
          formats: payload.formats,
          order: payload.order || null,
          shortcuts: payload.shortcuts || null,
          saveMode: payload.saveMode,
        };
    return { ok: true, enabled: saved.formats, order: saved.order, shortcuts: saved.shortcuts };
  });
  ipcMain.handle('settings:reorder', (_e, order) => {
    reordered = Array.isArray(order) ? order.slice() : null;
    return { ok: true, order: reordered };
  });
  ipcMain.on('settings:close', () => { closed += 1; });
  ipcMain.on('settings:window', (_e, action) => { windowActions.push(action); });
  const usage = (kind, limit, remaining, reserved = 0) => ({ limit, remaining, reserved, text: usageText(kind, { limit, remaining }) });
  // الحدود مطفية (متل النسخة المنشورة): غير محدود بلا رتبة
  let limitsView = { enabled: false, available: true, resetText: '', canUpgrade: false, convert: usage('convert', null, null), download: usage('download', null, null) };
  let upgradeCalls = 0;
  ipcMain.handle('limits:get', () => limitsView);
  ipcMain.on('limits:upgrade', () => { upgradeCalls += 1; });
  ipcMain.handle('update:current', () => '0.3.0');
  ipcMain.handle('update:check', () => {
    checkCalls += 1;
    return { ...mockCheck };
  });
  ipcMain.handle('update:run', () => { runCalls += 1; });
  let restartCalls = 0;
  let answerRestart = null;
  ipcMain.handle('app:restart', () => new Promise((resolve) => { restartCalls += 1; answerRestart = resolve; }));
  const dirtyCalls = [];
  let sentDraft = null;
  ipcMain.on('settings:dirty', (_e, value) => {
    sentDraft = value;
    dirtyCalls.push(!!value);
  });
  ipcMain.on('settings:content-height', (_e, h) => { contentHeight = h; });
  let pageCalls = 0;
  ipcMain.on('update:open-page', () => { pageCalls += 1; });

  const win = new BrowserWindow({
    width: 640,
    height: 860,
    show: true,
    frame: false,
    backgroundColor: '#0b0d14',
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: false },
  });

  await win.loadFile(PAGE);
  await win.webContents.executeJavaScript(`new Promise((resolve) => {
    const t0 = Date.now();
    (function wait() {
      if (document.documentElement.dataset.fontsReady === '1' || Date.now() - t0 > 3000) resolve(true);
      else setTimeout(wait, 40);
    })();
  })`);
  await sleep(400);

  const initial = await win.webContents.executeJavaScript(`(() => {
    const version = document.getElementById('appVersion');
    return {
      cards: document.querySelectorAll('#grid .fmt').length,
      names: [...document.querySelectorAll('#grid .fmt-name')].map((n) => n.textContent),
      checked: [...document.querySelectorAll('input[data-id]:checked')].map((i) => i.dataset.id),
      hasCounter: !!document.getElementById('counter'),
      hasOldNote: !!document.querySelector('p.note, .note'),
      hasFmtDesc: !!document.querySelector('.fmt-desc'),
      hasShortcutDesc: !!document.querySelector('.shortcut-desc'),
      hasShortcutTip: !!document.getElementById('shortcutTip'),
      errorHidden: document.getElementById('error').hidden,
      save: (() => {
        const btn = document.getElementById('save');
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        const svg = btn.querySelector('svg');
        const sr = svg ? svg.getBoundingClientRect() : null;
        return {
          tag: btn.tagName,
          text: btn.textContent.trim(),
          hasSvg: !!svg && sr && sr.width > 6 && sr.height > 6,
          svgWidth: sr ? Math.round(sr.width) : 0,
          svgHeight: sr ? Math.round(sr.height) : 0,
          title: btn.title,
          aria: btn.getAttribute('aria-label') || '',
          width: Math.round(r.width),
          height: Math.round(r.height),
          inFooter: !!btn.closest('.foot'),
        };
      })(),
      restart: (() => {
        const btn = document.getElementById('restart');
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        const svg = btn.querySelector('svg');
        const sr = svg ? svg.getBoundingClientRect() : null;
        return {
          tag: btn.tagName,
          text: btn.textContent.trim(),
          hasSvg: !!svg && sr && sr.width > 6 && sr.height > 6,
          inTitlebar: !!btn.closest('.titlebar'),
          inHead: !!btn.closest('.head'),
          inHeadTools: !!btn.closest('.head-tools'),
          width: Math.round(r.width),
          height: Math.round(r.height),
          radius: getComputedStyle(btn).borderRadius,
          title: btn.title,
          aria: btn.getAttribute('aria-label') || '',
        };
      })(),
      oldUpdatePanel: !!document.querySelector('.update-panel'),
      oldRefreshInFooter: !!document.querySelector('.foot #refresh'),
      heading: document.querySelector('h1').textContent,
      subtitle: document.querySelector('.head-text p') ? document.querySelector('.head-text p').textContent : '',
      descCount: document.querySelectorAll('.fmt-desc').length,
      oldDlNote: !!document.querySelector('.note.dl'),
      shortcutRows: document.querySelectorAll('.shortcut-row').length,
      shortcutConvert: document.getElementById('shortcutConvert').textContent,
      shortcutDownload: document.getElementById('shortcutDownload').textContent,
      versionText: version.textContent,
      taskbarTitle: document.title,
      innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
      footerBottom: Math.round(document.querySelector('.foot').getBoundingClientRect().bottom),
      titlebar: (() => {
        const tb = document.getElementById('titlebar');
        if (!tb) return null;
        const r = tb.getBoundingClientRect();
        const btn = document.getElementById('winClose');
        const br = btn ? btn.getBoundingClientRect() : null;
        return {
          top: Math.round(r.top),
          height: Math.round(r.height),
          width: Math.round(r.width),
          text: tb.textContent.trim(),
          merged: getComputedStyle(tb).backgroundImage === 'none' && parseFloat(getComputedStyle(tb).borderBottomWidth) === 0,
          drag: getComputedStyle(tb).webkitAppRegion || getComputedStyle(tb).getPropertyValue('-webkit-app-region'),
          buttons: ['winMin', 'winClose'].filter((id) => !!document.getElementById(id)).length,
          noMax: !document.getElementById('winMax'),
          btnNoDrag: btn ? (getComputedStyle(btn).webkitAppRegion || getComputedStyle(btn).getPropertyValue('-webkit-app-region')) : '',
          btnInside: !!br && br.left >= r.left && br.right <= r.right && br.top >= r.top && br.bottom <= r.bottom,
          rtl: getComputedStyle(tb).direction,
          closeGap: br ? Math.round(r.right - br.right) : -1,
          btnOrder: ['winMin', 'winClose'].map((id) => {
            const el = document.getElementById(id);
            return el ? Math.round(el.getBoundingClientRect().left) : -1;
          }),
        };
      })(),
      innerHead: (() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        const mid = (r) => (r.top + r.bottom) / 2;
        const [h1, pill, restart, panel, badge, version] =
          ['h1', '#updatePill', '#restart', '.panel', '.badge', '#appVersion'].map(box);
        return {
          toolsAtCardsEdge: Math.abs(restart.left - panel.left) <= 1,
          titleAtRight: badge.right <= panel.right + 1 && panel.right - badge.right <= 1 && h1.right < badge.left,
          sameLine: Math.abs(mid(pill) - mid(h1)) <= 1 && Math.abs(mid(restart) - mid(h1)) <= 1,
          noOverlap: restart.right < pill.left && pill.right < h1.left,
          round: parseFloat(getComputedStyle(document.getElementById('restart')).borderRadius) > 0,
          versionLtr: getComputedStyle(document.getElementById('headTools')).direction === 'ltr' && version.left > pill.left,
          pillTag: document.getElementById('updatePill').tagName,
        };
      })(),
      wheelPreview: (() => {
        const eye = document.getElementById('previewWheelBtn');
        const modal = document.getElementById('wheelPreviewModal');
        const header = eye ? eye.closest('.panel-top') : null;
        const eyeRect = eye ? eye.getBoundingClientRect() : null;
        const headRect = header ? header.getBoundingClientRect() : null;
        return {
          noMiniWheel: !document.getElementById('miniWheel') && !document.querySelector('.mini-wheel-side'),
          hasEye: !!eye,
          modalInitiallyHidden: !!(modal && modal.hidden),
          eyeTopLeft: !!(eyeRect && headRect && eyeRect.left <= headRect.left + 32),
        };
      })(),
      font: (() => {
        const root = document.documentElement;
        const body = getComputedStyle(document.body);
        return {
          ready: root.dataset.fontsReady,
          available: root.dataset.fontAvailable,
          source: root.dataset.fontSource,
          appFont: root.dataset.appFont || '',
          family: body.fontFamily,
          loaded700: !!(document.fonts && document.fonts.check('700 14px "IBM Plex Sans Arabic"', 'أبج')),
          loaded400: !!(document.fonts && document.fonts.check('400 12px "IBM Plex Sans Arabic"', 'أبج')),
        };
      })(),
      geometry: (() => {
        const panels = [...document.querySelectorAll('.panel:not([hidden])')];
        const rect = (sel) => {
          const el = document.querySelector(sel);
          return el ? el.getBoundingClientRect() : null;
        };
        const fmt = document.querySelector('.fmt:not(:has(input:checked))') || document.querySelector('.fmt');
        const row = document.querySelector('.shortcut-row');
        const foot = rect('.foot');
        const quick = rect('.quick');
        const actions = rect('.actions');
        const tops = [...document.querySelectorAll('.panel:not([hidden]) .panel-top')];
        const panelRects = panels.map((p) => p.getBoundingClientRect());
        const bw = (el) => parseFloat(getComputedStyle(el).borderTopWidth) || 0;
        return {
          panelCount: panels.length,
          samePanelRadius: panels.every((p) => getComputedStyle(p).borderRadius === getComputedStyle(panels[0]).borderRadius),
          samePanelBounds: panelRects.every((r) => Math.abs(r.left - panelRects[0].left) <= 1 && Math.abs(r.right - panelRects[0].right) <= 1),
          panelRadius: panels[0] ? getComputedStyle(panels[0]).borderRadius : '',
          fmtRadius: fmt ? getComputedStyle(fmt).borderRadius : '',
          rowRadius: row ? getComputedStyle(row).borderRadius : '',
          sameCardStyle: !!(fmt && row &&
            getComputedStyle(fmt).borderRadius === getComputedStyle(row).borderRadius &&
            Math.abs(bw(fmt) - bw(row)) < 0.05 && bw(fmt) > 0.4 &&
            getComputedStyle(fmt).borderTopColor === getComputedStyle(row).borderTopColor),
          samePanelTopStyle: tops.length === 4 && tops.every((top) => top.offsetHeight === tops[0].offsetHeight),
          buttonHeights: [...new Set([...document.querySelectorAll('.btn, .shortcut-value')].map((b) => b.offsetHeight).filter(Boolean))].sort().join(','),
          fontSizes: [...new Set([...document.querySelectorAll('.shell *')].map((e) => parseFloat(getComputedStyle(e).fontSize)))],
          noUpdatePanel: !document.querySelector('.update-panel'),
          footAligned: !!(foot && quick && actions &&
            Math.abs(quick.right - panelRects[0].right) <= 1 && Math.abs(actions.left - panelRects[0].left) <= 1 &&
            quick.left >= actions.right + 4),
          footBorder: (() => {
            const el = document.querySelector('.foot');
            return !!el && (parseFloat(getComputedStyle(el).borderTopWidth) || 0) > 0.4;
          })(),
          noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth + 1,
        };
      })(),
    };
  })()`);

  assert(initial.heading === 'الإعدادات', `عنوان النافذة: ${initial.heading}`);
  assert(
    !!initial.titlebar &&
      initial.titlebar.top === 0 &&
      Math.abs(initial.titlebar.width - 640) <= 1 &&
      initial.titlebar.height >= 36 &&
      initial.titlebar.height <= 52,
    `شريط العنوان المخصّص بأعلى النافذة (${initial.titlebar && `${initial.titlebar.width}×${initial.titlebar.height}`})`
  );
  assert(initial.titlebar && initial.titlebar.text === '' && initial.titlebar.merged, 'الشريط بلا شعار ولا نص ومدموج مع الخلفية');
  assert(initial.taskbarTitle === 'الإعدادات — محوّل الملفات', `اسم النافذة بشريط المهام: ${initial.taskbarTitle}`);
  assert(
    initial.titlebar && initial.titlebar.drag === 'drag' && initial.titlebar.btnNoDrag === 'no-drag',
    `منطقة السحب: ${initial.titlebar && initial.titlebar.drag} / الأزرار: ${initial.titlebar && initial.titlebar.btnNoDrag}`
  );
  assert(
    initial.titlebar &&
      initial.titlebar.buttons === 2 &&
      initial.titlebar.noMax &&
      initial.titlebar.btnInside &&
      initial.titlebar.rtl === 'ltr' &&
      initial.titlebar.closeGap >= 0 &&
      initial.titlebar.closeGap <= 14 &&
      initial.titlebar.btnOrder[0] < initial.titlebar.btnOrder[1],
    `زرّي تصغير/إغلاق فقط بجهة اليمين وبترتيب صحيح (${initial.titlebar && initial.titlebar.btnOrder.join(' < ')}، هامش ${initial.titlebar && initial.titlebar.closeGap})`
  );
  assert(
    initial.wheelPreview &&
      initial.wheelPreview.noMiniWheel &&
      initial.wheelPreview.hasEye &&
      initial.wheelPreview.modalInitiallyHidden &&
      initial.wheelPreview.eyeTopLeft,
    `أيقونة العين بأعلى يسار الترويسة والدولاب المصغّر انحذف (${JSON.stringify(initial.wheelPreview)})`
  );
  assert(initial.subtitle === '', 'ما في كلام تحت كلمة الإعدادات');
  assert(initial.descCount === 0 && !initial.hasFmtDesc, `أوصاف بطاقات الصيغ انشالت (${initial.descCount})`);
  assert(!initial.hasOldNote && !initial.oldDlNote, 'الفقرة الإرشادية الطويلة تحت الصيغ انشالت');
  assert(initial.shortcutRows === 2, `قسم الاختصارات فيه صفين (${initial.shortcutRows})`);
  assert(!initial.hasShortcutDesc && !initial.hasShortcutTip, 'أوصاف الاختصارات وتلميح «اضغط تغيير» انشالوا');
  assert(!initial.hasCounter, 'عدّاد «صيغ ظاهرة بالدولاب» انشال من ترويسة الصيغ');
  assert(/Left Click \+ Shift/.test(initial.shortcutConvert), `اختصار التحويل الافتراضي: ${initial.shortcutConvert}`);
  assert(initial.shortcutDownload.indexOf('Ctrl+Shift+V') >= 0, `اختصار التنزيل الافتراضي: ${initial.shortcutDownload}`);
  assert(
    initial.save &&
      initial.save.tag === 'BUTTON' &&
      initial.save.text === '' &&
      initial.save.hasSvg &&
      initial.save.title === 'حفظ' && initial.save.aria === 'حفظ' &&
      initial.save.inFooter &&
      initial.save.width === 72 && initial.save.height === 36 &&
      initial.save.svgWidth >= 14 && initial.save.svgHeight >= 14,
    `زر الحفظ أيقونة وحدها مع تسمية (${JSON.stringify(initial.save)})`
  );
  assert(
    initial.restart &&
      initial.restart.tag === 'BUTTON' &&
      initial.restart.text === '' &&
      initial.restart.hasSvg &&
      !initial.restart.inTitlebar &&
      initial.restart.inHead &&
      initial.restart.inHeadTools &&
      initial.restart.width === initial.restart.height &&
      initial.restart.width === 36 &&
      initial.restart.title === 'إعادة تشغيل البرنامج' && initial.restart.aria === initial.restart.title,
    `زر إعادة التشغيل أيقونة دائرية داخل الترويسة الداخلية تحت الشريط (${JSON.stringify(initial.restart)})`
  );
  assert(
    Object.entries(initial.innerHead).every(([k, v]) => (k === 'pillTag' ? v === 'BUTTON' : v === true)),
    `زر إعادة التشغيل والكبسولة على حافة البطاقات اليسرى وعلى خط العنوان (${JSON.stringify(initial.innerHead)})`
  );
  assert(!initial.oldUpdatePanel && !initial.oldRefreshInFooter, 'لوحة التحديث السفلية القديمة وزر Refresh النصي بالفوتر انشالوا');
  assert(initial.versionText === 'v0.3.0', `إصدار البرنامج: ${initial.versionText}`);
  assert(initial.cards === 10, `10 بطاقات صيغ (${initial.cards})`);
  assert(initial.names.indexOf('PDF') >= 0 && initial.names.indexOf('WAV') >= 0, 'أسماء الصيغ ظاهرة');
  assert(initial.names.indexOf('HEIC') >= 0 && initial.names.indexOf('DNG') >= 0, 'HEIC و DNG ظاهرين');
  assert(initial.names.indexOf('تحسين') < 0, 'صيغة التحسين محذوفة');
  assert(initial.checked.join(',') === 'pdf,png,zip,mp3', `المحدد مبدئياً: ${initial.checked.join(',')}`);
  assert(initial.errorHidden, 'ما في رسالة خطأ بالبداية');
  assert(
    initial.scrollHeight <= initial.innerHeight + 1,
    `كل المحتوى ظاهر بدون تمرير (${initial.scrollHeight} ≤ ${initial.innerHeight})`
  );
  assert(initial.footerBottom <= initial.innerHeight, 'أزرار الحفظ ظاهرة داخل النافذة');

  assert(
    initial.font.ready === '1' && initial.font.available === '1' && initial.font.source === 'bundled',
    `حالة تحميل الخط الموحّد (${JSON.stringify(initial.font)})`
  );
  assert(
    /IBM Plex Sans Arabic/.test(initial.font.family) && initial.font.loaded400 && initial.font.loaded700,
    `خط الواجهة مطبّق فعلياً على الواجهة (${initial.font.family})`
  );

  assert(
    initial.geometry.panelCount === 4 &&
      initial.geometry.noUpdatePanel &&
      initial.geometry.samePanelRadius &&
      initial.geometry.samePanelBounds &&
      initial.geometry.panelRadius === '16px',
    `اللوحات الأربعة بهندسة موحّدة ولوحة التحديث القديمة انحذفت (${JSON.stringify(initial.geometry)})`
  );
  assert(
    initial.geometry.sameCardStyle && initial.geometry.fmtRadius === initial.geometry.rowRadius,
    `بطاقة الصيغة وصف الاختصار بنفس نصف القطر/الحدود (${initial.geometry.fmtRadius} / ${initial.geometry.rowRadius})`
  );
  assert(
    initial.geometry.samePanelTopStyle && initial.geometry.noUpdatePanel,
    `ترويسات اللوحات المتبقية متحاذية بنفس النمط (${JSON.stringify({
      sameTop: initial.geometry.samePanelTopStyle,
      noUpdatePanel: initial.geometry.noUpdatePanel,
    })})`
  );
  assert(
    initial.geometry.footAligned && initial.geometry.footBorder && initial.geometry.noHorizontalOverflow,
    `الشريط السفلي متوازن RTL وبلا قص أو تمرير أفقي (${JSON.stringify({
      aligned: initial.geometry.footAligned,
      border: initial.geometry.footBorder,
      noOverflow: initial.geometry.noHorizontalOverflow,
    })})`
  );

  const foot = await win.webContents.executeJavaScript(`['selectAll', 'clearAll', 'save', 'cancel'].map((id) => {
    const b = document.getElementById(id);
    const svg = b.querySelector('svg');
    const label = b.querySelector('span');
    const [r, i] = [b, svg].map((el) => el.getBoundingClientRect());
    const st = getComputedStyle(b);
    return {
      id,
      text: b.textContent.trim(),
      name: b.getAttribute('aria-label') || '',
      tip: b.title,
      width: r.width,
      look: [r.height, st.borderRadius, st.backgroundColor, st.backgroundImage, st.borderColor].join('|'),
      icon: Math.round(i.width) + 'x' + Math.round(i.height),
      gap: label ? Math.round(i.left - label.getBoundingClientRect().right) : null,
      centered: Math.abs((i.left + i.right) - (r.left + r.right)) < 1 && Math.abs((i.top + i.bottom) - (r.top + r.bottom)) < 1,
    };
  })`);
  const [selectAll, clearAll, save, cancel] = foot;
  assert(
    foot.every((b) => b.look === save.look && b.icon === '22x22') && selectAll.gap === 8 && clearAll.gap === 8,
    `الأزرار الأربعة بنفس الشكل وحجم الأيقونة (${JSON.stringify(foot)})`
  );
  assert(selectAll.text === 'تحديد الكل' && clearAll.text === 'مسح الكل', 'نص التحديد والمسح باقي جنب الأيقونة');
  assert(
    cancel.text === '' && cancel.name === 'إلغاء' && cancel.tip === 'إلغاء' &&
      save.width === cancel.width && save.centered && cancel.centered,
    'الحفظ والإلغاء أيقونة بالنص، بنفس العرض ومع تسمية'
  );
  assert(initial.geometry.buttonHeights === '28,36', `ارتفاعان بس للأزرار (${initial.geometry.buttonHeights})`);
  assert(Math.min(...initial.geometry.fontSizes) >= 12, `أصغر خط 12px (${initial.geometry.fontSizes.join(',')})`);
  assert(contentHeight > 930 && contentHeight < 980, `الواجهة بعتت ارتفاع محتواها للنافذة (${contentHeight})`);

  const logo = await win.webContents.executeJavaScript(`new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ ok: true, width: img.naturalWidth });
    img.onerror = () => resolve({ ok: false, width: 0 });
    img.src = '../../../assets/logo.png';
  })`);
  assert(logo.ok && logo.width === 512, `شعار البرنامج بيوصل للواجهة (${logo.width}px)`);

  /* --------------------------- أزرار شريط العنوان --------------------------- */
  await win.webContents.executeJavaScript(`(() => {
    document.getElementById('winMin').click();
    document.getElementById('titlebar').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    return { hadMax: !!document.getElementById('winMax') };
  })()`);
  await sleep(120);
  assert(
    windowActions.join(',') === 'minimize',
    `أزرار النافذة وصلت للـ IPC بدون تكبير (${windowActions.join(',')})`
  );
  const hasStateApi = await win.webContents.executeJavaScript(`(() => typeof (window.api && window.api.onWindowState) === 'function')()`);
  assert(hasStateApi === false, 'قناة حالة التكبير ما عاد متاحة (نافذة ثابتة)');

  /* ----------------- نافذة قصيرة: التمرير جوّا والأزرار ظاهرة ----------------- */
  win.setSize(640, 480);
  await sleep(350);
  const short = await win.webContents.executeJavaScript(`(() => {
    const scroll = document.getElementById('scroll');
    scroll.scrollTop = 9999;
    const last = [...document.querySelectorAll('.usage-row')].pop().getBoundingClientRect();
    const foot = document.querySelector('.foot').getBoundingClientRect();
    const out = {
      pageScrolls: document.documentElement.scrollHeight > innerHeight + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      innerScrolls: scroll.scrollHeight > scroll.clientHeight,
      footVisible: foot.bottom <= innerHeight + 1,
      lastReachable: last.bottom <= foot.top + 1,
    };
    scroll.scrollTop = 0;
    return out;
  })()`);
  assert(
    !short.pageScrolls && short.innerScrolls && short.footVisible && short.lastReachable,
    `شاشة صغيرة: تمرير داخلي وكل شي بينوصل (${JSON.stringify(short)})`
  );
  win.setSize(640, 860);
  await sleep(250);

  /* ------------------------------ كبسولة التحديث ----------------------------- */
  const readPill = (w) => w.webContents.executeJavaScript(`(() => {
    const pill = document.getElementById('updatePill');
    const dot = document.querySelector('.pill-dot');
    const x = (el) => Math.round(el.getBoundingClientRect().left * 10) / 10;
    return {
      phase: pill.dataset.phase,
      text: pill.textContent.trim(),
      clickable: pill.getAttribute('aria-disabled') === 'false',
      title: pill.title,
      label: pill.getAttribute('aria-label'),
      width: pill.getBoundingClientRect().width,
      dot: getComputedStyle(dot).backgroundColor,
      pulse: getComputedStyle(dot).animationName === 'pulse',
      place: [pill, dot, document.getElementById('appVersion'), document.getElementById('restart'), document.querySelector('h1')].map(x).join(','),
      fits: pill.scrollWidth <= pill.clientWidth + 1 && pill.getBoundingClientRect().right < document.querySelector('h1').getBoundingClientRect().left,
    };
  })()`);
  const clickPill = (w) => w.webContents.executeJavaScript(`document.getElementById('updatePill').click(); true`);
  const checksBefore = checkCalls;
  const runsBefore = runCalls;
  const checking = await win.webContents.executeJavaScript(`(() => {
    const pill = document.getElementById('updatePill');
    pill.click();
    return pill.dataset.phase;
  })()`);
  const { place } = await readPill(win);
  await sleep(250);
  assert(runCalls === runsBefore + 1 && checking === 'checking', `«محدّث»: ضغطة وحدة بتبلّش كل شي (${checking})`);
  const hover = async (x, y) => {
    win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    await sleep(300);
    return win.webContents.executeJavaScript(`(() => { const s = getComputedStyle(document.getElementById('updatePill')); return [s.cursor, s.backgroundColor, s.borderTopColor]; })()`);
  };
  const [pillX, pillY] = await win.webContents.executeJavaScript(`(() => { const r = document.getElementById('updatePill').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
  const away = await hover(5, 300);
  const over = await hover(pillX, pillY);
  await hover(5, 300);
  assert(over[0] === 'pointer' && over[1] !== away[1] && over[2] !== away[2], `الكبسولة بتبيّن إنها زر لما يمرق عليها الماوس (${away} ← ${over})`);

  /* ----------------------------- زر إعادة التشغيل ---------------------------- */
  const restartButton = (code = '') => win.webContents.executeJavaScript(`(() => {
    const btn = document.getElementById('restart');
    ${code}
    return { disabled: btn.disabled, spins: getComputedStyle(btn.querySelector('svg')).animationName === 'spin' };
  })()`);
  const asked = await restartButton('btn.click(); btn.click();');
  await sleep(100);
  assert(restartCalls === 1 && asked.disabled && !asked.spins && checkCalls === checksBefore && runCalls === runsBefore + 1, `زر إعادة التشغيل مفصول عن الفحص، وبيتعطّل من أول ضغطة (${JSON.stringify(asked)})`);
  answerRestart(false);
  await sleep(100);
  const refused = await restartButton();
  await restartButton('btn.click();');
  await sleep(100);
  win.webContents.send('app:restarting');
  await sleep(100);
  const going = await restartButton();
  assert(!refused.disabled && !refused.spins && going.disabled && going.spins, `إلغاء السؤال بيرجّع الزر، والتنفيذ بيدوّر الأيقونة (${JSON.stringify([refused, going])})`);
  answerRestart(false);
  await sleep(100);
  assert(restartCalls === 2 && !(await restartButton()).disabled, 'إذا ما زبطت إعادة التشغيل الزر بيرجع يشتغل');

  const GREEN = 'rgb(74, 222, 128)';
  const YELLOW = 'rgb(250, 204, 21)';
  const RED = 'rgb(248, 113, 113)';
  const { width } = await readPill(win);
  const STATES = [
    // [الرسالة، الحالة، اللون، نابضة، بتنضغط، الشرح]
    [{ type: 'latest', current: '0.3.0' }, 'latest', GREEN, false, true, /البرنامج محدّث/],
    [{ type: 'preparing' }, 'preparing', YELLOW, true, true, /بالخلفية/],
    [{ type: 'available', latest: '0.3.10' }, 'available', YELLOW, false, true, /0\.3\.10 متوفر/],
    [{ type: 'available', latest: '0.3.10', mode: 'manual' }, 'manual', YELLOW, false, true, /صفحة التنزيل/],
    [{ type: 'progress', percent: 54.4 }, 'downloading', YELLOW, true, false, /54%/],
    [{ type: 'waiting' }, 'waiting', YELLOW, true, false, /العملية الحالية/],
    [{ type: 'installing' }, 'installing', YELLOW, true, false, /جارٍ تثبيت/],
    [{ type: 'error', message: 'فشل تجريبي.' }, 'error', RED, false, true, /^فشل تجريبي\. اضغط لإعادة المحاولة\.$/],
  ];
  for (const [message, phase, dot, pulse, clickable, detail] of STATES) {
    win.webContents.send('update:status', message);
    await sleep(200);
    const p = await readPill(win);
    assert(
      p.phase === phase && p.text === 'v0.3.0' && p.dot === dot && p.pulse === pulse && p.clickable === clickable &&
        detail.test(p.title) && p.label === `الإصدار v0.3.0. ${p.title}` && p.width === width && p.place === place && p.fits,
      `حالة الكبسولة ${phase}: ${JSON.stringify(p)}`
    );
    if (phase === 'installing') assert((await restartButton()).disabled, 'إعادة التشغيل معطّلة والتحديث عم يتثبّت');
  }
  win.webContents.send('update:status', { type: 'latest', current: '0.3.0' });
  await sleep(100);

  /* -------------------------- تغييرات ما انحفظت --------------------------- */
  const change = async (code) => {
    dirtyCalls.length = 0;
    await win.webContents.executeJavaScript(`(() => { ${code} })()`);
    await sleep(60);
    return dirtyCalls.join();
  };
  const format = (id) => `document.querySelector('input[data-id="${id}"]').click();`;
  const edits = [await change(format('jpg')), await change(format('jpg')), await change("document.getElementById('resetOrder').click();"), await change("document.getElementById('selectAll').click(); document.getElementById('clearAll').click();"), await change(['pdf', 'png', 'zip', 'mp3'].map(format).join(''))];
  assert(edits.join('|') === 'true|false||true,true|true,true,true,false', `كل تغيير بينبعت، والرجوع عنه بيلغيه، والترتيب مش منه (${edits.join('|')})`);
  dirtyCalls.length = 0;

  /* --------------------------- تسجيل الاختصارات --------------------------- */
  const shortcutUi = await win.webContents.executeJavaScript(`(async () => {
    const kd = (key, code, mods = {}) => window.dispatchEvent(new KeyboardEvent('keydown', {
      key, code, bubbles: true, cancelable: true, ...mods,
    }));
    const ku = (key, code, mods = {}) => window.dispatchEvent(new KeyboardEvent('keyup', {
      key, code, bubbles: true, cancelable: true, ...mods,
    }));

    // 0) زر «الافتراضي» بيرجّع الاختصارات الأصلية
    document.getElementById('resetShortcuts').click();
    const afterReset = {
      convert: document.getElementById('shortcutConvert').textContent,
      download: document.getElementById('shortcutDownload').textContent,
    };

    // 0ب) اختصار بدون مفتاح تعديل: مفتاح وحيد
    document.getElementById('downloadChange').click();
    kd('P', 'KeyP');
    ku('P', 'KeyP');
    const afterBareKey = document.getElementById('shortcutDownload').textContent;

    // 0ج) زر ماوس إضافي X1 بدون تعديل
    document.getElementById('downloadChange').click();
    window.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }));
    const afterX1 = document.getElementById('shortcutDownload').textContent;
    await new Promise((r) => setTimeout(r, 40));

    // 0د) مفتاح Enter والتركيز على زر «تغيير» — لازم ينحسب اختصار (مش يلغي التسجيل)
    document.getElementById('downloadChange').click();
    const changeBtn = document.getElementById('downloadChange');
    changeBtn.focus();
    changeBtn.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,
    }));
    changeBtn.dispatchEvent(new KeyboardEvent('keyup', {
      key: 'Enter', code: 'Enter', bubbles: true, cancelable: true,
    }));
    const afterEnterOnButton = document.getElementById('shortcutDownload').textContent;
    const stillRecordingAfterEnter = document.getElementById('shortcutDownload').classList.contains('recording');

    // 0هـ) مفتاح Space والتركيز على زر «تغيير»
    document.getElementById('downloadChange').click();
    changeBtn.focus();
    changeBtn.dispatchEvent(new KeyboardEvent('keydown', {
      key: ' ', code: 'Space', bubbles: true, cancelable: true,
    }));
    changeBtn.dispatchEvent(new KeyboardEvent('keyup', {
      key: ' ', code: 'Space', bubbles: true, cancelable: true,
    }));
    const afterSpace = document.getElementById('shortcutDownload').textContent;

    // ننتظر انتهاء كتم النقرة (ثانية) قبل أي ضغط زر تاني
    await new Promise((r) => setTimeout(r, 1100));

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

    return {
      recording1, recording2, afterKey, afterDownload, afterMouse, afterBareKey, afterX1, afterReset,
      afterEnterOnButton, stillRecordingAfterEnter, afterSpace,
    };
  })()`);
  assert(shortcutUi.recording1, 'زر تغيير اختصار التحويل دخل وضع التسجيل');
  assert(shortcutUi.afterKey === 'Ctrl+Shift+K', `تسجيل اختصار كيبورد للتحويل: ${shortcutUi.afterKey}`);
  assert(shortcutUi.recording2, 'زر تغيير اختصار التنزيل دخل وضع التسجيل');
  assert(shortcutUi.afterDownload === 'Alt+V', `تسجيل اختصار التنزيل: ${shortcutUi.afterDownload}`);
  assert(shortcutUi.afterMouse === 'Right Click + Shift', `تسجيل زر ماوس + Shift: ${shortcutUi.afterMouse}`);
  assert(shortcutUi.afterBareKey === 'P', `تسجيل مفتاح وحيد بدون تعديل: ${shortcutUi.afterBareKey}`);
  assert(shortcutUi.afterX1 === 'X1 (رجوع)', `تسجيل زر X1 بدون تعديل: ${shortcutUi.afterX1}`);
  assert(
    shortcutUi.afterEnterOnButton === 'Enter' && !shortcutUi.stillRecordingAfterEnter,
    `تسجيل Enter والتركيز على زر «تغيير»: ${shortcutUi.afterEnterOnButton} (تسجيل=${shortcutUi.stillRecordingAfterEnter})`
  );
  assert(shortcutUi.afterSpace === 'Space', `تسجيل Space والتركيز على زر «تغيير»: ${shortcutUi.afterSpace}`);
  assert(
    /Left Click \+ Shift/.test(shortcutUi.afterReset.convert) &&
      shortcutUi.afterReset.download === 'Ctrl+Shift+V',
    `زر الافتراضي رجّع الاختصارات (${JSON.stringify(shortcutUi.afterReset)})`
  );

  // اختصار X1 + Shift جاي من خطّاف الماوس (المين) — نفس مسار أزرار X1/X2 الحقيقية
  await win.webContents.executeJavaScript(`document.getElementById('convertChange').click(); true`);
  await sleep(80);
  win.webContents.send('settings:capture-mouse', {
    button: 3,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    metaKey: false,
  });
  await sleep(150);
  // زر X1 الحقيقي بيرفع إصبعه (mouseup) بعد ضغطة الخطّاف — نحاكيها عشان كتم النقرة ينفك
  await win.webContents.executeJavaScript(`(() => {
    window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(80);
  const x1Shift = await win.webContents.executeJavaScript(`(() => ({
    text: document.getElementById('shortcutConvert').textContent,
    recording: document.getElementById('shortcutConvert').classList.contains('recording'),
  }))()`);
  assert(
    /X1/.test(x1Shift.text) && /Shift/.test(x1Shift.text) && !x1Shift.recording,
    `تسجيل X1 + Shift من الخطّاف: ${x1Shift.text}`
  );

  /* ------------------------- ترتيب صيغ الدولاب ومعاينة العين (سحب وإفلات) ------------------------- */
  const orderUi = await win.webContents.executeJavaScript(`(async () => {
    const ids = () => [...document.querySelectorAll('#grid .fmt')].map((el) => el.dataset.id);
    const wheelIds = () => [...document.querySelectorAll('.full-slice')].map((el) => el.dataset.id);
    const hasMoves = !!document.querySelector('[data-move]');
    const initial = ids();

    function dnd(sourceSelector, targetSelector) {
      const src = document.querySelector(sourceSelector);
      const dst = document.querySelector(targetSelector);
      if (!src || !dst) return false;
      const dt = new DataTransfer();
      dt.effectAllowed = 'move';
      dt.dropEffect = 'move';
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    }

    const movedByCard = dnd('.fmt[data-id="mp3"]', '.fmt[data-id="pdf"]');
    await new Promise((r) => setTimeout(r, 120));
    const afterCardDrag = ids();

    // فتح نافذة معاينة الدولاب الكامل من أيقونة العين
    document.getElementById('previewWheelBtn').click();
    await new Promise((r) => setTimeout(r, 120));
    const modal = document.getElementById('wheelPreviewModal');
    const modalOpen = !!(modal && !modal.hidden);
    const slicesAfterOpen = wheelIds();
    const allDraggable = [...document.querySelectorAll('.full-slice')].every((el) => el.draggable);

    // سحب من داخل الدولاب الكامل: ZIP قبل MP3
    const movedByWheel = dnd('.full-slice[data-id="zip"]', '.full-slice[data-id="mp3"]');
    await new Promise((r) => setTimeout(r, 120));
    const afterWheelDrag = ids();
    const afterWheelWheel = wheelIds();

    // إغلاق المعاينة بـ Esc
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
    const modalClosedByEsc = !!(modal && modal.hidden);

    document.getElementById('resetOrder').click();
    await new Promise((r) => setTimeout(r, 120));
    const afterResetOrder = ids();
    return {
      initial,
      hasMoves,
      movedByCard,
      afterCardDrag,
      modalOpen,
      slicesAfterOpen,
      allDraggable,
      movedByWheel,
      afterWheelDrag,
      afterWheelWheel,
      modalClosedByEsc,
      afterResetOrder,
    };
  })()`);
  assert(
    orderUi.initial.join(',') === 'pdf,docx,png,jpg,heic,dng,zip,rar,mp3,wav',
    `الترتيب الابتدائي للصيغ (${orderUi.initial.join(',')})`
  );
  assert(!orderUi.hasMoves, 'أزرار الأسهم القديمة انشالت');
  assert(orderUi.movedByCard && orderUi.afterCardDrag[0] === 'mp3', `سحب البطاقة غيّر الترتيب (${orderUi.afterCardDrag.slice(0,4).join(',')})`);
  assert(
    orderUi.modalOpen && orderUi.slicesAfterOpen.length === 4 && orderUi.allDraggable && orderUi.slicesAfterOpen[0] === 'mp3',
    `نافذة معاينة الدولاب الكامل فتحت وتبعت الترتيب (${orderUi.slicesAfterOpen.join(',')})`
  );
  assert(orderUi.movedByWheel && orderUi.afterWheelDrag[0] === 'zip' && orderUi.afterWheelDrag[1] === 'mp3', `سحب شريحة الدولاب الكامل غيّر الترتيب (${orderUi.afterWheelDrag.slice(0,5).join(',')})`);
  assert(orderUi.afterWheelWheel.join(',') === 'zip,mp3,pdf,png', `الدولاب الكامل تحدّث بعد سحبه (${orderUi.afterWheelWheel.join(',')})`);
  assert(orderUi.modalClosedByEsc, 'Esc سكّر نافذة المعاينة');
  assert(
    orderUi.afterResetOrder.join(',') === orderUi.initial.join(','),
    `زر «ترتيب افتراضي» رجّع الترتيب الأصلي (${orderUi.afterResetOrder.join(',')})`
  );

  // ننتظر انتهاء كتم نقرة التسجيل قبل التفاعل مع الواجهة من جديد
  await sleep(60);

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
  assert(!failed.saveDisabled && saved === null && closed === 0, `بعد الفشل بتقدر تجرّب من جديد (closed=${closed}, disabled=${failed.saveDisabled})`);
  failNext = false;

  await win.webContents.executeJavaScript(`document.getElementById('clearAll').click(); true`);
  await sleep(150);
  const cleared = await win.webContents.executeJavaScript(`(() => ({
    checked: document.querySelectorAll('input[data-id]:checked').length,
    error: document.getElementById('error').textContent,
    errorHidden: document.getElementById('error').hidden,
    hasCounter: !!document.getElementById('counter'),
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

  // نرتّب صيغة MP3 لفوق قبل الحفظ عشان نتأكد إن الترتيب بينحفظ مع الصيغ
  const finalOrder = await win.webContents.executeJavaScript(`(() => {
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
    return [...document.querySelectorAll('#grid .fmt')].map((el) => el.dataset.id);
  })()`);
  await sleep(250);
  assert(Array.isArray(reordered) && reordered[0] === 'mp3', `السحب حفظ الترتيب فوراً عبر IPC (${reordered && reordered.slice(0, 4).join(',')})`);

  const savePlace = await win.webContents.executeJavaScript(`(() => {
    const box = document.getElementById('saveMode');
    const rows = [...box.querySelectorAll('.fmt')];
    const look = (el) => ['backgroundColor', 'borderTopColor', 'borderRadius', 'height'].map((k) => getComputedStyle(el)[k]).join();
    const picked = () => rows.map((r) => r.querySelector('input').checked).join();
    const off = [...document.querySelectorAll('#grid .fmt')].find((r) => !r.querySelector('input').checked);
    const on = [...document.querySelectorAll('#grid .fmt')].find((r) => r.querySelector('input').checked);
    for (const r of [...rows, off, on]) r.style.transition = 'none';
    const before = picked();
    const sameLook = look(rows[0]) === look(on) && look(rows[1]) === look(off);
    rows[1].click();
    const tops = rows.map((r) => r.getBoundingClientRect());
    return { names: rows.map((r) => r.querySelector('.fmt-name').textContent), before, after: picked(), sameLook,
      oneRow: tops[0].top === tops[1].top && tops[0].left > tops[1].left,
      fits: rows.every((r) => r.scrollWidth <= r.clientWidth && r.querySelector('.fmt-name').getClientRects().length === 1),
      under: box.closest('.panel').previousElementSibling.contains(document.getElementById('grid')) };
  })()`);
  assert(savePlace.names.join() === 'نفس مكان الملف الأصلي,اسألني كل مرة' && savePlace.under && savePlace.oneRow && savePlace.fits && savePlace.sameLook, `مكان الحفظ: خيارين جنب بعض بشكل صفوف الصيغ (${JSON.stringify(savePlace)})`);
  assert(savePlace.before === 'true,false' && savePlace.after === 'false,true', `الافتراضي جنب الأصلي، وواحد منهم بس (${savePlace.before} ← ${savePlace.after})`);

  await win.webContents.executeJavaScript(`document.getElementById('save').click(); true`);
  await sleep(300);
  assert(saved && saved.saveMode === 'ask', `مكان الحفظ وصل مع ✓ (${saved && saved.saveMode})`);
  assert(saved && saved.formats && saved.formats.length === 9 && saved.formats.indexOf('rar') < 0, `الحفظ وصل: ${JSON.stringify(saved)}`);
  assert(saved && saved.formats.indexOf('pdf') >= 0 && saved.formats.indexOf('wav') >= 0, 'باقي الصيغ محفوظة');
  assert(
    saved && saved.formats.join(',') === finalOrder.filter((id) => id !== 'rar').join(','),
    `الصيغ انحفظت بترتيبها الجديد (${saved && saved.formats.join(',')})`
  );
  assert(
    saved && saved.order && saved.order.join(',') === finalOrder.join(','),
    `ترتيب كل الصيغ انحفظ (${saved && saved.order && saved.order.join(',')})`
  );
  assert(
    saved && saved.shortcuts && saved.shortcuts.convert === 'RightClick+Shift',
    `اختصار التحويل انحفظ: ${saved && JSON.stringify(saved.shortcuts)}`
  );
  assert(
    saved && saved.shortcuts && saved.shortcuts.download === 'Alt+V',
    `اختصار التنزيل انحفظ: ${saved && JSON.stringify(saved.shortcuts)}`
  );
  assert(closed === 1, `النافذة بتنسكّر بعد الحفظ (closed=${closed})`);
  assert(dirtyCalls[0] === true && dirtyCalls[dirtyCalls.length - 1] === false, `العملية الرئيسية بتعرف إذا في تغييرات ما انحفظت (${dirtyCalls})`);

  /* --------------- الفحص التلقائي عند الفتح + تحديث بنقرة وحدة --------------- */
  const openSettingsPage = async () => {
    const w = new BrowserWindow({
      width: 640, height: 760, show: false, frame: false,
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: false },
    });
    await w.loadFile(PAGE);
    await sleep(1000);
    return w;
  };

  const checksBeforeOpen = checkCalls;
  mockCheck = { ok: true, current: '0.3.0', latest: '0.3.10', available: true, notes: 'ملاحظات الإصدار الجديد' };
  const win2 = await openSettingsPage();
  const autoUi = await readPill(win2);
  const runsBeforeOpen = runCalls;
  assert(checkCalls === checksBeforeOpen + 1, `الفحص التلقائي اشتغل لحاله عند فتح الإعدادات (${checksBeforeOpen} → ${checkCalls})`);
  assert(autoUi.phase === 'available' && /0\.3\.10/.test(autoUi.label), `إصدار جديد (${JSON.stringify(autoUi)})`);
  await clickPill(win2);
  win2.webContents.send('update:status', { type: 'progress', percent: 0 });
  await sleep(120);
  await clickPill(win2);
  await sleep(120);
  assert(
    runCalls === runsBeforeOpen + 1 && checkCalls === checksBeforeOpen + 1 && (await readPill(win2)).phase === 'downloading',
    `ضغطة وحدة بتبلّش التحديث، والضغط خلاله ما بيعمل شي (${runCalls})`
  );
  win2.webContents.send('update:status', { type: 'error', message: 'فشل تجريبي' });
  await sleep(120);
  await clickPill(win2);
  await sleep(120);
  assert(runCalls === runsBeforeOpen + 2, 'الضغط بعد الفشل بيعيد التحديث');
  win2.destroy();

  // نسخة NoInstall: الكبسولة بتفتح صفحة التنزيل
  mockCheck = { ...mockCheck, mode: 'manual' };
  const win3 = await openSettingsPage();
  await clickPill(win3);
  await sleep(150);
  assert(pageCalls === 1 && runCalls === runsBeforeOpen + 2, 'NoInstall بتفتح الصفحة بس');
  win3.destroy();

  // إعادة فتح الإعدادات والتنزيل شغّال: بتعرض حالته بدون ما تبلّش تنزيل تاني
  mockCheck = { ...mockCheck, mode: 'installed', running: { type: 'progress', percent: 31 } };
  const win4 = await openSettingsPage();
  const joined = await readPill(win4);
  assert(joined.phase === 'downloading' && /31%/.test(joined.title) && runCalls === runsBeforeOpen + 2, `إعادة الفتح خلال التنزيل (${JSON.stringify(joined)})`);
  win4.destroy();

  // فشل الفحص نفسه: الضغط بيعيد المحاولة
  mockCheck = { ok: false, error: 'ما في إنترنت' };
  const win5 = await openSettingsPage();
  const offline = await readPill(win5);
  await clickPill(win5);
  await sleep(150);
  assert(offline.phase === 'error' && /ما في إنترنت/.test(offline.title) && runCalls === runsBeforeOpen + 3, 'فشل الفحص وإعادته من الكبسولة');
  win5.destroy();

  // بعد التحديث: التغييرات اللي ما انحفظت بترجع، وبتضل غير محفوظة
  mockCheck = { ok: true, current: '0.3.0', latest: '0.3.0', available: false };
  draft = { enabled: ['pdf', 'wav', 'مش-صيغة'], shortcuts: { convert: 'Alt+K', download: 'Alt+V' }, saveMode: 'ask' };
  const savedBefore = saved;
  const restored = await openSettingsPage();
  const shown = await restored.webContents.executeJavaScript(`({
    checked: [...document.querySelectorAll('input[data-id]')].filter((i) => i.checked).map((i) => i.dataset.id).sort().join(),
    convert: document.getElementById('shortcutConvert').textContent,
  })`);
  assert(
    shown.checked === 'pdf,wav' && /K/.test(shown.convert) && saved === savedBefore &&
      JSON.stringify(sentDraft) === JSON.stringify({ enabled: ['pdf', 'wav'], shortcuts: draft.shortcuts, saveMode: 'ask' }),
    `التغييرات غير المحفوظة رجعت بعد التحديث بدون ما تنحفظ (${JSON.stringify([shown, sentDraft])})`
  );
  draft = null;
  restored.destroy();

  /* ------------------------------ الاستخدام اليومي ----------------------------- */
  mockCheck = { ok: true, current: '0.3.0', latest: '0.3.0', available: false };
  const win6 = await openSettingsPage();
  const limitsOf = (rank, label, convert, download, extra) => ({
    enabled: true, available: true, rank, label, resetText: 'بيتجدد الساعة 12 منتصف الليل', canUpgrade: false,
    convert: usage('convert', ...convert), download: usage('download', ...download), ...extra,
  });
  const inUsage = (code) => win6.webContents.executeJavaScript(`(() => {
    const panel = document.getElementById('usagePanel');
    const rows = [...panel.querySelectorAll('.usage-row')];
    const dotsOf = (row) => [...row.querySelectorAll('.dot')];
    const states = () => rows.map((row) => dotsOf(row).map((d) => d.dataset.state).join(' '));
    const motion = () => panel.getAnimations({ subtree: true });
    ${code}
  })()`);
  const readUsage = () => inUsage(`
    const p = panel.getBoundingClientRect();
    return {
      rank: document.getElementById('usageRank').offsetWidth > 0 ? document.getElementById('usageRank').textContent : null,
      reset: document.getElementById('usageReset').textContent,
      upgrade: document.getElementById('upgradeBtn').offsetWidth > 0,
      states: states(),
      labels: rows.map((row) => row.getAttribute('aria-label')),
      sameTips: rows.every((row) => row.title === row.getAttribute('aria-label')),
      values: rows.map((row) => row.querySelector('.usage-value').textContent),
      notes: rows.map((row) => row.querySelector('.usage-note').offsetWidth > 0),
      infinity: panel.querySelectorAll('.infinity').length,
      fits: [...panel.querySelectorAll('span, button, .usage-row')].filter((e) => e.offsetWidth).every((e) => {
        const r = e.getBoundingClientRect();
        return r.left >= p.left && r.right <= p.right && (e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).display === 'inline');
      }),
      oneLine: panel.querySelector('.panel-top').offsetHeight <= 32,
    };`);
  const setLimits = (view) => {
    limitsView = view;
    win6.webContents.send('limits:changed');
  };
  const showUsage = async (view) => {
    setLimits(view);
    await sleep(500);
    return readUsage();
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const off = await readUsage();
  assert(off.rank === null && off.reset === '' && !off.upgrade && off.infinity === 2 && same(off.states, ['ready', 'ready']) && same(off.values, ['', '']),
    `الحدود مطفية: نقطة و∞ بلا شارة رتبة (${JSON.stringify(off)})`);

  win6.setSize(560, 480);
  win6.showInactive(); // الحركة ما بتمشي بنافذة ما انعرضت
  const u1 = await showUsage(limitsOf('member', 'عضو', [2, 2], [1, 1]));
  assert(u1.infinity === 0 && u1.rank === 'عضو' && /منتصف الليل/.test(u1.reset) && !u1.upgrade && same(u1.states, ['ready ready', 'ready']) &&
    same(u1.labels, ['باقي 2 من تحويلين اليوم', 'باقي 1 من تحميل واحد اليوم']) && u1.sameTips && u1.fits && u1.oneLine,
    `العضو: نقطتين ونقطة، على نافذة صغيرة (${JSON.stringify(u1)})`);

  const u2 = await showUsage(limitsOf('supporter', 'داعم', [5, 3], [3, 3]));
  assert(same(u2.states, ['ready ready ready spent spent', 'ready ready ready']) && u2.labels[0] === 'باقي 3 من 5 تحويلات اليوم' && same(u2.notes, [false, false]),
    `الداعم استعمل تحويلين (${JSON.stringify(u2)})`);

  const shape = await inUsage(`
    const shortcut = document.querySelector('.shortcut-row');
    const look = (e) => { const s = getComputedStyle(e); return [e.offsetHeight, s.borderTopWidth, s.borderTopColor, s.borderRadius, s.backgroundColor].join(); };
    const rects = rows.map((row) => dotsOf(row).map((d) => d.getBoundingClientRect()));
    const near = (a, b) => Math.abs(a - b) < 0.6;
    // تباين إطار النقطة المطفية مع خلفية الصف (WCAG)
    const rgb = (color) => color.match(/[\\d.]+/g).map(Number);
    const [cr, cg, cb, alpha = 1] = rgb(getComputedStyle(rows[0]).backgroundColor);
    const base = rgb(getComputedStyle(panel).backgroundColor);
    const back = [cr, cg, cb].map((v, i) => v * alpha + base[i] * (1 - alpha));
    const lum = (color) => color.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ring = lum(rgb(getComputedStyle(panel.querySelector('[data-state="spent"]')).borderTopColor));
    return {
      sameRows: rows.every((row) => look(row) === look(shortcut)),
      stacked: rows[1].getBoundingClientRect().top > rows[0].getBoundingClientRect().bottom,
      sameNames: rows.map((r) => r.querySelector('.usage-name').textContent).join() === [...document.querySelectorAll('.shortcut-name')].map((n) => n.textContent).join(),
      size: rects.flat().every((r) => near(r.width, 12) && near(r.height, 12)),
      gap: rects.every((list) => list.slice(1).every((r, i) => near(list[i].left - r.right, 10))),
      sameStart: near(rects[0][0].right, rects[1][0].right),
      nameOnRight: rows.every((row, i) => row.querySelector('.usage-name').getBoundingClientRect().left > rects[i][0].right),
      dotsOnLeft: rects[0][4].left - rows[0].getBoundingClientRect().left < 20,
      contrast: Math.round(((ring + 0.05) / (lum(back) + 0.05)) * 10) / 10,
      oldLook: panel.querySelectorAll('[role="progressbar"], .grid').length,
    };`);
  assert(shape.sameRows && shape.stacked && shape.sameNames && shape.oldLook === 0, `صفين بشكل صفوف الاختصارات وأسمائها (${JSON.stringify(shape)})`);
  assert(shape.size && shape.gap && shape.sameStart && shape.nameOnRight && shape.dotsOnLeft, 'النقاط 12px وبينها 10px، بنفس الخط، والمضيئة جهة الاسم');
  assert(shape.contrast >= 3, `النقطة المطفية واضحة على الخلفية (${shape.contrast}:1)`);

  const glow = await inUsage(`
    const timing = (d) => motion().filter((a) => a.effect.target === d.firstElementChild).map((a) => ({ name: a.animationName, ...a.effect.getTiming() }));
    const list = dotsOf(rows[0]).map(timing);
    return { cycle: list.slice(0, 3).map((t) => t.length === 1 && t[0].name === 'glow' && t[0].duration), delays: list.slice(0, 3).map((t) => Math.round(t[0].delay)), spent: list[3].length + list[4].length };`);
  assert(same(glow.cycle, [2500, 2500, 2500]) && same(glow.delays, [-2500, -2300, -2100]) && glow.spent === 0,
    `التوهج 2.5 ثانية ومتتابع، والمستعملة بدون حركة (${JSON.stringify(glow)})`);

  // محجوزة ← مستعملة ← راجعة
  const held = await showUsage(limitsOf('supporter', 'داعم', [5, 2, 1], [3, 3]));
  const pulse = await inUsage(`return motion().filter((a) => a.animationName === 'pulse' && a.effect.target.parentElement === dotsOf(rows[0])[2]).length;`);
  assert(held.states[0] === 'ready ready held spent spent' && pulse === 1, `المحجوزة بتنبض لحالها (${held.states[0]})`);

  const watchDot = () => inUsage(`
    const dot = dotsOf(rows[0])[2];
    const light = dot.firstElementChild;
    return new Promise((resolve) => {
      new MutationObserver((_list, observer) => {
        observer.disconnect();
        const started = motion().filter((a) => a.id === 'change');
        const props = [...new Set(motion().flatMap((a) => a.effect.getKeyframes()).flatMap((k) => Object.keys(k)))].filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)).sort();
        const at = (t) => { for (const a of started) a.currentTime = t; return [light, null].map((e) => Math.round(100 * getComputedStyle(e || dot, e ? null : '::after').opacity)); };
        const frames = [0, 60, 250, 399].map(at);
        resolve({ durations: started.map((a) => a.effect.getTiming().duration), props, frames });
      }).observe(dot, { attributes: true });
    });`);
  const changeWhileWatching = async (view) => {
    const result = watchDot();
    await sleep(60);
    setLimits(view);
    return result;
  };
  const spend = await changeWhileWatching(limitsOf('supporter', 'داعم', [5, 2], [3, 3]));
  const [flash0, flashPeak, , flashEnd] = spend.frames;
  assert(same(spend.durations, [400, 400]) && flash0[1] === 0 && flashPeak[1] >= 90 && flashEnd[0] <= 1 && flashEnd[1] <= 1,
    `الاستعمال: ومضة وبعدها انطفاء خلال 400ms (${JSON.stringify(spend)})`);
  await sleep(500);
  const back = await changeWhileWatching(limitsOf('supporter', 'داعم', [5, 3], [3, 3]));
  const levels = back.frames.map(([light]) => light);
  assert(same(back.durations, [400]) && levels[0] === 0 && levels[1] > 0 && levels[1] < levels[2] && levels[3] >= 99 && back.frames.every(([, flash]) => flash === 0),
    `رجوع المحاولة: بتضوي بنعومة وبدون ومضة (${JSON.stringify(back)})`);
  assert(same([...new Set([...spend.props, ...back.props])].sort(), ['opacity', 'transform']), `الحركة opacity و transform بس (${spend.props})`);
  await sleep(500);
  // التأخير بين نقطتين 200ms، فالفرق المسموح أقل منه، حتى على جهاز بطيء
  const drift = await inUsage(`const times = motion().filter((a) => a.animationName === 'glow').map((a) => a.currentTime); return { spread: Math.round(Math.max(...times) - Math.min(...times)), time: Math.round(Math.max(...times)) };`);
  assert(drift.time > 1000 && drift.spread < 150, `اللمعان ضل متتابع بعد رجوع نقطة (${JSON.stringify(drift)})`);

  // النافذة مخفية، وتقليل الحركة
  const running = () => inUsage(`return { hidden: document.hidden, running: motion().filter((a) => a.playState === 'running').length };`);
  win6.hide();
  await sleep(400);
  const whileHidden = await running();
  setLimits(limitsOf('supporter', 'داعم', [5, 1], [3, 3]));
  await sleep(100);
  const changedHidden = await running();
  win6.showInactive();
  await sleep(400);
  const shownAgain = await running();
  assert(whileHidden.hidden && whileHidden.running === 0 && changedHidden.running === 0 && shownAgain.running > 0,
    `الحركة بتوقف والنافذة مخفية وبترجع بعدها (${JSON.stringify([whileHidden, changedHidden, shownAgain])})`);
  win6.webContents.debugger.attach('1.3');
  await win6.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const calm = await showUsage(limitsOf('supporter', 'داعم', [5, 2, 1], [3, 0]));
  const calmMotion = await inUsage('return motion().length;');
  win6.webContents.debugger.detach();
  assert(calm.states[0] === 'ready ready held spent spent' && calmMotion === 0, 'تقليل الحركة من ويندوز: ولا حركة، والحالات بتضل صح');

  // الحالات الخاصة
  const u3 = await showUsage(limitsOf('member', 'عضو', [2, 0], [1, 0]));
  assert(same(u3.states, ['spent spent', 'spent']) && same(u3.notes, [true, true]) && u3.labels[0] === 'باقي 0 من تحويلين اليوم' && (await running()).running === 0,
    `الرصيد خلص: كله مطفي مع نص (${JSON.stringify(u3)})`);
  const u4 = await showUsage(limitsOf('member', 'عضو', [2, 0, 1], [1, 0]));
  assert(same(u4.notes, [false, true]), 'آخر محاولة لسا شغّالة: ما بينكتب إن الرصيد خلص');
  const u5 = await showUsage(limitsOf('member', 'عضو', [2, 1], [1, 0], { canUpgrade: true }));
  await win6.webContents.executeJavaScript(`document.getElementById('upgradeBtn').click(); true`);
  await sleep(100);
  assert(u5.upgrade && u5.fits && u5.oneLine && upgradeCalls === 1, `زر الترقية بيظهر لما يكون في رابط (${JSON.stringify(u5)})`);
  const u6 = await showUsage(limitsOf('dev', 'مطور', [null, null], [null, null], { resetText: '' }));
  assert(u6.rank === 'مطور' && same(u6.values, ['', '']) && u6.infinity === 2 && same(u6.states, ['ready', 'ready']) && u6.reset === '' && u6.fits && u6.oneLine &&
    same(u6.labels, ['تحويلات غير محدودة', 'تحميلات غير محدودة']) && u6.sameTips && (await running()).running === 2,
    `المطور: نقطة مضيئة بتنبض وجنبها ∞ بكل صف، وبلا نص (${JSON.stringify(u6)})`);
  const free = await inUsage(`return rows.map((row) => {
    const [dot, sign] = [...row.querySelector('.usage-value').children];
    const [d, s] = [dot, sign].map((e) => e.getBoundingClientRect());
    const fill = (e, pseudo) => getComputedStyle(e, pseudo).backgroundImage;
    return {
      size: [d.width, d.height, s.width, s.height].map(Math.round).join(), sameLine: Math.abs((d.top + d.bottom) - (s.top + s.bottom)) < 1.2,
      gap: Math.round(d.left - s.right), sameColor: fill(sign) === fill(dot.querySelector('i')) && /gradient/.test(fill(sign)),
      dotX: Math.round(d.left), nameOnRight: row.querySelector('.usage-name').getBoundingClientRect().left > d.right,
    };
  });`);
  assert(free.every((r) => r.size === '12,12,32,16' && r.sameLine && r.gap === 10 && r.sameColor && r.nameOnRight) && free[0].dotX === free[1].dotX,
    `النقطة 12px و∞ بنفس اللون وعلى نفس الخط (${JSON.stringify(free)})`);
  const afterJob = async (succeeded) => {
    const flashes = inUsage(`return new Promise((resolve) => {
      const seen = [0, 0];
      const count = () => motion().filter((a) => a.id === 'change' && a.effect.pseudoElement === '::after').forEach((a) => { const i = rows.indexOf(a.effect.target.closest('.usage-row')); seen[i] = Math.max(seen[i], 1); });
      const timer = setInterval(count, 20);
      setTimeout(() => { clearInterval(timer); resolve({ seen, states: states() }); }, 700);
    });`);
    await sleep(60);
    win6.webContents.send('limits:changed', succeeded);
    return flashes;
  };
  const jobs = [await afterJob('convert'), await afterJob('download'), await afterJob(null)];
  assert(same(jobs.map((r) => r.seen), [[1, 0], [0, 1], [0, 0]]) && jobs.every((r) => same(r.states, ['ready', 'ready'])),
    `غير المحدود: نقطة العملية الناجحة بس بتومض، وما بتنطفي (${JSON.stringify(jobs)})`);
  const u6b = await showUsage(limitsOf('member', 'عضو', [2, 2], [1, 1]));
  assert(u6b.infinity === 0 && same(u6b.states, ['ready ready', 'ready']), `من مطور لعضو والنافذة مفتوحة: ∞ بتختفي (${JSON.stringify(u6b)})`);
  const u7 = await showUsage(limitsOf('supporter', 'داعم', [10, 0], [11, 7]));
  assert(u7.states[0].split(' ').length === 10 && u7.notes[0] && same(u7.states.slice(1), ['']) && u7.values[1] === '7 / 11' && u7.fits,
    `لحد 10 نقاط، وأكتر من 10 رقم (${JSON.stringify(u7)})`);
  const u8 = await showUsage({ enabled: true, available: false, rank: 'member', label: 'عضو', resetText: '', canUpgrade: false });
  assert(same(u8.values, ['غير متاح', 'غير متاح']) && same(u8.states, ['', '']) && u8.fits, `الرصيد غير متاح (${JSON.stringify(u8)})`);
  win6.destroy();

  console.log(failures === 0 ? '\nالإعدادات سليمة' : `\n${failures} مشكلة`);
  app.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('SETTINGS SMOKE FAIL', e);
  app.exit(1);
});
