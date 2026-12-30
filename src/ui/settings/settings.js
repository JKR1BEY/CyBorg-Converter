'use strict';

const grid = document.getElementById('grid');
const errorBox = document.getElementById('error');
const selectAllBtn = document.getElementById('selectAll');
const clearAllBtn = document.getElementById('clearAll');
const cancelBtn = document.getElementById('cancel');
const saveBtn = document.getElementById('save');
const restartBtn = document.getElementById('restart');
const appVersionEl = document.getElementById('appVersion');
const updatePill = document.getElementById('updatePill');
const updateStatusEl = document.getElementById('updateStatus');
const updateTextEl = document.getElementById('updateText');
const shortcutConvertBtn = document.getElementById('shortcutConvert');
const shortcutDownloadBtn = document.getElementById('shortcutDownload');
const convertChangeBtn = document.getElementById('convertChange');
const downloadChangeBtn = document.getElementById('downloadChange');
const resetShortcutsBtn = document.getElementById('resetShortcuts');
const resetOrderBtn = document.getElementById('resetOrder');
const previewWheelBtn = document.getElementById('previewWheelBtn');
const wheelPreviewModal = document.getElementById('wheelPreviewModal');
const fullWheelEl = document.getElementById('fullWheel');
const wheelModalCount = document.getElementById('wheelModalCount');
const closeWheelModalBtn = document.getElementById('closeWheelModal');
const winMinBtn = document.getElementById('winMin');
const winCloseBtn = document.getElementById('winClose');

const CAT_LABEL = { docs: 'مستند', images: 'صورة', archive: 'ضغط', audio: 'صوت' };

const FALLBACK_SHORTCUTS = { convert: 'LeftClick+Shift', download: 'Ctrl+Shift+V' };
const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Win'];
const MOUSE_TOKENS = { 0: 'LeftClick', 1: 'MiddleClick', 2: 'RightClick', 3: 'X1Click', 4: 'X2Click' };
const KEY_TOKENS = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Escape',
  Minus: 'Minus',
  Equal: 'Equal',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
  Backquote: 'Backquote',
  NumpadAdd: 'Plus',
  NumpadSubtract: 'Minus',
};
const PUNCT_TOKENS = {
  '+': 'Plus',
  '-': 'Minus',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '`': 'Backquote',
  '=': 'Equal',
};

const CHECK_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

let formats = [];
let defaultOrder = [];
let enabled = new Set();
let shortcuts = { ...FALLBACK_SHORTCUTS };
let recordingAction = null; // 'convert' | 'download' | null
const heldModifiers = new Set();
let suppressClick = false;
let saving = false;
let savedState = ''; // الصيغ والاختصارات المحفوظة
let sentDirty = false;
let restarting = ''; // '' | asked | going
let updatePhase = 'checking'; // checking | latest | available | manual | downloading | waiting | installing | error
let checkInFlight = false;
let latestVersion = '';
let autoCheckTimer = null;
let lastAutoCheckAt = 0;
let updateTimeoutTimer = null;
let draggingId = '';
let orderSave = Promise.resolve();

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function showError(message) {
  if (!message) {
    errorBox.hidden = true;
    errorBox.textContent = '';
    return;
  }
  errorBox.textContent = message;
  errorBox.hidden = false;
}

/* ---------------------------- شريط العنوان ---------------------------- */

function windowAction(action) {
  try {
    if (window.api && typeof window.api.windowControl === 'function') {
      window.api.windowControl(action);
    }
  } catch (_) {
    /* تجاهل */
  }
}

if (winMinBtn) winMinBtn.addEventListener('click', () => windowAction('minimize'));
if (winCloseBtn) {
  winCloseBtn.addEventListener('click', () => {
    if (saving) return;
    windowAction('close');
  });
}
// شريط العنوان للتحريك فقط — النافذة ثابتة الحجم (لا تكبير/استعادة/نقر مزدوج)

/* ------------------------------- التحديثات ------------------------------- */

const CHECK_TIMEOUT_MS = 15000;
const AUTO_CHECK_DEBOUNCE_MS = 15000;
const AUTO_CHECK_DELAY_MS = 450;

function withTimeout(promise, ms, message) {
  clearTimeout(updateTimeoutTimer);
  return new Promise((resolve, reject) => {
    let settled = false;
    updateTimeoutTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      updateTimeoutTimer = null;
      reject(new Error(message || 'انتهت مهلة الانتظار'));
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(updateTimeoutTimer);
        updateTimeoutTimer = null;
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(updateTimeoutTimer);
        updateTimeoutTimer = null;
        reject(err);
      }
    );
  });
}

/* كبسولة التحديث: [الإصدار] ● [الحالة]. الكبسولة كلها زر: فحص، أو تحديث، أو إعادة محاولة.
   التنزيل والتثبيت بتديرهم العملية الرئيسية، فبيكمّلوا حتى لو تسكّرت الإعدادات. */
