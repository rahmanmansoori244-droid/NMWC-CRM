import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { omanDateTime } from '@/lib/tz';
import { Role, type Prisma } from '@prisma/client';
import { loadScope, canSeeCustomer, filterBranchesByScope } from '@/lib/access';
import { renewedPaperStepName } from '@/lib/approval-chains';
import { PageHeader } from '@/components/nmwc/PageHeader';
import { CompletenessRing } from '@/components/nmwc/CompletenessRing';
import { BRANCH_MAX_SCORE } from '@/lib/completeness';
import { StatusBadge } from '@/components/nmwc/StatusBadge';
import { PaymentTermsPill } from '@/components/nmwc/PaymentTermsPill';
import { BranchStatusActions } from '@/components/nmwc/BranchStatusActions';
import { LocationLinks, PhoneLink } from '@/components/nmwc/ContactLinks';
import { activityLine } from './activity';
import { inIdOrder, openReturnedIds, papersStillToSend } from '@/lib/returned-work';
import { DECISION_TRAIL, sentBackTrail, type SendBack } from '@/lib/request-reasons';
import { atStepText } from '@/components/nmwc/SendBackTrail';
import { omanWhen } from '@/lib/submission';
import { ArchiveCustomerButton } from './ArchiveCustomerButton';
import { stillToSendWords } from './renew-papers/words';
import { ROUTE_INACTIVE_MESSAGE } from '@/lib/errors';
import { canPrint } from '@/lib/print';
import { survivorOf } from '@/lib/merged-customers';
import { canSeeCustomerHistory } from '@/lib/permissions';
import { photoModeFor, profilePhotoCount, type PhotoMode } from '@/lib/photo-pacing';
import { RoutePhoto } from '@/components/nmwc/RoutePhoto';
import { PhotoQueueStatus } from '@/components/nmwc/PhotoQueueStatus';
import { MapPin, Phone, Mail, User as UserIcon, Camera, Calendar, Image as ImageIcon, Pencil, Printer, History as HistoryIcon } from 'lucide-react';

export const metadata = { title: 'Customer · NMWC' };

/** Who sent a request back, when and why (lib/request-reasons.ts). */
const WHY_SENT_BACK = {
  cycle: true,
  decisionReason: true,
  reviewedAt: true,
  reviewedBy: { select: { fullName: true } },
  // Finding 18: who, at which step and why, from the decision row.
  steps: DECISION_TRAIL,
} as const satisfies Prisma.CustomerEditSelect;

