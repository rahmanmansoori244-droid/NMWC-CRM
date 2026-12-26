/**
 * Qareen (2026-12): the navy top of the day's page: brand and language, what Qareen says this
 * morning, and the month in one card. Drawn on the server. No figure counts up to its value: the
 * ring alone moves, once.
 */
import { Calendar, ChevronRight, Flag, User } from 'lucide-react';
import { heroOf, type HeroCard } from '@/lib/qareen/day-view';
import type { QareenLang } from '@/lib/qareen/lang';
import type { ReadyDay } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { JumpLink } from './JumpLink';
import { DayLanguageSwitch } from './LanguageSwitch';
import { Face, NAVY, Words } from './parts';

/** Two still lights on the navy. They hold nothing. */
const LIGHTS =
  'relative overflow-hidden before:pointer-events-none before:absolute before:-end-24 before:-top-28 before:h-64 before:w-64 before:rounded-full before:bg-[radial-gradient(closest-side,rgba(59,130,246,0.7),transparent)] after:pointer-events-none after:absolute after:-bottom-28 after:-start-24 after:h-56 after:w-56 after:rounded-full after:bg-[radial-gradient(closest-side,rgba(99,102,241,0.55),transparent)]';

export function HeroTop({
  account,
  lang,
  brand,
  tagline,
  alone = false,
}: {
  account: string;
  lang: QareenLang;
  brand: string;
  tagline: string | null;
  /** The whole top of a screen that has no day: it closes itself. */
  alone?: boolean;
}) {
  const row = (
    <div className="relative z-[1] flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <Face />
      {/* With a larger text the switch goes under it, before the name is cut to two letters a line. */}
      <div className="min-w-[8rem] flex-1">
        <h1 className="text-base font-extrabold leading-tight">
          <bdi>{brand}</bdi>
        </h1>
        {tagline && <p className="text-xs leading-snug text-brand-200">{tagline}</p>}
      </div>
      <DayLanguageSwitch account={account} lang={lang} />
    </div>
  );
  if (!alone) return row;
  return <header className={cn(NAVY, LIGHTS, 'rounded-b-3xl px-3.5 pb-3.5 pt-3')}>{row}</header>;
}

const RING = 2 * Math.PI * 42;

/** The month's card. Without a "Where I stand" it still says whose day it is, and how fresh. */
function MonthCard({
  lang,
  name,
  asOf,
  hero,
}: {
  lang: QareenLang;
  name: string;
  asOf: string | null;
  hero: HeroCard | null;
}) {
  const box = 'mt-2.5 block rounded-2xl bg-slate-900/50 ring-1 ring-inset ring-white/20';
  const whose = (
    <span className="flex items-center justify-between gap-2.5 px-3.5 py-2 text-xs font-semibold text-brand-100">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <User aria-hidden="true" className="h-4 w-4 shrink-0 text-brand-200" />
        <bdi>{name}</bdi>
      </span>
      {asOf && (
        <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <Calendar aria-hidden="true" className="h-4 w-4 shrink-0 text-brand-200" />
          <bdi>{asOf}</bdi>
        </span>
      )}
    </span>
  );
  if (!hero) return <div className={box}>{whose}</div>;
  const { figure, pct, line, pill, title, index } = hero;
  return (
    <JumpLink index={index} className={box}>
      {whose}
      {figure && (
        <span className="flex items-center gap-3 border-t border-white/15 px-3.5 py-3">
          {pct !== null ? (
            <span className="relative inline-flex h-20 w-20 shrink-0 items-center justify-center min-[390px]:h-24 min-[390px]:w-24">
              <svg viewBox="0 0 100 100" aria-hidden="true" className="absolute inset-0 -rotate-90">
                <circle
                  cx="50"
                  cy="50"
                  r="42"
                  fill="none"
                  strokeWidth="10"
                  className="stroke-white/20"
                />
                {pct > 0 && (
                  <circle
                    cx="50"
                    cy="50"
                    r="42"
                    fill="none"
                    strokeWidth="10"
                    strokeLinecap="round"
                    strokeDasharray={RING}
                    strokeDashoffset={RING * (1 - pct / 100)}
                    className="stroke-amber-400 motion-safe:animate-q-ring"
                  />
                )}
              </svg>
              <bdi className="whitespace-nowrap text-xl font-extrabold text-amber-200 min-[390px]:text-2xl">
                {figure.pct}
              </bdi>
            </span>
          ) : (
            figure.pct && <bdi className="text-2xl font-extrabold text-amber-200">{figure.pct}</bdi>
          )}
          <span className="block min-w-0 flex-1">
            <span className="block text-xs font-bold text-brand-200">{title}</span>
            <span className="block text-2xl font-extrabold leading-tight tracking-tight [overflow-wrap:normal] min-[390px]:text-[1.75rem]">
              <bdi>{figure.value}</bdi>
            </span>
            {line && (
              <span className="block text-[0.8125rem] text-brand-100">
                <Words lang={lang} text={line} />
              </span>
            )}
            {pill && (
              <span className="mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-2xl bg-gradient-to-br from-amber-200 to-amber-400 px-2.5 py-1 text-xs font-extrabold text-amber-900">
                <Flag aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                {/* An amount never breaks elsewhere; here it may, at its space, or it leaves the pill. */}
                <span className="min-w-0 [&_bdi]:whitespace-normal">
                  <Words lang={lang} text={pill} />
                </span>
              </span>
            )}
          </span>
          <ChevronRight
            aria-hidden="true"
            className="h-5 w-5 shrink-0 text-brand-200 rtl:rotate-180"
          />
        </span>
      )}
    </JumpLink>
  );
}

export function Hero({
  account,
  lang,
  day,
}: {
  account: string;
  lang: QareenLang;
  day: Omit<ReadyDay, 'planShops'>;
}) {
  const { header, guide, salesman, sections } = day;
  return (
    <header className={cn(NAVY, LIGHTS, 'rounded-b-3xl px-3.5 pb-4 pt-3')}>
      <HeroTop account={account} lang={lang} brand={header.brand} tagline={header.tagline} />
      <div className="relative z-[1]">
        {/* The bubble's little point sits under Qareen's face. */}
        <div className="relative mt-3 rounded-2xl rounded-ss-md bg-white/10 px-3.5 py-2.5 ring-1 ring-inset ring-white/20 before:absolute before:-top-[7px] before:start-4 before:h-3 before:w-3 before:rotate-45 before:rounded-[2px] before:border-s before:border-t before:border-white/20 before:bg-[#27408f] rtl:before:-rotate-45">
          <p className="text-lg font-extrabold leading-tight">{guide.greeting}</p>
          {guide.line && (
            <p className="mt-0.5 whitespace-pre-line text-sm font-medium text-brand-100">
              <Words lang={lang} text={guide.line} />
            </p>
          )}
        </div>
        <MonthCard
          lang={lang}
          name={salesman.displayName}
          asOf={header.asOfLabel}
          hero={heroOf(sections)}
        />
      </div>
    </header>
  );
}
