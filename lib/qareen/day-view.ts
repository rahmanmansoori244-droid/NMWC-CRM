/**
 * Qareen (2026-12): what the day's page takes from the engine's answer for its LAYOUT: which lines
 * stand in the top card, how wide a bar is, how many shops carry a label. No sentence and no
 * figure is made here, and no text of the engine is read for a number.
 */
import type { Block, Chip, DayAnswer, Item, QareenResult, Section } from './schema';

/**
 * Does the page on the screen wait for a better one? There is no day yet; or it was made before
 * the sales of his last day had come ('stale'): the engine makes such a page anew once they arrive,
 * so it is asked for again at a return, not only after hours (go-live rehearsal, 2026-12-26).
 * 'behind' (van sales a day late) is an ordinary morning, and no better page comes that day.
 */
export const waitsForMore = (answer: QareenResult<DayAnswer>): boolean =>
  answer.state !== 'answered' ||
  answer.body.status !== 'ready' ||
  answer.body.banner?.tone === 'stale' ||
  answer.body.banner?.tone === 'unknown';

type Figure = Extract<Block, { t: 'figure' }>;
export type HeroCard = {
  /** Where "Where I stand" is among the sections: the card leads there. */
  index: number;
  title: string;
  figure: Figure | null;
  /** 0 to 100, for the ring. Null: no ring. */
  pct: number | null;
  /** "of … target", and "… to go" for the pill. */
  line: string | null;
  pill: string | null;
};

/**
 * The top card. Its lines are the first two MUTED texts between the big figure and the next
 * figure: a good or a warning line is never dressed as "to go", and when the target is reached
 * the engine leaves "to go" out (then no figure follows, and there is no pill).
 */
export function heroOf(sections: Section[]): HeroCard | null {
  const index = sections.findIndex((s) => s.id === 'standing');
  const standing = sections[index];
  if (!standing) return null;
  const { blocks, title } = standing;
  const at = blocks.findIndex((b) => b.t === 'figure' && b.label === null);
  const figure = (blocks[at] as Figure | undefined) ?? null;
  const progress = blocks.find((b) => b.t === 'progress');
  const lines: string[] = [];
  let figureFollows = false;
  for (const b of figure ? blocks.slice(at + 1) : []) {
    if (b.t === 'figure') {
      figureFollows = true;
      break;
    }
    if (b.t === 'text' && b.tone === 'muted') lines.push(b.text);
  }
  return {
    index,
    title,
    figure,
    pct: progress ? progress.pct : null,
    line: lines[0] ?? null,
    pill: figureFollows ? (lines[1] ?? null) : null,
  };
}

const listsOf = (s: Section) => s.blocks.filter((b) => b.t === 'list');

/** The count on a jump chip: only where the engine sends a badge, and for one whole list. */
export function chipCount(s: Section): number | null {
  const lists = listsOf(s);
  return s.badge !== null && lists.length === 1 ? lists[0]!.items.length : null;
}

/**
 * Widths of the class list's bars, one per row over ALL its lists (a long class comes in two).
 * No bars at all when the numbers do not fit the rows.
 */
export function barWidths(board: Section, bars: number[] | null): number[] | null {
  const rows = listsOf(board).reduce((n, l) => n + l.items.length, 0);
  if (bars === null || rows === 0 || bars.length !== rows) return null;
  return bars.map((pct) => Math.max(0, Math.min(100, pct)));
}

export type PlanFilters = {
  /** The coloured line: shops by their LAST chip, in the list's order. */
  shares: { tone: Chip['tone']; count: number }[];
  /** Shops without a chip: the grey rest of the line. */
  rest: number;
  /** One button per label, with the number of shops that carry it. */
  labels: { label: string; tone: Chip['tone']; count: number }[];
};

/** From this many shops on, and with more than one label, the plan gets its filters. */
const FILTERS_FROM = 7;

type Counted = PlanFilters['labels'];
/** A list, not an object with the labels as its keys: a label is any text of the engine's. */
function add(to: Counted, { label, tone }: Chip): void {
  const seen = to.find((c) => c.label === label);
  if (seen) seen.count += 1;
  else to.push({ label, tone, count: 1 });
}

/** The plan's coloured line and filter buttons, as in the owner's picture (2026-12-22). */
export function planFilters(items: Item[]): PlanFilters | null {
  const labels: Counted = [];
  const lasts: Counted = [];
  let rest = 0;
  for (const { chips } of items) {
    // A shop counts once for a label, even if the engine wrote it twice.
    for (const c of chips.filter((x, i) => chips.findIndex((y) => y.label === x.label) === i)) {
      add(labels, c);
    }
    const last = chips.at(-1);
    if (last) add(lasts, last);
    else rest += 1;
  }
  if (items.length < FILTERS_FROM || labels.length < 2) return null;
  return { shares: lasts.map(({ tone, count }) => ({ tone, count })), rest, labels };
}

/** Is this shop shown while a filter is on? `null`: no filter. */
export const matches = (item: Item, label: string | null): boolean =>
  label === null || item.chips.some((c) => c.label === label);
