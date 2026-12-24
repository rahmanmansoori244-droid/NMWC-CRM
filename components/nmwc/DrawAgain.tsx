'use client';

import { useEffect } from 'react';
import { hardReplace } from '@/lib/navigate';
import { usePageLoad } from '@/lib/page-load';
import { lateArrival, onLateArrival } from '@/lib/saved-since-load';

/** A photo of his can take minutes on a weak link, and until it is in this list does not know what has arrived. */
export const LIST_WAITS_FOR_PHOTO = 'A photo is still going up. This page shows the latest when it is in.';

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
  const waits = usePageLoad()?.waitsFor === 'photo';
  // Always there, and filled when it has something to say: only then is it read out.
  return (
    <div role="status">
      {waits && (
        <p className="bg-amber-50 px-4 py-2 text-base font-medium text-amber-900 ring-1 ring-amber-300 sm:px-6">
          {LIST_WAITS_FOR_PHOTO}
        </p>
      )}
    </div>
  );
}
