'use server';

import { prisma } from '@/lib/db';
import { src, withChangeContext } from '@/lib/change-context';
import { Role, EditState, TemixSyncState, CustomerStatus, type Prisma } from '@prisma/client';
import { requireActor } from '@/lib/session';
import {
  ForbiddenError,
  ValidationError,
  NotFoundError,
  runAction,
  type SafeAction,
} from '@/lib/errors';
import { revalidatePath } from 'next/cache';
import { logger } from '@/lib/logger';
import { scoreCustomer } from '@/lib/completeness';
import {
  archiveDeactivationCode,
  deactivationCode,
  liveTemixCodeHolders,
  mergeTemixClash,
  resolveArchiveTemixState,
} from '@/lib/temix';
import { lockCustomersAndTemixCodeHolders } from '@/lib/locks';
import { getAuditEnvelope, writeAudit } from '@/lib/audit';
import { followBranchStatus, NO_STATUS_EVENTS, statusEvents } from '@/lib/customer-status';
import { notifyUsers, settleRequestAlerts } from '@/lib/notifications';
import { mergeClosedReason } from '@/lib/request-reasons';
import { carriesRenewedPaper } from '@/lib/renewed-papers';
import { releaseRenewedPaperPages } from '@/lib/renewed-papers-apply';
import {
  pairCandidates,
  parseDismissals,
  matchSignals,
  dismissalHides,
  pairKey,
  type DupRow,
  type DuplicateScan,
} from '@/lib/duplicate-pairing';

// RBAC-05-009: PRD §4 reserves duplicate merge to STEWARD. Previous code
// also accepted MANAGER which conflated master-data ops with people-ops
// privileges. Tightened to STEWARD only.
async function requireSteward() {
  const user = await requireActor(); // F15: refuses a session that must change its password
  if (user.role !== Role.STEWARD) {
    throw new ForbiddenError('Only the Data Steward can merge customers.');
  }
  return user;
}

/**
 * P1.4 (2026-05-10) — find duplicate candidate pairs across the live
 * customer master, but ONLY high-confidence pairs.
 *
 * NMWC reality:
 *   - One owner often runs many shops with the same primaryPhone — phone
 *     duplicates are LEGITIMATE, not a duplicate signal.
 *   - Chain shops (e.g. "ABU RETAJ AL M-…") share legalName prefixes across
 *     different areas — name fuzziness produced ~50 false positives per run
 *     and caused the steward to lose trust in the queue.
 *
 * The rules themselves (exact CR; exact name + phone + a shared region) and how
 * pairs are counted live in lib/duplicate-pairing.ts, where they are tested.
 * This function reads the rows and the Steward's "Mark distinct" history.
 *
 * Every live branch's region is read, not the first one's: the owner decided
 * (2026-09-25, item 16) that the triple matches on ANY shared region, the rule
 * the new-customer block already applied. The live-branch count is the length
 * of that same list.
 *
 * Customers are read in code order so the page shows the same pairs, in the
 * same order, from one load to the next. The pair history is read in the order
 * it was written, because the latest row for a pair decides it.
 */
export async function findDuplicateCandidates(limit = 100): Promise<DuplicateScan> {
  await requireSteward();

  const customers = await prisma.customer.findMany({
    where: { deletedAt: null },
    orderBy: { nmwcCode: 'asc' },
    select: {
      id: true,
      nmwcCode: true,
      legalName: true,
      primaryPhone: true,
      primaryPhoneNorm: true,
      crNumber: true,
      crNumberNorm: true,
      completenessScore: true,
      branches: { where: { deletedAt: null }, select: { regionId: true } },
    },
  });

  // dismissDuplicateCore and undoDismissDuplicateCore write these: AuditLog rows
  // with entityType 'CustomerPair' and entityId 'aId|bId'.
  const pairLog = await prisma.auditLog.findMany({
    where: { entityType: 'CustomerPair' },
    orderBy: [{ at: 'asc' }, { id: 'asc' }],
    select: {
      entityId: true,
      after: true,
      at: true,
      actor: { select: { fullName: true, username: true } },
    },
  });

  const rows: DupRow[] = customers.map((c) => ({
    id: c.id,
    nmwcCode: c.nmwcCode,
    legalName: c.legalName,
    primaryPhone: c.primaryPhone,
    primaryPhoneNorm: c.primaryPhoneNorm,
    crNumber: c.crNumber,
    crNumberNorm: c.crNumberNorm,
    completenessScore: c.completenessScore,
    branchCount: c.branches.length,
    regionIds: [...new Set(c.branches.map((b) => b.regionId))],
  }));
  return pairCandidates(
    rows,
    parseDismissals(
      pairLog.map((r) => ({
        entityId: r.entityId,
        after: r.after,
        at: r.at,
        by: r.actor?.fullName || r.actor?.username || null,
      }))
    ),
    limit
  );
}

