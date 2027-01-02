'use strict';

/* الحفظ على كل الأقراص والمجلدات: تنزيل حقيقي (سيرفر محلي) وتحويل — npm run test:save */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { DownloadSession, saveErrorMessage } = require('../src/download');
const { convert } = require('../src/engine');
const { NetGuard } = require('../src/netguard');
const P = require('../src/paths');
const { BUNDLED_EXE } = require('../src/ytdlp');

const stamp = `fc-save-${process.pid}-${Date.now().toString(36)}`;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-save-'));
const cleanup = [temp];

/** قرص ثابت غير قرص المجلد المؤقت وبيقبل الكتابة */
function otherDrive() {
  for (const letter of 'DEFHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    if (path.parse(temp).root.toUpperCase() === root) continue;
    try {
      const probe = path.join(root, `${stamp}.probe`);
      fs.writeFileSync(probe, '');
      fs.unlinkSync(probe);
      return root;
    } catch (_) {
      /* قرص تاني */
    }
  }
  return '';
}

async function test(name, fn) {
  try {
    await fn();
    console.log(`  OK  ${name}`);
  } catch (err) {
    process.exitCode = 1;
    console.log(`  FAIL ${name}\n${err && err.stack}`);
  }
}

const leftovers = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('.fctmp'));

