'use strict';

/**
 * الاختصارات المخصّصة:
 * - تحويل الملفات: أي زر ماوس (مع أو بدون مفاتيح تعديل) لفتح الدولاب أثناء السحب، أو اختصار كيبورد.
 * - تحميل الفيديوهات: أي زر ماوس أو اختصار كيبورد عالمي.
 *
 * الصيغة المخزّنة بسيطة وقابلة للقراءة، مثل:
 *   LeftClick+Shift
 *   Ctrl+Shift+V
 *   X1Click            (زر ماوس إضافي — بدون مفاتيح تعديل)
 *   K                  (مفتاح وحيد)
 */

const DEFAULT_SHORTCUTS = Object.freeze({
  convert: 'LeftClick+Shift',
  download: 'Ctrl+Shift+V',
});

const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Win'];

const MOUSE_BUTTONS = {
  left: { token: 'LeftClick', label: 'Left Click', hook: 1 },
  right: { token: 'RightClick', label: 'Right Click', hook: 2 },
  middle: { token: 'MiddleClick', label: 'Middle Click', hook: 3 },
  x1: { token: 'X1Click', label: 'X1 (رجوع)', hook: 4 },
  x2: { token: 'X2Click', label: 'X2 (تقدّم)', hook: 5 },
};

const KEY_ALIASES = {
  control: 'Ctrl',
  ctrl: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  win: 'Win',
  meta: 'Win',
  super: 'Win',
  cmd: 'Win',
  command: 'Win',
};

const NAMED_KEYS = {
  space: 'Space',
  spacebar: 'Space',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  ins: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  escape: 'Escape',
  esc: 'Escape',
  plus: 'Plus',
  minus: 'Minus',
  comma: 'Comma',
  period: 'Period',
  slash: 'Slash',
  semicolon: 'Semicolon',
  quote: 'Quote',
  bracketleft: 'BracketLeft',
  bracketright: 'BracketRight',
  backslash: 'Backslash',
  backquote: 'Backquote',
  equal: 'Equal',
};

const KEY_DISPLAY = {
  Plus: '+',
  Minus: '-',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Backquote: '`',
  Equal: '=',
};

const KEY_TO_ELECTRON = {
  Space: 'Space',
  Enter: 'Return',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Up: 'Up',
  Down: 'Down',
  Left: 'Left',
  Right: 'Right',
  Escape: 'Esc',
  Plus: 'Plus',
  Minus: '-',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Backquote: '`',
  Equal: '=',
};

/** أكواد المفاتيح في uiohook-napi (يسار/يمين) */
const HOOK_MODIFIER_KEYCODES = {
  Shift: [42, 54],
  Ctrl: [29, 3613],
  Alt: [56, 3640],
  Win: [3675, 3676],
};

function normModifier(token) {
  const key = String(token || '').trim().toLowerCase();
  return KEY_ALIASES[key] || '';
}

