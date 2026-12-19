/**
 * Gap 25 (data audit 2026-10-10): a clean-up never deletes evidence without
 * leaving a summary of what it deleted.
 *
 * Every retention rule (lib/retention-rules.ts) deletes — or, for an import
 * row, empties — through ONE statement built here. The statement chooses the
 * batch, removes it with the row predicate restated (a row whose state changed
 * after it was chosen is left alone), and writes one PurgeSummary row from what
 * it removed: the table, the rule, how many, the oldest and newest date, the
 * cut-off and a few allowlisted counts. One statement commits as one: there is
 * no deletion without its summary and no summary without its deletion. An empty
 * batch writes no summary (PurgeSummary_rows_check: rows > 0).
 *
 * PurgeSummary is append-only like AuditLog (migration
 * 20261024120100_purge_summaries) and holds no personal value: the counts are
 * by category only (never a rate-limit key, an id of a person, a name or text).
 * Its source and transaction are stamped by the database from the writer's
 * change context, so the routes run these inside withChangeContext.
 *
 * This module is the ONLY place in app/, lib/ and services/ that deletes from
 * RateLimit, Notification, CronRun, Attachment or PasswordHistory, or empties an
 * import row's or a daily Temix row's payload (tests/unit/purge-summary-guard.test.ts).
 *
 * PURE: no next/* and no lib/db import; the caller passes its client.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { RETENTION_RULES, retentionCutoff, type RetentionRule, type RetentionRuleId } from './retention-rules';

/** Who is running a purge: its job's run id and, where it has no change context, its source. */
export type PurgeRun = {
  /** `<job>:<run start ISO>`, so the summaries of one run are found together. */
  runId: string | null;
  /** Left null when a change context names the cause (the database stamps it). */
  source?: string | null;
};

/** What one statement did: rows removed (or emptied), and summary rows written (0 or 1). */
export type PurgeOutcome = { affected: number; summarised: number };

/** The categories a summary may count by, per table. Anything else is a bug in a builder. */
export const PURGE_DETAIL_KEYS: Record<RetentionRule['table'], readonly string[]> = {
  RateLimit: ['byKind'],
  ImportRow: ['byBatch', 'excludedAt'],
  TemixDailyRow: ['byFile'],
  Notification: ['byMonth'],
  CronRun: ['byKey'],
  Attachment: ['byKind'],
  PasswordHistory: [],
};

/** The rate-limit categories a summary counts: the bucket's kind, never its key. */
export const RATE_LIMIT_KINDS = ['login:user', 'login:ip', 'passwordreset', 'other'] as const;

/** The category a rate-limit key is counted under (the SQL below is its twin). */
export function rateLimitKind(key: string): (typeof RATE_LIMIT_KINDS)[number] {
  if (key.startsWith('login:user:')) return 'login:user';
  if (key.startsWith('login:ip:')) return 'login:ip';
  if (key.startsWith('passwordreset')) return 'passwordreset';
  return 'other';
}

export class PurgeSummaryMismatch extends Error {
  constructor(rule: RetentionRuleId, o: PurgeOutcome) {
    super(`purge ${rule}: ${o.affected} row(s) removed but ${o.summarised} summary row(s) written`);
    this.name = 'PurgeSummaryMismatch';
  }
}

/** A summary for every batch that removed something, and none for an empty one. */
export function checkPurgeOutcome(rule: RetentionRuleId, o: PurgeOutcome): number {
  if (o.summarised !== (o.affected > 0 ? 1 : 0)) throw new PurgeSummaryMismatch(rule, o);
  return o.affected;
}

