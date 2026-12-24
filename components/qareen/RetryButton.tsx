'use client';

import { RotateCw } from 'lucide-react';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import { cn } from '@/lib/utils';
import { BLUE_BUTTON } from './parts';
import { useFreshDay } from './use-fresh-day';

/** "Try again". Off and turning until there is an answer, so he sees that something happens. */
export function RetryButton({
  lang,
  busy,
  onTap,
}: {
  lang: QareenLang;
  busy: boolean;
  onTap: () => void;
}) {
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={onTap}
      className={cn(BLUE_BUTTON, 'mt-4')}
    >
      <RotateCw aria-hidden="true" className={cn('h-4 w-4', busy && 'motion-safe:animate-spin')} />
      {t(lang, 'common.retry')}
    </button>
  );
}

/** On the day's page. The server is asked first: without a signal the card simply stays. */
export function DayRetryButton({ lang }: { lang: QareenLang }) {
  const { again, busy } = useFreshDay();
  return <RetryButton lang={lang} busy={busy} onTap={again} />;
}
