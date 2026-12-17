/**
 * One run of the document-expiry worker: read the stored credit-document
 * pictures of live customers, and (in notify mode) leave the configured Data
 * Stewards a DOCUMENT_EXPIRY notice about a document whose printed expiry date
 * is near or past, or that needs a person to look at it.
 *
 * Everything it touches is handed in (`deps`): the database client main.ts built
 * behind the production guard, the storage reader, the page reader and the
 * clock. It imports nothing that opens a database.
 *
 * WHAT BOUNDS WHAT IT READS. There is no per-user access check: for a Steward
 * actor lib/access.ts's attachment check returns at once, so calling it would
 * only suggest a check that does not exist. What bounds the reads is (1) the
 * query filters below (live, non-test, ACTIVE, unmerged customers; live
 * attachments of the five document kinds; for the CR only the page the
 * customer's CR pointer names), (2) the live re-read of each attachment just
 * before it is read, and (3) the storage token's own scope.
 *
 * FAILURES. A failure that is not about the picture (database, audit insert,
 * storage, the reader crashing or timing out) sends nothing: the page is held
 * (6 h, 24 h, 72 h, then 7 days), counted in stats.failed, and main.ts exits 2.
 * Only a document's content gives a notice: a reading, or a refusal of the
 * picture or of the document, which is cached against the revision and never
 * read again.
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { MAX_PAGES_PER_DOCUMENT } from '../../lib/credit-documents';
import { SERVABLE_IMAGE_MIME } from '../../lib/photo-mime';
import { src } from '../../lib/change-context';
import {
  COMPARES_CR,
  crComparison,
  digest,
  ExpiryRefusal,
  MAX_PICTURE_BYTES,
  notificationKey,
  plan,
  revisionOf,
  slots,
  type Cached,
  type DocumentRefusal,
  type Reading,
  type RefusalCause,
  type Slot,
} from './policy';
import { ScanRefused, type Cache } from './adapter';

/** Bumped when what a cached page result means changes. */
const CACHE_VERSION = 'document-expiry-cache-1';

/** The advisory lock every run takes: one run at a time per database. */
export const RUN_LOCK_KEY = 2_026_121_701;

/** The run's audit reason (the delivered text). */
export const AUDIT_REASON = 'system: document expiry OCR';

/** How often a serialization failure of the notification transaction is retried. */
export const SERIALIZATION_RETRIES = 3;

const eligible = {
  deletedAt: null,
  mergedIntoId: null,
  isTest: false,
  status: 'ACTIVE',
} as const satisfies Prisma.CustomerWhereInput;

/** An eligible Data Steward: the audit actor and every recipient must be one. */
export const STEWARD = {
  role: 'STEWARD',
  isActive: true,
  isTest: false,
  mustChangePassword: false,
} as const satisfies Prisma.UserWhereInput;

const pageSelect = {
  id: true,
  kind: true,
  customerId: true,
  branchId: true,
  branchExtraId: true,
  editId: true,
  r2Key: true,
  hash: true,
  bytes: true,
  mimeType: true,
} as const satisfies Prisma.AttachmentSelect;

const select = {
  id: true,
  crPhotoId: true,
  crNumber: true,
  nmwcCode: true,
  attachments: {
    where: { deletedAt: null, kind: { in: [...slots] } },
    orderBy: { id: 'asc' },
    select: pageSelect,
  },
} satisfies Prisma.CustomerSelect;
type Customer = Prisma.CustomerGetPayload<{ select: typeof select }>;

/** One document of one customer: its live pages and its revision. */
export function group(c: Customer, slot: Slot) {
  const pages = c.attachments.filter(
    (a) => a.customerId === c.id && a.kind === slot && (slot !== 'CR' || a.id === c.crPhotoId)
  );
  const revision = revisionOf({
    customerId: c.id,
    slot,
    crPhotoId: c.crPhotoId,
    crNumber: c.crNumber,
    pages,
  });
  return { revision, pages };
}

/** More than one originating request among a slot's live pages (a duplicate merge leaves that). */
export function severalSets(pages: ReadonlyArray<{ editId: string | null }>) {
  return new Set(pages.map((p) => p.editId).filter((e) => e !== null)).size > 1;
}

export type Config = {
  /** The Data Steward the PHOTO_VIEW audit rows name (EXPIRY_AUDIT_ACTOR_ID). */
  actorId: string;
  /** The eligible recipients main.ts kept. */
  recipients: string[];
  /** Write notices (notify) or only count them (preview). */
  send: boolean;
  /** Most pages read per run (EXPIRY_PAGE_BUDGET). */
  limit: number;
  /** Most notices written per run (EXPIRY_NOTICE_BUDGET). */
  cap: number;
  /** Database host and bucket, so one cache file cannot mix two systems. */
  namespace: string;
  /** SHA-256 of scan.py plus the tesseract version: a changed reader misses the cache. */
  readerVersion: string;
  /** No new page is read after this many minutes (EXPIRY_MAX_MINUTES). */
  maxMinutes: number;
  /** The run's id: AuditLog.source is src.script('document-expiry', runId). */
  runId: string;
};

