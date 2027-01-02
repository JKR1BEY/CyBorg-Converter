'use strict';

/* الرتب والحدود اليومية — npm run test:limits */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../src/limits/config');
const { createLimits, upgradeUrl } = require('../src/limits');
const { LimitsService } = require('../src/limits/service');
const { EntitlementProvider, StaticProvider, LocalProvider } = require('../src/limits/entitlement');
const { UsageStore, LocalUsageStore } = require('../src/limits/usage-store');
const { countText, resetText, usageText, denialText } = require('../src/limits/messages');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-limits-'));
let n = 0;
let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  OK  ${name}`);
}

const at = (day, hour = 12, month = 5) => new Date(2027, month, day, hour).getTime();

/** خدمة على ملف مؤقت بساعة منتحكم فيها. setup(نفس الملف) = تشغيل جديد للبرنامج */
function setup(options = {}) {
  const file = options.file || path.join(root, `usage-${(n += 1)}.json`);
  const clock = options.clock || { now: at(10) };
  const now = () => clock.now;
  const provider = options.provider || new StaticProvider(options.rank || 'member');
  const logs = [];
  const log = (event) => logs.push(event);
  const store = options.store || new LocalUsageStore({ file, now, log });
  const service = new LimitsService({
    enabled: true, ranks: config.RANKS, fallbackRank: 'member', entitlements: provider,
    store, fallbackStore: options.fallbackStore, now, log, timeoutMs: 60,
  });
  return { service, provider, clock, file, logs, store };
}

async function left(service) {
  const s = await service.snapshot();
  service.stop();
  return [s.convert.remaining, s.download.remaining];
}

async function use(service, kind, count = 1, completed = count) {
  const r = await service.reserve(kind, count);
  if (r.ok) await r.settle(completed);
  return r;
}

(async () => {
  await test('الأرقام بملف الإعدادات، والحدود مطفية افتراضياً', () => {
    assert.strictEqual(config.LIMITS_ENABLED, false);
    assert.deepStrictEqual(config.RANKS.member.limits, { convert: 2, download: 1 });
    assert.deepStrictEqual(config.RANKS.supporter.limits, { convert: 5, download: 3 });
    assert.deepStrictEqual(config.RANKS.dev.limits, { convert: null, download: null });
    assert.strictEqual(upgradeUrl(), '');
  });

  for (const [rank, limits] of [['member', [2, 1]], ['supporter', [5, 3]]]) {
    await test(`حدود ${rank}: ${limits.join(' و ')}، والعدّادين منفصلين`, async () => {
      const { service } = setup({ rank });
      for (let i = 0; i < limits[0]; i += 1) assert.ok((await use(service, 'convert')).ok);
      const denied = await use(service, 'convert');
      assert.strictEqual(denied.reason, 'exhausted');
      assert.deepStrictEqual(await left(service), [0, limits[1]]);
      for (let i = 0; i < limits[1]; i += 1) assert.ok((await use(service, 'download')).ok);
      assert.strictEqual((await use(service, 'download')).ok, false);
    });
  }

  await test('المطور غير محدود، بـ null', async () => {
    const { service } = setup({ rank: 'dev' });
    for (let i = 0; i < 30; i += 1) assert.ok((await use(service, 'convert', 50)).ok);
    assert.deepStrictEqual(await left(service), [null, null]);
  });

  await test('الفشل والإلغاء بيرجّعوا الرصيد، والتسوية المكررة ما بتأثر', async () => {
    const { service } = setup();
    const r = await service.reserve('convert', 2);
    assert.deepStrictEqual(await left(service), [0, 1]);
    await Promise.all([r.settle(0), r.settle(2)]);
    await r.settle(2);
    assert.deepStrictEqual(await left(service), [2, 1]);
  });

  await test('كذا ملف: أكتر من الرصيد بينرفض كله، والنجاح الجزئي بينحسب بعدده', async () => {
    const { service } = setup();
    const denied = await service.reserve('convert', 5);
    assert.deepStrictEqual([denied.reason, denied.requested, denied.remaining], ['insufficient', 5, 2]);
    assert.deepStrictEqual(await left(service), [2, 1]);
    await use(service, 'convert', 2, 1);
    assert.deepStrictEqual(await left(service), [1, 1]);
  });

  await test('العمليات المتزامنة ما بتتجاوز الحد', async () => {
    const { service } = setup({ rank: 'supporter' });
    const all = await Promise.all(Array.from({ length: 20 }, () => service.reserve('convert', 1)));
    assert.strictEqual(all.filter((r) => r.ok).length, 5);
    await Promise.all(all.filter((r) => r.ok).map((r) => r.settle(1)));
    assert.deepStrictEqual(await left(service), [0, 3]);
  });

  await test('العرض بيفصل المحجوز عن المستعمل', async () => {
    const { service, store } = setup();
    const shown = async () => {
      const { convert } = await service.snapshot();
      service.stop();
      return convert;
    };
    const r = await service.reserve('convert', 1);
    assert.deepStrictEqual(await shown(), { limit: 2, remaining: 1, reserved: 1 });
    await r.settle(1);
    assert.deepStrictEqual(await shown(), { limit: 2, remaining: 1, reserved: 0 });
    // مخزن ما بيرجّع reserved بيضل شغّال
    store.read = async () => ({ used: { convert: 1, download: 0 }, resetsAt: at(11, 0) });
    assert.deepStrictEqual(await shown(), { limit: 2, remaining: 1, reserved: 0 });
  });

  await test('إغلاق مفاجئ: الحجز العالق بيرجع، والمستخدم بيضل محسوب', async () => {
    const first = setup();
    await use(first.service, 'convert');
    await first.service.reserve('convert', 1);
    assert.strictEqual(JSON.parse(fs.readFileSync(first.file, 'utf8')).reservations.length, 1);
    const second = setup({ file: first.file });
    assert.deepStrictEqual(await left(second.service), [1, 1]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(first.file, 'utf8')).reservations, []);
  });

  await test('بيتجدد عند منتصف الليل بتوقيت الجهاز', async () => {
    const { service, clock } = setup();
    await use(service, 'convert', 2);
    clock.now = at(10, 23);
    const s = await service.snapshot();
    service.stop();
    assert.strictEqual(s.resetsAt, at(11, 0));
    clock.now = at(11, 0) - 1;
    assert.deepStrictEqual(await left(service), [0, 1]);
    clock.now = at(11, 0);
    assert.deepStrictEqual(await left(service), [2, 1]);
  });

  await test('عملية بلّشت قبل منتصف الليل وخلصت بعده بتنحسب على يومها', async () => {
    const { service, clock } = setup();
    const r = await service.reserve('convert', 2);
    clock.now = at(11, 1);
    await r.settle(2);
    assert.deepStrictEqual(await left(service), [2, 1]);
  });

  await test('إرجاع الساعة ما بيجدد، حتى بعد إعادة التشغيل', async () => {
    const { service, clock, file } = setup();
    await use(service, 'convert', 2);
    clock.now = at(5);
    assert.deepStrictEqual(await left(service), [0, 1]);
    assert.deepStrictEqual(await left(setup({ file, clock }).service), [0, 1]);
    // تقديم الساعة ثم إرجاعها: اليوم الجاي ما بينعطى مرتين
    clock.now = at(11);
    await use(service, 'convert', 2);
    clock.now = at(10);
    assert.deepStrictEqual(await left(service), [0, 1]);
    clock.now = at(11);
    assert.deepStrictEqual(await left(service), [0, 1]);
  });

  await test('تغيير الرتبة بينطبق فوراً مع بقاء استخدام اليوم', async () => {
    const { service, provider } = setup();
    let changes = 0;
    service.on('changed', () => { changes += 1; });
    await use(service, 'convert', 2);
    changes = 0;
    provider.entitlement.rank = 'supporter';
    provider.notifyChanged();
    assert.strictEqual(changes, 1);
    assert.deepStrictEqual(await left(service), [3, 3]);
    await use(service, 'convert', 3);
    provider.entitlement.rank = 'member';
    assert.deepStrictEqual(await left(service), [0, 1]);
    provider.entitlement.rank = 'dev';
    assert.ok((await use(service, 'convert', 4)).ok);
    provider.entitlement.rank = 'supporter';
    assert.deepStrictEqual(await left(service), [0, 3]);
  });

  await test('اشتراك منتهي أو رتبة غريبة أو انقطاع = عضو', async () => {
    const rankOf = async (provider) => {
      const { service, clock } = setup({ provider });
      const s = await service.snapshot();
      service.stop();
      return [s.rank, clock];
    };
    assert.strictEqual((await rankOf(new StaticProvider('supporter', at(11))))[0], 'supporter');
    assert.strictEqual((await rankOf(new StaticProvider('supporter', at(10))))[0], 'member');
    assert.strictEqual((await rankOf(new StaticProvider('dev', 'بكرا')))[0], 'member');
    for (const rank of ['admin', 'constructor', '__proto__', undefined]) {
      assert.strictEqual((await rankOf(new StaticProvider(rank)))[0], 'member');
    }
    assert.strictEqual((await rankOf(new EntitlementProvider()))[0], 'member');
    const hanging = new EntitlementProvider();
    hanging.getEntitlement = () => new Promise(() => {});
    assert.strictEqual((await rankOf(hanging))[0], 'member');
    assert.strictEqual((await new LocalProvider().getEntitlement()).rank, 'member');
  });

  await test('مخزن سيرفر مقطوع: المحلي بحد «عضو»، وبدون محلي ممنوع بدون استثناء', async () => {
    const local = setup().store;
    const { service } = setup({ rank: 'dev', store: new UsageStore(), fallbackStore: local });
    assert.ok((await use(service, 'convert', 2)).ok);
    assert.strictEqual((await use(service, 'convert')).reason, 'exhausted');
    assert.deepStrictEqual(await left(service), [0, 1]);
    const alone = setup({ store: new UsageStore() }).service;
    assert.strictEqual((await alone.reserve('convert', 1)).reason, 'unavailable');
    assert.strictEqual((await alone.snapshot()).available, false);
  });

  await test('ملف تالف: بيبلّش من صفر وبيحتفظ بنسخة', async () => {
    const good = { version: 1, day: '2027-06-10', used: { convert: 1, download: 0 }, reservations: [] };
    const bad = [
      '', '{"day":', 'null', '[]', '{}',
      { ...good, used: { convert: -5, download: 0 } },
      { ...good, used: { convert: '1', download: 0 } },
      { ...good, day: '9999-99-99' },
      { ...good, reservations: [{ kind: 'x' }] },
    ];
    for (const content of bad) {
      const file = path.join(root, `bad-${(n += 1)}.json`);
      fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
      const { service, logs } = setup({ file });
      assert.deepStrictEqual(await left(service), [2, 1]);
      assert.ok(logs.includes('usage-corrupt') && fs.existsSync(`${file}.corrupt`));
      assert.ok((await use(service, 'convert')).ok);
    }
    const file = path.join(root, 'good.json');
    fs.writeFileSync(file, JSON.stringify(good));
    assert.deepStrictEqual(await left(setup({ file }).service), [1, 1]);
  });

  await test('القرص ما بيكتب: العدّ بالذاكرة بيضل صحيح', async () => {
    const blocker = path.join(root, 'blocker');
    fs.writeFileSync(blocker, '');
    const { service, logs } = setup({ file: path.join(blocker, 'usage.json') });
    assert.ok((await use(service, 'convert', 2)).ok);
    assert.strictEqual((await use(service, 'convert')).ok, false);
    assert.ok(logs.includes('usage-write-error'));
  });

  await test('LIMITS_ENABLED=false: غير محدود للكل، بلا رتبة ولا عدّ ولا ملف', async () => {
    const userData = path.join(root, 'off');
    const service = createLimits({ isPackaged: true, userData, env: {} });
    for (let i = 0; i < 10; i += 1) assert.ok((await use(service, 'convert', 100)).ok);
    const free = { limit: null, remaining: null, reserved: 0 };
    assert.deepStrictEqual(await service.snapshot(), { enabled: false, available: true, convert: free, download: free });
    assert.strictEqual(fs.existsSync(userData), false);
  });

  await test('متغيرات البيئة بتشتغل من المصدر بس', async () => {
    const env = { CONVERTER_LIMITS: '1', CONVERTER_RANK: 'supporter' };
    const dev = createLimits({ isPackaged: false, userData: path.join(root, 'dev'), env });
    assert.deepStrictEqual(await left(dev), [5, 3]);
    for (const isPackaged of [true, undefined]) {
      const service = createLimits({ isPackaged, userData: path.join(root, 'pkg'), env });
      assert.strictEqual(service.enabled, false);
      assert.strictEqual((await service.entitlements.getEntitlement()).rank, 'member');
    }
  });

  await test('حد مكتوب غلط بالإعدادات بينكشف فوراً', () => {
    for (const convert of [undefined, -1, 1.5, '2', Infinity]) {
      const ranks = { member: { label: '', limits: { convert, download: 1 } } };
      assert.throws(() => new LimitsService({ ranks, fallbackRank: 'member' }), /حد غير صحيح/);
    }
  });

  await test('النصوص', () => {
    assert.deepStrictEqual([1, 2, 3, 10, 11].map((c) => countText(c, 'convert')),
      ['تحويل واحد', 'تحويلين', '3 تحويلات', '10 تحويلات', '11 تحويل']);
    assert.deepStrictEqual([2, 5, 40].map((n) => countText(n, 'video')), ['فيديوهين', '5 فيديوهات', '40 فيديو']);
    assert.deepStrictEqual([[5, 3], [2, 1], [1, 0], [20, 7], [null, null]].map(([limit, remaining]) => usageText('convert', { limit, remaining })),
      ['باقي 3 من 5 تحويلات اليوم', 'باقي 1 من تحويلين اليوم', 'باقي 0 من تحويل واحد اليوم', 'باقي 7 من 20 تحويل اليوم', 'تحويلات غير محدودة']);
    assert.strictEqual(resetText(at(11, 0), at(10)), 'بيتجدد الساعة 12 منتصف الليل');
    assert.ok(resetText(at(11, 0), at(5)).includes('11/6/2027'));
    const denial = { kind: 'convert', requested: 5, remaining: 2, resetsAt: at(11, 0) };
    assert.strictEqual(denialText({ ...denial, reason: 'exhausted' }, at(10)).title, 'خلصت تحويلاتك لليوم');
    assert.ok(denialText({ ...denial, reason: 'insufficient' }, at(10)).message.includes('5 ملفات وباقي لك تحويلين'));
  });

  await test('ما في طريق لتحويل أو تنزيل إلا بعد الحجز، ولا قناة IPC بتغيّر الرصيد', () => {
    const src = path.join(__dirname, '..', 'src');
    const main = fs.readFileSync(path.join(src, 'main.js'), 'utf8');
    const jobs = fs.readFileSync(path.join(src, 'downloadjobs.js'), 'utf8');
    for (const [text, end, fn, call, reserve] of [
      [main, '\n}', 'async function runJob(', 'await savePlace.convert(', "limits.reserve('convert', files.length)"],
      [jobs, '\n  }\n', '  async start(', 'await runVideoJob(', "this.limits().reserve('download', 1)"],
    ]) {
      const name = call.slice(6);
      assert.strictEqual(text.split(new RegExp(`\\b${name.replace('(', '\\(')}`)).length, 2, `${name} لازم تنّادى مرة وحدة`);
      const body = text.slice(text.indexOf(fn), text.indexOf(end, text.indexOf(fn)));
      assert.ok(body.indexOf(reserve) > 0 && body.indexOf(reserve) < body.indexOf(call), fn);
      assert.ok(/reservation\.settle\((?:completed|result \? result\.files\.length : 0)\)/.test(body), fn);
    }
    assert.strictEqual(main.split(/\bengine\.convert\(/).length, 2, 'المحرّك بينّادى من savePlace بس');
    for (const entry of fs.readdirSync(src, { recursive: true })) {
      const file = String(entry).replace(/\\/g, '/');
      if (!file.endsWith('.js') || ['main.js', 'downloadjobs.js', 'videojob.js', 'engine/index.js', 'engine/worker.js'].includes(file)) continue;
      const text = fs.readFileSync(path.join(src, file), 'utf8');
      assert.ok(!/\brunVideoJob\(|new DownloadSession\(|\{[^}]*\bconvert\b[^}]*\} = require/.test(text), `${file} بيتجاوز الحدود`);
    }
    // العملية المساعدة بيشغّلها host.js بس، وhost.js بيناديه main.js بس
    const users = (name) => fs.readdirSync(src, { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => f.endsWith('.js') && fs.readFileSync(path.join(src, f), 'utf8').includes(name));
    assert.deepStrictEqual(users("'worker.js'"), ['engine/host.js']);
    assert.deepStrictEqual(users("/host')"), ['main.js']);
    assert.deepStrictEqual([...new Set(main.match(/'limits:[a-z]+'/g))].sort(), ["'limits:changed'", "'limits:get'", "'limits:upgrade'"]);
  });

  console.log(`✅ الحدود سليمة (${passed})`);
})()
  .catch((err) => {
    console.error('❌', err);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
