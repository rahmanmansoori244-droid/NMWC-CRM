// @vitest-environment node
/**
 * Qareen (2026-12; owner decision 2026-12-26): how the CRM keeps RoutePro's plan (lib/route-plan-db.ts).
 *
 * What a salesman sees on Today depends on it, so nothing may be taken away by accident: an answer
 * that is empty or much smaller changes nothing, and neither does a database that fails half-way.
 * And nothing is written when nothing has changed.
 *
 * The same on Postgres: tests/integration/route-plan.test.tsx. Every code is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnginePlan, NoVisitRow, PlanDay } from '@/lib/route-plan';
import { HIS_ROUTE, madeUpCustomer, madeUpShop } from '../support/his-customers';
import { planClient, planTables, writesOf } from '../support/plan-tables';

const h = vi.hoisted(() => ({ client: {} as Record<string, unknown>, cause: null as unknown }));
vi.mock('@/lib/db', () => ({ prisma: h.client }));
vi.mock('@/lib/change-context', async (original) => {
  const real = await original<typeof import('@/lib/change-context')>();
  const withChangeContext: typeof real.withChangeContext = (db, cause, ...rest) => {
    h.cause = cause;
    return real.withChangeContext(db, cause, ...rest);
  };
  return { ...real, withChangeContext };
});

import { KEEP_PLAN_MS, keepPlan, planOfOwnRoute, routesWithPlan } from '@/lib/route-plan-db';

const OTHER_ROUTE = 'route-fixture-other';
let t: ReturnType<typeof planTables>;

/** `n` customers with one shop each, on his route. */
const customers = (n: number) =>
  Array.from({ length: n }, (_, i) => madeUpCustomer(`c${i}`, `ZZ${1000 + i}`));
const shopsOf = (i: number) => t.customers[i]!.branches as Record<string, unknown>[];
/** The plan of the first `n` of them. */
const planOf = (
  n: number,
  more: Partial<EnginePlan> = {},
  days: PlanDay[] = ['SAT']
): EnginePlan => ({
  version: 'v1',
  planDate: '2031-02-28',
  routes: ['E2X-9'],
  rows: Array.from({ length: n }, (_, i) => ({
    route: 'E2X-9',
    customerNo: `ZZ${1000 + i}`,
    branchCode: null,
    days,
  })),
  ...more,
});
/** And of the customers from `from` up to `to`, not that one: each of them is parked. */
const parking = (from: number, to: number): { noVisit: NoVisitRow[] } => {
  const rows = planOf(to).rows.slice(from);
  return { noVisit: rows.map(({ days: _, ...shop }) => ({ ...shop, parked: true })) };
};
const keptShops = () => t.branchPlans.map((s) => s.branchId);

