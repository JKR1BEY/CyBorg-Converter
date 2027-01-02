'use strict';

/**
 * منطق صيغ الدولاب المختارة وترتيبها.
 * منفصل عن main.js عشان ينختبر بدون تشغيل Electron.
 */

const { TARGETS, ORDER } = require('./engine/formats');

/**
 * نرتّب كل الصيغ المعروفة حسب ترتيب المستخدم المحفوظ:
 * المعرّفات الصالحة أولاً بالترتيب المطلوب (بدون تكرار)، وبعدها أي صيغة
 * ناقصة بترتيبها الأصلي — عشان أي صيغة جديدة تنضاف مستقبلاً ما تختفي.
 */
function normalizeWheelOrder(value) {
  const seen = new Set();
  const out = [];
  if (Array.isArray(value)) {
    for (const id of value) {
      if (TARGETS[id] && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  for (const id of ORDER) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * الصيغ المختارة بترتيبها النهائي.
 * - value غير مصفوفة = كل الصيغ مفعّلة (بالترتيب المخصّص لو موجود)
 * - order يحدّد ترتيب العرض (اختياري)
 */
function normalizeWheelFormats(value, order) {
  const base = order ? normalizeWheelOrder(order) : [...ORDER];
  if (!Array.isArray(value)) return base;
  const wanted = new Set(value.filter((id) => TARGETS[id]));
  return base.filter((id) => wanted.has(id));
}

/** الصيغ المفعّلة — إذا الإعدادات فاضية/تالفة منرجع للكل. hidden: صيغ أداتها مش موجودة (toolformats.js) */
function effectiveWheelFormats(value, order, hidden = []) {
  const shown = (ids) => ids.filter((id) => !hidden.includes(id));
  const list = shown(normalizeWheelFormats(value, order));
  return list.length ? list : shown(normalizeWheelFormats(null, order));
}

/** ترتيب جديد للصيغ الظاهرة بس: المخفية بتضل مكانها بالترتيب المحفوظ */
function mergeWheelOrder(shown, saved) {
  const known = new Set(normalizeWheelOrder(saved));
  const next = [...new Set(Array.isArray(shown) ? shown : [])].filter((id) => known.has(id));
  const moving = new Set(next);
  return [...known].map((id) => (moving.has(id) ? next.shift() : id));
}

/** اختيار جديد من الصيغ الظاهرة: المخفية بتضل متل ما اختارها المستخدم قبل */
function mergeWheelFormats(picked, shown, saved, order) {
  const kept = normalizeWheelFormats(saved, order).filter((id) => !shown.includes(id));
  return normalizeWheelFormats([...picked, ...kept], order);
}

/** صيغ دولاب السحب (قبل ما نعرف نوع الملف) */
function wheelTargetsFor(value, order, hidden) {
  return effectiveWheelFormats(value, order, hidden)
    .map((id) => TARGETS[id])
    .filter(Boolean);
}

/** نرتّب عناصر المنيو حسب ترتيب المستخدم (العناصر غير المعروفة تبقى بالآخر) */
function sortByWheelOrder(items, order) {
  if (!Array.isArray(items) || !order) return items;
  const base = normalizeWheelOrder(order);
  const rank = new Map(base.map((id, i) => [id, i]));
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => {
      const ra = rank.has(a.item.id) ? rank.get(a.item.id) : base.length;
      const rb = rank.has(b.item.id) ? rank.get(b.item.id) : base.length;
      return ra === rb ? a.i - b.i : ra - rb;
    })
    .map((x) => x.item);
}

/**
 * صيغ المنيو لملفات معروفة: نحترم اختيار المستخدم وترتيبه،
 * بس إذا كل الصيغ المتاحة للملف مقفلة منرجّع الصيغ المسموحة كلها
 * عشان ما يضل الدولاب بلا أي خيار.
 */
function filterMenuTargets(items, value, order, hidden = []) {
  const enabled = new Set(effectiveWheelFormats(value, order, hidden));
  const shown = items.filter((item) => !hidden.includes(item.id));
  const filtered = shown.filter((item) => enabled.has(item.id));
  return sortByWheelOrder(filtered.length ? filtered : shown, order);
}

module.exports = {
  normalizeWheelOrder,
  normalizeWheelFormats,
  effectiveWheelFormats,
  mergeWheelOrder,
  mergeWheelFormats,
  wheelTargetsFor,
  sortByWheelOrder,
  filterMenuTargets,
};
