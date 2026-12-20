/**
 * Owner decisions 2026-12-19: where the route's salesman or a Manager of the region
 * sends new pages of a credit customer's ID card, membership certificate, VAT
 * certificate or tax card (lib/renewed-papers.ts; sent by services/paper-renewals.ts).
 *
 * What is on file is said in one word per paper, "On file" or not, and the page
 * loads no more of it: showing a paper, its dates or how many pages it has is not
 * decided.
 *
 * A sent-back paper waits until that very paper is sent again or cleared (owner rule
 * 12), so several requests of one customer can wait on him at once, each for papers
 * of its own. The page works on one of them and has a link to each other one.
 */
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Role } from '@prisma/client';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { canEditCustomer, loadScope } from '@/lib/access';
import { renewedPaperStepName } from '@/lib/approval-chains';
import { CREDIT_DOCUMENT_KINDS, type CreditDocumentKind } from '@/lib/credit-documents';
import { fieldLabel } from '@/lib/edit-values';
import { ROUTE_INACTIVE_MESSAGE } from '@/lib/errors';
import { collectMissingMandatory } from '@/lib/mandatory-gate';
import {
  RENEWED_PAPER_NOT_CREDIT_MESSAGE,
  pagesSentWith,
  readRenewedPapers,
  type RenewedPaper,
} from '@/lib/renewed-papers';
import { renewedPaperPages, renewedPaperWhere } from '@/lib/renewed-papers-db';
import type { SentPaperRequest } from '@/lib/paper-copies';
import { DECISION_TRAIL, sentBackTrail } from '@/lib/request-reasons';
import { RETENTION_RULES, retentionCutoff } from '@/lib/retention-rules';
import { inIdOrder, openReturnedIds, papersStillToSend } from '@/lib/returned-work';
import { omanWhen } from '@/lib/submission';
import { salesmanSubmitGate } from '@/lib/submit-gate';
import { PageHeader } from '@/components/nmwc/PageHeader';
import { PaymentTermsPill } from '@/components/nmwc/PaymentTermsPill';
import { EarlierSendBacks, atStepText } from '@/components/nmwc/SendBackTrail';
import { StatusBadge } from '@/components/nmwc/StatusBadge';
import { ClearReturned } from '../../../rejected/ClearReturned';
import { RenewPapersForm } from './RenewPapersForm';
import { openRequestText, stillToSendWords } from './words';

export const metadata = { title: 'Renew credit papers · NMWC' };
// As the edit page (UXI-005): Back after a submit must not bring back a form that can send.
export const dynamic = 'force-dynamic';

const BANNER =
  'mx-4 mt-4 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200 [overflow-wrap:anywhere] sm:mx-6';
const BANNER_LINK =
  'mt-1 inline-flex min-h-11 items-center font-medium underline underline-offset-2';

/** Owner rule 9: how long the pages of a request that was sent back are kept for him. */
const PAGES_KEPT = RETENTION_RULES['photo-detached-30d'];

/**
 * Every renewed-papers request he has ever sent for this customer, whatever became of it:
 * its pages, and which of its papers still wait for him. The form does not put a page of
 * one back as unsent work from what his phone still lists. The ones he sent, and not the
 * ones he has yet to send: Back shows this page as it was first loaded, and a list of
 * unsent pages from then would miss every one he took since.
 */
async function requestsSent(
  userId: string,
  customerId: string,
  toSend: ReadonlyMap<string, CreditDocumentKind[]>
): Promise<SentPaperRequest[]> {
  const requests = await prisma.customerEdit.findMany({
    where: { customerId, submittedById: userId, ...renewedPaperWhere },
    select: {
      id: true,
      state: true,
      process: true,
      target: true,
      branchId: true,
      isReactivation: true,
      fieldChanges: true,
      attachmentChanges: true,
    },
  });
  return requests.flatMap((e) => {
    const read = readRenewedPapers(e);
    if (read.state !== 'papers') return [];
    const stands = e.state === 'SUBMITTED' || e.state === 'APPROVED';
    return [{ id: e.id, papers: read.papers, waitsFor: toSend.get(e.id) ?? [], stands }];
  });
}

/** The customers that were merged into this one: his phone has what he took for them under their ids. */
async function mergedInto(customerId: string): Promise<string[]> {
  const merged = await prisma.customer.findMany({
    where: { mergedIntoId: customerId },
    select: { id: true },
  });
  return merged.map((c) => c.id);
}

const pageCount = (papers: readonly RenewedPaper[]) =>
  papers.reduce((n, p) => n + p.attachmentIds.length, 0);