// (P1.4 2026-05-10) — fuzzy-name + n-gram + Jaccard helpers were removed
// alongside the noisy NAME-similarity rule. Kept the file clean.

/**
 * Merge two customers: branches of `loserId` are reassigned to `winnerId`,
 * the loser is soft-deleted, and an audit log entry is written.
 *
 * Caller picks the winner. The winner keeps its identity; the loser's
 * NMWC code is preserved in the audit `before` payload for traceability.
 */
export async function mergeCustomersAction(formData: FormData): SafeAction<{ winnerId: string }> {
  return runAction(() => mergeCustomersCore(formData));
}

async function mergeCustomersCore(formData: FormData): Promise<{ winnerId: string }> {
  const session = await requireSteward();
  const winnerId = String(formData.get('winnerId') ?? '');
  const loserId = String(formData.get('loserId') ?? '');
  // QA-018: explicit confirmation token required when the merge crosses regions.
  const confirmCrossRegion = String(formData.get('confirmCrossRegion') ?? '') === 'yes';
  // Gap 8: kept on every MERGE row now, so bounded like a rejection's reason.
  const reason = String(formData.get('reason') ?? '').trim().slice(0, 1000);
  if (!winnerId || !loserId || winnerId === loserId) {
    throw new ValidationError({ _form: 'Pick a winner and a different loser.' });
  }

  const [winner, loser] = await Promise.all([
    prisma.customer.findFirst({
      where: { id: winnerId, deletedAt: null },
      include: {
        branches: {
          where: { deletedAt: null },
          select: { id: true, regionId: true, routeId: true },
        },
      },
    }),
    prisma.customer.findFirst({
      where: { id: loserId, deletedAt: null },
      include: {
        branches: {
          where: { deletedAt: null },
          select: { id: true, regionId: true, routeId: true },
        },
      },
    }),
  ]);
  if (!winner || !loser) throw new NotFoundError('Customer pair not found.');

  // QA-018 — detect cross-region merge.
  const winnerRegions = new Set(winner.branches.map((b) => b.regionId));
  const loserRegions = new Set(loser.branches.map((b) => b.regionId));
  const isCrossRegion =
    [...loserRegions].some((r) => !winnerRegions.has(r)) ||
    [...winnerRegions].some((r) => !loserRegions.has(r));
  if (isCrossRegion && !confirmCrossRegion) {
    throw new ValidationError({
      _form:
        'Cross-region merge requires explicit confirmation (confirmCrossRegion=yes) and a reason.',
    });
  }
  if (isCrossRegion && reason.length < 5) {
    throw new ValidationError({ reason: 'Cross-region merges require a reason (5+ chars).' });
  }

  // DG-06: build the forensic envelope BEFORE the transaction opens, matching
  // the services/users.ts pattern. Two reasons. The merge holds FOR UPDATE on
  // both customer rows for the whole callback (timeout 20s below), so no
  // request-scoped work belongs in there; and getAuditEnvelope degrades to null
  // ip/userAgent instead of throwing, so if the request context were ever lost
  // inside the callback the loss would be silent — exactly the gap this change
  // exists to close.
  const env = await getAuditEnvelope(session.id);

  await withChangeContext(
    prisma,
    { actorId: session.id, source: src.merge(winnerId, loserId) },
    async (tx) => {
      // PROD-DUP-01 (P1): lock BOTH customer rows in a deterministic (id-sorted)
      // order, then re-validate both are still live INSIDE the transaction. Without
      // this, two concurrent merges of the SAME pair with winner/loser SWAPPED
      // (merge(A,B) racing merge(B,A)) each atomically claim a DIFFERENT loser row,
      // so BOTH customers get soft-deleted and their live branches are stranded
      // under deleted parents — silent data loss. Sorted `FOR UPDATE` serializes
      // the pair (identical lock order ⇒ no deadlock); the loser of the race
      // re-reads here and finds a party already archived, and aborts cleanly.
      // F11: every other live customer holding, as its Temix code, the code the
      // loser's deactivation would take (its customer code when it has no Temix
      // code) is locked with them, in the same id order (lib/locks.ts), so an
      // archive or merge of one of those cannot interleave with the Temix
      // decision below.
      await lockCustomersAndTemixCodeHolders(tx, [winner.id, loser.id], deactivationCode(loser));
      const identity = {
        deletedAt: true,
        nmwcCode: true,
        temixCode: true,
        lastTemixUploadAt: true,
        temixSyncState: true,
      } as const;
      const [winnerLive, loserLive] = await Promise.all([
        tx.customer.findUnique({ where: { id: winner.id }, select: identity }),
        tx.customer.findUnique({ where: { id: loser.id }, select: identity }),
      ]);
      if (!winnerLive || winnerLive.deletedAt) {
        throw new ValidationError({
          _form:
            'The winning customer was just merged or archived by another action. Refresh and retry the merge.',
        });
      }
      if (!loserLive || loserLive.deletedAt) {
        throw new ValidationError({
          _form:
            'The losing customer was just merged or archived by another action. Refresh and retry the merge.',
        });
      }
      if (loserLive.temixCode !== loser.temixCode) {
        // The lock above covered the holders of the code read before the
        // transaction; a code that moved since needs a fresh start.
        throw new ValidationError({
          _form: "The losing customer's Temix code just changed. Refresh and retry the merge.",
        });
      }
      // F11: compare the two Temix identities, read under the locks, before
      // anything is written (lib/temix.ts mergeTemixClash). A crossed pair is
      // refused here. A code another live customer still holds — the winner or
      // any other — parks the loser instead of deactivating it, below.
      const temixClash = mergeTemixClash(loserLive, winnerLive);
      if (temixClash === 'CROSSED') {
        throw new ValidationError({
          _form:
            "One customer's Temix code is the other's customer code, so merging them could deactivate the surviving customer in Temix. The Temix codes need a Steward review before this merge.",
        });
      }
      // An uncoded loser Temix knows is asked about its customer code, which its
      // deactivation goes out keyed on (lib/temix.ts archiveDeactivationCode).
      const sharedWith = await liveTemixCodeHolders(tx, archiveDeactivationCode(loserLive), loser.id);

      // Owner decision 7: an open shop moving onto the winner makes it ACTIVE (a
      // customer with at least one ACTIVE branch is ACTIVE), so a CLOSED winner
      // is reopened. Counted under the locks, before the move. A merge closes no
      // shop, so it never closes the winner.
      const movedOpen = await tx.branch.count({
        where: { customerId: loser.id, deletedAt: null, status: CustomerStatus.ACTIVE },
      });
      // Gap 8 (lossless paths): what this merge moves, read under the locks, so
      // the MERGE row can say exactly which shops, documents and requests went
      // to the winner — and what the loser was — for as long as the ledger is
      // kept. Ids and non-personal values only.
      const loserState = await tx.customer.findUniqueOrThrow({
        where: { id: loser.id },
        select: {
          nmwcCode: true,
          paymentTerms: true,
          creditLimit: true,
          paymentTermDays: true,
          temixCode: true,
          temixSyncState: true,
          lastTemixUploadAt: true,
          status: true,
          channelId: true,
          subChannelId: true,
        },
      });
      const movedBranchIds = (
        await tx.branch.findMany({
          where: { customerId: loser.id, deletedAt: null },
          select: { id: true },
          orderBy: { id: 'asc' },
        })
      ).map((b) => b.id);
      const movedAttachmentIds = (
        await tx.attachment.findMany({
          where: { customerId: loser.id, deletedAt: null },
          select: { id: true },
          orderBy: { id: 'asc' },
        })
      ).map((a) => a.id);
      const repointedEditIds = (
        await tx.customerEdit.findMany({
          where: { customerId: loser.id },
          select: { id: true },
          orderBy: { id: 'asc' },
        })
      ).map((e) => e.id);
      // Move branches. Gap 8: their version moves too, as any other write of a
      // branch does (B-05), so an approval that read one before the merge fails
      // instead of writing over the move.
      await tx.branch.updateMany({
        where: { customerId: loser.id, deletedAt: null },
        data: { customerId: winner.id, lastEditedById: session.id, version: { increment: 1 } },
      });
      await followBranchStatus(
        tx,
        env,
        winner.id,
        movedOpen > 0 ? statusEvents(null, CustomerStatus.ACTIVE) : NO_STATUS_EVENTS,
        { actorId: session.id, via: `merge of ${loser.nmwcCode}` }
      );
      // QA-028 / final-hunt #31: move the loser's CustomerEdit history into the
      // winner for audit continuity. The loser is about to be soft-deleted, so FIRST
      // terminate any OPEN (SUBMITTED) edit on it — reparenting a loser-side SUBMITTED
      // edit onto a winner that also has one would collide under the
      // CustomerEdit_open_per_customer partial-unique index (customerId WHERE
      // state='SUBMITTED') and abort the whole merge with an opaque P2002. The loser's
      // pending workflow is moot once its identity is merged away, so auto-reject it
      // and stop its SLA clock, THEN reparent everything (no loser edit is SUBMITTED).
      const mergedAt = new Date();
      await tx.customerEdit.updateMany({
        where: { customerId: loser.id, state: EditState.SUBMITTED },
        data: {
          state: EditState.REJECTED,
          pendingRole: null,
          reviewedById: session.id,
          reviewedAt: mergedAt,
          // A closure note, never a requester's reason: a pending close or
          // reactivation request keeps his in requestReason (finding 18).
          decisionReason: mergeClosedReason(loser.nmwcCode, winner.nmwcCode),
          slaDueAt: null,
          slaBreachedAt: null,
          lastEscalatedAt: null,
          escalationLevel: 0,
        },
      });
      // Launch fix (2026-10-07): an auto-closed request is decided too. Its
      // approvers' rows stop counting in their bells (lib/notifications.ts
      // settleRequestAlerts), and the salesman is told it ended without a
      // decision, on the surviving customer (the loser's page is gone). Read back
      // by this claim's own stamp, so a decision racing it is never counted here.
      const autoClosed = await tx.customerEdit.findMany({
        where: { customerId: loser.id, state: EditState.REJECTED, reviewedAt: mergedAt, reviewedById: session.id },
        select: { id: true, submittedById: true, attachmentChanges: true },
      });
      for (const e of autoClosed) {
        // Gap 8: each request the merge closed has its own REJECT row, as any
        // other closed request does.
        await writeAudit(tx, env, {
          action: 'REJECT',
          entityType: 'CustomerEdit',
          entityId: e.id,
          reason: mergeClosedReason(loser.nmwcCode, winner.nmwcCode),
          after: {
            state: EditState.REJECTED,
            closedBy: 'merge',
            loserId: loser.id,
            winnerId: winner.id,
          } as Prisma.InputJsonValue,
        });
        // Owner decisions 2026-12-19: the new pages of a renewed paper closed here will
        // never go on file. They are on no customer, so nothing below moves them.
        if (carriesRenewedPaper(e.attachmentChanges)) {
          await releaseRenewedPaperPages(tx, env, {
            editId: e.id,
            now: mergedAt,
            reason: `page of a renewed paper closed by a merge: ${loser.nmwcCode} into ${winner.nmwcCode}`,
          });
        }
        await settleRequestAlerts(tx, { editId: e.id, submittedById: e.submittedById });
        await notifyUsers(tx, [e.submittedById], {
          kind: 'EDIT_NEEDS_CORRECTION',
          title: 'Request closed by a merge',
          body: `${loser.legalName} (${loser.nmwcCode}) — merged into ${winner.nmwcCode}, so your request was closed without a decision. Send it again there if it still applies.`,
          editId: e.id,
          customerId: winner.id,
        });
      }
      await tx.customerEdit.updateMany({
        where: { customerId: loser.id },
        data: { customerId: winner.id },
      });
      // DG-03/04: a merge asserts these two rows are the SAME legal entity, so the
      // loser's documents ARE the winner's documents. Re-parent them; never release
      // them. Two separate defects are closed here, both on the happy path:
      //
      //  1. WRITE ORDER / P2002. `Customer.crPhotoId` is backed by a plain,
      //     NON-deferrable unique index (Customer_crPhotoId_key, migration
      //     20260509102405), so Postgres checks it at statement end, not at commit.
      //     The old code set the WINNER's slot while the LOSER row still held the
      //     same attachment id — 23505 → P2002 → the whole merge aborted with an
      //     opaque "Unique constraint failed on the fields: (`crPhotoId`)" for
      //     EVERY pair where only the loser had a CR document. The loser must
      //     release the pointer before the winner can claim it.
      //  2. ORPHANED EVIDENCE. Moving the slot pointer never moved
      //     `Attachment.customerId`, and the loser is soft-deleted a few statements
      //     below. assertCanAccessAttachment resolves an attachment through
      //     `customer.findFirst({ deletedAt: null })`, so every customer-bound
      //     document left behind on the loser 404s for every role except
      //     STEWARD/VIEWER. GUARANTEE documents (bound by Attachment.customerId in
      //     lib/create-finalize.ts) were never moved at all: 404 to the FM/GM who
      //     granted the limit, and invisible to the live-GUARANTEE groupBy in
      //     services/temix.ts, so the winner's Temix export understated the credit
      //     evidence behind its own limit.
      //
      // Every LIVE customer-bound attachment moves. Rows already soft-deleted stay
      // on the loser — they belong to the GC, not to the winner.
      await tx.attachment.updateMany({
        where: { customerId: loser.id, deletedAt: null },
        data: { customerId: winner.id },
      });
      // Read the loser's CR slot FRESH. Both customer rows are FOR UPDATE-locked
      // above, so this value cannot move again inside the transaction, whereas the
      // pre-tx `loser.crPhotoId` can be stale: attachCrPhoto soft-deletes the photo
      // it replaces, so a stale pointer can name an already-deleted attachment and
      // would hand the winner a slot the GC hard-deletes 30 days later.
      const loserCr = await tx.customer.findUniqueOrThrow({
        where: { id: loser.id },
        select: { crPhotoId: true },
      });
      if (loserCr.crPhotoId) {
        // Release first — see (1). Clearing it unconditionally also keeps
        // detachPhotoCore's `{ id: att.customerId, crPhotoId: att.id }` slot-clear
        // from missing: a live pointer left on a tombstoned customer would otherwise
        // survive the detach of the photo it names.
        await tx.customer.update({
          where: { id: loser.id },
          data: { crPhotoId: null },
        });
        // Guarded on `crPhotoId: null` at WRITE time rather than on the pre-tx read,
        // so a CR photo attached to the winner between the load and here is not
        // clobbered: the winner keeps its own, and the loser's CR survives as a
        // second, unslotted CR row now parented to the winner. Nothing renders
        // customerId-bound CR rows, so this adds no UI — only reachability through
        // /api/photos/[id] and an intact evidence trail.
        await tx.customer.updateMany({
          where: { id: winner.id, crPhotoId: null },
          data: { crPhotoId: loserCr.crPhotoId },
        });
      }
      // Soft-delete the loser. Phase 1 Temix sync: a loser Temix has heard of
      // (coded / ever uploaded / migrated-SYNCED) queues for ERP deactivation;
      // a never-uploaded loser just leaves the queue — Temix has nothing to
      // deactivate (lib/temix.ts resolveArchiveTemixState). Decided from a
      // FRESH in-tx read and pinned on the observed state: a Temix batch
      // committing between the pre-tx load and this write would otherwise get
      // its UPLOADED clobbered and the deactivation lost forever
      // (adversarial-review finding).
      const loserFresh = await tx.customer.findUniqueOrThrow({
        where: { id: loser.id },
        select: { temixCode: true, lastTemixUploadAt: true, temixSyncState: true },
      });
      // F11: a loser carrying a Temix code a live customer still holds — the
      // winner's own, which is re-queued below, or another customer's — is not
      // deactivated: the identity survives there. It just leaves the queue, and
      // the MERGE audit row says so.
      const loserTemixState =
        sharedWith.length > 0 ? TemixSyncState.SYNCED : resolveArchiveTemixState(loserFresh);
      const loserClaim = await tx.customer.updateMany({
        where: { id: loser.id, deletedAt: null, temixSyncState: loserFresh.temixSyncState },
        data: {
          deletedAt: new Date(),
          // Gap 8: search and the customer page follow this to the winner.
          mergedIntoId: winner.id,
          lastEditedById: session.id,
          temixSyncState: loserTemixState,
          temixSyncPendingSince: loserTemixState === 'DEACTIVATE_PENDING' ? new Date() : null,
          version: { increment: 1 },
        },
      });
      if (loserClaim.count === 0) {
        throw new ValidationError({
          _form:
            'The customer just changed (another action or a Temix batch ran). Refresh and retry the merge.',
        });
      }
      // The winner absorbed branches (and possibly a CR photo) — its Temix
      // master view changed, so re-queue it for the next batch (same guard as
      // applyEditChanges: PENDING_UPLOAD/DEACTIVATE_PENDING rows stay put).
      await tx.customer.updateMany({
        where: { id: winner.id, temixSyncState: { in: ['SYNCED', 'UPLOADED'] } },
        data: { temixSyncState: 'PENDING_UPLOAD', temixSyncPendingSince: new Date() },
      });
      // Recompute winner completeness
      const fresh = await tx.customer.findUniqueOrThrow({
        where: { id: winner.id },
        include: { branches: { where: { deletedAt: null } } },
      });
      const newScore = scoreCustomer(fresh, fresh.branches);
      await tx.customer.update({
        where: { id: winner.id },
        data: { completenessScore: newScore },
      });
      await writeAudit(tx, env, {
        action: 'MERGE',
        entityType: 'Customer',
        entityId: winner.id,
        before: {
          loser: { id: loser.id, nmwcCode: loser.nmwcCode, legalName: loser.legalName },
          winner: { id: winner.id, nmwcCode: winner.nmwcCode },
          crossRegion: isCrossRegion,
        } as unknown as Prisma.InputJsonValue,
        // Gap 8 (lossless paths): exactly what moved, and what the loser was —
        // enough to explain, or undo by hand, the merge years later. No name,
        // phone or CR number: the loser's non-personal standing only.
        after: {
          ...(sharedWith.length > 0
            ? { temixDeactivation: 'skipped-shared-code', temixCodeHeldBy: sharedWith }
            : {}),
          movedBranchIds,
          movedAttachmentIds,
          repointedEditIds,
          autoClosedEditIds: autoClosed.map((e) => e.id),
          loserCrPhotoId: loserCr.crPhotoId,
          loserSnapshot: {
            nmwcCode: loserState.nmwcCode,
            paymentTerms: loserState.paymentTerms,
            creditLimit: loserState.creditLimit?.toString() ?? null,
            paymentTermDays: loserState.paymentTermDays,
            temixCode: loserState.temixCode,
            temixSyncState: loserState.temixSyncState,
            lastTemixUploadAt: loserState.lastTemixUploadAt?.toISOString() ?? null,
            status: loserState.status,
            channelId: loserState.channelId,
            subChannelId: loserState.subChannelId,
          },
          loserTemixStateAfter: loserTemixState,
        } as unknown as Prisma.InputJsonValue,
        // Gap 8: the Steward's typed reason is kept on every merge; it was
        // thrown away when both customers were in the same region.
        reason: isCrossRegion
          ? `Cross-region merge: ${loser.nmwcCode} -> ${winner.nmwcCode}. ${reason}`
          : reason
            ? `Merged ${loser.nmwcCode} into ${winner.nmwcCode}. ${reason}`
            : `Merged ${loser.nmwcCode} into ${winner.nmwcCode}`,
      });
    },
    {
      // The merge holds a FOR UPDATE lock on both customer rows while it moves
      // branches/edits and recomputes completeness (~a dozen sequential writes). A
      // second merge of the same pair serializes behind that lock, so its total
      // time = winner's tx + its own re-read. The default 5s interactive-tx
      // timeout can be exceeded under lock contention or a large multi-branch
      // customer; 20s gives ample headroom for this rare, Steward-only operation.
      timeout: 20_000,
    }
  );

  logger.info({ winnerId, loserId, by: session.id }, 'customer.merge');
  revalidatePath('/duplicates');
  revalidatePath('/customers');
  return { winnerId };
}

