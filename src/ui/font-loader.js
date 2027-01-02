'use strict';

/* يطبّق إعداد الخط المركزي القادم من المين على كل واجهة (الإعدادات/الدولاب/الـ HUD).
   - الخط الأساسي «IBM Plex Sans Arabic» محمّل أصلاً عبر fonts.css من assets/fonts.
   - إذا في بيان مخصّص (CONVERTER_FONT_MANIFEST / DIR / FILE) نضيف @font-face accordingly.
   - إذا الملف مفقود أو الـ API غير متاح، CSS الاحتياطي يخلّي الخط Segoe UI/Tahoma بدون أخطاء. */
(function applyAppFont() {
  const root = document.documentElement;
  if (!root) return;

  root.dataset.fontsReady = '0';

  function markFallback() {
    root.dataset.fontSource = root.dataset.fontSource || 'fallback';
    root.dataset.fontAvailable = root.dataset.fontAvailable || '0';
    root.dataset.fontsReady = '1';
  }

  function apply(cfg) {
    if (!cfg || typeof cfg !== 'object' || !cfg.family) {
      markFallback();
      return;
    }

    const family = String(cfg.family).replace(/["'\\;{}<>]/g, '').trim() || 'IBM Plex Sans Arabic';
    const fallback = String(cfg.fallback || '"Segoe UI", "Tahoma", "Arial", sans-serif');
    const stack = String(cfg.stack || `"${family}", ${fallback}`);
    root.style.setProperty('--app-font', stack);
    root.dataset.appFont = family;
    root.dataset.fontSource = cfg.source || 'bundled';
    root.dataset.fontAvailable = cfg.available ? '1' : '0';

    try {
      const old = document.getElementById('app-font-custom');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      if (cfg.custom && cfg.available && Array.isArray(cfg.files) && cfg.files.length) {
        const rules = cfg.files.map((f) => {
          const ff = String(f.url || '').replace(/"/g, '%22');
          const weight = Number(f.weight) || 400;
          const style = f.style === 'italic' ? 'italic' : 'normal';
          const format = String(f.format || 'opentype').replace(/[^a-z0-9]/gi, '') || 'opentype';
          return `@font-face{font-family:"${family}";src:url("${ff}") format("${format}");font-weight:${weight};font-style:${style};font-display:swap;}`;
        });
        const styleEl = document.createElement('style');
        styleEl.id = 'app-font-custom';
        styleEl.textContent = rules.join('\n');
        (document.head || root).appendChild(styleEl);
      }
    } catch (_) {
      /* تجاهل: نكمل بالخط الاحتياطي */
    }

    try {
      if (document.fonts && typeof document.fonts.load === 'function') {
        const jobs = cfg.available !== false
          ? [
              document.fonts.load(`400 12px "${family}"`, 'أبج'),
              document.fonts.load(`700 12px "${family}"`, 'أبج'),
            ]
          : [];
        Promise.all(jobs.map((p) => Promise.resolve(p).catch(() => null)))
          .then(() => (document.fonts.ready ? document.fonts.ready : null))
          .then(() => {
            root.dataset.fontsReady = '1';
            root.classList.add('fonts-ready');
          })
          .catch(markFallback);
      } else {
        root.dataset.fontsReady = '1';
      }
    } catch (_) {
      markFallback();
    }
  }

  function readConfig() {
    let api = null;
    try {
      api = window.api || window.hud || null;
    } catch (_) {
      api = null;
    }
    if (!api || typeof api.getFontConfig !== 'function') {
      markFallback();
      return;
    }
    let maybe = null;
    try {
      maybe = api.getFontConfig();
    } catch (_) {
      markFallback();
      return;
    }
    if (maybe && typeof maybe.then === 'function') {
      maybe.then(apply).catch(markFallback);
    } else if (maybe) {
      apply(maybe);
    } else {
      markFallback();
    }
  }

  readConfig();
})();
