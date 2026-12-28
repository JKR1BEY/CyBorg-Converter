'use strict';

/* ZIP على القرص مباشرة: توافق، ZIP64، تلف، إلغاء — npm run test:zip */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const JSZip = require('jszip');
const { zipPaths } = require('../src/engine/zip');
const { extractZipTo } = require('../src/engine/extract');
const { ZipWriter } = require('../src/engine/zipwriter');
const { ZipReader } = require('../src/engine/zipreader');
const { convert } = require('../src/engine');
const { getFfmpeg } = require('../src/engine/media');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-zip-'));
const at = (...p) => path.join(root, ...p);
let n = 0;
const fresh = () => {
  const dir = at(`out${(n += 1)}`);
  fs.mkdirSync(dir);
  return dir;
};

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (e) {
    process.exitCode = 1;
    console.log(`  ✗ ${name}\n${e && e.stack}`);
  }
}

(async () => {
  const src = at('مجلد تجربة');
  fs.mkdirSync(path.join(src, 'فاضي'), { recursive: true });
  fs.mkdirSync(path.join(src, 'sub'));
  fs.writeFileSync(path.join(src, 'نص.txt'), 'hello '.repeat(5000));
  fs.writeFileSync(path.join(src, 'empty.txt'), '');
  fs.writeFileSync(path.join(src, 'sub', 'photo.jpg'), Buffer.alloc(3 * 1024 * 1024, 7));
  const when = new Date(2024, 4, 6, 12, 30, 20);
  fs.utimesSync(path.join(src, 'نص.txt'), when, when);
  const zip = at('a.zip');

  await test('ضغط وفك: المحتوى والمجلد الفاضي والوقت المحلي', async () => {
    const percents = [];
    const res = await zipPaths([src], zip, { onFile: (_n, _c, p) => percents.push(p) });
    assert.strictEqual(res.files, 3);
    assert.strictEqual(res.bytes, fs.statSync(zip).size);
    assert(percents.every((p, i) => i === 0 || p >= percents[i - 1]) && percents.at(-1) >= 90, 'التقدّم');
    const out = fresh();
    await extractZipTo(zip, out);
    const base = path.join(out, 'مجلد تجربة');
    assert.deepStrictEqual(fs.readFileSync(path.join(base, 'نص.txt')), fs.readFileSync(path.join(src, 'نص.txt')));
    assert.strictEqual(fs.statSync(path.join(base, 'empty.txt')).size, 0);
    assert.strictEqual(fs.statSync(path.join(base, 'sub', 'photo.jpg')).size, 3 * 1024 * 1024);
    assert(fs.statSync(path.join(base, 'فاضي')).isDirectory());
    assert(!fs.readdirSync(base).some((f) => f.startsWith('.fctmp')));
    const raw = fs.readFileSync(zip);
    const name = raw.indexOf(Buffer.from('نص.txt'));
    const header = raw.lastIndexOf(Buffer.from([0x50, 0x4b, 3, 4]), name);
    assert.strictEqual(raw.readUInt16LE(header + 10) >> 11, 12, 'الساعة لازم تكون محلية');
  });

  await test('أدوات تانية بتفتح الناتج (JSZip و tar تبع ويندوز و Expand-Archive)', async () => {
    const js = await JSZip.loadAsync(fs.readFileSync(zip), { checkCRC32: true });
    assert(js.files['مجلد تجربة/فاضي/'].dir);
    // tar تبع ويندوز ما بيقرأ الأسماء العربية من أي ZIP، فمنجرّبه بأسماء إنكليزية
    const ascii = at('ascii');
    fs.mkdirSync(path.join(ascii, 'sub'), { recursive: true });
    fs.copyFileSync(path.join(src, 'sub', 'photo.jpg'), path.join(ascii, 'sub', 'photo.jpg'));
    fs.writeFileSync(path.join(ascii, 'a.txt'), 'hello '.repeat(5000));
    await zipPaths([ascii], at('ascii.zip'));
    const out = fresh();
    execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', at('ascii.zip'), '-C', out]);
    assert.strictEqual(fs.statSync(path.join(out, 'ascii', 'sub', 'photo.jpg')).size, 3 * 1024 * 1024);
    assert.strictEqual(fs.readFileSync(path.join(out, 'ascii', 'a.txt'), 'utf8').length, 30000);
    const out2 = fresh();
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${out2}'`], { windowsHide: true });
    assert.strictEqual(fs.readFileSync(path.join(out2, 'مجلد تجربة', 'نص.txt'), 'utf8').length, 30000);
  });

  await test('ZIP64: رؤوس كبيرة وأكتر من 65535 ملف', async () => {
    const file = at('z64.zip');
    const writer = await ZipWriter.create(file, { zip64From: 0 });
    await writer.addStream('a.txt', [Buffer.from('abc')], { store: true });
    await writer.addStream('b.txt', [Buffer.from('b'.repeat(1000))], {});
    await writer.finish();
    const out = fresh();
    execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', file, '-C', out]);
    assert.strictEqual(fs.readFileSync(path.join(out, 'b.txt'), 'utf8').length, 1000);
    const out2 = fresh();
    await extractZipTo(file, out2);
    assert.strictEqual(fs.readFileSync(path.join(out2, 'a.txt'), 'utf8'), 'abc');

    const many = at('many.zip');
    const w2 = await ZipWriter.create(many);
    for (let i = 0; i < 65600; i += 1) await w2.addDirectory(`d${i}`);
    await w2.finish();
    const reader = await ZipReader.open(many);
    assert.strictEqual(reader.entries.length, 65600);
    await reader.close();
  });

  await test('أرشيف من برنامج تاني (JSZip) وأرشيف قبله بيانات زيادة', async () => {
    const js = new JSZip();
    js.file('مجلد/ملف.txt', 'محتوى');
    js.file('../../evil.txt', 'x');
    const buf = await js.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', streamFiles: true });
    for (const data of [buf, Buffer.concat([Buffer.alloc(777, 1), buf])]) {
      fs.writeFileSync(at('js.zip'), data);
      const out = fresh();
      await extractZipTo(at('js.zip'), out);
      assert.strictEqual(fs.readFileSync(path.join(out, 'مجلد', 'ملف.txt'), 'utf8'), 'محتوى');
      assert(fs.existsSync(path.join(out, 'evil.txt')), 'الملف لازم يضل جوّا مجلد الفك');
    }
  });

  await test('تالف / مقصوص / محمي / مفخخ = رسالة واضحة', async () => {
    const js = new JSZip();
    js.file('a.txt', 'SOME-DATA '.repeat(500));
    const good = await js.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const cd = good.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
    const change = (fn) => {
      const b = Buffer.from(good);
      fn(b);
      return b;
    };
    const cases = {
      'مضغوط تالف': change((b) => { b[45] ^= 0xff; }),
      'CRC غلط': change((b) => { b[cd + 16] ^= 0xff; }),
      'حجم معلن أصغر من الحقيقي': change((b) => b.writeUInt32LE(10, cd + 24)),
      'مقصوص': good.subarray(0, good.length - 30),
      'مش ZIP': Buffer.from('not a zip'),
      'فاضي': Buffer.alloc(0),
      'فهرس برّا الملف': change((b) => b.writeUInt32LE(0x7fffffff, b.length - 6)),
      'كلمة سر': change((b) => { b[cd + 8] |= 1; }),
      'أكبر من القرص': change((b) => b.writeUInt32LE(0xfffffff0, cd + 24)),
    };
    for (const [name, data] of Object.entries(cases)) {
      fs.writeFileSync(at('bad.zip'), data);
      const { outputs, errors } = await convert([at('bad.zip')], 'zip', { outDir: at('bad-out') });
      assert(!outputs.length && errors.length === 1, name);
      assert(/ZIP|مساحة/.test(errors[0].message), `${name}: ${errors[0].message}`);
      if (name === 'كلمة سر') assert(/كلمة سر/.test(errors[0].message));
    }
    assert.deepStrictEqual(fs.readdirSync(at('bad-out')), [], 'ما لازم يضل شي بعد الفشل');
  });

  await test('الحفظ جوّا المجلد المضغوط نفسه ما بيضغط الناتج', async () => {
    const res = await zipPaths([src], path.join(src, 'self.zip'));
    assert.strictEqual(res.files, 3);
    fs.unlinkSync(path.join(src, 'self.zip'));
  });

  await test('الإلغاء: ضغط وفك وصوت، بدون بقايا', async () => {
    const big = at('big.bin');
    fs.writeFileSync(big, require('crypto').randomBytes(60 * 1024 * 1024));
    const cancelDuring = async (files, target, opts, expectNoOutput) => {
      const abort = new AbortController();
      let started = 0;
      await assert.rejects(
        convert(files, target, {
          ...opts,
          signal: abort.signal,
          onProgress: (p) => {
            if (p.percent > 5 && !started) {
              started = Date.now();
              abort.abort();
            }
          },
        }),
        (err) => err.cancelled === true && Array.isArray(err.outputs)
      );
      assert(Date.now() - started < 3000, 'الإلغاء بطيء');
      assert.deepStrictEqual(fs.readdirSync(expectNoOutput), [], 'ضل بقايا');
    };
    const o1 = fresh();
    await cancelDuring([big], 'zip', { outPath: path.join(o1, 'x.zip') }, o1);
    await zipPaths([big], at('big.zip'));
    const o2 = fresh();
    await cancelDuring([at('big.zip')], 'zip', { outDir: o2 }, o2);

    const media = at('long.wav');
    execFileSync(getFfmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1800', media]);
    const o3 = fresh();
    await cancelDuring([media], 'mp3', { outPath: path.join(o3, 'x.mp3') }, o3);
  });

  await test('الإلغاء بعد أول ملف: بينحسب اللي خلص بس', async () => {
    const make = (name) => {
      const file = at(name);
      execFileSync(getFfmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${name === 'a.wav' ? 1 : 1800}`, file]);
      return file;
    };
    const abort = new AbortController();
    await assert.rejects(
      convert([make('a.wav'), make('b.wav')], 'mp3', {
        outDir: fresh(),
        signal: abort.signal,
        onProgress: (p) => {
          if (p.done === 1) abort.abort();
        },
      }),
      (err) => err.cancelled === true && err.completed === 1 && err.outputs.length === 1
    );
  });

  fs.rmSync(root, { recursive: true, force: true });
  console.log(process.exitCode ? '❌ فشل' : '✅ ZIP سليم');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
