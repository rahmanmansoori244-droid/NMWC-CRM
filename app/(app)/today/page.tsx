import type { Route } from 'next';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { Search, UserPlus } from 'lucide-react';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { DrawAgain } from '@/components/nmwc/DrawAgain';
import { PageHeader } from '@/components/nmwc/PageHeader';
import { CustomerCard } from '@/components/nmwc/CustomerCard';
import { EmptyState } from '@/components/nmwc/EmptyState';
import { Role, type Prisma } from '@prisma/client';
import { omanDayOfWeek, omanLongDate, omanShortDate } from '@/lib/tz';
import { countOpenReturned } from '@/lib/returned-work';
import { DEVICE_DRAFT_MAX_AGE_DAYS } from '@/lib/device-drafts';
import { ROUTE_INACTIVE_MESSAGE } from '@/lib/errors';
import { planOfOwnRoute } from '@/lib/route-plan-db';

export const metadata = { title: 'Today · NMWC' };

// P3.3: cache the rendered output for 30s. /today is a salesman's daily
// route view — the visit list comes from `dayOfVisit` which only changes
// when a salesman or supervisor edits a branch, or from RoutePro's plan, which
// changes once a morning (lib/route-plan-db.ts). 30s of staleness is fine
// (and the salesman would refresh anyway when they open the app at the
// next stop). We don't cache /approvals, /audit, /reactivations because
// those need live data.
// SCALE: no page-level revalidate. These pages are region-scoped per viewer,
// so a shared 30-second cache entry would either be scoped to nobody or serve
// one manager the counts of another. They are dynamic and stay dynamic.

const PAGE_SIZE = 200;

// The one scope every list and count on this page reads: the salesman's own
// route, live branches of live customers. The no-day view differs from Today
// only in the visit day, so it cannot drift onto another route or onto archived
// rows. `customer.deletedAt` matters because a branch of an archived customer
// opens a profile that is not found (/customers/[id] reads `deletedAt: null`).
// N03 once put such a branch on Today; the import was fixed, and this keeps
// any other path from doing it again.
function routeBranchWhere(routeId: string) {
  return { routeId, deletedAt: null, customer: { deletedAt: null } } satisfies Prisma.BranchWhereInput;
}

