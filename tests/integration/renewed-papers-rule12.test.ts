// @vitest-environment node
/**
 * Owner rule 12 (2026-12-19) on Postgres: a credit paper that was sent back stays on
 * its sender's list, with its pages, until that very paper is sent again or he clears
 * it; and the lists of every other request are what they were (lib/returned-work.ts).
 *
 *   - Many made-up requests, of every kind and state and with every odd value, of
 *     several people. With no paper among them, every list and count is that of the
 *     query production ran before renewed papers (kept below, word for word). With
 *     papers added, the others keep their places, and the papers are those a plain
 *     reading of the rule gives.
 *   - Many steps through the real services, each one kept by hand as the rule says it:
 *     what waits, for which papers, which pages stay and which go, what the ledger
 *     says, what is on file. And once every paper is sent again, nothing waits.
 *   - The same man in two tabs at the same moment: Send against Clear, and two sends
 *     that answer two requests.
 *
 * Every draw comes from a seed, which a failure names, so it can be run again.
 *
 *   RUN_RENEWED_PAPERS=1 node scripts/qa/run-with-env.mjs vitest run tests/integration/renewed-papers-rule12.test.ts
 *
 * Synthetic rows only (the accountability world), removed again, history included.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Prisma, type CustomerEdit, type PrismaClient, type Role } from '@prisma/client';
import {
  assertNotProductionEnv,
  buildWorld,
  tearDownWorld,
  type World,
} from '../support/accountability-fixture';
import { freshDecisionToken } from '../support/decision-token';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 240_000 });
const ENABLED = process.env.RUN_RENEWED_PAPERS === '1' && !!process.env.DATABASE_URL;
/** How many times each race is run, every time with another head start. */
const ROUNDS = 24;