const PHASE_TEXT = {
  checking: () => 'جارٍ الفحص',
  latest: () => 'محدّث',
  available: () => `تحديث إلى ${ltr(`v${latestVersion}`)}`,
  manual: () => `تنزيل ${ltr(`v${latestVersion}`)}`,
  downloading: (percent) => `جارٍ التنزيل ${ltr(`${percent}%`, 'pill-percent')}`,
  waiting: () => 'بانتظار انتهاء العملية',
  installing: () => 'جارٍ التثبيت',
  error: () => `${latestVersion ? 'تعذّر التحديث' : 'تعذّر الفحص'}، أعد المحاولة`, // بلا إصدار معروف = الفحص نفسه فشل
};
const CLICKABLE = new Set(['latest', 'available', 'manual', 'error']);
const UPDATING = new Set(['downloading', 'waiting', 'installing']);

function ltr(text, className = '') {
  return `<bdi dir="ltr"${className ? ` class="${className}"` : ''}>${esc(text)}</bdi>`;
}

/** detail: الشرح الكامل لقارئ الشاشة، وهو نفسه التلميح إلا إذا انبعت title */
function setPhase(phase, detail = '', { percent = 0, title = detail } = {}) {
  const changed = phase !== updatePhase;
  updatePhase = phase;
  updatePill.dataset.phase = phase;
  updatePill.style.setProperty('--progress', phase === 'downloading' ? String(percent / 100) : '0');
  updateTextEl.innerHTML = PHASE_TEXT[phase](percent);
  // aria-disabled بدل disabled: التركيز ما بيضيع والتلميح بيضل يظهر
  updatePill.setAttribute('aria-disabled', CLICKABLE.has(phase) ? 'false' : 'true');
  updatePill.setAttribute('aria-busy', phase === 'checking' || UPDATING.has(phase) ? 'true' : 'false');
  updatePill.title = title;
  // قارئ الشاشة: مع كل حالة جديدة، مش مع كل 1% من التنزيل
  if (changed || phase !== 'downloading') updateStatusEl.textContent = detail || updateTextEl.textContent;
  syncRestart();
}

/* إعادة تشغيل البرنامج: القرار والسؤال عند العملية الرئيسية، وهون بس حالة الزر */
function syncRestart() {
  restartBtn.disabled = !!restarting || updatePhase === 'installing';
  restartBtn.classList.toggle('is-restarting', restarting === 'going');
}

restartBtn.addEventListener('click', async () => {
  restarting = 'asked';
  syncRestart();
  const going = await window.api.restartApp().catch(() => false);
  if (going) return;
  restarting = '';
  syncRestart();
});

if (window.api.onRestarting) {
  window.api.onRestarting(() => {
    restarting = 'going';
    syncRestart();
  });
}

async function loadVersion() {
  try {
    const v = await window.api.getUpdateVersion();
    appVersionEl.textContent = v ? `v${v}` : '—';
  } catch (_) {
    appVersionEl.textContent = '—';
  }
}

function showCheckResult(res) {
  latestVersion = (res.available && res.latest) || '';
  if (!res.available) {
    setPhase('latest', `أنت على آخر إصدار (v${res.current || ''}).`, { title: 'اضغط للبحث عن تحديثات' });
    return;
  }
  const manual = res.mode === 'manual';
  const text = manual
    ? `إصدار جديد متوفر: ${latestVersion} — نسخة NoInstall ما بتحدّث حالها، نزّل النسخة الجديدة من الصفحة.`
    : `إصدار جديد متوفر: ${latestVersion} — ضغطة وحدة بتنزّله وبتثبّته وبتعيد تشغيل البرنامج.`;
  setPhase(manual ? 'manual' : 'available', res.notes ? `${text}\n${res.notes}` : text);
}

async function checkUpdates() {
  if (checkInFlight || UPDATING.has(updatePhase)) return;
  clearTimeout(autoCheckTimer);
  autoCheckTimer = null;
  checkInFlight = true;
  setPhase('checking', 'جارٍ التحقق من آخر إصدار على GitHub…');
  let res;
  try {
    res = await withTimeout(window.api.checkForUpdates(), CHECK_TIMEOUT_MS, 'انتهت مهلة فحص التحديثات');
  } catch (_) {
    res = null;
  }
  checkInFlight = false;
  lastAutoCheckAt = Date.now();
  if (updatePhase !== 'checking') return; // بلّش تحديث من الإشعار خلال الفحص
  if (!res || !res.ok) {
    setPhase('error', (res && res.error) || 'تعذّر فحص التحديثات — تأكد من الإنترنت وجرّب مرة تانية.');
    return;
  }
  showCheckResult(res);
  // الإعدادات انفتحت والتحديث شغّال: منعرض حالته الحالية
  if (res.running) showUpdateStatus(res.running);
}

function runUpdate() {
  setPhase('downloading', 'جارٍ تنزيل التحديث…');
  // النتيجة والأخطاء بتوصل عبر onUpdateStatus
  window.api.runUpdate().catch(() => setPhase('error', 'تعذّر التحديث — جرّب مرة تانية.'));
}

