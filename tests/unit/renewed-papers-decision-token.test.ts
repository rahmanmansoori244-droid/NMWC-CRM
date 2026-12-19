// @vitest-environment node
/**
 * A decision on a renewed credit paper is bound to the pages the approver's page
 * showed (lib/decision-token.ts; owner decisions 2026-12-19): the new ones and
 * the ones on the customer's file they are to replace, at every step. And what
 * was bound before is bound exactly as it was: the token of a new-customer
 * request, an update, a close and a reactivation is the same text.
 *
 * The same checks against Postgres: tests/integration/renewed-papers-base.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma } from '@prisma/client';

vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { ConflictError, type ConflictMeta } from '@/lib/errors';
import { logger } from '@/lib/logger';
import {
  STALE_VIEW_MESSAGE,
  assertDecisionView,
  assertGuaranteesAsViewed,
  decisionTokenFor,
  decisionView,
  guaranteeDigest,
  type DecisionRow,
  type DecisionView,
} from '@/lib/decision-token';
import {
  RENEWED_PAPER_UNREADABLE_MESSAGE,
  renewedPaperEntries,
  renewedPaperPagesTokenIds,
  renewedPaperTokenIds,
} from '@/lib/renewed-papers';

const AT = new Date('2026-12-19T09:15:00.789Z');
const entries = renewedPaperEntries([
  { kind: 'ID_CARD', attachmentIds: ['p1', 'p2'] },
  { kind: 'TAX_CARD', attachmentIds: ['p3'] },
]);
const base = {
  id: 'e1',
  customerId: 'c1' as string | null,
  process: 'UPDATE',
  target: 'CUSTOMER',
  isReactivation: false,
  branchId: null as string | null,
  fieldChanges: [] as unknown,
  attachmentChanges: [] as unknown,
  cycle: 1,
  currentStepIndex: 0,
  stageEnteredAt: AT,
  requestedCreditLimit: null as Prisma.Decimal | null,
  requestedPaymentTermDays: null as number | null,
};
const paper = (over: Partial<typeof base> = {}) => ({ ...base, attachmentChanges: entries as unknown, ...over });

type Page = { id: string; kind: string; editId: string | null; customerId: string | null };
/** What the database holds live: the request's three pages, and two pages on file. */
let live: Page[];
const findMany = vi.fn(async (_args: unknown) => live);
const queryRaw = vi.fn(async () => [] as Array<{ id: string }>);
const tx = { attachment: { findMany }, $queryRaw: queryRaw } as unknown as Parameters<typeof assertGuaranteesAsViewed>[0];

beforeEach(() => {
  vi.clearAllMocks();
  live = [
    { id: 'old1', kind: 'ID_CARD', editId: null, customerId: 'c1' },
    { id: 'old2', kind: 'TAX_CARD', editId: 'e0', customerId: 'c1' },
    { id: 'p1', kind: 'ID_CARD', editId: 'e1', customerId: null },
    { id: 'p2', kind: 'ID_CARD', editId: 'e1', customerId: null },
    { id: 'p3', kind: 'TAX_CARD', editId: 'e1', customerId: null },
  ];
});

/** What the approver's page rendered: every page above. */
const SHOWN = renewedPaperTokenIds(['p1', 'p2', 'p3'], ['old1', 'old2']);
const viewed = (row: ReturnType<typeof paper>, ids: readonly string[] = SHOWN): DecisionView => decisionView(row, ids);
const refusal = async (run: () => unknown): Promise<ConflictError> => {
  const err = await Promise.resolve()
    .then(run)
    .then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ConflictError);
  return err as ConflictError;
};
const LOST: ConflictMeta = { actorId: 'acc1', entityType: 'CustomerEdit', entityId: 'e1', path: 'edit.approve' };
const stale = { code: 'STALE_VIEW', message: STALE_VIEW_MESSAGE };
const unreadable = { code: 'RENEWED_PAPER_UNREADABLE', message: RENEWED_PAPER_UNREADABLE_MESSAGE };

