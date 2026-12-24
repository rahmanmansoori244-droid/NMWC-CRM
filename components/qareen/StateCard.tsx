/**
 * Qareen (2026-12): the card that says why there is no day, in the owner's words. One table, so a
 * status without words does not compile. It never says why somebody is not covered or switched
 * off, and never shows a figure.
 */
import {
  Calendar,
  CalendarMinus2,
  Clock,
  Compass,
  Link2,
  Lock,
  MapPin,
  Plug,
  Power,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { dateLine, t, type StringKey } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { ClosedStatus } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { tintOf, type Tint } from './parts';

export type StateKind =
  | ClosedStatus
  | 'not_ready'
  | 'no_page_today'
  | 'unreachable'
  /** Never from the server: a page that comes from there did arrive (FreshDay.tsx). */
  | 'no_signal'
  | 'not_connected'
  /** The day has turned and today's page is on its way (FreshDay.tsx). */
  | 'getting';

type Words = { title: StringKey; body: StringKey | null; icon: LucideIcon; tint: Tint };
const NOT_LINKED: Words = {
  title: 'state.notLinked.title',
  body: 'state.notLinked.body',
  icon: Link2,
  tint: 'blue',
};
const STATE: Record<StateKind, Words> = {
  not_ready: {
    title: 'state.notReady.title',
    body: 'state.notReady.body',
    icon: Clock,
    tint: 'amber',
  },
  no_page_today: {
    title: 'state.dayOff.title',
    body: 'state.dayOff.body',
    icon: CalendarMinus2,
    tint: 'sky',
  },
  not_linked: NOT_LINKED,
  not_salesman: NOT_LINKED,
  not_in_pilot: {
    title: 'state.notInPilot.title',
    body: 'state.notInPilot.body',
    icon: Lock,
    tint: 'violet',
  },
  not_covered: {
    title: 'state.notCovered.title',
    body: 'state.notCovered.body',
    icon: MapPin,
    tint: 'slate',
  },
  switched_off: {
    title: 'state.switchedOff.title',
    body: 'state.switchedOff.body',
    icon: Power,
    tint: 'rose',
  },
  unreachable: {
    title: 'state.unreachable.title',
    body: 'state.unreachable.body',
    icon: WifiOff,
    tint: 'rose',
  },
  no_signal: { title: 'notice.noSignal', body: null, icon: WifiOff, tint: 'rose' },
  not_connected: { title: 'state.notConnected', body: null, icon: Plug, tint: 'slate' },
  getting: { title: 'day.loading', body: null, icon: Compass, tint: 'amber' },
};

export function StateCard({
  lang,
  kind,
  nextDay = null,
  children,
}: {
  lang: QareenLang;
  kind: StateKind;
  /** His next working day, when the engine names it. */
  nextDay?: string | null;
  /** "Try again", where there is one. */
  children?: ReactNode;
}) {
  const { title, body, icon: Icon, tint } = STATE[kind];
  return (
    <section
      tabIndex={-1}
      className="mx-3 mt-3 rounded-3xl border border-slate-200 bg-white px-5 py-7 text-center shadow-sm motion-safe:animate-q-rise"
    >
      <span
        aria-hidden="true"
        className={cn(
          'relative mx-auto mb-5 mt-1 flex h-[5.75rem] w-[5.75rem] items-center justify-center rounded-full before:absolute before:-inset-2.5 before:rounded-full before:border-2 before:border-dashed before:border-current before:opacity-30',
          tintOf(tint)
        )}
      >
        <Icon className="h-10 w-10" />
      </span>
      <h2
        className="text-lg font-extrabold leading-snug"
        role={kind === 'getting' ? 'status' : undefined}
      >
        {t(lang, title)}
      </h2>
      {body && <p className="mt-1 text-sm text-slate-700">{t(lang, body)}</p>}
      {nextDay && (
        <p className="mt-3.5 inline-flex items-center gap-2 rounded-2xl border border-brand-200 bg-brand-50 px-3.5 py-1.5 text-sm font-bold text-brand-800">
          <Calendar aria-hidden="true" className="h-4 w-4 shrink-0" />
          {t(lang, 'state.dayOff.next', { date: dateLine(lang, nextDay) })}
        </p>
      )}
      {children}
    </section>
  );
}
