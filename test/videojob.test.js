'use strict';

/* خطوات التنزيلة كاملة بواجهة وهمية: الاختيار، مكان الحفظ، كذا فيديو ورا بعض، والإلغاء.
   التشغيل: node test/videojob.test.js */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DownloadError } = require('../src/dlerrors');
const { safeFileBase } = require('../src/download');
const { cancelError } = require('../src/ytdlp');
const { runVideoJob } = require('../src/videojob');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-job-'));
let count = 0;

/** عنصر وهمي: inside = قائمة جوّاه، error = سبب فشله */
const video = (title, extra = {}) => ({ title, duration: 0, live: false, audioOnly: false, ...extra });
const list = (...items) => ({ title: 'قائمة', items, total: items.length });

async function job(found, { pick = null, targetId = 'video1080', reserve = true, save = true, folder = true, onDownload = () => {} } = {}) {
  const controller = new AbortController();
  const { signal } = controller;
  const log = [];
  const session = {
    find: async () => found,
    previews: () => ({ get: async () => null, stop: () => log.push('previews-stop') }),
    resolve: async (item) => {
      if (item.error) throw new DownloadError(item.error);
      return item.inside || list(item);
    },
    download: async (item, { outFile, targetId: target, onProgress }) => {
      onProgress({ percent: 50 });
      onDownload(item, controller);
      if (signal.aborted) throw cancelError();
      fs.writeFileSync(outFile, item.title);
      log.push(`${path.basename(outFile)}:${target}`);
      return { file: outFile, missing: item.missing || 0 };
    },
  };
  const picks = pick ? [...pick] : [];
  const progress = [];
  const result = await runVideoJob({
    url: 'https://example.com',
    targetId,
    session,
    signal,
    reserve: async (n) => {
      log.push(`reserve:${n}`);
      return reserve;
    },
    ui: {
      pick: async ({ items }) => {
        log.push(`pick:${items.length}`);
        const choice = picks.shift();
        return choice ? choice.map((i) => items[i]) : null;
      },
      saveAs: async (title, ext) => {
        const name = `${safeFileBase(title, root)}.${ext}`;
        log.push(`save:${name}`);
        return save ? path.join(root, name) : null;
      },
      folder: async (n) => {
        log.push(`folder:${n}`);
        return folder ? fs.mkdtempSync(path.join(root, 'd-')) : null;
      },
      progress: (p) => progress.push(p),
    },
  }).catch((err) => ({ error: err }));
  return { result, log, progress, names: ((result && result.files) || []).map((f) => path.basename(f)) };
}

const CASES = {
  'فيديو واحد: بيسأل عن مكان الحفظ وبس': async () => {
    const { log, names, progress } = await job(list(video('رحلة: 1/2')));
    assert.deepStrictEqual(log, ['save:رحلة 1 2.mp4', 'رحلة 1 2.mp4:video1080']);
    assert.deepStrictEqual(names, ['رحلة 1 2.mp4']);
    assert.deepStrictEqual(progress.map((p) => [p.percent, p.index, p.total]), [[0, 0, 1], [50, 0, 1]]);
  },
  'رابط صوت بس بينحفظ MP3 مهما كانت الجودة': async () => {
    const { log } = await job(list(video('أغنية', { audioOnly: true })));
    assert.deepStrictEqual(log, ['save:أغنية.mp3', 'أغنية.mp3:audio']);
  },
  'قائمة: ولا فيديو بينزل بدون اختيار': async () => {
    const { result, log } = await job(list(video('أ'), video('ب')));
    assert.strictEqual(result, null);
    assert.deepStrictEqual(log, ['pick:2', 'previews-stop']);
  },
  'قائمة: اختيار واحد': async () => {
    const { log } = await job(list(video('أ'), video('ب')), { pick: [[1]] });
    assert.deepStrictEqual(log, ['pick:2', 'previews-stop', 'save:ب.mp4', 'ب.mp4:video1080']);
  },
  'قائمة جوّا قائمة: بتنعرض القائمة التانية للاختيار': async () => {
    const { log, names } = await job(list(video('Videos', { inside: list(video('أ'), video('ب'), video('ج')) }), video('Shorts')), { pick: [[0], [2]] });
    assert.deepStrictEqual(log.filter((l) => l.startsWith('pick')), ['pick:2', 'pick:3']);
    assert.deepStrictEqual(names, ['ج.mp4']);
  },
  'كذا فيديو: حجز واحد، مجلد واحد، وأسماء ما بتتكرر': async () => {
    const { log, names, progress } = await job(list(video('مقطع'), video('مقطع'), video('صوت', { audioOnly: true }), video('د')), { pick: [[0, 1, 2]] });
    assert.deepStrictEqual(log.slice(2, 4), ['reserve:3', 'folder:3']);
    assert.deepStrictEqual(names, ['مقطع.mp4', 'مقطع (2).mp4', 'صوت.mp3']);
    assert.deepStrictEqual(progress.filter((p) => p.percent % 1).map((p) => Math.round(p.percent)), [17, 33, 67, 83]);
    assert.ok(progress.every((p) => p.total === 3));
  },
  'فيديو فشل بالنص: الباقي بيكمّل والسبب بيبين': async () => {
    const { result, names } = await job(list(video('أ'), video('ب', { error: 'removed' }), video('ج', { inside: list(video('1'), video('2')) }), video('د')), { pick: [[0, 1, 2, 3]] });
    assert.deepStrictEqual(names, ['أ.mp4', 'د.mp4']);
    assert.deepStrictEqual(result.failed.map((f) => [f.title, f.error.code]), [['ب', 'removed'], ['ج', 'nested']]);
  },
  'مشكلة بتوقف الكل (إنترنت أو مساحة): ما بيكمّل عالفاضي': async () => {
    const { result, names } = await job(list(video('أ'), video('ب', { error: 'offline' }), video('ج')), { pick: [[0, 1, 2]] });
    assert.deepStrictEqual(names, ['أ.mp4']);
    assert.strictEqual(result.failed.length, 1);
    const none = await job(list(video('أ', { error: 'space' }), video('ب')), { pick: [[0, 1]] });
    assert.strictEqual(none.result.error.code, 'space');
  },
  'الإلغاء بالنص: اللي نزل بيضل والباقي بيوقف': async () => {
    const { result, names } = await job(list(video('أ'), video('ب'), video('ج')), {
      pick: [[0, 1, 2]],
      onDownload: (item, controller) => item.title === 'ب' && controller.abort(),
    });
    assert.ok(result.cancelled && !result.failed.length);
    assert.deepStrictEqual(names, ['أ.mp4']);
  },
  'إغلاق نافذة الحفظ أو المجلد، أو رصيد ما بيكفي: ما بينزل شي': async () => {
    const two = () => list(video('أ'), video('ب'));
    for (const [found, options] of [[list(video('أ')), { save: false }], [two(), { pick: [[0, 1]], folder: false }], [two(), { pick: [[0, 1]], reserve: false }]]) {
      const { result, log } = await job(found, options);
      assert.strictEqual(result, null);
      assert.ok(!log.some((l) => /^[أب]\./.test(l)));
    }
  },
};

(async () => {
  for (const [label, run] of Object.entries(CASES)) {
    await run();
    count += 1;
    console.log(`  OK  ${label}`);
  }
  console.log(`✅ خطوات التنزيل سليمة (${count})`);
})()
  .catch((err) => {
    console.error('❌', err);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
