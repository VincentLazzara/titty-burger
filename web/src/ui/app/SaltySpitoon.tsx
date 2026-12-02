// The signed-out landing (WP-10.41): the door of the Salty Spitoon. The bouncer types his line RPG
// style, glaring and talking by turns; the visitor answers in the dialog box and presses Enter. The
// tough get the impressed panel for a beat, then Google sign-in; everyone else gets the video.
//
// The word is a joke, not security: anyone can read it in this bundle. The real lock is the signup
// hook (supabase/migrations/0034_signup_gate.sql), which refuses to create an account for any email
// not on app_private.signup_allowlist, whatever was typed here.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { t } from '@/messages/t';
import '@/styles/gate.css';

export const NOT_TOUGH_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const TOUGH_ANSWER = 'balls';
/** How long the impressed panel shows before Google sign-in starts. */
const IMPRESSED_MS = 1200;
const CHAR_MS = 38;
const PAUSE_MS = 320;

export function isTough(answer: string): boolean {
  return answer.trim().toLowerCase() === TOUGH_ANSWER;
}

type Panel = 'glare' | 'talk' | 'impressed';

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function SaltySpitoonGate({
  onPass,
  leave,
  onLocal,
}: {
  /** Starts Google sign-in. */
  onPass(): unknown;
  /** Leaves the site for a URL. */
  leave(url: string): void;
  /** Against a local stack: opens the email and password sign-in. */
  onLocal?: () => void;
}) {
  const line = t('gate.line');
  const [shown, setShown] = useState(() => (reducedMotion() ? line.length : 0));
  const [value, setValue] = useState('');
  const [tough, setTough] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Types the line one character at a time, with a pause after each sentence.
  useEffect(() => {
    if (shown >= line.length) return;
    const delay = /[.?!]/.test(line[shown - 1] ?? '') ? PAUSE_MS : CHAR_MS;
    const timer = setTimeout(() => setShown((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [shown, line]);

  // The caller may pass a new function on each render; the beat must not restart for it.
  const pass = useRef(onPass);
  pass.current = onPass;
  useEffect(() => {
    if (!tough) return;
    const timer = setTimeout(() => void pass.current(), IMPRESSED_MS);
    return () => clearTimeout(timer);
  }, [tough]);

  const typing = shown < line.length;
  const panel: Panel = tough
    ? 'impressed'
    : typing && Math.floor(shown / 3) % 2 === 1
      ? 'talk'
      : 'glare';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (tough || !value.trim()) return;
    if (isTough(value)) setTough(true);
    else leave(NOT_TOUGH_URL);
  };

  return (
    <main className="fixed inset-0 overflow-hidden bg-[#0e1238] font-mono text-[#f6f4ea]">
      <div role="img" aria-label={t('gate.picture')} data-panel={panel} className="spitoon-scene" />
      {onLocal && (
        <button
          type="button"
          onClick={onLocal}
          className="absolute top-4 right-4 rounded-sm bg-black/45 px-3 py-1.5 text-[12px] text-white/85 backdrop-blur hover:bg-black/60"
        >
          {t('gate.local')}
        </button>
      )}
      <div className="absolute inset-x-0 bottom-0 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <form
          onSubmit={submit}
          onClick={() => input.current?.focus()}
          className="spitoon-box relative w-full max-w-[760px] px-5 pt-6 pb-4 sm:px-7 sm:pt-7 sm:pb-5"
        >
          <span className="spitoon-tag absolute -top-4 left-5 px-2.5 py-0.5 text-[12px] font-bold tracking-[0.18em] uppercase">
            {t('gate.speaker')}
          </span>
          <p className="sr-only">{line}</p>
          <p
            aria-hidden
            data-line
            className="min-h-[3.2em] text-[17px] leading-[1.6] font-bold sm:text-[21px]"
          >
            {line.slice(0, shown)}
          </p>
          <div className="mt-3 flex items-center gap-3 text-[17px] font-bold sm:text-[21px]">
            <span aria-hidden className={typing ? 'opacity-0' : 'spitoon-next'}>
              {'▶'}
            </span>
            <div className="relative min-w-0 flex-1">
              <div aria-hidden className="truncate whitespace-pre">
                {value}
                {!tough && <span className="spitoon-caret" />}
              </div>
              <input
                ref={input}
                autoFocus
                aria-label={t('gate.answer')}
                value={value}
                disabled={tough}
                onChange={(e) => setValue(e.target.value)}
                maxLength={40}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
                className="absolute inset-0 w-full cursor-text opacity-0"
              />
            </div>
            <span
              aria-hidden
              className="shrink-0 text-[11px] tracking-[0.14em] text-white/55 uppercase"
            >
              {t('gate.enter')} {'↵'}
            </span>
          </div>
        </form>
      </div>
    </main>
  );
}
