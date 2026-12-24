'use client';

/**
 * Qareen (2026-12): the chat. Its rules are in lib/qareen/chat-state.ts; this draws them and does
 * the calls, all through the route (lib/qareen/browser.ts): no server action, no router.refresh()
 * and no other redraw of the page. A redraw that gets no answer loads the document anew, and what
 * he has written is gone. So it also draws its own top: the language, and how far his figures run.
 *
 * No chat text is stored on the phone: no storage, no cache, and the browser is told not to fill
 * the box again. Leaving the page forgets it, but for a question that was not taken and that no box
 * could tell him of: it was still on its way, it failed while he was going, or the chat had closed
 * over his words. That one text waits in the memory of the open tab until he has a box again, or
 * until it is known to have been taken (lib/qareen/browser.ts).
 */
import { ChevronLeft, Send, Shield, Sparkle } from 'lucide-react';
import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { onSignOut } from '@/lib/device-drafts';
import { useNoPullToRefresh } from '@/lib/leave-guard';
import { hardReplace } from '@/lib/navigate';
import {
  askQuestion,
  askServer,
  hasTurned,
  isOldChat,
  keepUnheard,
  langOf,
  noSignal,
  noteShown,
  pickLanguage,
  readChat,
  takeUnheard,
  unheardOf,
  type Reply,
} from '@/lib/qareen/browser';
import {
  boxOff,
  boxShown,
  chat,
  idToSend,
  notSent,
  startChat,
  type Attempt,
} from '@/lib/qareen/chat-state';
import { dateLine, questionsLeft, t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type {
  AskAnswer,
  ChatAnswer,
  PollAnswer,
  PolledTurn,
  QareenResult,
  QuickQuestion,
} from '@/lib/qareen/schema';
import { newSubmissionId } from '@/lib/submission';
import { omanDateISO } from '@/lib/tz';
import { cn } from '@/lib/utils';
import { ChatLog, LINE } from './ChatLog';
import { LanguageSwitch } from './LanguageSwitch';
import { Face, NAVY, QareenRoot } from './parts';
import { RetryButton } from './RetryButton';
import { StateCard } from './StateCard';
import { useFocusGoesOn } from './use-focus';
import { useLeaving } from './use-leaving';
import { useLive, useReturn } from './use-return';

/** Not two polls closer than this, from start to start, when the engine names no time. */
const POLL_EVERY_MS = 3_000;
/** Back after so long: the chat is read again when it suits, nothing is held up for it. */
const READ_AFTER_MS = 60_000;
const BOX_MAX_PX = 96;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });
const turnOf = (body: PollAnswer): PolledTurn | null => ('turn' in body ? body : null);
/** `void`: a new Chrome gives a promise back, and React takes what an effect returns for its clean-up. */
const toBottom = () => void window.scrollTo?.({ top: document.documentElement.scrollHeight });
/** To the sign-in, or to the chat of whoever is signed in now. */
const loadAnew = () => hardReplace('/qareen/chat', 'shut');
/** What he still has to be told of a question once its reply is there. Any answer spends its id. */
function untoldAfter(reply: Reply<AskAnswer>, attempt: Attempt | null): Attempt | null {
  if (attempt === null || reply.kind !== 'answered') return attempt;
  return 'turn' in reply.body ? null : { ...attempt, id: null };
}

