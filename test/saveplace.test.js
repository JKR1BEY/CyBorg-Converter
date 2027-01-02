'use strict';

/* مكان حفظ الملفات المحوّلة على المحرّك الحقيقي، ونوافذ ويندوز وهمية — npm run test:saveplace */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const sharp = require('sharp');
const engine = require('../src/engine/index');
const { pdfPageCount } = require('../src/engine/pdf');
const { createSavePlace, normalizeSaveMode } = require('../src/saveplace');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-place-'));
const at = (...parts) => path.join(root, ...parts);
const folder = (name) => (fs.mkdirSync(at(name), { recursive: true }), at(name));
const list = (dir) => fs.readdirSync(dir).sort();

const prefs = { saveMode: 'same', lastSaveDir: '' };
let dialogs = [];
let answers = [];
let runs = 0;
const place = createSavePlace({
  convert: (...args) => {
    runs += 1;
    return engine.convert(...args);
  },
  pdfPageCount: async (file) => pdfPageCount(fs.readFileSync(file)),
  show: async (kind, options) => {
    dialogs.push({ kind, ...options });
    assert(answers.length, `نافذة ما كانت متوقعة: ${kind} ${options.message || options.title}`);
    return answers.shift();
  },
  prefs: () => prefs,
  remember: (dir) => (prefs.lastSaveDir = dir),
  fallbackDir: () => at('مستندات'),
  log: () => {},
});
const save = (filePath) => ({ canceled: false, filePath });
const pick = (dir) => ({ canceled: false, filePaths: [dir] });
const CANCEL = { canceled: true, filePaths: [] };
const ANOTHER = { response: 0 };
const NO = { response: 1 };

