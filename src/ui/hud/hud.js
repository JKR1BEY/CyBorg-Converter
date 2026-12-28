'use strict';

/* الـ Dynamic Island للتنزيل والتحويل الطويل: للعرض فقط — شفاف للنقرات وما بياخد تركيز أبداً.
   الإلغاء عبر Esc (اختصار عام) أو من main عبر IPC؛ ما في أزرار قابلة للنقر
   حتى ما يحجب أي نقرة عن النوافذ اللي تحته. */

const island = document.getElementById('island');
const hudTitle = document.getElementById('hudTitle');
const hudSub = document.getElementById('hudSub');
const hudMeta = document.getElementById('hudMeta');
const hudDetail = document.getElementById('hudDetail');
const hudEsc = document.getElementById('hudEsc');
const hudEscText = document.getElementById('hudEscText');
const hudPercent = document.getElementById('hudPercent');
const hudFill = document.getElementById('hudFill');

function render(state) {
  if (!state || state.status === 'idle' || state.hidden) {
    island.classList.remove('is-visible');
    island.dataset.status = 'idle';
    return;
  }

  const status = state.status || 'preparing';
  island.dataset.status = status;
  island.dataset.indeterminate = state.indeterminate ? '1' : '0';
  island.classList.add('is-visible');

  hudTitle.textContent = state.title || 'تنزيل فيديو';

  if (state.sub) {
    hudSub.textContent = state.sub;
    hudSub.hidden = false;
  } else {
    hudSub.textContent = '';
    hudSub.hidden = true;
  }

  const showEsc = status === 'preparing' || status === 'downloading';
  const detailText = state.detail || '';
  if (detailText || showEsc) {
    hudDetail.textContent = detailText;
    hudEsc.hidden = !showEsc;
    hudEscText.textContent = ` ${state.escHint || 'للإلغاء'}`;
    hudMeta.hidden = false;
  } else {
    hudDetail.textContent = '';
    hudMeta.hidden = true;
  }

  const pctRaw = Math.max(0, Math.min(100, Number(state.percent) || 0));
  const pct = Math.round(pctRaw);
  const showPct =
    (status === 'downloading' && !state.indeterminate) ||
    status === 'done';
  if (showPct) {
    hudPercent.textContent = `${status === 'done' ? 100 : pct}%`;
    hudPercent.hidden = false;
  } else {
    hudPercent.textContent = '';
    hudPercent.hidden = true;
  }

  hudFill.style.width = `${status === 'done' || status === 'error' ? 100 : pctRaw.toFixed(1)}%`;
}

if (window.hud) {
  window.hud.onState(render);
  window.hud.ready().then(render).catch(() => {});
}
