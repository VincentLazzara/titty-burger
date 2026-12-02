// vitest:panel_drop (WP-10.61 review): the sidebar's drop results. Each saved item's line links to
// the item in the web library (a new tab); a line with no item, or a build with no library address,
// is plain text. Every line goes away after RESULT_MS, except one offering "Allow and retry": its
// time starts when a retry saved the image. The drop names this sidebar's window.
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import type { DropResult } from '../background/drops';
import { libraryItemUrl } from '../ui/library';
import { PanelDrop, RESULT_MS } from './drop';

let dom: JSDOM | null = null;
afterEach(() => dom?.window.close());

const RESULTS: DropResult[] = [
  { kind: 'image', label: 'walnut.jpg', ok: true, itemId: 'item-1' },
  { kind: 'link', label: 'https://shop.example/oak', ok: true, itemId: 'item-2' },
  { kind: 'file', fileKind: 'file', label: 'manual.pdf', ok: false, reason: 'too_large' },
];

function setup(
  link: (id: string) => string | null,
  results: DropResult[] = RESULTS,
  more: { retry?: () => Promise<unknown>; granted?: () => Promise<boolean> } = {},
) {
  dom = new JSDOM(
    '<main><textarea id="editor"></textarea><ul id="results"></ul></main><div id="overlay"><p id="text"></p></div>',
  );
  const doc = dom.window.document;
  const timers: { run: () => void; ms: number }[] = [];
  const sent: unknown[] = [];
  const drop = new PanelDrop(
    doc,
    {
      overlay: doc.getElementById('overlay')!,
      overlayText: doc.getElementById('text')!,
      results: doc.getElementById('results') as HTMLUListElement,
      editor: doc.getElementById('editor')!,
    },
    {
      t: (key, ...subs) => (subs.length ? `${key}:${subs.join(',')}` : key),
      send: async <T>(request: unknown) => {
        sent.push(request);
        if ((request as { cmd: string }).cmd === 'imageRetry') return (await more.retry!()) as T;
        return results as T;
      },
      request: async () => (more.granted ? more.granted() : true),
      link,
      windowId: () => 4,
      later: (run, ms) => timers.push({ run, ms }),
    },
  );
  const event = {
    target: doc.body,
    preventDefault: () => undefined,
    dataTransfer: {
      types: ['text/uri-list'],
      getData: (type: string) => (type === 'text/uri-list' ? 'https://shop.example/oak' : ''),
      files: [],
    },
  } as unknown as DragEvent;
  return { drop, doc, timers, event, sent };
}

describe('sidebar drop results', () => {
  it('links each saved item to the web library and clears every line after five minutes', async () => {
    const s = setup((id) => libraryItemUrl(id, 'https://library.example/'));
    expect(await s.drop.onDrop(s.event)).toEqual(RESULTS);
    const lines = [...s.doc.querySelectorAll('#results li')];
    expect(lines.map((li) => li.textContent)).toEqual([
      'dropFileTooLarge:manual.pdf',
      'dropSavedLink:https://shop.example/oak',
      'dropSavedImage:walnut.jpg',
    ]);
    const links = lines.map((li) => li.querySelector('a'));
    expect(links[0]).toBeNull();
    expect(links[1]!.getAttribute('href')).toBe('https://library.example/#/?item=item-2');
    expect(links[2]!.getAttribute('href')).toBe('https://library.example/#/?item=item-1');
    expect(links[2]!.target).toBe('_blank');
    expect(links[2]!.rel).toBe('noopener');
    expect(lines[0].classList.contains('error')).toBe(true);

    // The "Saving…" line and the three results each have their timer; when they run, the list is
    // empty again.
    expect(s.timers.map((t) => t.ms)).toEqual(Array(4).fill(RESULT_MS));
    expect(RESULT_MS).toBe(5 * 60_000);
    for (const timer of s.timers) timer.run();
    expect(s.doc.querySelectorAll('#results li')).toHaveLength(0);
  });

  it('a build with no library address shows plain lines', async () => {
    const s = setup((id) => libraryItemUrl(id, ''));
    await s.drop.onDrop(s.event);
    expect(s.doc.querySelectorAll('#results a')).toHaveLength(0);
    expect(s.doc.querySelectorAll('#results li')).toHaveLength(3);
  });
});

describe('Allow and retry', () => {
  const pending: DropResult = {
    kind: 'image',
    label: 'https://cdn.example/a.jpg',
    ok: true,
    itemId: 'item-9',
    imagePending: true,
    needsAccess: 'cdn.example',
    origins: ['https://cdn.example/*'],
  };

  it('the drop names the sidebar’s window', async () => {
    const s = setup(() => null);
    await s.drop.onDrop(s.event);
    expect(s.sent[0]).toMatchObject({ cmd: 'dropSave', fromPage: false, windowId: 4 });
  });

  it('a line with the button is not cleared; its time starts once a retry saved it', async () => {
    let answer: (state: unknown) => void = () => undefined;
    let granted = false;
    const s = setup(() => null, [pending], {
      granted: async () => granted,
      retry: () => new Promise((r) => (answer = r)),
    });
    await s.drop.onDrop(s.event);
    const line = () => s.doc.querySelector<HTMLLIElement>('#results li[data-item="item-9"]');
    // Only the "Saving…" line has a timer.
    expect(s.timers).toHaveLength(1);
    s.timers[0].run();
    expect(line()).not.toBeNull();
    const button = line()!.querySelector('button')!;
    // Access denied: the offer stands, still no timer.
    button.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(line()!.textContent).toContain('dropAccessDenied');
    expect(s.timers).toHaveLength(1);
    // Allowed, and the retry fails: the button comes back, still no timer.
    granted = true;
    button.click();
    await new Promise((r) => setTimeout(r, 0));
    answer({ phase: 'failed' });
    await new Promise((r) => setTimeout(r, 0));
    expect(line()!.textContent).toContain('dropRetryFailed');
    expect(button.disabled).toBe(false);
    expect(s.timers).toHaveLength(1);
    // The retry saves it: the button goes and the line's RESULT_MS starts.
    button.click();
    await new Promise((r) => setTimeout(r, 0));
    answer({ phase: 'saved' });
    await new Promise((r) => setTimeout(r, 0));
    expect(line()!.querySelector('button')).toBeNull();
    expect(s.timers.map((t) => t.ms)).toEqual([RESULT_MS, RESULT_MS]);
    s.timers[1].run();
    expect(line()).toBeNull();
  });
});

describe('libraryItemUrl', () => {
  it('opens the item over the library’s Home', () => {
    expect(libraryItemUrl('a b', 'https://saver-library.pages.dev')).toBe(
      'https://saver-library.pages.dev/#/?item=a%20b',
    );
    expect(libraryItemUrl('x', '')).toBeNull();
    expect(libraryItemUrl('', 'https://saver-library.pages.dev')).toBeNull();
  });
});
