// @vitest-environment node
/**
 * N09 and X-OPS-3 (auditor recheck, 2026-09-27): the photo garbage collector,
 * run through its real route and heartbeat wrapper with the database, R2 and the
 * alert channel mocked.
 *
 * N09: after the storage step, a failed Attachment delete was caught and counted
 * nowhere. The run answered `r2Errors: 0`, the heartbeat recorded success and no
 * alert went out while every row stayed.
 *
 * X-OPS-3: the run read ONE unordered page of 200 candidates, and a row whose
 * storage or database step fails stays a candidate. Two hundred rows that kept
 * failing could fill that page every night, and nothing newer was ever reached.
 *
 * Owner decision 2026-12-19: the run deletes the FILES for good. "What it must
 * NOT delete" below is the point of this file: the storage double records every
 * command it is sent, and each protection has a case that fails without it. The
 * same cases run on a real database in tests/integration/photo-gc.test.ts.
 *
 * The pages of a renewed paper that was sent back (owner decision 2026-12-19) are
 * removed at the start of the same run. Which ones is lib/photo-gc-returned.ts's
 * answer, proven on Postgres by tests/integration/renewed-papers-30-days.test.ts;
 * here that module is a double, and the run around it is what is tested.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { loadProductionHosts } from '../../scripts/lib/production-hosts.cjs';

type Row = { id: string; r2Key: string; deletedAt: Date | null };

const h = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; r2Key: string; deletedAt: Date | null }>,
  /** The objects in the bucket. Only a DeleteObject takes one out. */
  objects: new Set<string>(),
  /** Every command the storage client was sent, in order. */
  commands: [] as Array<{ name: string; input: Record<string, unknown> }>,
  /** What happened to one photo, in order: wait (the limit on a lock), lock, slots, purge (the row), delete (the file), commit / rollback. */
  steps: [] as string[],
  /** The options each transaction was opened with. */
  txOptions: [] as Array<{ maxWait?: number; timeout?: number } | undefined>,
  /** R2 keys whose delete call throws, and what it throws. */
  r2Throws: new Map<string, Error>(),
  /** Attachment ids whose row delete throws, and what it throws. */
  deleteThrows: new Map<string, Error>(),
  /** Attachment ids whose row delete finds no row to delete. */
  deletesNothing: new Set<string>(),
  /** Attachment ids whose transaction fails at COMMIT, after the file went. */
  commitThrows: new Set<string>(),
  /** Attachment ids another transaction holds. */
  locked: new Set<string>(),
  /** Live slots that still show a photo: attachment id -> column names. */
  slots: new Map<string, string[]>(),
  /** Runs between the page read and the first lock: what a colleague did meanwhile. */
  meanwhile: null as null | (() => void),
  /** The database's own clock; null when it agrees with the server's. */
  dbNow: null as Date | null,
  /** Sent-back papers whose 30 days are over: each one's pages among `rows`, and what removing them throws. */
  papers: [] as Array<{ id: string; customerId: string; sentBackAt: Date; pages: string[]; throws?: Error }>,
  /** Milliseconds it takes to remove one paper's pages, on the faked clock. */
  paperMs: 0,
  papersDue: vi.fn(),
  releasePaper: vi.fn(),
  /** Milliseconds each R2 call takes, on the faked clock. */
  r2Ms: 0,
  bucket: 'nmwc-photos',
  findMany: vi.fn(),
  send: vi.fn(),
  upsert: vi.fn(),
  runCreate: vi.fn(),
  alert: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

/**
 * The transaction, over `h.rows`. Each statement is answered from what its own
 * text asks for: a condition the statement no longer carries is not applied, so
 * taking a protection out of lib/photo-gc.ts lets the photo through here too.
 */
