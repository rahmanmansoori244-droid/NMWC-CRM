'use client';

import { createContext, useContext, type ReactNode } from 'react';

/** Goes to a card of the day and lights its chip (DayBody.tsx). */
export const JumpContext = createContext<((index: number) => void) | null>(null);

/** A link to a card further down. Without the script it is a plain link to a place in the page. */
export function JumpLink({
  index,
  className,
  children,
}: {
  index: number;
  className: string;
  children: ReactNode;
}) {
  const jump = useContext(JumpContext);
  return (
    <a
      href={`#q-s${index}`}
      className={className}
      onClick={(e) => {
        if (!jump) return;
        e.preventDefault();
        jump(index);
      }}
    >
      {children}
    </a>
  );
}
