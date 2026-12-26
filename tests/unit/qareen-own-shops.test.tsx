/**
 * Qareen (2026-12): the CRM's own card, "customer data to update" (lib/qareen/own-shops.ts), and how
 * it is drawn.
 *
 * It is the one card on Qareen's page that the engine does not write, so what stands on it, in which
 * order, and whose form a button opens is checked here:
 *
 *   - a shop that waits for approval, that is not to be sold to or that lacks nothing is not on it;
 *   - in today's plan the shops without a location come first, near him the nearest one does;
 *   - "Update" opens the form of the customer beside whose name it stands, by the CRM's own id;
 *   - what he has done in this tab since the page came is not asked of him again.
 *
 * And the names on the engine's cards: each opens his own customer, never the one of the next row.
 *
 * Every shop, code and place is made up.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { AnchorHTMLAttributes } from 'react';
import { SectionCard } from '@/components/qareen/SectionCard';
import { t } from '@/lib/qareen/i18n';
import {
  askedOf,
  drawn,
  opensOf,
  ownCard,
  type OwnCard,
  type SinceLoad,
} from '@/lib/qareen/own-shops';
import type { Item, Section } from '@/lib/qareen/schema';
import {
  forgetPhoto,
  gotPhotoSinceLoad,
  notePhoto,
  savedSinceLoad,
  sentSinceLoad,
} from '@/lib/saved-since-load';
import type { Gap, HisShop } from '@/lib/shop-gaps';
import { foundShop, namedShop } from '../support/his-customers';

// A link that says whether Next may fetch its page before he taps it.
vi.mock('next/link', () => ({
  default: ({
    prefetch,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => (
    <a {...props} data-fetched-before={String(prefetch)} />
  ),
}));

const NOTHING_DONE: SinceLoad = { sent: () => false, gotPhoto: () => false };
const FIVE: Gap[] = ['location', 'shopPhoto', 'address', 'phone', 'contact'];

/** The card of these shops of his, as the engine named them one after the other; what each lacks. */
const cardOf = (near: boolean, ...lacking: Array<[n: number, ...gaps: Gap[]]>): OwnCard | null =>
  ownCard(
    near,
    lacking.map(([n]) => namedShop(n)),
    lacking.map(([n, ...gaps]) => foundShop(n, gaps))
  );
const codesOf = (card: OwnCard | null) => card?.rows.map((r) => r.code);
type Drawn = NonNullable<ReturnType<typeof drawn>>;
const listOf = (d: Drawn | null) => {
  const list = d!.section.blocks.find((b) => b.t === 'list');
  if (list?.t !== 'list') throw new Error('a card without a list');
  return list.items;
};
const textsOf = (d: Drawn | null) =>
  d!.section.blocks.flatMap((b) => (b.t === 'text' ? b.text : []));
const chipsOf = (d: Drawn | null) => listOf(d).map((i) => i.chips.map((c) => c.label));

describe('who is on it', () => {
  it('a shop of his that lacks something, and nobody else', () => {
    const notTold: HisShop = { customerId: 'customer-5', shop: null };
    const card = ownCard(
      false,
      [1, 2, 3, 4, 5, 6].map((n) => ({ ...namedShop(n), skip: n === 4 })),
      [
        foundShop(1, ['phone']),
        foundShop(2, []),
        foundShop(3, ['phone'], { waiting: true }),
        foundShop(4, ['phone']), // not to be sold to
        notTold,
        null, // not his
      ]
    );
    expect(card).toMatchObject({ near: false, missing: 1 });
    expect(codesOf(card)).toEqual(['ZZ-1']);
  });

  it('none: no card', () => {
    const plan = [namedShop(1), namedShop(2)];
    expect(ownCard(false, plan, null)).toBeNull(); // the CRM gave no answer
    expect(ownCard(false, plan, [null, foundShop(2, [])])).toBeNull();
    expect(ownCard(true, [], [])).toBeNull();
  });

  it('one shop that the ERP has under two codes is one row; another shop of the customer is its own', () => {
    const one = foundShop(1, ['location']);
    const other: HisShop = { ...one, shop: { ...one.shop!, id: 'shop-1-b', gaps: ['phone'] } };
    const card = ownCard(true, [namedShop(1), namedShop(1), namedShop(1)], [one, one, other]);
    expect(card!.missing).toBe(2);
    expect(card!.rows.map((r) => r.shopId)).toEqual(['shop-1', 'shop-1-b']);
  });

  it('in today’s plan those without a location come first, else the order is the plan’s', () => {
    const codes = (near: boolean) =>
      codesOf(cardOf(near, [9, 'phone'], [7, 'location'], [8, 'shopPhoto'], [3, ...FIVE]));
    expect(codes(false)).toEqual(['ZZ-7', 'ZZ-3', 'ZZ-9', 'ZZ-8']);
    // Near him the nearest comes first, as the engine named them, whatever it lacks.
    expect(codes(true)).toEqual(['ZZ-9', 'ZZ-7', 'ZZ-8', 'ZZ-3']);
  });

  it('of forty, ten go to his phone and five are drawn; how many there are is said', () => {
    const forty = Array.from({ length: 40 }, (_, i): [number, Gap] => [100 + i, 'location']);
    const card = cardOf(false, ...forty)!;
    expect([card.missing, card.rows.length]).toEqual([40, 10]);
    const d = drawn('en', card, NOTHING_DONE);
    expect([listOf(d).length, d!.updates.length]).toEqual([5, 5]);
    expect(textsOf(d)[0]).toBe('Shops with something missing: 40');
  });
});

