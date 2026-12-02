// The e2e harness's ports (web/e2e/ports.ts, round 2 of 2026-11-29): two runs side by side, each
// with its own E2E_PORT, must not share the cutout function's port, and that function must allow
// the run's own origin. Until round 2 it always listened on 127.0.0.1:5176.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

async function portsFor(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v as string);
  const cutout = await import('../e2e/cutout_function');
  const ports = await import('../e2e/ports');
  return { cutout, ports };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('e2e ports', () => {
  it('derives the cutout function from E2E_PORT, so two runs never share it', async () => {
    const a = await portsFor({ E2E_PORT: '5206' });
    const urlA = a.cutout.FUNCTIONS_URL;
    const b = await portsFor({ E2E_PORT: '5207' });
    const urlB = b.cutout.FUNCTIONS_URL;
    expect(urlA).not.toBe(urlB);
    const portOf = (url: string) => Number(new URL(url).port);
    // Neither run's function sits on the other run's library port either.
    for (const port of [portOf(urlA), portOf(urlB)]) expect([5206, 5207]).not.toContain(port);
    expect(a.ports.ORIGIN).toBe('http://localhost:5206');
  });

  it('takes E2E_FUNCTIONS_PORT when it is given', async () => {
    const { cutout } = await portsFor({ E2E_PORT: '5206', E2E_FUNCTIONS_PORT: '7206' });
    expect(cutout.FUNCTIONS_URL).toBe('http://127.0.0.1:7206/functions/v1');
  });

  it('keeps make web-local off the default e2e port', async () => {
    const { ports } = await portsFor({ E2E_PORT: undefined, WEB_LOCAL_PORT: undefined });
    expect(ports.E2E_PORT).toBe(5175);
    expect(ports.WEB_LOCAL_PORT).not.toBe(ports.E2E_PORT);
    expect(ports.WEB_LOCAL_PORT).not.toBe(ports.FUNCTIONS_PORT);
    // The Makefile serves it and look-prod-copy.spec.ts shoots it: one port for both.
    const makefile = readFileSync(join(__dirname, '..', '..', 'Makefile'), 'utf8');
    expect(Number(/^WEB_LOCAL_PORT \?= (\d+)$/m.exec(makefile)?.[1])).toBe(ports.WEB_LOCAL_PORT);
  });

  it('refuses a port that is not one', async () => {
    await expect(portsFor({ E2E_PORT: 'abc' })).rejects.toThrow(/E2E_PORT/);
  });

  it('names a reused build made for another run’s function port', async () => {
    vi.resetModules();
    const { wrongBuild } = await import('../e2e/harness');
    const dir = mkdtempSync(join(tmpdir(), 'saver-headers-'));
    try {
      const headers = (connect: string) =>
        `/*\n  Content-Security-Policy: default-src 'self'; connect-src 'self' ${connect}; img-src 'self'\n`;
      writeFileSync(join(dir, '_headers'), headers('http://127.0.0.1:6206'));
      expect(wrongBuild(dir, 'http://127.0.0.1:6206/functions/v1')).toBeNull();
      // Not a prefix match: 62061 is another port.
      writeFileSync(join(dir, '_headers'), headers('http://127.0.0.1:62061'));
      expect(wrongBuild(dir, 'http://127.0.0.1:6206/functions/v1')).toMatch(/SKIP_BUILD/);
      writeFileSync(join(dir, '_headers'), headers('http://127.0.0.1:5176'));
      expect(wrongBuild(dir, 'http://127.0.0.1:6206/functions/v1')).toMatch(/E2E_PORT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
