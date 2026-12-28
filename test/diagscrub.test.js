'use strict';

/* تنظيف سجل التشخيص من البيانات الخاصة — npm run test:diagscrub */

const assert = require('assert');
const { scrubDiagText } = require('../src/diagscrub');

const line = (o) => JSON.stringify({ t: '2026-01-01T00:00:00.000Z', ...o });
const keep = [
  line({ event: 'app-start', version: '1' }),
  line({ event: 'download-no-url', len: 9 }),
  line({ event: 'filecheck', gate: 'file', moved: true, shift: true }),
  line({ event: 'arm', x: 1, y: 2 }),
  line({ event: 'mouse-up', mode: 'drop', job: null }),
];
const drop = [
  line({ event: 'download-no-url', len: 9, head: 'S3cret "pw"' }),
  line({ event: 'mouse-down', x: 1, y: 2, button: 1 }),
  line({ event: 'filecheck', onFile: false, x: 1, y: 2 }),
  line({ event: 'filecheck-fallback', onFile: null, x: 1, y: 2 }),
];

const mixed = [`cret"}`, drop[0], keep[0], drop[1], keep[1], drop[2], keep[2], drop[3], keep[3], keep[4], ''].join('\n');
const clean = [...keep, ''].join('\n');
assert.strictEqual(scrubDiagText(mixed), clean, 'لازم تضل الأسطر العادية بس');
assert.strictEqual(scrubDiagText(clean), clean, 'السجل النظيف ما بيتغيّر');
assert.strictEqual(scrubDiagText(''), '', 'سجل فاضي');
console.log('✅ تنظيف السجل سليم');
