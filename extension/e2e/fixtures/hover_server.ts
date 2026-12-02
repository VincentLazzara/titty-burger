// Fixture server for e2e:hover_save (WP-2.16). One HTTP port; the Host header picks the site.
// Firefox maps the names to 127.0.0.1 with network.dns.localDomains (HOVER_PREFS):
//   shop.test  the fixture page and its same-origin images
//   cdn.test   cross-site images without CORS headers
// /page/hover.html has: a large image inside a link, a small image shown large, a CSS background
// image, a cross-site image, an image that the CDN serves once, and a lazy srcset image.
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { png } from './acquire_server';

export const HOVER_PREFS = { 'network.dns.localDomains': 'shop.test,cdn.test' };

const IMAGES: Record<string, Buffer> = {
  big: png(640, 400, { seed: 31 }),
  small: png(64, 64, { seed: 32 }),
  bg: png(600, 400, { seed: 33 }),
  w400: png(400, 250, { seed: 34 }),
  w800: png(800, 500, { seed: 35 }),
  w1600: png(1600, 1000, { seed: 36 }),
  cross: png(500, 300, { seed: 37 }),
  once: png(500, 300, { rgba: [230, 60, 40, 255] }),
};

export const hoverSha = (name: string) => createHash('sha256').update(IMAGES[name]).digest('hex');

export interface HoverServer {
  url(host: string, path: string): string;
  /** Image requests: host, path and status. */
  log: { host: string; path: string; status: number }[];
  close(): Promise<void>;
}

export async function startHoverServer(): Promise<HoverServer> {
  const log: HoverServer['log'] = [];
  let port = 0;
  const url = (host: string, path: string) => `http://${host}:${port}${path}`;
  let onceServed = false;

  const page = () =>
    '<!doctype html><html><head><meta charset="utf-8"><title>Hover fixture</title>' +
    '<style>body{margin:0;font:14px sans-serif}.block{display:block;margin:40px}</style>' +
    '</head><body><h1>Hover fixture</h1>' +
    '<a id="link" class="block" href="/page/other.html" style="width:320px">' +
    '<img id="big" src="/img/big.png" width="320" height="200"></a>' +
    '<img id="small" class="block" src="/img/small.png" width="240" height="240">' +
    '<div id="bg" class="block" style="width:300px;height:200px;' +
    'background:url(/img/bg.png) center/cover no-repeat"></div>' +
    `<img id="cross" class="block" src="${url('cdn.test', '/img/cross.png')}" width="250" height="150">` +
    `<img id="once" class="block" src="${url('cdn.test', '/img/once.png')}" width="250" height="150">` +
    '<div style="height:1600px"></div>' +
    '<img id="lazy" class="block" loading="lazy" width="160" height="100" sizes="160px"' +
    ' src="/img/w400.png" srcset="/img/w400.png 400w, /img/w800.png 800w, /img/w1600.png 1600w">' +
    '<script>window.linkClicks = 0; window.docClicks = 0;' +
    "document.getElementById('link').addEventListener('click', () => { window.linkClicks++; });" +
    "document.addEventListener('click', () => { window.docClicks++; });</script>" +
    '</body></html>';

  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (host === 'shop.test' && path === '/page/hover.html') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(page());
      return;
    }
    if (host === 'shop.test' && path === '/page/other.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>Other page</title><p>Other page</p>');
      return;
    }
    const name = /^\/img\/([a-z0-9]+)\.png$/.exec(path)?.[1];
    const sameOrigin = ['big', 'small', 'bg', 'w400', 'w800', 'w1600'];
    const ok =
      !!name &&
      !!IMAGES[name] &&
      (host === 'shop.test' ? sameOrigin.includes(name) : ['cross', 'once'].includes(name));
    // The CDN serves "once" a single time (an image URL that stops working after page load).
    const status = ok && !(name === 'once' && onceServed) ? 200 : 404;
    if (status === 200 && name === 'once') onceServed = true;
    log.push({ host, path, status });
    if (status !== 200) {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>Not found</title>');
      return;
    }
    // Same-site images may come from the cache (the background probe); CDN images may not.
    const cache = host === 'shop.test' ? 'max-age=3600' : 'no-store';
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': cache });
    res.end(IMAGES[name!]);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  return {
    url,
    log,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
