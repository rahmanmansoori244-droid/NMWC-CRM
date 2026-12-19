'use server';

import { prisma } from '@/lib/db';
import { setChangeContext, src, withChangeContext } from '@/lib/change-context';
import {
  Role,
  EditState,
  EditTarget,
  EditProcess,
  AttachmentKind,
  CustomerStatus,
  type Attachment,
  type CustomerEdit,
  type Prisma,
} from '@prisma/client';
import { requireActor } from '@/lib/session';
import {
  ForbiddenError,
  ValidationError,
  NotFoundError,
  ConflictError,
  ROUTE_INACTIVE_MESSAGE,
  runAction,
  type ConflictMeta,
  type SafeAction,
} from '@/lib/errors';
import { revalidatePath } from 'next/cache';
import { logger } from '@/lib/logger';
import { rescoreAfterChangeTx } from '@/lib/shop-rescore';
import { lockCustomerRow, lockLiveCustomer } from '@/lib/locks';
import { followBranchStatus, statusEvents } from '@/lib/customer-status';
import { REACTIVATION_STATE_CHANGED_MESSAGE, assertStatusEvidence } from '@/lib/status-evidence';
import { closeRequestChain, freezeChain, reactivationChain, stepDeadline } from '@/lib/approval-chains';
import { STAGE_SLA_MINUTES, DEFAULT_STAGE_SLA_MIN, stageSnapshot } from '@/lib/working-hours';
import { getAuditEnvelope, writeAudit } from '@/lib/audit';
import {
  LostClaimError,
  REACTIVATION_DECISION_WORDS,
  alreadyDecidedRefusal,
  answerLostClaim,
  notPendingMessage,
} from '@/lib/already-decided';
import {
  answerIfLanded,
  findReceipt,
  isUniqueViolation,
  othersOpenRequestMessage,
  ownOpenRequestMessage,
  type RequestKind,
} from '@/lib/submission-replay';
import { submissionIdSchema, type SubmitReceipt } from '@/lib/submission';
import { notifySalesmanRequest } from '@/lib/notify-hierarchy';
import { notifyUsers, settleRequestAlerts } from '@/lib/notifications';
import { PHOTO_OTHER_SLOT_MESSAGE, UNWIRED_LIVE } from '@/lib/photo-attach';
import { closureFromHistory, evidenceEntry, readEvidenceEntry, sentRequestAudit } from '@/lib/request-evidence';
import { requestScopeAtSubmit } from '@/lib/scope-at-submit';
import { REQUEST_REASON_LEGACY_COPY, requestReasonOf } from '@/lib/request-reasons';

async function require(role?: Role[]) {
  const user = await requireActor(); // F15: refuses a session that must change its password
  if (role && !role.includes(user.role)) {
    throw new ForbiddenError(`Role ${user.role} not allowed.`);
  }
  return user;
}

/**
 * Gap 11 (part C): a reactivation decision as an EditApproval row. A Manager
 * decides it alone (stepIndex 0, the MANAGER step), on the region of the shop it
 * is about: approve and reject both refuse a Manager who does not manage it, so
 * the basis is REGION_MANAGER and the scope that one region.
 */
function reactivationDecision(
  edit: {
    id: string;
    cycle: number;
    stageEnteredAt: Date | null;
    slaDueAt: Date | null;
    submittedAt: Date | null;
    branch: { regionId: string } | null;
    submittedBy: { ownedRouteId: string | null } | null;
  },
  me: { id: string; role: Role },
  decision: 'APPROVED' | 'REJECTED',
  reason: string | null,
  decidedAt: Date
): Prisma.EditApprovalUncheckedCreateInput {
  return {
    editId: edit.id,
    cycle: edit.cycle,
    stepIndex: 0,
    role: Role.MANAGER,
    decision,
    actorId: me.id,
    reason,
    ...stageSnapshot(edit, decidedAt),
    actorRole: me.role,
    authorityBasis: 'REGION_MANAGER',
    scopeRegionIds: edit.branch ? [edit.branch.regionId] : [],
    submitterRouteId: edit.submittedBy?.ownedRouteId ?? null,
  };
}

/** Gap 22 (part C): the losing side of two Managers deciding one reactivation at once. */
function reactivationConflict(actorId: string, editId: string, path: string): ConflictMeta {
  return { actorId, entityType: 'CustomerEdit', entityId: editId, path };
}

/**
 * Code review 2026-11-10, finding 21: a reactivation no longer pending, decided
 * by this Manager (a reply lost, a second tap) or by a colleague. His own is
 * said to him; a colleague's is named only to a Manager of the shop's region
 * who did not send it — one who could have decided it himself. Anyone else is
 * told where it stands in plain words (it read `Edit is in state APPROVED.`).
 * Reads only; the request is refused either way.
 */
async function reactivationNotPending(
  me: { id: string },
  edit: Pick<CustomerEdit, 'id' | 'state' | 'approvalChain'> & {
    branch: { regionId: string } | null;
    submittedBy: { id: string } | null;
  },
  path: string
): Promise<never> {
  const answer = await alreadyDecidedRefusal(prisma, {
    editId: edit.id,
    viewerId: me.id,
    visit: null,
    approvalChain: edit.approvalChain,
    words: REACTIVATION_DECISION_WORDS,
    couldDecide: async () => {
      if (!edit.branch || edit.submittedBy?.id === me.id) return false;
      const { loadScope } = await import('@/lib/access');
      return (await loadScope(me.id)).managedRegionIds.includes(edit.branch.regionId);
    },
    lost: { ...reactivationConflict(me.id, edit.id, path), liveVersion: edit.state },
  });
  if (answer) throw answer;
  const message = notPendingMessage(edit.state);
  throw new ValidationError({ editId: message }, message);
}