function showUpdateStatus(s) {
  if (!s) return;
  if (s.type === 'progress') {
    const p = Math.max(0, Math.min(100, Math.round(s.percent || 0)));
    setPhase('downloading', 'جارٍ تنزيل التحديث…', { percent: p });
  } else if (s.type === 'waiting') {
    setPhase('waiting', 'التحديث جاهز — رح يتثبّت أول ما تخلص العملية الحالية.');
  } else if (s.type === 'installing') {
    setPhase('installing', 'جارٍ تثبيت التحديث… البرنامج رح يسكّر ويفتح لحاله.');
  } else if (s.type === 'error') {
    setPhase('error', s.message || 'تعذّر التحديث — جرّب مرة تانية.');
  } else if (s.type === 'latest' || s.type === 'available') {
    showCheckResult({ ...s, available: s.type === 'available' });
  }
}

if (window.api.onUpdateStatus) window.api.onUpdateStatus(showUpdateStatus);

updatePill.addEventListener('click', () => {
  if (updatePhase === 'latest') checkUpdates();
  else if (updatePhase === 'available') runUpdate();
  else if (updatePhase === 'manual') window.api.openUpdatePage();
  else if (updatePhase === 'error') {
    // فشل الفحص نفسه: ما في إصدار معروف نحدّث له
    if (latestVersion) runUpdate();
    else checkUpdates();
  }
});

/* فحص تلقائي هادئ عند فتح الإعدادات — غير حاجب، مع تأخير بسيط ومنع تكرار */
function scheduleAutoCheck(delayMs = AUTO_CHECK_DELAY_MS) {
  if (checkInFlight || UPDATING.has(updatePhase)) return;
  if (lastAutoCheckAt && Date.now() - lastAutoCheckAt < AUTO_CHECK_DEBOUNCE_MS) return;
  clearTimeout(autoCheckTimer);
  autoCheckTimer = setTimeout(checkUpdates, delayMs);
}

if (window.api && typeof window.api.onSettingsShown === 'function') {
  window.api.onSettingsShown(() => scheduleAutoCheck());
}

/* ----------------------------- الاستخدام اليومي ---------------------------- */

/* عرض بس: القرار والأرقام من LimitsService بالعملية الرئيسية */
const usagePanel = document.getElementById('usagePanel');
const usageRank = document.getElementById('usageRank');
const upgradeBtn = document.getElementById('upgradeBtn');
const usageRows = { convert: document.getElementById('usageConvert'), download: document.getElementById('usageDownload') };

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const MAX_DOTS = 10; // حد أكبر من هيك بينعرض رقم: «7 / 20»

/** ready = متاحة، held = محجوزة لعملية شغّالة، spent = مستعملة */
function createDot(index, state) {
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.setProperty('--i', index);
  dot.dataset.state = state;
  dot.append(document.createElement('i'));
  return dot;
}

/** ومضة عند نجاح العملية */
function flash(dot) {
  if (document.hidden || reducedMotion.matches) return;
  dot.animate(
    { opacity: [0, 1, 0], transform: ['scale(1)', 'scale(1.35)', 'scale(1)'], offset: [0, 0.25, 1] },
    { id: 'change', duration: 400, easing: 'ease-out', pseudoElement: '::after' }
  );
}

function setDot(dot, state) {
  if (dot.dataset.state === state) return;
  const light = dot.firstElementChild;
  const from = getComputedStyle(light).opacity; // من شدّتها الحالية، حتى لو بنص نبضة
  dot.dataset.state = state;
  if (document.hidden || reducedMotion.matches) return;
  for (const a of dot.getAnimations({ subtree: true })) if (a.id === 'change') a.cancel();
  light.animate({ opacity: [from, getComputedStyle(light).opacity] }, { id: 'change', duration: 400, easing: 'ease' });
  if (state === 'spent') flash(dot);
}

function renderUsage(row, usage) {
  const value = row.querySelector('.usage-value');
  const text = usage ? usage.text : 'الرصيد غير متاح';
  row.title = text;
  row.setAttribute('aria-label', text);

  const { limit, remaining, reserved } = usage || { limit: 0 };
  row.querySelector('.usage-note').hidden = !(limit > 0 && remaining + reserved === 0);
  const unlimited = value.querySelector('.infinity');
  if (limit === null) {
    if (unlimited) return;
    const infinity = document.createElement('span');
    infinity.className = 'infinity';
    value.replaceChildren(createDot(0, 'ready'), infinity);
  } else if (limit === 0) {
    value.textContent = 'غير متاح';
  } else if (limit > MAX_DOTS) {
    const count = document.createElement('bdi');
    count.dir = 'ltr';
    count.textContent = `${remaining} / ${limit}`;
    value.replaceChildren(count);
  } else {
    // أول نقطة جنب الاسم، فالمستعملة بتنطفي من الطرف التاني
    const states = Array.from({ length: limit }, (_, i) => {
      if (i < remaining) return 'ready';
      return i < remaining + reserved ? 'held' : 'spent';
    });
    const dots = value.querySelectorAll('.dot');
    if (dots.length === limit && !unlimited) dots.forEach((dot, i) => setDot(dot, states[i]));
    else value.replaceChildren(...states.map((state, i) => createDot(i, state)));
  }
}

