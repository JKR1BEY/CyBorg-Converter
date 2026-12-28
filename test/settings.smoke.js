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
  let downloadCalls = 0;
  let installCalls = 0;
  let mockCheck = {
    ok: true,
    current: '0.3.0',
    latest: '0.3.0',
    available: false,
    notes: '',
  };
  let mockDownload = { ok: true };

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
  ipcMain.handle('update:current', () => '0.3.0');
  ipcMain.handle('update:check', () => {
    checkCalls += 1;
    return { ...mockCheck };
  });
  ipcMain.handle('update:download', (event) => {
    downloadCalls += 1;
    if (event && event.sender && !event.sender.isDestroyed()) {
      event.sender.send('update:status', {
        type: 'progress',
        percent: 54,
        transferred: 540,
        total: 1000,
        bytesPerSecond: 1000,
      });
    }
    return { ...mockDownload };
  });
  ipcMain.on('update:install', () => { installCalls += 1; });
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
    const updateBtn = document.getElementById('updateBtn');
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
          inTitlebarLeft: !!btn.closest('.titlebar-left'),
          inHead: !!btn.closest('.head'),
          inHeadTools: !!btn.closest('.head-tools'),
          beforePill: !!(btn.nextElementSibling && btn.nextElementSibling.id === 'updatePill'),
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
      versionNextToUpdate: !!(version && updateBtn && version.parentElement === updateBtn.parentElement),
      updateBtnText: updateBtn.textContent,
      innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
      footerBottom: Math.round(document.querySelector('.foot').getBoundingClientRect().bottom),
      titlebar: (() => {
        const tb = document.getElementById('titlebar');
        if (!tb) return null;
        const r = tb.getBoundingClientRect();
        const btn = document.getElementById('winClose');
        const br = btn ? btn.getBoundingClientRect() : null;
        const left = tb.querySelector('.titlebar-left');
        const brand = tb.querySelector('.titlebar-brand');
        const controls = tb.querySelector('.titlebar-controls');
        const brandRect = brand ? brand.getBoundingClientRect() : null;
        const controlsRect = controls ? controls.getBoundingClientRect() : null;
        const noDrag = (el) => (el ? (getComputedStyle(el).webkitAppRegion || getComputedStyle(el).getPropertyValue('-webkit-app-region')) : '');
        return {
          top: Math.round(r.top),
          height: Math.round(r.height),
          width: Math.round(r.width),
          title: tb.querySelector('.titlebar-name') ? tb.querySelector('.titlebar-name').textContent : '',
          c2: tb.querySelector('.titlebar-c2') ? tb.querySelector('.titlebar-c2').textContent : '',
          logo: tb.querySelector('.titlebar-logo') ? getComputedStyle(tb.querySelector('.titlebar-logo')).backgroundImage.indexOf('logo.png') >= 0 : false,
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
          left: {
            hasLeft: !!left,
            brandVisible: !!(brandRect && brandRect.width > 40 && brandRect.height > 8),
            brandNoOverlap: !!(brandRect && controlsRect && brandRect.right <= controlsRect.left + 1),
            leftNoOverflow: !!(left && left.scrollWidth <= left.clientWidth + 1),
          },
        };
      })(),
      innerHead: (() => {
        const tb = document.getElementById('titlebar');
        const head = document.querySelector('.head');
        const tools = document.getElementById('headTools');
        const brand = tb ? tb.querySelector('.titlebar-brand') : null;
        const refresh = document.getElementById('refresh');
        const pill = document.getElementById('updatePill');
        const version = document.getElementById('appVersion');
        const updateButton = document.getElementById('updateBtn');
        if (!head || !tools || !refresh || !pill) return null;
        const tr = tb ? tb.getBoundingClientRect() : null;
        const hr = head.getBoundingClientRect();
        const wr = tools.getBoundingClientRect();
        const rr = refresh.getBoundingClientRect();
        const pr = pill.getBoundingClientRect();
        const vr = version ? version.getBoundingClientRect() : null;
        const ur = updateButton ? updateButton.getBoundingClientRect() : null;
        const inside = (a, b) => !!(a && b && a.left >= b.left - 1 && a.right <= b.right + 1 &&
          a.top >= b.top - 1 && a.bottom <= b.bottom + 1);
        const noDrag = (el) => (el ? (getComputedStyle(el).webkitAppRegion || getComputedStyle(el).getPropertyValue('-webkit-app-region')) : '');
        return {
          hasHead: true,
          hasTools: true,
          toolsInHead: !!tools.closest('.head') && inside(wr, hr),
          toolsBelowTitlebar: !!(tr && wr.top >= tr.bottom - 1),
          refreshInsideTools: !!(tools.contains(refresh) && inside(rr, wr)),
          pillInsideTools: !!(tools.contains(pill) && inside(pr, wr)),
          refreshInsideHead: inside(rr, hr),
          pillInsideHead: inside(pr, hr),
          refreshBeforePill: rr.right <= pr.left + 1,
          refreshNotInTitlebar: !refresh.closest('.titlebar'),
          pillNotInTitlebar: !pill.closest('.titlebar'),
          refreshNoDrag: noDrag(refresh) !== 'drag',
          pillNoDrag: noDrag(pill) !== 'drag',
          refreshRound: parseFloat(getComputedStyle(refresh).borderRadius) >= rr.width / 2 - 1,
          pillContainsVersion: !!(vr && inside(vr, pr)),
          pillContainsButton: !!(ur && inside(ur, pr)),
          pillHeight: Math.round(pr.height),
          headNoOverflow: hr.left >= -1 && hr.right <= innerWidth + 1 && wr.right <= hr.right + 1,
          brandStillInTitlebar: !!(brand && brand.closest('.titlebar-left')),
          brandNotInTools: !tools.contains(brand),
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
        const panels = [...document.querySelectorAll('.panel')];
        const rect = (sel) => {
          const el = document.querySelector(sel);
          return el ? el.getBoundingClientRect() : null;
        };
        const fmt = document.querySelector('.fmt:not(:has(input:checked))') || document.querySelector('.fmt');
        const row = document.querySelector('.shortcut-row');
        const foot = rect('.foot');
        const quick = rect('.quick');
        const actions = rect('.actions');
        const tops = [...document.querySelectorAll('.panel-top')];
        const panelRects = panels.map((p) => p.getBoundingClientRect());
        const bw = (el) => parseFloat(getComputedStyle(el).borderTopWidth) || 0;
        const topBw = (el) => parseFloat(getComputedStyle(el).borderBottomWidth) || 0;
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
          panelTopBorder: tops[0] ? topBw(tops[0]) : 0,
          samePanelTopStyle: tops.length === 2 && tops.every((t) => Math.abs(topBw(t) - topBw(tops[0])) < 0.05 && topBw(t) > 0.4),
          noUpdatePanel: !document.querySelector('.update-panel'),
          footAligned: !!(foot && quick && actions &&
            Math.abs(quick.right - foot.right) <= 3 && Math.abs(actions.left - foot.left) <= 3 &&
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
  assert(
    initial.titlebar && /الإعدادات — محوّل الملفات/.test(initial.titlebar.title),
    `عنوان RTL داخل الشريط: ${initial.titlebar && initial.titlebar.title}`
  );
  assert(initial.titlebar && initial.titlebar.c2 === 'c²', `شارة c² بالشريط: ${initial.titlebar && initial.titlebar.c2}`);
  assert(initial.titlebar && initial.titlebar.logo, 'شعار c² ظاهر بشريط العنوان');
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
      initial.save.title.indexOf('حفظ الإعدادات') >= 0 &&
      initial.save.aria.indexOf('حفظ الإعدادات') >= 0 &&
      initial.save.inFooter &&
      initial.save.width >= 34 && initial.save.width <= 44 &&
      initial.save.height >= 28 && initial.save.height <= 40 &&
      initial.save.svgWidth >= 14 && initial.save.svgHeight >= 14,
    `زر الحفظ أيقونة ✔ بدون نص مع تلميح/تسمية واضحة (${JSON.stringify(initial.save)})`
  );
  assert(
    initial.refresh &&
      initial.refresh.tag === 'BUTTON' &&
      initial.refresh.text === '' &&
      initial.refresh.hasSvg &&
      !initial.refresh.inTitlebar &&
      !initial.refresh.inTitlebarLeft &&
      initial.refresh.inHead &&
      initial.refresh.inHeadTools &&
      initial.refresh.beforePill &&
      initial.refresh.width === initial.refresh.height &&
      initial.refresh.width >= 24 &&
      initial.refresh.width <= 32 &&
      initial.refresh.title.length > 0,
    `زر التحديث أيقونة دائرية داخل الترويسة الداخلية تحت الشريط (${JSON.stringify(initial.refresh)})`
  );
  assert(
    initial.innerHead &&
      initial.innerHead.hasHead &&
      initial.innerHead.hasTools &&
      initial.innerHead.toolsInHead &&
      initial.innerHead.toolsBelowTitlebar &&
      initial.innerHead.refreshInsideTools &&
      initial.innerHead.pillInsideTools &&
      initial.innerHead.refreshInsideHead &&
      initial.innerHead.pillInsideHead &&
      initial.innerHead.refreshBeforePill &&
      initial.innerHead.refreshNotInTitlebar &&
      initial.innerHead.pillNotInTitlebar &&
      initial.innerHead.refreshNoDrag &&
      initial.innerHead.pillNoDrag &&
      initial.innerHead.refreshRound &&
      initial.innerHead.pillContainsVersion &&
      initial.innerHead.pillContainsButton &&
      initial.innerHead.pillHeight >= 24 &&
      initial.innerHead.pillHeight <= 31 &&
      initial.innerHead.headNoOverflow &&
      initial.innerHead.brandStillInTitlebar &&
      initial.innerHead.brandNotInTools,
    `كبسولة التحديث [الإصدار • الحالة] وزر الأيقونة انتقلوا للترويسة الداخلية بدون قص أو تصادم (${JSON.stringify(initial.innerHead)})`
  );
  assert(
    initial.titlebar && initial.titlebar.left &&
      initial.titlebar.left.hasLeft &&
      initial.titlebar.left.brandVisible &&
      initial.titlebar.left.brandNoOverlap &&
      initial.titlebar.left.leftNoOverflow,
    `شعار البرنامج واسمه داخل يسار شريط العنوان بدون تصادم (${JSON.stringify(initial.titlebar && initial.titlebar.left)})`
  );
  assert(!initial.oldUpdatePanel && !initial.oldRefreshInFooter, 'لوحة التحديث السفلية القديمة وزر Refresh النصي بالفوتر انشالوا');
  assert(initial.versionText === 'v0.3.0', `إصدار البرنامج: ${initial.versionText}`);
  assert(initial.versionNextToUpdate, 'شارة الإصدار بجانب زر فحص التحديثات داخل الكبسولة');
  assert(initial.updateBtnText === 'فحص التحديثات', `زر فحص التحديث: ${initial.updateBtnText}`);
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

  /* --------------------- نافذة قصيرة (560px) بدون تمرير --------------------- */
  win.setSize(640, 560);
  await sleep(350);
  const short = await win.webContents.executeJavaScript(`(() => {
    const tools = document.getElementById('headTools');
    const tr = tools ? tools.getBoundingClientRect() : null;
    const save = document.getElementById('save');
    const sr = save ? save.getBoundingClientRect() : null;
    return {
      innerHeight,
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth,
      footerBottom: Math.round(document.querySelector('.foot').getBoundingClientRect().bottom),
      toolsVisible: !!(tr && tr.width > 100 && tr.height > 16 && tr.left >= 0 && tr.right <= innerWidth + 1),
      saveVisible: !!(sr && sr.width >= 30 && sr.height >= 24 && sr.bottom <= innerHeight + 1),
    };
  })()`);
  assert(
    short.scrollHeight <= short.innerHeight + 1 && short.footerBottom <= short.innerHeight,
    `النافذة القصيرة 560px بدون تمرير (${short.scrollHeight} ≤ ${short.innerHeight}، الأزرار ${short.footerBottom})`
  );
  assert(
    short.toolsVisible && short.saveVisible && short.scrollWidth <= short.innerWidth + 1,
    `أدوات الترويسة الداخلية وزر الحفظ ظاهرين 560px بدون قص (${JSON.stringify(short)})`
  );
  win.setSize(640, 760);
  await sleep(250);

  await win.webContents.executeJavaScript(`document.getElementById('updateBtn').click(); true`);
  await sleep(350);
  const updateUi = await win.webContents.executeJavaScript(`(() => ({
    status: document.getElementById('updateStatus').textContent,
    button: document.getElementById('updateBtn').textContent,
  }))()`);
  assert(/آخر إصدار/.test(updateUi.status), `فحص التحديث: ${updateUi.status}`);
  assert(updateUi.button === 'فحص التحديثات', `زر التحديث بعد الفحص: ${updateUi.button}`);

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

  /* ------------------------------ زر Refresh ------------------------------ */
  await win.webContents.executeJavaScript(`document.querySelector('input[data-id="wav"]').click(); true`);
  await sleep(150);
  const changed = await win.webContents.executeJavaScript(
    `[...document.querySelectorAll('input[data-id]:checked')].map(i => i.dataset.id).join(',')`
  );
  assert(changed.indexOf('wav') >= 0, `تغيير قبل التحديث (${changed})`);

  await win.webContents.executeJavaScript(`document.getElementById('refresh').click(); true`);
  await sleep(400);
  const refreshed = await win.webContents.executeJavaScript(`(() => {
    const btn = document.getElementById('refresh');
    return {
      checked: [...document.querySelectorAll('input[data-id]:checked')].map(i => i.dataset.id).join(','),
      text: btn.textContent.trim(),
      hasSvg: !!btn.querySelector('svg'),
      done: btn.classList.contains('is-done'),
      spinning: btn.classList.contains('is-refreshing'),
      disabled: btn.disabled,
      shortcutConvert: document.getElementById('shortcutConvert').textContent,
    };
  })()`);
  assert(
    refreshed.checked === 'pdf,png,zip,mp3',
    `زر إعادة القراءة رجّع الإعدادات المحفوظة (${refreshed.checked})`
  );
  assert(
    refreshed.text === '' && refreshed.hasSvg && refreshed.done && !refreshed.spinning && !refreshed.disabled,
    `أيقونة التحديث بتعطي إشعار نجاح بصري بدون نص (${JSON.stringify(refreshed)})`
  );
  assert(
    /Left Click \+ Shift/.test(refreshed.shortcutConvert),
    `زر إعادة القراءة رجّع الاختصار المحفوظ (${refreshed.shortcutConvert})`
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
  const checksBeforeOpen = checkCalls;
  mockCheck = {
    ok: true,
    current: '0.3.0',
    latest: '0.3.10',
    available: true,
    notes: 'ملاحظات الإصدار الجديد',
  };
  mockDownload = { ok: true, version: '0.3.10', name: 'FileConverter-Setup-0.3.10.exe', size: 1234 };

  const win2 = new BrowserWindow({
    width: 640,
    height: 760,
    show: false,
    frame: false,
    backgroundColor: '#0b0d14',
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: false },
  });
  await win2.loadFile(PAGE);
  await sleep(1000);
  const autoUi = await win2.webContents.executeJavaScript(`(() => {
    const pill = document.getElementById('updatePill');
    return {
      status: document.getElementById('updateStatus').textContent,
      button: document.getElementById('updateBtn').textContent,
      buttonDisabled: document.getElementById('updateBtn').disabled,
      primary: document.getElementById('updateBtn').classList.contains('primary'),
      phase: pill ? pill.dataset.phase : '',
      title: pill ? pill.title : '',
      aria: pill ? (pill.getAttribute('aria-label') || '') : '',
      styleOk: pill ? pill.classList.contains('is-ok') : false,
      oldNotesPanel: !!document.getElementById('updateNotes'),
      version: document.getElementById('appVersion').textContent,
    };
  })()`);
  assert(
    checkCalls > checksBeforeOpen,
    `الفحص التلقائي اشتغل لحاله عند فتح الإعدادات (${checksBeforeOpen} → ${checkCalls})`
  );
  assert(
    /0\.3\.10/.test(autoUi.status) && autoUi.button === 'تحديث' && autoUi.primary && !autoUi.buttonDisabled &&
      autoUi.phase === 'available' && autoUi.version === 'v0.3.0' && !autoUi.oldNotesPanel,
    `إشعار واضح بإصدار جديد داخل كبسولة الترويسة وزر واحد «تحديث» (${JSON.stringify(autoUi)})`
  );
  assert(
    /ملاحظات الإصدار الجديد/.test(autoUi.title) && /ملاحظات الإصدار الجديد/.test(autoUi.aria) && autoUi.styleOk,
    `ملاحظات الإصدار ظاهرة كتلميح/قارئ شاشة على الكبسولة (${autoUi.title})`
  );

  await win2.webContents.executeJavaScript(`document.getElementById('updateBtn').click(); true`);
  await sleep(350);
  const afterOneClick = await win2.webContents.executeJavaScript(`(() => {
    const pill = document.getElementById('updatePill');
    return {
      status: document.getElementById('updateStatus').textContent,
      button: document.getElementById('updateBtn').textContent,
      buttonDisabled: document.getElementById('updateBtn').disabled,
      barHidden: document.getElementById('updateBar').hidden,
      phase: pill ? pill.dataset.phase : '',
    };
  })()`);
  assert(
    downloadCalls >= 1 && installCalls === 1,
    `نقرة «تحديث» وحدة نزّلت وثبّتت بدون خطوة ثانية (تنزيل=${downloadCalls}، تثبيت=${installCalls})`
  );
  assert(
    /تثبيت|إعادة التشغيل/.test(afterOneClick.status) &&
      afterOneClick.button === 'جارٍ التثبيت…' &&
      afterOneClick.buttonDisabled &&
      afterOneClick.barHidden &&
      afterOneClick.phase === 'installing',
    `الواجهة انتقلت تلقائياً لحالة التثبيت داخل الكبسولة (${JSON.stringify(afterOneClick)})`
  );

  // إعادة فتح النافذة الموجودة تبلّغ الواجهة وتعيد الفحص بهدوء لو رجعت idle
  win2.webContents.send('update:status', { type: 'error', message: 'فشل تجريبي' });
  await sleep(120);
  const afterError = await win2.webContents.executeJavaScript(`(() => {
    const pill = document.getElementById('updatePill');
    return {
      status: document.getElementById('updateStatus').textContent,
      button: document.getElementById('updateBtn').textContent,
      disabled: document.getElementById('updateBtn').disabled,
      phase: pill ? pill.dataset.phase : '',
      isErr: pill ? pill.classList.contains('is-err') : false,
    };
  })()`);
  assert(
    /فشل تجريبي/.test(afterError.status) && afterError.button === 'تحديث' && !afterError.disabled &&
      afterError.phase === 'available' && afterError.isErr,
    `فشل التثبيت يرجّع زر «تحديث» شغّال مع سبب الخطأ داخل الكبسولة (${JSON.stringify(afterError)})`
  );
  win2.webContents.send('update:status', { type: 'waiting' });
  await sleep(120);
  const readUpdate = (w) => w.webContents.executeJavaScript(`(() => ({
    status: document.getElementById('updateStatus').textContent,
    button: document.getElementById('updateBtn').textContent,
    disabled: document.getElementById('updateBtn').disabled,
    phase: document.getElementById('updatePill').dataset.phase,
  }))()`);
  const waiting = await readUpdate(win2);
  assert(waiting.disabled && /العملية الحالية/.test(waiting.status), `التحديث بيستنى العملية الجارية (${JSON.stringify(waiting)})`);
  win2.destroy();

  const openSettingsPage = async () => {
    const w = new BrowserWindow({
      width: 640, height: 760, show: false, frame: false,
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: false },
    });
    await w.loadFile(PAGE);
    await sleep(1000);
    return w;
  };

  // نسخة NoInstall: زر بيفتح صفحة التنزيل بدون تنزيل/تثبيت
  const before = { downloadCalls, installCalls };
  mockCheck = { ...mockCheck, mode: 'manual' };
  const win3 = await openSettingsPage();
  const manual = await readUpdate(win3);
  assert(manual.button === 'صفحة التنزيل' && !manual.disabled, `نسخة NoInstall (${JSON.stringify(manual)})`);
  await win3.webContents.executeJavaScript(`document.getElementById('updateBtn').click(); true`);
  await sleep(200);
  assert(pageCalls === 1 && downloadCalls === before.downloadCalls && installCalls === before.installCalls,
    'NoInstall بتفتح الصفحة بس');
  win3.destroy();

  // إعادة فتح الإعدادات والتنزيل شغّال: بتكمّل معه وبتثبّت
  mockCheck = { ...mockCheck, mode: 'installed', downloading: true };
  const win4 = await openSettingsPage();
  await sleep(300);
  assert(downloadCalls === before.downloadCalls + 1 && installCalls === before.installCalls + 1,
    'إعادة الفتح خلال التنزيل بتتابعه');
  win4.destroy();

  console.log(failures === 0 ? '\nالإعدادات سليمة' : `\n${failures} مشكلة`);
  app.exit(failures === 0 ? 0 : 1);
})().catch((e) => {
  console.error('SETTINGS SMOKE FAIL', e);
  app.exit(1);
});
