'use strict';

/* اختبار محمّل الخطوط المركزي:
   - قراءة البيان الافتراضي من assets/fonts/fonts.json
   - التخصيص عبر manifest / dir / file والرجوع الآمن عند النقص
   - بناء سكربت تسجيل ويندوز (AddFontResourceEx) وتشغيله مخفياً
   التشغيل: node test/fonts.test.js */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const fonts = require('../src/fonts');

const ROOT = path.join(__dirname, '..');
let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? '  OK ' : '  FAIL'} ${label}`);
  if (!cond) failures += 1;
}
async function test(label, fn) {
  try {
    await fn();
    console.log(`  OK  ${label}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL ${label}: ${err && err.message}`);
  }
}
function makeTemp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fc-fonts-'));
}
function copyBundledFont(dest) {
  const src = path.join(ROOT, 'assets', 'fonts', 'IBMPlexSansArabic-Bold.ttf');
  fs.copyFileSync(src, dest);
}

(async () => {
  await test('الخط الافتراضي من assets/fonts/fonts.json متاح وبكل الأوزان', async () => {
    const cfg = fonts.loadFontConfig({ appRoot: ROOT, env: {} });
    assert(cfg.family === 'IBM Plex Sans Arabic', `العائلة: ${cfg.family}`);
    assert(cfg.available === true && cfg.source === 'bundled', `المصدر متاح: ${cfg.source}`);
    assert(cfg.files.length === 4, `عدد ملفات الخط: ${cfg.files.length}`);
    const weights = cfg.files.map((f) => f.weight).join(',');
    assert(weights === '300,400,500,700', `الأوزان: ${weights}`);
    assert(cfg.files.every((f) => f.format === 'truetype' && fs.existsSync(f.path)), 'ملفات TTF موجودة');
    assert(/^"IBM Plex Sans Arabic", /.test(cfg.stack) && /Segoe UI/.test(cfg.stack), `سلسلة الاحتياط: ${cfg.stack}`);
  });

  await test('ملفات الواجهات مربوطة بمحمّل الخط المركزي', async () => {
    for (const rel of ['settings', 'radial', 'hud', 'notice', 'picker']) {
      const html = fs.readFileSync(path.join(ROOT, 'src', 'ui', rel, 'index.html'), 'utf8');
      assert(html.includes('href="../fonts.css"'), `${rel}: fonts.css`);
      assert(html.includes('src="../font-loader.js"'), `${rel}: font-loader.js`);
      assert(/font-src 'self' file: data:/.test(html), `${rel}: CSP يسمح بالخطوط المحلية`);
    }
    const css = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'fonts.css'), 'utf8');
    for (const weight of [300, 400, 500, 700]) {
      assert(css.includes(`font-weight: ${weight};`), `@font-face وزن ${weight}`);
    }
    for (const rel of ['theme.css', 'radial/radial.css', 'hud/hud.css', 'notice/notice.css']) {
      const pageCss = fs.readFileSync(path.join(ROOT, 'src', 'ui', rel), 'utf8');
      assert(/var\(--app-font/.test(pageCss), `${rel} يستعمل --app-font`);
      assert(!/font-family:\s*"Segoe UI",\s*"Tahoma",\s*system-ui/.test(pageCss), `${rel} ما فيه خط قديم ثابت`);
    }
  });

  await test('تخصيص البيان (manifest) مع عائلة وملف محلي', async () => {
    const dir = makeTemp();
    copyBundledFont(path.join(dir, 'Custom-Bold.otf'));
    const manifestPath = path.join(dir, 'fonts.json');
    fs.writeFileSync(manifestPath, JSON.stringify({
      family: 'Custom UI',
      fallback: '"Segoe UI", sans-serif',
      files: [{ file: 'Custom-Bold.otf', weight: 700, style: 'normal', label: 'Bold' }],
    }));
    const cfg = fonts.loadFontConfig({ manifestPath, env: {} });
    assert(cfg.family === 'Custom UI' && cfg.custom === true, `العائلة المخصّصة: ${cfg.family}`);
    assert(cfg.source === 'manifest-override' && cfg.available, `المصدر: ${cfg.source}`);
    assert(cfg.files.length === 1 && cfg.files[0].weight === 700, 'الوزن من البيان');
    assert(/^"Custom UI", "Segoe UI", sans-serif$/.test(cfg.stack), `السلسلة: ${cfg.stack}`);
    assert(cfg.files[0].url.startsWith('file:///'), `رابط محلي: ${cfg.files[0].url}`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('تخصيص المجلد عبر CONVERTER_FONT_DIR يلتقط ملف الخط ويخمّن وزنه', async () => {
    const dir = makeTemp();
    fs.copyFileSync(path.join(ROOT, 'assets', 'fonts', 'IBMPlexSansArabic-Regular.ttf'), path.join(dir, 'MyFont-Bold.otf'));
    fs.writeFileSync(path.join(dir, '.DS_Store'), 'junk');
    const cfg = fonts.loadFontConfig({ appRoot: ROOT, env: { CONVERTER_FONT_DIR: dir } });
    assert(cfg.source === 'dir-override' && cfg.available && cfg.custom, `المصدر: ${cfg.source}`);
    assert(cfg.files.length === 1, `ملف واحد فقط بدون ملفات النظام: ${cfg.files.length}`);
    assert(cfg.files[0].weight === 700 && cfg.files[0].label === 'Bold', `الوزن: ${cfg.files[0].weight}`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('CONVERTER_FONT_FILE مع عائلة ووزن مخصّصين', async () => {
    const dir = makeTemp();
    const file = path.join(dir, 'single.ttf');
    fs.copyFileSync(path.join(ROOT, 'assets', 'fonts', 'IBMPlexSansArabic-Regular.ttf'), file);
    const cfg = fonts.loadFontConfig({
      appRoot: ROOT,
      env: {
        CONVERTER_FONT_FILE: file,
        CONVERTER_FONT_FAMILY: 'My Brand',
        CONVERTER_FONT_WEIGHT: '600',
      },
    });
    assert(cfg.source === 'file-override' && cfg.family === 'My Brand', `المصدر/العائلة: ${cfg.source}/${cfg.family}`);
    assert(cfg.files.length === 1 && cfg.files[0].weight === 600 && cfg.files[0].format === 'truetype', 'الوزن/الصيغة');
    assert(/^"My Brand", /.test(cfg.stack), `السلسلة: ${cfg.stack}`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('الرجوع الآمن عند غياب الخطوط (بدون رمي أخطاء)', async () => {
    const dir = makeTemp();
    const missing = fonts.loadFontConfig({
      appRoot: ROOT,
      env: { CONVERTER_FONT_DIR: path.join(dir, 'does-not-exist') },
    });
    assert(missing.available === false && missing.files.length === 0, 'مجلد مفقود = غير متاح');
    assert(missing.stack === missing.fallback && /Segoe UI/.test(missing.stack), `سلسلة الرجوع: ${missing.stack}`);
    assert(missing.family === 'IBM Plex Sans Arabic', 'العائلة الافتراضية محفوظة للفحص');
    const badManifest = path.join(dir, 'fonts.json');
    fs.writeFileSync(badManifest, '{ not valid json');
    const broken = fonts.loadFontConfig({ manifestPath: badManifest, env: {} });
    assert(broken.available === false && broken.stack === broken.fallback, 'بيان تالف = رجوع آمن');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('تنظيف العائلة/الاحتياط وتحديد الصيغة والوزن', async () => {
    assert(fonts.sanitizeFamily('  Bad "Family";{}<>  ') === 'Bad Family', 'تنظيف اسم العائلة');
    assert(fonts.sanitizeFamily('') === fonts.DEFAULT_FAMILY, 'اسم فارغ → الافتراضي');
    const fb = fonts.sanitizeFallback(undefined);
    assert(/Segoe UI/.test(fb) && /sans-serif/.test(fb), `الاحتياط الافتراضي: ${fb}`);
    assert(fonts.formatFromFile('a.otf') === 'opentype' && fonts.formatFromFile('a.ttf') === 'truetype', 'صيغ الملفات');
    assert(fonts.formatFromFile('a.woff2') === 'woff2' && fonts.formatFromFile('a.woff') === 'woff', 'woff');
    assert(fonts.weightFromFileName('MyFont-SemiBold.otf').weight === 600, 'SemiBold = 600');
    assert(fonts.weightFromFileName('MyFont-Black.otf').weight === 900, 'Black = 900');
    assert(fonts.weightFromFileName('unknown.otf').weight === 400, 'الافتراضي = 400');
  });

  await test('سكربت تسجيل الخطوط على ويندوز يستعمل AddFontResourceEx + HKCU', async () => {
    const cfg = fonts.loadFontConfig({ appRoot: ROOT, env: {} });
    const script = fonts.buildWindowsFontRegisterScript(cfg);
    assert(script.includes('AddFontResourceEx'), 'AddFontResourceEx موجود');
    assert(script.includes('0x001D'), 'بث WM_FONTCHANGE');
    assert(/HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts/.test(script), 'تسجيل HKCU');
    assert(script.includes('IBMPlexSansArabic-Bold.ttf'), 'أسماء ملفات الخط بالـ script');
    assert(/-not \(Test-Path -LiteralPath \$dest\)/.test(script) && !/Copy-Item[^\n]*-Force/.test(script), 'ما بيكتب فوق خط مركّب عند المستخدم');
    assert(script.includes("$ErrorActionPreference = 'SilentlyContinue'"), 'بدون أخطاء مزعجة');
  });

  await test('registerFontsWindows يشغّل PowerShell مخفياً بدون نافذة', async () => {
    const cfg = fonts.loadFontConfig({ appRoot: ROOT, env: {} });
    let spawnArgs = null;
    let spawnOpts = null;
    const fakeSpawn = (cmd, args, opts) => {
      spawnArgs = { cmd, args };
      spawnOpts = opts;
      const child = new EventEmitter();
      child.pid = 4321;
      child.unref = () => {};
      process.nextTick(() => child.emit('spawn'));
      return child;
    };
    const res = await fonts.registerFontsWindows(cfg, {
      platform: 'win32',
      spawnImpl: fakeSpawn,
      powershell: 'powershell.exe',
    });
    assert(res.ok === true && res.pid === 4321 && res.files === 4, `النتيجة: ${JSON.stringify(res)}`);
    assert(spawnOpts && spawnOpts.windowsHide === true && spawnOpts.detached === true && spawnOpts.stdio === 'ignore', 'خيارات التشغيل المخفي');
    const args = spawnArgs.args;
    assert(args.includes('-WindowStyle') && args.includes('Hidden') && args.includes('-NoProfile'), 'معاملات PowerShell');
    const encoded = args[args.indexOf('-EncodedCommand') + 1];
    const decoded = Buffer.from(encoded, 'base64').toString('utf16le');
    assert(decoded.includes('AddFontResourceEx') && decoded.includes('IBMPlexSansArabic-Bold.ttf'), 'الأمر المشفّر سليم');
  });

  await test('registerFontsWindows يتخطى الأنظمة غير ويندوز وغياب الملفات', async () => {
    const cfg = fonts.loadFontConfig({ appRoot: ROOT, env: {} });
    const mac = await fonts.registerFontsWindows(cfg, { platform: 'darwin' });
    assert(mac.ok === false && mac.skipped && mac.reason === 'not-windows', 'macOS skipped');
    const none = await fonts.registerFontsWindows({ family: 'x', files: [] }, { platform: 'win32' });
    assert(none.ok === false && none.skipped && none.reason === 'no-fonts', 'بدون ملفات skipped');
  });

  await test('registerFontsWindows يتعامل مع فشل بدء العملية بأمان', async () => {
    const cfg = fonts.loadFontConfig({ appRoot: ROOT, env: {} });
    const res = await fonts.registerFontsWindows(cfg, {
      platform: 'win32',
      spawnImpl: () => { throw new Error('spawn failed'); },
    });
    assert(res.ok === false && /spawn failed/.test(res.error || ''), `فشل محسوب: ${res.error}`);
  });

  console.log(failures === 0 ? '\nالخطوط سليمة' : `\n${failures} مشكلة`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error('FONTS TEST FAIL', err);
  process.exit(1);
});
