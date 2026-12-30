'use strict';

/* قائمة الفيديوهات لما الرابط يكون فيه أكتر من واحد. الصور والمعلومات الناقصة بتيجي بس للي ظاهر على الشاشة */

const $ = (id) => document.getElementById(id);
const list = $('list');
const all = $('all');
const done = $('done');
const cancel = $('cancel');

const MANY = 10;
let boxes = [];
let asking = false;

const picked = () => boxes.flatMap((box, i) => (box.checked ? [i] : []));
const selectable = () => boxes.filter((box) => !box.disabled);

function fill(row, { title, time, thumbnail, note, live }) {
  row.querySelector('.name').textContent = title;
  for (const [part, text] of [['.time', time], ['.note', note]]) {
    row.querySelector(part).textContent = text;
    row.querySelector(part).hidden = !text;
  }
  const img = row.querySelector('img');
  img.hidden = !thumbnail;
  if (thumbnail) img.src = thumbnail;
  const box = row.querySelector('input');
  box.disabled = live;
  box.checked = box.checked && !live;
}

/** السؤال بياخد مكان «تحديد الكل»، والأزرار نفسها بتصير نعم أو لأ */
function render() {
  const count = picked().length;
  const whole = count === selectable().length;
  asking = asking && count > 0;
  all.checked = count > 0 && whole;
  $('allRow').hidden = asking;
  $('ask').hidden = !asking;
  $('ask').textContent = asking ? `رح تحمّل ${whole ? 'كل القائمة' : 'فيديوهات كتير'} (${count}). متأكد؟` : '';
  done.disabled = !count;
  done.textContent = asking ? `إي، حمّل ${count}` : count > 1 ? `تنزيل ${count}` : 'تنزيل';
  cancel.textContent = asking ? 'رجوع' : 'إلغاء';
}

const watcher = new IntersectionObserver(
  (entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      watcher.unobserve(target);
      window.api.preview(Number(target.dataset.index)).then((info) => {
        if (!info) return;
        fill(target, info);
        render();
      });
    }
  },
  { root: list, rootMargin: '160px' }
);

function start({ summary, items }) {
  $('sub').textContent = summary;
  boxes = items.map((item, i) => {
    const row = $('row').content.firstElementChild.cloneNode(true);
    row.dataset.index = i;
    fill(row, item);
    list.append(row);
    if (!item.live) watcher.observe(row);
    return row.querySelector('input');
  });
  render();
}

list.addEventListener('change', () => {
  asking = false;
  render();
});

all.addEventListener('change', () => {
  for (const box of selectable()) box.checked = all.checked;
  render();
});

done.addEventListener('click', () => {
  const choice = picked();
  // قائمة كاملة أو عدد كبير: ما بتنزل بكبسة وحدة
  if (!asking && choice.length > 1 && (choice.length === selectable().length || choice.length > MANY)) {
    asking = true;
    render();
    return;
  }
  window.api.done(choice);
});

cancel.addEventListener('click', () => {
  if (!asking) {
    window.api.cancel();
    return;
  }
  asking = false;
  render();
});

$('close').addEventListener('click', () => window.api.cancel());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.api.cancel(); // متل Esc بشريط التنزيل: بتلغي كل شي
  if (e.key === 'Enter' && !e.repeat && !(e.target instanceof HTMLButtonElement)) done.click();
});

window.api.list().then(start);