describe('what it says', () => {
  const NEAR = ownCard(
    true,
    [
      namedShop(1, { distanceM: 3 }),
      namedShop(2, { distanceM: 347 }),
      namedShop(3, { distanceM: 1_849 }),
      namedShop(4, { area: 'Fixture Quarter' }),
      namedShop(5),
    ],
    [1, 2, 3, 4, 5].map((n) => foundShop(n, ['location']))
  )!;

  it('near him: how far each shop is, or in which area, in his language', () => {
    expect(listOf(drawn('en', NEAR, NOTHING_DONE)).map((i) => i.sub)).toEqual([
      ['ZZ-1 · 10 m away'],
      ['ZZ-2 · 350 m away'],
      ['ZZ-3 · 1.8 km away'],
      ['ZZ-4 · in Fixture Quarter'],
      ['ZZ-5'],
    ]);
    expect(listOf(drawn('ar', NEAR, NOTHING_DONE)).map((i) => i.sub[0])).toEqual([
      'ZZ-1 · على بعد 10 م',
      'ZZ-2 · على بعد 350 م',
      'ZZ-3 · على بعد 1.8 كم',
      'ZZ-4 · في Fixture Quarter',
      'ZZ-5',
    ]);
  });

  it('near him it does not say how many: the list near him is cut, so that is not known', () => {
    const [plan, near] = [cardOf(false, [1, 'phone'])!, cardOf(true, [1, 'phone'])!];
    const [how, count] = [t('en', 'update.how'), t('en', 'update.count', { n: 1 })];
    expect(textsOf(drawn('en', plan, NOTHING_DONE))).toEqual([count, how]);
    expect(textsOf(drawn('en', near, NOTHING_DONE))).toEqual([how]);
    expect(drawn('en', plan, NOTHING_DONE)!.section.title).toBe(t('en', 'update.planTitle'));
    expect(drawn('en', near, NOTHING_DONE)!.section.title).toBe(t('en', 'update.nearTitle'));
  });

  it('what is missing, four things at most; of more, three and how many more', () => {
    const card = cardOf(false, [1, ...FIVE.slice(0, 4)], [2, ...FIVE], [3, ...FIVE, 'channel']);
    expect(chipsOf(drawn('en', card!, NOTHING_DONE))).toEqual([
      ['Location', 'Shop photo', 'Address', 'Phone'],
      ['Location', 'Shop photo', 'Address', '+2'],
      ['Location', 'Shop photo', 'Address', '+3'],
    ]);
  });
});

