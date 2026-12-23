'use strict';

/** طباعة HTML كـ PDF عبر Chromium المدمج ب Electron (بدون وورد/LibreOffice). */

const { BrowserWindow } = require('electron');
const fs = require('fs/promises');
const path = require('path');
const {
  createJobTemp,
  removeJobTemp,
  logError,
  driveLabel,
  normalizePath,
} = require('./paths');

/**
 * @param {string} html
 * @param {{ tempDir?: string, getTempDir?: () => Promise<string> }} [opts]
 * @returns {Promise<Buffer>}
 */
async function renderHtmlToPdf(html, opts = {}) {
  let base = null;
  let ownsBase = false;
  if (opts && typeof opts.getTempDir === 'function') {
    base = normalizePath(await opts.getTempDir());
  } else if (opts && opts.tempDir) {
    base = normalizePath(opts.tempDir);
  } else {
    base = await createJobTemp('print');
    ownsBase = true;
  }
  await fs.mkdir(base, { recursive: true });
  const tmp = path.join(base, `print-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`);
  let win = null;
  try {
    await fs.writeFile(tmp, html, 'utf8');
    win = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: {
        sandbox: false,
        javascript: false,
        backgroundThrottling: false,
      },
    });
    await win.loadFile(tmp);
    // لحظة صغيرة عشان الصور (data URLs) تكون جاهزة للطباعة
    await new Promise((r) => setTimeout(r, 200));
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.6, bottom: 0.6, left: 0.7, right: 0.7 },
    });
  } catch (err) {
    logError('print-pdf', err, { path: tmp, drive: driveLabel(tmp) });
    throw err;
  } finally {
    try {
      if (win) win.destroy();
    } catch (_) {
      /* تجاهل */
    }
    await fs.unlink(tmp).catch(() => {});
    if (ownsBase) await removeJobTemp(base);
  }
}

module.exports = { renderHtmlToPdf };
