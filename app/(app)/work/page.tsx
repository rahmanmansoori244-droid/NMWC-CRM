import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { omanDate } from '@/lib/tz';
import { Role, type Prisma } from '@prisma/client';
import { OPEN_PROBLEM_ROW, WORK_BATCH_ROWS } from '@/lib/import-rows-view';
import { batchAgeText, stagedBatchExpired, stagedLoadExpired } from '@/lib/import-batch-guard';
import { batchLoadHistory } from '@/lib/import-master-lookup';
import { DrawAgain } from '@/components/nmwc/DrawAgain';
import { PageHeader } from '@/components/nmwc/PageHeader';
import { EmptyState } from '@/components/nmwc/EmptyState';
import Link from 'next/link';
import { StatusBadge } from '@/components/nmwc/StatusBadge';
import { inIdOrder, openReturnedIds, papersStillToSend } from '@/lib/returned-work';
import { managerQueueWhere, SUPERVISOR_STEP_OR } from '@/lib/manager-queue';
import { accountantQueueWhere } from '@/lib/accountant-queue';
import { carriesRenewedPaper, pagesSentWith, type RenewedPaperEdit } from '@/lib/renewed-papers';
import { renewedPaperWhere } from '@/lib/renewed-papers-db';
import { stepName } from '@/lib/approval-chains';
import { omanDateTime } from '@/lib/tz';
import { DECISION_TRAIL, earlierCountText, sentBackTrail } from '@/lib/request-reasons';
import { stalledDailyLoadItem, stalledDailyLoadWhere } from '@/lib/temix-daily-apply';
import { loadPilotWaiting } from '@/lib/temix-daily-check-load';
import { paperWaitsFor, papersOf, stillToSendWords } from '../customers/[id]/renew-papers/words';
import { ClearReturned } from '../rejected/ClearReturned';
import type { ClearedPapers } from '@/lib/paper-copies';

export const metadata = { title: 'Work items · NMWC' };

/** Where a work item can lead: any static page, or one of these dynamic pages. */
type WorkHref = Route<
  | `/approvals/${string}`
  | `/customers/${string}`
  | `/customers/${string}/edit`
  | `/customers/${string}/renew-papers`
  | `/import/${string}`
  | `/temix-daily/${string}`
>;

/**
 * Owner decisions 2026-10-11: credit requests at the signed-application step
 * (pendingRole SALESMAN — held there only), within `where`: the credit
 * application is printed for the salesman to have signed and stamped.
 */
async function creditApplicationsToPrint(where: Prisma.CustomerEditWhereInput) {
  return prisma.customerEdit.findMany({
    where: { ...where, state: 'SUBMITTED', process: 'CREATE', pendingRole: Role.SALESMAN },
    select: {
      id: true,
      state: true,
      slaDueAt: true,
      customerDraft: { select: { legalName: true } },
      submittedBy: { select: { fullName: true } },
    },
    orderBy: { slaDueAt: 'asc' },
    take: 50,
  });
}

function printItems(rows: Awaited<ReturnType<typeof creditApplicationsToPrint>>) {
  return rows.map((e) => ({
    id: `print-${e.id}`,
    category: 'Credit application to print',
    title: e.customerDraft?.legalName ?? '—',
    subtitle: `For ${e.submittedBy.fullName} to have signed and stamped${e.slaDueAt ? ` · due ${omanDateTime(e.slaDueAt)}` : ''}`,
    href: `/approvals/${e.id}` as WorkHref,
    state: e.state,
    when: e.slaDueAt,
  }));
}

/** What a row for one of his own requests is read with. */
const OWN_REQUEST = {
  customer: { select: { id: true, legalName: true, nmwcCode: true } },
  customerDraft: { select: { legalName: true } },
} as const satisfies Prisma.CustomerEditInclude;
type OwnRequest = Prisma.CustomerEditGetPayload<{ include: typeof OWN_REQUEST }>;
type ReturnedRequest = Prisma.CustomerEditGetPayload<{
  include: typeof OWN_REQUEST & { steps: typeof DECISION_TRAIL };
}>;

