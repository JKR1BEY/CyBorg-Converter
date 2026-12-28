'use strict';

/**
 * قارئ ZIP من القرص مباشرة (بدون تحميل الأرشيف بالذاكرة) مع ZIP64.
 * كل ملف بينفحص حجمه و CRC32 وهو عم ينفك.
 */

const fsp = require('fs/promises');
const zlib = require('zlib');
const { Readable } = require('stream');
const { throwIfCancelled } = require('./cancel');

const MAX32 = 0xffffffff;
const MAX_DIRECTORY = 512 * 1024 * 1024;

class ZipError extends Error {
  /** @param {'bad'|'corrupt'|'password'} code */
  constructor(code, detail) {
    super(detail || code);
    this.zipCode = code;
  }
}

function decodeName(raw, utf8, extra) {
  // حقل الاسم بـ Unicode (Info-ZIP) إذا موجود وبيطابق الاسم الأصلي
  for (let p = 0; p + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(p);
    const len = extra.readUInt16LE(p + 2);
    const data = extra.subarray(p + 4, p + 4 + len);
    if (id === 0x7075 && data.length > 5 && data[0] === 1 && data.readUInt32LE(1) === zlib.crc32(raw)) {
      return data.subarray(5).toString('utf8');
    }
    p += 4 + len;
  }
  if (utf8) return raw.toString('utf8');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch (_) {
    return raw.toString('latin1');
  }
}

/** قيم ZIP64 الحقيقية بدل 0xFFFFFFFF (بالترتيب: الحجم، الحجم المضغوط، المكان) */
function applyZip64(e, extra) {
  for (let p = 0; p + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(p);
    const len = extra.readUInt16LE(p + 2);
    if (id === 1) {
      let q = p + 4;
      const end = Math.min(extra.length, q + len);
      for (const key of ['size', 'csize', 'offset']) {
        if (e[key] !== MAX32) continue;
        if (q + 8 > end) throw new ZipError('bad', 'zip64 extra');
        e[key] = Number(extra.readBigUInt64LE(q));
        q += 8;
      }
      return;
    }
    p += 4 + len;
  }
}

class ZipReader {
  constructor(handle, size) {
    this.handle = handle;
    this.size = size;
    this.entries = [];
  }

  static async open(filePath) {
    const handle = await fsp.open(filePath, 'r');
    try {
      const reader = new ZipReader(handle, (await handle.stat()).size);
      await reader._readDirectory();
      return reader;
    } catch (err) {
      await handle.close();
      if (err instanceof RangeError) throw new ZipError('bad', err.message);
      throw err;
    }
  }

  async close() {
    await this.handle.close();
  }

