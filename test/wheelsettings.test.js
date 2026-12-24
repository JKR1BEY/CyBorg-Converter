'use strict';

/* اختبار ترتيب صيغ الدولاب المخصّص — التشغيل: node test/wheelsettings.test.js */

const {
  normalizeWheelOrder,
  normalizeWheelFormats,
  effectiveWheelFormats,
  wheelTargetsFor,
  sortByWheelOrder,
  filterMenuTargets,
} = require('../src/wheelsettings');
const { ORDER, TARGETS } = require('../src/engine');

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}

console.log('ترتيب صيغ الدولاب:');

const defaultOrder = normalizeWheelOrder(null);
assert(defaultOrder.join(',') === ORDER.join(','), 'الترتيب الافتراضي = ترتيب المحرّك');

const custom = ['mp3', 'png', 'bad-id', 'pdf', 'mp3'];
const normalized = normalizeWheelOrder(custom);
assert(
  normalized.slice(0, 3).join(',') === 'mp3,png,pdf',
  `المخصّص أولاً وبدون تكرار (${normalized.slice(0, 3).join(',')})`
);
assert(
  normalized.length === ORDER.length && new Set(normalized).size === ORDER.length,
  'كل الصيغ موجودة مرة وحدة بدون ما تنقص'
);
assert(
  normalizeWheelOrder([]).join(',') === ORDER.join(','),
  'ترتيب فاضي/تالف يرجع للافتراضي'
);

const order = ['mp3', 'pdf', 'png', 'jpg', 'zip', 'docx', 'wav', 'rar', 'heic', 'dng'];
assert(
  normalizeWheelFormats(['png', 'zip', 'pdf'], order).join(',') === 'pdf,png,zip',
  'الصيغ المختارة بتطلع بترتيب المستخدم مو الأصلي'
);
assert(
  normalizeWheelFormats(['png', 'zip', 'pdf']).join(',') === 'pdf,png,zip',
  'بدون ترتيب مخصّص تظل بترتيب المحرّك'
);
assert(
  normalizeWheelFormats(null, order).join(',') === order.join(','),
  'كل الصيغ مفعّلة = بترتيب المستخدم'
);
assert(
  effectiveWheelFormats([], order).join(',') === order.join(','),
  'قائمة فاضية = كل الصيغ بترتيب المستخدم'
);
assert(
  wheelTargetsFor(['zip', 'pdf', 'png'], order).map((t) => t.id).join(',') === 'pdf,png,zip',
  'أهداف الدولاب بترتيب المستخدم'
);

const items = [
  { id: 'png', label: 'PNG' },
  { id: 'pdf', label: 'PDF' },
  { id: 'zip', label: 'ZIP' },
  { id: 'jpg', label: 'JPG' },
];
assert(
  filterMenuTargets(items, ['png', 'pdf', 'zip'], order).map((i) => i.id).join(',') === 'pdf,png,zip',
  'منيو الملفات محترم الاختيار والترتيب'
);
assert(
  filterMenuTargets(items, ['wav'], order).map((i) => i.id).join(',') === 'pdf,png,jpg,zip',
  'إذا كل صيغ الملف مقفلة نرجّعها كلها بترتيب المستخدم'
);
assert(
  sortByWheelOrder(items, ['jpg', 'zip']).map((i) => i.id).join(',') === 'jpg,zip,pdf,png',
  'العناصر المخصّصة أولاً والباقي بترتيبه'
);

console.log(failures === 0 ? '\nترتيب الدولاب سليم' : `\n${failures} مشكلة`);
process.exit(failures === 0 ? 0 : 1);
