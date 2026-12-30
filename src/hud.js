'use strict';

/* حسابات نافذة الـ Dynamic Island لتنزيل الفيديو — بدون أي اعتماد على Electron
   عشان تنختبر بسهولة بـ Node. */

const HUD_WINDOW = {
  width: 460,
  height: 112,
  gap: 8,
};
/** أكتر من هيك بيبين كسطر «و2 غيرهم» (نفس الرقم بـ ui/hud/hud.js) */
const MAX_CARDS = 4;

/** ارتفاع النافذة حسب البطاقات. وحدة = 112 متل ما هو من زمان */
function hudHeight(cards) {
  const shown = cards.slice(0, MAX_CARDS);
  const total = shown.reduce((sum, card) => sum + (card.wrap ? 104 : 66), 0) + (cards.length > MAX_CARDS ? 30 : 0);
  return Math.max(HUD_WINDOW.height, total + 26);
}

function toFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * يحسب مكان نافذة الـ HUD بحيث تكون منتصفة أفقياً أعلى منطقة العمل (workArea)
 * للشاشة، مع ترك هامش صغير من الأعلى (gap).
 */
function computeHudBounds(workArea, width = HUD_WINDOW.width, height = HUD_WINDOW.height, gap = HUD_WINDOW.gap) {
  const area = workArea || {};
  const wa = {
    x: toFinite(area.x, 0),
    y: toFinite(area.y, 0),
    width: Math.max(1, toFinite(area.width, width)),
    height: Math.max(1, toFinite(area.height, height)),
  };
  const w = Math.max(1, toFinite(width, HUD_WINDOW.width));
  const h = Math.max(1, toFinite(height, HUD_WINDOW.height));
  const topGap = Math.max(0, toFinite(gap, HUD_WINDOW.gap));
  return {
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + topGap),
    width: w,
    height: h,
  };
}

function clampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/**
 * يبني سطر التفاصيل داخل الـ Dynamic Island من بيانات التنزيل الفعلية
 * (المرحلة/الدمج، السرعة، الوقت المتبقي، أو اسم الملف).
 */
function formatDownloadDetail({ note = '', speed = '', eta = '', fileName = '' } = {}) {
  const cleanNote = String(note || '').trim();
  if (cleanNote) return cleanNote;
  const cleanSpeed = String(speed || '').trim();
  const cleanEta = String(eta || '').trim();
  if (cleanSpeed && cleanEta) return `${cleanSpeed} · باقي ${cleanEta}`;
  if (cleanSpeed) return cleanSpeed;
  if (cleanEta) return `باقي ${cleanEta}`;
  return String(fileName || '').trim();
}

module.exports = {
  HUD_WINDOW,
  computeHudBounds,
  clampPercent,
  hudHeight,
  formatDownloadDetail,
};
