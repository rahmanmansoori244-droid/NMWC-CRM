'use client';

import { Compass } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';

/** The top bar and the strip of chips stand over the page: what is under them is out of sight. */
const COVERED_PX = 116;

/**
 * Qareen (2026-12): the round button into the chat. It comes once the "Ask Qareen" card has gone
 * off at the top, and goes near the end of the page. While it is away it is not in the page at
 * all: nothing hidden to tab to. A browser without an observer keeps the card as the only way.
 * Its sign is navy (owner, 2026-12-24): a white one on amber cannot be made out in the sun.
 */
export function AskFab({ lang }: { lang: QareenLang }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const ask = document.getElementById('qareen-ask');
    const end = document.getElementById('qareen-end');
    if (!ask || !end || typeof IntersectionObserver === 'undefined') return;
    let past = false;
    let atEnd = false;
    const told = (entries: IntersectionObserverEntry[]) => {
      for (const e of entries) {
        if (e.target === end) atEnd = e.isIntersecting;
        else past = !e.isIntersecting && e.boundingClientRect.top < COVERED_PX;
      }
      setShown(past && !atEnd);
    };
    // A browser tells of a change only. The card is watched down to far below the screen: a jump
    // from above it to under it (a chip without movement, Back) would otherwise be no change.
    const card = new IntersectionObserver(told, {
      rootMargin: `-${COVERED_PX}px 0px 100000px 0px`,
    });
    const foot = new IntersectionObserver(told, { rootMargin: `-${COVERED_PX}px 0px 0px 0px` });
    card.observe(ask);
    foot.observe(end);
    return () => {
      card.disconnect();
      foot.disconnect();
    };
  }, []);
  if (!shown) return null;
  return (
    <Link
      href="/qareen/chat"
      aria-label={t(lang, 'day.ask')}
      className="fixed bottom-[var(--nmwc-tabbar-h,0px)] end-4 z-20 mb-4 inline-flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-blue-950 shadow-lg ring-[3px] ring-white motion-safe:animate-q-rise"
    >
      <Compass aria-hidden="true" className="h-7 w-7" />
    </Link>
  );
}
