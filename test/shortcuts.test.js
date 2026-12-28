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

check('بدون أي قيد على مفتاح التعديل (نقرة وحدة/مفتاح وحيد مسموحين)', () => {
  assert.strictEqual(s.validateShortcut('convert', 'LeftClick'), '');
  assert.strictEqual(s.validateShortcut('convert', 'MiddleClick'), '');
  assert.strictEqual(s.validateShortcut('download', 'LeftClick+Shift'), '');
  assert.strictEqual(s.validateShortcut('download', 'V'), '');
  assert.ok(s.validateShortcut('convert', 'Shift'), 'مفتاح تعديل لحاله مش اختصار');
  assert.ok(s.validateShortcut('convert', 'bad'), 'اختصار غير معروف مرفوض');
  assert.strictEqual(s.validateShortcut('convert', 'LeftClick+Shift'), '');
  assert.strictEqual(s.validateShortcut('convert', 'Ctrl+Shift+K'), '');
  assert.strictEqual(s.validateShortcut('download', 'Ctrl+Shift+V'), '');
});

check('أزرار ماوس إضافية X1/X2', () => {
  const x1 = s.parseShortcut('x1');
  assert.strictEqual(x1.type, 'mouse');
  assert.strictEqual(x1.button, 'x1');
  assert.strictEqual(x1.canonical, 'X1Click');
  assert.strictEqual(s.mouseButtonForHook(x1), 4);
  assert.strictEqual(s.formatShortcut('X1Click'), 'X1 (رجوع)');
  const x2 = s.parseShortcut('Shift+mouse5');
  assert.strictEqual(x2.button, 'x2');
  assert.strictEqual(x2.canonical, 'X2Click+Shift');
  assert.strictEqual(s.mouseButtonForHook(x2), 5);
});

check('مفتاح وحيد بدون تعديل = اختصار صالح', () => {
  const sc = s.parseShortcut('k');
  assert.strictEqual(sc.canonical, 'K');
  assert.strictEqual(s.toElectronAccelerator('K'), 'K');
  assert.strictEqual(s.toElectronAccelerator('Ctrl+Numpad5'), 'Control+num5');
  assert.strictEqual(s.formatShortcut('K'), 'K');
});

check('تطبيع الإعدادات القديمة/التالفة', () => {
  assert.deepStrictEqual(s.normalizeShortcuts(null), { ...s.DEFAULT_SHORTCUTS });
  assert.deepStrictEqual(s.normalizeShortcuts({ convert: 'bad', download: 'V' }), {
    convert: s.DEFAULT_SHORTCUTS.convert,
    download: 'V',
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
