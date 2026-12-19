/**
 * What becomes of the pages of a renewed credit paper (lib/renewed-papers.ts):
 * they go on the customer's file at the last approval, in the place of the pages
 * of the same papers that were there (applyRenewedPapersInTx), or they are
 * released (releaseRenewedPaperPages).
 *
 * Every function here runs inside its caller's transaction: what happens to the
 * request and what happens to its pages commit together, or neither does.
 */
import { Prisma, type PaymentTerms } from '@prisma/client';
import { writeAudit, type AuditEnvelope } from './audit';
import type { CreditDocumentKind } from './credit-documents';
import { STALE_VIEW_MESSAGE, assertGuaranteesAsViewed, type DecisionView } from './decision-token';
import { ConflictError, type ConflictMeta } from './errors';
import { UNWIRED_LIVE } from './photo-attach';
import {
  RENEWED_PAPER_NOT_CREDIT_MESSAGE,
  renewedPapersLabel,
  type RenewedPaper,
  type RenewedPaperEdit,
} from './renewed-papers';
import { renewedPaperPages } from './renewed-papers-db';

/** One paper that went on file: the pages bound to the customer, and the pages they replaced. */
export type FiledPaper = { kind: CreditDocumentKind; boundIds: string[]; replacedIds: string[] };

/** The request no longer holds the pages it was sent with. No reload repairs that; sending it again does. */
export const RENEWED_PAPER_PAGES_CHANGED_MESSAGE =
  'The pages of this renewed paper are no longer the ones it was sent with, so it cannot be approved. Reject it, so that it can be sent again.';

/**
 * The last approval of a renewed paper: the one place its pages go on file. Until
 * this ran, the approval wrote nothing to the customer (`fieldChanges` is empty),
 * so it files every page of every paper, or it throws and the whole approval rolls
 * back: the request stays where it was, and Reject still works.
 *
 * Call it in the approval's transaction, with the request claimed and the customer
 * read under its row lock (lib/locks.ts). In order:
 *   1. The customer is still on credit terms. The paper was sent for one that was.
 *   2. The request's live pages and the customer's live pages of these kinds are
 *      locked, and only then compared with what the approver's page showed. The
 *      same comparison ran straight after the claim without a lock, where a Remove
 *      still in flight is not seen (lib/decision-token.ts); here nothing can move:
 *      a page joins a customer's file only under the customer's lock, and nobody
 *      adds one to a request that is waiting.
 *   3. The request still has exactly the pages it was sent with. Shown to the
 *      approver, so the comparison above passes, but not a whole paper.
 *   4. Paper by paper: the new pages are bound, keeping the request's id, which is
 *      how the customer's file says where a page came from; and the pages that were
 *      on file, by the ids read before that, are soft-deleted. The photo clean-up
 *      deletes those 30 days later, as any replaced photo. Each write says what it
 *      expects to change and its count is checked. No page on file, and more pages
 *      than one paper holds (two customers merged), are both right.
 *   5. One SOFT_DELETE row per page replaced (the shape of services/photos.ts
 *      softDeleteReplaced), and one row on the customer naming papers and pages.
 *
 * Nothing else of the customer is touched: no column, no version, no score, no
 * Temix state, no document of another kind. These papers are in none of them.
 */
