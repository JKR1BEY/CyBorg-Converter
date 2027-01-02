'use strict';

/* «فتح الملف» و«فتح المجلد»: الملف موجود، منقول، ومجلده محذوف، وعلى أي قرص — npm run test:opener */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOpener, GONE, FAILED } = require('../src/opener');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-opener-'));
const roots = [temp];
// قرص غير قرص المجلد المؤقت، إذا موجود وبيقبل الكتابة
const other = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).find((root) => {
  if (root[0] === path.parse(temp).root[0].toUpperCase()) return false;
  try {
    roots[1] = fs.mkdtempSync(path.join(root, 'converter-opener-'));
    return true;
  } catch (_) {
    return false;
  }
});

let calls = [];
let errors = [];
let logged = [];
let answer = '';
const open = createOpener({
  shell: {
    showItemInFolder: (target) => calls.push(`select ${target}`),
    openPath: async (target) => {
      calls.push(`open ${target}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  },
  report: (context, err, extra) => errors.push({ context, message: err.message, ...extra }),
  diag: (event, info) => logged.push({ event, ...info }),
});
async function run(action, target) {
  calls = [];
  errors = [];
  logged = [];
  return { message: await open(action, target), calls, errors, logged };
}

(async () => {
  const names = ['فيديو العائلة.mp4', 'my video (1) & 100% #1 ^ \'q\' %TEMP%.mp4', `${'اسم طويل '.repeat(20)}.mp4`];
  for (const root of roots) {
    const dir = path.join(root, 'مجلد فيه مسافات & رموز');
    fs.mkdirSync(dir);
    for (const name of names) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, 'x');
      let r = await run('folder', file.replace(/\\/g, '/')); // المسار بيوصل لويندوز كامل وبـ \
      assert.deepStrictEqual([r.message, r.calls, r.errors], ['', [`select ${file}`], []]);
      assert.deepStrictEqual(r.logged, [{ event: 'open-folder', path: file, found: 'file' }]);
      r = await run('file', file);
      assert.deepStrictEqual([r.message, r.calls], ['', [`open ${file}`]]);

      fs.rmSync(file);
      r = await run('folder', file);
      assert.deepStrictEqual([r.message, r.calls], ['', [`open ${dir}`]], 'الملف انحذف: المجلد نفسه');
      r = await run('file', file);
      assert.deepStrictEqual([r.message, r.calls], [GONE, []]);
    }
    fs.rmSync(dir, { recursive: true });
    for (const action of ['folder', 'file']) {
      const r = await run(action, path.join(dir, names[0]));
      assert.deepStrictEqual([r.message, r.calls, r.logged[0].found], ['الملف لم يعد موجودًا', [], 'nothing'], 'المجلد انحذف');
    }
  }

  // ناتج فك الأرشيف مجلد: بينفتح هو نفسه
  const extracted = path.join(temp, 'أرشيف');
  fs.mkdirSync(extracted);
  assert.deepStrictEqual((await run('folder', extracted)).calls, [`open ${extracted}`]);

  // ويندوز ما قدر يفتحه: رسالة للمستخدم والسبب بالسجل
  const file = path.join(temp, 'x.mp4');
  fs.writeFileSync(file, 'x');
  for (const problem of ['No application is associated', new Error('boom')]) {
    answer = problem;
    const r = await run('file', file);
    assert.strictEqual(r.message, FAILED);
    assert.deepStrictEqual(r.errors, [{ context: 'open-file', message: problem.message || problem, path: file }]);
  }
  for (const bad of ['', null, undefined]) assert.strictEqual((await run('folder', bad)).message, GONE);

  console.log(`✅ أزرار الفتح سليمة${other ? ` (وعلى ${other})` : ' — ما في قرص تاني، فما انفحص'}`);
})()
  .catch((err) => {
    console.error('❌', err);
    process.exitCode = 1;
  })
  .finally(() => roots.forEach((root) => fs.rmSync(root, { recursive: true, force: true })));
