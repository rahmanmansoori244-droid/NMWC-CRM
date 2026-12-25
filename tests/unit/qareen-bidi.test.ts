// @vitest-environment node
/**
 * Qareen (2026-12): which pieces of an engine sentence keep their own order (lib/qareen/bidi.ts).
 * In an Arabic sentence "31-60" is otherwise drawn backwards and "4 Crates 1L" falls apart; and an
 * amount must not break across two lines, in either language. The sentence is the engine's own: not
 * one letter of it may change on the way to the screen, and no figure may be torn over two pieces:
 * "OMR 1,912" would then be read as another amount.
 *
 * Every sentence, shop and product here is made up.
 */
import { describe, expect, it } from 'vitest';
import { runs } from '@/lib/qareen/bidi';
import { fastestMs, seededRandom, seededStrings } from '../support/seeded-strings';

type Lang = 'en' | 'ar';
/** The pieces that do not simply flow with the sentence, each with what is done to it. */
const kept = (text: string, lang: Lang, names?: readonly string[]) =>
  runs(text, lang, names).filter((r) => r.kind !== 'plain').map((r) => `${r.kind}: ${r.text}`);

describe('the pieces put together are the sentence, letter for letter', () => {
  const NAMES = ['Blue Door Shop', 'Blue Door', 'Tom & Co. (Corner)', 'متجر الباب الأزرق'];
  const joined = (text: string, lang: Lang, names?: readonly string[]) =>
    runs(text, lang, names).map((r) => r.text).join('');

  it.each([
    [''],
    [' '],
    ['OMR 2,750'],
    ['OMR'],
    ['Blue Door Shop: nothing for 15 days.'],
    ['Often: 4 Crates 1L, 2 Trays 200ml · maybe: Tea 330ml\nZZ4401-B7 · 64% · 31-60 days'],
    ['متجر الباب الأزرق عليه OMR 64 منذ 31-60 يومًا، 64%'],
    ['غالبًا: 4 Crates 1L، 12 Blue Cups 0.5L · ربما: Tea 200ml'],
    ['  two  spaces , a dash - and a star * and $& and \\n '],
    ['✓ 😀 Tom & Co. (Corner)'],
  ])('%j', (text) => {
    for (const lang of ['en', 'ar'] as const) {
      expect(joined(text, lang), lang).toBe(text);
      expect(joined(text, lang, NAMES), `${lang}, with names`).toBe(text);
    }
  });

  it('and of 4,000 sentences put together at random', () => {
    const pieces = [
      ...['OMR ', 'OMR', '2,750', '.5', '7', '64%', '%', '31-60', '-', 'ZZ4401', '-B7', 'Tea', "Tom's", 'a'],
      ...[' ', ' ', '\n', ',', '،', '·', ':', '(', ')', '[', '*', '+', '$&', '\\', '/', '✓', '😀', ...NAMES, 'يوم'],
    ];
    const texts = seededStrings(20261223, 2_000, pieces, 14);
    for (const text of texts) {
      for (const lang of ['en', 'ar'] as const) {
        const out = runs(text, lang, NAMES);
        expect(out.map((r) => r.text).join('')).toBe(text);
        expect(out.filter((r) => r.text === '')).toEqual([]);
        expect(out.filter((r) => r.kind === 'name' && !NAMES.includes(r.text))).toEqual([]);
        // In Arabic no Latin word is left to be turned round.
        if (lang === 'ar') expect(out.filter((r) => r.kind === 'plain' && /[A-Za-z]{2}/.test(r.text))).toEqual([]);
      }
    }
  });

  it('and in 6,000 made-up sentences of figures, names and signs no figure lies over two pieces', () => {
    const figures = ['OMR 1,912', 'OMR64', 'OMR 12.500', '2%', '99.5%', '1,240', '7', '31-60', '24-7', '1.5-2.5', '31-60%'];
    const goods = ['0.5L', '1.5L', '200ml', '12 Cups', 'ZZ-4401', 'ZZ4401-B7'];
    const names = ['Blue Door Shop', 'Corner Step', 'CLASS Z', 'Tea', "Tom's", 'متجر الباب', 'مركز 2000 التجاري', 'يومًا', 'منذ'];
    const signs = [' ', ' ', ' ', ' - ', ' / ', ' (', ') ', ', ', '، ', ': ', ' · ', ' — ', '\n', '. '];
    const random = seededRandom(20261224);
    const one = (of: readonly string[]) => of[Math.floor(random() * of.length)]!;
    const words = [...figures, ...figures, ...goods, ...names];
    const torn: string[] = [];
    let looked = 0;
    for (let i = 0; i < 6_000; i++) {
      const text = Array.from({ length: 1 + Math.floor(random() * 6) }, () => one(words) + one(signs)).join('');
      for (const lang of ['en', 'ar'] as const) {
        const out = runs(text, lang);
        expect(out.map((r) => r.text).join('')).toBe(text);
        /** Where one piece ends and the next begins. */
        const cuts = new Set<number>();
        out.reduce((at, r) => (cuts.add(at + r.text.length), at + r.text.length), 0);
        for (const m of text.matchAll(/(?:OMR\s?)?\d+(?:[.,]\d+)*(?:-\d+(?:[.,]\d+)*)*%?/g)) {
          looked += 1;
          for (let c = m.index + 1; c < m.index + m[0].length; c++) if (cuts.has(c)) torn.push(`${lang}: ${m[0]} in ${text}`);
        }
      }
    }
    expect(looked).toBeGreaterThan(20_000);
    expect(torn).toEqual([]);
  });

  /** Texts that make a pattern look at the same letters again and again. */
  const WORST: Array<[string, string]> = [
    ['digits', '1'],
    ['digits with commas', '1,'],
    ['digits with points', '11.'],
    ['a range without an end', '1-'],
    ['percent signs', '1%'],
    ['one letter and spaces', `A${' '.repeat(4_999)}`],
    ['letters, each with a digit', 'A1 '],
    ['numbers of customers without an end', 'A111-'],
    ['numbers of customers one after the other', 'A111 '],
    ['a branch without an end', 'A111-B B'],
    ['a currency without an amount', 'OMR '],
    ['amounts without a space', 'OMR 5'],
    ['Arabic letters, each with a digit', 'س1'],
    ['one Arabic letter and spaces', `س${' '.repeat(4_999)}`],
    ['letters', 'A'],
  ];
  it.each(WORST)('the longest that is looked through costs no time, and twice as long never four times: %s', (_what, bit) => {
    const text = (n: number) => bit.repeat(Math.ceil(n / bit.length)).slice(0, n);
    for (const lang of ['en', 'ar'] as const) {
      const [half, whole] = [2_500, 5_000].map((n) => fastestMs(() => runs(text(n), lang)));
      expect(whole!, lang).toBeLessThan(100);
      // Under a millisecond the clock itself decides.
      if (whole! > 5) expect(whole! / half!, lang).toBeLessThan(3.5);
    }
  });

  it('a longer one is no sentence: it is printed as it is, at once', () => {
    const digits = '1'.repeat(40_000);
    expect(fastestMs(() => runs(digits, 'ar'))).toBeLessThan(100);
    expect(runs(digits, 'ar')).toEqual([{ text: digits, kind: 'plain' }]);
    const edge = `OMR 64 ${'x'.repeat(4_993)}`;
    expect(runs(edge, 'en').map((r) => r.kind)).toEqual(['nowrap', 'plain']);
    expect(runs(`${edge}x`, 'en').map((r) => r.kind)).toEqual(['plain']);
  });
});

