// @vitest-environment node
/**
 * The document-expiry worker (scripts/document-expiry/worker.ts) against a real
 * Postgres: the REAL run() with a real PrismaClient on one connection (as main.ts
 * builds it), the real SQLite cache (adapter.ts openCache on a temporary file),
 * and fakes for the two things that would leave the building: the storage reader
 * and the page reader. Every user, customer, key and date is synthetic.
 *
 *  - Selection: only live, non-test, ACTIVE, unmerged customers are read; drafts
 *    and unclaimed uploads (no customer), closed, suspended, soft-deleted, merged
 *    and test customers are not; for the CR only the page the CR pointer names
 *    (an old CR page is not read); other attachment kinds are never read.
 *  - Each page read has its PHOTO_VIEW audit row BEFORE the storage call, with
 *    AuditLog.source = script:document-expiry:<run id>.
 *  - Preview writes audit rows and no notification. Notify writes DOCUMENT_EXPIRY
 *    rows with the outbox columns empty, and nothing else: every other table is
 *    unchanged, row for row.
 *  - Once per recipient, revision and band: a second run writes nothing (even
 *    with an empty cache: the database keeps the row once); a new band on a
 *    later day writes exactly one more per recipient; a replaced page is a new
 *    revision, read again, and its old cached reading is not used.
 *  - A held page writes no audit row and is not read; a refused picture is read
 *    once; two document sets after a merge are not read at all.
 *  - The notices are written in a Serializable transaction, and a real
 *    serialization failure (P2034) is retried.
 *  - The advisory lock: a run while another session holds it does nothing.
 *  - main.ts's start-up refusal of the database owner login, and (when
 *    NMWC_APP_URL is set) a whole notify run as the least-privilege nmwc_app.
 *  - The e-mail outbox leaves the rows alone: its own drain marks them
 *    SKIPPED_KIND and sends nothing.
 *
 * GATED: RUN_DOCUMENT_EXPIRY=1. Never production. The worker reads EVERY eligible
 * customer of the database, so the suite refuses to start when any customer but
 * its own (prefix ZZDX-) would be read: it is for a throw-away database (CI's
 * db-tests job), not a shared one.
 *
 *   RUN_DOCUMENT_EXPIRY=1 DATABASE_URL=… DIRECT_URL=… [NMWC_APP_URL=…] npx vitest run tests/integration/document-expiry.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient, type Prisma } from '@prisma/client';
import { pointsAtProduction } from '../../scripts/lib/assert-not-production';
import { contextClient, setChangeContext, src } from '@/lib/change-context';
import {
  purgeAuditLog,
  purgeCustomerEdits,
  purgeHistory,
  withAuditMaintenance,
} from '../support/audit';
import {
  openCache,
  ScanFailed,
  ScanRefused,
  type Cache,
} from '../../scripts/document-expiry/adapter';
import { crComparison, slots, type Reading, type Slot } from '../../scripts/document-expiry/policy';
import { run, takeRunLock, type Stats } from '../../scripts/document-expiry/worker';
import { oneConnection, refuseOwnerLogin } from '../../scripts/document-expiry/main';
import type { MailTransport, OutgoingMail, SendResult } from '@/lib/email/transport';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const ENABLED = process.env.RUN_DOCUMENT_EXPIRY === '1' && !!process.env.DATABASE_URL;
const APP_URL = process.env.NMWC_APP_URL ?? '';

const tag = randomUUID().slice(0, 8);
const P = `ZZDX-${tag}`;
const DAY = 86_400_000;
/** The worker's clock: fixed instants, never the real clock. 10:00 in Oman. */
const NOW0 = new Date('2027-03-01T06:00:00.000Z');
const NOW1 = new Date(NOW0.getTime() + 14 * DAY);
/** The Oman calendar day `n` days after NOW0 (NOW0 is mid-morning there). */
const day = (n: number) =>
  new Date(NOW0.getTime() + 4 * 3_600_000 + n * DAY).toISOString().slice(0, 10);
const reading = (dates: string[]): Reading => ({
  dates,
  wrong: false,
  mismatch: false,
  blank: false,
  recognised: true,
  number: true,
});

class FakeTransport implements MailTransport {
  sent: OutgoingMail[] = [];
  async send(mail: OutgoingMail): Promise<SendResult> {
    this.sent.push(mail);
    return { ok: true };
  }
  close() {}
}

