/**
 * REL-04: running a batch of actions without losing the results.
 *
 * The bulk approve and reject loops called the single-item action and collected
 * `{ok:false}` results — which handles a business-rule rejection fine. What it
 * did not handle is a THROW. `runAction` re-throws anything that is not an
 * AppError, that escapes the loop, the outer `runAction` re-throws it again,
 * and the client awaits a rejected promise inside a transition with no catch.
 * The banner never renders.
 *
 * The damage is not the missing banner. Each item commits independently, so an
 * approver who selects twenty edits and hits a throw on the seventh has
 * approved six customers, been shown nothing at all, and will reasonably assume
 * none of it worked and try again.
 *
 * Two rules, then:
 *   1. One item can never take the batch down. A throw is recorded as that
 *      item's failure and the loop continues.
 *   2. The loop stops before the serverless function does. Fifty items at a
 *      couple of seconds each will outlive a 60-second limit, and a killed
 *      function loses the result for everything it had already committed — the
 *      same failure by a different route. Items past the budget are reported as
 *      not attempted, so the approver knows to run it again rather than
 *      wondering which half worked.
 */

/** `decided`: on ALREADY_DECIDED, the decision that stands (lib/errors.ts AlreadyDecidedError). */
export type BulkFailure = { editId: string; code: string; message: string; decided?: string };

export type BulkOutcome = {
  successes: string[];
  failures: BulkFailure[];
  /** Selected, never started: the time budget ran out first. */
  notAttempted: string[];
};

export type BulkItemResult = { ok: true } | { ok: false; code: string; message: string; decided?: string };

/**
 * The most requests one bulk approve or reject may carry. The server refuses a
 * longer list (readBulkDecisions in services/edits.ts) and the queue's Select all
 * stops here (BulkApprovalQueue), so both read this one value: the old Select all
 * picked every card on the page — up to 200 — and the server then refused all of
 * them as "Validation failed". This module has no imports, so the client
 * component can share it; services/edits.ts is 'use server' and may export only
 * async functions.
 */
export const BULK_DECISION_LIMIT = 50;

/** The refusal of a longer list: says what to do, not only that it failed. */
export const BULK_DECISION_LIMIT_MESSAGE = `At most ${BULK_DECISION_LIMIT} requests per bulk action — select ${BULK_DECISION_LIMIT} or fewer.`;

/**
 * Owner decision 2026-10-05 (X-APPR-1(a): no): a credit application is approved
 * one at a time, from its own review page, at every step — never by bulk approve.
 * The queue offers no tick box for one (BulkApprovalQueue), so from the app it is
 * approved or rejected on its own page; the server also refuses it inside a bulk
 * approve (approveEditCore, BULK_RUN_FIELD). The server does not refuse it inside
 * a bulk REJECT: a rejection grants nothing.
 *
 * A renewed paper is kept out of bulk approval the same way, at every step, and the
 * server does not refuse it inside a bulk reject either. Built so; the owner was not
 * asked (04-PENDING-WORK A10). Its message is with the rest of its words:
 * lib/renewed-papers.ts RENEWED_PAPER_BULK_REFUSED_MESSAGE.
 */
export const CREDIT_BULK_REFUSED_MESSAGE =
  'Credit applications are approved one at a time: open it, check the documents and the figures, then approve it there.';

/**
 * Owner decision 2026-10-08: at the last step of a new-customer request the
 * Accountant creates the customer in Temix and types its Temix code before he
 * approves (lib/temix-code.ts), so each one is approved on its own page. The
 * queue gives such a card a lock instead of a tick box (BulkApprovalQueue), and
 * approveEditCore refuses one inside a bulk approve (BULK_RUN_FIELD). A cash
 * request at the Supervisor step is still bulk-approved.
 */
export const TEMIX_CODE_BULK_REFUSED_MESSAGE =
  'A new customer at its last step is approved one at a time: open it, enter its Temix code, then approve it there.';

/**
 * Code review 2026-11-10, finding 21: a decision sent, and no answer came back (a
 * weak signal, a dropped connection). The server may have saved some or all of
 * it, so the screen must not say "failed" or "nothing was processed": it says
 * what is known. Shown by the bulk queue only. The single-request page
 * (app/(app)/approvals/[id]/ApproveRejectActions.tsx) still shows the browser's
 * own error in place (e.g. "Failed to fetch"); changing that is a separate
 * decision. A second tap is safe on both, because the server answers "Your
 * decision already arrived" for a decision it already has (services/edits.ts,
 * lib/already-decided.ts — a second tap that loses the claim to the first
 * included).
 */
export const NO_ANSWER_MESSAGE = 'No answer — reload to see what was decided.';

/**
 * Code review 2026-11-10, finding 21, second round: in a batch sent again after
 * "No answer", the requests whose decision had already arrived come back with
 * this code (lib/already-decided.ts ALREADY_DECIDED_CODE; a unit test keeps
 * the two equal — this module has no imports, so the client can share it).
 * They did not fail: the approver's decision is in. The banner counts them
 * apart, in these words, so "failed" means failed.
 */
