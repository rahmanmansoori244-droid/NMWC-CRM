/**
 * Item 9: everything the Service status page (app/(app)/status) shows, read in
 * one place. The verdicts come from lib/service-levels.ts, which is pure; this
 * file only reads.
 *
 * Not a server action (no 'use server'), so nothing here is callable from the
 * browser; the page gates the role before calling it.
 *
 * No customer is named and no person is named. Two things keep it that way:
 *   - a job's last error text is dropped here (withoutErrorText): it is scrubbed,
 *     but it stays behind the monitor bearer (lib/heartbeat.ts);
 *   - the approval figures are people's decisions, so for anyone but the Data
 *     Steward they are read only at the Supervisor step, on requests in the
 *     viewer's own regions (ApprovalsScope, countedInRegions): requests that
 *     viewer can already open at /approvals/[id], at the one step whose due
 *     times their /approvals queue shows. Company-wide approval figures leaked single-holder
 *     steps (the GM, the Finance Manager) by subtraction under four different
 *     rules (reviews of 2026-09-27; lib/service-levels.ts approvalsForManager
 *     says how).
 * Everything else is a company-wide count or duration about the system, not a
 * person, the same call as /api/perf-probe (AUDITOR-BRIEF §5).
 *
 * Bounded reads: CronRun by (key, at), at most 30 days of one job; approval
 * decisions by the EditApproval (at) index, aggregated in SQL to one row per tier;
 * the open queue by the SUBMITTED rows. One read is bounded only by history: the
 * reactivations decided in the window are found by scanning decided change
 * requests (no index on reviewedAt), the same shape as the dashboard's approvals
 * chart. Acceptable at this page's audience and this data's size; an index on
 * CustomerEdit(reviewedAt) would fix both if either grows.
 */
import { EditState, ImportBatchStatus, Prisma } from '@prisma/client';
import { prisma } from './db';
import { loadHeartbeatReport, type HeartbeatReport } from './heartbeat';
import { TEMIX_QUEUE_WHERE } from './temix';
import { splitStalledDailyLoads, stalledDailyLoadWhere } from './temix-daily-apply';
import { loadPilotWaiting } from './temix-daily-check-load';
import { realRequestSql } from './test-records';
import { workingMinutesBetween } from './working-hours';
import {
  PARSING_LOOKBACK_HOURS,
  PARSING_STUCK_AFTER_MIN,
  PROMOTE_STUCK_AFTER_MIN,
  MANAGER_VIEW_ROLES,
  STEP_ROLES,
  approvalsResult,
  availabilityResult,
  backupResult,
  importsStatus,
  sloById,
  slaSweepResult,
  temixBacklogStatus,
  windowStart,
  type RatioResult,
  type RunSample,
  type SloStatus,
  type SlotResult,
  type TierDecisions,
} from './service-levels';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export type OpenTier = {
  role: string;
  open: number;
  pastDue: number;
  /** Working minutes the oldest open step has waited. */
  oldestWorkingMinutes: number | null;
};

/**
 * Whose approvals the figures count: the whole company (the Data Steward), or the
 * requests in these regions (anyone else — a Manager's `managedRegionIds`; none
 * at all counts nothing).
 */
export type ApprovalsScope = 'company' | { regionIds: string[] };

/**
 * The requests a Manager of these regions can open at /approvals/[id], by the
 * test that page applies: a CREATE by the CURRENT region of its draft branches'
 * routes, anything else by the customer's live branches. Built only from these,
 * a figure adds nothing that Manager could not already read one request at a
 * time. openableInRegionsSql is the same test for the raw queries;
 * tests/integration/service-levels.test.ts holds both to the page's.
 */
export function openableInRegions(regionIds: string[]): Prisma.CustomerEditWhereInput {
  return {
    OR: [
      { process: 'CREATE', branchDrafts: { some: { route: { regionId: { in: regionIds } } } } },
      {
        process: { not: 'CREATE' },
        customer: { branches: { some: { regionId: { in: regionIds }, deletedAt: null } } },
      },
    ],
  };
}

