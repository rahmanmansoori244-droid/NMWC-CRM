'use client';

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { Held } from '@/lib/going-up';
import { allowLeave, onHisWay } from '@/lib/leave-guard';
import { hardReplace } from '@/lib/navigate';
import { heTappedElsewhere, usePageLoad } from '@/lib/page-load';

const WHY: Record<Held, string> = {
  photo: 'A photo is still going up. The page opens when it is in.',
  send: 'What you sent is still on its way. The page opens when it has its answer.',
  signal: 'No signal. The page opens when there is signal again.',
};
/** Where what he has just done is in, and the next page waits: what is still on its way is another one. */
const ANOTHER = 'Another form that you sent is still on its way. The page opens when it has its answer.';
const OPENING = 'Opening what you saved last…';
const NEXT = 'Opening the next page…';

const here = () => window.location.pathname + window.location.search;

/** How many of these lines stand on the page. One is enough: NextPageWaits is silent beside it. */
let lines = 0;
const tells = new Set<() => void>();
const count = (n: number) => {
  lines += n;
  tells.forEach((tell) => tell());
};
const onLines = (tell: () => void) => {
  tells.add(tell);
  return () => void tells.delete(tell);
};

/**
 * With a form that is shut until its own page has been loaded again (lib/saved-since-load.ts), or
 * because the app takes him to another one (Withdraw, "Nothing to send again"): why that takes time.
 * Not in the form, which is drawn pale, but after it: it is painted over the form like that, and
 * nothing of the form moves when it comes or goes. In sight wherever he has scrolled to. On a good
 * link the page is there before it has anything to say.
 *
 * It also sees to it that the page of a form comes. Where he gave the load up and is still here, it
 * asks for the page again. (Where the form is not shut for its own page, it opens then, and this goes.)
 *
 * `next`: the page is another one for him also where the address stays ("Start a new customer").
 */
export function PageOnItsWay({ next = false }: { next?: boolean }) {
  useLayoutEffect(() => {
    count(1);
    return () => count(-1);
  }, []);
  const load = usePageLoad();
  const going = load !== null;
  const waits = !!load?.waitsFor;
  /** It has been loading for so many seconds: 0, 1 or 15. */
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    // Where he reads already why it waits, the next line takes the place of that one at once.
    if (!going || waits) {
      setSeconds(going ? 1 : 0);
      return;
    }
    const timers = [1, 15].map((s) => setTimeout(() => setSeconds(s), s * 1_000));
    return () => timers.forEach(clearTimeout);
  }, [going, waits]);

  useEffect(() => {
    if (going) return;
    const since = Date.now();
    const ask = () => {
      // Not while the page that he tapped may still come: this load would be stopped when that one
      // is drawn, and the rest of that page with it ("This page could not load.").
      const hisComes = onHisWay() === 'link' && Date.now() - since < 60_000;
      if (!hisComes) hardReplace(here(), 'shut');
      timer = setTimeout(ask, 2_000);
    };
    // The page that he tapped comes first: on a weak link it needs its time.
    let timer = setTimeout(ask, heTappedElsewhere() ? 15_000 : 2_000);
    // Unless he has gone Back since: that one does not come any more.
    const back = () => {
      clearTimeout(timer);
      timer = setTimeout(ask, 2_000);
    };
    window.addEventListener('popstate', back);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('popstate', back);
    };
  }, [going]);

  const itself = !next && load?.url === here();
  const why =
    load?.waitsFor === 'send' && !itself
      ? ANOTHER
      : load?.waitsFor
        ? WHY[load.waitsFor]
        : seconds > 0
          ? itself
            ? OPENING
            : NEXT
          : null;
  return (
    <div
      role="status"
      className="sticky bottom-[var(--nmwc-tabbar-h,0px)] top-16 flow-root px-4 sm:px-6"
    >
      {load && why && (
        <div className="mb-2 rounded-md bg-amber-50 px-3 py-2 text-base font-medium text-amber-900 shadow-md ring-1 ring-amber-300">
          <p>{why}</p>
          {/* A phone can say "no signal" and be wrong. A link, because the buttons here are shut. */}
          {(load.waitsFor === 'signal' || seconds >= 15) && (
            <a
              href={load.url}
              onClick={allowLeave}
              className="inline-flex min-h-11 items-center underline underline-offset-2"
            >
              Open it now
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Why the page after this one does not come yet: beside "It arrived", and beside the buttons that
 * end in a page load of their own. Nothing where PageOnItsWay stands on the page: that one says it.
 * `signal`: also that there is none. Not beside "It arrived", which it would seem to take back.
 */
export function NextPageWaits({ signal = false }: { signal?: boolean }) {
  const load = usePageLoad();
  const said = useSyncExternalStore(onLines, () => lines > 0, () => false);
  if (!load?.waitsFor || said || (load.waitsFor === 'signal' && !signal)) return null;
  return <p className="mt-1">{load.waitsFor === 'send' ? ANOTHER : WHY[load.waitsFor]}</p>;
}