export const BULK_ALREADY_DECIDED_CODE = 'ALREADY_DECIDED';
export const ALREADY_DECIDED_BY_YOU = 'already decided by you';

/**
 * Third round: what a bulk batch asks for, as the decision ledger records it
 * (EditApproval.decision). A request "already decided by you" counts as done
 * only when the decision that stands is this one.
 */
export type BulkAsked = 'APPROVED' | 'REJECTED';
export const ALREADY_DECIDED_OTHERWISE = 'already decided otherwise by you';

/** The line said before each request whose standing decision is not the batch's. */
export function notByThisBatch(asked: BulkAsked): string {
  return asked === 'APPROVED' ? 'Not approved by this batch.' : 'Not rejected by this batch.';
}

/** How many lines of each kind the banner lists before it says how many more. */
export const BULK_LINES_SHOWN = 5;

/**
 * A batch's failures, split: decisions that had already arrived and are what
 * this batch asked for (`arrived`), decisions that had already arrived but are
 * NOT what it asked for (`otherwise`: say he had sent it back, and now
 * bulk-approved it), and real failures. Third round: an already-decided request
 * whose standing decision is not known is put with `otherwise`, so the banner is
 * green only when everything the batch asked for is what stands.
 */
export function splitBulkFailures<F extends { code: string; decided?: string }>(
  failures: F[],
  asked: BulkAsked
): { arrived: F[]; otherwise: F[]; failed: F[] } {
  const already = (f: F) => f.code === BULK_ALREADY_DECIDED_CODE;
  return {
    arrived: failures.filter((f) => already(f) && f.decided === asked),
    otherwise: failures.filter((f) => already(f) && f.decided !== asked),
    failed: failures.filter((f) => !already(f)),
  };
}

/**
 * The banner's first line: "2 processed, 3 already decided by you, 1 already
 * decided otherwise by you, 1 failed, 4 not attempted — run it again to finish."
 */
export function bulkHeadline(counts: {
  processed: number;
  arrived: number;
  otherwise?: number;
  failed: number;
  notAttempted: number;
}): string {
  const otherwise = counts.otherwise ?? 0;
  return (
    `${counts.processed} processed` +
    (counts.arrived > 0 ? `, ${counts.arrived} ${ALREADY_DECIDED_BY_YOU}` : '') +
    (otherwise > 0 ? `, ${otherwise} ${ALREADY_DECIDED_OTHERWISE}` : '') +
    (counts.failed > 0 ? `, ${counts.failed} failed` : '') +
    (counts.notAttempted > 0 ? `, ${counts.notAttempted} not attempted — run it again to finish` : '') +
    '.'
  );
}

/** Set by bulkApproveEditsAction on each item it hands to approveEditAction. */
export const BULK_RUN_FIELD = 'viaBulk';

/**
 * How long a bulk loop may keep starting new items.
 *
 * Vercel functions are capped at 60s (`vercel.json`). The budget stops well
 * short so the item already in flight, plus the response, still fit.
 */
export function bulkBudgetMs(): number {
  const raw = Number(process.env.BULK_BUDGET_MS);
  if (!Number.isFinite(raw) || raw <= 0) return 40_000;
  return Math.min(Math.max(raw, 5_000), 55_000);
}

export async function runBulk(
  ids: string[],
  perItem: (id: string) => Promise<BulkItemResult>,
  opts: {
    budgetMs?: number;
    /** Injectable for tests; defaults to the wall clock. */
    now?: () => number;
    onItemError?: (id: string, err: unknown) => void;
  } = {}
): Promise<BulkOutcome> {
  const now = opts.now ?? Date.now;
  const budgetMs = opts.budgetMs ?? bulkBudgetMs();
  const startedAt = now();

  const successes: string[] = [];
  const failures: BulkFailure[] = [];
  const notAttempted: string[] = [];

  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i]!;
    // Check before starting, never mid-item: an item that has begun must be
    // allowed to finish so it either commits and is reported, or fails and is
    // reported. Abandoning it is how you get a commit nobody knows about.
    if (i > 0 && now() - startedAt >= budgetMs) {
      notAttempted.push(...ids.slice(i));
      break;
    }
    try {
      const res = await perItem(id);
      if (res.ok) successes.push(id);
      else
        failures.push({
          editId: id,
          code: res.code,
          message: res.message,
          ...(typeof res.decided === 'string' ? { decided: res.decided } : {}),
        });
    } catch (err) {
      opts.onItemError?.(id, err);
      failures.push({
        editId: id,
        code: (err as { code?: string })?.code ?? 'UNKNOWN',
        message:
          err instanceof Error && err.message
            ? err.message
            : 'This one failed unexpectedly and was skipped.',
      });
    }
  }

  return { successes, failures, notAttempted };
}