describe('what he has done since the page came, in this tab', () => {
  const card = cardOf(
    false,
    [1, 'location', 'shopPhoto'],
    [2, 'location'],
    [3, 'shopPhoto'],
    [4, 'signboard', 'crCopy']
  )!;

  it('the one whose update he sent is gone, and the count goes down', () => {
    const d = drawn('en', card, { ...NOTHING_DONE, sent: (id) => id === 'customer-2' });
    expect(d!.updates).toEqual(['customer-1', 'customer-3', 'customer-4']);
    expect(textsOf(d)[0]).toBe('Shops with something missing: 3');
  });

  it('a photo is on the record at once: it is not missing, and a shop that lacked no more is gone', () => {
    const got = ['shop:shop-1', 'shop:shop-3', 'signboard:shop-4'];
    const d = drawn('en', card, { ...NOTHING_DONE, gotPhoto: (slot) => got.includes(slot) });
    expect(d!.updates).toEqual(['customer-1', 'customer-2', 'customer-4']);
    expect(chipsOf(d)).toEqual([['Location'], ['Location'], ['CR document photo']]);
    expect(textsOf(d)[0]).toBe('Shops with something missing: 3');
    // The paper is the customer's, not the shop's.
    const paper = { ...NOTHING_DONE, gotPhoto: (slot: string) => slot === 'cr:customer-4' };
    expect(chipsOf(drawn('en', card, paper)).at(-1)).toEqual(['Signboard photo']);
  });

  it('all of them: no card', () => {
    expect(drawn('en', card, { ...NOTHING_DONE, sent: () => true })).toBeNull();
  });

  it('the next one of the ten takes the place of one he has sent', () => {
    const seven = cardOf(false, ...[1, 2, 3, 4, 5, 6, 7].map((n): [number, Gap] => [n, 'phone']))!;
    const d = drawn('en', seven, { ...NOTHING_DONE, sent: (id) => id === 'customer-2' });
    expect(d!.updates.map((id) => id.replace('customer-', ''))).toEqual(['1', '3', '4', '5', '6']);
  });

  describe('is known from the forms (lib/saved-since-load.ts)', () => {
    const SLOTS = ['new', 'taken-off', 'another', 'never'].map((s) => `shop:${s}`);
    afterEach(() => {
      savedSinceLoad.clear();
      for (const slot of SLOTS) forgetPhoto(slot);
    });

    it('an update was sent, or only a value taken over in a conflict: then nothing went off', () => {
      savedSinceLoad.set('sent', '1b4e28ba-2fa1-41d2-883f-0016d3cca427');
      savedSinceLoad.set('taken-over', 'a value saved since');
      expect(['sent', 'taken-over', 'nothing'].map(sentSinceLoad)).toEqual([true, false, false]);
    });

    it('an empty place has a photo now; not where he took it off again, nor one that had a photo before', () => {
      notePhoto('shop:new', null, 'photo-1');
      notePhoto('shop:taken-off', null, 'photo-1');
      notePhoto('shop:taken-off', null, null);
      notePhoto('shop:another', 'photo-0', 'photo-1');
      expect(SLOTS.map(gotPhotoSinceLoad)).toEqual([true, false, false, false]);
    });
  });
});

