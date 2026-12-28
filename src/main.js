'use strict';

const {
  app, BrowserWindow, ipcMain, screen, Tray, Menu, dialog, shell, nativeImage, globalShortcut,
  powerMonitor, clipboard,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const { convert, optionsFor, isArchiveExtraction, TARGETS, ORDER, kindOf, TARGET_EXT } = require('./engine');
const {
  normalizeWheelOrder,
  normalizeWheelFormats,
  effectiveWheelFormats,
  wheelTargetsFor,
  filterMenuTargets,
} = require('./wheelsettings');
const {
  DOWNLOAD_TARGETS, downloadTarget, extractUrl, hostOf, safeFileBase, fetchTitle, downloadVideo,
} = require('./download');
const { HUD_WINDOW, computeHudBounds, clampPercent, formatDownloadDetail } = require('./hud');
const { pdfPageCount } = require('./engine/pdf');
const { renderHtmlToPdf } = require('./print');
const { FileProbe } = require('./fileprobe');
const { readClipboardText } = require('./clipboard');
const {
  DEFAULT_SHORTCUTS,
  parseShortcut,
  formatShortcut,
  validateShortcut,
  normalizeShortcuts,
  toElectronAccelerator,
  modifierFromKeycode,
  matchesModifiers,
  mouseButtonForHook,
} = require('./shortcuts');
const {
  normalizePath,
  normalizePaths,
  driveLabel,
  createJobTemp,
  removeJobTemp,
  logError,
} = require('./paths');
const {
  checkForUpdates,
  downloadUpdate,
  applyUpdate,
  resolveUpdateMode,
} = require('./updater');
const { loadFontConfig, registerFontsWindows } = require('./fonts');

/* إعداد الخط الموحّد (ثمانية) من assets/fonts/fonts.json — يُقرأ مرة وحدة */
const fontConfig = loadFontConfig({ appRoot: path.join(__dirname, '..') });

// مجلد إعدادات واضح بالإنكليزي بدل اسم عربي فيه مسافات
// (الاختبارات تقدر تحدد مجلد مؤقت عن طريق CONVERTER_USER_DATA)
app.setPath(
  'userData',
  process.env.CONVERTER_USER_DATA
    ? normalizePath(process.env.CONVERTER_USER_DATA)
    : path.join(app.getPath('appData'), 'FileConverter')
);

let tray = null;
let overlayWin = null;
let overlayMode = null; // 'drop' | 'menu'
let pending = null;
let currentJob = null;
let hideTimer = null;
let keepOpen = false;
let downloadAbort = null;
let overlayClickThrough = false;
let downloadEscapeRegistered = false;
let hudWin = null;
let hudState = { status: 'idle', hidden: true };
let hudAutoHideTimer = null;
let hudBoundsKey = '';
let updateCheckResult = null;
let updateDownloaded = null;
let updateAbort = null;

/* سجل أحداث للاختبار الآلي فقط (CONVERTER_TEST_LOG) */
const TEST_LOG = process.env.CONVERTER_TEST_LOG || null;
function testLog(event, data = {}) {
  if (!TEST_LOG) return;
  try {
    fs.appendFileSync(TEST_LOG, `${JSON.stringify({ t: Date.now(), event, ...data })}\n`);
  } catch (_) {
    /* تجاهل */
  }
}

/* ---------------------------- سجل تشخيص دائم ---------------------------- */
/* موجود دايماً بـ %APPDATA%\FileConverter\diagnostics.log — بيساعدنا نعرف
   ليش الدولاب ما فتح إذا صارت مشكلة على جهاز المستخدم. */

const diagFilePath = () => path.join(app.getPath('userData'), 'diagnostics.log');
const fsp = fs.promises;
let diagWrites = 0;
let diagQueue = [];
let diagWriting = false;
let diagTrimming = false;
let diagNextTrim = 100;

/** قص سجل التشخيص بدون أي قراءة/كتابة متزامنة على خيط الواجهة */
async function trimDiagAsync() {
  diagTrimming = true;
  try {
    const file = diagFilePath();
    const st = await fsp.stat(file);
    if (st.size > 512 * 1024) {
      const buf = await fsp.readFile(file);
      await fsp.writeFile(file, buf.subarray(buf.length - 256 * 1024));
    }
  } catch (_) {
    /* تجاهل */
  } finally {
    diagTrimming = false;
  }
}

function flushDiagQueue() {
  if (diagWriting || diagTrimming || !diagQueue.length) return;
  diagWriting = true;
  const batch = diagQueue.join('');
  diagQueue = [];
  const file = diagFilePath();
  // mkdir + append غير متزامنين حتى ما نعلّق خيط الواجهة أو خطاف الإدخال
  fs.mkdir(path.dirname(file), { recursive: true }, () => {
    fs.appendFile(file, batch, () => {
      diagWriting = false;
      if (diagWrites >= diagNextTrim) {
        diagNextTrim = diagWrites + 100;
        trimDiagAsync().finally(() => {
          if (diagQueue.length) setImmediate(flushDiagQueue);
        });
      } else if (diagQueue.length) {
        setImmediate(flushDiagQueue);
      }
    });
  });
}

function diag(event, data = {}) {
  try {
    diagQueue.push(`${JSON.stringify({ t: new Date().toISOString(), event, ...data })}\n`);
    diagWrites += 1;
    if (diagQueue.length > 400) diagQueue.splice(0, diagQueue.length - 400);
    if (!diagWriting && !diagTrimming) setImmediate(flushDiagQueue);
  } catch (_) {
    /* تجاهل */
  }
}

/** تفريغ آخر أسطر السجل عند الخروج فقط */
function flushDiagSync() {
  try {
    if (!diagQueue.length) return;
    const file = diagFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, diagQueue.join(''));
    diagQueue = [];
  } catch (_) {
    /* تجاهل */
  }
}

/** يسجّل الخطأ بشكل منظّم (المسار/القرص/الاستثناء/رمز الخروج) بالكونسول وسجل التشخيص */
function reportError(context, err, extra = {}) {
  const info = logError(context, err, extra);
  diag('error-info', { context, ...info });
  return info;
}

/* فحص "هل المسكة كانت على ملف؟" — للاختبارات فقط نقدر نلغي الفحص */
const ALLOW_ANY_DRAG = process.env.CONVERTER_ALLOW_ANY_DRAG === '1';

const fileProbe = new FileProbe({
  onLog: (event, data) => diag(event, data || {}),
});

/* ------------------------------- الإعدادات ------------------------------- */

const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');

/**
 * إصدار قائمة الصيغ — بنزيده كل ما نضيف صيغة جديدة.
 * أي صيغة انضافت بعد آخر مرة المستخدم حفظ إعداداته بتنضاف للدولاب تلقائياً،
 * ويقدر يشيلها من نافذة الإعدادات.
 */
const FORMATS_VERSION = 3;
const NEW_IN_FORMATS_VERSION = ['heic', 'dng'];

let prefs = {
  quality: 90,
  pageSize: 'image',
  pdfScale: 2,
  seenIntro: false,
  lastVersion: '',
  wheelFormats: null,
  wheelOrder: null,
  formatsVersion: 0,
  downloadDir: '',
  shortcuts: { ...DEFAULT_SHORTCUTS },
};

function loadPrefs() {
  try {
    prefs = { ...prefs, ...JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) };
  } catch (_) {
    /* أول تشغيل */
  }
  // تنظيف إعداد قديم من نسخة ميزة التحسين المحذوفة
  delete prefs.enhanceScale;
  prefs.shortcuts = normalizeShortcuts(prefs.shortcuts);
  prefs.wheelOrder = normalizeWheelOrder(prefs.wheelOrder);
  migrateWheelFormats();
}

/** نضيف الصيغ الجديدة لإعدادات قديمة عشان ما تختفي من الدولاب */
function migrateWheelFormats() {
  const isOld = prefs.formatsVersion !== FORMATS_VERSION;
  if (isOld && Array.isArray(prefs.wheelFormats)) {
    const set = new Set(prefs.wheelFormats);
    for (const id of NEW_IN_FORMATS_VERSION) if (TARGETS[id]) set.add(id);
    prefs.wheelFormats = normalizeWheelFormats([...set], prefs.wheelOrder);
  }
  if (isOld) {
    prefs.formatsVersion = FORMATS_VERSION;
    savePrefs();
  }
}

function savePrefs() {
  try {
    fs.mkdirSync(path.dirname(prefsFile()), { recursive: true });
    fs.writeFileSync(prefsFile(), JSON.stringify(prefs, null, 2));
  } catch (_) {
    /* تجاهل */
  }
}

/** الصيغ المفعّلة حالياً بالدولاب — إذا الإعدادات فاضية/تالفة منرجع للكل */
function wheelFormatIds() {
  return effectiveWheelFormats(prefs.wheelFormats, prefs.wheelOrder);
}

/** صيغ دولاب السحب (قبل ما نعرف نوع الملف) */
function wheelTargets() {
  return wheelTargetsFor(prefs.wheelFormats, prefs.wheelOrder);
}

/** صيغ المنيو لملفات معروفة: نحترم اختيار المستخدم وترتيبه، بس ما نتركه بلا خيارات */
function menuTargets(files) {
  return filterMenuTargets(optionsFor(files), prefs.wheelFormats, prefs.wheelOrder).map((o) =>
    isArchiveExtraction(files, o.id) ? { ...o, desc: 'فك ضغط الأرشيف إلى مجلد' } : o
  );
}

let settingsWin = null;
let settingsRecording = false;

/** هل نافذة الإعدادات مفتوحة وظاهرة؟ (بنوقف الالتقاط العام وقتها) */
function capturePaused() {
  if (!settingsWin || settingsWin.isDestroyed()) return false;
  try {
    return settingsWin.isVisible() && !settingsWin.isMinimized();
  } catch (_) {
    return true;
  }
}

/** نبعت حالة التحديث لنافذة الإعدادات إذا كانت مفتوحة */
function sendToSettings(channel, data) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    try {
      settingsWin.webContents.send(channel, data);
    } catch (_) {
      /* تجاهل */
    }
  }
}

/** رسالة عربية مفهومة لأخطاء التحديث */
function updateErrorMessage(err) {
  const code = err && err.code ? String(err.code) : '';
  const msg = String((err && err.message) || err || 'خطأ غير معروف');
  if (code === 'NO_RELEASE' || /404|latest\.yml|Cannot find|no published|not found/i.test(msg)) {
    return 'ما في تحديث منشور على GitHub بعد.';
  }
  if (code === 'NETWORK' || code === 'TIMEOUT' || /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timed out|network|net::/i.test(msg)) {
    return 'ما قدرنا نوصل لـ GitHub — تأكد من الإنترنت وجرّب مرة تانية.';
  }
  if (code === 'ASSET_MISSING') {
    return 'ما في ملف تحديث مناسب لهذه النسخة (Setup أو Portable) بالإصدار الجديد.';
  }
  if (code === 'INTEGRITY' || code === 'SIZE') {
    return 'ملف التحديث ما نجح فيه التحقق من السلامة — جرّب التنزيل مرة تانية.';
  }
  if (code === 'ABORTED') {
    return 'تم إلغاء تنزيل التحديث.';
  }
  if (code === 'HELPER_MISSING') {
    return 'ملف مساعد التحديث غير موجود بهذه النسخة.';
  }
  if (code === 'HELPER_SPAWN') {
    return 'ما قدرنا نشغّل مساعد التحديث — جرّب مرة تانية.';
  }
  if (code === 'DISK' || code === 'ENOSPC' || code === 'EACCES' || code === 'EPERM') {
    return 'ما قدرنا نكتب ملف التحديث — تأكد من المساحة والصلاحيات.';
  }
  if (/portable|not supported|app-update\.yml/i.test(msg)) {
    return 'التحديث التلقائي بدّه نسخة Setup مثبّتة على الجهاز.';
  }
  return msg;
}

