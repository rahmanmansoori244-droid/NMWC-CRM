'use client';

import { useEffect, useState, type ComponentProps } from 'react';

/**
 * A button that takes no tap in its first second on the screen. A form is shut until it has read
 * the phone, so he taps again and again; then it opens, this stands under his finger, and that tap
 * must not answer a question he has not read. Give it a `key` that changes where another one stood
 * before it, or where the page moves it.
 */
export function LateButton({ disabled, ...rest }: Omit<ComponentProps<'button'>, 'type'>) {
  const [early, setEarly] = useState(true);
  useEffect(() => {
    let second: ReturnType<typeof setTimeout>;
    // From the frame that shows it: a slow phone needs up to a second more after React is done.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        second = setTimeout(() => setEarly(false), 1_000);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(second);
    };
  }, []);
  return <button {...rest} type="button" disabled={early || disabled} />;
}