/**
 * Code review 2026-11-10, finding 21, second round: the claim of a Manager's
 * second request (a double tap) lost to his own first one. He reads "Your
 * decision already arrived"; a claim lost to a colleague keeps its words
 * (lib/already-decided.ts answerLostClaim). The claim itself is unchanged.
 */
function ownReactivationClaim<T>(
  me: { id: string },
  edit: Pick<CustomerEdit, 'id' | 'approvalChain'>,
  run: () => Promise<T>
): Promise<T> {
  return answerLostClaim(
    prisma,
    { editId: edit.id, viewerId: me.id, visit: null, approvalChain: edit.approvalChain, words: REACTIVATION_DECISION_WORDS },
    run
  );
}

/**
 * A customer may have only ONE open edit at a time (CustomerEdit_open_per_customer
 * partial-unique index). A reactivation or close-shop submitted while an unrelated
 * change is still pending trips a raw P2002 — an opaque UNIQUE_CONSTRAINT dead-end
 * for the salesman (final-hunt #16/#24). Translate it into an actionable message.
 *
 * Item 22: when the open request is the salesman's own, say what it is — the
 * same request means his earlier attempt arrived; another one means this was
 * not sent. (The violation may also be this submit's own id, from a retry that
 * overlapped the first attempt; answerIfLanded answers that from the receipt.)
 */
async function openEditConflict(
  err: unknown,
  meId: string,
  customerId: string,
  sending: { kind: RequestKind; branchId: string }
): Promise<never> {
  if (!isUniqueViolation(err)) throw err;
  const open = await prisma.customerEdit.findFirst({
    where: { customerId, state: EditState.SUBMITTED },
    select: {
      submittedById: true,
      target: true,
      isReactivation: true,
      branchId: true,
      attachmentChanges: true,
      submittedAt: true,
    },
  });
  throw new ConflictError(
    'OPEN_EDIT_EXISTS',
    open?.submittedById === meId
      ? ownOpenRequestMessage(open, sending)
      : othersOpenRequestMessage(open, sending.kind)
  );
}

/**
 * Item 22: this submit's receipt, if its id already landed as this kind of
 * request on this branch — asked first, and again if the submit fails.
 */
function receiptFor(meId: string, formData: FormData, isReactivation: boolean) {
  const submissionId = submissionIdSchema.safeParse(formData.get('submissionId')).data;
  const branchId = String(formData.get('branchId') ?? '');
  return () =>
    findReceipt(prisma, meId, submissionId, {
      process: EditProcess.UPDATE,
      target: EditTarget.BRANCH,
      branchId,
      isReactivation,
    });
}

type SessionUser = Awaited<ReturnType<typeof require>>;

/** Gap 37: a request write that waits on the customer's row lock (lib/locks.ts lockLiveCustomer). */
const LOCKED_SUBMIT_TX = { timeout: 30_000, maxWait: 10_000 };

/**
 * Launch review: the close / reactivate form (BranchStatusActions) attached its
 * evidence photo to the LIVE branch, as an extra photo, the moment it was
 * uploaded — so a Cancel, or a submit refused here, left it on the branch. The
 * form now sends it on no slot, and wireEvidence puts it on the branch inside
 * the transaction that writes the request: it reaches the branch only with a
 * request that was accepted. A photo already on this branch (a page opened
 * before this change) is taken as before; one wired anywhere else is not.
 */
function evidenceUnwired(att: Attachment, branchId: string): boolean | null {
  if (att.branchId === branchId || att.branchExtraId === branchId) return false;
  if (!att.customerId && !att.branchId && !att.branchExtraId && !att.editId) return true;
  return null;
}

/**
 * The refusal of evidence that evidenceUnwired finds on another slot or request.
 * It said "Photo is not attached to this branch.", which told the salesman
 * nothing to do: finalize used to hand a re-picked photo back as its old row,
 * wherever that was. It no longer does (production walk 2026-10-09), so a photo
 * picked again goes up as a new one; this stays as the safety net.
 */
const EVIDENCE_USED_ELSEWHERE_MESSAGE = 'This photo is already used elsewhere. Take a new photo of the shop.';

/**
 * Follow-up 1, H7 (bug hunt round 2, F5): the kinds a photo of the shop may be
 * when it is taken as evidence. wireEvidence re-files it as a FREE photo of the
 * shop, so a CR copy, an ID card, a guarantee or a credit document taken in its
 * own slot would lose its confidential handling (no-store, every view recorded:
 * app/api/photos/[id]/route.ts). The FREE slot's attach refuses that re-kind
 * already (services/photos.ts); the evidence takes only shop pictures too.
 */
const EVIDENCE_KINDS: AttachmentKind[] = [AttachmentKind.FREE, AttachmentKind.SHOP, AttachmentKind.SIGNBOARD];

/** A photo on no slot yet that is not a picture of a shop is refused before anything is written. */
function assertEvidenceKind(att: Attachment, unwired: boolean): void {
  if (unwired && !EVIDENCE_KINDS.includes(att.kind)) {
    throw new ValidationError({ attachmentId: PHOTO_OTHER_SLOT_MESSAGE });
  }
}

/**
 * The photo onto the branch as one of its extra photos, written as the FREE
 * slot's attach writes it (services/photos.ts), audit row included. The claim
 * re-asserts "live, on no slot, not claimed by a new-customer request, his own"
 * at the moment it writes (UNWIRED_LIVE, N06): a photo removed or taken in the
 * gap is refused, and the request with it, since this runs in its transaction.
 */
