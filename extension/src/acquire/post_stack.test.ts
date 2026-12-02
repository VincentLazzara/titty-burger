// @vitest-environment jsdom
// vitest:post_stack (WP-10.24, R-27, ADR-0016): images saved from one X, Instagram or Threads post
// stack by themselves. The stack id is uuidv5(NS_POST_STACK, '<user_id>:<canonical post URL>'), one
// stack per account and post (stacks.id is global on the server). The canonical URL is https, a
// lower-case host (twitter.com is x.com, threads.net is www.threads.com, instagram.com is
// www.instagram.com), the post's path only, no query or fragment. The name is "@handle". The post
// URL is the enclosing post's permalink, else the page URL when that is a post; other pages are
// left alone. The save writes the stack row once and the item's stack_id and stack_key.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { Account, type EngineEnv } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import { uuidV5 } from '../sync/tags';
import { saveNewImage, type ImageFile } from './save';
import {
  NS_POST_STACK,
  enclosingPostUrl,
  postStack,
  postStackFor,
  postStackId,
} from './post_stack';

const fixture = JSON.parse(
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../tools/fixtures/uuid-namespaces.json',
    ),
    'utf8',
  ),
) as {
  namespaces: Record<string, string>;
  cases: { namespace: string; name: string; uuid: string }[];
};

describe('post stacks: canonical URLs and handles', () => {
  it.each([
    // X: permalink and page URL forms, photo suffixes, query and fragment, twitter.com and mobile.
    [
      'https://x.com/NASA/status/1850000000000000001',
      'https://x.com/nasa/status/1850000000000000001',
      '@nasa',
      'x',
    ],
    [
      'https://twitter.com/nasa/status/1850000000000000001/photo/2?s=20#m',
      'https://x.com/nasa/status/1850000000000000001',
      '@nasa',
      'x',
    ],
    [
      'https://mobile.twitter.com/nasa/status/1850000000000000001',
      'https://x.com/nasa/status/1850000000000000001',
      '@nasa',
      'x',
    ],
    [
      'https://X.COM/nasa/status/1850000000000000001/analytics',
      'https://x.com/nasa/status/1850000000000000001',
      '@nasa',
      'x',
    ],
    // Instagram: /p/ and /reel/, with or without the handle in front; the code keeps its case.
    [
      'https://instagram.com/p/C9aBcDeFgHi/?img_index=2',
      'https://www.instagram.com/p/C9aBcDeFgHi/',
      null,
      'instagram',
    ],
    [
      'https://www.instagram.com/natgeo/p/C9aBcDeFgHi/',
      'https://www.instagram.com/p/C9aBcDeFgHi/',
      '@natgeo',
      'instagram',
    ],
    [
      'https://www.instagram.com/reel/C9aBcDeFgHi',
      'https://www.instagram.com/reel/C9aBcDeFgHi/',
      null,
      'instagram',
    ],
    // Threads: threads.net and threads.com, the handle lower-cased, the code kept.
    [
      'https://www.threads.net/@Zuck/post/C9xYz123AbC?xmt=1',
      'https://www.threads.com/@zuck/post/C9xYz123AbC',
      '@zuck',
      'threads',
    ],
    [
      'https://threads.com/@zuck/post/C9xYz123AbC/media',
      'https://www.threads.com/@zuck/post/C9xYz123AbC',
      '@zuck',
      'threads',
    ],
  ])('%s', (input, url, handle, site) => {
    expect(postStack(input)).toEqual({ url, handle, site });
  });

  it.each([
    'https://x.com/nasa',
    'https://x.com/home',
    'https://x.com/i/status/abc',
    'https://www.instagram.com/natgeo/',
    'https://www.instagram.com/explore/',
    'https://www.threads.com/@zuck',
    'https://example.com/nasa/status/1850000000000000001',
    'https://x.com.evil.example/nasa/status/1850000000000000001',
    'http://localhost/p/abc/',
    'not a url',
    '',
  ])('leaves %s alone', (input) => {
    expect(postStack(input)).toBeNull();
  });

  it('uses the shared namespace and its fixture cases', () => {
    expect(NS_POST_STACK).toBe(fixture.namespaces.NS_POST_STACK);
    for (const c of fixture.cases.filter((x) => x.namespace === 'NS_POST_STACK')) {
      const [, user, url] = /^([0-9a-f-]{36}):(.+)$/.exec(c.name)!;
      expect(postStack(url)?.url).toBe(url);
      expect(postStackId(user, url)).toBe(c.uuid);
    }
  });

  it('prefers the enclosing post over the page, and the page when it is a post', () => {
    const feed = 'https://x.com/home';
    const post = 'https://x.com/nasa/status/1850000000000000001';
    expect(postStackFor(post + '/photo/1', feed)?.url).toBe(post);
    expect(postStackFor(null, post)?.url).toBe(post);
    expect(postStackFor('https://example.com/a', post)?.url).toBe(post);
    expect(postStackFor(null, feed)).toBeNull();
  });
});

