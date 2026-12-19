/**
 * What the nightly photo clean-up (app/api/cron/photo-gc) may delete.
 *
 * The clean-up deletes the photo file itself, for good (owner decision
 * 2026-12-19): no copy, no version and no grace period is left behind it. So
 * everything that decides "may this be deleted" is here, apart from the loop that
 * does it, and every doubt is answered by keeping the file:
 *
 *   photoGcPermission  the whole run: is this database the one the files belong to?
 *   lockRemovedPhoto   one photo, under its row lock: still removed, past the cut-off?
 *   slotsHolding       one photo, under the same lock: does anything live still show it?
 *   limitLockWait      how long one transaction may wait for somebody's work
 *
 * The fourth check, that the key is a photo's and not a ledger seal's, is
 * lib/photo-key.ts. Only removed photos are deleted: the pages of a renewed credit paper
 * that was sent back and not sent again are still live when their 30 days are over, and
 * lib/photo-gc-returned.ts removes them first, in the same run.
 *
 * PURE of lib/db: the caller passes its transaction.
 */
import { Prisma } from '@prisma/client';
import { RETENTION_RULES } from './retention-rules';

// ── Which database, which bucket ────────────────────────────────────────────

/**
 * 'production' — the host DATABASE_URL names is production's NOW: the first line
 *                of config/production-hosts.txt.
 * 'other'      — it is readable and it is not: UAT, a Neon branch, CI, a laptop, or
 *                an OLD production host kept further down the list (its rows are a
 *                stale copy, so they decide nothing about today's files).
 * 'unknown'    — the list or the address could not be read.
 */
export type DatabaseIdentity = 'production' | 'other' | 'unknown';

/** The shape of a host marker, as scripts/lib/production-hosts.cjs accepts it. */
const MARKER_SHAPE = /^[a-z0-9][a-z0-9.-]{5,62}$/;

/**
 * Which database this process is connected to.
 *
 * PRODUCTION_DATABASE_HOST is not a setting: next.config.ts reads the first line
 * of config/production-hosts.txt, the one list every guard shares, when the app is
 * built, and the build writes the value into this line. A variable of that name
 * in Vercel changes nothing. (`process.env.PRODUCTION_DATABASE_HOST` must stay
 * written out in full: that text is what the build replaces.)
 *
 * This is the reading that PERMITS, so it is stricter than the guards that refuse
 * (scripts/lib/production-hosts.cjs productionMarkerIn): the host itself must start
 * with the marker, as whole words ('ep-some-place' is not 'ep-some-placement-...').
 * A `host` parameter in the query overrides the host in the address (libpq,
 * Prisma), so an address with one is 'unknown'.
 */
export function databaseIdentity(
  url: string | undefined = process.env.DATABASE_URL,
  marker: string | undefined = process.env.PRODUCTION_DATABASE_HOST
): DatabaseIdentity {
  if (!marker || !MARKER_SHAPE.test(marker)) return 'unknown';
  let parsed: URL;
  try {
    parsed = new URL(url ?? '');
  } catch {
    return 'unknown';
  }
  // For a postgresql:// address the parser keeps the host's case.
  const host = parsed.hostname.toLowerCase();
  if (!host || parsed.searchParams.has('host') || parsed.searchParams.has('hostaddr')) return 'unknown';
  if (!host.startsWith(marker)) return 'other';
  // The words of a host name end at '-', '.' or its end.
  const wholeWords = /[-.]$/.test(marker) || /^([-.]|$)/.test(host.slice(marker.length));
  return wholeWords ? 'production' : 'other';
}

export type PhotoGcPermission = { delete: true } | { delete: false; reason: 'not-production' };

/** The run cannot tell whether its rows decide about this bucket's files: it deletes nothing and fails. */
export class PhotoGcRefusal extends Error {
  constructor(why: string) {
    super(`photo clean-up refused, nothing was deleted: ${why}`);
    this.name = 'PhotoGcRefusal';
  }
}

/**
 * May this run delete files from `bucket`, on the word of this database's rows?
 *
 * UAT and production share one photo bucket, and UAT was made as a copy of
 * production. A photo removed in UAT can be a live one in production, under the
 * same key. So production's files are deleted only on the word of production's
 * rows: a run against any other database is SKIPPED (a healthy run that had
 * nothing it may do). Off production, with a bucket of its own, it deletes.
 *
 * Anything that does not add up THROWS, so the run is recorded as failed and
 * somebody is told: a skip would be green every night while nothing was ever
 * deleted, which is how the tagging version of this job stayed unnoticed. On the
 * production deployment a database that is not the listed one means the list is
 * stale (a restore moved production to a new host, docs/OPERATIONS.md Runbook A)
 * or DATABASE_URL is wrong. Production's database with another bucket means the
 * bucket was renamed or mistyped: every delete would "succeed" on a file that was
 * never there, and the rows naming the real files would go.
 */
export function photoGcPermission(input: {
  database: DatabaseIdentity;
  bucket: string;
  productionBucket: string;
  productionDeployment: boolean;
}): PhotoGcPermission {
  const { database, productionDeployment } = input;
  const onProductionBucket = input.bucket === input.productionBucket;
  if (database === 'unknown') {
    throw new PhotoGcRefusal('cannot tell which database this is (DATABASE_URL, config/production-hosts.txt).');
  }
  if (database === 'production') {
    if (onProductionBucket) return { delete: true };
    throw new PhotoGcRefusal('this is the production database, but R2_BUCKET is not the production photo bucket (lib/r2.ts).');
  }
  if (productionDeployment) {
    throw new PhotoGcRefusal('this is the production deployment, but its database is not the first host in config/production-hosts.txt.');
  }
  return onProductionBucket ? { delete: false, reason: 'not-production' } : { delete: true };
}

