import { notFound, redirect } from 'next/navigation';
import { LocationLinks, PhoneLink } from '@/components/nmwc/ContactLinks';
import Link from 'next/link';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { omanDateTime } from '@/lib/tz';
import { Role } from '@prisma/client';
import { PageHeader } from '@/components/nmwc/PageHeader';
import {
  DECISION_APPROVED,
  DECISION_FORM_UPLOADED,
  hasSignedFormStep,
  isFinalStep,
  isSignedFormStep,
  parseChain,
  resolveRejectTarget,
  signedFormStepIndex,
  stepName,
} from '@/lib/approval-chains';
import { decisionBoundWhere, decisionTokenFor, formatRequestedLimit } from '@/lib/decision-token';
import { formatSlaStatus, formatWorkingBudget } from '@/lib/working-hours';
import {
  CREDIT_DOCUMENT_KINDS,
  CREDIT_DOCUMENT_LABELS,
  SIGNED_FORM_KIND,
  requiredAtFinalize,
} from '@/lib/credit-documents';
import { sentByPreviousForm, staleLabelsForPendingEdit } from '@/lib/edit-approval';
import { isUnmovedCoordinate } from '@/lib/edit-values';
import { manualGpsReasonForBranch, manualGpsReasonForPoint } from '@/lib/gps-manual';
import { GpsAccuracyBadge } from '@/components/nmwc/GpsAccuracyBadge';
import { EVIDENCE_SELECT, evidenceIds, standsAsEvidence } from '@/lib/status-evidence';
import { decisionLaneFor } from '@/lib/decision-lane';
import { requestScopeBranches } from '@/lib/permissions';
import { parseSubmitGate } from '@/lib/edit-scope';
import { canPrint } from '@/lib/print';
import { currentReason, requestReasonOf, roundSendBacks } from '@/lib/request-reasons';
import {
  RENEWED_PAPER_UNREADABLE_MESSAGE,
  readRenewedPapers,
  renewedPaperPagesTokenIds,
  renewedPapersLabel,
} from '@/lib/renewed-papers';
import { renewedPaperPages } from '@/lib/renewed-papers-db';
import { AlertTriangle } from 'lucide-react';
import { approvalPhotoCount, photoModeFor, type PhotoMode } from '@/lib/photo-pacing';
import { RoutePhoto } from '@/components/nmwc/RoutePhoto';
import { PhotoQueueStatus } from '@/components/nmwc/PhotoQueueStatus';
import {
  ApproveRejectActions,
  type ApproveOutcome,
  type RejectOutcome,
} from './ApproveRejectActions';

export const metadata = { title: 'Approval · NMWC' };

/** lib/gps-manual.ts FieldChange, as this page reads it. */
type FieldChange = { field: string; before: unknown; after: unknown; overrodeLive?: unknown };

const APPROVER_ROLES: Role[] = [
  Role.SUPERVISOR,
  Role.MANAGER,
  Role.ACCOUNTANT,
  Role.FINANCE_MANAGER,
  Role.GM,
  // Owner decisions 2026-10-11: org-wide like the GM.
  Role.SALES_DIRECTOR,
];

