/**
 * Qareen (2026-12): RoutePro's plan in the CRM's own tables, for the tests of what keeps it
 * (lib/route-plan-db.ts keepPlan) and of the morning job. On Postgres: tests/integration/route-plan.test.tsx.
 *
 * The stand-in keeps the rules of the tables that keepPlan leans on: one plan a route and one row a
 * shop, no shop without its route's plan, a day or the mark that it is parked and never both, the
 * shops go when their route's plan does, and a transaction that fails leaves everything as it was.
 * Every write is counted.
 */
import { findCustomers, type FindCustomers } from './his-customers';

type Row = Record<string, unknown>;
export type RoutePlanRow = { routeId: string; version: string; planDate: Date | null };
export type BranchPlanRow = { branchId: string; routeId: string; days: string[]; parked: boolean };
export type PlanTables = {
  routes: { id: string; code: string }[];
  /** As tests/support/his-customers.ts makes them. */
  customers: Row[];
  routePlans: RoutePlanRow[];
  branchPlans: BranchPlanRow[];
  /** What was asked and done, in its order: 'customers 1000', 'lock', 'delete', 'shops 1000'. */
  done: string[];
  /** The step at which the database fails ('shops 2'), and what it says. */
  failAt: string | null;
  error: Error;
  /** The step at which it takes the question and does not answer: never, or not before `until`. */
  hangsAt: string | null;
  until: Promise<unknown>;
  /** The limits that the transaction was given. */
  limits: { maxWait?: number; timeout?: number };
};

export const planTables = (more: Partial<PlanTables> = {}): PlanTables => ({
  routes: [],
  customers: [],
  routePlans: [],
  branchPlans: [],
  done: [],
  failAt: null,
  error: new Error('the database is away'),
  hangsAt: null,
  until: new Promise<never>(() => {}),
  limits: {},
  ...more,
});

const WRITES = /^(delete|routes|shops)\b/;
export const writesOf = (t: PlanTables): string[] => t.done.filter((d) => WRITES.test(d));

/** The part of the Prisma client that keepPlan uses. */
export function planClient(t: PlanTables) {
  const step = async (what: string) => {
    t.done.push(what);
    if (t.failAt === what) throw t.error;
    if (t.hangsAt === what) await t.until;
  };
  const branches = () => t.customers.flatMap((c) => c.branches as Row[]);
  const customerOf = (branchId: string) =>
    t.customers.find((c) => (c.branches as Row[]).some((b) => b.id === branchId));
  const tx = {
    $executeRaw: async (sql: TemplateStringsArray | { sql: string }) => {
      const text = 'sql' in sql ? sql.sql : sql.join('?');
      await step(
        /advisory/.test(text) ? 'lock' : /statement_timeout/.test(text) ? 'time limit' : 'cause'
      );
      return 0;
    },
    route: { findMany: async () => t.routes },
    customer: {
      findMany: async (q: FindCustomers) => {
        const or = (q.where as { OR: { nmwcCode?: { in: string[] } }[] }).OR;
        await step(`customers ${or[0]!.nmwcCode!.in.length}`);
        return findCustomers(t.customers, q);
      },
    },
    routePlan: {
      findMany: async () => {
        await step('read');
        return structuredClone(t.routePlans);
      },
      deleteMany: async () => {
        await step('delete');
        t.routePlans = [];
        t.branchPlans = [];
      },
      createMany: async ({ data }: { data: RoutePlanRow[] }) => {
        await step(`routes ${data.length}`);
        for (const r of data) {
          if (!t.routes.some((x) => x.id === r.routeId)) throw new Error('no such route');
          if (t.routePlans.some((x) => x.routeId === r.routeId)) throw new Error('a route twice');
          t.routePlans.push(structuredClone(r));
        }
      },
    },
    branchPlan: {
      findMany: async () =>
        structuredClone(t.branchPlans).map((s) => {
          const { routeId, deletedAt } = branches().find((b) => b.id === s.branchId)!;
          const customer = { deletedAt: customerOf(s.branchId)!.deletedAt };
          return { ...s, branch: { routeId, deletedAt, customer } };
        }),
      createMany: async ({ data }: { data: Omit<BranchPlanRow, 'parked'>[] }) => {
        await step(`shops ${data.length}`);
        const kept = new Set(t.branchPlans.map((s) => s.branchId));
        for (const s of data.map((x): BranchPlanRow => ({ parked: false, ...x }))) {
          if (kept.has(s.branchId)) throw new Error('a shop twice');
          if (!t.routePlans.some((r) => r.routeId === s.routeId)) throw new Error('no such plan');
          if (s.days.length > 0 === s.parked) throw new Error('BranchPlan_days_check');
          kept.add(s.branchId);
          t.branchPlans.push(structuredClone(s));
        }
      },
    },
  };
  return {
    $transaction: async <T>(
      work: (c: typeof tx) => Promise<T>,
      limits: PlanTables['limits'] = {}
    ): Promise<T> => {
      t.limits = limits;
      const before = structuredClone([t.routePlans, t.branchPlans] as const);
      try {
        return await work(tx);
      } catch (err) {
        [t.routePlans, t.branchPlans] = before;
        throw err;
      }
    },
  };
}
