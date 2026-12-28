'use strict';

/**
 * يبني build/updating.bmp: بطاقة «جارٍ تثبيت التحديث» اللي بيعرضها المثبّت والبرنامج مسكّر.
 * بترتسم من نفس صفحة إشعار التحديث حتى يضل الشكل واحد.
 * الاستعمال: npx electron scripts/make-update-card.js
 */

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WIDTH = 360;
const HEIGHT = 77; // نفس المقاس المكتوب بـ build/installer.nsh

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'update-card-')));
app.disableHardwareAcceleration();

/** BMP 24-bit: الصيغة الوحيدة اللي بيقراها ويندوز مباشرة بدون مكتبات */
function toBmp(image) {
  const { width, height } = image.getSize();
  const src = image.toBitmap(); // BGRA من فوق لتحت
  const row = (width * 3 + 3) & ~3;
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
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      src.copy(out, 54 + (height - 1 - y) * row + x * 3, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  }
  return out;
}

async function build() {
  const win = new BrowserWindow({ width: WIDTH, height: 200, show: false, frame: false, webPreferences: { offscreen: true } });
  await win.loadFile(path.join(ROOT, 'src', 'ui', 'notice', 'index.html'));
  await win.webContents.executeJavaScript(`(async () => {
    const $ = (id) => document.getElementById(id);
    document.documentElement.style.background = '#151827'; // لون طرف البطاقة، حتى ما يبين خط أبيض إذا نقصت بكسل
    document.body.style.cssText = 'padding:0;align-items:flex-start';
    // الحواف والإطار من ويندوز نفسه
    $('card').style.cssText = 'width:${WIDTH}px;height:${HEIGHT}px;border:0;border-radius:0;box-shadow:none';
    $('title').textContent = 'جارٍ تثبيت التحديث';
    $('detail').textContent = 'البرنامج بيرجع يفتح لحاله خلال دقيقة تقريباً.';
    $('version').hidden = $('actions').hidden = true;
    $('card').hidden = false;
    await document.fonts.ready;
    await new Promise((resolve) => setTimeout(resolve, 500));
  })()`);
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: WIDTH, height: HEIGHT });
  const file = path.join(ROOT, 'build', 'updating.bmp');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, toBmp(image));
  console.log(`${file} ${image.getSize().width}x${image.getSize().height}`);
}

app.whenReady().then(build).then(() => app.exit(0), (err) => {
  console.error(err);
  app.exit(1);
});
