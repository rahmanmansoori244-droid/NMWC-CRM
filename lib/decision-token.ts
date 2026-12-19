/**
 * N01 (auditor recheck, 2026-09-27): an approval or a rejection is bound to the
 * request as the reviewer saw it, not as the server finds it.
 *
 * Approve and reject used to send only the edit id. The server reloaded the row
 * and built its compare-and-set claim from that fresh row, so the claim guarded
 * only the milliseconds between the reload and the write. A Finance Manager's
 * tab opened on a cycle-1 request for OMR 400 approved the cycle-2 correction for
 * OMR 10,000 / 90 days that it had never displayed.
 *
 * Every page that offers a decision now renders this token from the same row it
 * renders, and every decision sends it back. The server refuses a token that
 * does not match the row (STALE_VIEW), and builds the claim's WHERE from the
 * token rather than from the row it reloaded, so the check and the write are
 * one statement (services/edits.ts; pinned by tests/unit/cron-run-history.test.ts).
 *
 * What it binds, and why that is the whole payload:
 *   cycle            A CREATE request's drafts and credit figures are rewritten
 *                    only while it is NOT submitted (services/creates.ts refuses
 *                    a SUBMITTED row), and every return to SUBMITTED bumps the
 *                    cycle (resolveCycleOnSubmit). An UPDATE row's fieldChanges,
 *                    and the branches its submit was gated on (submitGate, F05),
 *                    never change once submitted. So the cycle is the payload
 *                    revision.
 *   stepIndex +      The visit to the step: a step-back and a re-advance return
 *   stageEnteredAt   to the same index in the same cycle, with a new entry time.
 *                    Null on rows older than the stage columns, and bound as null.
 *   creditLimit +    The requested figures, as the bulk queue card shows them
 *   paymentTermDays  (X-APPR-1). Bound explicitly as well, so a finance decision
 *                    is tied to the numbers on screen even if the invariant above
 *                    is ever broken.
 *   guarantees       A CREATE request, and a renewed paper (below); null on every
 *                    other UPDATE. On a CREATE: a digest of the
 *                    sorted ids of its live decision-bound documents as the page
 *                    rendered them — the guarantees, and since owner decisions
 *                    2026-10-11 the four credit documents and the signed credit
 *                    application (lib/credit-documents.ts DECISION_BOUND_KINDS).
 *                    They are attachments, not columns, and a Manager or the
 *                    Steward can still Remove one while the request is SUBMITTED
 *                    (the salesman cannot: services/photos.ts), which changes
 *                    neither the cycle nor the row — so a decision made on a page
 *                    showing two could land on a request with one. The claim
 *                    cannot compare them; assertGuaranteesAsViewed re-reads them
 *                    inside the decision transaction instead. The Finance
 *                    Manager's decision, and every one after it, is so bound to
 *                    the signed application he saw. A request with guarantees
 *                    only digests exactly as before (same ids, same hash), so a
 *                    page rendered before the change still decides. The names
 *                    (guarantees, guaranteeDigest, assertGuaranteesAsViewed) are
 *                    kept to limit churn; they mean every decision-bound document.
 *                    A renewed paper (owner decisions 2026-12-19,
 *                    lib/renewed-papers.ts), an UPDATE whose whole content is
 *                    pages: at every step, a digest of its new pages and of the
 *                    pages on the customer's file they are to replace, each said
 *                    to be which (renewedPaperTokenIds). The approver compared
 *                    the two, so either one changing is a page he did not see.
 *
 * Not bound: live photo slots of an UPDATE's customer (EL-04 re-checks those at
 * approval), and the CREATE drafts' photos (finalize re-checks those).
 *
 * It is not signed. It is the reviewer's own statement of what they looked at;
 * a hand-made token that matches the row is exactly what reloading the page
 * gives, and the authorization gate runs before it is compared.
 */
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ConflictError, ValidationError, type ConflictMeta } from './errors';
import { DECISION_BOUND_KINDS } from './credit-documents';
import { logger } from './logger';
import {
  RENEWED_PAPER_UNREADABLE_MESSAGE,
  readRenewedPapers,
  renewedPaperPagesTokenIds,
  type RenewedPaperEdit,
  type RenewedPapersRead,
} from './renewed-papers';
import { renewedPaperPages } from './renewed-papers-db';

export const STALE_VIEW_CODE = 'STALE_VIEW';
export const STALE_VIEW_MESSAGE =
  'This request changed since you opened it. Reload the page and review it again.';
