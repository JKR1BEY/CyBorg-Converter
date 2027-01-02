'use strict';

/* أمان التحويل: ما منكتب فوق ملف ظهر بالنص، وما منترك شي برّا الأرشيف بصمت، والرسائل مفهومة — npm run test:convertsafety */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const JSZip = require('jszip');
const sharp = require('sharp');
const { convert } = require('../src/engine');
const P = require('../src/paths');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-safety-'));
console.error = () => {}; // سجل الأخطاء المتوقعة
const ARABIC = /[\u0600-\u06FF]/;
let n = 0;
const fresh = () => {
  const dir = path.join(root, `حالة ${(n += 1)}`);
  fs.mkdirSync(dir);
  return dir;
};
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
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

/** صورة 24 بت بدون ضغط، متل اللي بيحفظها الرسّام */
function bmp(width, height, [r, g, b]) {
  const row = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * height);
  out.write('BM');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(row * height, 34);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) out.set([b, g, r], 54 + y * row + x * 3);
  return out;
}

const MINE = 'ملف المستخدم';
/** التحويل شغّال، والمستخدم بيعمل ملف بنفس اسم الناتج */
async function raceWith(files, target, victim) {
  let made = false;
  const res = await convert(files, target, {
    onProgress: ({ percent }) => {
      if (made || percent === undefined) return; // أول نسبة بتيجي بعد ما ينحجز الاسم
      made = true;
      fs.writeFileSync(victim, MINE);
    },
  });
  assert(made, 'ما انعمل الملف خلال التحويل');
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), MINE, 'انمسح ملف المستخدم');
  assert.deepStrictEqual(res.errors, []);
  assert.strictEqual(res.outputs.length, 1);
  assert.notStrictEqual(res.outputs[0].toLowerCase(), victim.toLowerCase());
  assert(fs.statSync(res.outputs[0]).size > 20, 'الناتج فاضي');
  assert.strictEqual(path.extname(res.outputs[0]), path.extname(victim));
  assert.deepStrictEqual(fs.readdirSync(path.dirname(victim)).filter((f) => f.startsWith('.fctmp')), []);
}

