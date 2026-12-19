/**
 * Launch fix (returned work): which of a salesman's sent-back requests still
 * wait on him — the one query behind Today's "Needs correction" tile, Work's
 * sent-back rows, /rejected and the edit page's "sent back" banner. It reads by
 * who sent the request, so it answers for a Manager's own renewed papers too
 * (owner decisions 2026-12-19): the only requests of his that can be sent back.
 *
 * An update is never fixed in place: he answers a sent-back update by sending
 * a NEW request (services/edits.ts — every submit is a new row), so the row
 * that was sent back stays NEEDS_CORRECTION for good. That is the record of the
 * decision, and the dashboard counts it so ("A sent-back update or close
 * request stays sent back for good", app/(app)/dashboard/cards.tsx). These
 * lists counted every such row, so the red counter never went down.
 *
 * A sent-back request is ANSWERED once the same salesman has sent a later
 * request of the same kind on the same customer — the same branch, for a close
 * or a reactivation (lib/submission-replay.ts requestKindOf) — whatever became
 * of it. Nothing is written to mark it: the later request is the trail, and the
 * submit also writes an audit row on the old one it answers (services/edits.ts,
 * services/paper-renewals.ts). A new-customer request reuses its own row
 * (services/creates.ts), so it leaves these lists by its own state: resubmitted,
 * saved as a draft or withdrawn. A request whose customer has since been archived
 * waits on nobody.
 *
 * A renewed paper (lib/renewed-papers.ts) is stored as an update and is a kind of
 * its own: changing a phone number does not answer a sent-back paper, nor a paper
 * a sent-back change. And it is answered PAPER BY PAPER (owner rule 12,
 * 2026-12-19): the request may carry several, and it waits until every one of them
 * is in a later request of his, or he clears it. Sending only the tax card leaves
 * a sent-back ID card where it was. So two sent-back requests of one customer can
 * wait at once, and one can wait for only some of its papers: papersStillToSend
 * says which, out of the very SQL that keeps it on the list.
 *
 * One he has nothing to send again for — "the number on file is right", or a
 * Manager has since written the values, or the customer has left his route — he
 * clears himself (services/edits.ts clearReturnedEditAction). A submit with no
 * change is refused, so without it such a request waited on him for good. The
 * clear changes nothing on the request: it writes the audit row below on it, and
 * that row is what takes it off these lists.
 *
 * Raw SQL for the NOT EXISTS: Prisma cannot compare a row with a later one. The
 * outer read uses CustomerEdit(submittedById, state), the inner ones
 * CustomerEdit(customerId, state) and AuditLog(entityType, entityId, at).
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { CREDIT_DOCUMENT_KINDS, type CreditDocumentKind } from './credit-documents';
import { RENEWED_PAPER_ACTION } from './renewed-papers';
import { isRenewedPaperSql } from './renewed-papers-db';

type Db = Pick<PrismaClient, '$queryRaw'> | Prisma.TransactionClient;

/**
 * The reason on the audit row that clears a sent-back request he will not send again,
 * in the permanent record, so it has to be true of who cleared it: a salesman, or
 * since 2026-12-19 a Manager with a renewed paper of his own. The lists know both.
 */
export const RETURNED_CLEARED_REASON = 'cleared by the salesman: nothing to send again';
export const RETURNED_CLEARED_BY_SENDER_REASON = 'cleared by its sender: nothing to send again';

export type ReturnedFilter = {
  /** Only this customer's. */
  customerId?: string;
  /** Only updates of the customer (not new-customer, close or reactivation requests, nor a renewed paper). */
  updatesOnly?: boolean;
  /** Only renewed credit papers. Not with updatesOnly: no request is both. */
  papersOnly?: boolean;
};

/**
 * `n` is a request of the same kind its sender sent after `e` was sent back to him.
 * One kind of them answers nothing: a renewed paper that was closed. Only a merge
 * closes one (services/duplicates.ts), undecided and with its pages taken away, so
 * the paper he still owes is not on its way (owner rule 12).
 */
const SENT_LATER = Prisma.sql`
            n."customerId" = e."customerId"
        AND n."submittedById" = e."submittedById"
        AND n."process" = e."process"
        AND n."target" = e."target"
        AND n."isReactivation" = e."isReactivation"
        AND n."branchId" IS NOT DISTINCT FROM e."branchId"
        AND ${isRenewedPaperSql('n')} = ${isRenewedPaperSql('e')}
        AND n."state" <> 'DRAFT'
        AND NOT (n."state" = 'REJECTED' AND ${isRenewedPaperSql('n')})
        AND n."submittedAt" > COALESCE(e."reviewedAt", e."submittedAt", e."createdAt")`;