type Behaviour = Reading | 'refuse' | 'fail';

describe.skipIf(!ENABLED)('the document-expiry worker on Postgres', () => {
  let prisma: PrismaClient;
  const DB_URL = process.env.DATABASE_URL ?? '';
  const ids = { actor: `${P}-actor`, r1: `${P}-r1`, r2: `${P}-r2` };
  const USERS = Object.values(ids);
  const customers: Record<string, string> = {};
  const att: Record<string, string> = {};
  const keyOf: Record<string, string> = {};
  const idByKey = new Map<string, string>();
  const editIds: string[] = [];
  const behaviour = new Map<string, Behaviour>();
  let clock = NOW0;
  let dir = '';
  let cache: Cache;
  /** Every storage call: the key, and how many PHOTO_VIEW rows of this run named the page at that moment. */
  let reads: Array<{ key: string; audited: number }> = [];
  let scans: Array<{ key: string; slot: Slot; expected: string | null }> = [];
  let source = '';

  const fx = () => contextClient(prisma, { actorId: null, source: src.test('document-expiry') });

  async function page(
    name: string,
    kind: string,
    customerId: string | null,
    extra: Partial<Prisma.AttachmentUncheckedCreateInput> = {}
  ) {
    const key = `${P}/${name}.jpg`;
    const a = await fx().attachment.create({
      data: {
        kind: kind as never,
        customerId,
        r2Key: key,
        mimeType: 'image/jpeg',
        bytes: 1000,
        capturedById: ids.actor,
        capturedAt: NOW0,
        hash: `${P}-${name}`,
        ...extra,
      },
    });
    att[name] = a.id;
    keyOf[name] = key;
    idByKey.set(key, a.id);
    return a.id;
  }

  async function customer(name: string, data: Partial<Prisma.CustomerUncheckedCreateInput> = {}) {
    const row = {
      nmwcCode: `${P}-${name}`,
      legalName: `${P} ${name}`,
      crNumber: '4 0 9 1 2 3 8',
      ...data,
    };
    // Only the owner, in a maintenance transaction, may flag a test record.
    const c = data.isTest
      ? await withAuditMaintenance(prisma, async (tx) => {
          await setChangeContext(tx, { actorId: null, source: src.test('document-expiry') });
          return tx.customer.create({ data: row });
        })
      : await fx().customer.create({ data: row });
    customers[name] = c.id;
    return c.id;
  }

  async function edit(state: 'DRAFT' | 'APPROVED', customerId: string | null) {
    const e = await prisma.customerEdit.create({
      data: {
        target: 'CUSTOMER',
        customerId,
        state,
        submittedById: ids.actor,
        fieldChanges: [],
        attachmentChanges: [],
      },
    });
    editIds.push(e.id);
    return e.id;
  }

  const read = async (key: string) => {
    const id = idByKey.get(key);
    const audited = id
      ? await prisma.auditLog.count({ where: { entityId: id, action: 'PHOTO_VIEW', source } })
      : -1;
    reads.push({ key, audited });
    return Buffer.from(key, 'utf8');
  };

  const scan = async (slot: Slot, expected: string | null, bytes: Buffer) => {
    const key = bytes.toString('utf8');
    scans.push({ key, slot, expected });
    const b = behaviour.get(key);
    if (b === 'refuse') throw new ScanRefused();
    if (b === 'fail' || !b) throw new ScanFailed('READER_FAILED');
    return b;
  };

  /** One run as main.ts makes it: its own client on one connection, closed after. */
  async function runOnce(opts: {
    send: boolean;
    runId: string;
    url?: string;
    cacheFor?: Cache;
    wrap?: (db: PrismaClient) => PrismaClient;
  }): Promise<Stats> {
    reads = [];
    scans = [];
    source = src.script('document-expiry', opts.runId);
    const db = new PrismaClient({ datasourceUrl: oneConnection(opts.url ?? DB_URL) });
    try {
      return await run(
        {
          actorId: ids.actor,
          recipients: [ids.r1, ids.r2],
          send: opts.send,
          limit: 100,
          cap: 100,
          namespace: 'integration',
          readerVersion: 'integration-reader-1',
          maxMinutes: 40,
          runId: opts.runId,
        },
        opts.cacheFor ?? cache,
        { db: opts.wrap ? opts.wrap(db) : db, read, scan, now: () => clock }
      );
    } finally {
      await db.$disconnect();
    }
  }

  const auditsOf = (runId: string) =>
    prisma.auditLog.findMany({
      where: { action: 'PHOTO_VIEW', source: src.script('document-expiry', runId) },
      select: {
        actorId: true,
        entityType: true,
        entityId: true,
        reason: true,
        ip: true,
        userAgent: true,
        after: true,
      },
    });
  const notices = () =>
    prisma.notification.findMany({
      where: { userId: { in: USERS } },
      orderBy: { createdAt: 'asc' },
    });

  /** Content hash of every table but the two the worker may add to, plus those two's other rows. */
  async function snapshot() {
    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind = 'r'
        AND c.relname NOT IN ('AuditLog', 'Notification', '_prisma_migrations')
      ORDER BY 1`;
    const out: Record<string, string> = {};
    for (const { name } of tables) {
      const q = `SELECT count(*)::text || ':' || md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '')) AS h FROM "${name.replace(/"/g, '""')}" t`;
      out[name] = (await prisma.$queryRawUnsafe<Array<{ h: string }>>(q))[0]!.h;
    }
    out['Notification (other kinds)'] = (
      await prisma.$queryRaw<Array<{ h: string }>>`
        SELECT count(*)::text || ':' || md5(coalesce(string_agg(t::text, E'\n' ORDER BY t::text), '')) AS h
        FROM "Notification" t WHERE t.kind::text <> 'DOCUMENT_EXPIRY'`
    )[0]!.h;
    out['AuditLog (other rows)'] = (
      await prisma.$queryRaw<Array<{ h: string }>>`
        SELECT count(*)::text || ':' || md5(coalesce(string_agg(t::text, E'\n' ORDER BY t::text), '')) AS h
        FROM "AuditLog" t WHERE NOT (t.action::text = 'PHOTO_VIEW' AND t."actorId" = ${ids.actor})`
    )[0]!.h;
    return out;
  }

  beforeAll(async () => {
    for (const v of ['DATABASE_URL', 'DIRECT_URL', 'NMWC_APP_URL']) {
      if (pointsAtProduction(process.env[v] ?? ''))
        throw new Error(`ABORT: ${v} points at production`);
    }
    ({ prisma } = await import('@/lib/db'));
    // The worker cannot be scoped to the suite's rows: refuse a database where it would read anyone else's.
    const foreign = await prisma.customer.count({
      where: {
        deletedAt: null,
        mergedIntoId: null,
        isTest: false,
        status: 'ACTIVE',
        NOT: { nmwcCode: { startsWith: P } },
        OR: [
          { crPhotoId: { not: null } },
          { attachments: { some: { deletedAt: null, kind: { in: [...slots] } } } },
        ],
      },
    });
    if (foreign !== 0)
      throw new Error(
        `ABORT: ${foreign} customer(s) not made by this suite would be read; use a throw-away database`
      );

    for (const id of USERS) {
      await fx().user.create({
        data: { id, username: id, passwordHash: 'x', fullName: `ZZ ${id}`, role: 'STEWARD' },
      });
    }

    // A: the customer whose documents are read. CR pointer to the new CR page; an
    // old CR page still live; a VAT page; three kinds that are never read.
    const A = await customer('A');
    const crNew = await page('crNew', 'CR', A);
    await page('crOld', 'CR', A);
    await page('vat1', 'VAT_CERT', A);
    await page('shop', 'SHOP', A);
    await page('guarantee', 'GUARANTEE', A);
    await page('form', 'CREDIT_FORM', A);
    await fx().customer.update({ where: { id: A }, data: { crPhotoId: crNew } });
    behaviour.set(keyOf.crNew!, reading([day(400)]));
    behaviour.set(keyOf.vat1!, reading([day(19)]));

    // Customers that must not be read, each with a CR pointer and a VAT page.
    const excluded: Array<[string, Partial<Prisma.CustomerUncheckedCreateInput>]> = [
      ['test', { isTest: true }],
      ['closed', { status: 'CLOSED' }],
      ['suspended', { status: 'SUSPENDED' }],
      ['deleted', { deletedAt: NOW0 }],
      ['merged', { mergedIntoId: A }],
    ];
    for (const [name, data] of excluded) {
      const id = await customer(name, data);
      const cr = await page(`${name}-cr`, 'CR', id);
      await page(`${name}-vat`, 'VAT_CERT', id);
      await fx().customer.update({ where: { id }, data: { crPhotoId: cr } });
      behaviour.set(keyOf[`${name}-cr`]!, reading([day(10)]));
      behaviour.set(keyOf[`${name}-vat`]!, reading([day(10)]));
    }
    // A draft's upload and an unclaimed upload: no customer yet.
    await page('draft', 'VAT_CERT', null, { editId: await edit('DRAFT', null) });
    await page('unclaimed', 'TAX_CARD', null);
    behaviour.set(keyOf.draft!, reading([day(10)]));
    behaviour.set(keyOf.unclaimed!, reading([day(10)]));
    // A customer with only kinds that are never read.
    const U = await customer('U');
    await page('u-shop', 'SHOP', U);

    // R: the reader refuses its tax card picture (permanent).
    const R = await customer('R');
    await page('tax', 'TAX_CARD', R);
    behaviour.set(keyOf.tax!, 'refuse');
    // H: the reader fails on its membership page (temporary: held).
    const H = await customer('H');
    await page('member', 'MEMBERSHIP_CERT', H);
    behaviour.set(keyOf.member!, 'fail');
    // S: two ID card sets from two requests (what a duplicate merge leaves).
    const S = await customer('S');
    await page('id-a', 'ID_CARD', S, { editId: await edit('APPROVED', S) });
    await page('id-b', 'ID_CARD', S, { editId: await edit('APPROVED', S) });
    behaviour.set(keyOf['id-a']!, reading([day(10)]));
    behaviour.set(keyOf['id-b']!, reading([day(10)]));

    dir = mkdtempSync(path.join(tmpdir(), 'nmwc-expiry-it-'));
    cache = openCache(path.join(dir, 'state.sqlite'), () => clock);
  });

  afterAll(async () => {
    try {
      cache?.close();
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
    if (!prisma) return;
    const customerIds = Object.values(customers);
    const attachmentIds = Object.values(att);
    await prisma.notification.deleteMany({ where: { userId: { in: USERS } } });
    await purgeAuditLog(prisma, { where: { actorId: { in: USERS } } });
    await prisma.customer.updateMany({
      where: { id: { in: customerIds } },
      data: { crPhotoId: null, mergedIntoId: null },
    });
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
    if (editIds.length) await purgeCustomerEdits(prisma, { where: { id: { in: editIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await prisma.user.deleteMany({ where: { id: { in: USERS } } });
    await purgeHistory(prisma, { customerIds, userIds: USERS, attachmentIds, editIds });
  });

  it('preview: reads only the pages it may, each after its PHOTO_VIEW row, and writes no notice', async () => {
    const runId = `${tag}-preview`;
    const preview = openCache(':memory:', () => clock);
    let stats: Stats;
    try {
      stats = await runOnce({ send: false, runId, cacheFor: preview });
    } finally {
      preview.close();
    }
    const readNames = ['crNew', 'vat1', 'tax', 'member'];
    expect(reads.map((r) => r.key).sort()).toEqual(readNames.map((n) => keyOf[n]!).sort());
    // The audit row of this run existed, once, before each storage call.
    expect(reads.every((r) => r.audited === 1)).toBe(true);
    const audits = await auditsOf(runId);
    expect(audits.map((a) => a.entityId).sort()).toEqual(readNames.map((n) => att[n]!).sort());
    for (const a of audits) {
      expect(a).toMatchObject({
        actorId: ids.actor,
        entityType: 'Attachment',
        reason: 'system: document expiry OCR',
        ip: null,
        userAgent: null,
      });
    }
    expect(audits.find((a) => a.entityId === att.vat1)!.after).toEqual({
      kind: 'VAT_CERT',
      customerId: customers.A,
      branchId: null,
      branchExtraId: null,
      editId: null,
    });
    // Nothing of the excluded customers, the old CR page, the other kinds, drafts or the two sets.
    const never = Object.keys(keyOf).filter((n) => !readNames.includes(n));
    expect(never.length).toBeGreaterThan(10);
    expect(reads.filter((r) => never.some((n) => keyOf[n] === r.key))).toEqual([]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'PHOTO_VIEW', entityId: { in: never.map((n) => att[n]!) } },
      })
    ).toBe(0);
    // The CR comparison value reaches the CR and VAT readings.
    const expected = crComparison('4 0 9 1 2 3 8');
    expect(expected).toMatch(/^[0-9]+$/);
    expect(scans.find((s) => s.key === keyOf.vat1)!.expected).toBe(expected);
    expect(scans.find((s) => s.key === keyOf.crNew)!.expected).toBe(expected);
    expect(await prisma.notification.count({ where: { userId: { in: USERS } } })).toBe(0);
    expect(stats!).toMatchObject({
      busy: false,
      customers: 4,
      scans: 4,
      failed: 1,
      refused: 2,
      candidates: 3,
      inserted: 0,
    });
  });

  it('notify: one DOCUMENT_EXPIRY row per recipient and notice, outbox columns empty, and nothing else changes', async () => {
    const before = await snapshot();
    const runId = `${tag}-notify`;
    const stats = await runOnce({ send: true, runId });
    expect(stats).toMatchObject({
      busy: false,
      scans: 4,
      failed: 1,
      refused: 2,
      candidates: 3,
      inserted: 6,
    });
    expect(reads.every((r) => r.audited === 1)).toBe(true);
    const audits = await auditsOf(runId);
    expect(audits).toHaveLength(4);
    expect(audits.every((a) => a.actorId === ids.actor)).toBe(true);

    const rows = await notices();
    expect(rows).toHaveLength(6);
    for (const n of rows) {
      expect(n.kind).toBe('DOCUMENT_EXPIRY');
      expect(n.emailedAt).toBeNull();
      expect(n.emailStatus).toBeNull();
      expect(n.emailAttempts).toBe(0);
      expect(n.editId).toBeNull();
      expect(n.readAt).toBeNull();
      expect(n.id).toMatch(/^expiry_[0-9a-f]{64}$/);
    }
    for (const user of [ids.r1, ids.r2]) {
      const mine = rows.filter((n) => n.userId === user);
      expect(mine.map((n) => n.title).sort()).toEqual(
        ['Owner ID · review', 'Tax card · review', 'VAT certificate · due within 30 days'].sort()
      );
    }
    const vat = rows.find((n) => n.title.startsWith('VAT'))!;
    expect(vat.customerId).toBe(customers.A);
    expect(vat.body).toBe(`${P}-A · OCR date ${day(19)} · Verify the current original.`);
    expect(rows.find((n) => n.title.startsWith('Tax'))!.body).toContain(
      'picture cannot be read by the checker'
    );
    expect(rows.find((n) => n.title.startsWith('Owner'))!.body).toContain(
      'more than one set of this document is on file'
    );

    // Only PHOTO_VIEW rows of the actor and DOCUMENT_EXPIRY rows were added: every other table is as it was.
    expect(await snapshot()).toEqual(before);
  });

  it('a second run writes nothing: the held page is skipped without an audit row, the refused picture is not read again', async () => {
    const runId = `${tag}-again`;
    const stats = await runOnce({ send: true, runId });
    expect(stats).toMatchObject({ scans: 0, held: 1, cached: 3, failed: 0, inserted: 0 });
    expect(reads).toEqual([]);
    expect(scans).toEqual([]);
    expect(await auditsOf(runId)).toEqual([]);
    expect(await prisma.notification.count({ where: { userId: { in: USERS } } })).toBe(6);

    // Even with an empty cache the database keeps each row once.
    const empty = openCache(':memory:', () => clock);
    try {
      const fresh = await runOnce({ send: true, runId: `${tag}-fresh`, cacheFor: empty });
      expect(fresh).toMatchObject({ candidates: 3, inserted: 0 });
    } finally {
      empty.close();
    }
    expect(await prisma.notification.count({ where: { userId: { in: USERS } } })).toBe(6);
  });

  it('a new band on a later day writes exactly one more row per recipient; the held page is read again after its hold', async () => {
    clock = NOW1;
    const runId = `${tag}-later`;
    const stats = await runOnce({ send: true, runId });
    expect(stats).toMatchObject({ inserted: 2, failed: 1, held: 0 });
    // The held page's hold (6 h) has passed: it is read again, after its audit row.
    expect(reads.map((r) => r.key)).toEqual([keyOf.member]);
    expect(reads[0]!.audited).toBe(1);
    const rows = await notices();
    expect(rows).toHaveLength(8);
    for (const user of [ids.r1, ids.r2]) {
      const late = rows.filter(
        (n) => n.userId === user && n.title === 'VAT certificate · due within 7 days'
      );
      expect(late).toHaveLength(1);
    }
  });

  it('a replaced page is a new revision: read again, and its old cached reading is not used', async () => {
    await fx().attachment.update({ where: { id: att.vat1! }, data: { deletedAt: NOW1 } });
    await page('vat2', 'VAT_CERT', customers.A!);
    behaviour.set(keyOf.vat2!, reading([day(14 + 40)]));
    const runId = `${tag}-replaced`;
    const stats = await runOnce({ send: true, runId });
    expect(stats).toMatchObject({ scans: 1, inserted: 2, failed: 0, held: 1 });
    expect(reads.map((r) => r.key)).toEqual([keyOf.vat2]);
    expect((await auditsOf(runId)).map((a) => a.entityId)).toEqual([att.vat2]);
    const fresh = (await notices()).filter(
      (n) => n.title === 'VAT certificate · due within 60 days'
    );
    expect(fresh).toHaveLength(2);
    expect(fresh.every((n) => n.body.includes(`OCR date ${day(54)}`))).toBe(true);
  });

  it('a run while another session holds the lock does nothing', async () => {
    const holder = new PrismaClient({ datasourceUrl: oneConnection(DB_URL) });
    try {
      expect(await takeRunLock(holder)).toBe(true);
      const before = await prisma.notification.count({ where: { userId: { in: USERS } } });
      const page2 = await page('locked', 'VAT_CERT', customers.A!);
      behaviour.set(keyOf.locked!, reading([day(14 + 2)]));
      const runId = `${tag}-busy`;
      const stats = await runOnce({ send: true, runId });
      expect(stats).toMatchObject({ busy: true, customers: 0, scans: 0, inserted: 0 });
      expect(reads).toEqual([]);
      expect(await auditsOf(runId)).toEqual([]);
      expect(await prisma.notification.count({ where: { userId: { in: USERS } } })).toBe(before);
      // Not part of the later tests.
      await fx().attachment.update({ where: { id: page2 }, data: { deletedAt: NOW1 } });
    } finally {
      await holder.$disconnect();
    }
  });

  it('notices are written in a Serializable transaction, and a real serialization failure is retried', async () => {
    const T = await customer('T');
    await page('t-vat', 'VAT_CERT', T);
    behaviour.set(keyOf['t-vat']!, reading([day(14 + 3)]));
    const seen = { isolation: [] as string[], errors: [] as string[], injected: 0 };
    let inject = true;
    const other = prisma;
    // A second Serializable transaction that reads what the worker's transaction
    // writes (the recipient's notices) and writes what it read (the recipient's
    // user row), committed in between: a write skew Postgres must refuse.
    const conflict = () =>
      other.$transaction(
        async (t2) => {
          await t2.notification.findMany({ where: { userId: ids.r1 }, select: { id: true } });
          await t2.$executeRaw`UPDATE "User" SET "fullName" = "fullName" WHERE id = ${ids.r1}`;
        },
        { isolationLevel: 'Serializable' }
      );
    const wrap = (db: PrismaClient): PrismaClient =>
      new Proxy(db, {
        get(target, prop) {
          if (prop !== '$transaction') {
            const v = Reflect.get(target, prop, target);
            return typeof v === 'function' ? v.bind(target) : v;
          }
          return async (fn: unknown, opts?: { isolationLevel?: string }) => {
            if (typeof fn !== 'function' || opts?.isolationLevel !== 'Serializable')
              return target.$transaction(fn as never, opts as never);
            try {
              return await target.$transaction(async (tx) => {
                const [row] = await tx.$queryRaw<
                  Array<{ transaction_isolation: string }>
                >`SHOW transaction_isolation`;
                seen.isolation.push(row!.transaction_isolation);
                const notification = new Proxy(tx.notification, {
                  get(n, q) {
                    if (q === 'createMany')
                      return async (args: Prisma.NotificationCreateManyArgs) => {
                        if (inject) {
                          inject = false;
                          seen.injected++;
                          await conflict();
                        }
                        return n.createMany(args);
                      };
                    const v = Reflect.get(n, q, n);
                    return typeof v === 'function' ? v.bind(n) : v;
                  },
                });
                const txp = new Proxy(tx, {
                  get(x, q) {
                    if (q === 'notification') return notification;
                    const v = Reflect.get(x, q, x);
                    return typeof v === 'function' ? v.bind(x) : v;
                  },
                });
                return (fn as (t: unknown) => Promise<unknown>)(txp);
              }, opts as never);
            } catch (e) {
              seen.errors.push(String((e as { code?: unknown }).code));
              throw e;
            }
          };
        },
      }) as PrismaClient;

    const stats = await runOnce({ send: true, runId: `${tag}-serial`, wrap });
    expect(seen.injected).toBe(1);
    expect(seen.errors).toEqual(['P2034']);
    expect(seen.isolation.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen.isolation)).toEqual(new Set(['serializable']));
    expect(stats).toMatchObject({ inserted: 2, failed: 0 });
    const rows = (await notices()).filter((n) => n.customerId === T);
    expect(rows.map((n) => n.userId).sort()).toEqual([ids.r1, ids.r2].sort());
  });

  it('main.ts refuses the database owner login at start-up', async () => {
    const owner = new PrismaClient({ datasourceUrl: oneConnection(DB_URL) });
    try {
      await expect(refuseOwnerLogin(owner)).rejects.toThrow(
        /superuser or as the owner of the AuditLog table/
      );
    } finally {
      await owner.$disconnect();
    }
    if (!APP_URL) return;
    const app = new PrismaClient({ datasourceUrl: oneConnection(APP_URL) });
    try {
      await expect(refuseOwnerLogin(app)).resolves.toBeUndefined();
    } finally {
      await app.$disconnect();
    }
  });

  it.skipIf(!APP_URL)('a whole notify run as the least-privilege role nmwc_app', async () => {
    const probe = new PrismaClient({ datasourceUrl: APP_URL });
    try {
      const [{ me }] = await probe.$queryRawUnsafe<Array<{ me: string }>>(
        'SELECT current_user AS me'
      );
      expect(me).toBe('nmwc_app');
    } finally {
      await probe.$disconnect();
    }
    const W = await customer('W');
    await page('w-vat', 'VAT_CERT', W);
    behaviour.set(keyOf['w-vat']!, reading([day(14 + 10)]));
    const runId = `${tag}-app`;
    const stats = await runOnce({ send: true, runId, url: APP_URL });
    expect(stats).toMatchObject({
      busy: false,
      scans: 1,
      failed: 0,
      changed: 0,
      recipientsChanged: 0,
      inserted: 2,
    });
    expect(reads.map((r) => r.key)).toEqual([keyOf['w-vat']]);
    expect(reads[0]!.audited).toBe(1);
    expect((await auditsOf(runId)).map((a) => a.entityId)).toEqual([att['w-vat']]);
    const rows = (await notices()).filter((n) => n.customerId === W);
    expect(rows).toHaveLength(2);
    expect(
      rows.every(
        (n) => n.title === 'VAT certificate · due within 30 days' && n.emailStatus === null
      )
    ).toBe(true);
  });

  it('the e-mail outbox marks every DOCUMENT_EXPIRY row SKIPPED_KIND and sends nothing', async () => {
    const drain = await import('@/lib/email/drain');
    const { prismaOutboxStore } = await import('@/lib/email/outbox-store');
    const rows = await notices();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((n) => n.kind === 'DOCUMENT_EXPIRY' && n.emailedAt === null)).toBe(true);
    const t = new FakeTransport();
    const r = await drain.runEmailDrain({
      store: prismaOutboxStore(prisma, { userIds: [ids.r1, ids.r2] }),
      transport: t,
      config: { linkOrigin: 'https://crm.example.test', redirectTo: null, subjectPrefix: '' },
    });
    expect(t.sent).toEqual([]);
    expect(r).toMatchObject({ sent: 0, claimed: 0 });
    expect(r.skippedBy).toEqual({ SKIPPED_KIND: rows.length });
    const after = await notices();
    expect(after.every((n) => n.emailStatus === 'SKIPPED_KIND' && n.emailedAt !== null)).toBe(true);
  });
});
