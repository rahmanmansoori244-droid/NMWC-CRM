// @vitest-environment node
/**
 * An Accountant's queue holds only the requests he may decide
 * (lib/accountant-queue.ts): on a customer with branches in several regions, a
 * request whose own region is another Accountant's is not shown to him only to be
 * refused. The same rows against Postgres:
 * tests/integration/renewed-papers-base.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { Role, type PrismaClient } from '@prisma/client';
import { accountantQueueWhere } from '@/lib/accountant-queue';
import { renewedPaperChain } from '@/lib/approval-chains';
import { canActOnStep, requestScopeBranches } from '@/lib/permissions';
import { renewedPaperEntries } from '@/lib/renewed-papers';

const MINE = ['g1'];
const inMine = { regionId: { in: MINE }, deletedAt: null };
const elsewhere = { regionId: { notIn: MINE }, deletedAt: null };
const b = (id: string, regionId: string, routeId: string) => ({ id, regionId, routeId, deletedAt: null });
/** A customer with b1 (g1, route t1) and b2 (g2, route t2). */
const branches = [b('b1', 'g1', 't1'), b('b2', 'g2', 't2')];
/** A renewed paper, as it waits for an Accountant: no field changes, and where it was sent from. */
const paper = (id: string, homeBranchIds: string[] | null, over: Record<string, unknown> = {}) => ({
  id,
  fieldChanges: [],
  attachmentChanges: renewedPaperEntries([{ kind: 'ID_CARD', attachmentIds: ['p1'] }]),
  branchId: null,
  submitGate: homeBranchIds && { v: 1, branchIds: homeBranchIds },
  submittedBy: { ownedRouteId: null as string | null, ownedRoute: null as { regionId: string } | null },
  customer: { branches },
  ...over,
});
const dbWith = (rows: unknown[]) => {
  const findMany = vi.fn(async (_args: unknown) => rows);
  return { db: { customerEdit: { findMany } } as unknown as Pick<PrismaClient, 'customerEdit'>, findMany };
};

describe('accountantQueueWhere', () => {
  it('no regions: nothing, and the database is not asked', async () => {
    const { db, findMany } = dbWith([]);
    expect(await accountantQueueWhere(db, [])).toEqual({ state: 'SUBMITTED', id: '__none__' });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('reads only the requests at his step on customers that also have branches elsewhere', async () => {
    const { db, findMany } = dbWith([]);
    await accountantQueueWhere(db, MINE);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]![0]).toMatchObject({
      where: {
        state: 'SUBMITTED',
        OR: [{ pendingRole: 'ACCOUNTANT' }],
        AND: [{ customer: { branches: { some: inMine } } }, { customer: { branches: { some: elsewhere } } }],
      },
    });
  });

  const rows = [
    paper('e-home-mine', ['b1']),
    paper('e-home-theirs', ['b2']),
    // A Manager of both regions sent it: its home is one branch, the first by id.
    paper('e-home-both', ['b2', 'b1']),
    paper('e-route-mine', null, { submittedBy: { ownedRouteId: 't1', ownedRoute: { regionId: 'g1' } } }),
    paper('e-route-theirs', null, { submittedBy: { ownedRouteId: 't2', ownedRoute: { regionId: 'g2' } } }),
  ];

  it('one where: his customers in SQL, the mixed requests he may decide by id, and new customers as before', async () => {
    const { db } = dbWith(rows);
    expect(await accountantQueueWhere(db, MINE)).toEqual({
      state: 'SUBMITTED',
      AND: [
        { pendingRole: 'ACCOUNTANT' },
        {
          OR: [
            { customer: { branches: { some: inMine, none: elsewhere } } },
            { id: { in: ['e-home-mine', 'e-home-both', 'e-route-mine'] } },
            { branchDrafts: { some: { route: { regionId: { in: MINE } } } } },
          ],
        },
      ],
    });
  });

  it('shows exactly what the decision lets him act on', async () => {
    const [step] = renewedPaperChain('MANAGER');
    for (const regions of [['g1'], ['g2'], ['g1', 'g2'], ['g3']]) {
      const { db } = dbWith(rows);
      const where = JSON.stringify(await accountantQueueWhere(db, regions));
      for (const e of rows) {
        const allowed = canActOnStep(
          { id: 'acc1', role: Role.ACCOUNTANT, username: 'acc1' },
          step!,
          { id: 'm1', supervisorId: null },
          {
            managedRegionIds: regions,
            customerBranches: requestScopeBranches({
              branches,
              fieldChanges: e.fieldChanges,
              branchId: e.branchId,
              homeBranchIds: e.submitGate?.branchIds,
              submitterRouteId: e.submittedBy.ownedRouteId,
              submitterRegionId: e.submittedBy.ownedRoute?.regionId,
            }),
          }
        );
        expect(where.includes(`"${e.id}"`), `${e.id} for ${regions}`).toBe(allowed);
      }
    }
  });

  it('none he may decide: no id list', async () => {
    const { db } = dbWith([paper('e-home-theirs', ['b2'])]);
    expect(JSON.stringify(await accountantQueueWhere(db, MINE))).not.toContain('"id"');
  });
});
