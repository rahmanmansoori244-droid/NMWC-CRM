// @vitest-environment node
/**
 * Owner rule (2026-12-19) on Postgres: the pages of a renewed credit paper that was sent
 * back and not sent again are deleted 30 days after the day it was sent back
 * (lib/photo-gc-returned.ts, in the nightly job app/api/cron/photo-gc). It destroys
 * pictures for good, so most of this is about what it leaves alone.
 *
 *   - what goes, that very night, with a row for each page; counted from the send-back and
 *     from nothing else; whatever became of the request since;
 *   - what never goes: the photos of any other request, of a paper that waits, is on file
 *     or was sent back later than that, and a page its sender sent again;
 *   - what can happen on the same night: the sender sends the paper again or clears it, the
 *     Manager removes a page, the customer is merged or archived, a second run. In the two
 *     orders with the wait proven, and many times over at every timing. A page is never
 *     both sent and deleted, or removed twice, and nothing deadlocks;
 *   - a storage that fails, a customer somebody holds, a request nobody can read, and a run
 *     that may not delete.
 *
 * The real route and the real actions run; only R2 is a double, which holds the files. The
 * clock is faked as in tests/integration/photo-gc.test.ts (Date only, to January 2025), so
 * that whatever database this runs on, the clean-up can reach this suite's own rows only.
 *
 *   RUN_RENEWED_PAPERS=1 node scripts/qa/run-with-env.mjs vitest run tests/integration/renewed-papers-30-days.test.ts
 *
 * Synthetic rows only (the accountability world), removed again, history included.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import type { NextRequest, NextResponse } from 'next/server';
import type { Prisma, PrismaClient } from '@prisma/client';
import { contextClient, src } from '@/lib/change-context';
import type { CreditDocumentKind } from '@/lib/credit-documents';
import { loadProductionHosts } from '../../scripts/lib/production-hosts.cjs';
import { purgePurgeSummaries } from '../support/audit';
import { assertNotProductionEnv, buildWorld, tearDownWorld, type World } from '../support/accountability-fixture';
import { freshDecisionToken } from '../support/decision-token';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 240_000 });
const ENABLED = process.env.RUN_RENEWED_PAPERS === '1' && !!process.env.DATABASE_URL;
/** How many times each race is run, every time with another head start. */
const ROUNDS = 24;

