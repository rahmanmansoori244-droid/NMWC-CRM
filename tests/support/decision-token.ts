/**
 * N01 test support: the decision token a freshly loaded approval page would
 * render for a request, read from the database the way the page reads it —
 * the row, and for a new-customer request its live decision-bound documents
 * (guarantees, credit documents, the signed credit application), for a renewed
 * paper its new pages and the pages on the customer's file.
 *
 * Approve and reject refuse a call without a token, so every integration test
 * that decides a request sends one. Tests that hold a token across a change to
 * the request (a correction round, a step-back, a removed guarantee) are proving
 * the refusal; every other caller takes a fresh one right before deciding.
 */
import type { PrismaClient } from '@prisma/client';
import { decisionBoundWhere, decisionTokenFor } from '@/lib/decision-token';
import { readRenewedPapers, renewedPaperPagesTokenIds } from '@/lib/renewed-papers';
import { renewedPaperPages } from '@/lib/renewed-papers-db';

export async function freshDecisionToken(prisma: PrismaClient, editId: string): Promise<string> {
  const row = await prisma.customerEdit.findUniqueOrThrow({
    where: { id: editId },
    select: {
      process: true,
      cycle: true,
      currentStepIndex: true,
      stageEnteredAt: true,
      requestedCreditLimit: true,
      requestedPaymentTermDays: true,
      target: true,
      isReactivation: true,
      branchId: true,
      fieldChanges: true,
      attachmentChanges: true,
      customerId: true,
    },
  });
  const read = readRenewedPapers(row);
  if (read.state === 'papers') {
    const pages = await renewedPaperPages(prisma, { editId, customerId: row.customerId!, papers: read.papers });
    return decisionTokenFor(row, renewedPaperPagesTokenIds(pages));
  }
  // The approval page's own query (app/(app)/approvals/[id]/page.tsx).
  const guarantees =
    row.process === 'CREATE'
      ? await prisma.attachment.findMany({
          where: decisionBoundWhere(editId),
          select: { id: true },
        })
      : [];
  return decisionTokenFor(
    row,
    guarantees.map((g) => g.id)
  );
}
