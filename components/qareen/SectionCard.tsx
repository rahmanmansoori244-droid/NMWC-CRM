/**
 * Qareen (2026-12): one card of the day, drawn from the engine's blocks in the engine's order. A
 * card that is new to us looks like any other, with the grey chart icon; a block that is new to us
 * never gets here (lib/qareen/schema.ts). Its texts are printed, never read for a meaning or a number.
 *
 * The engine's `id` is any text: it is looked up with care and is never an id in the page.
 */
import {
  CalendarPlus,
  ChartColumn,
  CircleCheck,
  ClipboardPen,
  Clock,
  Info,
  Lightbulb,
  MapPin,
  PackageX,
  Sprout,
  Store,
  Target,
  TrendingUp,
  TriangleAlert,
  Trophy,
  Truck,
  RotateCcw,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { barWidths } from '@/lib/qareen/day-view';
import type { QareenLang } from '@/lib/qareen/lang';
import type { OpensOf } from '@/lib/qareen/own-shops';
import type { Block, ReadyDay, Section } from '@/lib/qareen/schema';
import { cn } from '@/lib/utils';
import { CARD, Chip, IconTile, SmallLine, Words, type Tint } from './parts';
import { ClassRow, CollectRow, ShopRow } from './rows';
import { ShopList } from './ShopList';

type Look = readonly [LucideIcon, Tint];
const LOOK: Record<string, Look> = {
  standing: [ChartColumn, 'blue'],
  board: [Trophy, 'amber'],
  yesterday: [Truck, 'emerald'],
  failedOrders: [PackageX, 'amber'],
  plan: [MapPin, 'sky'],
  extraVisits: [CalendarPlus, 'emerald'],
  newShops: [Sprout, 'emerald'],
  recover: [RotateCcw, 'violet'],
  collect: [Wallet, 'rose'],
  nearby: [Store, 'blue'],
  // The CRM's own card (lib/qareen/own-shops.ts), not one of the engine's.
  toUpdate: [ClipboardPen, 'sky'],
  coach: [Lightbulb, 'amber'],
};
const UNKNOWN: Look = [ChartColumn, 'slate'];
export const lookOf = (id: string): Look => (Object.hasOwn(LOOK, id) ? LOOK[id]! : UNKNOWN);

type Of<T extends Block['t']> = Extract<Block, { t: T }>;
const SUB_TONE = { good: 'font-bold text-emerald-700', bad: 'font-bold text-red-700' } as const;

const TEXT_TONE = {
  muted: 'text-slate-700',
  warn: 'rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 font-semibold text-amber-800',
  bad: 'font-bold text-red-700',
  good: 'font-bold text-emerald-700',
} as const;
function TextBlock({ lang, block }: { lang: QareenLang; block: Of<'text'> }) {
  const words = <Words lang={lang} text={block.text} />;
  if (block.tone === 'small') return <SmallLine>{words}</SmallLine>;
  const tone = block.tone ? TEXT_TONE[block.tone] : 'text-slate-900';
  return <p className={cn('mt-2 whitespace-pre-line text-sm', tone)}>{words}</p>;
}

/*
 * The big figures here and in Hero.tsx may break at their space when a larger text leaves no room
 * for them, never within the number (`overflow-wrap`). A <bdi> that is itself the block would take
 * the figure's direction and stand on the far side in Arabic: it goes inside one.
 */

/** The big figure of a card. Without a percentage: in a green box, with the card's icon. */
function BigFigure({ lang, block, id }: { lang: QareenLang; block: Of<'figure'>; id: string }) {
  const { value, pct, sub, subTone } = block;
  const boxed = !pct && id !== 'standing';
  const plain = boxed ? 'font-semibold text-emerald-800' : 'text-slate-700';
  const inner = (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2.5">
        <bdi className="text-3xl font-extrabold leading-tight tracking-tight [overflow-wrap:normal]">
          {value}
        </bdi>
        {pct && (
          <bdi className="whitespace-nowrap rounded-full bg-amber-100 px-2.5 py-0.5 text-sm font-extrabold text-amber-800 ring-1 ring-inset ring-amber-300">
            {pct}
          </bdi>
        )}
      </div>
      {sub && (
        <p className={cn('mt-0.5 text-xs', subTone ? SUB_TONE[subTone] : plain)}>
          <Words lang={lang} text={sub} />
        </p>
      )}
    </>
  );
  if (!boxed) return <div className="mt-2">{inner}</div>;
  const [Icon] = lookOf(id);
  return (
    <div className="mt-2 flex items-center gap-3 rounded-2xl border border-emerald-300 bg-gradient-to-br from-emerald-100 to-cyan-50 p-3">
      <span
        aria-hidden="true"
        className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-emerald-700 text-white"
      >
        <Icon className="h-6 w-6" />
      </span>
      <div className="min-w-0">{inner}</div>
    </div>
  );
}

const TILES: readonly { box: string; icon: LucideIcon; tile: string }[] = [
  { box: 'border-brand-200 bg-brand-50 text-brand-900', icon: Target, tile: 'bg-brand-600' },
  {
    box: 'border-violet-200 bg-violet-50 text-violet-900',
    icon: TrendingUp,
    tile: 'bg-violet-600',
  },
  { box: 'border-sky-200 bg-sky-50 text-sky-900', icon: ChartColumn, tile: 'bg-sky-600' },
  { box: 'border-amber-200 bg-amber-50 text-amber-900', icon: Clock, tile: 'bg-amber-700' },
];
const isTile = (b: Block | undefined): b is Of<'figure'> => b?.t === 'figure' && b.label !== null;
/** Neighbouring figures that have a label: two in a row. */
function FigureTiles({ lang, blocks }: { lang: QareenLang; blocks: Of<'figure'>[] }) {
  return (
    <div className="mt-3 grid grid-cols-2 gap-2.5">
      {blocks.map(({ label, value, pct, sub, subTone }, i) => {
        const { box, icon: Icon, tile } = TILES[i % TILES.length]!;
        return (
          <div key={i} className={cn('min-w-0 rounded-2xl border p-3', box)}>
            <div className="flex items-center gap-2 text-xs font-bold leading-tight">
              <span
                aria-hidden="true"
                className={cn(
                  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white',
                  tile
                )}
              >
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0">{label}</span>
            </div>
            <p className="mt-2 text-xl font-extrabold leading-tight [overflow-wrap:normal]">
              <bdi>{value}</bdi>
            </p>
            {pct && <bdi className="whitespace-nowrap text-xs font-bold">{pct}</bdi>}
            {sub && (
              <p className={cn('text-xs', subTone && SUB_TONE[subTone])}>
                <Words lang={lang} text={sub} />
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

const BAR_TONE = {
  good: 'from-emerald-400 to-emerald-600',
  info: 'from-blue-400 to-brand-600',
  warn: 'from-amber-300 to-amber-500',
} as const;
/** The bar fills from the start side. The figure beside it says the same in words. */
function Progress({ block }: { block: Of<'progress'> }) {
  return (
    <div aria-hidden="true" className="mt-2.5 h-3 overflow-hidden rounded-full bg-slate-200">
      <div
        className={cn(
          'h-full rounded-full bg-gradient-to-r motion-safe:animate-q-bar rtl:bg-gradient-to-l',
          BAR_TONE[block.tone]
        )}
        style={{ width: `${block.pct}%` }}
      />
    </div>
  );
}

/** Every block of a card, in order; neighbouring labelled figures share one grid. */
function blocksOf(
  lang: QareenLang,
  { id, badge, blocks }: Section,
  widths: number[] | null,
  titleId: string,
  updates: readonly string[] | null,
  opens: OpensOf | null
): ReactNode[] {
  const out: ReactNode[] = [];
  let rowsBefore = 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.t === 'text') out.push(<TextBlock key={i} lang={lang} block={b} />);
    else if (b.t === 'progress') out.push(<Progress key={i} block={b} />);
    else if (b.t === 'figure' && b.label === null) {
      out.push(<BigFigure key={i} lang={lang} block={b} id={id} />);
    } else if (b.t === 'figure') {
      const from = i;
      const tiles = [b];
      let next = blocks[i + 1];
      while (isTile(next)) {
        tiles.push(next);
        i += 1;
        next = blocks[i + 1];
      }
      out.push(<FigureTiles key={from} lang={lang} blocks={tiles} />);
    } else {
      const { items, showFirst } = b;
      const first = rowsBefore;
      rowsBefore += items.length;
      const rows = items.map((item, k) => {
        if (id === 'board') {
          return <ClassRow key={k} lang={lang} item={item} width={widths?.[first + k] ?? null} />;
        }
        if (id === 'collect' && item.amount) {
          return <CollectRow key={k} lang={lang} item={item} opens={opens?.[first + k]} />;
        }
        return (
          <ShopRow
            key={k}
            lang={lang}
            sectionId={id}
            item={item}
            place={k + 1}
            nameId={`${titleId}-${first + k}`}
            update={updates?.[first + k]}
            opens={opens?.[first + k]}
          />
        );
      });
      const plan = id === 'plan' ? { items, all: badge, titleId } : null;
      out.push(<ShopList key={i} lang={lang} rows={rows} showFirst={showFirst} plan={plan} />);
    }
  }
  return out;
}

export function SectionCard({
  lang,
  section,
  index,
  boardBars = null,
  updates = null,
  opens = null,
  top,
  bottom,
}: {
  lang: QareenLang;
  section: Section;
  /** Its place in the engine's order: the chips and the links lead to `q-s<index>`. */
  index: number;
  /** Bare percentages for the class list's thin bars (lib/qareen/schema.ts). */
  boardBars?: ReadyDay['boardBars'];
  /** The CRM's own card: for each row of its list, the customer whose form "Update" opens. */
  updates?: readonly string[] | null;
  /** For each row of its lists: the customer whom its name opens, or null. */
  opens?: OpensOf | null;
  /** Above and under the engine's blocks: the location card's own lines and button. */
  top?: ReactNode;
  bottom?: ReactNode;
}) {
  const { id, title, badge, tone } = section;
  const [Icon, tint] = lookOf(id);
  const titleId = `q-s${index}-t`;
  const widths = id === 'board' ? barWidths(section, boardBars) : null;
  return (
    <section
      id={`q-s${index}`}
      tabIndex={-1}
      className={cn(CARD, tone === 'warn' && '!border-amber-300 ring-1 ring-amber-300')}
    >
      <div className="mb-1 flex items-center gap-2.5">
        <IconTile icon={Icon} tint={tint} />
        <h2 id={titleId} className="min-w-0 flex-1 text-base font-extrabold leading-tight">
          {title}
        </h2>
        {badge && <Chip chip={badge} />}
      </div>
      {top}
      {blocksOf(lang, section, widths, titleId, updates, opens)}
      {bottom}
    </section>
  );
}

const BANNER = {
  ok: [CircleCheck, 'border-emerald-200 bg-emerald-50 text-emerald-800'],
  behind: [TriangleAlert, 'border-amber-200 bg-amber-50 text-amber-800'],
  stale: [TriangleAlert, 'border-red-200 bg-red-50 text-red-800'],
  unknown: [Info, 'border-slate-200 bg-slate-50 text-slate-700'],
} as const;

/** How fresh the figures are. */
export function DataBanner({ lang, banner }: { lang: QareenLang; banner: ReadyDay['banner'] }) {
  if (!banner) return null;
  const { tone, title, lines, dates } = banner;
  const [Icon, colours] = BANNER[tone];
  return (
    <div
      className={cn(
        'mx-3 mt-3 flex items-start gap-2.5 rounded-2xl border px-3 py-2.5 text-xs',
        colours
      )}
    >
      <Icon aria-hidden="true" className="mt-px h-5 w-5 shrink-0" />
      <div className="min-w-0">
        <p className="text-sm font-bold">{title}</p>
        {[...lines, ...(dates ? [dates] : [])].map((line, i) => (
          <p key={i} className="whitespace-pre-line">
            <Words lang={lang} text={line} />
          </p>
        ))}
      </div>
    </div>
  );
}
