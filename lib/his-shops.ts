import 'server-only';

/**
 * Qareen (2026-12): the salesman's own shops among those the sales dashboard named, and what their
 * records lack, for the card "customer data to update". The dashboard sends codes; they are looked up
 * here, in the CRM's own database, in one read, and nothing goes back to the dashboard.
 * The names on his cards that open a customer come from the same read.
 *
 * It can only add to a page, never spoil one: too slow or failed is `null`, and nothing is drawn.
 * Outside lib/qareen on purpose: it reads the CRM, not the engine, and has a log line of its own.
 */
import { Prisma, Role } from '@prisma/client';
import { canSeeCustomer, loadScope } from './access';
import { formatBranchCode } from './codes';
import { prisma } from './db';
import { engineCustomerCode, shopOf, type EngineShop } from './engine-shop-code';
import { InsightsDeadlineError, withinDeadline } from './insights/rollout';
import { logger } from './logger';
import { gapsOf, shopName, type HisShop } from './shop-gaps';

/** Far more than a day names: a limit for a page that is not as it should be. */
const MOST_CUSTOMERS = 250;
/** He is waiting for his page. */
const WAIT_MS = 1_500;
/**
 * The page stops waiting then, but the look-up itself would go on and keep its connection, and later
 * pages would wait for one. So Postgres ends it too, as in lib/insights/load.ts: SET LOCAL ends with
 * its transaction. A little later than the wait, so that the log names the wait. SET takes no bound
 * parameter; this is a constant.
 */
const SET_TIMEOUT = Prisma.raw(`SET LOCAL statement_timeout = ${WAIT_MS + 500}`);

/** For each shop asked for, in the same order; null in its place when the customer is not his. */
export async function hisShops(
  userId: string,
  asked: readonly EngineShop[]
): Promise<(HisShop | null)[] | null> {
  if (asked.length === 0) return [];
  const startedAt = Date.now();
  try {
    return await withinDeadline(find(userId, asked), WAIT_MS);
  } catch (err) {
    // How many, how long and which of the two. No code, no name, no account, no error text.
    const code = err instanceof InsightsDeadlineError ? 'timeout' : 'failed';
    const line = { evt: 'his_shops', asked: asked.length, ms: Date.now() - startedAt, code };
    logger.warn(line, 'his_shops.none');
    return null;
  }
}

async function find(userId: string, asked: readonly EngineShop[]): Promise<(HisShop | null)[]> {
  const scope = await loadScope(userId);
  if (!scope.ownedRouteId) return asked.map(() => null);
  const codes = [...new Set(asked.map((s) => engineCustomerCode(s.customerNo)))]
    .filter(Boolean)
    .slice(0, MOST_CUSTOMERS);
  // Customer.nmwcCode (unique) and Customer.temixCode are indexed; then Branch by customerId and
  // CustomerEdit by (customerId, state), indexed too.
  const theirs = prisma.customer.findMany({
    where: {
      OR: [{ nmwcCode: { in: codes } }, { temixCode: { in: codes } }],
      deletedAt: null,
    },
    select: {
      id: true,
      nmwcCode: true,
      temixCode: true,
      legalName: true,
      status: true,
      paymentTerms: true,
      channelId: true,
      subChannelId: true,
      primaryPhone: true,
      contactPerson: true,
      crNumber: true,
      crPhotoId: true,
      branches: {
        // His own route, and one that is switched on: the form takes nothing for another.
        where: { routeId: scope.ownedRouteId, deletedAt: null, route: { isActive: true } },
        select: {
          id: true,
          branchCode: true,
          branchName: true,
          // These three for lib/access.ts.
          routeId: true,
          regionId: true,
          deletedAt: true,
          status: true,
          address: true,
          gpsLat: true,
          gpsLng: true,
          dayOfVisit: true,
          shopPhotoId: true,
          signboardPhotoId: true,
        },
      },
      edits: { where: { state: 'SUBMITTED' }, select: { id: true } },
    },
  });
  const [, customers] = await prisma.$transaction([prisma.$executeRaw(SET_TIMEOUT), theirs]);

  // Who may see a customer is lib/access.ts's to say, here as everywhere. Of the user it asks the
  // role only; the scope is his.
  const me = { id: userId, role: Role.SALESMAN, username: '' };
  const his = customers.filter((c) => canSeeCustomer(me, c, scope));
  const byCode = new Map<string, (typeof customers)[number]>();
  for (const c of his) if (c.temixCode) byCode.set(c.temixCode.toUpperCase(), c);
  // Its own code goes before a Temix code that says the same.
  for (const c of his) byCode.set(c.nmwcCode.toUpperCase(), c);

  return asked.map((wanted): HisShop | null => {
    const c = byCode.get(engineCustomerCode(wanted.customerNo));
    if (!c) return null;
    const b = c.status === 'ACTIVE' ? shopOf(c.nmwcCode, wanted, c.branches) : null;
    if (!b || b.status !== 'ACTIVE') return { customerId: c.id, shop: null };
    const isHeadOffice = b.branchCode === formatBranchCode(c.nmwcCode, 1);
    return {
      customerId: c.id,
      shop: {
        id: b.id,
        code: isHeadOffice ? c.nmwcCode : b.branchCode,
        name: shopName(c.legalName, b.branchName),
        gaps: gapsOf(c, b),
        waiting: c.edits.length > 0,
      },
    };
  });
}
