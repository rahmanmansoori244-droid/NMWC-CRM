'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * True while he is on his way to another page. On a weak line that page comes seconds after his
 * tap, and a late answer must not take him anywhere else meanwhile: whoever opens or loads a page
 * asks here first. `onStay`: he comes back to this page before the other one was there; `restored`:
 * or after it, and the browser itself had kept this document (use-return.ts calls back as well).
 */
export function useLeaving(onStay?: (restored: boolean) => void): RefObject<boolean> {
  const leaving = useRef(false);
  const latest = useRef(onStay);
  useEffect(() => {
    latest.current = onStay;
  });
  useEffect(() => {
    const here = window.location.pathname;
    const goesTo = (there: string, restored = false) => {
      const was = leaving.current;
      leaving.current = there !== here;
      if (was && !leaving.current) latest.current?.(restored);
    };
    const onTap = (e: MouseEvent) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>('a[href^="/"]');
      // With one of these keys it opens in another tab, and he stays here.
      if (link && !e.ctrlKey && !e.metaKey && !e.shiftKey) goesTo(link.pathname);
    };
    // Back and Forward change the address before the page comes.
    const onMove = () => goesTo(window.location.pathname);
    // Back from a page that was loaded as a document: the browser had kept this one as he left it.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) goesTo(window.location.pathname, true);
    };
    document.addEventListener('click', onTap, true);
    window.addEventListener('popstate', onMove);
    window.addEventListener('pageshow', onShow);
    return () => {
      document.removeEventListener('click', onTap, true);
      window.removeEventListener('popstate', onMove);
      window.removeEventListener('pageshow', onShow);
    };
  }, []);
  return leaving;
}