async function wireEvidence(
  tx: Prisma.TransactionClient,
  env: Awaited<ReturnType<typeof getAuditEnvelope>>,
  attachmentId: string,
  branchId: string,
  meId: string
): Promise<void> {
  const claim = await tx.attachment.updateMany({
    where: { id: attachmentId, ...UNWIRED_LIVE, editId: null, capturedById: meId, kind: { in: EVIDENCE_KINDS } },
    data: { branchExtraId: branchId, branchId, kind: AttachmentKind.FREE },
  });
  if (claim.count !== 1) {
    throw new ValidationError({ attachmentId: 'This photo was just removed or used elsewhere. Take a new one.' });
  }
  await writeAudit(tx, env, {
    action: 'UPDATE',
    entityType: 'Branch',
    entityId: branchId,
    after: { slot: 'FREE', attachmentId } as unknown as Prisma.InputJsonValue,
    reason: 'photo attached',
  });
}

/**
 * Salesman submits a reactivation request for a CLOSED branch.
 *
 * QA-008 fix: requires a fresh photo (≤24h old) attached to this branch as
 * evidence. The salesman captures the photo first via PhotoCaptureSlot, on no
 * slot, then submits this action with the attachment id; the photo goes onto
 * the branch with the request (wireEvidence).
 */
export async function requestReactivationAction(formData: FormData): SafeAction<SubmitReceipt> {
  return runAction(() => requestReactivationCore(formData));
}

async function requestReactivationCore(formData: FormData): Promise<SubmitReceipt> {
  const me = await require([Role.SALESMAN]);
  // Item 22: a retry of a request that already landed is answered, not re-run —
  // before the checks below, which its own approval may since have changed.
  const receipt = receiptFor(me.id, formData, true);
  const replayed = await receipt();
  if (replayed) return replayed;
  return answerIfLanded(() => requestReactivationOnce(formData, me), receipt);
}