describe('on the page', () => {
  afterEach(cleanup);
  const shown = (lang: 'en' | 'ar', card: OwnCard) =>
    render(<SectionCard lang={lang} index={9} {...drawn(lang, card, NOTHING_DONE)!} />).container;
  const CARD = cardOf(true, [1, 'location'], [2, 'shopPhoto'], [3, 'phone'])!;

  it.each(['en', 'ar'] as const)(
    'each "Update" opens the form of the customer beside whose name it stands (%s)',
    (lang) => {
      shown(lang, CARD);
      const rows = screen.getAllByRole('listitem').filter((li) => within(li).queryByRole('link'));
      expect(rows).toHaveLength(3);
      rows.forEach((row, i) => {
        const link = within(row).getByRole('link', { name: t(lang, 'update.open') });
        expect(link.getAttribute('href')).toBe(`/customers/customer-${i + 1}/edit`);
        // A screen reader says whose: the name is told with the button, and not in its label,
        // which an error report would keep (lib/sentry-scrub.ts).
        expect(link).toHaveAccessibleDescription(`Fixture Stall ${i + 1}`);
        expect(link.getAttribute('aria-label')).toBeNull();
        // Five of them in his sight would have the server draw five forms for nothing.
        expect(link.dataset.fetchedBefore).toBe('false');
      });
    }
  );

  it('its rows lead nowhere else: a name is a text, and no address is made of what the engine sent', () => {
    const page = shown('en', CARD);
    expect([...page.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(
      [1, 2, 3].map((n) => `/customers/customer-${n}/edit`)
    );
    expect(page.innerHTML).not.toMatch(/(?:aria-label|title|alt)="[^"]*Fixture/);
  });
});

describe('the names that open his customers', () => {
  afterEach(cleanup);
  const row = (name: string, customerNo: string | null, amount: string | null = null): Item => ({
    ...{ name, customerNo, amount },
    ...{ sub: ['a line under it'], chips: [], tone: null, mapsUrl: null },
  });
  const card = (id: string, ...lists: Item[][]): Section => ({
    ...{ id, title: `Fixture ${id}`, badge: null, tone: null },
    blocks: lists.flatMap((items): Section['blocks'] => [
      { t: 'text', text: 'something between', tone: null },
      { t: 'list', items, showFirst: null },
    ]),
  });
  const PLAN = [namedShop(1), namedShop(2)];
  /** Two lists on the first card; rows that name nobody, before others and between them. */
  const DAY = [
    card('plan', [row('One', 'ZZ-1'), row('Nobody', null)], [row('Three', 'ZZ-3')]),
    card('board', [row('A colleague', null)]),
    card('collect', [row('Not his', 'ZZ-8', 'OMR 5'), row('Two', 'ZZ-2', 'OMR 9')]),
  ];
  const FOUND = [
    foundShop(1, []),
    null,
    foundShop(1, []),
    foundShop(3, []),
    null,
    foundShop(2, []),
  ];

  it('what is looked up: his plan, then the customer of each row that names one', () => {
    const codes = askedOf(PLAN, DAY).map((s) => [s.customerNo, s.branchCode]);
    expect(codes).toEqual(['ZZ-1', 'ZZ-2', 'ZZ-1', 'ZZ-3', 'ZZ-8', 'ZZ-2'].map((c) => [c, null]));
  });

  it('each row opens the customer that it names itself, whatever stands before it', () => {
    expect(opensOf(PLAN, DAY, FOUND)).toEqual([
      ['customer-1', null, 'customer-3'],
      [null],
      [null, 'customer-2'],
    ]);
    // His customer, though that very shop is not one of his: the customer's page is his to see.
    const elsewhere: HisShop = { customerId: 'customer-1', shop: null };
    expect(opensOf([], [card('plan', [row('One', 'ZZ-1')])], [elsewhere])).toEqual([
      ['customer-1'],
    ]);
  });

  it.each(['en', 'ar'] as const)(
    'without a signal he stays on his day and reads why, at a name and at "Update"; with one he goes on (%s)',
    (lang) => {
      // Next answers a page that does not come with the browser's own error page: his day would be gone.
      const signal = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const [two] = [cardOf(true, [1, 'location'])!];
      render(
        <>
          <SectionCard lang={lang} index={1} section={card('collect', [row('One', 'ZZ-1')])} opens={['customer-1']} />
          <SectionCard lang={lang} index={2} {...drawn(lang, two, NOTHING_DONE)!} />
        </>
      );
      const [name, update] = screen.getAllByRole('link');
      expect([name!.textContent, update!.textContent]).toEqual(['One', t(lang, 'update.open')]);
      const said = () => screen.queryAllByRole('alert').map((x) => x.textContent);
      const goesOn = (link: HTMLElement) => fireEvent.click(link);
      expect(said()).toEqual([]);
      expect([goesOn(name!), said()]).toEqual([false, [t(lang, 'notice.noSignal')]]);
      expect([goesOn(update!), said()]).toEqual([false, Array(2).fill(t(lang, 'notice.noSignal'))]);
      // The signal is back: the words go by themselves, and a tap opens what it names.
      signal.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      expect(said()).toEqual([]);
      expect([goesOn(name!), goesOn(update!), said()]).toEqual([true, true, []]);
      // A phone that is wrong about it shuts nothing for good: his next tap on the same link goes, but
      // not the second half of a double tap.
      signal.mockReturnValue(false);
      const clock = vi.spyOn(Date, 'now');
      const taps = [10_000, 10_300, 11_400].map((at) => {
        clock.mockReturnValue(at);
        return goesOn(name!);
      });
      expect([taps, said()]).toEqual([[false, false, true], []]);
      clock.mockRestore();
      signal.mockRestore();
    }
  );

  it('without an answer of the CRM none opens', () => {
    expect(opensOf(PLAN, DAY, null)).toBeNull();
  });

  it('on the page the name itself is the link: by the CRM’s own id, and not fetched before he taps', () => {
    const opens = opensOf(PLAN, DAY, FOUND)!;
    const page = render(
      <>
        {DAY.map((section, i) => (
          <SectionCard key={i} lang="en" index={i} section={section} opens={opens[i]} />
        ))}
      </>
    ).container;
    const links = [...page.querySelectorAll('a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['One', '/customers/customer-1'],
      ['Three', '/customers/customer-3'],
      ['Two', '/customers/customer-2'],
    ]);
    expect(links.map((a) => a.dataset.fetchedBefore)).toEqual(['false', 'false', 'false']);
    // A row without a name has nothing to tap.
    const nameless = card('collect', [row('', 'ZZ-1', 'OMR 5')], [row('', 'ZZ-1')]);
    const all = ['customer-1', 'customer-1'];
    const { container } = render(
      <SectionCard lang="en" index={9} section={nameless} opens={all} />
    );
    expect(container.querySelectorAll('a')).toHaveLength(0);
    // An error report keeps a label of a tapped element, never its text.
    expect(page.innerHTML).not.toMatch(/(?:aria-label|title|alt)=/);
  });
});
