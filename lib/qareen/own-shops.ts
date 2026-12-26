/**
 * Qareen (2026-12): the CRM's own card on a page of the engine's, "customer data to update", drawn
 * like the engine's cards; and which of its rows are his customers here, whose names open them. PURE.
 * The reading is done before, in lib/his-shops.ts.
 *
 * To the phone go his own customers' ids, names and codes, and what their records lack. The codes
 * that the engine sent beside its cards stop at the server.
 */
import type { EngineShop } from '@/lib/engine-shop-code';
import type { Gap, HisShop } from '@/lib/shop-gaps';
import { t } from './i18n';
import type { QareenLang } from './lang';
import type { Chip, Item, NearbyAnswer, Section } from './schema';

type OwnRow = {
  customerId: string;
  shopId: string;
  code: string;
  name: string;
  gaps: Gap[];
  /** From where he stands, for a shop with a pin of its own. */
  distanceM: number | null;
  /** The name of its area, in the language he asked in, for a shop without one. */
  area: string | null;
};
/** `missing`: how many of the shops named lack something, more than `rows` can hold. */
export type OwnCard = { near: boolean; missing: number; rows: OwnRow[] };

/** Rows on the card, and rows that travel: when he has sent one, the next takes its place. */
const MOST_ROWS = 5;
const MOST_SENT = 10;
/** Chips on a row; then one that says how many more. */
const MOST_CHIPS = 3;

/** A shop that the engine named: of today's plan, or near him. */
type Named = EngineShop & { distanceM?: number | null; area?: string | null; skip?: boolean };
/** What the CRM has of each shop asked for, in the same order; null: no answer. */
type Found = readonly (HisShop | null)[] | null;

const rowsOf = ({ blocks }: Section): Item[] =>
  blocks.flatMap((b) => (b.t === 'list' ? b.items : []));

/** What to look up for a day: the shops of his plan, then the customer of each row that names one. */
export function askedOf(plan: readonly EngineShop[], sections: readonly Section[]): EngineShop[] {
  const ofRows = sections
    .flatMap(rowsOf)
    .flatMap(({ customerNo }) => (customerNo ? [{ customerNo, branchCode: null }] : []));
  return [...plan, ...ofRows];
}

/** For each row of a section's lists, the customer that its name opens; null: it opens nothing. */
export type OpensOf = readonly (string | null)[];
/** The same for a whole day, from the answer to `askedOf`. Null: no name opens anything. */
export function opensOf(
  plan: readonly EngineShop[],
  sections: readonly Section[],
  found: Found
): OpensOf[] | null {
  if (!found) return null;
  let at = plan.length;
  return sections.map((section) =>
    rowsOf(section).map(({ customerNo }) => (customerNo ? (found[at++]?.customerId ?? null) : null))
  );
}

/**
 * The shops named whose records lack something, in the engine's order; null: none. In today's plan
 * those without a location come first; near him the nearest does, whatever it lacks.
 */
export function ownCard(near: boolean, shops: readonly Named[], found: Found): OwnCard | null {
  const listed = new Set<string>();
  const rows = shops.flatMap(({ distanceM = null, area = null, skip = false }, i): OwnRow[] => {
    const his = found?.[i];
    if (!his?.shop || skip) return [];
    const { id: shopId, code, name, gaps, waiting } = his.shop;
    // The ERP can have one shop under two codes ("A1 B" and "A1B"): it is one shop, and one row.
    if (waiting || gaps.length === 0 || listed.has(shopId)) return [];
    listed.add(shopId);
    return [{ customerId: his.customerId, shopId, code, name, gaps, distanceM, area }];
  });
  if (rows.length === 0) return null;
  const placed = (r: OwnRow) => (r.gaps.includes('location') ? 0 : 1);
  if (!near) rows.sort((a, b) => placed(a) - placed(b));
  return { near, missing: rows.length, rows: rows.slice(0, MOST_SENT) };
}

/** "350 m away", as the engine writes a distance. */
function placeOf(lang: QareenLang, { distanceM: m, area }: OwnRow): string | null {
  if (m === null) return area && t(lang, 'update.inArea', { area });
  if (m >= 950) return t(lang, 'update.awayKm', { km: (m / 1000).toFixed(1) });
  return t(lang, 'update.away', { m: Math.max(10, Math.round(m / 10) * 10) });
}

function chipsOf(lang: QareenLang, gaps: Gap[]): Chip[] {
  // One more fits as well as "+1" does.
  const cut = gaps.length > MOST_CHIPS + 1 ? MOST_CHIPS : gaps.length;
  const labels = gaps.slice(0, cut).map((gap) => t(lang, `gap.${gap}`));
  if (cut < gaps.length) labels.push(t(lang, 'gap.more', { n: gaps.length - cut }));
  return labels.map((label) => ({ label, tone: 'warn' }));
}

/** What he has done in this tab since the page came, which the page cannot show. */
export type SinceLoad = {
  /** An update of this customer went off: it waits for approval now. */
  sent: (customerId: string) => boolean;
  /** A photo is on the record at once, without an approval. The slot as the update form calls it. */
  gotPhoto: (slot: string) => boolean;
};
function stillOpen(r: OwnRow, { sent, gotPhoto }: SinceLoad): OwnRow[] {
  if (sent(r.customerId)) return [];
  const slots: Partial<Record<Gap, string>> = {
    shopPhoto: `shop:${r.shopId}`,
    signboard: `signboard:${r.shopId}`,
    crCopy: `cr:${r.customerId}`,
  };
  const gaps = r.gaps.filter((gap) => {
    const slot = slots[gap];
    return slot === undefined || !gotPhoto(slot);
  });
  return gaps.length === 0 ? [] : [{ ...r, gaps }];
}

/**
 * The card as the screens draw one, without what he has done meanwhile. `updates`: for each of its
 * rows, the customer whose form "Update" opens.
 */
export function drawn(
  lang: QareenLang,
  { near, missing, rows }: OwnCard,
  since: SinceLoad
): { section: Section; updates: string[] } | null {
  const open = rows.flatMap((r) => stillOpen(r, since));
  const left = open.slice(0, MOST_ROWS);
  if (left.length === 0) return null;
  const items = left.map((r): Item => {
    const place = placeOf(lang, r);
    return {
      name: r.name,
      sub: [place ? `${r.code} · ${place}` : r.code],
      amount: null,
      chips: chipsOf(lang, r.gaps),
      tone: null,
      mapsUrl: null,
      customerNo: null,
    };
  });
  const blocks: Section['blocks'] = [
    { t: 'list', items, showFirst: null },
    { t: 'text', text: t(lang, 'update.how'), tone: 'small' },
  ];
  // Near him the engine's list is cut: how many there are is not known, and not said.
  if (!near) {
    const n = missing - (rows.length - open.length);
    blocks.unshift({ t: 'text', text: t(lang, 'update.count', { n }), tone: 'muted' });
  }
  const title = t(lang, near ? 'update.nearTitle' : 'update.planTitle');
  return {
    section: { id: 'toUpdate', title, badge: null, tone: null, blocks },
    updates: left.map((r) => r.customerId),
  };
}

/** The answer about where he is, as his phone gets it: the engine's list, and the CRM's own card. */
type Listed = Extract<NearbyAnswer, { yourShops: unknown }>;
export type NearbyForHim =
  Exclude<NearbyAnswer, Listed> | (Omit<Listed, 'yourShops'> & { toUpdate: OwnCard | null });