/** openableInRegions over the CustomerEdit aliased `e`. Also the dashboard's request gate (lib/insights/sql.ts). */
export function openableInRegionsSql(regionIds: string[]): Prisma.Sql {
  return Prisma.sql`(
    (e."process" = 'CREATE' AND EXISTS (
       SELECT 1 FROM "EditBranchDraft" d JOIN "Route" r ON r."id" = d."routeId"
        WHERE d."editId" = e."id" AND r."regionId" = ANY(${regionIds}::text[])))
    OR (e."process" <> 'CREATE' AND EXISTS (
       SELECT 1 FROM "Branch" b
        WHERE b."customerId" = e."customerId" AND b."deletedAt" IS NULL
          AND b."regionId" = ANY(${regionIds}::text[]))))`;
}

/**
 * What a Manager's figures count: requests they can open (openableInRegions),
 * and of reactivations only those of a branch in their regions — the ones
 * /reactivations lists for them and approveReactivation lets them decide. A
 * customer with branches in two regions must not put one region's reactivation
 * on the other region's Manager's figures (review of f0e6776). A subset of
 * openableInRegions, so it counts nothing that Manager cannot open.
 */
export function countedInRegions(regionIds: string[]): Prisma.CustomerEditWhereInput {
  return {
    AND: [
      openableInRegions(regionIds),
      { OR: [{ isReactivation: false }, { branch: { regionId: { in: regionIds } } }] },
    ],
  };
}

/** countedInRegions over the CustomerEdit aliased `e`. Also the dashboard's request gate (lib/insights/sql.ts). */
export function countedInRegionsSql(regionIds: string[]): Prisma.Sql {
  return Prisma.sql`(${openableInRegionsSql(regionIds)}
    AND (NOT e."isReactivation" OR EXISTS (
       SELECT 1 FROM "Branch" rb WHERE rb."id" = e."branchId" AND rb."regionId" = ANY(${regionIds}::text[]))))`;
}

/**
 * The rows a non-company scope keeps: requests counted in its regions, at the
 * steps a Manager's view counts (lib/service-levels.ts MANAGER_VIEW_ROLES).
 * `role` is the SQL for the row's step.
 */
function managerScopeSql(scope: ApprovalsScope, role: Prisma.Sql): Prisma.Sql {
  if (scope === 'company') return Prisma.empty;
  return Prisma.sql`AND ${countedInRegionsSql(scope.regionIds)}
    AND ${role} = ANY(${[...MANAGER_VIEW_ROLES]}::text[])`;
}

export type ServiceStatus = {
  now: Date;
  availability: SlotResult & { since: Date | null; p95DbMs: number | null };
  slaSweep: SlotResult & { since: Date | null };
  backup: RatioResult & { since: Date | null; missedDays: number };
  approvals: RatioResult & { since: Date | null; untracked: number; tiers: TierDecisions[] };
  openApprovals: OpenTier[];
  temix: {
    status: SloStatus;
    waiting: number;
    oldestWaitingSince: Date | null;
    uploadedAwaitingTemix: number;
  };
  /**
   * stuckDailyLoads: daily Temix loads interrupted (lib/temix-daily-apply.ts
   * stalledDailyLoadWhere). dailyLoadsHeldByPilot: the same loads while the
   * pilot rule holds; Resume cannot move them, so they are not a breach.
   */
  imports: { status: SloStatus; stuckPromotes: number; stuckUploads: number; stuckDailyLoads: number; dailyLoadsHeldByPilot: number };
  jobs: JobState[];
};

/** What a job's report keeps for the monitor bearer: the error text and the run's own counts. */
type BearerOnly = 'lastError' | 'counts' | 'lookAt';
/** A job as the page may show it: the rest of the report, plus Vercel's last successful run. */
export type JobState = Omit<HeartbeatReport, BearerOnly> & { lastVercelRunAt: string | null };

/**
 * A failed job's error text is scrubbed, but it is served only to the monitor
 * bearer (lib/heartbeat.ts): this page is for Managers, and it is dropped here,
 * before anything renders.
 */
export function withoutErrorText(job: HeartbeatReport, lastVercelRunAt: Date | null = null): JobState {
  const rest: Partial<HeartbeatReport> = { ...job };
  delete rest.lastError;
  delete rest.counts;
  delete rest.lookAt;
  return { ...(rest as Omit<HeartbeatReport, BearerOnly>), lastVercelRunAt: lastVercelRunAt?.toISOString() ?? null };
}

