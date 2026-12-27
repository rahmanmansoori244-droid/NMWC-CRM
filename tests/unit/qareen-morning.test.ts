// @vitest-environment node
/**
 * Qareen's morning check (2026-12; app/api/cron/qareen-morning), run through its real route, the
 * real heartbeat wrapper, the real client and the real alert, against the stand-in engine over a
 * real connection. The database, the log and the operators' webhook are doubles.
 *
 * What this file holds it to:
 *   - the list says of each man what his own call says of him, names salesmen only, and holds no
 *     row that would get the whole list refused;
 *   - all three calls are made, whatever became of the others;
 *   - what it finds is one alert, in numbers. A day without pages, no pilots or an engine that
 *     cannot tell are no finding, and with Qareen not connected nothing happens at all;
 *   - RoutePro's plan is kept, or yesterday's stays: the counts say which, and no alert does
 *     (how it is kept: route-plan-db.test.ts);
 *   - a finding is not a failed run; work the job could not do is one;
 *   - no name, no sign-in name, no code of a customer, no key and no address gets into a log line,
 *     an alert, the answer or the heartbeat's row. That is looked for after every test.
 *
 * Every name, key and address here is made up.
 */
process.env.RATE_LIMIT_BACKEND = 'memory';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { NextRequest } from 'next/server';
import { HIS_ROUTE, madeUpCustomer } from '../support/his-customers';
import { planTables, type PlanTables } from '../support/plan-tables';
import { VECTOR, vectorKey } from '../support/qareen-vector';

