'use strict';

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['dist/**', 'test/out/**', 'node_modules/**', 'assets/bin/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      // أسلوب مش أخطاء: القيم الابتدائية قبل try، ورسائل المستخدم اللي بتخفي الخطأ الأصلي عن قصد
      'no-useless-assignment': 'off',
      'preserve-caught-error': 'off',
      'no-redeclare': ['error', { builtinGlobals: false }],
      // تنظيف أسماء الملفات بيحتاج أحرف التحكم
      'no-control-regex': 'off',
    },
  },
  { files: ['src/ui/**/*.js'], languageOptions: { sourceType: 'script', globals: globals.browser } },
  // هالملفات فيها كود بينفّذ جوّا صفحة
  { files: ['src/preload.js', 'test/**/*.js'], languageOptions: { globals: globals.browser } },
];