async function transaction(fn: (tx: unknown) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) {
  h.txOptions.push(options);
  let dropped: string | null = null;
  let current = '';
  const $queryRaw = async (q: { sql: string; values: unknown[] }) => {
    const id = q.values.find((v) => typeof v === 'string' && v.startsWith('att')) as string;
    current = id;
    if (q.sql.includes('DELETE FROM "Attachment"')) {
      expect(q.sql).toContain('INSERT INTO "PurgeSummary"');
      h.steps.push(`purge ${id}`);
      const err = h.deleteThrows.get(id);
      if (err) throw err;
      if (h.deletesNothing.has(id)) return [{ affected: 0, summarised: 0 }];
      dropped = id;
      return [{ affected: 1, summarised: 1 }];
    }
    if (q.sql.includes('AS slot')) {
      h.steps.push(`slots ${id}`);
      return (h.slots.get(id) ?? []).filter((column) => q.sql.includes(`"${column}"`)).map((slot) => ({ slot }));
    }
    expect(q.sql).toMatch(/FROM "Attachment"/);
    const cutoff = new Date(q.values.find((v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) as string);
    let found = h.rows.filter((r) => r.id === id);
    if (q.sql.includes('"deletedAt" IS NOT NULL')) found = found.filter((r) => r.deletedAt !== null);
    if (q.sql.includes('"deletedAt" <')) found = found.filter((r) => r.deletedAt !== null && r.deletedAt < cutoff);
    if (q.sql.includes('now()')) {
      const days = q.values.find((v) => typeof v === 'number') as number;
      const onItsOwnClock = new Date((h.dbNow ?? new Date()).getTime() - days * DAY);
      found = found.filter((r) => r.deletedAt !== null && r.deletedAt < onItsOwnClock);
    }
    if (q.sql.includes('FOR UPDATE SKIP LOCKED')) {
      h.steps.push(`lock ${id}`);
      found = found.filter((r) => !h.locked.has(r.id));
    }
    return found.map((r) => ({ id: r.id, r2Key: r.r2Key }));
  };
  try {
    // Gap 24: the change context each transaction sets first (lib/change-context.ts).
    const $executeRaw = async (text: TemplateStringsArray, ...values: unknown[]) => {
      if (text.join('?').includes("set_config('lock_timeout', ?, true)")) {
        h.steps.push(`wait ${String(values[0])}`);
      }
      return 1;
    };
    const out = await fn({ $executeRaw, $queryRaw });
    if (h.commitThrows.has(current)) throw Object.assign(new Error('Server has closed the connection.'), { code: 'P1017' });
    if (dropped) h.rows = h.rows.filter((r) => r.id !== dropped);
    h.steps.push(`commit ${current}`);
    return out;
  } catch (err) {
    h.steps.push(`rollback ${current}`);
    throw err;
  }
}

vi.mock('@/lib/db', () => ({
  prisma: {
    attachment: { findMany: h.findMany },
    $transaction: transaction,
    cronHeartbeat: { upsert: h.upsert },
    cronRun: { create: h.runCreate },
  },
}));
vi.mock('@/lib/r2', () => ({
  r2: () => ({ send: h.send }),
  PRODUCTION_PHOTO_BUCKET: 'nmwc-photos',
  get R2_BUCKET() {
    return h.bucket;
  },
}));
vi.mock('@/lib/photo-gc-returned', () => ({ returnedPapersDue: h.papersDue, releaseReturnedPaper: h.releasePaper }));
vi.mock('@/lib/alert', () => ({ sendAlert: h.alert }));
vi.mock('@/lib/logger', () => ({ logger: { info: h.info, warn: h.warn, error: vi.fn(), debug: vi.fn() } }));

import { GET } from '@/app/api/cron/photo-gc/route';

/** Production's host marker, from the list the guards read. */
const MARKER = loadProductionHosts()[0]!;
const PRODUCTION_URL = `postgresql://nmwc_app@${MARKER}-zz99-pooler.example.test/nmwc?sslmode=require`;
const UAT_URL = 'postgresql://nmwc_app@ep-other-place-zz99-pooler.example.test/nmwc?sslmode=require';
const NOW = new Date('2026-10-01T03:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

/**
 * The query the route sends, executed against `h.rows` — and ONLY that query:
 * anything else fails the test, so ordering and keyset paging are pinned by the
 * same double that serves them.
 */
function findMany(args: {
  where: { deletedAt: { not: null; lt: Date }; OR?: Array<Record<string, unknown>> };
  orderBy: unknown;
  select: unknown;
  take: number;
}): Row[] {
  expect(args.orderBy).toEqual([{ deletedAt: 'asc' }, { id: 'asc' }]);
  expect(args.select).toEqual({ id: true, r2Key: true, deletedAt: true });
  expect(args.where.deletedAt.not).toBeNull();
  let out = h.rows.filter((r) => r.deletedAt !== null && r.deletedAt < args.where.deletedAt.lt);
  if (args.where.OR) {
    const [later, sameThenId] = args.where.OR as [
      { deletedAt: { gt: Date } },
      { deletedAt: Date; id: { gt: string } },
    ];
    out = out.filter(
      (r) =>
        r.deletedAt! > later.deletedAt.gt ||
        (r.deletedAt!.getTime() === sameThenId.deletedAt.getTime() && r.id > sameThenId.id.gt)
    );
  }
  out.sort((a, b) => a.deletedAt!.getTime() - b.deletedAt!.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const page = out.slice(0, args.take).map((r) => ({ ...r }));
  h.meanwhile?.();
  h.meanwhile = null;
  return page;
}

function row(i: number, daysAgo = 40): Row {
  const id = `att${String(i).padStart(4, '0')}`;
  const r2Key = `2026/08/01/u1/SHOP/00000000-0000-4000-8000-${String(i).padStart(12, '0')}.jpg`;
  return { id, r2Key, deletedAt: new Date(NOW.getTime() - daysAgo * DAY + i * 1000) };
}

/** Put rows in the database and their files in the bucket. */
function given(...rows: Row[]) {
  h.rows = rows;
  for (const r of rows) h.objects.add(r.r2Key);
}

/** A finished run's answer: every count is zero unless the case says otherwise. */
const counts = (over: Record<string, unknown>) => ({
  released: 0,
  deleted: 0,
  r2Errors: 0,
  dbErrors: 0,
  alreadyGone: 0,
  busy: 0,
  stillUsed: 0,
  notPhotoKeys: 0,
  skipped: 0,
  scanned: 0,
  pages: 1,
  behind: false,
  ...over,
});

const named = (name: string, message = name) => Object.assign(new Error(message), { name });
const prismaError = (code: string, message: string) => Object.assign(new Error(message), { code });

const req = { headers: new Headers({ authorization: 'Bearer photo-gc-test-secret', 'user-agent': 'vercel-cron/1.0' }) } as unknown as NextRequest;

async function run() {
  const res = await GET(req);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** What the heartbeat recorded for this run: the value the monitor alarms on. */
function recordedOk(): boolean {
  expect(h.upsert).toHaveBeenCalledTimes(1);
  const arg = h.upsert.mock.calls[0]![0] as { create: { lastOk: boolean }; update: { lastOk: boolean } };
  expect(arg.create.lastOk).toBe(arg.update.lastOk);
  return arg.update.lastOk;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubEnv('CRON_SECRET', 'photo-gc-test-secret');
  // The running production app: its database, its bucket.
  vi.stubEnv('PRODUCTION_DATABASE_HOST', MARKER);
  vi.stubEnv('DATABASE_URL', PRODUCTION_URL);
  vi.stubEnv('VERCEL_ENV', 'production');
  h.bucket = 'nmwc-photos';
  h.rows = [];
  h.objects.clear();
  h.commands = [];
  h.steps = [];
  h.txOptions = [];
  h.r2Throws.clear();
  h.deleteThrows.clear();
  h.deletesNothing.clear();
  h.commitThrows.clear();
  h.locked.clear();
  h.slots.clear();
  h.meanwhile = null;
  h.dbNow = null;
  h.r2Ms = 0;
  h.papers = [];
  h.paperMs = 0;
  h.papersDue.mockReset().mockImplementation(async () => {
    h.steps.push('list papers');
    return h.papers.map(({ id, customerId }) => ({ id, customerId }));
  });
  h.releasePaper.mockReset().mockImplementation(async (_tx: unknown, paper: { id: string }) => {
    h.steps.push(`remove ${paper.id}`);
    if (h.paperMs) vi.setSystemTime(Date.now() + h.paperMs);
    const { pages, sentBackAt, throws } = h.papers.find((p) => p.id === paper.id)!;
    if (throws) throw throws;
    h.rows = h.rows.map((r) => (pages.includes(r.id) ? { ...r, deletedAt: sentBackAt } : r));
    return pages.length;
  });
  h.findMany.mockReset().mockImplementation(async (args) => findMany(args));
  h.send.mockReset().mockImplementation(async (cmd: { constructor: { name: string }; input: { Bucket: string; Key: string } }) => {
    h.commands.push({ name: cmd.constructor.name, input: { ...cmd.input } });
    h.steps.push(`delete ${h.rows.find((r) => r.r2Key === cmd.input.Key)?.id ?? cmd.input.Key}`);
    if (h.r2Ms) vi.setSystemTime(Date.now() + h.r2Ms);
    const err = h.r2Throws.get(cmd.input.Key);
    if (err) throw err;
    // As R2: deleting an object that is not there succeeds too.
    if (cmd.constructor.name === 'DeleteObjectCommand') h.objects.delete(cmd.input.Key);
    return {};
  });
  h.upsert.mockReset().mockResolvedValue({});
  h.runCreate.mockReset().mockResolvedValue({});
  h.alert.mockReset().mockResolvedValue(true);
  h.info.mockReset();
  h.warn.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('it deletes the row, then the file, and only then is it final', () => {
  it('one DeleteObject for the photo, in the photo bucket, and nothing else', async () => {
    given(row(1));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toEqual(counts({ deleted: 1, scanned: 1 }));
    expect(h.commands).toEqual([{ name: 'DeleteObjectCommand', input: { Bucket: 'nmwc-photos', Key: row(1).r2Key } }]);
    expect(h.objects.size).toBe(0);
    expect(h.rows).toEqual([]);
    expect(recordedOk()).toBe(true);
  });

  it('in this order, in one transaction: lock the row, look for a live slot, delete the row, delete the file', async () => {
    given(row(1));
    await run();
    // The slot check must come after the lock: before it, a photo could be put
    // back on a customer between the two. The file must go last, with nothing but the
    // commit after it: what the database refuses it refuses while the file is still
    // there, and a file the storage keeps takes the row's delete back.
    expect(h.steps).toEqual(['list papers', 'wait 2s', 'lock att0001', 'slots att0001', 'purge att0001', 'delete att0001', 'commit att0001']);
  });

  it('the commit failed after the file went, so the row stayed: the next run finds the file gone and finishes', async () => {
    given(row(1));
    h.commitThrows.add('att0001');
    const first = await run();
    expect(first.body).toEqual(counts({ dbErrors: 1, scanned: 1 }));
    expect(h.objects.size).toBe(0);
    expect(h.rows.map((r) => r.id)).toEqual(['att0001']);
    expect(recordedOk()).toBe(false);

    h.commitThrows.clear();
    h.upsert.mockClear();
    const second = await run();
    expect(second.body).toEqual(counts({ deleted: 1, scanned: 1 }));
    expect(h.rows).toEqual([]);
    expect(recordedOk()).toBe(true);
  });

  it('the transaction outlives the storage call, whenever in the run it starts', async () => {
    given(...Array.from({ length: 45 }, (_, i) => row(i + 1)));
    h.r2Ms = 1000;
    await run();
    expect(h.txOptions).toHaveLength(40);
    h.txOptions.forEach((o, i) => {
      // Candidate i starts i seconds in; its call is cut off 45 s after the run's start.
      expect(o!.timeout! - (45_000 - i * 1000), `candidate ${i}`).toBeGreaterThanOrEqual(5_000);
      // And the whole run still ends inside Vercel's 60 s.
      expect(i * 1000 + o!.maxWait! + o!.timeout!, `candidate ${i}`).toBeLessThanOrEqual(55_000);
    });
  });
});

// A file once deleted cannot be brought back. Each case here fails when the one
// protection it names is taken out.
describe('what it must NOT delete', () => {
  /** Nothing was sent to the storage, and the file and the row are both still there. */
  function nothingDeleted(...rows: Row[]) {
    expect(h.commands).toEqual([]);
    for (const r of rows) {
      expect(h.objects.has(r.r2Key), r.id).toBe(true);
      expect(h.rows.map((x) => x.id)).toContain(r.id);
    }
  }

  it('a live photo', async () => {
    const live = { ...row(1), deletedAt: null };
    given(live);
    expect((await run()).body).toEqual(counts({ scanned: 0 }));
    nothingDeleted(live);
  });

  it('a photo removed less than 30 days ago, nor one removed exactly 30 days ago', async () => {
    const recent = row(1, 29);
    const edge = { ...row(2), deletedAt: new Date(NOW.getTime() - 30 * DAY) };
    given(recent, edge);
    expect((await run()).body).toEqual(counts({ scanned: 0 }));
    nothingDeleted(recent, edge);
  });

  it('a photo put back between the list and the delete', async () => {
    given(row(1));
    h.meanwhile = () => (h.rows = h.rows.map((r) => ({ ...r, deletedAt: null })));
    expect((await run()).body).toEqual(counts({ alreadyGone: 1, scanned: 1 }));
    nothingDeleted(row(1));
    expect(recordedOk()).toBe(true);
  });

  it('a photo put back and removed again between the list and the delete: its 30 days start again', async () => {
    given(row(1));
    h.meanwhile = () => (h.rows = h.rows.map((r) => ({ ...r, deletedAt: NOW })));
    expect((await run()).body).toEqual(counts({ alreadyGone: 1, scanned: 1 }));
    nothingDeleted(row(1));
  });

  // The 30 days are counted twice, by this server's clock and by the database's, and
  // a photo goes only when both agree. Each case takes one of the two clocks away.
  it('a photo put back and removed again 10 days ago, whatever the database’s clock says', async () => {
    const again = { ...row(1), deletedAt: new Date(NOW.getTime() - 10 * DAY) };
    given(row(1));
    h.meanwhile = () => (h.rows = [again]);
    h.dbNow = new Date(NOW.getTime() + 40 * DAY);
    expect((await run()).body).toEqual(counts({ alreadyGone: 1, scanned: 1 }));
    nothingDeleted(again);
  });

  it('a photo removed 10 days ago, when this server’s clock runs 40 days ahead', async () => {
    const recent = row(1, 10);
    given(recent);
    h.dbNow = NOW;
    vi.setSystemTime(new Date(NOW.getTime() + 40 * DAY));
    expect((await run()).body).toEqual(counts({ alreadyGone: 1, scanned: 1 }));
    nothingDeleted(recent);
    expect(recordedOk()).toBe(true);
  });

  it.each([
    ['a customer’s CR document', 'crPhotoId'],
    ['a shop-front photo', 'shopPhotoId'],
    ['a signboard photo', 'signboardPhotoId'],
  ])('a photo still shown as %s: counted and logged, and the rest of the run goes on', async (_label, column) => {
    given(row(1), row(2));
    h.slots.set('att0001', [column]);
    expect((await run()).body).toEqual(counts({ stillUsed: 1, deleted: 1, scanned: 2 }));
    expect(h.commands.map((c) => c.input.Key)).toEqual([row(2).r2Key]);
    expect(h.objects.has(row(1).r2Key)).toBe(true);
    expect(h.rows.map((r) => r.id)).toEqual(['att0001']);
    expect(h.warn).toHaveBeenCalledWith({ id: 'att0001', slots: [column] }, 'gc.photo_still_used');
    // An anomaly for a person, not a failed run: it would be red every night.
    expect(recordedOk()).toBe(true);
  });

  it.each([
    ['a ledger seal', `seals/v1/${'a'.repeat(64)}/1.json`],
    ['anything under seals/', 'seals/2026/08/01/u1/SHOP/00000000-0000-4000-8000-000000000001.jpg'],
    ['a key with the photo shape inside another path', '2026/08/01/u1/SHOP/00000000-0000-4000-8000-000000000001.jpg/../../seals/v1/x/1.json'],
    ['an empty key', ''],
    ['a key no presign made', 'synthetic/abc.jpg'],
  ])('%s, if a row ever named it', async (_label, r2Key) => {
    const odd = { ...row(1), r2Key };
    given(odd);
    expect((await run()).body).toEqual(counts({ notPhotoKeys: 1, scanned: 1 }));
    nothingDeleted(odd);
    expect(h.warn).toHaveBeenCalledWith({ id: 'att0001', key: r2Key }, 'gc.not_a_photo_key');
  });

  it('a photo another run is deleting at that moment: left to it, with no wait and no failure', async () => {
    given(row(1), row(2));
    h.locked.add('att0001');
    expect((await run()).body).toEqual(counts({ busy: 1, deleted: 1, scanned: 2 }));
    expect(h.commands.map((c) => c.input.Key)).toEqual([row(2).r2Key]);
    expect(recordedOk()).toBe(true);
  });

  it.each(['crPhotoAttachmentId', 'shopPhotoAttachmentId', 'signboardPhotoAttachmentId', 'extraPhotoAttachmentIds'])(
    'but the draft of a request is no slot (%s): a photo taken off it goes like any other (owner rule 2026-12-19)',
    async (column) => {
      given(row(1));
      h.slots.set('att0001', [column]);
      expect((await run()).body).toEqual(counts({ deleted: 1, scanned: 1 }));
      expect(h.objects.size).toBe(0);
    }
  );

  it('a photo an archived record still names while somebody works on that record: no long wait, no failure, another night', async () => {
    given(row(1), row(2));
    // As Prisma 6 reports it on Postgres 17.
    const words = 'ERROR: canceling statement due to lock timeout';
    const tooLong = prismaError('P2010', `Raw query failed. Code: \`55P03\`. Message: \`${words}\``);
    h.deleteThrows.set('att0001', Object.assign(tooLong, { meta: { code: '55P03', message: words } }));
    expect((await run()).body).toEqual(counts({ busy: 1, deleted: 1, scanned: 2 }));
    expect(h.commands.map((c) => c.input.Key)).toEqual([row(2).r2Key]);
    expect(h.rows.map((r) => r.id)).toEqual(['att0001']);
    expect(recordedOk()).toBe(true);
    // Each photo's transaction sets its own limit, before it asks for anything.
    expect(h.steps.filter((s) => /^(wait|lock)/.test(s))).toEqual(['wait 2s', 'lock att0001', 'wait 2s', 'lock att0002']);
  });

  it('a photo another run has just deleted: done, and the storage is not asked again', async () => {
    given(row(1));
    h.meanwhile = () => (h.rows = []);
    expect((await run()).body).toEqual(counts({ alreadyGone: 1, scanned: 1 }));
    expect(h.commands).toEqual([]);
    expect(recordedOk()).toBe(true);
    expect(h.alert).not.toHaveBeenCalled();
  });
});

describe('whose files are they: UAT and production share one bucket', () => {
  /** Nothing deleted, no paper's page removed and nothing even read; the files and rows are untouched. */
  function untouched() {
    expect(h.commands).toEqual([]);
    expect(h.findMany).not.toHaveBeenCalled();
    expect(h.papersDue).not.toHaveBeenCalled();
    expect(h.releasePaper).not.toHaveBeenCalled();
    expect(h.steps).toEqual([]);
    expect(h.objects.size).toBe(1);
    expect(h.rows).toHaveLength(1);
  }

  it('a UAT database on production’s bucket: skipped, recorded as a healthy run that says why, no alert', async () => {
    vi.stubEnv('DATABASE_URL', UAT_URL);
    vi.stubEnv('VERCEL_ENV', 'preview');
    given(row(1));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toEqual({ ran: false, reason: 'not-production', deleted: 0, r2Errors: 0, dbErrors: 0 });
    untouched();
    expect(recordedOk()).toBe(true);
    // The heartbeat keeps the reason as its detail, and the run counts as no failure.
    const beat = h.upsert.mock.calls[0]![0] as { update: { lastDetail: unknown } };
    expect(beat.update.lastDetail).toEqual(body);
    expect(h.runCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ key: 'photo-gc', ok: true }) });
    expect(h.alert).not.toHaveBeenCalled();
  });

  it('a UAT database with a bucket of its own: it deletes there', async () => {
    vi.stubEnv('DATABASE_URL', UAT_URL);
    vi.stubEnv('VERCEL_ENV', 'preview');
    h.bucket = 'nmwc-photos-uat';
    given(row(1));
    expect((await run()).body).toEqual(counts({ deleted: 1, scanned: 1 }));
    expect(h.commands.map((c) => c.input.Bucket)).toEqual(['nmwc-photos-uat']);
  });

  // What does not add up is a FAILED run: skipped, it would be green every night
  // while nothing was ever deleted, which is how the tagging went unnoticed.
  it.each<[string, () => void]>([
    ['the production deployment on a database that is not the listed one (a restore moved it, the list is stale)', () => vi.stubEnv('DATABASE_URL', UAT_URL)],
    ['a build that does not know the production host', () => vi.stubEnv('PRODUCTION_DATABASE_HOST', '')],
    ['an address that cannot be read', () => vi.stubEnv('DATABASE_URL', 'not an address')],
    ['production’s database with another bucket', () => (h.bucket = 'nmwc-photo')],
  ])('%s: refused, red, and somebody is told', async (_label, arrange) => {
    arrange();
    given(row(1));
    const { status, body } = await run();
    expect(status).toBe(500);
    expect(body).toEqual({ error: 'CRON_FAILED', key: 'photo-gc' });
    untouched();
    expect(recordedOk()).toBe(false);
    const beat = h.upsert.mock.calls[0]![0] as { update: { lastError: string } };
    expect(beat.update.lastError).toMatch(/^photo clean-up refused, nothing was deleted: /);
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it('a caller without the bearer reaches none of it', async () => {
    given(row(1));
    const res = await GET({ headers: new Headers() } as unknown as NextRequest);
    expect(res.status).toBe(401);
    untouched();
    expect(h.upsert).not.toHaveBeenCalled();
  });
});

// Owner decision 2026-12-19: 30 days after the day it was sent back. Nobody removed these
// pages, so the run does, and then deletes them as it deletes any other photo.
describe('the pages of a renewed paper that was sent back and not sent again', () => {
  /** Paper `i`, sent back `daysAgo`, with its pages: rows nobody has removed yet. */
  function paper(i: number, pages: Row[], throws?: Error, daysAgo = 31) {
    h.papers.push({
      id: `paper${i}`,
      customerId: `customer${i}`,
      sentBackAt: new Date(NOW.getTime() - daysAgo * DAY),
      pages: pages.map((p) => p.id),
      throws,
    });
    h.rows = [...h.rows, ...pages];
    for (const p of pages) h.objects.add(p.r2Key);
  }
  const live = (i: number): Row => ({ ...row(i), deletedAt: null });

  it('are removed before the photos are listed, and deleted in the same run', async () => {
    given(row(9));
    paper(1, [live(1), live(2)]);
    paper(2, [live(3)]);
    expect((await run()).body).toEqual(counts({ released: 3, deleted: 4, scanned: 4 }));
    expect(h.steps.slice(0, 5)).toEqual(['list papers', 'remove paper1', 'commit ', 'remove paper2', 'commit ']);
    expect(h.steps.slice(5).filter((s) => /^(remove|list)/.test(s))).toEqual([]);
    expect(h.objects.size).toBe(0);
    expect(h.rows).toEqual([]);
    expect(recordedOk()).toBe(true);
  });

  it('by the same cut-off as the photos, 30 days before the run started', async () => {
    h.paperMs = 1000;
    paper(1, [live(1)]);
    paper(2, [live(2)]);
    await run();
    const cutoff = new Date(NOW.getTime() - 30 * DAY);
    expect(h.papersDue.mock.calls.map((c) => c[1])).toEqual([cutoff]);
    expect(h.releasePaper.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      [{ id: 'paper1', customerId: 'customer1' }, cutoff],
      [{ id: 'paper2', customerId: 'customer2' }, cutoff],
    ]);
    const photos = h.findMany.mock.calls[0]![0] as { where: { deletedAt: { lt: Date } } };
    expect(photos.where.deletedAt.lt).toEqual(cutoff);
  });

  it('one that fails keeps its pages and turns the run red; the other papers and the photos go on', async () => {
    given(row(9));
    paper(1, [live(1)], prismaError('P2028', 'Transaction already closed'));
    paper(2, [live(2)]);
    expect((await run()).body).toEqual(counts({ released: 1, deleted: 2, scanned: 2, dbErrors: 1 }));
    expect(h.objects).toEqual(new Set([live(1).r2Key]));
    expect(h.rows).toEqual([live(1)]);
    expect(recordedOk()).toBe(false);
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(h.warn.mock.calls).toEqual([[{ editId: 'paper1', code: 'P2028', err: 'Transaction already closed' }, 'gc.returned_paper_failed']]);
  });

  it('refused by a rule of the database: the log names the rule, and no value of the record', async () => {
    const words = 'ERROR: new row for relation "X" violates check constraint "X_rule"\nDETAIL: Failing row contains (ZZ Shop, ZZ Street).';
    paper(1, [live(1)], Object.assign(prismaError('P2010', words), { meta: { code: '23514', message: words } }));
    expect((await run()).body).toEqual(counts({ dbErrors: 1 }));
    expect(h.warn.mock.calls).toEqual([
      [{ editId: 'paper1', code: 'P2010', sqlstate: '23514', rule: 'X_rule', err: undefined }, 'gc.returned_paper_failed'],
    ]);
  });

  it('one whose customer somebody is working on waits for another night: counted as busy, not red', async () => {
    const words = 'ERROR: canceling statement due to lock timeout';
    paper(1, [live(1)], Object.assign(prismaError('P2010', words), { meta: { code: '55P03', message: words } }));
    paper(2, [live(2)]);
    expect((await run()).body).toEqual(counts({ released: 1, deleted: 1, scanned: 1, busy: 1 }));
    expect(h.rows).toEqual([live(1)]);
    expect(recordedOk()).toBe(true);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it('when they cannot be listed the run is red, and the photos are deleted all the same', async () => {
    given(row(9));
    paper(1, [live(1)]);
    h.papersDue.mockRejectedValue(prismaError('P1001', "Can't reach database server"));
    expect((await run()).body).toEqual(counts({ deleted: 1, scanned: 1, dbErrors: 1 }));
    expect(h.rows).toEqual([live(1)]);
    expect(recordedOk()).toBe(false);
    expect(h.warn.mock.calls).toEqual([[{ code: 'P1001', err: "Can't reach database server" }, 'gc.returned_papers_unread']]);
  });

  it('each in a transaction of its own that cannot outlast the run, and none once the time is spent', async () => {
    h.paperMs = 1000;
    for (let i = 1; i <= 45; i++) paper(i, [live(i)]);
    expect((await run()).body).toEqual(counts({ released: 40, pages: 0, behind: true }));
    expect(h.releasePaper).toHaveBeenCalledTimes(40);
    expect(h.txOptions).toHaveLength(40);
    h.txOptions.forEach((o, i) => {
      // As for the photos: whenever it starts, the run still ends inside Vercel's 60 s.
      expect(i * 1000 + o!.maxWait! + o!.timeout!, `paper ${i + 1}`).toBeLessThanOrEqual(55_000);
    });
    // Behind is not broken: the next run goes on with the rest, and with these pages.
    expect(recordedOk()).toBe(true);
  });
});

describe('N09: a failed database step is a failed run', () => {
  /** The database kept the row, and the storage was never asked for its file. */
  function fileNotAskedFor() {
    expect(h.commands).toEqual([]);
    expect(h.objects.has(row(1).r2Key)).toBe(true);
    expect(h.rows.map((r) => r.id)).toEqual(['att0001']);
  }

  it('the row delete throws: the file stays; counted, reported, and the heartbeat goes red with an alert', async () => {
    given(row(1));
    h.deleteThrows.set('att0001', prismaError('P1001', "Can't reach database server"));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toEqual(counts({ dbErrors: 1, scanned: 1 }));
    expect(recordedOk()).toBe(false);
    expect(h.alert).toHaveBeenCalledTimes(1);
    // The row is still there for the next run to retry, and so is the file.
    fileNotAskedFor();
    // And the run's own log line carries the count.
    expect(h.info).toHaveBeenCalledWith(expect.objectContaining({ dbErrors: 1 }), 'gc.photo_done');
    expect(h.warn).toHaveBeenCalledWith({ id: 'att0001', code: 'P1001', err: "Can't reach database server" }, 'gc.row_delete_failed');
  });

  it('refused by a rule of the database: the log names the rule and its SQLSTATE, and no value of the record', async () => {
    given(row(1));
    // As Prisma 6 reports it on Postgres 17: an archived shop still names the photo,
    // its slot must be cleared, and its own record breaks a rule added later.
    const words =
      'ERROR: new row for relation "Branch" violates check constraint "Branch_gps_in_oman"\nDETAIL: Failing row contains (b1, ZZ Shop, ZZ Street, 30, 58).';
    const refused = prismaError('P2010', `\nInvalid \`prisma.$queryRaw()\` invocation:\n\n\nRaw query failed. Code: \`23514\`. Message: \`${words}\``);
    h.deleteThrows.set('att0001', Object.assign(refused, { meta: { code: '23514', message: words } }));
    const { body } = await run();
    expect(body).toEqual(counts({ dbErrors: 1, scanned: 1 }));
    expect(recordedOk()).toBe(false);
    fileNotAskedFor();
    expect(h.warn.mock.calls).toEqual([
      [{ id: 'att0001', code: 'P2010', sqlstate: '23514', rule: 'Branch_gps_in_oman', err: undefined }, 'gc.row_delete_failed'],
    ]);
    expect(JSON.stringify(h.warn.mock.calls)).not.toMatch(/ZZ|Failing|DETAIL/);
  });

  it('the row delete deleted no row: the file stays, and the run is red', async () => {
    given(row(1));
    h.deletesNothing.add('att0001');
    expect((await run()).body).toEqual(counts({ dbErrors: 1, scanned: 1 }));
    expect(recordedOk()).toBe(false);
    fileNotAskedFor();
  });

  it('a red night says why where the bearer probe shows it', async () => {
    given(row(1), row(2));
    h.r2Throws.set(row(1).r2Key, named('AccessDenied', 'Access Denied'));
    await run();
    const beat = h.upsert.mock.calls[0]![0] as { update: { lastError: string | null; lastDetail: unknown } };
    expect(beat.update).toMatchObject({ lastError: 'r2Errors 1', lastDetail: { deleted: 1, r2Errors: 1 } });
  });

  it('a mixed batch is counted exactly', async () => {
    given(...[1, 2, 3, 4, 5, 6, 7].map((i) => row(i)));
    h.r2Throws.set(row(2).r2Key, named('NoSuchKey', 'The specified key does not exist.')); // gone: safe to drop
    h.r2Throws.set(row(3).r2Key, named('SlowDown', 'Please reduce your request rate.')); // transient: keep
    h.deleteThrows.set('att0004', prismaError('P1017', 'Server has closed the connection.'));
    h.locked.add('att0005');
    h.slots.set('att0006', ['crPhotoId']);
    h.rows[6]!.r2Key = 'seals/v1/x/7.json';
    const { body } = await run();
    expect(body).toEqual(
      counts({ deleted: 2, r2Errors: 1, dbErrors: 1, busy: 1, stillUsed: 1, notPhotoKeys: 1, skipped: 1, scanned: 7 })
    );
    expect(recordedOk()).toBe(false);
    expect(h.rows.map((r) => r.id)).toEqual(['att0003', 'att0004', 'att0005', 'att0006', 'att0007']);
    expect(h.commands.map((c) => c.input.Key)).toEqual([1, 2, 3].map((i) => row(i).r2Key));
  });

  it('a clean run is green', async () => {
    given(...[1, 2, 3].map((i) => row(i)));
    const { body } = await run();
    expect(body).toEqual(counts({ deleted: 3, scanned: 3 }));
    expect(recordedOk()).toBe(true);
  });
});

// Post-merge review (2026-09-29): "object already gone" was a substring test on
// the error's name and message, and "NotFound" matched inside "ENOTFOUND". A
// night on which DNS could not find R2 deleted every row it reached — each object
// left with no row — and, every call failing that way, was green.
describe('only R2 itself can say an object is gone, and only by its name for that', () => {
  /** What @aws-sdk/client-s3 throws when the R2 host does not resolve. */
  const dnsFailure = (code: string, verb = 'getaddrinfo') =>
    Object.assign(new Error(`${verb} ${code} x.r2.cloudflarestorage.com`), { code, $metadata: { attempts: 2 } });

  it('getaddrinfo ENOTFOUND keeps the row, counts an R2 error, and the heartbeat is not a success', async () => {
    given(row(1), row(2));
    for (const r of h.rows) h.r2Throws.set(r.r2Key, dnsFailure('ENOTFOUND'));
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body).toMatchObject({ deleted: 0, r2Errors: 2, skipped: 2, scanned: 2 });
    expect(h.steps.filter((s) => s.startsWith('commit'))).toEqual([]);
    expect(h.rows.map((r) => r.id)).toEqual(['att0001', 'att0002']);
    expect(recordedOk()).toBe(false);
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['EAI_AGAIN (a resolver timeout)', dnsFailure('EAI_AGAIN')],
    ['ECONNRESET', dnsFailure('ECONNRESET', 'read')],
    ['a request timeout', Object.assign(new Error('Request timed out'), { name: 'TimeoutError' })],
    ['the deadline abort', Object.assign(new Error('Request aborted'), { name: 'AbortError' })],
    ['a refused permission', Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } })],
    ['a throttle', Object.assign(new Error('Please reduce your request rate.'), { name: 'SlowDown', $metadata: { httpStatusCode: 503 } })],
    ['a message that only mentions NoSuchKey or 404', new Error('proxy said NoSuchKey after 404 ms')],
    ['a 404 that names the bucket, not the object', Object.assign(new Error('The specified bucket does not exist.'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } })],
    // Deleting a missing object is a success for R2, so these are not its word that the object is gone.
    ['a 404 that names nothing', Object.assign(new Error('UnknownError'), { name: 'S3ServiceException', $metadata: { httpStatusCode: 404 } })],
    ['NotFound, the name of any unnamed 404', Object.assign(named('NotFound', 'UnknownError'), { $metadata: { httpStatusCode: 404 } })],
  ])('%s keeps the row', async (_label, err) => {
    given(row(1));
    h.r2Throws.set(row(1).r2Key, err);
    const { body } = await run();
    expect(body).toMatchObject({ deleted: 0, r2Errors: 1, dbErrors: 0, skipped: 1 });
    // Deleted, and put back: never committed while the file may still be there.
    expect(h.steps).toEqual(['list papers', 'wait 2s', 'lock att0001', 'slots att0001', 'purge att0001', 'delete att0001', 'rollback att0001']);
    expect(h.rows.map((r) => r.id)).toEqual(['att0001']);
    expect(recordedOk()).toBe(false);
  });

  it.each([
    ['NoSuchKey by name', named('NoSuchKey', 'The specified key does not exist.')],
    ['NoSuchKey by its XML Code', Object.assign(new Error('UnknownError'), { name: 'S3ServiceException', Code: 'NoSuchKey' })],
  ])('%s: the object is gone, so the row goes and the run is green', async (_label, err) => {
    h.rows = [row(1)];
    h.r2Throws.set(row(1).r2Key, err);
    const { body } = await run();
    expect(body).toMatchObject({ deleted: 1, r2Errors: 0, skipped: 0 });
    expect(h.rows).toEqual([]);
    expect(recordedOk()).toBe(true);
  });
});