export async function dismissDuplicateAction(formData: FormData): SafeAction<void> {
  return runAction(() => dismissDuplicateCore(formData));
}

/** The two ids of a "Mark distinct" or undo request, checked before any read. */
function readPair(formData: FormData): { aId: string; bId: string } {
  const aId = String(formData.get('aId') ?? '');
  const bId = String(formData.get('bId') ?? '');
  if (!aId || !bId) throw new ValidationError({ _form: 'Pair required.' });
  // The pair is stored as "aId|bId", so an id holding "|" would name a different
  // pair; and a customer cannot be distinct from itself.
  if (aId === bId || aId.includes('|') || bId.includes('|')) {
    throw new ValidationError({ _form: 'Pick two different customers.' });
  }
  return { aId, bId };
}

/**
 * Both customers of a pair, live, with what their match signals are computed
 * from — read now, on the server, never taken from the form.
 */
async function readLivePair(aId: string, bId: string) {
  const found = await prisma.customer.findMany({
    where: { id: { in: [aId, bId] }, deletedAt: null },
    select: {
      id: true,
      legalName: true,
      primaryPhoneNorm: true,
      crNumberNorm: true,
      branches: { where: { deletedAt: null }, select: { regionId: true } },
    },
  });
  const a = found.find((c) => c.id === aId);
  const b = found.find((c) => c.id === bId);
  if (!a || !b) {
    throw new NotFoundError('One of these customers was merged or archived. Refresh the page.');
  }
  const row = (c: typeof a) => ({
    legalName: c.legalName,
    primaryPhoneNorm: c.primaryPhoneNorm,
    crNumberNorm: c.crNumberNorm,
    regionIds: c.branches.map((br) => br.regionId),
  });
  return { a: row(a), b: row(b) };
}