/**
 * "Measuring since …" only while the first measurement is inside the window.
 * Once the history is longer than the window, the window is full and the line
 * must go (review, 2026-09-27: it used to stay for ever, dated a month back).
 */
export function sinceFor(first: Date | null, nominalStart: Date): Date | null {
  return first && first.getTime() > nominalStart.getTime() ? first : null;
}

/** First stored run of each job: where each window starts measuring. */
async function firstRuns(): Promise<Map<string, Date>> {
  const rows = await prisma.$queryRaw<{ key: string; first: Date }[]>`
    SELECT "key", min("at") AS "first" FROM "CronRun" GROUP BY "key"`;
  return new Map(rows.map((r) => [r.key, r.first]));
}

/**
 * The last successful run each job had from Vercel's own cron, over the last
 * week. The owner retires cron-job.org once Vercel is seen calling
 * (OPERATIONS.md §5d); the objective cards count every scheduler, so they cannot
 * show that, and this can.
 */
async function lastVercelRuns(now: Date): Promise<Map<string, Date>> {
  const rows = await prisma.$queryRaw<{ key: string; last: Date }[]>`
    SELECT "key", max("at") AS "last"
      FROM "CronRun"
     WHERE "source" = 'vercel' AND "ok" AND "at" >= ${new Date(now.getTime() - 7 * DAY)}
     GROUP BY "key"`;
  return new Map(rows.map((r) => [r.key, r.last]));
}

/**
 * Keep-warm, one row per 4-minute slot with a run in it: several schedulers can
 * call the same slot, and a slot counts once (lib/service-levels.ts). date_bin's
 * origin is on the hour, the same grid slotStarts() walks.
 */
async function keepWarmSlots(from: Date): Promise<RunSample[]> {
  const rows = await prisma.$queryRaw<{ slot: Date; ok: boolean }[]>`
    SELECT date_bin('4 minutes', "at", TIMESTAMP '2000-01-01') AS "slot", bool_or("ok") AS "ok"
      FROM "CronRun"
     WHERE "key" = 'keep-warm' AND "at" >= ${from}
     GROUP BY 1`;
  return rows.map((r) => ({ at: r.slot, ok: r.ok }));
}

async function p95DbMs(from: Date): Promise<number | null> {
  const [row] = await prisma.$queryRaw<{ p95: number | null }[]>`
    SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY "dbMs") AS "p95"
      FROM "CronRun"
     WHERE "key" = 'keep-warm' AND "ok" AND "dbMs" IS NOT NULL AND "at" >= ${from}`;
  return row?.p95 === null || row?.p95 === undefined ? null : Math.round(Number(row.p95));
}

async function runs(key: string, from: Date): Promise<RunSample[]> {
  return prisma.cronRun.findMany({
    where: { key, at: { gte: from } },
    select: { at: true, ok: true },
  });
}

/**
 * Approval decisions in the window, one row per step role. `tracked` are the
 * decisions carrying the stage snapshot (made on or after 2026-09-27); the rest
 * are reported as untracked, never judged.
 *
 * Reactivations are decided outside the step engine. Their change request has
 * kept its due time and its decision time since July 2026, so they are read from
 * there as the MANAGER tier, and counted from those records rather than from the
 * snapshot date. Since part C (gap 11) a reactivation's decision also writes an
 * EditApproval row (stepIndex 0, MANAGER, with the decider's authority); both
 * EditApproval queries below leave those rows out (e."isReactivation" = false),
 * so a reactivation is still counted once, from its request, and the figures do
 * not change. `firstCounted` is the
 * earliest tracked decision these figures could count, ever — fixed, so a
 * "Measuring since" line never moves with the window (review of dfa0ea9).
 */
