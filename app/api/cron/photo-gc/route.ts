/**
 * GAP-03 + NEW-PHOTO-003: 30-day garbage collection for soft-deleted
 * Attachments. The remediation report previously claimed this existed; it
 * didn't. Without it, R2 storage grows unboundedly with every photo
 * replacement and detach.
 *
 * IT DELETES THE FILES FOR GOOD (owner decision 2026-12-19): 30 days after a
 * photo was replaced or removed, its object is deleted from R2 and its row from
 * the database. There is no copy and no way back. From 2026-05-10 (B-02) it
 * tagged the object instead and left the deleting to a bucket rule; Cloudflare R2
 * does not implement object tagging, so every call failed and no file was ever
 * deleted (F02). Until 2026-09-14 (C20) the ROW was deleted all the same: the file
 * of a photo that went that way has no row, and this job, which reads rows, can
 * never find it (docs/handover/04-PENDING-WORK.md A2). What may be deleted is
 * decided in lib/photo-gc.ts and lib/photo-key.ts, and every doubt keeps the file.
 *
 * The row, then the object, then the commit, all in one transaction that holds the
 * row's lock: nothing but the commit itself comes after the one step that cannot be
 * undone. When the database refuses the row, the file is never asked for. When R2
 * fails, the row's delete is rolled back with its summary, its history and any slot
 * it cleared: a row is never gone while its file may still be there. When the
 * commit fails after the file went, the row is back without its file, a candidate
 * still, and the next run finds the object gone and finishes.
 *
 * One refusal does not pass by itself: deleting the row makes the database clear
 * the slot of an archived customer or shop that still names the photo, and it
 * refuses when that record breaks a rule added after it was written
 * (lib/db-rules.ts, NOT VALID). Every run is then red and its log line names the
 * rule; the file and the row both stay until a person corrects the record
 * (docs/OPERATIONS.md 5n).
 *
 * The pages of a renewed credit paper that was sent back and not sent again go 30 days
 * after the day it was sent back (owner decision 2026-12-19). Nobody removed them, so
 * the run removes them itself before it lists the photos (lib/photo-gc-returned.ts), and
 * then deletes them as any other.
 *
 * Triggered by `vercel.json` cron at 03:00 UTC (07:00 Oman) — outside
 * working hours. Authenticates by `Authorization: Bearer ${CRON_SECRET}`
 * which Vercel injects automatically on `crons` invocations.
 *
 * Gap 25 (data audit 2026-10-10): each row it deletes writes its PurgeSummary
 * row in the same statement (lib/purge-summary.ts photoPurgeSql, rule
 * photo-detached-30d), beside the AttachmentHistory DELETE row the database
 * writes. The 30 days are lib/retention-rules.ts's.
 */
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { src, withChangeContext } from '@/lib/change-context';
import { r2, PRODUCTION_PHOTO_BUCKET, R2_BUCKET } from '@/lib/r2';
import { DeleteObjectCommand } from '@aws-sdk/client-s3';
import { logger } from '@/lib/logger';
// B-16 constant-time bearer comparison — shared with keep-warm + sla-escalate.
import { cronAuthorized } from '@/lib/cron-auth';
import { withHeartbeat } from '@/lib/heartbeat';
import { RETENTION_RULES, retentionCutoff } from '@/lib/retention-rules';
import { photoPurgeSql, purgeRunId, runPurge } from '@/lib/purge-summary';
import {
  databaseIdentity,
  limitLockWait,
  LOCK_NOT_AVAILABLE,
  lockRemovedPhoto,
  photoGcPermission,
  slotsHolding,
} from '@/lib/photo-gc';
import { releaseReturnedPaper, returnedPapersDue } from '@/lib/photo-gc-returned';
import { isPhotoObjectKey } from '@/lib/photo-key';
import { dbRefusal } from '@/lib/db-errors';
import { isProductionDeployment } from '@/lib/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BATCH_SIZE = 200;
/**
 * X-OPS-3 (auditor recheck, 2026-09-27): one run pages through EVERY candidate,
 * oldest first, until this budget is spent. It read one unordered page of 200,
 * and a row whose storage or database step fails stays a candidate — so 200 rows
 * that kept failing could fill every page, every night, and nothing newer was
 * ever reached. The route's limit is 60 s (vercel.json). No candidate is started
 * after this budget, so a long night stops cleanly, is recorded, and the next run
 * carries on. The first night that can really delete has every photo removed more
 * than 30 days before it to do, so it may well take several; `behind` says so.
 */