export default async function CustomerProfilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect('/login');
  const { id } = await params;

  const customer = await prisma.customer.findFirst({
    where: { id, deletedAt: null },
    include: {
      channel: true,
      subChannel: true,
      crPhoto: true,
      branches: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        include: {
          region: true,
          route: true,
          shopPhoto: true,
          signboardPhoto: true,
        },
      },
      edits: {
        // Launch fix: a draft was never sent — and each Save draft by anyone
        // used to be listed here, timed "draft".
        where: { state: { not: 'DRAFT' } },
        orderBy: { createdAt: 'desc' },
        take: 5,
        include: {
          submittedBy: { select: { fullName: true, username: true } },
          reviewedBy: { select: { fullName: true, username: true } },
        },
      },
    },
  });
  // QA-001 fix — scope check before exposing the customer to the caller.
  const scope = await loadScope(session.user.id);
  const sessionUser = {
    id: session.user.id,
    role: session.user.role,
    username: session.user.username,
  };

  if (!customer) {
    // Gap 8 (lossless paths): the old page of a customer merged away says where
    // it went, when the viewer can see the customer it was merged into.
    const survivor = await survivorOf(prisma, id);
    const reachable = survivor
      ? await prisma.customer.findFirst({
          where: { id: survivor.id, deletedAt: null },
          select: { branches: { where: { deletedAt: null }, select: { routeId: true, regionId: true, deletedAt: true } } },
        })
      : null;
    if (!survivor || !reachable || !canSeeCustomer(sessionUser, reachable, scope)) notFound();
    const merged = await prisma.customer.findUnique({ where: { id }, select: { nmwcCode: true } });
    return (
      <main>
        <PageHeader title="Customer merged" subtitle={merged?.nmwcCode ?? undefined} />
        <section className="px-4 py-4 sm:px-6">
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {merged?.nmwcCode ?? 'This customer'} was merged into{' '}
            <Link href={`/customers/${survivor.id}`} className="font-medium underline">
              {survivor.nmwcCode} — {survivor.legalName}
            </Link>
            . Its shops, documents and requests are there now.
            {session.user.role === Role.STEWARD && (
              <>
                {' '}
                <Link
                  href={`/audit?action=MERGE&q=${encodeURIComponent(survivor.id)}`}
                  className="underline"
                >
                  See the merge in the audit log
                </Link>
                .
              </>
            )}
            {canSeeCustomerHistory(session.user.role) && (
              <>
                {' '}
                <Link href={`/customers/${id}/history`} className="underline">
                  See its history
                </Link>
                .
              </>
            )}
          </p>
        </section>
      </main>
    );
  }
  // Convert "out of scope" into a clean 404 to avoid leaking ID validity.
  if (!canSeeCustomer(sessionUser, customer, scope)) notFound();

  // RBAC-05-001 (Critical): a multi-branch customer (Lulu, Carrefour, fuel
  // chains) can have branches in regions the caller has no scope over.
  // Filter the branches array down to the in-scope subset BEFORE rendering
  // so a Salesman on Route MCT-01 doesn't see Dhofar branches' addresses,
  // GPS, photos. The customer is already known to be visible (one branch
  // matches), but other branches may not be.
  customer.branches = filterBranchesByScope(sessionUser, customer.branches, scope);

  // The roles that can submit an edit, attach a photo and (owner decision
  // 2026-09-27) remove one. Supervisors approve; Accountant, Finance Manager and
  // GM approve credit — the form offered them nothing they could save.
  const canEdit =
    session.user.role === Role.SALESMAN ||
    session.user.role === Role.STEWARD ||
    session.user.role === Role.MANAGER;

  // Owner decisions 2026-12-19: the route's salesman or a Manager of the region
  // sends renewed credit papers, of a customer on credit only. The scope is the one
  // checked above; the form checks it all again (./renew-papers).
  const sendsPapers = session.user.role === Role.SALESMAN || session.user.role === Role.MANAGER;

  // Launch fix: his update of this customer that was sent back and still waits
  // on him. His "Correction" notification opens this page, which said nothing
  // of why; the reason and the way to fix it are on the edit form.
  const sentBackUpdate = async () => {
    const [editId] = await openReturnedIds(prisma, session.user.id, { customerId: customer.id, updatesOnly: true, take: 1 });
    const edit = editId
      ? await prisma.customerEdit.findUnique({ where: { id: editId }, select: WHY_SENT_BACK })
      : null;
    return editId && edit ? { editId, sentBack: sentBackTrail(edit, edit.steps).latest } : null;
  };
  // His renewed papers that were sent back, a Manager's own too, are told the same
  // way and are fixed on their own form. Every one that waits: each waits until its
  // own papers are sent again (owner rule 12), and says which.
  const sentBackPapers = async () => {
    const ids = await openReturnedIds(prisma, session.user.id, { customerId: customer.id, papersOnly: true });
    if (ids.length === 0) return [];
    const [edits, toSend] = await Promise.all([
      prisma.customerEdit.findMany({
        where: { id: { in: ids } },
        select: {
          ...WHY_SENT_BACK,
          id: true,
          process: true,
          target: true,
          branchId: true,
          isReactivation: true,
          fieldChanges: true,
          attachmentChanges: true,
        },
      }),
      papersStillToSend(prisma, session.user.id, ids),
    ]);
    return inIdOrder(ids, edits).map((edit) => ({
      editId: edit.id,
      sentBack: sentBackTrail(edit, edit.steps, renewedPaperStepName).latest,
      toSend: stillToSendWords(edit, toSend.get(edit.id)),
    }));
  };
  const [returnedUpdate, returnedPapers] = await Promise.all([
    session.user.role === Role.SALESMAN ? sentBackUpdate() : null,
    sendsPapers ? sentBackPapers() : [],
  ]);

  // Large-customer photos (lib/photo-pacing.ts): more than 40 photos on the
  // page load through the tab's paced queue; 40 or fewer render as before.
  const photoMode = photoModeFor(profilePhotoCount(customer));

  return (
    <main>
      <PageHeader
        title={customer.legalName}
        subtitle={customer.nmwcCode}
        actions={
          // Wraps: a manager's five controls are 357px, wider than a 360px phone less its gutter.
          <div className="flex flex-wrap items-center gap-2">
            <PaymentTermsPill terms={customer.paymentTerms} />
            <StatusBadge status={customer.status} />
            <CompletenessRing value={customer.completenessScore} size={48} />
            {canEdit && (
              <Link
                href={`/customers/${customer.id}/edit`}
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-4 py-2.5 text-base font-semibold text-white hover:bg-brand-700"
              >
                <Pencil className="h-4 w-4" />
                Enrich
              </Link>
            )}
            {/* C8 archive (soft-delete + Temix deactivation queue): Steward
                org-wide; Manager region-scoped — the action re-checks scope
                fail-closed. */}
            {(session.user.role === Role.STEWARD || session.user.role === Role.MANAGER) && (
              <ArchiveCustomerButton customerId={customer.id} legalName={customer.legalName} />
            )}
            {/* Owner decisions 2026-10-11 (part C): the final customer form, for
                every role but the salesman, with the branches this page shows. A
                tab of its own; the print itself is recorded there. */}
            {canPrint(session.user.role) && (
              <a
                href={`/print/customer/${customer.id}`}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-base font-medium text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4" />
                Print customer form
              </a>
            )}
            {/* The customer's dated history: routes, terms, every change
                (docs/HISTORY.md §11). The Data Steward only, a default for the
                owner to confirm (lib/permissions.ts canSeeCustomerHistory). */}
            {canSeeCustomerHistory(session.user.role) && (
              <Link
                href={`/customers/${customer.id}/history`}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-base font-medium text-slate-700 hover:bg-slate-50"
              >
                <HistoryIcon className="h-4 w-4" />
                History
              </Link>
            )}
          </div>
        }
      />

      {returnedUpdate && (
        <SentBackBanner what="Your changes were" sentBack={returnedUpdate.sentBack}>
          <Link
            href={`/customers/${customer.id}/edit?returned=${returnedUpdate.editId}`}
            className="mt-1 inline-flex min-h-11 items-center font-medium underline underline-offset-2"
          >
            Open the form to fix it
          </Link>
        </SentBackBanner>
      )}
      {returnedPapers.map((paper) => (
        <SentBackBanner key={paper.editId} what="Your renewed paper was" sentBack={paper.sentBack}>
          <p className="mt-1">{paper.toSend.join('. ')}.</p>
          <Link
            href={`/customers/${customer.id}/renew-papers?returned=${paper.editId}`}
            className="mt-1 inline-flex min-h-11 items-center font-medium underline underline-offset-2"
          >
            Open the form to fix it
          </Link>
        </SentBackBanner>
      ))}

      <div className="grid gap-4 p-4 sm:p-6 lg:grid-cols-2">
        <Section title="Identity">
          <Row label="Legal name" value={customer.legalName} />
          <Row label="NMWC code" value={customer.nmwcCode} mono />
          {/* Owner request 2026-10-10: a customer made in the CRM gets a Temix
              code from the Accountant at its last approval, unlike its NMWC code,
              and only the salesman's "New customer approved" alert named it.
              Shown to everyone who can open the page — no new exposure: a
              migrated customer's NMWC code already IS its Temix code (shown here
              too). None on record is said in words, but not "Not in Temix": the
              seeded customers are in Temix under their NMWC code, with no Temix
              code recorded. */}
          <Row
            label="Temix code"
            value={customer.temixCode || <span className="text-slate-500">None recorded yet</span>}
            mono={!!customer.temixCode}
          />
          <Row label="Payment terms" value={customer.paymentTerms} />
          {/* The way to the form and nothing about the papers: showing them, or
              their dates, here is not decided. */}
          {sendsPapers && customer.paymentTerms === 'CREDIT' && (
            <Row
              label="Credit papers"
              value={
                <Link
                  href={`/customers/${customer.id}/renew-papers`}
                  // 44px to tap, in a row no taller than its neighbours.
                  className="-my-2.5 inline-flex min-h-11 items-center font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800"
                >
                  Renew credit papers
                </Link>
              }
            />
          )}
          <Row label="CR number" value={customer.crNumber ?? '—'} mono />
          <Row label="Notes" value={customer.notes ?? '—'} />
          <PhotoRow label="CR document" photo={customer.crPhoto} mode={photoMode} />
        </Section>

        <Section title="Channel & Contact">
          <Row label="Channel" value={customer.channel?.label ?? '—'} />
          <Row label="Sub-channel" value={customer.subChannel?.label ?? '—'} />
          <Row
            label="Primary phone"
            value={customer.primaryPhone ? <PhoneLink phone={customer.primaryPhone} /> : '—'}
            icon={<Phone className="h-4 w-4 text-slate-400" />}
          />
          <Row
            label="Alt phone"
            value={customer.altPhone ? <PhoneLink phone={customer.altPhone} /> : '—'}
          />
          {/* Owner decisions 2026-10-11: captured for credit customers only, so a
              cash customer reads "—". */}
          <Row
            label="E-mail"
            value={customer.email ?? '—'}
            icon={<Mail className="h-4 w-4 text-slate-400" />}
          />
          <Row
            label="Contact"
            value={
              customer.contactPerson
                ? `${customer.contactPerson}${customer.contactRole ? ` (${customer.contactRole})` : ''}`
                : '—'
            }
            icon={<UserIcon className="h-4 w-4 text-slate-400" />}
          />
        </Section>

        {/* Says nothing unless photos are paced or did not load; Try again is here, never inside a photo's link. */}
        <PhotoQueueStatus />

        <Section title={`Branches (${customer.branches.length})`} className="lg:col-span-2">
          <div className="grid gap-3 md:grid-cols-2">
            {customer.branches.map((b) => (
              <article
                key={b.id}
                className="rounded-md border border-slate-200 bg-slate-50 p-4 text-base"
              >
                <header className="mb-2 flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-slate-900">{b.branchName}</h3>
                    <p className="text-sm text-slate-500">
                      {b.branchCode} · {b.region.name} · {b.route.name}
                    </p>
                  </div>
                  <CompletenessRing value={b.completenessScore} max={BRANCH_MAX_SCORE} size={36} />
                </header>
                <Row
                  label="Address"
                  value={b.address}
                  icon={<MapPin className="h-4 w-4 text-slate-400" />}
                />
                {b.gpsLat != null && b.gpsLng != null && (
                  <>
                    <Row label="GPS" value={`${b.gpsLat.toFixed(5)}, ${b.gpsLng.toFixed(5)}`} mono />
                    {/* Its own line, not inside the Row's value: from md the branch
                        cards are two-up beside the sidebar, which leaves the value
                        column about 60px at 768, and the two 44px chips spilled out
                        of the card and under its neighbour (item 40). */}
                    <div className="my-1">
                      <LocationLinks lat={b.gpsLat} lng={b.gpsLng} />
                    </div>
                  </>
                )}
                <Row
                  label="Day of visit"
                  value={b.dayOfVisit ?? '—'}
                  icon={<Calendar className="h-4 w-4 text-slate-400" />}
                />
                <Row label="Hours" value={b.openingHours ?? '—'} />
                <Row label="Delivery window" value={b.deliveryWindow ?? '—'} />
                <Row
                  label="Equipment"
                  value={`${b.coolersCount} coolers · ${b.standsCount} stands · ${b.emptyBottlesCount} empties`}
                />
                <div className="mt-3 flex gap-2">
                  <PhotoTile label="Shop" photo={b.shopPhoto} mode={photoMode} />
                  <PhotoTile label="Signboard" photo={b.signboardPhoto} mode={photoMode} />
                </div>
                <div className="mt-3 flex items-center justify-between gap-2">
                  <StatusBadge status={b.status} />
                  {/* QA-008/009 — branch-level close/reactivation buttons (Salesman only).
                      His branches are on his own route; switched off, it takes
                      no close or reactivation (services/reactivations.ts). */}
                  {session.user.role === Role.SALESMAN && (
                    <BranchStatusActions
                      branchId={b.id}
                      status={b.status}
                      blocked={b.route.isActive === false ? ROUTE_INACTIVE_MESSAGE : undefined}
                    />
                  )}
                </div>
                {canSeeCustomerHistory(session.user.role) && (
                  <Link
                    href={`/customers/${customer.id}/history?shop=${b.id}`}
                    aria-label={`Shop history: ${b.branchCode}`}
                    className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-brand-700 underline underline-offset-2"
                  >
                    Shop history
                  </Link>
                )}
              </article>
            ))}
          </div>
        </Section>

        {customer.edits.length > 0 && (
          <Section title="Recent activity" className="lg:col-span-2">
            <ul className="divide-y divide-slate-200 text-base">
              {customer.edits.map((e) => (
                <li key={e.id} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900">{activityLine(e)}</div>
                    <div className="text-sm text-slate-500">
                      {e.submittedAt ? omanDateTime(e.submittedAt) : 'draft'}
                    </div>
                  </div>
                  <StatusBadge status={e.state} />
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>
    </main>
  );
}

/** Why a request of his came back, and the way to the form that sends it again. */
function SentBackBanner({
  what,
  sentBack,
  children,
}: {
  what: string;
  sentBack: SendBack;
  children: React.ReactNode;
}) {
  return (
    <div className="mx-4 mt-4 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200 [overflow-wrap:anywhere] sm:mx-6">
      <p>
        <strong className="font-semibold">
          {what} sent back
          {sentBack.by ? ` by ${sentBack.by}` : ''}
          {sentBack.at ? `, ${omanWhen(sentBack.at)}` : ''}:
        </strong>{' '}
        {sentBack.reason ?? 'Needs correction.'}
      </p>
      {atStepText(sentBack) && <p className="mt-1">{atStepText(sentBack)}.</p>}
      {children}
    </div>
  );
}

function Section({
  title,
  children,
  className,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-lg bg-white p-5 shadow-sm ring-1 ring-slate-200 ${className ?? ''}`}>
      <h2 className="mb-3 text-base font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
      <dl className="grid gap-2">{children}</dl>
    </section>
  );
}

function Row({
  label,
  value,
  mono,
  icon,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
  icon?: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] items-start gap-2 text-base [overflow-wrap:anywhere]">
      <dt className="text-slate-500">{label}</dt>
      <dd
        className={`flex items-start gap-2 break-words text-slate-900 ${mono ? 'font-mono text-[15px]' : ''}`}
      >
        {icon}
        <span className="min-w-0">{value}</span>
      </dd>
    </div>
  );
}

/**
 * Photos open through the scope-checked /api/photos route. Go-live: the tiles
 * used to say only "Captured" — a supervisor/manager reviewing a salesman's
 * enrichment could not actually LOOK at the photo from the profile.
 */
function PhotoRow({ label, photo, mode }: { label: string; photo: { id: string } | null; mode: PhotoMode }) {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] items-start gap-2 text-base [overflow-wrap:anywhere]">
      <dt className="text-slate-500">{label}</dt>
      <dd>
        {photo ? (
          <a
            href={`/api/photos/${photo.id}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-md bg-emerald-50 px-2 py-1 text-sm font-medium text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100"
          >
            <RoutePhoto
              key={photo.id}
              id={photo.id}
              alt={label}
              className="h-10 w-10 rounded object-cover ring-1 ring-emerald-200"
              mode={mode}
            />
            <Camera className="h-3 w-3" /> View
          </a>
        ) : (
          <span className="inline-flex items-center gap-2 rounded-md bg-slate-100 px-2 py-1 text-sm text-slate-500">
            <ImageIcon className="h-3 w-3" /> Missing
          </span>
        )}
      </dd>
    </div>
  );
}

function PhotoTile({ label, photo, mode }: { label: string; photo: { id: string } | null; mode: PhotoMode }) {
  if (photo) {
    return (
      <a
        href={`/api/photos/${photo.id}`}
        target="_blank"
        rel="noreferrer"
        className="relative flex h-24 flex-1 items-end overflow-hidden rounded-md border border-emerald-200 bg-emerald-50 text-sm font-medium text-white"
        aria-label={`${label} photo`}
      >
        <RoutePhoto key={photo.id} id={photo.id} alt={label} className="absolute inset-0 h-full w-full object-cover" mode={mode} />
        <span className="relative z-10 inline-flex items-center gap-1 bg-black/45 px-2 py-1 text-xs">
          <Camera className="h-3 w-3" /> {label}
        </span>
      </a>
    );
  }
  return (
    <div className="flex h-24 flex-1 items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 text-sm font-medium text-slate-400">
      <ImageIcon className="mr-1 h-3.5 w-3.5" />
      {label}
    </div>
  );
}
