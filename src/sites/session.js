'use strict';

/**
 * جلسة التنزيل للمواقع الأخرى (كل شي غير الخمسة الأساسية). بتبني على DownloadSession وبتزيد:
 * مهلة لكل محاولة، إعادة المحاولة للأخطاء المؤقتة، اختيار الفيديو الأساسي، بودكاست Spotify، وفحص الملف النهائي.
 */

const { DownloadSession } = require('../download');
const { DownloadError, FINAL, clearest } = require('../dlerrors');
const { cancelError } = require('../ytdlp');
const { mainItems } = require('./choose');
const { isCore, openLink } = require('./links');
const { findPodcast, parseLink } = require('./spotify');
const { sourceHasAudio, verifyFile } = require('./verify');

/** مهلة كل محاولة. النافذة المعزولة إلها مهلتها جوّا capture.js، لأن المستخدم ممكن يكون عم يشغّل الفيديو بإيده */
const LIMITS = { spotify: 90000, site: 60000, generic: 40000, direct: 25000 };
const TRANSIENT = new Set(['network', 'host', 'timeout']);
const RETRY_WAIT = 1500;
/** بهالمواقع الملف المباشر سرعته محدودة (حوالي 230KB/s)، ونفس الفيديو بـ HLS بيجي على 16 اتصال */
const HLS_FASTER = /(?:^|\.)(?:vk\.com|vk\.ru|vkvideo\.ru|ok\.ru)$/;
/** نتيجة طلعت من قراءة الصفحة مش من مستخرج الموقع */
const FROM_PAGE = /^(?:Generic|HTML5MediaEmbed)$/;
const LOGIN_PAGE = /\/(?:login|signin|sign-in|authwall|login_required|accounts\/login)(?:[/?]|$)/i;
const MAX_PROBE = 6;

const cleanTitle = (title) => title.replace(/\s+(?:on|\|)\s+(?:Threads|Tumblr|Reddit|LinkedIn|Snapchat)$/i, '').replace(/ : r\/\w+( \d+)?$/, '$1').trim() || title;

class SiteSession extends DownloadSession {
  constructor(options) {
    super({ offlineWaitMs: 180000, ...options });
    this.limits = { ...LIMITS, ...options.limits };
    this.whole = this.signal; // إلغاء المستخدم. this.signal بيصير معه مهلة المحاولة وقت البحث
  }

  run(args, options) {
    const at = args.indexOf('-S');
    if (at < 0 || !HLS_FASTER.test(this.host || '')) return super.run(args, options);
    const sort = args[at + 1].replace(',vcodec:', ',proto:m3u8_native,vcodec:');
    return super.run(args.with(at + 1, sort), options);
  }

  /** خطأ مؤقت: محاولة تانية بعد لحظة، ضمن نفس المهلة */
  async extract(source, options) {
    try {
      return await super.extract(source, options);
    } catch (err) {
      if (!TRANSIENT.has(err.code)) throw err;
      await this.pause(RETRY_WAIT);
      return super.extract(source, options);
    }
  }