beforeEach(() => {
  t = planTables({
    routes: [
      { id: HIS_ROUTE, code: 'E2X-9' },
      { id: OTHER_ROUTE, code: 'E2X-8' },
    ],
    customers: customers(4),
  });
  for (const k of Object.keys(h.client)) delete h.client[k];
  Object.assign(h.client, planClient(t));
  h.cause = null;
  vi.stubEnv('VERCEL_ENV', '');
  vi.stubEnv('NMWC_ENGINE_URL', 'https://engine.example.test');
  vi.stubEnv('NMWC_ENGINE_KEY_ID', 'made-up');
  vi.stubEnv('NMWC_ENGINE_KEY', 'z'.repeat(43));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a plan takes the place of the one that is kept', () => {
  it('the first one: its routes, its shops and their days, and the day it was read', async () => {
    const rows = [...planOf(1).rows, ...planOf(2, {}, ['MON', 'THU']).rows.slice(1)];
    const kept = await keepPlan(planOf(0, { routes: ['E2X-9', 'E2X-8'], rows }));
    expect(kept).toEqual({ outcome: 'replaced', shops: 2, parked: 0, notFound: 0, otherRoute: 0 });
    const read = new Date('2031-02-28T00:00:00.000Z');
    expect(t.routePlans).toEqual([
      { routeId: HIS_ROUTE, version: 'v1', planDate: read },
      { routeId: OTHER_ROUTE, version: 'v1', planDate: read },
    ]);
    expect(t.branchPlans).toEqual([
      { branchId: 'c0-shop', routeId: HIS_ROUTE, days: ['SAT'], parked: false },
      { branchId: 'c1-shop', routeId: HIS_ROUTE, days: ['MON', 'THU'], parked: false },
    ]);
    expect(h.cause).toEqual({ actorId: null, source: 'cron:qareen-morning' });
  });

  it('the shops that are parked too, by the same codes, and how many there are', async () => {
    const answer = planOf(1, parking(1, 3));
    answer.noVisit!.push({ ...answer.noVisit![0]!, customerNo: 'ZZ1003', parked: false });
    const counts = { shops: 1, parked: 2, notFound: 0, otherRoute: 0 };
    expect(await keepPlan(answer)).toEqual({ outcome: 'replaced', ...counts });
    expect(t.branchPlans).toEqual([
      { branchId: 'c0-shop', routeId: HIS_ROUTE, days: ['SAT'], parked: false },
      { branchId: 'c1-shop', routeId: HIS_ROUTE, days: [], parked: true },
      { branchId: 'c2-shop', routeId: HIS_ROUTE, days: [], parked: true },
    ]);
    expect(await keepPlan(answer)).toEqual({ outcome: 'unchanged', ...counts });
  });

  it('all is read behind the lock, so of two runs at once the second finds what the first has kept', async () => {
    await keepPlan(planOf(4));
    expect(t.done).toEqual([
      'cause',
      'time limit',
      'lock',
      'customers 4',
      'read',
      'delete',
      'routes 1',
      'shops 4',
    ]);
  });

  it('it is over, one way or the other, in the time that the job reckons with', async () => {
    await keepPlan(planOf(4));
    expect(t.limits.maxWait! + t.limits.timeout!).toBe(KEEP_PLAN_MS);
  });

  it('the same plan again: nothing is written', async () => {
    await keepPlan(planOf(4));
    t.done.length = 0;
    expect(await keepPlan(planOf(4))).toEqual({
      outcome: 'unchanged',
      shops: 4,
      parked: 0,
      notFound: 0,
      otherRoute: 0,
    });
    expect(writesOf(t)).toEqual([]);
    // The rows in another order are the same plan.
    const rows = [...planOf(4).rows].reverse();
    expect(await keepPlan(planOf(4, { rows }))).toMatchObject({ outcome: 'unchanged' });
  });

  it.each<[string, () => Partial<EnginePlan>, string[]?]>([
    ['another version', () => ({ version: 'v2' })],
    ['the same visits, read on another day: Today says which', () => ({ planDate: '2031-03-07' })],
    ['one more route with a plan', () => ({ routes: ['E2X-9', 'E2X-8'] })],
    [
      'another day for one shop, whatever the version says',
      () => ({ rows: planOf(4).rows.map((r, i) => (i === 1 ? { ...r, days: ['THU'] } : r)) }),
    ],
    ['a shop that is parked now', () => ({ rows: planOf(3).rows, ...parking(3, 4) })],
    [
      'one more shop that is parked, and no other visit',
      () => {
        t.customers.push(madeUpCustomer('c4', 'ZZ1004'));
        return parking(4, 5);
      },
      ['c0-shop', 'c1-shop', 'c2-shop', 'c3-shop', 'c4-shop'],
    ],
    [
      'a shop that the CRM has on another route since then',
      () => {
        shopsOf(1)[0]!.routeId = OTHER_ROUTE;
        return {};
      },
      ['c0-shop', 'c2-shop', 'c3-shop'],
    ],
    [
      'a shop that the CRM has archived since then',
      () => {
        shopsOf(1)[0]!.deletedAt = new Date(0);
        return {};
      },
      ['c0-shop', 'c2-shop', 'c3-shop'],
    ],
    [
      'a customer that the CRM has archived since then',
      () => {
        t.customers[1]!.deletedAt = new Date(0);
        return {};
      },
      ['c0-shop', 'c2-shop', 'c3-shop'],
    ],
    [
      'a new shop of a customer whose row stands for all of them',
      () => {
        shopsOf(3).push(madeUpShop('c3-new', 'ZZ1003-MQ1'));
        return {};
      },
      ['c0-shop', 'c1-shop', 'c2-shop', 'c3-shop', 'c3-new'],
    ],
  ])('something has changed, and it is replaced: %s', async (_name, change, shops) => {
    await keepPlan(planOf(4));
    const more = change();
    expect(await keepPlan(planOf(4, more))).toMatchObject({ outcome: 'replaced' });
    expect(keptShops()).toEqual(shops ?? ['c0-shop', 'c1-shop', 'c2-shop', 'c3-shop']);
    expect(await keepPlan(planOf(4, more))).toMatchObject({ outcome: 'unchanged' });
  });

  it('what no shop of the CRM is found for is counted', async () => {
    shopsOf(1)[0]!.routeId = OTHER_ROUTE;
    t.customers.splice(2, 1);
    expect(await keepPlan(planOf(4))).toEqual({
      outcome: 'replaced',
      shops: 2,
      parked: 0,
      notFound: 1,
      otherRoute: 1,
    });
  });

  it('a large one: a thousand codes and a thousand rows at a time', async () => {
    t.customers = customers(2_300);
    expect(await keepPlan(planOf(2_300))).toMatchObject({ outcome: 'replaced', shops: 2_300 });
    const lots = t.done.filter((d) => /^(customers|shops)/.test(d));
    const inLots = [
      ...['customers 1000', 'customers 1000', 'customers 300'],
      ...['shops 1000', 'shops 1000', 'shops 300'],
    ];
    expect(lots).toEqual(inLots);
    expect(new Set(keptShops()).size).toBe(2_300);

    // The parked ones among them are no lots of their own.
    t.done.length = 0;
    const counts = { outcome: 'replaced', shops: 1_500, parked: 800 };
    expect(await keepPlan(planOf(1_500, parking(1_500, 2_300)))).toMatchObject(counts);
    expect(t.done.filter((d) => /^(customers|shops)/.test(d))).toEqual(inLots);
  });
});

