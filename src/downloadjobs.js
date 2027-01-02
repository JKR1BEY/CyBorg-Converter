'use strict';

/**
 * التنزيلات من الرابط للملف: البحث بيبلّش أول ما ينلصق الرابط، والتنزيل بعد اختيار الجودة.
 * اتنين بينزلوا مع بعض بالأكتر والباقي بالدور، وكل واحد إله بطاقة وزر إلغاء.
 * الواجهة والنوافذ بتيجي من main.js، فبينفحص بدون Electron.
 */

const path = require('path');
const { DownloadError } = require('./dlerrors');
const { DOWNLOAD_TARGETS, formatEta, hostOf } = require('./download');
const { smoothProgress } = require('./dlprogress');
const { formatDownloadDetail } = require('./hud');
const { countText } = require('./limits/messages');
const instagram = require('./sites/instagram');
const { Slots } = require('./slots');
const { runVideoJob } = require('./videojob');

const MAX_DOWNLOADS = 2;
const MAX_SEARCHES = 2;

const STAGE_NOTES = {
  site: 'جارٍ قراءة اسم الفيديو…',
  update: 'عم نتأكد من تحديث أداة التنزيل…',
  generic: 'عم ندوّر على الفيديو بالصفحة…',
  direct: 'عم ندوّر على رابط الفيديو المباشر…',
  page: 'عم نشغّل الفيديو بنافذة معزولة…',
  spotify: 'عم ندوّر على الحلقة بالـ RSS الرسمي…',
};

const errorText = (err) => (err instanceof DownloadError ? err.message : 'ما نزل الفيديو. جرّب مرة تانية.');

/** سطر النتيجة لكذا فيديو: كم واحد نزل، وليش الباقي لأ */
function batchSummary({ files, failed, cancelled }, total) {
  if (cancelled) return { title: `انلغى بعد ${files.length} من ${total}`, detail: 'اللي نزل انحفظ' };
  if (!failed.length) return { title: `نزل ${countText(files.length, 'video')}`, detail: path.basename(path.dirname(files[0])) };
  const [{ title, error }] = failed;
  const more = failed.length > 1 ? ` (و${failed.length - 1} غيره)` : '';
  return { title: `نزل ${files.length} من ${total}`, detail: `«${title}»${more}: ${errorText(error)}`, wrap: true };
}

class DownloadJobs {
  /**
   * @param {object} o
   * @param {(o: { url, signal, onStage, capture }) => Promise<object>} o.openSession جلسة مفتوحة، ومعها link الرابط النهائي
   * @param {object} o.cards show(key, state, point) و update(key, patch) و hide(key) و has(key) و expire(key, ms)
   * @param {object} o.windows pick(found, o) و saveAs(title, ext) و folder(count) و capture(url, o)
   * @param {() => import('./limits/service').LimitsService} o.limits
   * @param {(denial: object) => void} o.onDenied
   * @param {(count: number) => void} o.onChange عدد التنزيلات اللي بلّشت ولسا ما خلصت
   * @param {() => void} o.onDeadLink الرابط طلع ما بينزل والدولاب لسا مفتوح
   * @param {(image: string) => Promise<string>} o.tinyImage
   * @param {object} o.staging
   */
  constructor({ openSession, cards, windows, limits, onDenied, onChange, onDeadLink, tinyImage, staging, report, diag, testLog }) {
    Object.assign(this, { openSession, cards, windows, limits, onDenied, onChange, onDeadLink, tinyImage, staging, report, diag, testLog });
    this.slots = new Slots(MAX_DOWNLOADS);
    this.searches = new Slots(MAX_SEARCHES);
    this.dialogs = new Slots(1); // نافذة حفظ وحدة كل مرة
    this.running = new Map(); // بترتيب الاختيار
    this.preview = null; // انلصق رابطه والدولاب لسا مفتوح
    this.results = new Map(); // key → { files, open } لأزرار البطاقة
    this.count = 0;
  }

