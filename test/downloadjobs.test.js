'use strict';

/* طابور التنزيل: اتنين مع بعض بالأكتر، الإلغاء، البحث قبل اختيار الجودة، الشريط المستمر، وأزرار النتيجة.
   بدون Electron ولا إنترنت. التشغيل: node test/downloadjobs.test.js */

const assert = require('assert');
const { DownloadError } = require('../src/dlerrors');
const { smoothProgress } = require('../src/dlprogress');
const { DownloadJobs } = require('../src/downloadjobs');
const { HUD_WINDOW, hudHeight } = require('../src/hud');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let count = 0;
const ok = (label) => {
  count += 1;
  console.log(`  OK  ${label}`);
};
const cancelled = () => Object.assign(new Error('x'), { cancelled: true });

/** مدير تنزيل بواجهة وهمية. release(name) بيخلّص التنزيل */
function make({ enabled = false, reserve, find, onDialog = () => {} } = {}) {
  const cards = new Map();
  const history = [];
  const settled = [];
  const working = new Map();
  const closed = [];
  const events = [];
  const state = { most: 0, dead: 0, active: [] };
  const jobs = new DownloadJobs({
    openSession: async ({ url, signal, onStage, capture }) => {
      const wait = new Promise((_r, reject) => signal.addEventListener('abort', () => reject(cancelled())));
      wait.catch(() => {});
      return {
        find: async () => {
          onStage('site');
          if (find) return Promise.race([find(url, { capture, onStage }), wait]);
          return { title: '', total: 1, items: [{ title: `فيديو ${url.slice(-1)}`, duration: 65, thumbnail: 'https://e.com/t.jpg' }] };
        },
        thumbnail: async () => 'data:image/png;base64,AA==',
        resolve: async (item) => ({ items: [item], total: 1 }),
        previews: () => ({ get: async () => null, stop() {} }),
        download: (item, { outFile, onProgress }) => {
          onProgress({ percent: 10, speed: '1 MB/s', eta: '0:09' });
          const done = new Promise((resolve, reject) => working.set(item.title, { finish: () => resolve({ file: outFile, missing: 0 }), fail: reject }));
          state.most = Math.max(state.most, working.size);
          return Promise.race([done, wait]).finally(() => working.delete(item.title));
        },
        close: async () => closed.push(url),
      };
    },
    cards: {
      show: (key, card) => cards.set(key, { ...card }),
      update: (key, patch) => {
        if (!cards.has(key)) return;
        cards.set(key, { ...cards.get(key), ...patch });
        history.push([key, cards.get(key).percent]);
      },
      hide: (key) => cards.delete(key),
      has: (key) => cards.has(key),
      expire() {},
    },
    windows: { pick: async (found) => found.items, saveAs: async (title, ext) => (await onDialog(), `D:\\v\\${title}.${ext}`), folder: async () => 'D:\\v', capture: async () => ({ media: [] }) },
    limits: () => ({ enabled, reserve: reserve || (async () => ({ ok: true, settle: async (n) => settled.push(n) })) }),
    onDenied: () => events.push('denied'),
    onChange: (n) => state.active.push(n),
    onDeadLink: () => (state.dead += 1),
    tinyImage: async (image) => image,
    staging: () => null,
    report() {},
    diag() {},
    testLog: (event) => events.push(event),
  });
  return { jobs, cards, history, settled, working, closed, events, state };
}