/* نافذة الإعدادات — بلا إطار نظام، وعنوان مخصّص منسجم مع الثيم الداكن/البنفسجي */
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    settingsWin.focus();
    // إعادة فتح النافذة الموجودة: نبلّغ الواجهة عشان تعيد فحص التحديثات بهدوء
    try {
      settingsWin.webContents.send('settings:shown');
    } catch (_) {
      /* تجاهل */
    }
    return;
  }

  // نافذة ثابتة الحجم: بلا تكبير/تحجيم أو Snap، وبتتوسط الشاشة الحالية
  let display;
  try {
    display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch (_) {
    display = screen.getPrimaryDisplay();
  }
  const workArea = display.workArea || display.bounds;
  const width = Math.min(640, Math.max(560, workArea.width - 40));
  const settingsHeight = Math.min(840, Math.max(560, workArea.height - 60));
  const posX = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2));
  const posY = Math.round(workArea.y + Math.max(0, (workArea.height - settingsHeight) / 2));

  settingsWin = new BrowserWindow({
    width,
    height: settingsHeight,
    minWidth: width,
    maxWidth: width,
    minHeight: settingsHeight,
    maxHeight: settingsHeight,
    x: posX,
    y: posY,
    show: false,
    frame: false,
    roundedCorners: true,
    thickFrame: false,
    resizable: false,
    movable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    skipTaskbar: false,
    hasShadow: true,
    title: 'الإعدادات — محوّل الملفات',
    backgroundColor: '#0b0d14',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // قفل إضافي ضد Win+Up/الحواف/التحجيم البرمجي
  try {
    settingsWin.setResizable(false);
    settingsWin.setMaximizable(false);
    settingsWin.setMinimizable(true);
    settingsWin.setFullScreenable(false);
    settingsWin.setMinimumSize(width, settingsHeight);
    settingsWin.setMaximumSize(width, settingsHeight);
  } catch (_) {
    /* تجاهل */
  }
  settingsWin.on('will-resize', (e) => {
    try {
      e.preventDefault();
    } catch (_) {
      /* تجاهل */
    }
  });
  settingsWin.on('maximize', () => {
    try {
      settingsWin.unmaximize();
    } catch (_) {
      /* تجاهل */
    }
  });
  testLog('settings-window-created', {
    width,
    height: settingsHeight,
    resizable: settingsWin.isResizable(),
    maximizable: settingsWin.isMaximizable(),
  });

  settingsWin.setMenu(null);
  settingsWin.loadFile(path.join(__dirname, 'ui', 'settings', 'index.html'));

  // حماية: ونافذة الإعدادات مفتوحة منوقف الالتقاط العام (اختصارات/خطاف الماوس)
  // عشان لو المستخدم ربط نقرة وحدة ما يقفل على نفسه أزرار الإعدادات.
  unregisterHotkeys();

  settingsWin.once('ready-to-show', () => {
    if (!settingsWin || settingsWin.isDestroyed()) return;
    settingsWin.show();
    settingsWin.focus();
    // نرفعه لفوق لحظة الفتح، بعدها بيرجع نافذة عادية
    try {
      settingsWin.setAlwaysOnTop(true);
      settingsWin.setAlwaysOnTop(false);
      settingsWin.moveTop();
    } catch (_) {
      /* تجاهل */
    }
  });

  settingsWin.on('closed', () => {
    settingsWin = null;
    settingsRecording = false;
    // رجّع الاختصارات العالمية بعد ما تسكّر الإعدادات
    registerHotkey();
  });

  diag('settings-open', { x: posX, y: posY, width, height: settingsHeight, workArea });
  testLog('settings-open', {});
}

/* ------------------------------- النافذة -------------------------------- */

let lastBoundsKey = '';

function ensureOverlay() {
  if (overlayWin && !overlayWin.isDestroyed()) return overlayWin;

  overlayWin = new BrowserWindow({
    width: 400,
    height: 400,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    title: 'محوّل الملفات',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setMenu(null);
  overlayWin.loadFile(path.join(__dirname, 'ui', 'radial', 'index.html'));

  overlayWin.on('closed', () => {
    overlayWin = null;
    overlayMode = null;
    overlayClickThrough = false;
  });

  return overlayWin;
}

/**
 * الـ Dynamic Island للعرض فقط: نضمن دايماً إنه غير قابل للتركيز وشفاف لكل النقرات
 * (WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_LAYERED) حتى
 * ما يحجب أي نقرة أو يسحب التركيز من أي برنامج تاني أثناء تنزيل الفيديو.
 */
function enforceHudClickThrough() {
  if (!hudWin || hudWin.isDestroyed()) return;
  try {
    hudWin.setFocusable(false);
  } catch (_) {
    /* تجاهل */
  }
  try {
    hudWin.setIgnoreMouseEvents(true, { forward: true });
  } catch (_) {
    /* تجاهل */
  }
}

function scheduleHudAutoHide(ms = 6000) {
  clearTimeout(hudAutoHideTimer);
  hudAutoHideTimer = setTimeout(() => {
    hideHud();
  }, ms);
}

function ensureHud() {
  if (hudWin && !hudWin.isDestroyed()) return hudWin;
  const display = screen.getPrimaryDisplay();
  const bounds = computeHudBounds(display.workArea, HUD_WINDOW.width, HUD_WINDOW.height, HUD_WINDOW.gap);
  hudBoundsKey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;

  hudWin = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload-hud.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  try {
    hudWin.setFocusable(false);
  } catch (_) {
    /* تجاهل */
  }
  hudWin.setAlwaysOnTop(true, 'screen-saver');
  hudWin.setMenu(null);
  hudWin.setIgnoreMouseEvents(true, { forward: true });
  hudWin.loadFile(path.join(__dirname, 'ui', 'hud', 'index.html'));

  hudWin.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault();
      abortCurrentDownload('hud-escape');
    }
  });

  hudWin.on('closed', () => {
    hudWin = null;
    hudBoundsKey = '';
  });

  return hudWin;
}

function positionHud(point) {
  const win = ensureHud();
  const pt = point && isFinite(point.x) && isFinite(point.y) ? point : screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint({ x: Math.round(pt.x), y: Math.round(pt.y) });
  const bounds = computeHudBounds(display.workArea, HUD_WINDOW.width, HUD_WINDOW.height, HUD_WINDOW.gap);
  const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
  if (key !== hudBoundsKey) {
    win.setBounds(bounds);
    hudBoundsKey = key;
  }
}

function sendHudState() {
  if (hudWin && !hudWin.isDestroyed()) {
    hudWin.webContents.send('hud:state', hudState);
  }
}

function showHud(state, point) {
  clearTimeout(hudAutoHideTimer);
  const win = ensureHud();
  positionHud(point);
  hudState = { ...state, hidden: false };
  enforceHudClickThrough();

  const deliver = () => {
    if (!hudWin || hudWin.isDestroyed()) return;
    sendHudState();
    try {
      hudWin.setFocusable(false);
      hudWin.setIgnoreMouseEvents(true, { forward: true });
      hudWin.setAlwaysOnTop(true, 'screen-saver');
      hudWin.showInactive();
      hudWin.setIgnoreMouseEvents(true, { forward: true });
      if (typeof hudWin.moveTop === 'function') hudWin.moveTop();
    } catch (_) {
      /* تجاهل */
    }
    testLog('hud-show', {
      status: hudState.status,
      bounds: win.getBounds(),
      focused: win.isFocused(),
      clickThrough: true,
    });
    testLog('hud-clickthrough', { clickThrough: true });
    diag('hud-show', { status: hudState.status });
  };

  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', deliver);
  } else {
    deliver();
  }
}

function updateHud(patch) {
  hudState = { ...hudState, ...patch, hidden: false };
  sendHudState();
}

function hideHud() {
  clearTimeout(hudAutoHideTimer);
  hudState = { status: 'idle', hidden: true };
  enforceHudClickThrough();
  sendHudState();
  if (hudWin && !hudWin.isDestroyed()) {
    try {
      hudWin.hide();
    } catch (_) {
      /* تجاهل */
    }
  }
  testLog('hud-hide', {});
  diag('hud-hide', {});
}

/** وضع الإلغاء/الإلغاء الجزئي للتنزيل الحالي */
function abortCurrentDownload(source) {
  if (!currentJob || !String(currentJob).startsWith('download:')) return false;
  if (!downloadAbort || downloadAbort.signal.aborted) return false;
  diag('download-abort-request', { source, job: currentJob });
  testLog('download-abort-request', { source });
  try {
    downloadAbort.abort();
  } catch (_) {
    /* تجاهل */
  }
  return true;
}

/** طبقة شفافة بتسمح للنقرات تمرّ للنوافذ اللي تحتها (وقت تنزيل الفيديو) */
function setOverlayClickThrough(enabled) {
  const next = !!enabled;
  if (overlayWin && !overlayWin.isDestroyed()) {
    try {
      overlayWin.setIgnoreMouseEvents(next, { forward: true });
    } catch (_) {
      /* تجاهل */
    }
    // وقت التنزيل نخلي الطبقة غير قابلة للتركيز أصلاً عشان ما تسحب التركيز من أي نافذة
    try {
      overlayWin.setFocusable(!next);
      if (next) overlayWin.blur();
    } catch (_) {
      /* تجاهل */
    }
  }
  if (overlayClickThrough !== next) {
    overlayClickThrough = next;
    testLog('overlay-clickthrough', { enabled: next });
    diag('overlay-clickthrough', { enabled: next });
  }
}

/** Esc عالمي وقت التنزيل بس — احتياط فقط لو خطاف الماوس/الكيبورد غير جاهز */
function registerDownloadEscape() {
  if (downloadEscapeRegistered) return;
  // إذا uIOhook شغّال، هو بيسمع Esc بدون ما يبتلعه من البرامج والألعاب الأخرى
  if (hookInfo && hookInfo.ready) return;
  try {
    const ok = globalShortcut.register('Escape', () => abortCurrentDownload('escape-global'));
    downloadEscapeRegistered = !!ok;
    if (!ok) diag('download-escape-register', { ok: false });
  } catch (err) {
    downloadEscapeRegistered = false;
    diag('download-escape-register', { ok: false, message: String((err && err.message) || err) });
  }
}

function unregisterDownloadEscape() {
  if (!downloadEscapeRegistered) return;
  try {
    globalShortcut.unregister('Escape');
  } catch (_) {
    /* تجاهل */
  }
  downloadEscapeRegistered = false;
}

function hideOverlay() {
  clearTimeout(hideTimer);
  if (overlayWin && !overlayWin.isDestroyed()) {
    try {
      overlayWin.webContents.send('overlay:hide');
    } catch (_) {
      /* تجاهل */
    }
    // نمنع بقاء الطبقة الشفافة فوق النوافذ أو اعتراض النقرات/التركيز وهي مخفية
    try {
      overlayWin.setIgnoreMouseEvents(true, { forward: true });
    } catch (_) {
      /* تجاهل */
    }
    try {
      overlayWin.setFocusable(false);
      overlayWin.blur();
    } catch (_) {
      /* تجاهل */
    }
    try {
      overlayWin.setAlwaysOnTop(false);
    } catch (_) {
      /* تجاهل */
    }
    try {
      overlayWin.hide();
    } catch (_) {
      /* تجاهل */
    }
  }
  overlayClickThrough = false;
  unregisterDownloadEscape();
  diag('hide', { mode: overlayMode, job: currentJob || null });
  testLog('hide', { mode: overlayMode });
  overlayMode = null;
  pending = null;
  keepOpen = false;
}

/**
 * يفتح الطبقة فوق الشاشة اللي فيها المؤشر.
 * mode = 'drop': دولاب بيستقبل إفلات ملف
 * mode = 'menu': منيو للاختيار بالماوس/الكيبورد لملفات معروفة
 */