async function dismissDuplicateCore(formData: FormData) {
  const session = await requireSteward();
  const { aId, bId } = readPair(formData);
  const { a, b } = await readLivePair(aId, bId);
  // What the pair matches on now, as digests, never as values: the ledger is
  // append-only, so a CR number or phone written here would be personal data
  // kept forever. The dismissal holds while the pair matches on nothing else
  // (lib/duplicate-pairing.ts dismissalHides) — a new shared CR, or a rule that
  // newly matches, brings the pair back. If the data moves between this read and
  // the write, the pair reappears on the next load rather than staying hidden on
  // a match nobody saw, which is the safe way round.
  const signals = matchSignals(a, b);
  if (signals.length === 0) {
    throw new ValidationError({
      _form:
        'These two customers no longer share a CR number, or a name, phone and region, so they are not a suspected pair. Refresh the page.',
    });
  }
  await writeAudit(null, await getAuditEnvelope(session.id), {
    action: 'UPDATE',
    entityType: 'CustomerPair',
    entityId: `${aId}|${bId}`,
    after: { signals },
    reason: 'Deemed distinct by steward',
  });
  revalidatePath('/duplicates');
}

/**
 * Undo "Mark distinct": the pair goes back on the list (owner decision
 * 2026-09-25). The ledger is append-only, so the dismissal row stays and an undo
 * row follows it; the detector reads the pair's rows in order and the latest one
 * wins.
 */
