/**
 * Which requests an ACCOUNTANT's queue holds (lib/manager-queue.ts is the
 * Manager's). Until renewed credit papers (owner decisions 2026-12-19) only
 * new-customer requests reached his step, and the queues read any other request
 * by its customer: shown when ANY live branch of that customer is in his regions.
 * The decision is narrower (lib/permissions.ts stepAuthority REGION_OVERLAP): a
 * branch the request is ABOUT (requestScopeBranches) must be in one of them. On a
 * customer with branches in several regions, every one of those regions'
 * Accountants would have had the card, and all but one been refused on it.
 *
 * One `where`, so /approvals and the Work page show him the very same requests:
 *   - a customer whose live branches are all in his regions: every request on it
 *     is his to decide, in SQL;
 *   - a customer that also has live branches elsewhere: its requests at his step
 *     are read (only these few) and judged one by one with the helper the
 *     decision uses; the ones he may decide are named by id;
 *   - a new customer (CREATE): a draft branch's route in his regions, the rule it
 *     always had.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { coveredMixedIds, regionBranchFilters } from './manager-queue';

/** Fail closed (RBAC-05-003 / RBAC-05-012): no regions, no requests. */
const NOTHING: Prisma.CustomerEditWhereInput = { state: 'SUBMITTED', id: '__none__' };

export async function accountantQueueWhere(
  db: Pick<PrismaClient, 'customerEdit'>,
  managedRegionIds: string[]
): Promise<Prisma.CustomerEditWhereInput> {
  if (managedRegionIds.length === 0) return NOTHING;
  const { inMine, elsewhere } = regionBranchFilters(managedRegionIds);
  const step: Prisma.CustomerEditWhereInput = { pendingRole: 'ACCOUNTANT' };
  const covered = await coveredMixedIds(db, managedRegionIds, [step], (scope) =>
    scope.some((b) => managedRegionIds.includes(b.regionId))
  );
  return {
    state: 'SUBMITTED',
    AND: [
      step,
      {
        OR: [
          { customer: { branches: { some: inMine, none: elsewhere } } },
          ...(covered.length > 0 ? [{ id: { in: covered } }] : []),
          // final-hunt #7/#15: the draft's CURRENT route region (not the frozen
          // EditBranchDraft.regionId snapshot), as the approve gate reads it.
          { branchDrafts: { some: { route: { regionId: { in: managedRegionIds } } } } },
        ],
      },
    ],
  };
}