export type Deps = {
  /** The client main.ts built from the guarded EXPIRY_DATABASE_URL (one connection). */
  db: PrismaClient;
  /** The stored picture's bytes for an attachment's storage key and recorded size. */
  read: (key: string, size: number) => Promise<Buffer>;
  /** Read one page: resolves a Reading, rejects ScanRefused (permanent) or anything else (temporary). */
  scan: (slot: Slot, expected: string | null, bytes: Buffer) => Promise<Reading>;
  /** The clock. */
  now: () => Date;
};

export type Stats = {
  /** The run did not start: another run holds the advisory lock. */
  busy: boolean;
  customers: number;
  /** Pages handed to the reader. */
  scans: number;
  /** Pages answered from the cache. */
  cached: number;
  /**
   * Pages that failed for a reason not about the picture (now held), plus
   * notification transactions that failed for a document.
   */
  failed: number;
  /** Pages skipped because they are held after an earlier failure. */
  held: number;
  /**
   * Documents with a content refusal, counted on every run that looks at them
   * (cached refusals included); the notice itself is sent once per revision.
   */
  refused: number;
  /** Documents that changed while the run looked at them. */
  changed: number;
  /** Documents skipped because a recipient is no longer eligible. */
  recipientsChanged: number;
  /** Documents with a notice due on this run, including ones already sent (preview counts them too). */
  candidates: number;
  /** Notification rows written. */
  inserted: number;
  /** Documents left for a later run (page budget, notice budget, wall-clock limit). */
  deferred: number;
};

const isSerializationFailure = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'P2034';

/** Take (or re-take) the run lock on the client's one connection; false when another run holds it. */
export async function takeRunLock(db: PrismaClient): Promise<boolean> {
  const rows = await db.$queryRaw<
    Array<{ locked: boolean }>
  >`SELECT pg_try_advisory_lock(${RUN_LOCK_KEY}::bigint) AS "locked"`;
  return rows[0]?.locked === true;
}

/** The audit actor is still an eligible Steward. */
async function actorEligible(db: Pick<PrismaClient, 'user'>, actorId: string) {
  return (await db.user.count({ where: { id: actorId, ...STEWARD } })) === 1;
}

