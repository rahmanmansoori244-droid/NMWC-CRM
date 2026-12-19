import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { Role, type Prisma } from '@prisma/client';
import { PageHeader } from '@/components/nmwc/PageHeader';
import { EmptyState } from '@/components/nmwc/EmptyState';
import { NoRegionNotice } from '@/components/nmwc/NoRegionNotice';
import { loadScope } from '@/lib/access';
import { accountantQueueWhere } from '@/lib/accountant-queue';
import { managerQueueWhere } from '@/lib/manager-queue';
import { formatSlaStatus } from '@/lib/working-hours';
import { countFieldChanges, hasManualGps } from '@/lib/gps-manual';
import { decisionBoundWhere, decisionTokenFor, formatRequestedLimit } from '@/lib/decision-token';
import { draftScores } from '@/lib/create-score';
import { isFinalStep, parseChainOrNull } from '@/lib/approval-chains';
import {
  carriesRenewedPaper,
  readRenewedPapers,
  renewedPaperPagesTokenIds,
  renewedPapersLabel,
} from '@/lib/renewed-papers';
import { renewedPaperPagesOf } from '@/lib/renewed-papers-db';
import { BulkApprovalQueue, type ApprovalQueueItem } from './BulkApprovalQueue';

export const metadata = { title: 'Approvals · NMWC' };

// SALES_DIRECTOR (owner decisions 2026-10-11) mirrors the GM. Admitted from the
// credit-flow foundation on: lib/role-home.ts lands him here, and a role this page
// refused would bounce between /home and /approvals for ever.
const APPROVER_ROLES: Role[] = [
  Role.SUPERVISOR,
  Role.MANAGER,
  Role.ACCOUNTANT,
  Role.FINANCE_MANAGER,
  Role.GM,
  Role.SALES_DIRECTOR,
];

/** The most cards the queue renders, most overdue first. */
const QUEUE_PAGE_SIZE = 200;

