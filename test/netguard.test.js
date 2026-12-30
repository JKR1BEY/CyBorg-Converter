'use strict';

/* حماية الشبكة: العناوين الداخلية، redirect، DNS، والوسيط المحلي — npm run test:netguard (بدون إنترنت) */

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const net = require('net');
const zlib = require('zlib');
const { NetGuard, checkUrl, isPublicAddress, parseProxy } = require('../src/netguard');

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

/** طلب http عادي عبر الوسيط، متل ما بيعمل yt-dlp */
function viaProxy(guard, url) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(guard.url);
    const req = http.get({ host: proxy.hostname, port: proxy.port, path: url, headers: { host: new URL(url).host } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

/** نفق CONNECT عبر الوسيط */
function connectVia(guard, target, payload = '') {
  return new Promise((resolve, reject) => {
    const socket = net.connect(new URL(guard.url).port, '127.0.0.1');
    const chunks = [];
    socket.on('connect', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n${payload}`));
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', () => socket.end());
    socket.on('close', () => resolve(Buffer.concat(chunks)));
    socket.on('error', reject);
  });
}

function addressTest() {
  const internal = [
    '127.0.0.1', '127.8.8.8', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::', '::1', '::ffff:127.0.0.1', '::ffff:c0a8:101',
    'fe80::1', 'fe80::1%4', 'fc00::1', 'fd12::1', 'ff02::1', '64:ff9b::a00:1', '2002:7f00:1::', '2001::1', '2001:db8::1', 'x',
  ];
  for (const ip of internal) assert.strictEqual(isPublicAddress(ip), false, `${ip} لازم ينرفض`);
  const open = ['8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.0.1', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1'];
  for (const ip of open) assert.strictEqual(isPublicAddress(ip), true, `${ip} من الإنترنت العام`);
  assert.strictEqual(isPublicAddress('198.18.3.4', { fromDns: true }), true, 'عنوان VPN الوهمي من DNS');
}

function urlTest() {
  const reason = (url) => checkUrl(url).reason;
  for (const url of ['file:///C:/Windows/win.ini', 'ftp://example.com/a.mp4', 'data:text/html,x', 'javascript:1']) {
    assert.strictEqual(reason(url), 'scheme', url);
  }
  for (const url of [
    'http://localhost/', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/',
    'http://[::1]/', 'http://[::ffff:10.0.0.1]/', 'http://192.168.1.1/x.mp4', 'https://router/', 'http://nas.local/', 'http://app.localhost./',
    'http://example.com@127.0.0.1/', 'http://example.com\\@127.0.0.1:80/',
  ]) {
    const res = checkUrl(url);
    if (res.ok) assert.strictEqual(new URL(res.url).hostname, 'example.com', `${url} ← ${res.url}`);
    else assert.strictEqual(res.reason, 'internal', url);
  }
  assert.strictEqual(reason('مش رابط'), 'invalid');
  assert.deepStrictEqual(checkUrl(' https://Example.com/فيديو?a=1 '), {
    ok: true, url: 'https://example.com/%D9%81%D9%8A%D8%AF%D9%8A%D9%88?a=1',
  });
  assert.strictEqual(checkUrl('http://127.0.0.1:81/', { allow: new Set(['127.0.0.1:80']) }).ok, false, 'المنفذ جزء من الاستثناء');
  assert.deepStrictEqual(parseProxy('PROXY 127.0.0.1:8080; DIRECT'), { host: '127.0.0.1', port: 8080 });
  assert.strictEqual(parseProxy('DIRECT'), null);
}

async function proxyTest() {
  const big = crypto.randomBytes(24 * 1024 * 1024);
  let secretHits = 0;
  const secret = http.createServer((_req, res) => {
    secretHits += 1;
    res.end('سر الشبكة الداخلية');
  });
  const secretPort = await listen(secret);
  const other = http.createServer((req, res) => res.end(req.headers.cookie || 'بلا'));
  const otherPort = await listen(other);
  const site = http.createServer((req, res) => {
    if (req.url === '/to-internal') res.writeHead(302, { location: `http://127.0.0.1:${secretPort}/` }).end();
    else if (req.url === '/hop') res.writeHead(302, { location: '/cookies' }).end();
    else if (req.url === '/hop-other') res.writeHead(302, { location: `http://127.0.0.1:${otherPort}/` }).end();
    else if (req.url === '/cookies') res.end(req.headers.cookie || 'بلا');
    else if (req.url === '/big') res.writeHead(200, { 'content-length': big.length }).end(big);
    else if (req.url === '/chunked') { res.write('أول '); res.end('تاني'); }
    else if (req.url === '/gzip') res.writeHead(200, { 'content-encoding': 'gzip' }).end(zlib.gzipSync('x'.repeat(5000)));
    else res.writeHead(200, { 'set-cookie': ['a=1', 'b=2'] }).end(req.headers['proxy-connection'] ? 'سرّب' : 'تمام');
  });
  const port = await listen(site);
  const base = `http://127.0.0.1:${port}`;
  const names = {
    'internal.example.com': [{ address: '127.0.0.1', family: 4 }],
    'mixed.example.com': [{ address: '10.0.0.5', family: 4 }, { address: '93.184.216.34', family: 4 }, { address: 'fd00::1', family: 6 }],
  };
  const lookup = (host, _o, cb) => (names[host] ? cb(null, names[host]) : cb(Object.assign(new Error('x'), { code: 'ENOTFOUND' })));
  const guard = new NetGuard({ allow: [`127.0.0.1:${port}`, `127.0.0.1:${otherPort}`], lookup });
  await guard.start();
  try {
    const ok = await viaProxy(guard, `${base}/`);
    assert.strictEqual(ok.body.toString(), 'تمام');
    assert.deepStrictEqual(ok.headers['set-cookie'], ['a=1', 'b=2']);
    assert.strictEqual((await viaProxy(guard, `${base}/chunked`)).body.toString(), 'أول تاني');

    // نفس البيانات بالضبط، بالطريقتين، ومع إغلاق السيرفر مباشرة بعد آخر بايت
    const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
    assert.strictEqual(hash((await viaProxy(guard, `${base}/big`)).body), hash(big));
    const raw = await connectVia(guard, `127.0.0.1:${port}`, 'GET /big HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    assert.strictEqual(hash(raw.subarray(raw.length - big.length)), hash(big), 'النفق قصّ من البيانات');

    // redirect لعنوان داخلي: الخطوة التانية بتنرفض
    const hop = await viaProxy(guard, `${base}/to-internal`);
    assert.strictEqual(hop.status, 302);
    assert.strictEqual((await viaProxy(guard, hop.headers.location)).status, 403);
    await assert.rejects(guard.get(`${base}/to-internal`), { code: 'EINTERNAL' });
    assert(guard.internalHits >= 2);

    // اسم عام بـ DNS لعنوان داخلي، ونفق مباشر
    assert.strictEqual((await viaProxy(guard, `http://internal.example.com:${secretPort}/`)).status, 403);
    for (const target of [`127.0.0.1:${secretPort}`, `localhost:${secretPort}`, `internal.example.com:${secretPort}`, `[::1]:${secretPort}`]) {
      assert.match((await connectVia(guard, target)).toString(), /^HTTP\/1\.1 403 /, target);
    }
    assert.deepStrictEqual((await guard.resolve('mixed.example.com')).map((a) => a.address), ['93.184.216.34']);
    assert.strictEqual(secretHits, 0, 'ولا طلب وصل للعنوان الداخلي');

    // الوسيط نفسه مش سيرفر عادي
    assert.strictEqual((await viaProxy(guard, 'https://example.com/')).status, 400);

    // انقطاع الإنترنت
    assert.match((await connectVia(guard, 'gone.example.com:443')).toString(), /^HTTP\/1\.1 502 /);
    assert.deepStrictEqual(guard.lastFailure, { host: 'gone.example.com', code: 'ENOTFOUND' });
    assert.strictEqual(await guard.isOnline(), false);

    // cookies الموقع بتضل معه، وما بتروح لموقع تاني عبر redirect
    const cookiesAt = async (route) => (await guard.get(base + route, { headers: { Cookie: 'sid=1' } })).body.toString();
    assert.deepStrictEqual([await cookiesAt('/hop'), await cookiesAt('/hop-other')], ['sid=1', 'بلا']);

    const zip = await guard.get(`${base}/gzip`, { maxBytes: 100 });
    assert.strictEqual(zip.body.toString(), 'x'.repeat(100), 'فك الضغط مع حد الحجم');
  } finally {
    guard.stop();
    for (const server of [site, other, secret]) server.close();
  }
}

/** جهاز بيستعمل proxy (متل Psiphon): منمرّ عبره، والعناوين الداخلية بتنرفض قبل ما توصل إله */
async function upstreamTest() {
  const seen = [];
  const system = http.createServer((req, res) => {
    seen.push(req.url);
    res.end('من الـ proxy');
  });
  system.on('connect', (req, socket) => {
    seen.push(req.url);
    socket.end('HTTP/1.1 200 OK\r\n\r\nنفق');
  });
  const port = await listen(system);
  const guard = new NetGuard({
    lookup: (_h, _o, cb) => cb(Object.assign(new Error('x'), { code: 'ENOTFOUND' })),
    resolveProxy: async () => `PROXY 127.0.0.1:${port}`,
  });
  await guard.start();
  try {
    assert.strictEqual((await viaProxy(guard, 'http://site.example.com/a')).body.toString(), 'من الـ proxy');
    assert.match((await connectVia(guard, 'site.example.com:443')).toString(), /نفق$/);
    assert.strictEqual((await viaProxy(guard, 'http://192.168.1.1/')).status, 403);
    assert.deepStrictEqual(seen, ['http://site.example.com/a', 'site.example.com:443']);
  } finally {
    guard.stop();
    system.close();
  }
}

(async () => {
  addressTest();
  urlTest();
  await proxyTest();
  await upstreamTest();
  console.log('حماية الشبكة سليمة');
  process.exit(0);
})().catch((e) => {
  console.error('TEST FAIL', e);
  process.exit(1);
});