// ── One photo, inside its transaction ───────────────────────────────────────

type Raw = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** How long a statement of the clean-up waits for somebody else's lock. */
const LOCK_WAIT = '2s';

/** The database's word (SQLSTATE) for a lock it was told not to wait for any longer. */
export const LOCK_NOT_AVAILABLE = '55P03';

/**
 * Cut off each wait for a lock in this transaction. Deleting a photo's row clears the
 * slot of an archived customer or shop that still names it, and that waits for whoever is
 * working on the archived record; releasing a sent-back paper waits for whoever is
 * working on its customer. Without this it waited for as long as their transaction
 * lived, past every limit of the run: Prisma ends a transaction that is over its time only
 * between two statements.
 */
export async function limitLockWait(tx: Pick<Prisma.TransactionClient, '$executeRaw'>): Promise<void> {
  await tx.$executeRaw`SELECT set_config('lock_timeout', ${LOCK_WAIT}, true)`;
}

export type LockedPhoto =
  /** Ours until the transaction ends; `r2Key` is read under the lock. */
  | { state: 'locked'; r2Key: string }
  /** Deleted already, or not (or no longer) removed past the cut-off. */
  | { state: 'gone' }
  /** Still a candidate, but another transaction holds it: an overlapping run. */
  | { state: 'busy' };

/**
 * Whether `column` is before the cut-off. `cutoff` is counted on the app server's
 * clock, and the database counts the same days on its own: a photo goes only when
 * both agree. On the first alone, a server whose clock ran ahead deleted photos
 * removed yesterday.
 */
export function pastCutoffSql(column: Prisma.Sql, cutoff: Date): Prisma.Sql {
  return Prisma.sql`${column} < (${cutoff.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      AND ${column} < (now() AT TIME ZONE 'UTC') - make_interval(days => ${RETENTION_RULES['photo-detached-30d'].days}::int)`;
}

/**
 * Lock the photo's row and read it again: it was listed earlier in the run, and
 * may have been put back or deleted since.
 *
 * The lock is held to the end of the transaction that deletes the row and the
 * file. It is what makes slotsHolding's answer last: putting a photo on a customer
 * or a branch takes a key-share lock on the photo's row (the foreign key), which
 * waits for this one.
 * SKIP LOCKED: a run never waits here for another run's storage call; the row it
 * skips is either deleted by that run or found again the next night.
 */
export async function lockRemovedPhoto(tx: Raw, attachmentId: string, cutoff: Date): Promise<LockedPhoto> {
  const removed = Prisma.sql`"id" = ${attachmentId} AND "deletedAt" IS NOT NULL
      AND ${pastCutoffSql(Prisma.sql`"deletedAt"`, cutoff)}`;
  const [row] = await tx.$queryRaw<Array<{ r2Key: string }>>(
    Prisma.sql`SELECT "r2Key" FROM "Attachment" WHERE ${removed} FOR UPDATE SKIP LOCKED`
  );
  if (row) return { state: 'locked', r2Key: row.r2Key };
  const [held] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT "id" FROM "Attachment" WHERE ${removed}`);
  return { state: held ? 'busy' : 'gone' };
}

/**
 * The live slots that still show this photo; none for a photo that may go.
 *
 * Every foreign key on a photo: the customer's CR document and the branch's
 * shop-front and signboard photos (ON DELETE SET NULL, so deleting the row used to
 * blank such a slot with no rescore and no audit row). Such a slot is cleared in
 * the transaction that removes its photo, so a hit here is a defect for a person
 * to look at. "Live" leaves out, on purpose, an archived or merged customer or
 * branch.
 *
 * A request is not a slot. A new-customer request's draft names its photos by id,
 * and a request's attachmentChanges lists what was sent, the pages of a renewed
 * credit paper included, but nothing can show, send or approve a removed photo: every
 * reader asks for a live one (services/creates.ts, lib/create-finalize.ts,
 * lib/renewed-papers-apply.ts, the review page, lib/print-load.ts; lib/photo-attach.ts
 * UNWIRED_LIVE), and a photo whose row is gone is answered in the same words. Until
 * the second check of 2026-12-19 the draft of an open request kept a photo that was
 * taken off it, and so kept it for ever when the request was never sent again; the
 * owner's 30 days are for every removed photo.
 *
 * Run it AFTER lockRemovedPhoto, as a statement of its own: under READ COMMITTED
 * only a statement that starts after the lock is held sees every slot committed
 * before it.
 */
export async function slotsHolding(tx: Raw, attachmentId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<Array<{ slot: string }>>(Prisma.sql`
    SELECT 'customer.cr' AS slot FROM "Customer" c WHERE c."crPhotoId" = ${attachmentId} AND c."deletedAt" IS NULL
    UNION ALL
    SELECT 'branch.shop' FROM "Branch" b WHERE b."shopPhotoId" = ${attachmentId} AND b."deletedAt" IS NULL
    UNION ALL
    SELECT 'branch.signboard' FROM "Branch" b WHERE b."signboardPhotoId" = ${attachmentId} AND b."deletedAt" IS NULL`);
  return rows.map((r) => r.slot);
}
