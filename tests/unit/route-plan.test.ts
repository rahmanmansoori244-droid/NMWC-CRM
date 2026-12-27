/**
 * Qareen (2026-12; owner decision 2026-12-26): which shops of the CRM a plan of RoutePro means, and
 * on which days (lib/route-plan.ts).
 *
 * A shop on the wrong man's list is worse than one that is missing: it is counted and left out.
 * And a shop that RoutePro has parked as closed is on nobody's list. Every code is made up.
 */
import { describe, expect, it } from 'vitest';
import {
  PLAN_DAYS,
  placePlan,
  type CrmCustomer,
  type NoVisitRow,
  type PlanDay,
  type PlanRow,
} from '@/lib/route-plan';

const ROUTES = [
  { id: 'route-1', code: 'E2X-1' },
  { id: 'route-2', code: 'E2X-2' },
];
/** A customer with its shops: `{ MQ1: 'route-1' }` is the shop <code>-MQ1 on that route. */
const customer = (
  nmwcCode: string,
  shops: Record<string, string>,
  temixCode: string | null = null
): CrmCustomer => ({
  nmwcCode,
  temixCode,
  branches: Object.entries(shops).map(([branch, routeId]) => ({
    id: `${nmwcCode}-${branch}`,
    branchCode: `${nmwcCode}-${branch}`,
    routeId,
  })),
});
const row = (
  customerNo: string,
  branchCode: string | null,
  days: string,
  route = 'E2X-1'
): PlanRow => ({ route, customerNo, branchCode, days: days.split(',') as PlanDay[] });

const place = (rows: PlanRow[], customers: CrmCustomer[], routes = ['E2X-1', 'E2X-2']) =>
  placePlan({ routes, rows }, ROUTES, customers);
/** The days of each shop: { shop: 'SAT,TUE' }. */
const days = (p: ReturnType<typeof place>) =>
  Object.fromEntries(p.shops.map((s) => [s.branchId, s.days.join(',')]));

describe('the rule of a row without a branch code', () => {
  const chain = customer('ZZ4401', { '01': 'route-1', MQ1: 'route-1', MQ2: 'route-1' });

  it('stands for the head office and for every branch without a row of its own', () => {
    const p = place([row('ZZ4401', null, 'SAT,TUE'), row('ZZ4401', 'MQ1', 'WED')], [chain]);
    expect(days(p)).toEqual({
      'ZZ4401-01': 'SAT,TUE',
      'ZZ4401-MQ1': 'WED',
      'ZZ4401-MQ2': 'SAT,TUE',
    });
    expect([p.notFound, p.otherRoute]).toEqual([0, 0]);
  });

  it('whatever the order of the rows', () => {
    const p = place([row('ZZ4401', 'MQ1', 'WED'), row('ZZ4401', null, 'SAT,TUE')], [chain]);
    expect(days(p)).toEqual({
      'ZZ4401-01': 'SAT,TUE',
      'ZZ4401-MQ1': 'WED',
      'ZZ4401-MQ2': 'SAT,TUE',
    });
  });

  it('a branch with a row of its own stands for nobody else', () => {
    const p = place([row('ZZ4401', 'MQ1', 'WED')], [chain]);
    expect(days(p)).toEqual({ 'ZZ4401-MQ1': 'WED' });
  });

  it('its own row on ANOTHER route does not take a branch out of it on this one', () => {
    const p = place([row('ZZ4401', null, 'SAT'), row('ZZ4401', 'MQ1', 'WED', 'E2X-2')], [chain]);
    expect(days(p)).toMatchObject({ 'ZZ4401-MQ1': 'SAT' });
    expect(p.otherRoute).toBe(1);
  });

  it('reaches the shops of this route only', () => {
    const split = customer('ZZ4401', { '01': 'route-1', MQ1: 'route-2' });
    const p = place([row('ZZ4401', null, 'SAT')], [split]);
    expect(days(p)).toEqual({ 'ZZ4401-01': 'SAT' });
    expect([p.notFound, p.otherRoute]).toEqual([0, 0]);
  });

  it('a customer planned on two routes: each of its shops has the days of its own route', () => {
    const split = customer('ZZ4401', { '01': 'route-1', MQ1: 'route-2' });
    const p = place([row('ZZ4401', null, 'SAT'), row('ZZ4401', null, 'MON,THU', 'E2X-2')], [split]);
    expect(p.shops).toEqual([
      { branchId: 'ZZ4401-01', routeId: 'route-1', days: ['SAT'] },
      { branchId: 'ZZ4401-MQ1', routeId: 'route-2', days: ['MON', 'THU'] },
    ]);
  });

  it('of a customer made in the app, when the plan names a branch of his: the head office alone', () => {
    // Its other shops have codes of the CRM's own: nobody can say which of them "MQ1" is.
    const own = 'NMWC-2031-000123';
    const made = customer(own, { '01': 'route-1', '02': 'route-1' }, 'ZZ4401');
    const both = place([row('ZZ4401', null, 'SAT'), row('ZZ4401', 'MQ1', 'WED')], [made]);
    expect(days(both)).toEqual({ [`${own}-01`]: 'SAT' });
    expect([both.notFound, both.otherRoute]).toEqual([1, 0]);
    // With the plain row alone nothing is left open.
    expect(days(place([row('ZZ4401', null, 'SAT')], [made]))).toEqual({
      [`${own}-01`]: 'SAT',
      [`${own}-02`]: 'SAT',
    });
  });
});

