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
    family: 'Thmanyah Sans',
    fallback: '"Segoe UI", "Tahoma", "Arial", sans-serif',
    stack: '"Thmanyah Sans", "Segoe UI", "Tahoma", "Arial", sans-serif',
    available: true,
    source: 'bundled',
    custom: false,
    files: [],
  }));
  ipcMain.handle('settings:get', () => ({
    formats,
    enabled: ['pdf', 'png', 'zip', 'mp3'],
  }));
  ipcMain.handle('settings:save', (_e, payload) => {
    if (failNext) return { ok: false, error: 'تعذّر الحفظ للتجربة' };
    saved = Array.isArray(payload)
      ? { formats: payload, order: null, shortcuts: null }
      : {
          formats: payload.formats,
          order: payload.order || null,
          shortcuts: payload.shortcuts || null,
        };
    return { ok: true, enabled: saved.formats, order: saved.order, shortcuts: saved.shortcuts };
  });
  ipcMain.handle('settings:reorder', (_e, order) => {
    reordered = Array.isArray(order) ? order.slice() : null;
    return { ok: true, order: reordered };
  });
  ipcMain.on('settings:close', () => { closed += 1; });
  ipcMain.on('settings:window', (_e, action) => { windowActions.push(action); });
  let limitsView = { enabled: false };
  let upgradeCalls = 0;
  ipcMain.handle('limits:get', () => limitsView);
  ipcMain.on('limits:upgrade', () => { upgradeCalls += 1; });
  ipcMain.handle('update:current', () => '0.3.0');
  ipcMain.handle('update:check', () => {
    checkCalls += 1;
    return { ...mockCheck };
  });
  ipcMain.handle('update:run', () => { runCalls += 1; });
  ipcMain.on('settings:content-height', (_e, h) => { contentHeight = h; });
  let pageCalls = 0;
  ipcMain.on('update:open-page', () => { pageCalls += 1; });

  const win = new BrowserWindow({
    width: 640,
    height: 760,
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
      cards: document.querySelectorAll('.fmt').length,
      names: [...document.querySelectorAll('.fmt-name')].map((n) => n.textContent),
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
      refresh: (() => {
        const btn = document.getElementById('refresh');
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
        const [h1, pill, refresh, panel, badge, version] =
          ['h1', '#updatePill', '#refresh', '.panel', '.badge', '#appVersion'].map(box);
        return {
          toolsAtCardsEdge: Math.abs(refresh.left - panel.left) <= 1,
          titleAtRight: badge.right <= panel.right + 1 && panel.right - badge.right <= 1 && h1.right < badge.left,
          sameLine: Math.abs(mid(pill) - mid(h1)) <= 1 && Math.abs(mid(refresh) - mid(h1)) <= 1,
          noOverlap: refresh.right < pill.left && pill.right < h1.left,
          round: parseFloat(getComputedStyle(document.getElementById('refresh')).borderRadius) > 0,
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
          loaded700: !!(document.fonts && document.fonts.check('700 14px "Thmanyah Sans"', 'أبج')),
          loaded400: !!(document.fonts && document.fonts.check('400 12px "Thmanyah Sans"', 'أبج')),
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
          samePanelTopStyle: tops.length === 2 && tops[0].offsetHeight === tops[1].offsetHeight,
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
    initial.refresh &&
      initial.refresh.tag === 'BUTTON' &&
      initial.refresh.text === '' &&
      initial.refresh.hasSvg &&
      !initial.refresh.inTitlebar &&
      initial.refresh.inHead &&
      initial.refresh.inHeadTools &&
      initial.refresh.width === initial.refresh.height &&
      initial.refresh.width === 36 &&
      initial.refresh.title.length > 0,
    `زر التحديث أيقونة دائرية داخل الترويسة الداخلية تحت الشريط (${JSON.stringify(initial.refresh)})`
  );
  assert(
    Object.entries(initial.innerHead).every(([k, v]) => (k === 'pillTag' ? v === 'BUTTON' : v === true)),
    `زر الفحص والكبسولة على حافة البطاقات اليسرى وعلى خط العنوان (${JSON.stringify(initial.innerHead)})`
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
    /Thmanyah Sans/.test(initial.font.family) && initial.font.loaded400 && initial.font.loaded700,
    `خط ثمانية مطبّق فعلياً على الواجهة (${initial.font.family})`
  );

  assert(
    initial.geometry.panelCount === 2 &&
      initial.geometry.noUpdatePanel &&
      initial.geometry.samePanelRadius &&
      initial.geometry.samePanelBounds &&
      initial.geometry.panelRadius === '16px',
    `اللوحتان بهندسة موحّدة ولوحة التحديث القديمة انحذفت (${JSON.stringify(initial.geometry)})`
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
  assert(contentHeight > 560 && contentHeight < 740, `الواجهة بعتت ارتفاع محتواها للنافذة (${contentHeight})`);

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
    const last = [...document.querySelectorAll('.shortcut-row')].pop().getBoundingClientRect();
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
  win.setSize(640, 760);
  await sleep(250);

  /* ------------------------------ كبسولة التحديث ----------------------------- */
  const readPill = (w) => w.webContents.executeJavaScript(`(() => {
    const pill = document.getElementById('updatePill');
    const dot = document.querySelector('.pill-dot');
    const x = (el) => Math.round(el.getBoundingClientRect().left * 10) / 10;
    return {
      phase: pill.dataset.phase,
      text: document.getElementById('updateText').textContent,
      clickable: pill.getAttribute('aria-disabled') === 'false',
      title: pill.title,
      status: document.getElementById('updateStatus').textContent,
      dot: getComputedStyle(dot).backgroundColor,
      glow: getComputedStyle(dot).boxShadow !== 'none',
      pulse: getComputedStyle(dot).animationName === 'pulse',
      progress: pill.style.getPropertyValue('--progress'),
      place: [pill, dot, document.getElementById('appVersion'), document.getElementById('refresh'), document.querySelector('h1')].map(x).join(','),
      fits: pill.scrollWidth <= pill.clientWidth + 1 && pill.getBoundingClientRect().right < document.querySelector('h1').getBoundingClientRect().left,
    };
  })()`);
  const clickPill = (w) => w.webContents.executeJavaScript(`document.getElementById('updatePill').click(); true`);
  const checksBefore = checkCalls;
  await win.webContents.executeJavaScript(`document.getElementById('refresh').click(); true`);
  const place = (await readPill(win)).place;
  await sleep(250);
  assert(checkCalls === checksBefore + 1, 'زر الفحص بيفحص التحديثات');

  const GREEN = 'rgb(74, 222, 128)';
  const RED = 'rgb(248, 113, 113)';
  const STATES = [
    [{ type: 'latest', current: '0.3.0' }, 'latest', 'محدّث', false, (p) => p.dot === GREEN],
    [{ type: 'available', latest: '0.3.10' }, 'available', 'تحديث إلى v0.3.10', true, (p) => p.glow],
    [{ type: 'available', latest: '0.3.10', mode: 'manual' }, 'manual', 'تنزيل v0.3.10', true, (p) => p.glow],
    [{ type: 'progress', percent: 54.4 }, 'downloading', 'جارٍ التنزيل 54%', false, (p) => p.progress === '0.54'],
    [{ type: 'progress', percent: 100 }, 'downloading', 'جارٍ التنزيل 100%', false, (p) => p.progress === '1'],
    [{ type: 'waiting' }, 'waiting', 'بانتظار انتهاء العملية', false, (p) => p.pulse],
    [{ type: 'installing' }, 'installing', 'جارٍ التثبيت', false, (p) => p.pulse],
    [{ type: 'error', message: 'فشل تجريبي' }, 'error', 'تعذّر التحديث، أعد المحاولة', true, (p) => p.dot === RED && p.title === 'فشل تجريبي'],
  ];
  for (const [message, phase, text, clickable, extra] of STATES) {
    win.webContents.send('update:status', message);
    await sleep(200);
    const p = await readPill(win);
    assert(
      p.phase === phase && p.text === text && p.clickable === clickable && p.place === place && p.fits && extra(p),
      `حالة الكبسولة ${phase}: ${JSON.stringify(p)}`
    );
  }
  win.webContents.send('update:status', { type: 'latest', current: '0.3.0' });
  await sleep(100);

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
    const ids = () => [...document.querySelectorAll('.fmt')].map((el) => el.dataset.id);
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
    return [...document.querySelectorAll('.fmt')].map((el) => el.dataset.id);
  })()`);
  await sleep(250);
  assert(Array.isArray(reordered) && reordered[0] === 'mp3', `السحب حفظ الترتيب فوراً عبر IPC (${reordered && reordered.slice(0, 4).join(',')})`);

  await win.webContents.executeJavaScript(`document.getElementById('save').click(); true`);
  await sleep(300);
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
  assert(checkCalls === checksBeforeOpen + 1, `الفحص التلقائي اشتغل لحاله عند فتح الإعدادات (${checksBeforeOpen} → ${checkCalls})`);
  assert(
    autoUi.phase === 'available' && /ملاحظات الإصدار الجديد/.test(autoUi.title) && /0\.3\.10/.test(autoUi.status),
    `إصدار جديد مع ملاحظاته كتلميح (${JSON.stringify(autoUi)})`
  );
  await win2.webContents.executeJavaScript(`(() => {
    const pill = document.getElementById('updatePill');
    pill.click(); pill.click(); document.getElementById('refresh').click();
  })()`);
  await sleep(200);
  assert(
    runCalls === 1 && checkCalls === checksBeforeOpen + 1 && (await readPill(win2)).phase === 'downloading',
    `ضغطة وحدة بتبدّل للتنزيل، والضغط المكرر ممنوع (${runCalls})`
  );
  win2.webContents.send('update:status', { type: 'error', message: 'فشل تجريبي' });
  await sleep(120);
  await clickPill(win2);
  await sleep(120);
  assert(runCalls === 2, 'الضغط بعد الفشل بيعيد التحديث');
  win2.destroy();

  // نسخة NoInstall: الكبسولة بتفتح صفحة التنزيل
  mockCheck = { ...mockCheck, mode: 'manual' };
  const win3 = await openSettingsPage();
  await clickPill(win3);
  await sleep(150);
  assert(pageCalls === 1 && runCalls === 2, 'NoInstall بتفتح الصفحة بس');
  win3.destroy();

  // إعادة فتح الإعدادات والتنزيل شغّال: بتعرض نسبته بدون ما تبلّش تنزيل تاني
  mockCheck = { ...mockCheck, mode: 'installed', running: { type: 'progress', percent: 31 } };
  const win4 = await openSettingsPage();
  const joined = await readPill(win4);
  assert(joined.text === 'جارٍ التنزيل 31%' && runCalls === 2, `إعادة الفتح خلال التنزيل (${JSON.stringify(joined)})`);
  win4.destroy();

  // فشل الفحص نفسه: الضغط بيعيد الفحص
  mockCheck = { ok: false, error: 'ما في إنترنت' };
  const win5 = await openSettingsPage();
  const offline = await readPill(win5);
  const checksOffline = checkCalls;
  await clickPill(win5);
  await sleep(150);
  assert(offline.phase === 'error' && offline.title === 'ما في إنترنت' && checkCalls === checksOffline + 1 && runCalls === 2, 'فشل الفحص وإعادته من الكبسولة');
  win5.destroy();

  /* ------------------------------ الاستخدام اليومي ----------------------------- */
  mockCheck = { ok: true, current: '0.3.0', latest: '0.3.0', available: false };
  const win6 = await openSettingsPage();
  const readUsage = () => win6.webContents.executeJavaScript(`(() => {
    const panel = document.getElementById('usagePanel');
    const box = (id) => {
      const el = document.getElementById(id);
      const bar = el.querySelector('.usage-bar');
      return [el.querySelector('.usage-left').textContent, parseInt(bar.firstElementChild.style.width, 10)].join('|');
    };
    const inner = [...panel.querySelectorAll('span, button, .usage')].filter((e) => e.offsetWidth);
    const p = panel.getBoundingClientRect();
    return {
      hidden: panel.offsetHeight === 0,
      rank: document.getElementById('usageRank').textContent,
      reset: document.getElementById('usageReset').textContent,
      upgrade: document.getElementById('upgradeBtn').offsetWidth > 0,
      convert: box('usageConvert'),
      download: box('usageDownload'),
      fits: inner.every((e) => { const r = e.getBoundingClientRect(); return r.left >= p.left && r.right <= p.right && e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).display === 'inline'; }),
      oneLine: panel.querySelector('.panel-top').offsetHeight <= 32,
    };
  })()`);
  const showUsage = async (view) => {
    limitsView = view;
    win6.webContents.send('limits:changed');
    await sleep(450);
    return readUsage();
  };
  assert((await readUsage()).hidden, 'الحدود مطفية: بطاقة الاستخدام مخفية');
  const resetText = 'بيتجدد الساعة 12 منتصف الليل';
  const member = { enabled: true, available: true, rank: 'member', label: 'عضو', convert: { limit: 2, remaining: 1 }, download: { limit: 1, remaining: 0 }, resetText, canUpgrade: false };
  win6.setSize(560, 480);
  const u1 = await showUsage(member);
  assert(!u1.hidden && u1.rank === 'عضو' && u1.convert === 'باقي 1 من 2|50' && u1.download === 'باقي 0 من 1|0' && u1.reset === resetText && !u1.upgrade && u1.fits && u1.oneLine,
    `بطاقة العضو على نافذة صغيرة (${JSON.stringify(u1)})`);
  const u2 = await showUsage({ ...member, canUpgrade: true });
  await win6.webContents.executeJavaScript(`document.getElementById('upgradeBtn').click(); true`);
  await sleep(100);
  assert(u2.upgrade && u2.fits && u2.oneLine && upgradeCalls === 1, `زر الترقية بيظهر لما يكون في رابط (${JSON.stringify(u2)})`);
  const u3 = await showUsage({ ...member, rank: 'dev', label: 'مطور', convert: { limit: null, remaining: null }, download: { limit: null, remaining: null } });
  assert(u3.convert === 'غير محدود|100' && u3.download === 'غير محدود|100' && u3.reset === '', `المطور غير محدود (${JSON.stringify(u3)})`);
  const u4 = await showUsage({ enabled: true, available: false, rank: 'member', label: 'عضو', resetText: '', canUpgrade: false });
  assert(u4.convert === 'غير متاح|0' && u4.fits, `الرصيد غير متاح (${JSON.stringify(u4)})`);
  win6.destroy();

  console.log(failures === 0 ? '\nالإعدادات سليمة' : `\n${failures} مشكلة`);
  app.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('SETTINGS SMOKE FAIL', e);
  app.exit(1);
});