  async _read(position, length) {
    if (position < 0 || length < 0 || position + length > this.size) throw new ZipError('bad', 'range');
    const buf = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await this.handle.read(buf, done, length - done, position + done);
      if (!bytesRead) throw new ZipError('bad', 'eof');
      done += bytesRead;
    }
    return buf;
  }

  async _readDirectory() {
    const tailSize = Math.min(this.size, 22 + 0xffff);
    const tail = await this._read(this.size - tailSize, tailSize);
    let at = tail.length - 22;
    while (at >= 0 && !(tail.readUInt32LE(at) === 0x06054b50 && at + 22 + tail.readUInt16LE(at + 20) <= tail.length)) at -= 1;
    if (at < 0) throw new ZipError('bad', 'no end record');

    let count = tail.readUInt16LE(at + 10);
    let dirSize = tail.readUInt32LE(at + 12);
    let dirStart = tail.readUInt32LE(at + 16);
    let dirEnd = this.size - tailSize + at;

    if (count === 0xffff || dirSize === MAX32 || dirStart === MAX32) {
      const locatorAt = dirEnd - 20;
      const locator = locatorAt >= 0 ? await this._read(locatorAt, 20) : null;
      if (locator && locator.readUInt32LE(0) === 0x07064b50) {
        let recordAt = Number(locator.readBigUInt64LE(8));
        let record = recordAt + 56 <= this.size ? await this._read(recordAt, 56) : null;
        if (!record || record.readUInt32LE(0) !== 0x06064b50) {
          recordAt = locatorAt - 56; // بيانات زيادة قبل الأرشيف
          record = await this._read(recordAt, 56);
        }
        if (record.readUInt32LE(0) !== 0x06064b50) throw new ZipError('bad', 'zip64 record');
        count = Number(record.readBigUInt64LE(32));
        dirSize = Number(record.readBigUInt64LE(40));
        dirStart = Number(record.readBigUInt64LE(48));
        dirEnd = recordAt;
      }
    }

    // أرشيف قبله بيانات (مثل SFX): كل الأماكن مزاحة بنفس المقدار
    const shift = dirEnd - dirSize - dirStart;
    if (shift < 0 || dirSize > MAX_DIRECTORY) throw new ZipError('bad', 'directory');
    const dir = await this._read(dirStart + shift, dirSize);

    let p = 0;
    for (let i = 0; i < count; i += 1) {
      if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) throw new ZipError('bad', 'entry');
      const nameLen = dir.readUInt16LE(p + 28);
      const extraLen = dir.readUInt16LE(p + 30);
      const next = p + 46 + nameLen + extraLen + dir.readUInt16LE(p + 32);
      if (next > dir.length) throw new ZipError('bad', 'entry');
      const flags = dir.readUInt16LE(p + 8);
      const extra = dir.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
      const e = {
        name: decodeName(dir.subarray(p + 46, p + 46 + nameLen), !!(flags & 0x0800), extra),
        encrypted: !!(flags & 1),
        method: dir.readUInt16LE(p + 10),
        crc: dir.readUInt32LE(p + 16),
        csize: dir.readUInt32LE(p + 20),
        size: dir.readUInt32LE(p + 24),
        offset: dir.readUInt32LE(p + 42),
      };
      applyZip64(e, extra);
      e.offset += shift;
      const dosDir = dir.readUInt8(p + 5) === 0 && !!(dir.readUInt32LE(p + 38) & 0x10);
      e.dir = /[\\/]$/.test(e.name) || (dosDir && e.size === 0);
      this.entries.push(e);
      p = next;
    }
  }

  /** قراءة جزء من الأرشيف (createReadStream بيسكّر الـ handle لما ينتهي، ونحنا بدنا إياه لباقي الملفات) */
  async *_chunks(start, length) {
    for (let done = 0; done < length; ) {
      const chunk = await this._read(start + done, Math.min(1024 * 1024, length - done));
      done += chunk.length;
      yield chunk;
    }
  }

  /** محتوى ملف كأجزاء، مع فحص الحجم و CRC32 بالنهاية */
  async *stream(e, { signal } = {}) {
    if (e.encrypted) throw new ZipError('password');
    if (e.method !== 0 && e.method !== 8) throw new ZipError('bad', `method ${e.method}`);
    const local = await this._read(e.offset, 30);
    if (local.readUInt32LE(0) !== 0x04034b50) throw new ZipError('bad', 'local header');
    const start = e.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    if (start + e.csize > this.size) throw new ZipError('bad', 'range');

    let crc = 0;
    let size = 0;
    if (e.csize > 0) {
      const raw = Readable.from(this._chunks(start, e.csize), { objectMode: false });
      let source = raw;
      if (e.method === 8) {
        source = zlib.createInflateRaw();
        raw.on('error', (err) => source.destroy(err));
        raw.pipe(source);
      }
      try {
        for await (const chunk of source) {
          throwIfCancelled(signal);
          size += chunk.length;
          // أكبر من المعلن = أرشيف تالف أو مفخخ
          if (size > e.size) throw new ZipError('corrupt', 'size');
          crc = zlib.crc32(chunk, crc);
          yield chunk;
        }
      } catch (err) {
        if (err && /^(Z_|ERR_ZLIB)/.test(String(err.code || ''))) throw new ZipError('corrupt', err.message);
        throw err;
      } finally {
        raw.destroy();
        if (source !== raw) source.destroy();
      }
    }
    if (size !== e.size || crc !== e.crc) throw new ZipError('corrupt', 'crc');
  }
}

module.exports = { ZipReader, ZipError };