export default async function ApprovalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) redirect('/login');
  if (!APPROVER_ROLES.includes(session.user.role)) {
    redirect('/home');
  }
  const { id } = await params;

  const edit = await prisma.customerEdit.findUnique({
    where: { id },
    include: {
      customer: {
        select: {
          id: true,
          legalName: true,
          nmwcCode: true,
          // Owner decision 2026-10-08: the Temix code the Accountant created it under.
          temixCode: true,
          // Owner decisions 2026-10-11 (part C): an archived customer has no form to print.
          deletedAt: true,
          // Go-live review: photos are attached LIVE (outside fieldChanges), so a
          // reviewer of an enrichment edit must see the customer's CURRENT photo
          // slots + GPS to judge it — the diff alone shows only text fields.
          crPhotoId: true,
          branches: {
            select: {
              id: true,
              branchName: true,
              branchCode: true,
              address: true,
              gpsLat: true,
              gpsLng: true,
              gpsAccuracy: true,
              gpsCapturedAt: true,
              shopPhotoId: true,
              signboardPhotoId: true,
              routeId: true,
              regionId: true,
              deletedAt: true,
              route: { select: { code: true } },
            },
          },
        },
      },
      // role: ruling 2's banner is for a salesman's request (sentByPreviousForm).
      // ownedRouteId, ownedRoute: the home of a request without a usable submitGate (owner decision 3).
      submittedBy: {
        select: {
          id: true,
          fullName: true,
          supervisorId: true,
          role: true,
          ownedRouteId: true,
          ownedRoute: { select: { regionId: true } },
        },
      },
      reviewedBy: { select: { fullName: true } },
      // Phase 1 creation flow: the CREATE payload lives in typed drafts.
      customerDraft: {
        include: {
          channel: { select: { label: true } },
          subChannel: { select: { label: true } },
        },
      },
      branchDrafts: {
        include: {
          // final-hunt #7/#15: the route's CURRENT region, for visibility — and
          // (launch fix) for each branch's heading, which named the region frozen
          // in the draft, not the one scope and finalize use.
          route: { select: { code: true, regionId: true, region: { select: { name: true } } } },
        },
      },
      // Per-step decision history for the chain timeline — and the one source
      // of every reviewer's reason on this page (finding 18). The id breaks a tie.
      steps: {
        orderBy: [{ at: 'asc' }, { id: 'asc' }],
        include: { actor: { select: { fullName: true } } },
      },
    },
  });
  if (!edit) notFound();

  const isCreate = edit.process === 'CREATE';

  // Supervisor can only see their own team's requests.
  if (session.user.role === Role.SUPERVISOR && edit.submittedBy.supervisorId !== session.user.id) {
    notFound(); // hide existence — same posture as other scope misses
  }
  const { loadScope, filterBranchesByScope, canSeeCustomer } = await import('@/lib/access');
  const scope = await loadScope(session.user.id);
  // RBAC-05-003 / Phase 1: MANAGER and ACCOUNTANT region scope on the detail
  // page too — a deep link must not show another region's request. For CREATE
  // the scope regions come from the DRAFT branches (customerId is null).
  if (session.user.role === Role.MANAGER || session.user.role === Role.ACCOUNTANT) {
    const regionIds = isCreate
      ? edit.branchDrafts.map((b) => b.route.regionId) // final-hunt #7/#15: current route region
      : (edit.customer?.branches ?? []).filter((b) => !b.deletedAt).map((b) => b.regionId);
    const inScope = regionIds.some((r) => scope.managedRegionIds.includes(r));
    if (!inScope) notFound();
  }
  // FINANCE_MANAGER / GM / SALES_DIRECTOR are org-wide approvers (owner-confirmed;
  // the Sales Director mirrors the GM, owner decisions 2026-10-11) — no region gate.

  // Live photo slots + GPS of the customer under review (UPDATE only). Branches
  // are narrowed to the reviewer's scope (RBAC-05-001 posture: a multi-region
  // customer must not leak another region's photos to a regional Manager).
  const sessionUser = {
    id: session.user.id,
    role: session.user.role,
    username: session.user.username,
  };
  const liveBranches = isCreate
    ? []
    : filterBranchesByScope(sessionUser, edit.customer?.branches ?? [], scope);
  const extraPhotos =
    liveBranches.length > 0
      ? await prisma.attachment.findMany({
          where: { branchExtraId: { in: liveBranches.map((b) => b.id) }, deletedAt: null },
          select: { id: true, branchExtraId: true },
          orderBy: { createdAt: 'asc' },
        })
      : [];

  const chain = parseChain(edit.approvalChain);
  const isPending = edit.state === 'SUBMITTED';
  // Owner decisions 2026-12-19: a renewed credit paper (lib/renewed-papers.ts) is
  // an update whose whole content is pages. They are read here once, with the
  // reader the server uses: the section below shows these pages and the decision
  // token is made from these pages, so nobody decides on one he was not shown.
  // A request that says it is a renewed paper and cannot be read as one shows no
  // page and no button; the server refuses every decision on it too.
  const paperRead = readRenewedPapers(edit);
  const paper =
    paperRead.state === 'papers' && edit.customerId
      ? { editId: edit.id, customerId: edit.customerId, papers: paperRead.papers }
      : null;
  const paperUnreadable = paperRead.state !== 'none' && !paper;
  const paperPages = paper ? await renewedPaperPages(prisma, paper) : [];
  // F1: whether this viewer can decide the current step, by the same rule and
  // inputs approveEditCore gives canActOnStep. A viewer who cannot (an Accountant
  // told of a request for information, a GM opening a reactivation) gets a
  // banner saying so; the buttons stay and the action stays the authority.
  // Owner decision 3 (2026-10-07): an update's or a close's scope is the
  // branches it is about (requestScopeBranches), as approveEditCore reads it.
  const lane = decisionLaneFor(sessionUser, edit, {
    branches: isCreate
      ? edit.branchDrafts.map((b) => ({ regionId: b.route.regionId, deletedAt: null }))
      : requestScopeBranches({
          branches: edit.customer?.branches ?? [],
          fieldChanges: edit.fieldChanges,
          branchId: edit.branchId,
          homeBranchIds: parseSubmitGate(edit.submitGate)?.branchIds,
          submitterRouteId: edit.submittedBy.ownedRouteId,
          submitterRegionId: edit.submittedBy.ownedRoute?.regionId,
        }),
    managedRegionIds: scope.managedRegionIds,
  });
  // X-APPR-2: what approving the current step does, for the confirmation's words.
  // Read off the same frozen chain approveEditCore advances along. Owner
  // decisions 2026-10-11: sending on to the signed-application step says the
  // salesman's budget, read from the chain frozen on this request.
  const nextStep = chain[edit.currentStepIndex + 1];
  const approveOutcome: ApproveOutcome = !isFinalStep(chain, edit.currentStepIndex)
    ? isSignedFormStep(nextStep)
      ? {
          kind: 'ADVANCE',
          nextRole: nextStep!.role,
          budget: formatWorkingBudget(Math.round(nextStep!.slaHours * 60)),
        }
      : { kind: 'ADVANCE', nextRole: nextStep!.role, ...(paper ? { paper: true as const } : {}) }
    : isCreate
      ? { kind: 'CREATE' }
      : paper
        ? {
            kind: 'FILE_PAPER',
            papers: renewedPapersLabel(paper.papers),
            replaces: paperPages.some((p) => p.currentPages.length > 0),
          }
        : { kind: 'APPLY' };
  // Where rejecting the current step sends the request, for the reject form's
  // words: the same rule and the same count rejectEditCore uses (this step's
  // earlier rejections in this cycle), read off the decision history loaded above.
  const rejectTarget = resolveRejectTarget(
    edit.currentStepIndex,
    edit.steps.filter(
      (s) =>
        s.cycle === edit.cycle && s.stepIndex === edit.currentStepIndex && s.decision === 'REJECTED'
    ).length
  );
  const rejectOutcome: RejectOutcome =
    rejectTarget.kind === 'STEP_BACK'
      ? { kind: 'STEP_BACK', toRole: chain[rejectTarget.toStepIndex]!.role }
      : // Only a renewed paper waits for approval under a Manager's name.
        paper && edit.submittedBy.role === Role.MANAGER
        ? { kind: 'TO_MANAGER' }
        : { kind: 'TO_SALESMAN' };
  // Finding 18. Three reasons, three sources, never mixed:
  //  - the SALESMAN's own reason for a close or reactivation request (its own
  //    column, frozen once sent) — shown to every approver, pending or decided;
  //  - what is CURRENT about a decision against the request: a send-back or a
  //    refusal, read from the decision rows. Nothing for an approved request,
  //    whatever was said on the way;
  //  - every decision with its reason, in the chain list below (unchanged).
  const salesmanReason = requestReasonOf(edit, edit.steps);
  const decidedNow = currentReason(edit, edit.steps);
  // The rejections already made in this round: a rejection that reaches the
  // salesman tells him those too (services/edits.ts), and the form says so.
  const earlierSendBacks = roundSendBacks(edit.cycle, edit.steps).length;
  // Phase 2, ruling 8: the stored changes whose field has changed on the
  // customer since the request was sent — judged the way the final approval of
  // an update judges them (lib/edit-approval.ts, the same QA-013 re-check
  // first). Labels only: the server's STALE_BEFORE refusal stays the authority,
  // so Approve stays on, and a clean page can still be refused at the click.
  // A renewed paper changes no field, so it has none to be stale.
  const isPaper = paperRead.state !== 'none';
  const staleLabels =
    isPending && !isCreate && !isPaper && !edit.isReactivation && isFinalStep(chain, edit.currentStepIndex)
      ? await staleLabelsForPendingEdit(prisma, edit)
      : [];
  // Ruling 2: sent by the form before patch v2, which sent every field it had loaded.
  const fromPreviousForm = isPending && !isPaper && sentByPreviousForm(edit, edit.submittedBy.role);
  const displayName = isCreate
    ? (edit.customerDraft?.legalName ?? '—')
    : (edit.customer?.legalName ?? '—');
  // Launch fix: once the last step has created it, the request carries the new
  // customer — the Accountant never saw the code he had just created.
  const createdCode = isCreate && edit.state === 'APPROVED' ? (edit.customer?.nmwcCode ?? null) : null;
  // Owner decision 2026-10-08: and the Temix code he typed for it.
  const createdTemixCode = createdCode ? (edit.customer?.temixCode ?? null) : null;
  // Owner decisions 2026-10-11 (part C): every role but the salesman prints, and
  // every role that opens this page may. Plain links to a tab of their own: the
  // printout's page renders no app chrome, and rendering it writes nothing.
  const mayPrint = canPrint(session.user.role);
  const printCustomerHref =
    mayPrint && isCreate && edit.state === 'APPROVED' && edit.customerId && edit.customer && !edit.customer.deletedAt
      ? `/print/customer/${edit.customerId}`
      : null;
  const subtitleCode = isCreate
    ? createdCode
      ? `New customer ${createdCode}`
      : 'New customer request'
    : edit.customer?.nmwcCode;

  // UPDATE diff payload (empty for CREATE — its payload is the drafts — and for a
  // renewed paper: it has none, and one that cannot be read may hold anything).
  const changes = isCreate || isPaper ? [] : ((edit.fieldChanges as unknown as FieldChange[]) ?? []);
  const customerChanges = changes.filter((c) => c.field.startsWith('customer.'));
  const branchChangesByBranch = new Map<string, FieldChange[]>();
  for (const c of changes) {
    if (c.field.startsWith('branch.')) {
      const rest = c.field.slice('branch.'.length);
      const dot = rest.indexOf('.');
      if (dot < 0) continue;
      const branchId = rest.slice(0, dot);
      const list = branchChangesByBranch.get(branchId) ?? [];
      list.push({ ...c, field: rest.slice(dot + 1) });
      branchChangesByBranch.set(branchId, list);
    }
  }

  // Owner decision 3 (2026-10-07): a region-scoped reviewer sees the changes to
  // branches in his own regions only, as he sees only their photos and GPS
  // below (RBAC-05-001). The customer-level changes stay: he sees the customer.
  const outsideRegions =
    session.user.role === Role.MANAGER || session.user.role === Role.ACCOUNTANT
      ? (edit.customer?.branches ?? [])
          .filter((b) => branchChangesByBranch.has(b.id) && !scope.managedRegionIds.includes(b.regionId))
          .map((b) => b.id)
      : [];
  for (const id of outsideRegions) branchChangesByBranch.delete(id);

  // Resolve branch names for the UPDATE diff sections
  const branchIds = [...branchChangesByBranch.keys()];
  const branches = branchIds.length
    ? await prisma.branch.findMany({
        where: { id: { in: branchIds } },
        // gpsAccuracy: the live value a moved point keeps when its accuracy did not change.
        select: { id: true, branchName: true, gpsAccuracy: true, route: { select: { code: true } } },
      })
    : [];
  const branchMap = new Map(branches.map((b) => [b.id, b]));

  // Channel / sub-channel diffs carry cuids; reviewers need the labels.
  const refIds = changes
    .filter((c) => c.field.endsWith('channelId') || c.field.endsWith('subChannelId'))
    .flatMap((c) => [c.before, c.after])
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
  const [channelRefs, subChannelRefs] = refIds.length
    ? await Promise.all([
        prisma.channel.findMany({ where: { id: { in: refIds } }, select: { id: true, label: true } }),
        prisma.subChannel.findMany({
          where: { id: { in: refIds } },
          select: { id: true, label: true },
        }),
      ])
    : [[], []];
  const refLabel = new Map<string, string>([
    ...channelRefs.map((c) => [c.id, c.label] as const),
    ...subChannelRefs.map((s) => [s.id, s.label] as const),
  ]);
  const display = (field: string, v: unknown): unknown =>
    (field.endsWith('channelId') || field.endsWith('subChannelId')) &&
    typeof v === 'string' &&
    refLabel.has(v)
      ? refLabel.get(v)
      : // The stored diff carries the capture time as a UTC ISO string: show Oman time.
        field.endsWith('gpsCapturedAt') && typeof v === 'string' && !Number.isNaN(Date.parse(v))
        ? omanDateTime(v)
        : v;
  /** Proposed GPS per branch (after-values), for a "view on map" link. */
  const proposedGps = (list: FieldChange[]): { lat: number; lng: number } | null => {
    const lat = list.find((c) => c.field === 'gpsLat')?.after;
    const lng = list.find((c) => c.field === 'gpsLng')?.after;
    return typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;
  };
  /**
   * The proposed point's reported accuracy, for the ±30/±100 m label. The
   * accuracy is recorded only when it changed, so a moved point whose new fix
   * reports the same accuracy as the old one keeps the live value.
   */
  const proposedAccuracy = (list: FieldChange[], liveAccuracy: number | null): number | null => {
    const c = list.find((x) => x.field === 'gpsAccuracy');
    if (c) return typeof c.after === 'number' ? c.after : null;
    return liveAccuracy;
  };

  // The decision-bound documents of a new-customer request (lib/credit-documents.ts):
  // guarantees, and since owner decisions 2026-10-11 the four credit documents
  // and the signed credit application. N01: their ids are bound into the
  // decision token below, so a decision is refused if one is removed (or a page
  // added) while this page is open. The same rule the server re-reads them by.
  const boundDocs = isCreate
    ? await prisma.attachment.findMany({
        where: decisionBoundWhere(edit.id),
        select: { id: true, kind: true },
        orderBy: { createdAt: 'asc' },
      })
    : [];
  const docsOf = (kind: string) => boundDocs.filter((d) => d.kind === kind).map((d) => d.id);
  const guaranteeDocs = boundDocs.filter((d) => d.kind === 'GUARANTEE');
  // The chain frozen on this request says which documents it carries: a credit
  // request frozen before 2026-10-11 has guarantees; one frozen after has the
  // credit documents and a signed-application step.
  const newCreditChain = hasSignedFormStep(chain);
  const finalizeNeeds = requiredAtFinalize(chain);
  const formStep = signedFormStepIndex(chain);
  // The latest upload of the signed application: who and when (EditApproval
  // FORM_UPLOADED rows are append-only; the last one is the pages on file now).
  const formUpload = [...edit.steps].reverse().find((s) => s.decision === DECISION_FORM_UPLOADED) ?? null;

  // X-STATUS-2: a close request is decided on the photo it was sent with. It
  // used to appear only among the branch's "Other photos", beside older ones
  // that may predate the closure, and vanished silently once removed. Shown on
  // its own now, with a removed photo said as such (the approval refuses it:
  // lib/status-evidence.ts). Only for a branch inside the reviewer's scope,
  // like every other photo on this page.
  const evidenceSent = isCreate ? [] : evidenceIds(edit.attachmentChanges);
  const isStatusOnly =
    changes.length > 0 &&
    changes.every((c) => c.field.startsWith('branch.') && c.field.endsWith('.status'));
  const showEvidence = evidenceSent.length > 0 || (isPending && isStatusOnly);
  const evidenceInScope = !!edit.branchId && liveBranches.some((b) => b.id === edit.branchId);
  const evidenceRows =
    evidenceInScope && evidenceSent.length > 0
      ? await prisma.attachment.findMany({
          where: { id: { in: evidenceSent } },
          select: EVIDENCE_SELECT,
        })
      : [];
  const evidenceStanding = evidenceSent.filter((id) =>
    standsAsEvidence(
      evidenceRows.find((r) => r.id === id),
      { branchId: edit.branchId, submittedById: edit.submittedById }
    )
  );
  const evidenceRemoved = evidenceSent.length - evidenceStanding.length;

  const draft = edit.customerDraft;
  const isCredit = isCreate && draft?.paymentTerms === 'CREDIT';

  // Launch fix: a new-customer request's photos as they stand. One removed since
  // it was sent rendered as a broken image, and only the final step's refusal
  // said why; every approver now reads that it was removed and what to do.
  const createPhotoIds = isCreate
    ? [
        ...(draft?.crPhotoAttachmentId ? [draft.crPhotoAttachmentId] : []),
        ...edit.branchDrafts.flatMap((b) => [
          ...(b.shopPhotoAttachmentId ? [b.shopPhotoAttachmentId] : []),
          ...(b.signboardPhotoAttachmentId ? [b.signboardPhotoAttachmentId] : []),
          ...(Array.isArray(b.extraPhotoAttachmentIds) ? (b.extraPhotoAttachmentIds as string[]) : []),
        ]),
      ]
    : [];
  const livePhotoIds = new Set(
    createPhotoIds.length > 0
      ? (
          await prisma.attachment.findMany({
            where: { id: { in: createPhotoIds }, editId: edit.id, deletedAt: null },
            select: { id: true },
          })
        ).map((a) => a.id)
      : []
  );
  const livePhotos = (ids: string[]) => ids.filter((id) => livePhotoIds.has(id));
  const removedPhotos = (ids: string[]) => ids.length - livePhotos(ids).length;
  // Only the last step refuses a request missing a photo (lib/create-finalize.ts);
  // an earlier one can still send it on, to be refused there.
  const refusedHere = isFinalStep(chain, edit.currentStepIndex) ? 'it cannot be approved' : 'it will be refused at the last step';

  // Launch fix: a shop sharing this request's phone with a live customer is let
  // through (P1.3: a phone-only match never blocks) and was only logged, so no
  // approver saw it. Named here when the approver can open that customer; the
  // rest are counted.
  const phoneMatches =
    isCreate && isPending && draft?.primaryPhoneNorm
      ? await prisma.customer.findMany({
          where: { primaryPhoneNorm: draft.primaryPhoneNorm, deletedAt: null },
          select: {
            id: true,
            nmwcCode: true,
            legalName: true,
            branches: { select: { routeId: true, regionId: true, deletedAt: true } },
          },
          orderBy: { nmwcCode: 'asc' },
          take: 20,
        })
      : [];
  const phoneMatchesShown = phoneMatches.filter((c) => canSeeCustomer(sessionUser, c, scope));
  const phoneMatchesHidden = phoneMatches.length - phoneMatchesShown.length;

  // A renewed paper, paper by paper, as PaperRow shows it. Once it is approved its
  // own pages ARE the ones on file, so `onFile` (every other page of that kind on
  // the customer) is not what they stand beside, and is left out.
  const paperRows = paperPages.map((p) => ({
    kind: p.kind,
    onFile: edit.state === 'APPROVED' ? [] : p.currentPages.map((a) => a.id),
    sent: p.newPages.map((a) => a.id),
    gone: (paper?.papers.find((x) => x.kind === p.kind)?.attachmentIds ?? []).filter(
      (id) => !p.newPages.some((a) => a.id === id)
    ).length,
  }));

  // Large-customer photos (lib/photo-pacing.ts): the ids of every PhotoRow
  // below, each as that row renders it, under the same conditions. More than
  // 40 load through the tab's paced queue; 40 or fewer render as before. A
  // row left out here would only under-count (direct mode, which still
  // retries a failed photo).
  const photoRowIds: string[][] =
    isCreate && draft
      ? [
          draft.crPhotoAttachmentId ? livePhotos([draft.crPhotoAttachmentId]) : [],
          isCredit && (!newCreditChain || guaranteeDocs.length > 0) ? guaranteeDocs.map((g) => g.id) : [],
          ...(isCredit && newCreditChain
            ? [...CREDIT_DOCUMENT_KINDS.map((kind) => docsOf(kind)), docsOf(SIGNED_FORM_KIND)]
            : []),
          ...edit.branchDrafts.map((b) => livePhotos(branchDraftPhotoIds(b))),
        ]
      : !isCreate
        ? [
            ...paperRows.flatMap((p) => [p.onFile, p.sent]),
            showEvidence && evidenceSent.length > 0 && evidenceInScope ? evidenceStanding : [],
            ...(edit.customer
              ? [
                  edit.customer.crPhotoId ? [edit.customer.crPhotoId] : [],
                  ...liveBranches.flatMap((b) => [
                    b.shopPhotoId ? [b.shopPhotoId] : [],
                    b.signboardPhotoId ? [b.signboardPhotoId] : [],
                    extraPhotos.filter((p) => p.branchExtraId === b.id).map((p) => p.id),
                  ]),
                ]
              : []),
          ]
        : [];
  const photoMode = photoModeFor(approvalPhotoCount(photoRowIds));

  return (
    <main className="pb-24">
      <PageHeader
        title={displayName}
        subtitle={`${subtitleCode} · submitted by ${edit.submittedBy.fullName}${edit.submittedAt ? ' · ' + omanDateTime(edit.submittedAt) : ''}`}
        actions={
          edit.customerId ? (
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={`/customers/${edit.customerId}`}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Open profile
              </Link>
              {printCustomerHref && (
                <a
                  href={printCustomerHref}
                  target="_blank"
                  rel="noopener"
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Print customer form
                </a>
              )}
            </div>
          ) : undefined
        }
      />

      <div className="space-y-4 p-4 sm:p-6">
        {!isPending && (
          <div
            className={`rounded-md px-3 py-2 text-sm font-medium ring-1 ring-inset [overflow-wrap:anywhere] ${
              edit.state === 'APPROVED'
                ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                : 'bg-amber-50 text-amber-800 ring-amber-200'
            }`}
          >
            Decision: <strong>{edit.state}</strong>
            {edit.reviewedBy ? ` by ${edit.reviewedBy.fullName}` : ''}
            {edit.reviewedAt ? ` on ${omanDateTime(edit.reviewedAt)}` : ''}
            {createdCode ? (
              <p className="mt-1">
                Created as customer <strong className="font-mono">{createdCode}</strong>.
              </p>
            ) : null}
            {createdTemixCode ? (
              <p className="mt-1">
                Temix code <strong className="font-mono">{createdTemixCode}</strong>.
              </p>
            ) : null}
            {/* Finding 18: only what is current. An approved request shows no
                reason at all — a step-back's reason used to stay here in italics
                under "Decision: APPROVED". The salesman's own reason has its own
                note below. */}
            {decidedNow?.kind === 'SENT_BACK' && (decidedNow.latest.reason || decidedNow.latest.step) ? (
              <p className="mt-1 italic">
                {decidedNow.latest.step ? (
                  <span className="not-italic">
                    Sent back at the {decidedNow.latest.step} step{decidedNow.latest.reason ? ': ' : '.'}
                  </span>
                ) : null}
                {decidedNow.latest.reason ? <>&ldquo;{decidedNow.latest.reason}&rdquo;</> : null}
              </p>
            ) : null}
            {decidedNow?.kind === 'REFUSED' ? (
              decidedNow.latest.reason ? (
                <p className="mt-1 italic">
                  <span className="not-italic">
                    Refused{decidedNow.latest.step ? ` at the ${decidedNow.latest.step} step` : ''}:{' '}
                  </span>
                  &ldquo;{decidedNow.latest.reason}&rdquo;
                </p>
              ) : (
                <p className="mt-1">The reviewer&apos;s reason is in the audit log.</p>
              )
            ) : null}
            {decidedNow?.kind === 'CLOSED' ? <p className="mt-1 italic">&ldquo;{decidedNow.note}&rdquo;</p> : null}
          </div>
        )}

        {salesmanReason && (
          // A close or reactivation request: why the salesman asked, for every
          // approver — while it waits (it was shown only once decided) and after.
          <p className="rounded-md bg-white px-3 py-2 text-sm text-slate-800 shadow-sm ring-1 ring-slate-200 [overflow-wrap:anywhere]">
            <span className="font-semibold">Salesman&apos;s reason:</span> &ldquo;{salesmanReason}&rdquo;
          </p>
        )}

        {lane.kind === 'reactivation' && (
          <p
            role="note"
            className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800 ring-1 ring-inset ring-sky-200"
          >
            Reactivation requests are decided on the Reactivations page by a Manager of the
            branch&apos;s region, not here.
            {session.user.role === Role.MANAGER && (
              <>
                {' '}
                <Link href="/reactivations" className="font-medium underline underline-offset-2">
                  Open Reactivations
                </Link>
              </>
            )}
          </p>
        )}
        {lane.kind === 'inform' && !paperUnreadable && (
          <p
            role="note"
            className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800 ring-1 ring-inset ring-sky-200"
          >
            For your information: this request is waiting at the{' '}
            <strong>{stepName(lane.waitingOn)}</strong> step, which you cannot decide.
            You can read it here; only that step&apos;s approver can approve or reject it now.
          </p>
        )}
        {lane.kind === 'signedForm' && (
          // Owner decisions 2026-10-11: nobody decides this step — the salesman
          // completes it by uploading the signed form — so there are no buttons.
          <p
            role="note"
            className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200"
          >
            Waiting for <strong>{edit.submittedBy.fullName}</strong> to upload the customer&apos;s signed
            and stamped credit application
            {edit.slaDueAt ? (
              <>
                {' '}
                — due {omanDateTime(edit.slaDueAt)} ({formatSlaStatus(edit.slaDueAt).label})
              </>
            ) : null}
            . It then goes to the Finance Manager.
            {mayPrint && (
              <>
                {' '}
                <a
                  href={`/print/credit-application/${edit.id}`}
                  target="_blank"
                  rel="noopener"
                  className="font-semibold underline underline-offset-2"
                >
                  Print credit application
                </a>
              </>
            )}
          </p>
        )}

        {/* Chain progress — which step this request is on, and every decision
            taken so far (append-only EditApproval history). */}
        {chain.length > 0 && (
          <section className={SECTION}>
            <header className="border-b border-slate-200 bg-slate-50 px-4 py-2">
              <h2 className="text-sm font-semibold text-slate-700">Approval chain</h2>
            </header>
            {/* An ordered list of steps: the colour said which is done and which is
                current, and nothing else did. The state is said in words beside the
                pill (not inside it: the pill's text stays the step's name). */}
            <ol aria-label="Approval steps" className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs">
              {chain.map((s, i) => {
                const isCurrent = isPending && i === edit.currentStepIndex;
                const isPast = edit.state === 'APPROVED' || i < edit.currentStepIndex;
                return (
                  <li key={i} className="flex items-center gap-2">
                    {i > 0 && (
                      <span className="text-slate-300" aria-hidden="true">
                        →
                      </span>
                    )}
                    <span
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`rounded-full px-2.5 py-1 font-semibold ${
                        isCurrent
                          ? 'bg-brand-600 text-white'
                          : isPast
                            ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                            : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {stepName(s)}
                    </span>
                    <span className="sr-only">{isCurrent ? ' (current step)' : isPast ? ' (done)' : ' (to come)'}</span>
                  </li>
                );
              })}
            </ol>
            {edit.steps.length > 0 && (
              <ul className="divide-y divide-slate-100 border-t border-slate-100 text-xs">
                {edit.steps.map((s) => (
                  <li
                    key={s.id}
                    className="flex flex-col gap-0.5 px-4 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3"
                  >
                    <span className="min-w-0">
                      {s.decision === DECISION_FORM_UPLOADED ? (
                        // Owner decisions 2026-10-11: the salesman's upload, not an approval.
                        <>
                          <strong className="text-emerald-700">Signed application uploaded</strong> by{' '}
                          {s.actor.fullName}
                        </>
                      ) : (
                        <>
                          <strong
                            className={s.decision === DECISION_APPROVED ? 'text-emerald-700' : 'text-red-700'}
                          >
                            {s.decision}
                          </strong>{' '}
                          at {stepName(s.role)} step by {s.actor.fullName}
                        </>
                      )}
                      {s.reason ? <em className="text-slate-600"> — “{s.reason}”</em> : null}
                    </span>
                    <span className="shrink-0 text-slate-500">
                      {omanDateTime(s.at)}
                      {s.cycle > 1 ? ` · round ${s.cycle}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* Says nothing unless photos are paced or did not load (lib/photo-pacing.ts). */}
        <PhotoQueueStatus />

        {/* ── CREATE request: proposed customer + branches from the drafts ── */}
        {isCreate && draft && (
          <>
            <DetailSection title={`New ${draft.paymentTerms} customer`}>
              <DetailRow label="Legal name" value={draft.legalName} />
              <DetailRow label="CR number" value={draft.crNumber} />
              <DetailRow
                label="Channel"
                value={
                  draft.channel
                    ? `${draft.channel.label}${draft.subChannel ? ' / ' + draft.subChannel.label : ''}`
                    : null
                }
              />
              <DetailRow
                label="Primary phone"
                value={draft.primaryPhone ? <PhoneLink phone={draft.primaryPhone} /> : null}
              />
              <DetailRow
                label="Alt phone"
                value={draft.altPhone ? <PhoneLink phone={draft.altPhone} /> : null}
              />
              {/* Owner decisions 2026-10-11: credit requests carry the customer's e-mail. */}
              <DetailRow label="E-mail" value={draft.email} />
              <DetailRow
                label="Contact"
                value={
                  draft.contactPerson
                    ? `${draft.contactPerson}${draft.contactRole ? ' (' + draft.contactRole + ')' : ''}`
                    : null
                }
              />
              <DetailRow label="Notes" value={draft.notes} />
              {draft.crPhotoAttachmentId && (
                <>
                  <PhotoRow label="CR document" ids={livePhotos([draft.crPhotoAttachmentId])} mode={photoMode} />
                  <RemovedPhotosRow
                    label="CR document"
                    removed={removedPhotos([draft.crPhotoAttachmentId])}
                    pending={isPending}
                    refused={refusedHere}
                  />
                </>
              )}
            </DetailSection>

            {(phoneMatchesShown.length > 0 || phoneMatchesHidden > 0) && (
              <Warning>
                <span className="font-semibold">This phone is already on another customer:</span>{' '}
                {phoneMatchesShown.map((c, i) => (
                  <span key={c.id}>
                    {i > 0 ? ', ' : ''}
                    <Link href={`/customers/${c.id}`} className="underline underline-offset-2">
                      {c.nmwcCode} — {c.legalName}
                    </Link>
                  </span>
                ))}
                {phoneMatchesHidden > 0
                  ? `${phoneMatchesShown.length > 0 ? ', and ' : ''}${phoneMatchesHidden} you cannot open`
                  : ''}
                . One owner can run several shops on one number, so it is allowed — check this is
                a different shop before approving.
              </Warning>
            )}

            {isCredit && (
              <DetailSection title="Credit application (requested — approve or reject, no amendment)">
                <DetailRow
                  label="Credit limit"
                  value={
                    edit.requestedCreditLimit != null
                      ? `OMR ${formatRequestedLimit(edit.requestedCreditLimit)}`
                      : null
                  }
                />
                <DetailRow
                  label="Payment term"
                  value={
                    edit.requestedPaymentTermDays != null
                      ? `${edit.requestedPaymentTermDays} days`
                      : null
                  }
                />
                {/* A request frozen before 2026-10-11 needs its guarantee at
                    finalize; on the new chain guarantees are shown only when
                    there are any (lib/credit-documents.ts requiredAtFinalize). */}
                {(!newCreditChain || guaranteeDocs.length > 0) && (
                  <PhotoRow
                    label={`Guarantee documents (${guaranteeDocs.length})`}
                    ids={guaranteeDocs.map((g) => g.id)}
                    mode={photoMode}
                    emptyText={
                      isPending && finalizeNeeds.includes('GUARANTEE')
                        ? `None on file: removed since the request was sent. ${refusedHere[0]!.toUpperCase()}${refusedHere.slice(1)} — reject it and say the guarantee is missing.`
                        : 'None on file'
                    }
                  />
                )}
              </DetailSection>
            )}

            {/* Owner decisions 2026-10-11: the credit documents, handled like CR
                copies (never cached, every view recorded), and the customer's
                signed credit application once the salesman has uploaded it. */}
            {isCredit && newCreditChain && (
              <DetailSection title="Credit documents">
                {CREDIT_DOCUMENT_KINDS.map((kind) => (
                  <PhotoRow
                    key={kind}
                    label={CREDIT_DOCUMENT_LABELS[kind]}
                    ids={docsOf(kind)}
                    mode={photoMode}
                    emptyText={
                      isPending
                        ? `None on file: removed since the request was sent. ${refusedHere[0]!.toUpperCase()}${refusedHere.slice(1)} — reject it and say which document is missing.`
                        : edit.submittedAt
                          ? // It was sent with one: no request goes without. A renewed paper
                            // takes its place (owner decisions 2026-12-19), and "None on
                            // file" read as if the credit had been approved without it.
                            'No longer on file: replaced or removed since.'
                          : 'None on file'
                    }
                  />
                ))}
                <PhotoRow
                  label={CREDIT_DOCUMENT_LABELS[SIGNED_FORM_KIND]}
                  ids={docsOf(SIGNED_FORM_KIND)}
                  mode={photoMode}
                  emptyText={
                    isPending && edit.currentStepIndex <= formStep
                      ? 'Not uploaded yet: the salesman uploads it after the Sales Director approves.'
                      : isPending
                        ? `None on file: removed since it was uploaded. ${refusedHere[0]!.toUpperCase()}${refusedHere.slice(1)} — reject it so the salesman uploads it again.`
                        : 'None on file'
                  }
                />
                {formUpload && docsOf(SIGNED_FORM_KIND).length > 0 && (
                  <DetailRow
                    label="Uploaded by"
                    value={`${formUpload.actor.fullName} · ${omanDateTime(formUpload.at)}`}
                  />
                )}
              </DetailSection>
            )}

            {edit.branchDrafts.map((b, i) => {
              const photoIds = branchDraftPhotoIds(b);
              return (
                <DetailSection
                  key={b.id}
                  title={`Branch ${i + 1}: ${b.branchName} (${b.route.region.name} · ${b.route.code})`}
                >
                  <DetailRow label="Address" value={b.address} />
                  <DetailRow label="Landmark" value={b.areaDescription} />
                  <DetailRow
                    label="GPS"
                    value={
                      b.gpsLat != null && b.gpsLng != null ? (
                        <span className="flex flex-col items-start gap-2">
                          <span className="font-mono">
                            {`${b.gpsLat.toFixed(5)}, ${b.gpsLng.toFixed(5)}${b.gpsAccuracy != null ? ` (±${Math.round(b.gpsAccuracy)}m)` : ''}`}
                          </span>
                          <GpsAccuracyBadge accuracy={b.gpsAccuracy} />
                          <LocationLinks lat={b.gpsLat} lng={b.gpsLng} />
                          <ManualGpsNote reason={manualGpsReasonForPoint(edit.fieldChanges, b.gpsLat, b.gpsLng)} />
                        </span>
                      ) : null
                    }
                  />
                  <DetailRow label="Day of visit" value={b.dayOfVisit} />
                  <DetailRow label="Opening hours" value={b.openingHours} />
                  <DetailRow label="Delivery window" value={b.deliveryWindow} />
                  <DetailRow
                    label="Equipment"
                    value={`${b.coolersCount} coolers · ${b.standsCount} stands · ${b.emptyBottlesCount} empty bottles`}
                  />
                  {photoIds.length > 0 && <PhotoRow label="Photos" ids={livePhotos(photoIds)} mode={photoMode} />}
                  <RemovedPhotosRow
                    label="Photos"
                    removed={removedPhotos(photoIds)}
                    pending={isPending}
                    refused={refusedHere}
                  />
                </DetailSection>
              );
            })}
          </>
        )}

        {staleLabels.length > 0 && (
          <Warning>
            <span className="font-semibold">
              Changed on the customer since this request was sent: {staleLabels.join(', ')}.
            </span>{' '}
            Approving would overwrite the newer values, so it will be refused — reject it so the
            salesman can check and send it again.
          </Warning>
        )}
        {fromPreviousForm && (
          <Warning>
            Sent by the previous version of the form, which sent every field — check each row
            against the customer.
          </Warning>
        )}

        {/* ── Renewed credit paper: the pages on file beside the new ones ── */}
        {paperUnreadable && (
          <Warning>
            {isPending
              ? RENEWED_PAPER_UNREADABLE_MESSAGE
              : 'This renewed-paper request cannot be read, so its pages are not shown.'}
          </Warning>
        )}
        {paper && (
          <DetailSection title={`Renewed paper: ${renewedPapersLabel(paper.papers)}`}>
            {isPending && paper.papers.length > 1 && (
              <p className="px-4 py-2.5 text-sm text-slate-600">
                These {paper.papers.length} papers are approved or sent back together.
              </p>
            )}
            {paperRows.map((p) => (
              <PaperRow
                key={p.kind}
                label={CREDIT_DOCUMENT_LABELS[p.kind]}
                onFile={p.onFile}
                sent={p.sent}
                gone={p.gone}
                stage={isPending ? 'waiting' : edit.state === 'APPROVED' ? 'filed' : 'closed'}
                refused={refusedHere}
                mode={photoMode}
              />
            ))}
          </DetailSection>
        )}

        {/* ── UPDATE edit: before/after diff of the live customer ── */}
        {!isCreate && customerChanges.length > 0 && (
          <DiffSection title="Customer">
            {customerChanges.map((c) => (
              <DiffRow
                key={c.field}
                label={c.field.replace('customer.', '')}
                before={display(c.field, c.before)}
                after={display(c.field, c.after)}
                phone={c.field === 'customer.primaryPhone' || c.field === 'customer.altPhone'}
                replacesNewer={overrodeLive(c)}
              />
            ))}
          </DiffSection>
        )}

        {!isCreate &&
          [...branchChangesByBranch.entries()].map(([branchId, list]) => {
            const b = branchMap.get(branchId);
            const gps = proposedGps(list);
            // The point is recorded whole; the coordinate that did not move is
            // no row of its own, though `gps` above still reads it for the map link.
            const rows = list.filter((c) => !isUnmovedCoordinate(c));
            const manualReason = manualGpsReasonForBranch(edit.fieldChanges, branchId);
            return (
              <DiffSection
                key={branchId}
                title={`Branch: ${b?.branchName ?? branchId} (${b?.route.code ?? ''})`}
              >
                {rows.map((c) => (
                  <DiffRow
                    key={c.field}
                    label={c.field}
                    before={display(c.field, c.before)}
                    after={display(c.field, c.after)}
                    replacesNewer={overrodeLive(c)}
                  />
                ))}
                {gps && (
                  <div className="flex flex-col items-start gap-2 px-4 py-2.5 text-sm">
                    <GpsAccuracyBadge
                      accuracy={manualReason ? null : proposedAccuracy(list, b?.gpsAccuracy ?? null)}
                    />
                    <LocationLinks lat={gps.lat} lng={gps.lng} pinLabel="View proposed location on map" />
                  </div>
                )}
                {manualReason && (
                  <div className="px-4 pb-2.5">
                    <ManualGpsNote reason={manualReason} />
                  </div>
                )}
              </DiffSection>
            );
          })}
        {!isCreate && outsideRegions.length > 0 && (
          <p
            role="note"
            className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800 ring-1 ring-inset ring-sky-200"
          >
            Not shown: the changes to {outsideRegions.length === 1 ? '1 branch' : `${outsideRegions.length} branches`}{' '}
            outside your regions. Their region&apos;s Manager decides them.
          </p>
        )}

        {!isCreate && showEvidence && (
          <DetailSection title="Evidence sent with this request">
            {evidenceSent.length === 0 ? (
              <div className={ROW}>
                <div className="font-medium text-slate-600">Photo</div>
                <div className="font-medium text-red-700">
                  No photo was sent with this request. It cannot be approved — reject it.
                </div>
              </div>
            ) : !evidenceInScope ? (
              <div className={ROW}>
                <div className="font-medium text-slate-600">Photo</div>
                <div className="text-slate-500">Not shown: the branch is outside your scope.</div>
              </div>
            ) : (
              <>
                <PhotoRow label="Photo" ids={evidenceStanding} mode={photoMode} />
                {evidenceRemoved > 0 && (
                  <div className={ROW}>
                    <div className="font-medium text-slate-600">Photo</div>
                    <div className="font-medium text-red-700">
                      Removed since the request was sent
                      {isPending ? ' — it cannot be approved; reject this request.' : '.'}
                    </div>
                  </div>
                )}
              </>
            )}
          </DetailSection>
        )}

        {/* Live evidence: what the customer looks like RIGHT NOW. Photos are
            wired at capture time (not inside the edit), so this is what an
            approval will lock in — the EL-04 gate re-checks these same slots. */}
        {!isCreate && edit.customer && (
          <DetailSection title="Photos & location on file (current)">
            <PhotoRow
              label="CR document"
              ids={edit.customer.crPhotoId ? [edit.customer.crPhotoId] : []}
              emptyText="No CR document photo yet"
              mode={photoMode}
            />
            {liveBranches.map((b) => {
              const extras = extraPhotos.filter((p) => p.branchExtraId === b.id).map((p) => p.id);
              return (
                <div key={b.id} className="divide-y divide-slate-100">
                  {/* Each branch's photos under its own heading, below the section's h2. */}
                  <h3 className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {b.branchName} · {b.branchCode} · {b.route.code}
                  </h3>
                  <PhotoRow
                    label="Shop front"
                    ids={b.shopPhotoId ? [b.shopPhotoId] : []}
                    emptyText="No shop photo yet"
                    mode={photoMode}
                  />
                  <PhotoRow
                    label="Signboard"
                    ids={b.signboardPhotoId ? [b.signboardPhotoId] : []}
                    emptyText="No signboard photo yet"
                    mode={photoMode}
                  />
                  {extras.length > 0 && <PhotoRow label="Other photos" ids={extras} mode={photoMode} />}
                  <div className={ROW}>
                    <div className="font-medium text-slate-600">Location on file</div>
                    <div className="text-slate-900">
                      {b.gpsLat != null && b.gpsLng != null ? (
                        <>
                          <span className="font-mono">
                            {b.gpsLat.toFixed(5)}, {b.gpsLng.toFixed(5)}
                          </span>
                          {b.gpsAccuracy != null ? ` (±${Math.round(b.gpsAccuracy)}m)` : ''}
                          {b.gpsAccuracy != null && (
                            <span className="ml-2 align-middle">
                              <GpsAccuracyBadge accuracy={b.gpsAccuracy} onFile />
                            </span>
                          )}
                          {b.gpsCapturedAt
                            ? ` · captured ${omanDateTime(b.gpsCapturedAt)}`
                            : ''}
                          <span className="mt-2 block">
                            <LocationLinks lat={b.gpsLat} lng={b.gpsLng} pinLabel="Open in Google Maps" />
                          </span>
                        </>
                      ) : (
                        <span className="text-slate-500">No GPS on file</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </DetailSection>
        )}

        {!isCreate && !isPaper && changes.length === 0 && (
          <p className="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-600">
            No field changes were captured on this edit.
          </p>
        )}
      </div>

      {/* Owner decisions 2026-10-11: no buttons at the signed-application step —
          nobody can decide it (lib/decision-lane.ts 'signedForm'). None either for
          a renewed paper that cannot be read: no page of it is shown, and the
          server refuses a rejection too (lib/decision-token.ts). */}
      {isPending && lane.kind !== 'signedForm' && !paperUnreadable && (
        // No negative margin: this bar is a child of <main>, which has no horizontal
        // padding to cancel, so `-mx-4 sm:-mx-6` made it wider than the screen — a
        // sideways scroll on every phone and a 24px scrollbar on desktop (item 37).
        <div className="sticky bottom-0 mt-4 border-t border-slate-200 bg-white p-4 shadow-[0_-2px_8px_rgba(0,0,0,0.04)] sm:p-6">
          {/* N01: the token is made from the row this page just rendered and the
              decision-bound documents it listed, so a decision is refused if the
              request has changed since. A renewed paper: the pages of PaperRow,
              the new ones and the ones on file. */}
          <ApproveRejectActions
            editId={edit.id}
            decisionToken={decisionTokenFor(
              edit,
              paper ? renewedPaperPagesTokenIds(paperPages) : boundDocs.map((g) => g.id)
            )}
            outcome={approveOutcome}
            rejectOutcome={rejectOutcome}
            earlierSendBacks={earlierSendBacks}
          />
        </div>
      )}
    </main>
  );
}

/**
 * Benchmark item 37 — this screen broke on a phone. Two rules, measured at 360px:
 *
 * ROW: label above value on a phone, the old two columns from 640px (sm). The
 * value track is minmax(0,1fr), never a bare `1fr`: a bare 1fr track has an
 * `auto` minimum, so its longest unbreakable word (a phone number, an ISO date,
 * a URL) sized the column and pushed the After column and Approve off-screen.
 * `break-words` does not help there — it does not lower the minimum width.
 *
 * SECTION: `[overflow-wrap:anywhere]`, inherited by everything inside, is what
 * actually lets an unbreakable token wrap; `break-words` left the page 425–483px.
 */
const ROW = 'grid grid-cols-1 gap-1 px-4 py-2.5 text-sm sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-3';
const SECTION =
  'overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-slate-200 [overflow-wrap:anywhere]';

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={SECTION}>
      <header className="border-b border-slate-200 bg-slate-50 px-4 py-2">
        <h2 className="text-sm font-semibold text-slate-700">{title}</h2>
      </header>
      <div className="divide-y divide-slate-100">{children}</div>
    </section>
  );
}

/**
 * Item 41: the salesman typed this point in because GPS did not work. Said
 * plainly, with their reason, where the approver looks at the location — bulk
 * approval shows a pill for the same thing on the queue card.
 */
function ManualGpsNote({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return (
    <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-1.5 text-sm text-amber-900 ring-1 ring-amber-200">
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <span className="font-semibold">Location typed in by hand.</span> GPS did not work: “{reason}”
      </span>
    </p>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  if (value == null || value === '') return null;
  return (
    <div className={ROW}>
      <div className="font-medium text-slate-600">{label}</div>
      <div className="break-words text-slate-900">{value}</div>
    </div>
  );
}

/** A new-customer request's branch draft: its shop, signboard and other photos, in that order. */
function branchDraftPhotoIds(b: {
  shopPhotoAttachmentId: string | null;
  signboardPhotoAttachmentId: string | null;
  extraPhotoAttachmentIds: unknown;
}): string[] {
  const extras = Array.isArray(b.extraPhotoAttachmentIds) ? (b.extraPhotoAttachmentIds as string[]) : [];
  return [
    ...(b.shopPhotoAttachmentId ? [b.shopPhotoAttachmentId] : []),
    ...(b.signboardPhotoAttachmentId ? [b.signboardPhotoAttachmentId] : []),
    ...extras,
  ];
}

/** Photo thumbnails streamed through the scope-checked /api/photos route. */
function PhotoRow({
  label,
  ids,
  emptyText,
  mode,
}: {
  label: string;
  ids: string[];
  /** When given, render a "missing" row instead of nothing for an empty slot. */
  emptyText?: string;
  /** lib/photo-pacing.ts: counted over every PhotoRow of the page. */
  mode: PhotoMode;
}) {
  if (ids.length === 0) {
    if (!emptyText) return null;
    return (
      <div className={ROW}>
        <div className="font-medium text-slate-600">{label}</div>
        <div className="text-slate-500">{emptyText}</div>
      </div>
    );
  }
  return (
    <div className={ROW}>
      <div className="font-medium text-slate-600">{label}</div>
      <Thumbnails ids={ids} alt={() => label} mode={mode} />
    </div>
  );
}

/** The pictures of one row, each opening the photo whole. */
function Thumbnails({ ids, alt, mode }: { ids: string[]; alt: (page: number) => string; mode: PhotoMode }) {
  return (
    <div className="flex flex-wrap gap-2">
      {ids.map((id, i) => (
        <a key={id} href={`/api/photos/${id}`} target="_blank" rel="noreferrer">
          <RoutePhoto id={id} alt={alt(i + 1)} className="h-20 w-20 rounded-md object-cover ring-1 ring-slate-200" mode={mode} />
        </a>
      ))}
    </div>
  );
}

/**
 * One paper of a renewed-paper request (owner decisions 2026-12-19): the pages on
 * the customer's file beside the new ones, in a DiffRow's columns and the same at
 * every step. `filed` (approved): its own pages are the ones on file and those
 * they replaced have left it, so there is one side. `closed`: sent back, or
 * closed without a decision.
 */
function PaperRow({
  label,
  onFile,
  sent,
  gone,
  stage,
  refused,
  mode,
}: {
  label: string;
  /** The pages on the customer's file now. */
  onFile: string[];
  /** The request's own pages, as far as they are still there. */
  sent: string[];
  /** How many of the pages it was sent with are not. */
  gone: number;
  stage: 'waiting' | 'filed' | 'closed';
  /** Where a missing page fails the request (RemovedPhotosRow). */
  refused: string;
  mode: PhotoMode;
}) {
  const heading = 'mb-1.5 text-[10px] font-semibold uppercase tracking-wide';
  // What the request did stays true when a newer paper has taken its pages' place since:
  // "Put on file (2)" over the line that says where they went. While it waits, the
  // number is of the pages to look at.
  const pages = stage === 'waiting' ? sent.length : sent.length + gone;
  const pagesWere = gone === 1 ? '1 page was' : `${gone} pages were`;
  const pagesAre = gone === 1 ? '1 page is' : `${gone} pages are`;
  return (
    <div className="grid grid-cols-2 gap-2 px-4 py-3 text-sm sm:grid-cols-[140px_minmax(0,1fr)_minmax(0,1fr)] sm:gap-3">
      <h3 className="col-span-2 font-medium text-slate-600 sm:col-span-1">{label}</h3>
      {stage !== 'filed' && (
        <div className="rounded-md bg-slate-50 px-2 py-1.5 text-slate-700 ring-1 ring-slate-200">
          {onFile.length === 0 ? (
            'None on file'
          ) : (
            <>
              <div className={heading}>{`On file now (${onFile.length})`}</div>
              <Thumbnails ids={onFile} alt={(n) => `${label}, on file now, page ${n}`} mode={mode} />
            </>
          )}
        </div>
      )}
      <div className="rounded-md bg-emerald-50 px-2 py-1.5 text-emerald-700 ring-1 ring-emerald-200">
        <div className={heading}>
          {`${stage === 'waiting' ? 'New' : stage === 'filed' ? 'Put on file' : 'Sent'} (${pages})`}
        </div>
        <Thumbnails
          ids={sent}
          alt={(n) => `${label}, ${stage === 'waiting' ? 'new' : stage === 'filed' ? 'put on file' : 'sent'}, page ${n}`}
          mode={mode}
        />
        {gone > 0 && (
          <p className="mt-1.5 font-medium text-red-700">
            {stage === 'waiting'
              ? `${pagesWere} removed since the request was sent — ${refused}; reject it and say which page is missing.`
              : stage === 'filed'
                ? `${pagesAre} no longer on file: replaced or removed since.`
                : `${pagesAre} no longer with this request.`}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Launch fix: photos of a new-customer request removed since it was sent, said
 * as such instead of a broken image. While it waits: what to do — a reject
 * steps back one approver (lib/create-finalize.ts says the same). `refused`
 * says where it fails: here at the last step, or there from an earlier one.
 */
function RemovedPhotosRow({
  label,
  removed,
  pending,
  refused,
}: {
  label: string;
  removed: number;
  pending: boolean;
  refused: string;
}) {
  if (removed === 0) return null;
  return (
    <div className={ROW}>
      <div className="font-medium text-slate-600">{label}</div>
      <div className="font-medium text-red-700">
        {removed === 1 ? '1 photo was' : `${removed} photos were`} removed since the request was sent
        {pending ? ` — ${refused}; reject it and say which photo is missing.` : '.'}
      </div>
    </div>
  );
}

function DiffSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={SECTION}>
      <header className="border-b border-slate-200 bg-slate-50 px-4 py-2">
        <h2 className="text-sm font-semibold text-slate-700">{title}</h2>
      </header>
      <div className="divide-y divide-slate-100">{children}</div>
    </section>
  );
}

/** Phase 2: a note above the diff, in the amber of the typed-GPS note. */
function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-1.5 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200 [overflow-wrap:anywhere]">
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <p>{children}</p>
    </div>
  );
}

/**
 * Ruling 1: the submitter was told this field had changed after his form
 * opened and chose "Keep mine" — the stored change carries the value he
 * replaced, which may itself be null, so the key is what counts.
 */
function overrodeLive(c: FieldChange): boolean {
  return Object.prototype.hasOwnProperty.call(c, 'overrodeLive');
}

const isEmpty = (v: unknown) => v == null || v === '';

function DiffRow({
  label,
  before,
  after,
  phone,
  replacesNewer,
}: {
  label: string;
  before: unknown;
  after: unknown;
  /** The values are phone numbers: render them tap-to-call (item 40). */
  phone?: boolean;
  /** Ruling 1: "Keep mine" — this replaces a value changed after the form was opened. */
  replacesNewer?: boolean;
}) {
  const show = (v: unknown) =>
    phone && typeof v === 'string' && v ? <PhoneLink phone={v} /> : formatValue(v);
  return (
    // Label on its own line, Before/After side by side on a phone; the old
    // three columns from 640px. minmax(0,1fr), never a bare 1fr (see ROW).
    <div className="grid grid-cols-2 gap-2 px-4 py-3 text-sm sm:grid-cols-[140px_minmax(0,1fr)_minmax(0,1fr)] sm:gap-3">
      <div className="col-span-2 font-medium text-slate-600 sm:col-span-1">{label}</div>
      <div className="rounded-md bg-red-50 px-2 py-1 text-red-700 ring-1 ring-red-200">
        <div className="text-[10px] font-semibold uppercase tracking-wide">Before</div>
        <div className="break-words">{show(before)}</div>
      </div>
      <div className="rounded-md bg-emerald-50 px-2 py-1 text-emerald-700 ring-1 ring-emerald-200">
        <div className="text-[10px] font-semibold uppercase tracking-wide">After</div>
        {/* F20: an emptied field reads as such; "—" keeps meaning it was empty. */}
        <div className="break-words">
          {isEmpty(after) && !isEmpty(before) ? <em>Cleared</em> : show(after)}
        </div>
      </div>
      {replacesNewer && (
        <p className="col-span-2 text-xs font-medium text-amber-800 sm:col-span-3">
          Replaces a value changed after the form was opened.
        </p>
      )}
    </div>
  );
}

function formatValue(v: unknown): string {
  if (v == null) return '—';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  // The only yes/no field an edit carries: F21's "Equipment counted".
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (v instanceof Date) return omanDateTime(v);
  return JSON.stringify(v);
}
