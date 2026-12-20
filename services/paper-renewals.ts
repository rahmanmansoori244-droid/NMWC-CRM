'use server';

/**
 * Renewed credit papers (owner decisions 2026-12-19, lib/renewed-papers.ts): the
 * route's salesman or a Manager of the region SENDS new pages of one or more of
 * the four credit papers of an existing credit customer. Nothing on the customer
 * changes here. The request is decided where every update is (services/edits.ts),
 * and the last approval puts its pages on file.
 *
 * Like the close and reactivation submits (services/reactivations.ts): the replay
 * receipt first, one transaction under the customer's row lock, and the second
 * open request of a customer refused by the database and told in plain words. Like
 * the signed application (services/signed-form.ts): a page is his own capture,
 * taken as that paper, on nothing else, claimed by one guarded write whose count
 * must match.
 *
 * One that was sent back is never sent again in place: the new request is always a
 * new row. The pages he kept move to it, and the older pages of the papers he sends
 * are released in the same transaction, since nobody will ever put them on file. A
 * sent-back paper he does NOT send stays on his list with its pages (owner rule 12,
 * lib/returned-work.ts).
 */
import { EditProcess, EditState, EditTarget, PaymentTerms, Role, type Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { assertCanEditCustomer, loadScope } from '@/lib/access';
import { freezePaperChain, renewedPaperChain, stepDeadline } from '@/lib/approval-chains';
import { getAuditEnvelope, writeAudit } from '@/lib/audit';
import { setChangeContext, src, withChangeContext } from '@/lib/change-context';
import { prisma } from '@/lib/db';
import { salesmanBranches, submitGateRecord } from '@/lib/edit-scope';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ROUTE_INACTIVE_MESSAGE,
  RateLimitError,
  ValidationError,
  runAction,
  type SafeAction,
} from '@/lib/errors';
import { lockLiveCustomer } from '@/lib/locks';
import { logger } from '@/lib/logger';
import { collectMissingMandatory } from '@/lib/mandatory-gate';
import { notifyUsers, resolveStepAudience } from '@/lib/notifications';
import { notifySalesmanRequest, renewedPaperNote } from '@/lib/notify-hierarchy';
import { UNWIRED_LIVE } from '@/lib/photo-attach';
import { checkLimit, FORM_LIMIT } from '@/lib/rate-limit';
import {
  RENEWED_PAPER_NOT_CREDIT_MESSAGE,
  renewedPaperEntries,
  renewedPaperIds,
  renewedPapersLabel,
} from '@/lib/renewed-papers';
import { releaseRenewedPaperPages } from '@/lib/renewed-papers-apply';
import { renewedPaperWhere } from '@/lib/renewed-papers-db';
import { sentRequestAudit } from '@/lib/request-evidence';
import { openReturnedIds, papersStillToSend } from '@/lib/returned-work';
import { requestScopeAtSubmit } from '@/lib/scope-at-submit';
import { requireActor } from '@/lib/session';
import {
  answerIfLanded,
  findReceipt,
  isUniqueViolation,
  othersOpenRequestMessage,
  ownArrivedPaperMessage,
  ownOpenRequestMessage,
} from '@/lib/submission-replay';
import { submissionIdSchema, type SubmitReceipt } from '@/lib/submission';
import { salesmanSubmitGate } from '@/lib/submit-gate';
import {
  paperError,
  paperRenewalErrors,
  submitPaperRenewalSchema,
  type SubmitPaperRenewalInput,
} from '@/lib/validation/paper-renewal';

// Not exported: a 'use server' module exports async functions only.
const SENDERS_ONLY_MESSAGE =
  "Only the customer's salesman or a Manager of its region can send a renewed paper.";
const DETAILS_FIRST_MESSAGE =
  "The customer's own details must be complete before a renewed paper can be sent.";
const RETURNED_GONE_MESSAGE =
  'The request that was sent back is no longer waiting for you, so nothing was sent. Open the customer again and start from there.';
// Not "reload": his pages stand on the form as they are. Sent again, the checks before
// the transaction name the paper.
const PAGES_CHANGED_MESSAGE =
  'A page was just used or removed elsewhere, so nothing was sent. Submit again to see which paper needs a new page.';

