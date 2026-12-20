/**
 * Server half of benchmark item 22 (lib/submission.ts has the owner's decisions).
 *
 * Every field submit may carry a submission id, stored on the CustomerEdit it
 * writes, unique per submitter. When the same id arrives again the request has
 * already landed — the reply to the first attempt was lost — so the submit
 * writes NOTHING and answers with a receipt for the request as it stands now.
 *
 * Two places ask: at the start of the submit (the common retry, long after the
 * first finished), and when the submit FAILS (`answerIfLanded`): a retry that
 * overlapped the first attempt is refused by whatever the first one changed — a
 * unique index the database held it on, a lock, a now-empty diff — and if its
 * own id has landed by then, the receipt is the true answer. Only an id match is
 * a replay. A different payload is a different id, and gets the conflict it
 * always got — never "any open request of mine".
 */
import {
  EditState,
  EditTarget,
  type CustomerStatus,
  type EditProcess,
  type Prisma,
  type PrismaClient,
} from '@prisma/client';
import { ConflictError } from '@/lib/errors';
import { isCreditDocumentKind } from '@/lib/credit-documents';
import { carriesRenewedPaper, renewedPapersLabel } from '@/lib/renewed-papers';
import { omanWhen, type SubmitReceipt } from '@/lib/submission';

type Db = Pick<PrismaClient, 'customerEdit'> | Prisma.TransactionClient;

/** What the earlier request must have been, for its receipt to answer this one. */
export type ReplayExpect = {
  process: EditProcess;
  target?: EditTarget;
  customerId?: string;
  branchId?: string;
  isReactivation?: boolean;
  /** Whether it must have been a renewed paper: one is an UPDATE of the customer too (lib/renewed-papers.ts). */
  paper?: boolean;
  /** A resumed new-customer request names its own row. */
  editId?: string;
};

export async function findReceipt(
  db: Db,
  submittedById: string,
  submissionId: string | undefined,
  expect: ReplayExpect
): Promise<SubmitReceipt | null> {
  if (!submissionId) return null;
  const e = await db.customerEdit.findUnique({
    where: { submittedById_submissionId: { submittedById, submissionId } },
    select: {
      id: true,
      state: true,
      process: true,
      target: true,
      customerId: true,
      branchId: true,
      isReactivation: true,
      attachmentChanges: true,
      submittedAt: true,
      updatedAt: true,
    },
  });
  if (!e) return null;
  const same =
    e.process === expect.process &&
    (expect.target === undefined || e.target === expect.target) &&
    (expect.customerId === undefined || e.customerId === expect.customerId) &&
    (expect.branchId === undefined || e.branchId === expect.branchId) &&
    (expect.isReactivation === undefined || e.isReactivation === expect.isReactivation) &&
    (expect.paper === undefined || carriesRenewedPaper(e.attachmentChanges) === expect.paper) &&
    (expect.editId === undefined || e.id === expect.editId);
  if (!same) {
    // A phone mints a fresh id per payload; the same id for another request is a
    // client bug. Refuse it rather than hand back a receipt for the wrong thing.
    throw new ConflictError(
      'SUBMISSION_ID_REUSED',
      'This submit was confused with another request. Reload the page and submit again.'
    );
  }
  return { editId: e.id, state: e.state, submittedAt: shownTime(e).toISOString(), replayed: true };
}

/**
 * When a request was sent, as the salesman should read it. A draft shows when it
 * was saved: a draft resumed from a sent-back request still carries the previous
 * round's submittedAt, which is not this save.
 */
export function shownTime(e: { state: EditState; submittedAt: Date | null; updatedAt: Date }): Date {
  return e.state === EditState.DRAFT ? e.updatedAt : (e.submittedAt ?? e.updatedAt);
}

/**
 * Run a submit; if it fails after its own id has landed, answer with the receipt.
 * Whatever refused it — the one-open-edit index, the identity lock, "No changes
 * to submit" because the first attempt already applied them — was the first
 * attempt, so the first attempt's receipt is what happened. A failed lookup
 * (the database still down) leaves the original error standing.
 */
export async function answerIfLanded(
  work: () => Promise<SubmitReceipt>,
  receipt: () => Promise<SubmitReceipt | null>
): Promise<SubmitReceipt> {
  try {
    return await work();
  } catch (err) {
    const landed = await receipt().catch(() => null);
    if (landed) return landed;
    throw err;
  }
}

