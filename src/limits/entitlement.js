'use strict';

const { EventEmitter } = require('events');

/**
 * مين المستخدم وشو رتبته. أي طريقة ربط جديدة بترث من هالصنف وبتنربط بـ index.js.
 *
 * - getEntitlement(): بترجّع { rank, expiresAt }.
 *     rank: مفتاح من RANKS بملف config.js.
 *     expiresAt: وقت الانتهاء بالميلي ثانية، أو null إذا ما بينتهي.
 *   إذا ما قدرت تعرف الرتبة ارمي خطأ — LimitsService بيرجع لرتبة «عضو».
 * - notifyChanged(): ناديها لما تتغير الرتبة، والحد الجديد بينطبق فوراً.
 */
class EntitlementProvider extends EventEmitter {
  async getEntitlement() {
    throw new Error('getEntitlement غير منفّذة');
  }

  notifyChanged() {
    this.emit('changed');
  }

  onChanged(listener) {
    this.on('changed', listener);
  }
}

/** رتبة ثابتة — لتجربة الرتب من بيئة التطوير وللاختبارات */
class StaticProvider extends EntitlementProvider {
  constructor(rank, expiresAt = null) {
    super();
    this.entitlement = { rank, expiresAt };
  }

  async getEntitlement() {
    return { ...this.entitlement };
  }
}

/** ما في ربط بعد: الكل «عضو» */
class LocalProvider extends StaticProvider {
  constructor() {
    super('member');
  }
}

module.exports = { EntitlementProvider, StaticProvider, LocalProvider };
