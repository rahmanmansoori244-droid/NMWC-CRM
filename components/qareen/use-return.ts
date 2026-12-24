'use client';

import { useEffect, useRef, useState } from 'react';
import { omanDateISO } from '@/lib/tz';

/** False until the page is alive: what needs the script stays off until then (LoginForm.tsx). */
export function useLive(): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => setLive(true), []);
  return live;
}

/**
 * From now to one minute after the next midnight in Oman, by the phone's clock. A minute, because a
 * phone may be some seconds ahead of the server, which would then draw the old day once more.
 */
const toMidnight = () => Date.parse(`${omanDateISO()}T23:59:59+04:00`) + 61_000 - Date.now();

/**
 * Calls back when he comes back to this tab or this app, with how long it was out of sight; and just
 * after midnight in Oman while he looks on, for then the page is another day's as well.
 * `restored`: the browser itself had kept the whole document (Back from another site).
 */
export function useReturn(onReturn: (awayMs: number, restored: boolean) => void): void {
  const latest = useRef(onReturn);
  useEffect(() => {
    latest.current = onReturn;
  });
  useEffect(() => {
    let night: ReturnType<typeof setTimeout> | undefined;
    /** Set anew at each return: while a phone sleeps, its timers stand still. */
    const waitForMidnight = () => {
      clearTimeout(night);
      night = setTimeout(() => {
        waitForMidnight();
        // Out of sight nothing is done at midnight: his return does it.
        if (document.visibilityState !== 'hidden') latest.current(0, false);
      }, toMidnight());
    };
    let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : null;
    const onVisible = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      // A difference: right even on a phone whose clock is wrong.
      const awayMs = hiddenAt === null ? 0 : Math.abs(Date.now() - hiddenAt);
      hiddenAt = null;
      waitForMidnight();
      latest.current(awayMs, false);
    };
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      waitForMidnight();
      latest.current(0, true);
    };
    waitForMidnight();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onShow);
    return () => {
      clearTimeout(night);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onShow);
    };
  }, []);
}