async function approvalTiers(
  from: Date,
  scope: ApprovalsScope
): Promise<{ tiers: TierDecisions[]; firstCounted: Date | null }> {
  const steps = await prisma.$queryRaw<
    {
      role: string;
      decided: number;
      tracked: number;
      within: number;
      p50: number | null;
      p90: number | null;
    }[]
  >`
    SELECT a."role"::text AS "role",
           count(*)::int AS "decided",
           count(*) FILTER (WHERE a."slaDueAt" IS NOT NULL)::int AS "tracked",
           count(*) FILTER (WHERE a."slaDueAt" IS NOT NULL AND a."at" <= a."slaDueAt")::int AS "within",
           percentile_cont(0.5) WITHIN GROUP (ORDER BY a."workingMinutes") FILTER (WHERE a."slaDueAt" IS NOT NULL) AS "p50",
           percentile_cont(0.9) WITHIN GROUP (ORDER BY a."workingMinutes") FILTER (WHERE a."slaDueAt" IS NOT NULL) AS "p90"
      FROM "EditApproval" a
      JOIN "CustomerEdit" e ON e."id" = a."editId"
     WHERE a."at" >= ${from}
       AND e."isReactivation" = false
       -- Gap 30: a request by a test account or about a test customer is not counted.
       AND ${realRequestSql('e')}
       ${managerScopeSql(scope, Prisma.sql`a."role"::text`)}
     GROUP BY a."role"
     ORDER BY a."role"`;
  // "Measuring since" is the earliest decision these figures could count, under
  // the same scope: a Manager must not be shown the minute of the company's
  // first decision, made on a request they cannot open (review of f0e6776).
  const [first] = await prisma.$queryRaw<{ first: Date | null }[]>`
    SELECT min(a."at") AS "first"
      FROM "EditApproval" a
      JOIN "CustomerEdit" e ON e."id" = a."editId"
     WHERE a."slaDueAt" IS NOT NULL
       AND e."isReactivation" = false
       -- Gap 30: a request by a test account or about a test customer is not counted.
       AND ${realRequestSql('e')}
       ${managerScopeSql(scope, Prisma.sql`a."role"::text`)}`;

  const tiers: TierDecisions[] = steps.map((s) => ({
    role: s.role,
    decided: s.decided,
    tracked: s.tracked,
    within: s.within,
    p50Minutes: s.p50 === null ? null : Math.round(Number(s.p50)),
    p90Minutes: s.p90 === null ? null : Math.round(Number(s.p90)),
  }));
  let firstCounted: Date | null = first?.first ?? null;

  // Reactivations are the MANAGER tier: the company's, or a scope's only when a
  // Manager's view counts that step (it does not: lib/service-levels.ts).
  if (scope !== 'company' && !MANAGER_VIEW_ROLES.includes('MANAGER')) return { tiers, firstCounted };
  const reactivationWhere: Prisma.CustomerEditWhereInput = {
    isReactivation: true,
    // "Keep closed" ends REJECTED since 2026-10-07 (NEEDS_CORRECTION before it).
    state: { in: [EditState.APPROVED, EditState.NEEDS_CORRECTION, EditState.REJECTED] },
    ...(scope === 'company' ? {} : { AND: [countedInRegions(scope.regionIds)] }),
    // Gap 30 (lib/test-records.ts): realRequestSql's rule for a reactivation,
    // which always has its customer and is never a new-customer request.
    submittedBy: { isTest: false },
    customer: { isTest: false },
  };
  const [reactivations, firstReactivation] = await Promise.all([
    prisma.customerEdit.findMany({
      where: { ...reactivationWhere, reviewedAt: { gte: from } },
      select: { stageEnteredAt: true, submittedAt: true, slaDueAt: true, reviewedAt: true },
    }),
    // "Measuring since" is the earliest tracked decision ever counted, not the
    // earliest inside the window: that one moves every day (review of dfa0ea9).
    prisma.customerEdit.aggregate({
      where: { ...reactivationWhere, reviewedAt: { not: null }, slaDueAt: { not: null } },
      _min: { reviewedAt: true },
    }),
  ]);
  const earliest = firstReactivation._min.reviewedAt;
  if (earliest && (!firstCounted || earliest.getTime() < firstCounted.getTime())) firstCounted = earliest;
  if (reactivations.length > 0) {
    const minutes: number[] = [];
    let tracked = 0;
    let within = 0;
    for (const r of reactivations) {
      if (!r.reviewedAt || !r.slaDueAt) continue;
      tracked += 1;
      if (r.reviewedAt.getTime() <= r.slaDueAt.getTime()) within += 1;
      const entered = r.stageEnteredAt ?? r.submittedAt;
      if (entered) minutes.push(workingMinutesBetween(entered, r.reviewedAt));
    }
    tiers.push({
      role: 'MANAGER',
      decided: reactivations.length,
      tracked,
      within,
      p50Minutes: percentile(minutes, 0.5),
      p90Minutes: percentile(minutes, 0.9),
    });
  }
  return { tiers, firstCounted };
}