describe('what is left out, and counted', () => {
  it.each<[string, PlanRow, Record<string, string>, { notFound: number; otherRoute: number }]>([
    [
      'the CRM has the branch on another route',
      row('ZZ4401', 'MQ1', 'SAT'),
      { '01': 'route-1', MQ1: 'route-2' },
      { notFound: 0, otherRoute: 1 },
    ],
    [
      'the CRM has the customer on another route',
      row('ZZ4401', null, 'SAT'),
      { '01': 'route-2' },
      { notFound: 0, otherRoute: 1 },
    ],
    [
      'the CRM has the customer, and not this branch',
      row('ZZ4401', 'MQ9', 'SAT'),
      { '01': 'route-1' },
      { notFound: 1, otherRoute: 0 },
    ],
    [
      'two shops have a code like it: which of them is not known',
      row('ZZ4401', 'W K', 'SAT'),
      { 'W.K': 'route-1', WK: 'route-1' },
      { notFound: 1, otherRoute: 0 },
    ],
    [
      'the CRM has the customer without a shop',
      row('ZZ4401', null, 'SAT'),
      {},
      { notFound: 1, otherRoute: 0 },
    ],
    [
      'the plan has a route that the CRM does not have',
      row('ZZ4401', null, 'SAT', 'E2X-7'),
      { '01': 'route-1' },
      { notFound: 0, otherRoute: 1 },
    ],
  ])('%s', (_what, asked, shops, counts) => {
    expect(place([asked], [customer('ZZ4401', shops)])).toMatchObject({ shops: [], ...counts });
  });

  it('a customer that the CRM does not have: each of its rows', () => {
    const rows = [row('ZZ9999', null, 'SAT'), row('ZZ9999', 'MQ1', 'SUN'), row('', null, 'SAT')];
    expect(place(rows, [])).toMatchObject({ shops: [], notFound: 3, otherRoute: 0 });
  });

  it('a row for a head office that the CRM does not have, beside branches with rows of their own', () => {
    const branches = { MQ1: 'route-1', MQ2: 'route-1' };
    const rows = [
      row('ZZ4401', null, 'SAT'),
      row('ZZ4401', 'MQ1', 'SUN'),
      row('ZZ4401', 'MQ2', 'MON'),
    ];
    const p = place(rows, [customer('ZZ4401', branches)]);
    expect(days(p)).toEqual({ 'ZZ4401-MQ1': 'SUN', 'ZZ4401-MQ2': 'MON' });
    expect([p.notFound, p.otherRoute]).toEqual([1, 0]);
    const elsewhere = place(rows, [customer('ZZ4401', { ...branches, '01': 'route-2' })]);
    expect([elsewhere.notFound, elsewhere.otherRoute]).toEqual([0, 1]);
  });
});

