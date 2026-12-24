'use client';

/**
 * Qareen (2026-12): the day's page, as long as it is today's. It holds the page the server drew,
 * and takes it off the screen when the day has turned (lib/qareen/fresh.ts says when). Of a copy
 * that Next kept the server is asked whether it is still his and today's; it is drawn anew only if
 * something may have changed since (lib/qareen/browser.ts isStillGood). A screen that waits for a
 * page is drawn anew at each opening, and at a return once a minute at most.
 *
 * No server action, and no router.refresh() before the server has answered a small question: Next
 * meets a redraw that gets no answer with the browser's own error page.
 */
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from 'react';
import { hardReplace } from '@/lib/navigate';
import {
  askServer,
  hasTurned,
  isKeptCopy,
  isStillGood,
  noSignal,
  noteShown,
  type Here,
} from '@/lib/qareen/browser';
import { freshen, look, type Certain, type DayView, type Look } from '@/lib/qareen/fresh';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import { omanDateISO } from '@/lib/tz';
import { HeroTop } from './Hero';
import { DayRetryButton } from './RetryButton';
import { StateCard } from './StateCard';
import { useFocusGoesOn } from './use-focus';
import { FreshDayContext, type FreshDayHands } from './use-fresh-day';
import { useLeaving } from './use-leaving';
import { useReturn } from './use-return';

/** A load that was stopped, or never comes, says nothing: after so long he gets "Try again". */
const GETTING_MS = 40_000;
/** Why today's page does not come: looked at once, so the card does not change while he reads it. */
const notCome = (): DayView | 'no_signal' => (noSignal() ? 'no_signal' : 'unread');
/** Where the focus goes when "Try again" goes: the first card of what has come. */
const firstCard = () => document.querySelector<HTMLElement>('main section[tabindex]');

export function FreshDay({
  account,
  lang,
  drawn,
  children,
}: {
  account: string;
  lang: QareenLang;
  /** Made by the server for each drawing: the very object tells a kept copy (browser.ts). */
  drawn: { day: string; waiting: boolean };
  children: ReactNode;
}) {
  const router = useRouter();
  // A copy of yesterday (the Back button) is not shown even for a moment.
  const [view, setView] = useState<DayView | 'no_signal'>(() =>
    hasTurned(drawn) ? 'getting' : 'page'
  );
  const [asking, setAsking] = useState(false);
  const [drawing, startDrawing] = useTransition();
  const tapped = useFocusGoesOn(firstCard);
  const alive = useRef(true);
  const locked = useRef(false);
  /** How many questions were asked: only the last one counts. */
  const asked = useRef(0);
  /** Is the page that is drawn here his, and today's? */
  const certain = useRef<Promise<Certain>>(Promise.resolve('yes'));
  /** Has the server been asked that about this very page? */
  const wasAsked = useRef(false);
  /** Did it say then that this is an hour for his location? */
  const locationHour = useRef(false);
  const opened = useRef<object | null>(null);
  const readAt = useRef(0);

  useEffect(() => {
    if (view !== 'getting') return;
    const timer = setTimeout(() => setView(notCome()), GETTING_MS);
    return () => clearTimeout(timer);
  }, [view]);

  const askAnew = () => void go(view === 'page' ? 'again' : 'turned');
  // What was held back while he was on his way to another page is made up for if he stays.
  const leaving = useLeaving(askAnew);
  const stays = () => alive.current && !leaving.current;
  const redraw = () => {
    if (stays()) startDrawing(() => router.refresh());
  };
  /** Today's page; or the sign-in, or the page of whoever is signed in now. */
  const loadAnew = () => {
    if (!stays()) return;
    setView('getting'); // it may take seconds, and this page may be another man's by now
    hardReplace('/qareen', 'shut');
  };
  async function go(why: Look) {
    // One question at a time. Only the morning does not wait for one of the evening before that is
    // still on its way (a weak signal, the phone put away): yesterday's figures go at once, and
    // what the older question brings is not listened to any more.
    const overtakes = why === 'turned' && view === 'page';
    if (!alive.current || why === 'leave_it' || (locked.current && !overtakes)) return;
    locked.current = true;
    wasAsked.current = true;
    const mine = ++asked.current;
    const counts = () => alive.current && asked.current === mine;
    readAt.current = Date.now();
    setAsking(true);
    certain.current = freshen(why, drawn.day, {
      show: (to) => counts() && setView(to === 'unread' ? notCome() : to),
      ask: async () => {
        const r = await askServer<Here>('here', account);
        if (counts()) locationHour.current = r.kind === 'answered' && r.body.locationHour;
        return r;
      },
      load: () => counts() && loadAnew(),
      redraw: () => counts() && redraw(),
    });
    await certain.current;
    if (asked.current !== mine) return;
    locked.current = false;
    setAsking(false);
  }

  const seen = (now: { opening: boolean; kept: boolean; good: boolean; awayMs: number }) =>
    look({
      ...now,
      turned: hasTurned(drawn),
      doubt: omanDateISO() !== drawn.day,
      waiting: drawn.waiting,
      sinceReadMs: now.opening ? 0 : Math.abs(Date.now() - readAt.current),
    });

  useEffect(() => {
    alive.current = true;
    if (opened.current !== drawn) {
      opened.current = drawn;
      const [kept, good] = [isKeptCopy(drawn), isStillGood(drawn)];
      const why = seen({ opening: true, kept, good, awayMs: 0 });
      noteShown(drawn);
      readAt.current = Date.now();
      // A page drawn anew is shown, also where the "cannot be reached" card stood (he turned the
      // language there). One of yesterday go() takes off again before it is drawn.
      setView('page');
      // It begins anew: a question about the page before it says nothing about this one.
      asked.current += 1;
      locked.current = false;
      setAsking(false);
      certain.current = Promise.resolve('yes');
      wasAsked.current = false;
      void go(why);
    }
    return () => {
      alive.current = false;
    };
    // Once for each page the server drew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn]);

  // A document the browser itself had kept is never `good`: others may have changed something since.
  // One that was on its way to another page has no day to show any more: it is loaded, or he can try.
  useReturn((awayMs, restored) => {
    const why = seen({ opening: false, kept: restored, good: false, awayMs });
    void go(restored && view !== 'page' ? 'turned' : why);
  });

  const hands = useMemo<FreshDayHands>(
    () => ({
      stillToday: () => {
        if (!hasTurned(drawn)) return true;
        void go('turned');
        return false;
      },
      certain: () => certain.current,
      mayLocate: async () => {
        if (!wasAsked.current) void go('ask');
        return (await certain.current) === 'yes' && locationHour.current;
      },
      again: () => {
        tapped();
        askAnew();
      },
      redraw,
      turned: () => void go('turned'),
      leave: loadAnew,
      stays,
      busy: asking || drawing,
    }),
    // `go` is made anew at each drawing, but reads only refs and what is named here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drawn, view, asking, drawing]
  );

  return (
    <FreshDayContext.Provider value={hands}>
      {view === 'page' ? (
        children
      ) : (
        <>
          <HeroTop
            account={account}
            lang={lang}
            brand={t(lang, 'nav.qareen')}
            tagline={null}
            alone
          />
          {view === 'getting' ? (
            <StateCard lang={lang} kind="getting" />
          ) : (
            <StateCard lang={lang} kind={view === 'no_signal' ? 'no_signal' : 'unreachable'}>
              <DayRetryButton lang={lang} />
            </StateCard>
          )}
        </>
      )}
    </FreshDayContext.Provider>
  );
}
