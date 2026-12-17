/**
 * The document-expiry worker's rules: pure, no database, no storage, no clock
 * of its own. docs/DOCUMENT-EXPIRY-WORKER.md describes the worker; every
 * business choice below is the delivered behaviour, kept as it was and listed
 * there as an owner decision. None of it is approved yet.
 */
import { createHash } from 'node:crypto';
import { CREDIT_DOCUMENT_KINDS, MAX_PAGES_PER_DOCUMENT } from '../../lib/credit-documents';
import { normalizeCR } from '../../lib/cr';
import { omanDateISO } from '../../lib/tz';
import { z } from 'zod';

/**
 * The notice the worker leaves the Data Steward (NotificationKind DOCUMENT_EXPIRY).
 * OFF in the build that ships the enum value (migration
 * 20261217120000_notification_document_expiry): an older Prisma client throws on
 * a kind it does not know, so the build that READS the value must be
 * production's rollback target before any build WRITES it, exactly as
 * TEMIX_DAILY_SUMMARY was rolled out (lib/temix-daily-policy.ts). While this is
 * false main.ts refuses EXPIRY_MODE=notify; preview mode writes no notice and is
 * not affected. Turning it on is its own one-line commit, deployed only after
 * this build has served production and passed smoke, and only once the owner
 * has approved the feature (docs/DOCUMENT-EXPIRY-WORKER.md).
 */
export const DOCUMENT_EXPIRY_NOTIFY_ENABLED = false;

/**
 * Whether a recognised document whose own number could not be read on any page
 * gets a review notice. The delivered behaviour (it does); whether a
 * number-only problem should notify at all is the owner's decision.
 */
export const REVIEW_WHEN_NUMBER_UNREADABLE = true;

/** The production photo bucket: lib/r2.ts's default (pinned by a unit test). */
export const PRODUCTION_PHOTO_BUCKET = 'nmwc-photos';

/** The largest stored picture the worker will fetch and hand to the reader (bytes). */
export const MAX_PICTURE_BYTES = 12_000_000;

/** How long a page is held after a failure that is not about the picture: 6 h, 24 h, 72 h, then 7 days. */
export const HOLD_HOURS = [6, 24, 72, 168] as const;

/** The wall-clock limit of one run (minutes): default, and the range main.ts accepts. */
export const MAX_MINUTES_DEFAULT = 40;
export const MAX_MINUTES_RANGE = [1, 45] as const;

/** The documents read, in this order (delivered choice: the CR and the four credit documents). */
export const slots = ['CR', ...CREDIT_DOCUMENT_KINDS] as const;
export type Slot = (typeof slots)[number];

/** What a notice calls each slot: never the raw enum name. */
export const labels: Record<Slot, string> = {
  CR: 'Commercial registration',
  ID_CARD: 'Owner ID',
  VAT_CERT: 'VAT certificate',
  TAX_CARD: 'Tax card',
  MEMBERSHIP_CERT: 'Chamber membership',
};

/**
 * The slots whose reading compares the CR number it finds with the customer's
 * (scan.py compares it on every kind but the ID card). Only these slots carry the
 * comparison value into the revision.
 */
export const COMPARES_CR: ReadonlySet<Slot> = new Set<Slot>([
  'CR',
  'VAT_CERT',
  'TAX_CARD',
  'MEMBERSHIP_CERT',
]);

/**
 * A refusal by the worker itself, with a fixed message: main.ts prints it as it
 * is. For a missing or invalid setting the message names the variable, never its
 * value. Nothing else the worker throws is printed beyond its class and code.
 */
export class ExpiryRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpiryRefusal';
  }
}

const iso = z
  .string()
  .regex(/^(19|20|21)\d\d-\d\d-\d\d$/)
  .refine((v) => Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);

/**
 * What scan.py prints for one page (exit code 0), and nothing else:
 *   dates       the printed expiry dates it found (ISO), none when `wrong`
 *   wrong       a known document of another kind than the slot
 *   mismatch    the CR number it read differs from the one passed in
 *   blank       nothing to read on the page
 *   recognised  a known document type was detected
 *   number      that document's own number was found (false when not recognised)
 */
export const resultSchema = z
  .object({
    dates: z.array(iso).max(16),
    wrong: z.boolean(),
    mismatch: z.boolean(),
    blank: z.boolean(),
    recognised: z.boolean(),
    number: z.boolean(),
  })
  .strict();
export type Reading = z.infer<typeof resultSchema>;

/**
 * A page the worker will never read again for this revision: a content result,
 * not a failure. `picture` = the reader refused the picture itself (scan.py exit
 * code 3); `format` / `size` = the worker's own refusal before any read.
 */
export const refusalCauses = ['picture', 'format', 'size'] as const;
export type RefusalCause = (typeof refusalCauses)[number];
/** A whole document the worker does not read. */
export type DocumentRefusal = 'pages' | 'sets';

/** What the reading cache holds for one page of one revision. */
export const cachedSchema = z.union([
  z.object({ reading: resultSchema }).strict(),
  z.object({ refused: z.enum(refusalCauses) }).strict(),
]);
export type Cached = z.infer<typeof cachedSchema>;

