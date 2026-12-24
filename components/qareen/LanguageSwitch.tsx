'use client';

/**
 * Qareen (2026-12): English or Arabic, for Qareen's screens only.
 *
 * Two submit buttons in a plain form: before the page is alive a tap posts the form to the server
 * action and the page comes back in the other language. Once it is alive the tap goes through the
 * route (lib/qareen/browser.ts), so Sign out never waits behind it and an ended sign-in is seen.
 *
 * The tapped language lights up at once, for the page may need seconds. A second tap on it starts
 * nothing anew; a change of mind counts, and the last one decides.
 */
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { pickLanguage } from '@/lib/qareen/browser';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import { cn } from '@/lib/utils';
import { setQareenLanguageAction } from '@/services/qareen-actions';
import { useFreshDay } from './use-fresh-day';

/** React wants a form action to return nothing; the answer of a posted form is not read. */
type FormAction = () => Promise<void>;
const LANGUAGES = [
  ['en', 'lang.en', setQareenLanguageAction.bind(null, 'en') as unknown as FormAction],
  ['ar', 'lang.ar', setQareenLanguageAction.bind(null, 'ar') as unknown as FormAction],
] as const;

/** `pick` does the asking and says what to report, if anything; focus stays on the button. */
export function LanguageSwitch({
  lang,
  pick,
  busy = false,
  answered,
}: {
  /** The language the page is in. */
  lang: QareenLang;
  pick: (to: QareenLang) => Promise<'fine' | 'failed' | 'signed_out'>;
  /** The page is on its way. */
  busy?: boolean;
  /** Another one whenever the page has had an answer since: he is signed in, then. */
  answered?: unknown;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed' | 'signed_out'>('idle');
  const told = state === 'failed' || state === 'signed_out';
  /** Tapped, until the page has come in it. */
  const [coming, setComing] = useState<QareenLang | null>(null);
  const wanted = useRef(lang);
  const lit = coming ?? lang;

  async function tap(e: MouseEvent, to: QareenLang) {
    e.preventDefault();
    if (to === coming) return;
    setComing(to);
    wanted.current = to;
    if (state === 'busy') return; // sent below, once the call before it has its answer
    setState('busy');
    let sent = to;
    let came = await pick(sent);
    while (wanted.current !== sent) {
      sent = wanted.current;
      came = await pick(sent);
    }
    setState(came === 'fine' ? 'idle' : came);
    if (came !== 'fine') setComing(null);
  }
  useEffect(() => {
    if (state === 'idle' && !busy) setComing(null);
  }, [state, busy]);
  useEffect(() => setState((now) => (now === 'signed_out' ? 'idle' : now)), [answered]);
  // The line speaks of that one tap: it goes with whatever he taps next.
  useEffect(() => {
    if (!told) return;
    const onTap = () => setState('idle');
    document.addEventListener('click', onTap, true);
    return () => document.removeEventListener('click', onTap, true);
  }, [told]);

  return (
    <form className="contents">
      <span
        role="group"
        aria-label={t(lang, 'lang.label')}
        aria-busy={busy || state === 'busy'}
        className="inline-flex shrink-0 rounded-full bg-blue-950 p-0.5 ring-1 ring-inset ring-white/25"
      >
        {LANGUAGES.map(([to, label, action]) => (
          <button
            key={to}
            type="submit"
            formAction={action}
            onClick={(e) => void tap(e, to)}
            lang={to}
            aria-pressed={lit === to}
            className={cn(
              'min-h-11 min-w-11 rounded-full px-3 text-xs font-bold',
              lit === to ? 'bg-white text-brand-800' : 'text-white'
            )}
          >
            {t(lang, label)}
          </button>
        ))}
      </span>
      {told && (
        <span role="alert" className="order-last basis-full text-xs font-semibold text-amber-200">
          {t(lang, state === 'failed' ? 'lang.notChanged' : 'notice.signedOut')}
        </span>
      )}
    </form>
  );
}

/** The switch on the day's page: the server draws the page again in the other language. */
export function DayLanguageSwitch({ account, lang }: { account: string; lang: QareenLang }) {
  const day = useFreshDay();
  return (
    <LanguageSwitch
      lang={lang}
      busy={day.busy}
      pick={async (to) => {
        const r = await pickLanguage(account, to);
        if (r.kind === 'signed_out' || r.kind === 'other_account') day.leave();
        else if (r.kind === 'answered') day.redraw();
        else return 'failed';
        return 'fine';
      }}
    />
  );
}
