// @vitest-environment node
/**
 * applyRenewedPapersInTx (lib/renewed-papers-apply.ts): the last approval of a
 * renewed paper. What it does to real rows, and against a Remove or a second
 * approver at the same moment, is proven on Postgres by
 * tests/integration/renewed-papers-decide.test.ts. Here: the order of its
 * statements, what each one says it will change, the rows it writes in the trail,
 * and the refusal Postgres never has a reason to give (a count that is short).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';

const h = vi.hoisted(() => ({ writeAudit: vi.fn() }));
vi.mock('@/lib/audit', () => ({ writeAudit: h.writeAudit }));

import { decisionView } from '@/lib/decision-token';
import { RENEWED_PAPER_PAGES_CHANGED_MESSAGE, applyRenewedPapersInTx } from '@/lib/renewed-papers-apply';
import {
  RENEWED_PAPER_NOT_CREDIT_MESSAGE,
  renewedPaperEntries,
  renewedPaperTokenIds,
  type RenewedPaper,
} from '@/lib/renewed-papers';

const TAKEN = new Date('2026-12-01T07:00:00.000Z');
const ENV = { actorId: 'acc', ip: null, userAgent: null };
const LOST = { actorId: 'acc', entityType: 'CustomerEdit', entityId: 'e1', path: 'edit.approve' };
const PAPERS: RenewedPaper[] = [
  { kind: 'ID_CARD', attachmentIds: ['n2', 'n1'] },
  { kind: 'TAX_CARD', attachmentIds: ['n3'] },
];
const edit = {
  id: 'e1',
  customerId: 'c1',
  process: 'UPDATE',
  target: 'CUSTOMER',
  isReactivation: false,
  branchId: null,
  fieldChanges: [],
  attachmentChanges: renewedPaperEntries(PAPERS),
  cycle: 1,
  currentStepIndex: 1,
  stageEnteredAt: TAKEN,
  requestedCreditLimit: null,
  requestedPaymentTermDays: null,
};
type Live = { id: string; kind: string; editId: string | null; customerId: string | null };
const NEW: Live[] = [
  { id: 'n1', kind: 'ID_CARD', editId: 'e1', customerId: null },
  { id: 'n2', kind: 'ID_CARD', editId: 'e1', customerId: null },
  { id: 'n3', kind: 'TAX_CARD', editId: 'e1', customerId: null },
];
const OLD: Live[] = [
  { id: 'o1', kind: 'ID_CARD', editId: null, customerId: 'c1' },
  { id: 'o2', kind: 'ID_CARD', editId: 'e0', customerId: 'c1' },
];
/** The approver's page showed these. */
const seen = (live: Live[]) =>
  decisionView(
    edit,
    renewedPaperTokenIds(
      live.filter((a) => a.editId === 'e1').map((a) => a.id),
      live.filter((a) => a.editId !== 'e1').map((a) => a.id)
    )
  );

let live: Live[];
let said: string[];
const locks: Prisma.Sql[] = [];
const updateMany = vi.fn();
const updateManyAndReturn = vi.fn();
/** No customer and no branch on it: a write to either is a call of undefined. */
const tx = {
  $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    said.push('lock');
    locks.push(Prisma.sql(strings, ...(values as Prisma.Sql[])));
    return [];
  },
  attachment: {
    findMany: async () => {
      said.push('read');
      return live;
    },
    updateMany,
    updateManyAndReturn,
  },
} as unknown as Prisma.TransactionClient;

const apply = (over: { terms?: 'CREDIT' | 'CASH'; shown?: Live[] } = {}) =>
  applyRenewedPapersInTx(tx, {
    edit,
    customer: { id: 'c1', paymentTerms: over.terms ?? 'CREDIT' },
    papers: PAPERS,
    expected: seen(over.shown ?? live),
    env: ENV,
    lost: LOST,
  });
const nothingWritten = () => {
  expect(updateMany).not.toHaveBeenCalled();
  expect(updateManyAndReturn).not.toHaveBeenCalled();
  expect(h.writeAudit).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  live = [...OLD, ...NEW];
  said = [];
  locks.length = 0;
  updateMany.mockImplementation(async (a: { where: { kind: string; id: { in: string[] } } }) => {
    said.push(`bind ${a.where.kind}`);
    return { count: a.where.id.in.length };
  });
  updateManyAndReturn.mockImplementation(async (a: { where: { kind: string; id: { in: string[] } } }) => {
    said.push(`replace ${a.where.kind}`);
    // In no order of its own, as Postgres returns them.
    return [...a.where.id.in]
      .reverse()
      .map((id) => ({ id, branchId: null, editId: id === 'o2' ? 'e0' : null, capturedById: 'u1', capturedAt: TAKEN, hash: `h-${id}` }));
  });
});