/** A unique violation, however Prisma surfaced it (see services/edits.ts EL-09). */
export function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  const message = err instanceof Error ? err.message : '';
  return code === 'P2002' || /Unique constraint failed/i.test(message);
}

/**
 * The kind of field request a CustomerEdit on an existing customer is. A renewed
 * credit paper (lib/renewed-papers.ts) is stored as an update and is never one:
 * it changes no field, so calling it "your changes" would be wrong everywhere.
 */
export type RequestKind = 'update' | 'close' | 'reactivate' | 'paper';
/** The columns that tell the kind. attachmentChanges is required, so no caller can forget it. */
type KindColumns = { target: EditTarget; isReactivation: boolean; attachmentChanges: unknown };
export function requestKindOf(e: KindColumns): RequestKind {
  if (e.target === EditTarget.BRANCH) return e.isReactivation ? 'reactivate' : 'close';
  return carriesRenewedPaper(e.attachmentChanges) ? 'paper' : 'update';
}

/**
 * Whether approving the customer's pending request replaces a draft saved on the
 * edit form meanwhile — the draft is dropped when the server values it started
 * from change (lib/enrichment-draft.ts), and the "Draft saved" line must say so
 * before, not after. An update changes them. Since owner decision 7
 * (2026-10-07) the CUSTOMER's status follows its branches (lib/customer-status.ts):
 * a reactivation sets a customer that is not ACTIVE now active, and a close that
 * shuts its last open branch closes it — so either changes them too: "stays on
 * this phone" was false there (item 22 review). Said for every such customer,
 * even one with another branch still open or closed — the edit page's branch
 * list is narrowed to the caller's scope and cannot tell, and a spare warning
 * costs less than a lost draft. A renewed paper changes none of them: no field,
 * no branch and no status.
 */
export function pendingReplacesDraft(kind: RequestKind | null, customerStatus: CustomerStatus): boolean {
  return (
    kind === 'update' ||
    (kind === 'reactivate' && customerStatus !== 'ACTIVE') ||
    (kind === 'close' && customerStatus !== 'CLOSED')
  );
}

const KIND_PHRASE: Record<RequestKind, string> = {
  update: 'changes to this customer',
  close: 'request to mark a branch closed',
  reactivate: 'request to reactivate a branch',
  paper: 'renewed-paper request',
};

/** What is waiting, in words; a renewed paper is named, so one for another paper is not taken for this one. */
function kindPhrase(open: KindColumns): string {
  const kind = requestKindOf(open);
  const entries = kind === 'paper' && Array.isArray(open.attachmentChanges) ? open.attachmentChanges : [];
  const label = renewedPapersLabel(
    entries.flatMap((e: { kind?: unknown } | null) =>
      typeof e?.kind === 'string' && isCreditDocumentKind(e.kind) ? [{ kind: e.kind }] : []
    )
  );
  return label ? `${KIND_PHRASE[kind]} (${label})` : KIND_PHRASE[kind];
}

/** What a refused submit was, and so what was not sent. */
const NOT_SENT: Record<RequestKind, string> = {
  update: 'these changes were NOT sent. Send them',
  close: 'this request was NOT sent. Send it',
  reactivate: 'this request was NOT sent. Send it',
  paper: 'this renewed paper was NOT sent. Send it',
};

/**
 * The refusal when a customer's one open request is the salesman's OWN. When it
 * is the same request — same kind, same branch — it is almost certainly this
 * submit's earlier attempt, whose reply was lost and which he has changed since
 * (a new id): say that it arrived. When it is a different request, say what is
 * waiting and that THIS one was not sent — never "yours arrived" for something
 * he did not send (the post-review fix: a pending close read as "your changes
 * already arrived" to a salesman whose update was refused).
 */
