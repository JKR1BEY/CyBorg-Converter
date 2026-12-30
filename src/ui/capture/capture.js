'use strict';

/* شريط فوق الصفحة المعزولة. ما إله أي اتصال مع البرنامج: الإلغاء هو إغلاق النافذة نفسها */

document.getElementById('host').textContent = new URLSearchParams(location.search).get('host') || '';
document.getElementById('cancel').addEventListener('click', () => window.close());
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.close();
});
