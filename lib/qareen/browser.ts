/**
 * Qareen (2026-12), the phone's side. Every call a live Qareen page makes goes to this app's own
 * route app/api/qareen/[op]: never to the engine, and never as a server action. Next runs the
 * server actions of a tab one after the other and cannot stop one, so a stalled call would hold
 * back Send, the language switch and Sign out (lib/submit-client.ts has the story). It calls an
 * address, not an action's build-time id, so a tab older than the last deploy goes on working.
 */
import { onSignOut } from '@/lib/device-drafts';
import { omanDateISO } from '@/lib/tz';
import type { Attempt } from './chat-state';
import type { QareenLang } from './lang';
import type { AskAnswer, ChatAnswer, QareenResult, QuickId } from './schema';

/** The ops of the route, each with its time limit on the phone: above its longest on the server. */
export const QAREEN_LIMIT_MS = {
  /** Still signed in, as the man this page was drawn for, and which day is it? No engine call. */
  here: 10_000,
  ask: 15_000,
  poll: 10_000,
  page: 15_000,
  earlier: 15_000,
  done: 15_000,
  lang: 10_000,
  location: 25_000,
  nearby: 15_000,
} as const;
export type QareenOp = keyof typeof QAREEN_LIMIT_MS;
/** What `here` says: today in Oman, and whether his phone may be asked where it is without a touch. */
export type Here = { day: string; locationHour: boolean };

/** Why there is no answer. */
export type Lost =
  /** The engine did not answer, or is not connected: Qareen "cannot be reached". */
  | 'unreachable'
  | 'not_connected'
  /** Done only: the engine knows no such note of his. */
  | 'gone'
  /** The page on the screen is of another day; nothing was sent. */
  | 'another_day'
  /** Turned away before it was read: his sign-in has ended. */
  | 'signed_out'
  /** Somebody else is signed in on this phone now: the page on the screen is not his. */
  | 'other_account'
  /** No signal, no answer in time, a fault: it may or may not have arrived. */
  | 'failed';
export type Reply<T> = { kind: 'answered'; body: T } | { kind: Lost };

const ENGINE_LOST = ['unreachable', 'not_connected', 'gone'] as const;

/**
 * One call to this app's server. Never throws. `account`: the account the page on the screen was
 * drawn for; the route refuses when somebody else is signed in now. It only ever refuses.
 */
