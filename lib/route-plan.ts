/**
 * Qareen (2026-12; owner decision 2026-12-26): RoutePro is the master of the visit day, and Today
 * lists the shops of its plan. Which shops of the CRM a plan means, and on which days. PURE; the
 * database is lib/route-plan-db.ts's.
 *
 * The plan has the ERP's codes: a route, a customer number, a branch code or none, and the days of
 * a week. A shop is found as the card "customer data to update" finds one (lib/engine-shop-code.ts,
 * lib/his-shops.ts), and it counts only on the route that the CRM has it on: Today is a salesman's
 * own route. What is left out is counted, never named.
 *
 * A row without a branch code stands for the head office, and for every branch of that customer on
 * that route that has no row of its own there.
 *
 * The plan also names shops that nobody visits (`noVisit`), most of them parked: RoutePro keeps a
 * closed shop on the Friday alone. Their rows mean a shop in the same way, so a branch that is
 * parked by itself does not get the days of its customer's plain row. A visit goes before a parking.
 */
import type { DayOfWeek } from '@prisma/client';
import { APP_CUSTOMER_CODE, formatBranchCode } from './codes';
import { engineCustomerCode, shopOf, type EngineShop } from './engine-shop-code';
import { capitalCode } from './import-shop-code';

/** The working week, in its order: the plan has no visit on a Friday. */
export const PLAN_DAYS = [
  'SAT',
  'SUN',
  'MON',
  'TUE',
  'WED',
  'THU',
] as const satisfies readonly DayOfWeek[];
export type PlanDay = (typeof PLAN_DAYS)[number];

/** A shop on a route. `branchCode`: null in a row without one. */
export type PlanRow = EngineShop & { route: string; days: PlanDay[] };
/** A shop without a visit: `parked` on the Friday, or on no day at all. */
export type NoVisitRow = EngineShop & { route: string; parked: boolean };
type AnyRow = PlanRow | NoVisitRow;
const isVisit = (row: AnyRow): row is PlanRow => 'days' in row;
/** RoutePro's plan, as the engine sends it (lib/qareen/schema.ts parsePlan). */
export type EnginePlan = {
  /** It changes when, and only when, a route or a row does. */
  version: string;
  /** The day on which RoutePro was read, YYYY-MM-DD. */
  planDate: string | null;
  /** Every route that has a plan, also one without a visit from Saturday to Thursday. */
  routes: string[];
  rows: PlanRow[];
  /** An older engine does not send it. */
  noVisit?: NoVisitRow[];
};

type CrmShop = { id: string; branchCode: string; routeId: string };
/** A customer that is not archived, with all its shops that are not, on whatever route. */
export type CrmCustomer = { nmwcCode: string; temixCode: string | null; branches: CrmShop[] };

export type PlacedPlan = {
  /** The routes of the CRM that have a plan, by id. */
  routeIds: string[];
  shops: { branchId: string; routeId: string; days: PlanDay[] }[];
  /** The shops that are parked, on those routes. None of them has a visit. */
  parked: { branchId: string; routeId: string }[];
  /**
   * Rows of a visit whose shop the CRM does not have, or has on another route: nobody makes it. The
   * rows without a visit are not counted, for a closed shop is often not in the CRM.
   */
  notFound: number;
  otherRoute: number;
};

export function placePlan(
  plan: Pick<EnginePlan, 'routes' | 'rows' | 'noVisit'>,
  routes: readonly { id: string; code: string }[],
  customers: readonly CrmCustomer[]
): PlacedPlan {
  const routeOf = new Map(routes.map((r) => [capitalCode(r.code), r.id]));
  const byCode = new Map<string, CrmCustomer>();
  for (const c of customers) if (c.temixCode) byCode.set(capitalCode(c.temixCode), c);
  // Its own code goes before a Temix code that says the same.
  for (const c of customers) byCode.set(capitalCode(c.nmwcCode), c);

  let notFound = 0;
  let otherRoute = 0;
  const visits = new Map<string, { routeId: string; days: Set<PlanDay> }>();
  const parked = new Map<string, string>();
  const put = (shop: CrmShop, row: AnyRow) => {
    if (!isVisit(row)) {
      if (row.parked) parked.set(shop.id, shop.routeId);
      return;
    }
    const v = visits.get(shop.id) ?? { routeId: shop.routeId, days: new Set<PlanDay>() };
    for (const d of row.days) v.days.add(d);
    visits.set(shop.id, v);
  };

  for (const rows of ofOneCustomerOnOneRoute([...plan.rows, ...(plan.noVisit ?? [])])) {
    const customer = byCode.get(engineCustomerCode(rows[0]!.customerNo));
    if (!customer) {
      notFound += rows.filter(isVisit).length;
      continue;
    }
    const own = customer.nmwcCode;
    const routeId = routeOf.get(capitalCode(rows[0]!.route));
    const here = customer.branches.filter((b) => b.routeId === routeId);
    const elsewhere = customer.branches.filter((b) => b.routeId !== routeId);

    // First the rows with a branch code: the plain row stands for what they leave.
    const named = rows.filter((r) => r.branchCode !== null);
    const taken = new Set<string>();
    for (const row of named) {
      const shop = shopOf(own, row, here);
      if (shop) {
        taken.add(shop.id);
        put(shop, row);
      } else if (!isVisit(row)) continue;
      else if (shopOf(own, row, elsewhere)) otherRoute += 1;
      else notFound += 1;
    }
    // The shops of a customer made in the app have codes of the CRM's own. When the plan names a
    // branch of his, nobody can say which of them it is, and the plain row is the head office's.
    const headOfficeOnly = named.length > 0 && APP_CUSTOMER_CODE.test(own);
    const left = here.filter(
      (b) => !taken.has(b.id) && (!headOfficeOnly || b.branchCode === formatBranchCode(own, 1))
    );
    for (const row of rows.filter((r) => r.branchCode === null)) {
      for (const shop of left) put(shop, row);
      if (left.length > 0 || !isVisit(row)) continue;
      const isElsewhere = here.length === 0 ? elsewhere.length > 0 : shopOf(own, row, elsewhere);
      if (isElsewhere) otherRoute += 1;
      else notFound += 1;
    }
  }

  // A route none of whose visits was found is a route without a plan here: its salesman would read
  // that RoutePro sends him nowhere. One that comes without a visit has a plan, and it is empty.
  const found = new Set([...visits.values()].map((v) => v.routeId));
  const withRows = new Set(plan.rows.map((r) => capitalCode(r.route)));
  const empty = plan.routes.map(capitalCode).filter((code) => !withRows.has(code));
  const emptyIds = empty.flatMap((code) => routeOf.get(code) ?? []);
  const withPlan = new Set([...found, ...emptyIds]);

  return {
    routeIds: [...withPlan],
    shops: [...visits].map(([branchId, v]) => ({
      branchId,
      routeId: v.routeId,
      days: PLAN_DAYS.filter((d) => v.days.has(d)),
    })),
    parked: [...parked]
      .filter(([branchId, routeId]) => !visits.has(branchId) && withPlan.has(routeId))
      .map(([branchId, routeId]) => ({ branchId, routeId })),
    notFound,
    otherRoute,
  };
}

function ofOneCustomerOnOneRoute(rows: readonly AnyRow[]): AnyRow[][] {
  const groups = new Map<string, AnyRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([capitalCode(row.route), engineCustomerCode(row.customerNo)]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()];
}