export function ChatView({
  account,
  lang: drawnIn,
  day,
  page,
}: {
  /** The account this page was drawn for. The page also makes it this component's `key`. */
  account: string;
  lang: QareenLang;
  /** The day on which the server drew this page. */
  day: string;
  page: QareenResult<ChatAnswer>;
}) {
  const [lang, setLang] = useState(() => langOf(page, drawnIn));
  const [s, dispatch] = useReducer(chat, undefined, () =>
    startChat(page, Date.now(), hasTurned(page) ? 'turned' : isOldChat(page) ? 'kept' : null)
  );
  const live = useLive();
  /** What stands at the end of the chat. */
  const last = s.turns.at(-1);
  const atEnd = `${last?.day}.${last?.turn}.${last?.state}.${s.phase.at}`;
  /** The end when he asked for older turns: until it changes nothing is read out to him. */
  const [quietAt, setQuietAt] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const sendLocked = useRef(false);
  /** A question of his that was not taken while he was on his way out: he may not have read it. */
  const unread = useRef<Attempt | null>(null);
  /** The phone's Oman date when the chat was last read: is it another day now? */
  const readOn = useRef('');
  /** The page's height before older turns are put on top of it. */
  const heightBefore = useRef<number | null>(null);
  const latest = useRef(s);
  latest.current = s;
  const tapped = useFocusGoesOn(() => log.current);

  // What the server drew. A page drawn anew under this component (it asks for none) counts too.
  const drawn = useRef(page);
  useEffect(() => {
    if (readOn.current === '') readOn.current = omanDateISO();
    noteShown(page);
    if (drawn.current === page) return;
    drawn.current = page;
    dispatch({ type: 'page', page, now: Date.now() });
  }, [page]);

  // At the opening. Words typed before the page was alive stand in the box, not in the state.
  useEffect(() => {
    alive.current = true;
    const typed = box.current?.value ?? '';
    if (typed !== '') dispatch({ type: 'typed', text: typed });
    // Drawn just before midnight, or alive only the next morning (or the phone's date is wrong).
    if (omanDateISO() !== day) dispatch({ type: 'reread' });
    let signingOut = false;
    const offSignOut = onSignOut(() => (signingOut = true));
    return () => {
      alive.current = false;
      offSignOut();
      // He goes on while his question is on its way: nobody is here to tell him what comes of it.
      const { phase, attempt, text } = latest.current;
      const onItsWay = phase.at === 'sending' && phase.how === 'box' ? attempt : null;
      // Or it was not taken, and the chat has closed over his words: he cannot see that they wait.
      const hidden =
        attempt && !boxShown(latest.current) && text.includes(attempt.text) ? attempt : null;
      const untold = onItsWay ?? unread.current ?? hidden;
      if (untold && !signingOut) keepUnheard(account, untold);
    };
    // At the opening only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── reading the chat again ────────────────────────────────────────────────
  const gating = useRef(false);
  gating.current = s.old === 'reading';
  useEffect(() => {
    if (s.refresh === 0) return;
    const stop = new AbortController();
    void readChat(account, stop.signal).then((r) => {
      if (stop.signal.aborted) return;
      if (r.kind === 'answered') {
        readOn.current = omanDateISO();
        dispatch({ type: 'page', page: { state: 'answered', body: r.body }, now: Date.now() });
      } else if (r.kind === 'signed_out' || r.kind === 'other_account') {
        dispatch({ type: 'turned_away', why: r.kind, his: gating.current });
      } else dispatch({ type: 'not_read', noSignal: noSignal() });
    });
    return () => stop.abort();
  }, [s.refresh, account]);

  useReturn((awayMs, restored) => {
    const turned = readOn.current !== omanDateISO();
    // The 40 s went by while the phone slept, and its timers slept too.
    if (s.phase.at === 'writing' && s.phase.until <= Date.now()) dispatch({ type: 'time_up' });
    if (turned || restored) dispatch({ type: 'again', turned });
    // An answer he waits for may have come meanwhile, however short he was away.
    else if (awayMs >= READ_AFTER_MS || s.phase.at !== 'open') dispatch({ type: 'reread' });
  });

  const leaving = useLeaving((restored) => {
    unread.current = null; // he stays after all
    if (latest.current.leave && !restored) loadAnew(); // restored: the chat is read again, and says
  });
  useEffect(() => {
    if (s.leave && !leaving.current) loadAnew();
  }, [s.leave, leaving]);

  // What the chat before this one could not tell him. Only once he has a box: without one he cannot
  // see his words, and reads only that they were not sent (notSent). And not over a page that is out
  // of date: a new one may show that his question did arrive.
  const mayWrite = boxShown(s) && !boxOff(s);
  useEffect(() => {
    const attempt = mayWrite ? takeUnheard(account) : null;
    if (!attempt) return;
    if (leaving.current) unread.current = attempt; // on his way out again, he may not read it
    dispatch({ type: 'unheard', attempt });
  }, [mayWrite, account, leaving]);

  // ── waiting for an answer ─────────────────────────────────────────────────
  const poll = useCallback(
    async (day: string, turn: number, signal?: AbortSignal): Promise<PolledTurn | null> => {
      const r = await askServer<PollAnswer>('poll', account, { day, turn }, signal);
      if (signal?.aborted || !alive.current) return null;
      if (r.kind === 'signed_out' || r.kind === 'other_account') {
        const his = signal === undefined;
        dispatch({ type: 'turned_away', why: r.kind, his, place: 'notice' });
      }
      if (r.kind !== 'answered') return null;
      // A status that comes alone: there is nothing here for him any more.
      if (!('turn' in r.body)) {
        dispatch({ type: 'page', page: { state: 'answered', body: r.body }, now: Date.now() });
      }
      return turnOf(r.body);
    },
    [account]
  );
  const waiting = s.phase.at === 'writing' ? s.phase : null;
  const [waitDay, waitTurn, until] = [waiting?.day, waiting?.turn, waiting?.until];
  useEffect(() => {
    if (waitDay === undefined || waitTurn === undefined || until === undefined) return;
    const stop = new AbortController();
    const { signal } = stop;
    // The 40 s run from the send, on a clock of their own: a hung call never comes back to be
    // counted. At their end the running call is stopped.
    const clock = setTimeout(
      () => {
        stop.abort();
        dispatch({ type: 'time_up' });
      },
      Math.max(0, until - Date.now())
    );
    void (async () => {
      while (!signal.aborted) {
        const startedAt = Date.now();
        const turn = await poll(waitDay, waitTurn, signal);
        if (signal.aborted) return;
        if (turn && turn.state !== 'pending') return dispatch({ type: 'closed', turn });
        const every = turn?.pollAfterMs ?? POLL_EVERY_MS;
        await wait(Math.max(0, startedAt + every - Date.now()), signal);
      }
    })();
    return () => {
      clearTimeout(clock);
      stop.abort();
    };
  }, [waitDay, waitTurn, until, poll]);

  // ── what he does ──────────────────────────────────────────────────────────
  async function ask(requestId: string, what: { text: string } | { quick: QuickQuestion['id'] }) {
    sendLocked.current = true;
    const sentAt = Date.now();
    const reply = await askQuestion(account, { requestId, ...what });
    sendLocked.current = false;
    const typed = 'text' in what;
    if (alive.current) {
      if (typed && leaving.current) unread.current = untoldAfter(reply, latest.current.attempt);
      return dispatch({ type: 'asked', reply, sentAt, noSignal: noSignal() });
    }
    // He is gone, and his words wait for him (see the opening) unless they were taken.
    const untold = typed ? untoldAfter(reply, takeUnheard(account)) : null;
    if (untold) keepUnheard(account, untold);
  }
  function send(e: FormEvent) {
    e.preventDefault();
    const text = s.text.trim();
    if (sendLocked.current || !mayWrite || text === '') return;
    const id = idToSend(s, newSubmissionId);
    dispatch({ type: 'send', id });
    void ask(id, { text });
  }
  function tap(q: QuickQuestion) {
    if (sendLocked.current || !mayWrite) return;
    dispatch({ type: 'tap', question: q.label });
    // The same for the words that he takes along, should he still be on his way out.
    if (unread.current) unread.current = { ...unread.current, tapped: true };
    void ask(newSubmissionId(), { quick: q.id });
  }
  async function check() {
    if (s.phase.at !== 'stalled' || s.phase.checking) return;
    tapped();
    const { day, turn } = s.phase;
    dispatch({ type: 'check' });
    const checked = await poll(day, turn);
    if (alive.current) dispatch({ type: 'checked', turn: checked });
  }
  async function earlier() {
    if (s.earlier === 'loading' || s.nextBefore === null) return;
    tapped();
    setQuietAt(atEnd);
    dispatch({ type: 'earlier' });
    const r = await askServer<ChatAnswer>('earlier', account, { before: s.nextBefore });
    if (!alive.current) return;
    if (r.kind === 'signed_out' || r.kind === 'other_account') {
      return dispatch({ type: 'turned_away', why: r.kind, his: true, place: 'earlier' });
    }
    const older = r.kind === 'answered' && 'messages' in r.body ? r.body : null;
    if (older) heightBefore.current = document.documentElement.scrollHeight;
    dispatch({ type: 'earlier_came', page: older, noSignal: noSignal() });
  }
  function again() {
    tapped();
    dispatch({ type: 'again', turned: false });
  }
  async function pick(to: QareenLang): Promise<'fine' | 'failed' | 'signed_out'> {
    const r = await pickLanguage(account, to);
    if (!alive.current) return 'fine';
    if (r.kind === 'signed_out' || r.kind === 'other_account') {
      const away = { type: 'turned_away', why: r.kind, his: true } as const;
      dispatch(away);
      // With words in the box he stays, and reads why; once, so not here if the chat says it.
      const { leave, old } = chat(latest.current, away);
      return leave || old === 'signedOut' ? 'fine' : 'signed_out';
    }
    if (r.kind !== 'answered') return 'failed';
    setLang(to);
    dispatch({ type: 'language' });
    return 'fine';
  }

  // ── the screen ────────────────────────────────────────────────────────────
  // To the bottom at the opening, at his own send and at each answer; not for older turns.
  useEffect(toBottom, [atEnd]);
  // Older turns came on top: what he was reading stays where it is.
  useLayoutEffect(() => {
    if (heightBefore.current === null) return;
    window.scrollBy?.({ top: document.documentElement.scrollHeight - heightBefore.current });
    heightBefore.current = null;
  }, [s.turns]);
  // The box goes, and the focus with it: on to the log. Nothing opens the keyboard over an answer.
  const shown = boxShown(s);
  const wasShown = useRef(false);
  useLayoutEffect(() => {
    if (!shown && wasShown.current && document.activeElement === document.body) {
      log.current?.focus({ preventScroll: true });
    }
    wasShown.current = shown;
  }, [shown]);
  // The box grows with his words, up to four lines; empty, it is as high as its hint, which is
  // longer in one language than in the other.
  useEffect(() => {
    if (!box.current) return;
    box.current.style.height = 'auto';
    box.current.style.height = `${Math.min(BOX_MAX_PX, box.current.scrollHeight)}px`;
  }, [s.text, shown, lang]);
  useNoPullToRefresh(s.text !== '');

  const off = !live || boxOff(s);
  // Not in the state: it changes only until this chat has been read.
  const waits = unheardOf(account);
  return (
    <QareenRoot lang={lang}>
      <header
        className={cn(
          NAVY,
          // Its height is a contract with the day headings of ChatLog.tsx (top-40 = 3.5 + 6.5 rem);
          // with a larger text it grows. On a phone on its side it scrolls away, or no line of the
          // chat would be in sight.
          'sticky top-14 z-20 flex min-h-[6.5rem] flex-col justify-center rounded-b-3xl px-3 [@media(max-height:480px)]:static'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <Link
            href="/qareen"
            className="inline-flex min-h-11 min-w-0 items-center gap-0.5 rounded-xl pe-2 text-sm font-bold"
          >
            <ChevronLeft aria-hidden="true" className="h-5 w-5 shrink-0 rtl:rotate-180" />
            <span className="truncate">{t(lang, 'chat.back')}</span>
          </Link>
          <LanguageSwitch lang={lang} pick={pick} answered={s.turns} />
        </div>
        <div className="flex items-center gap-2.5">
          <Face size="sm" />
          <div className="min-w-0">
            <h1 className="truncate text-base font-extrabold leading-tight">
              {t(lang, 'chat.title')}
            </h1>
            {s.dataTo && s.screen === 'shown' && !s.leave && (
              <p className="truncate text-xs text-brand-200">
                {t(lang, 'chat.dataTo', { date: dateLine(lang, s.dataTo) })}
              </p>
            )}
          </div>
        </div>
      </header>
      {/* On the way to the sign-in or to another man's page, which may be seconds away: nothing of
          this one stays in sight. */}
      {s.leave ? null : s.screen !== 'shown' ? (
        <StateCard lang={lang} kind={s.screen}>
          {notSent(s, waits) && (
            <p role="alert" className={LINE}>
              {t(lang, 'notice.lastNotSent')}
            </p>
          )}
          {s.screen === 'unreachable' && (
            <RetryButton lang={lang} busy={!live || s.old === 'reading'} onTap={again} />
          )}
        </StateCard>
      ) : (
        <>
          {/* Begins under the header's round corners: a light that fades out downwards. */}
          <div className="-mt-6 flex-1 bg-[linear-gradient(to_bottom,#e0e7ff,#f1f5f9_240px)] px-3 pb-3 pt-9">
            <div className="flex items-start gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-xs leading-relaxed text-slate-700">
              <Shield aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
              <p className="min-w-0">{t(lang, 'chat.privacy')}</p>
            </div>
            <p className="mt-2 text-center text-xs text-slate-600">{t(lang, 'chat.history')}</p>
            <ChatLog
              lang={lang}
              s={s}
              waits={waits}
              live={live}
              quiet={quietAt === atEnd}
              logRef={log}
              onEarlier={() => void earlier()}
              onCheck={() => void check()}
              onAgain={again}
            />
          </div>
          {shown && (
            <form
              onSubmit={send}
              // Or the browser puts words that were not sent into this box again, at Back, whoever
              // is signed in by then.
              autoComplete="off"
              className="sticky bottom-[var(--nmwc-tabbar-h,0px)] z-20 border-t border-slate-200 bg-white px-3 pb-2.5 pt-1.5"
            >
              {s.quickQuestions.length > 0 && (
                <div className="-mx-3 flex gap-2 overflow-x-auto px-3 py-1.5 [scrollbar-width:none]">
                  {s.quickQuestions.map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      disabled={off}
                      onClick={() => tap(q)}
                      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3.5 text-sm font-bold text-brand-800 disabled:opacity-50"
                    >
                      <Sparkle aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-500" />
                      {q.label}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-2">
                <label htmlFor="qareen-box" className="sr-only">
                  {t(lang, 'chat.placeholder')}
                </label>
                <textarea
                  ref={box}
                  id="qareen-box"
                  rows={1}
                  dir="auto"
                  maxLength={s.maxChars}
                  placeholder={t(lang, 'chat.placeholder')}
                  value={s.text}
                  disabled={live && boxOff(s)}
                  onChange={(e) => dispatch({ type: 'typed', text: e.target.value })}
                  className="block max-h-24 min-h-11 w-full min-w-0 flex-1 resize-none rounded-2xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-base leading-snug placeholder:text-slate-600 disabled:opacity-60 rtl:placeholder-shown:[direction:rtl]"
                />
                <button
                  type="submit"
                  disabled={off}
                  className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 px-4 text-sm font-extrabold text-orange-950 disabled:opacity-50"
                >
                  <Send aria-hidden="true" className="h-4 w-4 rtl:-scale-x-100" />
                  {t(lang, 'chat.send')}
                </button>
              </div>
              {s.left !== null && s.left <= 5 && (
                <p className="mt-1 text-center text-xs font-bold text-amber-800">
                  {questionsLeft(lang, s.left)}
                </p>
              )}
            </form>
          )}
        </>
      )}
    </QareenRoot>
  );
}