describe('what was bound before is bound as it was', () => {
  const credit = { requestedCreditLimit: new Prisma.Decimal('10000'), requestedPaymentTermDays: 90 };
  const TAIL = `"step":0,"stage":${AT.getTime()}`;

  it('a new-customer request: the same text, whatever is in its other columns', () => {
    const token = `{"v":2,"cycle":1,${TAIL},"limit":"10000.000","days":90,"g":"${guaranteeDigest(['g1', 'g2'])}"}`;
    expect(decisionTokenFor({ ...base, ...credit, process: 'CREATE' }, ['g2', 'g1'])).toBe(token);
    // A page that loads only the columns it always did writes the same.
    const few = {
      process: 'CREATE',
      cycle: base.cycle,
      currentStepIndex: base.currentStepIndex,
      stageEnteredAt: base.stageEnteredAt,
      ...credit,
    };
    expect(decisionTokenFor(few, ['g1', 'g2'])).toBe(token);
  });

  it('an update, a close and a reactivation: the same text, no documents bound', () => {
    const token = `{"v":2,"cycle":1,${TAIL},"limit":null,"days":null,"g":null}`;
    const evidence = [{ v: 1, action: 'EVIDENCE', attachmentId: 'a1', branchStatusChangedAt: null }];
    for (const row of [
      { ...base, fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] },
      { ...base, target: 'BRANCH', branchId: 'b1', attachmentChanges: evidence },
      { ...base, target: 'BRANCH', branchId: 'b1', isReactivation: true, attachmentChanges: evidence },
      { ...base, attachmentChanges: null },
    ]) {
      expect(decisionTokenFor(row, ['ignored'])).toBe(token);
    }
  });

  it('and the server reads what it read: the documents of a CREATE, locked; nothing for an update', async () => {
    await assertGuaranteesAsViewed(tx, base, decisionView(base, []));
    expect(queryRaw).not.toHaveBeenCalled();
    queryRaw.mockResolvedValueOnce([{ id: 'g1' }]);
    const create = { ...base, process: 'CREATE' };
    await assertGuaranteesAsViewed(tx, create, decisionView(create, ['g1']));
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('a renewed paper', () => {
  it('is bound to its pages at every step, and they are read without a lock', async () => {
    for (const currentStepIndex of [0, 1]) {
      const row = paper({ currentStepIndex });
      const view = viewed(row);
      expect(view.guarantees).toBe(guaranteeDigest(SHOWN));
      expect(() => assertDecisionView(view, row)).not.toThrow();
      await assertGuaranteesAsViewed(tx, row, view);
    }
    expect(queryRaw).not.toHaveBeenCalled();
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('the page’s own reader and the server’s make the same ids', async () => {
    const { renewedPaperPages } = await import('@/lib/renewed-papers-db');
    const pages = await renewedPaperPages(tx, {
      editId: 'e1',
      customerId: 'c1',
      papers: [
        { kind: 'ID_CARD', attachmentIds: ['p1', 'p2'] },
        { kind: 'TAX_CARD', attachmentIds: ['p3'] },
      ],
    });
    expect(renewedPaperPagesTokenIds(pages)).toEqual(SHOWN);
  });

  it.each<[string, () => void]>([
    ['a new page was removed', () => void (live = live.filter((p) => p.id !== 'p2'))],
    ['a page on file was removed', () => void (live = live.filter((p) => p.id !== 'old1'))],
    ['a merge added a page on file', () => void live.push({ id: 'old3', kind: 'ID_CARD', editId: null, customerId: 'c1' })],
    ['a new page is on the customer already', () => void (live[2] = { id: 'p1', kind: 'ID_CARD', editId: null, customerId: 'c1' })],
    ['every page is gone', () => void (live = [])],
  ])('%s since the page was shown: refused, named as the documents', async (_label, change) => {
    const row = paper();
    const view = viewed(row);
    change();
    const err = await refusal(() => assertGuaranteesAsViewed(tx, row, view, LOST));
    expect(err).toMatchObject(stale);
    expect(err.conflict).toMatchObject({ entityId: 'e1', fields: ['guarantees'] });
  });

  it('a page that shows no pages of it writes a token the server refuses', async () => {
    const row = paper();
    // It forgot the columns that say what the request is, so it states no documents…
    for (const forgotten of ['attachmentChanges', 'fieldChanges', 'target', 'isReactivation', 'branchId'] as const) {
      const partial: DecisionRow = { ...row };
      delete partial[forgotten];
      const view = decisionView(partial, SHOWN);
      expect(view.guarantees, forgotten).toBeNull();
      expect(await refusal(() => assertDecisionView(view, row)), forgotten).toMatchObject(stale);
      expect(await refusal(() => assertGuaranteesAsViewed(tx, row, view)), forgotten).toMatchObject(stale);
    }
    // …or it stated none, as today's approvals page does for any update.
    const none = viewed(row, []);
    expect(() => assertDecisionView(none, row)).not.toThrow();
    expect(await refusal(() => assertGuaranteesAsViewed(tx, row, none))).toMatchObject(stale);
  });

  it('a token of another request’s kind is refused: documents stated for an update', async () => {
    const view = viewed(paper());
    expect(await refusal(() => assertDecisionView(view, base))).toMatchObject(stale);
    expect(await refusal(() => assertGuaranteesAsViewed(tx, base, view))).toMatchObject(stale);
  });
});

describe('a renewed paper that cannot be read', () => {
  const broken: Array<[string, Partial<typeof base>]> = [
    ['a later version', { attachmentChanges: [{ ...entries[0], v: 2 }] }],
    ['a field change beside it', { fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] }],
    ['evidence beside it', { attachmentChanges: [...entries, { v: 1, action: 'EVIDENCE', attachmentId: 'a1' }] }],
    ['a branch', { target: 'BRANCH', branchId: 'b1' }],
  ];
  it.each(broken)('%s: no token states it, and every decision is refused and logged', async (_label, over) => {
    const row = paper(over);
    const view = viewed(row);
    expect(view.guarantees).toBeNull();
    expect(await refusal(() => assertDecisionView(view, row, LOST))).toMatchObject(unreadable);
    expect(await refusal(() => assertGuaranteesAsViewed(tx, row, view, LOST))).toMatchObject(unreadable);
    expect(findMany).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith({ editId: 'e1' }, 'renewed_paper.unreadable');
  });

  it('one without a customer: nothing says which pages are on file', async () => {
    const row = paper({ customerId: null });
    expect(await refusal(() => assertGuaranteesAsViewed(tx, row, viewed(row)))).toMatchObject(unreadable);
    expect(findMany).not.toHaveBeenCalled();
  });
});