/** Gap 37: a request write that waits on the customer's row lock (lib/locks.ts lockLiveCustomer). */
const LOCKED_SUBMIT_TX = { timeout: 30_000, maxWait: 10_000 };

/** The customer's branches, as far as the sender's authority and the request's scope need them. */
const LIVE_BRANCHES = {
  where: { deletedAt: null },
  select: { id: true, routeId: true, regionId: true, deletedAt: true },
} as const satisfies Prisma.Customer$branchesArgs;

/** Owner rule 1: nobody else sends one, not even the Data Steward. */
function senderRole(role: Role): 'SALESMAN' | 'MANAGER' {
  if (role !== Role.SALESMAN && role !== Role.MANAGER) throw new ForbiddenError(SENDERS_ONLY_MESSAGE);
  return role;
}

/** The customer's one open request, if any: what it is and whose. */
function openRequestOn(customerId: string) {
  return prisma.customerEdit.findFirst({
    where: { customerId, state: EditState.SUBMITTED },
    select: {
      submittedById: true,
      target: true,
      isReactivation: true,
      branchId: true,
      attachmentChanges: true,
      submittedAt: true,
      submittedBy: { select: { fullName: true } },
    },
  });
}

/** One request at a time on a customer: which one holds this paper back, in words, and whose it is. */
function openRequestConflict(
  open: Awaited<ReturnType<typeof openRequestOn>>,
  meId: string
): ConflictError {
  return new ConflictError(
    'OPEN_EDIT_EXISTS',
    open?.submittedById === meId
      ? ownOpenRequestMessage(open, { kind: 'paper' })
      : othersOpenRequestMessage(open, 'paper', open?.submittedBy.fullName)
  );
}

export async function submitPaperRenewalAction(input: SubmitPaperRenewalInput): SafeAction<SubmitReceipt> {
  return runAction(() => submitPaperRenewalCore(input));
}

async function submitPaperRenewalCore(input: SubmitPaperRenewalInput): Promise<SubmitReceipt> {
  const session = await requireActor(); // F15: refuses a session that must change its password
  senderRole(session.role);
  // Item 22: a retry of a request that already landed is answered, not re-run,
  // before the checks below, which its own approval may since have changed.
  const submissionId = submissionIdSchema.safeParse(input?.submissionId).data;
  const customerId = typeof input?.customerId === 'string' ? input.customerId : undefined;
  const receipt = () =>
    customerId
      ? findReceipt(prisma, session.id, submissionId, {
          process: EditProcess.UPDATE,
          target: EditTarget.CUSTOMER,
          customerId,
          isReactivation: false,
          paper: true,
        })
      : Promise.resolve(null);
  const replayed = await receipt();
  if (replayed) return replayed;
  return answerIfLanded(() => submitPaperRenewalOnce(input, session.id), receipt);
}