  get size() {
    return this.running.size;
  }

  /* ------------------------------ قبل الاختيار ------------------------------ */

  /** أول ما ينلصق الرابط: بطاقة فوراً، والبحث بيبلّش بالخلفية */
  open(url, point) {
    this.dropPreview();
    this.count += 1;
    const controller = new AbortController();
    const job = { key: `download-${this.count}`, url, point, host: hostOf(url), controller, signal: controller.signal, title: '', time: '', found: null, session: null };
    job.picked = new Promise((resolve) => (job.pick = resolve));
    this.preview = job;
    this.cards.show(job.key, { status: 'preparing', title: 'قرينا الرابط…', sub: job.host, detail: 'اختار الجودة', percent: 0, indeterminate: true }, point);
    // والحدود مفعّلة ما منبحث قبل ما نتأكد من الرصيد
    if (!this.limits().enabled) this.search(job);
    return job;
  }

  /** الدولاب تسكّر بدون اختيار */
  dropPreview() {
    const job = this.preview;
    if (!job) return;
    this.preview = null;
    job.controller.abort();
    this.cards.hide(job.key);
    this.finish(job);
  }

  search(job) {
    const { signal } = job;
    job.found = (async () => {
      const release = await this.searches.take(signal);
      try {
        job.session = await this.openSession({
          url: job.url,
          signal,
          onStage: (stage) => {
            job.stage = STAGE_NOTES[stage] || '';
            if (job.started && !job.busy) this.cards.update(job.key, { detail: job.stage });
          },
          capture: async (pageUrl, guard) => {
            await Promise.race([job.picked, aborted(signal)]); // ممكن تنعرض نافذة، فمنستنى الدولاب يسكّر
            const page = await this.windows.capture(pageUrl, { guard, signal, onVisible: () => this.cards.hide(job.key) });
            if (!this.cards.has(job.key)) this.prepare(job, STAGE_NOTES.page);
            return page;
          },
        });
        const link = job.session.link || job.url;
        const found = await job.session.find(link).catch((err) => {
          throw instagram.explain(link, err);
        });
        this.describe(job, found);
        return found;
      } finally {
        release();
      }
    })();
    job.found.catch((err) => {
      if (this.preview !== job || err.cancelled || signal.aborted) return;
      // ما في داعي يختار جودة لرابط ما بينزل
      this.preview = null;
      this.onDeadLink();
      this.fail(job, err);
      this.finish(job);
    });
  }

  /** العنوان والمدة والصورة أول ما نعرفهم */
  describe(job, { title, items, total }) {
    const [first] = items;
    const one = items.length === 1;
    job.title = (one ? first.title : title) || '';
    job.time = one ? (first.duration ? formatEta(first.duration) : '') : countText(total, 'video');
    if (this.cards.has(job.key)) this.cards.update(job.key, { ...(job.title ? { title: job.title } : {}), sub: this.sub(job) });
    this.image(job, first.thumbnail).catch(() => {});
  }

  async image(job, url) {
    const full = /^data:/.test(url || '') ? url : url && (await job.session.thumbnail(url));
    const thumb = full ? await this.tinyImage(full) : '';
    if (!thumb) return;
    job.thumb = thumb;
    if (this.cards.has(job.key)) this.cards.update(job.key, { thumb });
  }

  sub(job) {
    return [job.label, job.time].filter(Boolean).join(' · ') || job.host;
  }

  prepare(job, detail) {
    const state = { status: 'preparing', title: job.title || 'جارٍ تجهيز الرابط…', sub: this.sub(job), detail, thumb: job.thumb || '', percent: 0, indeterminate: true, canCancel: true };
    if (this.cards.has(job.key)) this.cards.update(job.key, state);
    else this.cards.show(job.key, state, job.point);
  }

  /* -------------------------------- التنزيل -------------------------------- */

