/**
 * The page that the app itself is about to load here (lib/navigate.ts hardReplace), and what it
 * stands at. For whoever is on this page until it comes: the line that says why it takes time
 * (components/nmwc/PageOnItsWay.tsx), the forms, which take nothing more, and OldWorkRemoved,
 * which has nothing to say on a page that goes.
 */
import { useSyncExternalStore } from 'react';
import type { Held } from './going-up';

export type PageLoad = {
  url: string;
  /** What it still waits for. Null: it is being loaded. */
  waitsFor: Held | null;
};

/** 'elsewhere': he tapped a link, and gave it up by that. The page he tapped is on its way. */
let now: PageLoad | 'elsewhere' | null = null;
const listeners = new Set<() => void>();

export function setPageLoad(next: PageLoad | 'elsewhere' | null): void {
  now = next;
  listeners.forEach((tell) => tell());
}
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

/** Null while no page is about to come. */
export const pageLoad = (): PageLoad | null => (now === 'elsewhere' ? null : now);
export const usePageLoad = () => useSyncExternalStore(subscribe, pageLoad, () => null);

export const heTappedElsewhere = (): boolean => now === 'elsewhere';

/** This page is about to go: what is said on it now is not read, and what is typed is lost. */
export const pageIsGoing = (): boolean => pageLoad() !== null;
export const usePageIsGoing = () => useSyncExternalStore(subscribe, pageIsGoing, () => false);
