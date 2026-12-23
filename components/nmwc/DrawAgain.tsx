'use client';

import { useEffect } from 'react';
import { hardReplace } from '@/lib/navigate';
import { lateArrival, onLateArrival } from '@/lib/saved-since-load';

/**
 * On Work and on Today. He sends a form and does not wait: these two are drawn before it has
 * arrived, and went on saying "Unfinished create request" of a customer who was in review. When it
 * has arrived (lib/saved-since-load.ts) this one has its page loaded again, now or when he comes to
 * it next. That waits for what is on its way and for a signal, and gives way to his next tap
 * (lib/navigate.ts): then the next of the two that he sees does it.
 *
 * Not by router.refresh(). It asks for the frame around the pages too, and until its answer was
 * there no tap of his did anything, nor Back.
 */
export function DrawAgain() {
  useEffect(() => {
    const look = () => {
      if (lateArrival()) hardReplace(window.location.pathname + window.location.search);
    };
    look();
    return onLateArrival(look);
  }, []);
  return null;
}
