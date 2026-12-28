'use strict';

/**
 * توقيع ملفات التحديث (Ed25519).
 *
 *   node scripts/sign-release.js --init   مرة وحدة: يولّد المفتاحين
 *   node scripts/sign-release.js          بعد كل بناء: يوقّع Setup و Portable داخل dist
 *
 * المفتاح الخاص بيتخزّن برّا المشروع (~/.cyborg-converter/update-private.pem أو CONVERTER_SIGN_KEY).
 * إذا ضاع، النسخ المثبّتة ما رح تقبل أي تحديث جديد — لازم نسخة احتياطية منه، وما بينرفع لأي مكان.
 * ملفات ‎.sig لازم تنرفع مع ملفات الإصدار على GitHub.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PUBLIC_KEY_FILE, hashFile, signatureMessage, verifySignature } = require('../src/updater');

const keyFile = process.env.CONVERTER_SIGN_KEY || path.join(os.homedir(), '.cyborg-converter', 'update-private.pem');

function init(publicFile = PUBLIC_KEY_FILE) {
  if (fs.existsSync(keyFile)) throw new Error(`المفتاح الخاص موجود أصلاً: ${keyFile}`);
  if (fs.existsSync(publicFile)) throw new Error(`المفتاح العام موجود أصلاً: ${publicFile}`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
  console.log(`المفتاح الخاص: ${keyFile}\nالمفتاح العام: ${publicFile}\nاحفظ نسخة احتياطية من المفتاح الخاص بمكان آمن.`);
}

async function sign(distDir, version, publicFile = PUBLIC_KEY_FILE) {
  const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
  const publicKey = fs.readFileSync(publicFile, 'utf8');
  for (const kind of ['Setup', 'Portable']) {
    const name = `FileConverter-${kind}-${version}.exe`;
    const file = path.join(distDir, name);
    const message = signatureMessage({ version, name, sha512: await hashFile(file, 'sha512') });
    const signature = crypto.sign(null, message, privateKey).toString('base64');
    // المفتاح الخاص لازم يطابق المفتاح المدمج، وإلا كل المستخدمين رح يرفضوا التحديث
    if (!verifySignature(message, signature, publicKey)) throw new Error('المفتاح الخاص ما بيطابق المفتاح العام المدمج.');
    fs.writeFileSync(`${file}.sig`, `${signature}\n`);
    console.log(`✓ ${name}.sig`);
  }
}

module.exports = { init, sign };

if (require.main === module) {
  const run = process.argv.includes('--init')
    ? async () => init()
    : () => sign(path.join(__dirname, '..', 'dist'), require('../package.json').version);
  run().catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  });
}
