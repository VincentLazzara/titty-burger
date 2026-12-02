// vitest:motion_tokens (WP-10.29, R-55, audit #54): one motion vocabulary. The tokens of 07 §3
// exist in light and dark; the files WP-10.29 owns use no raw durations or easings; and the rest
// of web/src is listed by owning track, for each track to fix in its own files (WP-10.30 sweeps).
import { describe, expect, it } from 'vitest';
import { readSource, sourceFiles } from './audit_files';
import { ownerOf, styleLineOwners, type Track } from './owners';
import { cssMotionFindings, tsMotionFindings, type Finding } from './source_audit';

const LIGHT: Record<string, string> = {
  '--dur-fast': '120ms',
  '--dur': '200ms',
  '--dur-slow': '360ms',
  '--dur-type': '18ms',
  '--urge-day': '#b7791f',
  '--urge-hour': '#c2410c',
  '--urge-now': '#d23b3b',
  '--paper': '#fbf8f1',
  '--paper-ink': '#3d3a31',
  '--paper-rule': '#ece6d3',
  '--paper-muted': '#a39e86',
  '--placard': '#faf8f5',
  '--placard-ink': '#262626',
  '--placard-muted': '#8a8780',
  '--placard-line': '#e6e3dd',
  '--placard-back': '#e8edf3',
  '--sticky-lemon': '#f7e27a',
  '--sticky-lime': '#d4f84c',
  '--sticky-peach': '#ffc8a6',
  '--sticky-sky': '#bde0ff',
  '--glass-tint': 'rgb(18 18 20 / 0.32)',
  '--glass-line': 'rgb(255 255 255 / 0.22)',
  '--glass-blur': '18px',
  '--key-bg': '#ffffff',
  '--grain-opacity': '0.035',
};
const DARK: Record<string, string> = {
  '--urge-day': '#f2c14e',
  '--urge-hour': '#f59e5b',
  '--urge-now': '#f07171',
  '--paper': '#26241f',
  '--paper-ink': '#e9e4d6',
  '--paper-rule': '#34312a',
  '--paper-muted': '#8f8a78',
  '--placard': '#242320',
  '--placard-ink': '#ecebe6',
  '--placard-muted': '#9a968c',
  '--placard-line': '#34322e',
  '--placard-back': '#1e2530',
  '--glass-tint': 'rgb(10 10 12 / 0.42)',
  '--glass-line': 'rgb(255 255 255 / 0.16)',
  '--key-bg': '#26282c',
  '--grain-opacity': '0.055',
};

const css = readSource('styles.css');

/** The declarations of the first rule whose selector list is exactly `selector`. */
function block(selector: string): Map<string, string> {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(at, css.indexOf('\n}', at));
  const decls = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g))
    decls.set(m[1], m[2].replace(/\s+/g, ' ').trim());
  return decls;
}

/**
 * R-62 (WP-10.72): a styled title's intros keep the approved mockup's timings, the one exception
 * to R-55's durations. Only the intros' own lines are let through; the rest of those files is
 * audited as usual.
 */
const INTRO_TIMINGS: Record<string, RegExp> = {
  'ui/page/title_intro.ts':
    /^Motion duration literal: \w+: \{ duration: \d+(, (stagger|delay): \d+)? \},$/,
  // The intros on the title, and their previews in the editor's Motion tiles (WP-10.73).
  'styles/title_style.css': /^animation: ts-(draw|rise|blur-in|dry|pv-bleed|pv-dry|pv-line) /,
};