const ownTitle = (e: Pick<OwnRequest, 'customer' | 'customerDraft'>) =>
  e.customer?.legalName ?? e.customerDraft?.legalName ?? '—';

/**
 * Finding 18: with each one's decisions, so the row says the LATEST reason of its
 * round and how many came before it (the full list is on /rejected, and on a
 * renewed paper's form).
 */
const whyReturned = (e: ReturnedRequest) => {
  const { latest, earlier } = sentBackTrail(e, e.steps);
  return [latest.reason ?? 'Needs correction', earlierCountText(earlier.length)].filter(Boolean).join(' · ');
};

/** His sent-back requests still waiting on him, latest first (lib/returned-work.ts). */
async function returnedRequests(ids: string[]): Promise<ReturnedRequest[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.customerEdit.findMany({
    where: { id: { in: ids } },
    include: { ...OWN_REQUEST, steps: DECISION_TRAIL },
  });
  return inIdOrder(ids, rows);
}

/**
 * Owner decisions 2026-12-19: renewed credit papers have their own words on every
 * lane, with the papers named. For the one who sent it, a salesman or a Manager,
 * a row opens the paper's own form, which says where it stands. Never "Submitted
 * to your supervisor": the Accountant decides it last, and a Manager's own at once.
 */
const isPaper = (e: Pick<RenewedPaperEdit, 'attachmentChanges'>) => carriesRenewedPaper(e.attachmentChanges);
/** Owner rule 12: which papers each sent-back one among his requests still waits for. */
const papersToSend = (userId: string, sentBack: ReturnedRequest[]) =>
  papersStillToSend(prisma, userId, sentBack.filter(isPaper).map((e) => e.id));
const returnedPaperItem = (e: ReturnedRequest, toSend: Awaited<ReturnType<typeof papersToSend>>) => ({
  id: e.id,
  category: 'Renewed paper — needs correction',
  title: ownTitle(e),
  subtitle: [...stillToSendWords(e, toSend.get(e.id)), whyReturned(e)].join(' · '),
  href: `/customers/${e.customerId}/renew-papers?returned=${e.id}` as WorkHref,
  state: e.state,
  when: e.reviewedAt,
});
const waitingPaperItem = (e: OwnRequest) => ({
  id: e.id,
  category: 'Renewed paper — in approval',
  title: ownTitle(e),
  subtitle: `${papersOf(e)} — waiting for ${paperWaitsFor(e.pendingRole)}`,
  href: `/customers/${e.customerId}/renew-papers` as WorkHref,
  state: e.state,
  when: e.submittedAt,
});
/** For the one who is to decide it: whose request it is, after which papers it renews. */
const fromText = (e: RenewedPaperEdit & { submittedBy: { fullName: string } }) =>
  `${isPaper(e) ? `${papersOf(e)} · ` : ''}From ${e.submittedBy.fullName}`;

