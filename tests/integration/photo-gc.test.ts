// @vitest-environment node
/**
 * The nightly photo clean-up on real Postgres (owner decision 2026-12-19): it
 * deletes the files of removed photos for good, so what matters here is what it
 * leaves alone. The real route runs against the real tables, locks and foreign
 * keys; only R2 is a double, which records every command it is sent and holds the
 * files. tests/unit/photo-gc-route.test.ts has the same cases without a database.
 *
 * The clock is faked (Date only) to 1 January 2025 plus 30 days, and the removed
 * photos are dated December 2024, before the application existed: whatever
 * database this runs on, the clean-up can reach only this suite's own rows. The
 * heartbeat is passed through rather than written, so the job's own record on
 * that database is left alone too.
 *
 *   RUN_PHOTO_GC=1 node scripts/qa/run-with-env.mjs vitest run tests/integration/photo-gc.test.ts
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import type { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Prisma, type AttachmentKind, type EditState, type PrismaClient } from '@prisma/client';
import { contextClient, src, withChangeContext } from '@/lib/change-context';
import { loadProductionHosts } from '../../scripts/lib/production-hosts.cjs';
import { purgePurgeSummaries } from '../support/audit';
import { assertNotProductionEnv, buildWorld, tearDownWorld, type World } from '../support/accountability-fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });
const ENABLED = process.env.RUN_PHOTO_GC === '1' && !!process.env.DATABASE_URL;

const h = vi.hoisted(() => ({
  bucket: 'zz-photos-test',
  objects: new Set<string>(),
  commands: [] as Array<{ name: string; bucket: string; key: string }>,
  fail: null as Error | null,
  /** Called while a delete is on its way to R2, inside the photo's transaction. */
  during: null as null | (() => Promise<void>),
  ok: null as boolean | null,
  warn: vi.fn(),
}));
vi.mock('@/lib/r2', () => ({
  r2: () => ({
    send: async (cmd: { constructor: { name: string }; input: { Bucket: string; Key: string } }) => {
      h.commands.push({ name: cmd.constructor.name, bucket: cmd.input.Bucket, key: cmd.input.Key });
      const during = h.during;
      h.during = null;
      await during?.();
      if (h.fail) throw h.fail;
      if (cmd.constructor.name === 'DeleteObjectCommand') h.objects.delete(cmd.input.Key);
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

const DAY = 86_400_000;
const CUTOFF = new Date('2025-01-01T00:00:00.000Z');
const NOW = new Date(CUTOFF.getTime() + 30 * DAY);
const OLD = new Date('2024-12-01T08:00:00.000Z');
const NEWER = new Date('2025-01-15T08:00:00.000Z');

describe.skipIf(!ENABLED)('the nightly photo clean-up on Postgres', () => {
  let prisma: PrismaClient;
  /** A second person, on a connection of his own. */
  let other: PrismaClient;
  let db: PrismaClient;
  let w: World;
  let GET: (req: NextRequest) => Promise<NextResponse>;
  const runId = `photo-gc:${NOW.toISOString()}`;
  const secret = ['zz', 'photo', 'gc', 'suite'].join('-');

  async function run() {
    h.ok = null;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const res = await GET({ headers: new Headers({ authorization: `Bearer ${secret}` }) } as unknown as NextRequest);
      return (await res.json()) as Record<string, unknown>;
    } finally {
      vi.useRealTimers();
    }
  }

  /** One photo row and its file. */
  async function photo(over: Partial<Prisma.AttachmentUncheckedCreateInput> = {}) {
    const kind = (over.kind ?? 'SHOP') as AttachmentKind;
    const row = await db.attachment.create({
      data: {
        kind,
        r2Key: `2024/11/01/${w.salesman}/${kind}/${randomUUID()}.jpg`,
        mimeType: 'image/jpeg',
        bytes: 1000,
        capturedById: w.salesman,
        capturedAt: new Date('2024-11-01T08:00:00.000Z'),
        deletedAt: OLD,
        ...over,
      },
    });
    w.attachments.push(row.id);
    h.objects.add(row.r2Key);
    return row;
  }

  type Row = Awaited<ReturnType<typeof photo>>;
  const rowsLeft = async (rows: Row[]) =>
    (await prisma.attachment.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { id: true } })).map((r) => r.id).sort();
  const ids = (...rows: Row[]) => rows.map((r) => r.id).sort();
  const summaries = () => prisma.purgeSummary.findMany({ where: { runId }, orderBy: { id: 'asc' } });

  /** The photo is untouched: its file, its row, and no command was sent for it. */
  async function kept(...rows: Row[]) {
    for (const r of rows) {
      expect(h.objects.has(r.r2Key), r.r2Key).toBe(true);
      expect(h.commands.map((c) => c.key)).not.toContain(r.r2Key);
    }
    expect(await rowsLeft(rows)).toEqual(ids(...rows));
  }
  async function deletedForGood(...rows: Row[]) {
    for (const r of rows) {
      expect(h.objects.has(r.r2Key), r.r2Key).toBe(false);
      expect(h.commands.filter((c) => c.key === r.r2Key)).toEqual([{ name: 'DeleteObjectCommand', bucket: h.bucket, key: r.r2Key }]);
    }
    expect(await rowsLeft(rows)).toEqual([]);
  }

  /** A new-customer request whose draft names `photos`. */
  async function requestWithDraft(state: EditState, photos: { cr?: string; shop?: string; signboard?: string; extra?: string[] }) {
    const edit = await db.customerEdit.create({
      data: {
        target: 'CUSTOMER',
        process: 'CREATE',
        state,
        submittedById: w.salesman,
        submittedAt: OLD,
        fieldChanges: [],
        attachmentChanges: [],
        customerDraft: { create: { legalName: `ZZ draft ${w.sfx}`, paymentTerms: 'CASH', crPhotoAttachmentId: photos.cr } },
        branchDrafts: {
          create: {
            branchName: 'ZZ draft shop',
            regionId: w.regionA,
            routeId: w.route,
            address: 'ZZ Way 2, synthetic',
            shopPhotoAttachmentId: photos.shop,
            signboardPhotoAttachmentId: photos.signboard,
            extraPhotoAttachmentIds: photos.extra,
          },
        },
      },
    });
    return edit.id;
  }

  beforeAll(async () => {
    assertNotProductionEnv();
    vi.stubEnv('CRON_SECRET', secret);
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('PRODUCTION_DATABASE_HOST', loadProductionHosts()[0]!);
    ({ prisma } = await import('@/lib/db'));
    const { PrismaClient } = await import('@prisma/client');
    other = new PrismaClient();
    ({ GET } = await import('@/app/api/cron/photo-gc/route'));
    w = await buildWorld(prisma, 'photogc');
    db = contextClient(prisma, { actorId: null, source: src.test('photo-gc') }) as unknown as PrismaClient;
    // The safety of the dates above, checked: nothing on this database is that old.
    const strangers = await prisma.attachment.count({ where: { deletedAt: { not: null, lt: CUTOFF } } });
    if (strangers > 0) throw new Error(`ABORT: ${strangers} removed photo(s) here are dated before ${CUTOFF.toISOString()}; the clean-up would delete them`);
  });

  beforeEach(async () => {
    if (!ENABLED) return;
    h.bucket = 'zz-photos-test';
    h.commands = [];
    h.fail = null;
    h.during = null;
    h.warn.mockReset();
    await db.customer.update({ where: { id: w.customer }, data: { crPhotoId: null, deletedAt: null } });
    await db.branch.update({
      where: { id: w.branch },
      data: { shopPhotoId: null, signboardPhotoId: null, deletedAt: null, gpsLat: null, gpsLng: null },
    });
    await db.attachment.deleteMany({ where: { capturedById: w.salesman } });
    h.objects.clear();
    await purgePurgeSummaries(prisma, { where: { runId } });
  });

  afterAll(async () => {
    if (!prisma) return;
    vi.unstubAllEnvs();
    await purgePurgeSummaries(prisma, { where: { runId } });
    if (w) await tearDownWorld(prisma, w);
    await other?.$disconnect();
    await prisma.$disconnect();
  });

  it('deletes the file and the row of a photo removed more than 30 days ago, with its summary and its history', async () => {
    const gone = await photo();
    expect(await run()).toMatchObject({ deleted: 1, r2Errors: 0, dbErrors: 0, scanned: 1, behind: false });
    await deletedForGood(gone);
    expect(h.ok).toBe(true);
    const [s, ...more] = await summaries();
    expect(more).toEqual([]);
    expect(s).toMatchObject({ rule: 'photo-detached-30d', job: 'photo-gc', tableName: 'Attachment', action: 'DELETE', rows: 1, source: src.cron('photo-gc') });
    const tomb = await prisma.attachmentHistory.findFirst({ where: { attachmentId: gone.id }, orderBy: { id: 'desc' } });
    expect(tomb).toMatchObject({ changeKind: 'DELETE', source: src.cron('photo-gc'), kind: 'SHOP' });
  });

  it('leaves a live photo and one removed less than 30 days ago', async () => {
    const live = await photo({ deletedAt: null });
    const newer = await photo({ deletedAt: NEWER });
    const edge = await photo({ deletedAt: CUTOFF });
    expect(await run()).toMatchObject({ deleted: 0, scanned: 0 });
    await kept(live, newer, edge);
    expect(h.commands).toEqual([]);
  });

  it('leaves a photo put back while the run was under way', async () => {
    const first = await photo({ deletedAt: new Date(OLD.getTime() - DAY) });
    const second = await photo();
    // The list is read; while the first file is being deleted, a colleague puts the second photo back.
    h.during = async () => {
      await other.attachment.update({ where: { id: second.id }, data: { deletedAt: null } });
    };
    expect(await run()).toMatchObject({ deleted: 1, alreadyGone: 1, scanned: 2 });
    await deletedForGood(first);
    await kept(second);
    expect(h.ok).toBe(true);
  });

  it('leaves a photo put back and removed again while the run was under way: its 30 days start again', async () => {
    const first = await photo({ deletedAt: new Date(OLD.getTime() - DAY) });
    const second = await photo();
    h.during = async () => {
      await other.attachment.update({ where: { id: second.id }, data: { deletedAt: NEWER } });
    };
    expect(await run()).toMatchObject({ deleted: 1, alreadyGone: 1, dbErrors: 0, scanned: 2 });
    await deletedForGood(first);
    await kept(second);
  });

  // Asked of the one check, not of a whole run: a run whose clock is ahead would
  // reach every removed photo on this database, not only this suite's.
  it('counts the 30 days on the database’s own clock as well: a server whose clock runs ahead deletes nothing early', async () => {
    const { lockRemovedPhoto } = await import('@/lib/photo-gc');
    const removed = (daysAgo: number) => photo({ deletedAt: new Date(Date.now() - daysAgo * DAY) });
    const recent = await removed(29);
    const due = await removed(31);
    const cutoff40DaysAhead = new Date(Date.now() + 40 * DAY - 30 * DAY);
    const states = await prisma.$transaction(async (tx) => [
      (await lockRemovedPhoto(tx, recent.id, cutoff40DaysAhead)).state,
      (await lockRemovedPhoto(tx, due.id, cutoff40DaysAhead)).state,
    ]);
    expect(states).toEqual(['gone', 'locked']);
  });

  it('leaves a photo a live customer or branch still shows, names the slot, and goes on', async () => {
    const cr = await photo({ kind: 'CR' });
    const shop = await photo();
    const signboard = await photo({ kind: 'SIGNBOARD' });
    const free = await photo();
    await db.customer.update({ where: { id: w.customer }, data: { crPhotoId: cr.id } });
    await db.branch.update({ where: { id: w.branch }, data: { shopPhotoId: shop.id, signboardPhotoId: signboard.id } });
    expect(await run()).toMatchObject({ deleted: 1, stillUsed: 3, scanned: 4, r2Errors: 0, dbErrors: 0 });
    await kept(cr, shop, signboard);
    await deletedForGood(free);
    expect(await prisma.customer.findUnique({ where: { id: w.customer }, select: { crPhotoId: true } })).toEqual({ crPhotoId: cr.id });
    expect(await prisma.branch.findUnique({ where: { id: w.branch }, select: { shopPhotoId: true, signboardPhotoId: true } })).toEqual({
      shopPhotoId: shop.id,
      signboardPhotoId: signboard.id,
    });
    expect(h.warn.mock.calls.filter((c) => c[1] === 'gc.photo_still_used').map((c) => c[0])).toEqual(
      expect.arrayContaining([
        { id: cr.id, slots: ['customer.cr'] },
        { id: shop.id, slots: ['branch.shop'] },
        { id: signboard.id, slots: ['branch.signboard'] },
      ])
    );
  });

  // Owner rule 2026-12-19: every removed photo. A draft names its photos by id, but a
  // removed one is lost to it already, and a request that is never sent again would keep
  // its photo for ever (a second check, the same day).
  it.each(['DRAFT', 'SUBMITTED', 'NEEDS_CORRECTION', 'APPROVED', 'REJECTED'] as const)(
    'the draft of a %s request is no slot: a photo taken off it goes, one still on it stays',
    async (state) => {
      const cr = await photo({ kind: 'CR' });
      const shop = await photo();
      const signboard = await photo({ kind: 'SIGNBOARD' });
      const [gone, stays] = [await photo({ kind: 'FREE' }), await photo({ kind: 'FREE', deletedAt: null })];
      const id = await requestWithDraft(state, { cr: cr.id, shop: shop.id, signboard: signboard.id, extra: [gone.id, stays.id] });
      const draft = () => prisma.customerEdit.findUnique({ where: { id }, include: { customerDraft: true, branchDrafts: true } });
      const asSent = await draft();
      expect(await run()).toMatchObject({ deleted: 4, stillUsed: 0, scanned: 4, dbErrors: 0 });
      await deletedForGood(cr, shop, signboard, gone);
      await kept(stays);
      // The request itself is the record of what was sent, and is not touched.
      expect(await draft()).toEqual(asSent);
    }
  );

  it('an archived customer and shop do not hold a removed photo: it goes, and their slots are cleared', async () => {
    const cr = await photo({ kind: 'CR' });
    const shop = await photo();
    await db.customer.update({ where: { id: w.customer }, data: { crPhotoId: cr.id, deletedAt: OLD } });
    await db.branch.update({ where: { id: w.branch }, data: { shopPhotoId: shop.id, deletedAt: OLD } });
    expect(await run()).toMatchObject({ deleted: 2, stillUsed: 0, dbErrors: 0 });
    await deletedForGood(cr, shop);
    expect(await prisma.customer.findUnique({ where: { id: w.customer }, select: { crPhotoId: true } })).toEqual({ crPhotoId: null });
  });

  // Nothing undoes the first night, and this count is the only look before it. It missed
  // every picture of a shop, because those are stored with the shop (review, 2026-12-19).
  it('the third count of the guide (docs/OPERATIONS.md 5n) names the customers whose last picture goes', async () => {
    const guide = readFileSync('docs/OPERATIONS.md', 'utf8').replace(/\r\n/g, '\n');
    const asked = guide.slice(guide.indexOf('so that the last picture of them goes that night'));
    const sql = asked.slice(asked.indexOf('```sql\n') + 7, asked.indexOf('\n```\n'));
    const { nmwcCode } = await prisma.customer.findUniqueOrThrow({ where: { id: w.customer }, select: { nmwcCode: true } });
    const named = async () =>
      (await prisma.$queryRawUnsafe<Array<{ kind: string; customers: string }>>(sql))
        .filter((r) => r.customers.split(', ').includes(nmwcCode))
        .map((r) => r.kind);
    const [ofCustomer, ofShop] = [{ customerId: w.customer }, { branchId: w.branch }];
    expect(await named()).toEqual([]);
    for (const over of [
      { kind: 'CR', ...ofCustomer },
      { kind: 'SHOP', ...ofShop },
      { kind: 'FREE', ...ofShop },
      // Replaced: there is a newer one.
      { kind: 'SIGNBOARD', ...ofShop },
      { kind: 'SIGNBOARD', ...ofShop, deletedAt: null },
      // Not due yet, on the database's own clock.
      { kind: 'TAX_CARD', ...ofCustomer, deletedAt: new Date(Date.now() - 29 * DAY) },
    ] as const) {
      await photo(over);
    }
    expect((await named()).sort()).toEqual(['CR', 'FREE', 'SHOP']);
    await db.branch.update({ where: { id: w.branch }, data: { deletedAt: OLD } });
    expect(await named()).toEqual(['CR']);
    await db.customer.update({ where: { id: w.customer }, data: { deletedAt: OLD } });
    expect(await named()).toEqual([]);
  });

  // The row goes first, then the file, then the commit (2026-12-19). What the database
  // refuses, it refuses while the file is still there.
  it('an archived shop whose own record breaks a later rule holds the row and the file: the storage is never asked, red, the rule is logged, and once the record is corrected both go', async () => {
    const RULE = 'Branch_gps_in_oman';
    const shop = await photo();
    // The shop as an older row can be: written before the rule, which is set aside and
    // put back in one transaction, so no other session sees it missing (as in sister-shops.test.ts).
    await withChangeContext(prisma, { actorId: null, source: src.test('photo-gc') }, async (tx) => {
      const [c] = await tx.$queryRaw<Array<{ def: string; validated: boolean }>>`
        SELECT pg_get_constraintdef(oid) AS def, convalidated AS validated
          FROM pg_constraint WHERE conname = ${RULE} AND conrelid = '"Branch"'::regclass`;
      if (!c || c.validated) throw new Error(`${RULE} is missing or validated; pick a NOT VALID rule for this proof`);
      await tx.$executeRawUnsafe(`ALTER TABLE "Branch" DROP CONSTRAINT "${RULE}"`);
      await tx.branch.update({ where: { id: w.branch }, data: { shopPhotoId: shop.id, deletedAt: OLD, gpsLat: 30, gpsLng: 58 } });
      await tx.$executeRawUnsafe(`ALTER TABLE "Branch" ADD CONSTRAINT "${RULE}" ${c.def.replace(/\s+NOT VALID$/, '')} NOT VALID`);
    });

    for (const night of [1, 2]) {
      h.warn.mockClear();
      expect(await run(), `night ${night}`).toMatchObject({ deleted: 0, dbErrors: 1, r2Errors: 0, scanned: 1 });
      expect(h.ok).toBe(false);
      await kept(shop);
      expect(h.commands).toEqual([]);
      // What the log says: the photo, the SQLSTATE and the rule, and no value of the shop's record.
      expect(h.warn.mock.calls).toEqual([
        [{ id: shop.id, code: 'P2010', sqlstate: '23514', rule: RULE, err: undefined }, 'gc.row_delete_failed'],
      ]);
    }
    expect(await summaries()).toEqual([]);

    // What a person does (docs/OPERATIONS.md 5n): the archived record is brought in line with the rule.
    await db.branch.update({ where: { id: w.branch }, data: { gpsLat: null, gpsLng: null } });
    expect(await run()).toMatchObject({ deleted: 1, dbErrors: 0 });
    expect(h.ok).toBe(true);
    await deletedForGood(shop);
    expect(await prisma.branch.findUnique({ where: { id: w.branch }, select: { shopPhotoId: true } })).toEqual({ shopPhotoId: null });
  });

  it('the audit log still says whose photo it was: who opened it, and that it was replaced', async () => {
    const { auditCustomersByCode, customerFilterSql, managerAuditScopeSql } = await import('@/lib/audit-scope');
    // The customer of region A, with a photo in every place one can be; and a shop of region B.
    const request = await db.customerEdit.create({
      data: {
        target: 'CUSTOMER', process: 'CREATE', state: 'APPROVED', customerId: w.customer, submittedById: w.salesman,
        submittedAt: OLD, fieldChanges: [], attachmentChanges: [],
      },
    });
    const SFX = w.sfx.toUpperCase();
    const routeB = await db.route.create({ data: { code: `${SFX}RB`, name: `ZZ route B ${w.sfx}`, regionId: w.regionB } });
    w.routes.push(routeB.id);
    const customerB = await db.customer.create({ data: { nmwcCode: `${SFX}-B`, legalName: `ZZ other ${w.sfx}`, paymentTerms: 'CASH' } });
    w.customers.push(customerB.id);
    const branchB = await db.branch.create({
      data: { customerId: customerB.id, branchCode: `${SFX}-B-01`, branchName: 'ZZ other shop', routeId: routeB.id, regionId: w.regionB, address: 'ZZ Way 3, synthetic' },
    });
    w.branches.push(branchB.id);
    const photos = {
      'the CR': await photo({ kind: 'CR', customerId: w.customer }),
      'the shop photo': await photo({ branchId: w.branch }),
      'the extra photo': await photo({ kind: 'FREE', branchExtraId: w.branch }),
      'the request’s photo': await photo({ kind: 'GUARANTEE', editId: request.id }),
      'the other shop’s photo': await photo({ branchId: branchB.id }),
    };
    const ledger = new Map<string, string>();
    for (const [name, p] of Object.entries(photos)) {
      const row = async (action: 'PHOTO_VIEW' | 'SOFT_DELETE', label: string) => {
        const a = await prisma.auditLog.create({ data: { actorId: w.steward, action, entityType: 'Attachment', entityId: p.id, reason: `ZZ ${label}` } });
        ledger.set(a.id, `${name}: ${label}`);
      };
      await row('PHOTO_VIEW', 'opened');
      await row('SOFT_DELETE', 'replaced');
    }
    const shown = async (condition: Prisma.Sql | null) =>
      (
        await prisma.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT a."id" FROM "AuditLog" a WHERE a."id" = ANY(${[...ledger.keys()]}::text[]) AND ${condition}`
        )
      )
        .map((r) => ledger.get(r.id))
        .sort();
    /** The three answers, asked as app/(app)/audit/page.tsx asks them. */
    const answers = async () => ({
      steward: await shown(await customerFilterSql(prisma, await auditCustomersByCode(prisma, `${SFX}-C`))),
      managerA: await shown(managerAuditScopeSql({ regionIds: [w.regionA], userIds: [] })),
      managerB: await shown(managerAuditScopeSql({ regionIds: [w.regionB], userIds: [] })),
    });
    const expected = {
      steward: ['the CR: opened', 'the extra photo: opened', 'the request’s photo: opened', 'the shop photo: opened'],
      managerA: ['the CR: replaced', 'the extra photo: replaced', 'the shop photo: replaced'],
      managerB: ['the other shop’s photo: replaced'],
    };
    expect(await answers()).toEqual(expected);

    expect(await run()).toMatchObject({ deleted: 5, scanned: 5 });
    await deletedForGood(...Object.values(photos));
    expect(await answers()).toEqual(expected);
  });

  it('never touches a seal, whatever names it', async () => {
    const seal = await photo({ r2Key: `seals/v1/${w.sfx}/1.json`, mimeType: 'application/json' });
    const disguised = await photo({ r2Key: `seals/2024/11/01/${w.salesman}/SHOP/${randomUUID()}.jpg` });
    expect(await run()).toMatchObject({ deleted: 0, notPhotoKeys: 2, scanned: 2 });
    await kept(seal, disguised);
    expect(h.commands).toEqual([]);
  });

  it('on production’s bucket this database deletes nothing: the run is skipped, and healthy', async () => {
    h.bucket = 'nmwc-photos';
    const removed = await photo();
    expect(await run()).toEqual({ ran: false, reason: 'not-production', deleted: 0, r2Errors: 0, dbErrors: 0 });
    await kept(removed);
    expect(h.commands).toEqual([]);
    expect(await summaries()).toEqual([]);
    expect(h.ok).toBe(true);
  });

  /** Everything the database holds about one photo, the archived shop that names it included. */
  async function recordOf(p: Row) {
    return {
      row: await prisma.attachment.findUnique({ where: { id: p.id } }),
      history: await prisma.attachmentHistory.findMany({ where: { attachmentId: p.id }, orderBy: { id: 'asc' } }),
      shop: await prisma.branch.findUnique({ where: { id: w.branch } }),
      shopHistory: await prisma.branchHistory.count({ where: { branchId: w.branch } }),
      summaries: await summaries(),
    };
  }
  /** Finished: the file and the row gone, one summary and one DELETE row in the history, whatever the nights before. */
  async function finishedOnce(p: Row) {
    expect(h.objects.has(p.r2Key)).toBe(false);
    const after = await recordOf(p);
    expect(after.row).toBeNull();
    expect(after.history.map((x) => x.changeKind)).toEqual(['CREATE', 'DELETE']);
    expect(after.shop?.shopPhotoId).toBeNull();
    expect(after.summaries.map((s) => s.rows)).toEqual([1]);
  }

  it('an error from the storage: the row, its summary, its history and the slot it cleared are as before; the next night finishes', async () => {
    const removed = await photo();
    await db.branch.update({ where: { id: w.branch }, data: { shopPhotoId: removed.id, deletedAt: OLD } });
    const before = await recordOf(removed);
    h.fail = Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
    expect(await run()).toMatchObject({ deleted: 0, r2Errors: 1, dbErrors: 0, skipped: 1 });
    expect(h.commands).toHaveLength(1);
    expect(h.objects.has(removed.r2Key)).toBe(true);
    expect(await recordOf(removed)).toEqual(before);
    expect(before).toMatchObject({ row: { id: removed.id }, shop: { shopPhotoId: removed.id }, summaries: [] });
    expect(h.ok).toBe(false);

    h.fail = null;
    h.commands = [];
    expect(await run()).toMatchObject({ deleted: 1, r2Errors: 0 });
    await deletedForGood(removed);
    await finishedOnce(removed);
  });

  it('the connection to the database breaks while the file is going: the row is back as it was, the run is red, and the next night finishes', async () => {
    const removed = await photo();
    await db.branch.update({ where: { id: w.branch }, data: { shopPhotoId: removed.id, deletedAt: OLD } });
    const before = await recordOf(removed);
    h.during = async () => {
      // Another session sees nothing of it yet: the row goes only with the commit.
      expect(await other.attachment.count({ where: { id: removed.id } })).toBe(1);
      const ended = await other.$queryRaw<Array<{ ended: boolean }>>`
        SELECT pg_terminate_backend(pid) AS ended FROM pg_locks
         WHERE relation = '"Attachment"'::regclass AND mode = 'RowExclusiveLock' AND pid <> pg_backend_pid()
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
      expect(ended).toEqual([{ ended: true }]);
    };
    expect(await run()).toMatchObject({ deleted: 0, r2Errors: 0, dbErrors: 1 });
    expect(h.ok).toBe(false);
    expect(h.objects.has(removed.r2Key)).toBe(false);
    expect(await recordOf(removed)).toEqual(before);

    // The file is not there any more, which the storage answers as a success.
    expect(await run()).toMatchObject({ deleted: 1, r2Errors: 0, dbErrors: 0 });
    expect(h.ok).toBe(true);
    await finishedOnce(removed);
  });

  it('a photo being put on a customer at that moment is left for another night', async () => {
    const cr = await photo({ kind: 'CR' });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let placed!: () => void;
    const inPlace = new Promise<void>((r) => (placed = r));
    const attach = other.$transaction(
      async (tx) => {
        await tx.customer.update({ where: { id: w.customer }, data: { crPhotoId: cr.id } });
        placed();
        await held; // not committed yet: only its key-share lock on the photo shows
      },
      { timeout: 30_000 }
    );
    await inPlace;
    expect(await run()).toMatchObject({ deleted: 0, busy: 1, scanned: 1 });
    release();
    await attach;
    await kept(cr);
    expect(await run()).toMatchObject({ deleted: 0, stillUsed: 1 });
    await kept(cr);
  });

  it('somebody is working on the archived customer that names a removed photo: no long wait, the others go, the next night finishes', async () => {
    const cr = await photo({ kind: 'CR' });
    const free = await photo();
    await db.customer.update({ where: { id: w.customer }, data: { crPhotoId: cr.id, deletedAt: OLD } });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const holding = new Promise<void>((r) => (locked = r));
    const work = other.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${w.customer} FOR UPDATE`;
        locked();
        await held;
      },
      { timeout: 50_000 }
    );
    await holding;
    const from = performance.now();
    expect(await run()).toMatchObject({ deleted: 1, busy: 1, dbErrors: 0, r2Errors: 0, behind: false });
    const took = performance.now() - from;
    expect(h.ok).toBe(true);
    await kept(cr);
    await deletedForGood(free);
    release();
    await work;
    // It did wait for it, and gave up after its 2 seconds.
    expect(took).toBeGreaterThan(1_900);
    expect(took).toBeLessThan(15_000);

    expect(await run()).toMatchObject({ deleted: 1, busy: 0, dbErrors: 0 });
    await deletedForGood(cr);
    expect(await prisma.customer.findUnique({ where: { id: w.customer }, select: { crPhotoId: true } })).toEqual({ crPhotoId: null });
  });

  it('while its file is being deleted, a photo cannot be put on a customer', async () => {
    const cr = await photo({ kind: 'CR' });
    let attach: Promise<string> | undefined;
    let settled = false;
    h.during = async () => {
      attach = other.customer.update({ where: { id: w.customer }, data: { crPhotoId: cr.id } }).then(
        () => 'attached',
        (e: { code?: string }) => e.code ?? 'failed'
      );
      void attach.then(() => (settled = true));
      await new Promise((r) => setTimeout(r, 500));
      expect(settled).toBe(false); // waiting for the clean-up's row lock
    };
    expect(await run()).toMatchObject({ deleted: 1 });
    await deletedForGood(cr);
    expect(await attach).toBe('P2003'); // the photo is gone: the foreign key refuses it
    expect(await prisma.customer.findUnique({ where: { id: w.customer }, select: { crPhotoId: true } })).toEqual({ crPhotoId: null });
  });

  it('two runs at once: the second leaves the photo the first is deleting, with no wait', async () => {
    const a = await photo({ deletedAt: new Date(OLD.getTime() - DAY) });
    const b = await photo();
    let second: Record<string, unknown> | undefined;
    h.during = async () => {
      second = await run();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);
    };
    const first = await run();
    expect(second).toMatchObject({ deleted: 1, busy: 1, r2Errors: 0, dbErrors: 0 });
    expect(first).toMatchObject({ deleted: 1, alreadyGone: 1, r2Errors: 0, dbErrors: 0 });
    await deletedForGood(a, b);
    expect((await summaries()).map((s) => s.rows)).toEqual([1, 1]);
  });

  it('two runs racing over forty photos delete each file and each row once', async () => {
    const all: Row[] = [];
    for (let i = 0; i < 40; i++) all.push(await photo({ deletedAt: new Date(OLD.getTime() + i * 1000) }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const req = () => ({ headers: new Headers({ authorization: `Bearer ${secret}` }) }) as unknown as NextRequest;
    const answers = await Promise.all([GET(req()), GET(req())]).finally(() => vi.useRealTimers());
    const bodies = (await Promise.all(answers.map((r) => r.json()))) as Array<{ deleted: number; r2Errors: number; dbErrors: number }>;
    expect(bodies.map((b) => [b.r2Errors, b.dbErrors])).toEqual([[0, 0], [0, 0]]);
    expect(bodies[0]!.deleted + bodies[1]!.deleted).toBe(40);
    await deletedForGood(...all);
    expect(await summaries()).toHaveLength(40);
  });
});
