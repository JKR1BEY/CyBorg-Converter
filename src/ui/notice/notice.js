'use strict';

/* إشعار التحديث وانتهاء الحد اليومي: للعرض وإرسال ضغطة الزر بس — كل المنطق بـ main */

const $ = (id) => document.getElementById(id);

const VIEWS = {
  available: { title: 'إصدار جديد متوفر', detail: 'بيتنزّل ويتثبّت لحاله. البرنامج بيسكّر حوالي دقيقة وبيرجع يفتح، وإعداداتك بتضل متل ما هي.', primary: ['تحديث', 'update'], secondary: ['لاحقاً', 'later'] },
  manual: { title: 'إصدار جديد متوفر', detail: 'نسخة NoInstall ما بتحدّث حالها — نزّل الجديدة من الصفحة.', primary: ['صفحة التنزيل', 'page'], secondary: ['لاحقاً', 'later'] },
  downloading: { title: 'جارٍ تنزيل التحديث', secondary: ['إخفاء', 'hide'] },
  waiting: { title: 'التحديث جاهز', detail: 'رح يتثبّت أول ما تخلص العملية الحالية.', secondary: ['إخفاء', 'hide'] },
  installing: { title: 'جارٍ تثبيت التحديث', detail: 'البرنامج رح يسكّر ويرجع يفتح لحاله خلال دقيقة تقريباً.' },
  updated: { title: 'تم التحديث', detail: 'البرنامج شغّال جنب الساعة، وإعداداتك متل ما هي.', primary: ['فتح الإعدادات', 'settings'], secondary: ['حسناً', 'hide'] },
  limit: { secondary: ['حسناً', 'hide'] }, // العنوان والشرح بيجوا من main
  error: { title: 'ما تم التحديث', primary: ['جرّب مرة تانية', 'update'], secondary: ['لاحقاً', 'later'] },
};

function setButton(button, spec) {
  button.hidden = !spec;
  if (!spec) return;
  button.textContent = spec[0];
  button.dataset.action = spec[1];
}

/** النافذة على قد البطاقة، حتى ما تحجب نقرات عن اللي وراها */
function fit() {
  if (!$('card').hidden) window.notice.resize($('card').offsetHeight + 32);
}

function render(state) {
  const view = state && VIEWS[state.status];
  $('card').hidden = !view;
  if (!view) return;
  $('card').dataset.status = state.status;
  $('title').textContent = view.title || state.title || '';
  $('version').textContent = state.version ? `v${state.version}` : '';
  $('version').hidden = !state.version;

  const downloading = state.status === 'downloading';
  const percent = Math.round(Math.max(0, Math.min(100, Number(state.percent) || 0)));
  $('detail').textContent = downloading ? `${percent}%` : state.message || view.detail || '';
  $('bar').hidden = !downloading;
  $('bar').setAttribute('aria-valuenow', String(percent));
  $('fill').style.width = `${percent}%`;

  setButton($('primary'), state.canUpgrade ? ['ترقية إلى داعم', 'upgrade'] : view.primary);
  setButton($('secondary'), view.secondary);
  $('actions').hidden = !view.primary && !view.secondary;
  fit();
}

for (const id of ['primary', 'secondary']) {
  $(id).addEventListener('click', () => window.notice.action($(id).dataset.action));
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('secondary').hidden) window.notice.action($('secondary').dataset.action);
});

document.fonts.ready.then(fit);
window.notice.onState(render);
window.notice.ready().then(render).catch(() => {});
