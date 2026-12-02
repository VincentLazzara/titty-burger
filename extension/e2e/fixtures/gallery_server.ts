// Fixture server for e2e:multi_image (WP-2.17, TEST-14): a busy gallery page with 40 <img>
// elements, a CSS background image and an og:image. The Host header picks the site; the names
// are mapped to 127.0.0.1 by ACQUIRE_PREFS (acquire_server.ts):
//   page.test  the page and its same-origin images
//   cdn.test   a cross-site image without CORS headers (route 2 needs host permission)
//   cors.test  a cross-site image with Access-Control-Allow-Origin: *
//   deny.test  a cross-site image without CORS headers, for the denied permission
// The 40 images: 29 plain ones (g01-g29), g01 a second time, a srcset image, a <picture>, two
// 16 px icons, a 1×1 tracking pixel, cdn, cors, deny, and samea and sameb (same bytes).
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { png } from './acquire_server';

/** Solid color of the image that ends as a screenshot, so the test can check the pixels. */
export const DENY_COLOR: [number, number, number] = [10, 160, 200];

const same = png(300, 200, { seed: 160 });

const IMAGES: Record<string, Buffer> = {
  ...Object.fromEntries(
    Array.from({ length: 29 }, (_, i) => [
      `g${String(i + 1).padStart(2, '0')}`,
      png(300, 200, { seed: 101 + i }),
    ]),
  ),
  s400: png(400, 250, { seed: 140 }),
  s800: png(800, 500, { seed: 141 }),
  s1600: png(1600, 1000, { seed: 142 }),
  p1x: png(400, 250, { seed: 143 }),
  p2x: png(800, 500, { seed: 144 }),
  pfb: png(300, 200, { seed: 145 }),
  tiny1: png(16, 16, { seed: 146 }),
  tiny2: png(16, 16, { seed: 147 }),
  pixel: png(1, 1, { rgba: [0, 0, 0, 0] }),
  cdn: png(320, 200, { seed: 150 }),
  cors: png(320, 200, { seed: 151 }),
  deny: png(320, 200, { rgba: [...DENY_COLOR, 255] }),
  samea: same,
  sameb: same,
  bg: png(400, 300, { seed: 152 }),
  og: png(1200, 630, { seed: 153 }),
};

export const galleryBytes = (name: string): Buffer => {
  const bytes = IMAGES[name];
  if (!bytes) throw new Error(`no gallery image ${name}`);
  return bytes;
};
export const gallerySha = (name: string) =>
  createHash('sha256').update(galleryBytes(name)).digest('hex');

export interface GalleryLogEntry {
  host: string;
  path: string;
  status: number;
}

export interface GalleryServer {
  port: number;
  url(host: string, path: string): string;
  pageUrl: string;
  log: GalleryLogEntry[];
  close(): Promise<void>;
}

export async function startGalleryServer(): Promise<GalleryServer> {
  const log: GalleryLogEntry[] = [];
  let port = 0;
  const url = (host: string, path: string) => `http://${host}:${port}${path}`;

  const page = () => {
    const plain = Array.from(
      { length: 29 },
      (_, i) => `<img src="/img/g${String(i + 1).padStart(2, '0')}.png" alt="Gallery ${i + 1}">`,
    ).join('\n');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Gallery fixture</title>
<meta property="og:image" content="${url('page.test', '/img/og.png')}">
<style>
  body { margin: 0; font: 14px sans-serif; }
  .grid { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px; }
  .grid img { width: 150px; height: 100px; object-fit: cover; }
  #deny { display: block; width: 320px; height: 200px; margin: 24px; }
  #bg { width: 400px; height: 300px; background-image: url(/img/bg.png); }
</style></head><body>
<h1>Gallery fixture</h1>
<div class="grid">
${plain}
<img src="/img/g01.png" alt="Gallery 1 again">
<img id="srcset" src="/img/s400.png" sizes="150px"
  srcset="/img/s400.png 400w, /img/s800.png 800w, /img/s1600.png 1600w" alt="Srcset">
<picture><source srcset="/img/p1x.png 1x, /img/p2x.png 2x"><img id="picture" src="/img/pfb.png" alt="Picture"></picture>
<img src="/img/tiny1.png" alt="Icon 1" style="width:16px;height:16px">
<img src="/img/tiny2.png" alt="Icon 2" style="width:16px;height:16px">
<img src="/img/pixel.png" width="1" height="1" alt="" style="width:1px;height:1px">
<img id="cdn" src="${url('cdn.test', '/img/cdn.png')}" alt="CDN">
<img id="cors" src="${url('cors.test', '/img/cors.png')}" alt="CORS">
<img id="samea" src="/img/samea.png" alt="Same A">
<img id="sameb" src="/img/sameb.png" alt="Same B">
</div>
<img id="deny" src="${url('deny.test', '/img/deny.png')}" alt="Deny">
<div id="bg"></div>
</body></html>`;
  };

  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    const u = new URL(req.url ?? '/', 'http://x');
    if (host === 'page.test' && u.pathname === '/gallery.html') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(page());
      return;
    }
    const name = /^\/img\/([a-z0-9]+)\.png$/.exec(u.pathname)?.[1];
    if (!name || !IMAGES[name]) {
      res.writeHead(404).end();
      return;
    }
    log.push({ host, path: u.pathname, status: 200 });
    const headers: Record<string, string> = {
      'content-type': 'image/png',
      'cache-control': 'no-store',
    };
    if (host === 'cors.test') headers['access-control-allow-origin'] = '*';
    res.writeHead(200, headers);
    res.end(IMAGES[name]);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  return {
    port,
    url,
    pageUrl: url('page.test', '/gallery.html'),
    log,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