/** متل runJob: المكان، وبعده التحويل */
async function run(files, target, ...replies) {
  dialogs = [];
  answers = replies;
  runs = 0;
  const dest = await place.choose(files, target);
  const result = dest && (await place.convert(files, target, dest, {}));
  assert.strictEqual(answers.length, 0, 'ضل جواب ما انسأل عنه');
  return result;
}
const names = (result) => result.outputs.map((file) => path.basename(file));

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  OK  ${name}`);
}

(async () => {
  folder('مستندات');
  const src = folder('صور العائلة & 100%');
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#a33' } }).png().toBuffer();
  const make = (dir, name) => (fs.writeFileSync(path.join(dir, name), png), path.join(dir, name));
  const one = make(src, 'صورة (أ).png');
  const two = make(src, 'ب.png');

  await test('القيمة الافتراضية، والقيم الغريبة', () => {
    assert.deepStrictEqual([undefined, 'ask', 'same', 'x', null].map(normalizeSaveMode), ['same', 'ask', 'same', 'same', 'same']);
  });

  await test('جنب الأصلي: بدون سؤال، والتكرار (1) ثم (2)، والأصلي متل ما هو', async () => {
    assert.deepStrictEqual(names(await run([one], 'jpg')), ['صورة (أ).jpg']);
    assert.deepStrictEqual(names(await run([one], 'jpg')), ['صورة (أ) (1).jpg']);
    assert.deepStrictEqual(names(await run([one], 'jpg')), ['صورة (أ) (2).jpg']);
    assert.deepStrictEqual(names(await run([one], 'png')), ['صورة (أ) (1).png'], 'نفس صيغة الأصلي');
    assert(fs.readFileSync(one).equals(png) && !dialogs.length);
  });

  await test('جنب الأصلي: كل ملف بمجلده', async () => {
    const other = folder('مجلد تاني');
    const far = make(other, 'بعيد.png');
    const { outputs } = await run([two, far], 'jpg');
    assert.deepStrictEqual(outputs, [path.join(src, 'ب.jpg'), path.join(other, 'بعيد.jpg')]);
    // وأرشيفين من مكانين
    const zips = [(await run([two], 'zip')).outputs[0], (await run([far], 'zip')).outputs[0]];
    const opened = await run(zips, 'zip');
    assert.deepStrictEqual(opened.outputs, [path.join(src, 'ب'), path.join(other, 'بعيد')]);
  });

  prefs.saveMode = 'ask';
  const chosen = folder('مكاني');

  await test('اسألني: ملف واحد، والاسم المقترح فاضي، والمرة الجاية على آخر مكان', async () => {
    const r = await run([one], 'jpg', save(path.join(chosen, 'اسم جديد.png')));
    assert.deepStrictEqual(r.outputs, [path.join(chosen, 'اسم جديد.jpg')], 'الامتداد حسب الصيغة');
    assert.strictEqual(dialogs[0].defaultPath, path.join(src, 'صورة (أ) (3).jpg'));
    await run([two], 'jpg', CANCEL);
    assert.strictEqual(dialogs[0].defaultPath, path.join(chosen, 'ب.jpg'));
  });

  await test('اسألني: اسم موجود أو الأصلي نفسه ما بينكتب فوقهم', async () => {
    const old = fs.readFileSync(path.join(chosen, 'اسم جديد.jpg'));
    assert.deepStrictEqual(names(await run([two], 'jpg', save(path.join(chosen, 'اسم جديد.jpg')))), ['اسم جديد (1).jpg']);
    assert(fs.readFileSync(path.join(chosen, 'اسم جديد.jpg')).equals(old));
    assert.deepStrictEqual(names(await run([two], 'png', save(two))), ['ب (1).png']);
    assert(fs.readFileSync(two).equals(png));
  });

  await test('اسألني: كذا ملف = سؤال واحد عن المجلد', async () => {
    const many = folder('كتير');
    const r = await run([one, two], 'jpg', pick(many));
    assert.deepStrictEqual([r.outputs.length, list(many), dialogs.length, dialogs[0].kind], [2, ['ب.jpg', 'صورة (أ).jpg'], 1, 'open']);
    const merged = await run([one, two], 'pdf', save(path.join(many, 'الكل.pdf')));
    assert.deepStrictEqual([names(merged), dialogs[0].kind], [['الكل.pdf'], 'save'], 'ناتج واحد: اسم ومكان');
  });

  await test('اسألني: إلغاء = ولا تحويل ولا ملف', async () => {
    const before = list(src);
    assert.strictEqual(await run([one], 'jpg', CANCEL), null);
    assert.strictEqual(await run([one, two], 'jpg', CANCEL), null);
    assert.deepStrictEqual([runs, list(src)], [0, before]);
  });

  await test('آخر مكان انحذف: بترجع لمكان الأصلي', async () => {
    prefs.lastSaveDir = at('راح');
    await run([two], 'jpg', CANCEL);
    assert.strictEqual(path.dirname(dialogs[0].defaultPath), src);
  });

  prefs.saveMode = 'same';
  prefs.lastSaveDir = '';

  await test('مجلد الأصلي محمي: السبب، ومكان تاني، أو إلغاء بهدوء', async () => {
    const locked = folder('محمي');
    const file = make(locked, 'ص.png');
    const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    execFileSync('icacls', [locked, '/deny', `${user}:(OI)(CI)(WD,AD)`], { stdio: 'ignore' });
    try {
      assert.strictEqual(await run([file], 'jpg', NO), null);
      assert(dialogs[0].message.includes(locked) && /صلاحية/.test(dialogs[0].message), dialogs[0].message);
      assert.deepStrictEqual([runs, dialogs[0].buttons], [0, ['اختيار مكان تاني', 'إلغاء']]);
      assert.strictEqual(await run([file], 'jpg', ANOTHER, CANCEL), null);
      assert.strictEqual(path.dirname(dialogs[1].defaultPath), at('مستندات'), 'ما بتفتح على المكان الممنوع');
      const r = await run([file], 'jpg', ANOTHER, save(path.join(chosen, 'من محمي.jpg')));
      assert.deepStrictEqual(names(r), ['من محمي.jpg']);
      // مكان ممنوع من نافذة الاختيار كمان بيرجع يسأل
      prefs.saveMode = 'ask';
      const again = await run([file], 'jpg', save(path.join(locked, 'x.jpg')), ANOTHER, save(path.join(chosen, 'بعد المنع.jpg')));
      assert.deepStrictEqual(names(again), ['بعد المنع.jpg']);
      assert.deepStrictEqual(list(locked), ['ص.png']);
    } finally {
      prefs.saveMode = 'same';
      execFileSync('icacls', [locked, '/remove:d', user], { stdio: 'ignore' });
    }
  });

  await test('القرص امتلى بالنص: اللي انحفظ بيضل، والباقي بمكان تاني', async () => {
    const full = folder('مليان');
    const files = ['1.png', '2.png', '3.png'].map((name) => make(full, name));
    const real = fs.promises.writeFile;
    let room = 1; // محاكاة: بيوسع ملف واحد
    fs.promises.writeFile = async (target, ...rest) => {
      if (String(target).startsWith(full + path.sep) && (room -= 1) < 0) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      return real(target, ...rest);
    };
    try {
      const spare = folder('فاضي');
      const r = await run(files, 'jpg', ANOTHER, pick(spare));
      assert(/ما في مساحة كافية على القرص [A-Z]:/.test(dialogs[0].message), dialogs[0].message);
      assert.deepStrictEqual([list(spare), r.outputs.length, r.errors, runs], [['2.jpg', '3.jpg'], 3, [], 2]);
      room = 1;
      const stopped = await run(files, 'jpg', NO);
      assert.deepStrictEqual([stopped.declined, stopped.outputs.length, stopped.errors.length], [true, 1, 2]);
    } finally {
      fs.promises.writeFile = real;
    }
  });

  await test('ملف تالف مش مشكلة مكان: خطأ عادي بدون سؤال', async () => {
    const bad = at('تالف.png');
    fs.writeFileSync(bad, 'مش صورة');
    const r = await run([bad, two], 'jpg');
    assert.deepStrictEqual([r.errors.length, r.outputs.length, r.declined], [1, 1, undefined]);
  });

  await test('إلغاء التحويل بعد تغيير المكان: اللي خلص محسوب', async () => {
    let round = 0;
    const fake = createSavePlace({
      convert: async (files) => {
        round += 1;
        if (round === 1) return { outputs: ['a'], errors: files.slice(1).map((file) => ({ file, message: 'x', place: 'full' })) };
        throw Object.assign(new Error('x'), { cancelled: true, outputs: ['b'], completed: 1 });
      },
      show: async (kind) => (kind === 'message' ? ANOTHER : pick(chosen)),
      prefs: () => prefs, remember: () => {}, fallbackDir: () => root, log: () => {},
    });
    const asked = [];
    const err = await fake.convert([one, two, one], 'jpg', {}, {}, (open) => asked.push(open)).catch((e) => e);
    assert.deepStrictEqual([err.outputs, err.completed, asked], [['a', 'b'], 2, [true, false]]);
  });

  console.log(`✅ مكان الحفظ سليم (${passed})`);
})()
  .catch((err) => {
    console.error('❌', err);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