describe('nothing is taken away by accident', () => {
  const nothing: [string, () => EnginePlan | null][] = [
    ['the engine has no plan on file', () => null],
    ['a plan without a row', () => planOf(0, { version: 'v2' })],
    ['a plan without a route', () => planOf(0, { version: 'v2', routes: [] })],
    ['a plan that has every shop parked', () => planOf(0, { version: 'v2', ...parking(0, 4) })],
    [
      'a plan none of whose shops is found',
      () => {
        const rows = planOf(4).rows.map((r) => ({ ...r, customerNo: `QQ${r.customerNo}` }));
        return planOf(4, { version: 'v2', rows });
      },
    ],
  ];

  it.each(nothing)('%s: the old one stays, and the run says so', async (_name, answer) => {
    await keepPlan(planOf(4));
    t.done.length = 0;
    expect(await keepPlan(answer())).toMatchObject({ outcome: 'held', shops: 4 });
    expect(writesOf(t)).toEqual([]);
    expect(t.branchPlans).toHaveLength(4);
  });

  it.each(nothing)('%s, and nothing was kept before: nothing to say', async (_name, answer) => {
    expect(await keepPlan(answer())).toMatchObject({ outcome: 'unchanged', shops: 0 });
    expect([t.routePlans, t.branchPlans]).toEqual([[], []]);
  });

  it('fewer than half of the shops: the old one stays. Half of them: the new one is taken', async () => {
    await keepPlan(planOf(4));
    expect(await keepPlan(planOf(1, { version: 'v2' }))).toMatchObject({
      outcome: 'held',
      shops: 4,
    });
    expect(t.routePlans[0]!.version).toBe('v1');
    expect(await keepPlan(planOf(2, { version: 'v2' }))).toMatchObject({
      outcome: 'replaced',
      shops: 2,
    });
  });

  it('it is the visits that are compared: parked shops do not hide that these are gone', async () => {
    await keepPlan(planOf(4));
    const three = planOf(1, { version: 'v2', ...parking(1, 4) });
    expect(await keepPlan(three)).toMatchObject({ outcome: 'held', shops: 4, parked: 0 });
    // Half of the shops parked at once is a plan like any other.
    const two = planOf(2, { version: 'v2', ...parking(2, 4) });
    expect(await keepPlan(two)).toMatchObject({ outcome: 'replaced', shops: 2, parked: 2 });
  });

  it('nor do the parked ones that are kept hold a new plan back, when they are gone', async () => {
    await keepPlan(planOf(1, parking(1, 4)));
    // An answer that is held counts what is kept, not what it says itself.
    expect(await keepPlan(null)).toMatchObject({ outcome: 'held', shops: 1, parked: 3 });
    const without = planOf(1, { version: 'v2' });
    expect(await keepPlan(without)).toMatchObject({ outcome: 'replaced', shops: 1, parked: 0 });
    expect(keptShops()).toEqual(['c0-shop']);
  });

  it('shops that left every list of today in the meantime do not hold it back', async () => {
    await keepPlan(planOf(4));
    shopsOf(1)[0]!.deletedAt = new Date(0);
    shopsOf(2)[0]!.routeId = OTHER_ROUTE;
    t.customers[3]!.deletedAt = new Date(0);
    expect(await keepPlan(planOf(1, { version: 'v2' }))).toMatchObject({
      outcome: 'replaced',
      shops: 1,
    });
  });

  it.each(['cause', 'lock', 'read', 'delete', 'routes 1', 'shops 4', 'customers 4'])(
    'the database fails at "%s": the old one stays, whole',
    async (failAt) => {
      await keepPlan(planOf(3));
      const before = structuredClone([t.routePlans, t.branchPlans]);
      t.failAt = failAt;
      await expect(keepPlan(planOf(4, { version: 'v2' }))).rejects.toBe(t.error);
      expect([t.routePlans, t.branchPlans]).toEqual(before);
      t.failAt = null;
      expect(await keepPlan(planOf(4, { version: 'v2' }))).toMatchObject({ outcome: 'replaced' });
    }
  );
});

