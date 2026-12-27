/**
 * Qareen's morning check (2026-12; docs/OPERATIONS.md sections 5d and 5o).
 *
 * Daily via vercel.json at 03:20 UTC (07:20 Oman): the engine, on NMWC's sales dashboard, makes the
 * salesmen's pages of the day at 06:30 when its figures are there. Three things, and each is done
 * whatever became of the others:
 *   - the salesmen's accounts go to the engine (lib/qareen/accounts.ts), so that its administrator
 *     can link a man who never opened Qareen, and sees a changed name or route the same morning;
 *   - the engine is asked whether it is up, takes our key and has made the pages of today;
 *   - RoutePro's plan of visits is fetched and kept here, for Today (lib/route-plan-db.ts). It is the
 *     last: the alert about the others does not wait for it. An engine that does not know this call
 *     yet changes nothing and is no finding.
 *
 * What the check finds is one alert to the operators, in numbers, never a name. The run stays a
 * healthy one then: it did its work, and a failed run would be a second alert about the same thing.
 * About the plan there is no alert: yesterday's stays, and the counts say so. The run fails only when
 * its own work did: the database here did not do its part, or an engine that is up did not take the
 * accounts. With Qareen not connected nothing is read, called or said.
 *
 * Authenticates by `Authorization: Bearer ${CRON_SECRET}` like every cron route. The answer and the
 * log line hold counts only; the heartbeat keeps the answer as its detail.
 */
import { NextRequest, NextResponse } from 'next/server';
import { sendAlert } from '@/lib/alert';
import { cronAuthorized } from '@/lib/cron-auth';
import { withHeartbeat } from '@/lib/heartbeat';
import { withinDeadline } from '@/lib/insights/rollout';
import { logger } from '@/lib/logger';
import { qareenAccounts } from '@/lib/qareen/accounts';
import { getQareenHealth, getQareenPlan, sendQareenAccounts } from '@/lib/qareen/client';
import { qareenConfigured } from '@/lib/qareen/config';
import { KEEP_PLAN_MS, keepPlan, type KeptPlan } from '@/lib/route-plan-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The engine takes 500 rows and 256 KB a call. This many stay below both, whatever the names. */
const ROWS_A_CALL = 250;
/** A database that stops in the middle of its answer: the engine is asked all the same, in time. */
const READ_MS = 10_000;
/** The same for the plan: a little after keepPlan's own limits, and in time for the run to be recorded. */
const KEEP_MS = KEEP_PLAN_MS + 1_000;
const WHAT_TO_DO = 'What to do: docs/OPERATIONS.md, section 5o.';

type Sent = {
  state: 'taken' | 'unread' | 'refused' | 'lost';
  /** How many the engine took. */
  accounts: number;
  leftOut: number;
};

async function sendList(): Promise<Sent> {
  let list: Awaited<ReturnType<typeof qareenAccounts>>;
  try {
    list = await withinDeadline(qareenAccounts(), READ_MS);
  } catch (err) {
    // The class only: a database error's text can hold an address or a person's data.
    const name = err instanceof Error ? err.name : 'unknown';
    logger.error({ err: name }, 'cron.qareen_morning.unread');
    return { state: 'unread', accounts: 0, leftOut: 0 };
  }
  const { accounts, leftOut } = list;
  for (let from = 0; from < accounts.length; from += ROWS_A_CALL) {
    const r = await sendQareenAccounts(accounts.slice(from, from + ROWS_A_CALL));
    if (r.state !== 'answered') {
      return { state: r.state === 'refused' ? 'refused' : 'lost', accounts: from, leftOut };
    }
  }
  return { state: 'taken', accounts: accounts.length, leftOut };
}