/** Linear-interpolated percentile, the same definition as percentile_cont. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round(s[lo]! + (s[hi]! - s[lo]!) * (pos - lo));
}

async function openApprovals(now: Date, scope: ApprovalsScope): Promise<OpenTier[]> {
  const rows = await prisma.$queryRaw<{ role: string; open: number; pastDue: number; oldest: Date | null }[]>`
    SELECT COALESCE(e."pendingRole"::text, 'SUPERVISOR') AS "role",
           count(*)::int AS "open",
           count(*) FILTER (WHERE e."slaDueAt" < ${now})::int AS "pastDue",
           min(COALESCE(e."stageEnteredAt", e."submittedAt")) AS "oldest"
      FROM "CustomerEdit" e
     WHERE e."state" = 'SUBMITTED'
       AND ${realRequestSql('e')}
       ${managerScopeSql(scope, Prisma.sql`COALESCE(e."pendingRole"::text, 'SUPERVISOR')`)}
     GROUP BY 1`;
  // Every step, waiting or not, so the page lists the same steps whatever waits.
  const byRole = new Map(rows.map((r) => [r.role, r]));
  const steps = scope === 'company' ? STEP_ROLES : MANAGER_VIEW_ROLES;
  const roles = [...steps, ...rows.map((r) => r.role).filter((r) => !steps.includes(r))];
  return roles.map((role) => {
    const r = byRole.get(role);
    return {
      role,
      open: r?.open ?? 0,
      pastDue: r?.pastDue ?? 0,
      oldestWorkingMinutes: r?.oldest ? workingMinutesBetween(r.oldest, now) : null,
    };
  });
}

async function temix(now: Date): Promise<ServiceStatus['temix']> {
  const [waiting, oldest, uploadedAwaitingTemix] = await Promise.all([
    prisma.customer.count({ where: TEMIX_QUEUE_WHERE }),
    // The queue's own predicate, never "pendingSince is set": the timestamp is
    // not cleared when a row is uploaded or synced (lib/temix.ts).
    prisma.customer.aggregate({ where: TEMIX_QUEUE_WHERE, _min: { temixSyncPendingSince: true } }),
    prisma.customer.count({ where: { temixSyncState: 'UPLOADED' } }),
  ]);
  const oldestWaitingSince = oldest._min.temixSyncPendingSince ?? null;
  return { status: temixBacklogStatus(oldestWaitingSince, now), waiting, oldestWaitingSince, uploadedAwaitingTemix };
}

async function imports(now: Date): Promise<ServiceStatus['imports']> {
  const promoteCutoff = new Date(now.getTime() - PROMOTE_STUCK_AFTER_MIN * MIN);
  const parsingCutoff = new Date(now.getTime() - PARSING_STUCK_AFTER_MIN * MIN);
  const parsingLookback = new Date(now.getTime() - PARSING_LOOKBACK_HOURS * 60 * MIN);
  const [stuckPromotes, stuckUploads, stalledDailyLoads, pilotWaiting] = await Promise.all([
    // Exactly what the Steward's Work list shows as interrupted: a promote whose
    // lease was released (an error, or a second promote refused while another
    // ran) is waiting for someone to resume it and counts at once, since nothing
    // records when it was released. Only a lease that simply ran out, with the
    // run that held it gone, gets the hour.
    prisma.importBatch.count({
      where: {
        OR: [
          { status: ImportBatchStatus.FAILED },
          { status: ImportBatchStatus.PROMOTING, promoteLeaseUntil: null },
          { status: ImportBatchStatus.PROMOTING, promoteLeaseUntil: { lt: promoteCutoff } },
        ],
      },
    }),
    // An upload whose request died between creating its batch and finishing the
    // read. It has no in-app way out (re-uploading makes a new batch), so it
    // counts for a day and then drops off (PARSING_LOOKBACK_HOURS).
    prisma.importBatch.count({
      where: { status: ImportBatchStatus.PARSING, uploadedAt: { lt: parsingCutoff, gte: parsingLookback } },
    }),
    // The daily Temix import (stage 5), counted as the promote is: a load whose
    // lease was released (a stop, an error) at once, one whose lease ran out
    // after the same hour.
    // While the pilot rule holds they are held by it, not stuck (review 2026-11-15, finding 3).
    prisma.temixDailyFile.count({ where: stalledDailyLoadWhere(promoteCutoff) }),
    loadPilotWaiting(prisma).then((w) => w.length),
  ]);
  const daily = splitStalledDailyLoads(stalledDailyLoads, pilotWaiting);
  return {
    status: importsStatus(stuckPromotes, stuckUploads, daily.stuck),
    stuckPromotes,
    stuckUploads,
    stuckDailyLoads: daily.stuck,
    dailyLoadsHeldByPilot: daily.heldByPilot,
  };
}

/**
 * `scope` has no default: every caller says whose approvals it counts, and only
 * the Data Steward's may be 'company' (app/(app)/status/page.tsx).
 */