const REFUSAL_TEXT: Record<RefusalCause | DocumentRefusal, string> = {
  picture: 'picture cannot be read by the checker',
  format: 'picture is not a JPEG, PNG or WebP file',
  size: 'picture is empty or too large for the checker',
  pages: `more than ${MAX_PAGES_PER_DOCUMENT} pages on file`,
  sets: 'more than one set of this document is on file',
};

export const digest = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/**
 * The value scan.py compares the CR number it reads with: the customer's CR
 * number through lib/cr.ts normalizeCR, passed only when it is ASCII digits and
 * nothing else; otherwise null (no comparison rather than a guess). Leading
 * zeros stay significant.
 */
export function crComparison(crNumber: string | null | undefined): string | null {
  const norm = normalizeCR(crNumber);
  return norm !== null && /^[0-9]+$/.test(norm) ? norm : null;
}

export type PageRow = {
  id: string;
  r2Key: string;
  hash: string | null;
  bytes: number;
  mimeType: string;
};

/**
 * The revision of one document: SHA-256 over an explicit tuple, never a whole
 * database row. Customer id, slot, the CR pointer for the CR slot, the pages
 * sorted by id as [id, r2Key, hash, bytes, mimeType], and the CR comparison value
 * only for the slots whose reading uses it. A change to any of them is a new
 * document version: read again, and notified again.
 */
export function revisionOf(input: {
  customerId: string;
  slot: Slot;
  crPhotoId: string | null;
  crNumber: string | null;
  pages: readonly PageRow[];
}): string {
  const pages = [...input.pages]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((p) => [p.id, p.r2Key, p.hash ?? null, p.bytes, p.mimeType]);
  const tuple = [
    'document-expiry-revision-1',
    input.customerId,
    input.slot,
    input.slot === 'CR' ? (input.crPhotoId ?? null) : null,
    pages,
    COMPARES_CR.has(input.slot) ? crComparison(input.crNumber) : null,
  ];
  return createHash('sha256').update(JSON.stringify(tuple)).digest('hex');
}

/** How long to hold a page after its `attempts`-th consecutive failure (ms). */
export function holdMs(attempts: number): number {
  const i = Math.min(Math.max(attempts, 1), HOLD_HOURS.length) - 1;
  return HOLD_HOURS[i]! * 3_600_000;
}

export function band(expiry: string, now: Date) {
  const days = (Date.parse(iso.parse(expiry)) - Date.parse(omanDateISO(now))) / 86400000;
  if (days > 60) return null;
  return days < 0
    ? 'overdue'
    : days === 0
      ? 'today'
      : days <= 7
        ? '7 days'
        : days <= 30
          ? '30 days'
          : '60 days';
}

export type Notice = { stage: string; title: string; body: string };

/**
 * The notice for one document revision, or null. `reads` are the readings of
 * its pages; `refusals` the causes for which the document or a page was not
 * read and never will be for this revision. A refusal gives ONE notice for the
 * revision (stage 'refused'), naming the cause and never asking to retry.
 */
export function plan(
  slot: Slot,
  reads: Reading[],
  now: Date,
  refusals: ReadonlyArray<RefusalCause | DocumentRefusal> = []
): Notice | null {
  const dates = [...new Set(reads.flatMap((r) => r.dates))];
  if (refusals.length) {
    // No date, even when the other pages read one: the delivered notice for a
    // document not fully read showed none, and adding one is the owner's call.
    const causes = [...new Set(refusals)].map((c) => REFUSAL_TEXT[c]);
    return {
      stage: 'refused',
      title: labels[slot] + ' · review',
      body: [...causes, 'Verify the current original.'].join(' · '),
    };
  }
  const issues: string[] = [];
  if (reads.some((r) => r.wrong)) issues.push('unexpected document type');
  if (reads.some((r) => r.mismatch)) issues.push('possible CR mismatch');
  if (!reads.length) issues.push('attachment unavailable');
  else if (!dates.length) {
    issues.push('no readable expiry');
    if (reads.every((r) => r.blank || !r.recognised))
      issues.push(reads.every((r) => r.blank) ? 'blank page' : 'page not recognised');
  } else if (dates.length !== 1) issues.push('conflicting expiry dates');
  const recognised = reads.filter((r) => r.recognised && !r.blank);
  if (REVIEW_WHEN_NUMBER_UNREADABLE && recognised.length && recognised.every((r) => !r.number))
    issues.push('document number not readable');
  const date = dates.length === 1 && !reads.some((r) => r.wrong) ? dates[0]! : null;
  const stage = date ? band(date, now) : null;
  if (!stage && !issues.length) return null;
  const timing =
    stage === 'overdue'
      ? 'printed date passed'
      : stage === 'today'
        ? 'due today'
        : stage
          ? 'due within ' + stage
          : 'review';
  return {
    stage: stage ?? 'review',
    title: labels[slot] + ' · ' + timing,
    body: [date ? 'OCR date ' + date : '', ...issues, 'Verify the current original.']
      .filter(Boolean)
      .join(' · '),
  };
}

export function notificationKey(user: string, revision: string, stage: string) {
  return 'expiry_' + digest(user, revision, stage);
}