export default async function WorkPage() {
  const session = await auth();
  if (!session?.user) redirect('/login');

  const role = session.user.role;
  const userId = session.user.id;

  // Launch fix: a salesman's way to /rejected from here (his phone has no menu entry for it).
  let returnedCount = 0;

  // Per-role queries
  let items: Array<{
    id: string;
    category: string;
    title: string;
    subtitle?: string;
    href: WorkHref;
    state?: string;
    when?: Date | null;
    /** His own sent-back paper: "Nothing to send again" stands beside it. */
    clears?: ClearedPapers;
  }> = [];

  if (role === Role.SALESMAN) {
    // Phase 1 creation flow: a CREATE request (customerId null) is revised on
    // the create form, not the customer profile — route its rows there.
    const editHref = (e: { id: string; process: string; customerId: string | null }): WorkHref =>
      e.process === 'CREATE' ? `/customers/new?edit=${e.id}` : `/customers/${e.customerId}`;
    // Launch fix: a sent-back update opens on the edit form, which shows why and
    // — asked for by ?returned= — has what he sent filled in. A close or
    // reactivation is sent again from the profile, so it still opens there.
    const returnedHref = (e: {
      id: string;
      process: string;
      customerId: string | null;
      target: string;
      isReactivation: boolean;
    }): WorkHref =>
      e.process === 'UPDATE' && e.target === 'CUSTOMER' && !e.isReactivation
        ? `/customers/${e.customerId}/edit?returned=${e.id}`
        : editHref(e);
    // perf audit #11/#39: three independent reads — one parallel wave, not
    // three sequential round trips.
    // Launch fix: only the sent-back requests still waiting on him — one he
    // has sent again is answered (lib/returned-work.ts).
    const [returnedIds, pending, createDrafts] = await Promise.all([
      openReturnedIds(prisma, userId, { take: 50 }),
      prisma.customerEdit.findMany({
        where: { submittedById: userId, state: 'SUBMITTED' },
        include: OWN_REQUEST,
        orderBy: { submittedAt: 'desc' },
        take: 50,
      }),
      prisma.customerEdit.findMany({
        where: { submittedById: userId, state: 'DRAFT', process: 'CREATE' },
        include: OWN_REQUEST,
        orderBy: { updatedAt: 'desc' },
        take: 50,
      }),
    ]);
    const rejected = await returnedRequests(returnedIds);
    const toSend = await papersToSend(userId, rejected);
    returnedCount = rejected.length;
    items = [
      ...rejected.map((e) => ({
        id: e.id,
        category: e.process === 'CREATE' ? 'New customer — needs correction' : 'Needs correction',
        title: ownTitle(e),
        subtitle: whyReturned(e),
        href: returnedHref(e),
        state: e.state,
        when: e.reviewedAt,
        ...(isPaper(e) ? returnedPaperItem(e, toSend) : {}),
      })),
      ...pending.map((e) => ({
        id: e.id,
        // Owner decisions 2026-10-11: at the signed-application step the request
        // waits on HIM — the customer's signed and stamped credit application.
        category:
          e.process === 'CREATE' && e.pendingRole === Role.SALESMAN
            ? 'New customer — signed application needed'
            : e.process === 'CREATE'
              ? 'New customer — in approval'
              : 'Awaiting approval',
        title: ownTitle(e),
        subtitle:
          e.process === 'CREATE' && e.pendingRole === Role.SALESMAN
            ? `Have it signed and stamped, then upload it${e.slaDueAt ? ` · due ${omanDateTime(e.slaDueAt)}` : ''}`
            : e.process === 'CREATE'
              ? `In review — current step: ${e.pendingRole ? stepName(e.pendingRole) : '…'}`
              : // A reactivation is a Manager's decision (services/reactivations.ts).
                e.isReactivation
                ? 'Sent to a Manager'
                : 'Submitted to your supervisor',
        href: editHref(e),
        state: e.state,
        when: e.submittedAt,
        ...(isPaper(e) ? waitingPaperItem(e) : {}),
      })),
      ...createDrafts.map((e) => ({
        id: e.id,
        category: 'New customer — draft',
        title: ownTitle(e),
        subtitle: 'Unfinished create request — tap to continue',
        href: editHref(e),
        state: e.state,
        when: e.updatedAt,
      })),
    ];
  } else if (role === Role.SUPERVISOR) {
    // Step-aware: only requests whose CURRENT step is the Supervisor's.
    // pendingRole NULL = pre-Phase-1 deploy-gap row (single-step Supervisor
    // edit by construction) — treat as SUPERVISOR, same as /approvals.
    const queue = await prisma.customerEdit.findMany({
      where: {
        state: 'SUBMITTED',
        OR: [{ pendingRole: Role.SUPERVISOR }, { pendingRole: null }],
        submittedBy: { supervisorId: userId },
      },
      include: {
        customer: { select: { id: true, legalName: true, nmwcCode: true } },
        customerDraft: { select: { legalName: true } },
        submittedBy: { select: { fullName: true } },
      },
      orderBy: { submittedAt: 'asc' },
      take: 100,
    });
    items = queue.map((e) => ({
      id: e.id,
      category:
        e.process === 'CREATE' ? 'New customer to review' : isPaper(e) ? 'Renewed paper to review' : 'Pending approval',
      title: e.customer?.legalName ?? e.customerDraft?.legalName ?? '—',
      subtitle: fromText(e),
      href: `/approvals/${e.id}`,
      state: e.state,
      when: e.submittedAt,
    }));
    // Owner decisions 2026-10-11: his reports' credit requests at the
    // signed-application step — the Supervisor prints the credit application.
    items.push(...printItems(await creditApplicationsToPrint({ submittedBy: { supervisorId: userId } })));
  } else if (
    role === Role.ACCOUNTANT ||
    role === Role.FINANCE_MANAGER ||
    role === Role.GM ||
    role === Role.SALES_DIRECTOR
  ) {
    // Phase 1 approver queues. Accountant is region-scoped (fail-closed, same
    // managedRegions mechanism as Manager): the requests he may decide, the very
    // ones /approvals lists (lib/accountant-queue.ts, one `where`). FM/GM/SD are
    // org-wide (the Sales Director mirrors the GM, owner decisions 2026-10-11).
    const { loadScope } = await import('@/lib/access');
    const where: Prisma.CustomerEditWhereInput =
      role === Role.ACCOUNTANT
        ? await accountantQueueWhere(prisma, (await loadScope(userId)).managedRegionIds)
        : { state: 'SUBMITTED', pendingRole: role };
    const queue = await prisma.customerEdit.findMany({
      where,
      include: {
        customer: { select: { id: true, legalName: true } },
        customerDraft: { select: { legalName: true, paymentTerms: true } },
        submittedBy: { select: { fullName: true } },
      },
      orderBy: { submittedAt: 'asc' },
      take: 100,
    });
    items = queue.map((e) => ({
      id: e.id,
      category:
        e.process === 'CREATE'
          ? `New ${e.customerDraft?.paymentTerms ?? ''} customer to review`.replace('  ', ' ')
          : isPaper(e)
            ? 'Renewed paper to review'
            : 'Pending approval',
      title: e.customer?.legalName ?? e.customerDraft?.legalName ?? '—',
      subtitle: fromText(e),
      href: `/approvals/${e.id}`,
      state: e.state,
      when: e.submittedAt,
    }));
  } else if (role === Role.MANAGER) {
    // RBAC-05-010: Manager work queue must be region-scoped. Without this,
    // the inbox shows stale approvals from every region globally.
    // Owner decision 3 (2026-10-07): the stale requests he can decide — his
    // /approvals queue (lib/manager-queue.ts, the same `where`), and the
    // reactivations of a branch in his regions, decided on /reactivations. Not
    // a request about another region's branch of a shared customer, nor one
    // waiting at another role's step.
    const { loadScope } = await import('@/lib/access');
    const scope = await loadScope(userId);
    // Owner decisions 2026-12-19: and the renewed papers he sent himself, whatever
    // his regions are now: the ones sent back to him, and the ones still waiting.
    // They are the only requests of his own that wait for anybody (his other
    // changes are written at once).
    const [returnedPapers, waitingPapers] = await Promise.all([
      openReturnedIds(prisma, userId, { papersOnly: true, take: 50 }).then(returnedRequests),
      prisma.customerEdit.findMany({
        where: { submittedById: userId, state: 'SUBMITTED', ...renewedPaperWhere },
        include: OWN_REQUEST,
        orderBy: { submittedAt: 'desc' },
        take: 50,
      }),
    ]);
    const toSend = await papersToSend(userId, returnedPapers);
    const stale =
      scope.managedRegionIds.length === 0
        ? []
        : await prisma.customerEdit.findMany({
            where: {
              submittedAt: { lt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) },
              OR: [
                await managerQueueWhere(prisma, scope.managedRegionIds, SUPERVISOR_STEP_OR),
                { state: 'SUBMITTED', isReactivation: true, branch: { regionId: { in: scope.managedRegionIds } } },
              ],
            },
            include: {
              customer: { select: { id: true, legalName: true } },
              customerDraft: { select: { legalName: true } },
            },
            take: 50,
          });
    items = [
      ...returnedPapers.map((e) => ({
        ...returnedPaperItem(e, toSend),
        clears: {
          userId,
          customerId: e.customerId ?? '',
          papers: toSend.get(e.id) ?? [],
          pages: pagesSentWith(e),
        },
      })),
      ...stale.map((e) => ({
        id: e.id,
        category: 'Stale approval (>3 days)',
        title: e.customer?.legalName ?? e.customerDraft?.legalName ?? '—',
        subtitle: isPaper(e) ? `Renewed paper: ${papersOf(e)}` : undefined,
        href: (e.isReactivation ? '/reactivations' : `/approvals/${e.id}`) as WorkHref,
        state: e.state,
        when: e.submittedAt,
      })),
    ];
    // Owner decisions 2026-10-11: in NMWC the class Manager does the
    // Supervisor's step, so he prints the credit applications of requests from
    // his regions (the draft route's region, as /approvals/[id] scopes them).
    if (scope.managedRegionIds.length > 0) {
      items.push(
        ...printItems(
          await creditApplicationsToPrint({
            branchDrafts: { some: { route: { regionId: { in: scope.managedRegionIds } } } },
          })
        )
      );
    }
    // Last: his own that still wait ask nothing of him. Keyed apart: one he sent
    // as a salesman, before he was a Manager, can stand among the approvals too.
    items.push(...waitingPapers.map((e) => ({ ...waitingPaperItem(e), id: `own-${e.id}` })));
  } else if (role === Role.STEWARD) {
    // RK-3: promote is sliced, so a load can now be left half-finished (tab closed,
    // timeout, network drop) — it sits in PROMOTING with no live lease. That needs
    // the Steward's attention just as much as a FAILED batch, and without this it
    // would be invisible here: promote no longer writes FAILED at all.
    //
    // Item 20: a batch is listed while it has a held-back or rejected row that is
    // neither fixed nor accepted as excluded, and while rows fixed in the app are
    // waiting to be promoted. It used to be listed while its UPLOAD-TIME
    // quarantine count was above zero — for ever, since nothing could lower it —
    // and never for rejections alone, so a batch that lost 1,833 customers at
    // promote was not on this page at all.
    const failed = await prisma.importBatch.findMany({
      where: {
        OR: [
          { status: 'FAILED' },
          { status: 'PROMOTING', promoteLeaseUntil: null },
          { status: 'PROMOTING', promoteLeaseUntil: { lt: new Date() } },
          ...WORK_BATCH_ROWS,
        ],
      },
      orderBy: { uploadedAt: 'desc' },
      take: 30,
      include: { _count: { select: { rows: { where: OPEN_PROBLEM_ROW } } } },
    });
    // Finding 6 (adversarial review): too old only for a STAGED batch, asked as
    // the promote asks it; read only for the few batches past the age.
    const tooOld = new Set<string>();
    for (const b of failed) {
      if (
        (b.status === 'PROMOTING' || b.status === 'FAILED' || b.status === 'READY') &&
        stagedBatchExpired(b.uploadedAt) &&
        stagedLoadExpired(b.uploadedAt, await batchLoadHistory(prisma, b))
      ) {
        tooOld.add(b.id);
      }
    }
    items = failed.map((b) => ({
      id: b.id,
      category:
        b.status === 'PROMOTING' || b.status === 'FAILED'
          ? 'Import to resume'
          : b._count.rows > 0
            ? 'Import to review'
            : 'Import to promote',
      title: b.filename,
      subtitle:
        // Code review 2026-11-10, finding 6: too old to load; the batch page offers Discard.
        tooOld.has(b.id)
          ? `Uploaded ${batchAgeText(b.uploadedAt)}: too old to promote — upload the sheet again, and discard this batch on its page`
          : b.status === 'PROMOTING' || b.status === 'FAILED'
          ? `Promote interrupted — ${b.promotedRows} of ${b.totalRows} rows loaded`
          : b._count.rows > 0
            ? `${b._count.rows.toLocaleString('en-US')} row${b._count.rows === 1 ? '' : 's'} held back or rejected, not yet fixed or excluded`
            : 'Rows fixed in the app are waiting to be promoted',
      href: `/import/${b.id}`,
      when: b.uploadedAt,
    }));
    // The daily Temix import (stage 5): a load left half-finished (the tab was
    // closed, the pilot rule stopped it, an error released it) sits APPLYING or
    // FINALIZING with no live lease. It is listed until it is resumed to the end.
    // While the pilot rule holds, Resume would only stop again: the item says
    // it waits for the Accountant instead (review 2026-11-15, finding 3).
    const stalledDaily = await prisma.temixDailyFile.findMany({
      where: stalledDailyLoadWhere(new Date()),
      orderBy: { loadDay: 'asc' },
      take: 5,
      select: { id: true, filename: true, loadDay: true, totalRows: true, applyStartedAt: true, _count: { select: { rows: { where: { outcome: 'PENDING' } } } } },
    });
    const pilotWaiting = stalledDaily.length > 0 ? (await loadPilotWaiting(prisma)).length : 0;
    items.push(
      ...stalledDaily.map((f) => ({
        id: `temix-daily-${f.id}`,
        ...stalledDailyLoadItem({ totalRows: f.totalRows, pendingRows: f._count.rows }, pilotWaiting),
        title: f.filename,
        href: `/temix-daily/${f.id}` as WorkHref,
        when: f.applyStartedAt,
      }))
    );
  }

  return (
    <main>
      <DrawAgain />
      <PageHeader title="Work items" subtitle="Things that need your attention" />
      <div className="p-4 sm:p-6">
        {returnedCount > 0 && (
          <Link
            href="/rejected"
            className="mb-3 inline-flex min-h-11 items-center text-sm font-medium text-brand-700 hover:underline"
          >
            Sent back to you ({returnedCount}) — see why
          </Link>
        )}
        {items.length === 0 ? (
          <EmptyState title="All clear" description="Nothing is waiting on you right now." />
        ) : (
          // grid-cols-1: one column no wider than the phone. An auto column took
          // the width of a whole title, which `truncate` keeps on one line.
          <ul className="grid grid-cols-1 gap-3">
            {items.map((it) => (
              <li key={it.id}>
                <Link
                  href={it.href}
                  className="block rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200 hover:shadow-md"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium uppercase tracking-wide text-brand-700">
                        {it.category}
                      </p>
                      <h3 className="truncate text-sm font-semibold text-slate-900">{it.title}</h3>
                      {it.subtitle && <p className="text-xs text-slate-600">{it.subtitle}</p>}
                    </div>
                    <div className="text-right text-xs text-slate-500">
                      {it.state && <StatusBadge status={it.state} className="mb-1" />}
                      {it.when && <div>{omanDate(it.when)}</div>}
                    </div>
                  </div>
                </Link>
                {/* A Manager has no Needs correction page, and the customer may have
                    left his regions since: without this he could never clear it. */}
                {it.clears && (
                  <div className="mt-2">
                    <ClearReturned editId={it.id} paper={it.clears} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