describe('who reads it', () => {
  const asked: unknown[] = [];
  beforeEach(() => {
    asked.length = 0;
    const plan = { routeId: HIS_ROUTE, planDate: null };
    h.client.routePlan = {
      findFirst: async (q: unknown) => (asked.push(q), plan),
      findMany: async (q: unknown) => (asked.push(q), [plan]),
    };
  });

  it('Today: the plan of the route he owns', async () => {
    expect(await planOfOwnRoute('user-1')).toEqual({ routeId: HIS_ROUTE, planDate: null });
    expect(asked).toEqual([
      {
        where: { route: { owner: { id: 'user-1' } } },
        select: { routeId: true, planDate: true },
      },
    ]);
  });

  it('the update form: which of the routes have one', async () => {
    expect(await routesWithPlan([HIS_ROUTE, OTHER_ROUTE])).toEqual(new Set([HIS_ROUTE]));
    expect(asked).toHaveLength(1);
    expect(await routesWithPlan([])).toEqual(new Set());
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['one of the settings is missing', { NMWC_ENGINE_KEY: '' }],
    ['a preview, with everything set', { VERCEL_ENV: 'preview' }],
  ])('nobody while Qareen is not connected: %s', async (_name, change) => {
    for (const [name, value] of Object.entries(change)) vi.stubEnv(name, value);
    expect(await planOfOwnRoute('user-1')).toBeNull();
    expect(await routesWithPlan([HIS_ROUTE])).toEqual(new Set());
    expect(asked).toEqual([]);
  });
});