export default async function ApprovalsPage() {
  const session = await auth();
  if (!session?.user) redirect('/login');
  if (!APPROVER_ROLES.includes(session.user.role)) {
    redirect('/home');
  }

  // Phase 1: the queue is STEP-AWARE — each role sees only the edits whose
  // CURRENT chain step is theirs (`pendingRole`), scoped exactly like
  // canActOnStep so a row in the queue is always actionable:
  //   SUPERVISOR       — pendingRole SUPERVISOR + their own team's submitters
  //   MANAGER          — pendingRole SUPERVISOR + every branch of the request's
  //                      scope in his regions (RBAC-05-003 fallback approver;
  //                      owner decision 3; fail-closed on empty regions)
  //   ACCOUNTANT       — pendingRole ACCOUNTANT + a branch of the request's scope
  //                      in his regions (renewed credit papers, owner decisions
  //                      2026-12-19; fail-closed on empty regions)
  //   FINANCE_MANAGER  — pendingRole FINANCE_MANAGER (org-wide)
  //   GM               — pendingRole GM (org-wide)
  //   SALES_DIRECTOR   — pendingRole SALES_DIRECTOR (org-wide, like the GM;
  //                      owner decisions 2026-10-11)
  // A request's scope is live customer branches (UPDATE) OR its draft branches
  // (CREATE — customerId is null until finalize).
  // Deploy-gap healing: a row submitted by pre-Phase-1 code AFTER the
  // migration backfill ran has pendingRole NULL. Only such gap rows can be
  // SUBMITTED with a null pendingRole (drafts are filtered out by state), and
  // they are all single-step Supervisor edits — so the Supervisor-step queues
  // (Supervisor + Manager-fallback) treat NULL as SUPERVISOR.
  const supervisorStepOr: Prisma.CustomerEditWhereInput[] = [
    { pendingRole: Role.SUPERVISOR },
    { pendingRole: null },
  ];
  const role = session.user.role;
  let where: Prisma.CustomerEditWhereInput;
  // A region-scoped approver (Manager, Accountant) with no region: nothing can
  // ever reach him, so the page says why instead of "Nothing pending".
  let noRegion = false;
  if (role === Role.SUPERVISOR) {
    where = {
      state: 'SUBMITTED',
      OR: supervisorStepOr,
      submittedBy: { supervisorId: session.user.id },
    };
  } else if (role === Role.FINANCE_MANAGER || role === Role.GM || role === Role.SALES_DIRECTOR) {
    where = { state: 'SUBMITTED', pendingRole: role };
  } else {
    // MANAGER (fallback on the Supervisor step) and ACCOUNTANT — region-scoped.
    const scope = await loadScope(session.user.id);
    if (scope.managedRegionIds.length === 0) {
      // RBAC-05-003 / RBAC-05-012: fail-closed empty queue.
      where = { state: 'SUBMITTED', id: '__none__' };
      noRegion = true;
    } else if (role === Role.MANAGER) {
      // Owner decision 3 (2026-10-07): lib/manager-queue.ts.
      where = await managerQueueWhere(prisma, scope.managedRegionIds, supervisorStepOr);
    } else {
      // Owner decisions 2026-12-19: lib/accountant-queue.ts, as the Work page.
      where = await accountantQueueWhere(prisma, scope.managedRegionIds);
    }
  }

  // perf audit #14/#38: SELECT exactly what the queue renders — the old
  // `include` dragged every CustomerEdit column (decisionReason Text …) for
  // every row, and the query was unbounded. fieldChanges stays (the card shows a
  // change count); attachmentChanges is back because it says whether a request is
  // a renewed paper, and it is empty or a few ids long.
  const items = await prisma.customerEdit.findMany({
    where,
    select: {
      id: true,
      process: true,
      // Every column lib/renewed-papers.ts reads, and the customer whose pages on
      // file a renewed paper's card is bound to.
      target: true,
      isReactivation: true,
      branchId: true,
      customerId: true,
      attachmentChanges: true,
      fieldChanges: true,
      submittedAt: true,
      slaDueAt: true,
      escalationLevel: true,
      // N01: each card's decision token — the request as this card shows it.
      cycle: true,
      currentStepIndex: true,
      stageEnteredAt: true,
      // Owner decision 2026-10-08: whether a new-customer request is at its last
      // step, where it needs its Temix code and cannot be bulk-approved.
      approvalChain: true,
      // X-APPR-1: a credit application's figures are on its card, and bound
      // into its token, so a bulk decision is made on the numbers shown.
      requestedCreditLimit: true,
      requestedPaymentTermDays: true,
      submittedBy: { select: { fullName: true, username: true } },
      customer: {
        select: {
          id: true,
          legalName: true,
          nmwcCode: true,
          completenessScore: true,
          paymentTerms: true,
        },
      },
      // CREATE requests: display fields come from the draft — and, launch fix,
      // what its completeness ring scores (lib/create-score.ts): the ring read
      // 0% on every new customer, which has no customer row to score yet.
      customerDraft: {
        select: {
          legalName: true,
          paymentTerms: true,
          channelId: true,
          subChannelId: true,
          primaryPhone: true,
          contactPerson: true,
          crNumber: true,
          crPhotoAttachmentId: true,
          notes: true,
        },
      },
      branchDrafts: {
        select: {
          gpsLat: true,
          gpsLng: true,
          address: true,
          shopPhotoAttachmentId: true,
          signboardPhotoAttachmentId: true,
          dayOfVisit: true,
          coolersCount: true,
          standsCount: true,
          emptyBottlesCount: true,
          openingHours: true,
          deliveryWindow: true,
        },
      },
    },
    // Most-overdue first (index [state, slaDueAt] backs it); legacy rows
    // without a deadline sort last.
    orderBy: [{ slaDueAt: 'asc' }, { submittedAt: 'asc' }],
    take: QUEUE_PAGE_SIZE,
  });
  // The header counts the queue, not the page: it printed items.length, so a
  // queue of 600 read "200 pending". The count takes the very `where` the list
  // does — one object, never a second derivation of the scope — so it counts
  // exactly the requests this approver could open.
  const pendingCount = await prisma.customerEdit.count({ where });

  // N01: a new-customer request's token also binds its live decision-bound
  // documents (lib/decision-token.ts: guarantees, and the credit documents and
  // the signed application since owner decisions 2026-10-11), so a card is
  // decided on the request as it stood when this page was rendered. One read for
  // the whole page.
  const createIds = items.filter((e) => e.process === 'CREATE').map((e) => e.id);
  const guaranteeIdsOf = new Map<string, string[]>();
  if (createIds.length > 0) {
    const guarantees = await prisma.attachment.findMany({
      where: decisionBoundWhere({ in: createIds }),
      select: { id: true, editId: true },
    });
    for (const g of guarantees) {
      guaranteeIdsOf.set(g.editId!, [...(guaranteeIdsOf.get(g.editId!) ?? []), g.id]);
    }
  }
  // A renewed paper's token binds its new pages and the pages on file
  // (lib/decision-token.ts), read here in one go for every such card. One that
  // cannot be read has no pages to bind: its card says so, and no decision on it
  // is taken, here or on its own page.
  const paperRequests = items.flatMap((e) => {
    const read = readRenewedPapers(e);
    return read.state === 'papers' && e.customerId
      ? [{ editId: e.id, customerId: e.customerId, papers: read.papers }]
      : [];
  });
  const paperPagesOf = await renewedPaperPagesOf(prisma, paperRequests);
  const paperLabelOf = new Map(paperRequests.map((r) => [r.editId, renewedPapersLabel(r.papers)]));

  // B-11 (Senior-audit 2026-05-10): pre-shape items for the bulk-approval client
  // component and let it own the multi-select + bulk action UI. The per-row
  // link still goes to /approvals/[id] for nuanced reviews.
  const queueItems: ApprovalQueueItem[] = items.map((e) => {
    // Real field changes only: a new-customer request carries item 41 markers
    // in fieldChanges, which are notes about a point, not changes.
    const changesCount = countFieldChanges(e.fieldChanges);
    const ageHours = e.submittedAt
      ? Math.round((Date.now() - new Date(e.submittedAt).getTime()) / (60 * 60 * 1000))
      : 0;
    const isCreate = e.process === 'CREATE';
    // Working-hours SLA pill, computed server-side (client clocks drift).
    const sla = e.slaDueAt ? formatSlaStatus(e.slaDueAt) : null;
    const paymentTerms = isCreate ? (e.customerDraft?.paymentTerms ?? null) : null;
    // A stored chain that cannot be read (logged) has no final step here; the
    // request's own page and its actions refuse it (lib/approval-chains.ts).
    const chain = isCreate ? parseChainOrNull(e.approvalChain) : null;
    const needsTemixCode = !!chain && isFinalStep(chain, e.currentStepIndex);
    const paperPages = paperPagesOf.get(e.id);
    return {
      sla,
      escalationLevel: e.escalationLevel,
      id: e.id,
      decisionToken: decisionTokenFor(
        e,
        paperPages ? renewedPaperPagesTokenIds(paperPages) : (guaranteeIdsOf.get(e.id) ?? [])
      ),
      ageHours,
      changesCount,
      manualGps: hasManualGps(e.fieldChanges),
      isCreate,
      needsTemixCode,
      paymentTerms,
      // The same formatter the token uses: the figures bound are the figures shown.
      credit:
        paymentTerms === 'CREDIT'
          ? {
              limit: formatRequestedLimit(e.requestedCreditLimit),
              termDays: e.requestedPaymentTermDays,
            }
          : null,
      renewedPaper: carriesRenewedPaper(e.attachmentChanges)
        ? (paperLabelOf.get(e.id) ?? 'cannot be read')
        : null,
      customer: e.customer
        ? {
            legalName: e.customer.legalName,
            nmwcCode: e.customer.nmwcCode,
            completenessScore: e.customer.completenessScore,
          }
        : isCreate && e.customerDraft
          ? {
              legalName: e.customerDraft.legalName,
              nmwcCode: 'NEW',
              // The score the customer will be created with.
              completenessScore: draftScores(e.customerDraft, e.branchDrafts).customer,
            }
          : null,
      submittedByFullName: e.submittedBy.fullName,
    };
  });

  return (
    <main>
      {/* Past the page size, say which ones are on screen. Against the cards
          listed, not QUEUE_PAGE_SIZE: the list and the count are two reads, and
          a request sent between them is counted but not shown. */}
      <PageHeader
        title="Approval queue"
        subtitle={
          pendingCount > items.length
            ? `${pendingCount} pending · showing the ${items.length} most overdue`
            : `${pendingCount} pending`
        }
      />

      <div className="pt-4 sm:pt-6">
        {noRegion ? (
          // Launch browser suite (2026-10-07): it read "Nothing pending", which an
          // Accountant takes for a quiet day. FINANCE_MANAGER and GM are org-wide
          // (lib/permissions.ts canActOnStep GLOBAL) and never see this. The header
          // line still reads "0 pending": true, and the browser suite reads it.
          <div className="px-4 sm:px-6">
            <NoRegionNotice requests="approval requests" />
          </div>
        ) : (
          // Launch browser suite (2026-11-10): the queue stays mounted when it is
          // empty. A bulk approve that took the last cards off it used to swap it
          // for "Nothing pending" on the refresh, and what the batch did ("12
          // processed.", or which failed) went with it, unseen. The queue renders
          // only that outcome when it has no cards; the empty state is beside it.
          <>
            <BulkApprovalQueue items={queueItems} />
            {items.length === 0 && (
              <div className="px-4 sm:px-6">
                <EmptyState
                  title="Nothing pending"
                  description="When a request reaches your step of the approval chain, it appears here."
                />
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