async function requestReactivationOnce(formData: FormData, me: SessionUser): Promise<SubmitReceipt> {
  const branchId = String(formData.get('branchId') ?? '');
  const reason = String(formData.get('reason') ?? '').trim();
  const attachmentId = String(formData.get('attachmentId') ?? '');
  if (!branchId) throw new ValidationError({ branchId: 'required' });
  if (reason.length < 5) throw new ValidationError({ reason: 'Tell us why (5+ chars).' });
  if (!attachmentId) {
    throw new ValidationError({ attachmentId: 'A fresh photo of the shop is required.' });
  }

  const branch = await prisma.branch.findFirst({
    where: { id: branchId, deletedAt: null },
    include: { customer: true },
  });
  if (!branch) throw new NotFoundError('Branch not found.');
  if (branch.status !== 'CLOSED') {
    throw new ValidationError({ branchId: 'Branch is not in CLOSED state.' });
  }
  const meRow = await prisma.user.findUniqueOrThrow({
    where: { id: me.id },
    // supervisorId: F1, who is told of this request (lib/notify-hierarchy.ts).
    select: { ownedRouteId: true, supervisorId: true, ownedRoute: { select: { isActive: true, regionId: true } } },
  });
  // Launch fix (P2): a switched-off route takes no new request from him, as New
  // customer already refused (services/creates.ts). A Manager still decides the
  // requests already open on it.
  if (meRow.ownedRoute?.isActive === false) throw new ForbiddenError(ROUTE_INACTIVE_MESSAGE);
  if (branch.routeId !== meRow.ownedRouteId) {
    throw new ForbiddenError('Branch is not on your route.');
  }

  // Photo evidence must:
  //   1) exist, 2) be captured by this salesman, 3) be ≤24h old, 4) belong to this
  //   branch, or to no slot yet (wired with the request)
  // UXI-008: filter soft-deleted. EL-11/EL-12: photo evidence must have been
  // captured AFTER the most recent status change on this branch — otherwise
  // a salesman can use a pre-closure shop photo to "prove" the shop reopened.
  const att = await prisma.attachment.findFirst({
    where: { id: attachmentId, deletedAt: null },
  });
  if (!att) throw new ValidationError({ attachmentId: 'Photo not found.' });
  if (att.capturedById !== me.id) {
    throw new ValidationError({ attachmentId: 'You did not capture that photo.' });
  }
  const ageMs = Date.now() - new Date(att.capturedAt).getTime();
  if (ageMs > 24 * 60 * 60 * 1000) {
    throw new ValidationError({
      attachmentId: 'Photo is older than 24 hours — capture a fresh one.',
    });
  }
  if (
    branch.lastStatusChangeAt &&
    new Date(att.capturedAt).getTime() <= new Date(branch.lastStatusChangeAt).getTime()
  ) {
    throw new ValidationError({
      attachmentId:
        'Photo was captured before the last status change. Take a new photo at the shop today.',
    });
  }
  // On this branch already, or on no slot yet: wired below, with the request.
  const unwired = evidenceUnwired(att, branch.id);
  if (unwired === null) {
    throw new ValidationError({ attachmentId: EVIDENCE_USED_ELSEWHERE_MESSAGE });
  }
  assertEvidenceKind(att, unwired);
  // Gap 19: every sent request has its CREATE row in the ledger, so the envelope
  // is read for every submit, before the transaction (DG-06).
  const env = await getAuditEnvelope(me.id);

  const reactSubmittedAt = new Date();
  // F1 / A1.7: the request and the notifications of it commit together, so a
  // replay (answered from the receipt before any of this runs) and a refused
  // insert (P2002, rolled back whole) both leave no notification behind. The
  // P2002 is still translated outside the transaction by openEditConflict.
  // A failed hierarchy lookup now fails the submit, as a new-customer submit's
  // notification always has; the salesman's retry is answered or re-run.
  // Gap 24: the evidence photo is wired under its own name; the request's id
  // names everything after the request exists.
  const cause = { actorId: me.id, source: src.photo(att.id) };
  const edit = await withChangeContext(prisma, cause, async (tx) => {
    // Gap 37: the customer's row lock first (lib/locks.ts), then its deletedAt
    // again: no request lands on a customer archived a moment earlier.
    await lockLiveCustomer(tx, branch.customerId);
    if (unwired) await wireEvidence(tx, env, att.id, branch.id, me.id);
    const e = await tx.customerEdit.create({
      data: {
        target: EditTarget.BRANCH,
        branchId: branch.id,
        customerId: branch.customerId,
        state: EditState.SUBMITTED,
        submittedById: me.id,
        submittedAt: reactSubmittedAt,
        isReactivation: true,
        // Finding 18: HIS reason, in the column no decision ever writes (frozen
        // once sent). The copy in decisionReason is the rollback bridge only
        // (lib/request-reasons.ts): the build before this one reads it there.
        requestReason: reason,
        ...(REQUEST_REASON_LEGACY_COPY ? { decisionReason: reason } : {}),
        // Gap 18: where it was raised — his route, and the shop's region.
        ...requestScopeAtSubmit({
          branches: [branch],
          fieldChanges: [],
          branchId: branch.id,
          submitterRouteId: meRow.ownedRouteId,
          submitterRegionId: meRow.ownedRoute?.regionId ?? null,
        }),
        // Phase 1 SLA: reactivations are decided by MANAGER (approveReactivation
        // is Manager-only) — stamping pendingRole keeps them OUT of the
        // Supervisor-step /approvals queues and puts them on the SLA clock.
        pendingRole: Role.MANAGER,
        // Gap 37: the chain it rides — one Manager step on the Manager's budget,
        // as it always was — frozen through freezeChain.
        approvalChain: freezeChain(reactivationChain()) as unknown as Prisma.InputJsonValue,
        stageEnteredAt: reactSubmittedAt,
        slaDueAt: stepDeadline(
          reactSubmittedAt,
          (STAGE_SLA_MINUTES[Role.MANAGER] ?? DEFAULT_STAGE_SLA_MIN) / 60
        ),
        fieldChanges: [
          { field: `branch.${branch.id}.status`, before: 'CLOSED', after: 'ACTIVE' },
        ] as unknown as Prisma.InputJsonValue,
        // Gap 20 (lossless paths): what the evidence was checked against — the
        // shop's closure time and the photo's capture time — kept with the
        // request (and frozen with it), since the approval moves the closure time.
        attachmentChanges: [evidenceEntry(att, branch.lastStatusChangeAt)] as unknown as Prisma.InputJsonValue,
        submissionId: submissionIdSchema.safeParse(formData.get('submissionId')).data,
      },
    });
    await setChangeContext(tx, { actorId: me.id, source: src.edit(e.id) });
    // Gap 19: the request as sent, in the ledger.
    await writeAudit(tx, env, {
      action: 'CREATE',
      entityType: 'CustomerEdit',
      entityId: e.id,
      reason: 'reactivation requested',
      after: sentRequestAudit(e),
    });
    // A Manager decides a reactivation: his supervisor if he is a Manager over
    // the branch's region, else every active Manager of it (REACTIVATION_REQUESTED,
    // linked to /reactivations); the region's Accountant for information.
    await notifySalesmanRequest(tx, {
      event: 'REACTIVATION',
      submitter: { id: me.id, supervisorId: meRow.supervisorId },
      regionId: branch.regionId,
      editId: e.id,
      customerId: branch.customerId,
      subject: { legalName: branch.customer.legalName, nmwcCode: branch.customer.nmwcCode },
    });
    return e;
    // Gap 37: the customer lock can wait behind a photo attach or an import.
  }, LOCKED_SUBMIT_TX).catch((err: unknown) =>
    openEditConflict(err, me.id, branch.customerId, { kind: 'reactivate', branchId: branch.id })
  );

  logger.info({ editId: edit.id, by: me.id }, 'reactivation.request');
  revalidatePath('/work');
  revalidatePath(`/customers/${branch.customerId}`);
  return { editId: edit.id, state: edit.state, submittedAt: reactSubmittedAt.toISOString(), replayed: false };
}

/**
 * Salesman marks a branch as CLOSED. Requires a fresh photo (≤24h old) of the
 * closed shop: on this branch already, or on no slot yet, when it goes onto the
 * branch with the request (wireEvidence).
 */
export async function markBranchClosedAction(formData: FormData): SafeAction<SubmitReceipt> {
  return runAction(() => markBranchClosedCore(formData));
}

async function markBranchClosedCore(formData: FormData): Promise<SubmitReceipt> {
  const me = await require([Role.SALESMAN]);
  // Item 22: as for a reactivation — a retry of a close that landed is answered.
  const receipt = receiptFor(me.id, formData, false);
  const replayed = await receipt();
  if (replayed) return replayed;
  return answerIfLanded(() => markBranchClosedOnce(formData, me), receipt);
}