/** Every finding in web/src, by track ('none' for a file nobody owns). */
function report(): Map<string, string[]> {
  const byTrack = new Map<string, string[]>();
  const add = (track: Track | null, path: string, f: Finding) => {
    if (INTRO_TIMINGS[path]?.test(f.text)) return;
    const key = track ?? 'none';
    byTrack.set(key, [...(byTrack.get(key) ?? []), `${path}:${f.line} ${f.text}`]);
  };
  for (const path of sourceFiles(['.css', '.ts', '.tsx'])) {
    // The audit's own patterns.
    if (path === 'lib/source_audit.ts') continue;
    // The tokens' twin for Motion and the Web Animations API.
    if (path === 'ui/kit/motion.ts') continue;
    const text = readSource(path);
    if (path === 'styles.css') {
      const owners = styleLineOwners(text);
      for (const f of cssMotionFindings(text)) add(owners[f.line - 1], path, f);
    } else if (path.endsWith('.css')) {
      for (const f of cssMotionFindings(text)) add(ownerOf(path), path, f);
    } else {
      for (const f of tsMotionFindings(text)) add(ownerOf(path), path, f);
    }
  }
  return byTrack;
}

describe('motion tokens', () => {
  it('defines the round-11 tokens in light', () => {
    const root = block(':root');
    for (const [name, value] of Object.entries(LIGHT)) expect(root.get(name), name).toBe(value);
    expect(root.get('--key-shadow')).toContain('inset 0 -1.5px 0 rgb(15 23 42 / 0.06)');
    expect(root.get('--key-shadow-pressed')).toContain('inset 0 1px 2px rgb(15 23 42 / 0.16)');
  });

  it('redefines the shaded tokens for dark and the dark presets', () => {
    for (const selector of [
      ":root[data-theme='dark']",
      ":root[data-preset='darkroom'],\n:root[data-preset='studio']",
    ]) {
      const dark = block(selector);
      for (const [name, value] of Object.entries(DARK))
        expect(dark.get(name), `${selector} ${name}`).toBe(value);
      expect(dark.get('--key-shadow-pressed')).toContain('inset 0 1px 3px rgb(0 0 0 / 0.6)');
    }
  });

  it('routes Tailwind’s bare transitions onto the tokens', () => {
    expect(css).toContain('--default-transition-duration: var(--dur-fast);');
    expect(css).toContain('--default-transition-timing-function: var(--ease-out);');
  });

  it('finds raw times, beziers and ease keywords, and allows token fallbacks', () => {
    const found = cssMotionFindings(
      [
        '.a { transition: opacity 200ms ease; }',
        '.b { transition: transform var(--dur, 200ms) var(--ease-out); }',
        '.c { animation: fade 1s linear; }',
        '.c2 { animation: spin 1s linear infinite; }',
        '.d { transition-duration: 0.01ms !important; }',
        '.e { transition: opacity var(--dur) cubic-bezier(0.2, 0, 0, 1); }',
        ':root { --dur: 200ms; --ease-out: cubic-bezier(0.22, 1, 0.36, 1); --hover-duration: 420ms; }',
      ].join('\n'),
    );
    expect(found.map((f) => f.line)).toEqual([1, 3, 6, 7]);
    expect(
      tsMotionFindings(
        [
          "className='transition-colors duration-200'",
          "className='duration-(--dur-fast) ease-(--ease-out)'",
          'transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}',
          'transition={{ duration: DUR, ease: EASE_OUT }}',
          "style={{ transition: 'opacity 300ms' }}",
        ].join('\n'),
      ).map((f) => f.line),
    ).toEqual([1, 3, 3, 5]);
  });

  it('leaves no raw motion in the files WP-10.29 owns, and lists the rest by track', () => {
    const byTrack = report();
    const others = [...byTrack].filter(([track]) => track !== 'I');
    if (others.length)
      console.info(
        `Raw motion left for other tracks (WP-10.30 sweeps):\n${others
          .map(([track, list]) => `  ${track}: ${list.length}\n    ${list.join('\n    ')}`)
          .join('\n')}`,
      );
    expect(byTrack.get('I') ?? []).toEqual([]);
    // WP-10.30 swept the other tracks' files: none is left anywhere in web/src.
    expect(Object.fromEntries(others)).toEqual({});
  });
});
