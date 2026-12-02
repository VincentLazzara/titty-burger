// S2 fixture server (throwaway). One port, routed by Host header:
//   page.test  fixture pages and same-origin images
//   cdn.test   cross-site images (no CORS headers unless the name says so)
//   img.page.test  same-site images (subdomain of page.test)
// Firefox maps both names to 127.0.0.1 with the pref network.dns.localDomains.
// HTTPS (self-signed, made with openssl at start) serves the fixtures; plain HTTP on a second
// port serves the same routes for the http:// rows.
// Every image request is logged with the headers the questions need.
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

export interface LogEntry {
  t: number;
  scheme: string;
  host: string;
  path: string;
  status: number;
  sha256: string | null;
  cookie: string | null;
  referer: string | null;
  origin: string | null;
  secFetchSite: string | null;
  secFetchMode: string | null;
  secFetchDest: string | null;
  accept: string | null;
  marker: string | null;
}

const SECRET = 's2-spike';

/** Deterministic RGB PNG; `seed` changes the colors so every fixture has unique bytes. */
export function png(width: number, height: number, seed: number): Buffer {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    raw[y * row] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * row + 1 + x * 3;
      raw[o] = (seed * 37 + Math.floor((x * 255) / width)) & 255;
      raw[o + 1] = (seed * 91 + Math.floor((y * 255) / height)) & 255;
      raw[o + 2] = (seed * 53) & 255;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Image name -> [width, height, seed]. */
const IMAGES: Record<string, [number, number, number]> = {
  plain: [320, 200, 1],
  cors: [320, 200, 2],
  signed: [320, 200, 3],
  'cookie-1p': [320, 200, 4],
  'cookie-3p': [320, 200, 5],
  'cookie-ctr': [320, 200, 6],
  'cookie-lax': [320, 200, 7],
  'cookie-strict': [320, 200, 8],
  hotlink: [320, 200, 9],
  'hotlink-lenient': [320, 200, 10],
  w400: [400, 250, 11],
  w800: [800, 500, 12],
  w1600: [1600, 1000, 13],
  same: [320, 200, 14],
  'sub-gated': [320, 200, 18],
  'ctr-gated': [320, 200, 19],
  blobsrc: [320, 200, 15],
  'same-gated': [320, 200, 16],
  shot: [300, 150, 17],
};

export const imageBytes = (name: string): Buffer => {
  const spec = IMAGES[name];
  if (!spec) throw new Error(`no image ${name}`);
  return png(...spec);
};
export const imageSha = (name: string) =>
  createHash('sha256').update(imageBytes(name)).digest('hex');

const sign = (path: string, exp: number) =>
  createHmac('sha256', SECRET).update(`${path}:${exp}`).digest('hex').slice(0, 16);

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k) out[k] = v.join('=');
  }
  return out;
}

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>` +
  `<style>body{margin:0;font:14px sans-serif}img{display:block;margin:8px}</style></head>` +
  `<body>${body}</body></html>`;

export interface S2Server {
  port: number;
  httpPort: number;
  page(path: string): string;
  cdn(path: string): string;
  /** The same routes over plain HTTP. */
  httpPage(path: string): string;
  httpCdn(path: string): string;
  log: LogEntry[];
  close(): Promise<void>;
}

export async function startServer(): Promise<S2Server> {
  const log: LogEntry[] = [];
  let port = 0;
  let httpPort = 0;
  const cdn = (p: string) => `https://cdn.test:${port}${p}`;
  const pg = (p: string) => `https://page.test:${port}${p}`;

  const pages: Record<string, (url: URL) => string> = {
    '/plain.html': () => page('plain', `<img id="target" src="${cdn('/img/plain.png')}">`),
    '/cors.html': () => page('cors', `<img id="target" src="${cdn('/img/cors.png')}">`),
    '/signed.html': (url) => {
      const ttl = Number(url.searchParams.get('ttl') ?? 30);
      const exp = Date.now() + ttl * 1000;
      const src = cdn(`/img/signed.png?exp=${exp}&sig=${sign('/img/signed.png', exp)}`);
      return page('signed', `<img id="target" src="${src}">`);
    },
    // Loads the cross-site cookie-setting image: the cookie is set in a third-party context.
    '/embed-set.html': () =>
      page('embed', `<img id="setter" src="${cdn('/set-cookie.png?name=c3p')}">`),
    '/cookie.html': (url) => {
      const name = url.searchParams.get('img') ?? 'cookie-1p';
      return page('cookie', `<img id="target" src="${cdn(`/img/${name}.png`)}">`);
    },
    '/same-cookie.html': () =>
      page(
        'same cookie',
        `<script>document.cookie = "pg=1; path=/";</script>` +
          `<img id="target" src="${pg('/img/same-gated.png')}">`,
      ),
    // Cookie set by the page for its whole site; the image is on a same-site subdomain.
    '/samesite-cookie.html': (url) => {
      const name = url.searchParams.get('name') ?? 'ps';
      const img = url.searchParams.get('img') ?? 'sub-gated';
      return page(
        'same-site cookie',
        `<script>document.cookie = "${name}=1; domain=page.test; path=/; Secure; SameSite=Lax";</script>` +
          `<img id="target" src="https://img.page.test:${port}/img/${img}.png">`,
      );
    },
    '/hotlink.html': () =>
      page(
        'hotlink',
        `<img id="target" src="${cdn('/img/hotlink.png')}">` +
          `<img id="lenient" src="${cdn('/img/hotlink-lenient.png')}">`,
      ),
    '/same.html': () => page('same', `<img id="target" src="${pg('/img/same.png')}">`),
    '/blob.html': () =>
      page(
        'blob',
        `<img id="target"><img id="revoked"><img id="data">` +
          `<script>
          (async () => {
            const buf = await (await fetch('/img/blobsrc.png')).arrayBuffer();
            const a = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
            document.getElementById('target').src = a;
            const b = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
            const r = document.getElementById('revoked');
            r.onload = () => { URL.revokeObjectURL(b); document.body.dataset.revoked = '1'; };
            r.src = b;
            let s = ''; new Uint8Array(buf).forEach((c) => (s += String.fromCharCode(c)));
            document.getElementById('data').src = 'data:image/png;base64,' + btoa(s);
            document.body.dataset.ready = '1';
          })();
          </script>`,
      ),
    '/lazy.html': () =>
      page(
        'lazy',
        `<div style="height:5000px">spacer</div>` +
          `<img id="target" loading="lazy" sizes="200px" width="200" src="${cdn('/img/w400.png')}" ` +
          `srcset="${cdn('/img/w400.png')} 400w, ${cdn('/img/w1600.png')} 1600w, ${cdn('/img/w800.png')} 800w">`,
      ),
    '/shot.html': () =>
      page(
        'shot',
        `<div style="height:40px"></div><img id="target" width="300" height="150" src="${cdn('/img/plain.png')}">` +
          `<div id="box" style="width:120px;height:60px;background:rgb(10,200,30);margin:8px"></div>`,
      ),
  };

  const handler = (scheme: string) => (req: IncomingMessage, res: ServerResponse) => {
    const host = (req.headers.host ?? '').split(':')[0];
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const send = (status: number, type: string, body: Buffer | string, headers = {}) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
      res.end(body);
    };
    if (url.pathname === '/__ping') return send(200, 'text/plain', 'ok');

    if (host === 'page.test' && pages[url.pathname]) {
      let html = pages[url.pathname](url);
      if (scheme === 'http') html = html.replaceAll(`https://`, 'http://').replaceAll(`:${port}`, `:${httpPort}`);
      return send(200, 'text/html; charset=utf-8', html);
    }

    // Image and cookie endpoints, logged.
    const entry: LogEntry = {
      t: Date.now(),
      scheme,
      host,
      path: url.pathname + url.search,
      status: 0,
      sha256: null,
      cookie: req.headers.cookie ?? null,
      referer: req.headers.referer ?? null,
      origin: (req.headers.origin as string) ?? null,
      secFetchSite: (req.headers['sec-fetch-site'] as string) ?? null,
      secFetchMode: (req.headers['sec-fetch-mode'] as string) ?? null,
      secFetchDest: (req.headers['sec-fetch-dest'] as string) ?? null,
      accept: req.headers.accept ?? null,
      marker: (req.headers['x-s2-id'] as string) ?? null,
    };
    log.push(entry);
    const deny = (why: string) => {
      entry.status = 403;
      send(403, 'text/plain', why);
    };
    const image = (name: string, headers: Record<string, string> = {}) => {
      const body = imageBytes(name);
      entry.status = 200;
      entry.sha256 = createHash('sha256').update(body).digest('hex');
      send(200, 'image/png', body, headers);
    };

    if (url.pathname === '/set-cookie' || url.pathname === '/set-cookie.png') {
      const name = url.searchParams.get('name') ?? 'c1p';
      const samesite = url.searchParams.get('samesite');
      const secure = scheme === 'https' ? '; Secure' : '';
      const attr = `; Path=/; Max-Age=3600${secure}${samesite ? `; SameSite=${samesite}` : ''}`;
      entry.status = 200;
      const headers = { 'set-cookie': `${name}=1${attr}` };
      if (url.pathname.endsWith('.png')) return send(200, 'image/png', png(4, 4, 99), headers);
      return send(200, 'text/html', page('set', `set ${name}`), headers);
    }

    const m = /^\/img\/([\w-]+)\.png$/.exec(url.pathname);
    if (!m || !IMAGES[m[1]]) {
      entry.status = 404;
      return send(404, 'text/plain', 'not found');
    }
    const name = m[1];
    const c = cookies(req);
    const ref = req.headers.referer ?? '';
    const fromPage = ref.startsWith(pg('/')) || ref.startsWith(`http://page.test:${httpPort}/`);
    switch (name) {
      case 'cors':
        return image(name, { 'access-control-allow-origin': '*' });
      case 'signed': {
        const exp = Number(url.searchParams.get('exp'));
        if (url.searchParams.get('sig') !== sign(url.pathname, exp)) return deny('bad signature');
        if (Date.now() > exp) return deny('expired');
        return image(name);
      }
      case 'cookie-1p':
        return c.c1p ? image(name) : deny('no c1p cookie');
      case 'cookie-3p':
        return c.c3p ? image(name) : deny('no c3p cookie');
      case 'cookie-ctr':
        return c.cctr ? image(name) : deny('no cctr cookie');
      case 'cookie-lax':
        return c.clax ? image(name) : deny('no clax cookie');
      case 'cookie-strict':
        return c.cstrict ? image(name) : deny('no cstrict cookie');
      case 'same-gated':
        return c.pg ? image(name) : deny('no pg cookie');
      case 'sub-gated':
        return c.ps ? image(name) : deny('no ps cookie');
      case 'ctr-gated':
        return c.pctr ? image(name) : deny('no pctr cookie');
      case 'hotlink':
        return fromPage ? image(name) : deny(`referer ${ref || 'missing'}`);
      case 'hotlink-lenient':
        return !ref || fromPage ? image(name) : deny(`referer ${ref}`);
      default:
        return image(name);
    }
  };
  const dir = mkdtempSync(join(tmpdir(), 's2-cert-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=s2',
    '-addext', 'subjectAltName=DNS:page.test,DNS:cdn.test,DNS:img.page.test',
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
  ], { stdio: 'ignore' });
  const tls = { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) };
  rmSync(dir, { recursive: true, force: true });
  const https = createHttpsServer(tls, handler('https'));
  const http = createServer(handler('http'));
  await new Promise<void>((resolve) => https.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  port = (https.address() as AddressInfo).port;
  httpPort = (http.address() as AddressInfo).port;
  const stop = (s: ReturnType<typeof createServer>) =>
    new Promise<void>((resolve) => {
      s.closeAllConnections();
      s.close(() => resolve());
    });
  return {
    port,
    httpPort,
    page: pg,
    cdn,
    httpPage: (p) => `http://page.test:${httpPort}${p}`,
    httpCdn: (p) => `http://cdn.test:${httpPort}${p}`,
    log,
    close: async () => {
      await stop(https as unknown as ReturnType<typeof createServer>);
      await stop(http);
    },
  };
}
