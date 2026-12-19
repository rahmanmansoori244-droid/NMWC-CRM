// @vitest-environment node
/**
 * Renewed credit papers (owner decisions 2026-12-19) on Postgres: the parts every
 * other part stands on.
 *
 *   - the SQL filter, its Prisma twin and the reader's own test for the marker
 *     agree on every list that can be stored, and so do their negations: a row
 *     that fell between them would be in no list at all;
 *   - returned work: a later paper answers a sent-back paper and no update, and
 *     the reverse; updatesOnly and papersOnly part them; and a sent-back request
 *     waits for each of its papers on its own (owner rule 12; the lists on many
 *     made-up rows, and through the services: renewed-papers-rule12.test.ts);
 *   - the pages of a renewal: live ones only, the new in the order sent, the ones
 *     on file without the request's own, also once it is approved;
 *   - a decision is refused when either set is not what the page showed, and the
 *     check waits for no lock on a page (Remove locks in the other order);
 *   - the release of pages that will never go on file touches those alone, and
 *     only the papers it is told, if it is told any;
 *   - an Accountant's queue holds what he may decide and nothing else.
 *
 *   RUN_RENEWED_PAPERS=1 node scripts/qa/run-with-env.mjs vitest run tests/integration/renewed-papers-base.test.ts
 *
 * Synthetic rows only (the accountability world), removed again, history included.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { Prisma, type AttachmentKind, type PrismaClient } from '@prisma/client';
import { assertNotProductionEnv, buildWorld, tearDownWorld, type World } from '../support/accountability-fixture';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });
const ENABLED = process.env.RUN_RENEWED_PAPERS === '1' && !!process.env.DATABASE_URL;

type MockUser = { id: string; role: string; username: string } | null;
let current: MockUser = null;
vi.mock('@/lib/auth', () => ({ auth: async () => (current ? { user: current } : null) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

describe.skipIf(!ENABLED)('renewed credit papers: the foundation', () => {
  let prisma: PrismaClient;
  let papersLib: typeof import('@/lib/renewed-papers');
  let papersDb: typeof import('@/lib/renewed-papers-db');
  let returned: typeof import('@/lib/returned-work');
  let token: typeof import('@/lib/decision-token');
  let chains: typeof import('@/lib/approval-chains');
  let w: World;
  let n = 0;

  type EditData = Partial<Prisma.CustomerEditUncheckedCreateInput>;
  /** A request row as a submit leaves it. Every one is removed with the world. */
  async function request(over: EditData = {}): Promise<string> {
    const now = new Date();
    const e = await prisma.customerEdit.create({
      data: {
        process: 'UPDATE',
        target: 'CUSTOMER',
        customerId: w.customer,
        state: 'DRAFT',
        submittedById: w.salesman,
        submittedAt: now,
        stageEnteredAt: now,
        fieldChanges: [],
        attachmentChanges: [],
        paymentTermsAtSubmit: 'CREDIT',
        submitGate: { v: 1, branchIds: [w.branch] },
        ...over,
      } as Prisma.CustomerEditUncheckedCreateInput,
      select: { id: true },
    });
    return e.id;
  }
  async function page(kind: AttachmentKind, over: Partial<Prisma.AttachmentUncheckedCreateInput> = {}): Promise<string> {
    n += 1;
    const a = await prisma.attachment.create({
      data: {
        kind,
        r2Key: `synthetic/${w.sfx}/${n}.jpg`,
        mimeType: 'image/jpeg',
        bytes: 1,
        capturedById: w.salesman,
        capturedAt: new Date(),
        // Apart from each other, in the order they are made.
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
        hash: `${w.sfx}-${n}`,
        ...over,
      },
      select: { id: true },
    });
    w.attachments.push(a.id);
    return a.id;
  }
  const stored = (papers: Parameters<typeof papersLib.renewedPaperEntries>[0]) =>
    papersLib.renewedPaperEntries(papers) as unknown as Prisma.InputJsonValue;
  const EVIDENCE = { v: 1, action: 'EVIDENCE', attachmentId: 'zz1', branchStatusChangedAt: null };

  beforeAll(async () => {
    assertNotProductionEnv();
    ({ prisma } = await import('@/lib/db'));
    papersLib = await import('@/lib/renewed-papers');
    papersDb = await import('@/lib/renewed-papers-db');
    returned = await import('@/lib/returned-work');
    token = await import('@/lib/decision-token');
    chains = await import('@/lib/approval-chains');
    w = await buildWorld(prisma, 'renewed');
    await prisma.customer.update({ where: { id: w.customer }, data: { paymentTerms: 'CREDIT' } });
  });

  afterEach(async () => {
    // One request waits per customer (CustomerEdit_open_per_customer): free the place.
    await prisma.customerEdit.updateMany({
      where: { customerId: { in: w.customers }, state: 'SUBMITTED' },
      data: { state: 'REJECTED', pendingRole: null, reviewedAt: new Date() },
    });
    // The pages on file belong to one test each.
    await prisma.attachment.updateMany({
      where: { id: { in: w.attachments }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  });

  afterAll(async () => {
    if (!prisma || !w) return;
    await tearDownWorld(prisma, w);
    await prisma.$disconnect();
  });

  it('the SQL filter, the Prisma filter and the reader agree on every list, and the SQL parts every row in two', async () => {
    const one = papersLib.renewedPaperEntries([{ kind: 'ID_CARD', attachmentIds: ['zzp1'] }])[0]!;
    const lists: Array<[string, unknown]> = [
      ['a paper', [one]],
      ['an empty list', []],
      ['evidence', [EVIDENCE]],
      ['a paper beside evidence', [EVIDENCE, one]],
      ['a later version', [{ ...one, v: 2 }]],
      ['the action alone', [{ action: 'RENEWED_PAPER' }]],
      ['the action under another name', [{ ...EVIDENCE, note: 'RENEWED_PAPER' }]],
      ['a list with null', [null]],
    ];
    // Never written by the app: no filter takes one for a paper, and the reader
    // calls the ones that mention the action unreadable.
    const notLists: Array<[string, unknown]> = [
      ['JSON null', Prisma.JsonNull],
      ['an object', { ...one }],
      ['a text', JSON.stringify([one])],
    ];
    const made: Array<{ id: string; label: string; value: unknown; list: boolean }> = [];
    for (const [label, value] of [...lists, ...notLists]) {
      made.push({ id: await request({ attachmentChanges: value as never }), label, value, list: Array.isArray(value) });
    }
    const ids = made.map((m) => m.id);
    const sqlSays = await prisma.$queryRaw<Array<{ id: string; paper: boolean | null; not_paper: boolean | null }>>(Prisma.sql`
      SELECT x."id", ${papersDb.isRenewedPaperSql('x')} AS "paper", NOT ${papersDb.isRenewedPaperSql('x')} AS "not_paper"
        FROM "CustomerEdit" x WHERE x."id" IN (${Prisma.join(ids)})`);
    const prismaSays = new Set(
      (await prisma.customerEdit.findMany({ where: { id: { in: ids }, ...papersDb.renewedPaperWhere }, select: { id: true } })).map((r) => r.id)
    );
    const prismaSaysNot = new Set(
      (await prisma.customerEdit.findMany({ where: { id: { in: ids }, NOT: papersDb.renewedPaperWhere }, select: { id: true } })).map((r) => r.id)
    );
    for (const m of made) {
      const row = await prisma.customerEdit.findUniqueOrThrow({ where: { id: m.id } });
      const carries = papersLib.carriesRenewedPaper(row.attachmentChanges);
      const sql = sqlSays.find((r) => r.id === m.id)!;
      expect(sql.not_paper, m.label).toBe(!sql.paper);
      expect(prismaSays.has(m.id), m.label).toBe(sql.paper);
      if (m.list) {
        expect(sql.paper, m.label).toBe(carries);
        expect(prismaSaysNot.has(m.id), m.label).toBe(!carries);
      } else {
        expect(sql.paper, m.label).toBe(false);
        // Prisma's NOT keeps its own "is a list" (lib/renewed-papers-db.ts says so).
        expect(prismaSaysNot.has(m.id), m.label).toBe(false);
      }
      // Whatever the filters say, only the whole, well-formed one is a renewal.
      expect(papersLib.readRenewedPapers(row).state, m.label).toBe(
        m.label === 'a paper' ? 'papers' : carries ? 'unreadable' : 'none'
      );
    }
    expect([...prismaSays].length).toBe(4);
  });

  describe('returned work', () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
    const sentBack = (over: EditData, at = 60) =>
      request({ state: 'NEEDS_CORRECTION', submittedAt: minutesAgo(at + 5), reviewedAt: minutesAgo(at), ...over });
    const note = (after: string) => [{ field: 'customer.notes', before: null, after }];
    const idPaper = () => ({ attachmentChanges: stored([{ kind: 'ID_CARD', attachmentIds: ['zzp1'] }]) });

    it('parts papers from updates, and each is answered by its own kind only', async () => {
      const update = await sentBack({ fieldChanges: note('x') }, 60);
      const paper = await sentBack(idPaper(), 50);
      const mine = (f: object = {}) => returned.openReturnedIds(prisma, w.salesman, { customerId: w.customer, ...f });

      expect(await mine()).toEqual([paper, update]);
      expect(await mine({ updatesOnly: true })).toEqual([update]);
      expect(await mine({ papersOnly: true })).toEqual([paper]);
      expect(await returned.countOpenReturned(prisma, w.salesman)).toBe(2);

      // A later update answers the update, and leaves the paper waiting on him.
      const laterUpdate = await request({ state: 'APPROVED', submittedAt: minutesAgo(40), fieldChanges: note('y') });
      expect(await mine()).toEqual([paper]);
      expect(await mine({ updatesOnly: true })).toEqual([]);
      // Another update sent back, then a later paper: the paper is answered, the update is not.
      const update2 = await sentBack({ fieldChanges: note('z') }, 35);
      const laterPaper = await request({ state: 'APPROVED', submittedAt: minutesAgo(30), ...idPaper() });
      expect(await mine()).toEqual([update2]);
      expect(await mine({ papersOnly: true })).toEqual([]);
      expect(await returned.countOpenReturned(prisma, w.salesman)).toBe(1);
      // A draft of either kind answers nothing.
      await request({ state: 'DRAFT', submittedAt: minutesAgo(1), fieldChanges: note('d') });
      expect(await mine()).toEqual([update2]);
      expect(new Set([laterUpdate, laterPaper]).size).toBe(2);
    });

    it('a Manager’s own sent-back paper is his to find, and nobody else’s', async () => {
      const paper = await sentBack({ submittedById: w.manager, ...idPaper() }, 20);
      expect(await returned.openReturnedIds(prisma, w.manager, { papersOnly: true })).toEqual([paper]);
      expect(await returned.openReturnedIds(prisma, w.salesman, { papersOnly: true })).not.toContain(paper);
    });

    /** Requests of his with these papers, one page each. */
    const carrying = (...kinds: Parameters<typeof papersLib.renewedPapersLabel>[0][number]['kind'][]) => ({
      attachmentChanges: stored(kinds.map((kind) => ({ kind, attachmentIds: [`zz${kind}`] }))),
    });
    /** A customer of its own, so that no other test's request is a later one. */
    async function customer(): Promise<string> {
      n += 1;
      const { id } = await prisma.customer.create({
        data: { nmwcCode: `${w.sfx.toUpperCase()}-B${n}`, legalName: `ZZ Paper ${n} ${w.sfx}`, paymentTerms: 'CREDIT' },
        select: { id: true },
      });
      w.customers.push(id);
      return id;
    }

    it('waits for each of its papers on its own, and several later requests answer it together', async () => {
      const customerId = await customer();
      const old = await sentBack({ customerId, ...carrying('TAX_CARD', 'ID_CARD', 'VAT_CERT') }, 60);
      const left = async () => {
        const list = await returned.openReturnedIds(prisma, w.salesman, { customerId });
        const kinds = await returned.papersStillToSend(prisma, w.salesman, [old]);
        // The list and its words are one answer.
        expect(kinds.has(old)).toBe(list.includes(old));
        return kinds.get(old);
      };
      const later = (over: EditData, at: number) => request({ customerId, state: 'APPROVED', submittedAt: minutesAgo(at), ...over });
      expect(await left()).toEqual(['ID_CARD', 'VAT_CERT', 'TAX_CARD']);

      await later(carrying('MEMBERSHIP_CERT'), 50);
      // Not his, not sent, not later, not this customer's, and not a paper.
      await later({ submittedById: w.manager, ...carrying('ID_CARD', 'VAT_CERT', 'TAX_CARD') }, 49);
      await later({ state: 'DRAFT', ...carrying('ID_CARD', 'VAT_CERT', 'TAX_CARD') }, 48);
      await later(carrying('ID_CARD', 'VAT_CERT', 'TAX_CARD'), 61);
      await later({ customerId: w.customer, ...carrying('ID_CARD', 'VAT_CERT', 'TAX_CARD') }, 47);
      await later({ fieldChanges: note('x') }, 46);
      // Nor one that a merge closed: undecided, and its pages were taken away with it.
      await later({ state: 'REJECTED', ...carrying('ID_CARD', 'VAT_CERT', 'TAX_CARD') }, 46);
      expect(await left()).toEqual(['ID_CARD', 'VAT_CERT', 'TAX_CARD']);

      // Whatever became of the later one: approved, waiting, sent back.
      await later(carrying('VAT_CERT', 'MEMBERSHIP_CERT'), 45);
      expect(await left()).toEqual(['ID_CARD', 'TAX_CARD']);
      await later({ state: 'SUBMITTED', ...carrying('TAX_CARD') }, 44);
      expect(await left()).toEqual(['ID_CARD']);
      const second = await sentBack({ customerId, submittedAt: minutesAgo(43), ...carrying('ID_CARD') }, 40);
      expect(await left()).toBeUndefined();
      expect(await returned.openReturnedIds(prisma, w.salesman, { customerId })).toEqual([second]);
    });

    it('a paper that cannot be read by name waits until he clears it, and breaks no list', async () => {
      const customerId = await customer();
      const one = papersLib.renewedPaperEntries([{ kind: 'ID_CARD', attachmentIds: ['zzp1'] }])[0]!;
      const nameless = Object.fromEntries(Object.entries(one).filter(([key]) => key !== 'kind'));
      const odd = await sentBack({ customerId, attachmentChanges: [one, nameless, { ...one, kind: 'PASSPORT' }, 'zz', null] as never }, 60);
      // Values that are no list at all, beside it in the same lists (Postgres may look at any of them first).
      const notLists = [Prisma.JsonNull, { ...one }, JSON.stringify([one])];
      const plain: string[] = [];
      for (const [i, value] of notLists.entries()) plain.push(await sentBack({ customerId, attachmentChanges: value as never }, 55 - i));
      const mine = () => returned.openReturnedIds(prisma, w.salesman, { customerId });
      expect(await mine()).toEqual([...plain].reverse().concat(odd));
      expect(await returned.papersStillToSend(prisma, w.salesman, [odd, ...plain])).toEqual(new Map([[odd, ['ID_CARD']]]));

      // Every paper there is: it still says that something of it was never sent.
      await request({ customerId, state: 'APPROVED', submittedAt: minutesAgo(30), ...carrying('ID_CARD', 'MEMBERSHIP_CERT', 'VAT_CERT', 'TAX_CARD') });
      expect(await returned.papersStillToSend(prisma, w.salesman, [odd, ...plain])).toEqual(new Map([[odd, []]]));
      expect(await mine()).toContain(odd);
      await prisma.auditLog.create({
        data: { actorId: w.salesman, action: 'UPDATE', entityType: 'CustomerEdit', entityId: odd, reason: returned.RETURNED_CLEARED_REASON },
      });
      expect(await mine()).toEqual([...plain].reverse());
      expect(await returned.papersStillToSend(prisma, w.salesman, [odd, ...plain])).toEqual(new Map());
    });

    it('names the papers of his own sent-back papers only', async () => {
      const customerId = await customer();
      const paper = await sentBack({ customerId, ...carrying('VAT_CERT') }, 60);
      const update = await sentBack({ customerId, fieldChanges: note('x') }, 50);
      const waits = await request({ customerId, state: 'SUBMITTED', submittedAt: minutesAgo(90), ...carrying('ID_CARD') });
      const all = [update, waits, paper];
      expect(await returned.papersStillToSend(prisma, w.salesman, all)).toEqual(new Map([[paper, ['VAT_CERT']]]));
      expect(await returned.papersStillToSend(prisma, w.manager, all)).toEqual(new Map());
      expect(await returned.papersStillToSend(prisma, w.salesman, [])).toEqual(new Map());
      // Nobody is asked for the papers of a customer that is archived.
      await prisma.customer.update({ where: { id: customerId }, data: { deletedAt: new Date() } });
      expect(await returned.papersStillToSend(prisma, w.salesman, all)).toEqual(new Map());
      expect(await returned.openReturnedIds(prisma, w.salesman, { customerId })).toEqual([]);
    });
  });

  /** A waiting renewal of the ID card (two pages) and the tax card, with pages of both on file. */
  async function waiting(over: EditData = {}) {
    const file = {
      idA: await page('ID_CARD', { customerId: w.customer }),
      idB: await page('ID_CARD', { customerId: w.customer }),
      tax: await page('TAX_CARD', { customerId: w.customer }),
    };
    const fresh = { p1: await page('ID_CARD'), p2: await page('ID_CARD'), t1: await page('TAX_CARD') };
    const papers = [
      // Not the order they were uploaded in.
      { kind: 'ID_CARD' as const, attachmentIds: [fresh.p2, fresh.p1] },
      { kind: 'TAX_CARD' as const, attachmentIds: [fresh.t1] },
    ];
    const chain = chains.renewedPaperChain('SALESMAN');
    const editId = await request({
      state: 'SUBMITTED',
      attachmentChanges: stored(papers),
      approvalChain: chains.freezePaperChain(chain) as never,
      currentStepIndex: 0,
      pendingRole: chain[0]!.role,
      slaDueAt: chains.stepDeadline(new Date(), chain[0]!.slaHours),
      ...over,
    });
    await prisma.attachment.updateMany({ where: { id: { in: Object.values(fresh) } }, data: { editId } });
    return { editId, file, fresh, papers };
  }
  const pagesOf = (r: { editId: string; papers: Parameters<typeof papersDb.renewedPaperPages>[1]['papers'] }) =>
    papersDb.renewedPaperPages(prisma, { editId: r.editId, customerId: w.customer, papers: r.papers });
  const ids = (...list: string[]) => list.map((id) => ({ id }));

  it('the pages of a renewal: live, the new as sent, and the ones on file without its own', async () => {
    const r = await waiting();
    // Not on file: a removed page, another kind, another customer's, and one nobody claimed.
    await page('ID_CARD', { customerId: w.customer, deletedAt: new Date() });
    await page('VAT_CERT', { customerId: w.customer });
    await page('ID_CARD');
    expect(await pagesOf(r)).toEqual([
      { kind: 'ID_CARD', newPages: ids(r.fresh.p2, r.fresh.p1), currentPages: ids(r.file.idA, r.file.idB) },
      { kind: 'TAX_CARD', newPages: ids(r.fresh.t1), currentPages: ids(r.file.tax) },
    ]);

    // A page on file that came with an earlier request (its editId is set) is on
    // file like any other, and a merge can leave more than four.
    const extra: string[] = [];
    for (let i = 0; i < 4; i++) extra.push(await page('ID_CARD', { customerId: w.customer }));
    const earlier = await request({ state: 'APPROVED' });
    await prisma.attachment.update({ where: { id: extra[0]! }, data: { editId: earlier } });
    expect((await pagesOf(r))[0]!.currentPages).toEqual(ids(r.file.idA, r.file.idB, ...extra));

    // Filed: the old pages gone, the new ones on the customer and still of this request.
    await prisma.attachment.updateMany({ where: { id: { in: [r.file.idA, r.file.idB, ...extra] } }, data: { deletedAt: new Date() } });
    await prisma.attachment.updateMany({ where: { id: { in: [r.fresh.p1, r.fresh.p2] } }, data: { customerId: w.customer } });
    expect((await pagesOf(r))[0]).toEqual({ kind: 'ID_CARD', newPages: ids(r.fresh.p2, r.fresh.p1), currentPages: [] });
  });

  describe('a decision is bound to the pages shown', () => {
    const viewNow = async (r: Awaited<ReturnType<typeof waiting>>) => {
      const row = await prisma.customerEdit.findUniqueOrThrow({ where: { id: r.editId } });
      return { row, view: token.decisionView(row, papersLib.renewedPaperPagesTokenIds(await pagesOf(r))) };
    };
    const decide = (row: Parameters<typeof token.assertGuaranteesAsViewed>[1], view: Parameters<typeof token.assertGuaranteesAsViewed>[2]) =>
      prisma.$transaction((tx) => token.assertGuaranteesAsViewed(tx, row, view));
    const remove = (id: string) => prisma.attachment.update({ where: { id }, data: { deletedAt: new Date() } });

    it('as shown: passes. Either set changed since: refused', async () => {
      const r = await waiting();
      const { row, view } = await viewNow(r);
      await decide(row, view);

      await remove(r.file.idB);
      await expect(decide(row, view)).rejects.toMatchObject({ code: 'STALE_VIEW' });
      const again = await viewNow(r);
      await decide(again.row, again.view);

      await remove(r.fresh.p1);
      await expect(decide(again.row, again.view)).rejects.toMatchObject({ code: 'STALE_VIEW' });
      const third = await viewNow(r);
      await page('TAX_CARD', { customerId: w.customer });
      await expect(decide(third.row, third.view)).rejects.toMatchObject({ code: 'STALE_VIEW' });
      // A page of a paper the request does not renew is none of its business.
      const fourth = await viewNow(r);
      await page('VAT_CERT', { customerId: w.customer });
      await decide(fourth.row, fourth.view);
    });

    it('waits for no page another transaction holds: Remove locks the customer and the page, then the request', async () => {
      const r = await waiting();
      const { row, view } = await viewNow(r);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const ready = new Promise<void>((resolve) => (locked = resolve));
      const remover = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Customer" WHERE "id" = ${w.customer} FOR UPDATE`;
          await tx.$queryRaw`SELECT "id" FROM "Attachment" WHERE "id" IN (${r.file.idA}, ${r.fresh.p1}) FOR UPDATE`;
          locked();
          await held;
        },
        { timeout: 30_000 }
      );
      await ready;
      try {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
          await token.assertGuaranteesAsViewed(tx, row, view);
        });
      } finally {
        release();
        await remover;
      }
    });

    it('through the real service: a stale page decides nothing; the page as it is sends it to the Accountant', async () => {
      const { approveEditAction } = await import('@/services/edits');
      const { freshDecisionToken } = await import('../support/decision-token');
      const r = await waiting();
      current = { id: w.manager, role: 'MANAGER', username: w.manager };
      const approve = (decisionToken: string) => {
        const fd = new FormData();
        fd.set('editId', r.editId);
        fd.set('decisionToken', decisionToken);
        return approveEditAction(fd);
      };
      const shown = await freshDecisionToken(prisma, r.editId);
      await remove(r.file.tax);
      expect(await approve(shown)).toMatchObject({ ok: false, code: 'STALE_VIEW' });
      expect(await prisma.customerEdit.findUniqueOrThrow({ where: { id: r.editId } })).toMatchObject({
        state: 'SUBMITTED',
        currentStepIndex: 0,
        pendingRole: 'SUPERVISOR',
      });
      const ok = await approve(await freshDecisionToken(prisma, r.editId));
      expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true });
      expect(await prisma.customerEdit.findUniqueOrThrow({ where: { id: r.editId } })).toMatchObject({
        state: 'SUBMITTED',
        currentStepIndex: 1,
        pendingRole: 'ACCOUNTANT',
      });
      // Nothing is filed before the last step.
      expect((await pagesOf(r))[0]!.currentPages).toEqual(ids(r.file.idA, r.file.idB));
      current = null;
    });

    it('through the real service: one that cannot be read is neither approved nor sent back', async () => {
      const { approveEditAction, rejectEditAction } = await import('@/services/edits');
      const r = await waiting({ fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] as never });
      const row = await prisma.customerEdit.findUniqueOrThrow({ where: { id: r.editId } });
      current = { id: w.manager, role: 'MANAGER', username: w.manager };
      for (const [run, extra] of [
        [approveEditAction, {}],
        [rejectEditAction, { reason: 'Not a clear picture.', category: 'wrong_info' }],
      ] as const) {
        const fd = new FormData();
        for (const [k, v] of Object.entries({ editId: r.editId, decisionToken: token.decisionTokenFor(row, []), ...extra })) fd.set(k, v);
        expect(await run(fd)).toMatchObject({
          ok: false,
          code: 'RENEWED_PAPER_UNREADABLE',
          message: papersLib.RENEWED_PAPER_UNREADABLE_MESSAGE,
        });
      }
      expect(await prisma.customerEdit.findUniqueOrThrow({ where: { id: r.editId } })).toMatchObject({ state: 'SUBMITTED', currentStepIndex: 0 });
      current = null;
    });
  });

  it('the release: this request’s live pages that are on nothing, and no other', async () => {
    const { releaseRenewedPaperPages } = await import('@/lib/renewed-papers-apply');
    const { withChangeContext, src } = await import('@/lib/change-context');
    const r = await waiting();
    const other = await request();
    const othersPage = await page('ID_CARD', { editId: other });
    const filed = await page('TAX_CARD', { editId: r.editId, customerId: w.customer });
    const gone = await page('TAX_CARD', { editId: r.editId, deletedAt: new Date(Date.UTC(2026, 0, 2)) });
    const now = new Date();
    const env = { actorId: w.salesman, ip: null, userAgent: null };
    const released = await withChangeContext(prisma, { actorId: w.salesman, source: src.edit(r.editId) }, (tx) =>
      releaseRenewedPaperPages(tx, env, { editId: r.editId, now, reason: 'released: a test', keepIds: [r.fresh.p2] })
    );
    expect(released).toEqual([r.fresh.p1, r.fresh.t1].sort());

    const after = await prisma.attachment.findMany({
      where: { id: { in: [...Object.values(r.fresh), ...Object.values(r.file), othersPage, filed, gone] } },
      select: { id: true, deletedAt: true, editId: true, hash: true },
    });
    const at = (id: string) => after.find((a) => a.id === id)!;
    for (const id of released) {
      expect(at(id)).toMatchObject({ deletedAt: now, editId: r.editId });
      expect(at(id).hash).not.toBeNull();
    }
    for (const id of [r.fresh.p2, ...Object.values(r.file), othersPage, filed]) expect(at(id).deletedAt, id).toBeNull();
    expect(at(gone).deletedAt).toEqual(new Date(Date.UTC(2026, 0, 2)));

    const audits = await prisma.auditLog.findMany({
      where: { entityType: 'Attachment', action: 'SOFT_DELETE', entityId: { in: w.attachments } },
      orderBy: { entityId: 'asc' },
    });
    expect(audits.map((a) => [a.entityId, a.reason, (a.before as { editId: string }).editId])).toEqual(
      released.map((id) => [id, 'released: a test', r.editId])
    );
    // A second release finds only what was kept.
    const rest = await withChangeContext(prisma, { actorId: w.salesman, source: src.edit(r.editId) }, (tx) =>
      releaseRenewedPaperPages(tx, env, { editId: r.editId, now: new Date(), reason: 'released: a test' })
    );
    expect(rest).toEqual([r.fresh.p2]);
  });

  it('the release of some papers: the pages of the others stay where they are (owner rule 12)', async () => {
    const { releaseRenewedPaperPages } = await import('@/lib/renewed-papers-apply');
    const { withChangeContext, src } = await import('@/lib/change-context');
    const r = await waiting();
    const env = { actorId: w.salesman, ip: null, userAgent: null };
    const release = (over: { kinds?: Array<'ID_CARD' | 'TAX_CARD' | 'VAT_CERT'>; keepIds?: string[] }) =>
      withChangeContext(prisma, { actorId: w.salesman, source: src.edit(r.editId) }, (tx) =>
        releaseRenewedPaperPages(tx, env, { editId: r.editId, now: new Date(), reason: 'released: a test', ...over })
      );
    const live = async () =>
      (await prisma.attachment.findMany({ where: { editId: r.editId, deletedAt: null }, select: { id: true } })).map((a) => a.id).sort();
    expect(await release({ kinds: ['VAT_CERT'] })).toEqual([]);
    // No paper named is no paper, never every paper.
    expect(await release({ kinds: [] })).toEqual([]);
    expect(await live()).toEqual(Object.values(r.fresh).sort());
    expect(await release({ kinds: ['TAX_CARD', 'VAT_CERT'] })).toEqual([r.fresh.t1]);
    expect(await live()).toEqual([r.fresh.p1, r.fresh.p2].sort());
    expect(await release({ kinds: ['ID_CARD'], keepIds: [r.fresh.p1] })).toEqual([r.fresh.p2]);
    expect(await live()).toEqual([r.fresh.p1]);
    // The pages on file are none of it.
    expect(await prisma.attachment.count({ where: { id: { in: Object.values(r.file) }, deletedAt: null } })).toBe(3);
  });

  it('an Accountant’s queue: the requests of his regions, and on a customer of two regions the ones he may decide', async () => {
    const { accountantQueueWhere } = await import('@/lib/accountant-queue');
    const queue = async (regions: string[]) =>
      (
        await prisma.customerEdit.findMany({
          where: { AND: [await accountantQueueWhere(prisma, regions), { customerId: { in: w.customers } }] },
          select: { id: true },
        })
      ).map((e) => e.id);
    const atAccountant = { currentStepIndex: 1, pendingRole: 'ACCOUNTANT' as const };
    const { editId } = await waiting(atAccountant);
    expect(await queue([w.regionA])).toEqual([editId]);
    expect(await queue([w.regionB])).toEqual([]);
    expect(await queue([])).toEqual([]);

    // A shop in the other region too: the paper was sent from region A, and stays its Accountant's.
    const routeB = (await prisma.route.create({ data: { code: `${w.sfx.toUpperCase()}RB`, name: `route B ${w.sfx}`, regionId: w.regionB } })).id;
    w.routes.push(routeB);
    const shopB = (
      await prisma.branch.create({
        data: {
          customerId: w.customer,
          branchCode: `${w.sfx.toUpperCase()}-C-02`,
          branchName: 'ZZ shop two',
          routeId: routeB,
          regionId: w.regionB,
          address: 'ZZ Way 2, synthetic',
          status: 'ACTIVE',
        },
      })
    ).id;
    w.branches.push(shopB);
    expect(await queue([w.regionA])).toEqual([editId]);
    expect(await queue([w.regionB])).toEqual([]);
    expect(await queue([w.regionA, w.regionB])).toEqual([editId]);
    // At the Manager's step it is in no Accountant's queue.
    await prisma.customerEdit.update({ where: { id: editId }, data: { currentStepIndex: 0, pendingRole: 'SUPERVISOR' } });
    expect(await queue([w.regionA])).toEqual([]);
  });
});