function normMouse(token) {
  const compact = String(token || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (compact === 'left' || compact === 'leftclick' || compact === 'mouseleft' || compact === 'leftbutton') return 'left';
  if (compact === 'right' || compact === 'rightclick' || compact === 'mouseright' || compact === 'rightbutton') return 'right';
  if (compact === 'middle' || compact === 'middleclick' || compact === 'mousemiddle' || compact === 'middlebutton') return 'middle';
  if (compact === 'x1' || compact === 'x1click' || compact === 'mousex1' || compact === 'x1button' || compact === 'mouse4') return 'x1';
  if (compact === 'x2' || compact === 'x2click' || compact === 'mousex2' || compact === 'x2button' || compact === 'mouse5') return 'x2';
  return '';
}

function normKey(token) {
  const raw = String(token || '').trim();
  if (!raw) return '';
  const low = raw.toLowerCase();
  if (NAMED_KEYS[low]) return NAMED_KEYS[low];
  if (/^f([1-9]|1\d|2[0-4])$/.test(low)) return low.toUpperCase();
  if (/^[a-z]$/.test(raw)) return raw.toUpperCase();
  if (/^[a-z]$/i.test(raw)) return raw.toUpperCase();
  if (/^\d$/.test(raw)) return raw;
  if (/^numpad\d$/i.test(raw)) return raw.toUpperCase();
  return '';
}

function sortModifiers(mods) {
  const unique = [...new Set(mods)];
  return MODIFIER_ORDER.filter((m) => unique.indexOf(m) >= 0);
}

function buildCanonical(modifiers, coreToken) {
  return [...sortModifiers(modifiers), coreToken].join('+');
}

/** يحلّل الاختصار المخزّن ويرجّع وصفاً منظّماً أو null */
function parseShortcut(value) {
  if (typeof value !== 'string') return null;
  const parts = value
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return null;

  const modifiers = [];
  let core = null;

  for (const part of parts) {
    const mod = normModifier(part);
    if (mod) {
      modifiers.push(mod);
      continue;
    }
    if (core) return null;

    const mouse = normMouse(part);
    if (mouse) {
      core = { type: 'mouse', button: mouse };
      continue;
    }
    const key = normKey(part);
    if (key) {
      core = { type: 'key', key };
      continue;
    }
    return null;
  }

  if (!core) return null;
  const sorted = sortModifiers(modifiers);

  if (core.type === 'mouse') {
    return {
      type: 'mouse',
      button: core.button,
      modifiers: sorted,
      canonical: [MOUSE_BUTTONS[core.button].token, ...sorted].join('+'),
    };
  }
  return {
    type: 'key',
    key: core.key,
    modifiers: sorted,
    canonical: buildCanonical(sorted, core.key),
  };
}

function formatShortcut(value) {
  const sc = parseShortcut(value);
  if (!sc) return typeof value === 'string' ? value : '—';
  if (sc.type === 'mouse') {
    const label = MOUSE_BUTTONS[sc.button].label;
    return sc.modifiers.length ? `${label} + ${sc.modifiers.join(' + ')}` : label;
  }
  const key = KEY_DISPLAY[sc.key] || sc.key;
  return sc.modifiers.length ? `${sc.modifiers.join('+')}+${key}` : key;
}

/**
 * ما في أي قيد على مفتاح التعديل: أي زر ماوس أو مفتاح أو تركيبة مسموحة
 * (الحماية من قفل الإعدادات نفسها موجودة بالنافذة وبالمُلتقط العام).
 */
function validateShortcut(action, value) {
  const sc = parseShortcut(value);
  if (!sc) return 'الاختصار غير صالح.';
  if (action === 'download' && sc.type === 'key' && !toElectronAccelerator(sc.canonical)) {
    return 'اختصار تحميل الفيديوهات غير مدعوم كنظامي — جرّب تركيبة تانية.';
  }
  return '';
}

function normalizeShortcuts(value) {
  const src = value && typeof value === 'object' ? value : {};
  const out = {};
  for (const action of ['convert', 'download']) {
    const raw = src[action];
    const valid = typeof raw === 'string' && !validateShortcut(action, raw) ? parseShortcut(raw) : null;
    out[action] = valid ? valid.canonical : DEFAULT_SHORTCUTS[action];
  }
  return out;
}

function toElectronAccelerator(value) {
  const sc = parseShortcut(value);
  if (!sc || sc.type !== 'key') return '';
  const mods = sc.modifiers.map((m) => (m === 'Ctrl' ? 'Control' : m === 'Win' ? 'Super' : m));
  const key = KEY_TO_ELECTRON[sc.key] || sc.key.replace(/^NUMPAD(\d)$/, 'num$1');
  if (!key) return '';
  return [...mods, key].join('+');
}

function modifierFromKeycode(keycode) {
  const code = Number(keycode);
  for (const mod of Object.keys(HOOK_MODIFIER_KEYCODES)) {
    if (HOOK_MODIFIER_KEYCODES[mod].indexOf(code) >= 0) return mod;
  }
  return '';
}

function matchesModifiers(sc, state) {
  if (!sc || sc.type !== 'mouse') return false;
  const active = {
    Ctrl: !!(state && (state.ctrl || state.Ctrl)),
    Alt: !!(state && (state.alt || state.Alt)),
    Shift: !!(state && (state.shift || state.Shift)),
    Win: !!(state && (state.meta || state.Win)),
  };
  // التطابق لازم يكون بالضبط: وجود مفتاح تعديل زيادة ما بفعّل الاختصار
  return Object.keys(active).every((m) => active[m] === (sc.modifiers.indexOf(m) >= 0));
}

function mouseButtonForHook(sc) {
  if (!sc || sc.type !== 'mouse') return 0;
  const b = MOUSE_BUTTONS[sc.button];
  return b ? b.hook : 0;
}

module.exports = {
  DEFAULT_SHORTCUTS,
  MODIFIER_ORDER,
  MOUSE_BUTTONS,
  NAMED_KEYS,
  parseShortcut,
  formatShortcut,
  validateShortcut,
  normalizeShortcuts,
  toElectronAccelerator,
  modifierFromKeycode,
  matchesModifiers,
  mouseButtonForHook,
};