describe('in an Arabic sentence', () => {
  it('each product of an order line is one piece, with its number before it', () => {
    expect(kept('غالبًا: 4 Crates 1L، 12 Blue Cups 0.5L · ربما: Tea 200ml · جديد: Mint Soap (Large)', 'ar')).toEqual([
      'isolate: 4 Crates 1L',
      'isolate: 12 Blue Cups 0.5L',
      'isolate: Tea 200ml',
      'isolate: Mint Soap (Large)',
    ]);
    expect(kept('جرّب: 1,200 Cups 0.5L', 'ar')).toEqual(['isolate: 1,200 Cups 0.5L']);
  });

  it('a customer’s number is one piece, in either of its forms', () => {
    expect(kept('ZZ4401-B7 · زيارة قبل 3 أيام', 'ar')).toEqual(['isolate: ZZ4401-B7']);
    expect(kept('ZZ-4401 · زيارة قبل 3 أيام', 'ar')).toEqual(['isolate: ZZ-4401']);
  });

  it('and with a branch that holds a space or a dot, before the line goes on or in its bracket', () => {
    for (const code of ['ZZ4401-C7 8TH', 'ZZ4401-C12 AL', 'ZZ4401-W.K', 'ZZ4401-SUR H', 'ZZ4401-B7 A 2']) {
      expect(kept(`${code} · زيارة قبل 3 أيام`, 'ar')).toEqual([`isolate: ${code}`]);
      expect(kept(`Blue Door (${code}): زيارة قبل 3 أيام`, 'ar', ['Blue Door'])).toEqual(['name: Blue Door', `isolate: ${code}`]);
      expect(kept(`${code} · last visit 3 days ago`, 'en')).toEqual([`isolate: ${code}`]);
    }
    // Nothing that only follows a number becomes a part of it: not an amount, not a word of the sentence.
    expect(kept('ZZ4401 OMR 64 · زيارة قبل 3 أيام', 'ar')).toEqual(['isolate: ZZ4401', 'nowrap: OMR 64']);
    expect(kept('ZZ4401-B7. Tea 330ml', 'en')).toEqual(['isolate: ZZ4401-B7']);
  });

  it('a name that ends a sentence and the shop that begins the next are two pieces', () => {
    const text = 'Blue Door: زيارة قبل 3 أيام · عليه OMR 64 — لدى Colleague Name. Corner Step: زيارة قبل 9 أيام.';
    expect(kept(text, 'ar', ['Blue Door', 'Corner Step'])).toEqual([
      'name: Blue Door',
      'nowrap: OMR 64',
      'isolate: Colleague Name',
      'name: Corner Step',
    ]);
    // A known name inside a longer one does not cut it.
    expect(kept('جرّب: Green Tea Shop', 'ar', ['Tea'])).toEqual(['isolate: Green Tea Shop']);
  });

  it('an amount, a percentage and a range are one piece each, and do not break across lines', () => {
    expect(kept('من أصل OMR 2,750 · بقي OMR 12.500، أي 64% أو 99.5% منذ 31-60 يومًا', 'ar')).toEqual([
      'nowrap: OMR 2,750',
      'nowrap: OMR 12.500',
      'nowrap: 64%',
      'nowrap: 99.5%',
      'nowrap: 31-60',
    ]);
  });

  it.each([
    ['Blue Door Shop OMR 1,912', ['isolate: Blue Door Shop', 'nowrap: OMR 1,912']],
    ['Corner Step Trading - OMR 2,640', ['isolate: Corner Step Trading', 'nowrap: OMR 2,640']],
    ['Blue Door Shop (OMR 1,912)', ['isolate: Blue Door Shop', 'nowrap: OMR 1,912']],
    ['Blue Door Shop (ZZ-4401) OMR 1,912', ['isolate: Blue Door Shop (ZZ-4401)', 'nowrap: OMR 1,912']],
    ['Blue Door / OMR 1,912', ['isolate: Blue Door', 'nowrap: OMR 1,912']],
    ['CLASS Z OMR 47', ['isolate: CLASS Z', 'nowrap: OMR 47']],
    ['CLASS Z 2%', ['isolate: CLASS Z 2%']],
    ['Water 0.5L 35%', ['isolate: Water 0.5L 35%']],
    ['1.5L Water', ['isolate: 1.5L Water']],
    ['Tea 1,912', ['isolate: Tea 1,912']],
    ['12 OMR 5,000', ['nowrap: OMR 5,000']],
    // A number in the middle of a name is the name's.
    ['Shop 24-7 Store', ['isolate: Shop 24-7 Store']],
    ['Al Noor 1-2 Trading', ['isolate: Al Noor 1-2 Trading']],
  ])('a figure after a Latin word stays whole, and so does a name with a number in it: %s', (words, pieces) => {
    expect(kept(`عليه ${words}، ثم لا شيء`, 'ar')).toEqual(pieces);
  });

  it('a bare number flows with the sentence', () => {
    expect(kept('بعت 3 صناديق في 12 يومًا', 'ar')).toEqual([]);
  });

  it('a comma after a number is the sentence’s: taken along, it would be drawn on the wrong side', () => {
    expect(kept('بعت OMR 64, وبقي OMR 2,750, أحسنت', 'ar')).toEqual(['nowrap: OMR 64', 'nowrap: OMR 2,750']);
    // Taken along here, the five cups would read as five of the tea.
    expect(kept('Cups 0.5L: 5, Tea 200ml: 3', 'ar')).toEqual(['isolate: Cups 0.5L', 'isolate: Tea 200ml']);
  });
});