/** No token, or not one this build wrote: a page rendered before the change, or a hand-made call. */
export const MISSING_TOKEN_MESSAGE =
  'This page is out of date. Reload it and review the request again.';

/** What the reviewer was shown, as the claim compares it. */
export type DecisionView = {
  cycle: number;
  stepIndex: number;
  stageEnteredAt: Date | null;
  /** OMR with three decimals, exactly as the approval screens print it. */
  creditLimit: string | null;
  paymentTermDays: number | null;
  /**
   * CREATE: guaranteeDigest of the live decision-bound document ids the page
   * rendered. A renewed paper: guaranteeDigest of its renewedPaperTokenIds. Any
   * other UPDATE: null.
   */
  guarantees: string | null;
};

/**
 * The columns of a CustomerEdit row the token is made from. Those that say
 * whether it is a renewed paper are optional, so that a page deciding only
 * new-customer requests need not load them. A page that shows a renewed paper
 * and leaves one out renders a token that states no pages, which the server
 * refuses; never one it wrongly accepts.
 */
export type DecisionRow = {
  /** EditProcess: a CREATE request carries guarantee documents. */
  process: string;
  cycle: number;
  currentStepIndex: number;
  stageEnteredAt: Date | null;
  /** Prisma.Decimal on a real row; a number is accepted too. Both have toFixed. */
  requestedCreditLimit: { toFixed(dp: number): string } | null;
  requestedPaymentTermDays: number | null;
} & Partial<Omit<RenewedPaperEdit, 'process'>>;

/**
 * The same row as the server decides on it. It must have read attachmentChanges:
 * without it a renewed paper reads as an ordinary update, and its approval files
 * nothing. The other columns may be missing only because a paper without one of
 * them is unreadable, and refused.
 */
export type DecidedRow = { attachmentChanges: unknown };

/**
 * The live decision-bound documents of a request (DECISION_BOUND_KINDS), as one
 * value: order-free (sorted here, so a page and the server need not agree on an
 * ORDER BY), and short enough for a token whatever the count.
 */
export function guaranteeDigest(ids: readonly string[]): string {
  return createHash('sha256')
    .update([...ids].sort().join('\n'))
    .digest('hex');
}

/**
 * The requested credit limit as the approval screens show it, and as the token
 * carries it: one formatter for both, so what is bound is what was printed.
 * Decimal(14,3) never needs an exponent, and toFixed never uses one for it.
 */
export function formatRequestedLimit(v: { toFixed(dp: number): string } | null): string | null {
  return v == null ? null : v.toFixed(3);
}

type PaperColumns = Pick<DecisionRow, 'process'> & Partial<RenewedPaperEdit>;

const isCreate = (row: Pick<DecisionRow, 'process'>) => row.process === 'CREATE';

/** A column that was not loaded is undefined, which readRenewedPapers does not take for its value. */
const papersOf = (row: PaperColumns): RenewedPapersRead => readRenewedPapers(row as RenewedPaperEdit);

/** The requests whose documents a decision is bound to: a new customer's, and a renewed paper's. */
const bindsDocuments = (row: PaperColumns) => isCreate(row) || papersOf(row).state === 'papers';

/**
 * The view a page shows: the row, and the documents it rendered.
 *   - A CREATE request: the ids of its live decision-bound documents, read with
 *     decisionBoundWhere, the same rule as the server.
 *   - A renewed paper: renewedPaperPagesTokenIds of the pages it rendered, read
 *     with lib/renewed-papers-db.ts renewedPaperPages, the server's own reader.
 *   - Any other UPDATE has none, and whatever is passed is ignored.
 */
export function decisionView(row: DecisionRow, guaranteeIds: readonly string[]): DecisionView {
  return {
    cycle: row.cycle,
    stepIndex: row.currentStepIndex,
    stageEnteredAt: row.stageEnteredAt,
    creditLimit: formatRequestedLimit(row.requestedCreditLimit),
    paymentTermDays: row.requestedPaymentTermDays,
    guarantees: bindsDocuments(row) ? guaranteeDigest(guaranteeIds) : null,
  };
}

export function serializeDecisionToken(v: DecisionView): string {
  return JSON.stringify({
    // 2: the guarantees were added. A page rendered before that has no way to
    // state them, so its token is refused as out of date and the page reloaded.
    v: 2,
    cycle: v.cycle,
    step: v.stepIndex,
    // Milliseconds: timestamp(3) and a JS Date agree exactly; a string would not.
    stage: v.stageEnteredAt ? v.stageEnteredAt.getTime() : null,
    limit: v.creditLimit,
    days: v.paymentTermDays,
    g: v.guarantees,
  });
}

