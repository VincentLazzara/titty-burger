// Fixture server for the image acquisition e2e tests (docs/dev-plan/06, "Acceptance fixtures").
// One HTTP port; the Host header picks the site. Firefox maps the names to 127.0.0.1 with the
// pref network.dns.localDomains (ACQUIRE_PREFS):
//   page.test      fixture pages and same-origin images
//   img.page.test  same-site images (a subdomain of page.test)
//   cdn.test       cross-site images without CORS headers
//   deny.test      cross-site image for the denied-permission case
//   cors.test      cross-site image with Access-Control-Allow-Origin: *
// Every image has unique bytes; the server logs each image request with its status and hash.
// Videos (WP-10.60): cdn.test/vid/clip.mp4 is a 2 s 320x180 AV1 MP4 (fixtures/clip.mp4), served
// with Range support as a video server does (the <video> asks for ranges; the save asks for the
// whole file). AV1 because Firefox decodes it in software (dav1d) on every platform: the event
// page, which has no compositor, cannot read frames a hardware decoder gives (H.264 and VP9 on
// macOS: "Expected Planar YCbCr image in RemoteVideoDecoderParent").
// Made with: ffmpeg -f lavfi -i testsrc2=size=320x180:rate=15:duration=2 -c:v libaom-av1
//   -cpu-used 8 -b:v 60k -pix_fmt yuv420p -movflags +faststart -an clip.mp4
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32, deflateSync } from 'node:zlib';

export const HOSTS = ['page.test', 'img.page.test', 'cdn.test', 'deny.test', 'cors.test'];

/** Firefox prefs the fixtures need: host names, and Total Cookie Protection (Firefox default). */
export const ACQUIRE_PREFS = {
  'network.dns.localDomains': HOSTS.join(','),
  'network.cookie.cookieBehavior': 5,
};

