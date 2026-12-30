'use strict';

/**
 * حماية الشبكة للتنزيل: كل طلب من yt-dlp أو من نافذة الصفحة المعزولة بيمر من وسيط محلي صغير.
 * الوسيط بيفحص العنوان الحقيقي (بعد DNS وبعد أي redirect) وبيتصل فيه هو نفسه، فما في طريق
 * لجهاز المستخدم أو شبكته الداخلية. إذا الجهاز بيستعمل proxy بنمرّ عبره متل ما كان.
 *
 * الملف مستقل عن Electron عشان ينختبر لحاله.
 */

const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const zlib = require('zlib');

/* ------------------------------ العناوين ------------------------------ */

/** عناوين IPv4 مش من الإنترنت العام (RFC 6890) */
const INTERNAL_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
/** برامج VPN (متل Clash) بترجّع من هالمدى عنوان وهمي لكل موقع، فمنقبله من DNS بس */
const FAKE_IP_V4 = ['198.18.0.0', 15];

const v4ToInt = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

function inV4(value, [base, bits]) {
  const size = 2 ** (32 - bits);
  return Math.floor(value / size) === Math.floor(v4ToInt(base) / size);
}

function isPublicV4(ip, fromDns) {
  const value = v4ToInt(ip);
  if (inV4(value, FAKE_IP_V4)) return fromDns;
  return !INTERNAL_V4.some((range) => inV4(value, range));
}

/** IPv6 كـ 8 أرقام من 16 بت */
function parseV6(ip) {
  let text = ip.split('%')[0];
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const v = v4ToInt(dotted[2]);
    text = `${dotted[1]}${Math.floor(v / 65536).toString(16)}:${(v % 65536).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const groups = (part) => (part ? part.split(':').map((g) => parseInt(g, 16)) : []);
  if (tail === undefined) return groups(head);
  const left = groups(head);
  const right = groups(tail);
  return [...left, ...new Array(8 - left.length - right.length).fill(0), ...right];
}

const v4From = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');

function isPublicV6(ip, fromDns) {
  const g = parseV6(ip);
  const zeros = (from, to) => g.slice(from, to).every((x) => x === 0);
  // عناوين جوّاها IPv4: بينفحص اللي جوّا
  if (zeros(0, 5) && g[5] === 0xffff) return isPublicV4(v4From(g[6], g[7]), fromDns);
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return isPublicV4(v4From(g[6], g[7]), fromDns);
  if (g[0] === 0x2002) return isPublicV4(v4From(g[1], g[2]), false);
  if ((g[0] & 0xe000) !== 0x2000) return false; // الإنترنت العام كله تحت 2000::/3
  if (g[0] === 0x2001 && g[1] < 0x200) return false; // Teredo وعناوين البروتوكولات
  if (g[0] === 0x2001 && g[1] === 0xdb8) return false;
  return !(g[0] === 0x3fff && g[1] < 0x1000);
}

/** هل العنوان من الإنترنت العام؟ */
function isPublicAddress(ip, { fromDns = false } = {}) {
  const family = net.isIP(String(ip || '').split('%')[0]);
  if (family === 4) return isPublicV4(ip, fromDns);
  return family === 6 && isPublicV6(ip, fromDns);
}

const bareHost = (hostname) => String(hostname || '').replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** اسم أو رقم معروف إنه داخلي من شكله، بدون DNS */
function isInternalHost(hostname) {
  const host = bareHost(hostname);
  if (!host) return true;
  if (net.isIP(host.split('%')[0])) return !isPublicAddress(host);
  return !host.includes('.') || /\.(?:localhost|local|internal|home\.arpa)$/.test(host);
}

/**
 * فحص أولي للرابط. بيرجّع الرابط بصيغة موحّدة حتى يقرأه yt-dlp متل ما قريناه نحنا.
 * allow: مضيفات host:port للاختبارات بس.
 */
function checkUrl(raw, { allow } = {}) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch (_) {
    return { ok: false, reason: 'invalid' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  if (!(allow && allow.has(`${bareHost(u.hostname)}:${port}`)) && isInternalHost(u.hostname)) {
    return { ok: false, reason: 'internal' };
  }
  return { ok: true, url: u.href };
}

/* ------------------------------- الوسيط ------------------------------- */

/**
 * متل Chrome العادي، لكل طلباتنا وللنافذة المعزولة. اللي بيعطيه Electron فيه اسم البرنامج:
 * مواقع بترفضه، والاسم العربي بالنسخة المبنية بيوقّع yt-dlp (الـ headers لاتينية بس).
 */
const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${
  (process.versions.chrome || '150').split('.')[0]
}.0.0.0 Safari/537.36`;
const HOP_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'upgrade',
]);