export async function run(config: Config, cache: Cache, deps: Deps): Promise<Stats> {
  const { db } = deps;
  const stats: Stats = {
    busy: false,
    customers: 0,
    scans: 0,
    cached: 0,
    failed: 0,
    held: 0,
    refused: 0,
    changed: 0,
    recipientsChanged: 0,
    candidates: 0,
    inserted: 0,
    deferred: 0,
  };
  if (!(await takeRunLock(db))) {
    stats.busy = true;
    return stats;
  }
  // The actor is read once per run; each audit insert below re-checks it in its own transaction.
  if (!(await actorEligible(db, config.actorId)))
    throw new ExpiryRefusal(
      'The audit actor (EXPIRY_AUDIT_ACTOR_ID) is not an eligible Data Steward.'
    );
  const source = src.script('document-expiry', config.runId);
  const deadline = deps.now().getTime() + config.maxMinutes * 60_000;
  let cursor = '';
  for (;;) {
    if (!(await takeRunLock(db)))
      throw new ExpiryRefusal('Another run took the run lock; this run stopped.');
    const customers = await db.customer.findMany({
      where: {
        ...eligible,
        id: { gt: cursor },
        OR: [
          { crPhotoId: { not: null } },
          { attachments: { some: { deletedAt: null, kind: { in: [...slots] } } } },
        ],
      },
      select,
      take: 50,
      orderBy: { id: 'asc' },
    });
    if (!customers.length) break;
    for (const customer of customers) {
      cursor = customer.id;
      stats.customers++;
      const expected = crComparison(customer.crNumber);
      for (const slot of slots) {
        const { pages, revision } = group(customer, slot);
        // An absent optional slot is not evidence that a finalized customer is incomplete.
        if (!pages.length && !(slot === 'CR' && customer.crPhotoId)) continue;
        const reads: Reading[] = [];
        const refusals: Array<RefusalCause | DocumentRefusal> = [];
        let incomplete = false;
        let outOfBudget = false;
        let gone = false;
        if (pages.length > MAX_PAGES_PER_DOCUMENT) refusals.push('pages');
        else if (severalSets(pages)) refusals.push('sets');
        else {
          for (const page of pages) {
            const key = digest(
              CACHE_VERSION,
              config.namespace,
              config.readerVersion,
              revision,
              page.id
            );
            const hit = cache.get(key);
            if (hit) {
              stats.cached++;
              if ('reading' in hit) reads.push(hit.reading);
              else refusals.push(hit.refused);
              continue;
            }
            if (cache.held(key)) {
              stats.held++;
              incomplete = true;
              continue;
            }
            const mime = page.mimeType.split(';')[0]!.trim().toLowerCase();
            const own: RefusalCause | null = !SERVABLE_IMAGE_MIME.some((m) => m === mime)
              ? 'format'
              : page.bytes < 1 || page.bytes > MAX_PICTURE_BYTES
                ? 'size'
                : null;
            if (own) {
              cache.put(key, { refused: own });
              refusals.push(own);
              continue;
            }
            if (stats.scans >= config.limit || deps.now().getTime() >= deadline) {
              incomplete = outOfBudget = true;
              break;
            }
            stats.scans++;
            try {
              const live = await db.attachment.findFirst({
                where: {
                  id: page.id,
                  customerId: customer.id,
                  customer: eligible,
                  kind: slot,
                  deletedAt: null,
                  r2Key: page.r2Key,
                },
                select: pageSelect,
              });
              if (!live) {
                gone = true;
                break;
              }
              // The audit row comes first, and only while the actor is still an
              // eligible Steward; a failed insert means no read.
              const audited = await db.$transaction(async (tx) => {
                if (!(await actorEligible(tx, config.actorId))) return false;
                await tx.auditLog.create({
                  data: {
                    actorId: config.actorId,
                    action: 'PHOTO_VIEW',
                    entityType: 'Attachment',
                    entityId: live.id,
                    after: {
                      kind: live.kind,
                      customerId: live.customerId,
                      branchId: live.branchId,
                      branchExtraId: live.branchExtraId,
                      editId: live.editId,
                    },
                    reason: AUDIT_REASON,
                    ip: null,
                    userAgent: null,
                    source,
                  },
                });
                return true;
              });
              if (!audited)
                throw new ExpiryRefusal(
                  'The audit actor is no longer an eligible Data Steward; the run stopped.'
                );
              const bytes = await deps.read(live.r2Key, live.bytes);
              // Only the slots whose revision carries the comparison value get it, so a
              // cached reading never depends on anything its key does not.
              const reading = await deps.scan(slot, COMPARES_CR.has(slot) ? expected : null, bytes);
              const result: Cached = { reading };
              cache.put(key, result);
              reads.push(reading);
            } catch (e) {
              if (e instanceof ExpiryRefusal) throw e;
              if (e instanceof ScanRefused) {
                cache.put(key, { refused: 'picture' });
                refusals.push('picture');
                continue;
              }
              cache.fail(key);
              stats.failed++;
              incomplete = true;
            }
          }
        }
        if (gone) {
          stats.changed++;
          continue;
        }
        if (incomplete) {
          // Held, failed or out of budget: nothing is said about a document not fully read.
          if (outOfBudget) stats.deferred++;
          continue;
        }
        if (refusals.length) stats.refused++;
        const notice = plan(slot, reads, deps.now(), refusals);
        if (!notice) continue;
        stats.candidates++;
        if (!config.send) continue;
        const pending = config.recipients.filter(
          (id) => !cache.sent(notificationKey(id, revision, notice.stage))
        );
        if (!pending.length) continue;
        if (stats.inserted + pending.length > config.cap) {
          stats.deferred++;
          continue;
        }
        if (!(await takeRunLock(db)))
          throw new ExpiryRefusal('Another run took the run lock; this run stopped.');
        let outcome: 'written' | 'changed' | 'recipients' | 'failed' = 'failed';
        let wrote = 0;
        for (let attempt = 0; attempt <= SERIALIZATION_RETRIES; attempt++) {
          try {
            const r = await db.$transaction(
              async (tx) => {
                const current = await tx.customer.findFirst({
                  where: { id: customer.id, ...eligible },
                  select,
                });
                if (!current || group(current, slot).revision !== revision)
                  return { outcome: 'changed' as const, count: 0 };
                const users = await tx.user.findMany({
                  where: { ...STEWARD, id: { in: pending } },
                  select: { id: true },
                });
                if (users.length !== pending.length)
                  return { outcome: 'recipients' as const, count: 0 };
                const inserted = await tx.notification.createMany({
                  skipDuplicates: true,
                  data: users.map((u) => ({
                    id: notificationKey(u.id, revision, notice.stage),
                    userId: u.id,
                    kind: 'DOCUMENT_EXPIRY' as const,
                    title: notice.title,
                    body: current.nmwcCode + ' · ' + notice.body,
                    customerId: current.id,
                  })),
                });
                return { outcome: 'written' as const, count: inserted.count };
              },
              { isolationLevel: 'Serializable' }
            );
            outcome = r.outcome;
            wrote = r.count;
            break;
          } catch (e) {
            if (isSerializationFailure(e) && attempt < SERIALIZATION_RETRIES) continue;
            outcome = 'failed';
            break;
          }
        }
        if (outcome === 'written') {
          for (const id of pending) cache.mark(notificationKey(id, revision, notice.stage));
          stats.inserted += wrote;
        } else if (outcome === 'changed') stats.changed++;
        else if (outcome === 'recipients') stats.recipientsChanged++;
        else stats.failed++;
      }
    }
  }
  return stats;
}
