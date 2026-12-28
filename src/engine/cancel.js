'use strict';

/** إلغاء التحويل: خطأ مميّز (cancelled) حتى ما ينحسب فشل ملف */

function cancelError() {
  const err = new Error('تم إلغاء العملية.');
  err.cancelled = true;
  return err;
}

function throwIfCancelled(signal) {
  if (signal && signal.aborted) throw cancelError();
}

module.exports = { cancelError, throwIfCancelled };