function guardError(code, message) {
  return Object.assign(new Error(message), { code });
}

function splitHostPort(text, defaultPort) {
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(String(text || ''));
  const port = m ? Number(m[2] || defaultPort) : 0;
  return m && port > 0 && port < 65536 ? { host: bareHost(m[1]), port } : null;
}

/** أول PROXY من جواب النظام (PAC). غيره منعتبره اتصال مباشر */
function parseProxy(answer) {
  const first = String(answer || '').split(';')[0].trim();
  const m = /^PROXY\s+(\S+)$/i.exec(first);
  return m ? splitHostPort(m[1], 80) : null;
}

class NetGuard {
  /**
   * @param {object} opts
   * @param {string[]} [opts.allow] مضيفات host:port مسموحة مع إنها داخلية — للاختبارات بس
   * @param {(url: string) => Promise<string>} [opts.resolveProxy] إعداد proxy الجهاز
   * @param {Function} [opts.lookup]
   */
  constructor({ allow = [], resolveProxy = null, lookup = dns.lookup, connectTimeoutMs = 15000 } = {}) {
    this.allow = new Set(allow);
    this.resolveProxy = resolveProxy;
    this.lookup = lookup;
    this.connectTimeoutMs = connectTimeoutMs;
    this.sockets = new Set();
    this.dnsCache = new Map();
    this.internalHits = 0;
    this.lastFailure = null; // آخر فشل شبكة { host, code }
    this.onFailure = null;
    this.server = null;
    this.url = '';
    this.agent = new http.Agent({ keepAlive: true, maxSockets: 32 });
    this.agent.createConnection = (options, done) => {
      this.connect(options.host, options.port).then((socket) => done(null, socket), done);
    };
    this.proxyAgent = new http.Agent({ keepAlive: true, maxSockets: 32 });
  }

  isAllowed(host, port) {
    return this.allow.has(`${host}:${port}`);
  }

  check(url) {
    return checkUrl(url, { allow: this.allow });
  }

  /** عناوين المضيف العامة بس. ما ضل ولا واحد = المضيف داخلي */
  resolve(host) {
    const cached = this.dnsCache.get(host);
    if (cached && cached.until > Date.now()) return cached.task;
    const task = new Promise((resolve, reject) => {
      this.lookup(host, { all: true }, (err, list) => {
        if (err) {
          this.dnsCache.delete(host);
          reject(err);
          return;
        }
        const open = list.filter((a) => isPublicAddress(a.address, { fromDns: true }));
        if (open.length) resolve(open);
        else reject(guardError('EINTERNAL', `internal address: ${host}`));
      });
    });
    this.dnsCache.set(host, { task, until: Date.now() + 30000 });
    return task;
  }

  async proxyFor(host, port) {
    if (!this.resolveProxy) return null;
    try {
      return parseProxy(await this.resolveProxy(port === 80 ? `http://${host}/` : `https://${host}:${port}/`));
    } catch (_) {
      return null;
    }
  }

