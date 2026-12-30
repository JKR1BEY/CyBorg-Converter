'use strict';

/* اختبار تحديث yt-dlp: التنزيل والبصمة والرجوع للنسخة السابقة، مقابل GitHub وهمي على نفس الجهاز.
   التشغيل: node test/ytdlpupdate.test.js */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const JSZip = require('jszip');
const BUNDLED = require('../assets/bin/yt-dlp.json');
const { BUNDLED_EXE } = require('../src/ytdlp');
const { NetGuard } = require('../src/netguard');
const { DownloadSession } = require('../src/download');

const REAL = BUNDLED.version;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-ytdlp-'));
let count = 0;
const ok = (label) => {
  count += 1;
  console.log(`  OK  ${label}`);
};

function filesIn(dir, prefix = '') {
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    return e.isDirectory() ? filesIn(dir, rel) : [rel];
  });
}

async function main() {
  assert.strictEqual(execFileSync(BUNDLED_EXE, ['--version'], { encoding: 'utf8' }).trim(), REAL);
  ok(`النسخة المرفقة هي نفسها المكتوبة بالملف (${REAL})`);
  // النسخة الحقيقية الوحيدة عنا هي المرفقة، فمنخلي البرنامج يفكرها قديمة وبننزّلها كأنها الجديدة
  BUNDLED.version = '2026.01.01';
  const { YtdlpUpdater } = require('../src/ytdlpupdate');

  const real = new JSZip();
  const from = path.dirname(BUNDLED_EXE);
  for (const rel of filesIn(from)) real.file(rel, fs.readFileSync(path.join(from, rel)));
  const wrong = new JSZip();
  wrong.file('yt-dlp.exe', fs.readFileSync(path.join(process.env.SystemRoot, 'System32', 'hostname.exe')));
  const zips = {
    [REAL]: await real.generateAsync({ type: 'nodebuffer', compression: 'STORE' }),
    '2026.12.30': await wrong.generateAsync({ type: 'nodebuffer' }),
  };

  let latest = REAL;
  let tamper = false;
  let slow = 0;
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/repos/yt-dlp/yt-dlp/releases/latest') {
      setTimeout(() => res.end(JSON.stringify({ tag_name: latest })), slow);
      return;
    }
    const [, version, name] = /^\/dl\/([^/]+)\/([^/]+)$/.exec(req.url) || [];
    const zip = zips[version];
    if (zip && name === 'SHA2-256SUMS') {
      const hex = crypto.createHash('sha256').update(tamper ? Buffer.concat([zip, zip]) : zip).digest('hex');
      res.end(`${'0'.repeat(64)}  yt-dlp.exe\n${hex}  yt-dlp_win.zip\n${'1'.repeat(64)}  yt-dlp_win_arm64.zip\n`);
    } else if (zip && name === 'yt-dlp_win.zip') res.end(zip);
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const HOUR = 3600 * 1000;
  let clock = Date.now();
  let made = 0;
  const log = [];
  const create = (state) => {
    const dir = path.join(root, `data-${(made += 1)}`);
    if (state) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'state.json'), typeof state === 'string' ? state : JSON.stringify(state));
      for (const v of state.installed || []) {
        fs.mkdirSync(path.join(dir, v));
        fs.writeFileSync(path.join(dir, v, 'yt-dlp.exe'), 'مش برنامج');
      }
    }
    return new YtdlpUpdater({ root: dir, apiBase: base, downloads: `${base}/dl`, now: () => clock, log: (e, d) => log.push([e, d]) });
  };
  const names = (u) => u.versions().map((v) => v.version).join();
  const onDisk = (u) => (fs.existsSync(u.root) ? fs.readdirSync(u.root).sort().join() : '');

  try {
    assert.strictEqual(new YtdlpUpdater({ root }).downloads, 'https://github.com/yt-dlp/yt-dlp/releases/download');
    ok('المصدر الوحيد هو صفحة yt-dlp الرسمية على GitHub');

    const main = create();
    assert.strictEqual(names(main), '2026.01.01');
    const both = await Promise.all([main.check(), main.check({ force: true })]);
    assert.deepStrictEqual(both, [{ ok: true, installed: true }, { ok: true, installed: true }]);
    assert.strictEqual(names(main), `${REAL},2026.01.01`);
    assert.strictEqual(onDisk(main), `${REAL},state.json`);
    assert.strictEqual(execFileSync(main.versions()[0].exe, ['--version'], { encoding: 'utf8' }).trim(), REAL);
    ok('النسخة الجديدة نزلت وانفحصت وصارت هي المستعملة، والمرفقة احتياط');

    const before = hits.length;
    await main.check({ force: true });
    clock += 2 * HOUR;
    await main.check();
    assert.strictEqual(hits.length, before);
    await main.check({ force: true });
    assert.strictEqual(hits.length, before + 1);
    clock += 25 * HOUR;
    assert.deepStrictEqual(await main.check(), { ok: true, installed: false });
    assert.strictEqual(hits.length, before + 2);
    ok('الفحص مرة باليوم، وبالساعة إذا فشل تحميل، وما بينزّل نفس النسخة مرتين');

    const reopened = new YtdlpUpdater({ root: main.root, now: () => clock });
    assert.strictEqual(names(reopened), `${REAL},2026.01.01`);
    ok('بعد إعادة التشغيل بيضل عالنسخة الجديدة');

    tamper = true;
    const bad = create();
    assert.deepStrictEqual(await bad.check(), { ok: false, installed: false });
    assert.strictEqual(log.at(-1)[1].code, 'INTEGRITY');
    assert.strictEqual(names(bad), '2026.01.01');
    assert.strictEqual(onDisk(bad), 'state.json');
    tamper = false;
    clock += 25 * HOUR;
    assert.strictEqual((await bad.check()).installed, true);
    ok('ملف بصمته غلط بينرفض وبينمسح، وبيتجرّب من جديد بعدها');

    latest = '2026.12.30';
    clock += 25 * HOUR;
    assert.deepStrictEqual(await main.check(), { ok: false, installed: false });
    assert.strictEqual(log.at(-1)[1].code, 'PROBE');
    assert.strictEqual(names(main), `${REAL},2026.01.01`);
    assert.strictEqual(onDisk(main), `${REAL},state.json`);
    const tries = hits.length;
    clock += 25 * HOUR;
    assert.deepStrictEqual(await main.check(), { ok: true, installed: false });
    assert.strictEqual(hits.length, tries + 1);
    ok('نسخة جديدة ما بتشتغل: ضلينا عالسابقة وما رجعنا نزّلناها');

    for (const tag of ['../../evil', 'v9', 'nightly']) {
      latest = tag;
      clock += 25 * HOUR;
      assert.strictEqual((await main.check()).ok, false);
      assert.strictEqual(log.at(-1)[1].code, 'BAD_RELEASE');
    }
    latest = REAL;
    ok('اسم إصدار غريب بينرفض قبل أي تنزيل');

    const older = create({ installed: ['2026.02.02', '2026.03.03', '2026.04.04'] });
    fs.mkdirSync(path.join(older.root, 'download'));
    fs.mkdirSync(path.join(older.root, '2026.05.05'));
    await older.cleanup();
    assert.strictEqual(onDisk(older), '2026.03.03,2026.04.04,state.json');
    ok('منحتفظ بالحالية والسابقة بس، وبقايا تحديث مقطوع بتنمسح');

    BUNDLED.version = '2026.04.20';
    assert.strictEqual(names(older), '2026.04.20,2026.04.04,2026.03.03');
    BUNDLED.version = '2026.01.01';
    ok('إذا البرنامج نفسه تحدّث وفيه نسخة أحدث، بيستعملها');

    for (const broken of ['{{{', 'null', '{"installed":"x","bad":7,"checkedAt":"?"}', '{"installed":["../../x"]}']) assert.strictEqual(names(create(broken)), '2026.01.01');
    ok('ملف حالة تالف ما بيوقف شي');

    // الرجوع للسابقة: النسخة الجديدة بتشتغل بس ما بتعرف الموقع
    const fails = create({ installed: ['2026.04.04'], checkedAt: clock });
    let t = fails.tools();
    assert.strictEqual(await t.update(), false);
    assert.strictEqual(t.older(), true);
    assert.strictEqual(t.version, '2026.01.01');
    assert.strictEqual(fails.versions()[0].version, '2026.04.04', 'لسا ما في دليل');
    t.worked();
    assert.strictEqual(names(fails), '2026.01.01');
    ok('إذا السابقة نزّلت اللي الجديدة ما قدرت عليه، منرجع للسابقة');

    const both2 = create({ installed: ['2026.04.04'], checkedAt: clock });
    t = both2.tools();
    assert.strictEqual(t.older(), true);
    assert.strictEqual(t.older(), false);
    assert.strictEqual(t.version, '2026.04.04');
    t.worked();
    assert.strictEqual(both2.state.proven, '2026.04.04');
    t = both2.tools();
    t.older();
    t.worked();
    assert.strictEqual(names(both2), '2026.04.04,2026.01.01');
    ok('إذا التنتين فشلوا، أو الجديدة نجحت قبل، بتضل الجديدة');

    // نسخة انمسح ملفها بعد ما بلّش التحميل (مضاد فيروسات)
    const gone = create({ installed: ['2026.04.04'], checkedAt: clock });
    const guard = new NetGuard({ allow: [] });
    const session = await new DownloadSession({ guard, tools: gone.tools(), tempRoot: path.join(root, 'tmp') }).open();
    const info = await session.extract({ id: 'x', title: 'تجربة', extractor: 'generic', extractor_key: 'Generic', formats: [{ format_id: '0', url: 'https://example.com/a.mp4', ext: 'mp4' }] });
    await session.close();
    assert.strictEqual(info.title, 'تجربة');
    assert.strictEqual(names(gone), '2026.01.01');
    ok('ملف الأداة ما بيشتغل: التحميل بيكمّل بالسابقة لحاله');

    slow = 1500;
    const waiting = create();
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    const started = Date.now();
    await assert.rejects(waiting.tools().update(abort.signal), (err) => err.cancelled);
    assert.ok(Date.now() - started < 1000);
    assert.strictEqual((await waiting.check()).installed, true);
    ok('إلغاء المستخدم ما بيستنى التحديث');
  } finally {
    server.close();
    server.closeAllConnections();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(`\nتحديث yt-dlp سليم (${count})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