export async function askServer<T>(
  op: QareenOp,
  account: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal
): Promise<Reply<T>> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  const timer = setTimeout(stop, QAREEN_LIMIT_MS[op]);
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  // Counted at both ends: a page that is drawn while the call is on its way may lack it too.
  if (CHANGES.has(op)) changes += 1;
  try {
    const res = await fetch(`/api/qareen/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, account }),
      signal: abort.signal,
      credentials: 'same-origin',
      cache: 'no-store',
      // A forced password change redirects (auth.config.ts); followed, it would read as an answer.
      redirect: 'manual',
    });
    if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) {
      return { kind: 'signed_out' };
    }
    if (res.status === 409) return { kind: 'other_account' };
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) {
      return { kind: 'failed' };
    }
    const r = (await res.json()) as {
      ok?: unknown;
      code?: unknown;
      data?: { state?: unknown; body?: unknown };
    } | null;
    if (r?.ok !== true) {
      if (r?.code === 'ANOTHER_DAY') return { kind: 'another_day' };
      const turnedAway = r?.code === 'FORBIDDEN' || r?.code === 'PASSWORD_CHANGE_REQUIRED';
      return { kind: turnedAway ? 'signed_out' : 'failed' };
    }
    if (r.data?.state === 'answered') return { kind: 'answered', body: r.data.body as T };
    return { kind: ENGINE_LOST.find((k) => k === r.data?.state) ?? 'failed' };
  } catch {
    return { kind: 'failed' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    if (CHANGES.has(op)) changes += 1;
  }
}

/**
 * Does his phone itself say that it has no signal? Asked in the moment in which something of his
 * has failed, or would (components/qareen/OwnLink.tsx). A phone can be wrong: nothing but the words
 * he reads then, and whether he has to tap twice, depends on it.
 */
export function noSignal(): boolean {
  return navigator.onLine === false;
}

/*
 * What this tab remembers, for as long as the document lives: which pages it has shown, how often
 * it has changed something, the language he picked, that his browser refused the location, or that
 * he pressed the button for it and as which account, and which question it sent last. One text of
 * his may be among it, for a while: `unheard`, below.
 *
 * Next keeps a page and hands out the very same object again, for 30 s on a link (next.config.ts
 * staleTimes) and at any age on Back; what this route changed since is not in it (lib/navigate.ts).
 * A kept chat is read again before he can send anything from it. Of a kept day the server is only
 * asked whether it is still his and today's, unless it may lack something (isStillGood).
 */

/** The ops that change something on his pages, or bring an answer that did. */
const CHANGES: ReadonlySet<QareenOp> = new Set(['ask', 'poll', 'done', 'lang']);
/** A count, not a time: a phone's clock can be put back. */
let changes = 0;

/** A page that has been on the screen: the phone's own Oman date and clock then, and `changes`. */
const shownOn = new WeakMap<object, { day: string; at: number; changes: number }>();
export function noteShown(page: object): void {
  if (!shownOn.has(page)) shownOn.set(page, { day: omanDateISO(), at: Date.now(), changes });
}
export const isKeptCopy = (page: object): boolean => shownOn.has(page);
/** So long a kept page can be shown as it is. */
const GOOD_FOR_MS = 5 * 60_000;
/**
 * Would the server draw this kept page the same way now, as far as this tab can know? Not once a
 * question, an answer, Done or a language lies between, and not while the chat has still to say
 * what became of his last question: it may have left a note on his day.
 */
export function isStillGood(page: object): boolean {
  const then = shownOn.get(page);
  if (then?.changes !== changes || lastQuestion !== null) return false;
  return Math.abs(Date.now() - then.at) < GOOD_FOR_MS;
}
/**
 * Has the day turned since this page was first shown? The phone's date now against the phone's
 * date then, never against the page's own day: a phone with a wrong date would otherwise load the
 * page again and again.
 */
export function hasTurned(page: object): boolean {
  const then = shownOn.get(page);
  return then !== undefined && then.day !== omanDateISO();
}

let picked: QareenLang | null = null;
/** Changes the language of Qareen's screens. */
export async function pickLanguage(account: string, to: QareenLang): Promise<Reply<null>> {
  const r = await askServer<null>('lang', account, { to });
  if (r.kind === 'answered') picked = to;
  return r;
}
/** The language to show a page in: in a kept copy, the one he has picked since it was drawn. */
export const langOf = (page: object, drawnIn: QareenLang): QareenLang =>
  isKeptCopy(page) ? (picked ?? drawnIn) : drawnIn;

/**
 * His browser refused the location, and he has not pressed the button since. The server forgets
 * his yes then (services/qareen-actions.ts), but a page that was drawn before still says that he
 * agreed.
 */
let refused = false;
/**
 * And the other way round: he pressed the button in this tab, and the server took his position. A
 * page that was drawn before still says that he never agreed, and Back shows it again. For the
 * account that pressed only: the next man on this phone has the same document after Sign out.
 */
let agreedAs: string | null = null;
export function noteRefusal(now: boolean): void {
  refused = now;
  if (now) agreedAs = null;
}
export function hasRefused(): boolean {
  return refused;
}
export function noteAgreed(account: string): void {
  agreedAs = account;
}
export const hasAgreed = (account: string): boolean => agreedAs === account;

/** How many sends are on their way, for he can tap a question on his day meanwhile; and their end. */
let sends = 0;
let sending: Promise<unknown> | null = null;
let lastQuestion: { day: string; turn: number } | null = null;

/** Sends a question: his words, or a one-tap question by its id. */
export function askQuestion(
  account: string,
  question: { requestId: string } & ({ text: string } | { quick: QuickId })
): Promise<Reply<AskAnswer>> {
  // On his day: he goes on to this one, so the words that wait may not be his last question.
  if ('quick' in question && unheard?.account === account) {
    unheard.attempt = { ...unheard.attempt, tapped: true };
  }
  const run = askServer<AskAnswer>('ask', account, question).then((r) => {
    if (r.kind === 'answered' && 'turn' in r.body) {
      lastQuestion = { day: r.body.day, turn: r.body.turn };
    }
    return r;
  });
  sends += 1;
  sending = Promise.all([sending, run]);
  void run.finally(() => {
    sends -= 1;
    if (sends === 0) sending = null;
  });
  return run;
}

/** The newest page of his chat. A question still on its way is waited for, so the page holds it. */
export async function readChat(account: string, signal: AbortSignal): Promise<Reply<ChatAnswer>> {
  await sending;
  if (signal.aborted) return { kind: 'failed' };
  const known = lastQuestion;
  const r = await askServer<ChatAnswer>('page', account, {}, signal);
  if (r.kind === 'answered' && lastQuestion === known) {
    if (known !== null) changes += 1; // his answer, and what it left on his day
    lastQuestion = null;
  }
  return r;
}

/**
 * Must this page of the chat be read again before he writes on it? A copy Next kept; or a page
 * drawn before the last question this tab sent: that question is not on it.
 */
export function isOldChat(page: QareenResult<ChatAnswer>): boolean {
  if (isKeptCopy(page) || sending !== null) return true;
  const last = lastQuestion;
  if (last === null || page.state !== 'answered' || !('messages' in page.body)) return false;
  return !page.body.messages.some((m) => m.day === last.day && m.turn === last.turn);
}

/** A question in his own words that was not taken, or not yet, and he could not be told. */
let unheard: { account: string; attempt: Attempt; stop: () => void } | null = null;
/**
 * Keeps it for the next chat of this tab, which puts his words back if it was not taken. In this
 * tab's memory only, one at a time; it goes at Sign out, and with the document.
 */
export function keepUnheard(account: string, attempt: Attempt): void {
  takeUnheard(account);
  unheard = { account, attempt, stop: onSignOut(() => void takeUnheard(account)) };
}
/** Hands it out once, and only to the account that wrote it. For anybody else it is gone. */
export function takeUnheard(account: string): Attempt | null {
  const q = unheard;
  unheard = null;
  q?.stop();
  return q?.account === account ? q.attempt : null;
}
/** Only looks: while the chat is closed he is told of it, and it goes on waiting for a box. */
export function unheardOf(account: string): Attempt | null {
  return unheard?.account === account ? unheard.attempt : null;
}