async function submitPaperRenewalOnce(input: SubmitPaperRenewalInput, meId: string): Promise<SubmitReceipt> {
  const lim = await checkLimit(`edit:${meId}`, FORM_LIMIT);
  if (!lim.ok) throw new RateLimitError(`Slow down — try again in ${lim.retryAfterSec}s.`);

  const parsed = submitPaperRenewalSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(paperRenewalErrors(parsed.error.issues, input));
  const { customerId, papers, returnedEditId, submissionId } = parsed.data;
  const pageIds = renewedPaperIds(papers);

  const customer = await prisma.customer.findFirst({
    where: { id: customerId, deletedAt: null },
    select: {
      id: true,
      nmwcCode: true,
      legalName: true,
      paymentTerms: true,
      // What the salesman's own gate reads (lib/mandatory-gate.ts).
      channelId: true,
      subChannelId: true,
      primaryPhone: true,
      contactPerson: true,
      crNumber: true,
      crPhotoId: true,
      branches: LIVE_BRANCHES,
    },
  });
  if (!customer) throw new NotFoundError('Customer not found.');

  const me = await prisma.user.findUniqueOrThrow({
    where: { id: meId },
    select: {
      id: true,
      role: true,
      supervisorId: true,
      ownedRouteId: true,
      ownedRoute: { select: { isActive: true, regionId: true } },
    },
  });
  // His role as the database has it: it decides who checks the request, so a
  // session older than a role change must not choose the shorter chain.
  const role = senderRole(me.role);
  const managedRegionIds = role === Role.MANAGER ? (await loadScope(me.id)).managedRegionIds : [];
  // Launch fix (P2): a switched-off route takes no new request from him.
  if (role === Role.SALESMAN && me.ownedRoute?.isActive === false) {
    throw new ForbiddenError(ROUTE_INACTIVE_MESSAGE);
  }

  /**
   * Refuses a customer that is not his to send a paper for, and answers with the
   * branches that make it his: a salesman's on his route, a Manager's in his
   * regions (the rule that governs his edits). They are the request's home, so
   * the Managers and the Accountant of THAT region decide it. Asked here, and
   * again under the lock (OCT-01) of the customer as it is then. The terms come
   * last: they are not told to somebody the customer is not open to.
   */
  const hisBranches = (c: Pick<typeof customer, 'paymentTerms' | 'branches'>) => {
    let his = salesmanBranches(c.branches, me.ownedRouteId);
    if (role === Role.MANAGER) {
      assertCanEditCustomer({ id: me.id, role, username: '' }, c, {
        ownedRouteId: me.ownedRouteId,
        teamRouteIds: [],
        managedRegionIds,
      });
      his = c.branches.filter((b) => managedRegionIds.includes(b.regionId));
    } else if (his.length === 0) {
      throw new ForbiddenError('This customer is not on your route.');
    }
    if (c.paymentTerms !== PaymentTerms.CREDIT) {
      throw new ValidationError({ _form: RENEWED_PAPER_NOT_CREDIT_MESSAGE }, RENEWED_PAPER_NOT_CREDIT_MESSAGE);
    }
    return his;
  };
  hisBranches(customer);

  const open = await openRequestOn(customer.id);
  if (open) throw openRequestConflict(open, me.id);

  // Owner rule 7: a salesman first has the customer's own details complete (the
  // errors keyed as his edit form keys them). The shops are not asked about, and
  // a Manager is not held to it.
  if (role === Role.SALESMAN) {
    const missing = collectMissingMandatory(
      customer,
      /* gateBranches */ [],
      /* customerProposed */ {},
      /* branchProposedById */ new Map(),
      /* actorIsSalesman */ true,
      salesmanSubmitGate(),
      /* customerFields */ true
    );
    if (Object.keys(missing).length > 0) throw new ValidationError(missing, DETAILS_FIRST_MESSAGE);
  }

  // The request he corrects: his own, a renewed paper of this customer, sent back
  // and not answered or cleared since. Only its pages may be sent again.
  const returnedPapers = { customerId: customer.id, papersOnly: true };
  const tooLate = (message: string) =>
    new ConflictError('EDIT_LOCKED', message, {
      actorId: me.id,
      entityType: 'Customer',
      entityId: customer.id,
      path: 'paper.submit',
    });
  const returnedGone = () => tooLate(RETURNED_GONE_MESSAGE);

  // Every page: live, his own capture, taken as this paper, and on nothing else,
  // or on the request he corrects.
  const pages = await prisma.attachment.findMany({
    where: { id: { in: pageIds } },
    select: {
      id: true,
      kind: true,
      deletedAt: true,
      capturedById: true,
      customerId: true,
      branchId: true,
      branchExtraId: true,
      editId: true,
    },
  });
  // Pages that went with another request of his for this customer: that one arrived, though
  // this form had no answer.
  const wentWith = pages.flatMap((p) => (p.editId && p.editId !== returnedEditId ? [p.editId] : []));
  if (wentWith.length > 0) {
    const arrived = await prisma.customerEdit.findFirst({
      where: { id: { in: wentWith }, submittedById: me.id, customerId: customer.id, ...renewedPaperWhere },
      orderBy: { submittedAt: 'desc' },
      select: { state: true, target: true, isReactivation: true, attachmentChanges: true, submittedAt: true },
    });
    if (arrived) throw tooLate(ownArrivedPaperMessage(arrived));
  }
  // After the pages, not before: a Clear on his other phone between the two reads takes
  // them too, and he was told to take a page again for a request that is gone.
  if (returnedEditId && !(await openReturnedIds(prisma, me.id, returnedPapers)).includes(returnedEditId)) {
    throw returnedGone();
  }
  const byId = new Map(pages.map((p) => [p.id, p] as const));
  for (const { kind, attachmentIds } of papers) {
    for (const id of attachmentIds) {
      const p = byId.get(id);
      if (!p || p.deletedAt) {
        throw new ValidationError(paperError(kind, 'a page was removed. Take it again.'));
      }
      if (p.capturedById !== me.id) {
        throw new ForbiddenError('You can only use photos you captured yourself.');
      }
      if (p.kind !== kind) {
        throw new ValidationError(paperError(kind, 'a page was taken for another paper. Take it again here.'));
      }
      if (p.customerId || p.branchId || p.branchExtraId || (p.editId && p.editId !== returnedEditId)) {
        throw new ValidationError(paperError(kind, 'a page is already on another record. Take it again.'));
      }
    }
  }

  const chain = renewedPaperChain(role);
  const firstStep = chain[0]!;
  const label = renewedPapersLabel(papers);
  // Gap 19: the envelope of its ledger rows, read before the transaction (DG-06).
  const env = await getAuditEnvelope(me.id);
  const submittedAt = new Date();
  // Gap 24: the request's own id names the cause once its row exists.
  const cause = { actorId: me.id, source: src.edit('new') };
  // F1: the request, its pages, its ledger rows and its notes commit together, so
  // a replay and a refused insert leave nothing behind. The refusal of a second
  // open request (P2002) is put into words outside the transaction.
  const edit = await withChangeContext(prisma, cause, async (tx) => {
    // Gap 37: the customer's row lock first (lib/locks.ts), then what the checks
    // above rested on, as it is now: an import may have turned the customer to
    // cash or moved the branch that made it his while this waited.
    await lockLiveCustomer(tx, customer.id);
    const now = await tx.customer.findUniqueOrThrow({
      where: { id: customer.id },
      select: { paymentTerms: true, branches: LIVE_BRANCHES },
    });
    const homeIds = hisBranches(now).map((b) => b.id);
    // His sent-back requests and the papers each still waits for, read before this
    // one exists: once it does, the papers in it are sent again (lib/returned-work.ts).
    const waiting = await openReturnedIds(tx, me.id, returnedPapers);
    if (returnedEditId && !waiting.includes(returnedEditId)) throw returnedGone();
    const toSendBefore = await papersStillToSend(tx, me.id, waiting);

    // Gap 18: where it was raised, by the queue's own rule.
    const scope = requestScopeAtSubmit({
      branches: now.branches,
      fieldChanges: [],
      homeBranchIds: homeIds,
      submitterRouteId: me.ownedRouteId,
      submitterRegionId: me.ownedRoute?.regionId ?? null,
    });
    const e = await tx.customerEdit.create({
      data: {
        process: EditProcess.UPDATE,
        target: EditTarget.CUSTOMER,
        customerId: customer.id,
        state: EditState.SUBMITTED,
        submittedById: me.id,
        submittedAt,
        submissionId,
        // It changes no field. What it is stands in attachmentChanges, which the
        // database freezes now that it is sent.
        fieldChanges: [],
        attachmentChanges: renewedPaperEntries(papers) as unknown as Prisma.InputJsonValue,
        paymentTermsAtSubmit: now.paymentTerms,
        // F05: the branches that made it his: its home, for who may decide it.
        submitGate: submitGateRecord(homeIds),
        ...scope,
        approvalChain: freezePaperChain(chain) as unknown as Prisma.InputJsonValue,
        currentStepIndex: 0,
        cycle: 1,
        pendingRole: firstStep.role,
        stageEnteredAt: submittedAt,
        slaDueAt: stepDeadline(submittedAt, firstStep.slaHours),
      },
    });
    await setChangeContext(tx, { actorId: me.id, source: src.edit(e.id) });
    // Gap 19: the request as sent, in the ledger.
    await writeAudit(tx, env, {
      action: 'CREATE',
      entityType: 'CustomerEdit',
      entityId: e.id,
      reason: 'renewed paper sent',
      after: sentRequestAudit(e),
    });

    // His pages, claimed by this request: the new ones, then those he kept of the
    // request he corrects. The write re-asserts what was checked (N06), so a page
    // removed or taken in the gap is not counted, and then nothing is sent.
    let claimed = 0;
    for (const origin of returnedEditId ? [null, returnedEditId] : [null]) {
      const { count } = await tx.attachment.updateMany({
        where: {
          ...UNWIRED_LIVE,
          editId: origin,
          capturedById: me.id,
          OR: papers.map((p) => ({ kind: p.kind, id: { in: p.attachmentIds } })),
        },
        data: { editId: e.id },
      });
      claimed += count;
    }
    if (claimed !== pageIds.length) throw new ConflictError('PHOTO_CONFLICT', PAGES_CHANGED_MESSAGE);

    // The pages of THESE papers still on a request of his that was sent back: he left
    // them out, or took the paper afresh. Each is released with its own row. The pages
    // of any other paper stay where they are: he can still send it with them.
    const kinds = papers.map((p) => p.kind);
    const leftBehind = await tx.customerEdit.findMany({
      where: {
        customerId: customer.id,
        submittedById: me.id,
        state: EditState.NEEDS_CORRECTION,
        attachments: { some: { ...UNWIRED_LIVE, kind: { in: kinds } } },
        ...renewedPaperWhere,
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    for (const { id } of leftBehind) {
      await releaseRenewedPaperPages(tx, env, {
        editId: id,
        now: submittedAt,
        reason: 'released: not among the pages when the renewed paper was sent again',
        kinds,
      });
    }

    // What became of his sent-back requests, by the list's own reading. One that left
    // the list is answered. One that waits on for its other papers says which of them
    // were sent again. One that still waits for all it waited for has no row.
    const toSendAfter = await papersStillToSend(tx, me.id, waiting);
    for (const id of waiting) {
      const left = toSendAfter.get(id);
      const sentAgain = (toSendBefore.get(id) ?? []).filter((kind) => !left?.includes(kind));
      if (left && sentAgain.length === 0) continue;
      await writeAudit(tx, env, {
        action: 'UPDATE',
        entityType: 'CustomerEdit',
        entityId: id,
        reason: left
          ? `resubmitted in part: ${renewedPapersLabel(sentAgain.map((kind) => ({ kind })))} sent again in a new request`
          : 'resubmitted: answered by a new request',
        after: {
          state: EditState.NEEDS_CORRECTION,
          answeredBy: e.id,
          ...(left ? { papersSentAgain: sentAgain, papersStillToSend: left } : {}),
        } as Prisma.InputJsonValue,
      });
    }

    const subject = { legalName: customer.legalName, nmwcCode: customer.nmwcCode };
    if (role === Role.SALESMAN) {
      // As an update: his supervisor or the region's Managers must act, the
      // region's Accountant is told for information.
      await notifySalesmanRequest(tx, {
        event: 'PAPER_RENEWAL',
        papersLabel: label,
        submitter: { id: me.id, supervisorId: me.supervisorId },
        // A route is in one region, so his request has one.
        regionId: scope.regionIdsAtSubmit[0] ?? null,
        editId: e.id,
        customerId: customer.id,
        subject,
      });
    } else {
      // A Manager's own goes straight to the Accountant (owner rule 2).
      const audience = await resolveStepAudience(
        tx,
        firstStep,
        { id: me.id, supervisorId: me.supervisorId },
        scope.regionIdsAtSubmit
      );
      if (audience.length === 0) logger.warn({ editId: e.id, role: firstStep.role }, 'paper.submit.nobody_told');
      await notifyUsers(tx, audience, {
        kind: 'EDIT_SUBMITTED',
        ...renewedPaperNote(subject, label),
        editId: e.id,
        customerId: customer.id,
      });
    }
    return e;
    // Gap 37: the customer lock can wait behind a photo attach or an import.
  }, LOCKED_SUBMIT_TX).catch(async (err: unknown) => {
    if (!isUniqueViolation(err)) throw err;
    throw openRequestConflict(await openRequestOn(customer.id), me.id);
  });

  logger.info(
    { editId: edit.id, customerId: customer.id, by: me.id, papers: papers.length, pages: pageIds.length },
    'paper.submit'
  );
  revalidatePath(`/customers/${customer.id}`);
  revalidatePath('/work');
  revalidatePath('/today');
  revalidatePath('/rejected');
  revalidatePath('/approvals');
  return { editId: edit.id, state: edit.state, submittedAt: submittedAt.toISOString(), replayed: false };
}