const h = vi.hoisted(() => ({
  bucket: 'zz-photos-test',
  objects: new Set<string>(),
  /** The keys a delete was sent for. */
  asked: [] as string[],
  fail: null as Error | null,
  /** Called once, while a delete is on its way to R2. */
  during: null as null | (() => Promise<void>),
  ok: null as boolean | null,
  warn: vi.fn(),
}));
vi.mock('@/lib/r2', () => ({
  r2: () => ({
    send: async (cmd: { input: { Key: string } }) => {
      h.asked.push(cmd.input.Key);
      const during = h.during;
      h.during = null;
      await during?.();
      if (h.fail) throw h.fail;
      h.objects.delete(cmd.input.Key);
      return {};
    },
  }),
  PRODUCTION_PHOTO_BUCKET: 'nmwc-photos',
  get R2_BUCKET() {
    return h.bucket;
  },
}));
vi.mock('@/lib/heartbeat', () => ({
  withHeartbeat:
    (_key: string, handler: (req: NextRequest) => Promise<NextResponse>, okFrom: (body: Record<string, unknown>, status: number) => boolean) =>
    async (req: NextRequest) => {
      const res = await handler(req);
      h.ok = okFrom((await res.clone().json()) as Record<string, unknown>, res.status);
      return res;
    },
}));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() } }));
// Who is signed in, per call and not per file: the races need several calls at once.
const signedIn = new AsyncLocalStorage<{ id: string; role: string; username: string }>();
vi.mock('@/lib/auth', () => ({
  auth: async () => {
    const user = signedIn.getStore();
    return user ? { user } : null;
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const DAY = 86_400_000;
/** The night of every run, unless a case says later. */
const NOW = new Date('2025-01-31T00:00:00.000Z');
/** A moment `days` days before that night. */
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
/** Older than the application: no run here may look at anything later (beforeAll). */
const NOTHING_BEFORE = new Date('2025-12-31T00:00:00.000Z');

const REASON = 'system: page of a renewed paper that was sent back or closed more than 30 days ago and not sent again';
const CLEARED = 'cleared by the salesman: nothing to send again';
const CLEARED_PAGE = 'page of a sent-back renewed paper that its sender cleared';

describe.skipIf(!ENABLED)('a renewed paper that was sent back and not sent again', () => {
  let prisma: PrismaClient;
  /** Writes the fixtures, named as a test in the history. */
  let db: PrismaClient;
  /** A connection of its own, to hold a lock the others then wait for. */
  let holder: PrismaClient;
  let w: World;
  let GET: (req: NextRequest) => Promise<NextResponse>;
  let service: typeof import('@/services/paper-renewals');
  let edits: typeof import('@/services/edits');
  let photos: typeof import('@/services/photos');
  let duplicates: typeof import('@/services/duplicates');
  let customers: typeof import('@/services/customers');
  let returned: typeof import('@/lib/returned-work');
  let gc: typeof import('@/lib/photo-gc-returned');
  let channelId = '';
  let n = 0;
  const secret = ['zz', 'thirty', 'days', 'suite'].join('-');
  const runIds = new Set<string>();

  // ── The clock, the job and the people ─────────────────────────────────────

  /** With the server's clock at `when`. */
  async function at<T>(when: Date, fn: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(when);
    try {
      return await fn();
    } finally {
      vi.useRealTimers();
    }
  }
  type Result = Record<'released' | 'deleted' | 'r2Errors' | 'dbErrors' | 'busy', number>;
  /** One run of the job, at the clock's time. */
  async function night(): Promise<Result> {
    if (Date.now() - 30 * DAY >= NOTHING_BEFORE.getTime()) throw new Error('ABORT: this run could reach rows that are not ours');
    runIds.add(`photo-gc:${new Date().toISOString()}`);
    const res = await GET({ headers: new Headers({ authorization: `Bearer ${secret}` }) } as unknown as NextRequest);
    return (await res.json()) as Result;
  }
  const run = (when: Date = NOW) => at(when, night);

  /** Run as this user, with the role he has in the database now. */
  async function as<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const me = await prisma.user.findUniqueOrThrow({ where: { id }, select: { id: true, role: true, username: true } });
    return signedIn.run(me, fn);
  }
  const form = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return fd;
  };
  const send = (p: Pick<Paper, 'customerId'>, pages: Page[], returnedEditId?: string) =>
    as(w.salesman, () =>
      service.submitPaperRenewalAction({
        submissionId: randomUUID(),
        customerId: p.customerId,
        papers: [...new Set(pages.map((x) => x.kind))].map((kind) => ({
          kind,
          attachmentIds: pages.filter((x) => x.kind === kind).map((x) => x.id),
        })),
        ...(returnedEditId ? { returnedEditId } : {}),
      })
    );
  const clear = (editId: string) => as(w.salesman, () => edits.clearReturnedEditAction({ editId }));
  const remove = (by: string, id: string) => as(by, () => photos.detachPhotoAction({ attachmentId: id }));
  async function sendBack(editId: string) {
    const fd = form({ editId, decisionToken: await freshDecisionToken(prisma, editId), reason: 'The photo is not readable', category: 'photos' });
    const res = await as(w.manager, () => edits.rejectEditAction(fd));
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
  }
  const merge = (winnerId: string, loserId: string) =>
    as(w.steward, () => duplicates.mergeCustomersAction(form({ winnerId, loserId, reason: 'Same shop registered twice' })));
  const archive = (customerId: string) => as(w.steward, () => customers.archiveCustomerAction(form({ customerId, reason: 'Closed for good' })));
  /** Sends, clears and removes share a limit an hour (lib/rate-limit.ts), and here the hours stand still. */
  const noLimit = () =>
    prisma.rateLimit.deleteMany({ where: { OR: [w.salesman, w.manager, w.steward].map((id) => ({ key: { contains: id } })) } });

  // ── What they work on ─────────────────────────────────────────────────────

  type Page = { id: string; r2Key: string; kind: CreditDocumentKind };
  type Paper = { id: string; customerId: string; sentBackAt: Date; pages: Page[] };

  /** A credit customer with its own details complete, and a shop on the salesman's route. */
  async function customer(): Promise<{ id: string; branchId: string }> {
    n += 1;
    const code = `${w.sfx.toUpperCase()}-${n}`;
    const { id } = await db.customer.create({
      data: {
        nmwcCode: code,
        legalName: `ZZ Paper ${n} ${w.sfx}`,
        paymentTerms: 'CREDIT',
        channelId,
        primaryPhone: '+96890000001',
        primaryPhoneNorm: '+96890000001',
        contactPerson: 'ZZ Contact',
      },
      select: { id: true },
    });
    w.customers.push(id);
    const branch = await db.branch.create({
      data: {
        customerId: id,
        branchCode: `${code}-01`,
        branchName: 'ZZ shop',
        routeId: w.route,
        regionId: w.regionA,
        address: 'ZZ Way, synthetic',
        status: 'ACTIVE',
      },
      select: { id: true },
    });
    w.branches.push(branch.id);
    return { id, branchId: branch.id };
  }
  /** One photo and its file: on nothing, unless told otherwise. */
  async function page(over: Partial<Prisma.AttachmentUncheckedCreateInput> = {}): Promise<Page> {
    n += 1;
    const kind = over.kind ?? 'ID_CARD';
    const row = await db.attachment.create({
      data: {
        kind,
        r2Key: `2024/11/01/${w.salesman}/${kind}/${randomUUID()}.jpg`,
        mimeType: 'image/jpeg',
        bytes: 1000,
        capturedById: w.salesman,
        capturedAt: ago(90),
        hash: `${w.sfx}-${n}`,
        ...over,
      },
      select: { id: true, r2Key: true, kind: true },
    });
    w.attachments.push(row.id);
    h.objects.add(row.r2Key);
    return row as Page;
  }
  const entries = (pages: Page[]) => pages.map(({ id, kind }) => ({ v: 1, action: 'RENEWED_PAPER', kind, attachmentId: id }));

  type Request = Partial<Prisma.CustomerEditUncheckedCreateInput>;
  /** A request of his and its photos, as the app leaves one that was sent back `daysAgo` days before NOW. */
  async function request(pages: Page[], { daysAgo = 31, ...over }: Request & { daysAgo?: number } = {}): Promise<Paper> {
    const customerId = over.customerId === undefined ? (await customer()).id : over.customerId;
    const { id } = await db.customerEdit.create({
      data: {
        process: 'UPDATE',
        target: 'CUSTOMER',
        customerId,
        state: 'NEEDS_CORRECTION',
        submittedById: w.salesman,
        submittedAt: ago(daysAgo + 1),
        reviewedAt: ago(daysAgo),
        decisionReason: 'The photo is not readable',
        fieldChanges: [],
        attachmentChanges: entries(pages),
        paymentTermsAtSubmit: 'CREDIT',
        ...over,
      },
      select: { id: true },
    });
    await db.attachment.updateMany({ where: { id: { in: pages.map((p) => p.id) } }, data: { editId: id } });
    return { id, customerId: customerId ?? '', sentBackAt: ago(daysAgo), pages };
  }
  /** A renewed paper that was sent back, with two pages of each paper. */
  async function paper(kinds: CreditDocumentKind[] = ['ID_CARD'], over: Request & { daysAgo?: number } = {}): Promise<Paper> {
    const pages: Page[] = [];
    for (const kind of [...kinds, ...kinds]) pages.push(await page({ kind, ...(over.submittedById ? { capturedById: over.submittedById } : {}) }));
    return request(pages, over);
  }

  // ── What became of them ───────────────────────────────────────────────────

  const idsOf = (pages: Page[]) => pages.map((p) => p.id);
  const rowsOf = (pages: Page[]) => prisma.attachment.findMany({ where: { id: { in: idsOf(pages) } }, orderBy: { id: 'asc' } });
  /** The rows that say a page was removed (a person's Remove writes an UPDATE): one a page, whoever was first. */
  const ledgerOf = (pages: Page[]) =>
    prisma.auditLog.findMany({
      where: { entityType: 'Attachment', action: { in: ['SOFT_DELETE', 'UPDATE'] }, entityId: { in: idsOf(pages) } },
      orderBy: { at: 'asc' },
    });

  /** Live, with its file, and nobody was asked to delete that. */
  async function kept(pages: Page[], about = '') {
    expect((await rowsOf(pages)).filter((r) => r.deletedAt === null).map((r) => r.id), about).toEqual(idsOf(pages).sort());
    for (const p of pages) {
      expect(h.objects.has(p.r2Key), about).toBe(true);
      expect(h.asked, about).not.toContain(p.r2Key);
    }
    expect(await ledgerOf(pages), about).toEqual([]);
  }
  /** Gone for good, the file with the row, each with the one row that says who removed it and why. */
  async function deletedForGood(pages: Page[], about = '', reason = REASON) {
    expect(await rowsOf(pages), about).toEqual([]);
    for (const p of pages) {
      expect(h.objects.has(p.r2Key), about).toBe(false);
      expect(h.asked.filter((key) => key === p.r2Key), about).toHaveLength(1);
    }
    const ledger = await ledgerOf(pages);
    expect(ledger.map((r) => [r.entityId, r.action, r.reason]).sort(), about).toEqual(
      idsOf(pages).map((id) => [id, 'SOFT_DELETE', reason]).sort()
    );
  }
  /** Removed by a person on the night of the run: its file stays for 30 days of its own. */
  async function removedByHim(pages: Page[], about = '') {
    expect((await rowsOf(pages)).map((r) => [r.id, r.deletedAt]), about).toEqual(idsOf(pages).sort().map((id) => [id, NOW]));
    for (const p of pages) {
      expect(h.objects.has(p.r2Key), about).toBe(true);
      expect(h.asked, about).not.toContain(p.r2Key);
    }
    const ledger = await ledgerOf(pages);
    expect(ledger.map((r) => r.entityId).sort(), about).toEqual(idsOf(pages).sort());
    for (const row of ledger) expect(row.reason, about).not.toBe(REASON);
  }
  /** Everything the database holds about some photos and the requests they are on. */
  async function recordOf(pages: Page[]) {
    const rows = await rowsOf(pages);
    return {
      rows,
      requests: await prisma.customerEdit.findMany({ where: { id: { in: rows.flatMap((r) => r.editId ?? []) } }, orderBy: { id: 'asc' } }),
      history: await prisma.attachmentHistory.count({ where: { attachmentId: { in: idsOf(pages) } } }),
      ledger: await prisma.auditLog.count({ where: { entityId: { in: idsOf(pages) } } }),
    };
  }

  beforeAll(async () => {
    assertNotProductionEnv();
    vi.stubEnv('CRON_SECRET', secret);
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('PRODUCTION_DATABASE_HOST', loadProductionHosts()[0]!);
    ({ prisma } = await import('@/lib/db'));
    const { PrismaClient } = await import('@prisma/client');
    holder = new PrismaClient();
    ({ GET } = await import('@/app/api/cron/photo-gc/route'));
    service = await import('@/services/paper-renewals');
    edits = await import('@/services/edits');
    photos = await import('@/services/photos');
    duplicates = await import('@/services/duplicates');
    customers = await import('@/services/customers');
    returned = await import('@/lib/returned-work');
    gc = await import('@/lib/photo-gc-returned');
    w = await buildWorld(prisma, 'thirty');
    db = contextClient(prisma, { actorId: null, source: src.test('thirty') }) as unknown as PrismaClient;
    // There are no Supervisor accounts: his supervisor is the region's Manager.
    await db.user.update({ where: { id: w.salesman }, data: { supervisorId: w.manager } });
    channelId = (await prisma.channel.findFirstOrThrow({ where: { isActive: true } })).id;
    // The safety of the dates above, checked: no removed photo on this database is that old,
    // and no request sent back that long ago has a photo.
    const sentBack = { state: 'NEEDS_CORRECTION', reviewedAt: { lt: NOTHING_BEFORE }, attachments: { some: { deletedAt: null } } } as const;
    const strangers =
      (await prisma.attachment.count({ where: { deletedAt: { not: null, lt: NOTHING_BEFORE } } })) +
      (await prisma.customerEdit.count({ where: sentBack }));
    if (strangers > 0) throw new Error(`ABORT: ${strangers} row(s) here are dated before ${NOTHING_BEFORE.toISOString()}; the clean-up would reach them`);
  });

  beforeEach(async () => {
    if (!ENABLED) return;
    h.bucket = 'zz-photos-test';
    h.asked = [];
    h.fail = null;
    h.during = null;
    h.ok = null;
    h.warn.mockReset();
    // No page is left from the case before, so each run has only its own.
    await db.attachment.deleteMany({ where: { capturedById: { in: w.users } } });
    h.objects.clear();
    await noLimit();
  });

  afterAll(async () => {
    if (!prisma) return;
    vi.unstubAllEnvs();
    await purgePurgeSummaries(prisma, { where: { runId: { in: [...runIds] } } });
    if (w) {
      await prisma.notification.deleteMany({ where: { customerId: { in: w.customers } } });
      await tearDownWorld(prisma, w);
    }
    await holder?.$disconnect();
    await prisma.$disconnect();
  });

  // ── What goes ─────────────────────────────────────────────────────────────

  describe('after 30 days', () => {
    it('its pages are gone the same night, each with its row in the ledger, its history and its summary', async () => {
      const p = await paper(['ID_CARD', 'TAX_CARD']);
      const asSent = await prisma.customerEdit.findUnique({ where: { id: p.id } });
      const from = new Date();
      expect(await run()).toMatchObject({ released: 4, deleted: 4, scanned: 4, r2Errors: 0, dbErrors: 0, busy: 0, behind: false });
      expect(h.ok).toBe(true);
      expect(h.warn).not.toHaveBeenCalled();
      await deletedForGood(p.pages);

      for (const row of await ledgerOf(p.pages)) {
        const was = p.pages.find((x) => x.id === row.entityId)!;
        // In the sender's name, as the ledger needs a person; the reason says that he did not do it.
        expect(row).toMatchObject({ actorId: w.salesman, ip: null, userAgent: null, source: src.cron('photo-gc') });
        expect(row.before).toEqual({ kind: was.kind, editId: p.id, capturedById: w.salesman, capturedAt: ago(90).toISOString(), hash: expect.any(String) });
        // When it happened, not the day it is counted from.
        expect(row.at.getTime()).toBeGreaterThanOrEqual(from.getTime() - 5_000);
      }
      const trail = await prisma.attachmentHistory.findMany({ where: { attachmentId: p.pages[0]!.id }, orderBy: { id: 'asc' } });
      expect(trail.slice(-2).map((x) => [x.changeKind, x.source, x.deletedAt])).toEqual([
        ['UPDATE', src.cron('photo-gc'), p.sentBackAt],
        ['DELETE', src.cron('photo-gc'), p.sentBackAt],
      ]);
      const summaries = await prisma.purgeSummary.findMany({ where: { runId: `photo-gc:${NOW.toISOString()}`, oldestAt: p.sentBackAt } });
      expect(summaries.map((s) => [s.rule, s.rows, s.retentionDays])).toEqual(Array(4).fill(['photo-detached-30d', 1, 30]));

      // The request is the record of the decision, and is as it was.
      expect(await prisma.customerEdit.findUnique({ where: { id: p.id } })).toEqual(asSent);
      // And there is nothing left for another night.
      expect(await run()).toMatchObject({ released: 0, deleted: 0, scanned: 0 });
    });

    it('counted from the day it was sent back, to the millisecond, whenever it was sent', async () => {
      const day29 = await paper(undefined, { daysAgo: 29, submittedAt: ago(300) });
      const day30 = await paper(undefined, { daysAgo: 30 });
      const over = await paper(undefined, { reviewedAt: new Date(ago(30).getTime() - 1) });
      const day31 = await paper(undefined, { daysAgo: 31, submittedAt: ago(32) });
      expect(await run()).toMatchObject({ released: 4, deleted: 4 });
      await deletedForGood([...over.pages, ...day31.pages]);
      await kept([...day29.pages, ...day30.pages]);
      // The next night the two others are over it as well.
      expect(await run(new Date(NOW.getTime() + DAY + 1))).toMatchObject({ released: 4, deleted: 4 });
      await deletedForGood([...day29.pages, ...day30.pages]);
    });

    // Asked of the two steps, not of a whole run: a run whose clock is ahead would reach
    // every sent-back paper on this database, not only this suite's.
    it('on the database’s own clock as well: a server whose clock runs ahead removes nothing early', async () => {
      const real = (days: number) => new Date(Date.now() - days * DAY);
      const recent = await paper(undefined, { submittedAt: real(30), reviewedAt: real(29) });
      const due = await paper(undefined, { submittedAt: real(32), reviewedAt: real(31) });
      const ahead = real(-40 + 30);
      const listed = (await gc.returnedPapersDue(prisma, ahead)).map((r) => r.id);
      expect([recent, due].map((p) => listed.includes(p.id))).toEqual([false, true]);
      const done = await db.$transaction(async (tx) => [await gc.releaseReturnedPaper(tx, recent, ahead), await gc.releaseReturnedPaper(tx, due, ahead)]);
      expect(done).toEqual([0, 2]);
      await kept(recent.pages);
    });

    describe('whatever became of the request', () => {
      it('he sent one of its two papers again: those pages are on the new request, and the others go', async () => {
        const p = await paper(['ID_CARD', 'TAX_CARD']);
        const again = p.pages.filter((x) => x.kind === 'ID_CARD');
        const rest = p.pages.filter((x) => x.kind === 'TAX_CARD');
        const res = await at(ago(20), () => send(p, again, p.id));
        expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
        expect(await run()).toMatchObject({ released: 2, deleted: 2 });
        await deletedForGood(rest);
        await kept(again);
        // The tax card still waits on him: he takes it afresh, and sends it when the other is decided.
        expect((await rowsOf(again)).map((r) => r.editId)).toEqual(Array(2).fill(res.ok && res.data.editId));
        expect(Object.fromEntries(await returned.papersStillToSend(prisma, w.salesman, [p.id]))).toEqual({ [p.id]: ['TAX_CARD'] });
      });

      it('it left his list with pages still on it', async () => {
        const p = await paper();
        await prisma.auditLog.create({ data: { actorId: w.salesman, action: 'UPDATE', entityType: 'CustomerEdit', entityId: p.id, reason: CLEARED } });
        expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: p.customerId })).toEqual([]);
        expect(await run()).toMatchObject({ released: 2, deleted: 2 });
        await deletedForGood(p.pages);
      });

      it('he cleared it on day 29: its pages go when the 30 days of the send-back are over, not 30 after the Clear', async () => {
        const p = await paper(['ID_CARD', 'TAX_CARD'], { daysAgo: 31 });
        const res = await at(ago(2), () => clear(p.id));
        expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
        // He gets them back no more, but that night their files are still there.
        expect((await rowsOf(p.pages)).map((r) => r.deletedAt)).toEqual(p.pages.map(() => p.sentBackAt));
        expect(await run(ago(2))).toMatchObject({ released: 0, deleted: 0 });
        for (const x of p.pages) expect(h.objects.has(x.r2Key)).toBe(true);
        expect(await run()).toMatchObject({ released: 0, deleted: 4, dbErrors: 0 });
        await deletedForGood(p.pages, '', CLEARED_PAGE);
      });

      it('its customer was archived', async () => {
        const p = await paper();
        await db.customer.update({ where: { id: p.customerId }, data: { deletedAt: ago(10) } });
        expect(await run()).toMatchObject({ released: 2, deleted: 2 });
        await deletedForGood(p.pages);
      });

      it('its customer was merged into another, which it is on now', async () => {
        const p = await paper();
        const winner = (await customer()).id;
        const merged = await merge(winner, p.customerId);
        expect(merged, JSON.stringify(merged)).toMatchObject({ ok: true });
        expect(await prisma.customerEdit.findUnique({ where: { id: p.id }, select: { customerId: true } })).toEqual({ customerId: winner });
        expect(await run()).toMatchObject({ released: 2, deleted: 2 });
        await deletedForGood(p.pages);
      });

      it('a Manager had sent it himself: the rows are in his name', async () => {
        const p = await paper(undefined, { submittedById: w.manager });
        expect(await run()).toMatchObject({ released: 2, deleted: 2 });
        await deletedForGood(p.pages);
        expect((await ledgerOf(p.pages)).map((r) => r.actorId)).toEqual([w.manager, w.manager]);
      });

      it('a page a person has removed since has 30 days of its own', async () => {
        const p = await paper();
        const [his, other] = [p.pages[0]!, p.pages[1]!];
        expect(await at(ago(5), () => remove(w.manager, his.id))).toMatchObject({ ok: true });
        expect(await run()).toMatchObject({ released: 1, deleted: 1 });
        await deletedForGood([other]);
        expect((await rowsOf([his])).map((r) => r.deletedAt)).toEqual([ago(5)]);
        expect(h.objects.has(his.r2Key)).toBe(true);
        expect(await run(new Date(ago(5).getTime() + 30 * DAY + 1))).toMatchObject({ released: 0, deleted: 1 });
        expect(h.objects.has(his.r2Key)).toBe(false);
      });
    });

    it('sent back, sent again and sent back again: the pages are on the newer request, and its own day counts', async () => {
      const p = await paper(undefined, { daysAgo: 50 });
      const res = await at(ago(40), () => send(p, p.pages, p.id));
      expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
      const newer = res.ok ? res.data.editId : '';
      // It waits: the older one is long past its days, and has no page any more.
      expect(await run()).toMatchObject({ released: 0, deleted: 0 });
      await kept(p.pages);
      await at(ago(10), () => sendBack(newer));
      expect(await run()).toMatchObject({ released: 0, deleted: 0 });
      await kept(p.pages);
      const last = new Date(ago(10).getTime() + 30 * DAY);
      expect(await run(last)).toMatchObject({ released: 0, deleted: 0 });
      await kept(p.pages);
      expect(await run(new Date(last.getTime() + 1))).toMatchObject({ released: 2, deleted: 2 });
      await deletedForGood(p.pages);
      expect((await ledgerOf(p.pages)).map((r) => (r.before as { editId: string }).editId)).toEqual([newer, newer]);
    });

    // A merge on this build removes the pages of the waiting paper it closes. The build that
    // production ran on 2026-12-19 only closes it, and no night took them (review, that day).
    it('a waiting paper that an older build closed: its pages go 30 days after that day', async () => {
      const p = await paper(undefined, { state: 'REJECTED' });
      expect(await run()).toMatchObject({ released: 2, deleted: 2, r2Errors: 0, dbErrors: 0 });
      await deletedForGood(p.pages);
    });

    it('the paper waits on him still, and he can send it with new pages', async () => {
      const p = await paper();
      await run();
      await deletedForGood(p.pages);
      expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: p.customerId })).toEqual([p.id]);
      const old = await at(NOW, () => send(p, p.pages, p.id));
      expect(old).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
      const fresh = [await page(), await page()];
      expect(await at(NOW, () => send(p, fresh, p.id))).toMatchObject({ ok: true });
      expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: p.customerId })).toEqual([]);
      expect(await run()).toMatchObject({ released: 0, deleted: 0 });
      await kept(fresh);
    });
  });

  // ── What never goes ───────────────────────────────────────────────────────

  describe('what it never touches', () => {
    /** Each makes photos that are older than the 30 days by every date they have. */
    const NEVER: Array<[string, () => Promise<Page[]>]> = [
      [
        'an ordinary update that was sent back, with or without a photo as evidence',
        async () => {
          const evidence = [await page({ kind: 'SHOP' }), await page({ kind: 'ID_CARD' })];
          const list = [{ v: 1, action: 'EVIDENCE', attachmentId: evidence[0]!.id, branchStatusChangedAt: null }];
          const plain = [await page({ kind: 'SHOP' })];
          const change = [{ field: 'primaryPhone', before: null, after: '+96890000002' }];
          await request(evidence, { attachmentChanges: list, fieldChanges: change });
          await request(plain, { attachmentChanges: [], fieldChanges: change });
          return [...evidence, ...plain];
        },
      ],
      [
        'a new-customer request that was sent back, its credit papers and its signed application included',
        async () => {
          const pages: Page[] = [];
          for (const kind of ['CR', 'SHOP', 'SIGNBOARD', 'GUARANTEE', 'ID_CARD', 'TAX_CARD', 'CREDIT_FORM'] as const) pages.push(await page({ kind }));
          await request(pages, { process: 'CREATE', customerId: null, attachmentChanges: [] });
          return pages;
        },
      ],
      [
        'a paper that waits for its first decision',
        async () => (await paper(undefined, { state: 'SUBMITTED', reviewedAt: null, submittedAt: ago(60), pendingRole: 'MANAGER' })).pages,
      ],
      [
        'a paper the Accountant sent back to the Manager, who has not decided yet',
        async () => (await paper(undefined, { state: 'SUBMITTED', submittedAt: ago(60), pendingRole: 'MANAGER' })).pages,
      ],
      [
        'an approved paper: its pages on file, and one that is not',
        async () => {
          const p = await paper(['ID_CARD', 'VAT_CERT'], { state: 'APPROVED' });
          await db.attachment.updateMany({ where: { id: { in: idsOf(p.pages.slice(1)) } }, data: { customerId: p.customerId } });
          return p.pages;
        },
      ],
      ['a paper that was closed less than 30 days ago', async () => (await paper(undefined, { state: 'REJECTED', daysAgo: 20 })).pages],
      [
        'the pages of a sent-back paper that are all on a customer',
        async () => {
          const p = await paper();
          await db.attachment.updateMany({ where: { id: { in: idsOf(p.pages) } }, data: { customerId: p.customerId } });
          return p.pages;
        },
      ],
      [
        'a page that was sent again in a newer request, which waits or was sent back later',
        async () => {
          const pages: Page[] = [];
          for (const over of [{ state: 'SUBMITTED', reviewedAt: null, pendingRole: 'MANAGER' }, { daysAgo: 20 }] as const) {
            const old = await paper();
            const newer = await request([], { customerId: old.customerId, attachmentChanges: entries(old.pages), submittedAt: ago(25), ...over });
            await db.attachment.updateMany({ where: { id: { in: idsOf(old.pages) } }, data: { editId: newer.id } });
            pages.push(...old.pages);
          }
          return pages;
        },
      ],
      ['a page taken on the form and never sent', async () => [await page(), await page({ kind: 'TAX_CARD' })]],
      ['a paper with no day it was sent back', async () => (await paper(undefined, { reviewedAt: null })).pages],
    ];

    it.each(NEVER)('%s', async (_what, make) => {
      const pages = await make();
      const before = await recordOf(pages);
      const due = await paper();
      expect(await run()).toMatchObject({ released: 2, deleted: 2, r2Errors: 0, dbErrors: 0, busy: 0 });
      // The run did its work, beside these.
      await deletedForGood(due.pages);
      await kept(pages);
      expect(await recordOf(pages)).toEqual(before);
      expect(h.ok).toBe(true);
    });

    it('of one sent-back paper, the pages that are on a customer, on a shop or in its extra photos: only the one on nothing goes', async () => {
      const p = await paper(['ID_CARD', 'VAT_CERT']);
      const { branchId } = await customer();
      const [onCustomer, onShop, inExtra, onNothing] = p.pages as [Page, Page, Page, Page];
      await db.attachment.update({ where: { id: onCustomer.id }, data: { customerId: p.customerId } });
      await db.attachment.update({ where: { id: onShop.id }, data: { branchId } });
      await db.attachment.update({ where: { id: inExtra.id }, data: { branchExtraId: branchId } });
      const used = [onCustomer, onShop, inExtra];
      const before = await recordOf(used);
      expect(await run()).toMatchObject({ released: 1, deleted: 1, dbErrors: 0 });
      await deletedForGood([onNothing]);
      await kept(used);
      expect(await recordOf(used)).toEqual(before);
    });

    it('one that is not due any more when its turn comes: read again under the lock, and left', async () => {
      const papers = [
        await paper(undefined, { daysAgo: 29 }),
        await paper(undefined, { state: 'SUBMITTED', submittedAt: ago(60), pendingRole: 'MANAGER' }),
        await paper(undefined, { state: 'APPROVED' }),
        await request([await page()], { attachmentChanges: [] }),
      ];
      const pages = papers.flatMap((p) => p.pages);
      const before = await recordOf(pages);
      for (const p of papers) expect(await db.$transaction((tx) => gc.releaseReturnedPaper(tx, p, ago(30)))).toBe(0);
      await kept(pages);
      expect(await recordOf(pages)).toEqual(before);
    });

    it('a request that says it is a renewed paper and cannot be read as one: kept, and red until a person looks', async () => {
      const later = [await page()];
      const unreadable = [
        await request(later, { attachmentChanges: [...entries(later), { v: 2, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: later[0]!.id }] }),
        await paper(undefined, { fieldChanges: [{ field: 'primaryPhone', before: null, after: '+96890000002' }] }),
        await paper(undefined, { process: 'CREATE' }),
      ];
      const due = await paper();
      const pages = unreadable.flatMap((p) => p.pages);
      const before = await recordOf(pages);
      expect(await run()).toMatchObject({ released: 2, deleted: 2, dbErrors: 3 });
      expect(h.ok).toBe(false);
      await kept(pages);
      expect(await recordOf(pages)).toEqual(before);
      // One that cannot be done does not keep the others from it.
      await deletedForGood(due.pages);
      expect(h.warn.mock.calls.map((c) => [c[1], (c[0] as { editId: string }).editId]).sort()).toEqual(
        unreadable.map((p) => ['gc.returned_paper_failed', p.id]).sort()
      );
    });
  });

  // ── A night that goes wrong ───────────────────────────────────────────────

  it('the storage fails: the pages are removed, no file is gone and no row, and the next night finishes', async () => {
    const p = await paper();
    h.fail = Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
    expect(await run()).toMatchObject({ released: 2, deleted: 0, r2Errors: 2, dbErrors: 0 });
    expect(h.ok).toBe(false);
    expect((await rowsOf(p.pages)).map((r) => r.deletedAt)).toEqual([p.sentBackAt, p.sentBackAt]);
    expect(p.pages.every((x) => h.objects.has(x.r2Key))).toBe(true);

    h.fail = null;
    h.asked = [];
    expect(await run(new Date(NOW.getTime() + DAY))).toMatchObject({ released: 0, deleted: 2, r2Errors: 0 });
    expect(h.ok).toBe(true);
    await deletedForGood(p.pages);
  });

  it('a run that may not delete on this database’s word removes nothing either', async () => {
    const p = await paper();
    const before = await recordOf(p.pages);
    // Production's bucket, on the word of another database: skipped.
    h.bucket = 'nmwc-photos';
    expect(await run()).toEqual({ ran: false, reason: 'not-production', deleted: 0, r2Errors: 0, dbErrors: 0 });
    // A run that cannot tell which database this is: refused.
    h.bucket = 'zz-photos-test';
    vi.stubEnv('PRODUCTION_DATABASE_HOST', '');
    try {
      await expect(run()).rejects.toThrow('photo clean-up refused, nothing was deleted');
    } finally {
      vi.stubEnv('PRODUCTION_DATABASE_HOST', loadProductionHosts()[0]!);
    }
    // And one that is not the scheduler's.
    expect((await at(NOW, () => GET({ headers: new Headers() } as unknown as NextRequest))).status).toBe(401);
    await kept(p.pages);
    expect(await recordOf(p.pages)).toEqual(before);
    expect(h.asked).toEqual([]);
  });

  // ── On the same night ─────────────────────────────────────────────────────

  describe('at the same moment', () => {
    /**
     * Run `go` while another connection holds the customer's row. `waiting(k)` returns
     * once k connections of this database wait for a lock, so the order in which they go
     * on is the order in which they came. `go` hands back what it started in a list, not
     * as a promise, or the lock would be held until the work waiting for it is done.
     */
    async function whileCustomerIsLocked<T>(
      customerId: string,
      go: (waiting: (k: number) => Promise<void>) => Promise<Array<Promise<T>>>
    ): Promise<T[]> {
      const { lockCustomerRow } = await import('@/lib/locks');
      const started = await holder.$transaction(
        async (tx) => {
          await lockCustomerRow(tx, customerId);
          return go(async (k) => {
            // Counted, not timed: the clock stands still.
            for (let i = 0; i < 1_000; i++) {
              await tx.$queryRaw`SELECT 1 FROM pg_stat_clear_snapshot()`;
              const [row] = await tx.$queryRaw<Array<{ n: number }>>`
                SELECT count(*)::int AS n FROM pg_stat_activity
                 WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
              if (row!.n >= k) return;
              await new Promise((ok) => setTimeout(ok, 5));
            }
            throw new Error(`no ${k} connections waited for a lock`);
          });
        },
        { timeout: 60_000, maxWait: 10_000 }
      );
      return Promise.all(started);
    }
    /** Start both, the second `lag` ms after the first (before it when negative). */
    const together = <A, B>(lag: number, a: () => Promise<A>, b: () => Promise<B>): Promise<[A, B]> => {
      const after = <T>(ms: number, fn: () => Promise<T>) => new Promise<void>((ok) => setTimeout(ok, ms)).then(fn);
      return Promise.all([after(Math.max(0, -lag), a), after(Math.max(0, lag), b)]);
    };
    /** The rounds' lags, spread over the range, so that the second meets the first at every point of it. */
    const lag = (round: number, from: number, to: number) => from + (((round * 7) % ROUNDS) / ROUNDS) * (to - from);
    /** A run no one disturbed: nothing failed, and nothing was left for another night. */
    const quiet = { r2Errors: 0, dbErrors: 0, busy: 0 };
    const both = (seen: Record<string, number>) => {
      // Both orders were met, or the rounds prove nothing.
      for (const [what, count] of Object.entries(seen)) expect(count, `${what} of ${JSON.stringify(seen)}`).toBeGreaterThan(0);
    };

    /** What a Send and a run leave, whichever was first. Says whether the paper was sent. */
    async function sentOrDeleted(p: Paper, again: Page[], sent: Awaited<ReturnType<typeof send>>, ran: Result, about: string) {
      const rest = p.pages.filter((x) => !again.includes(x));
      const requests = await prisma.customerEdit.findMany({ where: { customerId: p.customerId, id: { not: p.id } }, select: { id: true } });
      if (sent.ok) {
        expect(requests.map((r) => r.id), about).toEqual([sent.data.editId]);
        await kept(again, about);
        expect((await rowsOf(again)).map((r) => r.editId), about).toEqual(again.map(() => sent.data.editId));
        await deletedForGood(rest, about);
        expect(ran, about).toMatchObject({ released: rest.length, deleted: rest.length, ...quiet });
      } else {
        // Nothing of it was sent, and he is told to take the pages again.
        expect(requests, about).toEqual([]);
        expect(['PHOTO_CONFLICT', 'VALIDATION_FAILED'], about).toContain(sent.code);
        await deletedForGood(p.pages, about);
        expect(ran, about).toMatchObject({ released: p.pages.length, deleted: p.pages.length, ...quiet });
        expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: p.customerId }), about).toEqual([p.id]);
      }
      return sent.ok;
    }

    it('he sends the paper first: the run waits for him, and leaves the pages he sent', async () => {
      const p = await paper(['ID_CARD', 'TAX_CARD']);
      const again = p.pages.filter((x) => x.kind === 'ID_CARD');
      const [sent, ran] = (await at(NOW, () =>
        whileCustomerIsLocked<unknown>(p.customerId, async (waiting) => {
          const sending = send(p, again, p.id);
          await waiting(1);
          const running = night();
          await waiting(2);
          return [sending, running];
        })
      )) as [Awaited<ReturnType<typeof send>>, Result];
      expect(await sentOrDeleted(p, again, sent, ran, JSON.stringify([sent, ran]))).toBe(true);
    });

    it('the run is first: he waits for it, and nothing is sent with a page that is gone', async () => {
      const p = await paper(['ID_CARD', 'TAX_CARD']);
      const again = p.pages.filter((x) => x.kind === 'ID_CARD');
      const [ran, sent] = (await at(NOW, () =>
        whileCustomerIsLocked<unknown>(p.customerId, async (waiting) => {
          const running = night();
          await waiting(1);
          const sending = send(p, again, p.id);
          await waiting(2);
          return [running, sending];
        })
      )) as [Result, Awaited<ReturnType<typeof send>>];
      expect(sent).toMatchObject({ ok: false, code: 'PHOTO_CONFLICT' });
      expect(await sentOrDeleted(p, again, sent, ran, JSON.stringify([sent, ran]))).toBe(false);
    });

    it('he sends it while the files are being deleted: refused, and nothing is sent', async () => {
      const p = await paper();
      let sent: Awaited<ReturnType<typeof send>> | undefined;
      h.during = async () => {
        sent = await send(p, p.pages, p.id);
      };
      const ran = await run();
      expect(sent).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
      expect(await sentOrDeleted(p, p.pages, sent!, ran, '')).toBe(false);
    });

    it('Send against a run, at every timing: a page is sent or it is deleted, never both', async () => {
      const seen = { sent: 0, deleted: 0 };
      for (let round = 0; round < ROUNDS; round++) {
        const p = await paper(['ID_CARD', 'TAX_CARD']);
        // Every other time all of it, so that nothing is left for the run.
        const again = round % 2 ? p.pages : p.pages.filter((x) => x.kind === 'ID_CARD');
        await noLimit();
        const [ran, sent] = await at(NOW, () => together(lag(round, -120, 40), night, () => send(p, again, p.id)));
        const about = `round ${round}: ${JSON.stringify([ran, sent])}`;
        seen[(await sentOrDeleted(p, again, sent, ran, about)) ? 'sent' : 'deleted'] += 1;
      }
      both(seen);
    });

    /** What a Clear and a run leave: the pages are gone that night, whichever was first. Says whether his Clear removed them. */
    async function clearedAndDeleted(p: Paper, cleared: Awaited<ReturnType<typeof clear>>, ran: Result, about: string) {
      expect(cleared, about).toMatchObject({ ok: true });
      const rows = await prisma.auditLog.count({ where: { entityType: 'CustomerEdit', entityId: p.id, reason: CLEARED } });
      expect(rows, about).toBe(1);
      expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: p.customerId }), about).toEqual([]);
      const byHim = (await ledgerOf(p.pages)).some((r) => r.reason === CLEARED_PAGE);
      await deletedForGood(p.pages, about, byHim ? CLEARED_PAGE : REASON);
      const count = p.pages.length;
      expect(ran, about).toMatchObject({ released: byHim ? 0 : count, deleted: count, ...quiet });
      return byHim;
    }

    it.each([
      ['he clears it first: the record says that he removed the pages, and the run deletes them', true],
      ['the run is first: he waits for it, and his Clear finds no page left', false],
    ])('%s', async (_what, hisFirst) => {
      const p = await paper(['ID_CARD', 'TAX_CARD']);
      const done = await at(NOW, () =>
        whileCustomerIsLocked<unknown>(p.customerId, async (waiting) => {
          const first = hisFirst ? clear(p.id) : night();
          await waiting(1);
          const second = hisFirst ? night() : clear(p.id);
          await waiting(2);
          return [first, second];
        })
      );
      const [cleared, ran] = (hisFirst ? done : done.reverse()) as [Awaited<ReturnType<typeof clear>>, Result];
      expect(await clearedAndDeleted(p, cleared, ran, JSON.stringify(done))).toBe(hisFirst);
    });

    it('Clear against a run, at every timing: each page is removed once, by one of the two', async () => {
      const seen = { cleared: 0, deleted: 0 };
      for (let round = 0; round < ROUNDS; round++) {
        const p = await paper(['ID_CARD', 'TAX_CARD']);
        await noLimit();
        const [ran, cleared] = await at(NOW, () => together(lag(round, -80, 40), night, () => clear(p.id)));
        const about = `round ${round}: ${JSON.stringify([ran, cleared])}`;
        seen[(await clearedAndDeleted(p, cleared, ran, about)) ? 'cleared' : 'deleted'] += 1;
      }
      both(seen);
    });

    it('Remove against a run, by him or by the Manager: each page is removed once, by one of the two', async () => {
      const seen = { removed: 0, deleted: 0 };
      for (let round = 0; round < ROUNDS; round++) {
        const p = await paper();
        const [his, other] = [p.pages[0]!, p.pages[1]!];
        await noLimit();
        const [ran, removed] = await at(NOW, () => together(lag(round, -100, 40), night, () => remove(round % 2 ? w.manager : w.salesman, his.id)));
        const about = `round ${round}: ${JSON.stringify([ran, removed])}`;
        if (removed.ok) {
          seen.removed += 1;
          await removedByHim([his], about);
          await deletedForGood([other], about);
        } else {
          seen.deleted += 1;
          expect(['PHOTO_GONE', 'PHOTO_CHANGED', 'NOT_FOUND'], about).toContain(removed.code);
          await deletedForGood(p.pages, about);
        }
        const count = removed.ok ? 1 : 2;
        expect(ran, about).toMatchObject({ released: count, deleted: count, ...quiet });
      }
      both(seen);
    });

    it('its customer is merged after the papers were listed: left alone that night, done the next', async () => {
      const p = await paper();
      const winner = (await customer()).id;
      const [listed] = await gc.returnedPapersDue(prisma, ago(30));
      expect(listed).toEqual({ id: p.id, customerId: p.customerId });
      const merged = await merge(winner, p.customerId);
      expect(merged, JSON.stringify(merged)).toMatchObject({ ok: true });
      // Now it is under another customer's lock, which this does not hold.
      expect(await db.$transaction((tx) => gc.releaseReturnedPaper(tx, listed!, ago(30)))).toBe(0);
      await kept(p.pages);
      expect(await run()).toMatchObject({ released: 2, deleted: 2 });
      await deletedForGood(p.pages);
    });

    it.each(['merged', 'archived'] as const)('its customer is %s during a run, at every timing: both are done, in one night or two', async (what) => {
      for (let round = 0; round < ROUNDS / 2; round++) {
        const p = await paper();
        const winner = what === 'merged' ? (await customer()).id : '';
        await noLimit();
        const [ran, res] = await at(NOW, () =>
          together<Result, { ok: boolean }>(lag(round * 2, -120, 20), night, () =>
            what === 'merged' ? merge(winner, p.customerId) : archive(p.customerId)
          )
        );
        const about = `round ${round}: ${JSON.stringify([ran, res])}`;
        expect(res, about).toMatchObject({ ok: true });
        expect(ran, about).toMatchObject(quiet);
        if (ran.released === 0) {
          await kept(p.pages, about);
          expect(await run(), about).toMatchObject({ released: 2, deleted: 2, ...quiet });
        }
        await deletedForGood(p.pages, about);
      }
    });

    it('two runs at once over many papers: each page is removed once and its file deleted once', async () => {
      const papers: Paper[] = [];
      for (let i = 0; i < 20; i++) papers.push(await paper(undefined, { daysAgo: 31 + (i % 3) }));
      const runs = await at(NOW, () => Promise.all([night(), night()]));
      const pages = papers.flatMap((p) => p.pages);
      expect(runs[0]!.released + runs[1]!.released, JSON.stringify(runs)).toBe(pages.length);
      expect(runs[0]!.deleted + runs[1]!.deleted, JSON.stringify(runs)).toBe(pages.length);
      for (const ran of runs) expect(ran, JSON.stringify(runs)).toMatchObject({ r2Errors: 0, dbErrors: 0 });
      await deletedForGood(pages);
    });

    it('a customer somebody works on for longer than the run waits: left for another night, green, and the others are done', async () => {
      const held = await paper();
      const free = await paper(undefined, { daysAgo: 32 });
      const last = await paper();
      const [ran] = await whileCustomerIsLocked(held.customerId, async () => {
        // Handed back only when the run is over: the customer is held to its end.
        const done = await run();
        return [Promise.resolve(done)];
      });
      expect(ran).toMatchObject({ released: 4, deleted: 4, busy: 1, dbErrors: 0, r2Errors: 0 });
      expect(h.ok).toBe(true);
      expect(h.warn).not.toHaveBeenCalled();
      await kept(held.pages);
      await deletedForGood([...free.pages, ...last.pages]);
      // The short wait was this step's alone: no connection of the pool keeps it.
      const waits = await Promise.all(
        Array.from({ length: 12 }, () => prisma.$queryRaw<Array<{ wait: string }>>`SELECT current_setting('lock_timeout') AS wait, pg_sleep(0.05)::text`)
      );
      expect(new Set(waits.map(([row]) => row!.wait))).toEqual(new Set(['0']));

      expect(await run()).toMatchObject({ released: 2, deleted: 2, busy: 0 });
      await deletedForGood(held.pages);
    });

    it('one page somebody holds for longer than that: the whole paper is left for another night, none of it half removed', async () => {
      const p = await paper();
      const [held] = p.pages as [Page];
      const ran = await holder.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Attachment" WHERE "id" = ${held.id} FOR UPDATE`;
          return run();
        },
        { timeout: 60_000 }
      );
      expect(ran).toMatchObject({ released: 0, deleted: 0, busy: 1, dbErrors: 0 });
      expect(h.ok).toBe(true);
      await kept(p.pages);
      expect(await run()).toMatchObject({ released: 2, deleted: 2, busy: 0 });
      await deletedForGood(p.pages);
    });
  });
});
