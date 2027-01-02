'use strict';

/**
 * كل الاختبارات الآمنة بأمر واحد — npm test
 * (بدون e2e و filecheck و hook و clipboard:electron: هدول بيحرّكوا الماوس أو بيغيّروا الحافظة)
 * كل سطر بيشتغل بالترتيب، والأسطر مع بعض. اللي بيكتبوا بـ test/out لازم يضلوا بنفس السطر.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const CHAINS = [
  ['engine', 'docx', 'matrix', 'host'],
  ['zip', 'convertsafety', 'diagscrub', 'shortcuts', 'wheelsettings', 'toolformats', 'prefs', 'limits'],
  ['ui', 'settings'],
  ['lifecycle', 'clipboard', 'fonts', 'videojob', 'downloadjobs', 'corefive', 'netguard', 'ytdlpupdate'],
  ['download', 'sites'],
  ['capture', 'picker', 'opener', 'saveplace'],
  ['autoupdate', 'updater', 'drives', 'save'],
];

const scripts = require('../package.json').scripts;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'converter-test-'));
const env = { ...process.env, CONVERTER_TEST_DESKTOP: temp };
let failed = 0;

function run(name) {
  const [tool, ...args] = scripts[`test:${name}`].split(' ');
  const bin = tool === 'electron' ? require('electron') : process.execPath;
  const started = Date.now();
  return new Promise((resolve) => {
    let output = '';
    const child = spawn(bin, args, { cwd: path.join(__dirname, '..'), env, windowsHide: true });
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', (err) => (output += err.message));
    child.on('close', (code) => {
      if (code !== 0) failed += 1;
      console.log(`${code === 0 ? '✓' : '✗'} ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
      if (code !== 0) console.log(output.slice(-6000));
      resolve();
    });
  });
}

(async () => {
  await Promise.all(
    CHAINS.map(async (chain) => {
      for (const name of chain) await run(name);
    })
  );
  fs.rmSync(temp, { recursive: true, force: true });
  console.log(failed ? `❌ فشل ${failed}` : '✅ كل الاختبارات نجحت');
  process.exit(failed ? 1 : 0);
})();