export async function undoDismissDuplicateAction(formData: FormData): SafeAction<void> {
  return runAction(() => undoDismissDuplicateCore(formData));
}

async function undoDismissDuplicateCore(formData: FormData) {
  const session = await requireSteward();
  const { aId, bId } = readPair(formData);
  const { a, b } = await readLivePair(aId, bId);
  const history = await prisma.auditLog.findMany({
    where: { entityType: 'CustomerPair', entityId: { in: [`${aId}|${bId}`, `${bId}|${aId}`] } },
    orderBy: [{ at: 'asc' }, { id: 'asc' }],
    select: { entityId: true, after: true, at: true },
  });
  // The same test the page uses to list the pair under "Marked distinct": a pair
  // that was never dismissed, was undone already, or came back on its own
  // because its match changed has nothing to undo, and an undo row for it would
  // be a ledger entry for a change that did not happen.
  const current = parseDismissals(history).get(pairKey(aId, bId));
  if (!dismissalHides(current, matchSignals(a, b))) {
    throw new ValidationError({
      _form: 'This pair is not marked distinct, so there is nothing to undo. Refresh the page.',
    });
  }
  await writeAudit(null, await getAuditEnvelope(session.id), {
    action: 'UPDATE',
    entityType: 'CustomerPair',
    entityId: `${aId}|${bId}`,
    after: { undo: true },
    reason: 'Steward undid "Mark distinct": the pair is a suspected duplicate again',
  });
  revalidatePath('/duplicates');
}
