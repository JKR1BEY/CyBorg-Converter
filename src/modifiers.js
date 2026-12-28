'use strict';

/**
 * حالة مفاتيح التعديل حسب خطاف الإدخال.
 *
 * الخطاف ممكن يضيّع keyup (مثلاً انترك المفتاح ونافذة بصلاحيات مسؤول مفعّلة)،
 * فبيضل المفتاح "مضغوط" عندنا وعند uiohook نفسه. لهيك منطابق مع الحالة الفعلية من
 * ويندوز وقت كل مسكة، ومنتجاهل علم uiohook العالق (ghost) لحد ما يوصل حدث حقيقي للمفتاح.
 */

const MODS = [
  { mod: 'Ctrl', flag: 'ctrlKey', bit: 1 },
  { mod: 'Alt', flag: 'altKey', bit: 2 },
  { mod: 'Shift', flag: 'shiftKey', bit: 4 },
  { mod: 'Win', flag: 'metaKey', bit: 8 },
];

class ModifierTracker {
  constructor() {
    this.held = { Ctrl: false, Alt: false, Shift: false, Win: false };
    this.ghost = { Ctrl: false, Alt: false, Shift: false, Win: false };
    this.seq = { Ctrl: 0, Alt: 0, Shift: 0, Win: 0 };
  }

  key(mod, down) {
    this.held[mod] = !!down;
    this.ghost[mod] = false;
    this.seq[mod] += 1;
  }

  /** أعلام حدث الماوس */
  merge(e) {
    if (!e) return;
    for (const { mod, flag } of MODS) {
      if (!e[flag]) this.ghost[mod] = false;
      else if (!this.ghost[mod]) this.held[mod] = true;
    }
  }

  snapshot() {
    return { ...this.seq };
  }

  /** mask = المضغوط فعلياً؛ since = snapshot قبل السؤال (مفتاح تغيّر بعدها ما منلمسه) */
  reconcile(mask, since) {
    for (const { mod, bit } of MODS) {
      if (mask & bit || !this.held[mod] || this.seq[mod] !== since[mod]) continue;
      this.held[mod] = false;
      this.ghost[mod] = true;
    }
  }

  state(e) {
    const on = (mod, flag) => !!(this.held[mod] || (e && e[flag] && !this.ghost[mod]));
    return {
      ctrl: on('Ctrl', 'ctrlKey'),
      alt: on('Alt', 'altKey'),
      shift: on('Shift', 'shiftKey'),
      meta: on('Win', 'metaKey'),
    };
  }
}

module.exports = { ModifierTracker };
