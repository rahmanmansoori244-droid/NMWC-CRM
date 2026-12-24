'use client';

/**
 * Leaving a form with unsent work on it (code review 2026-11-10, finding 4).
 *
 * The new-customer form and the signed-application upload were left by accident:
 * a pull down at the top of the page reloaded it, a tap meant for Submit hit the
 * bottom bar, a link was tapped. The form keeps a copy on the phone and brings it
 * back (lib/create-draft.ts), but a photo still uploading is cut off, and the
 * salesman is somewhere he did not mean to go. So, while there is unsent work:
 *   - a reload or closing the tab asks first (the browser's own "Leave site?");
 *   - a tap on a link to another page of the app asks first, in the app's words;
 *   - pulling down at the top of the page does not reload it.
 *
 * The Back gesture is not trapped: holding a history entry for it would break
 * the form's own `history.replaceState` to its saved address and the rule that
 * Back never returns to a sent form (lib/navigate.ts). Back loses nothing but a
 * photo still uploading — the forms write their copy when the page is hidden or
 * goes — and of a new customer not even that one (lib/photo-tickets.ts).
 */
import { useEffect, useRef } from 'react';
import { onSignOut } from './device-drafts';

export const LEAVE_FORM_QUESTION =
  'Leave this form? What you entered is kept on this phone and comes back when you open it again. A photo that is still uploading will be lost.';

/** On the form of a new customer: such a photo goes on, and into its box (lib/photo-tickets.ts). */
export const LEAVE_NEW_CUSTOMER_QUESTION =
  'Leave this form? What you entered is kept on this phone and comes back when you open it again. A photo that is still uploading goes on, as long as the app stays open.';

/** When the phone could not keep the copy (storage full or blocked): leaving loses it. */
export const LEAVE_FORM_LOST_QUESTION = 'Leave this form? What you entered will be lost.';

/** On <html> while a guarded form is open: app/globals.css switches pull-to-refresh off for it. */
export const NO_PULL_REFRESH_CLASS = 'nmwc-no-pull-refresh';

const ALLOW_LEAVE = 'nmwc:allow-leave';

/**
 * The page is leaving on purpose — a submit that arrived, a withdraw, the
 * redirect to a draft that landed (lib/navigate.ts hardReplace calls this): no
 * form asks. A form that is still there afterwards asks again from its next
 * unsent change.
 */
export function allowLeave(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(ALLOW_LEAVE));
}

/**
 * Where a plain tap on a link takes him, when that is another page of the app; else null. By the
 * link, in the capture phase: before next/link has done anything with the tap.
 */
export function leavesByLink(e: MouseEvent): URL | null {
  if (e.defaultPrevented) return null;
  // Only a plain tap navigates here: a middle click or a modified one opens elsewhere.
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const target = e.target as Element | null;
  const link = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
  if (!link) return null;
  const opensIn = link.getAttribute('target');
  if ((opensIn && opensIn !== '_self') || link.hasAttribute('download')) return null;
  let to: URL;
  try {
    to = new URL(link.getAttribute('href') ?? '', window.location.href);
  } catch {
    return null;
  }
  if (to.origin !== window.location.origin) return null;
  // The same page (a #fragment, or the page itself): nothing is left.
  if (to.pathname === window.location.pathname && to.search === window.location.search) return null;
  return to;
}

/** What is on the screen, and at which address. (Two pages can share one <main>.) */
type Place = { page: Element | null; at: string };
const here = (): Place => ({ page: document.querySelector('main'), at: window.location.href });
const isHere = (p: Place) => p.page?.isConnected === true && p.at === window.location.href;

/**
 * The page that he is leaving, by a link or by Back or Forward: the next one comes over a weak link,
 * and until it is drawn the old one stays on the screen. A tap on a button there, as on Submit, ends
 * it: then he goes on with that page. So does a tap on the link of the page he is on, where he was
 * leaving it by another link (after Back that address is the next page's already).
 */
let left: (Place & { by: 'link' | 'back' }) | null = null;
/** Where he tapped a button last. He left, and Forward or Back brings him there again: he is back. */
let stood: Place | null = null;
if (typeof window !== 'undefined') {
  const tap = (e: MouseEvent) => {
    const on = (e.target as Element | null)?.closest?.('button, a[href]');
    if (leavesByLink(e)) left = { ...here(), by: 'link' };
    else if (on instanceof HTMLButtonElement) {
      left = null;
      stood = here();
    } else if (onHisWay() === 'link' && (on as HTMLAnchorElement | null)?.href === window.location.href) {
      if (!e.ctrlKey && !e.metaKey) left = null;
    }
  };
  const back = () => {
    left = left && stood && isHere(stood) ? null : { ...here(), by: 'back' };
  };
  document.addEventListener('click', tap, true);
  // Before the router's own listener, which draws a page that it has in memory, where the browser lets
  // a capturing one go first (WebKit). In Chrome they run in the order they were added, and `left` can
  // then hold the page that he has come to. That is no harm: he has tapped no button on it either.
  window.addEventListener('popstate', back, true);
}

