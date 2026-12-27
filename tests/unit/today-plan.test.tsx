/**
 * Qareen (2026-12; owner decision 2026-12-26): on a route with a plan in RoutePro, Today lists the
 * shops of that plan, from the copy that the morning job keeps (lib/route-plan-db.ts).
 *
 * What this file holds the page to: the numbers and the words agree with the list; it never asks the
 * engine; and for a route without a plan, or while Qareen is not connected, the page is the one it
 * was (today-pagination.test.tsx, which knows no plan, is the other half of that).
 *
 * How Postgres reads the two questions: tests/integration/route-plan.test.tsx. All data is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

type Shop = {
  id: string;
  branchName: string;
  routeId: string;
  dayOfVisit: string | null;
  plan: { routeId: string; days: string[]; parked: boolean } | null;
  deletedAt: Date | null;
  customer: { id: string; deletedAt: Date | null };
};
const h = vi.hoisted(() => ({
  shops: [] as Shop[],
  /** The plan of his route, or null. */
  plan: null as null | { routeId: string; planDate: Date | null },
  day: 'MON',
  routeActive: true,
  asked: [] as string[],
}));

vi.mock('@/lib/auth', () => ({
  auth: async () => ({ user: { id: 'salesman-a', role: 'SALESMAN' } }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock('@/lib/tz', async (original) => ({
  ...(await original<typeof import('@/lib/tz')>()),
  omanDayOfWeek: () => h.day,
  omanLongDate: () => 'the date of today',
}));
vi.mock('@/components/nmwc/CustomerCard', () => ({
  CustomerCard: ({ customer }: { customer: { id: string } }) => (
    <div data-testid="visit">{customer.id}</div>
  ),
}));
vi.mock('@/lib/db', () => {
  type Where = Record<string, unknown>;
  /** The question, read whole: a condition that is not known here is no answer. */
  const matches = (s: Shop, where: Where): boolean =>
    Object.entries(where).every(([key, asked]) => {
      if (key === 'routeId' || key === 'deletedAt' || key === 'dayOfVisit') return s[key] === asked;
      if (key === 'customer') return s.customer.deletedAt === (asked as Where).deletedAt;
      if (key !== 'plan') throw new Error(`not known: ${key}`);
      const [[how, of], ...more] = Object.entries(asked as Where) as [[string, Where]];
      const { routeId, days, parked, ...rest } = of;
      if (more.length > 0 || Object.keys(rest).length > 0) throw new Error('not known');
      const has = (days as { has: string } | undefined)?.has;
      const fits =
        s.plan !== null &&
        s.plan.routeId === routeId &&
        (parked === undefined || s.plan.parked === parked) &&
        (has === undefined || s.plan.days.includes(has));
      if (how === 'is') return fits;
      if (how === 'isNot') return !fits;
      throw new Error(`not known: ${how}`);
    });
  const found = (where: Where) =>
    h.shops
      .filter((s) => matches(s, where))
      .sort((a, b) => a.branchName.localeCompare(b.branchName) || a.id.localeCompare(b.id));
  return {
    prisma: {
      user: {
        findUniqueOrThrow: async () => ({
          fullName: 'Test Salesman',
          ownedRouteId: 'route-a',
          ownedRoute: { isActive: h.routeActive },
        }),
      },
      customerEdit: { count: async () => 0 },
      $queryRaw: async () => [{ n: 0 }],
      routePlan: {
        findFirst: async () => {
          h.asked.push('plan');
          return h.plan;
        },
      },
      branch: {
        count: async ({ where }: { where: Where }) => {
          if (JSON.stringify(where).includes('"parked":true')) h.asked.push('parked');
          return found(where).length;
        },
        findMany: async ({ where, skip, take }: { where: Where; skip: number; take: number }) =>
          found(where).slice(skip, skip + take),
      },
    },
  };
});

import TodayPage from '@/app/(app)/today/page';

const shop = (n: number, more: Partial<Shop> = {}): Shop => ({
  id: `shop-${n}`,
  branchName: `Shop ${String(n).padStart(4, '0')}`,
  routeId: 'route-a',
  dayOfVisit: null,
  plan: null,
  deletedAt: null,
  customer: { id: `customer-${n}`, deletedAt: null },
  ...more,
});
const planned = (...days: string[]) => ({ plan: { routeId: 'route-a', days, parked: false } });
/** RoutePro has it parked as closed. */
const PARKED = { plan: { routeId: 'route-a', days: [], parked: true } };
const today = (search: Record<string, string> = {}) =>
  TodayPage({ searchParams: Promise.resolve(search) });
const listed = () => screen.queryAllByTestId('visit').map((el) => el.textContent);
const theirs = (...ns: number[]) => ns.map((n) => `customer-${n}`);
/** Everything the page says, without the space between two elements. */
const words = () => document.body.textContent!.replace(/\s+/g, ' ');

const LINE = 'Visit days from RoutePro, plan of 3 Sep 2026.';
const TELL =
  'It has no visit day for these branches: tell your supervisor which day you visit them.';
const SET_IT = /tap Enrich\), set the branch's Day of visit/;

beforeEach(() => {
  Object.assign(h, { day: 'MON', routeActive: true });
  h.plan = { routeId: 'route-a', planDate: new Date('2026-09-03T00:00:00.000Z') };
  h.asked.length = 0;
  h.shops = [
    // Several days a week, which the CRM's own field cannot say.
    shop(1, planned('MON', 'THU')),
    shop(2, { ...planned('MON'), dayOfVisit: 'SAT' }),
    shop(3, { ...planned('SAT', 'TUE'), dayOfVisit: 'MON' }),
    shop(4, { dayOfVisit: 'MON' }),
    shop(5),
    // Moved here in the CRM since the morning: its days are those of the other route.
    shop(6, { plan: { routeId: 'route-b', days: ['MON'], parked: false } }),
    // And one that was moved away, one that was archived, one of an archived customer.
    shop(7, { ...planned('MON'), routeId: 'route-b' }),
    shop(8, { ...planned('MON'), deletedAt: new Date(0) }),
    shop(9, { ...planned('MON'), customer: { id: 'customer-9', deletedAt: new Date(0) } }),
  ];
  vi.stubGlobal('fetch', () => {
    throw new Error('Today asks nobody');
  });
  vi.stubEnv('VERCEL_ENV', '');
  vi.stubEnv('NMWC_ENGINE_URL', 'https://engine.example.test');
  vi.stubEnv('NMWC_ENGINE_KEY_ID', 'made-up');
  vi.stubEnv('NMWC_ENGINE_KEY', 'z'.repeat(43));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a route with a plan', () => {
  it('Today is the shops whose plan has today, whatever day the CRM has for them', async () => {
    render(await today());
    expect(listed()).toEqual(theirs(1, 2));
    expect(screen.getByRole('heading', { name: "Today's visits (2)" })).toBeTruthy();
    expect(screen.getByText('Showing 2 of 2 visits · Page 1 of 1')).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    // The other list has the shops the plan does not name on this route: 4, 5 and 6.
    expect(screen.getByRole('link', { name: 'Branches with no visit day (3)' })).toBeTruthy();
    expect(words()).not.toContain('tell your supervisor');
    // The tile counts his whole route, in the plan or not.
    expect(screen.getByText('Route branches').previousElementSibling!.textContent).toBe('6');
  });

  it('a shop of several days a week is there on each of them', async () => {
    const days = async (day: string) => {
      h.day = day;
      render(await today());
      const shops = listed();
      cleanup();
      return shops;
    };
    expect(await days('THU')).toEqual(theirs(1));
    expect(await days('SAT')).toEqual(theirs(3));
    expect(await days('TUE')).toEqual(theirs(3));
  });

  it('branches with no visit day: the shops the plan has no day for, and what he can do about it', async () => {
    render(await today({ view: 'no-day' }));
    expect(listed()).toEqual(theirs(4, 5, 6));
    expect(screen.getByRole('heading', { name: 'Branches with no visit day (3)' })).toBeTruthy();
    expect(screen.getByText('Showing 3 of 3 branches · Page 1 of 1')).toBeTruthy();
    expect(screen.getByText(`${LINE} ${TELL}`)).toBeTruthy();
    // To set the CRM's day would change nothing on this page.
    expect(words()).not.toMatch(SET_IT);
    expect(screen.getByRole('link', { name: "Today's visits (2)" })).toBeTruthy();
    expect(words()).not.toContain('parked');
  });

  it('a shop that is parked is on neither list, and the one of no day says where they are', async () => {
    h.shops.push(
      shop(10, PARKED),
      // Whatever day the CRM has for it.
      shop(11, { ...PARKED, dayOfVisit: 'MON' }),
      // It says nothing of a shop that was parked on another route and moved here since the morning,
      shop(12, { plan: { routeId: 'route-b', days: [], parked: true } }),
      // nor of one that was moved away, or that the CRM has archived, or its customer.
      shop(13, { ...PARKED, routeId: 'route-b' }),
      shop(14, { ...PARKED, deletedAt: new Date(0) }),
      shop(15, { ...PARKED, customer: { id: 'customer-15', deletedAt: new Date(0) } })
    );
    render(await today());
    expect(listed()).toEqual(theirs(1, 2));
    expect(screen.getByRole('link', { name: 'Branches with no visit day (4)' })).toBeTruthy();
    expect(words()).not.toContain('parked');
    // The tile counts them: 1 to 6, 10, 11 and 12.
    expect(screen.getByText('Route branches').previousElementSibling!.textContent).toBe('9');
    cleanup();

    render(await today({ view: 'no-day' }));
    expect(listed()).toEqual(theirs(4, 5, 6, 12));
    expect(screen.getByRole('heading', { name: 'Branches with no visit day (4)' })).toBeTruthy();
    expect(screen.getByText('Showing 4 of 4 branches · Page 1 of 1')).toBeTruthy();
    expect(screen.getByText(`${LINE} ${TELL}`)).toBeTruthy();
    expect(
      screen.getByText(
        'RoutePro has 2 more branches of your route parked as closed. They have no visit day and are not listed here. If one of them is open, tell your supervisor.'
      )
    ).toBeTruthy();
  });

  it.each([
    ['all the others have a visit day', [shop(1, planned('MON')), shop(2, PARKED)]],
    ['there is no other one', [shop(2, PARKED)]],
  ])('only a parked branch has no day, and that is what it says: %s', async (_what, shops) => {
    h.shops = shops;
    render(await today({ view: 'no-day' }));
    expect(screen.getByRole('heading', { name: 'Branches with no visit day (0)' })).toBeTruthy();
    expect(
      screen.getByText(
        'RoutePro has 1 more branch of your route parked as closed. It has no visit day and is not listed here. If it is open, tell your supervisor.'
      )
    ).toBeTruthy();
    expect(screen.getByText('Every branch has a visit day or is parked')).toBeTruthy();
    expect(
      screen.getByText(
        "RoutePro's plan has a visit day for every branch on your route that is not parked."
      )
    ).toBeTruthy();
    expect(words()).not.toContain('which day you visit');
  });

  it('every branch is in the plan: it says so, and asks him for nothing', async () => {
    h.shops = [shop(1, planned('MON')), shop(2, planned('SAT'))];
    render(await today({ view: 'no-day' }));
    expect(screen.getByText('Every branch has a visit day')).toBeTruthy();
    expect(
      screen.getByText("RoutePro's plan has a visit day for every branch on your route.")
    ).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(words()).not.toContain('tell your supervisor');
    expect(screen.getByText('Showing 0 of 0 branches · Page 1 of 1')).toBeTruthy();
  });

  it('a Friday: the plan has no visits, in simple words', async () => {
    h.day = 'FRI';
    h.shops.push(shop(10, { dayOfVisit: 'FRI' }));
    render(await today());
    expect(listed()).toEqual([]);
    expect(screen.getByRole('heading', { name: "Today's visits (0)" })).toBeTruthy();
    expect(screen.getByText('No visits today')).toBeTruthy();
    expect(
      screen.getByText(
        "Today is Friday, and RoutePro's plan has no visits on a Friday. Open your full customer list to find any customer on your route."
      )
    ).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'All my customers' })).toHaveLength(2);
  });

  it('another day without a visit: it does not speak of a day in the CRM', async () => {
    h.day = 'WED';
    render(await today());
    expect(screen.getByText('No customers scheduled today')).toBeTruthy();
    expect(
      screen.getByText(
        "RoutePro's plan has no visit on your route today. Open your full customer list to find any customer on your route."
      )
    ).toBeTruthy();
    expect(words()).not.toMatch(/flagged|Friday/);
  });

  it('a plan without the day it was read', async () => {
    h.plan = { routeId: 'route-a', planDate: null };
    render(await today());
    expect(screen.getByText('Visit days from RoutePro.')).toBeTruthy();
  });

  it('several pages: the same order, the same numbers, and the line on each', async () => {
    h.shops = Array.from({ length: 205 }, (_, i) => shop(1000 + i, planned('MON'))).reverse();
    render(await today());
    expect(screen.getByRole('heading', { name: "Today's visits (205)" })).toBeTruthy();
    expect(screen.getByText('Showing 200 of 205 visits · Page 1 of 2')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Next' }).getAttribute('href')).toBe('/today?page=2');
    const first = listed();
    cleanup();
    render(await today({ page: '2' }));
    expect(screen.getByText('Showing 5 of 205 visits · Page 2 of 2')).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    expect([...first, ...listed()]).toEqual(
      Array.from({ length: 205 }, (_, i) => `customer-${1000 + i}`)
    );
  });

  it('a route that is switched off: the notice stands as before, over the shops of the plan', async () => {
    h.routeActive = false;
    render(await today());
    expect(screen.getByText(/Until it is active again, you cannot submit/)).toBeTruthy();
    expect(listed()).toEqual(theirs(1, 2));
  });
});

describe('nothing has changed', () => {
  const page = async (search: Record<string, string>) => {
    render(await today(search));
    const { innerHTML } = document.body;
    cleanup();
    return innerHTML;
  };

  it.each([
    ['Today', {}, theirs(3, 4)],
    ['the no-day view', { view: 'no-day' }, theirs(1, 5, 6)],
  ])(
    'for a route without a plan, nor while Qareen is not connected: %s',
    async (_name, search, shops) => {
      h.plan = null;
      render(await today(search));
      expect(listed()).toEqual(shops);
      expect(words()).not.toContain('RoutePro');
      expect(/set the branch's Day of visit/.test(words())).toBe('view' in search);
      cleanup();
      const without = await page(search);
      expect(h.asked.length).toBeGreaterThan(0);
      expect(h.asked).not.toContain('parked');

      // There is a plan, and nobody has connected Qareen here: it is not even looked for.
      h.plan = { routeId: 'route-a', planDate: null };
      vi.stubEnv('NMWC_ENGINE_KEY', '');
      h.asked.length = 0;
      expect(await page(search)).toBe(without);
      expect(h.asked).toEqual([]);
      // Not vacuous: with it the page is another.
      vi.stubEnv('NMWC_ENGINE_KEY', 'z'.repeat(43));
      expect(await page(search)).not.toBe(without);
    }
  );

  it('a route without a plan on which every branch has a day: its words are as they were', async () => {
    h.plan = null;
    h.shops = [shop(1, { dayOfVisit: 'SAT' })];
    render(await today({ view: 'no-day' }));
    expect(screen.getByText('Every branch has a visit day')).toBeTruthy();
    expect(screen.getByText('No branch on your route is missing its visit day.')).toBeTruthy();
    expect(words()).not.toContain('RoutePro');
  });

  it('a Friday without a plan is a day like the others', async () => {
    h.plan = null;
    h.day = 'FRI';
    h.shops = [shop(1, { dayOfVisit: 'SAT' })];
    render(await today());
    expect(screen.getByText('No customers scheduled today')).toBeTruthy();
    expect(screen.getByText(/^No branches on your route are flagged for FRI\./)).toBeTruthy();
  });
});