function showOverlay(mode, files, point, extra = {}) {
  if (currentJob) return;
  const win = ensureOverlay();
  const cleanFiles = normalizePaths(Array.isArray(files) ? files : []);
  // نقطة الماوس لازم تكون DIP صالحة؛ لو مش متاحة نستعمل مكان المؤشر
  let pt = point;
  if (!pt || !isFinite(pt.x) || !isFinite(pt.y)) pt = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint({ x: Math.round(pt.x), y: Math.round(pt.y) });
  const b = display.bounds;

  const key = `${b.x},${b.y},${b.width},${b.height}`;
  if (key !== lastBoundsKey) {
    win.setBounds(b);
    lastBoundsKey = key;
  }

  const items =
    mode === 'download'
      ? DOWNLOAD_TARGETS
      : mode === 'menu'
        ? menuTargets(cleanFiles)
        : wheelTargets();

  pending = {
    mode,
    cx: Math.round(pt.x - b.x),
    cy: Math.round(pt.y - b.y),
    width: b.width,
    height: b.height,
    scale: display.scaleFactor || 1,
    files: cleanFiles,
    items,
    kinds: [...new Set(cleanFiles.map(kindOf))],
    url: extra.url || '',
    host: extra.url ? hostOf(extra.url) : '',
    shortcutLabel: formatShortcut(prefs.shortcuts.convert),
  };
  overlayMode = mode;
  keepOpen = false;
  clearTimeout(hideTimer);
  if (overlayClickThrough) setOverlayClickThrough(false);
  unregisterDownloadEscape();

  const send = () => {
    if (!overlayWin || overlayWin.isDestroyed()) return;
    overlayWin.webContents.send('overlay:show', pending);
    // نرجّع استقبال النقرات والتركيز لما الدولاب يفتح فعلاً
    try {
      overlayWin.setIgnoreMouseEvents(false);
      overlayWin.setFocusable(true);
      overlayWin.setAlwaysOnTop(true, 'screen-saver');
    } catch (_) {
      /* تجاهل */
    }
    overlayWin.showInactive();
    if (mode !== 'drop') overlayWin.focus();
    try {
      if (typeof overlayWin.moveTop === 'function') overlayWin.moveTop();
    } catch (_) {
      /* تجاهل */
    }
    testLog('show', {
      mode,
      files: cleanFiles.length,
      items: items.length,
      cx: pending.cx,
      cy: pending.cy,
      bx: b.x,
      by: b.y,
      scale: pending.scale,
    });
    diag('show', {
      mode,
      files: cleanFiles.length,
      drives: [...new Set(cleanFiles.map(driveLabel))],
      items: items.length,
      cx: pending.cx,
      cy: pending.cy,
      scale: pending.scale,
    });
  };

  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();

  // أمان: ما نضل عالقين إذا ما صار شي
  hideTimer = setTimeout(() => {
    if (!currentJob) hideOverlay();
  }, mode === 'drop' ? 20000 : 60000);
}

/* ------------------------------ تنفيذ التحويل ---------------------------- */