export function ownOpenRequestMessage(
  open: KindColumns & { branchId: string | null; submittedAt: Date | null },
  sending: { kind: RequestKind; branchId?: string },
  now: Date = new Date()
): string {
  const at = open.submittedAt ? ` at ${omanWhen(open.submittedAt, now)}` : '';
  const openKind = requestKindOf(open);
  const ofCustomer = openKind === 'update' || openKind === 'paper';
  const sameRequest = openKind === sending.kind && (ofCustomer || open.branchId === sending.branchId);
  if (sameRequest) {
    if (openKind === 'update')
      return `Your changes sent${at} already arrived and are waiting for approval. Anything you changed since was not sent — send it once they are decided.`;
    const arrived = `Your ${kindPhrase(open)}, sent${at}, already arrived and is waiting for review.`;
    // A page or a paper added since the first try, or a paper sent from another tab, is
    // not in it: "already arrived" alone read as if it were (review, 2026-12-19). And a
    // page that missed it must not be sent alone later: it would replace the whole paper.
    return openKind === 'paper'
      ? `${arrived} Anything you added or changed since was NOT sent. Once that request is decided you can send another paper. To add a page to a paper you sent, take all its pages again.`
      : `${arrived} It must be decided before you can send another.`;
  }
  const waiting = openKind === 'update' ? 'are still waiting for approval' : 'is still waiting for review';
  return `Your ${kindPhrase(open)}, sent${at}, ${waiting}, so ${NOT_SENT[sending.kind]} once that is decided.`;
}

/**
 * He sends pages again that had arrived: no answer came, and the request was decided before
 * he tried again from the same screen. "A page is already on another record. Take it again"
 * had him photograph a paper that was on file (third review, 2026-12-20).
 */
export function ownArrivedPaperMessage(
  sent: KindColumns & { state: EditState; submittedAt: Date | null },
  now: Date = new Date()
): string {
  const at = sent.submittedAt ? ` at ${omanWhen(sent.submittedAt, now)}` : '';
  const since: Record<EditState, string> = {
    APPROVED: 'was approved',
    NEEDS_CORRECTION: 'was sent back to you',
    SUBMITTED: 'is waiting for review',
    REJECTED: 'was closed',
    DRAFT: 'was closed',
  };
  return `Your ${kindPhrase(sent)}, sent${at}, already arrived and ${since[sent.state]}. Anything you added or changed since was NOT sent. Open the customer again and start from there.`;
}

/** SOMEBODY ELSE's waiting request, by kind, when a renewed paper is on either side of the refusal. */
const OTHERS_PHRASE: Record<RequestKind, string> = {
  update: 'A change to this customer',
  close: 'A request to mark a branch closed',
  reactivate: 'A request to reactivate a branch',
  paper: 'A renewed credit paper of this customer',
};

/**
 * The refusal when a customer's one open request is SOMEBODY ELSE'S. For an
 * update, a close or a reactivation refused by another of them, the words it
 * always had. A renewed paper on either side is named (owner decisions
 * 2026-12-19): "a submitted edit is pending" would send him looking for a change
 * nobody made, and one who sends a paper is told what holds it and, with
 * `sentBy`, whose it is. `open` is null when it was decided in the meantime.
 */
export function othersOpenRequestMessage(
  open: KindColumns | null,
  sending: RequestKind,
  sentBy?: string
): string {
  const openKind = open ? requestKindOf(open) : null;
  if (openKind !== null && (openKind === 'paper' || sending === 'paper')) {
    const by = sentBy ? `, sent by ${sentBy},` : '';
    return `${OTHERS_PHRASE[openKind]}${by} is waiting for approval, so ${NOT_SENT[sending]} once that is decided.`;
  }
  return sending === 'update'
    ? 'A submitted edit is already pending review for this customer.'
    : 'This customer already has a pending change awaiting review. That must be approved or rejected before you can submit another.';
}

/**
 * The edit page's banner when the customer's open request is the salesman's own
 * — after a lost reply, reloading the page is how he learns his submit landed.
 * It names what is waiting: a pending close is not "your changes". It does not
 * invite a draft: approving the pending changes replaces one saved meanwhile.
 */
export function ownPendingBanner(
  open: KindColumns & { submittedAt: Date | null },
  now: Date = new Date()
): string {
  const at = open.submittedAt ? ` at ${omanWhen(open.submittedAt, now)}` : '';
  return requestKindOf(open) === 'update'
    ? `Your changes sent${at} arrived and are waiting for approval. You cannot submit again until they are decided.`
    : `Your ${kindPhrase(open)}, sent${at}, is waiting for review. You cannot submit changes until it is decided.`;
}