(async () => {
  const video = path.join(temp, 'src.mp4');
  execFileSync(require('ffmpeg-static'), ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=160x120:rate=10', '-pix_fmt', 'yuv420p', video]);
  const image = path.join(temp, 'img.png');
  await require('sharp')({ create: { width: 20, height: 20, channels: 3, background: 'red' } }).png().toFile(image);
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(video).size });
    fs.createReadStream(video).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const host = `127.0.0.1:${server.address().port}`;
  const tools = { exe: BUNDLED_EXE, version: 'test', update: async () => false, older: () => false, broken: () => false, worked() {} };
  const session = await new DownloadSession({ guard: new NetGuard({ allow: [host] }), tools, tempRoot: path.join(temp, 'dl') }).open();
  const { items } = await session.find(`http://${host}/v.mp4`);
  const download = (outFile) => session.download(items[0], { outFile, targetId: 'video' });

  /** تنزيل فيديو وتحويل صورة لنفس المجلد */
  async function saveBoth(dir, name) {
    const out = path.join(dir, `${name}.mp4`);
    const jpg = path.join(dir, `${name}.jpg`);
    cleanup.push(out, jpg);
    const before = leftovers(dir).length;
    const { file } = await download(out);
    assert.strictEqual(file.toLowerCase(), out.toLowerCase());
    assert(fs.statSync(out).size > 1000);
    const conv = await convert([image], 'jpg', { outPath: jpg });
    assert.deepStrictEqual(conv.errors, []);
    assert(fs.statSync(jpg).size > 100);
    assert.strictEqual(leftovers(dir).length, before, 'ضل ملف مؤقت');
  }

  await test('مجلد على قرص النظام', async () => {
    const dir = path.join(temp, 'normal');
    fs.mkdirSync(dir);
    await saveBoth(dir, 'video');
  });

  const root = otherDrive();
  if (!root) {
    console.log('  --  ما في قرص تاني بيقبل الكتابة: حالات القرص التاني ما انفحصت');
  } else {
    await test(`جذر القرص ${root}`, () => saveBoth(root, stamp));
    await test(`مجلد جديد جوّا ${root} (بينعمل لحاله)`, async () => {
      const dir = path.join(root, stamp, 'sub');
      cleanup.push(path.join(root, stamp));
      await convert([image], 'jpg', { outPath: path.join(dir, 'first.jpg') });
      await saveBoth(dir, 'video');
    });
    await test('مسار عربي ومسافات ورموز', async () => {
      const dir = path.join(root, stamp, 'فيديوهات العائلة 2026 #1');
      fs.mkdirSync(dir, { recursive: true });
      await saveBoth(dir, 'رحلة البحر — نسخة 100% (نهائية)');
    });
    await test('نقل بين قرصين (EXDEV): نسخ وتحقق وبعدها حذف المصدر', async () => {
      const from = path.join(temp, 'cross.bin');
      const to = path.join(root, stamp, 'cross.bin');
      const data = require('crypto').randomBytes(3 * 1024 * 1024);
      fs.writeFileSync(from, data);
      assert.throws(() => fs.renameSync(from, to), { code: 'EXDEV' });
      await P.finalizeTempFile(from, to);
      assert(fs.readFileSync(to).equals(data) && !fs.existsSync(from));

      // انقطاع بنص النسخ: الملف القديم بيضل سليم وما بيطلع ملف ناقص
      fs.writeFileSync(from, 'new');
      const copy = fs.promises.copyFile;
      fs.promises.copyFile = async (a, b) => fs.promises.writeFile(b, 'n');
      try {
        await assert.rejects(P.finalizeTempFile(from, to), /التحقق من النسخ/);
      } finally {
        fs.promises.copyFile = copy;
      }
      assert(fs.readFileSync(to).equals(data));
      assert.deepStrictEqual(leftovers(path.dirname(to)), []);
    });
    await test('"D:" بدون شرطة معناها جذر القرص', () => {
      assert.strictEqual(P.normalizePath(root.slice(0, 2)), root);
    });
  }

  await test('مجلد ممنوع فعلاً: رسالة صلاحية قبل التنزيل، والخطأ الأصلي بالسجل', async () => {
    const dir = path.join(temp, 'denied');
    fs.mkdirSync(dir);
    const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    execFileSync('icacls', [dir, '/deny', `${user}:(OI)(CI)(W)`], { stdio: 'ignore' });
    try {
      requests = 0;
      await assert.rejects(download(path.join(dir, 'x.mp4')), (err) => {
        assert(/ما عندنا صلاحية/.test(err.message) && err.message.includes(dir), err.message);
        const { cause } = P.logError('test', err);
        assert(['EPERM', 'EACCES'].includes(cause.code) && cause.syscall && cause.path.startsWith(dir), JSON.stringify(cause));
        return true;
      });
      assert.strictEqual(requests, 0, 'ما لازم ينزّل قبل ما يفحص');
      await assert.rejects(convert([image], 'jpg', { outPath: path.join(dir, 'x.jpg') }), /ما عندنا صلاحية/);
      await assert.rejects(convert([image], 'jpg', { outPath: path.join(dir, 'new', 'x.jpg') }), /ما عندنا صلاحية/);
    } finally {
      execFileSync('icacls', [dir, '/remove:d', user], { stdio: 'ignore' });
    }
  });

  await test('ملف انعمل بنفس الاسم خلال التنزيل ما بينمسح، واللي وافق المستخدم على استبداله بينستبدل', async () => {
    const dir = path.join(temp, 'race');
    fs.mkdirSync(dir);
    const out = path.join(dir, 'فيديو.mp4');
    const onProgress = () => fs.existsSync(out) || fs.writeFileSync(out, 'mine');
    const { file } = await session.download(items[0], { outFile: out, targetId: 'video', onProgress });
    assert.strictEqual(fs.readFileSync(out, 'utf8'), 'mine');
    assert.strictEqual(path.basename(file), 'فيديو (1).mp4');
    assert(fs.statSync(file).size > 1000);
    assert.strictEqual((await download(out)).file, out);
    assert(fs.statSync(out).size > 1000);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['فيديو (1).mp4', 'فيديو.mp4']);
  });

  await test('ملف مفتوح ببرنامج تاني مش مشكلة صلاحية', async () => {
    const out = path.join(temp, 'locked.mp4');
    fs.writeFileSync(out, 'old');
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${out}','Open','Read','None'); 'ready'; Start-Sleep 60`], { windowsHide: true });
    try {
      await new Promise((r) => holder.stdout.once('data', r));
      await assert.rejects(download(out), (err) => {
        assert(!/صلاحية/.test(err.message) && /مفتوح/.test(err.message), err.message);
        return true;
      });
    } finally {
      holder.kill();
    }
  });

  await test('قرص مش موجود، ورسالة حماية المجلدات بس لما تكون شغّالة', async () => {
    const missing = [...'ZYXWVUTSRQ'].map((l) => `${l}:\\`).find((r) => !fs.existsSync(r));
    await assert.rejects(download(path.join(missing, 'x.mp4')), /مش موجود/);
    assert(/Controlled folder access/.test(await P.deniedMessage('D:\\x', async () => true)));
    assert(!/Controlled/.test(await P.deniedMessage('D:\\x', async () => false)));
    const fake = Object.assign(new Error('x'), { code: 'EPERM' });
    assert(!/ما عندنا صلاحية/.test(await saveErrorMessage(fake, temp)));
  });

  await session.close();
  server.close();
  for (const p of cleanup.reverse()) fs.rmSync(p, { recursive: true, force: true, maxRetries: 5 });
  console.log(process.exitCode ? '\n❌ فشل' : '\n✅ الحفظ سليم');
  process.exit();
})();
