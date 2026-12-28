'use strict';

const fs = require('fs');
const { randomUUID } = require('crypto');
const { writeFileAtomicSync } = require('../paths');

/**
 * وين بينحفظ استخدام اليوم. السيرفر لاحقاً بيرث من هالصنف وبينربط بـ index.js.
 * المخزن بيعدّ بس؛ الحد نفسه بيجيه من LimitsService.
 *
 * - read(): بترجّع { used: { convert, download }, resetsAt }.
 *     used بيشمل المحجوز حالياً. resetsAt: وقت التجديد بالميلي ثانية.
 *     وكمان reserved: { convert, download } — المحجوز لحاله، للعرض بس (اختياري).
 * - reserve({ id, kind, count, limit }): بتحجز count دفعة وحدة أو ما بتحجز شي.
 *     limit = null يعني غير محدود. لازم تكون ذرّية: عمليتين بنفس اللحظة ما بيتجاوزوا الحد.
 *     بترجّع { ok, used, resetsAt } (نفس معنى read، بعد الحجز).
 * - settle({ id, count }): بتثبّت count من الحجز وبترجّع الباقي. صفر = إرجاع كامل.
 *     إذا الحجز مش موجود ما بتعمل شي.
 *
 * أي خطأ اتصال لازم ينرمى، وLimitsService بيتصرف.
 */
class UsageStore {
  async read() {
    throw new Error('read غير منفّذة');
  }

  async reserve(_request) {
    throw new Error('reserve غير منفّذة');
  }

  async settle(_result) {
    throw new Error('settle غير منفّذة');
  }
}

const KINDS = ['convert', 'download'];
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

function dayKey(time) {
  const d = new Date(time);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** منتصف الليل اللي بعد هاليوم، بتوقيت الجهاز */
function dayEnd(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d + 1).getTime();
}

function isDay(day) {
  return typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) && dayKey(dayEnd(day) - 1) === day;
}

function isValidState(s) {
  return !!s && isDay(s.day) && !!s.used && KINDS.every((k) => isCount(s.used[k])) &&
    Array.isArray(s.reservations) &&
    s.reservations.every((r) => r && typeof r.id === 'string' && KINDS.includes(r.kind) && isCount(r.count));
}

/**
 * ملف JSON على الجهاز.
 * الحجوزات بتنكتب بالملف مع رقم التشغيل: إذا البرنامج انسكّر فجأة، التشغيل الجاي بيرجّعها.
 */
class LocalUsageStore extends UsageStore {
  constructor({ file, now = Date.now, log = () => {} }) {
    super();
    Object.assign(this, { file, now, log });
    this.session = randomUUID();
    this.state = null;
  }

  load() {
    if (this.state) return;
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') this.log('usage-read-error', { message: err.message });
    }
    if (text !== undefined) {
      try {
        const state = JSON.parse(text);
        if (!isValidState(state)) throw new Error('شكل الملف غير صحيح');
        this.state = state;
      } catch (err) {
        // ملف تالف ما لازم يقفل البرنامج: منحتفظ بنسخة منه ومنبلّش من صفر
        this.log('usage-corrupt', { message: err.message });
        try {
          fs.renameSync(this.file, `${this.file}.corrupt`);
        } catch (_) {
          /* تجاهل */
        }
      }
    }
    if (!this.state) this.state = this.freshState(dayKey(this.now()));

    const stale = this.state.reservations.filter((r) => r.session !== this.session);
    if (stale.length) {
      this.log('usage-stale-released', { count: stale.length });
      this.state.reservations = this.state.reservations.filter((r) => r.session === this.session);
      this.save();
    }
  }

  freshState(day) {
    return { version: 1, day, used: { convert: 0, download: 0 }, reservations: [] };
  }

  /** بنتقدّم ليوم جديد بس. إذا رجعت الساعة لورا بيضل آخر يوم وصلناه */
  current() {
    this.load();
    const today = dayKey(this.now());
    if (today > this.state.day) this.state = this.freshState(today);
    return this.state;
  }

  save() {
    try {
      writeFileAtomicSync(this.file, JSON.stringify(this.state, null, 2));
    } catch (err) {
      // العدّاد بالذاكرة صحيح لآخر التشغيل، فما منوقّف المستخدم بسبب القرص
      this.log('usage-write-error', { message: err.message });
    }
  }

  view() {
    const { day, used, reservations } = this.state;
    const total = { ...used };
    const reserved = { convert: 0, download: 0 };
    for (const r of reservations) {
      total[r.kind] += r.count;
      reserved[r.kind] += r.count;
    }
    return { used: total, reserved, resetsAt: dayEnd(day) };
  }

  // جوّا كل دالة ما في await، فما في عمليتين بيتداخلوا

  async read() {
    this.current();
    return this.view();
  }

  async reserve({ id, kind, count, limit }) {
    const state = this.current();
    const before = this.view();
    if (limit !== null && before.used[kind] + count > limit) return { ok: false, ...before };
    state.reservations.push({ id, kind, count, session: this.session });
    this.save();
    return { ok: true, ...this.view() };
  }

  async settle({ id, count }) {
    const state = this.current();
    // حجز من مبارح انحسب على مبارح، واليوم الجديد بلّش بدونه
    const i = state.reservations.findIndex((r) => r.id === id);
    if (i < 0) return;
    const [r] = state.reservations.splice(i, 1);
    state.used[r.kind] += Math.min(r.count, count);
    this.save();
  }
}

module.exports = { UsageStore, LocalUsageStore };