describe('in an English sentence', () => {
  it('amounts, percentages and ranges do not break across lines either', () => {
    expect(kept('OMR 2,750 of OMR64, that is 64%, for 31-60 days', 'en')).toEqual([
      'nowrap: OMR 2,750',
      'nowrap: OMR64',
      'nowrap: 64%',
      'nowrap: 31-60',
    ]);
  });

  it('a customer’s number is one piece', () => {
    expect(kept('ZZ4401-B7: nothing for 15 days', 'en')).toEqual(['isolate: ZZ4401-B7']);
  });

  it('an Arabic name is one piece, with the numbers in it: a bare number after it does not change sides', () => {
    expect(kept('1. متجر الباب الأزرق, 120 m', 'en')).toEqual(['isolate: متجر الباب الأزرق']);
    expect(kept('متجر الباب الأزرق 12 cases', 'en')).toEqual(['isolate: متجر الباب الأزرق']);
    expect(kept('مركز 2000 التجاري owes OMR 1,912', 'en')).toEqual(['isolate: مركز 2000 التجاري', 'nowrap: OMR 1,912']);
    // What he wrote himself, repeated in an answer: its words keep their order.
    expect(kept('You wrote "زيارة بعد 3 أيام", for 31-60 days', 'en')).toEqual(['isolate: زيارة بعد 3 أيام', 'nowrap: 31-60']);
  });

  it('no word is set apart: they already run its way', () => {
    const line = 'Often: 4 Crates 1L, 12 Blue Cups 0.5L · maybe: Tea 200ml';
    expect(runs(line, 'en')).toEqual([{ text: line, kind: 'plain' }]);
    // Not vacuous: the same words in an Arabic screen are.
    expect(kept(line, 'ar').length).toBeGreaterThan(2);
  });
});

