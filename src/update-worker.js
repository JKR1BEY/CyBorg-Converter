'use strict';

/**
 * شغل التحديث الثقيل بخيط لحاله: تشغيل ملف كبير أول مرة بيوقف الخيط ثواني (برنامج الحماية بيفحصه)،
 * وحساب البصمات بياخد معالج. لو صاروا بالعملية الرئيسية كانت كل النوافذ بتتجمّد معهم.
 */

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { parentPort, workerData } = require('worker_threads');

const done = (data) => parentPort.postMessage({ type: 'done', ...data });

function run({ file, args, env, detached }) {
  const child = spawn(file, args, { detached, stdio: 'ignore', windowsHide: true, env: { ...process.env, ...env }, cwd: path.dirname(file) });
  child.once('error', (err) => done({ error: err.message, code: err.code || '' }));
  child.once('spawn', () => {
    parentPort.postMessage({ type: 'spawn', pid: child.pid });
    if (detached) {
      child.unref();
      done({});
    }
  });
  child.once('exit', (exitCode) => done({ exitCode }));
}

function hashOne(file, algorithm) {
  const hash = crypto.createHash(algorithm);
  const fd = fs.openSync(file, 'r');
  try {
    const block = Buffer.allocUnsafe(4 * 1024 * 1024);
    for (let n; (n = fs.readSync(fd, block, 0, block.length, null)) > 0; ) hash.update(block.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function hash({ files, algorithm }) {
  try {
    done({ hashes: files.map((file) => hashOne(file, algorithm)) });
  } catch (err) {
    done({ error: err.message, code: err.code || '' });
  }
}

({ run, hash })[workerData.task](workerData);