/**
 * Owner rule 12: the papers of `e` that no later request carries. The column is
 * taken apart only where it holds a list: Postgres may ask this of a row before it
 * knows that the row is a paper, and any other value would fail the whole query.
 */
const PAPERS_TO_SEND = Prisma.sql`
     SELECT p."entry" ->> 'kind'
       FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(e."attachmentChanges") = 'array' THEN e."attachmentChanges" ELSE '[]'::jsonb END
            ) AS p("entry")
      WHERE p."entry" ->> 'action' = ${RENEWED_PAPER_ACTION}
        AND NOT EXISTS (
          SELECT 1
            FROM "CustomerEdit" n
           WHERE ${SENT_LATER}
             AND n."attachmentChanges" @> jsonb_build_array(
                   jsonb_build_object('action', ${RENEWED_PAPER_ACTION}::text, 'kind', p."entry" -> 'kind')))`;

function openReturnedWhere(userId: string, f: ReturnedFilter): Prisma.Sql {
  return Prisma.sql`
       e."submittedById" = ${userId}
   AND e."state" = 'NEEDS_CORRECTION'
   ${f.customerId ? Prisma.sql`AND e."customerId" = ${f.customerId}` : Prisma.empty}
   ${
     f.updatesOnly
       ? Prisma.sql`AND e."process" = 'UPDATE' AND e."target" = 'CUSTOMER' AND NOT e."isReactivation" AND NOT ${isRenewedPaperSql('e')}`
       : Prisma.empty
   }
   ${f.papersOnly ? Prisma.sql`AND ${isRenewedPaperSql('e')}` : Prisma.empty}
   AND (e."customerId" IS NULL OR c."deletedAt" IS NULL)
   AND NOT EXISTS (
     SELECT 1
       FROM "CustomerEdit" n
      WHERE ${SENT_LATER}
        AND NOT ${isRenewedPaperSql('e')})
   AND (NOT ${isRenewedPaperSql('e')} OR EXISTS (${PAPERS_TO_SEND}))
   AND NOT EXISTS (
     SELECT 1
       FROM "AuditLog" a
      WHERE a."entityType" = 'CustomerEdit'
        AND a."entityId" = e."id"
        AND a."reason" IN (${RETURNED_CLEARED_REASON}, ${RETURNED_CLEARED_BY_SENDER_REASON}))`;
}

/** The ids of his sent-back requests still waiting on him, latest decision first. */
export async function openReturnedIds(
  db: Db,
  userId: string,
  opts: ReturnedFilter & { take?: number } = {}
): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
SELECT e."id"
  FROM "CustomerEdit" e
  LEFT JOIN "Customer" c ON c."id" = e."customerId"
 WHERE ${openReturnedWhere(userId, opts)}
 ORDER BY e."reviewedAt" DESC NULLS LAST, e."id"
 ${opts.take ? Prisma.sql`LIMIT ${opts.take}` : Prisma.empty}`;
  return rows.map((r) => r.id);
}

/** How many of his sent-back requests still wait on him. */
export async function countOpenReturned(db: Db, userId: string): Promise<number> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
SELECT count(*)::int AS "n"
  FROM "CustomerEdit" e
  LEFT JOIN "Customer" c ON c."id" = e."customerId"
 WHERE ${openReturnedWhere(userId, {})}`;
  return row?.n ?? 0;
}

/**
 * Which papers each of these sent-back requests still waits for, in the one order
 * papers are named in, by request id. Only a paper request of his that waits on him
 * has an entry: the same rows openReturnedIds lists with papersOnly. The list is
 * empty only when what it waits for is none of the four papers; he can still clear it.
 */
export async function papersStillToSend(
  db: Db,
  userId: string,
  editIds: readonly string[]
): Promise<Map<string, CreditDocumentKind[]>> {
  if (editIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ id: string; kinds: (string | null)[] }[]>`
SELECT e."id", ARRAY(${PAPERS_TO_SEND}) AS "kinds"
  FROM "CustomerEdit" e
  LEFT JOIN "Customer" c ON c."id" = e."customerId"
 WHERE e."id" IN (${Prisma.join(editIds)})
   AND ${openReturnedWhere(userId, { papersOnly: true })}`;
  return new Map(rows.map((r) => [r.id, CREDIT_DOCUMENT_KINDS.filter((kind) => r.kinds.includes(kind))]));
}

/** Rows read by id, back in the order the ids came in. */
export function inIdOrder<T extends { id: string }>(ids: readonly string[], rows: readonly T[]): T[] {
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [r] : [];
  });
}
