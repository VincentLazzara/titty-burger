// @vitest-environment jsdom
// vitest:console_ring ("Report a problem", user 2026-11-29): the last 20 console errors and
// warnings and the page's uncaught errors and unhandled rejections, kept in memory from startup
// for the report's Context section. Nothing is sent anywhere; the console still prints them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleRing, formatValue, installConsoleRing, redact } from './console_ring';

afterEach(() => vi.restoreAllMocks());

function fakeWindow() {
  const target = new EventTarget();
  const printed: unknown[][] = [];
  const console = {
    error: (...args: unknown[]) => printed.push(['error', ...args]),
    warn: (...args: unknown[]) => printed.push(['warn', ...args]),
    log: (...args: unknown[]) => printed.push(['log', ...args]),
  };
  const win = Object.assign(target, { console }) as unknown as Window;
  return { win, console, printed, target };
}

describe('console ring', () => {
  it('keeps the newest entries only', () => {
    const ring = new ConsoleRing(3, () => 0);
    for (const n of [1, 2, 3, 4, 5]) ring.push('warn', [`warning ${n}`]);
    expect(ring.entries().map((e) => e.text)).toEqual(['warning 3', 'warning 4', 'warning 5']);
  });

  it('records console.error and console.warn and still prints them', () => {
    const { win, console, printed } = fakeWindow();
    const ring = installConsoleRing(win, {
      size: 20,
      now: () => Date.parse('2026-11-29T10:00:00Z'),
    });
    console.error('Sync failed', new TypeError('x is undefined'));
    console.warn('missing message %s', 'report.title');
    console.log('not kept');
    expect(printed.map((p) => p[0])).toEqual(['error', 'warn', 'log']);
    const [first, second] = ring.entries();
    expect(ring.entries()).toHaveLength(2);
    expect(first).toMatchObject({ at: '2026-11-29T10:00:00.000Z', level: 'error' });
    expect(first.text).toMatch(/^Sync failed TypeError: x is undefined/);
    expect(second).toMatchObject({ level: 'warn', text: 'missing message %s report.title' });
  });

  it('records uncaught errors and unhandled rejections', () => {
    const { win, target } = fakeWindow();
    const ring = installConsoleRing(win);
    const error = new ErrorEvent('error', {
      message: 'Uncaught ReferenceError: foo is not defined',
      filename: 'http://localhost:5175/assets/index-abc.js',
      lineno: 12,
      colno: 34,
    });
    target.dispatchEvent(error);
    const rejection = new Event('unhandledrejection') as Event & { reason?: unknown };
    rejection.reason = new Error('push refused');
    target.dispatchEvent(rejection);
    const [uncaught, rejected] = ring.entries();
    expect(uncaught.level).toBe('uncaught');
    expect(uncaught.text).toContain('foo is not defined');
    expect(uncaught.text).toContain('index-abc.js:12:34');
    expect(rejected.level).toBe('rejection');
    expect(rejected.text).toMatch(/^Error: push refused/);
  });

  it('installs once per window', () => {
    const { win, console } = fakeWindow();
    const a = installConsoleRing(win);
    const b = installConsoleRing(win);
    expect(b).toBe(a);
    console.error('once');
    expect(a.entries()).toHaveLength(1);
  });

  it('never keeps a sign-in token', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const ring = new ConsoleRing(5);
    ring.push('error', [`401 for Bearer ${jwt}`, { access_token: jwt }]);
    const [entry] = ring.entries();
    expect(entry.text).not.toContain(jwt);
    expect(entry.text).toContain('[token]');
  });

  it('replaces Bearer tokens, Supabase keys, sign-in returns and emails', () => {
    const text = redact(
      'GET failed: Authorization: Bearer abc.def-123 key sb_secret_AbC123_x sb_publishable_9z ' +
        '#access_token=tok1&refresh_token=tok2&provider_token=tok3&type=magiclink for me@example.com',
    );
    for (const secret of [
      'abc.def-123',
      'sb_secret_AbC123_x',
      'sb_publishable_9z',
      'tok1',
      'tok2',
      'tok3',
      'me@example.com',
    ])
      expect(text).not.toContain(secret);
    expect(text).toContain('Bearer [token]');
    expect(text).toContain('#access_token=[token]&refresh_token=[token]');
    expect(text).toContain('type=magiclink');
    expect(text).toContain('[email]');
    expect(redact('write to me@example.com', { emails: false })).toBe('write to me@example.com');
  });

  it('replaces a token before cutting a long value, so no piece of it is kept', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const value = `${'x'.repeat(985)} ${jwt}`;
    expect(formatValue(value)).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    const ring = new ConsoleRing(1);
    ring.push('error', [value]);
    expect(ring.entries()[0].text).not.toContain('eyJhbGci');
  });

  it('writes values short and safely', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(formatValue(cyclic)).toBe('[object]');
    expect(formatValue({ code: '42703', message: 'no column' })).toBe(
      '{"code":"42703","message":"no column"}',
    );
    expect(formatValue('x'.repeat(5000)).length).toBeLessThanOrEqual(1000);
  });
});