/**
 * How he is leaving the page that is on the screen; null when he is not. By a link the address
 * changes when the next page is drawn; by Back it is the next page's at once. 'gone': the next page
 * is drawn, and he has tapped no button on it yet. React tells the form before it a moment later: an
 * answer that comes in between is still one to a form that he has left.
 */
export function onHisWay(): 'link' | 'back' | 'gone' | null {
  if (!left?.page) return null;
  if (!left.page.isConnected) return 'gone';
  return isHere(left) ? left.by : null;
}

/**
 * While `active`: the browser asks before a reload or close, and a tap on a
 * same-origin link to another page asks `question` first. Released by
 * allowLeave() and by Sign out (which has asked its own question); armed again
 * the next time `active` turns on.
 */
export function useLeaveGuard(active: boolean, question: string = LEAVE_FORM_QUESTION): void {
  const questionRef = useRef(question);
  questionRef.current = question;

  useEffect(() => {
    if (!active) return;
    let released = false;
    const release = () => {
      released = true;
    };

    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (released) return;
      // Both, for every browser: the standard way and the one older ones read.
      e.preventDefault();
      e.returnValue = '';
    };

    // In the capture phase on the window, so it runs before the link's own
    // handler (next/link navigates from a click handler further down).
    const click = (e: MouseEvent) => {
      if (released || !leavesByLink(e)) return;
      if (window.confirm(questionRef.current)) {
        // He chose to go: a link that loads a document must not ask a second time.
        release();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('click', click, true);
    window.addEventListener(ALLOW_LEAVE, release);
    const offSignOut = onSignOut(release);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('click', click, true);
      window.removeEventListener(ALLOW_LEAVE, release);
      offSignOut();
    };
  }, [active]);
}

const ASK_LEAVE = 'nmwc:may-leave';
const HOLD_CHANGED = 'nmwc:hold-changed';

/**
 * Why this page must not be loaded again now, or null. For a button beside a form that ends
 * in hardReplace, which asks nobody: "Nothing to send again" on a sent-back renewed paper
 * cut off a photo of another paper that was still going up (second review, 2026-12-19).
 */
export function leaveHeldBy(): string | null {
  const ask = new CustomEvent<{ reason: string | null }>(ASK_LEAVE, { detail: { reason: null } });
  window.dispatchEvent(ask);
  return ask.detail.reason;
}

/** While `reason` is given, leaveHeldBy() answers it. */
export function useHoldLeave(reason: string | null): void {
  useEffect(() => {
    const answer = (e: Event) => {
      (e as CustomEvent<{ reason: string | null }>).detail.reason = reason;
    };
    if (reason !== null) window.addEventListener(ASK_LEAVE, answer);
    window.dispatchEvent(new Event(HOLD_CHANGED));
    return () => window.removeEventListener(ASK_LEAVE, answer);
  }, [reason]);
  // The form itself went. Below the effect that answers, so after its clean-up.
  useEffect(() => () => void window.dispatchEvent(new Event(HOLD_CHANGED)), []);
}

/**
 * `tell` runs when what leaveHeldBy() answers may have changed; returns the unsubscribe. For
 * the one who was held: the reason he shows must go when it does.
 */
export function onLeaveHoldChange(tell: () => void): () => void {
  window.addEventListener(HOLD_CHANGED, tell);
  return () => window.removeEventListener(HOLD_CHANGED, tell);
}

/** How many open forms want pull-to-refresh off: the class goes when the last one does. */
let holders = 0;

/**
 * While `active`, pulling down at the top of the page does not reload it
 * (overscroll-behavior on the root scroller, app/globals.css). Counted, because
 * two guarded forms share the new-customer page.
 */
export function useNoPullToRefresh(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    holders += 1;
    document.documentElement.classList.add(NO_PULL_REFRESH_CLASS);
    return () => {
      holders = Math.max(0, holders - 1);
      if (holders === 0) document.documentElement.classList.remove(NO_PULL_REFRESH_CLASS);
    };
  }, [active]);
}
