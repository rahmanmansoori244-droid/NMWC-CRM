/** Qareen (2026-12): the morning's few steps, and under them what he told Qareen himself. */
import {
  ArrowDown,
  Check,
  Compass,
  MapPin,
  RotateCcw,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { QareenLang } from '@/lib/qareen/lang';
import type { ReadyDay } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { JumpLink } from './JumpLink';
import { CARD, IconTile, Words } from './parts';

type Look = { icon: LucideIcon; box: string; tile: string; ink: string };
const OTHER: Look = {
  icon: Check,
  box: 'border-slate-200 border-s-slate-600 bg-slate-50',
  tile: 'bg-slate-600',
  ink: 'text-slate-800',
};
/** By the engine's word for the step. */
const STEP: Record<string, Look> = {
  visit: {
    icon: MapPin,
    box: 'border-brand-200 border-s-brand-600 bg-brand-50',
    tile: 'bg-brand-600',
    ink: 'text-brand-800',
  },
  collect: {
    icon: Wallet,
    box: 'border-emerald-200 border-s-emerald-600 bg-emerald-50',
    tile: 'bg-emerald-600',
    ink: 'text-emerald-800',
  },
  winback: {
    icon: RotateCcw,
    box: 'border-violet-200 border-s-violet-600 bg-violet-50',
    tile: 'bg-violet-600',
    ink: 'text-violet-800',
  },
};
/** That word may be any text, "constructor" included. */
const stepOf = (kind: string): Look => (Object.hasOwn(STEP, kind) ? STEP[kind]! : OTHER);

const TAIL =
  'mt-2 flex min-h-11 items-center gap-2 rounded-xl bg-slate-100 px-2.5 py-2 text-sm font-semibold text-slate-700';

export function GuideCard({
  lang,
  guide,
  planAt,
  children,
}: {
  lang: QareenLang;
  guide: ReadyDay['guide'];
  /** Where the plan is among the sections: the last line leads there. -1: there is none. */
  planAt: number;
  /** His notes. */
  children: ReactNode;
}) {
  const { stepsTitle, steps, tail } = guide;
  const tailText = tail && (
    <>
      <ArrowDown aria-hidden="true" className="h-4 w-4 shrink-0 text-brand-600" />
      <span className="min-w-0 whitespace-pre-line">
        <Words lang={lang} text={tail} />
      </span>
    </>
  );
  return (
    // A morning without a step, a last line and a note: no empty card.
    <section tabIndex={-1} className={cn(CARD, 'empty:hidden')}>
      {stepsTitle && (
        <div className="mb-1 flex items-center gap-2.5">
          <IconTile icon={Compass} tint="amber" />
          <h2 className="min-w-0 flex-1 text-base font-extrabold leading-tight">{stepsTitle}</h2>
        </div>
      )}
      {steps.length > 0 && (
        <ol role="list" className="mt-2 grid grid-cols-1 gap-2">
          {steps.map((step, i) => {
            const { icon: Icon, box, tile, ink } = stepOf(step.kind);
            return (
              <li
                key={i}
                className={cn(
                  'flex items-start gap-3 rounded-xl border border-s-4 px-3 py-2.5',
                  box
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white',
                    tile
                  )}
                >
                  <Icon className="h-5 w-5" />
                  <span
                    className={cn(
                      'absolute -start-1.5 -top-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white text-xs font-extrabold ring-1 ring-current',
                      ink
                    )}
                  >
                    {i + 1}
                  </span>
                </span>
                <div className="min-w-0">
                  <p className={cn('text-sm font-extrabold', ink)}>{step.label}</p>
                  <p className="whitespace-pre-line text-sm leading-snug text-slate-800">
                    <Words lang={lang} text={step.text} names={step.customers.map((c) => c.name)} />
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {tail && planAt >= 0 && (
        <JumpLink index={planAt} className={TAIL}>
          {tailText}
        </JumpLink>
      )}
      {tail && planAt < 0 && <p className={TAIL}>{tailText}</p>}
      {children}
    </section>
  );
}