export async function applyRenewedPapersInTx(
  tx: Prisma.TransactionClient,
  input: {
    edit: { id: string; customerId: string | null } & RenewedPaperEdit;
    /** The live customer, as read under its lock in this transaction. */
    customer: { id: string; paymentTerms: PaymentTerms };
    /** readRenewedPapers(edit): never an empty list. */
    papers: readonly RenewedPaper[];
    /** What the approver's page showed (lib/decision-token.ts). */
    expected: DecisionView;
    /** The approver's (its actorId). */
    env: AuditEnvelope;
    lost: ConflictMeta;
  }
): Promise<FiledPaper[]> {
  const { edit, customer, papers, expected, env, lost } = input;
  if (customer.paymentTerms !== 'CREDIT') {
    throw new ConflictError('RENEWED_PAPER_NOT_CREDIT', RENEWED_PAPER_NOT_CREDIT_MESSAGE);
  }

  // "kind"::text: the kinds are bound as text, which an enum column does not compare with.
  await tx.$queryRaw`SELECT "id" FROM "Attachment" WHERE "deletedAt" IS NULL AND "kind"::text IN (${Prisma.join(papers.map((p) => p.kind))}) AND ("editId" = ${edit.id} OR "customerId" = ${customer.id}) ORDER BY "id" COLLATE "C" FOR UPDATE`;
  await assertGuaranteesAsViewed(tx, edit, expected, lost);
  const pages = await renewedPaperPages(tx, { editId: edit.id, customerId: customer.id, papers });
  const toFile = papers.map(({ kind, attachmentIds }) => {
    const now = pages.find((p) => p.kind === kind);
    return {
      kind,
      boundIds: attachmentIds,
      liveIds: (now?.newPages ?? []).map((a) => a.id),
      replacedIds: (now?.currentPages ?? []).map((a) => a.id),
    };
  });
  if (toFile.some((p) => p.liveIds.join() !== p.boundIds.join())) {
    throw new ConflictError('NEEDS_REUPLOAD', RENEWED_PAPER_PAGES_CHANGED_MESSAGE);
  }

  const filedAt = new Date();
  for (const { kind, boundIds, replacedIds } of toFile) {
    const bound = await tx.attachment.updateMany({
      where: { id: { in: boundIds }, ...UNWIRED_LIVE, editId: edit.id, kind },
      data: { customerId: customer.id },
    });
    const replaced = await tx.attachment.updateManyAndReturn({
      where: { id: { in: replacedIds }, deletedAt: null, customerId: customer.id, kind },
      data: { deletedAt: filedAt },
      select: { id: true, branchId: true, editId: true, capturedById: true, capturedAt: true, hash: true },
    });
    // The rows are locked and were just read, so neither count can differ. Were
    // one to, a page would be filed beside the one it replaces, or not at all.
    if (bound.count !== boundIds.length || replaced.length !== replacedIds.length) {
      throw new ConflictError('PHOTO_CHANGED', STALE_VIEW_MESSAGE, lost);
    }
    replaced.sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const a of replaced) {
      await writeAudit(tx, env, {
        action: 'SOFT_DELETE',
        entityType: 'Attachment',
        entityId: a.id,
        reason: 'page replaced by a renewed paper',
        before: {
          kind,
          slot: null,
          customerId: customer.id,
          branchId: a.branchId,
          editId: a.editId,
          capturedById: a.capturedById,
          capturedAt: a.capturedAt.toISOString(),
          hash: a.hash,
        } as Prisma.InputJsonValue,
        after: { replacedBy: boundIds, viaEditId: edit.id } as Prisma.InputJsonValue,
      });
    }
  }

  const filed = toFile.map(({ kind, boundIds, replacedIds }): FiledPaper => ({ kind, boundIds, replacedIds }));
  await writeAudit(tx, env, {
    action: 'UPDATE',
    entityType: 'Customer',
    entityId: customer.id,
    reason: `renewed paper put on file: ${renewedPapersLabel(papers)}`,
    before: { papers: filed.map((p) => ({ kind: p.kind, attachmentIds: p.replacedIds })) } as Prisma.InputJsonValue,
    after: {
      papers: filed.map((p) => ({ kind: p.kind, attachmentIds: p.boundIds })),
      editId: edit.id,
    } as Prisma.InputJsonValue,
  });
  return filed;
}

/**
 * Release the pages a renewed-paper request holds that will never go on file: it
 * was sent again with other pages, its sender cleared it, or a merge closed it.
 * Nothing released photos claimed by an ended request before, and these are
 * pictures of identity documents.
 *
 * Soft-deleted as any removed photo is, so the photo clean-up deletes the file
 * after the same wait (app/api/cron/photo-gc), each with its own SOFT_DELETE row
 * and its fingerprint kept (gap 15). `keepIds` are the pages the caller still
 * needs: those it moves to the new request. `kinds` releases the pages of those
 * papers only: a sent-back paper he has not sent again keeps its pages for him
 * (owner rule 12). Without it, every paper's. `now` is the day the 30 days until the
 * files are deleted are counted from: today, but for a paper that was sent back and is
 * not sent again the day it was sent back.
 *
 * Only a live page of this request that is on no customer and no shop is touched,
 * in one statement that returns exactly the rows it changed. A page filed by an
 * approval keeps its request's id, and is never released; nor is one that a
 * Remove took a moment earlier, so no page is said to be released twice. Returns
 * the ids released, in id order.
 */
export async function releaseRenewedPaperPages(
  tx: Prisma.TransactionClient,
  env: AuditEnvelope,
  input: {
    editId: string;
    now: Date;
    reason: string;
    keepIds?: readonly string[];
    kinds?: readonly CreditDocumentKind[];
  }
): Promise<string[]> {
  const { editId, now, reason, keepIds = [], kinds } = input;
  const released = await tx.attachment.updateManyAndReturn({
    where: {
      ...UNWIRED_LIVE,
      editId,
      id: { notIn: [...keepIds] },
      ...(kinds ? { kind: { in: [...kinds] } } : {}),
    },
    data: { deletedAt: now },
    select: { id: true, kind: true, capturedById: true, capturedAt: true, hash: true },
  });
  released.sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const a of released) {
    await writeAudit(tx, env, {
      action: 'SOFT_DELETE',
      entityType: 'Attachment',
      entityId: a.id,
      reason,
      before: {
        kind: a.kind,
        editId,
        capturedById: a.capturedById,
        capturedAt: a.capturedAt.toISOString(),
        hash: a.hash,
      } as Prisma.InputJsonValue,
    });
  }
  return released.map((a) => a.id);
}
