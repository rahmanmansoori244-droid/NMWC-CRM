'use client';

/**
 * Qareen (2026-12): the turns of the chat, under the day the engine gave each of them, and the one
 * line under them that says how things stand. It draws what lib/qareen/chat-state.ts decided.
 *
 * Sides and directions are the engine's (questionDir, answerDir). An answer is plain text, printed
 * line by line; a line that begins with "✓" is the engine's own confirmation of a note.
 */
import { Fragment, type ReactNode, type RefObject } from 'react';
import {
  boxShown,
  closedLine,
  notSent,
  onItsWay,
  type Attempt,
  type ChatState,
  type Notice,
} from '@/lib/qareen/chat-state';
import { dayHeading, t, type StringKey } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { Turn } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { Face, Words, voiceOf } from './parts';
import { RetryButton } from './RetryButton';

const NOTICE: Record<Notice, StringKey> = {
  busy: 'notice.busy',
  rest: 'notice.rest',
  others: 'notice.others',
  long: 'notice.long',
  sendFailed: 'notice.sendFailed',
  tapFailed: 'state.unreachable.title',
  notConnected: 'state.notConnected',
  noSignal: 'notice.noSignal',
  signedOut: 'notice.signedOut',
};
/** Of older messages, and of the whole chat when it had to be read again: why they did not come. */
const NOT_READ = {
  failed: 'state.unreachable.title',
  unread: 'state.unreachable.title',
  noSignal: 'notice.noSignal',
  signedOut: 'notice.signedOut',
} as const satisfies Record<string, StringKey>;
const ANSWER: Record<NonNullable<Turn['answerCode']>, StringKey> = {
  failed: 'answer.failed',
  refused: 'answer.refused',
  unfinished: 'answer.unfinished',
  unknown: 'state.unreachable.title',
};
export const LINE =
  'mx-auto mt-3 max-w-[92%] rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-center text-sm font-semibold text-amber-800';

/** Said to a screen reader before each bubble, in the screen's own language. */
const Who = ({ lang, who }: { lang: QareenLang; who: 'chat.you' | 'chat.qareen' }) => (
  <span lang={lang} className="sr-only">
    {t(lang, who)}{' '}
  </span>
);

/** A bubble stands on its side of the screen; only the words in it have a direction of their own. */
function His({ lang, text, dir }: { lang: QareenLang; text: string; dir: Turn['questionDir'] }) {
  return (
    <div className="mt-2 flex">
      <div className="ms-auto w-fit max-w-[84%] rounded-2xl rounded-ee-md bg-gradient-to-br from-brand-600 to-indigo-700 px-3.5 py-2.5 text-sm text-white">
        <Who lang={lang} who="chat.you" />
        <span dir={dir} lang={voiceOf(dir)} className="block whitespace-pre-line text-start">
          {text}
        </span>
      </div>
    </div>
  );
}

