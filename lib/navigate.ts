/**
 * A full-document navigation that replaces the current history entry (item 22).
 *
 * After a field submit over fetch — not a server action — the router's cache
 * still holds the pages seen before it. A client navigation there, or Back
 * afterwards, showed the customer or Work list as it was before the submit
 * (a server action's revalidatePath cleared that cache; a route handler's does
 * not). A document load fetches the page fresh in one request and leaves no
 * stale cache behind; replacing the entry keeps Back from returning to the
 * filled form (UXI-005). Dynamic pages are no-store, so there is no bfcache.
 *
 * Code review 2026-11-10, finding 4: the forms now ask before the page is left
 * with unsent work on it (lib/leave-guard.ts). This load is the app's own, after
 * the work arrived or was given up on purpose: it says so first, so the browser
 * does not ask "Leave site?" over "It arrived".
 *
 * The older forms, 2026-12-23. The app asks for a page, and on a weak link he does
 * not stand and wait for it. From the call on:
 *   - it waits until nothing of this tab is on its way that a page load would cut
 *     off (lib/going-up.ts), and for a signal: without one the browser's own error
 *     page would take the place of the whole app;
 *   - it is given up when he goes elsewhere, by a link, Back, Forward or Sign out. A page
 *     that the router draws does not end a page load: that one came seconds later, over
 *     what he was doing by then.
 * And when he had tapped a link or gone Back a moment before, and that page is not there yet, or has
 * only just been drawn, no page is asked for at all: he goes where he tapped, and what has arrived
 * is noted for Work and Today (`because`, below).
 * With nothing to wait for it loads at once. What it stands at is told to whoever is
 * on the page meanwhile (lib/page-load.ts).
 *
 * One module, so tests can observe it: jsdom cannot spy on location.replace.
 */
import { onSignOut, signingOut } from './device-drafts';
import { whenClear } from './going-up';
import { allowLeave, leavesByLink, onHisWay } from './leave-guard';
import { setPageLoad } from './page-load';
import { lateArrival, noteLateArrival } from './saved-since-load';

/** The one that waits or loads; null when there is none. */
let underWay: { end: () => void; loading: boolean } | null = null;

/**
 * `because`:
 *   'arrived'  something of his has arrived, or is closed. Nothing on this page waits for the next
 *              one, so it is not asked for while he is on his way elsewhere.
 *   'shut'     this page takes nothing more until that one comes. It is always asked for: a form
 *              that he reaches by Back can need another page than the one of its address.
 */
export function hardReplace(url: string, because: 'arrived' | 'shut' = 'arrived'): void {
  const asked = new URL(url, window.location.href).href;
  // Another page than this one: something of his has arrived that this one does not show.
  const away = asked !== window.location.href;
  // The page that would have shown it does not come: Work and Today have themselves loaded again.
  const note = () => {
    if ((away || because === 'arrived') && !lateArrival()) noteLateArrival();
  };
  const way = because === 'shut' ? null : onHisWay();
  // After Back, or on the page that he has tapped, this address is already the one he goes to: that
  // page can be loaded as well.
  if (way === 'link' || (way !== null && away)) return note();

  // A second one takes the place of the first.
  let before = underWay?.loading;
  underWay?.end();
  if (signingOut()) return;

  /** Nothing of it is left. */
  const end = (now: 'elsewhere' | null = null) => {
    underWay = null;
    document.removeEventListener('click', tap, true);
    window.removeEventListener('popstate', back);
    redrawn.disconnect();
    offSignOut();
    callOff();
    setPageLoad(now);
    note();
  };
  const stop = (now?: 'elsewhere') => {
    end(now);
    // Nothing else of his is cut off by it: the load had waited for that.
    if (mine.loading) window.stop();
  };
  // On the document, so after the question of a form that he may not want to leave
  // (useLeaveGuard, on the window). And before the link's own request begins, which goes its
  // ordinary way: a page that Next has in memory is there at once.
  const tap = (e: MouseEvent) => {
    const to = leavesByLink(e);
    if (to && to.href !== asked) stop('elsewhere');
  };
  // Back and Forward: the browser gives the load up by itself.
  const back = () => end();
  // The page of a shut form is asked for although he may have tapped elsewhere (a link that is slow
  // to come: components/nmwc/PageOnItsWay.tsx). Where that one is drawn after all, it stays.
  const page = document.querySelector('main');
  const redrawn = new MutationObserver(() => {
    // Not where the page drawn is the very one that is being loaded: after Back.
    if (page && !page.isConnected && window.location.href !== asked) stop();
  });

  const mine = { end, loading: false };
  underWay = mine;
  document.addEventListener('click', tap, true);
  window.addEventListener('popstate', back);
  if (because === 'shut') redrawn.observe(document.body, { childList: true, subtree: true });
  const offSignOut = onSignOut(() => stop());
  const callOff = whenClear(
    () => {
      mine.loading = true;
      setPageLoad({ url, waitsFor: null });
      allowLeave();
      window.location.replace(url);
    },
    (waitsFor) => {
      // This one has to wait, and the first is on its way already.
      if (before) window.stop();
      before = false;
      setPageLoad({ url, waitsFor });
    }
  );
}