async function markBranchClosedOnce(formData: FormData, me: SessionUser): Promise<SubmitReceipt> {
  const branchId = String(formData.get('branchId') ?? '');
  const reason = String(formData.get('reason') ?? '').trim();
  const attachmentId = String(formData.get('attachmentId') ?? '');
  if (!branchId) throw new ValidationError({ branchId: 'required' });
  if (reason.length < 5) throw new ValidationError({ reason: 'Tell us why (5+ chars).' });
  if (!attachmentId) {
    throw new ValidationError({ attachmentId: 'A fresh photo is required.' });
  }

  const branch = await prisma.branch.findFirst({
    where: { id: branchId, deletedAt: null },
    include: { customer: true },
  });
  if (!branch) throw new NotFoundError('Branch not found.');
  const meRow = await prisma.user.findUniqueOrThrow({
    where: { id: me.id },
    // supervisorId: F1, who is told of this request (lib/notify-hierarchy.ts).
    select: { ownedRouteId: true, supervisorId: true, ownedRoute: { select: { isActive: true, regionId: true } } },
  });
  // Launch fix (P2): as for a reactivation (above).
  if (meRow.ownedRoute?.isActive === false) throw new ForbiddenError(ROUTE_INACTIVE_MESSAGE);
  if (branch.routeId !== meRow.ownedRouteId) {
    throw new ForbiddenError('Branch is not on your route.');
  }
  if (branch.status === 'CLOSED') {
    throw new ValidationError({ branchId: 'Branch is already CLOSED.' });
  }

  // UXI-008: filter soft-deleted. EL-11/EL-12: photo evidence must have been
  // captured AFTER the most recent status change on this branch — otherwise
  // a salesman can use a pre-closure shop photo to "prove" the shop reopened.
  const att = await prisma.attachment.findFirst({
    where: { id: attachmentId, deletedAt: null },
  });
  if (!att) throw new ValidationError({ attachmentId: 'Photo not found.' });
  if (att.capturedById !== me.id) {
    throw new ValidationError({ attachmentId: 'You did not capture that photo.' });
  }
  const ageMs = Date.now() - new Date(att.capturedAt).getTime();
  if (ageMs > 24 * 60 * 60 * 1000) {
    throw new ValidationError({
      attachmentId: 'Photo is older than 24 hours — capture a fresh one.',
    });
  }
  if (
    branch.lastStatusChangeAt &&
    new Date(att.capturedAt).getTime() <= new Date(branch.lastStatusChangeAt).getTime()
  ) {
    throw new ValidationError({
      attachmentId:
        'Photo was captured before the last status change. Take a new photo at the shop today.',
    });
  }
  // On this branch already, or on no slot yet: wired below, with the request.
  const unwired = evidenceUnwired(att, branch.id);
  if (unwired === null) {
    throw new ValidationError({ attachmentId: EVIDENCE_USED_ELSEWHERE_MESSAGE });
  }
  assertEvidenceKind(att, unwired);
  // Gap 19: as for a reactivation — read for every submit, before the transaction.
  const env = await getAuditEnvelope(me.id);

  // Submit as a regular CustomerEdit so a Supervisor approves the closure.
  const closeSubmittedAt = new Date();
  // F1 / A1.7: as for a reactivation — the request and its notifications commit
  // together, and the P2002 is translated outside the transaction.
  // Gap 24: the evidence photo is wired under its own name; the request's id
  // names everything after the request exists.
  const cause = { actorId: me.id, source: src.photo(att.id) };
  const edit = await withChangeContext(prisma, cause, async (tx) => {
    // Gap 37: as for a reactivation — the customer's lock and deletedAt first.
    await lockLiveCustomer(tx, branch.customerId);
    if (unwired) await wireEvidence(tx, env, att.id, branch.id, me.id);
    const e = await tx.customerEdit.create({
      data: {
        target: EditTarget.BRANCH,
        branchId: branch.id,
        customerId: branch.customerId,
        state: EditState.SUBMITTED,
        submittedById: me.id,
        submittedAt: closeSubmittedAt,
        // Finding 18: as for a reactivation — his reason in its own column, and
        // the rollback bridge's copy.
        requestReason: reason,
        ...(REQUEST_REASON_LEGACY_COPY ? { decisionReason: reason } : {}),
        // Gap 18: where it was raised — his route, and the shop's region.
        ...requestScopeAtSubmit({
          branches: [branch],
          fieldChanges: [],
          branchId: branch.id,
          submitterRouteId: meRow.ownedRouteId,
          submitterRegionId: meRow.ownedRoute?.regionId ?? null,
        }),
        // Phase 1 SLA: close requests ride the normal Supervisor approval.
        pendingRole: Role.SUPERVISOR,
        // Gap 37: the Supervisor step it always rode, frozen through freezeChain.
        approvalChain: freezeChain(closeRequestChain()) as unknown as Prisma.InputJsonValue,
        stageEnteredAt: closeSubmittedAt,
        slaDueAt: stepDeadline(
          closeSubmittedAt,
          (STAGE_SLA_MINUTES[Role.SUPERVISOR] ?? DEFAULT_STAGE_SLA_MIN) / 60
        ),
        fieldChanges: [
          { field: `branch.${branch.id}.status`, before: branch.status, after: 'CLOSED' },
        ] as unknown as Prisma.InputJsonValue,
        // Gap 20: the shop's last status change and the photo's capture time, as checked.
        attachmentChanges: [evidenceEntry(att, branch.lastStatusChangeAt)] as unknown as Prisma.InputJsonValue,
        submissionId: submissionIdSchema.safeParse(formData.get('submissionId')).data,
      },
    });
    await setChangeContext(tx, { actorId: me.id, source: src.edit(e.id) });
    // Gap 19: the request as sent, in the ledger.
    await writeAudit(tx, env, {
      action: 'CREATE',
      entityType: 'CustomerEdit',
      entityId: e.id,
      reason: 'close-shop requested',
      after: sentRequestAudit(e),
    });
    // The Supervisor step decides a close: his supervisor if he can act on it,
    // else the active Managers of the branch's region (EDIT_SUBMITTED, linked to
    // the review page); the region's Accountant for information.
    await notifySalesmanRequest(tx, {
      event: 'CLOSE',
      submitter: { id: me.id, supervisorId: meRow.supervisorId },
      regionId: branch.regionId,
      editId: e.id,
      customerId: branch.customerId,
      subject: { legalName: branch.customer.legalName, nmwcCode: branch.customer.nmwcCode },
    });
    return e;
  }, LOCKED_SUBMIT_TX).catch((err: unknown) =>
    openEditConflict(err, me.id, branch.customerId, { kind: 'close', branchId: branch.id })
  );
  logger.info({ editId: edit.id, by: me.id }, 'branch.close.request');
  revalidatePath('/work');
  revalidatePath(`/customers/${branch.customerId}`);
  return { editId: edit.id, state: edit.state, submittedAt: closeSubmittedAt.toISOString(), replayed: false };
}