/** A Date as the UTC timestamp the TIMESTAMP(3) columns hold, whatever the session's TimeZone. */
function ts(d: Date): Prisma.Sql {
  return Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/**
 * The summary row, written from the `gone` CTE (which RETURNs `d`, the rule's
 * date column) when it holds anything.
 */
function summaryInsert(
  rule: RetentionRule,
  run: PurgeRun,
  cutoff: Date | null,
  detail: Prisma.Sql
): Prisma.Sql {
  return Prisma.sql`INSERT INTO "PurgeSummary" ("job", "rule", "tableName", "action", "rows", "dateColumn", "oldestAt", "newestAt", "cutoff", "retentionDays", "detail", "runId", "source")
    SELECT ${rule.job}::text, ${rule.id}::text, ${rule.table}::text, ${rule.action}::text, count(*)::int, ${rule.dateColumn}::text,
           min(gone.d), max(gone.d), ${cutoff ? ts(cutoff) : Prisma.sql`NULL::timestamp`}, ${rule.days}::int,
           ${detail}, ${run.runId}::text, ${run.source ?? null}::text
      FROM gone
    HAVING count(*) > 0
    RETURNING 1`;
}

const OUTCOME = Prisma.sql`SELECT (SELECT count(*) FROM gone)::int AS "affected", (SELECT count(*) FROM s)::int AS "summarised"`;

/** `{ "<k>": n, … }` over the gone rows, grouped by the expression `key`. */
function countBy(key: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT COALESCE(jsonb_object_agg(z.k, z.n), '{}'::jsonb) FROM (SELECT ${key} AS k, count(*)::int AS n FROM gone GROUP BY 1) z)`;
}

/** Notifications: `byMonth[YYYY-MM].byKind[kind][emailStatus]`, by the Oman month each was made. */
const NOTIFICATION_DETAIL = Prisma.sql`jsonb_build_object('byMonth', (
  SELECT COALESCE(jsonb_object_agg(m.month, jsonb_build_object('byKind', m.kinds)), '{}'::jsonb) FROM (
    SELECT k.month, jsonb_object_agg(k.kind, k.statuses) AS kinds FROM (
      SELECT st.month, st.kind, jsonb_object_agg(st.status, st.n) AS statuses FROM (
        SELECT to_char((gone.created AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Muscat', 'YYYY-MM') AS month,
               gone.kind, COALESCE(gone.status, 'NONE') AS status, count(*)::int AS n
          FROM gone GROUP BY 1, 2, 3) st
      GROUP BY st.month, st.kind) k
    GROUP BY k.month) m))`;

// ── The statements ──────────────────────────────────────────────────────────

/** rate-limit-1d: spent token buckets, oldest first. */
export function rateLimitPurgeSql(now: Date, limit: number, run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['rate-limit-1d'];
  const cutoff = retentionCutoff(rule, now);
  return Prisma.sql`WITH doomed AS (
    SELECT "key" FROM "RateLimit" WHERE "updatedAt" < ${ts(cutoff)} ORDER BY "updatedAt" LIMIT ${limit}
  ), gone AS (
    DELETE FROM "RateLimit" x USING doomed WHERE x."key" = doomed."key" AND x."updatedAt" < ${ts(cutoff)}
    RETURNING x."updatedAt" AS d,
      CASE WHEN starts_with(x."key", 'login:user:') THEN 'login:user'
           WHEN starts_with(x."key", 'login:ip:') THEN 'login:ip'
           WHEN starts_with(x."key", 'passwordreset') THEN 'passwordreset'
           ELSE 'other' END AS kind
  ), s AS (
    ${summaryInsert(rule, run, cutoff, Prisma.sql`jsonb_build_object('byKind', ${countBy(Prisma.sql`gone.kind`)})`)}
  )
  ${OUTCOME}`;
}

/**
 * import-payload-90d: the verbatim payload of FINISHED import rows (promoted or
 * rejected, or held back and excluded 90 days ago) in a batch not being promoted.
 * The row, its outcome and its exclusion are kept. Counted by batch and state.
 *
 * Code review 2026-11-10 (second round): and every row, whatever its state, of a
 * batch that can never load it — one DISCARDED, or a customer batch uploaded
 * before the cut-off that was never loaded (READY, FAILED, or PROMOTING with no
 * live lease, and no row a promote has touched: the same "loaded" test as
 * lib/import-master-lookup.ts batchLoadHistory). Such a batch is long past the
 * 7-day limit of a staged batch (lib/import-batch-guard.ts), so promote, resume
 * and every fix refuse it; its rows kept the customer's details for ever. A
 * batch a load has touched keeps its CLEAN rows (they may be fixed rows still
 * to load), as before.
 */
export function importPayloadPurgeSql(now: Date, limit: number, run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['import-payload-90d'];
  const cutoff = retentionCutoff(rule, now);
  // A finished row: promoted or rejected, or held back and excluded before the cut-off.
  const finished = (r: string) =>
    Prisma.sql`(${Prisma.raw(r)}."state" IN ('PROMOTED', 'REJECTED') OR (${Prisma.raw(r)}."state" = 'QUARANTINED' AND ${Prisma.raw(r)}."excludedAt" < ${ts(cutoff)}))`;
  const hasPayload = (r: string) =>
    Prisma.raw(`(${r}."raw" <> '{}'::jsonb OR ${r}."parsed" IS NOT NULL OR ${r}."issues" IS NOT NULL OR ${r}."corrections" IS NOT NULL)`);
  // A batch that can never load its rows again: discarded, or staged before the
  // cut-off and never loaded, with no promote running on it.
  //
  // Worked out ONCE per statement, in a MATERIALIZED CTE (code review 2026-11-10,
  // second round, adversarial review). Written inline under the OR of the row
  // predicate, the "never loaded" NOT EXISTS could not become an anti-join. The
  // planner hashed it only while the rows a load touched fit in work_mem; past
  // that it ran as a correlated SubPlan for every candidate row, and for a
  // never-loaded batch each run read every row of that batch, jsonb and all,
  // because none matched - twice per row (here and in the UPDATE). Measured on
  // PostgreSQL 17: over 120 s for one 2,000-row statement against a 6,000-row
  // abandoned master, past the transaction timeout every night. Here the
  // NOT EXISTS sits at the top level of its own WHERE (an anti-join, once per
  // batch), and the row predicate tests membership in an uncorrelated list.
  const dead = Prisma.sql`dead AS MATERIALIZED (
    SELECT db."id" FROM "ImportBatch" db WHERE db."status" = 'DISCARDED'
    UNION
    SELECT db."id" FROM "ImportBatch" db
     WHERE db."kind" = 'CUSTOMER'
       AND db."status" IN ('READY', 'FAILED', 'PROMOTING')
       AND db."uploadedAt" < ${ts(cutoff)}
       AND (db."promoteLeaseUntil" IS NULL OR db."promoteLeaseUntil" < ${ts(now)})
       AND NOT EXISTS (
         SELECT 1 FROM "ImportRow" lr
          WHERE lr."batchId" = db."id"
            AND (lr."state" IN ('PROMOTED', 'REJECTED')
                 OR lr."parsed"->'fixedFrom'->>'state' = 'REJECTED'
                 OR lr."parsed"->>'fixedAfterLoad' = 'true'))
  )`;
  const deadBatch = (b: string) => Prisma.sql`${Prisma.raw(b)}."id" IN (SELECT dead."id" FROM dead)`;
  return Prisma.sql`WITH ${dead}, doomed AS (
    SELECT r."id"
      FROM "ImportRow" r
      JOIN "ImportBatch" b ON b."id" = r."batchId"
     WHERE r."createdAt" < ${ts(cutoff)}
       AND ((b."status" <> 'PROMOTING' AND ${finished('r')}) OR ${deadBatch('b')})
       AND ${hasPayload('r')}
     ORDER BY r."createdAt"
     LIMIT ${limit}
  ), gone AS (
    UPDATE "ImportRow" x
       SET "raw" = '{}'::jsonb, "parsed" = NULL, "issues" = NULL, "corrections" = NULL
      FROM doomed
     WHERE x."id" = doomed."id"
       AND x."createdAt" < ${ts(cutoff)}
       AND ${hasPayload('x')}
       AND EXISTS (SELECT 1 FROM "ImportBatch" xb WHERE xb."id" = x."batchId"
                     AND ((xb."status" <> 'PROMOTING' AND ${finished('x')}) OR ${deadBatch('xb')}))
    RETURNING x."createdAt" AS d, x."batchId" AS batch, x."state"::text AS state, x."excludedAt" AS excluded
  ), s AS (
    ${summaryInsert(
      rule,
      run,
      cutoff,
      Prisma.sql`jsonb_build_object(
        'byBatch', (SELECT COALESCE(jsonb_object_agg(bb.batch, bb.states), '{}'::jsonb) FROM (
                      SELECT st.batch, jsonb_object_agg(st.state, st.n) AS states FROM (
                        SELECT gone.batch, gone.state, count(*)::int AS n FROM gone GROUP BY 1, 2) st
                      GROUP BY st.batch) bb),
        'excludedAt', CASE WHEN count(gone.excluded) > 0
                           THEN jsonb_build_object('oldest', min(gone.excluded), 'newest', max(gone.excluded)) END)`
    )}
  )
  ${OUTCOME}`;
}

/**
 * temix-daily-payload-90d: the verbatim payload (raw, parsed) of the staged rows
 * of a daily Temix file, once the row is past the cut-off (the plan: cleared at
 * 90 days, beside import-payload-90d). The row keeps its codes, hold reasons and
 * outcome, and the ledger (TemixChange) is not touched.
 *
 * Review of stage 1: whatever the file's state, as the import rule does for a
 * batch that can never load (code review 2026-11-10, second round). A file
 * LOADED or DISCARDED; and one left STAGED or CHECKED, or stopped APPLYING or
 * FINALIZING with no live lease, uploaded before the cut-off: before, such a file
 * kept its rows' names, phones, addresses and CR numbers for ever. Only a file
 * with a live lease (a load running at that moment) keeps them. Counted by file
 * and outcome.
 */
export function temixDailyPayloadPurgeSql(now: Date, limit: number, run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['temix-daily-payload-90d'];
  const cutoff = retentionCutoff(rule, now);
  // The same expression as the partial index TemixDailyRow_payload_createdAt_idx.
  const hasPayload = (r: string) => Prisma.raw(`(${r}."raw" <> '{}'::jsonb OR ${r}."parsed" IS NOT NULL)`);
  // A file no load is running on: finished, or left unfinished before the cut-off
  // with no live lease.
  const noLiveLoad = (f: string) =>
    Prisma.sql`(${Prisma.raw(f)}."state" IN ('LOADED', 'DISCARDED')
         OR (${Prisma.raw(f)}."uploadedAt" < ${ts(cutoff)}
             AND (${Prisma.raw(f)}."state" IN ('STAGED', 'CHECKED')
                  OR (${Prisma.raw(f)}."state" IN ('APPLYING', 'FINALIZING')
                      AND (${Prisma.raw(f)}."applyLeaseUntil" IS NULL OR ${Prisma.raw(f)}."applyLeaseUntil" < ${ts(now)})))))`;
  return Prisma.sql`WITH doomed AS (
    SELECT r."id"
      FROM "TemixDailyRow" r
      JOIN "TemixDailyFile" f ON f."id" = r."fileId"
     WHERE r."createdAt" < ${ts(cutoff)}
       AND ${hasPayload('r')}
       AND ${noLiveLoad('f')}
     ORDER BY r."createdAt"
     LIMIT ${limit}
  ), gone AS (
    UPDATE "TemixDailyRow" x
       SET "raw" = '{}'::jsonb, "parsed" = NULL
      FROM doomed
     WHERE x."id" = doomed."id"
       AND x."createdAt" < ${ts(cutoff)}
       AND ${hasPayload('x')}
       AND EXISTS (SELECT 1 FROM "TemixDailyFile" xf WHERE xf."id" = x."fileId" AND ${noLiveLoad('xf')})
    RETURNING x."createdAt" AS d, x."fileId" AS file, x."outcome"::text AS outcome
  ), s AS (
    ${summaryInsert(
      rule,
      run,
      cutoff,
      Prisma.sql`jsonb_build_object(
        'byFile', (SELECT COALESCE(jsonb_object_agg(ff.file, ff.outcomes), '{}'::jsonb) FROM (
                     SELECT o.file, jsonb_object_agg(o.outcome, o.n) AS outcomes FROM (
                       SELECT gone.file, gone.outcome, count(*)::int AS n FROM gone GROUP BY 1, 2) o
                     GROUP BY o.file) ff))`
    )}
  )
  ${OUTCOME}`;
}

/** notification-unread-180d: notifications nobody ever opened. */
export function unreadNotificationPurgeSql(now: Date, limit: number, run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['notification-unread-180d'];
  const cutoff = retentionCutoff(rule, now);
  return Prisma.sql`WITH doomed AS (
    SELECT "id" FROM "Notification" WHERE "readAt" IS NULL AND "createdAt" < ${ts(cutoff)} ORDER BY "createdAt" LIMIT ${limit}
  ), gone AS (
    DELETE FROM "Notification" x USING doomed
     WHERE x."id" = doomed."id" AND x."readAt" IS NULL AND x."createdAt" < ${ts(cutoff)}
    RETURNING x."createdAt" AS d, x."createdAt" AS created, x."kind"::text AS kind, x."emailStatus" AS status
  ), s AS (
    ${summaryInsert(rule, run, cutoff, NOTIFICATION_DETAIL)}
  )
  ${OUTCOME}`;
}

/** notification-read-90d: notifications read 90 days ago (the SLA sweep's clean-up). */
export function readNotificationPurgeSql(now: Date, limit: number, run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['notification-read-90d'];
  const cutoff = retentionCutoff(rule, now);
  return Prisma.sql`WITH doomed AS (
    SELECT "id" FROM "Notification" WHERE "readAt" IS NOT NULL AND "readAt" < ${ts(cutoff)} ORDER BY "readAt" LIMIT ${limit}
  ), gone AS (
    DELETE FROM "Notification" x USING doomed
     WHERE x."id" = doomed."id" AND x."readAt" IS NOT NULL AND x."readAt" < ${ts(cutoff)}
    RETURNING x."readAt" AS d, x."createdAt" AS created, x."kind"::text AS kind, x."emailStatus" AS status
  ), s AS (
    ${summaryInsert(rule, run, cutoff, NOTIFICATION_DETAIL)}
  )
  ${OUTCOME}`;
}

/**
 * cron-run-90d: scheduled runs past the cut-off whose Oman day is kept in
 * JobRunDay (gap 21, lib/job-run-day.ts). A day without its row keeps its runs.
 */
export function cronRunPurgeSql(cutoff: Date, limit: number, run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['cron-run-90d'];
  const summarisedDay = (c: string) =>
    Prisma.raw(
      `EXISTS (SELECT 1 FROM "JobRunDay" j WHERE j."key" = ${c}."key" AND j."day" = ((${c}."at" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Muscat')::date)`
    );
  return Prisma.sql`WITH doomed AS (
    SELECT c."id" FROM "CronRun" c
     WHERE c."at" < ${ts(cutoff)} AND ${summarisedDay('c')}
     ORDER BY c."at"
     LIMIT ${limit}
  ), gone AS (
    DELETE FROM "CronRun" x USING doomed
     WHERE x."id" = doomed."id" AND x."at" < ${ts(cutoff)} AND ${summarisedDay('x')}
    RETURNING x."at" AS d, x."key" AS k
  ), s AS (
    ${summaryInsert(rule, run, cutoff, Prisma.sql`jsonb_build_object('byKey', ${countBy(Prisma.sql`gone.k`)})`)}
  )
  ${OUTCOME}`;
}

/**
 * photo-detached-30d: ONE detached photo's row, just before its file is deleted
 * from R2 in the same transaction (app/api/cron/photo-gc, which holds the row's
 * lock across both and has checked that no live slot shows the photo). The row is
 * deleted only if it is still detached past the cut-off; its AttachmentHistory
 * DELETE row and any slot the foreign keys clear are written by the database in the
 * same statement. All of it counts only if the file went too: an error from R2
 * rolls it back, this summary included.
 */
export function photoPurgeSql(attachmentId: string, now: Date, run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['photo-detached-30d'];
  const cutoff = retentionCutoff(rule, now);
  return Prisma.sql`WITH gone AS (
    DELETE FROM "Attachment" x
     WHERE x."id" = ${attachmentId} AND x."deletedAt" IS NOT NULL AND x."deletedAt" < ${ts(cutoff)}
    RETURNING x."deletedAt" AS d, x."kind"::text AS kind
  ), s AS (
    ${summaryInsert(rule, run, cutoff, Prisma.sql`jsonb_build_object('byKind', ${countBy(Prisma.sql`gone.kind`)})`)}
  )
  ${OUTCOME}`;
}

/** password-history-last-5: a person's older password hashes, past the newest `keepIds`. */
export function passwordHistoryPurgeSql(userId: string, keepIds: string[], run: PurgeRun): Prisma.Sql {
  const rule = RETENTION_RULES['password-history-last-5'];
  return Prisma.sql`WITH gone AS (
    DELETE FROM "PasswordHistory" x
     WHERE x."userId" = ${userId} AND NOT (x."id" = ANY(${keepIds}::text[]))
    RETURNING x."createdAt" AS d
  ), s AS (
    ${summaryInsert(rule, run, null, Prisma.sql`NULL::jsonb`)}
  )
  ${OUTCOME}`;
}

// ── Running them ────────────────────────────────────────────────────────────

type Raw = Pick<PrismaClient, '$queryRaw'> | Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * Run one purge statement and check it summarised what it removed. Throws on a
 * mismatch; inside a transaction (as every caller runs it) that rolls the batch
 * back, so the deletion is undone with its missing summary.
 */
export async function runPurge(db: Raw, rule: RetentionRuleId, statement: Prisma.Sql): Promise<number> {
  const rows = await (db as Pick<PrismaClient, '$queryRaw'>).$queryRaw<Array<{ affected: number | bigint; summarised: number | bigint }>>(
    statement
  );
  return checkPurgeOutcome(rule, {
    affected: Number(rows[0]?.affected ?? 0),
    summarised: Number(rows[0]?.summarised ?? 0),
  });
}

/** The run id the summaries of one job run share. */
export function purgeRunId(job: string, startedAt: Date): string {
  return `${job}:${startedAt.toISOString()}`;
}
