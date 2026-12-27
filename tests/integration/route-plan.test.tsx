// @vitest-environment node
/**
 * Qareen (2026-12; owner decision 2026-12-26) on Postgres: RoutePro's plan of visits, as the morning
 * job keeps it (lib/route-plan-db.ts keepPlan), and Today, which lists its shops. The page is the
 * real one, on real rows.
 *
 *   - the plan is replaced as a whole or not at all: an answer that is empty or much smaller, a rule
 *     of the database that says no in the middle, two runs at once, a run that stands still;
 *   - nothing is written when nothing has changed, and never a row of Branch or of its history;
 *   - a shop that has another route, or was archived, since the morning is on nobody's Today by the
 *     old plan;
 *   - a shop that RoutePro has parked as closed is on neither of his lists, and no other shop of the
 *     route is lost by it or told twice;
 *   - the runtime role can replace the plan, and cannot take a shop out of it.
 *
 *   RUN_ROUTE_PLAN=1 DATABASE_URL=… DIRECT_URL=… npx vitest run tests/integration/route-plan.test.tsx
 *
 * Synthetic rows only (the accountability world), removed again. RoutePlan and BranchPlan are this
 * suite's alone: it empties them. Never production.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Prisma, PrismaClient } from '@prisma/client';
import { contextClient, src } from '@/lib/change-context';
import {
  PLAN_DAYS,
  type EnginePlan,
  type NoVisitRow,
  type PlanDay,
  type PlanRow,
} from '@/lib/route-plan';
import {
  assertNotProductionEnv,
  buildWorld,
  tearDownWorld,
  type World,
} from '../support/accountability-fixture';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const ENABLED = process.env.RUN_ROUTE_PLAN === '1' && !!process.env.DATABASE_URL;

const h = vi.hoisted(() => ({ me: '', day: 'SAT' }));
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: h.me, role: 'SALESMAN' } }) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ refresh: () => {} }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/lib/tz', async (original) => ({
  ...(await original<typeof import('@/lib/tz')>()),
  omanDayOfWeek: () => h.day,
}));

type Work = (tx: Prisma.TransactionClient) => Promise<unknown>;
/** Something that is waited for, and how to say that it is there. */
const gate = () => {
  let open = () => {};
  const opened = new Promise<void>((done) => (open = done));
  return { open, opened };
};

