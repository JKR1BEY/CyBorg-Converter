'use strict';

/**
 * كاتب ZIP بيكتب على القرص أول بأول (ذاكرة ثابتة مهما كبر الملف) مع دعم ZIP64.
 * رأس كل ملف بينكتب مبدئياً وبعدها منرجع نعبّي الحجم و CRC — فالناتج بيفتح بكل البرامج.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const zlib = require('zlib');
const { throwIfCancelled } = require('./cancel');

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
/** فوق هالحجم منحجز مكان ZIP64 بالرأس (هامش أمان لو الضغط كبّر الملف شوي) */
const ZIP64_FROM = 0xf0000000;
const FLAG_UTF8 = 0x0800;

function dosTime(date) {
  const d = date instanceof Date && !isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(2107, d.getFullYear());
  if (year < 1980) return { time: 0, date: 0x21 };
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

class ZipWriter {
  constructor(handle, { signal, zip64From = ZIP64_FROM } = {}) {
    this.handle = handle;
    this.signal = signal;
    this.zip64From = zip64From;
    this.offset = 0;
    this.entries = [];
  }

  static async create(outPath, opts) {
    return new ZipWriter(await fsp.open(outPath, 'w'), opts);
  }

  async _write(buf, position = this.offset) {
    let done = 0;
    while (done < buf.length) {
      const { bytesWritten } = await this.handle.write(buf, done, buf.length - done, position + done);
      done += bytesWritten;
    }
    if (position === this.offset) this.offset += buf.length;
  }

  _localHeader(e) {
    const extra = e.zip64 ? 20 : 0;
    const h = Buffer.alloc(30 + e.name.length + extra);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(e.zip64 ? 45 : 20, 4);
    h.writeUInt16LE(FLAG_UTF8, 6);
    h.writeUInt16LE(e.method, 8);
    h.writeUInt16LE(e.time, 10);
    h.writeUInt16LE(e.date, 12);
    h.writeUInt32LE(e.crc, 14);
    h.writeUInt32LE(e.zip64 ? MAX32 : e.csize, 18);
    h.writeUInt32LE(e.zip64 ? MAX32 : e.size, 22);
    h.writeUInt16LE(e.name.length, 26);
    h.writeUInt16LE(extra, 28);
    e.name.copy(h, 30);
    if (e.zip64) {
      const p = 30 + e.name.length;
      h.writeUInt16LE(1, p);
      h.writeUInt16LE(16, p + 2);
      h.writeBigUInt64LE(BigInt(e.size), p + 4);
      h.writeBigUInt64LE(BigInt(e.csize), p + 12);
    }
    return h;
  }

  _entry(name, date, extra) {
    const buf = Buffer.from(name, 'utf8');
    if (buf.length > MAX16) throw new Error(`مسار الملف طويل كتير: ${name.slice(-60)}`);
    return { name: buf, ...dosTime(date), method: 0, crc: 0, size: 0, csize: 0, zip64: false, dir: false, offset: this.offset, ...extra };
  }

  async addDirectory(name, date) {
    throwIfCancelled(this.signal);
    const e = this._entry(`${name.replace(/\/+$/, '')}/`, date, { dir: true });
    await this._write(this._localHeader(e));
    this.entries.push(e);
  }

  /**
   * @param {AsyncIterable<Buffer>|Iterable<Buffer>} source
   * @param {{date?: Date, store?: boolean, sizeHint?: number, onBytes?: (n: number) => void}} opts
   */
  async addStream(name, source, { date, store = false, sizeHint = 0, onBytes } = {}) {
    throwIfCancelled(this.signal);
    const e = this._entry(name, date, { method: store ? 0 : 8, zip64: sizeHint >= this.zip64From });
    await this._write(this._localHeader(e));

    const self = this;
    async function* counted() {
      for await (const chunk of source) {
        throwIfCancelled(self.signal);
        e.crc = zlib.crc32(chunk, e.crc);
        e.size += chunk.length;
        if (onBytes) onBytes(chunk.length);
        yield chunk;
      }
    }

    const sink = async (chunks) => {
      for await (const chunk of chunks) {
        throwIfCancelled(this.signal);
        e.csize += chunk.length;
        await this._write(chunk);
      }
    };
    if (store) {
      await sink(counted());
    } else {
      const { pipeline } = require('stream/promises');
      await pipeline(counted, zlib.createDeflateRaw({ level: 6 }), sink);
    }

    if (!e.zip64 && (e.size > MAX32 || e.csize > MAX32)) {
      throw new Error(`الملف كبر خلال الضغط: ${name}`);
    }
    await this._write(this._localHeader(e), e.offset);
    this.entries.push(e);
    return e.size;
  }

  _centralHeader(e) {
    const fields = [];
    if (e.zip64) fields.push(e.size, e.csize);
    const bigOffset = e.offset >= MAX32;
    if (bigOffset) fields.push(e.offset);
    const extra = fields.length ? 4 + fields.length * 8 : 0;
    const h = Buffer.alloc(46 + e.name.length + extra);
    const version = extra ? 45 : 20;
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(version, 4); // made by: DOS
    h.writeUInt16LE(version, 6);
    h.writeUInt16LE(FLAG_UTF8, 8);
    h.writeUInt16LE(e.method, 10);
    h.writeUInt16LE(e.time, 12);
    h.writeUInt16LE(e.date, 14);
    h.writeUInt32LE(e.crc, 16);
    h.writeUInt32LE(e.zip64 ? MAX32 : e.csize, 20);
    h.writeUInt32LE(e.zip64 ? MAX32 : e.size, 24);
    h.writeUInt16LE(e.name.length, 28);
    h.writeUInt16LE(extra, 30);
    h.writeUInt32LE(e.dir ? 0x10 : 0x20, 38);
    h.writeUInt32LE(bigOffset ? MAX32 : e.offset, 42);
    e.name.copy(h, 46);
    if (extra) {
      let p = 46 + e.name.length;
      h.writeUInt16LE(1, p);
      h.writeUInt16LE(fields.length * 8, p + 2);
      p += 4;
      for (const value of fields) {
        h.writeBigUInt64LE(BigInt(value), p);
        p += 8;
      }
    }
    return h;
  }

  /** يكتب الفهرس ويسكّر الملف */
  async finish() {
    const start = this.offset;
    let batch = [];
    let batched = 0;
    for (const e of this.entries) {
      const h = this._centralHeader(e);
      batch.push(h);
      batched += h.length;
      if (batched > 1024 * 1024) {
        await this._write(Buffer.concat(batch));
        batch = [];
        batched = 0;
      }
    }
    if (batch.length) await this._write(Buffer.concat(batch));
    const size = this.offset - start;
    const count = this.entries.length;

    if (count >= MAX16 || start >= MAX32 || size >= MAX32) {
      const at = this.offset;
      const z = Buffer.alloc(76);
      z.writeUInt32LE(0x06064b50, 0);
      z.writeBigUInt64LE(44n, 4);
      z.writeUInt16LE(45, 12);
      z.writeUInt16LE(45, 14);
      z.writeBigUInt64LE(BigInt(count), 24);
      z.writeBigUInt64LE(BigInt(count), 32);
      z.writeBigUInt64LE(BigInt(size), 40);
      z.writeBigUInt64LE(BigInt(start), 48);
      z.writeUInt32LE(0x07064b50, 56);
      z.writeBigUInt64LE(BigInt(at), 64);
      z.writeUInt32LE(1, 72);
      await this._write(z);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Math.min(count, MAX16), 8);
    end.writeUInt16LE(Math.min(count, MAX16), 10);
    end.writeUInt32LE(Math.min(size, MAX32), 12);
    end.writeUInt32LE(Math.min(start, MAX32), 16);
    await this._write(end);
    const total = this.offset;
    await this.close();
    return total;
  }

  async close() {
    if (!this.handle) return;
    const h = this.handle;
    this.handle = null;
    await h.close();
  }
}

/** قراءة ملف كأجزاء. بينفتح مع أول قراءة: لو انفتح قبلها وفشل، الخطأ ما بيلاقي مين يستقبله وبتوقع العملية كلها */
async function* fileChunks(filePath) {
  yield* fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
}

module.exports = { ZipWriter, fileChunks };
