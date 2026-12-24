'use client';

/**
 * Qareen (2026-12): the notes that are due, each with Done. His own words: printed with their own
 * direction, never translated, never cut.
 *
 * Done is a plain form, so it works before the page is alive. Alive, it goes through the route
 * (lib/qareen/browser.ts) and takes its note off the list itself: no redraw, nothing to wait for.
 */
import { Bookmark, Check } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { askServer } from '@/lib/qareen/browser';
import { noteDate, t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { DoneAnswer, Note } from '@/lib/qareen/schema';
import { closeQareenNoteAction } from '@/services/qareen-actions';
import { IconTile, voiceOf } from './parts';
import { useFreshDay } from './use-fresh-day';

function DoneButton({
  id,
  account,
  lang,
  onDone,
}: {
  id: string;
  account: string;
  lang: QareenLang;
  onDone: () => void;
}) {
  const day = useFreshDay();
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const locked = useRef(false);

  async function close(e: FormEvent) {
    e.preventDefault();
    if (locked.current) return;
    locked.current = true;
    setState('busy');
    const r = await askServer<DoneAnswer>('done', account, { id });
    locked.current = false;
    if (r.kind === 'signed_out' || r.kind === 'other_account') return day.leave();
    if (r.kind === 'answered' && 'ok' in r.body) return onDone();
    setState('failed');
    // The engine knows no such note any more, or has nothing for him: the page is out of date.
    if (r.kind === 'gone' || r.kind === 'answered') day.again();
  }

  // React wants a form action to return nothing; the answer of a posted form is not read.
  const post = closeQareenNoteAction.bind(null, { id }) as unknown as () => Promise<void>;
  return (
    <>
      <form action={post} onSubmit={(e) => void close(e)} className="shrink-0 self-center">
        <button
          type="submit"
          disabled={state === 'busy'}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 text-sm font-bold text-white disabled:opacity-60"
        >
          <Check aria-hidden="true" className="h-4 w-4" />
          {t(lang, 'day.noteDone')}
        </button>
      </form>
      {state === 'failed' && (
        <p role="alert" className="basis-full text-xs font-semibold text-red-700">
          {t(lang, 'day.noteFailed')}
        </p>
      )}
    </>
  );
}

export function Notes({
  account,
  lang,
  notes,
}: {
  account: string;
  lang: QareenLang;
  notes: Note[];
}) {
  const [closed, setClosed] = useState<readonly string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const open = notes.filter((n) => !closed.includes(n.id));
  // As many as stand there when an answer comes: at the tap there may have been one more.
  const left = useRef(0);
  left.current = open.length;
  if (open.length === 0) return null;

  function done(id: string) {
    // The button that had the focus goes with its note: on to the heading, or to the card.
    const next = left.current > 1 ? heading.current : heading.current?.closest('section');
    setClosed((ids) => [...ids, id]);
    next?.focus({ preventScroll: true });
  }

  return (
    <>
      <h3
        ref={heading}
        tabIndex={-1}
        className="mb-1.5 mt-3.5 flex items-center gap-1.5 text-sm font-extrabold text-amber-800"
      >
        <Bookmark aria-hidden="true" className="h-4 w-4" />
        {t(lang, 'day.notes')}
        <span
          aria-hidden="true"
          className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-700 px-1.5 text-xs text-white"
        >
          {open.length}
        </span>
      </h3>
      <ul role="list" className="grid grid-cols-1 gap-1.5">
        {open.map((n) => (
          <li
            key={n.id}
            className="flex flex-wrap items-start gap-x-2.5 gap-y-1.5 rounded-2xl border border-amber-200 bg-amber-50 p-3"
          >
            <IconTile icon={Bookmark} tint="amber" />
            <div className="min-w-0 flex-1 text-sm">
              {n.customer && (
                <p className="font-bold">
                  <bdi>{n.customer}</bdi>
                </p>
              )}
              <p dir={n.dir} lang={voiceOf(n.dir)} className="whitespace-pre-line text-start">
                {n.text}
              </p>
              {n.from ? (
                <p className="mt-0.5 text-xs font-semibold text-amber-800">
                  {t(lang, 'day.noteFrom', { date: noteDate(lang, n.from) })}
                </p>
              ) : (
                n.on && (
                  <p className="mt-0.5 text-xs font-semibold text-amber-800">
                    {t(lang, 'day.noteOn', { date: noteDate(lang, n.on) })}
                  </p>
                )
              )}
            </div>
            <DoneButton id={n.id} account={account} lang={lang} onDone={() => done(n.id)} />
          </li>
        ))}
      </ul>
    </>
  );
}
