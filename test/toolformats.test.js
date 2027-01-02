'use strict';

/* صيغ بدها أداة من برّا (HEIC و DNG و RAR): مخفية بدون أداتها، والاختيار المحفوظ ما بيضيع — npm run test:toolformats */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
delete process.env.CONVERTER_TOOL_FORMATS;
const { createToolFormats, canEncode } = require('../src/toolformats');
const { optionsFor, ORDER } = require('../src/engine/formats');
const { mergeWheelOrder, mergeWheelFormats, effectiveWheelFormats, wheelTargetsFor, filterMenuTargets } = require('../src/wheelsettings');

const HIDDEN = ['heic', 'dng', 'rar'];
const SHOWN = ORDER.filter((id) => !HIDDEN.includes(id));
const ids = (items) => items.map((i) => i.id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** برنامج صغير باسم magick.exe: بينسخ الملف اللي جنبه باسم الصيغة (heic.bin) للناتج، أو بيفشل */
function fakeTool(dir, name) {
  const source = path.join(dir, 'tool.cs');
  fs.writeFileSync(source, `using System; using System.IO;
class T { static int Main(string[] a) {
  string o = Array.IndexOf(a, "-o") >= 0 ? a[Array.IndexOf(a, "-o") + 1] : a[a.Length - 1];
  string s = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Path.GetExtension(o).Substring(1) + ".bin");
  if (!File.Exists(s)) return 1; File.Copy(s, o, true); return 0; } }`);
  const exe = path.join(dir, name);
  execFileSync(path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['-nologo', `-out:${exe}`, source], { windowsHide: true });
  return exe;
}

const HEIC = Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1');
const DNG = Buffer.from('II*\0\x08\0\0\0\x01\0\x12\xc6\x01\0\x04\0\0\0\x01\x04\0\0', 'latin1');
const PNG = Buffer.from('\x89PNG\r\n\x1a\n-------------', 'latin1');

const CASES = {
  async 'بدون أي أداة: التلاتة مخفيين قبل الفحص وبعده'() {
    const changes = [];
    const t = createToolFormats({ find: async () => null, findRar: async () => null, onChange: (c) => changes.push(c) });
    assert.deepStrictEqual(t.hidden(), HIDDEN);
    await t.refresh();
    assert.deepStrictEqual(t.hidden(), HIDDEN);
    assert.deepStrictEqual(changes, []);
  },
  async 'كل صيغة بتطلع مع أداتها، وبترجع تختفي لما تنشال'() {
    let rar = null;
    let magick = null;
    const t = createToolFormats({
      findRar: async () => rar,
      find: async (name) => (name === 'magick.exe' ? magick : null),
      encode: async (_exe, format) => format === 'heic',
    });
    rar = 'C:\\x\\Rar.exe';
    await t.refresh();
    assert.deepStrictEqual(t.hidden(), ['heic', 'dng']);
    magick = 'C:\\x\\magick.exe';
    await t.refresh();
    assert.deepStrictEqual(t.hidden(), ['dng'], 'ImageMagick ما بيكتب DNG = بتضل مخفية');
    rar = null;
    await t.refresh();
    assert.deepStrictEqual(t.hidden(), ['dng', 'rar']);
  },
  async 'heif-enc لحاله بيكفي لـ HEIC، وتجربة الأداة مرة وحدة'() {
    let tries = 0;
    const t = createToolFormats({
      findRar: async () => null,
      find: async (name) => (name === 'heif-enc.exe' ? 'C:\\x\\heif-enc.exe' : null),
      encode: async () => Boolean((tries += 1)),
    });
    await Promise.all([t.refresh(), t.refresh()]);
    await t.refresh();
    assert.deepStrictEqual([t.hidden(), tries], [['dng', 'rar'], 1]);
  },
  async 'خطأ بالفحص: الصيغة مخفية والباقي شغّال'() {
    const t = createToolFormats({ findRar: async () => 'C:\\x\\Rar.exe', find: async () => { throw new Error('x'); } });
    await t.refresh();
    assert.deepStrictEqual(t.hidden(), ['heic', 'dng']);
  },
  async 'الفحص بالخلفية مرة بالدقيقة'() {
    let runs = 0;
    const t = createToolFormats({ find: async () => null, findRar: async () => { runs += 1; return null; } });
    t.refreshIfOld();
    await sleep(20);
    t.refreshIfOld();
    await sleep(20);
    assert.strictEqual(runs, 1);
  },
  async 'أداة حقيقية من الـ PATH: منصدّق الناتج مش وجودها'() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-tools-'));
    const before = process.env.PATH;
    try {
      const exe = fakeTool(dir, 'magick.exe');
      assert.strictEqual(await canEncode(exe, 'heic'), false, 'فشلت');
      fs.writeFileSync(path.join(dir, 'heic.bin'), PNG);
      fs.writeFileSync(path.join(dir, 'dng.bin'), PNG);
      assert.deepStrictEqual([await canEncode(exe, 'heic'), await canEncode(exe, 'dng')], [false, false], 'PNG باسم تاني');
      fs.writeFileSync(path.join(dir, 'heic.bin'), HEIC);
      fs.writeFileSync(path.join(dir, 'dng.bin'), DNG);
      process.env.PATH = `relative;"${dir}"`;
      const t = createToolFormats({ findRar: async () => null });
      await t.refresh();
      assert.deepStrictEqual(t.hidden(), ['rar']);
      assert.strictEqual(await canEncode(path.join(dir, 'مش موجود.exe'), 'heic'), false);
    } finally {
      process.env.PATH = before;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  async 'الدولاب والقائمة بدون المخفيين، وما بيضلوا فاضيين'() {
    assert.deepStrictEqual(ids(wheelTargetsFor(null, null, HIDDEN)), SHOWN);
    assert.deepStrictEqual(effectiveWheelFormats(['rar', 'png'], null, HIDDEN), ['png']);
    assert.deepStrictEqual(effectiveWheelFormats(['rar'], null, HIDDEN), SHOWN, 'كل المختار مخفي = الباقي كله');
    for (const file of ['a.png', 'a.heic', 'a.pdf', 'a.docx', 'a.mp4', 'a.mp3', 'a.zip', 'a.rar', 'a.xyz']) {
      for (const value of [null, ['rar'], ['heic', 'dng'], ['zip']]) {
        const menu = ids(filterMenuTargets(optionsFor([file]), value, null, HIDDEN));
        assert(menu.length && !menu.some((id) => HIDDEN.includes(id)), `${file}: ${menu}`);
      }
    }
    assert.deepStrictEqual(ids(filterMenuTargets(optionsFor(['a.rar']), null, null, HIDDEN)), ['zip'], 'فك RAR بيضل عن طريق ZIP');
  },
  async 'الحفظ والترتيب: المخفي بيضل مكانه ومختار متل ما كان'() {
    const saved = ['rar', 'pdf', 'heic', 'png', 'docx', 'jpg', 'dng', 'mp3', 'wav', 'zip'];
    const shown = ['zip', 'png', 'pdf', 'docx', 'jpg', 'mp3', 'wav'];
    const order = mergeWheelOrder(shown, saved);
    assert.deepStrictEqual(order, ['rar', 'zip', 'heic', 'png', 'pdf', 'docx', 'dng', 'jpg', 'mp3', 'wav']);
    assert.deepStrictEqual(mergeWheelOrder([...ORDER].reverse(), saved), [...ORDER].reverse(), 'كل الصيغ ظاهرة = الترتيب الجديد متل ما هو');
    assert.deepStrictEqual(mergeWheelOrder(undefined, saved), saved);
    assert.deepStrictEqual(mergeWheelOrder(['png', 'png', 'x'], null), ORDER, 'تكرار ومعرّف غلط');
    assert.deepStrictEqual(mergeWheelFormats(['png'], shown, ['rar', 'pdf'], order), ['rar', 'png'], 'dng و heic كانوا مقفلين');
    assert.deepStrictEqual(mergeWheelFormats(['png'], shown, null, order), ['rar', 'heic', 'png', 'dng'], 'null = الكل كان مختار');
    assert.deepStrictEqual(mergeWheelFormats(['png'], ORDER, ['rar', 'png'], order), ['png'], 'ظاهر وانشال = انشال');
  },
};

(async () => {
  for (const [name, run] of Object.entries(CASES)) {
    try {
      await run();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      process.exitCode = 1;
      console.log(`  ✗ ${name}\n${e && e.stack}`);
    }
  }
})();