/** The token a page renders for the row it is showing and the decision-bound documents it rendered. */
export function decisionTokenFor(row: DecisionRow, guaranteeIds: readonly string[]): string {
  return serializeDecisionToken(decisionView(row, guaranteeIds));
}

const int = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x);
// Decimal(14,3): up to eleven integer digits, and always three decimals from toFixed(3).
const LIMIT = /^-?\d{1,11}\.\d{3}$/;
// guaranteeDigest: SHA-256, lower-case hex.
const DIGEST = /^[0-9a-f]{64}$/;

/** The view a token states, or null for anything this module did not write. */
export function parseDecisionToken(raw: unknown): DecisionView | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 300) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const t = o as Record<string, unknown>;
  if (t.v !== 2 || !int(t.cycle) || !int(t.step)) return null;
  if (t.stage !== null && !int(t.stage)) return null;
  if (t.limit !== null && !(typeof t.limit === 'string' && LIMIT.test(t.limit))) return null;
  if (t.days !== null && !int(t.days)) return null;
  if (t.g !== null && !(typeof t.g === 'string' && DIGEST.test(t.g))) return null;
  const stage = t.stage === null ? null : new Date(t.stage as number);
  // A safe integer can still lie outside the Date range; an Invalid Date in a
  // Prisma WHERE is a thrown error, not a refusal.
  if (stage && Number.isNaN(stage.getTime())) return null;
  return {
    cycle: t.cycle,
    stepIndex: t.step,
    stageEnteredAt: stage,
    creditLimit: t.limit as string | null,
    paymentTermDays: t.days as number | null,
    guarantees: t.g as string | null,
  };
}

/** The parts of two views the request row itself carries. */
function sameColumns(a: DecisionView, b: DecisionView): boolean {
  return (
    a.cycle === b.cycle &&
    a.stepIndex === b.stepIndex &&
    (a.stageEnteredAt?.getTime() ?? null) === (b.stageEnteredAt?.getTime() ?? null) &&
    a.creditLimit === b.creditLimit &&
    a.paymentTermDays === b.paymentTermDays
  );
}

export function sameDecisionView(a: DecisionView, b: DecisionView): boolean {
  return sameColumns(a, b) && a.guarantees === b.guarantees;
}

/** Every decision entry point reads its token through this: none means reload. */
export function readDecisionToken(formData: FormData): DecisionView {
  const view = parseDecisionToken(formData.get('decisionToken'));
  if (!view) throw new ValidationError({ decisionToken: MISSING_TOKEN_MESSAGE }, MISSING_TOKEN_MESSAGE);
  return view;
}

/** A token states documents exactly when the request is one whose documents a decision is bound to. */
const guaranteesStatedRight = (expected: DecisionView, row: PaperColumns) =>
  (expected.guarantees !== null) === bindsDocuments(row);

/**
 * A request that says it is a renewed paper and cannot be read as one: refused,
 * to everyone and for a rejection too, as a request whose approval steps cannot
 * be read is (lib/approval-chains.ts CHAIN_UNREADABLE). Taken for an ordinary
 * update it would be approved and file nothing. No form sends one, so the row
 * has to be looked at.
 */
function refuseUnreadablePaper(lost: ConflictMeta | undefined): never {
  logger.error({ editId: lost?.entityId }, 'renewed_paper.unreadable');
  throw new ConflictError('RENEWED_PAPER_UNREADABLE', RENEWED_PAPER_UNREADABLE_MESSAGE, lost);
}

/**
 * Refuse a decision made on a view of the request that is no longer current.
 * Call it AFTER the authorization gate: before it, a caller with no right to the
 * request could tell STALE_VIEW from FORBIDDEN and so test guesses of its cycle,
 * step and requested credit figures one call at a time.
 *
 * This compares the row. The guarantees are compared by assertGuaranteesAsViewed,
 * inside the decision transaction; here only their presence is: a CREATE or
 * renewed-paper token that states none, or any other UPDATE token that states
 * some, is refused now. So is a renewed paper that cannot be read.
 */
export function assertDecisionView(expected: DecisionView, row: DecisionRow & DecidedRow, lost?: ConflictMeta): void {
  if (papersOf(row).state === 'unreadable') refuseUnreadablePaper(lost);
  if (!sameColumns(expected, decisionView(row, [])) || !guaranteesStatedRight(expected, row)) {
    throw new ConflictError(STALE_VIEW_CODE, STALE_VIEW_MESSAGE, staleViewMeta(lost, expected, row));
  }
}

