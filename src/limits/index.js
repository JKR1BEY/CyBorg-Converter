'use strict';

const path = require('path');
const config = require('./config');
const { StaticProvider, LocalProvider } = require('./entitlement');
const { LocalUsageStore } = require('./usage-store');
const { LimitsService } = require('./service');

/* ============================ نقطة الربط الوحيدة ============================
   لربط الرتبة بطريقة حقيقية، أو العدّاد بسيرفر: غيّر الدالتين هدول بس (LIMITS.md) */

function createEntitlementProvider() {
  return new LocalProvider();
}

/** إذا رجّعت مخزن سيرفر، حط المحلي بـ fallbackStore حتى يشتغل وقت الانقطاع */
function createUsageStores(local) {
  return { store: local, fallbackStore: null };
}

/* ========================================================================== */

/**
 * @param {{ isPackaged: boolean, userData: string, env?: object, now?: () => number, log?: Function }} options
 */
function createLimits({ isPackaged, userData, env = process.env, now = Date.now, log }) {
  // متغيرات التجربة بتنقرأ من المصدر بس، والنسخة المنشورة بتتجاهلها
  const dev = isPackaged === false ? env : {};
  const enabled = dev.CONVERTER_LIMITS ? dev.CONVERTER_LIMITS === '1' : config.LIMITS_ENABLED;
  const local = new LocalUsageStore({
    file: path.join(userData, isPackaged === false ? 'usage-dev.json' : 'usage.json'),
    now,
    log,
  });
  return new LimitsService({
    enabled,
    ranks: config.RANKS,
    fallbackRank: config.FALLBACK_RANK,
    entitlements: dev.CONVERTER_RANK ? new StaticProvider(dev.CONVERTER_RANK) : createEntitlementProvider(),
    ...createUsageStores(local),
    now,
    log,
  });
}

function upgradeUrl() {
  return /^https:\/\//i.test(config.UPGRADE_URL) ? config.UPGRADE_URL : '';
}

module.exports = { createLimits, upgradeUrl };
