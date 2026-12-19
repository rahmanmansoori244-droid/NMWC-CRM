// @vitest-environment node
/**
 * The pages of a renewed credit paper that was sent back and not sent again (owner
 * decision 2026-12-19, lib/photo-gc-returned.ts). Which requests and pages Postgres
 * picks, and the races, are proven by tests/integration/renewed-papers-30-days.test.ts;
 * here, the order of the statements for one request, and that each doubt stops it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Prisma } from '@prisma/client';

const h = vi.hoisted(() => ({
  steps: [] as string[],
  /** What the second reading of the request finds. */
  request: [] as Array<Record<string, unknown>>,
  release: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/renewed-papers-apply', () => ({
  releaseRenewedPaperPages: async (...args: unknown[]) => {
    h.steps.push('release');
    return h.release(...args);
  },
}));

import { releaseReturnedPaper } from '@/lib/photo-gc-returned';
import { renewedPaperEntries } from '@/lib/renewed-papers';

const CUTOFF = new Date('2026-12-01T03:00:00.000Z');
const SENT_BACK = new Date('2026-11-30T09:12:00.000Z');
const PAPER = { id: 'edit1', customerId: 'customer1' };
const sentBack = (over: Record<string, unknown> = {}) => ({
  submittedById: 'user1',
  reviewedAt: SENT_BACK,
  process: 'UPDATE',
  target: 'CUSTOMER',
  isReactivation: false,
  branchId: null,
  fieldChanges: [],
  attachmentChanges: renewedPaperEntries([{ kind: 'ID_CARD', attachmentIds: ['page1', 'page2'] }]),
  ...over,
});

/** A statement as Prisma is given it, tagged (the locks) or built (the request). */
const read = (first: TemplateStringsArray | Prisma.Sql, values: unknown[]) =>
  'raw' in first ? { sql: first.join('?'), values } : { sql: first.sql, values: first.values };
const tx = {
  $executeRaw: async (first: TemplateStringsArray, ...values: unknown[]) => {
    const { sql } = read(first, values);
    expect(sql).toBe("SELECT set_config('lock_timeout', ?, true)");
    h.steps.push(`wait at most ${values.join()}`);
    return 1;
  },
  $queryRaw: async (first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
    const { sql, values } = read(first, rest);
    if (/^SELECT "id" FROM "Customer" WHERE "id" = \? FOR UPDATE$/.test(sql)) {
      h.steps.push(`lock ${values.join()}`);
      return [{ id: values[0] }];
    }
    expect(sql).toContain('FROM "CustomerEdit" e');
    expect(values.slice(0, 2)).toEqual([PAPER.id, PAPER.customerId]);
    h.steps.push('read the request again');
    return h.request;
  },
} as unknown as Prisma.TransactionClient;

beforeEach(() => {
  h.steps = [];
  h.request = [sentBack()];
  h.release.mockReset().mockResolvedValue(['page1', 'page2']);
});

describe('releaseReturnedPaper', () => {
  it('locks the customer, reads the request again, and only then removes its pages, dated the day it was sent back', async () => {
    expect(await releaseReturnedPaper(tx, PAPER, CUTOFF)).toBe(2);
    expect(h.steps).toEqual(['wait at most 2s', 'lock customer1', 'read the request again', 'release']);
    expect(h.release.mock.calls).toEqual([
      [
        tx,
        // The row names the sender, and no device: he did not do it, and its reason says who did.
        { actorId: 'user1', ip: null, userAgent: null },
        {
          editId: 'edit1',
          now: SENT_BACK,
          reason: 'system: page of a renewed paper that was sent back or closed more than 30 days ago and not sent again',
        },
      ],
    ]);
  });

  it('one that changed since it was listed keeps its pages', async () => {
    h.request = [];
    expect(await releaseReturnedPaper(tx, PAPER, CUTOFF)).toBe(0);
    expect(h.release).not.toHaveBeenCalled();
  });

  it.each([
    ['an ordinary update', { attachmentChanges: [], fieldChanges: [{ field: 'primaryPhone' }] }],
    ['a new-customer request', { process: 'CREATE' }],
    ['a close request', { target: 'BRANCH', branchId: 'branch1' }],
    ['a paper with a change in it', { fieldChanges: [{ field: 'primaryPhone' }] }],
    ['a paper of a later shape', { attachmentChanges: [{ v: 2, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: 'page1' }] }],
  ])('what cannot be read as a renewed paper keeps its pages, and fails out loud: %s', async (_label, over) => {
    h.request = [sentBack(over)];
    await expect(releaseReturnedPaper(tx, PAPER, CUTOFF)).rejects.toThrow('the request cannot be read as a renewed paper');
    expect(h.release).not.toHaveBeenCalled();
  });
});