describe('the names the engine sent beside a sentence', () => {
  it('are found whole: the longest first, whichever came first', () => {
    const names = ['Blue Door Shop', 'Blue Door Shop Annex', 'Blue Door'];
    const text = 'Blue Door Shop Annex owes OMR 64, Blue Door Shop nothing.';
    for (const order of [names, [...names].reverse()]) {
      expect(kept(text, 'en', order)).toEqual(['name: Blue Door Shop Annex', 'nowrap: OMR 64', 'name: Blue Door Shop']);
    }
  });

  it('may hold any sign: a name is a text, never a pattern', () => {
    const name = 'Tom & Co. (Corner) [2]* +$^|\\';
    expect(kept(`${name} owes`, 'en', [name])).toEqual([`name: ${name}`]);
    expect(kept('Tomato owes', 'en', ['Tom.to'])).toEqual([]);
  });

  it('are found in Arabic too, in either script', () => {
    const names = ['متجر الباب الأزرق', 'Blue Door Shop'];
    expect(kept('متجر الباب الأزرق ثم Blue Door Shop، OMR 64', 'ar', names)).toEqual([
      'name: متجر الباب الأزرق',
      'name: Blue Door Shop',
      'nowrap: OMR 64',
    ]);
  });

  it('an empty one, or one of spaces, is nobody', () => {
    expect(kept('Blue Door Shop  owes', 'en', ['', '  ', 'Blue Door Shop'])).toEqual(['name: Blue Door Shop']);
  });
});