type Row = {
  id: string;
  username: string;
  fullName: string;
  role: string;
  isActive: boolean;
  isTest: boolean;
  ownedRoute: { code: string } | null;
};
type Query = { where: Record<string, unknown>; select: Record<string, unknown> };
const h = vi.hoisted(() => ({
  users: [] as Row[],
  /** What the database does instead of answering. */
  dbError: null as Error | null,
  /** It takes the question and never answers. */
  dbHangs: false,
  reads: [] as unknown[],
  me: null as null | { id: string; role: string },
  /** The heartbeat's rows, as they are written. */
  beats: [] as Array<Record<string, unknown>>,
  log: [] as Array<{ level: string; line: Record<string, unknown>; message: string }>,
  /** RoutePro's plan in the CRM, and the customers and routes it is laid on. */
  tables: {} as PlanTables,
  test: 0,
}));
vi.mock('@/lib/db', async () => {
  const { planClient } = await import('../support/plan-tables');
  const matching = (q: Query): Array<Record<string, unknown>> => {
    h.reads.push(q);
    if (h.dbError) throw h.dbError;
    const rows = h.users as Array<Record<string, unknown>>;
    return rows
      .filter((u) => Object.entries(q.where).every(([k, v]) => u[k] === v))
      .map((u) => Object.fromEntries(Object.keys(q.select).map((k) => [k, u[k]])));
  };
  return {
    prisma: {
      user: {
        findMany: async (q: Query) => (h.dbHangs ? new Promise<never>(() => {}) : matching(q)),
        findUnique: async (q: Query) => matching(q)[0] ?? null,
      },
      cronHeartbeat: {
        upsert: async (q: { create: Record<string, unknown> }) => void h.beats.push(q.create),
      },
      cronRun: { create: async () => ({}) },
      ...planClient(h.tables),
    },
  };
});
vi.mock('@/lib/session', () => ({ requireActor: async () => h.me }));
vi.mock('@/lib/logger', () => {
  const at = (level: string) => (line: Record<string, unknown>, message: string) => {
    h.log.push({ level, line, message });
  };
  return { logger: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') } };
});
// One alert in four hours is lib/alert.ts's own rule (alert.test.ts): here every test may raise one.
// And every test has the job's allowance of calls to itself: this file makes more than one has.
vi.mock('@/lib/rate-limit', async (original) => {
  const real = await original<typeof import('@/lib/rate-limit')>();
  const own: typeof real.checkLimitLocal = (key, cfg) =>
    real.checkLimitLocal(`${h.test} ${key}`, cfg);
  return {
    ...real,
    checkLimit: async () => ({ ok: true, retryAfterSec: 0 }),
    checkLimitLocal: own,
  };
});

import { GET } from '@/app/api/cron/qareen-morning/route';
import { heartbeatReport, type HeartbeatRow } from '@/lib/heartbeat';
import { qareenAccounts } from '@/lib/qareen/accounts';
import { sendQareenAccounts } from '@/lib/qareen/client';
import { qareenIdentity } from '@/lib/qareen/identity';
import { KEEP_PLAN_MS } from '@/lib/route-plan-db';
import { startFakeQareen, type Plan, type Seen } from '../e2e/launch/support/fake-qareen';

const HOOK = 'https://hooks.example.test/made-up/HOOKSECRET';
const BEARER = 'c'.repeat(40);
const DATABASE = 'db.example.test:5432';
const TODAY = '2031-03-04';

const SALIM: Row = {
  id: 'cqareenfixture0000000001',
  username: 'e2x-9',
  fullName: 'سالم التجريبي',
  role: 'SALESMAN',
  isActive: true,
  isTest: false,
  ownedRoute: { code: 'E2X-9' },
};
const LEAVER: Row = {
  ...SALIM,
  id: 'cqareenfixture0000000002',
  username: 'e2x-9.left.20310301',
  fullName: 'Leaver Fixture',
  isActive: false,
  ownedRoute: null,
};
const TESTER: Row = {
  ...SALIM,
  id: 'cqareenfixture0000000003',
  username: 'zz.test.fixture',
  fullName: 'Tester Fixture',
  isTest: true,
  ownedRoute: { code: 'ZZTEST-R1' },
};
const STEWARD: Row = {
  ...SALIM,
  id: 'cqareenfixture0000000004',
  username: 'steward.fixture',
  fullName: 'Steward Fixture',
  role: 'STEWARD',
  ownedRoute: null,
};
/** What must stand in no log line, no alert, no answer and no heartbeat. */
const secrets = (): string[] => [
  ...h.users.flatMap((u) => [u.id, u.username, u.fullName, u.ownedRoute?.code ?? '']),
  ...h.tables.customers.flatMap((c) => [String(c.nmwcCode), String(c.legalName), String(c.id)]),
  'ZZ9999',
  vectorKey(),
  'HOOKSECRET',
  BEARER,
  DATABASE,
  engine.url.replace('http://', ''),
];

const realFetch = globalThis.fetch;
let engine: Awaited<ReturnType<typeof startFakeQareen>>;
/** What the operators' webhook says, and what it has taken. */
let hook: () => Response;
let alerts: Array<{ text: string } & Record<string, unknown>>;
let answers: unknown[];
/** How many lists still get through; the next one does not. */
let listsLeft: number;

beforeEach(async () => {
  Object.assign(h, { dbError: null, dbHangs: false, me: null, test: h.test + 1 });
  h.users = [SALIM, LEAVER, STEWARD, TESTER];
  Object.assign(h.tables, planTables({ routes: [{ id: HIS_ROUTE, code: 'E2X-9' }] }));
  h.tables.customers = [0, 1, 2, 3].map((i) => madeUpCustomer(`c-fixture-${i}`, `ZZ100${i}`));
  for (const list of [h.reads, h.beats, h.log]) list.length = 0;
  hook = () => new Response('ok');
  alerts = [];
  answers = [];
  listsLeft = Infinity;
  engine = await startFakeQareen(0, TODAY);
  vi.stubEnv('CRON_SECRET', BEARER);
  vi.stubEnv('ALERT_WEBHOOK_URL', HOOK);
  vi.stubEnv('NMWC_ENGINE_URL', engine.url);
  vi.stubEnv('NMWC_ENGINE_KEY_ID', VECTOR.keyId);
  vi.stubEnv('NMWC_ENGINE_KEY', vectorKey());
  vi.stubEnv('VERCEL_ENV', '');
  vi.stubGlobal('fetch', async (url: URL | string, init?: RequestInit) => {
    if (String(url) === HOOK) {
      const res = hook();
      if (res.ok) alerts.push(JSON.parse(String(init?.body)) as (typeof alerts)[number]);
      return res;
    }
    if (String(url).endsWith('/accounts/sync') && listsLeft-- <= 0) throw new TypeError('lost');
    return realFetch(url, init);
  });
});
afterEach(async () => {
  // Errors included: inspect() prints what JSON leaves out.
  const said = inspect([h.log, alerts, answers, h.beats], { depth: null, maxStringLength: null });
  const found = secrets().filter((s) => s.trim() !== '' && said.includes(s));
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await engine.stop();
  expect(found, 'in a log line, an alert, the answer or the heartbeat').toEqual([]);
});

const run = async (auth: string | null = `Bearer ${BEARER}`) => {
  const headers: Record<string, string> = auth === null ? {} : { authorization: auth };
  const res = await GET(
    new NextRequest('https://crm.example.test/api/cron/qareen-morning', { headers })
  );
  const body = (await res.json()) as Record<string, unknown>;
  answers.push(body);
  return { status: res.status, body };
};
const plan = async (change: Plan) => {
  const body = JSON.stringify({ id: '?', plan: change });
  await realFetch(`${engine.url}/__fake/plan`, { method: 'POST', body });
};
/** The calls that reached the engine, in their order. */
const calls = async () => {
  const res = await realFetch(`${engine.url}/__fake/seen?id=%3F`);
  const { seen } = (await res.json()) as { seen: Seen[] };
  return seen.map((s) => ({ path: s.path.replace('/api/v1/qareen', ''), body: s.body }));
};
const paths = async () => (await calls()).map((c) => c.path);
const ALL = ['/accounts/sync', '/health', '/plan'];
/** RoutePro's plan, as the engine sends it: these customers, on his route. */
const routePlan = (customers: string[], more: Record<string, unknown> = {}) => ({
  version: '0123456789abcdef',
  loadedAt: null,
  planDate: '2031-02-28',
  routes: ['E2X-9'],
  columns: ['route', 'customerNo', 'branchCode', 'days'],
  rows: customers.map((c) => ['E2X-9', c, null, 'SAT,TUE']),
  ...more,
});
const NO_PLAN = {
  planShops: 0,
  planParked: 0,
  planNotFound: 0,
  planOtherRoute: 0,
  planUnchanged: 1,
  planHeld: 0,
  planLost: 0,
};
/** The job as the monitor's probe shows it, from the row this run has written. */
const probe = () => {
  const row = { ...h.beats.at(-1), runs: 1, failures: 0 } as HeartbeatRow;
  const job = heartbeatReport([row]).find((r) => r.key === 'qareen-morning')!;
  return { state: job.state, alarm: job.alarm, lookAt: job.lookAt };
};
const HEALTHY = { state: 'ok', alarm: false, lookAt: [] };
const FAILED = { state: 'failed', alarm: true, lookAt: [] };
const pagesOfToday = (change: Record<string, unknown>) => ({
  today: { day: TODAY, workingDay: true, pilots: 8, pages: 8, linked: 8, ...change },
});

const PAGES =
  '[WARN] qareen.morning/pages — Qareen: 5 of 8 pages of today are made. What to do: docs/OPERATIONS.md, section 5o.';
const LINKED =
  '[WARN] qareen.morning/linked — Qareen: 6 of 8 salesmen can open their page of today. What to do: docs/OPERATIONS.md, section 5o.';
const ENGINE =
  '[WARN] qareen.morning/engine — Qareen cannot be reached: the sales dashboard gave no usable answer. What to do: docs/OPERATIONS.md, section 5o.';
const KEY =
  "[WARN] qareen.morning/key — Qareen: the sales dashboard refuses the CRM's key. What to do: docs/OPERATIONS.md, section 5o.";
const JOB_FAILED =
  '[WARN] cron.failed/qareen-morning — Qareen morning check reported a FAILED run. Check /api/health with the monitor bearer.';
const raised = () => alerts.map((a) => a.text);

describe('the list of accounts', () => {
  it('holds every salesman, the ones switched off with that mark, and nobody else', async () => {
    const { accounts, leftOut } = await qareenAccounts();
    const base = { role: 'SALESMAN', isActive: true, isTest: false };
    expect(accounts).toEqual([
      { ...base, id: SALIM.id, username: 'e2x-9', fullName: 'سالم التجريبي', routeCode: 'E2X-9' },
      {
        ...base,
        id: LEAVER.id,
        username: 'e2x-9.left.20310301',
        fullName: 'Leaver Fixture',
        routeCode: null,
        isActive: false,
      },
      {
        ...base,
        id: TESTER.id,
        username: 'zz.test.fixture',
        fullName: 'Tester Fixture',
        routeCode: 'ZZTEST-R1',
        isTest: true,
      },
    ]);
    expect(leftOut).toBe(0);
    expect(h.reads).toMatchObject([{ where: { role: 'SALESMAN' } }]);
  });

  it.each<[string, Partial<Row>]>([
    ['an ordinary man', {}],
    ['a sign-in name with a space', { username: 'two words' }],
    ['a sign-in name of 80 letters', { username: 'u'.repeat(80) }],
    ['a route the engine does not take', { ownedRoute: { code: 'ROUTE/7' } }],
    ['a route of 21 letters', { ownedRoute: { code: 'R'.repeat(21) } }],
    ['a route with a space at its end', { ownedRoute: { code: 'E2X-9 ' } }],
    ['no route', { ownedRoute: null }],
    ['a name that is cut in the middle of a letter', { fullName: `${'n'.repeat(99)}😀 last` }],
    ['a blank name', { fullName: '  ' }],
    ['a test account', { isTest: true }],
  ])('says of him what his own call says: %s', async (_name, change) => {
    h.users = [{ ...SALIM, ...change }];
    h.me = { id: SALIM.id, role: 'SALESMAN' };
    const { v, ...actor } = await qareenIdentity();
    expect(v).toBe(1);
    const { accounts, leftOut } = await qareenAccounts();
    expect([accounts, leftOut]).toEqual([[{ ...actor, isActive: true }], 0]);
    // And the engine takes it.
    expect(await sendQareenAccounts(accounts)).toEqual({ state: 'answered', body: null });
  });

  it('an account the engine would refuse the whole list for is left out, and counted', async () => {
    const bad = [
      { ...SALIM, id: 'short' },
      { ...SALIM, id: 'cqareen.fixture.of.dots', username: 'e2x-7' },
      { ...SALIM, id: 'cqareenfixture0000000005', username: '' },
    ];
    h.users = [SALIM, ...bad, TESTER];
    const { accounts, leftOut } = await qareenAccounts();
    expect([accounts.map((a) => a.id), leftOut]).toEqual([[SALIM.id, TESTER.id], 3]);
    // Not vacuous: each of them alone is refused, and with it everybody else on the list.
    for (const b of bad) {
      const row = { ...accounts[0]!, id: b.id, username: b.username };
      const sent = await sendQareenAccounts([...accounts, row]);
      expect(sent, b.id).toEqual({ state: 'unreachable' });
    }
    expect((await run()).body).toMatchObject({ accounts: 2, leftOut: 3, listErrors: 0 });
    // A person should look at it; it is no alert and no failed run.
    expect(probe()).toEqual({ ...HEALTHY, lookAt: ['leftOut'] });
    expect(raised()).toEqual([]);
  });
});

describe('an ordinary morning', () => {
  it('the list arrives, the pages are there: a healthy run that says nothing', async () => {
    const { status, body } = await run();
    expect(status).toBe(200);
    const counts = {
      accounts: 3,
      leftOut: 0,
      workingDay: true,
      pilots: 8,
      pages: 8,
      linked: 8,
      missing: 0,
      shutOut: 0,
      unreachable: 0,
      keyRefused: 0,
      ...NO_PLAN,
      dbErrors: 0,
      listErrors: 0,
    };
    expect(body).toEqual(counts);
    expect(await paths()).toEqual(ALL);
    const list = (await calls())[0]!.body;
    expect(JSON.parse(list)).toEqual({ accounts: (await qareenAccounts()).accounts });
    // Not vacuous: what is looked for after every test does stand in the list itself.
    for (const u of [SALIM, LEAVER, TESTER]) expect(list).toContain(u.fullName);
    expect(list).not.toContain(STEWARD.fullName);
    expect(raised()).toEqual([]);
    expect(probe()).toEqual(HEALTHY);
    expect(h.log.map((l) => [l.level, l.message, l.line.op ?? l.line])).toEqual([
      ['info', 'qareen.call', 'accounts'],
      ['info', 'qareen.call', 'health'],
      ['info', 'qareen.call', 'plan'],
      ['info', 'cron.qareen_morning', counts],
    ]);
  });

  it('nobody without the bearer: nothing is read, called, recorded or said', async () => {
    for (const auth of [null, 'Bearer wrong', BEARER]) {
      expect(await run(auth)).toEqual({ status: 401, body: { error: 'UNAUTHORIZED' } });
    }
    expect([h.reads, h.beats, h.log, alerts, await paths()]).toEqual([[], [], [], [], []]);
    expect(h.tables.done).toEqual([]);
  });

  it('600 accounts with the longest names there can be: no call is too large for the engine', async () => {
    // Six bytes a letter, once it is JSON.
    const longest = { username: 'u'.repeat(64), fullName: `n${'\u0001'.repeat(98)}n` };
    const ownedRoute = { code: 'R'.repeat(20) };
    const id = (i: number) => `${'c'.repeat(61)}${100 + i}`;
    h.users = Array.from({ length: 600 }, (_, i) => {
      return { ...SALIM, ...longest, ownedRoute, id: id(i) };
    });
    const { accounts } = await qareenAccounts();
    expect((await run()).body).toMatchObject({ accounts: 600, leftOut: 0, listErrors: 0 });
    const lists = (await calls()).filter((c) => c.path === '/accounts/sync');
    const sent = lists.map((c) => (JSON.parse(c.body) as { accounts: unknown[] }).accounts);
    expect(sent.map((l) => l.length)).toEqual([250, 250, 100]);
    expect(sent.flat()).toEqual(accounts);
    // Not vacuous: 500 at once, which the contract allows by their number, would be too large.
    expect(await sendQareenAccounts(accounts.slice(0, 500))).toEqual({ state: 'unreachable' });
  });
});

describe('Qareen is not connected here', () => {
  it.each([
    ['no address', { NMWC_ENGINE_URL: '' }],
    ['no key id', { NMWC_ENGINE_KEY_ID: '' }],
    ['no key', { NMWC_ENGINE_KEY: '' }],
    ['a preview, with everything set', { VERCEL_ENV: 'preview' }],
  ])('%s: skipped, without a word, and not like a dead job', async (_name, change) => {
    for (const [name, value] of Object.entries(change)) vi.stubEnv(name, value);
    expect(await run()).toEqual({ status: 200, body: { skipped: 'not_connected' } });
    expect([h.reads, h.log, alerts, await paths()]).toEqual([[], [], [], []]);
    expect(h.tables.done).toEqual([]);
    expect(probe()).toEqual(HEALTHY);
  });
});

describe('what it finds is one alert, in numbers, and no failed run', () => {
  it('a working day, and fewer pages than pilots', async () => {
    await plan(pagesOfToday({ pages: 5 }));
    expect((await run()).body).toMatchObject({ pilots: 8, pages: 5, missing: 3 });
    expect(raised()).toEqual([PAGES]);
    expect(probe()).toEqual({ ...HEALTHY, lookAt: ['missing'] });
  });

  it('the pages are made, and two men cannot open theirs', async () => {
    await plan(pagesOfToday({ linked: 6 }));
    expect((await run()).body).toMatchObject({ pilots: 8, missing: 0, linked: 6, shutOut: 2 });
    expect(raised()).toEqual([LINKED]);
    expect(probe()).toEqual({ ...HEALTHY, lookAt: ['shutOut'] });
  });

  it('pages are missing too: one alert, about the pages', async () => {
    await plan(pagesOfToday({ pages: 5, linked: 6 }));
    expect((await run()).body).toMatchObject({ missing: 3, shutOut: 2 });
    expect(raised()).toEqual([PAGES]);
    expect(probe()).toEqual({ ...HEALTHY, lookAt: ['missing', 'shutOut'] });
  });

  it.each<[string, Plan]>([
    ['a Friday or a closure day', pagesOfToday({ workingDay: false, pages: 0, linked: 0 })],
    ['an engine that does not tell who can open it', pagesOfToday({ linked: null })],
    ['no pilots yet', pagesOfToday({ pilots: 0, pages: 0, linked: 0 })],
    ['more pages than pilots', pagesOfToday({ pages: 9 })],
    ['an engine that cannot tell, or an older one', { today: null }],
    ['counts of another shape', { today: { workingDay: true, pilots: '8', pages: 5 } }],
  ])('nothing to say: %s', async (_name, change) => {
    await plan(change);
    expect((await run()).body).toMatchObject({ accounts: 3, missing: 0, unreachable: 0 });
    expect(await paths()).toEqual(ALL);
    expect(raised()).toEqual([]);
    expect(probe()).toEqual(HEALTHY);
  });

  it('the engine drops every connection: all three calls were tried', async () => {
    await plan({ down: true });
    const { body } = await run();
    expect(body).toMatchObject({ accounts: 0, pilots: null, unreachable: 1, listErrors: 0 });
    expect(body).toMatchObject({ planShops: null, planLost: 0 });
    expect(await paths()).toEqual(ALL);
    expect(raised()).toEqual([ENGINE]);
    expect(probe()).toEqual({ ...HEALTHY, lookAt: ['unreachable'] });
  });

  it('there is no engine at the address', async () => {
    await engine.stop();
    expect((await run()).body).toMatchObject({ accounts: 0, unreachable: 1 });
    expect(raised()).toEqual([ENGINE]);
    const tried = h.log.filter((l) => l.message === 'qareen.call').map((l) => l.line);
    expect(tried.map((l) => [l.op, l.code])).toEqual([
      ['accounts', 'network'],
      ['health', 'network'],
      ['plan', 'network'],
    ]);
  });

  it('the engine refuses the key: all three calls were tried, and it says that, not "cannot be reached"', async () => {
    vi.stubEnv('NMWC_ENGINE_KEY', 'k'.repeat(43));
    expect((await run()).body).toMatchObject({ accounts: 0, keyRefused: 1, unreachable: 0 });
    expect(await paths()).toEqual(ALL);
    expect(raised()).toEqual([KEY]);
    expect(probe()).toEqual({ ...HEALTHY, lookAt: ['keyRefused'] });
  });

  it.each<[string, Record<string, number>, string[], Record<string, number>]>([
    ['/health alone fails', { '/health': 500 }, [ENGINE], { accounts: 3, unreachable: 1 }],
    ['/health alone is lost', { '/health': 0 }, [ENGINE], { accounts: 3, unreachable: 1 }],
    ['a restore is running there', { '/health': 503 }, [ENGINE], { unreachable: 1 }],
    ['/health alone refuses the key', { '/health': 401 }, [KEY], { accounts: 3, keyRefused: 1 }],
    [
      'the list is refused for the key, and /health fails',
      { '/accounts/sync': 401, '/health': 500 },
      [KEY],
      { accounts: 0, keyRefused: 1, unreachable: 0 },
    ],
  ])('%s: one alert, and the list was sent all the same', async (_name, statuses, want, counts) => {
    await plan({ paths: statuses });
    expect((await run()).body).toMatchObject({ ...counts, dbErrors: 0, listErrors: 0 });
    expect(await paths()).toEqual(ALL);
    expect(raised()).toEqual(want);
    expect(probe()).toMatchObject({ state: 'ok', alarm: false });
  });

  it('a webhook that refuses, is away or is not set changes nothing about the run', async () => {
    await plan(pagesOfToday({ pages: 5 }));
    const away = () => {
      throw new TypeError(`fetch failed: ${HOOK}`);
    };
    for (const [answer, address] of [
      [() => new Response('no', { status: 500 }), HOOK],
      [away, HOOK],
      [away, ''],
    ] as const) {
      hook = answer;
      vi.stubEnv('ALERT_WEBHOOK_URL', address);
      expect(await run()).toMatchObject({ status: 200, body: { missing: 3 } });
      expect(probe()).toEqual({ ...HEALTHY, lookAt: ['missing'] });
    }
    expect(raised()).toEqual([]);
    const said = h.log.map((l) => l.message).filter((m) => m.startsWith('alert.'));
    expect(said).toEqual(['alert.rejected', 'alert.failed']);
  });
});

describe('RoutePro’s plan, for Today', () => {
  const THREE = ['ZZ1000', 'ZZ1001', 'ZZ1002'];
  const kept = () => h.tables.branchPlans.map((s) => s.branchId);
  const plans = (body: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(body).filter(([name]) => name.startsWith('plan')));

  it('it is kept; what the CRM does not have, or has elsewhere, is counted; the next morning nothing is written', async () => {
    (h.tables.customers[3]!.branches as { routeId: string }[])[0]!.routeId = 'another-route';
    await plan({ routePlan: routePlan([...THREE, 'ZZ1003', 'ZZ9999']) });
    const { body } = await run();
    const found = { planShops: 3, planParked: 0, planNotFound: 1, planOtherRoute: 1 };
    const counts = { ...found, planHeld: 0, planLost: 0 };
    expect(plans(body)).toEqual({ ...counts, planUnchanged: 0 });
    expect(kept()).toEqual(['c-fixture-0-shop', 'c-fixture-1-shop', 'c-fixture-2-shop']);
    expect(h.tables.routePlans).toMatchObject([
      { routeId: HIS_ROUTE, version: '0123456789abcdef' },
    ]);
    expect(raised()).toEqual([]);
    // Rows that no shop is on are no warning: they stand there every morning.
    expect(probe()).toEqual(HEALTHY);
    expect(plans((await run()).body)).toEqual({ ...counts, planUnchanged: 1 });
  });

  it('the shops that are parked are kept and counted, and that is no warning', async () => {
    const noVisit = [
      ['E2X-9', 'ZZ1002', null, 'FRI'],
      ['E2X-9', 'ZZ1003', null, ''],
      // Not in the CRM, as many a closed shop: nobody misses a visit there.
      ['E2X-9', 'ZZ9999', null, 'FRI'],
    ];
    await plan({ routePlan: routePlan(['ZZ1000', 'ZZ1001'], { noVisit }) });
    const { body } = await run();
    expect(plans(body)).toEqual({ ...NO_PLAN, planShops: 2, planParked: 1, planUnchanged: 0 });
    expect(h.tables.branchPlans.map((s) => [s.branchId, s.parked])).toEqual([
      ['c-fixture-0-shop', false],
      ['c-fixture-1-shop', false],
      ['c-fixture-2-shop', true],
    ]);
    expect(raised()).toEqual([]);
    expect(probe()).toEqual(HEALTHY);
  });

  it('an empty or a much smaller answer: the old plan stays, a person should look, and there is no alert', async () => {
    await plan({ routePlan: routePlan(THREE) });
    await run();
    for (const answer of [null, routePlan([]), routePlan(['ZZ1000'], { version: 'v2' })]) {
      await plan({ routePlan: answer });
      expect((await run()).body).toMatchObject({ planShops: 3, planHeld: 1, planUnchanged: 0 });
      expect(kept()).toHaveLength(3);
      expect(probe()).toEqual({ ...HEALTHY, lookAt: ['planHeld'] });
    }
    expect(raised()).toEqual([]);
  });

  it.each<[string, Plan]>([
    ['the call alone fails', { paths: { '/plan': 500 } }],
    ['it alone is lost', { paths: { '/plan': 0 } }],
    ['it alone is refused for the key', { paths: { '/plan': 401 } }],
    ['an answer of another shape', { routePlan: { rows: [['ZZ1000', 'ZZ9999']] } }],
  ])(
    'no usable answer from an engine that is up (%s): the old plan stays, and a person should look',
    async (_name, change) => {
      await plan({ routePlan: routePlan(THREE) });
      await run();
      h.tables.done.length = 0;
      await plan(change);
      expect((await run()).body).toMatchObject({
        planShops: null,
        planLost: 1,
        pages: 8,
        dbErrors: 0,
      });
      expect([kept().length, h.tables.done]).toEqual([3, []]);
      expect(raised()).toEqual([]);
      expect(probe()).toEqual({ ...HEALTHY, lookAt: ['planLost'] });
    }
  );

  it('an engine that does not know the call yet: nothing is changed, and nothing is said', async () => {
    await plan({ paths: { '/plan': 404 } });
    const { body } = await run();
    const none = { planShops: null, planParked: null, planUnchanged: 0 };
    expect(plans(body)).toEqual({ ...NO_PLAN, ...none });
    expect(h.tables.done).toEqual([]);
    expect(raised()).toEqual([]);
    expect(probe()).toEqual(HEALTHY);
  });

  it('the engine cannot say how it is, and has the plan: it is kept all the same', async () => {
    await plan({ paths: { '/health': 500 }, routePlan: routePlan(THREE) });
    expect((await run()).body).toMatchObject({ unreachable: 1, planShops: 3 });
    expect(kept()).toHaveLength(3);
  });

  it('the alert about the pages does not wait for it', async () => {
    await plan({ ...pagesOfToday({ pages: 5 }), routePlan: routePlan(THREE) });
    let before: unknown;
    hook = () => {
      before = h.log.map((l) => l.line.op);
      return new Response('ok');
    };
    await run();
    expect([raised(), before]).toEqual([[PAGES], ['accounts', 'health']]);
    expect(kept()).toHaveLength(3);
  });

  it('the database does not take it: the old plan stays, and it is a failed run', async () => {
    await plan({ routePlan: routePlan(['ZZ1000', 'ZZ1001']) });
    await run();
    await plan({ routePlan: routePlan(THREE, { version: 'v2' }) });
    h.tables.failAt = 'shops 3';
    h.tables.error = Object.assign(new Error(`Can't reach database server at ${DATABASE}`), {
      name: 'PrismaClientUnknownRequestError',
    });
    expect((await run()).body).toMatchObject({ planShops: null, planLost: 0, dbErrors: 1 });
    expect(kept()).toHaveLength(2);
    expect(raised()).toEqual([JOB_FAILED]);
    expect(probe()).toEqual(FAILED);
    expect(h.beats.at(-1)).toMatchObject({ lastOk: false, lastError: 'dbErrors 1' });
    expect(h.log.filter((l) => l.level === 'error')).toEqual([
      {
        level: 'error',
        message: 'cron.qareen_morning.plan_not_kept',
        line: { err: 'PrismaClientUnknownRequestError' },
      },
    ]);
  });

  it('the database never answers: after fifteen seconds the run ends, and is recorded', async () => {
    await plan({ routePlan: routePlan(THREE) });
    h.tables.hangsAt = 'customers 3';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const running = run();
      await vi.waitFor(() => expect(h.tables.done.at(-1)).toBe('customers 3'));
      await vi.advanceTimersByTimeAsync(15_000);
      expect((await running).body).toMatchObject({ accounts: 3, pages: 8, dbErrors: 1 });
    } finally {
      vi.useRealTimers();
    }
    expect(probe()).toEqual(FAILED);
  });

  it('the database is as slow as it may be, and the plan is kept: the run waits for it, and says so', async () => {
    await plan({ routePlan: routePlan(THREE) });
    let answer = () => {};
    h.tables.hangsAt = 'customers 3';
    h.tables.until = new Promise<void>((done) => (answer = done));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const running = run();
      await vi.waitFor(() => expect(h.tables.done.at(-1)).toBe('customers 3'));
      await vi.advanceTimersByTimeAsync(KEEP_PLAN_MS);
      answer();
      expect((await running).body).toMatchObject({ planShops: 3, dbErrors: 0 });
    } finally {
      vi.useRealTimers();
    }
    expect(kept()).toHaveLength(3);
  });
});

