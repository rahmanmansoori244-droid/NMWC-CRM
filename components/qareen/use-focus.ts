'use client';

import { useLayoutEffect, useRef } from 'react';

/**
 * A button that goes away after its tap takes the focus with it, to nowhere: somebody with a
 * keyboard or a screen reader is lost. The function returned here is called at the tap. Once what
 * had the focus then is gone, and he has not moved on meanwhile, the focus goes to `next()`.
 */
export function useFocusGoesOn(next: () => HTMLElement | null | undefined): () => void {
  const had = useRef<Element | null>(null);
  // After each drawing: the button goes in one of the next ones.
  useLayoutEffect(() => {
    if (had.current === null || had.current.isConnected) return;
    const to = next();
    if (to?.matches(':disabled')) return; // it can take the focus a moment later
    had.current = null;
    if (document.activeElement === document.body) to?.focus({ preventScroll: true });
  });
  return () => {
    had.current = document.activeElement;
  };
}
