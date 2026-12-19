// @vitest-environment node
/**
 * releaseRenewedPaperPages (lib/renewed-papers-apply.ts): the pages of a renewal
 * that will never go on file. Which rows Postgres picks is proven by
 * tests/integration/renewed-papers-base.test.ts; here, the one statement it
 * sends and the audit rows it writes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Prisma } from '@prisma/client';

const h = vi.hoisted(() => ({ writeAudit: vi.fn() }));
vi.mock('@/lib/audit', () => ({ writeAudit: h.writeAudit }));

import { releaseRenewedPaperPages } from '@/lib/renewed-papers-apply';

const NOW = new Date('2026-12-19T09:00:00.000Z');
const TAKEN = new Date('2026-12-01T07:00:00.000Z');
const ENV = { actorId: 'u1', ip: null, userAgent: null };
const page = (id: string) => ({ id, kind: 'ID_CARD', capturedById: 'u1', capturedAt: TAKEN, hash: `h-${id}` });
const updateManyAndReturn = vi.fn();
const tx = { attachment: { updateManyAndReturn } } as unknown as Prisma.TransactionClient;

beforeEach(() => vi.clearAllMocks());

describe('releaseRenewedPaperPages', () => {
  it('one statement, guarded: live, of this request, on nothing, and not among those kept', async () => {
    updateManyAndReturn.mockResolvedValue([]);
    await releaseRenewedPaperPages(tx, ENV, { editId: 'e1', now: NOW, reason: 'r', keepIds: ['p1'] });
    expect(updateManyAndReturn).toHaveBeenCalledTimes(1);
    expect(updateManyAndReturn.mock.calls[0]![0]).toMatchObject({
      where: { editId: 'e1', deletedAt: null, customerId: null, branchId: null, branchExtraId: null, id: { notIn: ['p1'] } },
      data: { deletedAt: NOW },
    });
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('of the papers it is told only (owner rule 12); told none of them by name, of every paper', async () => {
    updateManyAndReturn.mockResolvedValue([]);
    const whereOf = async (kinds?: Array<'ID_CARD' | 'TAX_CARD'>) => {
      await releaseRenewedPaperPages(tx, ENV, { editId: 'e1', now: NOW, reason: 'r', kinds });
      return updateManyAndReturn.mock.lastCall![0].where;
    };
    expect(await whereOf(['TAX_CARD', 'ID_CARD'])).toMatchObject({ editId: 'e1', kind: { in: ['TAX_CARD', 'ID_CARD'] } });
    // An empty list is no paper, not every paper.
    expect(await whereOf([])).toMatchObject({ kind: { in: [] } });
    expect(await whereOf()).not.toHaveProperty('kind');
  });

  it('each page released has its SOFT_DELETE row with its fingerprint, and its id is returned', async () => {
    updateManyAndReturn.mockResolvedValue([page('p3'), page('p2')]);
    expect(await releaseRenewedPaperPages(tx, ENV, { editId: 'e1', now: NOW, reason: 'released: cleared' })).toEqual(['p2', 'p3']);
    expect(h.writeAudit.mock.calls.map((c) => c[2])).toEqual(
      ['p2', 'p3'].map((id) => ({
        action: 'SOFT_DELETE',
        entityType: 'Attachment',
        entityId: id,
        reason: 'released: cleared',
        before: { kind: 'ID_CARD', editId: 'e1', capturedById: 'u1', capturedAt: TAKEN.toISOString(), hash: `h-${id}` },
      }))
    );
    expect(h.writeAudit.mock.calls.every((c) => c[0] === tx && c[1] === ENV)).toBe(true);
  });
});
