// @vitest-environment jsdom
// vitest:page_text (WP-10.15): a caret request for a block not drawn yet waits for its editor,
// and the neighbor of a text block is the one drawn before or after it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearFocusRequests, neighborText, onFocusRequest, requestFocus } from './focus';

afterEach(clearFocusRequests);

describe('focus requests', () => {
  it('go to a mounted editor at once and wait for one that is not there yet', () => {
    const a = vi.fn();
    const stop = onFocusRequest('a', a);
    requestFocus('a', 'end');
    expect(a).toHaveBeenCalledWith({ at: 'end' });
    requestFocus('b', 3, 'x');
    const b = vi.fn();
    onFocusRequest('b', b);
    expect(b).toHaveBeenCalledWith({ at: 3, type: 'x' });
    stop();
    requestFocus('a', 'start');
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('finds the text block drawn above or below', () => {
    document.body.innerHTML = `<div class="page-doc">
      <div data-text-block="t1"></div><div data-block-kind="row"></div>
      <div data-text-block="t2"><p id="in"></p></div><div data-text-block="t3"></div></div>`;
    const from = document.getElementById('in')!;
    expect(neighborText(from, 't2', 'up')).toBe('t1');
    expect(neighborText(from, 't2', 'down')).toBe('t3');
    expect(neighborText(from, 't1', 'up')).toBeNull();
    expect(neighborText(from, 'zz', 'down')).toBeNull();
    document.body.innerHTML = '';
  });
});
