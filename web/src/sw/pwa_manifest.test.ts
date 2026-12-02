// vitest:pwa_manifest (WP-10.28, R-53, ADR-0015 §6, TEST-44): the web manifest's fields and icons
// (their files exist at the sizes they claim, one maskable), the theme-color metas and the
// manifest link; the service worker has no fetch handler and imports WP-10.26's push module, and
// is built unhashed at /sw.js; it is registered only in production builds.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, SERVICE_WORKER_URL } from './register';

const WEB = join(import.meta.dirname, '../..');
const manifest = JSON.parse(readFileSync(join(WEB, 'public/manifest.webmanifest'), 'utf8'));

/** A PNG's width and height from its IHDR chunk. */
function pngSize(path: string): [number, number] {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('manifest', () => {
  it('opens Saver in its own window at Home', () => {
    expect(manifest).toMatchObject({
      name: 'Saver',
      short_name: 'Saver',
      start_url: '/#/',
      scope: '/',
      display: 'standalone',
      background_color: '#f0f1f3',
      theme_color: '#f0f1f3',
    });
    expect(manifest.shortcuts.map((s: { url: string }) => s.url)).toEqual(['/#/auctions']);
  });

  it('has 192, 512 and maskable 512 icons from the logo, and the logo itself', () => {
    const icons: { src: string; sizes: string; type: string; purpose: string }[] = manifest.icons;
    const png = icons.filter((i) => i.type === 'image/png');
    expect(png.map((i) => [i.sizes, i.purpose])).toEqual([
      ['192x192', 'any'],
      ['512x512', 'any'],
      ['512x512', 'maskable'],
    ]);
    for (const icon of png) {
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(pngSize(join(WEB, 'public', icon.src))).toEqual([w, h]);
    }
    const svg = icons.find((i) => i.type === 'image/svg+xml')!;
    expect(readFileSync(join(WEB, 'public', svg.src), 'utf8')).toBe(
      readFileSync(join(WEB, 'public/favicon.svg'), 'utf8'),
    );
  });

  it('is linked from the page with the theme colors and the touch icon', () => {
    const html = readFileSync(join(WEB, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toMatch(
      /name="theme-color" content="#f0f1f3" media="\(prefers-color-scheme: light\)"/,
    );
    expect(html).toMatch(
      /name="theme-color" content="#141517" media="\(prefers-color-scheme: dark\)"/,
    );
    expect(html).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"');
    expect(pngSize(join(WEB, 'public/icons/apple-touch-icon.png'))).toEqual([180, 180]);
  });
});

describe('service worker', () => {
  const source = readFileSync(join(WEB, 'src/sw/sw.ts'), 'utf8');

  it('has no fetch handler and no cache, and imports the push module', () => {
    const code = source.replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/['"]fetch['"]|onfetch|caches\b/);
    expect(code).toMatch(/^import '\.\/push';$/m);
    expect(code).toContain('skipWaiting');
    expect(code).toContain('clients.claim');
    expect(existsSync(join(WEB, 'src/sw/push.ts'))).toBe(true);
  });

  it('is built unhashed at /sw.js', () => {
    const config = readFileSync(join(WEB, 'vite.config.ts'), 'utf8');
    expect(config).toMatch(/fileName: \(\) => 'sw\.js'/);
    expect(config).toContain("formats: ['iife']");
    expect(SERVICE_WORKER_URL).toBe('/sw.js');
  });

  it('is registered in production builds only', async () => {
    const register = vi.fn(async () => ({}) as ServiceWorkerRegistration);
    const navigator = { serviceWorker: { register } as unknown as ServiceWorkerContainer };
    expect(await registerServiceWorker({ prod: false, navigator })).toBe(false);
    expect(register).not.toHaveBeenCalled();
    expect(await registerServiceWorker({ prod: true, navigator })).toBe(true);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(await registerServiceWorker({ prod: true, navigator: {} })).toBe(false);
    const main = readFileSync(join(WEB, 'src/main.tsx'), 'utf8');
    expect(main).toContain('registerServiceWorker({ prod: import.meta.env.PROD, navigator })');
  });
});
