/**
 * Renewed credit papers (owner decisions 2026-12-19): a salesman or a Manager
 * sends new pages of one or more of the four credit papers
 * (lib/credit-documents.ts CREDIT_DOCUMENT_KINDS) of an EXISTING credit customer.
 *
 * The request is an ordinary CustomerEdit row: process UPDATE, target CUSTOMER,
 * no branch, not a reactivation, `fieldChanges: []`, and one entry per page in
 * `attachmentChanges`. The database freezes that column once the request is sent,
 * and the sealed "request sent" audit row carries a copy of it. No new column.
 *
 * THE DANGER this module exists for: with `fieldChanges: []` the ordinary final
 * approval succeeds and writes nothing. A renewal that is not recognised would
 * be "approved", and its pages never filed. So what says "this is a renewed
 * paper" is written by renewedPaperEntries and read by readRenewedPapers, here
 * and nowhere else, and the reader fails closed: a request that carries the
 * action and is not exactly what the writer makes is 'unreadable', never an
 * ordinary update and never a part of a renewal.
 *
 * Pure: string literals and type-only Prisma imports, so a client component can
 * import it. What needs the database (the SQL and Prisma filters, the pages) is
 * in lib/renewed-papers-db.ts.
 */
import {
  CREDIT_DOCUMENT_KINDS,
  CREDIT_DOCUMENT_LABELS,
  MAX_PAGES_PER_DOCUMENT,
  isCreditDocumentKind,
  type CreditDocumentKind,
} from './credit-documents';

/** What an attachmentChanges entry of a renewed paper says it is. Never 'EVIDENCE' (lib/status-evidence.ts). */
export const RENEWED_PAPER_ACTION = 'RENEWED_PAPER';
/** The shape of an entry. A later shape takes a new number, which this build reads as unreadable. */
const ENTRY_VERSION = 1;
/** An entry holds these and nothing else: no document number, date or name ever goes in. */
const ENTRY_KEYS = ['action', 'attachmentId', 'kind', 'v'];

/** One paper of a request: its kind, and its pages in the order they were sent. */
export type RenewedPaper = { kind: CreditDocumentKind; attachmentIds: string[] };

/** One page, as it is stored in CustomerEdit.attachmentChanges. */
export type RenewedPaperEntry = {
  v: 1;
  action: typeof RENEWED_PAPER_ACTION;
  kind: CreditDocumentKind;
  attachmentId: string;
};

/**
 * What a request is, read for renewed papers:
 *   none        no entry carries the action: an update, a close, a reactivation
 *               or a new customer, handled as it always was;
 *   papers      a renewal, whole and well-formed;
 *   unreadable  it carries the action and is not what renewedPaperEntries makes.
 *               Nobody may decide it (lib/decision-token.ts).
 */
export type RenewedPapersRead =
  | { state: 'none' }
  | { state: 'papers'; papers: RenewedPaper[] }
  | { state: 'unreadable' };

/**
 * The columns of a CustomerEdit row that say whether it is a renewed paper. All
 * of them are required, so a caller that did not load one does not compile.
 */
export type RenewedPaperEdit = {
  process: string;
  target: string;
  isReactivation: boolean;
  branchId: string | null;
  fieldChanges: unknown;
  attachmentChanges: unknown;
};

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** Whether a value that is not an entry (text, a list inside the list) has the action anywhere in it. */
const mentionsAction = (x: unknown): boolean => (JSON.stringify(x) ?? '').includes(RENEWED_PAPER_ACTION);

const isMarked = (entry: unknown): boolean =>
  isRecord(entry) ? entry.action === RENEWED_PAPER_ACTION : mentionsAction(entry);

/**
 * Whether a request's attachmentChanges carries the action at all, well-formed or
 * not. Enough to tell a renewed paper from other work in a list, in a link or in
 * words (lib/returned-work.ts asks the same in SQL: isRenewedPaperSql); never
 * enough to act on one, which takes readRenewedPapers.
 */
export function carriesRenewedPaper(attachmentChanges: unknown): boolean {
  return Array.isArray(attachmentChanges) ? attachmentChanges.some(isMarked) : mentionsAction(attachmentChanges);
}

function isEntry(x: unknown): x is RenewedPaperEntry {
  return (
    isRecord(x) &&
    Object.keys(x).sort().join() === ENTRY_KEYS.join() &&
    x.v === ENTRY_VERSION &&
    x.action === RENEWED_PAPER_ACTION &&
    typeof x.kind === 'string' &&
    isCreditDocumentKind(x.kind) &&
    typeof x.attachmentId === 'string' &&
    x.attachmentId.length > 0
  );
}