describe.skipIf(!ENABLED)('RoutePro’s plan of visits', () => {
  let prisma: PrismaClient;
  let keepPlan: (typeof import('@/lib/route-plan-db'))['keepPlan'];
  let w: World;
  let db: ReturnType<typeof contextClient>;
  let codeOfB = '';
  let salesmanB = '';
  /** The shops by a letter, which stands in their address: "ZZ place A". */
  const shop: Record<string, string> = {};

  const row = (
    letter: string,
    branchCode: string | null,
    days: string,
    route = `${w.sfx.toUpperCase()}R`
  ): PlanRow => ({
    route,
    customerNo: `${w.sfx}${letter}`,
    branchCode,
    days: days.split(',').filter(Boolean) as PlanDay[],
  });
  /** A row without a visit: the shop is parked, or it is on no day at all. */
  const closed = (letter: string, branchCode: string | null, parked = true): NoVisitRow => {
    const { route, customerNo } = row(letter, branchCode, '');
    return { route, customerNo, branchCode, parked };
  };
  /** A and its branch MQ1 (B) on his route, C on the other; D is in nobody's plan. */
  const plan = (more: Partial<EnginePlan> = {}): EnginePlan => ({
    version: 'v1',
    planDate: '2031-02-28',
    routes: [`${w.sfx.toUpperCase()}R`, codeOfB],
    rows: [row('A', null, 'SAT,TUE'), row('A', 'MQ1', 'WED'), row('C', null, 'SAT', codeOfB)],
    ...more,
  });
  const kept = async () => ({
    routes: await prisma.routePlan.findMany({ orderBy: { routeId: 'asc' } }),
    shops: await prisma.branchPlan.findMany({ orderBy: { branchId: 'asc' } }),
  });
  const daysOf = async () =>
    Object.fromEntries(
      (await prisma.branchPlan.findMany()).map((s) => [
        Object.keys(shop).find((letter) => shop[letter] === s.branchId),
        s.parked ? 'parked' : s.days.join(','),
      ])
    );
  /** What he reads on Today, and the letters of the shops on it. */
  const today = async (day: string, search: Record<string, string> = {}, who = w.salesman) => {
    Object.assign(h, { me: who, day });
    const { default: TodayPage } = await import('@/app/(app)/today/page');
    const html = renderToStaticMarkup(await TodayPage({ searchParams: Promise.resolve(search) }));
    const text = html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, ' ');
    return { text, shops: [...text.matchAll(/ZZ place ([A-Z])/g)].map((m) => m[1]!) };
  };
  const NO_DAY = { view: 'no-day' };

  beforeAll(async () => {
    assertNotProductionEnv();
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('NMWC_ENGINE_URL', 'https://engine.example.test');
    vi.stubEnv('NMWC_ENGINE_KEY_ID', 'made-up');
    vi.stubEnv('NMWC_ENGINE_KEY', 'z'.repeat(43));
    vi.stubGlobal('fetch', () => {
      throw new Error('nobody is asked here');
    });
    ({ prisma } = await import('@/lib/db'));
    ({ keepPlan } = await import('@/lib/route-plan-db'));
    w = await buildWorld(prisma, 'plan');
    db = contextClient(prisma, { actorId: null, source: src.test('route-plan') });
    codeOfB = `${w.sfx.toUpperCase()}S`;
    const routeB = await db.route.create({
      data: { code: codeOfB, name: `Plan route ${w.sfx}`, regionId: w.regionA },
    });
    w.routes.push(routeB.id);
    salesmanB = (
      await db.user.create({
        data: {
          username: `${w.sfx}.s2`,
          fullName: 'ZZ Second',
          role: 'SALESMAN',
          passwordHash: 'x',
          ownedRouteId: routeB.id,
        },
      })
    ).id;
    w.users.push(salesmanB);

    const make = async (letter: string, day: 'SAT' | 'MON' | null, ...branches: string[]) => {
      const nmwcCode = `${w.sfx}${letter}`.toUpperCase();
      const customer = await db.customer.create({
        data: { nmwcCode, legalName: `ZZ ${nmwcCode}`, paymentTerms: 'CASH' },
      });
      w.customers.push(customer.id);
      for (const [i, code] of ['01', ...branches].entries()) {
        const own = String.fromCharCode(letter.charCodeAt(0) + i);
        const branch = await db.branch.create({
          data: {
            customerId: customer.id,
            branchCode: `${nmwcCode}-${code}`,
            branchName: `ZZ ${own}`,
            routeId: letter === 'C' ? routeB.id : w.route,
            regionId: w.regionA,
            address: `ZZ place ${own}`,
            status: 'ACTIVE',
            dayOfVisit: day,
          },
        });
        shop[own] = branch.id;
        w.branches.push(branch.id);
      }
    };
    // The CRM's own days: two on a Monday, D on a Saturday, C on none.
    await make('A', 'MON', 'MQ1');
    await make('C', null);
    await make('D', 'SAT');
    // The world's own shop is out of the way.
    await db.branch.update({ where: { id: w.branch }, data: { deletedAt: new Date() } });
  });

  beforeEach(async () => {
    await prisma.routePlan.deleteMany({});
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (!prisma) return;
    await prisma.routePlan.deleteMany({});
    if (w) await tearDownWorld(prisma, w);
    await prisma.$disconnect();
  });

  it('without a plan Today is the CRM’s own day; with one it is the plan’s shops, on each of their days', async () => {
    expect((await today('SAT')).shops).toEqual(['D']);
    expect((await today('MON')).shops).toEqual(['A', 'B']);
    expect((await today('SAT', NO_DAY)).shops).toEqual([]);

    expect(await keepPlan(plan())).toEqual({
      outcome: 'replaced',
      shops: 3,
      parked: 0,
      notFound: 0,
      otherRoute: 0,
    });
    expect(await daysOf()).toEqual({ A: 'SAT,TUE', B: 'WED', C: 'SAT' });
    for (const [day, shops] of Object.entries({ SAT: ['A'], TUE: ['A'], WED: ['B'], MON: [] })) {
      const page = await today(day);
      expect([day, page.shops]).toEqual([day, shops]);
      expect(page.text).toContain(`Today's visits (${shops.length})`);
      expect(page.text).toContain('Visit days from RoutePro, plan of 28 Feb 2031.');
      expect(page.text).toContain('Branches with no visit day (1)');
    }
    const without = await today('SAT', NO_DAY);
    expect(without.shops).toEqual(['D']);
    expect(without.text).toContain('tell your supervisor which day you visit them');
    expect((await today('FRI')).text).toContain("RoutePro's plan has no visits on a Friday");
    // Each man his own route.
    expect((await today('SAT', {}, salesmanB)).shops).toEqual(['C']);
  });

  it('a shop that is parked by itself does not get the days of its customer, and is on neither list', async () => {
    const rows = [row('A', null, 'SAT,TUE'), row('C', null, 'SAT', codeOfB)];
    // D is on no day in RoutePro: that is a shop without a day, and not a parked one.
    const noVisit = [closed('A', 'MQ1'), closed('D', null, false)];
    const counts = { shops: 2, parked: 1, notFound: 0, otherRoute: 0 };
    expect(await keepPlan(plan({ rows, noVisit }))).toEqual({ outcome: 'replaced', ...counts });
    expect(await daysOf()).toEqual({ A: 'SAT,TUE', B: 'parked', C: 'SAT' });
    const visited = new Set<string>();
    for (const day of PLAN_DAYS) {
      const page = await today(day);
      for (const letter of page.shops) visited.add(letter);
      expect(page.text).toContain('Branches with no visit day (1)');
      expect(page.text).not.toContain('parked');
    }
    const page = await today('SAT', NO_DAY);
    expect(page.text).toContain(
      'RoutePro has 1 more branch of your route parked as closed. It has no visit day and is not listed here. If it is open, tell your supervisor.'
    );
    // Every shop of his route is told once: A on its days, D without one, and one that is parked.
    expect([[...visited], page.shops]).toEqual([['A'], ['D']]);
    expect(page.text).toContain('3 Route branches');

    // An older engine again: B is one of those that the plain row stands for, as before.
    expect(await keepPlan(plan({ rows }))).toMatchObject({ outcome: 'replaced', parked: 0 });
    expect(await daysOf()).toEqual({ A: 'SAT,TUE', B: 'SAT,TUE', C: 'SAT' });
  });

  it('all the others have a day: the no-day view says so, and says where the parked ones are', async () => {
    const rows = [row('A', 'MQ1', 'WED'), row('C', null, 'SAT', codeOfB)];
    await keepPlan(plan({ rows, noVisit: [closed('A', null), closed('D', null)] }));
    const page = await today('SAT', NO_DAY);
    expect(page.shops).toEqual([]);
    expect(page.text).toContain('Branches with no visit day (0)');
    expect(page.text).toContain(
      'RoutePro has 2 more branches of your route parked as closed. They have no visit day and are not listed here. If one of them is open, tell your supervisor.'
    );
    expect(page.text).toContain('Every branch has a visit day or is parked');
    expect(page.text).toContain('for every branch on your route that is not parked.');
    // The other man reads nothing of it.
    expect((await today('SAT', NO_DAY, salesmanB)).text).not.toContain('parked');
  });

  it('Qareen is not connected: Today is the CRM’s own day, whatever is kept', async () => {
    await keepPlan(plan());
    vi.stubEnv('NMWC_ENGINE_KEY', '');
    try {
      const page = await today('SAT');
      expect(page.shops).toEqual(['D']);
      expect(page.text).not.toContain('RoutePro');
    } finally {
      vi.stubEnv('NMWC_ENGINE_KEY', 'z'.repeat(43));
    }
  });

  it('writes no row of a shop, and none of its history', async () => {
    const all = { id: { in: w.branches } };
    const state = async () => ({
      shops: await prisma.branch.findMany({ where: all, orderBy: { id: 'asc' } }),
      history: await prisma.branchHistory.count({ where: { branchId: { in: w.branches } } }),
    });
    const before = await state();
    await keepPlan(plan());
    await keepPlan(plan({ version: 'v2', rows: [row('A', null, 'MON'), row('D', null, 'MON')] }));
    expect(await state()).toEqual(before);
  });

  it('the same plan again: not one row is written', async () => {
    /** Where each row stands, and the transaction that wrote it. */
    const written = () =>
      prisma.$queryRaw`
        SELECT "id", xmin::text AS tx, ctid::text AS at FROM "RoutePlan"
        UNION ALL SELECT "id", xmin::text, ctid::text FROM "BranchPlan" ORDER BY 1`;
    const noVisit = [closed('D', null)];
    await keepPlan(plan({ noVisit }));
    const before = await written();
    expect(await keepPlan(plan({ noVisit }))).toMatchObject({ outcome: 'unchanged', shops: 3 });
    expect(await written()).toEqual(before);
    // The other half: another version is written anew.
    expect(await keepPlan(plan({ version: 'v2', noVisit }))).toMatchObject({ outcome: 'replaced' });
    expect(await written()).not.toEqual(before);
  });

  it('an empty answer, or one of fewer than half of the visited shops: the old plan stays, whole', async () => {
    await keepPlan(plan({ noVisit: [closed('D', null)] }));
    const before = await kept();
    const empty = plan({ version: 'v2', rows: [] });
    const small = plan({ version: 'v2', rows: [row('A', 'MQ1', 'THU')] });
    // Shops that are parked do not stand in for visits, however many there are.
    const noVisit = [closed('A', null), closed('D', null)];
    for (const answer of [null, empty, small, { ...empty, noVisit }, { ...small, noVisit }]) {
      expect(await keepPlan(answer)).toMatchObject({ outcome: 'held', shops: 3, parked: 1 });
      expect(await kept()).toEqual(before);
    }
    // Nor do those that are kept count as visits, when an answer has none of them any more.
    await prisma.routePlan.deleteMany({});
    await keepPlan({ ...small, noVisit });
    const alone = { ...small, version: 'v3' };
    expect(await keepPlan(alone)).toMatchObject({ outcome: 'replaced', shops: 1, parked: 0 });
  });

  it('the database itself: a shop has a day at least, or it is parked, and never both', async () => {
    await keepPlan(plan());
    const put = (days: string, parked: string) =>
      prisma.$executeRawUnsafe(
        `UPDATE "BranchPlan" SET "days" = ${days}, "parked" = ${parked} WHERE "branchId" = $1`,
        shop.A!
      );
    for (const days of ['NULL', "'{}'"]) {
      await expect(put(days, 'false'), days).rejects.toThrow(/BranchPlan_days_check/);
    }
    await expect(put("'{SAT}'", 'true')).rejects.toThrow(/BranchPlan_days_check/);
    // A mark that is neither yes nor no (not_null_violation): a CHECK would let it pass.
    await expect(put("'{SAT}'", 'NULL')).rejects.toThrow(/23502/);
    expect(await put("'{}'", 'true')).toBe(1);
    expect(await put("'{SAT,TUE}'", 'false')).toBe(1);
  });

  it('the database says no in the middle of it: the old plan stays, whole', async () => {
    await keepPlan(plan());
    const before = await kept();
    // A shop without a day would be on no list of Today: BranchPlan_days_check.
    const broken = plan({ version: 'v2', rows: [row('A', null, 'SAT'), row('A', 'MQ1', '')] });
    await expect(keepPlan(broken)).rejects.toThrow(/BranchPlan_days_check/);
    expect(await kept()).toEqual(before);
    expect((await today('SAT')).shops).toEqual(['A']);
  });

  it('two runs at once: one plan, whole, and neither run fails', async () => {
    const same = await Promise.all([keepPlan(plan()), keepPlan(plan())]);
    expect(same.map((k) => k.outcome).sort()).toEqual(['replaced', 'unchanged']);

    const noVisit = [closed('A', 'MQ1')];
    const rows = [row('A', null, 'THU'), row('D', null, 'THU')];
    const other = plan({ version: 'v2', rows, noVisit });
    await Promise.all([keepPlan(plan({ version: 'v3' })), keepPlan(other)]);
    const { routes } = await kept();
    const versions = [...new Set(routes.map((r) => r.version))];
    expect(versions).toHaveLength(1);
    expect(await daysOf()).toEqual(
      versions[0] === 'v2'
        ? { A: 'THU', B: 'parked', D: 'THU' }
        : { A: 'SAT,TUE', B: 'WED', C: 'SAT' }
    );
  });

  it('a run that waits for another one goes by the CRM’s shops as they are when its turn comes', async () => {
    await keepPlan(plan());
    const locked = gate();
    const released = gate();
    const first = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('nmwc:route-plan', 42))`;
        locked.open();
        await released.opened;
      },
      { timeout: 60_000 }
    );
    const waiting = () => prisma.$queryRaw<unknown[]>`
      SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    const putA = (routeId: string) =>
      db.branch.update({ where: { id: shop.A! }, data: { routeId } });
    try {
      await Promise.race([locked.opened, first]);
      const second = keepPlan(plan({ version: 'v2' }));
      await vi.waitFor(async () => expect(await waiting()).toHaveLength(1), { timeout: 10_000 });
      await putA(w.routes[1]!);
      released.open();
      expect(await second).toEqual({
        outcome: 'replaced',
        shops: 2,
        parked: 0,
        notFound: 0,
        otherRoute: 1,
      });
      expect(await daysOf()).toEqual({ B: 'WED', C: 'SAT' });
    } finally {
      released.open();
      await first;
      await putA(w.route);
    }
  });

  it('a run that stands still in the middle: Postgres ends it, and no shop stays locked', async () => {
    await keepPlan(plan());
    const before = await kept();
    const written = gate();
    const awake = gate();
    /** A server that has answered may stand still: nothing runs in it, not even Prisma's own limit. */
    const standsStill = (work: Work) =>
      prisma.$transaction(
        async (tx) => {
          await work(tx);
          written.open();
          await awake.opened;
        },
        { timeout: 120_000 }
      );
    vi.doMock('@/lib/db', () => ({ prisma: { $transaction: standsStill } }));
    vi.resetModules();
    try {
      const { keepPlan: keepAndStop } = await import('@/lib/route-plan-db');
      const run = keepAndStop(plan({ version: 'v2' })).catch((err: unknown) => err);
      const came = await Promise.race([written.opened.then(() => 'written'), run]);
      expect(came).toBe('written');
      // A new photo of the shop takes its row for itself (services/photos.ts). It waits this long here.
      const photo = prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '15s'`;
          return tx.$queryRaw`SELECT "id" FROM "Branch" WHERE "id" = ${shop.A!} FOR UPDATE`;
        },
        { timeout: 30_000 }
      );
      await expect(photo).resolves.toEqual([{ id: shop.A }]);
      awake.open();
      expect(await run).toBeInstanceOf(Error);
    } finally {
      awake.open();
      vi.doUnmock('@/lib/db');
      vi.resetModules();
    }
    expect(await kept()).toEqual(before);
    expect(await keepPlan(plan({ version: 'v2' }))).toMatchObject({ outcome: 'replaced' });
  });

  it('a shop that gets another route, or is archived, leaves his Today at once, and the plan the next morning', async () => {
    const [, routeB] = w.routes;
    const put = (id: string, data: Prisma.BranchUncheckedUpdateInput) =>
      db.branch.update({ where: { id }, data });
    await keepPlan(plan());
    await put(shop.A!, { routeId: routeB });
    try {
      expect((await today('SAT')).shops).toEqual([]);
      // On its new route it has no day until a plan of that route names it.
      expect((await today('SAT', {}, salesmanB)).shops).toEqual(['C']);
      expect((await today('SAT', NO_DAY, salesmanB)).shops).toEqual(['A']);
      expect(await keepPlan(plan())).toEqual({
        outcome: 'replaced',
        shops: 2,
        parked: 0,
        notFound: 0,
        otherRoute: 1,
      });
      expect(await daysOf()).toEqual({ B: 'WED', C: 'SAT' });
      const moved = plan({ version: 'v2', rows: [row('A', null, 'SUN', codeOfB)] });
      expect(await keepPlan(moved)).toMatchObject({ outcome: 'replaced', shops: 1 });
      expect((await today('SUN', {}, salesmanB)).shops).toEqual(['A']);
    } finally {
      await put(shop.A!, { routeId: w.route });
    }

    // One that is parked too: of the route it has now, no plan says that.
    await keepPlan(plan({ noVisit: [closed('D', null)] }));
    await put(shop.D!, { routeId: routeB });
    try {
      expect((await today('SAT', NO_DAY)).text).not.toContain('parked');
      const there = await today('SAT', NO_DAY, salesmanB);
      expect(there.shops).toEqual(['D']);
      expect(there.text).not.toContain('parked');
    } finally {
      await put(shop.D!, { routeId: w.route });
    }

    await keepPlan(plan({ version: 'v3' }));
    await put(shop.B!, { deletedAt: new Date() });
    try {
      expect((await today('WED')).shops).toEqual([]);
      expect(await keepPlan(plan({ version: 'v3' }))).toMatchObject({
        outcome: 'replaced',
        shops: 2,
        notFound: 1,
      });
    } finally {
      await put(shop.B!, { deletedAt: null });
    }
  });

  it('a route or a shop that is deleted takes its rows with it, and is not held by them', async () => {
    const customer = await db.customer.create({
      data: { nmwcCode: `${w.sfx.toUpperCase()}E`, legalName: 'ZZ gone', paymentTerms: 'CASH' },
    });
    w.customers.push(customer.id);
    const route = await db.route.create({
      data: { code: `${w.sfx.toUpperCase()}T`, name: `Gone ${w.sfx}`, regionId: w.regionA },
    });
    w.routes.push(route.id);
    const branch = await db.branch.create({
      data: {
        customerId: customer.id,
        branchCode: `${w.sfx.toUpperCase()}E-01`,
        branchName: 'ZZ E',
        routeId: route.id,
        regionId: w.regionA,
        address: 'ZZ place E',
        status: 'ACTIVE',
      },
    });
    w.branches.push(branch.id);
    const more = [row('E', null, 'SAT', route.code)];
    await keepPlan(
      plan({ routes: [...plan().routes, route.code], rows: [...plan().rows, ...more] })
    );
    const count = async () => [await prisma.routePlan.count(), await prisma.branchPlan.count()];
    expect(await count()).toEqual([3, 4]);
    await db.branch.delete({ where: { id: branch.id } });
    expect(await count()).toEqual([3, 3]);
    await db.route.delete({ where: { id: route.id } });
    expect(await count()).toEqual([2, 3]);
  });

  it('the runtime role: the job can replace the plan, and nobody can empty it shop by shop', async () => {
    const [role] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'nmwc_app'`;
    if (role!.n === 0) return; // set up by app-role.ts in CI and in the local run
    const asApp = (work: Work, options?: { maxWait?: number; timeout?: number }) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL ROLE nmwc_app');
        return work(tx);
      }, options);
    vi.doMock('@/lib/db', () => ({ prisma: { $transaction: asApp } }));
    vi.resetModules();
    try {
      const { keepPlan: keepAsApp } = await import('@/lib/route-plan-db');
      expect(await keepAsApp(plan())).toMatchObject({ outcome: 'replaced', shops: 3 });
      const rows = [row('A', null, 'MON'), row('A', 'MQ1', 'MON')];
      const next = plan({ version: 'v2', rows, noVisit: [closed('D', null)] });
      expect(await keepAsApp(next)).toMatchObject({ outcome: 'replaced', shops: 2, parked: 1 });
      expect(await daysOf()).toEqual({ A: 'MON', B: 'MON', D: 'parked' });
    } finally {
      vi.doUnmock('@/lib/db');
      vi.resetModules();
    }
    for (const sql of [
      'DELETE FROM "BranchPlan"',
      'TRUNCATE "BranchPlan"',
      'TRUNCATE "RoutePlan" CASCADE',
      'ALTER TABLE "RoutePlan" ADD COLUMN "x" TEXT',
    ]) {
      await expect(
        asApp((tx) => tx.$executeRawUnsafe(sql)),
        sql
      ).rejects.toThrow(/permission denied|must be owner/);
    }
    expect(await prisma.branchPlan.count()).toBe(3);
  });
});
