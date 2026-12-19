/**
 * What becomes of the pages of a renewed credit paper (lib/renewed-papers.ts).
 *
 * Every function here runs inside its caller's transaction: what happens to the
 * request and what happens to its pages commit together, or neither does.
 */
import type { Prisma } from '@prisma/client';
import { writeAudit, type AuditEnvelope } from './audit';
import { UNWIRED_LIVE } from './photo-attach';

/**
 * Release the pages a renewed-paper request holds that will never go on file: it
 * was sent again with other pages, its sender cleared it, or a merge closed it.
 * Nothing released photos claimed by an ended request before, and these are
 * pictures of identity documents.
 *
 * Soft-deleted as any removed photo is, so the photo clean-up deletes the file
 * after the same wait (app/api/cron/photo-gc), each with its own SOFT_DELETE row
 * and its fingerprint kept (gap 15). `keepIds` are the pages the caller still
 * needs: those it moves to the new request.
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
  input: { editId: string; now: Date; reason: string; keepIds?: readonly string[] }
): Promise<string[]> {
  const { editId, now, reason, keepIds = [] } = input;
  const released = await tx.attachment.updateManyAndReturn({
    where: { ...UNWIRED_LIVE, editId, id: { notIn: [...keepIds] } },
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