/** RGB(A) PNG: a gradient by seed, or one solid color. Unique bytes per fixture. */
export function png(
  width: number,
  height: number,
  fill: { seed: number } | { rgba: [number, number, number, number] },
): Buffer {
  const alpha = 'rgba' in fill && fill.rgba[3] !== 255;
  const channels = alpha ? 4 : 3;
  const row = width * channels + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = y * row + 1 + x * channels;
      if ('rgba' in fill) {
        raw.set(fill.rgba.slice(0, channels), o);
      } else {
        raw[o] = (fill.seed * 37 + Math.floor((x * 255) / width)) & 255;
        raw[o + 1] = (fill.seed * 91 + Math.floor((y * 255) / height)) & 255;
        raw[o + 2] = (fill.seed * 53) & 255;
      }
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
  ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Solid colors of the images that end as screenshots, so a test can check the pixels. */
export const SOLID: Record<string, [number, number, number]> = {
  partitioned: [200, 40, 120],
  denied: [10, 200, 30],
  swapa: [220, 120, 20],
  swapb: [20, 60, 200],
};

const IMAGES: Record<string, Buffer> = {
  cross: png(320, 200, { seed: 1 }),
  blob: png(320, 200, { seed: 2 }),
  revoked: png(320, 200, { seed: 3 }),
  signed: png(320, 200, { seed: 4 }),
  cookie: png(320, 200, { seed: 5 }),
  hotlink: png(320, 200, { seed: 6 }),
  cors: png(320, 200, { seed: 7 }),
  w400: png(400, 250, { seed: 8 }),
  w800: png(800, 500, { seed: 9 }),
  w1600: png(1600, 1000, { seed: 10 }),
  alpha: png(300, 200, { rgba: [30, 90, 220, 128] }),
  offline: png(320, 200, { seed: 11 }),
  crash: png(320, 200, { seed: 12 }),
  partitioned: png(320, 200, { rgba: [...SOLID.partitioned, 255] }),
  denied: png(320, 200, { rgba: [...SOLID.denied, 255] }),
  swapa: png(320, 200, { rgba: [...SOLID.swapa, 255] }),
  swapb: png(320, 200, { rgba: [...SOLID.swapb, 255] }),
};

/** The fixture video, and its sha256. */
export const VIDEO = readFileSync(new URL('./clip.mp4', import.meta.url));
export const VIDEO_SHA = createHash('sha256').update(VIDEO).digest('hex');
export const VIDEO_SECONDS = 2;

export const imageBytes = (name: string): Buffer => {
  const bytes = IMAGES[name];
  if (!bytes) throw new Error(`no fixture image ${name}`);
  return bytes;
};
export const imageSha = (name: string) =>
  createHash('sha256').update(imageBytes(name)).digest('hex');

export interface LogEntry {
  t: number;
  host: string;
  path: string;
  status: number;
  sha256: string | null;
  cookie: string | null;
  referer: string | null;
}

export interface AcquireServer {
  port: number;
  /** `http://<host>:<port><path>` */
  url(host: string, path: string): string;
  log: LogEntry[];
  close(): Promise<void>;
}

/** Extra response headers of a fixture page. */
const PAGE_HEADERS: Record<string, Record<string, string>> = {
  // The page's own scripts may not fetch other sites, so route 1 fails for its image.
  cors: { 'content-security-policy': "connect-src 'self'" },
};

const SECRET = 'saver-e2e';
const SIGNED_TTL_MS = 30_000;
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

const html = (title: string, body: string) =>
  '<!doctype html><html><head><meta charset="utf-8">' +
  `<title>${title}</title><style>body{margin:0;font:14px sans-serif}` +
  'img{display:block;margin:120px 40px}</style></head>' +
  `<body><h1>${title}</h1>${body}</body></html>`;

export async function startAcquireServer(): Promise<AcquireServer> {
  const log: LogEntry[] = [];
  let port = 0;
  const url = (host: string, path: string) => `http://${host}:${port}${path}`;

  /** Fixture pages, by name. Each image has id "target". */
  const pages: Record<string, () => string> = {
    cross: () =>
      html('Cross-origin image', `<img id="target" src="${url('cdn.test', '/img/cross.png')}">`),
    hotlink: () =>
      html('Hotlink image', `<img id="target" src="${url('cdn.test', '/img/hotlink.png')}">`),
    blob: () =>
      html(
        'Blob image',
        `<img id="target"><script>
          fetch('/img/blob.png').then((r) => r.blob()).then((b) => {
            document.getElementById('target').src = URL.createObjectURL(b);
          });
        </script>`,
      ),
    revoked: () =>
      html(
        'Revoked blob image',
        `<img id="target"><script>
          fetch('/img/revoked.png').then((r) => r.blob()).then((b) => {
            const img = document.getElementById('target');
            const u = URL.createObjectURL(b);
            img.onload = () => { URL.revokeObjectURL(u); document.body.dataset.revoked = '1'; };
            img.src = u;
          });
        </script>`,
      ),
    signed: () => {
      const exp = Date.now() + SIGNED_TTL_MS;
      const path = '/img/signed.png';
      return html(
        'Signed URL image',
        `<img id="target" src="${url('cdn.test', `${path}?exp=${exp}&sig=${sign(path, exp)}`)}">`,
      );
    },
    cookie: () =>
      html(
        'Cookie-gated image',
        `<img id="target"><script>
          document.cookie = 'gate=1; domain=page.test; path=/';
          document.getElementById('target').src = ${JSON.stringify(url('img.page.test', '/img/cookie.png'))};
        </script>`,
      ),
    partitioned: () =>
      html(
        'Partitioned cookie image',
        `<iframe id="setter" src="${url('cdn.test', '/set-cookie')}" width="10" height="10"></iframe>
         <img id="target" width="320" height="200"><script>
          document.getElementById('setter').onload = () => {
            document.getElementById('target').src = ${JSON.stringify(url('cdn.test', '/img/partitioned.png'))};
          };
        </script>`,
      ),
    denied: () =>
      html('Denied image', `<img id="target" src="${url('deny.test', '/img/denied.png')}">`),
    cors: () => html('CORS image', `<img id="target" src="${url('cors.test', '/img/cors.png')}">`),
    // A gallery that shows another image in the same element later (swapImage in the test).
    swap: () =>
      html('Gallery image', `<img id="target" src="${url('deny.test', '/img/swapa.png')}">`),
    lazy: () =>
      html(
        'Lazy srcset image',
        '<div style="height:2400px"></div><img id="target" loading="lazy" width="200" height="125"' +
          ' sizes="200px" src="/img/w400.png"' +
          ' srcset="/img/w400.png 400w, /img/w800.png 800w, /img/w1600.png 1600w">',
      ),
    alpha: () => html('Transparent image', '<img id="target" src="/img/alpha.png">'),
    offline: () => html('Offline image', '<img id="target" src="/img/offline.png">'),
    crash: () => html('Crash image', '<img id="target" src="/img/crash.png">'),
    // A cross-site video file: the video menu, then route 2 after Allow.
    video: () =>
      html(
        'A short clip',
        `<video id="target" src="${url('cdn.test', '/vid/clip.mp4')}" controls muted preload="auto"
          width="320" height="180" style="display:block;margin:120px 40px"></video>`,
      ),
    // A player that covers its <video> with its own element (as YouTube, X and Instagram do).
    overlay: () => coveredPlayer(1),
    overlay2: () => coveredPlayer(2),
  };

  function coveredPlayer(n: number) {
    return html(
      'A covered clip',
      `<div style="position:relative;width:320px;height:180px;margin:120px 40px">
          <video src="${url('cdn.test', `/vid/clip.mp4?player=${n}`)}" muted preload="auto"
            width="320" height="180" style="display:block"></video>
          <div id="target" style="position:absolute;inset:0;background:transparent"></div>
        </div>`,
    );
  }

  /** The fixture video: 206 for a Range request (the <video>), 200 with the whole file else. */
  const serveVideo = (req: IncomingMessage, res: ServerResponse) => {
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    const headers = {
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    };
    let status = 200;
    let body = VIDEO;
    if (range) {
      const start = range[1] ? Number(range[1]) : Math.max(0, VIDEO.length - Number(range[2]));
      const end =
        range[1] && range[2] ? Math.min(Number(range[2]), VIDEO.length - 1) : VIDEO.length - 1;
      status = 206;
      body = VIDEO.subarray(start, end + 1);
      Object.assign(headers, { 'content-range': `bytes ${start}-${end}/${VIDEO.length}` });
    }
    log.push({
      t: Date.now(),
      host: 'cdn.test',
      path: '/vid/clip.mp4',
      status,
      sha256: status === 200 ? VIDEO_SHA : null,
      cookie: req.headers.cookie ?? null,
      referer: req.headers.referer ?? null,
    });
    res.writeHead(status, { ...headers, 'content-length': String(body.length) });
    res.end(body);
  };

  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    const u = new URL(req.url ?? '/', 'http://x');
    const page = /^\/page\/([a-z0-9]+)\.html$/.exec(u.pathname)?.[1];
    if (host === 'page.test' && page && pages[page]) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        ...PAGE_HEADERS[page],
      });
      res.end(pages[page]());
      return;
    }
    if (host === 'cdn.test' && u.pathname === '/set-cookie') {
      // Set in a third-party frame: Total Cookie Protection partitions it under page.test.
      res.writeHead(200, { 'set-cookie': 'pgate=1; path=/', 'content-type': 'text/html' });
      res.end('<!doctype html><p>cookie</p>');
      return;
    }
    if (host === 'cdn.test' && u.pathname === '/vid/clip.mp4') {
      serveVideo(req, res);
      return;
    }
    const name = /^\/img\/([a-z0-9]+)\.png$/.exec(u.pathname)?.[1];
    if (!name || !IMAGES[name]) {
      res.writeHead(404).end();
      return;
    }
    const jar = cookies(req);
    const referer = req.headers.referer ?? null;
    let status = 200;
    if (name === 'signed') {
      const exp = Number(u.searchParams.get('exp'));
      if (u.searchParams.get('sig') !== sign(u.pathname, exp) || Date.now() > exp) status = 403;
    } else if (name === 'cookie' && jar.gate !== '1') {
      status = 403;
    } else if (name === 'partitioned' && jar.pgate !== '1') {
      status = 403;
    } else if (name === 'hotlink' && !referer?.startsWith(url('page.test', '/'))) {
      status = 403;
    }
    const bytes = status === 200 ? IMAGES[name] : null;
    log.push({
      t: Date.now(),
      host,
      path: u.pathname,
      status,
      sha256: bytes ? createHash('sha256').update(bytes).digest('hex') : null,
      cookie: req.headers.cookie ?? null,
      referer,
    });
    const headers: Record<string, string> = { 'cache-control': 'no-store' };
    if (host === 'cors.test') headers['access-control-allow-origin'] = '*';
    if (!bytes) {
      res.writeHead(status, { ...headers, 'content-type': 'text/html' });
      res.end('<!doctype html><title>Forbidden</title>');
      return;
    }
    res.writeHead(200, { ...headers, 'content-type': 'image/png' });
    res.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  return {
    port,
    url,
    log,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