describe('X-OPS-3: rows that keep failing cannot starve the rest', () => {
  it('250 candidates whose oldest 200 always fail: the other 50 are collected in the same run, and the 200 turn it red', async () => {
    h.rows = Array.from({ length: 250 }, (_, i) => row(i + 1));
    for (const r of h.rows.slice(0, 200)) h.r2Throws.set(r.r2Key, named('AccessDenied', 'Access Denied'));
    const { body } = await run();
    expect(body).toEqual(counts({ deleted: 50, r2Errors: 200, skipped: 200, scanned: 250, pages: 2 }));
    expect(h.rows).toHaveLength(200);
    expect(h.rows.every((r) => h.r2Throws.has(r.r2Key))).toBe(true);
    // The second page started AFTER the failing rows, not at them.
    const second = h.findMany.mock.calls[1]![0] as { where: { OR: Array<{ id?: { gt: string } }> } };
    expect(second.where.OR[1]?.id?.gt).toBe('att0200');
    expect(recordedOk()).toBe(false);
  });

  it('stops cleanly when the time budget is spent, says it is behind, and still records the run', async () => {
    h.rows = Array.from({ length: 100 }, (_, i) => row(i + 1));
    h.r2Ms = 1000; // each delete takes a second on the faked clock
    const { status, body } = await run();
    expect(status).toBe(200);
    // The budget is 40 s: forty calls, then the run stops before the forty-first.
    expect(body).toMatchObject({ deleted: 40, scanned: 40, behind: true, r2Errors: 0, dbErrors: 0 });
    expect(h.rows).toHaveLength(60);
    // Behind is not broken: the next run carries on from the oldest.
    expect(recordedOk()).toBe(true);
  });

  it('the first nights: a backlog of 100 is done in three runs, oldest first, each photo once', async () => {
    h.rows = Array.from({ length: 100 }, (_, i) => row(i + 1));
    const keys = h.rows.map((r) => r.r2Key);
    h.r2Ms = 1000;
    const nights: Array<[unknown, unknown]> = [];
    for (let night = 0; night < 3; night++) {
      vi.setSystemTime(new Date(NOW.getTime() + night * DAY));
      const { body } = await run();
      nights.push([body.deleted, body.behind]);
    }
    expect(nights).toEqual([[40, true], [40, true], [20, false]]);
    expect(h.commands.map((c) => c.input.Key)).toEqual(keys);
    expect(h.rows).toEqual([]);
  });

  it('pages through more than one full page when every row succeeds', async () => {
    h.rows = Array.from({ length: 450 }, (_, i) => row(i + 1));
    const { body } = await run();
    expect(body).toMatchObject({ deleted: 450, scanned: 450, pages: 3, behind: false });
    expect(h.rows).toHaveLength(0);
  });
});