/**
 * Gap 22 (part C): a decision made on a page the request has moved past is the
 * losing side of a race (another reviewer, a send-back, a withdraw). With the
 * caller's `lost` (who and on what) it is recorded as a CONFLICT row by
 * runAction: the stage the page showed, and the stage the request is at now.
 */
function staleViewMeta(
  lost: ConflictMeta | undefined,
  expected: DecisionView,
  row: Pick<DecisionRow, 'cycle' | 'currentStepIndex'> | null,
  fields?: string[]
): ConflictMeta | undefined {
  if (!lost) return undefined;
  return {
    ...lost,
    expectedVersion: `cycle ${expected.cycle} step ${expected.stepIndex}`,
    ...(row ? { liveVersion: `cycle ${row.cycle} step ${row.currentStepIndex}` } : {}),
    ...(fields ? { fields } : {}),
  };
}

/**
 * The decision-bound documents of one request, as every page that renders a
 * decision token reads them: live, claimed by the request, of a
 * DECISION_BOUND_KINDS kind. The server's FOR SHARE read below is its SQL twin.
 */
export function decisionBoundWhere(editId: string | { in: string[] }) {
  return {
    editId,
    kind: { in: [...DECISION_BOUND_KINDS] },
    deletedAt: null,
  } satisfies Prisma.AttachmentWhereInput;
}

/**
 * Refuse a decision on a CREATE request whose live decision-bound documents are
 * not the ones the reviewer's page rendered, or on a renewed paper whose new
 * pages, or whose pages on the customer's file, are not. Nothing to read for any
 * other UPDATE.
 *
 * Call it inside the decision transaction, straight after the claim. There, the
 * claim holds the request's row lock, so no other decision on this request can
 * be reading these rows at the same time; and FOR SHARE locks the live guarantee
 * rows until the transaction ends. Remove soft-deletes one with an UPDATE, which
 * needs that row's lock: a Remove that committed first is seen here, one still
 * in flight is waited for and then seen (the row no longer matches), and one
 * that starts later waits until this decision has committed. So the decision
 * lands on exactly the guarantees it was made on, or on nothing. The request row
 * first, then its attachments: the order finalize (binding these same rows) and
 * the salesman's resubmit already take. A refusal throws, and the transaction —
 * the claim with it — rolls back.
 *
 * A renewed paper's pages are read plainly, with no row lock. Half of them are on
 * the CUSTOMER, and Remove locks the customer before it touches a page, while
 * this runs with the request claimed and the customer not yet locked: a lock on
 * those pages here could deadlock with it. So a Remove still in flight is not
 * seen here. That is enough for the steps that write nothing to the customer; the
 * last step reads both sets again, locked, under the customer's lock, before it
 * files anything (lib/renewed-papers-apply.ts).
 */
export async function assertGuaranteesAsViewed(
  tx: Pick<Prisma.TransactionClient, '$queryRaw' | 'attachment'>,
  edit: { id: string; customerId?: string | null } & PaperColumns & DecidedRow,
  expected: DecisionView,
  /** Gap 22 (part C): who decides, on what (staleViewMeta). */
  lost?: ConflictMeta
): Promise<void> {
  const paper = papersOf(edit);
  if (paper.state === 'unreadable') refuseUnreadablePaper(lost);
  if (!guaranteesStatedRight(expected, edit)) {
    throw new ConflictError(STALE_VIEW_CODE, STALE_VIEW_MESSAGE, staleViewMeta(lost, expected, null));
  }
  let liveIds: string[];
  if (paper.state === 'papers') {
    // Nothing would say which pages are on file. No such row is ever written.
    if (!edit.customerId) refuseUnreadablePaper(lost);
    liveIds = renewedPaperPagesTokenIds(
      await renewedPaperPages(tx, { editId: edit.id, customerId: edit.customerId, papers: paper.papers })
    );
  } else if (isCreate(edit)) {
    // "kind"::text: the kinds are bound as text parameters, which an enum column
    // does not compare with directly.
    const live = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT "id" FROM "Attachment" WHERE "editId" = ${edit.id} AND "kind"::text IN (${Prisma.join([...DECISION_BOUND_KINDS])}) AND "deletedAt" IS NULL FOR SHARE`;
    liveIds = live.map((r) => r.id);
  } else return;
  if (guaranteeDigest(liveIds) !== expected.guarantees) {
    throw new ConflictError(STALE_VIEW_CODE, STALE_VIEW_MESSAGE, staleViewMeta(lost, expected, null, ['guarantees']));
  }
}
