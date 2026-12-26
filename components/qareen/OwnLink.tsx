'use client';

/**
 * Qareen (2026-12): a link from his day into the CRM: the name of his customer, and "Update".
 *
 * Without a signal Next meets such a tap with the browser's own error page: his whole day is off the
 * screen, and Back does not bring it back, because the page is not kept (no-store). So he stays where
 * he is and reads why, when the phone itself says that it has none. The words go when it has one again.
 *
 * A phone can be wrong about it, so nothing is shut for good: his next tap on the same link goes. The
 * second half of a double tap is not that.
 */
import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { noSignal } from '@/lib/qareen/browser';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';

const DOUBLE_TAP_MS = 1_000;

export function OwnLink<T extends string>({
  lang,
  href,
  describedBy,
  className,
  children,
}: {
  lang: QareenLang;
  href: Route<T>;
  describedBy?: string;
  className: string;
  children: ReactNode;
}) {
  /** When his last tap was stopped. */
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const held = heldAt !== null;
  useEffect(() => {
    if (!held) return;
    const back = () => setHeldAt(null);
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [held]);
  return (
    <>
      {/* Not fetched beforehand: a day has many of them, and "Update" would draw a form for each. */}
      <Link
        href={href}
        prefetch={false}
        aria-describedby={describedBy}
        className={className}
        onClick={(e) => {
          const now = Date.now();
          const again = heldAt !== null && now - heldAt > DOUBLE_TAP_MS;
          if (again || !noSignal()) return setHeldAt(null);
          e.preventDefault();
          setHeldAt(now);
        }}
      >
        {children}
      </Link>
      {held && (
        <span role="alert" className="mt-1 block text-xs font-bold text-red-700">
          {t(lang, 'notice.noSignal')}
        </span>
      )}
    </>
  );
}