function sendToOverlay(channel, payload) {
  if (overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send(channel, payload);
}

/* -------------------- اسم الملف الجديد ومكان الحفظ --------------------- */

/* الاختبارات الآلية ما بتقدر تتفاعل مع نافذة الحفظ — منلغيها بهالوضع */
const SKIP_SAVE_DIALOG = process.env.CONVERTER_SKIP_SAVE_DIALOG === '1';

/** نتأكد إنه اسم الملف بينتهي بامتداد الصيغة المطلوبة */
function withTargetExt(filePath, ext) {
  const clean = normalizePath(filePath);
  if (!ext) return clean;
  const current = path.extname(clean);
  if (current.toLowerCase() === ext.toLowerCase()) return clean;
  if (!current) return clean + ext;
  return clean.slice(0, -current.length) + ext;
}

/** الاسم الافتراضي للناتج (نفس الاسم اللي كان المحرّك يستعمله قبل كذا) */
function defaultSaveBase(files, targetId) {
  if ((targetId === 'zip' || targetId === 'rar') && files.length > 1) {
    return path.basename(path.dirname(files[0])) || 'ملفات مضغوطة';
  }
  const base = path.basename(files[0], path.extname(files[0])) || 'ملف';
  return base;
}

/** امتداد الناتج حسب الصيغة المطلوبة */
function targetExtFor(files, targetId) {
  return TARGET_EXT[targetId] || '';
}

/**
 * كم ملف رح يطلع من التحويل؟
 * نستعمله لنعرف: نافذة "حفظ باسم" (ناتج واحد) أو اختيار مجلد (أكتر من ناتج).
 */
async function countPlannedOutputs(files, targetId) {
  if (isArchiveExtraction(files, targetId)) return 2;
  if (targetId === 'zip' || targetId === 'rar') return 1;

  const kinds = new Set(files.map(kindOf));

  if (files.length === 1) {
    const kind = kindOf(files[0]);
    if (kind === 'pdf' && (targetId === 'png' || targetId === 'jpg')) {
      try {
        const n = await pdfPageCount(await fs.promises.readFile(files[0]));
        if (Number.isFinite(n) && n > 0) return n;
      } catch (_) {
        /* ما قدرنا نقرأ عدد الصفحات — منفترض إنه أكتر من صفحة */
      }
      return 2;
    }
    return 1;
  }

  // كذا صورة ← PDF واحد أو وورد واحد
  if (kinds.size === 1 && kinds.has('image') && (targetId === 'pdf' || targetId === 'docx')) {
    return 1;
  }
  return files.length;
}

/** نعرض نافذة النظام بدون ما تختفي ورا طبقة الدولاب — وما نربطها بنافذة مخفية أو أثناء التنزيل */
async function showNativeDialog(kind, options, opts = {}) {
  const allowParent = opts.useOverlayParent !== false;
  const canUseOverlayParent =
    allowParent &&
    !String(currentJob || '').startsWith('download:') &&
    overlayWin &&
    !overlayWin.isDestroyed() &&
    overlayWin.isVisible();
  const win = canUseOverlayParent ? overlayWin : null;
  let wasOnTop = false;
  if (win) {
    try {
      wasOnTop = win.isAlwaysOnTop();
      win.setAlwaysOnTop(false);
    } catch (_) {
      /* تجاهل */
    }
  }
  try {
    if (win) {
      return kind === 'save'
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showOpenDialog(win, options);
    }
    return kind === 'save' ? await dialog.showSaveDialog(options) : await dialog.showOpenDialog(options);
  } finally {
    if (
      win &&
      !win.isDestroyed() &&
      wasOnTop &&
      win.isVisible() &&
      overlayMode !== null &&
      !String(currentJob || '').startsWith('download:')
    ) {
      try {
        win.setAlwaysOnTop(true, 'screen-saver');
        if (typeof win.moveTop === 'function') win.moveTop();
      } catch (_) {
        /* تجاهل */
      }
    }
  }
}

/**
 * نسأل المستخدم: وين وبأي اسم يحفظ الناتج؟
 * - ناتج واحد: نافذة حفظ (اسم + مجلد)
 * - أكتر من ناتج: اختيار مجلد الحفظ
 * - إلغاء: نرجع null ونوقف التحويل
 */
async function askDestination(files, targetId) {
  if (SKIP_SAVE_DIALOG) return {};

  const ext = targetExtFor(files, targetId);
  const label = (TARGETS[targetId] || {}).label || targetId;
  const sourceDir = path.dirname(files[0]);
  const extracting = isArchiveExtraction(files, targetId);
  const count = await countPlannedOutputs(files, targetId);

  if (count <= 1) {
    const res = await showNativeDialog('save', {
      title: 'احفظ الملف باسم ومكان جديدين',
      buttonLabel: 'حفظ',
      defaultPath: path.join(sourceDir, defaultSaveBase(files, targetId) + ext),
      filters: ext ? [{ name: label, extensions: [ext.slice(1)] }] : undefined,
    });

    if (res.canceled || !res.filePath) {
      diag('save-cancel', { target: targetId, mode: 'file' });
      testLog('save-cancel', { target: targetId, mode: 'file' });
      return null;
    }

    const outPath = withTargetExt(res.filePath, ext);
    diag('save-target', { target: targetId, mode: 'file', dir: path.dirname(outPath) });
    testLog('save-target', { target: targetId, mode: 'file', dir: path.dirname(outPath) });
    return { outPath };
  }

  const res = await showNativeDialog('open', {
    title: extracting
      ? files.length > 1
        ? 'اختر مجلد الحفظ — كل أرشيف بينفك بمجلد لحاله'
        : 'اختر مجلد الحفظ — بينفك بمجلد باسم الأرشيف'
      : `اختر مجلد الحفظ — رح يطلع ${count} ملفات`,
    buttonLabel: 'حفظ هنا',
    defaultPath: sourceDir,
    properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
  });

  if (res.canceled || !res.filePaths || !res.filePaths.length) {
    diag('save-cancel', { target: targetId, mode: 'folder' });
    testLog('save-cancel', { target: targetId, mode: 'folder' });
    return null;
  }

  const outDir = normalizePath(res.filePaths[0]);
  if (!outDir) return null;
  diag('save-target', { target: targetId, mode: 'folder', dir: outDir });
  testLog('save-target', { target: targetId, mode: 'folder', dir: outDir });
  return { outDir };
}

async function runJob(filesInput, targetId) {
  if (currentJob) return;
  keepOpen = true;

  const files = normalizePaths(Array.isArray(filesInput) ? filesInput : []);
  if (!files.length) {
    keepOpen = false;
    hideOverlay();
    return;
  }

  const allowed = optionsFor(files).map((o) => o.id);
  if (allowed.indexOf(targetId) < 0) {
    const label = (TARGETS[targetId] || {}).label || targetId;
    diag('drop-rejected', {
      target: targetId,
      allowed,
      kinds: files.map(kindOf).join(','),
      files: files.length,
      drives: [...new Set(files.map(driveLabel))],
    });
    sendToOverlay('job:error', {
      message: `صيغة ${label} ما بتنفع لهذا النوع من الملفات.`,
    });
    return;
  }

  currentJob = targetId;
  keepOpen = true;
  testLog('job', { target: targetId, files: files.length });
  diag('job', {
    target: targetId,
    files: files.length,
    drives: [...new Set(files.map(driveLabel))],
    first: files[0],
  });
  clearTimeout(hideTimer);

  let jobTemp = null;
  try {
    if (overlayWin && !overlayWin.isDestroyed()) {
      overlayWin.focus();
      overlayWin.setAlwaysOnTop(true, 'screen-saver');
    }

    // مجلد مؤقت خاص بهذه المهمة تحت LocalAppData (مع بدائل آمنة لو مش متاح)
    try {
      jobTemp = await createJobTemp('job');
    } catch (err) {
      reportError('job-temp', err, { path: app.getPath('userData') });
    }

    // أول شي: نسأل عن اسم الملف ومكان الحفظ
    const dest = await askDestination(files, targetId);
    if (!dest) {
      currentJob = null;
      keepOpen = false;
      hideOverlay();
      return;
    }

    const result = await convert(files, targetId, {
      quality: prefs.quality,
      pageSize: prefs.pageSize,
      pdfScale: prefs.pdfScale,
      ...(jobTemp ? { tempDir: jobTemp } : {}),
      ...dest,
      htmlToPdf: renderHtmlToPdf,
      onProgress: (p) => sendToOverlay('job:progress', { ...p, target: targetId }),
    });

    const extracting = isArchiveExtraction(files, targetId);
    sendToOverlay('job:done', {
      outputs: result.outputs,
      errors: result.errors,
      target: targetId,
      targetLabel: (TARGETS[targetId] || {}).label || targetId,
      title: extracting ? 'تم فك الضغط' : null,
    });
    testLog('done', { target: targetId, outputs: result.outputs.length, errors: result.errors.length });
    diag('done', {
      target: targetId,
      outputs: result.outputs.length,
      errors: result.errors.length,
      outDrives: [...new Set(result.outputs.map(driveLabel))],
      errorMessages: result.errors.slice(0, 3).map((e) => e.message),
    });
  } catch (err) {
    const info = reportError('run-job', err, {
      path: files[0],
      drive: driveLabel(files[0]),
      targetId,
      exitCode: err && err.exitCode,
    });
    sendToOverlay('job:error', { message: String((err && err.message) || err) });
    testLog('error', { target: targetId, message: info.message, path: files[0], exitCode: info.exitCode });
    diag('error', { target: targetId, message: info.message, path: files[0], exitCode: info.exitCode });
  } finally {
    currentJob = null;
    if (jobTemp) await removeJobTemp(jobTemp);
  }
}

/* ---------------------------- تنزيل الفيديو ----------------------------- */

/* آخر رابط منسوخ — منحفظه أول ما يننسخ، عشان لو قراءة الكليبورد رجّعت
   فاضي لحظة ما ينضغط الاختصار (بتحصل مع بعض التطبيقات) يظل عندنا الرابط. */
let lastClipboardUrl = '';
let lastClipboardAt = 0;
let downloadOpening = false;

/** قراءة نص الحافظة — Electron 44+ بترجّع Promise، فمنستنى النتيجة */
async function clipboardText() {
  return readClipboardText(clipboard);
}

async function rememberClipboardUrl() {
  const url = extractUrl(await clipboardText());
  if (url) {
    lastClipboardUrl = url;
    lastClipboardAt = Date.now();
  }
  return url;
}

function startClipboardWatcher() {
  // نبدأ فوراً ونحدّث كل أقل من ثانية؛ أي خطأ ما بيأثر على البرنامج
  rememberClipboardUrl().catch(() => {});
  const timer = setInterval(() => {
    rememberClipboardUrl().catch(() => {});
  }, 700);
  if (timer.unref) timer.unref();
}

/** آخر رابط فيديو منسوخ على الكليبورد */
async function clipboardVideoUrl() {
  const current = await rememberClipboardUrl();
  if (current) return current;
  // احتياط: آخر رابط شفناه قبل نص ساعة
  if (lastClipboardUrl && Date.now() - lastClipboardAt < 30 * 60 * 1000) return lastClipboardUrl;
  return '';
}

/**
 * نسأل عن اسم الفيديو ومكان الحفظ.
 * أول شي بنجيب عنوان الفيديو من الرابط، وبعدها بنفتح نافذة حفظ
 * (اسم الملف + المجلد بنفس النافذة).
 */
async function askVideoDestination(url, targetId, signal) {
  const target = downloadTarget(targetId);
  const ext = target.ext || 'mp4';
  const dir = normalizePath(prefs.downloadDir || app.getPath('videos'));

  updateHud({
    status: 'preparing',
    title: 'جارٍ تجهيز الرابط…',
    sub: hostOf(url),
    detail: 'جارٍ قراءة اسم الفيديو…',
    percent: 0,
    indeterminate: true,
    canCancel: true,
  });

  const rawTitle = await fetchTitle(url, signal ? { signal } : undefined);
  if (signal && signal.aborted) return null;
  const base = safeFileBase(rawTitle || 'فيديو');
  const defaultPath = path.join(dir, `${base}.${ext}`);

  if (SKIP_SAVE_DIALOG) {
    return { outFile: defaultPath, dir };
  }

  const res = await showNativeDialog(
    'save',
    {
      title: 'حفظ الفيديو — غيّر الاسم أو المجلد',
      buttonLabel: 'تنزيل',
      defaultPath,
      filters:
        ext === 'mp3'
          ? [{ name: 'صوت MP3', extensions: ['mp3'] }]
          : [{ name: 'فيديو MP4', extensions: ['mp4'] }],
    },
    { useOverlayParent: false }
  );

  if (res.canceled || !res.filePath) {
    diag('download-cancel', {});
    testLog('download-cancel', {});
    return null;
  }

  const outFile = withTargetExt(res.filePath, `.${ext}`);
  return { outFile, dir: path.dirname(outFile) };
}

async function runDownloadJob(url, targetId, point) {
  if (currentJob) return;
  currentJob = `download:${targetId}`;
  keepOpen = false;
  clearTimeout(hideTimer);
  // نتأكد إنه طبقة الدولاب السفلية مخفية تماماً — الـ Dynamic Island العلوي فقط يظهر أثناء التنزيل
  hideOverlay();
  const controller = new AbortController();
  downloadAbort = controller;
  registerDownloadEscape();
  testLog('download', { target: targetId, host: hostOf(url) });
  diag('download', { target: targetId, host: hostOf(url) });

  const label = (DOWNLOAD_TARGETS.find((t) => t.id === targetId) || {}).label || '';
  showHud(
    {
      status: 'preparing',
      title: 'جارٍ تجهيز الرابط…',
      sub: label || hostOf(url),
      detail: 'جارٍ قراءة اسم الفيديو…',
      percent: 0,
      indeterminate: true,
      canCancel: true,
    },
    point
  );

  let dest = null;
  try {
    dest = await askVideoDestination(url, targetId, controller.signal);
    if (!dest || controller.signal.aborted) {
      diag('download-cancel', { source: controller.signal.aborted ? 'abort' : 'dialog' });
      testLog(controller.signal.aborted ? 'download-cancelled' : 'download-cancel', { target: targetId });
      currentJob = null;
      hideHud();
      return;
    }

    prefs.downloadDir = dest.dir;
    savePrefs();

    const fileName = path.basename(dest.outFile);
    if (hudWin && !hudWin.isDestroyed() && hudWin.isVisible()) {
      updateHud({
        status: 'downloading',
        title: 'جارٍ تنزيل الفيديو…',
        sub: label || hostOf(url),
        detail: fileName,
        percent: 0,
        indeterminate: true,
        canCancel: true,
      });
    } else {
      showHud(
        {
          status: 'downloading',
          title: 'جارٍ تنزيل الفيديو…',
          sub: label || hostOf(url),
          detail: fileName,
          percent: 0,
          indeterminate: true,
          canCancel: true,
        },
        point
      );
    }

    setTimeout(() => {
      let focused = false;
      let focusable = false;
      try {
        focused = hudWin && !hudWin.isDestroyed() ? hudWin.isFocused() : false;
        focusable =
          hudWin && !hudWin.isDestroyed() && typeof hudWin.isFocusable === 'function'
            ? hudWin.isFocusable()
            : false;
      } catch (_) {
        /* تجاهل */
      }
      testLog('download-progress-mode', {
        clickThrough: true,
        focused,
        focusable,
        hud: true,
      });
    }, 80);

    let lastSentAt = 0;
    let lastSentPct = -1;
    let lastSentStage = '';
    let lastSentNote = '';

    const result = await downloadVideo({
      url,
      outFile: dest.outFile,
      targetId,
      signal: controller.signal,
      onProgress: (p) => {
        if (!p) return;
        const pct = clampPercent(p.percent);
        const hasPct = !!p.hasProgress || (Number.isFinite(Number(p.percent)) && Number(p.percent) > 0);
        const stage = p.stage || 'downloading';
        const note = p.note || '';
        const now = Date.now();
        const important =
          stage !== lastSentStage ||
          note !== lastSentNote ||
          pct >= 99.9 ||
          Math.abs(pct - lastSentPct) >= 0.5 ||
          now - lastSentAt >= 80;
        if (!important) return;
        lastSentAt = now;
        lastSentPct = pct;
        lastSentStage = stage;
        lastSentNote = note;

        const detail = formatDownloadDetail({
          note,
          speed: p.speed,
          eta: p.eta,
          fileName: p.file ? path.basename(p.file) : fileName,
        });
        updateHud({
          status: 'downloading',
          title: p.title || 'جارٍ تنزيل الفيديو…',
          sub: label || hostOf(url),
          detail: detail || fileName,
          percent: pct,
          indeterminate: !hasPct,
          canCancel: true,
        });
      },
    });

    const outFile = (result.outputs && result.outputs[0]) || dest.outFile;
    updateHud({
      status: 'done',
      title: 'تم تنزيل الفيديو',
      sub: label || hostOf(url),
      detail: path.basename(outFile),
      filePath: outFile,
      percent: 100,
      indeterminate: false,
      canCancel: false,
    });
    scheduleHudAutoHide(6500);
    testLog('download-done', { target: targetId, outputs: result.outputs.length });
    diag('download-done', { target: targetId, outputs: result.outputs.length });
  } catch (err) {
    const message = String((err && err.message) || err);
    const cancelled = !!(controller.signal.aborted || (err && err.cancelled));
    if (cancelled) {
      const src = controller.signal.aborted ? 'user' : 'internal';
      diag('download-cancelled', { target: targetId, source: src });
      testLog('download-cancelled', { target: targetId, source: src });
      currentJob = null;
      hideHud();
      return;
    }
    reportError('run-download', err, {
      path: dest ? dest.outFile || dest.dir : '',
      drive: dest ? driveLabel(dest.outFile || dest.dir) : '',
      exitCode: err && err.exitCode,
      tool: 'yt-dlp',
    });
    updateHud({
      status: 'error',
      title: 'تعذّر تنزيل الفيديو',
      sub: hostOf(url),
      detail: message,
      percent: 0,
      indeterminate: false,
      canCancel: false,
    });
    scheduleHudAutoHide(7500);
    testLog('download-error', { target: targetId, message });
    diag('download-error', { target: targetId, message });
  } finally {
    if (downloadAbort === controller) downloadAbort = null;
    unregisterDownloadEscape();
    currentJob = null;
  }
}

/** اختصار تنزيل الفيديو المحفوظ: نقرأ آخر رابط منسوخ ونفتح دولاب التنزيل */
async function downloadFromClipboard() {
  if (currentJob || downloadOpening) return;

  // إذا الدولاب مفتوح أصلاً ما منعيد فتحه (ضغط مطوّل على V)
  if (pending && pending.mode === 'download' && overlayWin && overlayWin.isVisible()) return;

  downloadOpening = true;
  try {
    const url = await clipboardVideoUrl();
    if (!url) {
      const text = await clipboardText();
      diag('download-no-url', { len: text.length, head: text.slice(0, 60) });
      try {
        if (tray) {
          tray.displayBalloon({
            title: 'ما في رابط منسوخ',
            content: `انسخ رابط الفيديو (Ctrl+C) وبعدها اضغط ${formatShortcut(prefs.shortcuts.download)}.`,
            iconType: 'info',
            noSound: true,
          });
        }
      } catch (_) {
        /* تجاهل */
      }
      return;
    }

    diag('download-url', { host: hostOf(url) });
    testLog('download-url', { host: hostOf(url) });
    showOverlay('download', [], screen.getCursorScreenPoint(), { url });
  } catch (err) {
    diag('download-open-error', { message: String((err && err.message) || err) });
  } finally {
    downloadOpening = false;
  }
}

/* ------------------------------ Refresh ---------------------------------- */

/** نعيد تشغيل البرنامج من قائمة الأيقونة (لتطبيق تحديث أو إعدادات جديدة) */
function refreshApp() {
  if (currentJob) {
    try {
      if (tray) {
        tray.displayBalloon({
          title: 'في عملية شغّالة',
          content: 'استنّى تخلص العملية الحالية، وبعدها اضغط Refresh.',
          iconType: 'info',
          noSound: true,
        });
      }
    } catch (_) {
      /* تجاهل */
    }
    return;
  }
  diag('refresh', {});
  // النسخة المحمولة لازم تعيد تشغيل ملف الـ exe الأصلي، مش نسخة الـ temp
  const portableExe = normalizePath(process.env.PORTABLE_EXECUTABLE_FILE);
  if (portableExe && fs.existsSync(portableExe)) {
    app.relaunch({ execPath: portableExe, args: [] });
  } else {
    app.relaunch();
  }
  app.exit(0);
}

/* --------------------------- اختيار من المستكشف -------------------------- */

/* PowerShell يطبع كل مسار محدَّد بصيغة FC_PATH:<base64 UTF-8> عشان المسافات
   والحروف العربية ومسارات UNC/الطويلة توصل من غير أي تشويه بالترميز.
   بيدعم نوافذ المستكشف وأيقونات سطح المكتب (بما فيه Desktop المُعاد توجيهه لـ OneDrive). */
const EXPLORER_SELECTION_SCRIPT = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class FcWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
}
"@
function Emit-FcPath([string]$p) {
  if (-not $p) { return }
  $b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))
  Write-Output "FC_PATH:$b"
}
function Emit-FcErr([string]$prefix, [string]$m) {
  $b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$m))
  Write-Output ($prefix + ':' + $b)
}
function Read-DesktopSelection($Shell) {
  try {
    Add-Type -AssemblyName UIAutomationClient
    Add-Type -AssemblyName UIAutomationTypes
    $rootEl = [System.Windows.Automation.AutomationElement]::RootElement
    $deskWin = $rootEl.FindFirst([System.Windows.Automation.TreeScope]::Children,
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Progman')))
    if (-not $deskWin) {
      $deskWin = $rootEl.FindFirst([System.Windows.Automation.TreeScope]::Children,
        (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'WorkerW')))
    }
    if (-not $deskWin) { return }
    $deskPath = ''
    try { $deskPath = [string]$Shell.Namespace(0).Self.Path } catch { }
    $listCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::List)
    $lists = $deskWin.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listCond)
    foreach ($l in $lists) {
      try {
        $sel = $l.GetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern)
        foreach ($it in $sel.GetSelection()) {
          $name = [string]$it.Current.Name
          if (-not $name) { continue }
          $full = if ($deskPath) { Join-Path $deskPath $name } else { $name }
          if (Test-Path -LiteralPath $full) { Emit-FcPath $full }
        }
      } catch { }
    }
  } catch {
    Emit-FcErr 'FC_WERR' $_.Exception.Message
  }
}
try {
  $fg = [FcWin]::GetForegroundWindow()
  $root = [FcWin]::GetAncestor($fg, 2)
  $targets = New-Object System.Collections.Generic.List[Int64]
  if ($fg -ne [IntPtr]::Zero) { $targets.Add($fg.ToInt64()) }
  if ($root -ne [IntPtr]::Zero -and $root -ne $fg) { $targets.Add($root.ToInt64()) }
  $sh = New-Object -ComObject Shell.Application
  foreach ($w in $sh.Windows()) {
    try {
      if ($targets.Contains([int64]$w.HWND)) {
        $doc = $w.Document
        if ($null -eq $doc) { continue }
        foreach ($i in $doc.SelectedItems()) { Emit-FcPath ([string]$i.Path) }
      }
    } catch {
      Emit-FcErr 'FC_WERR' $_.Exception.Message
    }
  }
  $rootCls = ''
  if ($root -ne [IntPtr]::Zero) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][FcWin]::GetClassName($root, $sb, 256)
    $rootCls = $sb.ToString()
  }
  if ($rootCls -eq 'Progman' -or $rootCls -eq 'WorkerW') {
    Read-DesktopSelection $sh
  }
  Write-Output 'FC_OK'
} catch {
  Emit-FcErr 'FC_ERR' $_.Exception.Message
}
`;

function decodeBase64Utf8(value) {
  try {
    return Buffer.from(String(value || '').trim(), 'base64').toString('utf8');
  } catch (_) {
    return '';
  }
}

function parseSelectionOutput(stdout) {
  const paths = [];
  const errors = [];
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('FC_PATH:')) {
      const p = normalizePath(decodeBase64Utf8(line.slice(8)));
      if (p) paths.push(p);
    } else if (line.startsWith('FC_ERR:')) {
      errors.push(decodeBase64Utf8(line.slice(7)));
    } else if (line.startsWith('FC_WERR:')) {
      errors.push(decodeBase64Utf8(line.slice(8)));
    }
  }
  return { paths: normalizePaths(paths), errors: errors.filter(Boolean) };
}

function explorerSelection() {
  // خطاف اختبار فقط: محاكاة تحديد ملفات من المستكشف (يفيد اختبار محرّكات الأقراص غير C:)
  if (process.env.CONVERTER_TEST_SELECTION) {
    const files = normalizePaths(process.env.CONVERTER_TEST_SELECTION.split('|'));
    diag('explorer-selection', { source: 'test', files: files.length, drives: [...new Set(files.map(driveLabel))] });
    return Promise.resolve(files);
  }

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', EXPLORER_SELECTION_SCRIPT],
      { timeout: 10000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const parsed = parseSelectionOutput(stdout);
        if (err) {
          reportError('explorer-selection', err, {
            tool: 'powershell.exe',
            path: '',
            exitCode: typeof err.code === 'number' ? err.code : '',
            stderr: String(stderr || '').slice(-600),
          });
          if (parsed.paths.length) resolve(parsed.paths);
          else resolve([]);
          return;
        }
        if (parsed.errors.length) {
          reportError('explorer-selection-inner', new Error(parsed.errors.join(' | ')), {
            tool: 'Shell.Application',
            path: parsed.paths[0] || '',
            drive: parsed.paths[0] ? driveLabel(parsed.paths[0]) : '',
          });
        }
        if (parsed.paths.length) {
          diag('explorer-selection', {
            files: parsed.paths.length,
            drives: [...new Set(parsed.paths.map(driveLabel))],
          });
        }
        resolve(parsed.paths);
      }
    );
  });
}

async function convertSelectionOrPick() {
  const selected = normalizePaths(await explorerSelection());
  testLog('selection', { files: selected.length, drives: [...new Set(selected.map(driveLabel))] });
  if (selected.length) {
    showOverlay('menu', selected, screen.getCursorScreenPoint());
  } else {
    await pickFiles();
  }
}

async function pickFiles() {
  const res = await dialog.showOpenDialog({
    title: 'اختر ملفات للتحويل',
    buttonLabel: 'اختيار',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'صور', extensions: ['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif', 'dng'] },
      { name: 'مستندات', extensions: ['pdf', 'docx'] },
      {
        name: 'فيديو وصوت',
        extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'wmv', 'flv', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'],
      },
      { name: 'أرشيفات (RAR ينفك لـ ZIP)', extensions: ['rar', 'zip', '7z'] },
      { name: 'كل الملفات (للضغط ZIP/RAR)', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths || !res.filePaths.length) return;
  const picked = normalizePaths(res.filePaths);
  if (!picked.length) return;
  showOverlay('menu', picked, screen.getCursorScreenPoint());
}

/* --------------------- رصد السحب + اختصار التحويل عالمستوى ------------------ */

let hook = null;
const hookInfo = { ready: false, error: null, arms: 0, lastArm: null, startedAt: null };

function currentConvertShortcut() {
  const sc = parseShortcut(prefs.shortcuts && prefs.shortcuts.convert);
  return sc || parseShortcut(DEFAULT_SHORTCUTS.convert);
}

function startGestureWatcher() {
  try {
    const { uIOhook } = require('uiohook-napi');
    hook = uIOhook;

    // 4 بكسل بس = الدولاب يفتح بسرعة أول ما يتحرك الماوس مع اختصار التحويل
    const ARM_DISTANCE = 4;
    const st = {
      down: false,
      x: 0,
      y: 0,
      lastX: 0,
      lastY: 0,
      armed: false,
      moved: false,
      shift: false,
      held: { Ctrl: false, Alt: false, Shift: false, Win: false },
      // نتيجة فحص الملف: pending | file | other | unavailable | bypass
      gate: 'unknown',
      armWanted: false,
      probeId: 0,
    };

    function activeMouseShortcut() {
      const sc = currentConvertShortcut();
      return sc && sc.type === 'mouse' ? sc : null;
    }

    function mergeEventModifiers(e) {
      if (!e) return;
      if (e.shiftKey) st.held.Shift = true;
      if (e.ctrlKey) st.held.Ctrl = true;
      if (e.altKey) st.held.Alt = true;
      if (e.metaKey) st.held.Win = true;
      st.shift = !!(st.held.Shift || e.shiftKey);
    }

    function modifierState(e) {
      return {
        ctrl: !!(st.held.Ctrl || (e && e.ctrlKey)),
        alt: !!(st.held.Alt || (e && e.altKey)),
        shift: !!(st.held.Shift || (e && e.shiftKey)),
        meta: !!(st.held.Win || (e && e.metaKey)),
      };
    }

    /**
     * نفتح الدولاب بس إذا كانت المسكة بدأت فوق ملف.
     * - pending: لسا عم نفحص — منستنى النتيجة
     * - other: المسكة مش على ملف → ما في دولاب
     * - file / unavailable / bypass: منفتح
     */
    function armIfAllowed(phys) {
      if (st.armed) return;
      if (st.gate === 'other') {
        diag('filecheck-skip', { x: phys.x, y: phys.y });
        st.armWanted = false;
        return;
      }
      if (st.gate === 'pending') {
        st.armWanted = true;
        return;
      }
      st.armed = true;
      st.armWanted = false;
      armWheel({ x: phys.x, y: phys.y });
    }

    function startFileCheck(e) {
      st.probeId += 1;
      const id = st.probeId;

      if (ALLOW_ANY_DRAG) {
        st.gate = 'bypass';
        return;
      }

      st.gate = 'pending';
      fileProbe.start();
      fileProbe.probe(e.x, e.y).then((onFile) => {
        if (id !== st.probeId || !st.down) return; // مسكة جديدة أو انتهت — ما تهمنا
        st.gate = onFile === null ? 'unavailable' : onFile ? 'file' : 'other';
        const event = onFile === null ? 'filecheck-fallback' : 'filecheck';
        const info = {
          onFile,
          gate: st.gate,
          x: e.x,
          y: e.y,
          moved: st.moved,
          shift: st.shift,
        };
        diag(event, info);
        testLog(event, info);
        if (st.armWanted && st.gate !== 'other') {
          st.armWanted = false;
          st.armed = true;
          diag('arm-after-check', { gate: st.gate, x: st.lastX, y: st.lastY });
          armWheel({ x: st.lastX, y: st.lastY });
        }
      });
    }

    hook.on('mousedown', (e) => {
      // أزرار الماوس الإضافية (X1/X2) وقت تسجيل اختصار بالإعدادات:
      // بنبعت الزر لنافذة الإعدادات بس، بدون ما نلمس أي نقرات تانية.
      if (settingsRecording && settingsWin && !settingsWin.isDestroyed() && e.button >= 4) {
        try {
          settingsWin.webContents.send('settings:capture-mouse', {
            button: e.button - 1,
            ctrlKey: !!e.ctrlKey,
            altKey: !!e.altKey,
            shiftKey: !!e.shiftKey,
            metaKey: !!e.metaKey,
          });
        } catch (_) {
          /* تجاهل */
        }
      }
      if (capturePaused()) return;
      // نقرات جوّا الدولاب (اختيار صيغة/أزرار) ما تتحسب اختصار
      if (cursorOverOverlay()) return;

      // اختصار تنزيل الفيديو ممكن يكون بزر ماوس كمان
      const dl = parseShortcut(prefs.shortcuts && prefs.shortcuts.download);
      if (
        dl &&
        dl.type === 'mouse' &&
        e.button === mouseButtonForHook(dl) &&
        matchesModifiers(dl, modifierState(e))
      ) {
        testLog('hook-download', { button: e.button });
        diag('hook-download', { button: e.button });
        downloadFromClipboard();
      }

      const sc = activeMouseShortcut();
      if (!sc) return;
      const wantButton = mouseButtonForHook(sc);
      if (!wantButton || e.button !== wantButton) return;
      st.down = true;
      st.armed = false;
      st.moved = false;
      st.armWanted = false;
      mergeEventModifiers(e);
      st.x = e.x;
      st.y = e.y;
      st.lastX = e.x;
      st.lastY = e.y;
      testLog('hook-down', {
        x: e.x,
        y: e.y,
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        meta: e.metaKey,
      });
      diag('mouse-down', {
        x: e.x,
        y: e.y,
        button: e.button,
        shift: !!e.shiftKey,
        ctrl: !!e.ctrlKey,
        alt: !!e.altKey,
        meta: !!e.metaKey,
      });
      startFileCheck(e);
    });

    hook.on('mousemove', (e) => {
      if (capturePaused()) return;
      if (!st.down) return;
      const sc = activeMouseShortcut();
      if (!sc) return;
      st.lastX = e.x;
      st.lastY = e.y;
      mergeEventModifiers(e);
      const dx = e.x - st.x;
      const dy = e.y - st.y;
      if (!st.moved && Math.hypot(dx, dy) > ARM_DISTANCE) {
        st.moved = true;
        testLog('hook-moved', {
          x: e.x,
          y: e.y,
          shift: e.shiftKey,
          ctrl: e.ctrlKey,
          alt: e.altKey,
          meta: e.metaKey,
        });
      }
      if (!st.moved || st.armed) return;
      if (!matchesModifiers(sc, modifierState(e))) return;
      armIfAllowed({ x: e.x, y: e.y });
    });

    hook.on('mouseup', () => {
      if (!st.down) return;
      st.down = false;
      st.armWanted = false;
      testLog('hook-up', { mode: overlayMode });
      diag('mouse-up', { mode: overlayMode, job: currentJob || null });
      if (overlayMode === 'drop' && !currentJob) {
        // الفرصة الأخيرة: ممكن الإفلات يوصل بعد رفع الزر بلحظة
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          if (!currentJob && !keepOpen) hideOverlay();
        }, 900);
        sendToOverlay('wheel:mouseup', {});
      }
    });

    hook.on('keydown', (e) => {
      // Esc وقت تنزيل الفيديو = إلغاء فوري بدون ما نعلّق خيط الخطاف
      if (e.keycode === 1 && currentJob && String(currentJob).startsWith('download:')) {
        setImmediate(() => abortCurrentDownload('hook-escape'));
        return;
      }
      if (capturePaused()) return;
      const mod = modifierFromKeycode(e.keycode);
      if (!mod) return;
      st.held[mod] = true;
      if (mod === 'Shift') st.shift = true;
      const sc = activeMouseShortcut();
      if (!sc || sc.modifiers.indexOf(mod) < 0) return;
      testLog('hook-shift', { down: st.down, moved: st.moved, armed: st.armed, mod });
      // ضغط مفتاح التعديل المطلوب كافي — بدون انتظار حركة إضافية
      if (st.down && !st.armed && matchesModifiers(sc, modifierState(e))) {
        diag('shift-arm', {
          mod,
          moved: st.moved,
          gate: st.gate,
          x: st.lastX,
          y: st.lastY,
        });
        armIfAllowed({ x: st.lastX, y: st.lastY });
      }
    });

    hook.on('keyup', (e) => {
      if (capturePaused()) return;
      const mod = modifierFromKeycode(e.keycode);
      if (!mod) return;
      st.held[mod] = false;
      if (mod === 'Shift') st.shift = false;
      const sc = activeMouseShortcut();
      if (!sc || sc.modifiers.indexOf(mod) < 0) return;
      testLog('hook-shift-up', { mode: overlayMode, job: currentJob, mod });
      // ترك مفتاح التعديل = يسكّر الدولاب فوراً (إلا إذا التحويل صاير)
      st.armed = false;
      st.moved = false;
      st.armWanted = false;
      if (overlayMode === 'drop' && !currentJob) hideOverlay();
    });

    hook.start();
    hookInfo.ready = true;
    hookInfo.error = null;
    hookInfo.startedAt = Date.now();
    diag('hook-start', { ok: true });
  } catch (err) {
    reportError('hook-start', err, { path: __dirname, drive: driveLabel(__dirname) });
    hookInfo.ready = false;
    hookInfo.error = String((err && err.message) || err);
    diag('hook-start', { ok: false, message: hookInfo.error });
  }
}

function restartGestureWatcher(reason) {
  diag('hook-restart', { reason });
  stopGestureWatcher();
  try {
    if (hook && typeof hook.removeAllListeners === 'function') hook.removeAllListeners();
  } catch (_) {
    /* تجاهل */
  }
  hook = null;
  hookInfo.ready = false;
  startGestureWatcher();
}

/* إحداثيات الـ hook فيزيائية؛ نافذة الطبقة بتشتغل بالـ DIP */
function pointInsideSomeDisplay(p) {
  try {
    return screen.getAllDisplays().some((d) => {
      const b = d.bounds;
      return p.x >= b.x - 4 && p.x <= b.x + b.width + 4 && p.y >= b.y - 4 && p.y <= b.y + b.height + 4;
    });
  } catch (_) {
    return true;
  }
}

function dipPoint(phys) {
  if (!phys || (!isFinite(phys.x) && !isFinite(phys.y))) return screen.getCursorScreenPoint();
  let p = null;
  try {
    if (typeof screen.screenToDipPoint === 'function') {
      const conv = screen.screenToDipPoint({ x: Math.round(phys.x), y: Math.round(phys.y) });
      if (conv && isFinite(conv.x) && isFinite(conv.y)) p = conv;
    }
  } catch (_) {
    /* تجاهل ونكمّل بالطريقة التانية */
  }
  if (!p) {
    const raw = { x: Math.round(phys.x), y: Math.round(phys.y) };
    const d = screen.getDisplayNearestPoint(raw);
    const s = (d && d.scaleFactor) || 1;
    p = { x: raw.x / s, y: raw.y / s };
  }
  // إذا النقطة طلعت برّا كل الشاشات (DPI غلط مثلاً) منستعمل مؤشر النظام
  if (!pointInsideSomeDisplay(p)) {
    diag('dip-fallback', { phys, got: p });
    return screen.getCursorScreenPoint();
  }
  return p;
}

/** هل المؤشر فوق نافذة الدولاب المفتوحة؟ (نقراتها ما تتحسب اختصار) */
function cursorOverOverlay() {
  if (!overlayWin || overlayWin.isDestroyed() || !overlayWin.isVisible()) return false;
  try {
    const p = screen.getCursorScreenPoint();
    const b = overlayWin.getBounds();
    return p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
  } catch (_) {
    return false;
  }
}

function armWheel(phys) {
  if (currentJob) {
    diag('arm-blocked', { job: currentJob });
    return;
  }
  const p = phys ? dipPoint(phys) : screen.getCursorScreenPoint();
  hookInfo.arms += 1;
  hookInfo.lastArm = Date.now();
  testLog('arm', { x: p.x, y: p.y, scale: screen.getDisplayNearestPoint(p).scaleFactor || 1 });
  diag('arm', { x: p.x, y: p.y, scale: screen.getDisplayNearestPoint(p).scaleFactor || 1, phys });
  showOverlay('drop', [], p);
}

function stopGestureWatcher() {
  try {
    if (hook) hook.stop();
  } catch (_) {
    /* تجاهل */
  }
}

/* --------------------------------- التري --------------------------------- */

function appExePath() {
  // بالنسخة المحمولة، مسار process.execPath مؤقت — لازم نستخدم ملف الـ exe الأصلي
  return normalizePath(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
}

function isAutoLaunch() {
  try {
    return app.getLoginItemSettings({ path: appExePath() }).openAtLogin;
  } catch (_) {
    return false;
  }
}

function setAutoLaunch(enabled) {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled, path: appExePath(), args: [] });
  } catch (err) {
    dialog.showMessageBox({
      type: 'warning',
      title: 'التشغيل مع الويندوز',
      message: 'ما قدرنا نضبط التشغيل التلقائي',
      detail: String((err && err.message) || err),
      buttons: ['حسناً'],
    });
  }
}

function showDiagnosticsStatus() {
  let probeState = 'غير متاح — الدولاب بيفتح مع أي سحب';
  if (ALLOW_ANY_DRAG) probeState = 'ملغي (وضع الاختبار)';
  else if (fileProbe.available) probeState = 'شغّال ✓';

  const lines = [
    `إصدار البرنامج: ${app.getVersion()}`,
    `رصد الماوس واختصار التحويل (${formatShortcut(prefs.shortcuts.convert)}): ${hookInfo.ready ? 'شغّال ✓' : 'متوقف ✗'}`,
    `فحص "فوق ملف": ${probeState}`,
  ];
  lines.push(`صيغ الدولاب: ${wheelTargets().map((t) => t.label).join(' · ')}`);
  if (hookInfo.error) lines.push(`خطأ الرصد: ${hookInfo.error}`);
  if (hookInfo.startedAt) lines.push(`بدأ الرصد: ${new Date(hookInfo.startedAt).toLocaleString('ar')}`);
  lines.push(`مرات فتح الدولاب: ${hookInfo.arms}`);
  lines.push(
    hookInfo.lastArm
      ? `آخر مرة فتح: ${new Date(hookInfo.lastArm).toLocaleString('ar')}`
      : 'ما فتح الدولاب ولا مرة بهذه الجلسة'
  );
  lines.push('');
  lines.push('إذا الدولاب ما بيفتح: سكّر البرنامج من "الخروج" وشغّله من جديد، وتأكد إنه شغّال جنب الساعة.');
  lines.push(`سجل التشخيص: ${diagFilePath()}`);

  dialog
    .showMessageBox({
      type: hookInfo.ready ? 'info' : 'warning',
      title: 'حالة محوّل الملفات',
      message: hookInfo.ready ? 'الرصد شغّال' : 'الرصد متوقف',
      detail: lines.join('\n'),
      buttons: ['فتح السجل', 'إغلاق'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    .then((r) => {
      if (r.response === 0) shell.openPath(diagFilePath());
    });
}

function createTray() {
  const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
  const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img);
  tray.setToolTip('CyBorg Converter C²');

  const build = () =>
    Menu.buildFromTemplate([
      {
        label: 'التشغيل مع ويندوز',
        type: 'checkbox',
        checked: isAutoLaunch(),
        click: (item) => {
          setAutoLaunch(item.checked);
          tray.setContextMenu(build());
        },
      },
      { type: 'separator' },
      { label: 'Refresh', click: () => refreshApp() },
      { type: 'separator' },
      { label: 'الإعدادات', click: () => openSettings() },
      { label: 'الخروج', click: () => app.quit() },
    ]);

  tray.setContextMenu(build());
  tray.on('double-click', () => pickFiles());

  const firstRun = !prefs.seenIntro;
  const versionChanged = prefs.lastVersion !== app.getVersion();
  if (firstRun || versionChanged) {
    prefs.seenIntro = true;
    prefs.lastVersion = app.getVersion();
    savePrefs();
    const convertLabel = formatShortcut(prefs.shortcuts.convert);
    const downloadLabel = formatShortcut(prefs.shortcuts.download);
    setTimeout(() => {
      try {
        tray.displayBalloon({
          title: firstRun ? 'محوّل الملفات جاهز' : 'تم تحديث محوّل الملفات',
          content: firstRun
            ? `اسحب أي ملف من المستكشف وطبّق ${convertLabel} وأنت بتسحب — بيطلع الدولاب. ومنه بتختار PDF أو DOC أو صورة أو HEIC/DNG أو ZIP/RAR أو صوت.`
            : `النسخة ${app.getVersion()} شغّالة جنب الساعة. انسخ رابط فيديو واضغط ${downloadLabel}، وبتقدر تختار 1080p أو MP3.`,
          iconType: 'info',
          noSound: true,
        });
      } catch (_) {
        /* بعض الأنظمة ما بتدعم البالون */
      }
    }, 1200);
  }
}

function showHelp() {
  const convertLabel = formatShortcut(prefs.shortcuts.convert);
  const downloadLabel = formatShortcut(prefs.shortcuts.download);
  dialog.showMessageBox({
    type: 'info',
    title: 'كيف تستعمل محوّل الملفات',
    message: `اسحب وطبّق ${convertLabel}`,
    detail:
      '١. من المستكشف، امسك الملف بالماوس وابدأ تسحبه.\n' +
      `٢. وأنت ساحب، طبّق اختصار التحويل (${convertLabel}) — بيطلع دولاب الصيغ حوالين المؤشر (بسرعة).\n` +
      '٣. أفلت الملف فوق الصيغة اللي بدك إياها:\n' +
      '     PDF · DOC (وورد) · PNG · JPG · HEIC · DNG · ZIP · RAR (ضغط) · MP3 · WAV\n' +
      '٤. بتطلعلك نافذة حفظ: غيّر اسم الملف واختار المجلد اللي بدك تحفظ فيه، وبعدها التحويل بيبدأ.\n' +
      '     إذا الناتج أكتر من ملف (PDF ← صور مثلاً)، بتختار مجلد الحفظ بس.\n\n' +
      '٥. بدك تشيل أو تضيف صيغ من الدولاب، أو تغيّر الاختصارات؟ من أيقونة البرنامج جنب الساعة اختار "الإعدادات".\n' +
      '     لازم تختار صيغة وحدة على الأقل.\n\n' +
      `لو تركت مفاتيح اختصار التحويل (${convertLabel}) قبل الإفلات، الدولاب بيسكّر — طبّقها مرة تانية وبيرجع.\n\n` +
      'الدولاب بيفتح بس إذا مسكت الملف بالماوس من المستكشف — إذا ضغطت على الفراغ أو على نافذة تانية ما بيفتح.\n\n' +
      'أمثلة: صورة ← PDF أو وورد أو PNG/JPG/HEIC/DNG، PDF ← صور أو وورد، وورد ← PDF، فيديو ← MP3/WAV، أي ملف/مجلد ← ZIP أو RAR.\n' +
      'فك الضغط: إذا سحبت ملف ZIP أو RAR وضغطت ZIP أو RAR — أو أفلته بأي مكان بالدولاب — بينفك جوّا مجلد باسم الأرشيف جوّا مجلد الحفظ اللي بتختاره.\n' +
      'RAR: الضغط بملف .rar بيحتاج برنامج WinRAR منصّب على الجهاز. أما الفك فما بيحتاج WinRAR — ZIP و RAR بينفكّوا بدون برامج.\n' +
      'HEIC/DNG: القراءة أو التحويل لـ HEIC/DNG ممكن يحتاج أدوات خارجية (ImageMagick / heif-convert / LibRaw) حسب الجهاز.\n\n' +
      'بديل: Ctrl+Alt+C يحوّل الملفات المحددة في المستكشف، أو من أيقونة البرنامج جنب الساعة.\n' +
      `تنزيل فيديو: انسخ رابط الفيديو (يوتيوب · يوتيوب شورتس · تيك توك · انستغرام · فيسبوك · أي موقع تاني) واضغط ${downloadLabel} —\n` +
      '     بيطلع دولاب التنزيل: 1080p أو 720p أو 480p أو 360p أو MP4 (أفضل جودة) أو MP3.\n' +
      '     بعد ما تختار، بتطلع نافذة حفظ: غيّر اسم الملف واختار مجلد الحفظ قبل ما يبدأ التنزيل.\n' +
      '     الفيديوهات العامة فقط — اللي بدها تسجيل دخول ما بتنزل.\n' +
      'إذا الدولاب ما فتح: سكّر البرنامج من "الخروج" وشغّله من جديد.',
    buttons: ['تمام'],
    noLink: true,
  });
}

/* --------------------------------- الأحداث ------------------------------- */
function registerIpc() {
  ipcMain.handle('overlay:ready', () => pending);

  ipcMain.on('overlay:pick', (_e, targetId) => {
    if (!pending) return;
    if (pending.mode === 'download') {
      const url = pending.url;
      const pt = screen.getCursorScreenPoint();
      hideOverlay();
      if (url) runDownloadJob(url, targetId, pt);
      return;
    }
    runJob(pending.files, targetId);
  });

  ipcMain.on('overlay:drop', (_e, data) => {
    const files = normalizePaths((data && data.files) || []);
    const targetId = data && data.target;
    if (!files.length) {
      hideOverlay();
      return;
    }
    if (!targetId) {
      hideOverlay();
      return;
    }
    diag('drop', {
      files: files.length,
      target: targetId,
      kinds: files.map(kindOf).join(','),
      drives: [...new Set(files.map(driveLabel))],
    });
    pending = { ...(pending || {}), files };
    runJob(files, targetId);
  });

  ipcMain.on('overlay:noFiles', () => {
    // المستخدم كان بيسحب شي غير ملفات (تحديد نص مثلاً)
    if (overlayMode === 'drop' && !currentJob) hideOverlay();
  });

  ipcMain.on('overlay:cancel', () => {
    if (currentJob) {
      // التحويل العادي ما بينلغي، بس تنزيل الفيديو بينلغي فوراً
      if (String(currentJob).startsWith('download:')) abortCurrentDownload('cancel');
      return;
    }
    hideOverlay();
  });

  ipcMain.handle('hud:ready', () => hudState);

  ipcMain.on('hud:cancel', () => {
    abortCurrentDownload('hud-cancel');
  });

  ipcMain.on('hud:dismiss', () => {
    hideHud();
  });

  ipcMain.on('hud:reveal', (_e, filePath) => {
    const target = normalizePath(filePath);
    if (!target) {
      hideHud();
      return;
    }
    fsp
      .access(target)
      .then(() => {
        try {
          shell.showItemInFolder(target);
        } catch (_) {
          /* تجاهل */
        }
      })
      .catch(() => {})
      .finally(() => hideHud());
  });

  /* ----------------------------- الإعدادات ----------------------------- */

  ipcMain.handle('settings:get', () => ({
    formats: normalizeWheelOrder(prefs.wheelOrder).map((id) => TARGETS[id]).filter(Boolean),
    defaultOrder: [...ORDER],
    enabled: wheelFormatIds(),
    shortcuts: { ...prefs.shortcuts },
    defaults: { ...DEFAULT_SHORTCUTS },
  }));

  ipcMain.handle('settings:save', (_e, payload) => {
    const isPayload = payload && !Array.isArray(payload) && typeof payload === 'object';
    const rawIds = isPayload ? payload.formats : payload;
    const nextOrder = normalizeWheelOrder(
      isPayload && Array.isArray(payload.order) ? payload.order : prefs.wheelOrder
    );
    const list = normalizeWheelFormats(rawIds, nextOrder);
    if (!list.length) {
      diag('settings-save-rejected', { reason: 'empty', ids: rawIds });
      return { ok: false, error: 'لازم تختار صيغة وحدة على الأقل للدولاب.' };
    }

    let nextShortcuts = { ...prefs.shortcuts };
    if (isPayload && payload.shortcuts) {
      const raw = {
        convert: payload.shortcuts.convert,
        download: payload.shortcuts.download,
      };
      for (const action of ['convert', 'download']) {
        const err = validateShortcut(action, raw[action]);
        if (err) {
          diag('settings-save-rejected', { reason: 'shortcut', action });
          return { ok: false, error: err };
        }
      }
      nextShortcuts = normalizeShortcuts(raw);
      // منع اختصارين متطابقين (كيبورد أو ماوس)
      const c = parseShortcut(nextShortcuts.convert);
      const d = parseShortcut(nextShortcuts.download);
      if (c && d && c.canonical === d.canonical) {
        return { ok: false, error: 'اختصار التحويل واختصار التنزيل ما بيقدروا يكونوا نفس الشي.' };
      }
      if (
        (c && c.type === 'key' && isSelectionHotkey(c.canonical)) ||
        (d && isSelectionHotkey(d.canonical))
      ) {
        return { ok: false, error: 'هذا الاختصار محجوز لتحويل الملفات المحددة — اختار تركيبة تانية.' };
      }
    }

    prefs.wheelFormats = list;
    prefs.wheelOrder = nextOrder;
    prefs.formatsVersion = FORMATS_VERSION;
    prefs.shortcuts = nextShortcuts;
    savePrefs();
    applyShortcutSettings();
    diag('settings-save', { formats: list, order: nextOrder, shortcuts: { ...prefs.shortcuts } });
    testLog('settings-save', { formats: list, order: nextOrder, shortcuts: { ...prefs.shortcuts } });
    return { ok: true, enabled: list, order: nextOrder, shortcuts: { ...prefs.shortcuts } };
  });

  // حفظ الترتيب فوراً عند السحب والإفلات (قبل ما يضغط المستخدم «حفظ الإعدادات»)
  ipcMain.handle('settings:reorder', (_e, order) => {
    const nextOrder = normalizeWheelOrder(order);
    if (!nextOrder.length) return { ok: false, error: 'ترتيب الصيغ غير صالح.' };
    prefs.wheelOrder = nextOrder;
    if (Array.isArray(prefs.wheelFormats)) {
      prefs.wheelFormats = normalizeWheelFormats(prefs.wheelFormats, nextOrder);
    }
    savePrefs();
    diag('settings-reorder', { order: nextOrder });
    testLog('settings-reorder', { order: nextOrder });
    return { ok: true, order: nextOrder, enabled: wheelFormatIds() };
  });

  ipcMain.on('settings:recording', (_e, recording) => {
    settingsRecording = !!recording && !!settingsWin && !settingsWin.isDestroyed();
  });

  ipcMain.on('settings:close', () => {
    settingsRecording = false;
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close();
  });

  ipcMain.on('settings:window', (_e, action) => {
    if (!settingsWin || settingsWin.isDestroyed()) return;
    try {
      // النافذة ثابتة الحجم: بس تصغير أو إغلاق (لا تكبير ولا استعادة)
      if (action === 'minimize') settingsWin.minimize();
      else if (action === 'close') settingsWin.close();
    } catch (err) {
      reportError('settings-window', err, { path: __dirname, drive: driveLabel(__dirname), action });
    }
  });

  /* ------------------------------ التحديثات ------------------------------ */

  ipcMain.handle('app:font-config', () => {
    try {
      return JSON.parse(JSON.stringify(fontConfig));
    } catch (_) {
      return null;
    }
  });

  ipcMain.handle('update:current', () => app.getVersion());

  ipcMain.handle('update:check', async () => {
    const mode = resolveUpdateMode(process.env);
    const apiBase = process.env.CONVERTER_UPDATE_API_BASE || undefined;
    try {
      const result = await checkForUpdates({
        currentVersion: app.getVersion(),
        mode,
        apiBase,
        token: process.env.CONVERTER_UPDATE_TOKEN || undefined,
        timeoutMs: 12000,
      });
      updateCheckResult = result;
      updateDownloaded = null;
      diag('update-check', {
        current: result.current,
        latest: result.latest,
        available: result.available,
        mode,
        asset: result.asset && result.asset.name,
      });
      return {
        ok: true,
        current: result.current,
        latest: result.latest,
        available: result.available,
        notes: result.notes || '',
        mode,
        assetName: result.asset ? result.asset.name : '',
        releaseUrl: result.releaseUrl || '',
      };
    } catch (err) {
      updateCheckResult = null;
      updateDownloaded = null;
      diag('update-check-error', {
        message: String((err && err.message) || err),
        code: (err && err.code) || '',
      });
      return { ok: false, error: updateErrorMessage(err) };
    }
  });

  ipcMain.handle('update:download', async () => {
    if (!updateCheckResult || !updateCheckResult.available) {
      return { ok: false, error: 'اعمل فحص للتحديثات أولاً.' };
    }
    const abort = new AbortController();
    updateAbort = abort;
    updateDownloaded = null;
    const destDir = path.join(app.getPath('userData'), 'updates');
    try {
      const downloaded = await downloadUpdate({
        checkResult: updateCheckResult,
        destDir,
        signal: abort.signal,
        timeoutMs: 30000,
        onProgress: (p) => {
          sendToSettings('update:status', {
            type: 'progress',
            percent: p.percent,
            transferred: p.transferred,
            total: p.total,
            bytesPerSecond: p.bytesPerSecond,
          });
        },
      });
      updateDownloaded = downloaded;
      diag('update-downloaded', {
        version: downloaded.version,
        name: downloaded.name,
        size: downloaded.size,
      });
      testLog('update-downloaded', {
        version: downloaded.version,
        name: downloaded.name,
        size: downloaded.size,
      });
      return {
        ok: true,
        version: downloaded.version,
        name: downloaded.name,
        size: downloaded.size,
      };
    } catch (err) {
      updateDownloaded = null;
      diag('update-download-error', {
        message: String((err && err.message) || err),
        code: (err && err.code) || '',
      });
      return { ok: false, error: updateErrorMessage(err) };
    } finally {
      if (updateAbort === abort) updateAbort = null;
    }
  });

  ipcMain.on('update:install', () => {
    if (!updateDownloaded || !updateDownloaded.filePath) {
      sendToSettings('update:status', {
        type: 'error',
        message: 'ما في تحديث جاهز للتثبيت — نزّل التحديث أولاً.',
      });
      return;
    }
    const mode = resolveUpdateMode(process.env);
    const targetExe = normalizePath(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
    const version = updateDownloaded.version;
    diag('update-install', { version, mode, targetExe });
    sendToSettings('update:status', { type: 'installing', version });
    setImmediate(async () => {
      try {
        const res = await applyUpdate({
          version,
          assetPath: updateDownloaded.filePath,
          mode,
          targetExe,
          runningExe: normalizePath(process.execPath),
          productName: app.getName(),
          pid: process.pid,
          userDataDir: app.getPath('userData'),
          integrity: updateDownloaded.integrity,
          size: updateDownloaded.size,
          helperPath: path.join(__dirname, 'update-helper.ps1'),
          env: process.env,
        });
        if (!res || !res.ok) {
          const message = (res && res.error) || 'ما قدرنا نشغّل مساعد التحديث.';
          diag('update-install-failed', { error: message, code: (res && res.errorCode) || '' });
          sendToSettings('update:status', { type: 'error', message });
          return;
        }
        diag('update-install-spawned', {
          version,
          mode,
          helperPid: res.pid || 0,
          resultFile: res.resultFile || '',
          logFile: res.logFile || '',
        });
        testLog('update-install-spawned', { version, mode, helperPid: res.pid || 0 });
        sendToSettings('update:status', { type: 'installing', version });
        setTimeout(() => {
          try {
            app.quit();
          } catch (_) {
            app.exit(0);
          }
        }, 250);
        const force = setTimeout(() => {
          try {
            app.exit(0);
          } catch (_) {
            /* تجاهل */
          }
        }, 1800);
        if (force.unref) force.unref();
      } catch (err) {
        const info = reportError('update-install', err, {
          path: updateDownloaded && updateDownloaded.filePath,
          drive: driveLabel(updateDownloaded && updateDownloaded.filePath),
          exitCode: '',
        });
        sendToSettings('update:status', {
          type: 'error',
          message: updateErrorMessage(err) || info.message,
        });
      }
    });
  });

  ipcMain.on('app:reveal', (_e, filePath) => {
    const target = normalizePath(filePath);
    if (!target) return;
    // إذا الناتج مجلد (فك أرشيف) منفتحه مباشرة، وإلا منبرز الملف — بدون فحص متزامن
    fsp
      .stat(target)
      .then((st) => {
        if (st.isDirectory()) {
          Promise.resolve(shell.openPath(target)).catch((err) =>
            reportError('app-reveal', err, { path: target, drive: driveLabel(target) })
          );
        } else {
          shell.showItemInFolder(target);
        }
      })
      .catch((err) => {
        diag('reveal-fallback', {
          path: target,
          drive: driveLabel(target),
          message: String((err && err.message) || err),
        });
        try {
          shell.showItemInFolder(target);
        } catch (_) {
          /* تجاهل */
        }
      });
  });

  ipcMain.on('app:open', (_e, filePath) => {
    const target = normalizePath(filePath);
    if (!target) return;
    Promise.resolve(shell.openPath(target)).then((errText) => {
      if (errText) reportError('app-open', new Error(String(errText)), { path: target, drive: driveLabel(target) });
    }).catch((err) => reportError('app-open', err, { path: target, drive: driveLabel(target) }));
  });
}

/* --------------------------------- التشغيل ------------------------------- */

const SELECTION_HOTKEY = 'CommandOrControl+Alt+C';
const SELECTION_HOTKEY_CANONICAL = (parseShortcut('Ctrl+Alt+C') || {}).canonical || '';
let registeredHotkeys = [];

/** هل الاختصار هو نفسه اختصار تحويل الملفات المحددة الثابت؟ */
function isSelectionHotkey(value) {
  const sc = parseShortcut(value);
  return !!sc && sc.type === 'key' && sc.canonical === SELECTION_HOTKEY_CANONICAL;
}

function unregisterHotkeys() {
  for (const accel of registeredHotkeys) {
    try {
      globalShortcut.unregister(accel);
    } catch (_) {
      /* تجاهل */
    }
  }
  registeredHotkeys = [];
}

function registerGlobalShortcut(accel, fn, type) {
  if (!accel || registeredHotkeys.indexOf(accel) >= 0) {
    diag(type, { ok: false, accelerator: accel, reason: 'duplicate' });
    return false;
  }
  let ok = false;
  try {
    ok = globalShortcut.register(accel, fn);
  } catch (_) {
    ok = false;
  }
  if (ok) {
    registeredHotkeys.push(accel);
    diag(type, { ok: true, accelerator: accel });
  } else {
    console.warn(`ما قدرنا نسجّل الاختصار ${accel}`);
    diag(type, { ok: false, accelerator: accel });
  }
  return ok;
}

function registerHotkey() {
  unregisterHotkeys();

  // نافذة الإعدادات مفتوحة = ما نسجّل اختصارات عالمية (عشان ما نمنع الكتابة/الضغط جوّاها)
  if (capturePaused() || (settingsWin && !settingsWin.isDestroyed())) return;

  const convertSc =
    parseShortcut(prefs.shortcuts.convert) || parseShortcut(DEFAULT_SHORTCUTS.convert);
  const downloadSc =
    parseShortcut(prefs.shortcuts.download) || parseShortcut(DEFAULT_SHORTCUTS.download);

  // اختصار ثابت إضافي لتحويل الملفات المحددة في المستكشف
  registerGlobalShortcut(SELECTION_HOTKEY, () => convertSelectionOrPick(), 'hotkey');

  // إذا كان اختصار التحويل من الكيبورد (مش ماوس + مفتاح تعديل) نسجّله عالمستوى
  if (convertSc && convertSc.type === 'key' && !isSelectionHotkey(convertSc.canonical)) {
    const accel = toElectronAccelerator(convertSc.canonical);
    if (accel) {
      registerGlobalShortcut(accel, () => convertSelectionOrPick(), 'hotkey-convert');
    }
  }

  // اختصار تنزيل الفيديو المحفوظ
  if (downloadSc && downloadSc.type === 'key' && !isSelectionHotkey(downloadSc.canonical)) {
    const accel = toElectronAccelerator(downloadSc.canonical);
    registerGlobalShortcut(accel, () => downloadFromClipboard(), 'hotkey-download');
  }
}

/** يطبّق الاختصارات المحفوظة فوراً على الرصد والاختصارات العالمية */
function applyShortcutSettings() {
  registerHotkey();
  if (app.isReady()) restartGestureWatcher('shortcuts');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    pickFiles();
    try {
      if (tray) {
        tray.displayBalloon({
          title: 'محوّل الملفات شغّال',
          content: `البرنامج موجود جنب الساعة. اسحب ملف من المستكشف وطبّق ${formatShortcut(prefs.shortcuts.convert)}.`,
          iconType: 'info',
          noSound: true,
        });
      }
    } catch (_) {
      /* تجاهل */
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.muaz.fileconverter');
    // تسجيل خط ثمانية على ويندوز في الخلفية (بدون نافذة أو حجب للواجهة)
    registerFontsWindows(fontConfig)
      .then((res) => {
        diag('fonts-register', {
          ok: !!(res && res.ok),
          skipped: !!(res && res.skipped),
          reason: (res && (res.reason || res.error)) || '',
          family: fontConfig.family,
          files: fontConfig.files.length,
          source: fontConfig.source,
        });
      })
      .catch((err) => {
        diag('fonts-register-error', { message: String((err && err.message) || err) });
      });
    // LocalAppData مش من أسماء app.getPath المعيارية — نقرأها من البيئة مع بديل آمن
    const localAppData =
      process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local');
    diag('app-start', {
      version: app.getVersion(),
      electron: process.versions.electron,
      portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
      exe: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      exeDrive: driveLabel(process.env.PORTABLE_EXECUTABLE_FILE || process.execPath),
      userData: app.getPath('userData'),
      localAppData,
      localAppDataDrive: driveLabel(localAppData),
    });
    loadPrefs();
    registerIpc();
    createTray();
    ensureOverlay(); // نجهّز الطبقة مخفية عشان تطلع بسرعة أول مرة
    ensureHud(); // نجهّز الـ Dynamic Island HUD مخفياً عشان يطلع فوراً وقت التنزيل
    fileProbe.start();
    startGestureWatcher();
    startClipboardWatcher();
    registerHotkey();

    // بعد النوم أو قفل الشاشة أحياناً الرصد بيعلّق — منعيد تشغيله
    powerMonitor.on('resume', () => {
      restartGestureWatcher('resume');
      fileProbe.restart('resume');
      registerHotkey();
    });
    powerMonitor.on('unlock-screen', () => {
      restartGestureWatcher('unlock');
      fileProbe.restart('unlock');
    });

    if (process.env.CONVERTER_TEST_FILES) {
      const testFiles = normalizePaths(process.env.CONVERTER_TEST_FILES.split('|'));
      setTimeout(() => {
        showOverlay('menu', testFiles, screen.getCursorScreenPoint());
      }, 1200);
    }

    if (process.env.CONVERTER_DOWNLOAD_URL) {
      setTimeout(() => {
        showOverlay('download', [], screen.getCursorScreenPoint(), {
          url: process.env.CONVERTER_DOWNLOAD_URL,
        });
      }, 1200);
    }

    if (process.env.CONVERTER_OPEN_SETTINGS === '1') {
      setTimeout(() => openSettings(), 1200);
    }

    // التطبيق بيضل شغّال بالخلفية
    app.on('window-all-closed', (e) => e.preventDefault());
  });

  app.on('will-quit', () => {
    diag('quit', {});
    clearTimeout(hudAutoHideTimer);
    clearTimeout(hideTimer);
    try {
      if (downloadAbort) downloadAbort.abort();
    } catch (_) {
      /* تجاهل */
    }
    try {
      if (updateAbort) updateAbort.abort();
    } catch (_) {
      /* تجاهل */
    }
    unregisterDownloadEscape();
    globalShortcut.unregisterAll();
    stopGestureWatcher();
    fileProbe.stop();
    flushDiagSync();
  });
}

process.on('uncaughtException', (err) => {
  reportError('uncaught', err, { path: (err && err.path) || '', drive: err && err.path ? driveLabel(err.path) : '' });
});
