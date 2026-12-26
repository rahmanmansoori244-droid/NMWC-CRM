// @vitest-environment node
/**
 * Qareen (2026-12): what the day's page takes from the engine's answer for its layout
 * (lib/qareen/day-view.ts): the lines of the top card, the count on a jump chip, the widths of the
 * class list's bars, the plan's coloured line and filter buttons.
 *
 * The rule behind each: the CRM counts shops under the engine's own labels and sets widths. It
 * says nothing of its own, so a line is never dressed as something the engine did not say, and
 * where the numbers do not fit the rows there is no bar rather than a wrong one.
 *
 * Every shop, person, label and figure here is made up.
 */
import { describe, expect, it } from 'vitest';
import { barWidths, chipCount, heroOf, matches, planFilters, waitsForMore } from '@/lib/qareen/day-view';
import type { Block, Chip, DayAnswer, Item, QareenResult, ReadyDay, Section } from '@/lib/qareen/schema';

const text = (words: string, tone: Extract<Block, { t: 'text' }>['tone'] = null): Block => ({ t: 'text', text: words, tone });
const figure = (value: string, more: { label?: string; pct?: string } = {}): Block => ({
  t: 'figure',
  value,
  pct: more.pct ?? null,
  label: more.label ?? null,
  sub: null,
  subTone: null,
});
const progress = (pct: number): Block => ({ t: 'progress', pct, tone: 'info' });
const shop = (name: string, ...chips: Chip[]): Item => ({
  name,
  sub: [],
  amount: null,
  chips,
  tone: null,
  mapsUrl: null,
  customerNo: null,
});
const shops = (n: number): Item[] => Array.from({ length: n }, (_, i) => shop(`Fixture Shop ${i + 1}`));
const list = (items: Item[]): Block => ({ t: 'list', items, showFirst: null });
const BADGE: Chip = { label: 'ten shops', tone: 'info' };
const section = (id: string, blocks: Block[], badge: Chip | null = null): Section => ({
  id,
  title: `Title of ${id}`,
  badge,
  tone: null,
  blocks,
});

describe('the top card', () => {
  /** "Where I stand", as the engine sends it on an ordinary day. */
  const STANDING = [
    figure('OMR 1,250', { pct: '50%' }),
    text('out of OMR 2,500', 'muted'),
    progress(50),
    text('A good week so far', 'good'),
    text('OMR 1,250 left', 'muted'),
    figure('OMR 125', { label: 'Per day' }),
  ];
  const hero = (...blocks: Block[]) => heroOf([section('standing', blocks)]);

  it('takes the big figure, the ring, the line under it and what is left; and knows where that card stands', () => {
    const day = [section('yesterday', []), section('standing', STANDING), section('plan', [])];
    expect(heroOf(day)).toEqual({
      index: 1,
      title: 'Title of standing',
      figure: STANDING[0],
      pct: 50,
      line: 'out of OMR 2,500',
      // The good line between them is not the next one down.
      pill: 'OMR 1,250 left',
    });
  });

  it('a day without that card has no top card of figures', () => {
    expect(heroOf([])).toBeNull();
    expect(heroOf([section('plan', STANDING), section('Standing', STANDING)])).toBeNull();
  });

  it('nothing reached yet is a ring at nothing, not a missing ring', () => {
    expect(hero(figure('OMR 0'), progress(0))).toMatchObject({ pct: 0 });
    expect(hero(figure('OMR 0'))).toMatchObject({ pct: null });
  });

  it('a figure with a label is one of the small ones, never the big one', () => {
    const small = figure('OMR 125', { label: 'Per day' });
    const big = figure('OMR 1,250');
    expect(hero(small, text('good days', 'muted'), big, text('out of OMR 2,500', 'muted'))).toMatchObject({
      figure: big,
      line: 'out of OMR 2,500',
      pill: null,
    });
    expect(hero(small, text('good days', 'muted'), progress(50))).toMatchObject({ figure: null, line: null, pill: null, pct: 50 });
  });

  it('without the big figure no line of that card is lifted out of it', () => {
    const early = [text('counted from tomorrow on', 'muted'), figure('OMR 125', { label: 'Per day' })];
    expect(hero(...early)).toMatchObject({ figure: null, line: null, pill: null });
  });

  it('once the target is reached no figure follows, and nothing is dressed as "left to go"', () => {
    // The engine leaves its "left" line out then, and the next muted one compares with last month.
    const reached = [figure('OMR 2,600'), text('out of OMR 2,500', 'muted'), text('Reached', 'good'), text('last month OMR 2,400', 'muted')];
    expect(hero(...reached)).toMatchObject({ line: 'out of OMR 2,500', pill: null });
    // With a figure after them the same second line is what is left.
    expect(hero(...reached, figure('OMR 125', { label: 'Per day' }))).toMatchObject({ pill: 'last month OMR 2,400' });
  });

  it('a good, a warning or a plain line is taken for neither of the two', () => {
    const next = figure('OMR 125', { label: 'Per day' });
    for (const tone of ['good', 'warn', 'bad', 'small', null] as const) {
      const only = hero(figure('OMR 1,250'), text('a line', tone), text('out of OMR 2,500', 'muted'), text('another', tone), next);
      expect(only, String(tone)).toMatchObject({ line: 'out of OMR 2,500', pill: null });
    }
  });

  it('what stands before the figure or after the next one belongs elsewhere', () => {
    const blocks = [text('before', 'muted'), figure('OMR 1,250'), text('out of OMR 2,500', 'muted'), figure('OMR 125', { label: 'Per day' }), text('after', 'muted')];
    expect(hero(...blocks)).toMatchObject({ line: 'out of OMR 2,500', pill: null });
  });
});