const TIME_BUDGET_MS = 40_000;
/**
 * Review of the recheck fixes (2026-09-28): the budget above decides when the last
 * R2 call STARTS, not when it ends, and the call in flight had no deadline of its
 * own. R2 can accept a request and never answer it. The client's request timeout
 * only logged a warning until the same review (lib/r2.ts), so one such call held
 * the run until Vercel killed it at 60 s; and now that it throws, two attempts of
 * up to 13 s each still outlast what is left after a call started near the budget.
 * Killed, the run recorded nothing through withHeartbeat — no heartbeat, no run
 * row, no alert — and the degraded night the r2Errors count exists to report
 * stayed invisible until the 72-hour staleness warning.
 *
 * So every R2 call is aborted at this deadline, counted from the same start as the
 * budget. The 15 s left before the limit hold the cold start before the clock
 * starts, the commit after the last call, the heartbeat's two writes and the
 * failure alert (lib/alert.ts stops that at 5 s). A call started just inside
 * the budget still has 5 s, where a delete takes well under one; a call cut off
 * here is a slow R2 and counts as an R2 error, so the run goes red and alerts.
 */
const R2_DEADLINE_MS = 45_000;
/**
 * The row's delete waits for the one R2 call before it counts, so the transaction
 * must outlive that call's deadline whenever it starts: were it to expire first,
 * the row would be back, and free to be used, while its file was still being
 * deleted. It is given what is left until the deadline plus this, and at most this
 * to get a connection. One candidate at a time, so the run never uses more than one
 * connection of the pool, and nothing in the transaction asks the pool for a
 * second one.
 */
const TX_SLACK_MS = 5_000;

type Candidate = { id: string; r2Key: string; deletedAt: Date | null };

/**
 * Whether R2 itself answered that the object is not there — the one failure on
 * which dropping the row orphans nothing. Deleting an object that is not there is
 * a success for R2, so this is hardly ever asked, and it takes one answer only: the
 * error R2 names NoSuchKey. A 404 without that name says as much about a wrong
 * bucket, account or address as about the object, so it keeps the row. A substring
 * test on the message ran before (post-merge review, 2026-09-29): "NotFound"
 * matched inside "getaddrinfo ENOTFOUND <account>.r2.cloudflarestorage.com", so a
 * night on which the resolver could not find R2 deleted every row it reached, left
 * each object with no row, and — every call failing that way — reported a green run.
 */
function objectIsGone(err: unknown): boolean {
  const e = err as { name?: unknown; Code?: unknown } | null;
  return e?.name === 'NoSuchKey' || e?.Code === 'NoSuchKey';
}

/** R2 did not delete the object and did not say it is gone: the row must stay. */
class StorageFailure extends Error {}

