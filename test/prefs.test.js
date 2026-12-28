'use strict';

/* الكتابة الذرّية للإعدادات — npm run test:prefs */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeFileAtomicSync } = require('../src/paths');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-prefs-'));
const file = path.join(dir, 'sub', 'prefs.json');
const realWrite = fs.writeFileSync;
const realRename = fs.renameSync;
try {
  writeFileAtomicSync(file, '{"a":1}');
  writeFileAtomicSync(file, '{"a":2}');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a":2}');

  // انقطاع بنص الكتابة: الملف القديم لازم يضل سليم
  fs.writeFileSync = (target, data, options) => {
    realWrite(target, String(data).slice(0, 3), options);
    throw new Error('power');
  };
  assert.throws(() => writeFileAtomicSync(file, '{"a":3}'), /power/);
  fs.writeFileSync = realWrite;
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a":2}');

  // الملف ممسوك من برنامج تاني لحظياً
  let tries = 0;
  fs.renameSync = (a, b) => {
    tries += 1;
    if (tries < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    realRename(a, b);
  };
  writeFileAtomicSync(file, '{"a":4}');
  fs.renameSync = realRename;
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a":4}');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['prefs.json'], 'ضل ملف مؤقت');
  console.log('✅ حفظ الإعدادات سليم');
} finally {
  fs.writeFileSync = realWrite;
  fs.renameSync = realRename;
  fs.rmSync(dir, { recursive: true, force: true });
}