describe('what the job could not do is a failed run', () => {
  it.each([400, 401, 404, 429, 500, 503, 0])(
    'the engine is up and did not take the list (%d): it is asked about today all the same',
    async (status) => {
      await plan({ paths: { '/accounts/sync': status } });
      const { body } = await run();
      expect(body).toMatchObject({ accounts: 0, pages: 8, listErrors: 1, dbErrors: 0 });
      expect(body).toMatchObject({ unreachable: 0, keyRefused: 0 });
      expect(await paths()).toEqual(ALL);
      expect(raised()).toEqual([JOB_FAILED]);
      expect(probe()).toEqual(FAILED);
      expect(h.beats.at(-1)).toMatchObject({ lastOk: false, lastError: 'listErrors 1' });
    }
  );

  it('the accounts cannot be read here: the engine is asked about today all the same', async () => {
    h.dbError = Object.assign(new Error(`Can't reach database server at ${DATABASE}`), {
      name: 'PrismaClientInitializationError',
    });
    await plan(pagesOfToday({ pages: 5 }));
    expect((await run()).body).toMatchObject({ accounts: 0, missing: 3, dbErrors: 1 });
    expect(await paths()).toEqual(['/health', '/plan']);
    // Two things, and each is said once: a page is missing, and the job has failed.
    expect(raised()).toEqual([PAGES, JOB_FAILED]);
    expect(probe()).toMatchObject({ state: 'failed', alarm: true });
    expect(h.log.filter((l) => l.level === 'error')).toEqual([
      {
        level: 'error',
        message: 'cron.qareen_morning.unread',
        line: { err: 'PrismaClientInitializationError' },
      },
    ]);
  });

  it('the database stops in the middle of its answer: after ten seconds the engine is asked all the same', async () => {
    h.dbHangs = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const running = run();
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await running).body).toMatchObject({ accounts: 0, pages: 8, dbErrors: 1 });
    } finally {
      vi.useRealTimers();
    }
    expect(await paths()).toEqual(['/health', '/plan']);
    expect(raised()).toEqual([JOB_FAILED]);
  });

  it('a lot that is lost ends the list, and the count says how many were taken', async () => {
    const id = (i: number) => `cqareenfixture0000001${i}`;
    h.users = Array.from({ length: 600 }, (_, i) => ({ ...SALIM, id: id(i) }));
    listsLeft = 1;
    expect((await run()).body).toMatchObject({ accounts: 250, listErrors: 1 });
    expect(await paths()).toEqual(ALL);
    const tried = h.log.filter((l) => l.line.op === 'accounts').map((l) => l.line.code);
    expect(tried).toEqual(['taken', 'network']);
  });
});

describe('when it runs', () => {
  it('once a day at 07:20 in Oman, after the engine has made the pages (06:30)', () => {
    const { crons } = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
      crons: Array<{ path: string; schedule: string }>;
    };
    expect(crons.filter((c) => c.path.includes('qareen'))).toEqual([
      { path: '/api/cron/qareen-morning', schedule: '20 3 * * *' },
    ]);
  });
});
