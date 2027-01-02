'use strict';

/* الـ Dynamic Island للتنزيل والتحويل الطويل: بطاقة لكل عملية، شفافة للنقرات وما بتاخد تركيز أبداً،
   حتى ما تحجب أي نقرة عن النوافذ اللي تحتها. الأزرار (إلغاء، فتح الملف…) هي المكان الوحيد القابل للنقر:
   main بتبعت مكان المؤشر، ونحنا منقول إذا تحته زر فبتوقف الشفافية. */

const MAX_CARDS = 4; // نفس الرقم بـ src/hud.js
const stage = document.getElementById('stage');
const template = document.getElementById('card');
const more = document.getElementById('hudMore');
const cards = new Map(); // key → عنصر البطاقة

window.hud.onCursor(({ x, y }) => {
  const under = document.elementFromPoint(x, y);
  window.hud.overButton(!!(under && under.closest('button')));
});

/** ويندوز بيبلع «ضغط الزر» أحياناً لأن النافذة ما بتاخد تركيز، وبيوصل «رفع الزر» لحاله وبلا click. فمنعتمد على الرفع */
function clickable(button, onClick) {
  let released = -Infinity;
  button.addEventListener('mouseup', (e) => {
    if (e.button !== 0) return;
    released = e.timeStamp;
    onClick();
  });
  button.addEventListener('click', (e) => {
    if (e.timeStamp - released > 500) onClick(); // نفس النقرة ما بتنحسب مرتين
  });
}

function createCard(key) {
  const el = template.content.firstElementChild.cloneNode(true);
  const cancel = el.querySelector('.hud-cancel');
  clickable(cancel, () => {
    cancel.hidden = true;
    window.hud.cancel(key);
  });
  stage.insertBefore(el, more);
  cards.set(key, el);
  requestAnimationFrame(() => el.classList.add('is-visible'));
  return el;
}

function showActions(el, key, actions) {
  const box = el.querySelector('.hud-actions');
  const wanted = JSON.stringify(actions);
  if (box.dataset.actions === wanted) return;
  box.dataset.actions = wanted;
  box.replaceChildren(
    ...actions.map(({ id, label }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'hud-action';
      button.tabIndex = -1;
      button.dataset.action = id;
      button.textContent = label;
      clickable(button, () => window.hud.action(key, id));
      return button;
    })
  );
  box.hidden = !actions.length;
}

function renderCard(el, state) {
  const part = (name) => el.querySelector(`.${name}`);
  const status = state.status || 'preparing';
  el.dataset.status = status;
  el.dataset.indeterminate = state.indeterminate ? '1' : '0';
  el.dataset.wrap = state.wrap ? '1' : '0';

  part('hud-title').textContent = state.title || 'تنزيل فيديو';
  part('hud-sub').textContent = state.sub || '';
  part('hud-sub').hidden = !state.sub;

  const thumb = part('lead-thumb');
  if (state.thumb && thumb.getAttribute('src') !== state.thumb) thumb.src = state.thumb;
  thumb.hidden = !state.thumb;
  el.dataset.thumb = state.thumb ? '1' : '0';

  const running = status === 'preparing' || status === 'downloading' || status === 'queued';
  const showEsc = running && state.esc !== false;
  part('hud-detail').textContent = state.detail || '';
  part('hud-esc').hidden = !showEsc;
  part('hud-esc-text').textContent = ` ${state.escHint || 'للإلغاء'}`;
  part('hud-meta').hidden = !(state.detail || showEsc);

  part('hud-cancel').hidden = !(running && state.canCancel);
  showActions(el, state.key, state.actions || []);

  const percent = Math.max(0, Math.min(100, Number(state.percent) || 0));
  const showPercent = (status === 'downloading' && !state.indeterminate) || (status === 'done' && !(state.actions || []).length);
  part('hud-percent').textContent = showPercent ? `${status === 'done' ? 100 : Math.round(percent)}%` : '';
  part('hud-percent').hidden = !showPercent;
  part('hud-fill').style.width = `${status === 'done' || status === 'error' ? 100 : percent.toFixed(1)}%`;
}

function render(view) {
  const list = (view && view.cards) || [];
  const shown = list.slice(0, MAX_CARDS);
  for (const [key, el] of cards) {
    if (shown.some((state) => state.key === key)) continue;
    el.remove();
    cards.delete(key);
  }
  for (const state of shown) renderCard(cards.get(state.key) || createCard(state.key), state);
  more.hidden = list.length <= MAX_CARDS;
  more.textContent = more.hidden ? '' : `و${list.length - MAX_CARDS} غيرهم بالدور`;
}

window.hud.onState(render);
window.hud.ready().then(render).catch(() => {});
