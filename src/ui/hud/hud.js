'use strict';

const island = document.getElementById('island');
const hudTitle = document.getElementById('hudTitle');
const hudSub = document.getElementById('hudSub');
const hudMeta = document.getElementById('hudMeta');
const hudDetail = document.getElementById('hudDetail');
const hudEsc = document.getElementById('hudEsc');
const hudPercent = document.getElementById('hudPercent');
const hudFill = document.getElementById('hudFill');
const btnCancel = document.getElementById('btnCancel');
const btnOpen = document.getElementById('btnOpen');
const btnClose = document.getElementById('btnClose');

let currentFilePath = '';
let interactive = false;

function setInteractive(next) {
  const flag = !!next;
  if (interactive === flag) return;
  interactive = flag;
  if (window.hud && typeof window.hud.setInteractive === 'function') {
    window.hud.setInteractive(flag);
  }
}

function render(state) {
  if (!state || state.status === 'idle' || state.hidden) {
    island.classList.remove('is-visible');
    island.dataset.status = 'idle';
    setInteractive(false);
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
    hudMeta.hidden = false;
  } else {
    hudDetail.textContent = '';
    hudMeta.hidden = true;
  }

  const pct = Math.max(0, Math.min(100, Math.round(Number(state.percent) || 0)));
  if (status === 'downloading' && !state.indeterminate) {
    hudPercent.textContent = `${pct}%`;
    hudPercent.hidden = false;
  } else {
    hudPercent.textContent = '';
    hudPercent.hidden = true;
  }

  hudFill.style.width = `${status === 'done' || status === 'error' ? 100 : pct}%`;

  currentFilePath = state.filePath || '';
  btnCancel.hidden = !(status === 'preparing' || status === 'downloading');
  btnOpen.hidden = !(status === 'done' && currentFilePath);
  btnClose.hidden = !(status === 'done' || status === 'error');
}

/* نفعّل استقبال النقر فقط لما المؤشر يكون فوق زر ظاهر من أزرار الإجراء */
function syncHitTarget(target) {
  const hit = target && target.closest ? target.closest('[data-hit]') : null;
  const active = !!(hit && !hit.hidden && island.classList.contains('is-visible'));
  setInteractive(active);
}

document.addEventListener('pointermove', (e) => syncHitTarget(e.target), { passive: true });
document.addEventListener('mouseleave', () => setInteractive(false));
window.addEventListener('blur', () => setInteractive(false));

btnCancel.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  setInteractive(false);
  if (window.hud) window.hud.cancel();
});

btnOpen.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  setInteractive(false);
  if (window.hud) window.hud.reveal(currentFilePath);
});

btnClose.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  setInteractive(false);
  if (window.hud) window.hud.dismiss();
});

if (window.hud) {
  window.hud.onState(render);
  window.hud.ready().then(render).catch(() => {});
}
