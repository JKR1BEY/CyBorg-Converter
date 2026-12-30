'use strict';

/* نصوص الحدود: الخدمة بترجّع أرقام، وهون بتصير جمل */

const NOUNS = {
  convert: { one: 'تحويل واحد', two: 'تحويلين', few: 'تحويلات', many: 'تحويل', yours: 'تحويلاتك' },
  download: { one: 'تحميل واحد', two: 'تحميلين', few: 'تحميلات', many: 'تحميل', yours: 'تحميلاتك' },
  file: { one: 'ملف واحد', two: 'ملفين', few: 'ملفات', many: 'ملف' },
  video: { one: 'فيديو واحد', two: 'فيديوهين', few: 'فيديوهات', many: 'فيديو' },
};

function countText(n, noun) {
  const w = NOUNS[noun];
  if (n === 1) return w.one;
  if (n === 2) return w.two;
  return `${n} ${n >= 3 && n <= 10 ? w.few : w.many}`;
}

/** وقت ثابت مش «بعد كذا ساعة»، حتى ما يصير قديم والنافذة مفتوحة */
function resetText(resetsAt, now = Date.now()) {
  const d = new Date(now);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  if (resetsAt <= midnight) return 'بيتجدد الساعة 12 منتصف الليل';
  // ساعة الجهاز رجعت لورا: التجديد مش الليلة
  const at = new Date(resetsAt);
  return `بيتجدد يوم ${at.getDate()}/${at.getMonth() + 1}/${at.getFullYear()} الساعة 12 منتصف الليل`;
}

/** وصف صف الاستخدام للتلميح وقارئ الشاشة */
function usageText(kind, { limit, remaining }) {
  if (limit === null) return `${NOUNS[kind].few} غير محدودة`;
  return `باقي ${remaining} من ${countText(limit, kind)} اليوم`;
}

function denialText(denial, now) {
  const { reason, kind, requested, remaining, resetsAt } = denial;
  if (reason === 'unavailable') {
    return { title: 'ما قدرنا نتأكد من رصيدك', message: 'تأكد من الإنترنت وجرّب مرة تانية.' };
  }
  const reset = `رصيدك ${resetText(resetsAt, now)}.`;
  if (reason === 'exhausted') return { title: `خلصت ${NOUNS[kind].yours} لليوم`, message: reset };
  return {
    title: 'رصيدك ما بيكفي كل الملفات',
    message: `اخترت ${countText(requested, 'file')} وباقي لك ${countText(remaining, kind)}. ما بلّشنا بأي ملف — اختار عدد أقل. ${reset}`,
  };
}

module.exports = { countText, resetText, usageText, denialText };
