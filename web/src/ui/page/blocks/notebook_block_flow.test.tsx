// @vitest-environment jsdom
// vitest:notebook_block_flow (review 2026-11-29): a notebook whose first page could not be made
// says so and offers "New page", which tries again; deleting the open page closes its editor (so
// a waiting edit is saved) before the page goes to Trash, and the toast's Undo is the same undo
// as ⌘Z (undoDeletePage with the delete's tag).
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import type { Block, Page } from '@/core/page/model';
import type { PageEditor } from '@/core/page/editor';
import { TipProvider } from '@/ui/kit/popover';

const events: string[] = [];
const core = vi.hoisted(() => ({
  addPage: vi.fn(),
  deletePage: vi.fn(),
  undoDeletePage: vi.fn(),
}));
const state = vi.hoisted(() => ({ ctx: null as unknown, app: null as unknown }));

vi.mock('@/core/page/notebook', async (original) => ({
  ...(await original<typeof import('@/core/page/notebook')>()),
  ...core,
}));
vi.mock('../context', () => ({ usePage: () => state.ctx }));
vi.mock('@/ui/app/context', () => ({ useApp: () => state.app }));
vi.mock('@/data/library', () => ({ useItemRows: () => null }));
vi.mock('../items/handlers', () => ({ useItemHandlers: () => ({ onOpen: vi.fn() }) }));
vi.mock('@/ui/notebook/Notebook', () => ({
  SaveLine: () => null,
  Notebook: ({ item }: { item: Row }) => {
    useEffect(() => {
      events.push(`open ${item.id}`);
      return () => void events.push(`close ${item.id}`);
    }, [item.id]);
    return <div data-testid="editor">{item.id}</div>;
  },
}));

const { NotebookBlock } = await import('./NotebookBlock');

const BLOCK = { id: 'nb', kind: 'row', parent: null, key: 'a', props: { layout: 'notebook' } };
const note = (id: string, title: string) => ({ id, type: 'note', title, body_md: '' }) as Row;

function draw(pages: Row[], over: Record<string, unknown> = {}) {
  const page = { rows: new Map([['nb', pages]]) } as unknown as Page;
  const notify = vi.fn();
  state.app = { account: {}, organize: {}, notify };
  state.ctx = {
    // The core is mocked: its history keeps every tag (the delete's toast watches its own).
    editor: { history: { watch: () => true } } as unknown as PageEditor,
    collectionId: 'c1',
    fresh: null,
    clearFresh: vi.fn(),
    whenPage: vi.fn(async () => true),
    run: (fn: (ed: PageEditor) => Promise<unknown>) => fn({} as PageEditor).catch(() => undefined),
    ...over,
  };
  render(
    <TipProvider>
      <NotebookBlock
        block={BLOCK as unknown as Block}
        page={page}
        editor={{} as PageEditor}
        index={0}
        parent={null}
      />
    </TipProvider>,
  );
  return { notify, ctx: state.ctx as { clearFresh: ReturnType<typeof vi.fn> } };
}

beforeEach(() => {
  events.length = 0;
  for (const f of Object.values(core)) f.mockReset();
});
afterEach(cleanup);

describe('the notebook block', () => {
  it('offers "New page" again when its first page could not be made', async () => {
    core.addPage.mockRejectedValueOnce(new Error('offline'));
    const { ctx } = draw([], { fresh: 'nb' });
    await vi.waitFor(() => expect(ctx.clearFresh).toHaveBeenCalled());
    expect(core.addPage).toHaveBeenCalledTimes(1);
    expect(screen.getByText('No pages yet')).toBeTruthy();
    core.addPage.mockResolvedValueOnce('p9');
    const adds = screen.getAllByRole('button', { name: 'New page' });
    fireEvent.click(adds[adds.length - 1]);
    await vi.waitFor(() => expect(core.addPage).toHaveBeenCalledTimes(2));
  });

  it('closes the open page before it goes to Trash, and Undo is the delete’s own undo', async () => {
    core.deletePage.mockImplementation(async (_deps: unknown, id: string) => {
      events.push(`trash ${id}`);
      return `tag-${id}`;
    });
    core.undoDeletePage.mockResolvedValue(true);
    const { notify } = draw([note('p1', 'One'), note('p2', 'Two')]);
    expect(screen.getByTestId('editor').textContent).toBe('p1');
    const menu = screen.getByRole('button', { name: 'Page actions' });
    fireEvent.pointerDown(menu, { button: 0, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete page' }));
    await vi.waitFor(() => expect(events).toContain('trash p1'));
    expect(events.indexOf('close p1')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('close p1')).toBeLessThan(events.indexOf('trash p1'));
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
    const [message, opts] = notify.mock.calls[0] as [string, { action: { run(): void } }];
    expect(message).toBe('Deleted “One”');
    opts.action.run();
    await vi.waitFor(() =>
      expect(core.undoDeletePage).toHaveBeenCalledWith(expect.anything(), 'tag-p1'),
    );
  });
});