const tests = {
  'البحث بيبلّش مع اللصق، والعنوان والمدة والصورة بيبينوا قبل اختيار الجودة': async () => {
    const t = make();
    const job = t.jobs.open('https://vimeo.com/1');
    assert.ok(t.cards.get(job.key).status === 'preparing' && t.cards.get(job.key).sub === 'vimeo.com', 'البطاقة فوراً');
    await sleep(10);
    const card = t.cards.get(job.key);
    assert.deepStrictEqual([card.title, card.sub, !!card.thumb, t.jobs.size], ['فيديو 1', '1:05', true, 0]);
    t.jobs.dropPreview();
    await sleep(5);
    assert.ok(!t.cards.size && t.closed.length === 1 && !t.working.size && !t.events.length, 'سكّر الدولاب: كل شي بينلغى');
  },
  'اتنين مع بعض بالأكتر، والباقي بالدور وبالترتيب': async () => {
    const t = make();
    const jobs = [1, 2, 3, 4].map((n) => {
      const job = t.jobs.open(`https://vimeo.com/${n}`);
      return { job, end: t.jobs.start(job, 'video720') };
    });
    await sleep(20);
    assert.deepStrictEqual([...t.working.keys()], ['فيديو 1', 'فيديو 2']);
    const card = (n) => t.cards.get(jobs[n].job.key);
    assert.ok(card(0).status === 'downloading' && card(0).sub === '720p · 1:05' && card(2).status === 'queued' && /التالي/.test(card(2).detail) && /رقم 2/.test(card(3).detail));
    t.working.get('فيديو 2').finish();
    await jobs[1].end;
    await sleep(5);
    assert.deepStrictEqual([...t.working.keys()], ['فيديو 1', 'فيديو 3']);
    assert.ok(/التالي/.test(card(3).detail), 'الدور تقدّم');
    assert.deepStrictEqual(card(1).actions.map((a) => a.label), ['فتح الملف', 'فتح المجلد']);
    assert.deepStrictEqual(t.jobs.results.get(jobs[1].job.key).files, ['D:\\v\\فيديو 2.mp4']);
    // إلغاء واحد من النص ما بيأثر عالباقي
    t.jobs.cancel(jobs[0].job.key);
    await jobs[0].end;
    await sleep(5);
    assert.ok(!t.cards.has(jobs[0].job.key) && [...t.working.keys()].join() === 'فيديو 3,فيديو 4');
    assert.ok(t.jobs.cancelLast());
    await jobs[3].end;
    assert.deepStrictEqual([...t.working.keys()], ['فيديو 3'], 'Esc لآخر واحد بس');
    t.working.get('فيديو 3').finish();
    await jobs[2].end;
    assert.ok(t.state.most === 2 && t.jobs.size === 0 && t.closed.length === 4 && t.state.active.pop() === 0);
    assert.deepStrictEqual(t.settled.sort(), [0, 0, 1, 1], 'الملغي ما بينحسب من الرصيد');
  },
  'الإلغاء وهو بالدور، وإلغاء الكل': async () => {
    const t = make();
    const ends = [1, 2, 3].map((n) => t.jobs.start(t.jobs.open(`https://vimeo.com/${n}`), 'video'));
    await sleep(20);
    assert.ok(t.jobs.cancelLast());
    await ends[2];
    assert.strictEqual(t.jobs.slots.waiting.length, 0);
    t.jobs.cancelAll();
    await Promise.all(ends);
    assert.ok(!t.cards.size && t.jobs.slots.free === 2 && t.jobs.dialogs.free === 1);
  },
  'نافذة حفظ وحدة كل مرة': async () => {
    let open = 0;
    let most = 0;
    const t = make({ onDialog: async () => {
      open += 1;
      most = Math.max(most, open);
      await sleep(15);
      open -= 1;
    } });
    const ends = [1, 2, 3].map((n) => t.jobs.start(t.jobs.open(`https://vimeo.com/${n}`), 'video'));
    await sleep(80);
    assert.strictEqual(most, 1);
    t.jobs.cancelAll();
    await Promise.all(ends);
  },
  'رابط ما بينزل بيبين فوراً بدون ما يستنى الاختيار، و Spotify مع زر': async () => {
    const t = make({ find: async () => { throw new DownloadError('spotify-music', { message: 'أغاني Spotify محمية ولا يمكن تحميلها', open: 'https://open.spotify.com/track/1' }); } });
    const job = t.jobs.open('https://open.spotify.com/track/1');
    await sleep(10);
    const card = t.cards.get(job.key);
    assert.ok(card.status === 'error' && card.detail === 'أغاني Spotify محمية ولا يمكن تحميلها' && card.actions[0].label === 'فتح في Spotify' && t.state.dead === 1);
    assert.strictEqual(t.jobs.results.get(job.key).open, 'https://open.spotify.com/track/1');
    assert.strictEqual(t.jobs.preview, null);
  },
  'النافذة المعزولة ما بتنفتح والدولاب لسا مفتوح': async () => {
    let opened = false;
    const t = make({ find: async (_url, { capture }) => {
      await capture('https://e.com', {});
      opened = true;
      return { title: 'ص', total: 1, items: [{ title: 'ف', duration: 0 }] };
    } });
    const job = t.jobs.open('https://e.com/1');
    await sleep(20);
    assert.ok(!opened);
    const end = t.jobs.start(job, 'video');
    await sleep(10);
    assert.ok(opened);
    t.working.get('ف').finish();
    await end;
  },
  'الحدود مفعّلة: ما في بحث قبل الحجز، والمرفوض ما بيبلّش': async () => {
    let searched = 0;
    const t = make({ enabled: true, reserve: async () => ({ ok: false }), find: async () => (searched += 1) });
    await t.jobs.start(t.jobs.open('https://e.com/1'), 'video');
    assert.deepStrictEqual([searched, t.events, t.cards.size, t.jobs.size], [0, ['denied'], 0, 0]);
  },
  'الشريط ما بيرجع لورا أبداً، من التنزيل للدمج للتجهيز': () => {
    let time = 0;
    const next = smoothProgress({ now: () => time });
    const steps = [
      { percent: 0 }, { percent: 40, speed: '1 MB/s', eta: '0:03' }, { note: 'انقطع' }, { percent: 5, speed: '1 MB/s' }, { percent: 99, speed: '1 MB/s' },
      { percent: 99, note: 'جارٍ دمج الفيديو والصوت…' }, { percent: 0, known: true, note: 'جارٍ تجهيز MP4' }, { percent: 80, known: true, note: 'جارٍ تجهيز MP4' }, { percent: 100, known: true },
    ];
    let last = 0;
    const seen = steps.map((p) => {
      time += 1000;
      const { percent } = next(p);
      assert.ok(percent >= last && percent <= 100, `${last} → ${percent}`);
      last = percent;
      return Math.round(percent);
    });
    assert.deepStrictEqual([seen[1], seen[2], seen[5], seen[7], seen[8]], [38, 38, 96, 98, 100]);
    // 10% كل ثانية: باقي حوالي 5 ثواني من الشريط كله، مش من ملف الفيديو لحاله
    const eta = smoothProgress({ now: () => time });
    let shown;
    for (let i = 1; i <= 5; i += 1) {
      time += 1000;
      shown = eta({ percent: i * 10, speed: '1 MB/s', eta: '9:99' }).eta;
    }
    assert.strictEqual(shown, '0:05');
  },
  'ارتفاع الشريط: بطاقة وحدة متل ما كان، وبيكبر مع الزيادة لحد أربعة': () => {
    const sizes = [1, 2, 4, 9].map((n) => hudHeight(Array.from({ length: n }, () => ({}))));
    assert.ok(sizes[0] === HUD_WINDOW.height && sizes[1] > sizes[0] && sizes[2] > sizes[1] && sizes[3] === sizes[2] + 30, String(sizes));
    assert.strictEqual(hudHeight([{ wrap: true }]), 130);
  },
};

(async () => {
  for (const [label, run] of Object.entries(tests)) {
    await run();
    ok(label);
  }
  console.log(`✅ طابور التنزيل سليم (${count})`);
})().catch((err) => {
  console.error('❌', err);
  process.exitCode = 1;
});
