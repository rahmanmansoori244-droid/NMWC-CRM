import 'server-only';

/**
 * Qareen (2026-12; owner decision 2026-12-26): the CRM's own copy of RoutePro's plan of visits
 * (RoutePlan, BranchPlan). The morning job hands in what the engine answered
 * (app/api/cron/qareen-morning); Today and the update form read what is kept here. So nobody who
 * opens Today waits for the engine, and an engine that is down changes nothing on it.
 *
 * While Qareen is not connected nothing is read, and the CRM's own visit day counts as before.
 */
import { Prisma } from '@prisma/client';
import { src, withChangeContext } from './change-context';
import { prisma } from './db';
import { engineCustomerCode } from './engine-shop-code';
import { qareenConfigured } from './qareen/config';
import { placePlan, type CrmCustomer, type EnginePlan } from './route-plan';

/** Codes or rows in one statement: far below what one statement may carry. */
const LOT = 1_000;
const CAUSE = { actorId: null, source: src.cron('qareen-morning') } as const;
/**
 * How long a run may wait for a connection, and how long the rest of it may take. The job waits a
 * little longer than both (app/api/cron/qareen-morning), so what it says is what is kept.
 */
const LIMITS = { maxWait: 2_000, timeout: 12_000 } as const;
export const KEEP_PLAN_MS = LIMITS.maxWait + LIMITS.timeout;
/**
 * Prisma looks at its limit between two statements only, so Postgres has two of its own. A shop whose
 * photo is being saved is locked for that moment, and a row about it waits: a wait that lasts is
 * ended. And so is a transaction that nobody goes on with, because a process that has answered may
 * stand still, and every shop of the plan would stay locked against its photos. The old plan stays
 * then, and tomorrow is another morning.
 */
const SET_LIMITS = Prisma.sql`
  SELECT set_config('statement_timeout', '10000', true),
         set_config('idle_in_transaction_session_timeout', '5000', true)`;

export type KeptPlan = {
  /** `held`: the answer was empty, or much smaller than what is kept. That stays. */
  outcome: 'replaced' | 'unchanged' | 'held';
  /** The shops of the plan that is kept now: those with a visit, and those that are parked. */
  shops: number;
  parked: number;
  /** Rows of a visit in the answer whose shop the CRM does not have, or has on another route. */
  notFound: number;
  otherRoute: number;
};

/**
 * Puts the plan in the place of the one that is kept: all of it in one transaction, and only when
 * something has changed. The plan can be the same and the CRM's shops not: a new shop, one that was
 * archived, one on another route.
 */