/** `unknown`: an older engine, which has no such call. `lost`: no usable answer. */
async function refreshPlan(): Promise<KeptPlan | 'unknown' | 'lost' | 'not_kept'> {
  const plan = await getQareenPlan();
  if (plan.state !== 'answered') return plan.state === 'unknown' ? 'unknown' : 'lost';
  try {
    return await withinDeadline(keepPlan(plan.body), KEEP_MS);
  } catch (err) {
    const name = err instanceof Error ? err.name : 'unknown';
    logger.error({ err: name }, 'cron.qareen_morning.plan_not_kept');
    return 'not_kept';
  }
}

async function handle(req: NextRequest) {
  if (!cronAuthorized(req.headers.get('authorization'))) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  if (!qareenConfigured()) return NextResponse.json({ skipped: 'not_connected' });

  const list = await sendList();
  const health = await getQareenHealth();

  const isUp = health.state === 'answered';
  const keyRefused = !isUp && (health.state === 'refused' || list.state === 'refused');
  // Null from an engine that cannot tell: nothing is said then.
  const today = isUp ? health.body.today : null;
  // A Friday or a closure day has no pages, and without pilots nobody waits for one.
  const missing = today?.workingDay ? Math.max(0, today.pilots - today.pages) : 0;
  // Made, but he cannot open it: no account of his is linked, or it is switched off, has another role,
  // or its name was changed and nobody has looked yet.
  const shutOut =
    today?.workingDay && today.linked !== null ? Math.max(0, today.pilots - today.linked) : 0;

  let found: { scope: string; message: string } | null = null;
  if (keyRefused) {
    found = { scope: 'key', message: "Qareen: the sales dashboard refuses the CRM's key." };
  } else if (!isUp) {
    const message = 'Qareen cannot be reached: the sales dashboard gave no usable answer.';
    found = { scope: 'engine', message };
  } else if (today && missing > 0) {
    const message = `Qareen: ${today.pages} of ${today.pilots} pages of today are made.`;
    found = { scope: 'pages', message };
  } else if (today && shutOut > 0) {
    const message = `Qareen: ${today.linked} of ${today.pilots} salesmen can open their page of today.`;
    found = { scope: 'linked', message };
  }
  if (found) {
    await sendAlert({
      severity: 'warn',
      event: 'qareen.morning',
      scope: found.scope,
      message: `${found.message} ${WHAT_TO_DO}`,
    });
  }

  const plan = await refreshPlan();
  const kept = typeof plan === 'string' ? null : plan;

  const counts = {
    accounts: list.accounts,
    leftOut: list.leftOut,
    workingDay: today?.workingDay ?? null,
    pilots: today?.pilots ?? null,
    pages: today?.pages ?? null,
    linked: today?.linked ?? null,
    missing,
    shutOut,
    unreachable: !isUp && !keyRefused ? 1 : 0,
    keyRefused: keyRefused ? 1 : 0,
    // The plan that is kept now, and the visits in today's answer that no shop of the CRM is on.
    planShops: kept?.shops ?? null,
    planParked: kept?.parked ?? null,
    planNotFound: kept?.notFound ?? 0,
    planOtherRoute: kept?.otherRoute ?? 0,
    planUnchanged: kept?.outcome === 'unchanged' ? 1 : 0,
    // The answer was empty, or much smaller than what is kept.
    planHeld: kept?.outcome === 'held' ? 1 : 0,
    // These two only of an engine that is up: when it is not, the alert above says it already.
    planLost: isUp && plan === 'lost' ? 1 : 0,
    listErrors: isUp && (list.state === 'refused' || list.state === 'lost') ? 1 : 0,
    dbErrors: (list.state === 'unread' ? 1 : 0) + (plan === 'not_kept' ? 1 : 0),
  };
  logger.info(counts, 'cron.qareen_morning');
  return NextResponse.json(counts);
}

// B5: every finished run is a heartbeat (lib/heartbeat.ts). What the check found stands there under
// `lookAt`. tests/unit/cron-heartbeat-guard.test.ts holds every *Errors key to this.
export const GET = withHeartbeat(
  'qareen-morning',
  handle,
  (body) => Number(body?.dbErrors ?? 0) === 0 && Number(body?.listErrors ?? 0) === 0
);