  pause(ms) {
    const { signal } = this;
    return new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(cancelError());
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', stop);
        resolve();
      }, ms);
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
  }

  /** بيوقف المحاولة لما تخلص مهلتها، والمحاولة اللي بعدها بتبلّش فوراً */
  async limited(ms, run) {
    if (!ms) return run();
    const clock = new AbortController();
    const start = () => setTimeout(() => clock.abort(), ms);
    let timer = start();
    this.holdClock = async (work) => {
      clearTimeout(timer);
      try {
        return await work();
      } finally {
        timer = start();
      }
    };
    this.signal = AbortSignal.any([this.whole, clock.signal]);
    try {
      return await run();
    } catch (err) {
      if (clock.signal.aborted && !this.whole.aborted) throw new DownloadError('timeout', { detail: `stage limit ${ms}` });
      throw err;
    } finally {
      clearTimeout(timer);
      this.signal = this.whole;
      this.holdClock = null;
    }
  }

  /** تنزيل نسخة جديدة من الأداة مش محسوب من مهلة المحاولة */
  otherTool() {
    const { signal } = this;
    const work = async () => {
      this.signal = this.whole;
      try {
        return await super.otherTool();
      } finally {
        this.signal = signal;
      }
    };
    return this.holdClock ? this.holdClock(work) : work();
  }

  async find(link) {
    const { ok, url: first, reason } = this.guard.check(link);
    if (!ok) throw new DownloadError(reason);
    const url = await openLink(first, { guard: this.guard, signal: this.whole });
    if (this.whole.aborted) throw cancelError();
    if (isCore(url)) return super.find(url);
    this.host = new URL(url).hostname.toLowerCase();

    const spotify = parseLink(url);
    if (spotify) return this.attempt('spotify', () => findPodcast(spotify, (u, options) => this.fetch(u, options)));

    const errors = [];
    this.pageSeen = null;
    const stages = [
      ['site', () => this.fromSite(url)],
      ['generic', () => (errors.some((e) => e.generic) ? null : this.extract(url, { args: ['--force-generic-extractor'] }))],
      ['direct', () => this.fromSource(url)],
      ['page', () => this.capture && this.fromPage(url)],
    ];
    for (const [stage, start] of stages) {
      try {
        const found = await this.attempt(stage, start);
        if (found) return found;
      } catch (err) {
        if (err.cancelled) throw err;
        // «خاص» صريحة نهائية. «بده تسجيل دخول» لأ: Reddit بيقولها لكل المنشورات، والصفحة بتفتح عادي
        if (FINAL.has(err.code) || (err.code === 'login' && /\bprivate\b|protected tweet/i.test(err.detail))) throw err;
        err.generic = /\[generic\]|Unsupported URL/.test(err.detail);
        errors.push(err);
      }
    }
    // الصفحة نفسها انفتحت وشفناها، فكلام «بده تسجيل دخول» العام تبع yt-dlp طلع غلط
    throw clearest(this.pageSeen === 'open' ? errors.filter((e) => e.code !== 'login') : errors);
  }

  async attempt(stage, start) {
    this.onStage(stage);
    try {
      const found = await this.limited(this.limits[stage], async () => {
        const result = await this.load(start, stage);
        return result && this.main(result, stage);
      });
      if (!found) return null;
      const [{ entry }] = found.items;
      this.log('video-found', { stage, host: this.host, extractor: entry.extractor_key || entry.ie_key, count: found.items.length, tool: this.tools.version });
      return found;
    } catch (err) {
      if (err.cancelled) throw err;
      const known = err instanceof DownloadError ? err : new DownloadError('unknown', { detail: String(err.message), cause: err });
      this.log('video-stage-failed', { stage, host: this.host, code: known.code, detail: known.detail, tool: this.tools.version });
      throw known;
    }
  }

  /** كذا فيديو من نفس الصفحة: الأساسي لحاله إذا كان واضح. قوائم المواقع نفسها بتنعرض كاملة */
  async main(found, stage) {
    const { items } = found;
    for (const item of items) item.title = cleanTitle(item.title);
    const fromPage = stage === 'generic' || stage === 'direct' || stage === 'page' || items.every((i) => FROM_PAGE.test(i.entry.extractor_key || i.entry.ie_key || ''));
    if (items.length < 2 || !fromPage || stage === 'spotify') return found;
    if (items.length <= MAX_PROBE) {
      const previews = this.previews();
      await Promise.all(
        items.map(async (item) => {
          const seen = item.duration ? null : await previews.get(item);
          if (seen) Object.assign(item, { duration: seen.duration, thumbnail: item.thumbnail || seen.thumbnail });
        })
      );
    }
    const main = mainItems(items);
    if (main.length === items.length) return found;
    if (main.length > 1) return { ...found, items: main, total: main.length };
    const one = await this.resolve(main[0]);
    if (one.items.length === 1 && found.title) one.items[0].title = cleanTitle(found.title);
    return one;
  }

  async fromPage(url) {
    const page = await this.capture(url);
    if (!page.reason) return this.fromMedia(page.media, page);
    const { status = 0, title = '' } = page;
    if (page.reason === 'no-video') {
      if (status === 404 || status === 410 || /^\[deleted by/i.test(title)) throw new DownloadError('removed');
      if (LOGIN_PAGE.test(page.url || '')) throw new DownloadError('login');
      if (status >= 400) throw new DownloadError(status === 403 || status === 429 ? 'blocked' : 'rejected', { detail: `page ${status}` });
      if (status === 200) this.pageSeen = 'open';
    }
    throw new DownloadError(page.reason);
  }

  /* ------------------------------ الملف النهائي ------------------------------ */

  /** ملف خربان أو ناقص: محاولة تانية وحدة برابط جديد، وبعدها رسالة واضحة */
  async download(item, options) {
    try {
      return await super.download(item, options);
    } catch (err) {
      if (err.code !== 'incomplete' || !err.unsound) throw err;
      this.log('video-unsound', { host: this.host, detail: err.detail });
      if (item.renew) item.entry = await item.renew().catch(() => item.entry);
      return super.download(item, options);
    }
  }

  async check(file, item, audioOnly) {
    if (this.whole.aborted) throw cancelError();
    try {
      await verifyFile(file, { audioOnly, duration: item.duration, hasAudio: sourceHasAudio(item.entry), signal: this.whole });
    } catch (err) {
      throw this.whole.aborted ? cancelError() : Object.assign(err, { unsound: true });
    }
  }

  async fetchMedia(item, targetId, stagingDir, report) {
    const result = await super.fetchMedia(item, targetId, stagingDir, report);
    this.current = item;
    if (targetId === 'audio') await this.check(result.file, item, true);
    return result;
  }

  async toMp4(file, report) {
    const ready = await super.toMp4(file, report);
    await this.check(ready, this.current, false);
    return ready;
  }
}

module.exports = { SiteSession };