export async function loadServiceStatus(scope: ApprovalsScope, now: Date = new Date()): Promise<ServiceStatus> {
  const nominal = (days: number) => new Date(now.getTime() - days * DAY);
  const first = await firstRuns();
  const kwFirst = first.get('keep-warm') ?? null;
  const sweepFirst = first.get('sla-escalate') ?? null;
  const backupFirst = first.get('db-backup') ?? null;
  const availabilityDays = sloById('availability').windowDays!;
  const sweepDays = sloById('sla-sweep').windowDays!;
  const backupDays = sloById('backup').windowDays!;
  const availabilityFrom = windowStart(now, availabilityDays, kwFirst);
  const sweepFrom = windowStart(now, sweepDays, sweepFirst);
  const backupFrom = windowStart(now, backupDays, backupFirst);
  const approvalsNominal = nominal(sloById('approvals').windowDays!);

  // Runs are read from the start of the slot/day containing the window start, so
  // the first slot or day is judged on everything that ran in it.
  const [kwRuns, dbP95, sweepRuns, backupRuns, approvals, open, temixState, importState, jobs, vercelRuns] =
    await Promise.all([
      availabilityFrom ? keepWarmSlots(floorTo(availabilityFrom, 4 * MIN)) : Promise.resolve([]),
      availabilityFrom ? p95DbMs(availabilityFrom) : Promise.resolve(null),
      sweepFrom ? runs('sla-escalate', floorTo(sweepFrom, 30 * MIN, 15 * MIN)) : Promise.resolve([]),
      backupFrom ? runs('db-backup', floorTo(backupFrom, DAY)) : Promise.resolve([]),
      approvalTiers(approvalsNominal, scope),
      openApprovals(now, scope),
      temix(now),
      imports(now),
      loadHeartbeatReport(now),
      lastVercelRuns(now),
    ]);

  return {
    now,
    availability: {
      ...availabilityResult(kwRuns, availabilityFrom, now),
      since: sinceFor(kwFirst, nominal(availabilityDays)),
      p95DbMs: dbP95,
    },
    slaSweep: { ...slaSweepResult(sweepRuns, sweepFrom, now), since: sinceFor(sweepFirst, nominal(sweepDays)) },
    backup: { ...backupResult(backupRuns, backupFrom, now), since: sinceFor(backupFirst, nominal(backupDays)) },
    approvals: {
      ...approvalsResult(approvals.tiers),
      since: sinceFor(approvals.firstCounted, approvalsNominal),
      tiers: approvals.tiers,
    },
    openApprovals: open,
    temix: temixState,
    imports: importState,
    jobs: jobs.map((j) => withoutErrorText(j, vercelRuns.get(j.key) ?? null)),
  };
}

function floorTo(d: Date, step: number, offset = 0): Date {
  return new Date(Math.floor((d.getTime() - offset) / step) * step + offset);
}

/** Exported for the integration test, which runs the real SQL. */
export const __internal = {
  keepWarmSlots,
  approvalTiers,
  openApprovals,
  firstRuns,
  p95DbMs,
  lastVercelRuns,
  openableInRegionsSql,
  countedInRegionsSql,
};
