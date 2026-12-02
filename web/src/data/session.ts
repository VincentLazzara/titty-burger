// The signed-in state of this tab (WP-10.3): the extension's Install over localStorage, sign-in
// with Google (PKCE redirect) or, against a local stack, with a password, and Sign Out. A web
// library may run on a shared or work computer, so Sign Out deletes this browser's copy of the
// library after the caller has warned about changes that have not synced (spec LIB-13).
import { SaverDB, databaseName, type IdbDeps } from '@saver/extension/sync/db';
import type { Account, EngineEnv } from '@saver/extension/sync/engine';
import { Install } from '@saver/extension/sync/install';
import type { KeyValueStore } from '@saver/extension/sync/auth';
import { stopCutouts } from '@/core/cutouts/active';

export interface SessionDeps {
  env: EngineEnv;
  kv: KeyValueStore;
  /** The page's URL and history, for the sign-in redirect. */
  location: { href: string; origin: string; assign(url: string): void };
  replaceUrl(url: string): void;
  /** Deletes what this browser keeps for an account besides its database (prefs, image cache). */
  forget?(userId: string): Promise<void>;
}

/**
 * The error_description Supabase Auth sends back when the signup gate (WP-10.41, migration 0034)
 * refuses to create an account: its before-user-created hook answers with this message.
 */
export const SIGNUP_REFUSED = 'not_a_cool_guy';

/** Sign-in came back refused by the signup gate: this account may not join this Saver. */
export class SignupRefused extends Error {
  constructor() {
    super(SIGNUP_REFUSED);
    this.name = 'SignupRefused';
  }
}

/** Whether a sign-in error description is the signup gate's refusal (Auth may prefix it). */
export function isSignupRefused(description: string | null | undefined): boolean {
  return description?.includes(SIGNUP_REFUSED) ?? false;
}

/** The redirect target of the Google sign-in: the site root, so a static host needs no route. */
export function callbackUrl(origin: string): string {
  return `${origin}/`;
}

export class WebSession {
  readonly install: Install;
  private starting: Promise<Account | null> | null = null;

  constructor(readonly deps: SessionDeps) {
    this.install = new Install({ ...deps.env, kv: deps.kv });
  }

  get account(): Account | null {
    return this.install.active;
  }

  /**
   * Loads the active account. When the page is the sign-in redirect (`?code=`), finishes the
   * PKCE exchange first and takes the code out of the address bar. A redirect with the signup
   * gate's refusal rejects with `SignupRefused`; any other redirect error rejects with its text.
   */
  start(): Promise<Account | null> {
    // A sign-in code can be exchanged once; a second start (React runs effects twice in
    // development) gets the first one's answer.
    this.starting ??= this.begin();
    return this.starting;
  }

  private async begin(): Promise<Account | null> {
    const url = new URL(this.deps.location.href);
    // Auth puts a failed sign-in's error in the query and again in the fragment, which is not a
    // route, so the clean address drops that fragment too.
    const fragment = new URLSearchParams(url.hash.slice(1));
    const fragmentError = fragment.has('error_description') || fragment.has('error');
    if (
      url.searchParams.has('code') ||
      url.searchParams.has('error_description') ||
      fragmentError
    ) {
      const clean = `${url.origin}${url.pathname}${fragmentError ? '' : url.hash}`;
      const description =
        url.searchParams.get('error_description') ?? fragment.get('error_description');
      if (!url.searchParams.has('code') && isSignupRefused(description)) {
        this.deps.replaceUrl(clean);
        await this.install.load();
        throw new SignupRefused();
      }
      try {
        const session = await this.install.auth.finishOAuth(url.href);
        this.deps.replaceUrl(clean);
        return this.install.activate(session.userId);
      } catch (error) {
        this.deps.replaceUrl(clean);
        await this.install.load();
        throw error;
      }
    }
    await this.install.load();
    return this.install.active;
  }

  /** Leaves the page for Google's sign-in; the page comes back to `start()` with a code. */
  async signInWithGoogle(): Promise<void> {
    const url = await this.install.auth.oauthUrl(callbackUrl(this.deps.location.origin));
    this.deps.location.assign(url);
  }

  signInWithPassword(email: string, password: string): Promise<Account> {
    return this.install.signInWithPassword(email, password);
  }

  /** Changes this browser has not pushed: outbox ops and queued uploads. */
  async unsynced(): Promise<number> {
    const account = this.account;
    if (!account) return 0;
    return (await account.store.outbox()).length + (await account.store.uploads()).length;
  }

  /**
   * Signs out and deletes this browser's copy of the account's library. The cut-out queue stops
   * first, while the session holds: its claim goes back and its worker ends, so nothing it was
   * doing writes into what is deleted after (phase-6 review #6).
   */
  async signOut(): Promise<void> {
    const account = this.account;
    if (account) await stopCutouts(account.userId);
    await this.install.signOut();
    if (!account) return;
    const userId = account.userId;
    account.close();
    this.install.accounts.delete(userId);
    await deleteAccountDatabase(userId, this.deps.env.idb);
    await this.deps.forget?.(userId);
  }

  close(): void {
    this.install.close();
  }
}

export async function deleteAccountDatabase(userId: string, idb?: IdbDeps): Promise<void> {
  await new SaverDB(databaseName(userId), idb).delete();
}
