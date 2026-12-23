'use strict';

/* اختبار منطق الاختصارات بدون واجهة — node test/shortcuts.test.js */

const assert = require('assert');
const s = require('../src/shortcuts');

let failures = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`  ✓ ${label}`);
  } catch (err) {
    failures += 1;
    console.log(`  ✗ ${label} — ${err.message}`);
  }
}

check('القيم الافتراضية', () => {
  assert.strictEqual(s.DEFAULT_SHORTCUTS.convert, 'LeftClick+Shift');
  assert.strictEqual(s.DEFAULT_SHORTCUTS.download, 'Ctrl+Shift+V');
});

check('تحليل اختصار ماوس + ترتيب المفاتيح', () => {
  const sc = s.parseShortcut('Shift+RightClick');
  assert.strictEqual(sc.type, 'mouse');
  assert.strictEqual(sc.button, 'right');
  assert.deepStrictEqual(sc.modifiers, ['Shift']);
  assert.strictEqual(sc.canonical, 'RightClick+Shift');
  assert.strictEqual(s.mouseButtonForHook(sc), 2);
  assert.strictEqual(s.formatShortcut(sc.canonical), 'Right Click + Shift');
});

check('تحليل اختصار كيبورد', () => {
  const sc = s.parseShortcut('shift+ctrl+v');
  assert.strictEqual(sc.type, 'key');
  assert.strictEqual(sc.key, 'V');
  assert.strictEqual(sc.canonical, 'Ctrl+Shift+V');
  assert.strictEqual(s.toElectronAccelerator(sc.canonical), 'Control+Shift+V');
});

check('رفض الاختصارات الناقصة أو غير المدعومة', () => {
  assert.ok(s.validateShortcut('convert', 'LeftClick'));
  assert.ok(s.validateShortcut('convert', 'Shift'));
  assert.ok(s.validateShortcut('download', 'LeftClick+Shift'));
  assert.ok(s.validateShortcut('download', 'V'));
  assert.strictEqual(s.validateShortcut('convert', 'LeftClick+Shift'), '');
  assert.strictEqual(s.validateShortcut('convert', 'Ctrl+Shift+K'), '');
  assert.strictEqual(s.validateShortcut('download', 'Ctrl+Shift+V'), '');
});

check('تطبيع الإعدادات القديمة/التالفة', () => {
  assert.deepStrictEqual(s.normalizeShortcuts(null), { ...s.DEFAULT_SHORTCUTS });
  assert.deepStrictEqual(s.normalizeShortcuts({ convert: 'bad', download: 'V' }), {
    ...s.DEFAULT_SHORTCUTS,
  });
  assert.deepStrictEqual(
    s.normalizeShortcuts({ convert: 'Shift+RightClick', download: 'alt+v' }),
    { convert: 'RightClick+Shift', download: 'Alt+V' }
  );
});

check('مطابقة مفاتيح التعديل لأحداث uiohook', () => {
  const sc = s.parseShortcut('LeftClick+Ctrl+Shift');
  assert.strictEqual(s.matchesModifiers(sc, { ctrl: true, shift: true }), true);
  assert.strictEqual(s.matchesModifiers(sc, { ctrl: true, shift: false }), false);
  assert.strictEqual(
    s.matchesModifiers(sc, { ctrl: true, shift: true, alt: true }),
    false,
    'مفتاح تعديل زيادة ما بفعّل الاختصار'
  );
  assert.strictEqual(s.modifierFromKeycode(42), 'Shift');
  assert.strictEqual(s.modifierFromKeycode(29), 'Ctrl');
  assert.strictEqual(s.modifierFromKeycode(56), 'Alt');
  assert.strictEqual(s.modifierFromKeycode(999), '');
});

console.log(failures === 0 ? '\nالاختصارات سليمة' : `\n${failures} مشكلة`);
process.exit(failures === 0 ? 0 : 1);