describe('the shops that nobody visits', () => {
  const chain = customer('ZZ4401', { '01': 'route-1', MQ1: 'route-1', MQ2: 'route-1' });
  /** A row without a visit: on the Friday alone, or on no day. */
  const closed = (
    customerNo: string,
    branchCode: string | null,
    day: 'FRI' | '' = 'FRI',
    route = 'E2X-1'
  ): NoVisitRow => ({ route, customerNo, branchCode, parked: day === 'FRI' });
  const both = (rows: PlanRow[], noVisit: NoVisitRow[], customers: CrmCustomer[] = [chain]) =>
    placePlan({ routes: ['E2X-1', 'E2X-2'], rows, noVisit }, ROUTES, customers);
  /** What the plan says of each shop: its days, or that it is parked. */
  const says = (p: ReturnType<typeof both>) => ({
    ...days(p),
    ...Object.fromEntries(p.parked.map((s) => [s.branchId, 'parked'])),
  });

  it('a branch that is parked by itself does not get the days of its customer', () => {
    const p = both([row('ZZ4401', null, 'SAT,TUE')], [closed('ZZ4401', 'MQ1')]);
    expect(p.shops).toEqual([
      { branchId: 'ZZ4401-01', routeId: 'route-1', days: ['SAT', 'TUE'] },
      { branchId: 'ZZ4401-MQ2', routeId: 'route-1', days: ['SAT', 'TUE'] },
    ]);
    expect(p.parked).toEqual([{ branchId: 'ZZ4401-MQ1', routeId: 'route-1' }]);
  });

  it('nor does one that has no day at all, and that one is not parked', () => {
    const p = both([row('ZZ4401', null, 'SAT,TUE')], [closed('ZZ4401', 'MQ1', '')]);
    expect(says(p)).toEqual({ 'ZZ4401-01': 'SAT,TUE', 'ZZ4401-MQ2': 'SAT,TUE' });
  });

  it('a parked customer: the head office, and every branch without a row of its own', () => {
    const rows = [row('ZZ4401', 'MQ1', 'WED')];
    expect(says(both(rows, [closed('ZZ4401', null)]))).toEqual({
      'ZZ4401-01': 'parked',
      'ZZ4401-MQ1': 'WED',
      'ZZ4401-MQ2': 'parked',
    });
    expect(says(both(rows, [closed('ZZ4401', null), closed('ZZ4401', 'MQ2', '')]))).toEqual({
      'ZZ4401-01': 'parked',
      'ZZ4401-MQ1': 'WED',
    });
    expect(says(both(rows, [closed('ZZ4401', null, '')]))).toEqual({ 'ZZ4401-MQ1': 'WED' });
  });

  it('a visit goes before a parking, whichever rows say so', () => {
    const plain = both([row('ZZ4401', null, 'SAT')], [closed('ZZ4401', null)]);
    expect(says(plain)).toEqual({ 'ZZ4401-01': 'SAT', 'ZZ4401-MQ1': 'SAT', 'ZZ4401-MQ2': 'SAT' });
    // One branch in two spellings.
    const wk = customer('ZZ4401', { WK: 'route-1' });
    const spelled = both([row('ZZ4401', 'W.K', 'SAT')], [closed('ZZ4401', 'W K')], [wk]);
    expect(says(spelled)).toEqual({ 'ZZ4401-WK': 'SAT' });
    // One customer by two numbers, the ERP's and the CRM's own.
    const own = 'NMWC-2031-000123';
    const made = customer(own, { '01': 'route-1' }, 'ZZ4401');
    for (const [visited, parked] of [
      ['ZZ4401', own],
      [own, 'ZZ4401'],
    ] as const) {
      const p = both([row(visited, null, 'SAT')], [closed(parked, null)], [made]);
      expect(says(p)).toEqual({ [`${own}-01`]: 'SAT' });
    }
  });

  it('and a parking before a row without a day', () => {
    const shop = [customer('ZZ4401', { WK: 'route-1' })];
    const two = [closed('ZZ4401', 'W.K'), closed('ZZ4401', 'W K', '')];
    for (const noVisit of [two, [...two].reverse()]) {
      expect(says(both([], noVisit, shop))).toEqual({ 'ZZ4401-WK': 'parked' });
    }
  });

  it('on the route of the row only', () => {
    const split = customer('ZZ4401', { '01': 'route-1', MQ1: 'route-2' });
    const p = both([row('ZZ4401', null, 'SAT')], [closed('ZZ4401', null, 'FRI', 'E2X-2')], [split]);
    expect(says(p)).toEqual({ 'ZZ4401-01': 'SAT', 'ZZ4401-MQ1': 'parked' });
  });

  it.each([
    ['the CRM does not have the customer', closed('ZZ9999', null)],
    ['the CRM does not have this branch', closed('ZZ4401', 'MQ9')],
    ['the CRM has it on another route', closed('ZZ4401', 'MQ1', 'FRI', 'E2X-2')],
    ['the CRM has the customer on another route', closed('ZZ4401', null, 'FRI', 'E2X-2')],
    ['the CRM does not have the route', closed('ZZ4401', null, 'FRI', 'E2X-7')],
  ])('one that is not there is not counted, for nobody misses its visit: %s', (_what, asked) => {
    const rows = [row('ZZ4401', null, 'SAT')];
    const p = both(rows, [asked, { ...asked, parked: false }]);
    expect(p).toEqual(place(rows, [chain]));
    expect(p).toMatchObject({ parked: [], notFound: 0, otherRoute: 0 });
  });

  it('a visit to a head office that the CRM does not have, beside a parked branch: nobody makes it, and it is counted', () => {
    const shops = [customer('ZZ4401', { MQ1: 'route-1' }), customer('ZZ5501', { '01': 'route-1' })];
    const rows = [row('ZZ4401', null, 'SAT'), row('ZZ5501', null, 'SUN')];
    const p = both(rows, [closed('ZZ4401', 'MQ1')], shops);
    expect(says(p)).toEqual({ 'ZZ4401-MQ1': 'parked', 'ZZ5501-01': 'SUN' });
    expect([p.notFound, p.otherRoute]).toEqual([1, 0]);
  });

  it('of a customer made in the app, when a parked branch of his is named: the head office alone', () => {
    const own = 'NMWC-2031-000123';
    const made = customer(own, { '01': 'route-1', '02': 'route-1' }, 'ZZ4401');
    const named = closed('ZZ4401', 'MQ1');
    const p = both([row('ZZ4401', null, 'SAT')], [named], [made]);
    // Nobody can say whether its other shop is the parked one: it stays without a day.
    expect(says(p)).toEqual({ [`${own}-01`]: 'SAT' });
    expect(p.notFound).toBe(0);
    expect(says(both([], [closed('ZZ4401', null), named], [made]))).toEqual({
      [`${own}-01`]: 'parked',
    });
  });

  it('a route with parked shops alone has a plan, and it is empty. One whose visits were not found has none, and nothing parked', () => {
    const shops = [chain, customer('ZZ5501', { '01': 'route-2' })];
    const rows = [row('ZZ4401', null, 'SAT')];
    const noVisit = [closed('ZZ5501', null, 'FRI', 'E2X-2')];
    const p = both(rows, noVisit, shops);
    expect([...p.routeIds].sort()).toEqual(['route-1', 'route-2']);
    expect(p.parked).toEqual([{ branchId: 'ZZ5501-01', routeId: 'route-2' }]);
    // Today goes by the CRM's own day there, for that shop too.
    const lost = both([...rows, row('ZZ9999', null, 'SUN', 'E2X-2')], noVisit, shops);
    expect(lost).toMatchObject({ routeIds: ['route-1'], parked: [], notFound: 1 });
  });

  it('an engine that does not send them: nothing is parked, and all the rest is as with none', () => {
    const rows = [row('ZZ4401', null, 'SAT,TUE'), row('ZZ4401', 'MQ1', 'WED')];
    const without = place(rows, [chain]);
    expect(without.parked).toEqual([]);
    expect(both(rows, [])).toEqual(without);
  });
});

