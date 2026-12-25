/**
 * Qareen (2026-12): is the day on the screen still today's, and still his? Yesterday's figures
 * never stand as today's (owner, 2026-12-19), also on a page left open over night: with the
 * sign-in ended, without a signal, and on a phone whose clock is wrong. Decided here, without
 * React, so that each case can be tested; components/qareen/FreshDay.tsx lends it its hands.
 */
import type { Reply } from './browser';

/** A page that waits ("not ready yet", or data that was not complete) is read again at a return, this often. */
const WAITING_EVERY_MS = 60_000;
/** So long out of sight, and the server is asked even if the phone says that it is the same day. */
const LONG_AWAY_MS = 4 * 60 * 60 * 1000;

export type Look =
  | 'leave_it'
  /** Ask the server which day it is. If it is the page's, nothing happens at all. */
  | 'ask'
  /** Have the page drawn anew. It stays on the screen meanwhile. */
  | 'again'
  /** Another day: the page goes off the screen first, then the document is loaded anew. */
  | 'turned';

/**
 * At each opening, at each return to the tab, and just after midnight while he looks on
 * (use-return.ts).
 * All of it is the phone's own knowledge.
 */
export function look(page: {
  opening: boolean;
  /** ./browser.ts hasTurned */
  turned: boolean;
  /**
   * The phone's date is not the page's day: drawn just before midnight, or alive only the next
   * morning. Or the phone's clock is wrong, so this is a reason to ask, never one to load.
   */
  doubt: boolean;
  /** ./browser.ts isKeptCopy; or the browser itself had kept the whole document. */
  kept: boolean;
  /**
   * Of a kept copy, ./browser.ts isStillGood: it is only asked about. A new drawing on a weak line
   * would hold back his next tap, and one that is lost would take a day he can read off the screen.
   */
  good: boolean;
  /**
   * Not a day, but a screen that says why there is none, or a day made on incomplete data
   * (./day-view.ts waitsForMore): a kept one is always read again.
   */
  waiting: boolean;
  awayMs: number;
  sinceReadMs: number;
}): Look {
  const aMinute = page.sinceReadMs >= WAITING_EVERY_MS;
  const old = page.kept && (page.waiting || !page.good);
  if (page.turned) return 'turned';
  if (old || page.awayMs >= LONG_AWAY_MS || (page.waiting && aMinute)) return 'again';
  return page.kept || (page.doubt && (page.opening || aMinute)) ? 'ask' : 'leave_it';
}

/** The page; "getting your day ready"; or why it does not come, with a button to try again. */
export type DayView = 'page' | 'getting' | 'unread';

/** Is the page on the screen his, and today's? As far as this server has been asked. */
export type Certain = 'yes' | 'no' | 'no_answer';

/**
 * The server is asked first (op `here`: who is signed in, and which day is it?), with a time
 * limit. Only then is anything loaded: Next answers a failed redraw, and the browser a failed
 * load, with the browser's own error page. `pageDay`: that server's day when it drew the page.
 * Returns what the answer says of the page that was asked about.
 */
export async function freshen(
  why: Exclude<Look, 'leave_it'>,
  pageDay: string,
  hands: {
    show: (view: DayView) => void;
    ask: () => Promise<Reply<{ day: string }>>;
    /** The document anew: today's page, the sign-in, or the page of whoever is signed in now. */
    load: () => void;
    /** The router draws the page anew, in its place. */
    redraw: () => void;
  }
): Promise<Certain> {
  if (why === 'turned') hands.show('getting');
  const r = await hands.ask();
  if (r.kind === 'signed_out' || r.kind === 'other_account') {
    hands.load();
    return 'no';
  }
  if (r.kind !== 'answered') {
    if (why === 'turned') hands.show('unread');
    return 'no_answer';
  }
  // The phone took it for the same day, and the server says that it is another.
  if (why === 'turned' || r.body.day !== pageDay) {
    hands.show('getting');
    hands.load();
    return 'no';
  }
  if (why === 'again') hands.redraw();
  return 'yes';
}