/**
 * Manager approves the reactivation: branch goes back to ACTIVE, and the customer
 * with it (owner decision 7: a customer with at least one ACTIVE branch is ACTIVE).
 */
export async function approveReactivationAction(formData: FormData): SafeAction<void> {
  return runAction(() => approveReactivationCore(formData));
}

async function approveReactivationCore(formData: FormData) {
  const me = await require([Role.MANAGER]);
  const editId = String(formData.get('editId') ?? '');
  if (!editId) throw new ValidationError({ editId: 'required' });
  // Gap 20: the Manager's own words, when the form sends them (optional). The
  // REACTIVATE row carried only the salesman's reason for asking.
  const managerReason = String(formData.get('reason') ?? '').trim().slice(0, 1000) || null;

  const edit = await prisma.customerEdit.findUnique({
    where: { id: editId },
    // ownedRouteId: gap 11, the submitter's route on the decision row.
    include: { branch: true, customer: true, submittedBy: { select: { id: true, ownedRouteId: true } } },
  });
  if (!edit) throw new NotFoundError('Edit not found.');
  if (!edit.isReactivation) throw new ValidationError({ editId: 'Not a reactivation.' });
  if (edit.state !== EditState.SUBMITTED) {
    await reactivationNotPending(me, edit, 'reactivation.approve');
  }
  if (!edit.branch || !edit.customer) throw new NotFoundError('Branch / customer missing.');
  // RBAC-05-008: a Manager can only approve reactivations in regions they
  // manage. Without this, Manager A could rubber-stamp a reactivation in
  // Manager B's region with no paper trail of cross-region action.
  const { loadScope } = await import('@/lib/access');
  const actorScope = await loadScope(me.id);
  if (actorScope.managedRegionIds.length === 0) {
    throw new ForbiddenError('You have no managed regions assigned.');
  }
  if (!actorScope.managedRegionIds.includes(edit.branch.regionId)) {
    throw new ForbiddenError('This branch is not in your managed regions.');
  }
  // EL-15: cannot approve your own reactivation.
  if (edit.submittedBy?.id === me.id) {
    throw new ForbiddenError('Cannot approve your own reactivation.');
  }

  // DG-06: envelope built before the transaction opens (services/users.ts
  // pattern). getAuditEnvelope degrades to null ip/userAgent rather than
  // throwing, so any loss of request context inside the callback would be
  // silent; keeping the call out here makes that impossible.
  const env = await getAuditEnvelope(me.id);
  // Finding 18: the salesman's reason for asking, from the column that is only
  // his; a request sent by the build before this one has it in decisionReason
  // (lib/request-reasons.ts requestReasonOf). Nothing is written to the request.
  const requestReason = requestReasonOf(edit);

  await ownReactivationClaim(me, edit, () => withChangeContext(prisma, { actorId: me.id, source: src.edit(editId) }, async (tx) => {
    // QA-C12: claim the edit atomically FIRST (PROD-001 pattern, mirroring
    // services/edits.ts approveEditCore). The pre-tx state read above is a fast
    // reject; this is the authoritative guard. Two Managers (or a double-click)
    // racing here: only one updateMany matches state=SUBMITTED, the loser sees
    // count=0 and aborts before any branch/customer/score/audit side effects —
    // no duplicate REACTIVATE audit rows, no reviewer misattribution.
    const decidedAt = new Date();
    const claim = await tx.customerEdit.updateMany({
      where: { id: editId, state: EditState.SUBMITTED, isReactivation: true },
      data: {
        state: EditState.APPROVED,
        pendingRole: null,
        reviewedById: me.id,
        reviewedAt: decidedAt,
      },
    });
    if (claim.count === 0) {
      throw new LostClaimError(
        'NOT_PENDING',
        'This reactivation was just decided by another reviewer. Refresh to see the current state.',
        reactivationConflict(me.id, editId, 'reactivation.approve')
      );
    }
    // Gap 11 (part C): the decision in the one permanent table every other
    // decision is in — stepIndex 0, the MANAGER step, the stage as it stood, and
    // why this Manager could decide it (a Manager of the shop's region). Counted
    // once on /status: lib/service-status.ts reads reactivations from the request.
    await tx.editApproval.create({
      data: reactivationDecision(edit, me, 'APPROVED', managerReason, decidedAt),
    });
    // The customer's row lock before the branch write (lib/locks.ts): photo
    // attach and Remove take it first too, and the opposite order deadlocked
    // on the same branch (pre-merge review).
    await lockCustomerRow(tx, edit.customerId!);
    // X-STATUS-1: the branch and customer as they stand now, not as loaded
    // before the transaction. An archive or an import can land while the
    // request waits, and the write below is by id: it would reopen a
    // removed branch, one now under another customer, or one no longer closed
    // — and with no live branch left, `every` below is true on an empty list
    // and a tombstoned customer came back ACTIVE.
    const branchNow = await tx.branch.findUnique({
      where: { id: edit.branchId! },
      select: { customerId: true, status: true, deletedAt: true },
    });
    const customerNow = await tx.customer.findUnique({
      where: { id: edit.customerId! },
      select: { deletedAt: true },
    });
    if (
      !branchNow ||
      branchNow.deletedAt ||
      branchNow.customerId !== edit.customerId ||
      branchNow.status !== 'CLOSED' ||
      !customerNow ||
      customerNow.deletedAt
    ) {
      // The Reactivations queue's reject button is "Keep closed"; the message names it.
      throw new ConflictError(
        'STATE_CHANGED',
        REACTIVATION_STATE_CHANGED_MESSAGE,
        { ...reactivationConflict(me.id, editId, 'reactivation.approve'), entityType: 'Branch', entityId: edit.branchId! }
      );
    }
    // F10: the photo the request was sent with must still stand — live, the
    // submitter's, on this branch. Read under the lock Remove also takes; the
    // 24-hour age rule is not re-applied (lib/status-evidence.ts).
    await assertStatusEvidence(tx, {
      branchId: edit.branchId,
      submittedById: edit.submittedById,
      attachmentChanges: edit.attachmentChanges,
      queue: 'reactivations',
    });
    // Gap 20 (lossless paths): what the evidence was checked against, before
    // this write moves the shop's closure time. A request sent before the
    // closure time was stored with it, or a shop with none, falls back to the
    // shop's dated history: when its current CLOSED stretch began.
    const atRequest = readEvidenceEntry(edit.attachmentChanges);
    let closedAt: string | null = atRequest.branchLastStatusChangeAt ?? null;
    let closureReference: 'lastStatusChangeAt' | 'history' | 'none' = closedAt ? 'lastStatusChangeAt' : 'none';
    if (!closedAt) {
      const rows = await tx.branchHistory.findMany({
        where: { branchId: edit.branchId! },
        orderBy: [{ validFrom: 'desc' }, { id: 'desc' }],
        select: { status: true, changeKind: true, validFrom: true },
        take: 200,
      });
      const fromHistory = closureFromHistory(rows);
      if (fromHistory) {
        closedAt = fromHistory.toISOString();
        closureReference = 'history';
      }
    }
    const evidence = atRequest.attachmentId
      ? await tx.attachment.findUnique({ where: { id: atRequest.attachmentId }, select: { capturedAt: true } })
      : null;
    await tx.branch.update({
      where: { id: edit.branchId! },
      data: {
        status: 'ACTIVE',
        lastEditedById: me.id,
        lastStatusChangeAt: new Date(),
      },
    });
    // Owner decision 7 (2026-10-07): a customer with at least one ACTIVE branch
    // is ACTIVE — the same rule a closure follows (lib/customer-status.ts). It
    // used to wait until EVERY branch was active, so reopening one shop of a
    // closed customer with another still closed left the customer CLOSED.
    const customerFollowed = await followBranchStatus(
      tx,
      env,
      edit.customerId!,
      statusEvents(CustomerStatus.CLOSED, CustomerStatus.ACTIVE),
      { actorId: me.id, via: `reactivation ${editId}` }
    );
    // Recompute scores. Code review 2026-11-10, finding 27: only the scores that
    // changed, with no sister shop's updatedAt moved (lib/shop-rescore.ts); it
    // re-saved every live shop of the customer through Prisma.
    await rescoreAfterChangeTx(tx, edit.customerId!);
    // The rescore no longer moves the customer's updatedAt ("updated since"
    // exports read it); the reopened shop is a change, so move it when the
    // customer's status did not (lib/rescore.ts, as services/edits.ts does).
    if (!customerFollowed) {
      await tx.customer.update({ where: { id: edit.customerId! }, data: { updatedAt: new Date() } });
    }
    // (edit state already claimed to APPROVED at the top of this tx — QA-C12.)
    await writeAudit(tx, env, {
      action: 'REACTIVATE',
      entityType: 'Branch',
      entityId: edit.branchId!,
      reason: requestReason ?? undefined,
      // Gap 20 (lossless paths): the request, its evidence and what the evidence
      // was checked against, so the reopening is a linked, complete record.
      // Acceptance is unchanged: these are recorded, not newly enforced.
      after: {
        editId,
        evidenceAttachmentId: atRequest.attachmentId,
        evidenceCapturedAt: atRequest.evidenceCapturedAt ?? evidence?.capturedAt.toISOString() ?? null,
        branchLastStatusChangeAtAtRequest: atRequest.branchLastStatusChangeAt ?? null,
        closedAt,
        closureReference,
        requestReason,
        managerReason,
      } as Prisma.InputJsonValue,
    });
    // Launch fix (2026-10-07): the decision answers every Manager's
    // REACTIVATION_REQUESTED (and any breach ping), and the salesman is told —
    // before, a reactivation's outcome reached him only if he went looking.
    await settleRequestAlerts(tx, { editId, submittedById: edit.submittedById });
    await notifyUsers(tx, [edit.submittedById], {
      kind: 'EDIT_APPROVED_FINAL',
      title: 'Reactivation approved',
      body: `${edit.customer!.legalName} (${edit.customer!.nmwcCode}) — your reactivation request was approved; the branch is active again.`,
      editId,
      customerId: edit.customerId ?? undefined,
    });
  }));

  logger.info({ editId, by: me.id }, 'reactivation.approve');
  revalidatePath('/reactivations');
  revalidatePath(`/customers/${edit.customerId}`);
}

