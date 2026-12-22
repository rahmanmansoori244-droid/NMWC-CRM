'use client';

import { useEffect, useState, type ComponentProps } from 'react';

/**
 * A button that takes no tap in its first second. A form is shut until it has read the phone, so
 * he taps again and again; then it opens, this stands under his finger, and that tap must not
 * answer a question he has not read. Give it a `key` where another one stood before it.
 */
export function LateButton({ disabled, ...rest }: Omit<ComponentProps<'button'>, 'type'>) {
  const [early, setEarly] = useState(true);
  useEffect(() => {
    const second = setTimeout(() => setEarly(false), 1_000);
    return () => clearTimeout(second);
  }, []);
  return <button {...rest} type="button" disabled={early || disabled} />;
}
