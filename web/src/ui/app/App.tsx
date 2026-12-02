// The tab's states (WP-10.3): starting, signed out, another tab has the library, signed in. Signed
// out, the tab shows the Salty Spitoon's door (WP-10.41); the sign-in screen shows after a sign-in
// error, or against a local stack when the visitor asks for the test account.
import type { Account } from '@saver/extension/sync/engine';
import { MotionConfig } from 'motion/react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { browserEnv, passwordSignInAllowed } from '@/data/env';
import { forgetAccount } from '@/data/forget';
import { LocalStorageKV } from '@/data/kv';
import { TabLock, watchPage } from '@/data/lock';
import { SignupRefused, WebSession } from '@/data/session';
import { TipProvider } from '@/ui/kit/popover';
import { NOT_TOUGH_URL, SaltySpitoonGate } from './SaltySpitoon';
import { LockedScreen, SignInScreen, StartingScreen } from './screens';
import { SignedIn } from './SignedIn';

type Phase =
  | { kind: 'starting' }
  | { kind: 'signed_out'; error: string | null; local?: boolean }
  | { kind: 'locked'; account: Account }
  | { kind: 'ready'; account: Account };

export function App() {
  const session = useMemo(
    () =>
      new WebSession({
        env: browserEnv(),
        kv: new LocalStorageKV(),
        location: window.location,
        replaceUrl: (url) => history.replaceState(null, '', url),
        forget: forgetAccount,
      }),
    [],
  );
  const lock = useMemo(() => new TabLock(), []);
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });

  const enter = useCallback(
    async (account: Account | null) => {
      if (!account) return setPhase({ kind: 'signed_out', error: null });
      if (lock.held || (await lock.acquire())) setPhase({ kind: 'ready', account });
      else setPhase({ kind: 'locked', account });
    },
    [lock],
  );

  // The other tab moved the clock and the rows on: open the account again from storage.
  const resume = useCallback(async () => {
    await session.install.restart();
    const account = session.account;
    setPhase(account ? { kind: 'ready', account } : { kind: 'signed_out', error: null });
  }, [session]);

  useEffect(() => {
    const off = lock.onLost(() => {
      setPhase((p) => (p.kind === 'ready' ? { kind: 'locked', account: p.account } : p));
    });
    session.start().then(enter, (error: unknown) => {
      // The signup hook refused this Google account (0034): it gets the video too.
      if (error instanceof SignupRefused) return window.location.assign(NOT_TOUGH_URL);
      setPhase({
        kind: 'signed_out',
        error: error instanceof Error ? error.message : String(error),
      });
    });
    // Back from the back-forward cache: run again only with the lock, from what is stored now.
    const unwatch = watchPage(window, lock, (held) => {
      if (held) {
        setPhase({ kind: 'starting' });
        void resume();
      } else {
        setPhase((p) => (p.kind === 'ready' ? { kind: 'locked', account: p.account } : p));
      }
    });
    return () => {
      off();
      unwatch();
    };
  }, [session, lock, enter, resume]);

  // A waiting tab takes over when the active one closes or reloads.
  const locked = phase.kind === 'locked';
  useEffect(() => {
    if (!locked) return;
    let alive = true;
    void lock.wait().then(async (ok) => {
      if (ok && alive) await resume();
    });
    return () => {
      alive = false;
    };
  }, [locked, lock, resume]);

  const signOut = useCallback(async () => {
    await session.signOut();
    lock.unlock();
    setPhase({ kind: 'signed_out', error: null });
  }, [session, lock]);

  let screen;
  switch (phase.kind) {
    case 'starting':
      screen = <StartingScreen />;
      break;
    case 'signed_out':
      screen =
        !phase.error && !phase.local ? (
          <SaltySpitoonGate
            onPass={() =>
              session.signInWithGoogle().catch((error: unknown) =>
                setPhase({
                  kind: 'signed_out',
                  error: error instanceof Error ? error.message : String(error),
                }),
              )
            }
            leave={(url) => window.location.assign(url)}
            onLocal={
              passwordSignInAllowed()
                ? () => setPhase({ kind: 'signed_out', error: null, local: true })
                : undefined
            }
          />
        ) : (
          <SignInScreen
            error={phase.error}
            onGoogle={() => session.signInWithGoogle()}
            onPassword={async (email, password) =>
              enter(await session.signInWithPassword(email, password))
            }
          />
        );
      break;
    case 'locked':
      screen = (
        <LockedScreen
          onUseHere={async () => {
            if (await lock.steal()) await resume();
          }}
        />
      );
      break;
    case 'ready':
      screen = (
        <SignedIn
          key={phase.account.userId}
          session={session}
          account={phase.account}
          onSignOut={signOut}
        />
      );
      break;
  }
  // Motion's own animations follow the system's reduced-motion setting, as the CSS ones do.
  return (
    <MotionConfig reducedMotion="user">
      <TipProvider>{screen}</TipProvider>
    </MotionConfig>
  );
}