  /** @param {string} targetId الجودة اللي اختارها بالدولاب */
  async start(job, targetId) {
    if (this.preview === job) this.preview = null;
    if (job.signal.aborted) return;
    const { signal, host } = job;
    this.running.set(job.key, job);
    this.onChange(this.size);
    let reservation = null;
    let result = null;
    let total = 1;
    try {
      reservation = await this.limits().reserve('download', 1);
      if (!reservation.ok) {
        this.cards.hide(job.key);
        this.onDenied(reservation);
        return;
      }
      job.label = (DOWNLOAD_TARGETS.find((t) => t.id === targetId) || {}).label || '';
      job.started = true;
      this.testLog('download', { target: targetId, host });
      this.diag('download', { target: targetId, host });
      this.prepare(job, job.stage || STAGE_NOTES.site);
      job.pick();
      if (!job.found) this.search(job);

      result = await runVideoJob({
        url: job.url,
        targetId,
        session: this.sessionView(job),
        signal,
        staging: this.staging(),
        ui: this.ui(job),
        reserve: async (count) => {
          await reservation.settle(0);
          reservation = await this.limits().reserve('download', count);
          if (reservation.ok) total = count;
          else this.onDenied(reservation);
          return reservation.ok;
        },
      });
      if (!result || (result.cancelled && !result.files.length)) {
        this.diag('download-cancel', { source: signal.aborted ? 'abort' : 'dialog' });
        this.testLog(signal.aborted ? 'download-cancelled' : 'download-cancel', { target: targetId });
        this.cards.hide(job.key);
        return;
      }
      this.succeed(job, result, total, targetId);
    } catch (err) {
      if (signal.aborted || err.cancelled) {
        const source = signal.aborted ? 'user' : 'window';
        this.diag('download-cancelled', { target: targetId, source });
        this.testLog('download-cancelled', { target: targetId, source });
        this.cards.hide(job.key);
        return;
      }
      this.fail(job, err, targetId);
    } finally {
      // الفاشل والملغي ما بينحسبوا
      if (reservation && reservation.ok) await reservation.settle(result ? result.files.length : 0);
      if (job.release) job.release();
      await this.finish(job);
    }
  }

  /** نفس الجلسة، بس البحث صار قبل، والتنزيل بيستنى دوره */
  sessionView(job) {
    return {
      find: () => job.found,
      resolve: (item) => job.session.resolve(item),
      previews: () => job.session.previews(),
      download: async (item, options) => {
        if (!job.release) {
          job.release = await this.slots.take(job.signal, (place) =>
            this.cards.update(job.key, { status: 'queued', detail: place === 1 ? 'بالانتظار — التالي بالدور' : `بالانتظار — رقم ${place} بالدور`, indeterminate: false, percent: 0 })
          );
        }
        return job.session.download(item, options);
      },
    };
  }

  ui(job) {
    const smooth = smoothProgress();
    let last = { detail: '', percent: -1 };
    const alone = async (note, run) => {
      const release = await this.dialogs.take(job.signal, () => this.prepare(job, 'سكّر النافذة المفتوحة حتى نكمّل'));
      job.busy = true;
      try {
        if (note) this.prepare(job, note);
        return await run();
      } finally {
        job.busy = false;
        release();
      }
    };
    return {
      pick: async (found, preview) => {
        const picked = await alone('', () => {
          this.cards.hide(job.key);
          return this.windows.pick(found, { host: job.host, preview, signal: job.signal });
        });
        if (picked) {
          if (picked.length === 1) job.title = picked[0].title || job.title;
          job.time = picked.length === 1 ? (picked[0].duration ? formatEta(picked[0].duration) : '') : countText(picked.length, 'video');
          this.prepare(job, 'جارٍ تجهيز الرابط…');
        }
        return picked;
      },
      saveAs: (title, ext) => alone('اختار الاسم ومكان الحفظ', () => this.windows.saveAs(title, ext)),
      folder: (count) => alone('اختار مجلد الحفظ', () => this.windows.folder(count)),
      progress: (p) => {
        const { percent, eta } = smooth(p);
        const detail = formatDownloadDetail({ note: p.note, speed: p.speed, eta, fileName: p.name });
        if (detail === last.detail && Math.abs(percent - last.percent) < 0.5 && percent < 100) return;
        if (last.percent < 0) this.testLog('download-progress', { key: job.key });
        last = { detail, percent };
        this.cards.update(job.key, {
          status: 'downloading',
          title: p.total > 1 ? `جارٍ التنزيل (${p.index + 1} من ${p.total})` : job.title || 'جارٍ تنزيل الفيديو…',
          sub: p.audio ? ['MP3', job.time].filter(Boolean).join(' · ') : this.sub(job),
          detail,
          percent,
          indeterminate: percent === 0,
          canCancel: true,
        });
      },
    };
  }

