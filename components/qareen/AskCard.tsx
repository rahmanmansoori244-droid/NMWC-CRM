'use client';

/**
 * Qareen (2026-12): the way into the chat, and the engine's one-tap questions. A tap asks by the
 * question's id, never its label, and then opens the chat, which shows what came of it. The id of
 * the request is made on the phone, so the pills are off until the page is alive; "Ask Qareen" is
 * a plain link and always works.
 */
import { Compass, Sparkle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { askQuestion, noSignal } from '@/lib/qareen/browser';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { QuickQuestion } from '@/lib/qareen/schema';
import { newSubmissionId } from '@/lib/submission';
import { cn } from '@/lib/utils';
import { CARD } from './parts';
import { useFreshDay } from './use-fresh-day';
import { useLive } from './use-return';

/** Why his tap did not take him into the chat. */
const TOLD = {
  busy: 'notice.busy',
  others: 'notice.others',
  rest: 'notice.rest',
  failed: 'state.unreachable.title',
  no_signal: 'notice.noSignal',
} as const;

export function AskCard({
  account,
  lang,
  questions,
}: {
  account: string;
  lang: QareenLang;
  /** Empty when the chat is closed, or none is left. */
  questions: QuickQuestion[];
}) {
  const day = useFreshDay();
  const router = useRouter();
  const live = useLive();
  const [state, setState] = useState<'idle' | 'asking' | keyof typeof TOLD>('idle');
  /** On the way into the chat. It ends as well when he gives that way up for another. */
  const [going, go] = useTransition();
  // State changes at the next drawing only: a second tap at once would still find it idle.
  const locked = useRef(false);

  async function tap(quick: QuickQuestion['id']) {
    if (locked.current || going) return;
    locked.current = true;
    setState('asking');
    const r = await askQuestion(account, { requestId: newSubmissionId(), quick });
    locked.current = false;
    if (r.kind === 'signed_out' || r.kind === 'other_account') {
      setState('idle');
      return day.leave();
    }
    // Not taken (an earlier one is still being answered, too many are asking, or the chat rests): he
    // is told here, where he tapped. The chat would open and say nothing of it.
    if (r.kind === 'answered' && r.body.outcome === 'busy') return setState('busy');
    if (r.kind === 'answered' && r.body.outcome === 'resting')
      return setState(r.body.soon ? 'others' : 'rest');
    if (r.kind === 'answered') {
      setState('idle');
      // Not if he has gone on meanwhile: what came of it stands in the chat, whenever he opens it.
      if (day.stays()) go(() => router.push('/qareen/chat'));
      return;
    }
    setState(noSignal() ? 'no_signal' : 'failed');
  }
  const off = state === 'asking' || going;

  return (
    <section
      id="qareen-ask"
      className={cn(CARD, '!border-indigo-200 bg-gradient-to-br from-indigo-50 to-brand-50')}
    >
      <Link
        href="/qareen/chat"
        className="flex min-h-14 items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-br from-brand-600 to-indigo-700 text-base font-extrabold text-white shadow"
      >
        <Compass aria-hidden="true" className="h-5 w-5" />
        {t(lang, 'day.ask')}
      </Link>
      {questions.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-2" aria-busy={off}>
          {questions.map((q) => (
            <button
              key={q.id}
              type="button"
              disabled={!live || off}
              onClick={() => void tap(q.id)}
              className="inline-flex min-h-11 flex-auto items-center justify-center gap-1.5 rounded-full border border-indigo-200 bg-white px-3.5 text-sm font-bold text-brand-800 disabled:opacity-60"
            >
              <Sparkle aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-500" />
              {q.label}
            </button>
          ))}
        </div>
      )}
      {state !== 'idle' && state !== 'asking' && (
        <p role="alert" className="mt-2 text-center text-sm font-semibold text-slate-800">
          {t(lang, TOLD[state])}
        </p>
      )}
    </section>
  );
}
