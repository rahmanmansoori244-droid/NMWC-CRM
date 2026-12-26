/**
 * Qareen (2026-12; owner decision 2026-12-26): which shops of the CRM a plan of RoutePro means, and
 * on which days (lib/route-plan.ts).
 *
 * A shop on the wrong man's list is worse than one that is missing: it is counted and left out.
 * Every code is made up.
 */
import { describe, expect, it } from 'vitest';
import {
  PLAN_DAYS,
  placePlan,
  type CrmCustomer,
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