export default async function TodayPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string | string[]; view?: string | string[] }>;
}) {
  const session = await auth();
  if (!session?.user) redirect('/login');
  if (session.user.role !== Role.SALESMAN) redirect('/home');

  // Find owned route. perf audit #15: the personal edit counts key off the
  // session id directly — fetch them in the SAME wave as `me` instead of a
  // third sequential round trip after the branch list.
  const [me, plan, pending, rejected, signedForms] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: session.user.id },
      select: {
        id: true,
        fullName: true,
        ownedRouteId: true,
        ownedRoute: { select: { isActive: true } },
      },
    }),
    planOfOwnRoute(session.user.id),
    prisma.customerEdit.count({ where: { submittedById: session.user.id, state: 'SUBMITTED' } }),
    // Launch fix: a sent-back update he has since sent again no longer waits
    // on him (lib/returned-work.ts) — counting every sent-back row kept the
    // tile red for good.
    countOpenReturned(prisma, session.user.id),
    // Owner decisions 2026-10-11: his credit requests waiting for the customer's
    // signed application (pendingRole SALESMAN is held at that step only).
    prisma.customerEdit.count({
      where: { submittedById: session.user.id, state: 'SUBMITTED', pendingRole: Role.SALESMAN },
    }),
  ]);
  if (!me.ownedRouteId) {
    return (
      <main className="p-6">
        <PageHeader title={`Welcome, ${me.fullName}`} subtitle="No route assigned yet." />
        <div className="p-6">
          <EmptyState
            title="No route assigned"
            description="Ask a Manager to assign you to a route. You'll see your customers here once that's done."
          />
        </div>
      </main>
    );
  }

  // PROD-004: compute Oman-local day-of-week. Vercel runs in UTC; without this
  // the server returned yesterday's customer list between Oman 00:00 and 04:00.
  const today = omanDayOfWeek();

  // Go-live: a branch with no journey-plan day never matches `today`, so it
  // never appeared here, and /customers cannot ask for "no visit day". The
  // no-day view lists exactly those, paged and ordered like Today, so the
  // salesman can open each one and set its day from the enrichment form.
  const sp = await searchParams;
  const noDay = sp?.view === 'no-day';
  const route = routeBranchWhere(me.ownedRouteId);
  // Owner decision 2026-12-26: RoutePro is the master of the visit day. When its
  // plan has his route, the two lists are the shops the plan sends him to today
  // and those it has no day for. A shop that RoutePro has parked as closed is on
  // neither; the no-day view says how many there are. Else, and while Qareen is
  // not connected, the lists come from the CRM's own day, as before.
  const scheduledWhere: Prisma.BranchWhereInput = plan
    ? { ...route, plan: { is: { routeId: me.ownedRouteId, days: { has: today } } } }
    : { ...route, dayOfVisit: today };
  const undatedWhere: Prisma.BranchWhereInput = plan
    ? { ...route, plan: { isNot: { routeId: me.ownedRouteId } } }
    : { ...route, dayOfVisit: null };
  const [scheduled, undated, total, parked] = await Promise.all([
    prisma.branch.count({ where: scheduledWhere }),
    prisma.branch.count({ where: undatedWhere }),
    prisma.branch.count({ where: route }),
    plan && noDay
      ? prisma.branch.count({
          where: { ...route, plan: { is: { routeId: me.ownedRouteId, parked: true } } },
        })
      : 0,
  ]);
  const listed = noDay ? undated : scheduled;
  // RoutePro's plan has no Friday. A list that is empty on any other day is empty
  // because nothing on his route is planned for it.
  const planFriday = plan !== null && today === 'FRI';
  const whyNone = planFriday
    ? "Today is Friday, and RoutePro's plan has no visits on a Friday."
    : plan
      ? "RoutePro's plan has no visit on your route today."
      : `No branches on your route are flagged for ${today}.`;
  const rawPage = sp?.page;
  const requestedPage = typeof rawPage === 'string' && /^[1-9]\d*$/.test(rawPage)
    ? Number(rawPage)
    : 1;
  const pages = Math.max(1, Math.ceil(listed / PAGE_SIZE));
  const page = Math.min(Number.isSafeInteger(requestedPage) ? requestedPage : 1, pages);
  const pageHref = (p: number): Route =>
    noDay ? `/today?view=no-day&page=${p}` : `/today?page=${p}`;
  const branches = await prisma.branch.findMany({
      where: noDay ? undatedWhere : scheduledWhere,
      take: PAGE_SIZE,
      skip: (page - 1) * PAGE_SIZE,
      include: {
        customer: {
          select: {
            id: true,
            nmwcCode: true,
            legalName: true,
            paymentTerms: true,
            status: true,
            completenessScore: true,
            primaryPhone: true,
          },
        },
      },
      // Branch names can repeat; the id keeps page boundaries deterministic.
      orderBy: [{ branchName: 'asc' }, { id: 'asc' }],
    });

  return (
    <main>
      {/* One for each list: the page under it stays when only the list changes. */}
      <DrawAgain key={pageHref(page)} />
      <PageHeader
        title={`Good day, ${me.fullName?.split(' ')[0] ?? 'there'}`}
        // The Oman day, as the visit list below reads it (omanDayOfWeek): the
        // server's clock is UTC, and printed yesterday's date until 04:00.
        subtitle={omanLongDate()}
        actions={
          // Owner decision 2026-09-25: a salesman on a phone had no way to start
          // a new customer. The only link to a blank form was in the sidebar,
          // which is hidden below the md breakpoint, and the bottom bar has none.
          // On a switched-off route it is shown switched off too: live above
          // the notice below, it said he could register one (launch review).
          me.ownedRoute?.isActive === false ? (
            <button
              type="button"
              disabled
              className="inline-flex min-h-11 cursor-not-allowed items-center gap-1.5 rounded-md bg-slate-200 px-4 text-base font-semibold text-slate-500"
            >
              <UserPlus className="h-4 w-4" aria-hidden />
              New customer
            </button>
          ) : (
            <Link
              href="/customers/new"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-brand-600 px-4 text-base font-semibold text-white hover:bg-brand-700"
            >
              <UserPlus className="h-4 w-4" aria-hidden />
              New customer
            </Link>
          )
        }
      />

      {/* Launch fix (P2): a route switched off mid-week still lists its visits,
          but nothing he sends on it is accepted (services/creates.ts, edits.ts,
          paper-renewals.ts, reactivations.ts, photos.ts): say so before he works a
          shop. The refusals say the first sentence too. */}
      {me.ownedRoute?.isActive === false && (
        <div className="mx-4 mt-4 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200 sm:mx-6">
          {ROUTE_INACTIVE_MESSAGE} Until it is active again, you cannot submit an enrichment, add or
          remove photos, send a renewed credit paper, mark a shop closed, request a reactivation or
          register a new customer. An enrichment you start stays saved on this phone for{' '}
          {DEVICE_DRAFT_MAX_AGE_DAYS} days.
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 px-4 pt-4 sm:gap-3 sm:px-6">
        {/* It counts branches: /customers counts customers, and one customer
            can have several branches on the route. */}
        <Stat label="Route branches" value={total} />
        <Stat label="Pending approval" value={pending} tone={pending > 0 ? 'amber' : undefined} />
        {/* Launch fix: the way to /rejected on a phone — the bottom bar has no
            entry for it and a salesman gets no drawer. */}
        <Stat
          label="Needs correction"
          value={rejected}
          tone={rejected > 0 ? 'red' : undefined}
          href="/rejected"
        />
      </div>

      {signedForms > 0 && (
        // Owner decisions 2026-10-11: work only he can do, with a due time — it
        // is on Work, one tap away, in red like Needs correction.
        <div className="px-4 pt-2 sm:px-6">
          <Link
            href="/work"
            className="flex min-h-11 items-center justify-between gap-3 rounded-lg bg-red-50 px-3 py-2.5 text-sm font-semibold text-red-700 ring-1 ring-inset ring-red-200 hover:ring-2"
          >
            <span>
              {signedForms === 1
                ? '1 signed credit application to upload'
                : `${signedForms} signed credit applications to upload`}
            </span>
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      )}

      <section className="px-4 py-4 sm:px-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-700">
            {noDay ? <>Branches with no visit day ({undated})</> : <>Today&apos;s visits ({scheduled})</>}
          </h2>
          {/* Go-live: only ~1 in 3 branches carries a journey-plan day, so the
              scheduled list is NOT the salesman's whole route. Keep the full,
              searchable list one tap away from the landing page. It carries no
              number: /customers counts customers, and every list and route
              count on this page counts branches. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {noDay ? (
              <Link href="/today" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 hover:underline">
                Today&apos;s visits ({scheduled})
              </Link>
            ) : (
              <Link href="/today?view=no-day" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 hover:underline">
                Branches with no visit day ({undated})
              </Link>
            )}
            <Link
              href="/customers"
              className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-brand-700 hover:underline"
            >
              <Search className="h-3.5 w-3.5" />
              All my customers
            </Link>
          </div>
        </div>
        {plan && (
          <p className="mb-3 text-sm text-slate-600">
            Visit days from RoutePro{plan.planDate && `, plan of ${omanShortDate(plan.planDate)}`}.
            {/* The day he sets in the CRM would change nothing on this page. */}
            {noDay && undated > 0 && (
              <>
                {' '}
                It has no visit day for these branches: tell your supervisor which day you visit
                them.
              </>
            )}
          </p>
        )}
        {parked > 0 && (
          <p className="mb-3 text-sm text-slate-600">
            {parked === 1
              ? 'RoutePro has 1 more branch of your route parked as closed. It has no visit day and is not listed here. If it is open, tell your supervisor.'
              : `RoutePro has ${parked} more branches of your route parked as closed. They have no visit day and are not listed here. If one of them is open, tell your supervisor.`}
          </p>
        )}
        {/* The day is set through the enrichment form, which waits for
            approval: say so, or a submitted branch staying here reads as lost. */}
        {!plan && noDay && undated > 0 && (
          <p className="mb-3 text-sm text-slate-600">
            When you next enrich the shop (open it, tap Enrich), set the branch&apos;s Day of visit. It leaves this list once the change is approved.
          </p>
        )}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
          <p>Showing {branches.length} of {listed} {noDay ? 'branches' : 'visits'} · Page {page} of {pages}</p>
          {pages > 1 && (
            <nav aria-label={noDay ? 'Branch pages' : 'Visit pages'} className="flex gap-3">
              {page > 1 && (
                <Link href={pageHref(page - 1)} className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
                  Previous
                </Link>
              )}
              {page < pages && (
                <Link href={pageHref(page + 1)} className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
                  Next
                </Link>
              )}
            </nav>
          )}
        </div>
        {branches.length === 0 && noDay ? (
          <EmptyState
            title={`Every branch has a visit day${parked > 0 ? ' or is parked' : ''}`}
            description={
              plan
                ? `RoutePro's plan has a visit day for every branch on your route${parked > 0 ? ' that is not parked' : ''}.`
                : 'No branch on your route is missing its visit day.'
            }
          />
        ) : branches.length === 0 ? (
          <EmptyState
            title={planFriday ? 'No visits today' : 'No customers scheduled today'}
            description={`${whyNone} Open your full customer list to find any customer on your route.`}
            action={
              <Link
                href="/customers"
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-4 py-2.5 text-base font-semibold text-white hover:bg-brand-700"
              >
                <Search className="h-4 w-4" />
                All my customers
              </Link>
            }
          />
        ) : (
          // grid-cols-1: one column no wider than the phone. An auto column took
          // the width of a card's whole name, which `truncate` keeps on one line.
          <div className="grid grid-cols-1 gap-3">
            {branches.map((b) => (
              <CustomerCard
                key={b.id}
                customer={b.customer}
                // This card IS this branch's visit: Directions go to this branch.
                primaryBranch={{ branchName: b.branchName, address: b.address, gpsLat: b.gpsLat, gpsLng: b.gpsLng }}
                href={`/customers/${b.customer.id}`}
              />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

function Stat({
  label,
  value,
  tone,
  href,
}: {
  label: string;
  value: number;
  tone?: 'red' | 'amber';
  href?: Route;
}) {
  const toneClass =
    tone === 'red'
      ? 'text-red-700 ring-red-200 bg-red-50'
      : tone === 'amber'
        ? 'text-amber-700 ring-amber-200 bg-amber-50'
        : 'text-slate-900 ring-slate-200 bg-white';
  const body = (
    <>
      <div className="text-xl font-bold">{value}</div>
      <div className="text-xs font-medium text-slate-600">{label}</div>
    </>
  );
  const box = `rounded-lg ring-1 ring-inset ${toneClass} px-3 py-2.5 text-center`;
  return href ? (
    <Link href={href} className={`block ${box} hover:ring-2`}>
      {body}
    </Link>
  ) : (
    <div className={box}>{body}</div>
  );
}