describe('the count on a jump chip', () => {
  it('is the length of the list, where the engine sends a badge and one list', () => {
    expect(chipCount(section('plan', [text('Today'), list(shops(12))], BADGE))).toBe(12);
    expect(chipCount(section('plan', [list([])], BADGE))).toBe(0);
  });

  it('is left out without a badge, and where a count would be of one part only', () => {
    expect(chipCount(section('plan', [list(shops(12))]))).toBeNull();
    expect(chipCount(section('board', [list(shops(10)), list(shops(3))], BADGE))).toBeNull();
    expect(chipCount(section('standing', [figure('OMR 1,250')], BADGE))).toBeNull();
  });
});

describe('the bars of the class list', () => {
  const PCTS = [96, 88, 81, 77, 70, 64, 60, 52, 47, 41, 33, 20, 12];
  const longClass = section('board', [list(shops(10)), text('and further down', 'muted'), list(shops(3))]);

  it('one for each row over all its lists, in order: a long class comes in two', () => {
    expect(barWidths(longClass, PCTS)).toEqual(PCTS);
  });

  it('none at all when the numbers do not fit the rows, or none came', () => {
    expect(barWidths(longClass, PCTS.slice(1))).toBeNull();
    expect(barWidths(longClass, [...PCTS, 5])).toBeNull();
    expect(barWidths(longClass, null)).toBeNull();
    expect(barWidths(section('board', [text('Not yet')]), [])).toBeNull();
  });

  it('stay inside their row: more than all is full, less than nothing is empty', () => {
    expect(barWidths(section('board', [list(shops(4))]), [131, 100, 0.5, -4])).toEqual([100, 100, 0.5, 0]);
  });
});

describe('the plan’s coloured line and filter buttons', () => {
  const WAITING: Chip = { label: 'waiting', tone: 'warn' };
  const SEEN: Chip = { label: 'seen', tone: 'good' };
  const OFFICE: Chip = { label: 'ask the office', tone: 'neutral' };
  const seven = [
    shop('One', WAITING),
    shop('Two', OFFICE, SEEN),
    shop('Three', WAITING),
    shop('Four'),
    shop('Five', SEEN),
    shop('Six', OFFICE, WAITING),
    shop('Seven', WAITING),
  ];

  it('from seven shops and two labels on: a share for each last label, a button for each label', () => {
    expect(planFilters(seven)).toEqual({
      // In the order in which they first come as a shop's last label; the shop without one is the rest.
      shares: [
        { tone: 'warn', count: 4 },
        { tone: 'good', count: 2 },
      ],
      rest: 1,
      labels: [
        { label: 'waiting', tone: 'warn', count: 4 },
        { label: 'ask the office', tone: 'neutral', count: 2 },
        { label: 'seen', tone: 'good', count: 2 },
      ],
    });
  });

  it('the shares are all the shops together', () => {
    const { shares, rest } = planFilters(seven)!;
    expect(shares.reduce((n, s) => n + s.count, rest)).toBe(seven.length);
  });

  it('six shops, or one label, or none, need no filter', () => {
    expect(planFilters(seven.slice(0, 6))).toBeNull();
    expect(planFilters(Array.from({ length: 9 }, () => shop('Same', WAITING)))).toBeNull();
    expect(planFilters(shops(9))).toBeNull();
    expect(planFilters([])).toBeNull();
  });

  it('a label written twice on one shop counts that shop once', () => {
    const items = [...seven.slice(1), shop('Eight', WAITING, WAITING)];
    expect(planFilters(items)!.labels.find((l) => l.label === 'waiting')).toEqual({ label: 'waiting', tone: 'warn', count: 4 });
  });

  it('a label may be any text, also one that every object has as a name', () => {
    const names = ['constructor', '__proto__', 'toString', ''];
    const items = [...names, ...names].map((label) => shop('Odd', { label, tone: 'info' }));
    expect(planFilters(items)!.labels).toEqual(names.map((label) => ({ label, tone: 'info', count: 2 })));
  });

  it('while a button is on, the shops that carry its label are shown, wherever it stands on them; without one, all', () => {
    const shown = (label: string | null) => seven.filter((i) => matches(i, label)).map((i) => i.name);
    expect(shown('ask the office')).toEqual(['Two', 'Six']);
    expect(shown('waiting')).toEqual(['One', 'Three', 'Six', 'Seven']);
    expect(shown('Waiting')).toEqual([]);
    expect(shown(null)).toHaveLength(7);
    // The number on a button is the number of shops it shows.
    for (const { label, count } of planFilters(seven)!.labels) expect(shown(label), label).toHaveLength(count);
  });
});

describe('does the page on the screen wait for a better one? (asked again a minute later, at a return)', () => {
  const ready = (tone: 'ok' | 'behind' | 'stale' | 'unknown' | null): QareenResult<DayAnswer> => ({
    state: 'answered',
    body: {
      status: 'ready',
      banner: tone && { tone, title: 'A title', lines: [], dates: null },
    } as unknown as ReadyDay,
  });
  it.each([
    ['his day, on complete data', ready('ok'), false],
    ['his day without a line on the data', ready(null), false],
    ['his day, made before the sales had arrived: it is made anew once they do', ready('stale'), true],
    ['his day, and nobody knows how fresh it is', ready('unknown'), true],
    ['van sales a day late, as on most mornings', ready('behind'), false],
    ['"not ready yet"', { state: 'answered', body: { status: 'not_ready' } } as unknown as QareenResult<DayAnswer>, true],
    ['the engine cannot be reached', { state: 'unreachable' } as unknown as QareenResult<DayAnswer>, true],
  ])('%s', (_, answer, waits) => {
    expect(waitsForMore(answer)).toBe(waits);
  });
});