describe('applyRenewedPapersInTx', () => {
  it('locks the pages of both sides in one order, then reads them, then files paper by paper', async () => {
    const filed = await apply();
    // Read twice, both under the lock: for the comparison with the approver's page, and for what to write.
    expect(said).toEqual(['lock', 'read', 'read', 'bind ID_CARD', 'replace ID_CARD', 'bind TAX_CARD', 'replace TAX_CARD']);
    expect(locks[0]!.sql).toBe(
      'SELECT "id" FROM "Attachment" WHERE "deletedAt" IS NULL AND "kind"::text IN (?,?) AND ("editId" = ? OR "customerId" = ?) ORDER BY "id" COLLATE "C" FOR UPDATE'
    );
    expect(locks[0]!.values).toEqual(['ID_CARD', 'TAX_CARD', 'e1', 'c1']);
    expect(filed).toEqual([
      { kind: 'ID_CARD', boundIds: ['n2', 'n1'], replacedIds: ['o1', 'o2'] },
      { kind: 'TAX_CARD', boundIds: ['n3'], replacedIds: [] },
    ]);
  });

  it('each write says exactly what it expects: live pages of this request on nothing, live pages of this customer, of that paper', async () => {
    await apply();
    expect(updateMany.mock.calls.map((c) => c[0])).toEqual(
      PAPERS.map((p) => ({
        where: { id: { in: p.attachmentIds }, deletedAt: null, customerId: null, branchId: null, branchExtraId: null, editId: 'e1', kind: p.kind },
        // The request's id stays: it says where the page came from.
        data: { customerId: 'c1' },
      }))
    );
    expect(updateManyAndReturn.mock.calls[0]![0]).toMatchObject({
      where: { id: { in: ['o1', 'o2'] }, deletedAt: null, customerId: 'c1', kind: 'ID_CARD' },
      data: { deletedAt: expect.any(Date) },
    });
    expect(updateManyAndReturn.mock.calls[1]![0].where).toEqual({ id: { in: [] }, deletedAt: null, customerId: 'c1', kind: 'TAX_CARD' });
  });

  it('the trail: a row per page replaced, with its fingerprint and what replaced it, then one on the customer', async () => {
    await apply();
    const gone = (id: string, editId: string | null) => ({
      action: 'SOFT_DELETE',
      entityType: 'Attachment',
      entityId: id,
      reason: 'page replaced by a renewed paper',
      before: {
        kind: 'ID_CARD',
        slot: null,
        customerId: 'c1',
        branchId: null,
        editId,
        capturedById: 'u1',
        capturedAt: TAKEN.toISOString(),
        hash: `h-${id}`,
      },
      after: { replacedBy: ['n2', 'n1'], viaEditId: 'e1' },
    });
    expect(h.writeAudit.mock.calls.map((c) => c[2])).toEqual([
      gone('o1', null),
      gone('o2', 'e0'),
      {
        action: 'UPDATE',
        entityType: 'Customer',
        entityId: 'c1',
        reason: "renewed paper put on file: Owner's ID card and Tax card",
        before: { papers: [{ kind: 'ID_CARD', attachmentIds: ['o1', 'o2'] }, { kind: 'TAX_CARD', attachmentIds: [] }] },
        after: { papers: [{ kind: 'ID_CARD', attachmentIds: ['n2', 'n1'] }, { kind: 'TAX_CARD', attachmentIds: ['n3'] }], editId: 'e1' },
      },
    ]);
    expect(h.writeAudit.mock.calls.every((c) => c[0] === tx && c[1] === ENV)).toBe(true);
  });

  it('a customer not on credit is refused before anything is read', async () => {
    await expect(apply({ terms: 'CASH' })).rejects.toMatchObject({
      code: 'RENEWED_PAPER_NOT_CREDIT',
      message: RENEWED_PAPER_NOT_CREDIT_MESSAGE,
    });
    expect(said).toEqual([]);
    nothingWritten();
  });

  it('pages that are not the ones shown are refused under the lock, as a lost race', async () => {
    const shown = live;
    for (const now of [
      [...OLD, NEW[0]!, NEW[1]!], // a new page gone
      [OLD[0]!, ...NEW], // an old one gone
      [...OLD, { ...OLD[0]!, id: 'o3' }, ...NEW], // an old one more
      [...OLD, ...NEW.map((p) => (p.id === 'n1' ? { ...p, editId: null, customerId: 'c1' } : p))], // from one side to the other
    ]) {
      live = now;
      said = [];
      await expect(apply({ shown })).rejects.toMatchObject({ code: 'STALE_VIEW', conflict: expect.objectContaining(LOST) });
      expect(said).toEqual(['lock', 'read']);
    }
    nothingWritten();
  });

  it('pages that were shown but are not the ones it was sent with are never filed', async () => {
    for (const now of [
      [...OLD, NEW[0]!, NEW[2]!],
      [...OLD, ...NEW, { ...NEW[0]!, id: 'n4' }],
    ]) {
      live = now;
      await expect(apply()).rejects.toMatchObject({ code: 'NEEDS_REUPLOAD', message: RENEWED_PAPER_PAGES_CHANGED_MESSAGE });
    }
    nothingWritten();
  });

  it('a count that is short, on either side, refuses it all', async () => {
    updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(apply()).rejects.toMatchObject({ code: 'PHOTO_CHANGED', conflict: LOST });
    updateManyAndReturn.mockResolvedValueOnce([]);
    await expect(apply()).rejects.toMatchObject({ code: 'PHOTO_CHANGED', conflict: LOST });
    expect(h.writeAudit).not.toHaveBeenCalled();
  });
});
