'use strict';

const { EventEmitter } = require('events');
const { randomUUID } = require('crypto');

const KINDS = ['convert', 'download'];
const HOUR = 60 * 60 * 1000;

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('انتهت المهلة')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * المكان الوحيد اللي بيقرر: مسموح أو ممنوع.
 *
 * reserve() بتحجز قبل ما تبلّش العملية، وsettle() بتسكّر الحجز بعد ما تخلص.
 * الأحداث: 'changed' لما تتغير الرتبة أو الرصيد (الواجهة بتعيد القراءة)،
 * ومعه نوع العملية (convert أو download) إذا نجحت هلأ.
 */
class LimitsService extends EventEmitter {
  /**
   * @param {object} options
   * @param {EntitlementProvider} options.entitlements
   * @param {UsageStore} options.store
   * @param {UsageStore} [options.fallbackStore] مخزن محلي إذا المخزن الأساسي سيرفر وانقطع
   */
  constructor({ enabled, ranks, fallbackRank, entitlements, store, fallbackStore = null, now = Date.now, log = () => {}, timeoutMs = 5000 }) {
    super();
    Object.assign(this, { enabled: enabled === true, ranks, fallbackRank, entitlements, store, fallbackStore, now, log, timeoutMs });
    for (const [rank, { limits }] of Object.entries(ranks)) {
      for (const kind of KINDS) {
        const n = limits[kind];
        if (n !== null && !(Number.isSafeInteger(n) && n >= 0)) throw new Error(`حد غير صحيح: ${rank}.${kind}`);
      }
    }
    if (!Object.hasOwn(ranks, fallbackRank)) throw new Error(`رتبة احتياطية غير معروفة: ${fallbackRank}`);
    this.queue = Promise.resolve();
    this.timer = null;
    if (this.enabled) entitlements.onChanged(() => this.emit('changed'));
  }

  /** عملية وحدة بنفس الوقت على المخزن، بترتيب الطلب */
  exclusive(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  /** الرتبة الفعلية هلأ. أي شك = الرتبة الاحتياطية */
  async currentRank() {
    try {
      const { rank, expiresAt = null } = await withTimeout(this.entitlements.getEntitlement(), this.timeoutMs);
      if (!Object.hasOwn(this.ranks, rank)) throw new Error(`رتبة غير معروفة: ${rank}`);
      if (expiresAt === null || expiresAt > this.now()) return { rank, expiresAt };
    } catch (err) {
      this.log('limits-entitlement-error', { message: String((err && err.message) || err) });
    }
    return { rank: this.fallbackRank, expiresAt: null };
  }

  /** بينفّذ على المخزن الأساسي، وإذا انقطع: على المحلي وبرتبة «عضو» */
  async onStore(entitlement, task) {
    try {
      return { ...entitlement, store: this.store, result: await withTimeout(task(this.store, entitlement.rank), this.timeoutMs) };
    } catch (err) {
      this.log('limits-store-error', { message: String((err && err.message) || err) });
      if (!this.fallbackStore) throw err;
      const rank = this.fallbackRank;
      return { rank, expiresAt: null, store: this.fallbackStore, result: await task(this.fallbackStore, rank) };
    }
  }

  /**
   * حجز قبل بدء العملية: كل العدد أو ولا شي. ما بترمي خطأ بسبب الاتصال.
   * @returns {Promise<{ ok: true, settle: (completed: number) => Promise<void> } |
   *   { ok: false, reason: 'exhausted'|'insufficient'|'unavailable', kind, requested, remaining, resetsAt }>}
   */
  async reserve(kind, count) {
    if (!this.enabled) return { ok: true, settle: async (completed) => this.finished(kind, completed) }; // مسموح بلا عدّ
    if (!KINDS.includes(kind) || !Number.isSafeInteger(count) || count < 1) {
      throw new TypeError(`حجز غير صحيح: ${kind} × ${count}`);
    }
    const id = randomUUID();
    const entitlement = await this.currentRank();
    let reserved;
    try {
      reserved = await this.exclusive(() =>
        this.onStore(entitlement, (store, rank) => store.reserve({ id, kind, count, limit: this.ranks[rank].limits[kind] }))
      );
    } catch (_) {
      return { ok: false, reason: 'unavailable', kind, requested: count, remaining: 0, resetsAt: null };
    }
    const { rank, store, result } = reserved;
    // المخزن الأساسي ممكن يكون حجز وانقطع قبل الرد
    if (store !== this.store) this.settleOn(this.store, id, 0);
    if (!result.ok) {
      const remaining = Math.max(0, this.ranks[rank].limits[kind] - result.used[kind]);
      this.log('limits-denied', { kind, rank, requested: count, remaining });
      return {
        ok: false,
        reason: remaining > 0 ? 'insufficient' : 'exhausted',
        kind,
        requested: count,
        remaining,
        resetsAt: result.resetsAt,
      };
    }
    this.emit('changed');
    let settled = null;
    return {
      ok: true,
      /** completed: كم وحدة نجحت. الباقي بيرجع للرصيد. النداء المكرر ما بيأثر */
      settle: (completed) => {
        if (!settled) {
          const done = Number.isFinite(completed) ? Math.min(count, Math.max(0, Math.floor(completed))) : 0;
          settled = this.settleOn(store, id, done).then(() => this.finished(kind, done));
        }
        return settled;
      },
    };
  }

  finished(kind, completed) {
    this.emit('changed', completed > 0 ? kind : null);
  }

  settleOn(store, id, count) {
    return this.exclusive(() => withTimeout(store.settle({ id, count }), this.timeoutMs)).catch((err) => {
      this.log('limits-settle-error', { message: String((err && err.message) || err) });
    });
  }

  /** للعرض بس */
  async snapshot() {
    if (!this.enabled) {
      const free = () => ({ limit: null, remaining: null, reserved: 0 });
      return { enabled: false, available: true, convert: free(), download: free() };
    }
    const entitlement = await this.currentRank();
    let read;
    try {
      read = await this.exclusive(() => this.onStore(entitlement, (store) => store.read()));
    } catch (_) {
      return { enabled: true, available: false, rank: this.fallbackRank, label: this.ranks[this.fallbackRank].label };
    }
    const { rank, expiresAt, result } = read;
    const usage = (kind) => {
      const limit = this.ranks[rank].limits[kind];
      const reserved = (result.reserved && result.reserved[kind]) || 0;
      return { limit, remaining: limit === null ? null : Math.max(0, limit - result.used[kind]), reserved };
    };
    this.watch(Math.min(result.resetsAt, expiresAt || Infinity));
    return {
      enabled: true,
      available: true,
      rank,
      label: this.ranks[rank].label,
      convert: usage('convert'),
      download: usage('download'),
      resetsAt: result.resetsAt,
    };
  }

  /** الواجهة بتتحدّث لحالها عند التجديد أو انتهاء الاشتراك. بالكتير كل ساعة، لأن المؤقتات بتوقف وقت النوم */
  watch(at) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.emit('changed'), Math.min(HOUR, Math.max(1000, at - this.now() + 500)));
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    clearTimeout(this.timer);
  }
}

module.exports = { LimitsService };