export default async function RenewPapersPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /** `returned`: correct that sent-back request, any of his that waits, with the pages it still holds (Work and Needs correction link so). */
  searchParams?: Promise<{ returned?: string | string[] }>;
}) {
  const session = await auth();
  if (!session?.user) redirect('/login');
  const { id: userId, role, username } = session.user;
  const { id } = await params;
  const asked = (await searchParams)?.returned;

  const customer = await prisma.customer.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      nmwcCode: true,
      legalName: true,
      paymentTerms: true,
      status: true,
      // What the salesman's own gate reads (lib/mandatory-gate.ts).
      channelId: true,
      subChannelId: true,
      primaryPhone: true,
      contactPerson: true,
      crNumber: true,
      crPhotoId: true,
      branches: {
        where: { deletedAt: null },
        select: { routeId: true, regionId: true, deletedAt: true },
      },
    },
  });
  if (!customer) notFound();

  // Owner rule 1: the salesman with a branch of it on his route, or a Manager of
  // the region. Nobody else, not the Data Steward: to the customer's page, as from
  // the edit form.
  const scope = await loadScope(userId);
  if (
    (role !== Role.SALESMAN && role !== Role.MANAGER) ||
    !canEditCustomer({ id: userId, role, username }, customer, scope)
  ) {
    redirect(`/customers/${customer.id}`);
  }
  const isSalesman = role === Role.SALESMAN;

  const [returnedIds, open, filed, route] = await Promise.all([
    openReturnedIds(prisma, userId, { customerId: customer.id, papersOnly: true }),
    prisma.customerEdit.findFirst({
      where: { customerId: customer.id, state: 'SUBMITTED' },
      select: {
        process: true,
        target: true,
        branchId: true,
        isReactivation: true,
        fieldChanges: true,
        attachmentChanges: true,
        pendingRole: true,
        submittedAt: true,
        submittedById: true,
        submittedBy: { select: { fullName: true } },
      },
    }),
    prisma.attachment.findMany({
      where: { customerId: customer.id, kind: { in: [...CREDIT_DOCUMENT_KINDS] }, deletedAt: null },
      select: { kind: true },
    }),
    isSalesman && scope.ownedRouteId
      ? prisma.route.findUnique({ where: { id: scope.ownedRouteId }, select: { isActive: true } })
      : null,
  ]);

  const onCredit = customer.paymentTerms === 'CREDIT';
  // Owner rule 4: never a cash customer. One of his that was sent back before the
  // terms changed is told so here: its links on Work would else lead nowhere.
  if (!onCredit && returnedIds.length === 0) redirect(`/customers/${customer.id}`);

  // Every request of his that waits on him here, and the papers each still waits for.
  const [returnedRows, toSend] = await Promise.all([
    returnedIds.length === 0
      ? []
      : prisma.customerEdit.findMany({
          where: { id: { in: returnedIds } },
          select: {
            id: true,
            process: true,
            target: true,
            branchId: true,
            isReactivation: true,
            fieldChanges: true,
            attachmentChanges: true,
            cycle: true,
            decisionReason: true,
            reviewedAt: true,
            reviewedBy: { select: { fullName: true } },
            // Finding 18: who, at which step and why, from the decision rows.
            steps: DECISION_TRAIL,
          },
        }),
    papersStillToSend(prisma, userId, returnedIds),
  ]);
  // One he answered or cleared between the two reads has no papers, and is not shown.
  const waiting = inIdOrder(returnedIds, returnedRows).filter((e) => toSend.has(e.id));
  // The one he asked for, else the latest. The others are a link each.
  const returned = waiting.find((e) => e.id === asked) ?? waiting[0] ?? null;
  const others = waiting.filter((e) => e !== returned);
  const sentBack = returned
    ? sentBackTrail(returned, returned.steps, renewedPaperStepName)
    : null;

  // Words and no form: whatever he took here would be refused.
  const blocked = !onCredit
    ? RENEWED_PAPER_NOT_CREDIT_MESSAGE
    : route?.isActive === false
      ? `${ROUTE_INACTIVE_MESSAGE} You cannot send a renewed paper until the route is active again.`
      : open
        ? openRequestText(open, open.submittedById === userId)
        : null;
  // Owner rule 7: a salesman first has the customer's own details complete. The
  // shops are not asked about, and a Manager is not held to it.
  const missing =
    isSalesman && !blocked
      ? Object.keys(
          collectMissingMandatory(
            customer,
            [],
            {},
            new Map(),
            /* actorIsSalesman */ true,
            salesmanSubmitGate()
          )
        ).map(fieldLabel)
      : [];
  const canSend = !blocked && missing.length === 0;

  // The pages he sent are put back only when he asks for that request, as on the
  // edit form: on any other visit he starts with none. Only of the papers he still has
  // to send: one he has sent again since is not in this request any more.
  const fillIn = canSend && returned !== null && asked === returned.id;
  const sent = returned ? readRenewedPapers(returned) : null;
  const sentPapers =
    returned && sent?.state === 'papers'
      ? sent.papers.filter((p) => toSend.get(returned.id)?.includes(p.kind))
      : [];
  const kept: RenewedPaper[] = returned
    ? (
        await renewedPaperPages(prisma, {
          editId: returned.id,
          customerId: customer.id,
          papers: sentPapers,
        })
      ).map(({ kind, newPages }) => ({ kind, attachmentIds: newPages.map((p) => p.id) }))
    : [];
  const keptPages = pageCount(kept);
  const pagesGone = keptPages < pageCount(sentPapers) || keptPages === 0;
  // Why they are gone, where it is the 30-day rule; before that day somebody removed them.
  const past =
    !!returned?.reviewedAt && returned.reviewedAt < retentionCutoff(PAGES_KEPT, new Date());
  const goneWords = past
    ? `were deleted ${PAGES_KEPT.days} days after it was sent back`
    : 'are no longer there';

  return (
    <main className="pb-24">
      <PageHeader
        title={customer.legalName}
        subtitle={`${customer.nmwcCode} · Renew credit papers`}
        actions={
          <div className="flex items-center gap-2">
            <PaymentTermsPill terms={customer.paymentTerms} />
            <StatusBadge status={customer.status} />
          </div>
        }
      />

      {returned && sentBack && (
        <div className={BANNER}>
          <p>
            <strong className="font-semibold">
              Sent back to you
              {sentBack.latest.by ? ` by ${sentBack.latest.by}` : ''}
              {sentBack.latest.at ? `, ${omanWhen(sentBack.latest.at)}` : ''}:
            </strong>{' '}
            {sentBack.latest.reason ?? 'Needs correction.'}
          </p>
          {atStepText(sentBack.latest) && <p className="mt-1">{atStepText(sentBack.latest)}.</p>}
          <EarlierSendBacks earlier={sentBack.earlier} when={omanWhen} className="mt-1" />
          {stillToSendWords(returned, toSend.get(returned.id)).map((line) => (
            <p key={line} className="mt-1">
              {line}.
            </p>
          ))}
          {pagesGone && (
            <p className="mt-1">
              {keptPages === 0 ? 'The' : 'Some of the'} pages you sent {goneWords}.
              {canSend &&
                (keptPages === 0
                  ? ' Take them again, then submit again.'
                  : fillIn && ' Take those again, check the ones below, then submit again.')}
            </p>
          )}
          {fillIn && !pagesGone && (
            <p className="mt-1">
              The pages you sent are below. Remove or retake the ones that were not good, then
              submit again.
            </p>
          )}
          {canSend && !fillIn && keptPages > 0 && (
            <>
              <p className="mt-1">
                The pages you sent are not in the form below.{' '}
                {sentPapers.length > 1
                  ? 'If you send one of these papers from it, the pages you sent of that paper before are removed. The others stay on your list, with their pages.'
                  : 'If you send this paper from it, the pages you sent before are removed.'}
              </p>
              <Link
                href={`/customers/${customer.id}/renew-papers?returned=${returned.id}`}
                className={BANNER_LINK}
              >
                Use the pages I sent
              </Link>
            </>
          )}
          {keptPages > 0 && (
            <p className="mt-1">
              If you do not send it again, its photos are deleted {PAGES_KEPT.days} days after it
              was sent back.
            </p>
          )}
          <div className="mt-2">
            <ClearReturned
              editId={returned.id}
              then={`/customers/${customer.id}`}
              paper={{
                userId,
                customerId: customer.id,
                papers: toSend.get(returned.id) ?? [],
                pages: pagesSentWith(returned),
              }}
              form={canSend ? `/customers/${customer.id}/renew-papers` : undefined}
            />
          </div>
        </div>
      )}

      {others.length > 0 && (
        <div className={BANNER}>
          <p>
            <strong className="font-semibold">Also sent back to you for this customer:</strong>
          </p>
          <ul>
            {others.map((e) => (
              <li key={e.id}>
                <Link
                  href={`/customers/${customer.id}/renew-papers?returned=${e.id}`}
                  className={BANNER_LINK}
                >
                  {stillToSendWords(e, toSend.get(e.id))[0]}
                  {e.reviewedAt ? ` (sent back ${omanWhen(e.reviewedAt)})` : ''}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {blocked && <div className={BANNER}>{blocked}</div>}

      {missing.length > 0 && (
        <div className={BANNER}>
          <p>
            <strong className="font-semibold">Complete the customer&apos;s details first.</strong>{' '}
            Missing: {missing.join(', ')}.
          </p>
          <p className="mt-1">
            Send the missing details for approval. Once that change is approved, you can send the
            renewed paper.
          </p>
          <Link href={`/customers/${customer.id}/edit`} className={BANNER_LINK}>
            Complete the customer&apos;s details
          </Link>
        </div>
      )}

      {canSend ? (
        <RenewPapersForm
          // A new form when he goes between the pages he sent and an empty one.
          key={fillIn ? `returned:${returned.id}` : 'new'}
          sessionUserId={userId}
          customerId={customer.id}
          onFile={CREDIT_DOCUMENT_KINDS.filter((kind) => filed.some((a) => a.kind === kind))}
          byManager={!isSalesman}
          requests={await requestsSent(userId, customer.id, toSend)}
          merged={await mergedInto(customer.id)}
          returned={fillIn ? { id: returned.id, papers: kept } : undefined}
        />
      ) : (
        <p className="px-4 pt-4 sm:px-6">
          <Link
            href={`/customers/${customer.id}`}
            className="inline-flex min-h-11 items-center text-sm font-medium text-brand-700 hover:underline"
          >
            Back to the customer
          </Link>
        </p>
      )}
    </main>
  );
}