/** The one reader of a renewed paper. See RenewedPapersRead for what each answer means. */
export function readRenewedPapers(edit: RenewedPaperEdit): RenewedPapersRead {
  if (!carriesRenewedPaper(edit.attachmentChanges)) return { state: 'none' };
  const entries = edit.attachmentChanges;
  if (
    edit.process !== 'UPDATE' ||
    edit.target !== 'CUSTOMER' ||
    edit.isReactivation !== false ||
    edit.branchId !== null ||
    !Array.isArray(edit.fieldChanges) ||
    edit.fieldChanges.length > 0 ||
    !Array.isArray(entries) ||
    !entries.every(isEntry) ||
    new Set(entries.map((e) => e.attachmentId)).size !== entries.length
  ) {
    return { state: 'unreadable' };
  }
  const papers = CREDIT_DOCUMENT_KINDS.map((kind) => ({
    kind,
    attachmentIds: entries.filter((e) => e.kind === kind).map((e) => e.attachmentId),
  })).filter((p) => p.attachmentIds.length > 0);
  if (papers.some((p) => p.attachmentIds.length > MAX_PAGES_PER_DOCUMENT)) return { state: 'unreadable' };
  return { state: 'papers', papers };
}

/** The papers in the one order they are stored, named and shown in. */
const inOrder = (papers: readonly RenewedPaper[]) =>
  CREDIT_DOCUMENT_KINDS.flatMap((kind) => papers.filter((p) => p.kind === kind));

/** The one writer: what a renewal stores in attachmentChanges. */
export function renewedPaperEntries(papers: readonly RenewedPaper[]): RenewedPaperEntry[] {
  return inOrder(papers).flatMap((p) =>
    p.attachmentIds.map((attachmentId): RenewedPaperEntry => ({
      v: ENTRY_VERSION,
      action: RENEWED_PAPER_ACTION,
      kind: p.kind,
      attachmentId,
    }))
  );
}

/** Every page of the request, paper by paper. */
export function renewedPaperIds(papers: readonly RenewedPaper[]): string[] {
  return inOrder(papers).flatMap((p) => p.attachmentIds);
}

/** Every page that went with a request. None, if it is no renewed paper or cannot be read. */
export function pagesSentWith(edit: RenewedPaperEdit): string[] {
  const read = readRenewedPapers(edit);
  return read.state === 'papers' ? renewedPaperIds(read.papers) : [];
}

/** The papers by name: "Owner's ID card", "Owner's ID card and Tax card", "A, B and C". */
export function renewedPapersLabel(papers: ReadonlyArray<Pick<RenewedPaper, 'kind'>>): string {
  const names = CREDIT_DOCUMENT_KINDS.filter((kind) => papers.some((p) => p.kind === kind)).map(
    (kind) => CREDIT_DOCUMENT_LABELS[kind]
  );
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * What a decision on a renewed paper is bound to (lib/decision-token.ts): the new
 * pages and the pages on file now, each said to be which, so a page that moved
 * from one side to the other is a change too.
 */
export function renewedPaperTokenIds(newIds: readonly string[], currentIds: readonly string[]): string[] {
  return [...newIds.map((id) => `new:${id}`), ...currentIds.map((id) => `old:${id}`)];
}

/** renewedPaperTokenIds of what lib/renewed-papers-db.ts renewedPaperPages read: the page's and the server's one way to it. */
export function renewedPaperPagesTokenIds(
  pages: ReadonlyArray<{ newPages: ReadonlyArray<{ id: string }>; currentPages: ReadonlyArray<{ id: string }> }>
): string[] {
  return renewedPaperTokenIds(
    pages.flatMap((p) => p.newPages.map((a) => a.id)),
    pages.flatMap((p) => p.currentPages.map((a) => a.id))
  );
}

/** Approving in bulk: refused at every step, on the queue and by the server. */
export const RENEWED_PAPER_BULK_REFUSED_MESSAGE =
  'A renewed paper is approved one at a time, from its own page, where the old and the new pages are shown.';

/** A customer on cash terms, when the paper is sent and again when it is to go on file. */
export const RENEWED_PAPER_NOT_CREDIT_MESSAGE =
  'This customer is on cash terms. Credit papers are renewed only for a customer on credit.';

/** Any decision on a request readRenewedPapers cannot read (the words of CHAIN_UNREADABLE_MESSAGE). */
export const RENEWED_PAPER_UNREADABLE_MESSAGE =
  'This renewed-paper request cannot be read, so nothing was done. Tell the system operator: it has to be repaired before anyone can act on it.';

/** Remove, to anyone, while the request the page is on waits for a decision (services/photos.ts). */
export const RENEWED_PAPER_IN_REVIEW_MESSAGE =
  'This page is on a renewed-paper request that is waiting for approval, so it cannot be removed now. If it must change, ask the approver to send the request back.';