describe('how a shop is found', () => {
  it('small letters and spaces are read as the CRM keeps a code', () => {
    const p = place(
      [row(' zz4401 ', ' mq1 ', 'SAT', ' e2x-1 ')],
      [customer('ZZ4401', { MQ1: 'route-1' })],
      [' e2x-1 ']
    );
    expect(p).toMatchObject({ routeIds: ['route-1'], notFound: 0, otherRoute: 0 });
    expect(days(p)).toEqual({ 'ZZ4401-MQ1': 'SAT' });
  });

  it('by its Temix code, and by its own code before that of another', () => {
    const byTemix = customer('NMWC-2031-000123', { '01': 'route-1' }, 'ZZ4401');
    const byOwn = customer('ZZ4401', { '01': 'route-1' });
    const rows = [row('ZZ4401', null, 'SAT')];
    expect(days(place(rows, [byTemix]))).toEqual({ 'NMWC-2031-000123-01': 'SAT' });
    for (const list of [
      [byTemix, byOwn],
      [byOwn, byTemix],
    ]) {
      expect(days(place(rows, list))).toEqual({ 'ZZ4401-01': 'SAT' });
    }
  });

  it('two rows that mean one shop: the days of both, in the order of the week', () => {
    const p = place(
      [row('ZZ4401', 'W.K', 'THU,SAT'), row('ZZ4401', 'W K', 'MON,SAT')],
      [customer('ZZ4401', { WK: 'route-1' })]
    );
    expect(days(p)).toEqual({ 'ZZ4401-WK': 'SAT,MON,THU' });
    expect(PLAN_DAYS).toEqual(['SAT', 'SUN', 'MON', 'TUE', 'WED', 'THU']);
  });
});

describe('which routes have a plan', () => {
  const shop = customer('ZZ4401', { '01': 'route-1' });

  it('one with a shop that was found, and one that comes without a row: that plan is empty', () => {
    const p = place([row('ZZ4401', null, 'SAT')], [shop]);
    expect([...p.routeIds].sort()).toEqual(['route-1', 'route-2']);
  });

  it('none of whose rows was found: it has no plan here, and Today stays as it was', () => {
    const p = place([row('ZZ4401', null, 'SAT'), row('ZZ9999', null, 'SUN', 'E2X-2')], [shop]);
    expect(p.routeIds).toEqual(['route-1']);
    expect(p.notFound).toBe(1);
  });

  it('one that the CRM does not have is left out', () => {
    expect(place([row('ZZ4401', null, 'SAT')], [shop], ['E2X-1', 'E2X-7']).routeIds).toEqual([
      'route-1',
    ]);
  });
});