(async () => {
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#3060c0' } }).png().toBuffer();

  await test('ملف ظهر بنفس الاسم خلال التحويل ما بينكتب فوقه', async () => {
    const dir = fresh();
    const wav = path.join(dir, 'صوت.wav');
    execFileSync(require('ffmpeg-static'), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=90', wav]);
    await raceWith([wav], 'mp3', path.join(dir, 'صوت.mp3'));
    await raceWith([write(path.join(dir, 'مجلد', 'a.txt'), 'hello').replace(/[\\/]a\.txt$/, '')], 'zip', path.join(dir, 'مجلد.zip'));
  });

  await test('الحفظ بدون استبدال: اسم جديد، ولا مكان محجوز فاضي إذا فشل', async () => {
    const dir = fresh();
    const taken = write(path.join(dir, 'x.txt'), MINE);
    assert.strictEqual(path.basename(await P.writeFileAtomic(taken, 'جديد', { keepExisting: true })), 'x (1).txt');
    const tmp = write(path.join(dir, 'tmp.bin'), 'ناتج');
    assert.strictEqual(path.basename(await P.finalizeTempFile(tmp, taken, { keepExisting: true })), 'x (2).txt');
    assert.strictEqual(fs.readFileSync(taken, 'utf8'), MINE);
    await assert.rejects(P.finalizeTempFile(path.join(dir, 'مش موجود.bin'), path.join(dir, 'y.txt'), { keepExisting: true }));
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['x (1).txt', 'x (2).txt', 'x.txt']);
    // بدون الخيار بيضل الاستبدال (المستخدم وافق بنافذة الحفظ)
    await P.writeFileAtomic(taken, 'استبدال');
    assert.strictEqual(fs.readFileSync(taken, 'utf8'), 'استبدال');
  });

  await test('ZIP: اختصارات المجلدات بتدخل بمحتواها، والحلقة والرابط المكسور ما بيوقّفوه', async () => {
    const dir = fresh();
    const src = path.join(dir, 'مشروع');
    write(path.join(src, 'عادي.txt'), 'a');
    write(path.join(dir, 'برّا', 'داخل.txt'), 'محتوى الرابط');
    fs.symlinkSync(path.join(dir, 'برّا'), path.join(src, 'رابط'), 'junction');
    fs.symlinkSync(src, path.join(src, 'حلقة'), 'junction');
    const gone = path.join(dir, 'رح ينحذف');
    fs.mkdirSync(gone);
    fs.symlinkSync(gone, path.join(src, 'مكسور'), 'junction');
    fs.rmdirSync(gone);
    const { outputs, errors } = await convert([src], 'zip');
    assert.deepStrictEqual(errors, []);
    const zip = await JSZip.loadAsync(fs.readFileSync(outputs[0]));
    const names = Object.keys(zip.files);
    assert.strictEqual(await zip.file('مشروع/رابط/داخل.txt').async('string'), 'محتوى الرابط');
    assert(names.includes('مشروع/عادي.txt'), names.join());
    assert(!names.some((name) => name.startsWith('مشروع/حلقة/عادي')), names.join());
  });

  await test('BMP بيتحوّل لكل الصيغ', async () => {
    const dir = fresh();
    const file = write(path.join(dir, 'رسمة.bmp'), bmp(33, 21, [200, 40, 90]));
    for (const target of ['png', 'jpg', 'pdf', 'docx']) {
      const { outputs, errors } = await convert([file], target);
      assert.deepStrictEqual(errors, [], target);
      assert(fs.statSync(outputs[0]).size > 100, target);
    }
    const { data, info } = await sharp(path.join(dir, 'رسمة.png')).raw().toBuffer({ resolveWithObject: true });
    assert.deepStrictEqual([info.width, info.height, ...data.subarray(0, 3)], [33, 21, 200, 40, 90]);
    const broken = write(path.join(dir, 'تالف.bmp'), 'BM خربان');
    assert.match((await convert([broken], 'png')).errors[0].message, /تالف أو غير مدعوم/);
  });

  await test('كل رسائل الفشل عربية وبلا تفاصيل تقنية', async () => {
    const dir = fresh();
    const files = {};
    for (const ext of ['png', 'jpg', 'webp', 'gif', 'tif', 'bmp', 'pdf', 'docx', 'mp3', 'wav', 'mp4', 'zip', 'rar']) {
      files[`تالف.${ext}`] = Buffer.from('هاد مش ملف صحيح أبداً '.repeat(40));
      files[`فاضي.${ext}`] = Buffer.alloc(0);
      files[`مقطوع.${ext}`] = { png: png.subarray(0, 60), jpg: Buffer.from('ffd8ffe000104a464946000101', 'hex'), pdf: Buffer.from('%PDF-1.7\n1 0 obj\n<<') }[ext];
    }
    const bad = [];
    for (const [name, data] of Object.entries(files)) {
      if (!data) continue;
      const file = write(path.join(dir, name), data);
      const targets = /\.(zip|rar)$/.test(name) ? ['zip'] : /\.(mp3|wav|mp4)$/.test(name) ? ['mp3', 'wav'] : ['png', 'jpg', 'pdf', 'docx'];
      for (const target of targets) {
        if (name.endsWith(`.${target}`) || (target === 'pdf' && name.endsWith('.docx'))) continue;
        let messages;
        try {
          messages = (await convert([file], target)).errors.map((e) => e.message);
        } catch (err) {
          messages = [err.message];
        }
        for (const m of messages) if (!ARABIC.test(m) || /buffer|Invalid|EBUSY|Error/i.test(m)) bad.push(`${name} → ${target}: ${m}`);
      }
    }
    assert.deepStrictEqual(bad, []);
  });

  await test('أدوات ويندوز بمسارها الكامل: برنامج مزوّر بنفس الاسم بمجلد العمل ما بيشتغل', async () => {
    for (const tool of ['powershell.exe', 'reg.exe', 'taskkill.exe']) {
      assert(path.isAbsolute(P.systemTool(tool)) && fs.existsSync(P.systemTool(tool)), tool);
    }
    const bare = [];
    const scan = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) scan(file);
        else if (/\.(js|ps1)$/.test(file) && /(?:spawn|execFile|FilePath)(?:Impl)?\(?\s*['"](?:powershell|reg|taskkill|cmd)\b/.test(fs.readFileSync(file, 'utf8'))) bare.push(entry.name);
      }
    };
    scan(path.join(__dirname, '..', 'src'));
    assert.deepStrictEqual(bare, []);
  });

  await test('ملف مفتوح ببرنامج تاني: رسالة واضحة بكل الأنواع', async () => {
    const dir = fresh();
    const file = write(path.join(dir, 'مقفول.png'), png);
    const text = write(path.join(dir, 'مقفول.txt'), 'x');
    const script = "$f = $args | ForEach-Object { [IO.File]::Open($_, 'Open', 'Read', 'None') }; 'ready'; Start-Sleep 60";
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `& { ${script} } '${file}' '${text}'`], { windowsHide: true });
    try {
      await new Promise((resolve) => holder.stdout.once('data', resolve));
      for (const [input, target] of [[file, 'jpg'], [file, 'pdf'], [file, 'docx'], [file, 'zip'], [text, 'zip']]) {
        const message = await convert([input], target).then((r) => r.errors[0].message, (err) => err.message);
        assert.match(message, /مفتوح ببرنامج تاني/, `${path.basename(input)} → ${target}`);
      }
    } finally {
      holder.kill();
    }
  });

  await test('ملف ما بينفتح قبل ما تبدأ قراءته: بيرجع خطأ وما بيوقّع محرّك التحويل', async () => {
    const { fileChunks } = require('../src/engine/zipwriter');
    const chunks = fileChunks(path.join(fresh(), 'مش موجود.txt'));
    await new Promise((resolve) => setTimeout(resolve, 100)); // كتابة ترويسة الملف بالأرشيف ممكن تاخد وقت
    await assert.rejects(async () => { for await (const chunk of chunks) assert(chunk); }, { code: 'ENOENT' });
  });

  await new Promise((resolve) => setTimeout(resolve, 200));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
})();