/** Delete one object for good. Returns when it is gone, whether or not it was there; throws StorageFailure otherwise. */
async function deleteObject(key: string, started: number): Promise<void> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), Math.max(0, R2_DEADLINE_MS - (Date.now() - started)));
  try {
    await r2().send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }), { abortSignal: deadline.signal });
  } catch (err) {
    if (!objectIsGone(err)) throw new StorageFailure(String((err as Error)?.message ?? ''));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What the log says of a failed database step. A refusal by the database is named by its
 * SQLSTATE and its rule, never by its message: that holds the values of the record it refused.
 */
function dbFailure(err: unknown) {
  const { code, message } = err as { code?: unknown; message?: string };
  const refusal = dbRefusal(err);
  return {
    code: typeof code === 'string' ? code : undefined,
    ...refusal,
    err: refusal.sqlstate ? undefined : message?.slice(0, 80),
  };
}

/**
 * Remove the pages of the renewed papers that were sent back before the cut-off, one short
 * transaction a request. Nothing here keeps the run from the photos themselves: what fails
 * is counted and logged, and the next night finds it again.
 */
async function releaseReturnedPapers(cutoff: Date, started: number) {
  const done = { released: 0, busy: 0, dbErrors: 0 };
  try {
    for (const paper of await returnedPapersDue(prisma, cutoff)) {
      // The photos' own loop stops on the same budget, and says that the run is behind.
      if (Date.now() - started >= TIME_BUDGET_MS) break;
      try {
        done.released += await withChangeContext(
          prisma,
          { actorId: null, source: src.cron('photo-gc') },
          (tx) => releaseReturnedPaper(tx, paper, cutoff),
          { maxWait: TX_SLACK_MS, timeout: TX_SLACK_MS }
        );
      } catch (err) {
        const failure = dbFailure(err);
        if (failure.sqlstate === LOCK_NOT_AVAILABLE) {
          done.busy++;
          continue;
        }
        done.dbErrors++;
        logger.warn({ editId: paper.id, ...failure }, 'gc.returned_paper_failed');
      }
    }
  } catch (err) {
    done.dbErrors++;
    logger.warn(dbFailure(err), 'gc.returned_papers_unread');
  }
  return done;
}

async function handle(req: NextRequest) {
  if (!cronAuthorized(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }

  // Are these rows the ones this bucket's files belong to? Throws (a failed run)
  // when it cannot tell; off production, on production's bucket, the run is
  // skipped: recorded as run, with nothing deleted and the reason in its detail.
  const permission = photoGcPermission({
    database: databaseIdentity(),
    bucket: R2_BUCKET,
    productionBucket: PRODUCTION_PHOTO_BUCKET,
    productionDeployment: isProductionDeployment(),
  });
  if (!permission.delete) {
    const refused = { ran: false, reason: permission.reason, deleted: 0, r2Errors: 0, dbErrors: 0 };
    logger.info(refused, 'gc.photo_run_skipped');
    return NextResponse.json(refused);
  }

  const started = Date.now();
  const startedAt = new Date(started);
  const cutoff = retentionCutoff(RETENTION_RULES['photo-detached-30d'], startedAt);
  const run = { runId: purgeRunId('photo-gc', startedAt) };

  // Before the photos are listed, so that this run deletes these pages too.
  const papers = await releaseReturnedPapers(cutoff, started);

  let deleted = 0;
  let r2Errors = 0;
  // N09 (auditor recheck, 2026-09-27): a failed row delete was logged and counted
  // nowhere, so a run in which every delete failed reported success and the
  // heartbeat stayed green.
  let dbErrors = papers.dbErrors;
  // Deleted by an overlapping run, or put back, between our read and our lock: done, not a failure.
  let alreadyGone = 0;
  // Held by an overlapping run at that moment: it deletes it, or the next night does. And
  // a sent-back paper whose customer somebody was working on, or a photo an archived
  // record still names while somebody was working on that record.
  let busy = papers.busy;
  // Two anomalies, never deleted, counted and logged each night until somebody
  // looks: a removed photo a live slot still shows, and a row whose key is not a photo's.
  // Not a failed run, but a warning of the health probe (lib/heartbeat.ts lookAt).
  let stillUsed = 0;
  let notPhotoKeys = 0;
  let skipped = 0;
  let scanned = 0;
  let pages = 0;
  let behind = false;
  // Keyset paging on (deletedAt, id): a row that fails stays a candidate, and the
  // next page starts after it rather than at it.
  let after: { deletedAt: Date; id: string } | null = null;
  for (;;) {
    if (Date.now() - started >= TIME_BUDGET_MS) {
      behind = true;
      break;
    }
    const keyset = after
      ? { OR: [{ deletedAt: { gt: after.deletedAt } }, { deletedAt: after.deletedAt, id: { gt: after.id } }] }
      : {};
    const page: Candidate[] = await prisma.attachment.findMany({
      where: { deletedAt: { not: null, lt: cutoff }, ...keyset },
      orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, r2Key: true, deletedAt: true },
      take: BATCH_SIZE,
    });
    pages++;
    for (const c of page) {
      if (Date.now() - started >= TIME_BUDGET_MS) {
        behind = true;
        break;
      }
      scanned++;
      try {
        // Gap 24: the job is the cause of the delete.
        const outcome = await withChangeContext(
          prisma,
          { actorId: null, source: src.cron('photo-gc') },
          async (tx) => {
            await limitLockWait(tx);
            // The page was read earlier: lock the row and read it again before
            // anything is deleted, then look for a live slot that still shows it.
            const photo = await lockRemovedPhoto(tx, c.id, cutoff);
            if (photo.state !== 'locked') return photo.state;
            if (!isPhotoObjectKey(photo.r2Key)) {
              logger.warn({ id: c.id, key: photo.r2Key }, 'gc.not_a_photo_key');
              return 'not-a-photo' as const;
            }
            const slots = await slotsHolding(tx, c.id);
            if (slots.length > 0) {
              logger.warn({ id: c.id, slots }, 'gc.photo_still_used');
              return 'still-used' as const;
            }
            // Gap 25: one statement deletes the row, still detached past the
            // cut-off, and writes its summary. It comes before the file, so that
            // whatever the database refuses, it refuses while the file is still there.
            const removed = await runPurge(tx, 'photo-detached-30d', photoPurgeSql(c.id, startedAt, run));
            if (removed !== 1) throw new Error(`the locked row was not deleted (${removed})`);
            // The file last: the one step no rollback brings back. final-hunt #11
            // (C20): the row may be gone ONLY with its object. Losing it on a
            // TRANSIENT failure (throttle, network, permissions) permanently ORPHANS
            // the file: no row names it, so nothing would ever delete it. This throws
            // then, and everything above is undone.
            await deleteObject(photo.r2Key, started);
            return 'deleted' as const;
          },
          { maxWait: TX_SLACK_MS, timeout: Math.max(0, R2_DEADLINE_MS - (Date.now() - started)) + TX_SLACK_MS }
        );
        if (outcome === 'deleted') deleted++;
        else if (outcome === 'gone') alreadyGone++;
        else if (outcome === 'busy') busy++;
        else if (outcome === 'still-used') stillUsed++;
        else notPhotoKeys++;
      } catch (err) {
        if (err instanceof StorageFailure) {
          r2Errors++;
          skipped++; // retry on the next GC run rather than orphan the object
          logger.warn({ key: c.r2Key, err: err.message.slice(0, 80) }, 'gc.r2_delete_failed');
          continue;
        }
        const failure = dbFailure(err);
        if (failure.sqlstate === LOCK_NOT_AVAILABLE) {
          busy++;
          continue;
        }
        // The row stays soft-deleted, so the next run retries it; this run is a failure.
        dbErrors++;
        logger.warn({ id: c.id, ...failure }, 'gc.row_delete_failed');
      }
    }
    if (behind || page.length < BATCH_SIZE) break;
    const last = page[page.length - 1]!;
    after = { deletedAt: last.deletedAt!, id: last.id };
  }
  const { released } = papers;
  const result = { released, deleted, r2Errors, dbErrors, alreadyGone, busy, stillUsed, notPhotoKeys, skipped, scanned, pages, behind };
  logger.info(result, 'gc.photo_done');
  return NextResponse.json(result);
}

// B5: every finished run is recorded as a heartbeat (lib/heartbeat.ts); the
// bearer /api/health probe alarms when this job goes stale or never runs.
// N09: a failed database step fails the run as a failed storage step does.
// tests/unit/cron-heartbeat-guard.test.ts holds every *Errors key to this.
export const GET = withHeartbeat(
  'photo-gc',
  handle,
  (body) => Number(body?.r2Errors ?? 0) === 0 && Number(body?.dbErrors ?? 0) === 0
);
