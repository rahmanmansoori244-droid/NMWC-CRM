// @vitest-environment node
/**
 * Sending a renewed credit paper (owner decisions 2026-12-19,
 * services/paper-renewals.ts) on Postgres, through the real service:
 *
 *   - a salesman's goes to the region's Manager, a Manager's straight to the
 *     region's Accountant; the request, its pages, its ledger row and its notes
 *     commit together, and nothing on the customer changes;
 *   - a retry is answered from its receipt, also one that overlapped its first try;
 *   - who may not send one, what it may not be sent for, and the pages that may not
 *     be used: refused, with every row where it was;
 *   - one request at a time on a customer, also when two people send at once;
 *   - what others did while it waited for the customer's lock (cash terms, the
 *     branch moved, the customer archived, a page removed) is seen;
 *   - one that was sent back, sent again: kept pages move, the ones he left out of a
 *     paper he sends are released with their own ledger rows, and the old request
 *     no longer waits on him;
 *   - a sent-back paper he does not send (owner rule 12) stays on his list with its
 *     pages, whatever else he sends, until it is sent again or cleared.
 *
 *   RUN_RENEWED_PAPERS=1 node scripts/qa/run-with-env.mjs vitest run tests/integration/renewed-papers-submit.test.ts
 *
 * Synthetic rows only (the accountability world), removed again, history included.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AttachmentKind, Prisma, PrismaClient, Role } from '@prisma/client';
import { assertNotProductionEnv, buildWorld, tearDownWorld, type World } from '../support/accountability-fixture';
import { freshDecisionToken } from '../support/decision-token';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });
const ENABLED = process.env.RUN_RENEWED_PAPERS === '1' && !!process.env.DATABASE_URL;

type MockUser = { id: string; role: string; username: string } | null;
let current: MockUser = null;
vi.mock('@/lib/auth', () => ({ auth: async () => (current ? { user: current } : null) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const LABEL = {
  ID_CARD: "Owner's ID card",
  MEMBERSHIP_CERT: 'Membership certificate',
  VAT_CERT: 'VAT registration certificate',
  TAX_CARD: 'Tax card',
} as const;
type PaperKind = keyof typeof LABEL;
type Paper = { kind: PaperKind; attachmentIds: string[] };

describe.skipIf(!ENABLED)('sending a renewed credit paper', () => {
  let prisma: PrismaClient;
  let service: typeof import('@/services/paper-renewals');
  let returned: typeof import('@/lib/returned-work');
  let context: typeof import('@/lib/change-context');
  let db: ReturnType<typeof import('@/lib/change-context').contextClient<PrismaClient>>;
  let w: World;
  let channelId: string;
  /** Region A: its Accountant and a second route with its salesman. Region B: its Manager, Accountant and route. */
  const who = { accountant: '', neighbour: '', managerB: '', accountantB: '' };
  const routes = { second: '', off: '', b: '' };
  let made = 0;
  let pages = 0;

  const as = (id: string, role: Role) => {
    current = { id, role, username: id };
  };
  const asSalesman = () => as(w.salesman, 'SALESMAN');
  const asManager = () => as(w.manager, 'MANAGER');

  type Send = { customerId: string; papers: Array<{ kind: string; attachmentIds: string[] }>; returnedEditId?: string; submissionId?: string };
  const send = (body: Send) => service.submitPaperRenewalAction({ submissionId: randomUUID(), ...body } as never);
  /** A send that must land; its request's id. */
  async function sent(body: Send): Promise<string> {
    const res = await send(body);
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true, data: { state: 'SUBMITTED', replayed: false } });
    return res.ok ? res.data.editId : '';
  }

  type Shop = { routeId: string; regionId: string };
  const shopA = (): Shop => ({ routeId: w.route, regionId: w.regionA });
  const shopB = (): Shop => ({ routeId: routes.b, regionId: w.regionB });
  /** A customer on credit terms, its own details complete, with one shop on the salesman's route. */
  async function customer(over: Partial<Prisma.CustomerUncheckedCreateInput> = {}, shops: Shop[] = [shopA()]) {
    made += 1;
    const code = `${w.sfx.toUpperCase()}-P${made}`;
    const c = await db.customer.create({
      data: {
        nmwcCode: code,
        legalName: `ZZ Paper ${made} ${w.sfx}`,
        paymentTerms: 'CREDIT',
        channelId,
        primaryPhone: '+96890000001',
        primaryPhoneNorm: '+96890000001',
        contactPerson: 'ZZ Contact',
        ...over,
      },
    });
    w.customers.push(c.id);
    const shopIds: string[] = [];
    for (const [i, shop] of shops.entries()) {
      const b = await db.branch.create({
        data: {
          customerId: c.id,
          branchCode: `${code}-0${i + 1}`,
          branchName: 'ZZ shop',
          address: 'ZZ Way, synthetic',
          status: 'ACTIVE',
          ...shop,
        },
      });
      w.branches.push(b.id);
      shopIds.push(b.id);
    }
    return { id: c.id, name: `${c.legalName} (${c.nmwcCode})`, shopIds };
  }

  /** A finalized photo of `capturedBy`, on nothing. */
  async function page(
    kind: AttachmentKind,
    over: Partial<Prisma.AttachmentUncheckedCreateInput> = {}
  ): Promise<string> {
    pages += 1;
    const a = await db.attachment.create({
      data: {
        kind,
        r2Key: `synthetic/${w.sfx}/submit-${pages}.jpg`,
        mimeType: 'image/jpeg',
        bytes: 1,
        capturedById: w.salesman,
        capturedAt: new Date(),
        hash: `${w.sfx}-submit-${pages}`,
        ...over,
      },
      select: { id: true },
    });
    w.attachments.push(a.id);
    return a.id;
  }
  const managersPage = (kind: AttachmentKind) => page(kind, { capturedById: w.manager });
  const one = async (kind: PaperKind = 'TAX_CARD', over = {}): Promise<Paper> => ({
    kind,
    attachmentIds: [await page(kind, over)],
  });

  const requestRow = (id: string) => prisma.customerEdit.findUniqueOrThrow({ where: { id } });
  const pageRow = (id: string) => prisma.attachment.findUniqueOrThrow({ where: { id } });
  const ledgerOf = (entityType: string, entityId: string) =>
    prisma.auditLog.findMany({ where: { entityType, entityId }, orderBy: { at: 'asc' } });
  /** Who was told of a request, as what, in which words. */
  const told = async (editId: string) =>
    (await prisma.notification.findMany({ where: { editId }, orderBy: [{ kind: 'asc' }, { userId: 'asc' }] })).map((n) => ({
      to: n.userId,
      kind: n.kind,
      title: n.title,
      body: n.body,
      customerId: n.customerId,
    }));

  /** Every row a send can write, for this customer and every page of the suite. */
  const state = async (customerId: string) => {
    const requests = await prisma.customerEdit.findMany({ where: { customerId }, orderBy: { id: 'asc' } });
    return {
      customer: await prisma.customer.findUniqueOrThrow({ where: { id: customerId } }),
      requests,
      pages: await prisma.attachment.findMany({ where: { id: { in: w.attachments } }, orderBy: { id: 'asc' } }),
      notes: await prisma.notification.count({ where: { customerId } }),
      ledger: await prisma.auditLog.count({
        where: { entityId: { in: [...requests.map((r) => r.id), ...w.attachments] } },
      }),
    };
  };
  /** A send that is refused leaves every row where it was. */
  async function refused(body: Send, expected: Record<string, unknown>) {
    const before = await state(body.customerId);
    const res = await send(body);
    expect(res, JSON.stringify(res)).toMatchObject({ ok: false, ...expected });
    expect(await state(body.customerId)).toEqual(before);
  }

  /**
   * Runs `act` while another transaction holds the customer's row: once `waiting`
   * sends stand behind that lock, every check before their transactions has passed.
   * `change` is what the holder commits before it lets go.
   */
  async function whileHeld<T>(
    customerId: string,
    waiting: number,
    act: () => Promise<T>,
    change: (tx: Prisma.TransactionClient) => Promise<unknown> = async () => {}
  ): Promise<T> {
    let result!: Promise<T>;
    await context.withChangeContext(
      prisma,
      { actorId: null, source: context.src.test('renewed-papers-submit') },
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${customerId} FOR UPDATE`;
        result = act();
        result.catch(() => {}); // reported below, once the lock is gone
        for (let i = 0; ; i++) {
          const [row] = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS "n" FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query LIKE 'SELECT "id" FROM "Customer"%FOR UPDATE%'`;
          if (row!.n >= waiting) break;
          if (i > 400) throw new Error(`only ${row!.n} of ${waiting} sends wait on the customer`);
          await new Promise((r) => setTimeout(r, 25));
        }
        await change(tx);
      },
      { timeout: 30_000 }
    );
    return result;
  }

  /** The region's Manager sends a salesman's request back, through the real decision; a Manager's own, the Accountant. */
  async function sentBackByManager(editId: string, by: () => void = asManager) {
    const { rejectEditAction } = await import('@/services/edits');
    const decisionToken = await freshDecisionToken(prisma, editId);
    by();
    const fd = new FormData();
    for (const [k, v] of Object.entries({ editId, decisionToken, reason: 'Not a clear picture.', category: 'wrong_info' })) {
      fd.set(k, v);
    }
    const res = await rejectEditAction(fd);
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
    expect(await requestRow(editId)).toMatchObject({ state: 'NEEDS_CORRECTION', pendingRole: null });
    asSalesman();
  }
  /** Both steps approve it, through the real decision. */
  async function approvedByAll(editId: string) {
    const { approveEditAction } = await import('@/services/edits');
    for (const by of [asManager, () => as(who.accountant, 'ACCOUNTANT')]) {
      const fd = new FormData();
      fd.set('editId', editId);
      fd.set('decisionToken', await freshDecisionToken(prisma, editId));
      by();
      const res = await approveEditAction(fd);
      expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
    }
    expect((await requestRow(editId)).state).toBe('APPROVED');
    asSalesman();
  }
  const waitingOn = (userId: string, customerId: string) => returned.openReturnedIds(prisma, userId, { customerId });
  /** His sent-back papers of the customer, latest first, each with the papers he still has to send. */
  const toSend = async (customerId: string, userId = w.salesman) => {
    const ids = await returned.openReturnedIds(prisma, userId, { customerId, papersOnly: true });
    const kinds = await returned.papersStillToSend(prisma, userId, ids);
    return ids.map((id) => [id, kinds.get(id)]);
  };
  /** What sending other papers wrote on a sent-back request. */
  const answers = async (editId: string) =>
    (await ledgerOf('CustomerEdit', editId))
      .filter((r) => r.reason?.startsWith('resubmitted'))
      .map((r) => ({ reason: r.reason, after: r.after, source: r.source }));

  beforeAll(async () => {
    assertNotProductionEnv();
    ({ prisma } = await import('@/lib/db'));
    service = await import('@/services/paper-renewals');
    returned = await import('@/lib/returned-work');
    context = await import('@/lib/change-context');
    db = context.contextClient(prisma, { actorId: null, source: context.src.test('renewed-papers-submit') });
    w = await buildWorld(prisma, 'papers');
    const channel = await prisma.channel.findFirst({ where: { isActive: true } });
    if (!channel) throw new Error('No channel seeded.');
    channelId = channel.id;

    const SFX = w.sfx.toUpperCase();
    const route = async (code: string, regionId: string, isActive = true) => {
      const r = await db.route.create({ data: { code: `${SFX}${code}`, name: `route ${code} ${w.sfx}`, regionId, isActive } });
      w.routes.push(r.id);
      return r.id;
    };
    routes.second = await route('R2', w.regionA);
    routes.off = await route('RX', w.regionA, false);
    routes.b = await route('RB', w.regionB);
    const user = async (name: string, role: Role, over: Partial<Prisma.UserUncheckedCreateInput> = {}) => {
      const u = await db.user.create({
        data: { username: `${w.sfx}.${name}`, fullName: `ZZ ${name}`, role, passwordHash: 'x', ...over },
      });
      w.users.push(u.id);
      return u.id;
    };
    const over = (regionId: string) => ({ managedRegions: { connect: { id: regionId } } });
    who.accountant = await user('acc', 'ACCOUNTANT', over(w.regionA));
    who.accountantB = await user('accb', 'ACCOUNTANT', over(w.regionB));
    who.managerB = await user('mb', 'MANAGER', over(w.regionB));
    who.neighbour = await user('s2', 'SALESMAN', { ownedRouteId: routes.second, supervisorId: w.manager });
    // There are no Supervisor accounts: his supervisor is the region's Manager.
    await db.user.update({ where: { id: w.salesman }, data: { supervisorId: w.manager } });
  });

  // One salesman sends more in this file than the 60 a minute he may.
  beforeEach(async () => {
    await prisma.rateLimit.deleteMany({ where: { key: { in: w.users.map((id) => `edit:${id}`) } } });
  });

  afterAll(async () => {
    if (!prisma || !w) return;
    await tearDownWorld(prisma, w);
    await prisma.$disconnect();
  });

  describe('one that lands', () => {
    it('a salesman’s: waiting on the region’s Manager, its pages claimed, the customer untouched', async () => {
      const { readRenewedPapers } = await import('@/lib/renewed-papers');
      const { parseChain, stepDeadline } = await import('@/lib/approval-chains');
      const { managerQueueIds } = await import('@/lib/manager-queue');
      // Its other shop is another salesman's, in another region.
      const c = await customer({}, [shopA(), shopB()]);
      const before = await prisma.customer.findUniqueOrThrow({ where: { id: c.id } });
      const onFile = await page('TAX_CARD', { customerId: c.id });
      const [id1, id2, tax] = [await page('ID_CARD'), await page('ID_CARD'), await page('TAX_CARD')];
      const submissionId = randomUUID();
      asSalesman();
      const editId = await sent({
        customerId: c.id,
        papers: [
          { kind: 'TAX_CARD', attachmentIds: [tax] },
          { kind: 'ID_CARD', attachmentIds: [id2, id1] },
        ],
        submissionId,
      });

      const e = await requestRow(editId);
      expect(readRenewedPapers(e)).toEqual({
        state: 'papers',
        papers: [
          { kind: 'ID_CARD', attachmentIds: [id2, id1] },
          { kind: 'TAX_CARD', attachmentIds: [tax] },
        ],
      });
      expect(e).toMatchObject({
        process: 'UPDATE',
        target: 'CUSTOMER',
        branchId: null,
        isReactivation: false,
        state: 'SUBMITTED',
        submittedById: w.salesman,
        submissionId,
        fieldChanges: [],
        paymentTermsAtSubmit: 'CREDIT',
        cycle: 1,
        currentStepIndex: 0,
        pendingRole: 'SUPERVISOR',
        escalationLevel: 0,
        submitGate: { v: 1, branchIds: [c.shopIds[0]] },
        routeIdAtSubmit: w.route,
        regionIdsAtSubmit: [w.regionA],
        requestReason: null,
        decisionReason: null,
        reviewedById: null,
      });
      const chain = parseChain(e.approvalChain);
      expect(chain.map((s) => s.role)).toEqual(['SUPERVISOR', 'ACCOUNTANT']);
      expect(e.stageEnteredAt).toEqual(e.submittedAt);
      expect(e.slaDueAt).toEqual(stepDeadline(e.submittedAt!, chain[0]!.slaHours));

      for (const id of [id1, id2, tax]) {
        expect(await pageRow(id)).toMatchObject({ editId, customerId: null, branchId: null, deletedAt: null });
      }
      // Nothing is filed and nothing on file is touched before the last approval.
      expect(await pageRow(onFile)).toMatchObject({ customerId: c.id, editId: null, deletedAt: null });
      expect(await prisma.customer.findUniqueOrThrow({ where: { id: c.id } })).toEqual(before);

      const ledger = await ledgerOf('CustomerEdit', editId);
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({
        action: 'CREATE',
        actorId: w.salesman,
        reason: 'renewed paper sent',
        source: `edit:${editId}`,
        after: {
          customerId: c.id,
          fieldChanges: [],
          attachmentChanges: e.attachmentChanges,
          submitGate: { v: 1, branchIds: [c.shopIds[0]] },
          pendingRole: 'SUPERVISOR',
          submissionId,
          routeIdAtSubmit: w.route,
          regionIdsAtSubmit: [w.regionA],
        },
      });
      // Frozen from here on: what it is cannot be changed under the approvers.
      await expect(db.customerEdit.update({ where: { id: editId }, data: { attachmentChanges: [] } })).rejects.toThrow(
        /attachmentChanges cannot change once the request was sent/
      );

      const body = `${c.name}: renewed Owner's ID card and Tax card sent for approval.`;
      expect(await told(editId)).toEqual([
        { to: w.manager, kind: 'EDIT_SUBMITTED', title: 'Renewed paper awaiting your review', body, customerId: c.id },
        { to: who.accountant, kind: 'REQUEST_FYI', title: 'For your information: a salesman request', body, customerId: c.id },
      ]);
      // In the queue of the Manager who may decide it, and of no other.
      expect(await managerQueueIds(prisma, [w.regionA])).toContain(editId);
      expect(await managerQueueIds(prisma, [w.regionB])).not.toContain(editId);
    });

    // By these ids the form sees which of his unsent photos are older than a paper that went
    // (lib/paper-copies.ts). With ids of another form it would offer them again, as a paper.
    it('its id and the id of a page tell which was there first', async () => {
      const { takenBefore } = await import('@/lib/paper-copies');
      const pause = () => new Promise((r) => setTimeout(r, 5));
      const c = await customer();
      asSalesman();
      const before = await one();
      await pause();
      const editId = await sent({ customerId: c.id, papers: [before] });
      await pause();
      const after = await one();
      expect(
        [before, after].map((p) => takenBefore(p.attachmentIds[0]!, editId))
      ).toEqual([true, false]);
    });

    it('a Manager’s: straight to the Accountant of his own region, though the customer has a shop in another', async () => {
      const { accountantQueueWhere } = await import('@/lib/accountant-queue');
      const { managerQueueIds } = await import('@/lib/manager-queue');
      const { parseChain } = await import('@/lib/approval-chains');
      // The other region's shop has the lower id: it must not become the request's home.
      const c = await customer({}, [shopB(), shopA()]);
      asManager();
      const editId = await sent({
        customerId: c.id,
        papers: [{ kind: 'MEMBERSHIP_CERT', attachmentIds: [await managersPage('MEMBERSHIP_CERT')] }],
      });
      const e = await requestRow(editId);
      expect(e).toMatchObject({
        state: 'SUBMITTED',
        submittedById: w.manager,
        currentStepIndex: 0,
        pendingRole: 'ACCOUNTANT',
        submitGate: { v: 1, branchIds: [c.shopIds[1]] },
        routeIdAtSubmit: null,
        regionIdsAtSubmit: [w.regionA],
      });
      expect(parseChain(e.approvalChain).map((s) => s.role)).toEqual(['ACCOUNTANT']);
      expect(await told(editId)).toEqual([
        {
          to: who.accountant,
          kind: 'EDIT_SUBMITTED',
          title: 'Renewed paper awaiting your review',
          body: `${c.name}: renewed Membership certificate sent for approval.`,
          customerId: c.id,
        },
      ]);
      const accountantSees = async (regionId: string) =>
        (
          await prisma.customerEdit.findMany({
            where: { AND: [await accountantQueueWhere(prisma, [regionId]), { customerId: c.id }] },
            select: { id: true },
          })
        ).map((r) => r.id);
      expect(await accountantSees(w.regionA)).toEqual([editId]);
      expect(await accountantSees(w.regionB)).toEqual([]);
      expect(await managerQueueIds(prisma, [w.regionA])).not.toContain(editId);
    });

    it('all four papers of four pages each, in one request', async () => {
      const c = await customer();
      const papers: Paper[] = [];
      for (const kind of Object.keys(LABEL) as PaperKind[]) {
        const attachmentIds: string[] = [];
        for (let i = 0; i < 4; i++) attachmentIds.push(await page(kind));
        papers.push({ kind, attachmentIds });
      }
      asSalesman();
      const editId = await sent({ customerId: c.id, papers });
      expect(await prisma.attachment.count({ where: { editId, deletedAt: null } })).toBe(16);
      expect((await told(editId))[0]!.body).toBe(
        `${c.name}: renewed Owner's ID card, Membership certificate, VAT registration certificate and Tax card sent for approval.`
      );
    });

    it('a closed or suspended customer too, as an update', async () => {
      asSalesman();
      for (const status of ['CLOSED', 'SUSPENDED'] as const) {
        const c = await customer({ status });
        await sent({ customerId: c.id, papers: [await one()] });
      }
    });

    it('an imported credit customer with no paper on file and no details: a Manager at once, his salesman once they are complete', async () => {
      const bare = { channelId: null, primaryPhone: null, primaryPhoneNorm: null, contactPerson: null };
      const c = await customer(bare);
      expect(await prisma.attachment.count({ where: { customerId: c.id } })).toBe(0);
      asSalesman();
      const papers = [await one('VAT_CERT')];
      await refused(
        { customerId: c.id, papers },
        {
          code: 'VALIDATION_FAILED',
          fields: {
            'customer.channelId': 'Channel is required.',
            'customer.primaryPhone': 'Primary phone is required.',
            'customer.contactPerson': 'Contact person is required.',
          },
        }
      );
      // Phone or contact alone is enough to hold it.
      await db.customer.update({ where: { id: c.id }, data: { channelId, primaryPhone: '+96890000001', primaryPhoneNorm: '+96890000001' } });
      await refused({ customerId: c.id, papers }, { fields: { 'customer.contactPerson': 'Contact person is required.' } });
      await db.customer.update({ where: { id: c.id }, data: { contactPerson: 'ZZ Contact' } });
      // The shop itself has no GPS, no visit day and no photo: not asked about.
      await sent({ customerId: c.id, papers });

      const other = await customer(bare);
      asManager();
      await sent({ customerId: other.id, papers: [{ kind: 'VAT_CERT', attachmentIds: [await managersPage('VAT_CERT')] }] });
    });
  });

  describe('a retry with the same submission id', () => {
    it('is answered with the request it already made, also after that was decided; nothing is sent twice', async () => {
      const c = await customer();
      const body = { customerId: c.id, papers: [await one()], submissionId: randomUUID() };
      asSalesman();
      const editId = await sent(body);
      const before = await state(c.id);
      const again = await send(body);
      expect(again).toEqual({
        ok: true,
        data: { editId, state: 'SUBMITTED', submittedAt: before.requests[0]!.submittedAt!.toISOString(), replayed: true },
      });
      expect(await state(c.id)).toEqual(before);
      await sentBackByManager(editId);
      expect(await send(body)).toMatchObject({ ok: true, data: { editId, state: 'NEEDS_CORRECTION', replayed: true } });
      expect(await prisma.customerEdit.count({ where: { customerId: c.id } })).toBe(1);
    });

    it('changed, so with another id, once the first was decided: it arrived, and what became of it', async () => {
      const c = await customer();
      const papers = [await one()];
      asSalesman();
      const editId = await sent({ customerId: c.id, papers });
      await sentBackByManager(editId);
      const changed = [...papers, await one('VAT_CERT')];
      const said = (became: string) => ({
        code: 'EDIT_LOCKED',
        message: expect.stringMatching(
          new RegExp(
            `^Your renewed-paper request \\(Tax card\\), sent at [^.]+, already arrived and ${became}\\. Anything you added or changed since was NOT sent\\. Open the customer again and start from there\\.$`
          )
        ),
      });
      await refused({ customerId: c.id, papers: changed }, said('was sent back to you'));

      // Corrected, no answer, approved: the form he stands on still names the one before.
      const again = await sent({ customerId: c.id, papers, returnedEditId: editId });
      await approvedByAll(again);
      await refused({ customerId: c.id, papers: changed, returnedEditId: editId }, said('was approved'));
      // The new paper is still his to send, from the customer's page as he is told.
      await sent({ customerId: c.id, papers: [changed[1]!] });
    });

    it('is not answered with another request of his that carries the same id', async () => {
      const c = await customer();
      const submissionId = randomUUID();
      await db.customerEdit.create({
        data: {
          process: 'UPDATE',
          target: 'CUSTOMER',
          customerId: c.id,
          state: 'REJECTED',
          submittedById: w.salesman,
          submittedAt: new Date(),
          submissionId,
          fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }],
          attachmentChanges: [],
        },
      });
      asSalesman();
      await refused({ customerId: c.id, papers: [await one()], submissionId }, { code: 'SUBMISSION_ID_REUSED' });
    });

    it('that overlapped its first try: one request, and both are told it arrived', async () => {
      const c = await customer();
      const body = { customerId: c.id, papers: [await one()], submissionId: randomUUID() };
      asSalesman();
      const both = await whileHeld(c.id, 2, () => Promise.all([send(body), send(body)]));
      const row = await prisma.customerEdit.findFirstOrThrow({ where: { customerId: c.id } });
      expect(both.map((r) => r.ok && r.data.editId)).toEqual([row.id, row.id]);
      expect(both.map((r) => r.ok && r.data.replayed).sort()).toEqual([false, true]);
      expect(await prisma.customerEdit.count({ where: { customerId: c.id } })).toBe(1);
      expect(await told(row.id)).toHaveLength(2);
      expect(await ledgerOf('CustomerEdit', row.id)).toHaveLength(1);
    });
  });

  describe('who may not', () => {
    it('a Data Steward, an Accountant, a Supervisor', async () => {
      const c = await customer();
      const papers = [await one()];
      for (const [id, role] of [
        [w.steward, 'STEWARD'],
        [who.accountant, 'ACCOUNTANT'],
        [w.sup, 'SUPERVISOR'],
      ] as const) {
        as(id, role);
        await refused({ customerId: c.id, papers }, { code: 'FORBIDDEN' });
      }
    });

    it('a salesman with no shop of the customer on his route, or with his route switched off', async () => {
      const c = await customer();
      as(who.neighbour, 'SALESMAN');
      const papers = [await one('TAX_CARD', { capturedById: who.neighbour })];
      await refused({ customerId: c.id, papers }, { code: 'FORBIDDEN', message: 'This customer is not on your route.' });
      // A shop of his that was removed from the customer does not make it his.
      const gone = await customer({}, [shopA(), { routeId: routes.second, regionId: w.regionA }]);
      await db.branch.update({ where: { id: gone.shopIds[1]! }, data: { deletedAt: new Date() } });
      await refused({ customerId: gone.id, papers }, { code: 'FORBIDDEN', message: 'This customer is not on your route.' });

      const offRoute = await customer({}, [{ routeId: routes.off, regionId: w.regionA }]);
      await db.user.update({ where: { id: who.neighbour }, data: { ownedRouteId: routes.off } });
      await refused(
        { customerId: offRoute.id, papers },
        { code: 'FORBIDDEN', message: 'Your route is inactive — ask your supervisor.' }
      );
      await db.user.update({ where: { id: who.neighbour }, data: { ownedRouteId: routes.second } });
    });

    it('a Manager of another region', async () => {
      const c = await customer();
      as(who.managerB, 'MANAGER');
      await refused(
        { customerId: c.id, papers: [await one('TAX_CARD', { capturedById: who.managerB })] },
        { code: 'FORBIDDEN' }
      );
    });
  });

  describe('what it may not be', () => {
    it('for a customer on cash terms, or one that is archived', async () => {
      asSalesman();
      const papers = [await one()];
      const cash = await customer({ paymentTerms: 'CASH' });
      await refused(
        { customerId: cash.id, papers },
        {
          code: 'VALIDATION_FAILED',
          message: 'This customer is on cash terms. Credit papers are renewed only for a customer on credit.',
        }
      );
      const archived = await customer();
      await db.customer.update({ where: { id: archived.id }, data: { deletedAt: new Date() } });
      await refused({ customerId: archived.id, papers }, { code: 'NOT_FOUND' });
    });

    it('with somebody else’s photo, one on another record, one of another kind, one removed, or a fifth page', async () => {
      const c = await customer();
      const other = await customer();
      asSalesman();
      const good = await page('TAX_CARD');
      const withPage = async (id: string) => ({ customerId: c.id, papers: [{ kind: 'TAX_CARD', attachmentIds: [good, id] }] });

      await refused(await withPage(await managersPage('TAX_CARD')), {
        code: 'FORBIDDEN',
        message: 'You can only use photos you captured yourself.',
      });
      const taken = { fields: { 'creditDoc.TAX_CARD': 'Tax card: a page is already on another record. Take it again.' } };
      const used = await page('TAX_CARD');
      await sent({ customerId: other.id, papers: [{ kind: 'TAX_CARD', attachmentIds: [used] }] });
      await refused(await withPage(used), taken);
      await refused(await withPage(await page('TAX_CARD', { customerId: c.id })), taken);
      await refused(await withPage(await page('TAX_CARD', { branchId: c.shopIds[0]! })), taken);
      await refused(await withPage(await page('VAT_CERT')), {
        fields: { 'creditDoc.TAX_CARD': 'Tax card: a page was taken for another paper. Take it again here.' },
      });
      await refused(await withPage(await page('TAX_CARD', { deletedAt: new Date() })), {
        fields: { 'creditDoc.TAX_CARD': 'Tax card: a page was removed. Take it again.' },
      });
      const five: string[] = [];
      for (let i = 0; i < 5; i++) five.push(await page('TAX_CARD'));
      await refused(
        { customerId: c.id, papers: [{ kind: 'TAX_CARD', attachmentIds: five }] },
        { fields: { 'creditDoc.TAX_CARD': 'Tax card: at most 4 pages.' } }
      );
      // The four papers only: never the signed application or the guarantee.
      for (const kind of ['CREDIT_FORM', 'GUARANTEE'] as const) {
        await refused({ customerId: c.id, papers: [{ kind, attachmentIds: [good] }] }, { code: 'VALIDATION_FAILED' });
      }
      await sent({ customerId: c.id, papers: [{ kind: 'TAX_CARD', attachmentIds: [good] }] });
    });

    it('beside another open request: his own, or somebody else’s, named', async () => {
      const c = await customer();
      const open = await db.customerEdit.create({
        data: {
          process: 'UPDATE',
          target: 'CUSTOMER',
          customerId: c.id,
          state: 'SUBMITTED',
          submittedById: w.salesman,
          submittedAt: new Date(),
          stageEnteredAt: new Date(),
          pendingRole: 'SUPERVISOR',
          fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }],
          attachmentChanges: [],
        },
      });
      asSalesman();
      await refused(
        { customerId: c.id, papers: [await one()] },
        {
          code: 'OPEN_EDIT_EXISTS',
          message: expect.stringMatching(/^Your changes to this customer, sent at .+ this renewed paper was NOT sent\./),
        }
      );
      asManager();
      await refused(
        { customerId: c.id, papers: [{ kind: 'TAX_CARD', attachmentIds: [await managersPage('TAX_CARD')] }] },
        {
          code: 'OPEN_EDIT_EXISTS',
          message:
            'A change to this customer, sent by ZZ Salesman, is waiting for approval, so this renewed paper was NOT sent. Send it once that is decided.',
        }
      );
      expect(open.state).toBe('SUBMITTED');
    });

    it('two people sending at once: one lands; the other is told whose, and his page is still his to send', async () => {
      const c = await customer();
      const his = await page('TAX_CARD');
      const theManagers = await managersPage('VAT_CERT');
      const [bySalesman, byManager] = await whileHeld(c.id, 2, () => {
        asSalesman();
        const first = send({ customerId: c.id, papers: [{ kind: 'TAX_CARD', attachmentIds: [his] }] });
        asManager();
        return Promise.all([first, send({ customerId: c.id, papers: [{ kind: 'VAT_CERT', attachmentIds: [theManagers] }] })]);
      });
      expect([bySalesman.ok, byManager.ok].sort()).toEqual([false, true]);
      const [landed] = await prisma.customerEdit.findMany({ where: { customerId: c.id } });
      expect(await prisma.customerEdit.count({ where: { customerId: c.id } })).toBe(1);
      const lost = bySalesman.ok ? byManager : bySalesman;
      const [winner, paper, unused] = bySalesman.ok
        ? ['ZZ Salesman', 'Tax card', theManagers]
        : ['ZZ Manager', 'VAT registration certificate', his];
      expect(lost).toMatchObject({
        ok: false,
        code: 'OPEN_EDIT_EXISTS',
        message: `A renewed credit paper of this customer, sent by ${winner}, is waiting for approval, so this renewed paper was NOT sent. Send it once that is decided.`,
      });
      expect(await pageRow(unused)).toMatchObject({ editId: null, deletedAt: null });
      for (const note of await told(landed!.id)) expect(note.body).toBe(`${c.name}: renewed ${paper} sent for approval.`);
      expect(await prisma.notification.count({ where: { customerId: c.id } })).toBe(bySalesman.ok ? 2 : 1);
    });
  });

  describe('what others did between the check and the lock', () => {
    /** Refused, and the only difference is what the holder of the lock did. */
    async function refusedAfter(
      change: (tx: Prisma.TransactionClient, c: Awaited<ReturnType<typeof customer>>, pageId: string) => Promise<unknown>,
      expected: Record<string, unknown>
    ) {
      const c = await customer();
      const paper = await one();
      const pageId = paper.attachmentIds[0]!;
      asSalesman();
      const res = await whileHeld(c.id, 1, () => send({ customerId: c.id, papers: [paper] }), (tx) => change(tx, c, pageId));
      expect(res, JSON.stringify(res)).toMatchObject({ ok: false, ...expected });
      expect(await prisma.customerEdit.count({ where: { customerId: c.id } })).toBe(0);
      expect(await prisma.notification.count({ where: { customerId: c.id } })).toBe(0);
      expect((await pageRow(pageId)).editId).toBeNull();
      return { customerId: c.id, papers: [paper] };
    }

    it('the customer turned to cash terms', () =>
      refusedAfter((tx, c) => tx.customer.update({ where: { id: c.id }, data: { paymentTerms: 'CASH' } }), {
        code: 'VALIDATION_FAILED',
        message: 'This customer is on cash terms. Credit papers are renewed only for a customer on credit.',
      }));

    it('its shop moved to another route', () =>
      refusedAfter((tx, c) => tx.branch.update({ where: { id: c.shopIds[0]! }, data: { routeId: routes.second } }), {
        code: 'FORBIDDEN',
        message: 'This customer is not on your route.',
      }));

    it('the customer was archived', () =>
      refusedAfter((tx, c) => tx.customer.update({ where: { id: c.id }, data: { deletedAt: new Date() } }), {
        code: 'NOT_FOUND',
        message: 'This customer was archived while this was being sent, so nothing was sent.',
      }));

    it('a page was removed; sent again, as the words say, the paper that lost it is named', async () => {
      const body = await refusedAfter(
        (tx, _c, pageId) => tx.attachment.update({ where: { id: pageId }, data: { deletedAt: new Date() } }),
        {
          code: 'PHOTO_CONFLICT',
          message: 'A page was just used or removed elsewhere, so nothing was sent. Submit again to see which paper needs a new page.',
        }
      );
      await refused(body, { fields: { 'creditDoc.TAX_CARD': 'Tax card: a page was removed. Take it again.' } });
    });
  });

  describe('one that was sent back, sent again', () => {
    /** Two ID pages, one VAT page: sent, and sent back by the Manager. */
    async function sentBack() {
      const c = await customer();
      asSalesman();
      const [good, blurred, vat] = [await page('ID_CARD'), await page('ID_CARD'), await page('VAT_CERT')];
      const editId = await sent({
        customerId: c.id,
        papers: [
          { kind: 'ID_CARD', attachmentIds: [good, blurred] },
          { kind: 'VAT_CERT', attachmentIds: [vat] },
        ],
      });
      await sentBackByManager(editId);
      expect(await waitingOn(w.salesman, c.id)).toEqual([editId]);
      // Until he sends it again, his pages stay with it.
      expect(await prisma.attachment.count({ where: { editId, deletedAt: null } })).toBe(3);
      return { c, editId, good, blurred, vat };
    }

    it('a new request: the kept page moves, the page he left out of it is released, and the old one is answered once its last paper is sent', async () => {
      const { c, editId: old, good, blurred, vat } = await sentBack();
      const before = await requestRow(old);
      const retaken = await page('ID_CARD');
      const editId = await sent({
        customerId: c.id,
        papers: [{ kind: 'ID_CARD', attachmentIds: [good, retaken] }],
        returnedEditId: old,
      });
      expect(editId).not.toBe(old);
      const e = await requestRow(editId);
      expect(e).toMatchObject({ state: 'SUBMITTED', cycle: 1, currentStepIndex: 0, pendingRole: 'SUPERVISOR' });
      expect((e.attachmentChanges as Array<{ attachmentId: string }>).map((x) => x.attachmentId)).toEqual([good, retaken]);

      for (const id of [good, retaken]) expect(await pageRow(id)).toMatchObject({ editId, deletedAt: null });
      const gone = await pageRow(blurred);
      expect(gone).toMatchObject({ editId: old, customerId: null });
      // The clock of the 30 days starts with the request that left it out; its fingerprint stays.
      expect(gone.deletedAt).toEqual(e.submittedAt);
      expect(gone.hash).not.toBeNull();
      const rows = await ledgerOf('Attachment', blurred);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        action: 'SOFT_DELETE',
        actorId: w.salesman,
        reason: 'released: not among the pages when the renewed paper was sent again',
        source: `edit:${editId}`,
        before: { kind: 'ID_CARD', editId: old, capturedById: w.salesman, hash: gone.hash },
      });
      // The kept page was never removed, so it has no row of its own.
      expect(await ledgerOf('Attachment', good)).toEqual([]);

      // Owner rule 12: the VAT certificate came back too and was not sent. It waits on
      // him, its page where it was, and the old request says what was sent of it.
      expect(await toSend(c.id)).toEqual([[old, ['VAT_CERT']]]);
      expect(await pageRow(vat)).toMatchObject({ editId: old, deletedAt: null });
      expect(await ledgerOf('Attachment', vat)).toEqual([]);
      const inPart = {
        reason: "resubmitted in part: Owner's ID card sent again in a new request",
        after: {
          state: 'NEEDS_CORRECTION',
          answeredBy: editId,
          papersSentAgain: ['ID_CARD'],
          papersStillToSend: ['VAT_CERT'],
        },
        source: `edit:${editId}`,
      };
      expect(await answers(old)).toEqual([inPart]);
      const [createRow] = await ledgerOf('CustomerEdit', editId);
      expect((await ledgerOf('CustomerEdit', old)).at(-1)!.txId).toEqual(createRow!.txId);

      // The ID card comes back once more: two requests wait on him at once, each for its own.
      await sentBackByManager(editId);
      expect(await toSend(c.id)).toEqual([
        [editId, ['ID_CARD']],
        [old, ['VAT_CERT']],
      ]);
      expect(await returned.countOpenReturned(prisma, w.salesman)).toBe((await returned.openReturnedIds(prisma, w.salesman)).length);

      // The older of the two, opened from its own link, with the page it still holds.
      const last = await sent({
        customerId: c.id,
        papers: [{ kind: 'VAT_CERT', attachmentIds: [vat] }],
        returnedEditId: old,
      });
      expect(await pageRow(vat)).toMatchObject({ editId: last, deletedAt: null });
      expect(await toSend(c.id)).toEqual([[editId, ['ID_CARD']]]);
      for (const id of [good, retaken]) expect(await pageRow(id)).toMatchObject({ editId, deletedAt: null });
      // The old row is the record of the decision: as it was, and answered.
      expect(await requestRow(old)).toEqual(before);
      expect(await answers(old)).toEqual([
        inPart,
        {
          reason: 'resubmitted: answered by a new request',
          after: { state: 'NEEDS_CORRECTION', answeredBy: last },
          source: `edit:${last}`,
        },
      ]);
      // The ID card was not in it: nothing is said of the request that waits for it.
      expect(await answers(editId)).toEqual([]);
    });

    it('only a different paper is sent: the sent-back one stays on his list, its pages untouched, and nothing says it was answered', async () => {
      const { c, editId: old, good, blurred, vat } = await sentBack();
      const history = await ledgerOf('CustomerEdit', old);
      const tax = await sent({ customerId: c.id, papers: [await one('TAX_CARD')] });
      for (const id of [good, blurred, vat]) {
        expect(await pageRow(id), id).toMatchObject({ editId: old, deletedAt: null });
        expect(await ledgerOf('Attachment', id)).toEqual([]);
      }
      expect(await toSend(c.id)).toEqual([[old, ['ID_CARD', 'VAT_CERT']]]);
      expect(await ledgerOf('CustomerEdit', old)).toEqual(history);

      // Named, and still another paper only: the same.
      await sentBackByManager(tax);
      const membership = await one('MEMBERSHIP_CERT');
      await sent({ customerId: c.id, papers: [membership], returnedEditId: old });
      expect(await toSend(c.id)).toEqual([
        [tax, ['TAX_CARD']],
        [old, ['ID_CARD', 'VAT_CERT']],
      ]);
      expect(await ledgerOf('CustomerEdit', old)).toEqual(history);
      expect(await prisma.attachment.count({ where: { editId: old, deletedAt: null } })).toBe(3);
    });

    it('taken afresh, not through the sent-back one: it is answered all the same, and its pages of those papers go', async () => {
      const { c, editId: old, good, blurred, vat } = await sentBack();
      const first = await sent({ customerId: c.id, papers: [await one('VAT_CERT'), await one('TAX_CARD')] });
      expect((await pageRow(vat)).deletedAt).not.toBeNull();
      expect(await ledgerOf('Attachment', vat)).toHaveLength(1);
      for (const id of [good, blurred]) expect(await pageRow(id)).toMatchObject({ editId: old, deletedAt: null });
      expect(await toSend(c.id)).toEqual([[old, ['ID_CARD']]]);

      await sentBackByManager(first);
      const editId = await sent({ customerId: c.id, papers: [await one('ID_CARD')] });
      for (const id of [good, blurred]) {
        expect((await pageRow(id)).deletedAt, id).not.toBeNull();
        expect(await ledgerOf('Attachment', id)).toHaveLength(1);
      }
      expect(await prisma.attachment.count({ where: { editId, deletedAt: null } })).toBe(1);
      // The tax card and the VAT certificate of the second one came back after that.
      expect(await toSend(c.id)).toEqual([[first, ['VAT_CERT', 'TAX_CARD']]]);
      expect((await answers(old)).map((r) => r.reason)).toEqual([
        'resubmitted in part: VAT registration certificate sent again in a new request',
        'resubmitted: answered by a new request',
      ]);
      // Its pages are gone for good: the old request cannot be answered a second time.
      await sentBackByManager(editId);
      await refused(
        { customerId: c.id, papers: [await one('TAX_CARD')], returnedEditId: old },
        { code: 'EDIT_LOCKED', message: expect.stringMatching(/^The request that was sent back is no longer waiting for you/) }
      );
    });

    it('sent again and sent back again: only the later one waits, with its own pages', async () => {
      const c = await customer();
      asSalesman();
      const [first, second] = [await one('ID_CARD'), await one('ID_CARD')];
      const one1 = await sent({ customerId: c.id, papers: [first] });
      await sentBackByManager(one1);
      const one2 = await sent({ customerId: c.id, papers: [second] });
      await sentBackByManager(one2);
      expect(await toSend(c.id)).toEqual([[one2, ['ID_CARD']]]);
      expect((await pageRow(first.attachmentIds[0]!)).deletedAt).not.toBeNull();
      expect(await pageRow(second.attachmentIds[0]!)).toMatchObject({ editId: one2, deletedAt: null });
      // And once that one is sent again, approved or not, nothing waits.
      await sent({ customerId: c.id, papers: [second], returnedEditId: one2 });
      expect(await toSend(c.id)).toEqual([]);
      expect(await returned.openReturnedIds(prisma, w.salesman, { customerId: c.id })).toEqual([]);
    });

    it('several sent back, all answered by one request: each has its own answer', async () => {
      const c = await customer();
      asSalesman();
      const idOnly = await sent({ customerId: c.id, papers: [await one('ID_CARD')] });
      await sentBackByManager(idOnly);
      const both = await sent({ customerId: c.id, papers: [await one('TAX_CARD'), await one('MEMBERSHIP_CERT')] });
      await sentBackByManager(both);
      expect(await toSend(c.id)).toEqual([
        [both, ['MEMBERSHIP_CERT', 'TAX_CARD']],
        [idOnly, ['ID_CARD']],
      ]);
      const last = await sent({
        customerId: c.id,
        papers: [await one('ID_CARD'), await one('TAX_CARD'), await one('MEMBERSHIP_CERT')],
      });
      expect(await toSend(c.id)).toEqual([]);
      for (const id of [idOnly, both]) {
        expect(await answers(id)).toEqual([
          {
            reason: 'resubmitted: answered by a new request',
            after: { state: 'NEEDS_CORRECTION', answeredBy: last },
            source: `edit:${last}`,
          },
        ]);
      }
      expect(await prisma.attachment.count({ where: { editId: { in: [idOnly, both] }, deletedAt: null } })).toBe(0);
    });

    it('a Manager’s own, sent back by the Accountant: the same list, paper by paper', async () => {
      const c = await customer();
      asManager();
      const mine = async (kind: PaperKind) => ({ kind, attachmentIds: [await managersPage(kind)] });
      const [id, tax] = [await mine('ID_CARD'), await mine('TAX_CARD')];
      const old = await sent({ customerId: c.id, papers: [id, tax] });
      await sentBackByManager(old, () => as(who.accountant, 'ACCOUNTANT'));
      expect(await toSend(c.id, w.manager)).toEqual([[old, ['ID_CARD', 'TAX_CARD']]]);
      asManager();
      const next = await sent({ customerId: c.id, papers: [tax], returnedEditId: old });
      expect(await toSend(c.id, w.manager)).toEqual([[old, ['ID_CARD']]]);
      expect(await pageRow(id.attachmentIds[0]!)).toMatchObject({ editId: old, deletedAt: null });
      expect(await answers(old)).toMatchObject([{ after: { answeredBy: next, papersSentAgain: ['TAX_CARD'] } }]);
      // The salesman has none of it, and what he sends answers nothing of the Manager's.
      expect(await toSend(c.id)).toEqual([]);
      await sentBackByManager(next, () => as(who.accountant, 'ACCOUNTANT'));
      await sent({ customerId: c.id, papers: [await one('ID_CARD'), await one('TAX_CARD')] });
      expect(await toSend(c.id, w.manager)).toEqual([
        [next, ['TAX_CARD']],
        [old, ['ID_CARD']],
      ]);
    });

    it('cleared when half of it was sent again: it leaves his list, and its last pages go; what he sent stays', async () => {
      const { clearReturnedEditAction } = await import('@/services/edits');
      const { c, editId: old, good, blurred, vat } = await sentBack();
      const editId = await sent({
        customerId: c.id,
        papers: [{ kind: 'ID_CARD', attachmentIds: [good] }],
        returnedEditId: old,
      });
      const releasedBefore = (await pageRow(blurred)).deletedAt;
      expect(await toSend(c.id)).toEqual([[old, ['VAT_CERT']]]);
      expect(await clearReturnedEditAction({ editId: old })).toMatchObject({ ok: true });
      expect(await toSend(c.id)).toEqual([]);
      expect((await pageRow(vat)).deletedAt).not.toBeNull();
      expect(await ledgerOf('Attachment', vat)).toMatchObject([{ reason: 'page of a sent-back renewed paper that its sender cleared' }]);
      // Gone once already: not a second time.
      expect((await pageRow(blurred)).deletedAt).toEqual(releasedBefore);
      expect(await ledgerOf('Attachment', blurred)).toHaveLength(1);
      expect(await pageRow(good)).toMatchObject({ editId, deletedAt: null });
      expect(await requestRow(editId)).toMatchObject({ state: 'SUBMITTED' });
    });

    it('cleared by him in another tab while this waited: nothing is sent', async () => {
      const { c, editId: old, good } = await sentBack();
      const { writeAudit } = await import('@/lib/audit');
      const res = await whileHeld(
        c.id,
        1,
        () => send({ customerId: c.id, papers: [{ kind: 'ID_CARD', attachmentIds: [good] }], returnedEditId: old }),
        // What takes it off his list (services/edits.ts clearReturnedEditAction).
        (tx) =>
          writeAudit(
            tx,
            { actorId: w.salesman, ip: null, userAgent: null },
            { action: 'UPDATE', entityType: 'CustomerEdit', entityId: old, reason: returned.RETURNED_CLEARED_REASON }
          )
      );
      expect(res, JSON.stringify(res)).toMatchObject({ ok: false, code: 'EDIT_LOCKED' });
      expect(await prisma.customerEdit.count({ where: { customerId: c.id } })).toBe(1);
      expect(await pageRow(good)).toMatchObject({ editId: old, deletedAt: null });
    });

    it('only his own, only of this customer, and its pages only when it is named', async () => {
      const { c, editId: old, good } = await sentBack();
      const keep = [{ kind: 'ID_CARD', attachmentIds: [good] }];
      await refused(
        { customerId: c.id, papers: keep },
        { code: 'EDIT_LOCKED', message: expect.stringContaining('already arrived and was sent back to you') }
      );
      const elsewhere = await customer();
      await refused({ customerId: elsewhere.id, papers: keep, returnedEditId: old }, { code: 'EDIT_LOCKED' });
      // A paper he sends for another customer takes nothing from this one.
      await sent({ customerId: elsewhere.id, papers: [await one('VAT_CERT')] });
      expect(await pageRow(good)).toMatchObject({ editId: old, deletedAt: null });
      expect(await waitingOn(w.salesman, c.id)).toEqual([old]);
      // The Manager sends his own for the same customer: the salesman's stays the salesman's.
      asManager();
      const theManagers = [{ kind: 'ID_CARD', attachmentIds: [await managersPage('ID_CARD')] }];
      await refused({ customerId: c.id, papers: theManagers, returnedEditId: old }, { code: 'EDIT_LOCKED' });
      await sent({ customerId: c.id, papers: theManagers });
      expect(await pageRow(good)).toMatchObject({ editId: old, deletedAt: null });
      expect(await waitingOn(w.salesman, c.id)).toEqual([old]);
    });

    it('another request of his that was sent back is not a renewed paper, and is not touched by one', async () => {
      const c = await customer();
      const update = await db.customerEdit.create({
        data: {
          process: 'UPDATE',
          target: 'CUSTOMER',
          customerId: c.id,
          state: 'NEEDS_CORRECTION',
          submittedById: w.salesman,
          submittedAt: new Date(Date.now() - 60_000),
          reviewedAt: new Date(Date.now() - 30_000),
          fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }],
          attachmentChanges: [],
        },
      });
      const itsPhoto = await page('CR', { editId: update.id });
      asSalesman();
      await refused({ customerId: c.id, papers: [await one()], returnedEditId: update.id }, { code: 'EDIT_LOCKED' });
      await sent({ customerId: c.id, papers: [await one()] });
      expect(await waitingOn(w.salesman, c.id)).toEqual([update.id]);
      expect(await ledgerOf('CustomerEdit', update.id)).toEqual([]);
      expect(await pageRow(itsPhoto)).toMatchObject({ editId: update.id, deletedAt: null });
    });
  });
});
