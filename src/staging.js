'use strict';

/**
 * سجل صغير بمجلدات التنزيل المؤقتة (.fctmp-dl-*) المفتوحة حالياً، حتى ننضّفها
 * عند التشغيل التالي إذا البرنامج انطفى قبل ما يخلص. منمسح بس مجلد مسجّل عندنا
 * واسمه بنفس النمط — ما منفتّش بمجلدات المستخدم.
 */

const fs = require('fs');
const path = require('path');
const { tempBases } = require('./paths');

const STAGING_NAME = /^\.fctmp-dl-\d+-[0-9a-z]+-[0-9a-f]{8}$/;
const JOB_TEMP_NAME = /^[a-z0-9_-]{1,24}-[a-z0-9]{6}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

class StagingRegistry {
  constructor(file) {
    this.file = file;
  }

  list() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(data) ? data.filter((d) => typeof d === 'string') : [];
    } catch (_) {
      return [];
    }
  }

  _write(dirs) {
    try {
      if (dirs.length) fs.writeFileSync(this.file, JSON.stringify(dirs));
      else fs.rmSync(this.file, { force: true });
    } catch (_) {
      /* السجل تحسين فقط — ما منوقف التنزيل عشانه */
    }
  }

  add(dir) {
    this._write([...this.list().filter((d) => d !== dir), dir]);
  }

  /** بعد التنظيف: إذا المجلد لسا موجود (ملف مقفول) منخليه مسجّل للمرة الجاية */
  done(dir) {
    if (fs.existsSync(dir)) return;
    this._write(this.list().filter((d) => d !== dir));
  }

  /** عند بداية التشغيل فقط (قبل أي تنزيل) */
  async cleanup() {
    const stale = this.list();
    const kept = [];
    let removed = 0;
    for (const dir of stale) {
      if (!path.isAbsolute(dir) || !STAGING_NAME.test(path.basename(dir))) continue;
      let st = null;
      try {
        st = await fs.promises.lstat(dir);
      } catch (_) {
        // القرص مفصول (فلاشة) — نجرّب المرة الجاية؛ أما إذا القرص موجود فالمجلد انمسح
        if (!fs.existsSync(path.parse(dir).root)) kept.push(dir);
        continue;
      }
      if (!st.isDirectory()) continue;
      try {
        await fs.promises.rm(dir, { recursive: true, force: true });
        removed += 1;
      } catch (_) {
        kept.push(dir);
      }
    }
    // ممكن يكون بلّش تنزيل جديد خلال التنظيف
    const added = this.list().filter((d) => !stale.includes(d));
    this._write([...kept, ...added]);
    return removed;
  }
}

/** مجلدات عمل قديمة بمجلد البرنامج المؤقت (أقدم من يوم = أكيد من تشغيل سابق) */
async function cleanupJobTemps(now = Date.now(), bases = tempBases()) {
  let removed = 0;
  for (const base of bases) {
    let entries = [];
    try {
      entries = await fs.promises.readdir(base, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || !JOB_TEMP_NAME.test(ent.name)) continue;
      const dir = path.join(base, ent.name);
      try {
        const st = await fs.promises.stat(dir);
        if (now - st.mtimeMs < DAY_MS) continue;
        await fs.promises.rm(dir, { recursive: true, force: true });
        removed += 1;
      } catch (_) {
        /* تجاهل */
      }
    }
  }
  return removed;
}

module.exports = { StagingRegistry, cleanupJobTemps };
