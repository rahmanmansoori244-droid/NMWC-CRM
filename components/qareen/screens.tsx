/**
 * Qareen (2026-12): the day's address when there is no day to show. The engine sends no header
 * then: the top prints the CRM's own "Qareen", and the language switch, or an Arabic reader could
 * not change it.
 */
import { ChevronRight, History } from 'lucide-react';
import Link from 'next/link';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { WaitingDay } from '@/lib/qareen/schema';
import { HeroTop } from './Hero';
import { NearbyCard } from './NearbyCard';
import { Notes } from './Notes';
import { DayRetryButton } from './RetryButton';
import { StateCard, type StateKind } from './StateCard';

type Who = { account: string; lang: QareenLang };

/** Qareen cannot be reached, is not connected, or has nothing for him; the card says which. */
export function StateScreen({ account, lang, kind }: Who & { kind: StateKind }) {
  return (
    <>
      <HeroTop account={account} lang={lang} brand={t(lang, 'nav.qareen')} tagline={null} alone />
      <StateCard lang={lang} kind={kind}>
        {kind === 'unreachable' && <DayRetryButton lang={lang} />}
      </StateCard>
    </>
  );
}

/**
 * Not ready yet, or his day off: the card, his notes with Done, the way to his earlier chats. No
 * figure, never an older one. Shops near him while the page is not ready: it is a working day. On
 * his day off his location is not asked for (owner, 2026-12-22).
 */
export function WaitingScreen({
  account,
  lang,
  day,
  drawnOn,
  agreed,
}: Who & {
  day: WaitingDay;
  /** The day on which the server drew this page. */
  drawnOn: string;
  agreed: boolean;
}) {
  return (
    <>
      <HeroTop account={account} lang={lang} brand={t(lang, 'nav.qareen')} tagline={null} alone />
      <StateCard
        lang={lang}
        kind={day.status}
        nextDay={day.status === 'no_page_today' ? day.nextDay : null}
      />
      <section tabIndex={-1} className="mx-3">
        <Notes account={account} lang={lang} notes={day.notes} />
      </section>
      <Link
        href="/qareen/chat"
        className="mx-3 mt-3 flex min-h-12 items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-3.5 text-sm font-bold text-brand-800"
      >
        <span className="inline-flex items-center gap-2">
          <History aria-hidden="true" className="h-5 w-5" />
          {t(lang, 'day.earlierChats')}
        </span>
        <ChevronRight aria-hidden="true" className="h-5 w-5 rtl:rotate-180" />
      </Link>
      {day.status === 'not_ready' && (
        <NearbyCard
          key="near"
          account={account}
          lang={lang}
          day={drawnOn}
          agreed={agreed}
          morning={null}
          index={0}
        />
      )}
      <div className="pb-6" />
    </>
  );
}
