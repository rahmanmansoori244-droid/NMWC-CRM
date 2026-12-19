/**
 * Renewed credit papers (lib/renewed-papers.ts), the part that needs the
 * database: the filters that tell a renewed paper from other requests, and the
 * one reader of its pages.
 *
 * The filters ask only whether an entry carries the action, as
 * carriesRenewedPaper does: enough to keep papers apart in a list or a count.
 * Whether the request is a whole, readable renewal is readRenewedPapers' answer,
 * on the row itself.
 *
 * Proven on Postgres, against each other and against the reader, by
 * tests/integration/renewed-papers-base.test.ts.
 */
import { Prisma } from '@prisma/client';
import type { CreditDocumentKind } from './credit-documents';
import { RENEWED_PAPER_ACTION, type RenewedPaper } from './renewed-papers';

/**
 * Whether the CustomerEdit row under `alias` is a renewed paper, in raw SQL. True
 * or false, never null: the column is required. `alias` is written into the
 * statement, so it is a name in the code, never a value from outside.
 */
export function isRenewedPaperSql(alias: string): Prisma.Sql {
  if (!/^[a-z][a-z0-9_]*$/.test(alias)) throw new Error('isRenewedPaperSql: not a table alias');
  return Prisma.raw(`(${alias}."attachmentChanges" @> '[{"action":"${RENEWED_PAPER_ACTION}"}]'::jsonb)`);
}

/**
 * The same test as a Prisma filter. `NOT: renewedPaperWhere` is every other
 * request that holds a list, which is every one the app has written: Prisma adds
 * its own "is a list" to a JSON list filter, and keeps it under NOT, so a row
 * holding anything else would be in neither half. Where a figure has to add up
 * whatever is stored, use the SQL above: its NOT is every other row.
 */
export const renewedPaperWhere = {
  attachmentChanges: { array_contains: [{ action: RENEWED_PAPER_ACTION }] },
} satisfies Prisma.CustomerEditWhereInput;

export type RenewedPaperPage = { id: string };

/** One paper of a renewal: the pages sent, and the pages on the customer's file. */
export type RenewedPaperPages = {
  kind: CreditDocumentKind;
  /** The request's live pages, in the order they were sent. */
  newPages: RenewedPaperPage[];
  /** The customer's live pages of the same kind that are not the request's own, oldest first. */
  currentPages: RenewedPaperPage[];
};

/** The request whose pages to read: its id, its customer, and readRenewedPapers' papers. */
export type RenewedPaperRequest = { editId: string; customerId: string; papers: readonly RenewedPaper[] };

/**
 * The pages of several renewals in one read (a list of requests), by request id.
 * Live rows only, and one statement, so the new and the current pages of a
 * request are as they stood at one moment. No lock is taken: Remove locks a
 * customer before its photo, and a decision holds the request before it asks
 * (lib/decision-token.ts), so a lock here could deadlock with it.
 *
 * A page that went on file keeps its request's id (editId) beside its customer,
 * so an approved renewal still reads as its new pages, and any later renewal
 * sees them as the pages on file.
 */
export async function renewedPaperPagesOf(
  db: Pick<Prisma.TransactionClient, 'attachment'>,
  requests: readonly RenewedPaperRequest[]
): Promise<Map<string, RenewedPaperPages[]>> {
  if (requests.length === 0) return new Map();
  const rows = await db.attachment.findMany({
    where: {
      deletedAt: null,
      kind: { in: [...new Set(requests.flatMap((r) => r.papers.map((p) => p.kind)))] },
      OR: [
        { editId: { in: requests.map((r) => r.editId) } },
        { customerId: { in: requests.map((r) => r.customerId) } },
      ],
    },
    select: { id: true, kind: true, editId: true, customerId: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return new Map(
    requests.map((r) => [
      r.editId,
      r.papers.map(({ kind, attachmentIds }) => {
        const ofKind = rows.filter((a) => a.kind === kind);
        // A live page the request claims that is not among those it was sent with
        // is shown too, last: hidden, the approver would decide without it.
        const sentAt = (id: string) => (attachmentIds.includes(id) ? attachmentIds.indexOf(id) : attachmentIds.length);
        return {
          kind,
          newPages: ofKind
            .filter((a) => a.editId === r.editId)
            .sort((a, b) => sentAt(a.id) - sentAt(b.id))
            .map(({ id }) => ({ id })),
          currentPages: ofKind
            .filter((a) => a.customerId === r.customerId && a.editId !== r.editId)
            .map(({ id }) => ({ id })),
        };
      }),
    ])
  );
}

/** renewedPaperPagesOf for one request: what its page shows, and what a decision on it re-reads. */
export async function renewedPaperPages(
  db: Pick<Prisma.TransactionClient, 'attachment'>,
  request: RenewedPaperRequest
): Promise<RenewedPaperPages[]> {
  return (await renewedPaperPagesOf(db, [request])).get(request.editId) ?? [];
}