  open(options) {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ ...options, noDelay: true, autoSelectFamily: true });
      const timer = setTimeout(
        () => socket.destroy(guardError('ETIMEDOUT', 'connect timeout')),
        this.connectTimeoutMs
      );
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      const onError = (err) => {
        clearTimeout(timer);
        // autoSelectFamily بيجمع أخطاء كل العناوين بـ AggregateError
        reject(err.code ? err : Object.assign(err, { code: ((err.errors || [])[0] || {}).code || 'ECONNREFUSED' }));
      };
      socket.once('error', onError);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.removeListener('error', onError);
        socket.on('error', () => socket.destroy());
        resolve(socket);
      });
    });
  }

  /** اتصال مفحوص. EINTERNAL = عنوان داخلي ومرفوض */
  async connect(hostname, port) {
    const host = bareHost(hostname);
    try {
      if (this.isAllowed(host, port)) return await this.open({ host, port });
      if (isInternalHost(host)) throw guardError('EINTERNAL', `internal address: ${host}`);
      const proxy = await this.proxyFor(host, port);
      const literal = net.isIP(host) > 0;
      if (proxy) {
        // الـ proxy هو اللي بيحل الاسم، فإذا DNS المحلي ما عرفه منكمّل
        if (!literal) await this.resolve(host).catch((err) => { if (err.code === 'EINTERNAL') throw err; });
        return await this.openVia(proxy, host, port);
      }
      if (literal) return await this.open({ host, port });
      const list = await this.resolve(host);
      return await this.open({ host, port, lookup: (_h, o, cb) => (o.all ? cb(null, list) : cb(null, list[0].address, list[0].family)) });
    } catch (err) {
      if (err.code === 'EINTERNAL') this.internalHits += 1;
      else {
        this.lastFailure = { host, code: err.code || '' };
        if (this.onFailure) this.onFailure();
      }
      throw err;
    }
  }

  async openVia(proxy, host, port) {
    const socket = await this.open(proxy);
    const target = `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
    return new Promise((resolve, reject) => {
      let head = Buffer.alloc(0);
      const fail = (code) => {
        clearTimeout(timer);
        socket.destroy();
        reject(guardError(code, `proxy: ${code}`));
      };
      const timer = setTimeout(() => fail('ETIMEDOUT'), this.connectTimeoutMs);
      const onClose = () => fail('ECONNRESET');
      const onData = (chunk) => {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) {
          if (head.length > 16384) fail('ECONNRESET');
          return;
        }
        socket.removeListener('data', onData);
        socket.removeListener('close', onClose);
        if (!/^HTTP\/1\.\d 200/.test(head.toString('latin1', 0, 16))) {
          fail('EHOSTUNREACH');
          return;
        }
        clearTimeout(timer);
        socket.pause();
        const rest = head.subarray(end + 4);
        if (rest.length) socket.unshift(rest);
        resolve(socket);
      };
      socket.on('data', onData);
      socket.once('close', onClose);
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
  }

  /** بيشتغل على 127.0.0.1 ومنفذ عشوائي، وبيرجّع عنوانه لـ yt-dlp والنافذة المعزولة */
  start() {
    this.server = http.createServer((req, res) => this.forward(req, res));
    this.server.on('connect', (req, socket, head) => this.tunnel(req, socket, head));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    this.server.on('clientError', (_err, socket) => socket.destroy());
    this.server.requestTimeout = 0;
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.url = `http://127.0.0.1:${this.server.address().port}`;
        resolve(this.url);
      });
    });
  }

  stop() {
    if (this.server) this.server.close();
    this.server = null;
    this.agent.destroy();
    this.proxyAgent.destroy();
    for (const socket of this.sockets) socket.destroy();
  }

  async tunnel(req, client, head) {
    client.on('error', () => client.destroy());
    const target = splitHostPort(req.url, 443);
    let upstream;
    try {
      if (!target) throw guardError('EINVAL', 'bad target');
      upstream = await this.connect(target.host, target.port);
    } catch (err) {
      const status = err.code === 'EINTERNAL' ? '403 Forbidden' : '502 Bad Gateway';
      client.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    if (client.destroyed) {
      upstream.destroy();
      return;
    }
    client.once('close', () => upstream.destroy());
    // إغلاق طبيعي: end بيستنى آخر بايتات توصل، و destroy كان بيقصّها
    upstream.once('close', (failed) => (failed ? client.destroy() : client.end()));
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  }

  /** طلبات http:// العادية (https بتيجي CONNECT) */
  async forward(req, res) {
    const deny = (status) => {
      if (res.headersSent) res.destroy();
      else res.writeHead(status, { 'content-length': 0, connection: 'close' }).end();
    };
    let u;
    try {
      u = new URL(req.url);
    } catch (_) {
      deny(400);
      return;
    }
    if (u.protocol !== 'http:') {
      deny(400);
      return;
    }
    const host = bareHost(u.hostname);
    const port = Number(u.port) || 80;
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP_HEADERS.has(k)));
    const proxy = this.isAllowed(host, port) || isInternalHost(host) ? null : await this.proxyFor(host, port);
    if (proxy && !net.isIP(host)) {
      const internal = await this.resolve(host).then(() => false, (err) => err.code === 'EINTERNAL');
      if (internal) {
        this.internalHits += 1;
        deny(403);
        return;
      }
    }
    const upstream = http.request({
      ...(proxy ? { ...proxy, agent: this.proxyAgent, path: u.href } : { host, port, agent: this.agent, path: u.pathname + u.search }),
      method: req.method,
      headers,
      setHost: false,
    });
    upstream.on('response', (r) => {
      const out = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP_HEADERS.has(k)));
      res.writeHead(r.statusCode, r.statusMessage, out);
      r.on('error', () => res.destroy());
      r.pipe(res);
    });
    upstream.on('error', (err) => deny(err.code === 'EINTERNAL' ? 403 : 502));
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  }

  /**
   * طلب صغير عبر نفس الفحص (صورة مصغرة، مصدر صفحة، أول بايتات من ملف).
   * بيتبع redirect بنفسه، وكل خطوة بتنفحص من جديد.
   */
  async get(url, { headers = {}, maxBytes = 1024 * 1024, timeoutMs = 15000, signal, redirects = 5 } = {}) {
    const checked = this.check(url);
    if (!checked.ok) {
      if (checked.reason === 'internal') this.internalHits += 1;
      throw guardError(checked.reason === 'internal' ? 'EINTERNAL' : 'EINVAL', checked.reason);
    }
    const u = new URL(checked.url);
    const secure = u.protocol === 'https:';
    const host = bareHost(u.hostname);
    const raw = await this.connect(host, Number(u.port) || (secure ? 443 : 80));
    const socket = secure
      ? tls.connect({ socket: raw, servername: net.isIP(host) ? undefined : host, ALPNProtocols: ['http/1.1'] })
      : raw;
    const res = await new Promise((resolve, reject) => {
      const req = (secure ? https : http).request(u, {
        createConnection: () => socket,
        headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'gzip, br', ...headers },
        signal,
        timeout: timeoutMs,
      });
      req.on('timeout', () => req.destroy(guardError('ETIMEDOUT', 'timeout')));
      req.on('error', reject);
      req.on('response', resolve);
      req.end();
    });
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
      res.destroy();
      socket.destroy();
      const next = new URL(res.headers.location, u);
      // cookies الموقع ما بتروح لموقع تاني، ولا على اتصال مش مشفّر
      const same = next.host === u.host && !(secure && next.protocol === 'http:');
      const kept = same ? headers : Object.fromEntries(Object.entries(headers).filter(([name]) => !/^cookie$/i.test(name)));
      return this.get(next.href, { headers: kept, maxBytes, timeoutMs, signal, redirects: redirects - 1 });
    }
    const body = await readBody(res, maxBytes, timeoutMs);
    socket.destroy();
    return { status: res.statusCode, headers: res.headers, url: u.href, body };
  }

  /** فشل الاتصال: الإنترنت مقطوع أو الموقع نفسه ما بيرد؟ (نفس عنوان فحص ويندوز) */
  async isOnline() {
    const tries = [['www.msftconnecttest.com', 80], ['github.com', 443]].map(([host, port]) =>
      this.connect(host, port).then((socket) => socket.destroy())
    );
    return Promise.any(tries).then(() => true, () => false);
  }
}

/** أول maxBytes من الجواب مفكوكة الضغط. التقطيع بالنص مش خطأ */
function readBody(res, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
    const unzip = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress }[encoding];
    const stream = unzip ? res.pipe(unzip()) : res;
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      res.destroy();
      if (err && !size) reject(err);
      else resolve(Buffer.concat(chunks).subarray(0, maxBytes));
    };
    const timer = setTimeout(() => finish(guardError('ETIMEDOUT', 'timeout')), timeoutMs);
    stream.on('data', (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= maxBytes) finish();
    });
    stream.on('end', () => finish());
    stream.on('error', finish);
    res.on('error', finish);
    res.on('aborted', () => finish(guardError('ECONNRESET', 'aborted')));
  });
}

module.exports = { NetGuard, USER_AGENT, checkUrl, isPublicAddress, parseProxy };