export async function keepPlan(plan: EnginePlan | null): Promise<KeptPlan> {
  return withChangeContext(
    prisma,
    CAUSE,
    async (tx): Promise<KeptPlan> => {
      await tx.$executeRaw(SET_LIMITS);
      // Two runs at once: the second waits here, and then finds what the first has kept, and the
      // CRM's shops as they are by then.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('nmwc:route-plan', 42))`;
      const placed = plan && placePlan(plan, ...(await crmShopsOf(tx, plan)));
      const { notFound, otherRoute } = placed ?? { notFound: 0, otherRoute: 0 };
      const routes = await tx.routePlan.findMany({
        select: { routeId: true, version: true, planDate: true },
      });
      const shops = await tx.branchPlan.findMany({
        select: {
          branchId: true,
          routeId: true,
          days: true,
          parked: true,
          branch: {
            select: { routeId: true, deletedAt: true, customer: { select: { deletedAt: true } } },
          },
        },
      });
      const visited = shops.filter((s) => !s.parked);
      const stays = (outcome: 'unchanged' | 'held'): KeptPlan => ({
        outcome,
        shops: visited.length,
        parked: shops.length - visited.length,
        notFound,
        otherRoute,
      });

      if (!plan || !placed || placed.shops.length === 0) {
        return stays(routes.length > 0 ? 'held' : 'unchanged');
      }
      const planDate = plan.planDate === null ? null : new Date(`${plan.planDate}T00:00:00.000Z`);
      const wanted = placed.routeIds.map((routeId) => ({
        routeId,
        version: plan.version,
        planDate,
      }));
      // Only a parked shop has no day (CHECK BranchPlan_days_check): the days tell the two apart.
      const wantedShops = [
        ...placed.shops,
        ...placed.parked.map((s) => ({ ...s, days: [], parked: true })),
      ];
      if (asText(wanted, wantedShops) === asText(routes, shops)) return stays('unchanged');
      // Much smaller than what Today can show now. A shop that was archived or has another route
      // since then is on nobody's list any more, and does not count. Nor does a parked one, here or
      // there: many of them must not hide that the visits are gone.
      const shown = visited.filter(
        ({ routeId, branch: b }) => b.routeId === routeId && !b.deletedAt && !b.customer.deletedAt
      );
      if (placed.shops.length * 2 < shown.length) return stays('held');

      // The shops go with their route (ON DELETE CASCADE).
      await tx.routePlan.deleteMany({});
      await tx.routePlan.createMany({ data: wanted });
      for (const some of inLots(wantedShops)) await tx.branchPlan.createMany({ data: some });
      return {
        outcome: 'replaced',
        shops: placed.shops.length,
        parked: placed.parked.length,
        notFound,
        otherRoute,
      };
    },
    LIMITS
  );
}

/** The CRM's routes, and the customers the plan names, with all their shops. */
async function crmShopsOf(
  tx: Prisma.TransactionClient,
  plan: EnginePlan
): Promise<[{ id: string; code: string }[], CrmCustomer[]]> {
  const routes = await tx.route.findMany({ select: { id: true, code: true } });
  const customers: CrmCustomer[] = [];
  const rows = [...plan.rows, ...(plan.noVisit ?? [])];
  const codes = [...new Set(rows.map((r) => engineCustomerCode(r.customerNo)))];
  // Customer.nmwcCode (unique) and Customer.temixCode are indexed, and Branch by customerId.
  for (const some of inLots(codes)) {
    const found = await tx.customer.findMany({
      where: { OR: [{ nmwcCode: { in: some } }, { temixCode: { in: some } }], deletedAt: null },
      select: {
        nmwcCode: true,
        temixCode: true,
        branches: {
          where: { deletedAt: null },
          select: { id: true, branchCode: true, routeId: true },
        },
      },
    });
    customers.push(...found);
  }
  return [routes, customers];
}

const inLots = <T>(xs: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(xs.length / LOT) }, (_, i) => xs.slice(i * LOT, (i + 1) * LOT));

type RouteRow = { routeId: string; version: string; planDate: Date | null };
type ShopRow = { branchId: string; routeId: string; days: readonly string[] };
/** A whole plan as one text: two are the same plan when their texts are. */
const asText = (routes: readonly RouteRow[], shops: readonly ShopRow[]): string =>
  [
    ...routes.map((r) => JSON.stringify([r.routeId, r.version, r.planDate])).sort(),
    ...shops.map((s) => JSON.stringify([s.branchId, s.routeId, s.days])).sort(),
  ].join('\n');

/** The plan of the route a salesman owns, or null: then the CRM's own visit day counts. */
export async function planOfOwnRoute(
  userId: string
): Promise<{ routeId: string; planDate: Date | null } | null> {
  if (!qareenConfigured()) return null;
  return prisma.routePlan.findFirst({
    where: { route: { owner: { id: userId } } },
    select: { routeId: true, planDate: true },
  });
}

/** Those of the routes that have a plan. */
export async function routesWithPlan(routeIds: readonly string[]): Promise<Set<string>> {
  if (!qareenConfigured() || routeIds.length === 0) return new Set();
  const found = await prisma.routePlan.findMany({
    where: { routeId: { in: [...routeIds] } },
    select: { routeId: true },
  });
  return new Set(found.map((r) => r.routeId));
}
