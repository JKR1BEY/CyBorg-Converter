'use strict';

const path = require('path');

/** نفس فحص app.isPackaged، بس بينفع كمان بعملية المحرّك وبـ Node العادي */
const PACKAGED = !!process.versions.electron && path.basename(process.execPath).toLowerCase() !== 'electron.exe';

/**
 * متغيرات البيئة تبع الاختبار (CONVERTER_*): النسخة المنشورة بتتجاهلها.
 * نسخة مبنية للاختبار بس بتقراها: electron-builder -c.extraMetadata.testHooks=true
 * الاستثناء الوحيد CONVERTER_USER_DATA (main.js): مجلد بيانات منفصل حتى تنفحص النسخة المنشورة نفسها.
 */
const testEnv = !PACKAGED || require('../package.json').testHooks === true ? process.env : {};

module.exports = { testEnv };