/** كل اللمعان على نفس الساعة، حتى يضل متتابع بعد ما ترجع نقطة تضوي */
function alignGlow() {
  const glows = usagePanel.getAnimations({ subtree: true }).filter((a) => a.animationName === 'glow');
  const time = Math.max(...glows.map((a) => a.currentTime || 0));
  for (const a of glows) a.currentTime = time;
}

function pauseWhileHidden() {
  usagePanel.classList.toggle('is-paused', document.hidden);
}

document.addEventListener('visibilitychange', pauseWhileHidden);
pauseWhileHidden();

let limitsRequest = 0;

async function loadLimits() {
  if (!window.api.getLimits) return;
  const request = ++limitsRequest;
  const view = (await window.api.getLimits().catch(() => null)) || {};
  if (request !== limitsRequest) return; // وصل تغيير أحدث
  usagePanel.dataset.rank = view.rank || '';
  // الحدود مطفية = ما في رتب، فما في شارة
  usageRank.textContent = view.label || '';
  usageRank.hidden = !view.label;
  const unlimited = view.available && view.convert.limit === null && view.download.limit === null;
  document.getElementById('usageReset').textContent = unlimited ? '' : view.resetText || '';
  upgradeBtn.hidden = !view.canUpgrade;
  renderUsage(usageRows.convert, view.convert);
  renderUsage(usageRows.download, view.download);
  alignGlow();
}

if (window.api.onLimitsChanged) {
  window.api.onLimitsChanged((succeeded) => {
    // نقطة غير المحدود ما بتنطفي أبداً، فالومضة لحالها بتبيّن إنه العملية نجحت
    const dot = succeeded && usageRows[succeeded].querySelector('.usage-value:has(.infinity) .dot');
    if (dot) flash(dot);
    loadLimits();
  });
}
if (window.api.onSettingsShown) window.api.onSettingsShown(loadLimits);
upgradeBtn.addEventListener('click', () => window.api.openUpgradePage());
loadLimits();

/* ------------------------------ ارتفاع النافذة ----------------------------- */

/* النافذة بارتفاع محتواها. إذا الشاشة ما بتكفي، القسم الأوسط بس بيصير فيه تمرير */
const scrollEl = document.getElementById('scroll');
let sentHeight = 0;

function syncHeight() {
  const natural = Math.ceil(
    document.body.offsetHeight - scrollEl.offsetHeight + document.getElementById('scrollBody').offsetHeight
  );
  if (natural === sentHeight || !window.api.setContentHeight) return;
  sentHeight = natural;
  window.api.setContentHeight(natural);
}

const heightObserver = new ResizeObserver(syncHeight);
heightObserver.observe(document.getElementById('scrollBody'));
heightObserver.observe(document.getElementById('foot'));

/* ------------------------- فيديوهات بدها تسجيل دخول ------------------------ */

const cookiesBrowser = document.getElementById('cookiesBrowser');
const cookiesHint = document.getElementById('cookiesHint');

function refreshCookiesHint() {
  const { value, selectedOptions } = cookiesBrowser;
  cookiesHint.textContent =
    { '': 'إذا الفيديو بينشاف بحسابك بس، اختار المتصفح اللي مسجّل دخولك فيه. الأضمن Firefox.', firefox: 'تسجيل الدخول بينقرأ وقت التنزيل بس، وما بينحفظ ولا بيروح لغير الموقع نفسه.' }[value] ||
    `${selectedOptions[0].textContent} غالباً بيمنع البرامج تقرأ تسجيل الدخول. إذا ما زبط، استعمل Firefox.`;
}

function loadBrowsers(browsers, chosen) {
  cookiesBrowser.length = 1; // «مطفي» بتضل
  for (const { id, label } of browsers) cookiesBrowser.add(new Option(label, id));
  cookiesBrowser.value = chosen;
  if (cookiesBrowser.selectedIndex < 0) cookiesBrowser.value = ''; // المتصفح انشال من الجهاز
  refreshCookiesHint();
}

cookiesBrowser.addEventListener('change', () => {
  refreshCookiesHint();
  syncDirty();
});

/* ------------------------------- الاختصارات ------------------------------ */

