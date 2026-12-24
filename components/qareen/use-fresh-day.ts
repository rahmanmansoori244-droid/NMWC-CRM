'use client';

import { createContext, useContext } from 'react';
import type { Certain } from '@/lib/qareen/fresh';

/** What the parts of the day's page may ask of the page around them (FreshDay.tsx). */
export type FreshDayHands = {
  /** False once the day has turned; the page then goes and is loaded anew by itself. */
  stillToday: () => boolean;
  /**
   * Is this page his, and today's? A question to the server that is on its way is waited for. A
   * page the server has just drawn is, if the phone has the same date.
   */
  certain: () => Promise<Certain>;
  /**
   * May his phone be asked where it is without a touch? Only if this server says that the page is
   * his and today's, and that it is an hour for it. It is asked now if it was not asked yet about
   * this very page: Next may hand out one that came long ago and was never seen.
   */
  mayLocate: () => Promise<boolean>;
  /** Ask the server, then have the page drawn anew (or loaded, if the day has turned). */
  again: () => void;
  /** The server has just answered something else: have the page drawn anew at once. */
  redraw: () => void;
  /** The server says that this page is of another day. */
  turned: () => void;
  /** To the sign-in, or to the page of whoever is signed in now. */
  leave: () => void;
  /**
   * False once he has left this page, or is on his way to another (use-leaving.ts): a late answer
   * then takes him nowhere.
   */
  stays: () => boolean;
  busy: boolean;
};
export const FreshDayContext = createContext<FreshDayHands | null>(null);

export function useFreshDay(): FreshDayHands {
  const hands = useContext(FreshDayContext);
  if (!hands) throw new Error('Only inside FreshDay.');
  return hands;
}