  succeed(job, result, total, targetId) {
    const { files, failed, missing } = result;
    for (const { error } of failed) this.report('run-download', error, { tool: 'yt-dlp', reason: error.code, detail: error.detail });
    this.results.set(job.key, { files });
    this.cards.update(job.key, {
      status: 'done',
      sub: '',
      ...(total > 1
        ? batchSummary(result, total)
        : { title: 'تم تنزيل الفيديو', detail: missing ? 'فيه جزء صغير ناقص عند الموقع نفسه' : path.basename(files[0]) }),
      actions: [...(files.length === 1 ? [{ id: 'file', label: 'فتح الملف' }] : []), { id: 'folder', label: 'فتح المجلد' }],
      percent: 100,
      indeterminate: false,
      canCancel: false,
    });
    this.cards.expire(job.key, failed.length || missing ? 15000 : 10000);
    this.testLog('download-done', { target: targetId, outputs: files.length, failed: failed.length });
    this.diag('download-done', { target: targetId, outputs: files.length, failed: failed.length, missing });
  }

  fail(job, err, targetId = '') {
    const message = errorText(err);
    this.report('run-download', err, { tool: 'yt-dlp', reason: err.code, detail: err.detail });
    if (err.open) this.results.set(job.key, { files: [], open: err.open });
    const state = {
      status: 'error',
      title: err.open ? 'رابط Spotify' : 'تعذّر تنزيل الفيديو',
      sub: err.open ? '' : job.host,
      detail: message,
      actions: err.open ? [{ id: 'open', label: 'فتح في Spotify' }] : [],
      thumb: '',
      wrap: true,
      percent: 0,
      indeterminate: false,
      canCancel: false,
    };
    if (this.cards.has(job.key)) this.cards.update(job.key, state);
    else this.cards.show(job.key, state, job.point);
    this.cards.expire(job.key, 12000);
    this.testLog('download-error', { target: targetId, reason: err.code, message });
    this.diag('download-error', { target: targetId, reason: err.code, message });
  }

  async finish(job) {
    if (job.found) await job.found.catch(() => {}); // الجلسة ممكن تكون لسا عم تنفتح
    if (job.session) await job.session.close();
    if (this.running.delete(job.key)) this.onChange(this.size);
  }

  /* -------------------------------- الإلغاء -------------------------------- */

  cancel(key) {
    const job = this.running.get(key);
    if (!job || job.signal.aborted) return false;
    job.controller.abort();
    return true;
  }

  /** آخر واحد بلّش (Esc) */
  cancelLast() {
    const live = [...this.running.values()].filter((job) => !job.signal.aborted).pop();
    return live ? this.cancel(live.key) : false;
  }

  cancelAll() {
    this.dropPreview();
    return [...this.running.keys()].map((key) => this.cancel(key)).some(Boolean);
  }

  /** البطاقة راحت، فأزرارها كمان */
  forget(key) {
    this.results.delete(key);
  }
}

function aborted(signal) {
  return new Promise((_resolve, reject) => {
    const stop = () => reject(Object.assign(new Error('تم إلغاء التنزيل.'), { cancelled: true }));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

module.exports = { DownloadJobs };
