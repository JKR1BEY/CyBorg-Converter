'use strict';

const {
  app, BrowserWindow, ipcMain, screen, Tray, Menu, dialog, shell, nativeImage, globalShortcut,
  powerMonitor, clipboard, net, session,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const { optionsFor, isArchiveExtraction, TARGETS, ORDER, kindOf } = require('./engine/formats');
const { createEngine } = require('./engine/host');
const {
  normalizeWheelOrder,
  normalizeWheelFormats,
  effectiveWheelFormats,
  wheelTargetsFor,
  filterMenuTargets,
} = require('./wheelsettings');
const { scrubDiagText } = require('./diagscrub');
const {
  DOWNLOAD_TARGETS, extractUrl, hostOf, safeFileBase,
} = require('./download');
const { DownloadJobs } = require('./downloadjobs');
const { NetGuard } = require('./netguard');
const { YtdlpUpdater } = require('./ytdlpupdate');
const { isCore, openLink, sessionClass, instagram } = require('./sites');
const { capturePage: captureSitePage } = require('./sites/capture');
const { capturePage } = require('./pagecapture');
const { pickVideos } = require('./picker');
const { createOpener } = require('./opener');
const { createSavePlace, normalizeSaveMode, withTargetExt } = require('./saveplace');
const { showOnTop } = require('./showontop');
const { HUD_WINDOW, computeHudBounds, clampPercent, hudHeight } = require('./hud');
const { renderHtmlToPdf } = require('./print');
const { FileProbe } = require('./fileprobe');
const { EXPLORER_SELECTION_SCRIPT, parseSelectionOutput } = require('./selection');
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
const { testEnv } = require('./testenv');
const {
  systemTool,
  normalizePath,
  normalizePaths,
  driveLabel,
  createJobTemp,
  removeJobTemp,
  logError,
  writeFileAtomicSync,
  setLogSink,
} = require('./paths');
const {
  checkForUpdates,
  downloadUpdate,
  applyUpdate,
  compareVersions,
  resolveUpdateMode,
  REPO,
} = require('./updater');
const { InstalledUpdater, UpdateScheduler, latestTag } = require('./autoupdate');
const { UpdatePrep, PREFLIGHT_DATA } = require('./updateprep');
const { markUpdate, clearMark, updateOutcome } = require('./updatemark');
const { createLimits, upgradeUrl } = require('./limits');
const { countText, resetText, usageText, denialText } = require('./limits/messages');
const { ModifierTracker } = require('./modifiers');
const { StagingRegistry, cleanupJobTemps } = require('./staging');
const { killChildren } = require('./engine/children');
const { loadFontConfig, registerFontsWindows } = require('./fonts');

/* إعداد الخط الموحّد (ثمانية) من assets/fonts/fonts.json — يُقرأ مرة وحدة */
const fontConfig = loadFontConfig({ appRoot: path.join(__dirname, '..') });

// مجلد إعدادات واضح بالإنكليزي بدل اسم عربي فيه مسافات
// (الاختبارات تقدر تحدد مجلد مؤقت عن طريق CONVERTER_USER_DATA)
// --preflight: التحديث بيجرّب إقلاع النسخة الجديدة قبل ما يعتمدها، فما لازم تلمس بيانات النسخة الشغّالة
const PREFLIGHT = process.argv.includes('--preflight');
app.setPath(
  'userData',
  PREFLIGHT
    ? path.join(app.getPath('temp'), PREFLIGHT_DATA)
    : process.env.CONVERTER_USER_DATA
      ? normalizePath(process.env.CONVERTER_USER_DATA)
      : path.join(app.getPath('appData'), 'FileConverter')
);

let tray = null;
let overlayWin = null;
let overlayMode = null; // 'drop' | 'menu'
let pending = null;
let currentJob = null;
let engine = null; // EngineHost — التحويل بعملية لحاله
let limits = null; // LimitsService — كل تحويل أو تنزيل لازم يحجز منه
let hideTimer = null;
let keepOpen = false;
let downloads = null;
/** ملفات التنزيلات الشغّالة: اتنين بنفس الاسم ما بيكتبوا فوق بعض */
const downloadFiles = new Set();
let jobAbort = null; // إلغاء التحويل الحالي
let balloonReveal = ''; // نقرة على الإشعار بتفتح مكان الناتج
let overlayClickThrough = false;
let downloadEscapeRegistered = false;
let hudWin = null;
/** بطاقات الشريط: كل تنزيل بطاقة، والتحويل بطاقة اسمها job */
const hudCards = new Map();
const hudTimers = new Map(); // key → { timer, ms }
let hudDisplay = null;
let hudOver = false;
let hudCursorTimer = null;
let hudBoundsKey = '';
let updateCheckResult = null;
let updateDownloaded = null;
let updateAbort = null;
let updateReadyTask = null; // تنزيل وتجهيز، بالخلفية أو بعد الضغطة
let updateWanted = false; // المستخدم ضغط، فالتقدّم والأخطاء بتبين بالإشعار كمان
let updateInstallState = ''; // '' | waiting | installing
let updatePercent = 0;
let updateCheckTask = null;
let updatePrep = null; // تجهيز النسخة الجديدة قبل الضغطة (المثبّتة بس)
let installedUpdater = null; // electron-updater للنسخة المثبّتة
let updateScheduler = null;
let noticeWin = null;
let noticeState = { status: 'idle' };
let updateSettleUntil = 0; // بعد التحديث مباشرة ممكن ينفتح البرنامج مرتين
/* عنوان تحديثات بديل للاختبار المحلي فقط (مجلد فيه latest.yml والمثبّت) */
const UPDATE_FEED = testEnv.CONVERTER_UPDATE_FEED || '';
let appQuitting = false;
let restarting = false;
let quitPromptOpen = false; // سؤال قبل الخروج أو إعادة التشغيل

/* سجل أحداث للاختبار الآلي فقط (CONVERTER_TEST_LOG) */
const TEST_LOG = testEnv.CONVERTER_TEST_LOG || null;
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

/** ينظّف السجل القديم من نص الحافظة والنقرات اللي كانت الإصدارات السابقة تكتبها */
async function scrubDiagAsync() {
  diagTrimming = true;
  try {
    const file = diagFilePath();
    const text = await fsp.readFile(file, 'utf8');
    const clean = scrubDiagText(text);
    if (clean !== text) await fsp.writeFile(file, clean);
  } catch (_) {
    /* تجاهل — غالباً ما في سجل بعد */
  } finally {
    diagTrimming = false;
    if (diagQueue.length) setImmediate(flushDiagQueue);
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
/** كل logError (من المحرّك والتنزيل كمان) بينكتب بالسجل الدائم — بدون روابط الفيديوهات */
function keepErrorInfo(info) {
  const text = JSON.stringify({ ...info, args: undefined }).replace(/https?:\/\/[^\s"'\\]+/gi, '[رابط]');
  diag('error-info', JSON.parse(text));
}
setLogSink(keepErrorInfo);

function reportError(context, err, extra = {}) {
  return logError(context, err, extra);
}

/* فحص "هل المسكة كانت على ملف؟" — للاختبارات فقط نقدر نلغي الفحص */
const ALLOW_ANY_DRAG = testEnv.CONVERTER_ALLOW_ANY_DRAG === '1';

const fileProbe = new FileProbe({
  onLog: (event, data) => diag(event, data || {}),
});

const openResult = createOpener({ shell, report: reportError, diag });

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
  saveMode: 'same', // مكان الملفات المحوّلة: same = جنب الأصلي، ask = منسأل كل مرة
  lastSaveDir: '',
  shortcuts: { ...DEFAULT_SHORTCUTS },
};

function loadPrefs() {
  try {
    prefs = { ...prefs, ...JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) };
  } catch (_) {
    /* أول تشغيل */
  }
  // إعدادات لميزات انحذفت: التحسين، وتسجيل الدخول من المتصفح
  const removed = ['enhanceScale', 'cookiesBrowser'].filter((name) => name in prefs);
  for (const name of removed) delete prefs[name];
  prefs.shortcuts = normalizeShortcuts(prefs.shortcuts);
  prefs.saveMode = normalizeSaveMode(prefs.saveMode);
  prefs.wheelOrder = normalizeWheelOrder(prefs.wheelOrder);
  migrateWheelFormats();
  if (removed.length) savePrefs();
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
    writeFileAtomicSync(prefsFile(), JSON.stringify(prefs, null, 2));
  } catch (err) {
    reportError('prefs-save', err, { path: prefsFile() });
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
let settingsDirty = false; // تغييرات ما انحفظت
let settingsDraft = null; // هي نفسها، حتى ترجع بعد التحديث
let restoredDraft = null; // رجعت من قبل التحديث، وبتستلمها نافذة الإعدادات مرة وحدة
let settingsWidth = 640; // ثابت: getBounds مع تكبير الشاشة بيرجّع عرض مقرّب بيكبر مع كل تعديل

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

/* --------------------------- إشعار التحديث --------------------------- */

const NOTICE_WIDTH = 392;

function placeNotice(height) {
  if (!noticeWin || noticeWin.isDestroyed()) return;
  const { workArea } = screen.getPrimaryDisplay();
  const h = Math.max(100, Math.min(360, Math.ceil(Number(height) || 0)));
  noticeWin.setBounds({
    x: workArea.x + workArea.width - NOTICE_WIDTH,
    y: workArea.y + workArea.height - h,
    width: NOTICE_WIDTH,
    height: h,
  });
}

function noticeVisible() {
  return !!noticeWin && !noticeWin.isDestroyed() && noticeState.status !== 'idle';
}

/** إشعار الحدود و«تم التحديث» بيستعملوا نفس النافذة، بس ما إلهم علاقة بتحديث شغّال هلأ */
function updateNoticeVisible() {
  return noticeVisible() && noticeState.status !== 'limit' && noticeState.status !== 'updated';
}

let noticeTimer = null;

/** بيختفي لحاله إذا المستخدم ما سكّره */
function showTimedNotice(state) {
  showNotice(state);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    if (noticeState === state) hideNotice();
  }, 15000);
}

function showLimitNotice(denial) {
  const { title, message } = denialText(denial);
  testLog('limit-denied', { kind: denial.kind, reason: denial.reason, remaining: denial.remaining, title, message });
  showTimedNotice({ status: 'limit', title, message, canUpgrade: !!upgradeUrl() });
}

/** للعرض بس: الواجهة ما إلها طريق تغيّر الرتبة أو العدّاد */
async function limitsView() {
  const view = await limits.snapshot();
  if (view.available) for (const kind of ['convert', 'download']) view[kind].text = usageText(kind, view[kind]);
  return { ...view, resetText: view.resetsAt ? resetText(view.resetsAt) : '', canUpgrade: !!upgradeUrl() && view.rank === 'member' };
}

/** بيطلع بزاوية الشاشة بدون ما ياخد التركيز من البرنامج اللي المستخدم فيه */
function showNotice(state) {
  noticeState = state;
  if (noticeWin && !noticeWin.isDestroyed()) {
    noticeWin.webContents.send('notice:state', noticeState);
    return;
  }
  const win = new BrowserWindow({
    width: NOTICE_WIDTH,
    height: 200,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload-notice.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  noticeWin = win;
  win.setMenu(null);
  win.on('closed', () => {
    if (noticeWin === win) {
      noticeWin = null;
      noticeState = { status: 'idle' };
    }
  });
  win.loadFile(path.join(__dirname, 'ui', 'notice', 'index.html')).catch((err) => reportError('notice', err));
}

function hideNotice() {
  noticeState = { status: 'idle' };
  if (noticeWin && !noticeWin.isDestroyed()) noticeWin.destroy();
}

/** حالة التحديث لكل الواجهات: كبسولة الإعدادات والإشعار */
function publishUpdate(data) {
  sendToSettings('update:status', data);
  const failed = data.type === 'error';
  // الفشل بيوصل للمستخدم مع سببه وين ما كان: كبسولة الإعدادات ما بتوسع غير «تعذّر التحديث»
  if (!failed && !updateNoticeVisible()) return;
  const version = (updateCheckResult && updateCheckResult.latest) || noticeState.version || '';
  if (failed) {
    showNotice({ status: 'error', version, message: `${data.message} نسختك الحالية ضلت شغّالة.` });
  } else if (data.type === 'progress') {
    showNotice({ status: 'downloading', version, percent: data.percent });
  } else {
    showNotice({ status: data.type, version });
  }
}

const updatesDir = () => path.join(app.getPath('userData'), 'updates');

const settingsStateFile = () => path.join(updatesDir(), 'settings-open.json');
const SETTINGS_STATE_MS = 30 * 60 * 1000;

/** قبل ما يسكّر البرنامج للتحديث: الإعدادات المفتوحة بترجع تنفتح، ومعها اللي ما انحفظ */
function keepSettingsOpen() {
  if (!settingsWin || settingsWin.isDestroyed()) return;
  try {
    writeFileAtomicSync(settingsStateFile(), JSON.stringify({ at: Date.now(), draft: settingsDirty ? settingsDraft : null }));
  } catch (err) {
    reportError('settings-draft', err);
  }
}

function reopenSettings() {
  let state = null;
  try {
    state = JSON.parse(fs.readFileSync(settingsStateFile(), 'utf8'));
    fs.rmSync(settingsStateFile(), { force: true });
  } catch (_) {
    return; // ما كانت مفتوحة
  }
  const age = Date.now() - Number(state.at);
  if (!(age >= 0 && age < SETTINGS_STATE_MS)) return;
  restoredDraft = state.draft && typeof state.draft === 'object' ? state.draft : null;
  diag('settings-restored', { draft: !!restoredDraft });
  openSettings();
}

function showUpdatedNotice() {
  showTimedNotice({ status: 'updated', version: app.getVersion() });
}

/** مساعد النسخة المحمولة بيكتب نتيجته بملف */
function takeHelperError() {
  const file = path.join(updatesDir(), 'update-result.json');
  try {
    const result = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    fs.rmSync(file, { force: true });
    return result.status === 'error' ? String(result.message || 'unknown') : '';
  } catch (_) {
    return ''; // ما في نتيجة = ما في شي نخبّر عنه
  }
}

/** أول تشغيل بعد محاولة تحديث: منخبّر المستخدم إذا زبط أو لا، والتفاصيل بالسجل */
function reportUpdateOutcome() {
  const version = app.getVersion();
  const helperError = takeHelperError();
  const outcome = updateOutcome(updatesDir(), { version, gaveUp: !!helperError || process.argv.includes('--update-failed') });
  if (outcome) diag('update-result', { ...outcome, error: helperError });
  if (outcome && outcome.status === 'running') {
    // إذا ضلينا شغّالين لهداك الوقت، يعني المثبّت مات بدون ما يخبّر حدا
    setTimeout(reportUpdateOutcome, outcome.waitMs + 1000);
    return;
  }
  clearMark(updatesDir());
  if (outcome && outcome.status === 'failed') {
    showNotice({
      status: 'error',
      version: outcome.to,
      message: 'تنزّل التحديث بس ما قدرنا نثبّته. نسختك الحالية ضلت شغّالة.',
    });
  } else if (prefs.lastVersion && compareVersions(version, prefs.lastVersion) > 0) {
    updateSettleUntil = Date.now() + 60000;
    showUpdatedNotice();
  }
}

/** رسالة عربية مفهومة لأخطاء التحديث */
function updateErrorMessage(err) {
  const code = err && err.code ? String(err.code) : '';
  const msg = String((err && err.message) || err || 'خطأ غير معروف');
  if (code === 'INSTALLER') {
    return 'ما قدرنا نشغّل المثبّت — ممكن برنامج الحماية وقّفه. جرّب مرة تانية.';
  }
  if (code === 'ASSET_MISSING') {
    return 'ما في ملف تحديث مناسب لهذه النسخة (Setup أو Portable) بالإصدار الجديد.';
  }
  if (code === 'INTEGRITY' || code === 'SIZE') {
    return 'ملف التحديث ما نجح فيه التحقق من السلامة — جرّب التنزيل مرة تانية.';
  }
  if (code === 'SIGNATURE') {
    return 'توقيع ملف التحديث غير صالح أو ناقص، فما رح نثبّته — نزّله من الصفحة الرسمية بس إذا متأكد من مصدره.';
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
  // النص بعد الرموز: ملف ناقص ("not found") مش معناه إنه ما في إصدار منشور
  if (code === 'NO_RELEASE' || /404|latest\.yml|Cannot find|no published|not found/i.test(msg)) {
    return 'ما في تحديث منشور على GitHub بعد.';
  }
  if (code === 'NETWORK' || code === 'TIMEOUT' || /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timed out|network|net::/i.test(msg)) {
    return 'انقطع الاتصال مع GitHub — تأكد من الإنترنت وجرّب مرة تانية.';
  }
  if (/portable|not supported|app-update\.yml/i.test(msg)) {
    return 'التحديث التلقائي بدّه نسخة Setup مثبّتة على الجهاز.';
  }
  // التفاصيل الأصلية بالسجل
  return /[\u0600-\u06FF]/.test(msg) ? msg : 'صار خطأ غير متوقع بالتحديث — جرّب مرة تانية.';
}

const SETTINGS_MARGIN = 16;

/** ارتفاع النافذة = ارتفاع محتواها، وإذا الشاشة ما بتكفي بيصير التمرير جوّاها */
function fitSettings(contentHeight) {
  if (!settingsWin || settingsWin.isDestroyed() || !(contentHeight > 0)) return;
  const now = settingsWin.getBounds();
  const { workArea } = screen.getDisplayMatching(now);
  const height = Math.min(Math.ceil(contentHeight), workArea.height - SETTINGS_MARGIN);
  // قبل ما تظهر منوسّطها؛ وبعدها بتطول لتحت، وبترتفع بس إذا ما ضل محل
  const y = settingsWin.isVisible()
    ? Math.max(workArea.y, Math.min(now.y, workArea.y + workArea.height - height))
    : Math.round(workArea.y + (workArea.height - height) / 2);
  if (height !== now.height || y !== now.y) settingsWin.setBounds({ x: now.x, y, width: settingsWidth, height });
  testLog('settings-fit', { contentHeight, height, y });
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

  // نافذة ثابتة الحجم: بلا تكبير/تحجيم أو Snap، وبتتوسط الشاشة الحالية.
  // الارتفاع هون تقديري؛ الواجهة بتقيس محتواها وبتبعته قبل ما تظهر النافذة (fitSettings)
  let display;
  try {
    display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch (_) {
    display = screen.getPrimaryDisplay();
  }
  const workArea = display.workArea || display.bounds;
  const width = Math.min(640, Math.max(560, workArea.width - 40));
  settingsWidth = width;
  const settingsHeight = Math.min(846, workArea.height - SETTINGS_MARGIN);
  const posX = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2));
  const posY = Math.round(workArea.y + Math.max(0, (workArea.height - settingsHeight) / 2));

  settingsWin = new BrowserWindow({
    width,
    height: settingsHeight,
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
  watchSettings(settingsWin);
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

  // مصغّرة = ما عم يستعملها، فالاختصارات لازم تشتغل
  settingsWin.on('minimize', () => registerHotkey());
  settingsWin.on('restore', () => unregisterHotkeys());

  settingsWin.on('closed', () => {
    settingsWin = null;
    settingsRecording = false;
    settingsDirty = false;
    // رجّع الاختصارات العالمية بعد ما تسكّر الإعدادات
    registerHotkey();
  });

  diag('settings-open', { x: posX, y: posY, width, height: settingsHeight, workArea });
  testLog('settings-open', {});
}

const SETTINGS_BEAT_MS = 2000;
const SETTINGS_MISSED_BEATS = 5;

/**
 * نافذة معلّقة أو منهارة ما بتقدر تخبّر عن حالها، فمن هون منسألها كل ثانيتين.
 * حدث unresponsive الجاهز بيتأخر ربع دقيقة، وما بيوصل إلا إذا المستخدم كبس على النافذة.
 */
function watchSettings(win) {
  let beat = null;
  let waiting = false;
  let missed = 0;
  let crashed = false;
  let prompt = null;

  async function ask() {
    if (prompt || restarting || appQuitting || updateInstallState === 'installing') return;
    diag('settings-frozen', { crashed });
    prompt = new AbortController();
    const { signal } = prompt;
    const yes = await askRestart({
      message: crashed ? 'نافذة الإعدادات توقفت فجأة' : 'نافذة الإعدادات معلّقة وما عم تستجيب',
      detail: [
        ...unfinishedWork(),
        crashed ? 'إذا اخترت «انتظار» بتتسكر النافذة بس، والبرنامج بيضل شغّال' : 'إذا رجعت تستجيب، هالرسالة بتختفي لحالها',
      ],
      cancelLabel: 'انتظار',
      signal,
    });
    prompt = null;
    missed = 0;
    if (signal.aborted) {
      if (crashed && !win.isDestroyed()) ask(); // كانت معلّقة وانهارت: السؤال القديم انلغى
      return;
    }
    if (yes) await restartApp('frozen', { confirmed: true });
    else if (crashed && !win.isDestroyed()) win.destroy(); // زر الإغلاق جوّا الصفحة اللي ماتت
  }

  win.once('ready-to-show', () => {
    beat = setInterval(() => {
      if (waiting) {
        missed += 1;
        if (missed >= SETTINGS_MISSED_BEATS) ask();
        return;
      }
      waiting = true;
      win.webContents.executeJavaScript('0').catch(() => {}).finally(() => {
        waiting = false;
        missed = 0;
        if (prompt && !crashed) prompt.abort();
      });
    }, SETTINGS_BEAT_MS);
  });

  win.webContents.on('render-process-gone', (_e, { reason }) => {
    clearInterval(beat);
    crashed = true;
    settingsDirty = false; // راحت مع الصفحة
    if (restarting || appQuitting) return;
    diag('settings-gone', { reason });
    ask();
  });
  win.on('closed', () => {
    clearInterval(beat);
    if (prompt) prompt.abort();
  });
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

  // Alt+F4: منخفي الطبقة بدل ما ننهيها. إذا في تحويل شغّال بيكمّل بالخلفية والنتيجة بتوصل كإشعار
  overlayWin.on('close', (e) => {
    if (appQuitting) return;
    e.preventDefault();
    hideOverlay();
  });

  overlayWin.on('closed', () => {
    overlayWin = null;
    lastBoundsKey = ''; // النافذة الجديدة لازم تاخد مقاس الشاشة من جديد
    overlayMode = null;
    overlayClickThrough = false;
  });

  return overlayWin;
}

/**
 * الـ Dynamic Island: نضمن دايماً إنه غير قابل للتركيز وشفاف للنقرات
 * (WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_LAYERED) حتى
 * ما يحجب أي نقرة أو يسحب التركيز من أي برنامج تاني أثناء تنزيل الفيديو.
 * الاستثناء الوحيد أزرار البطاقات، والماوس فوقها بس (watchHudCursor).
 */
function enforceHudClickThrough() {
  if (!hudWin || hudWin.isDestroyed()) return;
  try {
    hudWin.setFocusable(false);
  } catch (_) {
    /* تجاهل */
  }
  try {
    hudWin.setIgnoreMouseEvents(true);
  } catch (_) {
    /* تجاهل */
  }
}

function scheduleHudAutoHide(ms = 6000, key = 'job') {
  clearTimeout((hudTimers.get(key) || {}).timer);
  hudTimers.set(key, { ms, timer: hudOver ? null : setTimeout(() => hideHud(key), ms) });
}

/**
 * مكان المؤشر من ويندوز مباشرة، مش من أحداث الصفحة: النافذة الشفافة بتوصلها «الماوس طلع» غلط،
 * فكانت تعلق قابلة للنقر بعد ما يبعد الماوس، أو شفافة وهو فوق الزر. الصفحة بتقول بس إذا تحته زر.
 */
function watchHudCursor() {
  clearInterval(hudCursorTimer);
  hudCursorTimer = setInterval(() => {
    if (!hudWin || hudWin.isDestroyed() || !hudWin.isVisible()) {
      clearInterval(hudCursorTimer);
      return;
    }
    const at = screen.getCursorScreenPoint();
    const box = hudWin.getBounds();
    const x = at.x - box.x;
    const y = at.y - box.y;
    if (x >= 0 && y >= 0 && x < box.width && y < box.height) hudWin.webContents.send('hud:cursor', { x, y });
    else setHudOver(false);
  }, 50);
}

/** الماوس فوق أزرار الشريط: ما بنخفي شي من تحته */
function setHudOver(over) {
  if (!hudWin || hudWin.isDestroyed()) return;
  const next = !!over && hudCards.size > 0;
  if (next === hudOver) return;
  hudOver = next;
  hudWin.setIgnoreMouseEvents(!hudOver);
  for (const [key, entry] of hudTimers) {
    clearTimeout(entry.timer);
    if (!hudOver) entry.timer = setTimeout(() => hideHud(key), Math.min(entry.ms, 4000));
  }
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
  hudWin.setIgnoreMouseEvents(true);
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

/** الشريط بيطلع على الشاشة اللي فيها المؤشر، وبيضل عليها لحد ما تروح كل البطاقات */
function positionHud(point) {
  const win = ensureHud();
  if (point || !hudDisplay) {
    const pt = point && isFinite(point.x) && isFinite(point.y) ? point : screen.getCursorScreenPoint();
    hudDisplay = screen.getDisplayNearestPoint({ x: Math.round(pt.x), y: Math.round(pt.y) }).workArea;
  }
  const bounds = computeHudBounds(hudDisplay, HUD_WINDOW.width, hudHeight([...hudCards.values()]), HUD_WINDOW.gap);
  const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
  if (key !== hudBoundsKey) {
    win.setBounds(bounds);
    hudBoundsKey = key;
  }
}

function hudView() {
  const cards = [...hudCards.values()];
  // Esc بتلغي آخر تنزيل بس، فالتلميح عليه لحاله
  const last = cards.filter((c) => c.canCancel).pop();
  return { cards: cards.map((c) => ({ ...c, esc: !c.canCancel || c === last })) };
}

function sendHudState() {
  if (!hudWin || hudWin.isDestroyed()) return;
  hudWin.webContents.send('hud:state', hudView());
}

function showHud(state, point, key = 'job') {
  clearTimeout((hudTimers.get(key) || {}).timer);
  hudTimers.delete(key);
  const win = ensureHud();
  const first = !hudCards.size;
  hudCards.set(key, { ...state, key });
  positionHud(first ? point || screen.getCursorScreenPoint() : null);
  if (first) enforceHudClickThrough();

  const deliver = () => {
    if (!hudWin || hudWin.isDestroyed() || !hudCards.size) return;
    sendHudState();
    if (hudWin.isVisible()) return;
    try {
      hudWin.setFocusable(false);
      hudWin.setIgnoreMouseEvents(true);
      hudWin.setAlwaysOnTop(true, 'screen-saver');
      hudWin.showInactive();
      hudWin.setIgnoreMouseEvents(true);
      if (typeof hudWin.moveTop === 'function') hudWin.moveTop();
      watchHudCursor();
    } catch (_) {
      /* تجاهل */
    }
    testLog('hud-show', {
      status: state.status,
      bounds: win.getBounds(),
      focused: win.isFocused(),
      clickThrough: true,
    });
    testLog('hud-clickthrough', { clickThrough: true });
    diag('hud-show', { status: state.status });
  };

  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', deliver);
  } else {
    deliver();
  }
}

function updateHud(patch, key = 'job') {
  const card = hudCards.get(key);
  if (!card) return;
  hudCards.set(key, { ...card, ...patch });
  positionHud();
  sendHudState();
}

function hideHud(key = 'job') {
  clearTimeout((hudTimers.get(key) || {}).timer);
  hudTimers.delete(key);
  if (downloads) downloads.forget(key);
  if (!hudCards.delete(key)) return;
  sendHudState();
  if (hudCards.size) {
    positionHud();
    return;
  }
  hudOver = false;
  hudDisplay = null;
  enforceHudClickThrough();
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

/** زر على بطاقة خلصت. المسار والرابط من عنا، مش من الواجهة */
async function hudAction(key, action) {
  const { files = [], open = '' } = (downloads && downloads.results.get(key)) || {};
  if (action === 'open') {
    if (/^https:\/\/open\.spotify\.com\//.test(open)) shell.openExternal(open).catch((err) => reportError('hud-open', err));
    hideHud(key);
    return;
  }
  const [file] = files;
  if (!file || !['file', 'folder'].includes(action)) {
    reportError('hud-action', new Error(`No result for button "${action}"`), { key });
    return;
  }
  const problem = await openResult(action, file);
  testLog('hud-action', { action, problem });
  if (!problem) {
    hideHud(key);
    return;
  }
  updateHud({ status: 'error', title: action === 'file' ? 'فتح الملف' : 'فتح المجلد', sub: '', detail: problem, actions: [] }, key);
  scheduleHudAutoHide(5000, key);
}

/** بيلغي تنزيل واحد: صاحب البطاقة (زر الإلغاء)، أو آخر واحد بلّش (Esc) */
function abortCurrentDownload(source, key = '') {
  if (!downloads || !(key ? downloads.cancel(key) : downloads.cancelLast())) return false;
  diag('download-abort-request', { source, job: currentJob });
  testLog('download-abort-request', { source });
  return true;
}

/** إلغاء العملية الحالية مهما كان نوعها (تنزيل أو تحويل) */
function abortCurrentJob(source) {
  if (downloads && downloads.size && downloads.cancelAll()) {
    diag('download-abort-request', { source, job: currentJob });
    testLog('download-abort-request', { source });
    return true;
  }
  if (!jobAbort || jobAbort.signal.aborted) return false;
  diag('job-abort-request', { source, job: currentJob });
  testLog('job-abort-request', { source });
  jobAbort.abort();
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
  if (downloads) {
    downloads.dropPreview();
    if (downloads.size) registerDownloadEscape();
  }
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
  if (mode === 'download' ? !canDownload() : notifyIfBusy()) return;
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
  // دولاب تاني فتح مكان دولاب التنزيل: الرابط اللي ما انختارت جودته انتهى
  if (mode !== 'download' && downloads) downloads.dropPreview();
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
  prepareJob(mode);

  // أمان: ما نضل عالقين إذا ما صار شي
  hideTimer = setTimeout(() => {
    if (!currentJob) hideOverlay();
  }, mode === 'drop' ? 20000 : 60000);
}

/** والمستخدم عم يختار الصيغة منجهّز الشريط العلوي والمحرّك، فما بياخدوا ذاكرة قبل ما ينحتاجوا */
function prepareJob(mode) {
  setTimeout(() => {
    if (appQuitting || restarting) return;
    if (mode !== 'download') engine.warmUp();
    ensureHud();
  }, 250);
}

/* ------------------------------ تنفيذ التحويل ---------------------------- */

function sendToOverlay(channel, payload) {
  if (overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send(channel, payload);
}

/** الناتج محدد بالمستكشف، من بطاقة التحويل أو من الإشعار */
async function revealPath(filePath) {
  const problem = await openResult('folder', filePath);
  if (problem) notifyTray('فتح المجلد', problem, 'warning');
}

/** بطاقة نتيجة التحويل، أو إشعار إذا المستخدم أخفى الطبقة خلال العمل */
function sendJobResult(channel, payload) {
  if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) {
    sendToOverlay(channel, payload);
    return;
  }
  const failed = channel === 'job:error';
  const errors = (payload.errors || []).length;
  const saved = (payload.outputs || [])[0] || '';
  notifyTray(
    failed ? payload.title || 'ما قدرنا نكمّل التحويل' : payload.title || `تم التحويل إلى ${payload.targetLabel || ''}`,
    failed
      ? payload.message
      : `${payload.outputs.length} ملفات جديدة — اضغط هون لفتح المجلد${errors ? ` — تعذّر تحويل ${errors} ملف` : ''}`,
    failed || errors ? 'warning' : 'info',
    saved
  );
}

function notifyTray(title, content, iconType = 'info', reveal = '') {
  balloonReveal = reveal;
  try {
    if (tray) tray.displayBalloon({ title, content: String(content || ''), iconType, noSound: true });
  } catch (_) {
    /* تجاهل */
  }
}

let busyNoticeJob = null;

/** التنزيلات بتشتغل مع بعض، بس مش مع تحويل أو تثبيت تحديث */
const canDownload = () => String(currentJob || '').startsWith('download:') || !notifyIfBusy();

/** في عملية شغّالة؟ منخبر المستخدم بدل ما نتجاهل طلبه (once = مرة وحدة لكل عملية) */
function notifyIfBusy({ once = false } = {}) {
  if (!currentJob) {
    busyNoticeJob = null;
    return false;
  }
  if (!once || busyNoticeJob !== currentJob) {
    busyNoticeJob = currentJob;
    notifyTray(
      'في عملية شغّالة',
      currentJob === 'update'
        ? 'التحديث عم يتثبّت، والبرنامج رح يرجع يفتح لحاله.'
        : 'استنى لتخلص وجرّب مرة تانية، أو ألغِها من أيقونة البرنامج جنب الساعة.'
    );
  }
  return true;
}

/* -------------------- اسم الملف الجديد ومكان الحفظ --------------------- */

/* الاختبارات الآلية ما بتقدر تتفاعل مع نافذة الحفظ — منلغيها بهالوضع */
const SKIP_SAVE_DIALOG = testEnv.CONVERTER_SKIP_SAVE_DIALOG === '1';

/**
 * نافذة حفظ بترجّع المسار النهائي أو null.
 * نافذة ويندوز بتسأل عن الاستبدال حسب الاسم المكتوب، بس نحنا منغيّر الامتداد بعدها —
 * فإذا المسار الجديد لملف موجود لازم نسأل نحنا.
 */
async function askSavePath(options, ext, dialogOpts) {
  let { defaultPath } = options;
  for (;;) {
    const res = await showNativeDialog('save', { ...options, defaultPath }, dialogOpts);
    if (res.canceled || !res.filePath) return null;
    const outPath = withTargetExt(res.filePath, ext);
    if (outPath.toLowerCase() === normalizePath(res.filePath).toLowerCase()) return outPath;
    const exists = await fsp.stat(outPath).then(() => true, () => false);
    if (!exists) return outPath;
    const answer = await showNativeDialog(
      'message',
      {
        type: 'warning',
        title: 'الملف موجود',
        message: `"${path.basename(outPath)}" موجود أصلاً بهالمجلد. بدك تستبدله؟`,
        buttons: ['استبدال', 'اسم تاني'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      },
      dialogOpts
    );
    if (answer.response === 0) return outPath;
    defaultPath = outPath;
  }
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
  const win = opts.parent || (canUseOverlayParent ? overlayWin : null);
  const show = {
    save: dialog.showSaveDialog,
    open: dialog.showOpenDialog,
    message: dialog.showMessageBox,
  }[kind];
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
    return win ? await show.call(dialog, win, options) : await show.call(dialog, options);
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

/** نافذة مكان الحفظ. البرنامج شغّال بالخلفية، فإذا الدولاب مخفي بتفتح فوق باقي النوافذ عن طريق نافذة صغيرة شفافة */
async function showSaveWindow(kind, options) {
  if (overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible()) return showNativeDialog(kind, options);
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const parent = new BrowserWindow({
    x: Math.round(workArea.x + workArea.width / 2),
    y: Math.round(workArea.y + workArea.height / 2),
    width: 1,
    height: 1,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    show: false,
  });
  try {
    showOnTop(parent);
    return await showNativeDialog(kind, options, { parent });
  } finally {
    if (!parent.isDestroyed()) parent.destroy();
  }
}

const savePlace = createSavePlace({
  convert: (...args) => engine.convert(...args),
  pdfPageCount: (file) => engine.pdfPageCount(file),
  show: showSaveWindow,
  prefs: () => prefs,
  remember: (dir) => {
    prefs.lastSaveDir = dir;
    savePrefs();
  },
  fallbackDir: () => app.getPath('documents'),
  log: (event, info) => {
    diag(event, info);
    testLog(event, info);
  },
});

/** بعد هالمدة التحويل بينتقل للشريط العلوي والشاشة بترجع للمستخدم */
const JOB_HUD_DELAY = 1000;

/** حالة الشريط العلوي من تقدّم المحرّك */
function jobHudState(p, targetId, title) {
  const total = Math.max(1, Number(p.total) || 1);
  const done = Math.max(0, Number(p.done) || 0);
  const known = Number.isFinite(p.percent);
  const percent = clampPercent(((Math.min(done, total) + (known && done < total ? p.percent / 100 : 0)) / total) * 100);
  return {
    status: 'downloading',
    title: total > 1 ? `${title} (${Math.min(done + 1, total)} من ${total})` : title,
    sub: (TARGETS[targetId] || {}).label || targetId,
    detail: p.note || (p.file ? path.basename(p.file) : ''),
    percent,
    indeterminate: total === 1 && !known,
    escHint: 'مرتين للإلغاء',
  };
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
  let hudTimer = null;
  let hudShown = false;
  let reservation = null;
  let completed = 0; // كم ملف نجح؛ الباقي بيرجع للرصيد
  try {
    reservation = await limits.reserve('convert', files.length);
    if (!reservation.ok) {
      keepOpen = false;
      hideOverlay();
      showLimitNotice(reservation);
      return;
    }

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

    // أول شي: مكان الحفظ حسب الإعدادات
    const dest = await savePlace.choose(files, targetId);
    if (!dest) {
      currentJob = null;
      keepOpen = false;
      hideOverlay();
      return;
    }

    const extracting = isArchiveExtraction(files, targetId);
    const title = extracting ? 'جارٍ فك الضغط' : 'جارٍ التحويل';
    const abort = new AbortController();
    jobAbort = abort;
    refreshTrayMenu();
    let last = { done: 0, total: files.length, file: files[0] };
    let sentAt = 0;
    const point = screen.getCursorScreenPoint();
    const toHudSoon = (waiting) => {
      clearTimeout(hudTimer);
      if (waiting || hudShown) return;
      hudTimer = setTimeout(() => {
        hudShown = true;
        hideOverlay();
        showHud(jobHudState(last, targetId, title), point);
      }, JOB_HUD_DELAY);
    };
    toHudSoon(false);

    const result = await savePlace.convert(files, targetId, dest, {
      signal: abort.signal,
      quality: prefs.quality,
      pageSize: prefs.pageSize,
      pdfScale: prefs.pdfScale,
      ...(jobTemp ? { tempDir: jobTemp } : {}),
      onProgress: (p) => {
        const step = p.done !== last.done;
        last = p;
        const now = Date.now();
        if (!step && now - sentAt < 80) return; // أرشيف فيه آلاف الملفات ما لازم يغرق الواجهة
        sentAt = now;
        if (hudShown) updateHud(jobHudState(p, targetId, title));
        else sendToOverlay('job:progress', { ...p, target: targetId });
      },
    }, toHudSoon);
    clearTimeout(hudTimer);
    if (result.declined && !result.outputs.length) {
      keepOpen = false;
      if (hudShown) hideHud();
      hideOverlay();
      return;
    }
    if (result.outputs.length) completed = files.length - result.errors.length;

    // ولا ملف طلع = فشل، حتى لو المحرّك ما رمى استثناء (الأخطاء بترجع بـ result.errors)
    if (!result.outputs.length) {
      const messages = result.errors.map((e) => e.message);
      const message = messages[0] || 'ما طلع أي ملف من العملية.';
      if (hudShown) finishJobHud('error', extracting ? 'ما قدرنا نفك الضغط' : 'ما قدرنا نكمّل التحويل', message);
      sendJobResult('job:error', {
        title: extracting ? 'ما قدرنا نفك الضغط' : null,
        message,
        errors: result.errors,
      });
      testLog('error', { target: targetId, message, path: files[0], errors: result.errors.length });
      diag('error', { target: targetId, message, path: files[0], errorMessages: messages.slice(0, 3) });
      return;
    }

    if (hudShown) {
      finishJobHud(
        result.errors.length ? 'error' : 'done',
        result.errors.length ? `خلص — بس تعذّر ${result.errors.length} ملف` : extracting ? 'تم فك الضغط' : 'تم التحويل',
        result.errors.length ? result.errors[0].message : result.outputs.length === 1 ? path.basename(result.outputs[0]) : `${result.outputs.length} ملفات جديدة`
      );
    }
    sendJobResult('job:done', {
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
    clearTimeout(hudTimer);
    if (err && err.cancelled) {
      const saved = (err.outputs || []).length;
      completed = Math.max(err.completed || 0, saved ? 1 : 0);
      diag('job-cancelled', { target: targetId, outputs: saved });
      testLog('job-cancelled', { target: targetId, outputs: saved });
      if (hudShown) hideHud();
      hideOverlay();
      if (saved) notifyTray('انلغى التحويل', `انحفظ ${saved} ملف قبل الإلغاء — اضغط هون لفتح المجلد.`, 'info', err.outputs[0]);
      return;
    }
    if (hudShown) finishJobHud('error', 'ما قدرنا نكمّل التحويل', String((err && err.message) || err));
    const info = reportError('run-job', err, {
      path: files[0],
      drive: driveLabel(files[0]),
      targetId,
      exitCode: err && err.exitCode,
    });
    sendJobResult('job:error', { message: String((err && err.message) || err) });
    testLog('error', { target: targetId, message: info.message, path: files[0], exitCode: info.exitCode });
    diag('error', { target: targetId, message: info.message, path: files[0], exitCode: info.exitCode });
  } finally {
    clearTimeout(hudTimer);
    if (reservation && reservation.ok) await reservation.settle(completed);
    currentJob = null;
    jobAbort = null;
    refreshTrayMenu();
    if (jobTemp) await removeJobTemp(jobTemp);
  }
}

function finishJobHud(status, title, detail) {
  updateHud({ status, title, detail, percent: 100, indeterminate: false });
  scheduleHudAutoHide(status === 'done' ? 5000 : 8000);
}

/* ---------------------------- تنزيل الفيديو ----------------------------- */

/* آخر رابط منسوخ — منحفظه أول ما يننسخ، عشان لو قراءة الكليبورد رجّعت
   فاضي لحظة ما ينضغط الاختصار (بتحصل مع بعض التطبيقات) يظل عندنا الرابط. */
let lastClipboardUrl = '';
let lastClipboardText = '';
let lastClipboardMatch = '';
let lastClipboardAt = 0;
let downloadOpening = false;

/** قراءة نص الحافظة — Electron 44+ بترجّع Promise، فمنستنى النتيجة */
async function clipboardText() {
  return readClipboardText(clipboard);
}

async function rememberClipboardUrl() {
  const text = await clipboardText();
  const url = text === lastClipboardText ? lastClipboardMatch : extractUrl(text); // نص طويل منسوخ ما بينفحص كل مرة
  lastClipboardText = text;
  lastClipboardMatch = url;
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

let stagingReg = null;
function stagingRegistry() {
  if (!stagingReg) stagingReg = new StagingRegistry(path.join(app.getPath('userData'), 'staging.json'));
  return stagingReg;
}

/** نسخة yt-dlp بتتحدّث لحالها، ومنفصلة عن تحديث البرنامج */
let ytdlpUpdater = null;
let ytdlpScheduler = null;
function ytdlp() {
  if (!ytdlpUpdater) {
    ytdlpUpdater = new YtdlpUpdater({
      root: path.join(app.getPath('userData'), 'yt-dlp'),
      fetchImpl: (url, options) => net.fetch(url, options),
      log: diag,
    });
  }
  return ytdlpUpdater;
}

const downloadTemp = () => path.join(app.getPath('userData'), 'download-temp');

/* سيرفر الاختبارات على نفس الجهاز. النسخة المنشورة ما بتقبل أي عنوان محلي مهما كان */
const TEST_HOSTS = app.isPackaged ? [] : (testEnv.CONVERTER_ALLOW_LOCAL || '').split(',').filter(Boolean);

const newGuard = () =>
  new NetGuard({ allow: TEST_HOSTS, resolveProxy: (url) => session.defaultSession.resolveProxy(url) });

/** نوافذ التنزيل: الاختيار، ومكان الحفظ */
const videosDir = () => normalizePath(prefs.downloadDir || app.getPath('videos'));

function rememberVideosDir(chosen) {
  prefs.downloadDir = chosen;
  savePrefs();
  return chosen;
}

async function askVideoFile(title, ext) {
  const dir = videosDir();
  const defaultPath = path.join(dir, `${safeFileBase(title, dir)}.${ext}`);
  let outFile = defaultPath;
  if (!SKIP_SAVE_DIALOG) {
    outFile = await askSavePath(
      {
        title: 'حفظ الفيديو — غيّر الاسم أو المجلد',
        buttonLabel: 'تنزيل',
        defaultPath,
        filters: [ext === 'mp3' ? { name: 'صوت MP3', extensions: ['mp3'] } : { name: 'فيديو MP4', extensions: ['mp4'] }],
      },
      `.${ext}`,
      { useOverlayParent: false }
    );
    if (!outFile) return outFile;
    rememberVideosDir(path.dirname(outFile));
  }
  const taken = (file) => downloadFiles.has(file.toLowerCase());
  const { dir: folder, name } = path.parse(outFile);
  for (let n = 2; taken(outFile); n += 1) outFile = path.join(folder, `${name} (${n}).${ext}`);
  downloadFiles.add(outFile.toLowerCase());
  return outFile;
}

async function askVideosFolder(count) {
  if (SKIP_SAVE_DIALOG) return videosDir();
  const res = await showNativeDialog(
    'open',
    {
      title: `اختار مجلد الحفظ — رح ينزل ${countText(count, 'video')}`,
      buttonLabel: 'تنزيل هون',
      defaultPath: videosDir(),
      properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
    },
    { useOverlayParent: false }
  );
  return res.canceled || !res.filePaths.length ? null : rememberVideosDir(normalizePath(res.filePaths[0]));
}

/** جلسة لرابط واحد. المواقع الخمسة الأساسية بتاخد جلستها ورابطها بدون أي تغيير، إلا رابط منشور Instagram (sites/instagram.js) */
async function openDownloadSession({ url, signal, onStage, capture }) {
  const guard = newGuard();
  const link = instagram.postLink(isCore(url) ? url : await openLink(url, { guard, signal }));
  const Session = sessionClass(link);
  const opened = new Session({
    guard,
    tools: ytdlp().tools(),
    tempRoot: downloadTemp(),
    signal,
    log: diag,
    onStage,
    capture: (pageUrl) => capture(pageUrl, guard),
  });
  return Object.assign(await opened.open(), { link });
}

/** صورة صغيرة للبطاقة، لأنها بتنبعت مع كل تحديث للنسبة */
async function tinyImage(dataUrl) {
  const sharp = require('sharp');
  const image = await sharp(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')).resize(104, 72, { fit: 'cover' }).jpeg({ quality: 78 }).toBuffer();
  return `data:image/jpeg;base64,${image.toString('base64')}`;
}

function downloadJobs() {
  if (!downloads) {
    downloads = new DownloadJobs({
      openSession: openDownloadSession,
      cards: {
        show: (key, state, point) => showHud(state, point, key),
        update: (key, patch) => updateHud(patch, key),
        hide: (key) => hideHud(key),
        has: (key) => hudCards.has(key),
        expire: (key, ms) => scheduleHudAutoHide(ms, key),
      },
      windows: { pick: pickVideos, saveAs: askVideoFile, folder: askVideosFolder, capture: (url, options) => (isCore(url) ? capturePage : captureSitePage)(url, options) },
      limits: () => limits,
      onDenied: showLimitNotice,
      onChange: downloadsChanged,
      onDeadLink: () => overlayMode === 'download' && hideOverlay(),
      tinyImage,
      staging: stagingRegistry,
      report: reportError,
      diag,
      testLog: (event, data) => (event === 'download-progress' ? setTimeout(logHudMode, 80) : testLog(event, data)),
    });
  }
  return downloads;
}

/** currentJob بيضل «download:» طول ما في تنزيل شغّال، فالتحويل والتحديث بيستنوا */
function downloadsChanged(count) {
  if (count) {
    if (!currentJob) currentJob = 'download:queue';
    registerDownloadEscape();
  } else {
    currentJob = null;
    downloadFiles.clear();
    unregisterDownloadEscape();
  }
  refreshTrayMenu();
}

function runDownloadJob(targetId) {
  const job = downloadJobs().preview;
  if (!job || !canDownload()) return;
  keepOpen = false;
  clearTimeout(hideTimer);
  downloads.preview = null; // hideOverlay بتلغي اللي ما انختارت جودته
  hideOverlay();
  downloads.start(job, targetId).catch((err) => reportError('run-download', err));
}

/** الشريط ما لازم ياخد تركيز أو يحجب نقرات (للاختبارات) */
function logHudMode() {
  if (!hudWin || hudWin.isDestroyed()) return;
  testLog('download-progress-mode', { clickThrough: true, focused: hudWin.isFocused(), focusable: hudWin.isFocusable(), hud: true });
}

/** الدولاب والبطاقة سوا، والبحث بيبلّش والمستخدم لسا عم يختار الجودة */
function openDownloadWheel(url) {
  const point = screen.getCursorScreenPoint();
  showOverlay('download', [], point, { url });
  downloadJobs().open(url, point);
}

/** اختصار تنزيل الفيديو المحفوظ: نقرأ آخر رابط منسوخ ونفتح دولاب التنزيل */
async function downloadFromClipboard() {
  if (downloadOpening || !canDownload()) return;

  // إذا الدولاب مفتوح أصلاً ما منعيد فتحه (ضغط مطوّل على V)
  if (pending && pending.mode === 'download' && overlayWin && overlayWin.isVisible()) return;

  downloadOpening = true;
  try {
    const url = await clipboardVideoUrl();
    if (!url) {
      const text = await clipboardText();
      // محتوى الحافظة ما بينكتب بالسجل أبداً — ممكن يكون كلمة سر
      diag('download-no-url', { len: text.length });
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
    openDownloadWheel(url);
  } catch (err) {
    diag('download-open-error', { message: String((err && err.message) || err) });
  } finally {
    downloadOpening = false;
  }
}

/* ------------------------------- الخروج ---------------------------------- */

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** الخروج من قائمة الأيقونة: إذا في عملية شغّالة منسأل، وبعدها منوقفها ومنستنى تنظيفها */
async function requestQuit() {
  if (updateInstallState === 'installing') return; // التحديث رح يسكّر البرنامج لحاله
  if (!currentJob) {
    app.quit();
    return;
  }
  if (quitPromptOpen) return;
  quitPromptOpen = true;
  let answer = null;
  try {
    answer = await showNativeDialog('message', {
      type: 'warning',
      title: 'في عملية شغّالة',
      message: 'في عملية لسا ما خلصت.',
      detail: 'إذا طلعت هلأ رح تتوقف وما بينحفظ ناتجها.',
      buttons: ['خلّيها تكمّل', 'وقّفها واطلع'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
  } catch (err) {
    reportError('quit-prompt', err);
  } finally {
    quitPromptOpen = false;
  }
  if (!answer || answer.response !== 1) return;
  if (updateInstallState === 'installing') return;

  diag('quit-during-job', { job: currentJob });
  await stopCurrentJob('quit');
  app.quit();
}

/** بتوقف العملية الشغّالة وعملياتها الفرعية، وبتستنى تنظيف ملفاتها */
async function stopCurrentJob(source) {
  abortCurrentJob(source);
  killChildren();
  for (let i = 0; i < 80 && currentJob; i += 1) await wait(100);
}

/* -------------------------- إعادة تشغيل البرنامج -------------------------- */

/** شو بيضيع إذا سكّر البرنامج هلأ؟ */
function unfinishedWork() {
  const job = String(currentJob || '');
  const lost = [];
  if (job) lost.push(`في ${job.startsWith('download:') ? 'تنزيل' : 'تحويل'} شغّال — رح يتوقف وما بينحفظ ناتجه`);
  if ((updateWanted && updateReadyTask) || updateInstallState) lost.push('في تحديث عم ينزل — رح يتوقف، وبتقدر ترجع تنزّله');
  if (settingsDirty) lost.push('في تغييرات بالإعدادات ما انحفظت — رح تضيع');
  return lost;
}

async function askRestart({ message, detail, cancelLabel, signal }) {
  const visible = settingsWin && !settingsWin.isDestroyed() && settingsWin.isVisible() && !settingsWin.isMinimized();
  try {
    const answer = await showNativeDialog(
      'message',
      {
        type: 'warning',
        title: 'إعادة تشغيل البرنامج',
        message,
        detail: detail.join('\n'),
        buttons: ['إعادة التشغيل', cancelLabel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        signal,
      },
      { parent: visible ? settingsWin : null }
    );
    return answer.response === 0;
  } catch (err) {
    reportError('restart-prompt', err);
    return false;
  }
}

/** بيسكّر البرنامج بالكامل وبيرجع يفتحه، ومعه نافذة الإعدادات إذا كانت مفتوحة. false = ما رح يصير */
async function restartApp(source, { confirmed = false } = {}) {
  const blocked = () => restarting || updateInstallState === 'installing'; // التحديث بيعيد تشغيله لحاله
  if (blocked()) return false;
  const lost = unfinishedWork();
  if (lost.length && !confirmed) {
    if (quitPromptOpen) return false;
    quitPromptOpen = true;
    const yes = await askRestart({ message: 'بدك تعيد تشغيل البرنامج هلأ؟', detail: lost, cancelLabel: 'إلغاء' });
    quitPromptOpen = false;
    if (!yes || blocked()) return false;
  }

  restarting = true;
  diag('restart', { source, job: currentJob });
  testLog('restart', { source, job: currentJob });
  sendToSettings('app:restarting');
  await stopCurrentJob('restart');

  const args = process.argv.slice(1).filter((arg) => !['--open-settings', '--updated', '--update-failed'].includes(arg));
  if (settingsWin && !settingsWin.isDestroyed()) args.push('--open-settings');
  // النسخة المحمولة لازم تعيد تشغيل ملف الـ exe الأصلي، مش نسخة الـ temp
  const portableExe = normalizePath(process.env.PORTABLE_EXECUTABLE_FILE);
  // Electron بيستنى هالعملية تنتهي قبل ما يفتح الجديدة، فقفل النسخة الوحدة بيكون انفك
  app.relaunch(portableExe && fs.existsSync(portableExe) ? { execPath: portableExe, args } : { args });
  endPages();
  app.exit(0);
  return true;
}

/** صفحة معلّقة بتضل عمليتها شغّالة لحالها بعد ما يسكّر البرنامج، فمننهي الصفحات قبله */
function endPages() {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.forcefullyCrashRenderer();
}

/* --------------------------- اختيار من المستكشف -------------------------- */

function explorerSelection() {
  // خطاف اختبار فقط: محاكاة تحديد ملفات من المستكشف (يفيد اختبار محرّكات الأقراص غير C:)
  if (testEnv.CONVERTER_TEST_SELECTION) {
    const files = normalizePaths(testEnv.CONVERTER_TEST_SELECTION.split('|'));
    diag('explorer-selection', { source: 'test', files: files.length, drives: [...new Set(files.map(driveLabel))] });
    return Promise.resolve(files);
  }

  return new Promise((resolve) => {
    execFile(
      systemTool('powershell.exe'),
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
  if (notifyIfBusy()) return;
  const selected = normalizePaths(await explorerSelection());
  testLog('selection', { files: selected.length, drives: [...new Set(selected.map(driveLabel))] });
  if (selected.length) {
    showOverlay('menu', selected, screen.getCursorScreenPoint());
  } else {
    await pickFiles();
  }
}

async function pickFiles() {
  if (notifyIfBusy()) return;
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
      // نتيجة فحص الملف: pending | file | other | unavailable | bypass
      gate: 'unknown',
      armWanted: false,
      probeId: 0,
      checkLogged: false,
    };

    function activeMouseShortcut() {
      const sc = currentConvertShortcut();
      return sc && sc.type === 'mouse' ? sc : null;
    }

    const mods = new ModifierTracker();
    const mergeEventModifiers = (e) => mods.merge(e);
    const modifierState = (e) => mods.state(e);

    /**
     * نفتح الدولاب بس إذا كانت المسكة بدأت فوق ملف.
     * - pending: لسا عم نفحص — منستنى النتيجة
     * - other: المسكة مش على ملف → ما في دولاب
     * - file / unavailable / bypass: منفتح
     */
    function armIfAllowed(phys) {
      if (st.armed) return;
      if (st.gate === 'other') {
        logFileCheck();
        st.armWanted = false;
        return;
      }
      if (st.gate === 'pending') {
        st.armWanted = true;
        return;
      }
      logFileCheck();
      st.armed = true;
      st.armWanted = false;
      armWheel({ x: phys.x, y: phys.y });
    }

    /**
     * نتيجة الفحص بتنكتب بالسجل مرة وحدة لكل مسكة، وبس لما يكون الاختصار مطابق.
     * النقرات العادية وأماكنها ما بتنكتب.
     */
    function logFileCheck() {
      if (st.checkLogged) return;
      st.checkLogged = true;
      diag(st.gate === 'unavailable' ? 'filecheck-fallback' : 'filecheck', {
        gate: st.gate,
        moved: st.moved,
        shift: mods.held.Shift,
      });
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
      const since = mods.snapshot();
      const onModifiers = (mask) => {
        if (id !== st.probeId) return;
        mods.reconcile(mask, since);
        // كنا رح نفتح بسبب مفتاح عالق مش مضغوط فعلياً
        const sc = activeMouseShortcut();
        if (st.armWanted && !(sc && matchesModifiers(sc, modifierState()))) st.armWanted = false;
      };
      fileProbe.probe(e.x, e.y, onModifiers).then((onFile) => {
        if (id !== st.probeId || !st.down) return; // مسكة جديدة أو انتهت — ما تهمنا
        st.gate = onFile === null ? 'unavailable' : onFile ? 'file' : 'other';
        const event = onFile === null ? 'filecheck-fallback' : 'filecheck';
        const info = {
          onFile,
          gate: st.gate,
          x: e.x,
          y: e.y,
          moved: st.moved,
          shift: mods.held.Shift,
        };
        testLog(event, info);
        if (st.armWanted) logFileCheck();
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
      st.checkLogged = false;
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
      startFileCheck(e);
    });

    hook.on('mousemove', (e) => {
      if (!st.down || capturePaused()) return; // بيوصل مع كل حركة ماوس، فالفحص الأرخص أول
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
      if (overlayMode) diag('mouse-up', { mode: overlayMode, job: currentJob || null });
      if (overlayMode === 'drop' && !currentJob) {
        // الفرصة الأخيرة: ممكن الإفلات يوصل بعد رفع الزر بلحظة
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          if (!currentJob && !keepOpen) hideOverlay();
        }, 900);
        sendToOverlay('wheel:mouseup', {});
      }
    });

    let escDown = false;
    let lastEscAt = 0;
    hook.on('keydown', (e) => {
      // Esc وقت تنزيل الفيديو = إلغاء فوري بدون ما نعلّق خيط الخطاف
      // والدولاب مفتوح Esc بتسكّره هو، مش التنزيل اللي وراه
      if (e.keycode === 1 && currentJob && String(currentJob).startsWith('download:')) {
        if (overlayMode) return;
        setImmediate(() => abortCurrentDownload('hook-escape'));
        return;
      }
      // التحويل بالخلفية: مرتين، لأن Esc وحدة بتنضغط كتير بالبرامج التانية وممكن تضيّع شغل طويل
      if (e.keycode === 1 && jobAbort && !(overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible())) {
        const now = Date.now();
        // تكرار الضغط المطوّل ما بينحسب ضغطة تانية
        if (!escDown) {
          if (now - lastEscAt < 1200) setImmediate(() => abortCurrentJob('hook-escape-twice'));
          lastEscAt = now;
        }
        escDown = true;
        return;
      }
      // منتابع المفاتيح حتى والإعدادات مفتوحة، وإلا بيضيع رفع المفتاح وبيعلق
      const mod = modifierFromKeycode(e.keycode);
      if (!mod) return;
      mods.key(mod, true);
      if (capturePaused()) return;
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
      if (e.keycode === 1) escDown = false;
      const mod = modifierFromKeycode(e.keycode);
      if (!mod) return;
      mods.key(mod, false);
      if (capturePaused()) return;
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
    notifyIfBusy({ once: true });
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

// eslint-disable-next-line no-unused-vars -- مش مربوطة بالقائمة حالياً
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

/** القائمة بتنبنى من جديد لما تبلّش أو تخلص عملية (بند الإلغاء) */
let refreshTrayMenu = () => {};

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
      {
        label: downloads && downloads.size > 1 ? 'إلغاء كل التنزيلات' : 'إلغاء العملية الحالية',
        visible: !!(jobAbort || (downloads && downloads.size)),
        click: () => abortCurrentJob('tray'),
      },
      { label: 'إعادة تشغيل البرنامج', enabled: updateInstallState !== 'installing', click: () => restartApp('tray') },
      { type: 'separator' },
      { label: 'الإعدادات', click: () => openSettings() },
      { label: 'الخروج', click: () => requestQuit() },
    ]);

  refreshTrayMenu = () => {
    if (tray && !tray.isDestroyed()) tray.setContextMenu(build());
  };
  refreshTrayMenu();
  tray.on('balloon-click', () => {
    if (balloonReveal) revealPath(balloonReveal);
  });
  tray.on('double-click', () => pickFiles());

  const firstRun = !prefs.seenIntro;
  if (firstRun || prefs.lastVersion !== app.getVersion()) {
    prefs.seenIntro = true;
    prefs.lastVersion = app.getVersion();
    savePrefs();
  }
  if (firstRun) {
    const convertLabel = formatShortcut(prefs.shortcuts.convert);
    setTimeout(() => {
      try {
        tray.displayBalloon({
          title: 'محوّل الملفات جاهز',
          content: `اسحب أي ملف من المستكشف وطبّق ${convertLabel} وأنت بتسحب — بيطلع الدولاب. ومنه بتختار PDF أو DOC أو صورة أو HEIC/DNG أو ZIP/RAR أو صوت.`,
          iconType: 'info',
          noSound: true,
        });
      } catch (_) {
        /* بعض الأنظمة ما بتدعم البالون */
      }
    }, 1200);
  }
}

// eslint-disable-next-line no-unused-vars -- مش مربوطة بالقائمة حالياً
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
      '٤. الملف الجديد بينحفظ جنب الأصلي.\n' +
      '     وإذا اخترت "اسألني كل مرة" من الإعدادات، بتختار الاسم والمكان قبل كل تحويل.\n\n' +
      '٥. بدك تشيل أو تضيف صيغ من الدولاب، أو تغيّر الاختصارات؟ من أيقونة البرنامج جنب الساعة اختار "الإعدادات".\n' +
      '     لازم تختار صيغة وحدة على الأقل.\n\n' +
      `لو تركت مفاتيح اختصار التحويل (${convertLabel}) قبل الإفلات، الدولاب بيسكّر — طبّقها مرة تانية وبيرجع.\n\n` +
      'الدولاب بيفتح بس إذا مسكت الملف بالماوس من المستكشف — إذا ضغطت على الفراغ أو على نافذة تانية ما بيفتح.\n\n' +
      'أمثلة: صورة ← PDF أو وورد أو PNG/JPG/HEIC/DNG، PDF ← صور أو وورد، وورد ← PDF، فيديو ← MP3/WAV، أي ملف/مجلد ← ZIP أو RAR.\n' +
      'فك الضغط: إذا سحبت ملف ZIP أو RAR وضغطت ZIP أو RAR — أو أفلته بأي مكان بالدولاب — بينفك جوّا مجلد باسم الأرشيف.\n' +
      'RAR: الضغط بملف .rar بيحتاج برنامج WinRAR منصّب على الجهاز. أما الفك فما بيحتاج WinRAR — ZIP و RAR بينفكّوا بدون برامج.\n' +
      'HEIC/DNG: القراءة أو التحويل لـ HEIC/DNG ممكن يحتاج أدوات خارجية (ImageMagick / heif-convert / LibRaw) حسب الجهاز.\n\n' +
      'بديل: Ctrl+Alt+C يحوّل الملفات المحددة في المستكشف، أو من أيقونة البرنامج جنب الساعة.\n' +
      `تنزيل فيديو: انسخ رابط الفيديو من أي موقع واضغط ${downloadLabel} —\n` +
      '     بيطلع دولاب التنزيل: 1080p أو 720p أو 480p أو 360p أو MP4 (أفضل جودة) أو MP3.\n' +
      '     بعد ما تختار، بتطلع نافذة حفظ: غيّر اسم الملف واختار مجلد الحفظ قبل ما يبدأ التنزيل.\n' +
      '     إذا الرابط فيه أكتر من فيديو، بتطلعلك قائمة تختار منها.\n' +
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
      runDownloadJob(targetId);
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
    if (currentJob && overlayMode !== 'download') {
      abortCurrentJob('cancel');
      return;
    }
    hideOverlay();
  });

  ipcMain.handle('hud:ready', () => hudView());

  ipcMain.on('hud:cancel', (_e, key) => {
    abortCurrentDownload('hud-cancel', String(key || ''));
  });

  // الشريط شفاف للنقرات إلا والماوس فوق زر من أزراره
  ipcMain.on('hud:over-button', (_e, over) => setHudOver(over));

  ipcMain.on('hud:action', (_e, key, action) => {
    hudAction(String(key), String(action)).catch((err) => reportError('hud-action', err));
  });

  /* ----------------------------- الإعدادات ----------------------------- */

  ipcMain.handle('settings:get', () => ({
    formats: normalizeWheelOrder(prefs.wheelOrder).map((id) => TARGETS[id]).filter(Boolean),
    defaultOrder: [...ORDER],
    enabled: wheelFormatIds(),
    saveMode: prefs.saveMode,
    shortcuts: { ...prefs.shortcuts },
    defaults: { ...DEFAULT_SHORTCUTS },
    draft: takeRestoredDraft(),
  }));

  function takeRestoredDraft() {
    const draft = restoredDraft;
    restoredDraft = null;
    return draft;
  }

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
    if (isPayload && payload.saveMode) prefs.saveMode = normalizeSaveMode(payload.saveMode);
    savePrefs();
    applyShortcutSettings();
    diag('settings-save', { formats: list, order: nextOrder, saveMode: prefs.saveMode, shortcuts: { ...prefs.shortcuts } });
    testLog('settings-save', { formats: list, order: nextOrder, saveMode: prefs.saveMode, shortcuts: { ...prefs.shortcuts } });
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

  ipcMain.on('settings:dirty', (_e, draft) => {
    settingsDirty = !!draft;
    settingsDraft = draft && typeof draft === 'object' ? draft : null;
  });

  ipcMain.handle('app:restart', () => restartApp('settings'));

  ipcMain.on('settings:close', () => {
    settingsRecording = false;
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.close();
  });

  ipcMain.on('settings:content-height', (_e, height) => fitSettings(Number(height)));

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

  /* ---------------------------- حدود الاستخدام ---------------------------- */

  ipcMain.handle('limits:get', limitsView);
  limits.on('changed', (succeeded) => sendToSettings('limits:changed', succeeded));

  function openUpgradePage() {
    const url = upgradeUrl();
    if (url) shell.openExternal(url).catch((err) => reportError('upgrade-page', err));
  }
  ipcMain.on('limits:upgrade', openUpgradePage);

  ipcMain.handle('update:current', () => app.getVersion());

  const updateMode = () => resolveUpdateMode(process.env, app.isPackaged ? process.execPath : '');

  const checkReply = (result, extra = {}) => ({
    ok: true,
    current: result.current,
    latest: result.latest,
    available: result.available,
    notes: result.notes || '',
    mode: result.mode,
    assetName: result.asset ? result.asset.name : '',
    releaseUrl: result.releaseUrl || '',
    ...extra,
  });

  /** النسخة المثبّتة على electron-updater؛ Portable و NoInstall ما بيدعمهم فبيضلوا على updater.js */
  const installedUpdaterFor = (mode) => {
    if (mode !== 'installed' || testEnv.CONVERTER_UPDATE_API_BASE) return null;
    if (!app.isPackaged && !UPDATE_FEED) return null;
    if (!installedUpdater) {
      const { autoUpdater, CancellationToken } = require('electron-updater');
      if (UPDATE_FEED) {
        autoUpdater.forceDevUpdateConfig = true;
        autoUpdater.setFeedURL({ provider: 'generic', url: UPDATE_FEED });
      }
      installedUpdater = new InstalledUpdater({
        autoUpdater,
        CancellationToken,
        currentVersion: app.getVersion(),
        log: (level, message) => diag('updater-log', { level, message: String((message && message.message) || message).slice(0, 500) }),
      });
    }
    return installedUpdater;
  };

  let updateCheckedAt = 0;
  /** المثبّتة بس. Portable ملف واحد بيتبدّل، وما إله تجهيز */
  const updatePrepFor = (mode) => {
    if (mode !== 'installed' || !app.isPackaged) return null;
    if (!updatePrep) updatePrep = new UpdatePrep({ exe: process.execPath, version: app.getVersion(), stateFile: path.join(updatesDir(), 'prepared.json'), log: diag });
    return updatePrep;
  };
  // بقايا التحديث السابق، بعد ما يخلص الإقلاع
  setTimeout(() => {
    const prep = updatePrepFor(updateMode());
    if (prep) prep.cleanup().catch((err) => reportError('update-cleanup', err));
  }, 10000);

  async function runUpdateCheck() {
    const mode = updateMode();
    const installed = installedUpdaterFor(mode);
    try {
      const result = installed
        ? await installed.check()
        : await checkForUpdates({
            currentVersion: app.getVersion(),
            mode,
            apiBase: testEnv.CONVERTER_UPDATE_API_BASE || undefined,
            token: testEnv.CONVERTER_UPDATE_TOKEN || undefined,
            timeoutMs: 12000,
          });
      updateCheckResult = result;
      if (updateDownloaded && !(result.available && updateDownloaded.version === result.latest)) updateDownloaded = null;
      updateCheckedAt = Date.now();
      diag('update-check', {
        current: result.current,
        latest: result.latest,
        available: result.available,
        mode,
        engine: installed ? 'electron-updater' : 'builtin',
        asset: result.asset && result.asset.name,
      });
      return checkReply(result);
    } catch (err) {
      if (!updateDownloaded) updateCheckResult = null; // الجاهز للتثبيت ما بيضيع لأنه النت انقطع
      diag('update-check-error', {
        message: String((err && err.message) || err).slice(0, 500),
        code: (err && err.code) || '',
      });
      return { ok: false, error: updateErrorMessage(err) };
    }
  }

  /** فحص واحد بنفس الوقت، سواء طلبه المؤقّت أو الإعدادات أو الإشعار */
  function checkUpdate() {
    // تنزيل أو تثبيت شغّال: ما منصفّر حالته، والواجهة بترجع تتابعه
    if ((updateReadyTask || updateInstallState) && updateCheckResult) {
      return Promise.resolve(checkReply(updateCheckResult, { running: updateProgress() }));
    }
    if (!updateCheckTask) {
      updateCheckTask = runUpdateCheck().finally(() => {
        updateCheckTask = null;
      });
    }
    return updateCheckTask;
  }

  function updateProgress() {
    if (updateInstallState) return { type: updateInstallState };
    return updateWanted ? { type: 'progress', percent: updatePercent } : { type: 'preparing' };
  }

  /** فحص الإعدادات: إذا في إصدار جديد بيبلّش يجهز بالخلفية، فالضغطة بتكون سريعة */
  ipcMain.handle('update:check', async () => {
    const res = await checkUpdate();
    if (!res.ok || !res.available || res.mode === 'manual' || res.running) return res;
    if (!updateDownloaded) getUpdateReady();
    return updateReadyTask ? { ...res, running: updateProgress() } : res;
  });

  ipcMain.handle('notice:ready', () => noticeState);

  ipcMain.on('notice:resize', (_e, height) => {
    if (!noticeVisible()) return;
    placeNotice(height);
    if (!noticeWin.isVisible()) {
      noticeWin.showInactive();
      testLog('notice', { status: noticeState.status, version: noticeState.version || '' });
    }
  });

  ipcMain.on('notice:action', (_e, action) => {
    diag('update-notice', { action });
    if (action === 'update') {
      runUpdate().catch((err) => reportError('update-notice', err));
      return;
    }
    if (noticeState.status === 'limit') {
      if (action === 'upgrade') openUpgradePage();
      hideNotice();
      return;
    }
    if (action === 'settings') {
      hideNotice();
      openSettings();
      return;
    }
    if (action === 'page') openUpdatePage();
    if (action !== 'hide' && updateScheduler) updateScheduler.later(noticeState.version || '');
    hideNotice();
  });

  let updateRun = null;
  /** ضغطة وحدة من الإشعار أو الإعدادات: فحص ثم تنزيل ثم تثبيت ثم إعادة تشغيل. الضغط المكرر بينضم لنفس العملية */
  function runUpdate() {
    if (!updateRun) {
      updateWanted = true;
      updateRun = downloadAndInstall().finally(() => {
        updateRun = null;
        updateWanted = false;
      });
    }
    return updateRun;
  }

  async function downloadAndInstall() {
    if (updateInstallState) return;
    updatePercent = 0;
    if (updateNoticeVisible()) showNotice({ status: 'downloading', version: noticeState.version || '', percent: 0 }); // رد فوري على زر الإشعار
    if (updateReadyTask) {
      publishUpdate({ type: 'progress', percent: 0 });
      if (updatePrep) updatePrep.hurry();
      await updateReadyTask;
    }
    if (updateDownloaded) publishUpdate({ type: 'installing', version: updateDownloaded.version });
    if (!updateDownloaded || (await hasNewer(updateDownloaded.version))) {
      const res = await checkUpdate();
      if (!res.ok) {
        publishUpdate({ type: 'error', message: res.error });
        return;
      }
      if (!res.available) {
        hideNotice();
        sendToSettings('update:status', { ...res, type: 'latest' });
        return;
      }
      const ready = await getUpdateReady();
      if (!ready.ok) {
        publishUpdate({ type: 'error', message: ready.error });
        return;
      }
    }
    await installUpdate();
  }

  /** الجاهز لسا آخر إصدار؟ طلب واحد صغير، وإذا ما رد بسرعة منثبّت الجاهز */
  async function hasNewer(version) {
    if (Date.now() - updateCheckedAt < 60 * 1000) return false;
    const installed = installedUpdaterFor(updateMode());
    try {
      const latest = UPDATE_FEED && installed ? (await installed.check({ timeoutMs: 1500 })).latest : await latestTag({ timeoutMs: 1500 });
      return compareVersions(latest, version) > 0;
    } catch (err) {
      diag('update-check-error', { message: String((err && err.message) || err).slice(0, 300), code: (err && err.code) || '', quick: true });
      return false;
    }
  }
  ipcMain.handle('update:run', runUpdate);

  updateScheduler = new UpdateScheduler({
    check: async () => {
      if (updateInstallState || updateReadyTask) return { ok: true, available: false };
      const res = await checkUpdate();
      if (!res.ok || !res.available || res.mode === 'manual') return res;
      // الإشعار بيطلع لما يصير كل شي جاهز، فالضغطة بتكون سريعة
      const ready = await getUpdateReady();
      return { ...res, retry: ready.retry };
    },
    notify: (result) => {
      // ما منغطي إشعار ظاهر
      if (updateNoticeVisible() || updateInstallState || updateWanted) return;
      showNotice({ status: result.mode === 'manual' ? 'manual' : 'available', version: result.latest });
    },
    firstDelayMs: Number(testEnv.CONVERTER_UPDATE_FIRST_DELAY) || undefined,
  });
  if (app.isPackaged || UPDATE_FEED) updateScheduler.start();
  reportUpdateOutcome();
  reopenSettings();

  function openUpdatePage() {
    const url = (updateCheckResult && updateCheckResult.releaseUrl) || '';
    const base = `https://github.com/${REPO.owner}/${REPO.repo}/releases`;
    shell.openExternal(url.startsWith(`${base}/`) ? url : `${base}/latest`).catch((err) => reportError('update-page', err));
  }
  ipcMain.on('update:open-page', openUpdatePage);

  /** تنزيل ثم تجهيز. مهمة وحدة بنفس الوقت: اللي بالخلفية بتكمّل هي نفسها إذا المستخدم ضغط */
  function getUpdateReady() {
    if (!updateReadyTask) {
      updateReadyTask = runGetReady().finally(() => {
        updateReadyTask = null;
        if (!updateWanted && updateDownloaded) sendToSettings('update:status', { ...checkReply(updateCheckResult), type: 'available' });
      });
      if (!updateWanted) sendToSettings('update:status', { type: 'preparing' });
    }
    return updateReadyTask;
  }

  async function runGetReady() {
    while (currentJob && !updateWanted) await wait(1000); // ما منبطّئ تحويل أو تنزيل شغّال
    if (!updateDownloaded) {
      const res = await runUpdateDownload();
      if (!res.ok) {
        if (!updateWanted) sendToSettings('update:status', { type: 'error', message: res.error });
        return res;
      }
    }
    await prepareDownloaded(updateDownloaded);
    return { ok: true };
  }

  /** فشل التجهيز مش فشل التحديث: المثبّت بيعمل كل شي لحاله، بس أبطأ */
  async function prepareDownloaded(update) {
    const prep = updatePrepFor(updateMode());
    if (!prep) return false;
    try {
      if (await prep.isReady(update)) return true;
      if (updateWanted) {
        prep.hurry();
        publishUpdate({ type: 'installing', version: update.version });
      }
      return await prep.prepare(update);
    } catch (err) {
      reportError('update-prepare', err);
      return false;
    }
  }

  async function runUpdateDownload() {
    const abort = new AbortController();
    updateAbort = abort;
    updateDownloaded = null;
    const startedAt = Date.now();
    diag('update-download-start', { version: updateCheckResult.latest, size: (updateCheckResult.asset || {}).size || 0 });
    const options = {
      checkResult: updateCheckResult,
      signal: abort.signal,
      onProgress: (p) => {
        updatePercent = p.percent;
        if (!updateWanted) return;
        publishUpdate({
          type: 'progress',
          percent: p.percent,
          transferred: p.transferred,
          total: p.total,
          bytesPerSecond: p.bytesPerSecond,
        });
      },
    };
    try {
      const installed = installedUpdaterFor(updateCheckResult.mode);
      const downloaded = installed
        ? await installed.download(options)
        : await downloadUpdate({ ...options, destDir: updatesDir(), timeoutMs: 30000 });
      updateDownloaded = downloaded;
      // ما منوصل لهون إلا بعد ما تنجح البصمة
      diag('update-downloaded', {
        version: downloaded.version,
        name: downloaded.name,
        size: downloaded.size,
        ms: Date.now() - startedAt,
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
        message: String((err && err.message) || err).slice(0, 500),
        code: (err && err.code) || '',
      });
      // ملف خربان ما منضل ننزّله كل شوي
      return { ok: false, error: updateErrorMessage(err), retry: ['NETWORK', 'TIMEOUT'].includes(err && err.code) };
    } finally {
      if (updateAbort === abort) updateAbort = null;
    }
  }

  async function installUpdate() {
    const update = updateDownloaded; // فحص جديد ممكن يصفّر updateDownloaded خلال الانتظار
    const busy = () =>
      !!currentJob || !!(overlayWin && !overlayWin.isDestroyed() && overlayWin.isVisible());
    if (busy()) {
      updateInstallState = 'waiting';
      diag('update-install-wait', { job: currentJob });
      publishUpdate({ type: 'waiting' });
      while (busy()) await wait(200);
    }
    if (restarting) return;
    updateInstallState = 'installing';
    currentJob = 'update'; // ما منبلّش عملية جديدة والبرنامج على وشك يسكّر
    refreshTrayMenu();
    const mode = updateMode();
    const { version } = update;
    diag('update-install', { version, mode, file: update.filePath });
    publishUpdate({ type: 'installing', version });
    try {
      await startInstaller(update, mode);
    } catch (err) {
      clearMark(updatesDir());
      updateDownloaded = null; // المحاولة الجاية بتتحقق من الملف من جديد، وبتنزّله بس إذا خربان
      updateInstallState = '';
      if (currentJob === 'update') currentJob = null;
      refreshTrayMenu();
      diag('update-install-failed', { version, mode, code: (err && err.code) || '', message: String((err && err.message) || err).slice(0, 500) });
      publishUpdate({ type: 'error', message: updateErrorMessage(err) });
      return;
    }
    diag('update-installer-started', { version, mode });
    testLog('update-installer-started', { version, mode });
    keepSettingsOpen();
    endPages();
    app.exit(0); // المثبّت عم يستنى البرنامج يسكّر
  }

  /** بيرجع بعد ما نتأكد إنه المثبّت (أو مساعد النسخة المحمولة) اشتغل فعلاً */
  async function startInstaller(update, mode) {
    const mark = () => markUpdate(updatesDir(), { from: app.getVersion(), to: update.version });
    if (mode !== 'portable') {
      const installed = installedUpdaterFor(mode);
      if (!installed) throw new Error('Update is not supported when running from source');
      const prep = updatePrepFor(mode);
      const [, ready] = await Promise.all([installed.verify(update), prep ? prep.isReady(update) : false]);
      if (prep && !ready) {
        // نسخة مجهّزة ناقصة أو انلمست: ما بتنستعمل أبداً
        await prep.discard();
        await prepareDownloaded(update);
      }
      mark();
      await installed.start(update);
      return;
    }
    mark();
    const res = await applyUpdate({
      version: update.version,
      assetPath: update.filePath,
      targetExe: normalizePath(process.env.PORTABLE_EXECUTABLE_FILE),
      runningExe: normalizePath(process.execPath),
      pid: process.pid,
      userDataDir: app.getPath('userData'),
      integrity: update.integrity,
      size: update.size,
      helperPath: path.join(__dirname, 'update-helper.ps1'),
      env: process.env,
    });
    if (!res.ok) throw Object.assign(new Error(res.error), { code: res.errorCode });
  }

  ipcMain.on('app:reveal', (_e, filePath) => revealPath(filePath));

  ipcMain.on('app:open', async (_e, filePath) => {
    const problem = await openResult('file', filePath);
    if (problem) notifyTray('فتح الملف', problem, 'warning');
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

let hotkeyFailures = '';

/** اختصار محجوز لبرنامج تاني = منخبر المستخدم، مرة وحدة لنفس المشكلة */
function reportHotkeyFailures(failed) {
  const key = failed.join('، ');
  if (key && key !== hotkeyFailures) {
    notifyTray(
      'اختصار ما اشتغل',
      `ما قدرنا نفعّل ${key} — ممكن برنامج تاني حاجزه أو مستعمل لشي تاني هون. غيّره من الإعدادات.`,
      'warning'
    );
  }
  hotkeyFailures = key;
}

function registerHotkey() {
  unregisterHotkeys();
  const failed = [];

  // نافذة الإعدادات مفتوحة = ما نسجّل اختصارات عالمية (عشان ما نمنع الكتابة/الضغط جوّاها)
  if (settingsWin && !settingsWin.isDestroyed() && !settingsWin.isMinimized()) return;

  const convertSc =
    parseShortcut(prefs.shortcuts.convert) || parseShortcut(DEFAULT_SHORTCUTS.convert);
  const downloadSc =
    parseShortcut(prefs.shortcuts.download) || parseShortcut(DEFAULT_SHORTCUTS.download);

  // اختصار ثابت إضافي لتحويل الملفات المحددة في المستكشف
  if (!registerGlobalShortcut(SELECTION_HOTKEY, () => convertSelectionOrPick(), 'hotkey')) failed.push('Ctrl+Alt+C');

  // إذا كان اختصار التحويل من الكيبورد (مش ماوس + مفتاح تعديل) نسجّله عالمستوى
  if (convertSc && convertSc.type === 'key' && !isSelectionHotkey(convertSc.canonical)) {
    const accel = toElectronAccelerator(convertSc.canonical);
    if (!registerGlobalShortcut(accel, () => convertSelectionOrPick(), 'hotkey-convert')) {
      failed.push(formatShortcut(convertSc.canonical));
    }
  }

  // اختصار تنزيل الفيديو المحفوظ
  if (downloadSc && downloadSc.type === 'key' && !isSelectionHotkey(downloadSc.canonical)) {
    const accel = toElectronAccelerator(downloadSc.canonical);
    if (!registerGlobalShortcut(accel, () => downloadFromClipboard(), 'hotkey-download')) {
      failed.push(formatShortcut(downloadSc.canonical));
    }
  }
  reportHotkeyFailures(failed);
}

/** يطبّق الاختصارات المحفوظة فوراً على الرصد والاختصارات العالمية */
function applyShortcutSettings() {
  registerHotkey();
  if (app.isReady()) restartGestureWatcher('shortcuts');
}

/** المستخدم فتح البرنامج وهو شغّال */
function openedAgain() {
  // مساعد النسخ القديمة بيرجع يفتح البرنامج بعد ما فتحه المثبّت — هاي مش طلب من المستخدم
  if (Date.now() < updateSettleUntil) {
    showUpdatedNotice();
    return;
  }
  pickFiles();
  if (currentJob) return;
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
}

/** النسخة الجديدة بتقلع فعلاً: كل الملفات انحمّلت، ونافذة رسمت صفحة. ما بتبين على الشاشة وما بتلمس شي */
function runPreflight() {
  setTimeout(() => app.exit(1), 30000);
  app.whenReady()
    .then(() => new BrowserWindow({ show: false, webPreferences: { sandbox: true } }).loadFile(path.join(__dirname, 'ui', 'notice', 'index.html')))
    .then(() => app.exit(0), () => app.exit(1));
}

if (PREFLIGHT) {
  runPreflight();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // ويندوز ممكن يسلّم هالحدث بنص إنشاء نافذة، ووقتها كان ينعمل إشعارين وما يختفي ولا واحد. فمننطر لحد ما تجهز
  app.on('second-instance', () => setImmediate(openedAgain));

  app.whenReady().then(() => {
    app.setAppUserModelId('com.muaz.fileconverter');
    scrubDiagAsync();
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
    limits = createLimits({ isPackaged: app.isPackaged, userData: app.getPath('userData'), log: diag });
    // بقايا تشغيل سابق انقطع بالنص (تنزيل أو تحويل)
    Promise.all([stagingRegistry().cleanup(), cleanupJobTemps(), fsp.rm(downloadTemp(), { recursive: true, force: true }), ytdlp().cleanup()])
      .then(([staging, temps]) => {
        if (staging || temps) diag('leftovers-removed', { staging, temps });
      })
      .catch((err) => reportError('leftovers', err));
    // بالخلفية وبدون أي إشعار: مرة باليوم، ومش وقت تنزيل شغّال
    ytdlpScheduler = new UpdateScheduler({
      check: () => (downloads && downloads.size ? { ok: false } : ytdlp().check()),
      notify: () => {},
      firstDelayMs: 60 * 1000,
    });
    if (app.isPackaged) ytdlpScheduler.start();
    engine = createEngine({ print: renderHtmlToPdf, onLog: keepErrorInfo });
    registerIpc();
    createTray();
    ensureOverlay(); // نجهّز الطبقة مخفية عشان تطلع بسرعة أول مرة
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

    if (testEnv.CONVERTER_TEST_FILES) {
      const testFiles = normalizePaths(testEnv.CONVERTER_TEST_FILES.split('|'));
      setTimeout(() => {
        showOverlay('menu', testFiles, screen.getCursorScreenPoint());
      }, 1200);
    }

    if (testEnv.CONVERTER_DOWNLOAD_URL) {
      setTimeout(() => {
        openDownloadWheel(testEnv.CONVERTER_DOWNLOAD_URL);
      }, 1200);
    }

    if (testEnv.CONVERTER_OPEN_SETTINGS === '1') {
      setTimeout(() => openSettings(), 1200);
    }

    if (process.argv.includes('--open-settings')) openSettings(); // بعد إعادة التشغيل من الإعدادات

    // التطبيق بيضل شغّال بالخلفية
    app.on('window-all-closed', (e) => e.preventDefault());
  });

  app.on('before-quit', () => {
    appQuitting = true;
    endPages();
  });

  let cleaned = false;
  function cleanupBeforeQuit() {
    if (cleaned) return;
    cleaned = true;
    diag('quit', {});
    if (updateScheduler) updateScheduler.stop();
    if (ytdlpScheduler) ytdlpScheduler.stop();
    if (limits) limits.stop();
    if (engine) engine.stop();
    killChildren();
    clearInterval(hudCursorTimer);
    for (const { timer } of hudTimers.values()) clearTimeout(timer);
    clearTimeout(hideTimer);
    try {
      if (downloads) downloads.cancelAll();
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
    fileProbe.stop();
    flushDiagSync();
  }
  app.on('will-quit', cleanupBeforeQuit);

  /*
   * آخر خطوة بالخروج: مننهي العملية بإيدنا. مكتبة الماوس (uiohook) بتستنى خيطها على الخيط الرئيسي بدون أي مهلة،
   * سواء بـ hook.stop() أو لما Electron يفكّها. إذا خيطها تأخر البرنامج بيعلّق مسكّر بنص الطريق، وبيعلّق معه التحديث.
   * ويندوز بيشيل الـ hook لحاله مع نهاية العملية.
   */
  app.on('quit', () => {
    cleanupBeforeQuit(); // app.exit (متل إعادة التشغيل) ما بيمرق على will-quit
    if (tray && !tray.isDestroyed()) tray.destroy();
    if (app.isPackaged) process.kill(process.pid);
    stopGestureWatcher(); // من المصدر: خروج عادي، لأن npm والاختبارات بيقروا رمز الخروج
  });
}

process.on('uncaughtException', (err) => {
  reportError('uncaught', err, { path: (err && err.path) || '', drive: err && err.path ? driveLabel(err.path) : '' });
});
