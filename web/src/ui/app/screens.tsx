// The screens before the library: starting, sign-in, and another tab has the library. They show
// the look the user last had in this browser (audit #57; lib/theme_memory.ts).
import { LoaderCircle, MonitorSmartphone } from 'lucide-react';
import { useLayoutEffect, useState, type FormEvent, type ReactNode } from 'react';
import { passwordSignInAllowed } from '@/data/env';
import { restoreLook, watchLook } from '@/lib/theme_memory';
import { t } from '@/messages/t';
import { Button } from '@/ui/kit/button';
import { Logo } from '@/ui/library/marks';
import { Input } from '@/ui/kit/controls';

// Every look the app applies is remembered for the next visit's first screens.
if (typeof document !== 'undefined') watchLook(document.documentElement);

/** Before the preferences are read: the remembered look, or the system's shade. */
function useRememberedLook() {
  useLayoutEffect(() => {
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    restoreLook(document.documentElement, dark);
  }, []);
}

/** The screens before the library: a headline over a soft safelight glow, the way in under it. */
function Hero({ children }: { children: ReactNode }) {
  useRememberedLook();
  return (
    <main className="safelight relative grid min-h-full overflow-hidden">
      <div className="absolute top-0 left-0 flex items-center gap-2.5 px-6 py-6 md:px-10">
        <Logo className="size-6" />
        <span className="font-display text-[22px] tracking-[-0.01em] italic">{t('app.name')}</span>
      </div>
      <div className="mx-auto flex w-full max-w-[980px] flex-col items-center justify-center px-5 py-28 text-center">
        {children}
      </div>
    </main>
  );
}

export function StartingScreen() {
  useRememberedLook();
  return (
    <main className="grid min-h-full place-items-center bg-bg text-muted">
      <LoaderCircle className="size-5 animate-spin" aria-label={t('starting')} />
    </main>
  );
}

export function SignInScreen({
  error,
  onGoogle,
  onPassword,
}: {
  error: string | null;
  onGoogle(): Promise<void>;
  onPassword(email: string, password: string): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(error);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setFailure(null);
    try {
      await fn();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(() => onPassword(email, password));
  };

  return (
    <Hero>
      <h1 className="font-display text-[46px] leading-[1.02] tracking-[-0.025em] text-balance sm:text-[68px] md:text-[86px]">
        {t('signin.headline')}
      </h1>
      <p className="mt-6 max-w-[46ch] text-[16px] leading-relaxed text-ink/70 md:text-[17px]">
        {t('signin.lead')}
      </p>
      <Button
        variant="primary"
        size="lg"
        className="mt-10 h-12 rounded-full px-7 text-[15px] shadow-[0_8px_24px_-8px_rgb(0_0_0/0.4)]"
        disabled={busy}
        onClick={() => void run(onGoogle)}
      >
        <GoogleMark />
        {t('signin.google')}
      </Button>
      {passwordSignInAllowed() && (
        <form
          onSubmit={submit}
          className="mt-8 w-full max-w-[340px] space-y-2 rounded-2xl bg-surface/80 p-4 text-left shadow-(--card-shadow) backdrop-blur"
        >
          <p className="px-1 text-[12px] text-muted">{t('signin.localStack')}</p>
          <Input
            type="email"
            autoComplete="username"
            placeholder={t('signin.email')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Input
            type="password"
            autoComplete="current-password"
            placeholder={t('signin.password')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button type="submit" className="w-full" disabled={busy || !email || !password}>
            {t('signin.withPassword')}
          </Button>
        </form>
      )}
      {failure && (
        <p role="alert" className="mt-5 max-w-[46ch] text-[13px] text-danger">
          {t('signin.failed', { reason: failure })}
        </p>
      )}
      <p className="mt-12 max-w-[52ch] text-[12.5px] leading-relaxed text-muted">
        {t('signin.capture')}
      </p>
    </Hero>
  );
}

/** Google's "G", for the button that signs in with it. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-[18px]" aria-hidden>
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

export function LockedScreen({ onUseHere }: { onUseHere(): Promise<void> }) {
  return (
    <Hero>
      <MonitorSmartphone className="size-7 text-muted" strokeWidth={1.5} aria-hidden />
      <h1 className="font-display mt-5 text-[38px] leading-[1.08] tracking-[-0.02em] md:text-[54px]">
        {t('locked.title')}
      </h1>
      <p className="mt-4 max-w-[46ch] text-[15px] leading-relaxed text-ink/70">
        {t('locked.body')}
      </p>
      <Button
        variant="primary"
        size="lg"
        className="mt-9 h-11 rounded-full px-6"
        onClick={() => void onUseHere()}
      >
        {t('locked.useHere')}
      </Button>
    </Hero>
  );
}