describe('the enclosing post in the page', () => {
  const origin = () => new URL(document.baseURI).origin;
  function dom(html: string): Element {
    document.body.innerHTML = html;
    return document.querySelector('[data-target]')!;
  }

  it('reads an X post: the photo link, else the time link of its article', () => {
    let img = dom(`<article><a href="/nasa/status/1850000000000000001"><time>1h</time></a>
      <a href="/nasa/status/1850000000000000001/photo/1"><img data-target src="a.jpg"></a></article>`);
    expect(enclosingPostUrl(img)).toBe(`${origin()}/nasa/status/1850000000000000001/photo/1`);
    img =
      dom(`<article><div><a href="/nasa">NASA</a><a href="/nasa/status/1850000000000000001"><time>1h</time></a></div>
      <div><img data-target src="a.jpg"></div></article>`);
    expect(enclosingPostUrl(img)).toBe(`${origin()}/nasa/status/1850000000000000001`);
  });

  it('reads an Instagram or Threads post from the nearest container with one post link', () => {
    let img =
      dom(`<article><header><a href="/natgeo/">natgeo</a></header><div><img data-target src="a.jpg"></div>
      <a href="/p/C9aBcDeFgHi/">2h</a></article>`);
    expect(enclosingPostUrl(img)).toBe(`${origin()}/p/C9aBcDeFgHi/`);
    img =
      dom(`<div class="feed"><div><a href="/@zuck/post/AAA111">1h</a><picture><img data-target src="a.jpg"></picture></div>
      <div><a href="/@zuck/post/BBB222">2h</a></div></div>`);
    expect(enclosingPostUrl(img)).toBe(`${origin()}/@zuck/post/AAA111`);
  });

  it('gives null when no post link encloses the image, or when two posts do', () => {
    expect(enclosingPostUrl(dom(`<div><img data-target src="a.jpg"></div>`))).toBeNull();
    expect(
      enclosingPostUrl(
        dom(`<section><a href="/a/status/1"><time>1</time></a><a href="/b/status/2"><time>2</time></a>
        <img data-target src="a.jpg"></section>`),
      ),
    ).toBeNull();
  });
});

describe('the save writes the post stack', () => {
  async function account(userId = '01920000-0000-7000-8000-00000000aaaa') {
    const env: EngineEnv = {
      supabaseUrl: 'http://127.0.0.1:1',
      anonKey: 'test',
      fetch: () => Promise.reject(new TypeError('offline')),
      now: () => Date.now(),
      online: () => false,
      platform: 'firefox',
      deviceName: 'Firefox test',
      idb: { indexedDB: new IDBFactory(), IDBKeyRange },
    };
    return Account.open(env, { accessToken: async () => null }, userId);
  }
  const file = (): ImageFile => ({
    prepared: {
      bytes: new Uint8Array([1, 2, 3]),
      mime: 'image/jpeg',
      sha256: 'a'.repeat(64),
      width: 10,
      height: 10,
      thumbnail: null,
      dominantColor: null,
    },
    role: 'original',
    acquisition: 'page_local',
    sourceImageUrl: 'https://pbs.example/a.jpg',
  });

  it('stacks two images of one post once, and leaves another page alone', async () => {
    const acc = await account();
    const post = 'https://x.com/nasa/status/1850000000000000001';
    const one = uuid7();
    const two = uuid7();
    const other = uuid7();
    await saveNewImage(
      acc,
      one,
      { pageUrl: 'https://x.com/home', pageTitle: null, postUrl: post + '/photo/1' },
      file(),
    );
    await saveNewImage(acc, two, { pageUrl: post, pageTitle: null }, file());
    await saveNewImage(acc, other, { pageUrl: 'https://x.com/home', pageTitle: null }, file());
    const id = postStackId('01920000-0000-7000-8000-00000000aaaa', post);
    expect(await acc.store.row('stacks', id)).toMatchObject({ origin: 'post', source_url: post });
    const items = await Promise.all([one, two, other].map((i) => acc.store.row('items', i)));
    expect(items.map((i) => i?.stack_id ?? null)).toEqual([id, id, null]);
    expect(String(items[0]!.stack_key) < String(items[1]!.stack_key)).toBe(true);
    const stackOps = (await acc.store.db.outbox.toArray()).filter((o) => o.entity === 'stacks');
    expect(stackOps.length).toBe(1);
    // The name is the handle, derived from the URL: no client writes a name a rename could lose to.
    expect(stackOps[0].change.fields).toEqual({ origin: 'post', source_url: post });
    acc.close();
  });

  it('gives each account its own stack for one post: stacks.id is global on the server', async () => {
    const userA = '01920000-0000-7000-8000-00000000aaaa';
    const userB = '01920000-0000-7000-8000-00000000bbbb';
    const post = 'https://x.com/nasa/status/1850000000000000001';
    const ids: string[] = [];
    for (const user of [userA, userB]) {
      const acc = await account(user);
      const item = uuid7();
      await saveNewImage(acc, item, { pageUrl: post, pageTitle: null }, file());
      const id = String((await acc.store.row('items', item))?.stack_id);
      expect(id).toBe(uuidV5(NS_POST_STACK, `${user}:${post}`));
      expect(id).toBe(postStackId(user, post));
      ids.push(id);
      acc.close();
    }
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('keeps a stack the user unstacked unstacked: a later image of the post stays on its own', async () => {
    const acc = await account();
    const post = 'https://www.instagram.com/p/C9aBcDeFgHi/';
    const id = postStackId('01920000-0000-7000-8000-00000000aaaa', post);
    await saveNewImage(acc, uuid7(), { pageUrl: post, pageTitle: null }, file());
    await acc.delete('stacks', id);
    const later = uuid7();
    await saveNewImage(acc, later, { pageUrl: post, pageTitle: null }, file());
    expect((await acc.store.row('stacks', id))?.deleted_at).not.toBeNull();
    expect((await acc.store.row('items', later))?.stack_id ?? null).toBeNull();
    acc.close();
  });
});
