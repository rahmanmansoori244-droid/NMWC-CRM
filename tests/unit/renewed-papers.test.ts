// @vitest-environment node
/**
 * Renewed credit papers (owner decisions 2026-12-19): the one writer and the one
 * strict reader of what a renewal stores (lib/renewed-papers.ts), and the reader
 * of its pages (lib/renewed-papers-db.ts).
 *
 * Why the reader is strict: a renewal's `fieldChanges` is empty, so one that is
 * taken for an ordinary update is approved and files nothing. Whatever carries
 * the action and is not exactly what the writer makes must come back
 * 'unreadable'. The filters and the page reader against Postgres:
 * tests/integration/renewed-papers-base.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { CREDIT_DOCUMENT_KINDS, MAX_PAGES_PER_DOCUMENT } from '@/lib/credit-documents';
import {
  RENEWED_PAPER_ACTION,
  carriesRenewedPaper,
  readRenewedPapers,
  renewedPaperEntries,
  renewedPaperIds,
  renewedPaperPagesTokenIds,
  renewedPaperTokenIds,
  renewedPapersLabel,
  type RenewedPaper,
  type RenewedPaperEdit,
} from '@/lib/renewed-papers';
import { isRenewedPaperSql, renewedPaperPages, renewedPaperPagesOf } from '@/lib/renewed-papers-db';

const ID: RenewedPaper = { kind: 'ID_CARD', attachmentIds: ['p1', 'p2'] };
const TAX: RenewedPaper = { kind: 'TAX_CARD', attachmentIds: ['p9'] };
const entry = (over: Record<string, unknown> = {}) => ({
  v: 1,
  action: 'RENEWED_PAPER',
  kind: 'ID_CARD',
  attachmentId: 'p1',
  ...over,
});
const EVIDENCE = { v: 1, action: 'EVIDENCE', attachmentId: 'x1', branchStatusChangedAt: null };
const row = (attachmentChanges: unknown, over: Partial<RenewedPaperEdit> = {}): RenewedPaperEdit => ({
  process: 'UPDATE',
  target: 'CUSTOMER',
  isReactivation: false,
  branchId: null,
  fieldChanges: [],
  attachmentChanges,
  ...over,
});
const stateOf = (attachmentChanges: unknown, over: Partial<RenewedPaperEdit> = {}) =>
  readRenewedPapers(row(attachmentChanges, over)).state;

describe('what a renewal stores', () => {
  it('one entry per page: the papers in their one order, the pages in the order sent', () => {
    expect(renewedPaperEntries([TAX, ID])).toEqual([
      { v: 1, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: 'p1' },
      { v: 1, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: 'p2' },
      { v: 1, action: 'RENEWED_PAPER', kind: 'TAX_CARD', attachmentId: 'p9' },
    ]);
    expect(renewedPaperIds([TAX, ID])).toEqual(['p1', 'p2', 'p9']);
  });

  it('reads back as the same papers, through JSON', () => {
    const all = CREDIT_DOCUMENT_KINDS.map((kind, k) => ({
      kind,
      attachmentIds: Array.from({ length: MAX_PAGES_PER_DOCUMENT }, (_, i) => `a${k}-${4 - i}`),
    }));
    for (const papers of [[ID], [ID, TAX], all]) {
      const stored: unknown = JSON.parse(JSON.stringify(renewedPaperEntries(papers)));
      expect(readRenewedPapers(row(stored))).toEqual({ state: 'papers', papers });
    }
  });
});

describe('readRenewedPapers: every other request is none of its business', () => {
  it.each([
    ['an empty list (every update)', []],
    ['null', null],
    ['undefined (a column nobody loaded)', undefined],
    ['an empty object', {}],
    ['an empty text', ''],
    ['a number', 7],
    ['evidence of a close or a reactivation', [EVIDENCE]],
    ['a list with null in it', [null]],
    ['an unknown action', [entry({ action: 'SOMETHING_ELSE' })]],
    ['the action as the name of something else', [{ ...EVIDENCE, note: 'RENEWED_PAPER' }]],
  ])('%s: none', (_label, changes) => {
    expect(stateOf(changes)).toBe('none');
    expect(carriesRenewedPaper(changes)).toBe(false);
  });

  it('whatever the rest of the row is', () => {
    expect(stateOf([], { process: 'CREATE' })).toBe('none');
    expect(stateOf([EVIDENCE], { target: 'BRANCH', branchId: 'b1', isReactivation: true })).toBe('none');
    expect(stateOf([], { fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] })).toBe('none');
  });
});

describe('readRenewedPapers: what carries the action and is not a whole renewal is unreadable', () => {
  const five = Array.from({ length: 5 }, (_, i) => entry({ attachmentId: `p${i}` }));
  it.each<[string, unknown]>([
    ['mixed with evidence', [entry(), EVIDENCE]],
    ['mixed with an unknown action', [entry(), entry({ action: 'OTHER', attachmentId: 'p2' })]],
    ['mixed with null', [entry(), null]],
    ['mixed with text', [entry(), 'p2']],
    ['a later version', [entry({ v: 2 })]],
    ['a version written as text', [entry({ v: '1' })]],
    ['no version', [{ action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: 'p1' }]],
    ['one entry of a later version', [entry(), entry({ v: 2, attachmentId: 'p2' })]],
    ['the same page twice', [entry(), entry()]],
    ['the same page on two papers', [entry(), entry({ kind: 'TAX_CARD' })]],
    ['a fifth page', five],
    ['the signed application', [entry({ kind: 'CREDIT_FORM' })]],
    ['a guarantee', [entry({ kind: 'GUARANTEE' })]],
    ['the CR document', [entry({ kind: 'CR' })]],
    ['a kind nobody knows', [entry({ kind: 'PASSPORT' })]],
    ['a kind in small letters', [entry({ kind: 'id_card' })]],
    ['a kind that names something every object has', [entry({ kind: 'toString' })]],
    ['no kind', [{ v: 1, action: 'RENEWED_PAPER', attachmentId: 'p1' }]],
    ['no page', [{ v: 1, action: 'RENEWED_PAPER', kind: 'ID_CARD' }]],
    ['an empty page id', [entry({ attachmentId: '' })]],
    ['a page id that is a number', [entry({ attachmentId: 12 })]],
    ['a page id that is a list', [entry({ attachmentId: ['p1'] })]],
    ['something more in an entry', [entry({ number: '1' })]],
    ['an object, not a list', { 0: entry() }],
    ['the entry itself, not in a list', entry()],
    ['the list written as text', JSON.stringify([entry()])],
    ['the action alone as text', 'RENEWED_PAPER'],
    ['a list inside the list', [[entry()]]],
    ['the action as text in the list', ['RENEWED_PAPER']],
  ])('%s', (_label, changes) => {
    expect(stateOf(changes)).toBe('unreadable');
    expect(carriesRenewedPaper(changes)).toBe(true);
  });

  it.each<[string, Partial<RenewedPaperEdit>]>([
    ['a field change beside the paper', { fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] }],
    ['field changes that are null', { fieldChanges: null }],
    ['field changes that are an object', { fieldChanges: {} }],
    ['field changes that are text', { fieldChanges: '[]' }],
    ['a branch target', { target: 'BRANCH' }],
    ['a branch', { branchId: 'b1' }],
    ['an empty branch id', { branchId: '' }],
    ['a reactivation', { isReactivation: true }],
    ['a new-customer request', { process: 'CREATE' }],
  ])('a well-formed paper on a row with %s', (_label, over) => {
    expect(stateOf(renewedPaperEntries([ID]), over)).toBe('unreadable');
  });

  it('a row read without one of its columns: never taken for a whole renewal', () => {
    for (const column of ['process', 'target', 'isReactivation', 'branchId', 'fieldChanges'] as const) {
      const partial: Partial<RenewedPaperEdit> = row(renewedPaperEntries([ID]));
      delete partial[column];
      expect(readRenewedPapers(partial as RenewedPaperEdit).state, column).toBe('unreadable');
    }
  });
});

describe('the papers in words', () => {
  it('one, two, and all of them, in their one order', () => {
    expect(renewedPapersLabel([ID])).toBe("Owner's ID card");
    expect(renewedPapersLabel([TAX, ID])).toBe("Owner's ID card and Tax card");
    expect(renewedPapersLabel(CREDIT_DOCUMENT_KINDS.map((kind) => ({ kind })))).toBe(
      "Owner's ID card, Membership certificate, VAT registration certificate and Tax card"
    );
    expect(renewedPapersLabel([])).toBe('');
  });
});

describe('what a decision is bound to', () => {
  it('each page says whether it is new or on file', () => {
    expect(renewedPaperTokenIds(['a', 'b'], ['c'])).toEqual(['new:a', 'new:b', 'old:c']);
    expect(renewedPaperTokenIds(['a'], [])).toEqual(['new:a']);
    // The same page on the other side is another view.
    expect(renewedPaperTokenIds(['a'], ['b'])).not.toEqual(renewedPaperTokenIds(['b'], ['a']));
  });

  it('and is made from the pages as they are read', () => {
    expect(
      renewedPaperPagesTokenIds([
        { newPages: [{ id: 'a' }], currentPages: [{ id: 'c' }, { id: 'd' }] },
        { newPages: [{ id: 'b' }], currentPages: [] },
      ])
    ).toEqual(['new:a', 'new:b', 'old:c', 'old:d']);
  });
});

describe('the pages of a renewal (lib/renewed-papers-db.ts)', () => {
  type Row = { id: string; kind: string; editId: string | null; customerId: string | null };
  const dbWith = (rows: Row[]) => {
    const findMany = vi.fn(async (_args: unknown) => rows);
    return { db: { attachment: { findMany } } as unknown as Pick<Prisma.TransactionClient, 'attachment'>, findMany };
  };
  const rows: Row[] = [
    { id: 'old-a', kind: 'ID_CARD', editId: null, customerId: 'c1' },
    { id: 'p1', kind: 'ID_CARD', editId: 'e1', customerId: null },
    { id: 'old-b', kind: 'ID_CARD', editId: 'e0', customerId: 'c1' },
    { id: 'p2', kind: 'ID_CARD', editId: 'e1', customerId: null },
    { id: 'old-t', kind: 'TAX_CARD', editId: 'e0', customerId: 'c1' },
    { id: 'q1', kind: 'ID_CARD', editId: 'e2', customerId: null },
    { id: 'old-c2', kind: 'ID_CARD', editId: null, customerId: 'c2' },
  ];

  it('per paper, the pages sent and the pages on file, from ONE read with no lock', async () => {
    const { db, findMany } = dbWith(rows);
    const papers: RenewedPaper[] = [{ kind: 'ID_CARD', attachmentIds: ['p2', 'p1'] }, TAX];
    expect(await renewedPaperPages(db, { editId: 'e1', customerId: 'c1', papers })).toEqual([
      // In the order they were sent, not the order they were uploaded.
      { kind: 'ID_CARD', newPages: [{ id: 'p2' }, { id: 'p1' }], currentPages: [{ id: 'old-a' }, { id: 'old-b' }] },
      // Its new page is gone (removed): nothing stands in for it.
      { kind: 'TAX_CARD', newPages: [], currentPages: [{ id: 'old-t' }] },
    ]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0]![0]).toMatchObject({ where: { deletedAt: null } });
  });

  it('a page the request holds and was not sent with is shown, last — never hidden from the approver', async () => {
    const { db } = dbWith(rows);
    const [paper] = await renewedPaperPages(db, {
      editId: 'e1',
      customerId: 'c1',
      papers: [{ kind: 'ID_CARD', attachmentIds: ['p2'] }],
    });
    expect(paper!.newPages).toEqual([{ id: 'p2' }, { id: 'p1' }]);
  });

  it('an approved renewal: its page is on the customer too, and is new, not on file beside itself', async () => {
    const { db } = dbWith([{ id: 'p1', kind: 'ID_CARD', editId: 'e1', customerId: 'c1' }]);
    expect(
      await renewedPaperPages(db, { editId: 'e1', customerId: 'c1', papers: [{ kind: 'ID_CARD', attachmentIds: ['p1'] }] })
    ).toEqual([{ kind: 'ID_CARD', newPages: [{ id: 'p1' }], currentPages: [] }]);
  });

  it('a list of requests: one read, and no request sees another’s pages or another customer’s', async () => {
    const { db, findMany } = dbWith(rows);
    const pages = await renewedPaperPagesOf(db, [
      { editId: 'e1', customerId: 'c1', papers: [{ kind: 'ID_CARD', attachmentIds: ['p1', 'p2'] }] },
      { editId: 'e2', customerId: 'c2', papers: [{ kind: 'ID_CARD', attachmentIds: ['q1'] }] },
    ]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(pages.get('e1')![0]).toMatchObject({ newPages: [{ id: 'p1' }, { id: 'p2' }], currentPages: [{ id: 'old-a' }, { id: 'old-b' }] });
    expect(pages.get('e2')![0]).toMatchObject({ newPages: [{ id: 'q1' }], currentPages: [{ id: 'old-c2' }] });
  });

  it('nothing to read: the database is not asked', async () => {
    const { db, findMany } = dbWith([]);
    expect((await renewedPaperPagesOf(db, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('the SQL filter takes the name of a table, and nothing else', () => {
    expect(isRenewedPaperSql('e').sql).toBe(`(e."attachmentChanges" @> '[{"action":"${RENEWED_PAPER_ACTION}"}]'::jsonb)`);
    expect(isRenewedPaperSql('e').values).toEqual([]);
    for (const bad of ['', 'e"', 'e; --', 'e.x', '1e', 'E']) expect(() => isRenewedPaperSql(bad), bad).toThrow();
  });
});
