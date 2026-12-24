'use client';

/**
 * Qareen (2026-12): a card's list. The first rows, then "Show all": a plain <details>, so it opens
 * before the page is alive too.
 *
 * Over today's plan stand a line in the colours of its shops and a button for each label (owner,
 * 2026-12-22). The words on them are the engine's; the figure on each says how many of the shops
 * below carry it. Nothing else is worked out here. While a filter is on, every matching shop of the whole list is shown.
 */
import { ChevronDown } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { matches, planFilters } from '@/lib/qareen/day-view';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { Chip, Item } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { chipTone } from './parts';
import { useLive } from './use-return';

const SHARE: Record<Chip['tone'], string> = {
  good: 'bg-emerald-500',
  warn: 'bg-amber-500',
  info: 'bg-sky-500',
  neutral: 'bg-slate-400',
  bad: 'bg-red-500',
};

function FilterButton({
  chip,
  count,
  on,
  live,
  onTap,
}: {
  chip: Chip;
  count: number | null;
  on: boolean;
  live: boolean;
  onTap: () => void;
}) {
  return (
    <button
      type="button"
      disabled={!live}
      aria-pressed={on}
      onClick={onTap}
      className={cn(
        chipTone(chip.tone),
        'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-current px-3 text-xs font-bold',
        on ? 'ring-[3px] ring-brand-600' : 'ring-0'
      )}
    >
      <bdi>{chip.label}</bdi>
      {count !== null && <span className="rounded-full bg-white/85 px-1.5">{count}</span>}
    </button>
  );
}

export function ShopList({
  lang,
  rows,
  showFirst,
  plan,
}: {
  lang: QareenLang;
  /** One for each item, in the engine's order. */
  rows: ReactNode[];
  showFirst: number | null;
  /** Today's plan only. `all`: the card's badge, its first button; `titleId`: its heading. */
  plan: { items: Item[]; all: Chip | null; titleId: string } | null;
}) {
  const live = useLive();
  const [picked, setPicked] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const items = plan?.items;
  const filters = useMemo(() => (items ? planFilters(items) : null), [items]);
  // A label that is gone after a redraw: all shops again.
  const label = filters?.labels.some((l) => l.label === picked) ? picked : null;
  const cut = showFirst !== null && showFirst < rows.length ? showFirst : rows.length;
  const hidden = (i: number) => label !== null && !matches(items![i]!, label);
  const list = (from: number, to: number) => (
    <ul role="list" className="mt-2 grid grid-cols-1 gap-2">
      {rows.slice(from, to).map((row, k) => (
        <li key={from + k} hidden={hidden(from + k)}>
          {row}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      {plan && filters && (
        <>
          <div
            aria-hidden="true"
            className="mt-2.5 flex h-2 gap-0.5 overflow-hidden rounded-full bg-slate-200"
          >
            {filters.shares.map(({ tone, count }, i) => (
              <span key={i} className={cn('rounded-sm', SHARE[tone])} style={{ flex: count }} />
            ))}
            {filters.rest > 0 && <span style={{ flex: filters.rest }} />}
          </div>
          <div className="relative -mx-3.5 mt-1 after:pointer-events-none after:absolute after:inset-y-0 after:end-0 after:w-9 after:bg-gradient-to-r after:from-white/0 after:to-white rtl:after:bg-gradient-to-l">
            <div
              role="group"
              aria-labelledby={plan.titleId}
              className="flex gap-1.5 overflow-x-auto px-3.5 py-1.5 pe-9 [scrollbar-width:none]"
            >
              {plan.all && (
                <FilterButton
                  chip={plan.all}
                  count={null}
                  on={label === null}
                  live={live}
                  onTap={() => setPicked(null)}
                />
              )}
              {filters.labels.map((l) => (
                <FilterButton
                  key={l.label}
                  chip={l}
                  count={l.count}
                  on={label === l.label}
                  live={live}
                  onTap={() => setPicked(label === l.label ? null : l.label)}
                />
              ))}
            </div>
          </div>
        </>
      )}
      {list(0, cut)}
      {cut < rows.length && (
        <details
          open={label !== null || opened}
          onToggle={(e) => {
            if (label === null) setOpened(e.currentTarget.open);
          }}
          className="group mt-2"
        >
          <summary
            className={cn(
              'flex min-h-11 cursor-pointer list-none items-center justify-center gap-1.5 rounded-xl border border-brand-200 bg-brand-50 text-sm font-bold text-brand-800 [&::-webkit-details-marker]:hidden',
              label !== null && 'hidden'
            )}
          >
            <span className="group-open:hidden">{t(lang, 'day.showAll', { n: rows.length })}</span>
            <span className="hidden group-open:inline">{t(lang, 'day.showFewer')}</span>
            <ChevronDown aria-hidden="true" className="h-4 w-4 group-open:rotate-180" />
          </summary>
          {list(cut, rows.length)}
        </details>
      )}
    </>
  );
}