function fallbackLabel(value) {
  const parts = String(value || '').split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return '—';
  const mods = parts.filter((p) => MOD_ORDER.indexOf(p) >= 0);
  const core = parts.find((p) => MOD_ORDER.indexOf(p) < 0) || '';
  const mouse = {
    LeftClick: 'Left Click',
    MiddleClick: 'Middle Click',
    RightClick: 'Right Click',
    X1Click: 'X1 (رجوع)',
    X2Click: 'X2 (تقدّم)',
  };
  if (mouse[core]) {
    return mods.length ? `${mouse[core]} + ${mods.join(' + ')}` : mouse[core];
  }
  const key = { Plus: '+', Minus: '-', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`', Equal: '=' };
  const shown = key[core] || core;
  return mods.length ? `${mods.join('+')}+${shown}` : shown;
}

function shortcutLabel(value) {
  try {
    if (window.api && typeof window.api.formatShortcut === 'function') {
      const out = window.api.formatShortcut(value);
      if (out) return out;
    }
  } catch (_) {
    /* استخدم العرض الاحتياطي */
  }
  return fallbackLabel(value);
}

function defaults() {
  try {
    if (window.api && typeof window.api.shortcutDefaults === 'function') {
      const d = window.api.shortcutDefaults();
      if (d && d.convert && d.download) return d;
    }
  } catch (_) {
    /* تجاهل */
  }
  return FALLBACK_SHORTCUTS;
}

function normalizeShortcuts(value) {
  const base = defaults();
  const src = value && typeof value === 'object' ? value : {};
  const pick = (action) => (
    typeof src[action] === 'string' && src[action].trim() ? src[action] : base[action]
  );
  return { convert: pick('convert'), download: pick('download') };
}

/** العملية الرئيسية بتسأل قبل إعادة التشغيل إذا في تغييرات ما انحفظت (الترتيب بينحفظ لحاله) */
function currentState() {
  return JSON.stringify([[...enabled].sort(), shortcuts.convert, shortcuts.download, cookiesBrowser.value]);
}

function syncDirty() {
  const dirty = currentState() !== savedState;
  if (dirty === sentDirty || !window.api.setSettingsDirty) return;
  sentDirty = dirty;
  window.api.setSettingsDirty(dirty);
}

function refreshShortcutsUI() {
  syncDirty();
  const busy = saving;
  const recConvert = recordingAction === 'convert';
  const recDownload = recordingAction === 'download';

  shortcutConvertBtn.innerHTML = recConvert
    ? recordingPreview()
    : `<bdi>${esc(shortcutLabel(shortcuts.convert))}</bdi>`;
  shortcutDownloadBtn.innerHTML = recDownload
    ? recordingPreview()
    : `<bdi>${esc(shortcutLabel(shortcuts.download))}</bdi>`;

  shortcutConvertBtn.classList.toggle('recording', recConvert);
  shortcutDownloadBtn.classList.toggle('recording', recDownload);
  shortcutConvertBtn.disabled = busy;
  shortcutDownloadBtn.disabled = busy;
  convertChangeBtn.disabled = busy;
  downloadChangeBtn.disabled = busy;
  convertChangeBtn.textContent = recConvert ? 'إلغاء' : 'تغيير';
  downloadChangeBtn.textContent = recDownload ? 'إلغاء' : 'تغيير';
  convertChangeBtn.classList.toggle('is-recording', recConvert);
  downloadChangeBtn.classList.toggle('is-recording', recDownload);
}

function modifierNameFromKey(key) {
  if (key === 'Control') return 'Ctrl';
  if (key === 'Alt') return 'Alt';
  if (key === 'Shift') return 'Shift';
  if (key === 'Meta' || key === 'OS') return 'Win';
  return '';
}

/* نعتمد على e.code أولاً لأنه ما يتغيّر مع لغة الكيبورد أو AltGr،
   وإذا ما توفر نرجع لـ e.key. */
function modifierNameFromEvent(e) {
  if (!e) return '';
  const code = e.code || '';
  if (code === 'ControlLeft' || code === 'ControlRight') return 'Ctrl';
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
  if (code === 'AltLeft' || code === 'AltRight') return 'Alt';
  if (code === 'MetaLeft' || code === 'MetaRight' || code === 'OSLeft' || code === 'OSRight') return 'Win';
  return modifierNameFromKey(e.key || '');
}

function recordingPreview() {
  const mods = MOD_ORDER.filter((m) => heldModifiers.has(m));
  return mods.length ? `<bdi>${esc(mods.join(' + '))} + …</bdi>` : 'اضغط الاختصار…';
}

function syncShortcutRecording() {
  try {
    if (window.api && typeof window.api.setShortcutRecording === 'function') {
      window.api.setShortcutRecording(!!recordingAction);
    }
  } catch (_) {
    /* تجاهل */
  }
}

function modifiersFromEvent(e) {
  const mods = new Set(heldModifiers);
  if (e.ctrlKey) mods.add('Ctrl');
  if (e.altKey) mods.add('Alt');
  if (e.shiftKey) mods.add('Shift');
  if (e.metaKey) mods.add('Win');
  return MOD_ORDER.filter((m) => mods.has(m));
}

function buildShortcut(mods, core) {
  if (/Click$/.test(core)) return [core, ...mods].join('+');
  return [...mods, core].join('+');
}

function keyTokenFromEvent(e) {
  const code = e.code || '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return code;
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  if (KEY_TOKENS[code]) return KEY_TOKENS[code];

  const key = e.key || '';
  if (key.length === 1) {
    if (/[a-z]/i.test(key)) return key.toUpperCase();
    if (/\d/.test(key)) return key;
    if (PUNCT_TOKENS[key]) return PUNCT_TOKENS[key];
  }
  return '';
}

function startRecording(action) {
  if (saving) return;
  if (recordingAction === action) {
    stopRecording();
    return;
  }
  recordingAction = action;
  heldModifiers.clear();
  showError('');
  refreshShortcutsUI();
  syncShortcutRecording();
}

function stopRecording() {
  const was = !!recordingAction;
  recordingAction = null;
  heldModifiers.clear();
  refreshShortcutsUI();
  if (was) syncShortcutRecording();
}

function finishRecording(action, value) {
  shortcuts = { ...shortcuts, [action]: value };
  recordingAction = null;
  heldModifiers.clear();
  showError('');
  refreshShortcutsUI();
  syncShortcutRecording();
}

function onRecordKeyDown(e) {
  if (!recordingAction) return;
  const action = recordingAction;

  // Esc دائماً يلغي التسجيل (ما بينحسب اختصار)
  if (e.key === 'Escape' || e.code === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    stopRecording();
    return;
  }

  const modName = modifierNameFromEvent(e);
  if (modName) {
    const added = !heldModifiers.has(modName);
    heldModifiers.add(modName);
    e.preventDefault();
    e.stopPropagation();
    if (added) refreshShortcutsUI();
    return;
  }

  const key = keyTokenFromEvent(e);
  if (!key) return;

  // نمنع التكرار وأي سلوك افتراضي (حتى لو التركيز على زر الإلغاء/الحفظ)
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;

  const mods = modifiersFromEvent(e);
  finishRecording(action, buildShortcut(mods, key));
}

function onRecordKeyUp(e) {
  const mod = modifierNameFromEvent(e);
  if (!mod) return;
  const had = heldModifiers.delete(mod);
  if (recordingAction && (had || e.key === 'AltGraph')) refreshShortcutsUI();
}

function onRecordMouseDown(e) {
  if (!recordingAction) return;
  const action = recordingAction;
  // أزرار «تغيير/إلغاء» تبقى قابلة للضغط (بس زر التسجيل نفسه يستقبل الاختصار)
  if (e.target && e.target.closest && e.target.closest('.shortcut-change')) return;
  // أزرار شريط العنوان ما تتحسب اختصار
  if (e.target && e.target.closest && e.target.closest('.titlebar')) return;
  // حماية: أي عنصر تفاعلي تاني (أزرار/مدخلات/بطاقات الصيغ) ما بينحسب اختصار
  // وما بينضغط أثناء التسجيل، عشان نقرة وحدة ما تقفل الإعدادات على المستخدم.
  if (e.target && e.target.closest && e.target.closest('button, input, label, a, select, textarea')) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (e.button > 4) return;

  e.preventDefault();
  e.stopPropagation();
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 1000);

  const core = MOUSE_TOKENS[e.button];
  if (!core) return;
  const mods = modifiersFromEvent(e);
  finishRecording(action, buildShortcut(mods, core));
}

window.addEventListener('keydown', onRecordKeyDown, true);
window.addEventListener('keyup', onRecordKeyUp, true);
window.addEventListener('mousedown', onRecordMouseDown, true);
window.addEventListener('mouseup', (e) => {
  // النقرة التابعة لرفع الزر بتوصل قبل هذا المؤقت، فبتنكتم وبعدها بينفك الكتم
  if (!suppressClick) return;
  e.preventDefault();
  e.stopPropagation();
  setTimeout(() => { suppressClick = false; }, 0);
}, true);
window.addEventListener('contextmenu', (e) => {
  if (recordingAction) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);
window.addEventListener('click', (e) => {
  if (!suppressClick) return;
  e.preventDefault();
  e.stopPropagation();
  suppressClick = false;
}, true);
window.addEventListener('auxclick', (e) => {
  if (recordingAction || suppressClick) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);
window.addEventListener('blur', () => {
  // إذا انتقل التركيز لنافذة تانية، ما تعلق مفاتيح التعديل
  if (heldModifiers.size) {
    heldModifiers.clear();
    if (recordingAction) refreshShortcutsUI();
    else syncShortcutRecording();
  }
});

// أزرار الماوس الإضافية (X1/X2) ممكن ما توصل كأحداث DOM على ويندوز — المين بيبعتلنا
// الزر من خطّاف الماوس العالمي وقت التسجيل بس (بدون ما نلتقط باقي النقرات).
if (window.api && typeof window.api.onCapturedMouseButton === 'function') {
  window.api.onCapturedMouseButton((info) => {
    if (!recordingAction || !info) return;
    const btn = Number(info.button);
    if (!(btn >= 3 && btn <= 4)) return;
    const action = recordingAction;
    const mods = MOD_ORDER.filter((m) => (
      (m === 'Ctrl' && info.ctrlKey) ||
      (m === 'Alt' && info.altKey) ||
      (m === 'Shift' && info.shiftKey) ||
      (m === 'Win' && info.metaKey)
    ));
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 1000);
    finishRecording(action, buildShortcut(mods, MOUSE_TOKENS[btn]));
  });
}

convertChangeBtn.addEventListener('click', () => {
  if (recordingAction === 'convert') stopRecording();
  else startRecording('convert');
});
downloadChangeBtn.addEventListener('click', () => {
  if (recordingAction === 'download') stopRecording();
  else startRecording('download');
});
shortcutConvertBtn.addEventListener('click', () => {
  if (!recordingAction) startRecording('convert');
});
shortcutDownloadBtn.addEventListener('click', () => {
  if (!recordingAction) startRecording('download');
});
if (resetShortcutsBtn) {
  resetShortcutsBtn.addEventListener('click', () => {
    if (saving) return;
    stopRecording();
    shortcuts = { ...defaults() };
    showError('');
    refreshShortcutsUI();
  });
}

/* --------------------------------- الصيغ --------------------------------- */

function clearDragMarks() {
  document.querySelectorAll('.is-dragging, .is-drop-target').forEach((el) => {
    el.classList.remove('is-dragging', 'is-drop-target');
  });
}

function attachDragSource(el, id) {
  el.draggable = true;
  el.setAttribute('draggable', 'true');
  el.addEventListener('dragstart', (e) => {
    if (saving || recordingAction) {
      e.preventDefault();
      return;
    }
    draggingId = id;
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', id);
    } catch (_) {
      /* تجاهل */
    }
    el.classList.add('is-dragging');
  });
  el.addEventListener('dragend', () => {
    draggingId = '';
    clearDragMarks();
  });
}

function attachDropTarget(el, id) {
  el.addEventListener('dragover', (e) => {
    if (!draggingId) return;
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch (_) {
      /* تجاهل */
    }
    if (id !== draggingId) el.classList.add('is-drop-target');
  });
  el.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget || !el.contains(e.relatedTarget)) {
      el.classList.remove('is-drop-target');
    }
  });
  el.addEventListener('drop', (e) => {
    if (!draggingId) return;
    e.preventDefault();
    e.stopPropagation();
    const fromId = draggingId;
    draggingId = '';
    clearDragMarks();
    moveFormat(fromId, id);
  });
}

function moveFormat(fromId, toId) {
  if (saving || recordingAction || !fromId || !toId || fromId === toId) return false;
  const from = formats.findIndex((f) => f.id === fromId);
  const to = formats.findIndex((f) => f.id === toId);
  if (from < 0 || to < 0) return false;
  const [moved] = formats.splice(from, 1);
  formats.splice(to, 0, moved);
  showError('');
  render(formats);
  persistOrder();
  return true;
}

function persistOrder() {
  const order = formats.map((f) => f.id);
  if (!window.api || typeof window.api.reorderFormats !== 'function') return orderSave;
  orderSave = orderSave.then(async () => {
    try {
      const res = await window.api.reorderFormats(order);
      if (res && res.ok === false) {
        showError(res.error || 'ما قدرنا نحفظ ترتيب الصيغ.');
      }
    } catch (_) {
      showError('ما قدرنا نحفظ ترتيب الصيغ.');
    }
  });
  return orderSave;
}

function renderFullWheel() {
  if (!fullWheelEl) return;
  const live = formats.filter((f) => enabled.has(f.id));
  const size = fullWheelEl.clientWidth || (window.innerWidth <= 600 ? 280 : 336);
  const radius = Math.round(size * 0.365);
  const n = live.length;
  if (wheelModalCount) {
    if (n === 0) wheelModalCount.textContent = 'ما في صيغ';
    else if (n === 1) wheelModalCount.textContent = 'صيغة وحدة';
    else if (n === 2) wheelModalCount.textContent = 'صيغتان';
    else wheelModalCount.textContent = `${n} صيغ`;
  }
  let html = `<div class="full-wheel-hub"><span class="full-wheel-count">${n}</span><span class="full-wheel-unit">${n === 1 ? 'صيغة' : 'صيغ'}</span></div>`;
  live.forEach((f, i) => {
    const angle = ((-90 + (360 * i) / Math.max(1, n)) * Math.PI) / 180;
    const x = Math.round(Math.cos(angle) * radius);
    const y = Math.round(Math.sin(angle) * radius);
    html += `<button type="button" class="full-slice" draggable="true" data-id="${esc(f.id)}" style="--x:${x}px;--y:${y}px" title="اسحب لترتيب ${esc(f.label)}">${esc(f.label)}</button>`;
  });
  fullWheelEl.innerHTML = html;
  fullWheelEl.querySelectorAll('.full-slice').forEach((el) => {
    attachDragSource(el, el.dataset.id);
    attachDropTarget(el, el.dataset.id);
  });
}

function openWheelPreview() {
  if (!wheelPreviewModal) return;
  wheelPreviewModal.hidden = false;
  renderFullWheel();
}

function closeWheelPreview() {
  if (!wheelPreviewModal || wheelPreviewModal.hidden) return;
  wheelPreviewModal.hidden = true;
  if (previewWheelBtn) previewWheelBtn.focus();
}

if (previewWheelBtn) {
  previewWheelBtn.addEventListener('click', () => {
    if (saving) return;
    stopRecording();
    openWheelPreview();
  });
}

if (closeWheelModalBtn) {
  closeWheelModalBtn.addEventListener('click', closeWheelPreview);
}

if (wheelPreviewModal) {
  wheelPreviewModal.addEventListener('click', (e) => {
    if (e.target === wheelPreviewModal) closeWheelPreview();
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && wheelPreviewModal && !wheelPreviewModal.hidden) {
    e.preventDefault();
    e.stopImmediatePropagation();
    closeWheelPreview();
  }
});

function refresh() {
  saveBtn.disabled = saving;
  clearAllBtn.disabled = saving;
  selectAllBtn.disabled = saving;
  cancelBtn.disabled = saving;
  if (wheelPreviewModal && !wheelPreviewModal.hidden) renderFullWheel();
  refreshShortcutsUI();
}

function setEnabled(ids) {
  enabled = new Set(ids);
  for (const input of grid.querySelectorAll('input[data-id]')) {
    input.checked = enabled.has(input.dataset.id);
  }
  refresh();
}

function render(items) {
  grid.innerHTML = '';
  items.forEach((item) => {
    const label = document.createElement('label');
    label.className = 'fmt';
    label.dataset.id = item.id;
    label.innerHTML = `
      <input type="checkbox" data-id="${esc(item.id)}"${enabled.has(item.id) ? ' checked' : ''} />
      <span class="check">${CHECK_ICON}</span>
      <span class="fmt-body">
        <span class="fmt-line">
          <span class="fmt-name">${esc(item.label)}</span>
          <span class="fmt-cat">${esc(CAT_LABEL[item.group] || 'ملف')}</span>
        </span>
      </span>
      <span class="fmt-grip" aria-hidden="true"></span>`;

    const input = label.querySelector('input');
    input.addEventListener('change', () => {
      if (input.checked) enabled.add(item.id);
      else enabled.delete(item.id);
      if (enabled.size > 0) showError('');
      refresh();
    });

    attachDragSource(label, item.id);
    attachDropTarget(label, item.id);
    grid.appendChild(label);
  });
  refresh();
}

if (resetOrderBtn) {
  resetOrderBtn.addEventListener('click', () => {
    if (saving) return;
    stopRecording();
    const rank = new Map(defaultOrder.map((id, i) => [id, i]));
    formats = formats.slice().sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
    showError('');
    render(formats);
    persistOrder();
  });
}

async function init(options = {}) {
  loadVersion();
  try {
    const data = await window.api.getWheelSettings();
    formats = (data && data.formats) || [];
    defaultOrder = (data && data.defaultOrder) || formats.map((f) => f.id);
    enabled = new Set((data && data.enabled) || []);
    shortcuts = normalizeShortcuts(data && data.shortcuts);
    loadBrowsers((data && data.browsers) || [], (data && data.cookiesBrowser) || '');
    savedState = currentState();
    recordingAction = null;
    heldModifiers.clear();
    syncShortcutRecording();
    render(formats);
    refreshShortcutsUI();
  } catch (err) {
    showError('ما قدرنا نقرأ الإعدادات. جرّب تسكّر البرنامج وتفتحه من جديد.');
    console.error(err);
  } finally {
    // عند فتح الإعدادات فقط: فحص تحديث تلقائي هادئ بعد ما الواجهة تجهز
    if (options && options.autoCheck) scheduleAutoCheck();
  }
}

selectAllBtn.addEventListener('click', () => {
  setEnabled(formats.map((f) => f.id));
  showError('');
});

clearAllBtn.addEventListener('click', () => {
  setEnabled([]);
  showError('لازم تضل صيغة وحدة على الأقل بالدولاب.');
});

cancelBtn.addEventListener('click', () => {
  if (saving) return;
  window.api.closeSettings();
});

saveBtn.addEventListener('click', async () => {
  if (saving) return;
  if (recordingAction) {
    showError('خلّص تسجيل الاختصار أو اضغط Esc للإلغاء قبل الحفظ.');
    return;
  }
  const ids = formats.map((f) => f.id).filter((id) => enabled.has(id));
  if (!ids.length) {
    showError('لازم تختار صيغة وحدة على الأقل قبل الحفظ.');
    return;
  }

  saving = true;
  refresh();
  saveBtn.classList.add('is-saving');
  saveBtn.setAttribute('aria-busy', 'true');
  try {
    const payload = { formats: ids, order: formats.map((f) => f.id), shortcuts: { ...shortcuts }, cookiesBrowser: cookiesBrowser.value };
    const res = window.api.saveSettings
      ? await window.api.saveSettings(payload)
      : await window.api.saveWheelFormats(ids);
    if (!res || !res.ok) {
      showError((res && res.error) || 'ما قدرنا نحفظ الإعدادات. جرّب مرة تانية.');
      return;
    }
    if (res.shortcuts) shortcuts = normalizeShortcuts(res.shortcuts);
    savedState = currentState();
    window.api.closeSettings();
  } catch (err) {
    showError('ما قدرنا نحفظ الإعدادات. جرّب مرة تانية.');
    console.error(err);
  } finally {
    saving = false;
    saveBtn.classList.remove('is-saving');
    saveBtn.setAttribute('aria-busy', 'false');
    refresh();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (wheelPreviewModal && !wheelPreviewModal.hidden) {
      closeWheelPreview();
      return;
    }
    if (recordingAction) {
      stopRecording();
      return;
    }
    if (!saving) window.api.closeSettings();
    return;
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    saveBtn.click();
  }
});

init({ autoCheck: true });
