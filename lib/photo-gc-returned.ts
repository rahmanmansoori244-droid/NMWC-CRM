/**
 * Owner rule (2026-12-19): the pages of a renewed credit paper (lib/renewed-papers.ts)
 * that was sent back and not sent again are deleted 30 days after the day it was sent
 * back. Until then its sender can send the good ones again (services/paper-renewals.ts).
 *
 * So until then they are live photos: on the request, and on no customer. The nightly
 * clean-up (app/api/cron/photo-gc) deletes removed photos only, so the same run first
 * removes them here, dated the day the request was sent back, which is the day the 30 are
 * counted from. Its main loop then finds them past the cut-off and deletes them that
 * night, with every check it makes of any other photo (lib/photo-gc.ts).
 *
 * The page decides, not the list its request is on: it may still wait on its sender, he
 * may have cleared it or sent only another of its papers again, and its customer may be
 * archived. A page he did send again is on the newer request, whose own day counts; a
 * page on file is on a customer; and a request waiting for a decision is not sent back.
 *
 * Nothing else is covered. The photos of a NEW-CUSTOMER request that was sent back are
 * kept for ever, as before: no period has been decided for them
 * (docs/compliance/DATA-RETENTION-SCHEDULE.md, known gap 5).
 */
import { Prisma } from '@prisma/client';
import { systemAuditEnvelope } from './audit';
import { lockCustomerRow } from './locks';
import { pastCutoffSql } from './photo-gc';
import { readRenewedPapers } from './renewed-papers';
import { releaseRenewedPaperPages } from './renewed-papers-apply';
import { isRenewedPaperSql } from './renewed-papers-db';
import { RETENTION_RULES } from './retention-rules';

/** A sent-back paper whose 30 days are over, and the customer it was on when it was listed. */
export type ReturnedPaper = { id: string; customerId: string };

/** On the audit row of each page. `system:`, because the row names the sender and he did not do it. */
const REASON = `system: page of a renewed paper that was sent back more than ${RETENTION_RULES['photo-detached-30d'].days} days ago and not sent again`;

/** How long a request waits for a lock before it is left for another night. */
const LOCK_WAIT = '2s';

/** The CustomerEdit row under `e` is a renewed paper, sent back before the cut-off. */
const sentBackBeforeSql = (cutoff: Date) => Prisma.sql`
       e."state" = 'NEEDS_CORRECTION' AND ${isRenewedPaperSql('e')}
   AND ${pastCutoffSql(Prisma.sql`e."reviewedAt"`, cutoff)}`;

/**
 * The papers that were sent back before the cut-off and still have a page to remove, the
 * longest waiting first. All of them in one read, so that some that fail every night can
 * never keep the others off the list.
 */
export function returnedPapersDue(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  cutoff: Date
): Promise<ReturnedPaper[]> {
  return db.$queryRaw<ReturnedPaper[]>(Prisma.sql`
SELECT e."id", e."customerId"
  FROM "CustomerEdit" e
 WHERE ${sentBackBeforeSql(cutoff)}
   AND e."customerId" IS NOT NULL
   AND EXISTS (
     SELECT 1
       FROM "Attachment" a
      WHERE a."editId" = e."id" AND a."deletedAt" IS NULL
        AND a."customerId" IS NULL AND a."branchId" IS NULL AND a."branchExtraId" IS NULL)
 ORDER BY e."reviewedAt", e."id"`);
}

/**
 * Remove the pages one of those papers still holds, in the caller's transaction. Returns
 * how many: none when it has changed since it was listed.
 *
 * The customer's row lock comes first, as in Send, Clear and a merge: of a Send and this,
 * the second sees what the first did, so no page is both sent again and removed. An
 * archived customer is locked like any other. The request is read only after that, and
 * only on the customer that is locked: a merge may have moved it to another since, and
 * then it is left for the next night rather than changed under the wrong lock.
 *
 * Each wait for a lock is cut off. Without that a statement waits for as long as the
 * other transaction lives, whatever time this one was given: Prisma ends a transaction
 * that is over its time only between two statements.
 */
export async function releaseReturnedPaper(
  tx: Prisma.TransactionClient,
  paper: ReturnedPaper,
  cutoff: Date
): Promise<number> {
  await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_WAIT}, true)`;
  await lockCustomerRow(tx, paper.customerId);
  const [request] = await tx.$queryRaw<
    Array<{
      submittedById: string;
      reviewedAt: Date;
      process: string;
      target: string;
      isReactivation: boolean;
      branchId: string | null;
      fieldChanges: unknown;
      attachmentChanges: unknown;
    }>
  >(Prisma.sql`
SELECT e."submittedById", e."reviewedAt", e."process"::text, e."target"::text, e."isReactivation",
       e."branchId", e."fieldChanges", e."attachmentChanges"
  FROM "CustomerEdit" e
 WHERE e."id" = ${paper.id} AND e."customerId" = ${paper.customerId}
   AND ${sentBackBeforeSql(cutoff)}`);
  if (!request) return 0;
  // It says it is a renewed paper and is not what the app writes as one: a person looks first.
  if (readRenewedPapers(request).state !== 'papers') throw new Error('the request cannot be read as a renewed paper');
  const released = await releaseRenewedPaperPages(tx, systemAuditEnvelope(request.submittedById), {
    editId: paper.id,
    now: request.reviewedAt,
    reason: REASON,
  });
  return released.length;
}