export async function rejectReactivationAction(formData: FormData): SafeAction<void> {
  return runAction(() => rejectReactivationCore(formData));
}

async function rejectReactivationCore(formData: FormData) {
  const me = await require([Role.MANAGER]);
  const editId = String(formData.get('editId') ?? '');
  const reason = String(formData.get('reason') ?? '').trim();
  if (!editId) throw new ValidationError({ editId: 'required' });
  if (reason.length < 5) throw new ValidationError({ reason: '5+ chars required' });

  // RBAC-05-008: same region scope as approve. Reject is not a privilege
  // escalation but it still touches another Manager's queue.
  const edit = await prisma.customerEdit.findUnique({
    where: { id: editId },
    include: {
      branch: true,
      // ownedRouteId: gap 11, the submitter's route on the decision row.
      submittedBy: { select: { id: true, ownedRouteId: true } },
      // For the salesman's notification: the name and code, never more.
      customer: { select: { legalName: true, nmwcCode: true } },
    },
  });
  if (!edit) throw new NotFoundError('Edit not found.');
  if (!edit.branch) throw new NotFoundError('Branch missing.');
  // QA-C13 (Critical): symmetric with approveReactivationCore. Without these
  // guards a Manager could reject an ALREADY-DECIDED reactivation (corrupting
  // APPROVED->NEEDS_CORRECTION while the branch stays ACTIVE) or pass the id of
  // an UNRELATED regular branch edit and strand it mid-chain. Reject only a
  // still-pending reactivation.
  if (!edit.isReactivation) throw new ValidationError({ editId: 'Not a reactivation.' });
  if (edit.state !== EditState.SUBMITTED) {
    await reactivationNotPending(me, edit, 'reactivation.reject');
  }
  const { loadScope } = await import('@/lib/access');
  const actorScope = await loadScope(me.id);
  if (
    actorScope.managedRegionIds.length === 0 ||
    !actorScope.managedRegionIds.includes(edit.branch.regionId)
  ) {
    throw new ForbiddenError('This branch is not in your managed regions.');
  }
  if (edit.submittedBy?.id === me.id) {
    throw new ForbiddenError('Cannot reject your own request.');
  }

  // F13: the decision and its audit row commit together or not at all. They
  // were two autocommit statements, so an audit insert that failed after the
  // claim had committed was answered "Nothing was saved" while the request was
  // already rejected, with no REJECT row in the audit ledger. The envelope is
  // built before the transaction opens (DG-06).
  const env = await getAuditEnvelope(me.id);
  await ownReactivationClaim(me, edit, () => withChangeContext(prisma, { actorId: me.id, source: src.edit(editId) }, async (tx) => {
    // QA-C13: atomic claim (PROD-001) so a reject racing a concurrent approve/reject
    // can't double-decide — the loser aborts before writing an audit row.
    // Launch fix (2026-10-07): "Keep closed" is final, so it ends REJECTED, not
    // NEEDS_CORRECTION — nothing on it can be corrected, and it used to sit on the
    // salesman's Needs correction lists for ever. HIS reason for asking is not
    // touched (it was overwritten, and lost; since finding 18 it is requestReason,
    // which the database freezes); the Manager's is on the decision row
    // (EditApproval), the REJECT audit row below and the salesman's notification.
    const decidedAt = new Date();
    const claim = await tx.customerEdit.updateMany({
      where: { id: editId, state: EditState.SUBMITTED, isReactivation: true },
      data: {
        state: EditState.REJECTED,
        pendingRole: null,
        reviewedById: me.id,
        reviewedAt: decidedAt,
      },
    });
    if (claim.count === 0) {
      throw new LostClaimError(
        'NOT_PENDING',
        'This reactivation was just decided by another reviewer. Refresh to see the current state.',
        reactivationConflict(me.id, editId, 'reactivation.reject')
      );
    }
    // Gap 11 (part C): as on approve, with the Manager's reason.
    await tx.editApproval.create({
      data: reactivationDecision(edit, me, 'REJECTED', reason, decidedAt),
    });
    await writeAudit(tx, env, {
      action: 'REJECT',
      entityType: 'CustomerEdit',
      entityId: editId,
      reason,
    });
    // As on approve: every Manager's request row is answered, and the salesman
    // is told — the red row he acts on, since he must read why.
    await settleRequestAlerts(tx, { editId, submittedById: edit.submittedById });
    const name = edit.customer ? `${edit.customer.legalName} (${edit.customer.nmwcCode})` : 'A closed branch';
    await notifyUsers(tx, [edit.submittedById], {
      kind: 'EDIT_NEEDS_CORRECTION',
      title: 'Reactivation refused',
      body: `${name} — your reactivation request was refused; the branch stays closed: ${reason}`,
      editId,
      customerId: edit.customerId ?? undefined,
    });
  }));
  revalidatePath('/reactivations');
}