describe('a call that R2 accepts and never answers (review of the recheck fixes, 2026-09-28)', () => {
  it('started 1 ms inside the budget, it is cut off at 45 s: the run returns, records a red heartbeat and alerts', async () => {
    // The route's own abort timer has to run on the faked clock too. (A second
    // useFakeTimers while beforeEach's is installed changes nothing: reinstall.)
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    h.rows = [row(1), row(2), row(3)];
    let reached!: () => void;
    const hanging = new Promise<void>((resolve) => (reached = resolve));
    h.send.mockImplementation(async (cmd: { input: { Key: string } }, opts?: { abortSignal?: AbortSignal }) => {
      if (cmd.input.Key === row(1).r2Key) {
        // The night so far: the first call ends 1 ms before the budget runs out.
        vi.setSystemTime(NOW.getTime() + 39_999);
        return {};
      }
      // The next one is never answered. Only the abort signal ends it, as it ends
      // a real request in @smithy/node-http-handler; without one it hangs until
      // Vercel kills the function, and this test times out.
      reached();
      return new Promise((_resolve, reject) => {
        opts?.abortSignal?.addEventListener(
          'abort',
          () => reject(Object.assign(new Error('Request aborted'), { name: 'AbortError' })),
          { once: true }
        );
      });
    });

    const done = run();
    await hanging;
    await vi.advanceTimersByTimeAsync(5_001);
    const { status, body } = await done;

    expect(status).toBe(200);
    // Cut off 45 s after the start, which leaves the limit's last 15 s for the
    // heartbeat and the alert, instead of running into Vercel's 60 s.
    expect(Date.now() - NOW.getTime()).toBe(45_000);
    expect(body).toMatchObject({ deleted: 1, r2Errors: 1, skipped: 1, scanned: 2, behind: true });
    expect(recordedOk()).toBe(false);
    expect(h.alert).toHaveBeenCalledTimes(1);
    // The row whose call was cut off stays for the next night, and so does the one never reached.
    expect(h.rows.map((r) => r.id)).toEqual(['att0002', 'att0003']);
  });
});
