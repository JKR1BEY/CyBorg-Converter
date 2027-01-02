'use strict';

/* فتح الناتج بعد ما يخلص: «فتح الملف» و«فتح المجلد» من الشريط ومن بطاقة التحويل ومن الإشعار.
   بيرجّع '' إذا زبط، أو الرسالة اللي لازم يشوفها المستخدم. كل فشل بينكتب بالسجل. */

const fsp = require('fs').promises;
const path = require('path');
const { normalizePath } = require('./paths');

const GONE = 'الملف لم يعد موجودًا';
const FAILED = 'ما قدرنا نفتحه. التفاصيل بالسجل.';

/** @returns {Promise<'file' | 'folder' | ''>} '' = مش موجود (أو القرص انفصل) */
async function kindAt(target) {
  try {
    return (await fsp.stat(target)).isDirectory() ? 'folder' : 'file';
  } catch (_) {
    return '';
  }
}

/** @param {{ shell: Electron.Shell, report: Function, diag: Function }} o */
function createOpener({ shell, report, diag }) {
  async function launch(action, target) {
    const problem = await shell.openPath(target);
    if (!problem) return '';
    report(`open-${action}`, new Error(problem), { path: target });
    return FAILED;
  }

  /** الملف محدد جوّا مجلده. والناتج المجلد (فك أرشيف) بينفتح هو نفسه */
  async function folder(filePath) {
    const target = normalizePath(filePath);
    const kind = target && (await kindAt(target));
    const parent = target && path.dirname(target);
    const found = kind || ((await kindAt(parent || '')) === 'folder' ? 'parent' : '');
    diag('open-folder', { path: target, found: found || 'nothing' });
    if (!found) return GONE;
    if (found === 'file') {
      shell.showItemInFolder(target);
      return '';
    }
    return launch('folder', found === 'parent' ? parent : target);
  }

  async function file(filePath) {
    const target = normalizePath(filePath);
    const found = target && (await kindAt(target));
    diag('open-file', { path: target, found: found || 'nothing' });
    return found ? launch('file', target) : GONE;
  }

  /** @param {'folder' | 'file'} action */
  return async function open(action, filePath) {
    try {
      return await (action === 'file' ? file : folder)(filePath);
    } catch (err) {
      report(`open-${action}`, err, { path: String(filePath || '') });
      return FAILED;
    }
  };
}

module.exports = { createOpener, GONE, FAILED };