function Qareens({
  lang,
  dir,
  bad = false,
  children,
}: {
  lang: QareenLang;
  dir?: Turn['answerDir'];
  bad?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="mt-2 flex items-end gap-2">
      <Face size="xs" />
      <div
        className={cn(
          'min-w-0 max-w-[calc(100%-2.75rem)] rounded-2xl rounded-es-md border border-slate-200 bg-white px-3.5 py-2.5 text-sm',
          bad ? 'text-red-700' : 'text-slate-900'
        )}
      >
        <Who lang={lang} who="chat.qareen" />
        <div dir={dir} lang={dir && voiceOf(dir)} className="text-start">
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * Stays in sight under the chat's own top while he reads that day (ChatView.tsx: 6.5 rem); on a
 * low screen, where that top scrolls away, under the CRM's bar.
 */
function DayHeading({ children }: { children: string }) {
  return (
    <h2 className="sticky top-40 z-10 my-2 text-center [@media(max-height:480px)]:top-14">
      <span className="inline-block rounded-full bg-slate-800 px-3 py-0.5 text-xs font-bold text-white">
        {children}
      </span>
    </h2>
  );
}

type Day = { key: string; day: string; turns: Turn[] };
/**
 * The turns in the order they came, a day at a time. Each day is a block of its own: its heading
 * goes away with it, so that no two headings ever stand in one place.
 *
 * A day can come a second time: words that were taken yesterday, and whose answer comes today. The
 * key tells the two apart, and stays when older days come on top.
 */
function byDay(turns: readonly Turn[]): Day[] {
  const days: Day[] = [];
  for (const turn of turns) {
    const { day } = turn;
    const last = days.at(-1);
    if (last?.day === day) last.turns.push(turn);
    else
      days.push({ key: `${day}.${days.filter((d) => d.day === day).length}`, day, turns: [turn] });
  }
  return days;
}

function Writing({ lang }: { lang: QareenLang }) {
  return (
    <Qareens lang={lang}>
      <span className="inline-flex items-center gap-2 text-slate-700">
        <span aria-hidden="true" className="flex gap-1">
          {['0ms', '150ms', '300ms'].map((animationDelay) => (
            <span
              key={animationDelay}
              className="h-1.5 w-1.5 rounded-full bg-brand-500 motion-safe:animate-bounce"
              style={{ animationDelay }}
            />
          ))}
        </span>
        {t(lang, 'chat.writing')}
      </span>
    </Qareens>
  );
}

function Answer({ lang, turn }: { lang: QareenLang; turn: Turn }) {
  const { answer, answerCode, answerDir } = turn;
  if (answerCode) {
    return (
      <Qareens lang={lang} bad={answerCode !== 'refused'}>
        {t(lang, ANSWER[answerCode])}
      </Qareens>
    );
  }
  // The direction decides which runs are isolated, not the language of the screen.
  const inLang = answerDir === 'rtl' ? 'ar' : 'en';
  return (
    <Qareens lang={lang} dir={answerDir}>
      {(answer ?? '').split('\n').map((line, i) =>
        line.startsWith('✓') ? (
          // The engine's own line, in English whatever he wrote in.
          <p
            key={i}
            dir="auto"
            lang="en"
            className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-start font-semibold text-emerald-800"
          >
            {line}
          </p>
        ) : (
          <p key={i} className="min-h-[0.5rem] whitespace-pre-line">
            <Words lang={inLang} text={line} />
          </p>
        )
      )}
    </Qareens>
  );
}

export function ChatLog({
  lang,
  s,
  waits,
  live,
  quiet,
  logRef,
  onEarlier,
  onCheck,
  onAgain,
}: {
  lang: QareenLang;
  s: ChatState;
  /** Words of his that were not taken after he had left the chat; they wait for a box. */
  waits: Attempt | null;
  live: boolean;
  /** Older turns were put on top last: they are there to be read, not to be read out one by one. */
  quiet: boolean;
  logRef: RefObject<HTMLDivElement | null>;
  onEarlier: () => void;
  onCheck: () => void;
  onAgain: () => void;
}) {
  const mine = onItsWay(s);
  const sending = mine !== null && (
    <>
      <His lang={lang} text={mine} dir="auto" />
      <Writing lang={lang} />
    </>
  );
  const days = byDay(s.turns);
  const firstOfToday = s.today !== '' && s.turns.at(-1)?.day !== s.today;
  const closed = closedLine(s);
  // One line at a time, and without a box none that speaks of the words in it. They are kept.
  const notice = closed || (s.notice === 'sendFailed' && !boxShown(s)) ? null : s.notice;
  const older = s.earlier === 'idle' || s.earlier === 'loading' ? null : s.earlier;
  /** The chat has to be read again, and he has to say when. */
  const unread = s.old === 'reading' ? null : s.old;
  const stalled = s.phase.at === 'stalled' ? s.phase : null;
  const isStalled = (turn: Turn) => stalled?.day === turn.day && stalled.turn === turn.turn;
  const plain =
    'mx-auto flex min-h-11 items-center justify-center rounded-full border border-brand-200 bg-white px-4 text-sm font-bold text-brand-800 disabled:opacity-60';
  return (
    <>
      {s.nextBefore !== null && (
        <div className="mt-2">
          <button
            type="button"
            disabled={!live || s.earlier === 'loading'}
            aria-busy={s.earlier === 'loading'}
            onClick={onEarlier}
            className={plain}
          >
            {t(lang, 'chat.earlier')}
          </button>
          {older && (
            <p role="alert" className="mt-1 text-center text-xs font-semibold text-red-700">
              {t(lang, NOT_READ[older])}
            </p>
          )}
        </div>
      )}
      <div
        ref={logRef}
        role="log"
        aria-live={quiet ? 'off' : 'polite'}
        aria-busy={s.old === 'reading'}
        tabIndex={-1}
        className="outline-none"
      >
        {s.turns.length === 0 && mine === null && (
          <div className="px-4 pb-2 pt-6 text-center text-sm text-slate-700">
            <span className="mb-3 inline-flex">
              <Face size="lg" />
            </span>
            <p>{t(lang, 'chat.empty')}</p>
          </div>
        )}
        {days.map(({ key, day, turns }, d) => (
          <div key={key}>
            <DayHeading>{dayHeading(lang, day, s.today)}</DayHeading>
            {turns.map((turn, i) => {
              // Once over a run of them, not over each.
              const corrected = turn.beforeCorrection && !turns[i - 1]?.beforeCorrection;
              return (
                <Fragment key={turn.turn}>
                  {corrected && (
                    <p className="mt-3 text-center text-xs text-slate-600">
                      {t(lang, 'chat.beforeCorrection')}
                    </p>
                  )}
                  <His lang={lang} text={turn.question} dir={turn.questionDir} />
                  {turn.state !== 'pending' && <Answer lang={lang} turn={turn} />}
                  {turn.state === 'pending' && !isStalled(turn) && <Writing lang={lang} />}
                  {turn.state === 'pending' && isStalled(turn) && (
                    <div className="mt-2">
                      <button
                        type="button"
                        disabled={!live || stalled?.checking}
                        aria-busy={stalled?.checking}
                        onClick={onCheck}
                        className={plain}
                      >
                        {t(lang, 'chat.checkAgain')}
                      </button>
                    </div>
                  )}
                </Fragment>
              );
            })}
            {d === days.length - 1 && !firstOfToday && sending}
          </div>
        ))}
        {firstOfToday && sending && (
          <div>
            <DayHeading>{t(lang, 'chat.today')}</DayHeading>
            {sending}
          </div>
        )}
        {!firstOfToday && days.length === 0 && sending}
      </div>
      {closed && (
        <p role="status" className={LINE}>
          {t(lang, closed)}
        </p>
      )}
      {notSent(s, waits) && (
        <p role="alert" className={LINE}>
          {t(lang, 'notice.lastNotSent')}
        </p>
      )}
      {notice && (
        <p role="alert" className={LINE}>
          {t(lang, NOTICE[notice])}
        </p>
      )}
      {unread && (
        <div className="text-center">
          {unread !== 'told' && (
            <p role="alert" className={LINE}>
              {t(lang, NOT_READ[unread])}
            </p>
          )}
          <RetryButton lang={lang} busy={!live} onTap={onAgain} />
        </div>
      )}
    </>
  );
}
