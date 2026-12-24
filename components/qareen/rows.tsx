/**
 * Qareen (2026-12): the three kinds of row in a card's list: a shop, a salesman of the class, a
 * shop that owes. A row opens nothing; the one link in it is "Open in Maps", when the engine sent
 * a real Google Maps address (lib/contact-links.ts checks it).
 */
import { Clock, Map as MapIcon, RotateCcw, Store, TriangleAlert, Wallet } from 'lucide-react';
import type { ReactNode } from 'react';
import { foreignMapsHref } from '@/lib/contact-links';
import { t } from '@/lib/qareen/i18n';
import type { QareenLang } from '@/lib/qareen/lang';
import type { Chip as ChipData, Item } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { Chip, Words, tintOf } from './parts';

const EDGE: Record<ChipData['tone'], string> = {
  good: 'border-s-emerald-500',
  warn: 'border-s-amber-500',
  info: 'border-s-sky-500',
  neutral: 'border-s-slate-400',
  bad: 'border-s-red-600',
};
const ROW = 'flex gap-2.5 rounded-xl border border-s-4 border-slate-200';

/** What stands before a shop, and the colour of its edge: red, the card's, or its last chip's. */
function leadOf(sectionId: string, item: Item, place: number): { lead: ReactNode; edge: string } {
  const [what, tint, edge] =
    sectionId === 'recover'
      ? [<RotateCcw key="i" className="h-4 w-4" />, 'violet' as const, 'border-s-violet-500']
      : sectionId === 'nearby'
        ? [<Store key="i" className="h-4 w-4" />, 'blue' as const, EDGE.info]
        : [place, 'slate' as const, EDGE[item.chips.at(-1)?.tone ?? 'neutral']];
  const lead = (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-extrabold',
        tintOf(tint)
      )}
    >
      {what}
    </span>
  );
  return { lead, edge: item.tone === 'bad' ? EDGE.bad : edge };
}

function Chips({ chips }: { chips: ChipData[] }) {
  if (chips.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {chips.map((c, i) => (
        <Chip key={i} chip={c} />
      ))}
    </div>
  );
}

export function ShopRow({
  lang,
  sectionId,
  item,
  place,
}: {
  lang: QareenLang;
  sectionId: string;
  item: Item;
  place: number;
}) {
  const bad = item.tone === 'bad';
  const { lead, edge } = leadOf(sectionId, item, place);
  const maps = foreignMapsHref(item.mapsUrl);
  return (
    <div className={cn(ROW, 'items-start px-3 py-2.5', bad ? 'bg-red-50' : 'bg-white', edge)}>
      {lead}
      <div className="min-w-0 flex-1">
        {item.name !== '' && (
          <p className={cn('text-sm font-bold leading-snug', bad && 'text-red-700')}>
            <bdi>{item.name}</bdi>
          </p>
        )}
        {item.sub.map((line, i) => (
          <p
            key={i}
            className={
              // In the plan the first line is the shop; what follows is its suggested order.
              sectionId === 'plan' && i > 0
                ? 'mt-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1.5 text-xs leading-normal text-sky-900'
                : 'mt-0.5 text-xs text-slate-600'
            }
          >
            <Words lang={lang} text={line} />
          </p>
        ))}
        <Chips chips={item.chips} />
        {maps && (
          // No shop name in the link's own name: error reports keep a tapped element's label.
          <a
            href={maps}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-brand-200 bg-brand-50 px-3 text-sm font-bold text-brand-800"
          >
            <MapIcon aria-hidden="true" className="h-4 w-4" />
            {t(lang, 'nearby.openMaps')}
          </a>
        )}
      </div>
      {item.amount && (
        <bdi
          className={cn('shrink-0 whitespace-nowrap text-sm font-extrabold', bad && 'text-red-700')}
        >
          {item.amount}
        </bdi>
      )}
    </div>
  );
}

/** A colleague, not a customer. Only the row with the engine's own "you" chip is tinted. */
export function ClassRow({
  lang,
  item,
  width,
}: {
  lang: QareenLang;
  item: Item;
  /** 0 to 100; null: no bar. The printed percentage is the engine's `amount`. */
  width: number | null;
}) {
  const his = item.chips.length > 0;
  return (
    <div
      className={cn(
        ROW,
        'items-center px-3 py-2',
        his ? 'border-amber-200 border-s-amber-500 bg-amber-50' : 'border-s-slate-400 bg-white'
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-bold leading-snug">
          <bdi>{item.name}</bdi>
          {item.chips.map((c, i) => (
            <Chip key={i} chip={c} />
          ))}
        </p>
        {item.sub.map((line, i) => (
          <p key={i} className="mt-0.5 text-xs text-slate-600">
            <Words lang={lang} text={line} />
          </p>
        ))}
        {width !== null && (
          <div
            aria-hidden="true"
            className={cn(
              'mt-1.5 h-[5px] overflow-hidden rounded-full',
              his ? 'bg-amber-100' : 'bg-slate-100'
            )}
          >
            <div
              className={cn(
                'h-full rounded-full motion-safe:animate-q-bar',
                his ? 'bg-amber-600' : 'bg-brand-500'
              )}
              style={{ width: `${width}%` }}
            />
          </div>
        )}
      </div>
      {item.amount && (
        <bdi className="shrink-0 whitespace-nowrap text-base font-extrabold">
          <Words lang={lang} text={item.amount} />
        </bdi>
      )}
    </div>
  );
}

/** A shop that owes: the amount large and red. A returned cheque has the red edge and the sign. */
export function CollectRow({ lang, item }: { lang: QareenLang; item: Item }) {
  const bad = item.tone === 'bad';
  const Icon = bad ? TriangleAlert : Wallet;
  return (
    <div
      className={cn(
        'rounded-2xl border p-3',
        bad
          ? 'border-s-[5px] border-red-300 border-s-red-600 bg-red-50'
          : 'border-red-200 bg-gradient-to-br from-white to-rose-50'
      )}
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
            bad ? 'bg-red-600 text-white' : tintOf('rose')
          )}
        >
          <Icon className="h-5 w-5" />
        </span>
        <p className={cn('min-w-0 flex-1 text-sm font-bold leading-snug', bad && 'text-red-800')}>
          <bdi>{item.name}</bdi>
        </p>
        <bdi className="shrink-0 whitespace-nowrap text-xl font-extrabold text-red-700">
          {item.amount}
        </bdi>
      </div>
      {item.sub.map((line, i) => (
        <p key={i} className="mt-2 flex items-start gap-1.5 text-xs text-slate-700">
          <Clock aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0 text-rose-600" />
          <span className="min-w-0">
            <Words lang={lang} text={line} />
          </span>
        </p>
      ))}
      <Chips chips={item.chips} />
    </div>
  );
}
