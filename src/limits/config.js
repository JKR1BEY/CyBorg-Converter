'use strict';

/** كل أرقام الرتب ومفتاح التشغيل هون. الشرح الكامل بـ LIMITS.md */
module.exports = {
  /** false = البرنامج بلا حدود، وبلا أي واجهة للحدود */
  LIMITS_ENABLED: false,

  /** الحد اليومي لكل رتبة. null = غير محدود */
  RANKS: {
    member: { label: 'عضو', limits: { convert: 2, download: 1 } },
    supporter: { label: 'داعم', limits: { convert: 5, download: 3 } },
    dev: { label: 'مطور', limits: { convert: null, download: null } },
  },

  /** منرجع لها إذا انقطع الاتصال، أو انتهى الاشتراك، أو الرتبة مش معروفة */
  FALLBACK_RANK: 'member',

  /** رابط صفحة الدعم (https). فاضي = زر «ترقية إلى داعم» مخفي */
  UPGRADE_URL: '',
};