// Who is signed in, per call and not per file: the races need two calls at once.
const signedIn = new AsyncLocalStorage<{ id: string; role: string; username: string }>();
vi.mock('@/lib/auth', () => ({
  auth: async () => {
    const user = signedIn.getStore();
    return user ? { user } : null;
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

/** The four papers, in the order they are named in. */
const LABEL = {
  ID_CARD: "Owner's ID card",
  MEMBERSHIP_CERT: 'Membership certificate',
  VAT_CERT: 'VAT registration certificate',
  TAX_CARD: 'Tax card',
} as const;
type Kind = keyof typeof LABEL;
const KINDS = Object.keys(LABEL) as Kind[];
const inOrder = (kinds: Iterable<Kind>) => {
  const given = new Set(kinds);
  return KINDS.filter((kind) => given.has(kind));
};
/** "A", "A and B", "A, B and C". */
const named = (kinds: Iterable<Kind>) =>
  inOrder(kinds)
    .map((kind) => LABEL[kind])
    .join(', ')
    .replace(/, ([^,]*)$/, ' and $1');

/** The same draws for the same seed. */
function dice(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return {
    int,
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[int(list.length)]!,
    /** At least one of them, usually one or two. */
    some: (p = 0.35): Kind[] => {
      const one = KINDS[int(KINDS.length)]!;
      return KINDS.filter((kind) => kind === one || next() < p);
    },
  };
}
type Dice = ReturnType<typeof dice>;

const CLEARED = 'cleared by the salesman: nothing to send again';
/** What a Manager's clear of his own paper writes: no salesman had part in it. */
const CLEARED_BY_SENDER = 'cleared by its sender: nothing to send again';

type Filter = { customerId?: string; updatesOnly?: boolean; take?: number };
/**
 * Production's query as it was before renewed papers (main 142701b,
 * lib/returned-work.ts), word for word. It is the measure, so it is not to be
 * brought up to date: what it gives for an ordinary request is today's behaviour.
 */
function whereBefore(userId: string, f: Filter): Prisma.Sql {
  return Prisma.sql`
       e."submittedById" = ${userId}
   AND e."state" = 'NEEDS_CORRECTION'
   ${f.customerId ? Prisma.sql`AND e."customerId" = ${f.customerId}` : Prisma.empty}
   ${
     f.updatesOnly
       ? Prisma.sql`AND e."process" = 'UPDATE' AND e."target" = 'CUSTOMER' AND NOT e."isReactivation"`
       : Prisma.empty
   }
   AND (e."customerId" IS NULL OR c."deletedAt" IS NULL)
   AND NOT EXISTS (
     SELECT 1
       FROM "CustomerEdit" n
      WHERE n."customerId" = e."customerId"
        AND n."submittedById" = e."submittedById"
        AND n."process" = e."process"
        AND n."target" = e."target"
        AND n."isReactivation" = e."isReactivation"
        AND n."branchId" IS NOT DISTINCT FROM e."branchId"
        AND n."state" <> 'DRAFT'
        AND n."submittedAt" > COALESCE(e."reviewedAt", e."submittedAt", e."createdAt"))
   AND NOT EXISTS (
     SELECT 1
       FROM "AuditLog" a
      WHERE a."entityType" = 'CustomerEdit'
        AND a."entityId" = e."id"
        AND a."reason" = ${CLEARED})`;
}
async function idsBefore(db: PrismaClient, userId: string, f: Filter): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
SELECT e."id"
  FROM "CustomerEdit" e
  LEFT JOIN "Customer" c ON c."id" = e."customerId"
 WHERE ${whereBefore(userId, f)}
 ORDER BY e."reviewedAt" DESC NULLS LAST, e."id"
 ${f.take ? Prisma.sql`LIMIT ${f.take}` : Prisma.empty}`;
  return rows.map((r) => r.id);
}
async function countBefore(db: PrismaClient, userId: string): Promise<number> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
SELECT count(*)::int AS "n"
  FROM "CustomerEdit" e
  LEFT JOIN "Customer" c ON c."id" = e."customerId"
 WHERE ${whereBefore(userId, {})}`;
  return row?.n ?? 0;
}

describe.skipIf(!ENABLED)('owner rule 12: what still waits on the sender', () => {
  let prisma: PrismaClient;
  let returned: typeof import('@/lib/returned-work');
  let service: typeof import('@/services/paper-renewals');
  let edits: typeof import('@/services/edits');
  let duplicates: typeof import('@/services/duplicates');
  let w: World;
  let accountant = '';
  let channelId = '';
  let n = 0;

  async function user(
    name: string,
    role: Role,
    over: Partial<Prisma.UserUncheckedCreateInput> = {}
  ): Promise<string> {
    const { id } = await prisma.user.create({
      data: {
        username: `${w.sfx}.${name}`,
        fullName: `ZZ ${name}`,
        role,
        passwordHash: 'x',
        ...over,
      },
      select: { id: true },
    });
    w.users.push(id);
    return id;
  }
  /** A credit customer with its own details complete, and shops on the salesman's route. */
  async function customer(shops = 1, over: Partial<Prisma.CustomerUncheckedCreateInput> = {}) {
    n += 1;
    const code = `${w.sfx.toUpperCase()}-${n}`;
    const { id } = await prisma.customer.create({
      data: {
        nmwcCode: code,
        legalName: `ZZ Paper ${n} ${w.sfx}`,
        paymentTerms: 'CREDIT',
        channelId,
        primaryPhone: '+96890000001',
        primaryPhoneNorm: '+96890000001',
        contactPerson: 'ZZ Contact',
        ...over,
      },
      select: { id: true },
    });
    w.customers.push(id);
    const branches: string[] = [];
    for (let i = 1; i <= shops; i++) {
      const b = await prisma.branch.create({
        data: {
          customerId: id,
          branchCode: `${code}-0${i}`,
          branchName: 'ZZ shop',
          routeId: w.route,
          regionId: w.regionA,
          address: 'ZZ Way, synthetic',
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      w.branches.push(b.id);
      branches.push(b.id);
    }
    return { id, branches };
  }
  /** Photos he took of one paper, on a request or on nothing. */
  async function pages(count: number, kind: Kind, editId: string | null = null): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      n += 1;
      const { id } = await prisma.attachment.create({
        data: {
          kind,
          r2Key: `synthetic/${w.sfx}/rule-${n}.jpg`,
          mimeType: 'image/jpeg',
          bytes: 1,
          capturedById: w.salesman,
          capturedAt: new Date(),
          hash: `${w.sfx}-rule-${n}`,
          editId,
        },
        select: { id: true },
      });
      w.attachments.push(id);
      out.push(id);
    }
    return out;
  }

  /** Run as this user, with the role he has in the database now. */
  async function as<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const me = await prisma.user.findUniqueOrThrow({
      where: { id },
      select: { id: true, role: true, username: true },
    });
    return signedIn.run(me, fn);
  }
  type Send = {
    customerId: string;
    papers: Array<{ kind: Kind; attachmentIds: string[] }>;
    returnedEditId?: string;
  };
  const send = (body: Send) =>
    as(w.salesman, () => service.submitPaperRenewalAction({ submissionId: randomUUID(), ...body }));
  const clear = (editId: string) => as(w.salesman, () => edits.clearReturnedEditAction({ editId }));
  async function decide(id: string, action: 'approve' | 'reject', editId: string) {
    const fd = new FormData();
    fd.set('editId', editId);
    fd.set('decisionToken', await freshDecisionToken(prisma, editId));
    if (action === 'reject') {
      fd.set('reason', 'The photo is not readable');
      fd.set('category', 'photos');
    }
    const res = await as(id, () =>
      action === 'approve' ? edits.approveEditAction(fd) : edits.rejectEditAction(fd)
    );
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
  }
  const livePages = async (where: Prisma.AttachmentWhereInput) =>
    (
      await prisma.attachment.findMany({
        where: { deletedAt: null, ...where },
        select: { id: true },
      })
    )
      .map((a) => a.id)
      .sort();
  /** Each page that is gone has the one row that says so, and no page that is there has one. */
  async function ledgerFits(pageIds: string[]) {
    const [rows, gone] = await Promise.all([
      prisma.auditLog.findMany({
        where: { entityType: 'Attachment', action: 'SOFT_DELETE', entityId: { in: pageIds } },
        select: { entityId: true },
      }),
      prisma.attachment.findMany({
        where: { id: { in: pageIds }, deletedAt: { not: null } },
        select: { id: true },
      }),
    ]);
    expect(rows.map((r) => r.entityId).sort()).toEqual(gone.map((a) => a.id).sort());
  }

  beforeAll(async () => {
    assertNotProductionEnv();
    ({ prisma } = await import('@/lib/db'));
    returned = await import('@/lib/returned-work');
    service = await import('@/services/paper-renewals');
    edits = await import('@/services/edits');
    duplicates = await import('@/services/duplicates');
    w = await buildWorld(prisma, 'twelve');
    const channel = await prisma.channel.findFirst({ where: { isActive: true } });
    if (!channel) throw new Error('No channel seeded.');
    channelId = channel.id;
    // There are no Supervisor accounts: his supervisor is the region's Manager.
    await prisma.user.update({ where: { id: w.salesman }, data: { supervisorId: w.manager } });
    accountant = await user('acc', 'ACCOUNTANT', {
      managedRegions: { connect: { id: w.regionA } },
    });
  });

  afterAll(async () => {
    if (!prisma || !w) return;
    await prisma.notification.deleteMany({ where: { customerId: { in: w.customers } } });
    await tearDownWorld(prisma, w);
    await prisma.$disconnect();
  });

  describe('many made-up requests', () => {
    const START = Date.UTC(2026, 10, 1);
    const hours = (h: number) => new Date(START + h * 3_600_000);

    type Place = {
      people: string[];
      customers: Array<{ id: string; branches: string[] }>;
      open: Set<string>;
    };
    /** What every request has, whatever it is: whose, when, in which state. Whole hours, so that times meet. */
    function anyRequest(roll: Dice, { people, customers, open }: Place) {
      const c = roll.pick(customers);
      const sent = roll.int(240);
      let state = roll.pick([
        'NEEDS_CORRECTION',
        'NEEDS_CORRECTION',
        'NEEDS_CORRECTION',
        'APPROVED',
        'REJECTED',
        'DRAFT',
        'SUBMITTED',
      ] as const);
      // The database lets one request per customer wait.
      if (state === 'SUBMITTED' && (open.has(c.id) || !open.add(c.id))) state = 'APPROVED';
      return {
        id: `zz${randomUUID().replaceAll('-', '')}`,
        process: 'UPDATE' as const,
        target: 'CUSTOMER' as const,
        customerId: c.id as string | null,
        submittedById: roll.pick(people),
        state,
        submittedAt: roll.chance(0.07) ? null : hours(sent),
        reviewedAt:
          state === 'DRAFT' || state === 'SUBMITTED' || roll.chance(0.07)
            ? null
            : hours(sent + roll.int(30)),
        createdAt: hours(roll.int(240)),
        fieldChanges: [] as Prisma.InputJsonValue,
        branches: c.branches,
      };
    }
    type Made = Prisma.CustomerEditCreateManyInput;
    const EVIDENCE = { v: 1, action: 'EVIDENCE', attachmentId: 'zz1', branchStatusChangedAt: null };
    const entry = (kind: string | undefined) => ({
      v: 1,
      action: 'RENEWED_PAPER',
      ...(kind ? { kind } : {}),
      attachmentId: `zz${randomUUID()}`,
    });

    /** An update, a close, a reactivation or a new customer, with whatever its list column can hold. */
    function ordinary(roll: Dice, place: Place): Made {
      const { branches, ...row } = anyRequest(roll, place);
      const attachmentChanges = roll.pick([
        [],
        [],
        [],
        [EVIDENCE],
        [{ ...EVIDENCE, note: 'RENEWED_PAPER' }],
        // Never written by the app, and none of them a paper (lib/renewed-papers-db.ts).
        entry('ID_CARD'),
        JSON.stringify([entry('ID_CARD')]),
        Prisma.JsonNull,
      ]) as Prisma.InputJsonValue;
      const what = roll.pick([
        'update',
        'update',
        'update',
        'close',
        'reactivate',
        'create',
      ] as const);
      if (what === 'create')
        return {
          ...row,
          process: 'CREATE',
          customerId: roll.chance(0.7) ? null : row.customerId,
          attachmentChanges,
        };
      if (what === 'update') return { ...row, attachmentChanges };
      return {
        ...row,
        target: 'BRANCH',
        branchId: roll.pick(branches),
        isReactivation: what === 'reactivate',
        attachmentChanges,
      };
    }
    /** A renewed paper; now and then one no reader can make sense of, or one that is not even an update. */
    function paper(roll: Dice, place: Place): Made {
      const { branches, ...row } = anyRequest(roll, place);
      const kinds: Array<string | undefined> = roll
        .some()
        .flatMap((kind) => (roll.chance(0.3) ? [kind, kind] : [kind]));
      if (roll.chance(0.06)) kinds.push(roll.pick([undefined, 'PASSPORT']));
      const list: unknown[] = kinds.map(entry);
      if (roll.chance(0.05))
        list.unshift(roll.pick<unknown>([EVIDENCE, null, 'RENEWED_PAPER', [entry('VAT_CERT')]]));
      const odd = roll.chance(0.04)
        ? {
            target: 'BRANCH' as const,
            branchId: roll.pick(branches),
            isReactivation: roll.chance(0.5),
          }
        : {};
      return { ...row, ...odd, attachmentChanges: list as Prisma.InputJsonValue };
    }

    /** Rows, and on some of the sent-back ones the mark that he cleared them, or another line of their history. */
    async function store(roll: Dice, rows: Made[], clearedWith: string[] = [CLEARED]) {
      await prisma.customerEdit.createMany({ data: rows });
      const sentBack = rows.filter((r) => r.state === 'NEEDS_CORRECTION');
      await prisma.auditLog.createMany({
        data: sentBack
          .filter(() => roll.chance(0.25))
          .map((r) => ({
            actorId: r.submittedById,
            action: 'UPDATE',
            entityType: 'CustomerEdit',
            entityId: r.id!,
            reason: roll.chance(0.4)
              ? roll.pick(clearedWith)
              : 'resubmitted: answered by a new request',
          })),
      });
    }

    /** The papers an entry list names; whatever is not an entry of a paper names none. */
    const entriesOf = (r: Pick<CustomerEdit, 'attachmentChanges'>) =>
      (Array.isArray(r.attachmentChanges) ? (r.attachmentChanges as unknown[]) : []).filter(
        (x): x is { action: string; kind?: string } =>
          typeof x === 'object' &&
          x !== null &&
          !Array.isArray(x) &&
          (x as { action?: unknown }).action === 'RENEWED_PAPER'
      );
    const isPaper = (r: CustomerEdit) => entriesOf(r).length > 0;
    /** The rule, read plainly: the entries of `e` whose paper no later request of the same man carries. */
    const notSentAgain = (e: CustomerEdit, all: CustomerEdit[]) =>
      entriesOf(e).filter(
        (mine) =>
          !all.some(
            (later) =>
              later.customerId !== null &&
              later.customerId === e.customerId &&
              later.submittedById === e.submittedById &&
              later.process === e.process &&
              later.target === e.target &&
              later.isReactivation === e.isReactivation &&
              later.branchId === e.branchId &&
              later.state !== 'DRAFT' &&
              // Closed by a merge: undecided, its pages taken away, so nothing was sent.
              later.state !== 'REJECTED' &&
              later.submittedAt !== null &&
              later.submittedAt > (e.reviewedAt ?? e.submittedAt ?? e.createdAt) &&
              mine.kind !== undefined &&
              entriesOf(later).some((x) => x.kind === mine.kind)
          )
      );

    /** What the draws reached: papers that wait whole, in part, beside a later paper of another kind, and none of them. */
    const seen = { whole: 0, half: 0, beside: 0, answered: 0 };
    async function compare(seed: number) {
      const roll = dice(seed);
      const people: string[] = [];
      for (const [i, role] of (['SALESMAN', 'SALESMAN', 'MANAGER'] as const).entries())
        people.push(await user(`p${seed}${i}`, role));
      const customers: Place['customers'] = [];
      for (let i = 0; i < 6; i++) customers.push(await customer(1 + (i % 2)));
      const archived = (await customer(1, { deletedAt: new Date() })).id;
      customers.push({ id: archived, branches: [w.branches.at(-1)!] });
      const place: Place = { people, customers, open: new Set() };

      // No paper yet: every list, in every way it is asked for, and every count.
      await store(
        roll,
        Array.from({ length: 260 }, () => ordinary(roll, place))
      );
      const asked: Filter[] = [{}, { updatesOnly: true }].flatMap((f) => [
        f,
        ...customers.map((c) => ({ ...f, customerId: c.id })),
      ]);
      const lists = new Map<string, string[]>();
      for (const userId of people) {
        for (const f of asked) {
          const name = JSON.stringify([seed, userId, f]);
          const was = await idsBefore(prisma, userId, f);
          expect(await returned.openReturnedIds(prisma, userId, f), name).toEqual(was);
          lists.set(name, was);
          for (const take of [1, 4]) {
            expect(await returned.openReturnedIds(prisma, userId, { ...f, take }), name).toEqual(
              await idsBefore(prisma, userId, { ...f, take })
            );
          }
          expect(
            await returned.openReturnedIds(prisma, userId, {
              papersOnly: true,
              customerId: f.customerId,
            })
          ).toEqual([]);
        }
        expect(await returned.countOpenReturned(prisma, userId)).toBe(
          await countBefore(prisma, userId)
        );
      }
      // The rows ask something: some wait, and some that were sent back do not.
      const sentBackRows = await prisma.customerEdit.count({
        where: { submittedById: { in: people }, state: 'NEEDS_CORRECTION' },
      });
      const waitingRows = people.reduce(
        (sum, userId) => sum + lists.get(JSON.stringify([seed, userId, {}]))!.length,
        0
      );
      expect(waitingRows).toBeGreaterThan(20);
      expect(sentBackRows - waitingRows).toBeGreaterThan(20);

      // As many papers among them, of the same people on the same customers, at the same times.
      await store(
        roll,
        Array.from({ length: 260 }, () => paper(roll, place)),
        [CLEARED, CLEARED_BY_SENDER]
      );
      const all = await prisma.customerEdit.findMany({ where: { submittedById: { in: people } } });
      const byId = new Map(all.map((r) => [r.id, r]));
      const clearedIds = new Set(
        (
          await prisma.auditLog.findMany({
            where: {
              entityType: 'CustomerEdit',
              reason: { in: [CLEARED, CLEARED_BY_SENDER] },
              entityId: { in: all.map((r) => r.id) },
            },
          })
        ).map((a) => a.entityId)
      );
      for (const userId of people) {
        for (const f of asked) {
          const name = JSON.stringify([seed, userId, f]);
          const list = await returned.openReturnedIds(prisma, userId, f);
          expect(
            list.filter((id) => !isPaper(byId.get(id)!)),
            name
          ).toEqual(lists.get(name));
          expect(await returned.openReturnedIds(prisma, userId, { ...f, take: 5 }), name).toEqual(
            list.slice(0, 5)
          );
          const times = list.map((id) => byId.get(id)!.reviewedAt?.getTime() ?? -Infinity);
          expect(times, name).toEqual([...times].sort((a, b) => b - a));
          if (f.updatesOnly) continue;

          const papers = await returned.openReturnedIds(prisma, userId, {
            customerId: f.customerId,
            papersOnly: true,
          });
          expect(
            list.filter((id) => isPaper(byId.get(id)!)),
            name
          ).toEqual(papers);
          const waits = new Map(
            all
              .filter(
                (r) =>
                  r.submittedById === userId &&
                  (!f.customerId || r.customerId === f.customerId) &&
                  r.customerId !== archived
              )
              .filter((r) => r.state === 'NEEDS_CORRECTION' && isPaper(r) && !clearedIds.has(r.id))
              .map((r) => [r.id, notSentAgain(r, all)] as const)
              .filter(([, left]) => left.length > 0)
          );
          expect([...papers].sort(), name).toEqual([...waits.keys()].sort());
          // Asked about every request there is, it answers for those, and names their papers.
          const kinds = await returned.papersStillToSend(
            prisma,
            userId,
            f.customerId ? papers : all.map((r) => r.id)
          );
          expect(Object.fromEntries(kinds), name).toEqual(
            Object.fromEntries(
              [...waits].map(([id, left]) => [id, inOrder(left.map((x) => x.kind as Kind))])
            )
          );
          if (f.customerId) continue;
          for (const [id, left] of waits) {
            const e = byId.get(id)!;
            if (left.length < entriesOf(e).length) seen.half += 1;
            else seen.whole += 1;
            // Before the rule, any later paper took it off his list.
            if (
              all.some(
                (l) =>
                  isPaper(l) &&
                  l.submittedById === userId &&
                  l.customerId === e.customerId &&
                  l.state !== 'DRAFT' &&
                  l.submittedAt! > e.reviewedAt!
              )
            ) {
              seen.beside += 1;
            }
          }
          seen.answered += all.filter(
            (r) =>
              r.submittedById === userId &&
              r.customerId !== archived &&
              r.state === 'NEEDS_CORRECTION' &&
              isPaper(r) &&
              !clearedIds.has(r.id) &&
              !waits.has(r.id)
          ).length;
        }
        expect(await returned.countOpenReturned(prisma, userId)).toBe(
          (await returned.openReturnedIds(prisma, userId)).length
        );
      }
    }

    it('the lists of ordinary requests are production’s, and papers wait as the rule says', async () => {
      for (const seed of [11, 12, 13, 14, 15]) await compare(seed);
      for (const [what, count] of Object.entries(seen))
        expect(count, `${what} of ${JSON.stringify(seen)}`).toBeGreaterThan(20);
    });
  });

  describe('what a merge closes was not sent again', () => {
    /** A paper of this customer that the region's Manager sent back, its page still on it. */
    async function sentBackPaper(customerId: string) {
      const page = (await pages(1, 'ID_CARD'))[0]!;
      const res = await send({ customerId, papers: [{ kind: 'ID_CARD', attachmentIds: [page] }] });
      if (!res.ok) throw new Error(JSON.stringify(res));
      await decide(w.manager, 'reject', res.data.editId);
      return { id: res.data.editId, page };
    }
    const list = (customerId: string) =>
      returned.openReturnedIds(prisma, w.salesman, { customerId, papersOnly: true });

    it.each(['on the customer that stays', 'on the one that goes'] as const)(
      'the sent-back paper was %s: it stays on his list, and can be sent',
      async (where) => {
        const [winner, loser] = [await customer(), await customer()];
        const old = await sentBackPaper(where === 'on the one that goes' ? loser.id : winner.id);
        // The same paper again, of the customer that goes: it waits when the merge comes.
        const waits = await send({
          customerId: loser.id,
          papers: [{ kind: 'ID_CARD', attachmentIds: await pages(1, 'ID_CARD') }],
        });
        if (!waits.ok) throw new Error(JSON.stringify(waits));
        // While it waits, a paper of the same customer is on its way; of the other it is not.
        expect(await list(winner.id)).toEqual(where === 'on the one that goes' ? [] : [old.id]);
        expect(await list(loser.id)).toEqual([]);

        const fd = new FormData();
        fd.set('winnerId', winner.id);
        fd.set('loserId', loser.id);
        fd.set('reason', 'Same shop registered twice');
        const merged = await as(w.steward, () => duplicates.mergeCustomersAction(fd));
        expect(merged.ok, JSON.stringify(merged)).toBe(true);
        expect(
          await prisma.customerEdit.findUniqueOrThrow({ where: { id: waits.data.editId } })
        ).toMatchObject({ state: 'REJECTED', customerId: winner.id });

        expect(await list(winner.id)).toEqual([old.id]);
        expect(await returned.papersStillToSend(prisma, w.salesman, [old.id])).toEqual(
          new Map([[old.id, ['ID_CARD']]])
        );
        // Its own page is still there, unless the later one took its place when it was sent.
        const kept = await livePages({ editId: old.id });
        expect(kept).toEqual(where === 'on the one that goes' ? [] : [old.page]);
        const again = await send({
          customerId: winner.id,
          papers: [
            {
              kind: 'ID_CARD',
              attachmentIds: kept.length > 0 ? kept : await pages(1, 'ID_CARD'),
            },
          ],
          returnedEditId: old.id,
        });
        expect(again, JSON.stringify(again)).toMatchObject({ ok: true });
        expect(await list(winner.id)).toEqual([]);
      }
    );
  });

  it('a Manager clears his own: it leaves his list, and the record does not say a salesman did it', async () => {
    const c = await customer();
    const { id: own } = await prisma.customerEdit.create({
      data: {
        process: 'UPDATE',
        target: 'CUSTOMER',
        customerId: c.id,
        state: 'NEEDS_CORRECTION',
        submittedById: w.manager,
        submittedAt: new Date(Date.now() - 120_000),
        reviewedAt: new Date(Date.now() - 60_000),
        fieldChanges: [],
        attachmentChanges: [{ v: 1, action: 'RENEWED_PAPER', kind: 'TAX_CARD', attachmentId: 'zzp1' }],
        paymentTermsAtSubmit: 'CREDIT',
      },
      select: { id: true },
    });
    const list = () => returned.openReturnedIds(prisma, w.manager, { customerId: c.id });
    expect(await list()).toEqual([own]);
    const res = await as(w.manager, () => edits.clearReturnedEditAction({ editId: own }));
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
    expect(await list()).toEqual([]);
    expect(
      await prisma.auditLog.findMany({
        where: { entityType: 'CustomerEdit', entityId: own },
        select: { actorId: true, reason: true },
      })
    ).toEqual([{ actorId: w.manager, reason: CLEARED_BY_SENDER }]);
  });

  describe('many steps through the real services', () => {
    /** One of his requests: its pages by paper, the papers he still has to send of it, and what sending others wrote on it. */
    type Request = { id: string; pages: Map<Kind, string[]>; left: Set<Kind>; said: string[] };

    /** What the walks did; `together`: steps after which two or more requests waited at once. */
    const done = { sent: 0, kept: 0, sentBack: 0, approved: 0, cleared: 0, together: 0 };
    async function walk(seed: number) {
      const roll = dice(seed);
      const c = (await customer()).id;
      // What the rule says, kept by hand: his requests that were sent back, latest first, and the pages on file.
      const back: Request[] = [];
      const onFile = new Map<Kind, string[]>();
      const taken: string[] = [];
      let open: Request | null = null;

      const fits = async (step: string) => {
        const waits = back.filter((r) => r.left.size > 0);
        expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: c }), step).toEqual(
          waits.map((r) => r.id)
        );
        expect(
          Object.fromEntries(
            await returned.papersStillToSend(
              prisma,
              w.salesman,
              back.map((r) => r.id)
            )
          ),
          step
        ).toEqual(Object.fromEntries(waits.map((r) => [r.id, inOrder(r.left)])));
        expect(await returned.countOpenReturned(prisma, w.salesman), step).toBe(
          (await returned.openReturnedIds(prisma, w.salesman)).length
        );
        for (const r of back) {
          // The pages of every paper he still has to send, all of them, and no other.
          expect(await livePages({ editId: r.id }), step).toEqual(
            [...r.left].flatMap((kind) => r.pages.get(kind)!).sort()
          );
          const rows = await prisma.auditLog.findMany({
            where: {
              entityType: 'CustomerEdit',
              entityId: r.id,
              reason: { startsWith: 'resubmitted' },
            },
            orderBy: { at: 'asc' },
          });
          expect(
            rows.map((x) => x.reason),
            step
          ).toEqual(r.said);
        }
        if (open)
          expect(await livePages({ editId: open.id }), step).toEqual(
            [...open.pages.values()].flat().sort()
          );
        expect(await livePages({ customerId: c }), step).toEqual(
          [...onFile.values()].flat().sort()
        );
        await ledgerFits(taken);
      };

      const sendThese = async (kinds: Kind[], from: Request | undefined) => {
        const papers: Array<{ kind: Kind; attachmentIds: string[] }> = [];
        for (const kind of kinds) {
          const kept = from?.left.has(kind)
            ? from.pages.get(kind)!.filter(() => roll.chance(0.6))
            : [];
          const fresh = await pages(kept.length === 0 ? 1 + roll.int(2) : roll.int(2), kind);
          taken.push(...fresh);
          papers.push({ kind, attachmentIds: [...kept, ...fresh] });
        }
        const res = await send({
          customerId: c,
          papers,
          ...(from ? { returnedEditId: from.id } : {}),
        });
        expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
        for (const r of back) {
          const again = kinds.filter((kind) => r.left.delete(kind));
          if (again.length === 0) continue;
          r.said.push(
            r.left.size === 0
              ? 'resubmitted: answered by a new request'
              : `resubmitted in part: ${named(again)} sent again in a new request`
          );
        }
        open = {
          id: res.ok ? res.data.editId : '',
          pages: new Map(papers.map((p) => [p.kind, p.attachmentIds])),
          left: new Set(kinds),
          said: [],
        };
      };
      const sendBack = async (r: Request) => {
        // Sometimes the Accountant's word first: his refusal goes to the Manager, whose own sends it back.
        if (roll.chance(0.3)) {
          await decide(w.manager, 'approve', r.id);
          await decide(accountant, 'reject', r.id);
        }
        await decide(w.manager, 'reject', r.id);
        back.unshift(r);
        open = null;
      };

      for (let i = 1; i <= 16; i++) {
        const current = open as Request | null;
        const waits = back.filter((r) => r.left.size > 0);
        let step = `seed ${seed}, step ${i}: `;
        if (current && roll.chance(0.75)) {
          step += 'sent back';
          await sendBack(current);
          done.sentBack += 1;
        } else if (current) {
          step += 'approved';
          await decide(w.manager, 'approve', current.id);
          await decide(accountant, 'approve', current.id);
          for (const [kind, ids] of current.pages) onFile.set(kind, ids);
          open = null;
          done.approved += 1;
        } else if (waits.length > 0 && roll.chance(0.25)) {
          const gone = roll.pick(waits);
          step += `cleared ${gone.id}`;
          expect(await clear(gone.id)).toMatchObject({ ok: true });
          gone.left.clear();
          done.cleared += 1;
        } else {
          const from = waits.length > 0 && roll.chance(0.6) ? roll.pick(waits) : undefined;
          const kinds = roll.some(0.3);
          step += `sent ${kinds.join()}${from ? ` from ${from.id}` : ''}`;
          await sendThese(kinds, from);
          done.sent += 1;
          if (from) done.kept += 1;
        }
        if (back.filter((r) => r.left.size > 0).length > 1) done.together += 1;
        await fits(step);
      }

      // And the list empties: every paper he still has to send, sent once more.
      const current = open as Request | null;
      if (current) await sendBack(current);
      await fits(`seed ${seed}, before the last`);
      const last = inOrder(back.flatMap((r) => [...r.left]));
      if (last.length > 0)
        await sendThese(
          last,
          back.find((r) => r.left.size > 0)
        );
      await fits(`seed ${seed}, the last`);
      expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: c })).toEqual([]);
      expect(await livePages({ editId: { in: back.map((r) => r.id) } })).toEqual([]);
      // His sends and clears share one limit an hour (lib/rate-limit.ts); so do the deciders'.
      await prisma.rateLimit.deleteMany({
        where: { OR: [w.salesman, w.manager, accountant].map((id) => ({ key: { contains: id } })) },
      });
    }

    it('what waits, what it waits for, which pages stay, and what is said of it', async () => {
      for (let seed = 1; seed <= 8; seed++) await walk(seed);
      for (const [what, count] of Object.entries(done))
        expect(count, `${what} of ${JSON.stringify(done)}`).toBeGreaterThan(8);
    });
  });

  describe('at the same moment', () => {
    /** Start both, the second `lag` ms after the first (before it when negative). */
    const together = <A, B>(
      lag: number,
      a: () => Promise<A>,
      b: () => Promise<B>
    ): Promise<[A, B]> => {
      const after = <T>(ms: number, fn: () => Promise<T>) =>
        new Promise<void>((ok) => setTimeout(ok, ms)).then(fn);
      return Promise.all([after(Math.max(0, -lag), a), after(Math.max(0, lag), b)]);
    };
    /** The rounds' lags, spread over the range, so that the second meets the first at every point of it. */
    const lag = (round: number, from: number, to: number) =>
      from + (((round * 7) % ROUNDS) / ROUNDS) * (to - from);

    /** A request of his that the Manager sent back, as the decision leaves it, with two pages of each paper. */
    async function sentBack(customerId: string, kinds: Kind[], minutesAgo: number) {
      const held = new Map<Kind, string[]>();
      for (const kind of kinds) held.set(kind, await pages(2, kind));
      const { id } = await prisma.customerEdit.create({
        data: {
          process: 'UPDATE',
          target: 'CUSTOMER',
          customerId,
          state: 'NEEDS_CORRECTION',
          submittedById: w.salesman,
          submittedAt: new Date(Date.now() - (minutesAgo + 1) * 60_000),
          reviewedAt: new Date(Date.now() - minutesAgo * 60_000),
          fieldChanges: [],
          attachmentChanges: kinds.flatMap((kind) =>
            held
              .get(kind)!
              .map((attachmentId) => ({ v: 1, action: 'RENEWED_PAPER', kind, attachmentId }))
          ),
          paymentTermsAtSubmit: 'CREDIT',
        },
        select: { id: true },
      });
      await prisma.attachment.updateMany({
        where: { id: { in: [...held.values()].flat() } },
        data: { editId: id },
      });
      return { id, held };
    }
    const clearedRows = (id: string) =>
      prisma.auditLog.count({
        where: { entityType: 'CustomerEdit', entityId: id, reason: CLEARED },
      });

    it('Send with its pages against Clear: they are sent or they are gone, never both, and nothing is left waiting', async () => {
      const seen = { sent: 0, refused: 0, clearedLate: 0 };
      for (let round = 0; round < ROUNDS; round++) {
        const c = (await customer()).id;
        const old = await sentBack(c, ['ID_CARD', 'TAX_CARD'], 5);
        const all = [...old.held.values()].flat();
        // Every other time both papers, so that nothing of it is left to clear.
        const kinds: Kind[] = round % 2 ? ['ID_CARD', 'TAX_CARD'] : ['ID_CARD'];
        const papers = kinds.map((kind) => ({ kind, attachmentIds: old.held.get(kind)! }));
        const [sent, cleared] = await together(
          lag(round, -40, 60),
          () => send({ customerId: c, papers, returnedEditId: old.id }),
          () => clear(old.id)
        );
        const about = `round ${round}: ${JSON.stringify([sent, cleared])}`;
        expect(cleared, about).toMatchObject({ ok: true });
        expect(
          await returned.openReturnedIds(prisma, w.salesman, { customerId: c }),
          about
        ).toEqual([]);
        expect(await livePages({ editId: old.id }), about).toEqual([]);
        if (sent.ok) {
          seen.sent += 1;
          expect(await livePages({ editId: sent.data.editId }), about).toEqual(
            papers.flatMap((p) => p.attachmentIds).sort()
          );
          // Of both papers nothing was left to clear; of one, Clear took the other.
          expect(await clearedRows(old.id), about).toBe(kinds.length === 2 ? 0 : 1);
          if (kinds.length === 1) seen.clearedLate += 1;
        } else {
          seen.refused += 1;
          // Clear was first. Send reads the request and then its pages, so it is told of
          // whichever was gone: both at once, or, with Clear between the two, the pages.
          if (sent.code !== 'EDIT_LOCKED')
            expect(sent, about).toMatchObject({
              code: 'VALIDATION_FAILED',
              fields: {
                'creditDoc.ID_CARD': `${LABEL.ID_CARD}: a page was removed. Take it again.`,
              },
            });
          expect(await prisma.customerEdit.count({ where: { customerId: c } }), about).toBe(1);
          expect(await livePages({ id: { in: all } }), about).toEqual([]);
          expect(await clearedRows(old.id), about).toBe(1);
        }
        await ledgerFits(all);
        if (round % 10 === 9)
          await prisma.rateLimit.deleteMany({ where: { key: { contains: w.salesman } } });
      }
      // Both orders were met, or the rounds prove nothing.
      for (const [what, count] of Object.entries(seen)) expect(count, what).toBeGreaterThan(0);
    });

    it('two sends that answer two requests: one lands, and what the other would have answered waits on with its pages', async () => {
      const landed = new Set<string>();
      for (let round = 0; round < ROUNDS; round++) {
        const c = (await customer()).id;
        const older = await sentBack(c, ['VAT_CERT'], 9);
        const newer = await sentBack(c, ['MEMBERSHIP_CERT'], 5);
        const again = (r: typeof older, kind: Kind) => () =>
          send({
            customerId: c,
            papers: [{ kind, attachmentIds: r.held.get(kind)! }],
            returnedEditId: r.id,
          });
        const answers = await together(
          lag(round, -30, 30),
          again(older, 'VAT_CERT'),
          again(newer, 'MEMBERSHIP_CERT')
        );
        const about = `round ${round}: ${JSON.stringify(answers)}`;
        expect(answers.map((a) => a.ok).sort(), about).toEqual([false, true]);
        const won = answers[0].ok ? older : newer;
        const lost = answers[0].ok ? newer : older;
        landed.add(answers[0].ok ? 'older' : 'newer');
        expect(
          answers.find((a) => !a.ok),
          about
        ).toMatchObject({ code: 'OPEN_EDIT_EXISTS' });
        expect(
          await returned.openReturnedIds(prisma, w.salesman, { customerId: c }),
          about
        ).toEqual([lost.id]);
        expect(await livePages({ editId: lost.id }), about).toEqual(
          [...lost.held.values()].flat().sort()
        );
        expect(await livePages({ editId: won.id }), about).toEqual([]);
        await ledgerFits([...older.held.values(), ...newer.held.values()].flat());
        if (round % 10 === 9)
          await prisma.rateLimit.deleteMany({ where: { key: { contains: w.salesman } } });
      }
      expect([...landed].sort()).toEqual(['newer', 'older']);
    });
  });
});
