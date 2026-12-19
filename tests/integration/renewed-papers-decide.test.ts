// @vitest-environment node
/**
 * Renewed credit papers (owner decisions 2026-12-19) on Postgres: DECIDING one,
 * through the real actions. The requests are inserted as the submit leaves them.
 *
 *   - the region's Manager, then its Accountant; a Manager's own goes to the
 *     Accountant alone; nobody decides his own, or two steps of one request;
 *   - the last approval puts exactly the pages sent on file, in the place of
 *     exactly the live pages of those papers, and touches nothing else of the
 *     customer: two papers at once, no old page, two customers' pages after a merge;
 *   - whatever is refused writes nothing, and the request can still be sent back:
 *     a page that changed after the approver's page was opened, an unreadable
 *     request, one with nothing in it, a customer on cash, archived or merged;
 *   - nobody removes a page of a waiting request; Clear and a merge release pages;
 *   - two approvers, and a Remove against an approval, at the same moment: in both
 *     orders with the wait proven, and many times over with every timing. One
 *     answer each, never a deadlock, never half a paper;
 *   - bulk approval refuses a paper, bulk rejection does not;
 *   - who is told what at each point. The on-file note has no request.
 *
 *   RUN_RENEWED_PAPERS=1 node scripts/qa/run-with-env.mjs vitest run tests/integration/renewed-papers-decide.test.ts
 *
 * Synthetic rows only (the accountability world), removed again, history included.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient, type AttachmentKind, type Prisma, type Role } from '@prisma/client';
import type { CreditDocumentKind } from '@/lib/credit-documents';
import { PHOTO_IN_REVIEW_MESSAGE } from '@/lib/photo-attach';
import type { RenewedPaper } from '@/lib/renewed-papers';
import {
  assertNotProductionEnv,
  buildWorld,
  submittedUpdate,
  tearDownWorld,
  type World,
} from '../support/accountability-fixture';
import { freshDecisionToken } from '../support/decision-token';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 240_000 });
const ENABLED = process.env.RUN_RENEWED_PAPERS === '1' && !!process.env.DATABASE_URL;
/** How many times each race is run, every time with another head start. */
const ROUNDS = 40;

// Who is signed in, per call and not per file: the races need two people at once.
const signedIn = new AsyncLocalStorage<{ id: string; role: string; username: string }>();
vi.mock('@/lib/auth', () => ({
  auth: async () => {
    const user = signedIn.getStore();
    return user ? { user } : null;
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

describe.skipIf(!ENABLED)('renewed credit papers: deciding one', () => {
  let prisma: PrismaClient;
  /** A connection of its own, to hold a lock the actions then wait for. */
  let holder: PrismaClient;
  let edits: typeof import('@/services/edits');
  let photos: typeof import('@/services/photos');
  let papersLib: typeof import('@/lib/renewed-papers');
  let apply: typeof import('@/lib/renewed-papers-apply');
  let chains: typeof import('@/lib/approval-chains');
  let token: typeof import('@/lib/decision-token');
  let w: World;
  const who = { accountant: '', accountant2: '', accountantB: '', manager2: '', managerB: '', managerOff: '', stewardOff: '' };
  /** Every active Steward: the seeded ones are told as well as the world's. */
  let stewards: string[] = [];
  let n = 0;

  type Cust = { id: string; branch: string; name: string; code: string };
  type Sent = { editId: string; customer: Cust; papers: RenewedPaper[]; pageIds: string[] };

  async function user(name: string, role: Role, over: Partial<Prisma.UserUncheckedCreateInput> = {}): Promise<string> {
    const { id } = await prisma.user.create({
      data: { username: `${w.sfx}.${name}`, fullName: `ZZ ${name}`, role, passwordHash: 'x', ...over },
      select: { id: true },
    });
    w.users.push(id);
    return id;
  }
  /** A credit customer with one shop on the salesman's route. */
  async function customer(over: Partial<Prisma.CustomerUncheckedCreateInput> = {}): Promise<Cust> {
    n += 1;
    const code = `${w.sfx.toUpperCase()}-${n}`;
    const c = await prisma.customer.create({
      data: { nmwcCode: code, legalName: `ZZ Paper ${w.sfx} ${n}`, paymentTerms: 'CREDIT', creditLimit: 500, paymentTermDays: 30, ...over },
      select: { id: true, legalName: true },
    });
    const b = await prisma.branch.create({
      data: {
        customerId: c.id,
        branchCode: `${code}-01`,
        branchName: 'ZZ shop',
        routeId: w.route,
        regionId: w.regionA,
        address: 'ZZ Way 1, synthetic',
        status: 'ACTIVE',
      },
      select: { id: true },
    });
    w.customers.push(c.id);
    w.branches.push(b.id);
    return { id: c.id, branch: b.id, name: c.legalName, code };
  }
  async function page(kind: AttachmentKind, over: Partial<Prisma.AttachmentUncheckedCreateInput> = {}): Promise<string> {
    n += 1;
    const { id } = await prisma.attachment.create({
      data: {
        kind,
        r2Key: `synthetic/${w.sfx}/${n}.jpg`,
        mimeType: 'image/jpeg',
        bytes: 1,
        capturedById: w.salesman,
        capturedAt: new Date(),
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
        hash: `${w.sfx}-${n}`,
        ...over,
      },
      select: { id: true },
    });
    w.attachments.push(id);
    return id;
  }
  async function pages(count: number, kind: AttachmentKind, over: Partial<Prisma.AttachmentUncheckedCreateInput> = {}) {
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(await page(kind, over));
    return out;
  }
  const onFile = (c: Cust, kind: AttachmentKind, count: number) => pages(count, kind, { customerId: c.id });

  /** A renewal waiting for its first decision, as the submit leaves it (lib/renewed-papers.ts). */
  async function send(
    c: Cust,
    counts: Partial<Record<CreditDocumentKind, number>>,
    by: { id: string; role: 'SALESMAN' | 'MANAGER' } = { id: w.salesman, role: 'SALESMAN' },
    over: Partial<Prisma.CustomerEditUncheckedCreateInput> = {}
  ): Promise<Sent> {
    const papers: RenewedPaper[] = [];
    for (const [kind, count] of Object.entries(counts) as Array<[CreditDocumentKind, number]>) {
      // Sent in another order than they were taken.
      papers.push({ kind, attachmentIds: (await pages(count, kind, { capturedById: by.id })).reverse() });
    }
    const chain = chains.renewedPaperChain(by.role);
    const step = chain[(over.currentStepIndex as number | undefined) ?? 0]!;
    const now = new Date();
    const { id: editId } = await prisma.customerEdit.create({
      data: {
        process: 'UPDATE',
        target: 'CUSTOMER',
        customerId: c.id,
        state: 'SUBMITTED',
        submittedById: by.id,
        submittedAt: now,
        fieldChanges: [],
        attachmentChanges: papersLib.renewedPaperEntries(papers) as unknown as Prisma.InputJsonValue,
        paymentTermsAtSubmit: 'CREDIT',
        submitGate: { v: 1, branchIds: [c.branch] },
        approvalChain: chains.freezePaperChain(chain) as unknown as Prisma.InputJsonValue,
        currentStepIndex: 0,
        pendingRole: step.role,
        stageEnteredAt: now,
        slaDueAt: chains.stepDeadline(now, step.slaHours),
        ...over,
      },
      select: { id: true },
    });
    const pageIds = papersLib.renewedPaperIds(papers);
    await prisma.attachment.updateMany({ where: { id: { in: pageIds } }, data: { editId } });
    return { editId, customer: c, papers, pageIds };
  }
  /** One a salesman sent that a Manager has passed, waiting for the Accountant; or a Manager's own. */
  const atTheAccountant = (c: Cust, counts: Parameters<typeof send>[1]) =>
    send(c, counts, undefined, { currentStepIndex: 1 });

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
  const opened = (r: { editId: string }) => freshDecisionToken(prisma, r.editId);
  /** Decided on the page as it is now, unless an older one is given. */
  const approve = async (id: string, r: { editId: string }, decisionToken?: string) => {
    const fd = form({ editId: r.editId, decisionToken: decisionToken ?? (await opened(r)) });
    return as(id, () => edits.approveEditAction(fd));
  };
  const reject = async (id: string, r: { editId: string }, decisionToken?: string) => {
    const fd = form({
      editId: r.editId,
      decisionToken: decisionToken ?? (await opened(r)),
      reason: 'The photo is not readable',
      category: 'photos',
    });
    return as(id, () => edits.rejectEditAction(fd));
  };
  const remove = (id: string, attachmentId: string) => as(id, () => photos.detachPhotoAction({ attachmentId }));
  const clear = (id: string, r: Sent) => as(id, () => edits.clearReturnedEditAction({ editId: r.editId }));

  /** All that a refused decision must leave alone. A lost race may add its own CONFLICT row (gap 22). */
  async function standing(r: Sent) {
    const held = await prisma.attachment.findMany({
      where: { OR: [{ customerId: r.customer.id }, { editId: r.editId }] },
      orderBy: { id: 'asc' },
    });
    const about = [r.editId, r.customer.id, r.customer.branch, ...held.map((p) => p.id)];
    return {
      request: await prisma.customerEdit.findUniqueOrThrow({ where: { id: r.editId }, include: { steps: { orderBy: { id: 'asc' } } } }),
      customer: await prisma.customer.findUniqueOrThrow({ where: { id: r.customer.id }, include: { branches: true } }),
      held,
      trail: await prisma.auditLog.count({ where: { entityId: { in: about }, action: { not: 'CONFLICT' } } }),
      notes: await prisma.notification.count({ where: { OR: [{ editId: r.editId }, { customerId: r.customer.id }] } }),
    };
  }
  async function refused(r: Sent, go: () => Promise<{ ok: boolean }>, why: { code: string; message?: string }) {
    const before = await standing(r);
    expect(await go()).toMatchObject({ ok: false, ...why });
    expect(await standing(r)).toEqual(before);
  }
  const rowsOf = async (ids: string[]) => {
    const rows = await prisma.attachment.findMany({ where: { id: { in: ids } } });
    return ids.map((id) => rows.find((r) => r.id === id)!);
  };
  /** What a paper's file holds now, oldest first. */
  const fileOf = async (c: { id: string }, kind: AttachmentKind) =>
    (
      await prisma.attachment.findMany({
        where: { customerId: c.id, kind, deletedAt: null },
        select: { id: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })
    ).map((a) => a.id);
  const stateOf = (r: { editId: string }) =>
    prisma.customerEdit.findUniqueOrThrow({
      where: { id: r.editId },
      select: { state: true, currentStepIndex: true, pendingRole: true },
    });
  const trailOf = (where: Prisma.AuditLogWhereInput) => prisma.auditLog.findMany({ where, orderBy: [{ at: 'asc' }, { id: 'asc' }] });

  type Note = { to: string; kind: string; title: string; body: string; editId: string | null; customerId: string | null };
  async function notesOf(r: Sent): Promise<Note[]> {
    const rows = await prisma.notification.findMany({
      where: { OR: [{ editId: r.editId }, { customerId: r.customer.id }] },
      select: { userId: true, kind: true, title: true, body: true, editId: true, customerId: true },
    });
    return rows.map(({ userId, ...note }) => ({ to: userId, ...note }));
  }
  /** The notes one action wrote, by whom they are to. */
  async function told(r: Sent, go: () => Promise<{ ok: boolean }>): Promise<Note[]> {
    const before = await notesOf(r);
    expect(await go()).toEqual({ ok: true, data: undefined });
    const after = await notesOf(r);
    for (const note of before) {
      const i = after.findIndex((a) => JSON.stringify(a) === JSON.stringify(note));
      expect(i).toBeGreaterThanOrEqual(0);
      after.splice(i, 1);
    }
    return after;
  }
  const to = (notes: Note[], title: string) => notes.filter((x) => x.title === title).map((x) => x.to).sort();

  beforeAll(async () => {
    assertNotProductionEnv();
    ({ prisma } = await import('@/lib/db'));
    holder = new PrismaClient();
    edits = await import('@/services/edits');
    photos = await import('@/services/photos');
    papersLib = await import('@/lib/renewed-papers');
    apply = await import('@/lib/renewed-papers-apply');
    chains = await import('@/lib/approval-chains');
    token = await import('@/lib/decision-token');
    w = await buildWorld(prisma, 'decide');
    // No Supervisor accounts: a region's Managers act on that step (lib/permissions.ts).
    await prisma.user.update({ where: { id: w.salesman }, data: { supervisorId: null } });
    const over = (id: string) => ({ managedRegions: { connect: { id } } });
    who.accountant = await user('acc1', 'ACCOUNTANT', over(w.regionA));
    who.accountant2 = await user('acc2', 'ACCOUNTANT', over(w.regionA));
    who.accountantB = await user('accb', 'ACCOUNTANT', over(w.regionB));
    who.manager2 = await user('m2', 'MANAGER', over(w.regionA));
    who.managerB = await user('mb', 'MANAGER', over(w.regionB));
    who.managerOff = await user('moff', 'MANAGER', { ...over(w.regionA), isActive: false });
    who.stewardOff = await user('stwoff', 'STEWARD', { isActive: false });
    stewards = (await prisma.user.findMany({ where: { role: 'STEWARD', isActive: true }, select: { id: true } })).map((u) => u.id);
    expect(stewards).toContain(w.steward);
  });

  afterAll(async () => {
    await holder?.$disconnect();
    if (!prisma || !w) return;
    // The on-file note names no request, and the seeded Stewards are not the world's.
    await prisma.notification.deleteMany({ where: { customerId: { in: w.customers } } });
    await tearDownWorld(prisma, w);
    await prisma.$disconnect();
  });

  it('the region’s Manager, then its Accountant: the paper goes on file at the last step, and nothing else of the customer moves', async () => {
    const c = await customer();
    const old = await onFile(c, 'ID_CARD', 2);
    const r = await send(c, { ID_CARD: 3 });
    const start = await standing(r);

    // Not the Accountant yet, not another region's Manager, not the Steward.
    for (const id of [who.accountant, who.managerB, w.steward]) {
      await refused(r, () => approve(id, r), { code: 'FORBIDDEN' });
    }
    expect(await approve(w.manager, r)).toEqual({ ok: true, data: undefined });
    expect(await stateOf(r)).toEqual({ state: 'SUBMITTED', currentStepIndex: 1, pendingRole: 'ACCOUNTANT' });
    // The first step moves no page.
    expect((await standing(r)).held).toEqual(start.held);

    for (const id of [who.manager2, who.accountantB]) {
      await refused(r, () => approve(id, r), { code: 'FORBIDDEN' });
    }
    expect(await approve(who.accountant, r)).toEqual({ ok: true, data: undefined });

    expect(await stateOf(r)).toEqual({ state: 'APPROVED', currentStepIndex: 1, pendingRole: null });
    for (const p of await rowsOf(r.pageIds)) {
      // Its request's id stays: it says where the page came from.
      expect(p).toMatchObject({ customerId: c.id, editId: r.editId, deletedAt: null, branchId: null, branchExtraId: null });
    }
    expect((await fileOf(c, 'ID_CARD')).sort()).toEqual([...r.pageIds].sort());
    for (const p of await rowsOf(old)) {
      expect(p).toMatchObject({ customerId: c.id, editId: null, deletedAt: expect.any(Date) });
    }
    // No column of the customer or its shop: no version, score, status or Temix state.
    expect(await prisma.customer.findUniqueOrThrow({ where: { id: c.id }, include: { branches: true } })).toEqual(start.customer);

    const steps = await prisma.editApproval.findMany({ where: { editId: r.editId }, orderBy: { stepIndex: 'asc' } });
    expect(steps.map((s) => [s.stepIndex, s.role, s.decision, s.actorId, s.actorRole, s.authorityBasis])).toEqual([
      [0, 'SUPERVISOR', 'APPROVED', w.manager, 'MANAGER', 'REGION_MANAGER'],
      [1, 'ACCOUNTANT', 'APPROVED', who.accountant, 'ACCOUNTANT', 'REGION_OVERLAP'],
    ]);

    // The trail: one row per page replaced, one on the customer, and the papers on the approval's own.
    const replaced = [...old].sort();
    const removedRows = await trailOf({ action: 'SOFT_DELETE', entityType: 'Attachment', entityId: { in: old } });
    expect(removedRows.map((a) => a.entityId).sort()).toEqual(replaced);
    for (const a of removedRows) {
      const [p] = await rowsOf([a.entityId]);
      expect(a).toMatchObject({
        actorId: who.accountant,
        reason: 'page replaced by a renewed paper',
        source: `edit:${r.editId}`,
        before: {
          kind: 'ID_CARD',
          slot: null,
          customerId: c.id,
          branchId: null,
          editId: null,
          capturedById: w.salesman,
          capturedAt: p!.capturedAt.toISOString(),
          hash: p!.hash,
        },
        after: { replacedBy: r.pageIds, viaEditId: r.editId },
      });
    }
    const [onCustomer, ...more] = await trailOf({ entityType: 'Customer', entityId: c.id });
    expect(more).toEqual([]);
    expect(onCustomer).toMatchObject({
      action: 'UPDATE',
      actorId: who.accountant,
      reason: "renewed paper put on file: Owner's ID card",
      before: { papers: [{ kind: 'ID_CARD', attachmentIds: old }] },
      after: { papers: [{ kind: 'ID_CARD', attachmentIds: r.pageIds }], editId: r.editId },
    });
    const [approval] = await trailOf({ action: 'APPROVE', entityType: 'CustomerEdit', entityId: r.editId });
    expect(approval!.after).toMatchObject({
      customerId: c.id,
      changes: 0,
      fieldChanges: [],
      papers: [{ kind: 'ID_CARD', boundIds: r.pageIds, replacedIds: old }],
    });
    // The database's own history of the photos says who and which request.
    const history = await prisma.attachmentHistory.findMany({ where: { attachmentId: { in: [...old, ...r.pageIds] }, source: `edit:${r.editId}` } });
    expect(history.map((h) => [h.attachmentId, h.actorId]).sort()).toEqual([...old, ...r.pageIds].map((id) => [id, who.accountant]).sort());
  });

  it('a Manager’s own goes to the Accountant alone, and is refused to himself whatever his role is then', async () => {
    const c = await customer();
    const r = await send(c, { TAX_CARD: 1 }, { id: w.manager, role: 'MANAGER' });
    expect(await stateOf(r)).toMatchObject({ currentStepIndex: 0, pendingRole: 'ACCOUNTANT' });
    // Not himself, and not the Manager beside him: there is no Manager's step.
    for (const id of [w.manager, who.manager2]) await refused(r, () => approve(id, r), { code: 'FORBIDDEN' });
    await prisma.user.update({ where: { id: w.manager }, data: { role: 'ACCOUNTANT' } });
    try {
      await refused(r, () => approve(w.manager, r), { code: 'FORBIDDEN' });
      await refused(r, () => reject(w.manager, r), { code: 'FORBIDDEN' });
    } finally {
      await prisma.user.update({ where: { id: w.manager }, data: { role: 'MANAGER' } });
    }
    const notes = await told(r, () => approve(who.accountant, r));
    expect(await fileOf(c, 'TAX_CARD')).toEqual(r.pageIds);
    // He is told once, as its sender, and not also as a Manager of the region.
    expect(to(notes, 'Renewed paper approved')).toEqual([w.manager]);
    expect(to(notes, 'Renewed paper on file')).toEqual([...stewards, who.manager2].sort());
  });

  it('one person never takes two steps of one request', async () => {
    const r = await send(await customer(), { VAT_CERT: 1 });
    expect((await approve(w.manager, r)).ok).toBe(true);
    await prisma.user.update({ where: { id: w.manager }, data: { role: 'ACCOUNTANT' } });
    try {
      await refused(r, () => approve(w.manager, r), { code: 'FORBIDDEN' });
      await refused(r, () => reject(w.manager, r), { code: 'FORBIDDEN' });
    } finally {
      await prisma.user.update({ where: { id: w.manager }, data: { role: 'MANAGER' } });
    }
    expect((await approve(who.accountant, r)).ok).toBe(true);
  });

  it('two papers in one request: the live pages of those papers are replaced, and nothing else', async () => {
    const c = await customer();
    const other = await customer();
    const earlier = new Date(Date.UTC(2026, 0, 5));
    const keep = {
      vat: await page('VAT_CERT', { customerId: c.id }),
      membership: await page('MEMBERSHIP_CERT', { customerId: c.id }),
      signed: await page('CREDIT_FORM', { customerId: c.id }),
      guarantee: await page('GUARANTEE', { customerId: c.id }),
      cr: await page('CR', { customerId: c.id }),
      shop: await page('SHOP', { branchId: c.branch }),
      goneBefore: await page('ID_CARD', { customerId: c.id, deletedAt: earlier }),
      othersId: await page('ID_CARD', { customerId: other.id }),
      loose: await page('ID_CARD'),
    };
    await prisma.customer.update({ where: { id: c.id }, data: { crPhotoId: keep.cr } });
    await prisma.branch.update({ where: { id: c.branch }, data: { shopPhotoId: keep.shop } });
    // Another customer's waiting paper of the same kind, and a sent-back one of this customer.
    const othersWaiting = await send(other, { ID_CARD: 2 });
    const sentBack = await send(c, { TAX_CARD: 1 }, undefined, { state: 'NEEDS_CORRECTION', pendingRole: null, reviewedAt: new Date() });
    const oldId = await onFile(c, 'ID_CARD', 1);
    const oldTax = await onFile(c, 'TAX_CARD', 2);
    const untouched = [...Object.values(keep), ...othersWaiting.pageIds, ...sentBack.pageIds];
    const before = await rowsOf(untouched);

    const r = await atTheAccountant(c, { TAX_CARD: 1, ID_CARD: 4 });
    expect((await approve(who.accountant, r)).ok).toBe(true);

    expect(await rowsOf(untouched)).toEqual(before);
    const [tax, id] = [r.papers[0]!.attachmentIds, r.papers[1]!.attachmentIds];
    expect((await fileOf(c, 'ID_CARD')).sort()).toEqual([...id].sort());
    expect(await fileOf(c, 'TAX_CARD')).toEqual(tax);
    expect((await rowsOf([...oldId, ...oldTax])).every((p) => p.deletedAt !== null)).toBe(true);
    // Named and recorded in the papers' one order, whatever order they were chosen in.
    const [approval] = await trailOf({ action: 'APPROVE', entityId: r.editId });
    expect((approval!.after as { papers: unknown }).papers).toEqual([
      { kind: 'ID_CARD', boundIds: id, replacedIds: oldId },
      { kind: 'TAX_CARD', boundIds: tax, replacedIds: oldTax },
    ]);
    const bodies = new Set((await notesOf(r)).map((x) => x.body));
    expect([...bodies]).toEqual([`${c.name} (${c.code}): renewed Owner's ID card and Tax card are now on file.`]);
  });

  it('a customer with none of these papers on file; then one of them renewed again', async () => {
    const c = await customer();
    const r = await atTheAccountant(c, { ID_CARD: 1, MEMBERSHIP_CERT: 1, VAT_CERT: 1, TAX_CARD: 1 });
    expect((await approve(who.accountant, r)).ok).toBe(true);
    for (const p of r.papers) expect(await fileOf(c, p.kind)).toEqual(p.attachmentIds);
    expect(await trailOf({ action: 'SOFT_DELETE', source: `edit:${r.editId}` })).toEqual([]);
    const [onCustomer] = await trailOf({ entityType: 'Customer', entityId: c.id });
    expect(onCustomer!.before).toEqual({
      papers: ['ID_CARD', 'MEMBERSHIP_CERT', 'VAT_CERT', 'TAX_CARD'].map((kind) => ({ kind, attachmentIds: [] })),
    });
    // The pages this renewal filed are the old ones of the next, which still say where they came from.
    const again = await atTheAccountant(c, { ID_CARD: 2 });
    expect((await approve(who.accountant, again)).ok).toBe(true);
    expect((await fileOf(c, 'ID_CARD')).sort()).toEqual([...again.pageIds].sort());
    const [idCard, ...others] = r.papers;
    for (const p of await rowsOf(idCard!.attachmentIds)) expect(p).toMatchObject({ deletedAt: expect.any(Date), editId: r.editId });
    for (const p of others) expect(await fileOf(c, p.kind)).toEqual(p.attachmentIds);
  });

  it('a customer with a shop in another region too: the region the request came from decides it and is told', async () => {
    const c = await customer();
    const { id: routeB } = await prisma.route.create({
      data: { code: `${w.sfx.toUpperCase()}RB`, name: `ZZ route B ${w.sfx}`, regionId: w.regionB },
    });
    w.routes.push(routeB);
    const { id: shopB } = await prisma.branch.create({
      data: {
        customerId: c.id,
        branchCode: `${c.code}-02`,
        branchName: 'ZZ shop B',
        routeId: routeB,
        regionId: w.regionB,
        address: 'ZZ Way 3, synthetic',
        status: 'ACTIVE',
      },
    });
    w.branches.push(shopB);
    const r = await send(c, { ID_CARD: 1 });
    await refused(r, () => approve(who.managerB, r), { code: 'FORBIDDEN' });
    expect((await approve(w.manager, r)).ok).toBe(true);
    await refused(r, () => approve(who.accountantB, r), { code: 'FORBIDDEN' });
    const notes = await told(r, () => approve(who.accountant, r));
    expect(to(notes, 'Renewed paper on file')).toEqual([...stewards, w.manager, who.manager2].sort());
  });

  it('two customers’ pages after a merge: all of them are replaced', async () => {
    const { mergeCustomersAction } = await import('@/services/duplicates');
    const [winner, loser] = [await customer(), await customer()];
    const ids = [...(await onFile(winner, 'ID_CARD', 4)), ...(await onFile(loser, 'ID_CARD', 3))];
    const r = await atTheAccountant(winner, { ID_CARD: 2 });
    const seen = await opened(r);
    const merged = await as(w.steward, () =>
      mergeCustomersAction(form({ winnerId: winner.id, loserId: loser.id, reason: 'Same shop registered twice' }))
    );
    expect(merged.ok, JSON.stringify(merged)).toBe(true);
    // Three pages joined the file since the page was opened.
    await refused(r, () => approve(who.accountant, r, seen), { code: 'STALE_VIEW' });
    expect((await approve(who.accountant, r)).ok).toBe(true);
    expect((await fileOf(winner, 'ID_CARD')).sort()).toEqual([...r.pageIds].sort());
    expect((await rowsOf(ids)).every((p) => p.deletedAt !== null && p.customerId === winner.id)).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'SOFT_DELETE', entityId: { in: ids }, source: `edit:${r.editId}` } })).toBe(7);
  });

  describe('refused, with nothing written', () => {
    it('an old page that changed after the approver’s page was opened, at either step', async () => {
      const c = await customer();
      const [gone, stays] = await onFile(c, 'ID_CARD', 2);
      const r = await send(c, { ID_CARD: 1 });
      const first = await opened(r);
      // A Manager or the Steward keeps today's Remove of a paper on file.
      expect((await remove(w.steward, gone!)).ok).toBe(true);
      const stale = { code: 'STALE_VIEW', message: token.STALE_VIEW_MESSAGE };
      await refused(r, () => approve(w.manager, r, first), stale);
      await refused(r, () => reject(w.manager, r, first), stale);
      expect((await approve(w.manager, r)).ok).toBe(true);

      const second = await opened(r);
      const added = await page('ID_CARD', { customerId: c.id });
      await refused(r, () => approve(who.accountant, r, second), stale);
      expect((await approve(who.accountant, r)).ok).toBe(true);
      expect(await fileOf(c, 'ID_CARD')).toEqual(r.pageIds);
      // The page the Steward removed is not removed a second time.
      const rows = await trailOf({ entityType: 'Attachment', entityId: { in: [gone!, stays!, added] }, source: `edit:${r.editId}` });
      expect(rows.map((a) => a.entityId).sort()).toEqual([stays!, added].sort());
    });

    it('a page of the request that is gone: stale, then never a part of a paper', async () => {
      const c = await customer();
      const old = await onFile(c, 'ID_CARD', 1);
      const r = await atTheAccountant(c, { ID_CARD: 2 });
      const seen = await opened(r);
      // No screen does this while the request waits; the database could be changed by hand.
      await prisma.attachment.update({ where: { id: r.pageIds[0]! }, data: { deletedAt: new Date() } });
      await refused(r, () => approve(who.accountant, r, seen), { code: 'STALE_VIEW' });
      await refused(r, () => approve(who.accountant, r), {
        code: 'NEEDS_REUPLOAD',
        message: apply.RENEWED_PAPER_PAGES_CHANGED_MESSAGE,
      });
      expect(await fileOf(c, 'ID_CARD')).toEqual(old);
      // It can still be sent back.
      expect((await reject(who.accountant, r)).ok).toBe(true);
      expect(await stateOf(r)).toEqual({ state: 'SUBMITTED', currentStepIndex: 0, pendingRole: 'SUPERVISOR' });
    });

    it('a page the request claims that it was not sent with', async () => {
      const r = await atTheAccountant(await customer(), { ID_CARD: 1 });
      await page('ID_CARD', { editId: r.editId });
      await refused(r, () => approve(who.accountant, r), { code: 'NEEDS_REUPLOAD' });
    });

    it('a request that says it is a renewed paper and cannot be read', async () => {
      const c = await customer();
      for (const entry of [
        { v: 2, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: 'zz1' },
        { v: 1, action: 'RENEWED_PAPER', kind: 'GUARANTEE', attachmentId: 'zz1' },
        { v: 1, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: 'zz1', documentNo: 'zz' },
      ]) {
        const r = await send(c, { ID_CARD: 1 }, undefined, { attachmentChanges: [entry] });
        const why = { code: 'RENEWED_PAPER_UNREADABLE', message: papersLib.RENEWED_PAPER_UNREADABLE_MESSAGE };
        await refused(r, () => approve(w.manager, r), why);
        await refused(r, () => reject(w.manager, r), why);
        await prisma.customerEdit.update({ where: { id: r.editId }, data: { state: 'REJECTED', pendingRole: null } });
      }
    });

    it('an update with nothing in it, which can still be sent back', async () => {
      const r = await send(await customer(), { ID_CARD: 1 }, undefined, {
        attachmentChanges: [],
        approvalChain: chains.freezeChain(chains.resolveChain('UPDATE', 'CREDIT')) as unknown as Prisma.InputJsonValue,
      });
      await refused(r, () => approve(w.manager, r), { code: 'EMPTY_REQUEST' });
      expect((await reject(w.manager, r)).ok).toBe(true);
      expect(await stateOf(r)).toMatchObject({ state: 'NEEDS_CORRECTION' });
    });

    it('a customer that is on cash terms by then', async () => {
      const c = await customer();
      const old = await onFile(c, 'VAT_CERT', 1);
      const r = await send(c, { VAT_CERT: 1 });
      expect((await approve(w.manager, r)).ok).toBe(true);
      await prisma.customer.update({ where: { id: c.id }, data: { paymentTerms: 'CASH', creditLimit: null, paymentTermDays: null } });
      await refused(r, () => approve(who.accountant, r), {
        code: 'RENEWED_PAPER_NOT_CREDIT',
        message: papersLib.RENEWED_PAPER_NOT_CREDIT_MESSAGE,
      });
      expect(await fileOf(c, 'VAT_CERT')).toEqual(old);
      expect((await reject(who.accountant, r)).ok).toBe(true);
    });

    it('a customer that is archived: the archive waits for the request, and one archived anyway is refused', async () => {
      const { archiveCustomerAction } = await import('@/services/customers');
      const c = await customer();
      const r = await atTheAccountant(c, { ID_CARD: 1 });
      await refused(r, () => as(w.steward, () => archiveCustomerAction(form({ customerId: c.id, reason: 'Closed for good' }))), {
        code: 'EDIT_OPEN',
      });
      const seen = await opened(r);
      await prisma.customer.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
      await refused(r, () => approve(who.accountant, r, seen), { code: 'NOT_FOUND' });
      expect((await reject(who.accountant, r, seen)).ok).toBe(true);
    });
  });

  it('a step back, sent back, sent on again: the pages stay with the request until it is cleared', async () => {
    const c = await customer();
    const old = await onFile(c, 'ID_CARD', 1);
    const r = await send(c, { ID_CARD: 2 });
    const held = await rowsOf(r.pageIds);
    expect((await approve(w.manager, r)).ok).toBe(true);
    // The Accountant's refusal goes back to the Manager's step, and he may decide it again.
    expect((await reject(who.accountant, r)).ok).toBe(true);
    expect(await stateOf(r)).toEqual({ state: 'SUBMITTED', currentStepIndex: 0, pendingRole: 'SUPERVISOR' });
    expect((await approve(w.manager, r)).ok).toBe(true);
    // A second refusal at the same step goes to the sender.
    expect((await reject(who.accountant, r)).ok).toBe(true);
    expect(await stateOf(r)).toEqual({ state: 'NEEDS_CORRECTION', currentStepIndex: 0, pendingRole: null });
    expect(await rowsOf(r.pageIds)).toEqual(held);
    expect(await fileOf(c, 'ID_CARD')).toEqual(old);

    // Only his own to clear. Then his pages go, with their own rows, once.
    expect(await clear(w.manager, r)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await clear(w.salesman, r)).toEqual({ ok: true, data: { editId: r.editId } });
    const cleared = await standing(r);
    expect((await rowsOf(r.pageIds)).every((p) => p.deletedAt !== null && p.customerId === null && p.editId === r.editId)).toBe(true);
    const released = await trailOf({ action: 'SOFT_DELETE', entityId: { in: r.pageIds } });
    expect(released.map((a) => [a.entityId, a.actorId, a.reason]).sort()).toEqual(
      r.pageIds.map((id) => [id, w.salesman, 'page of a sent-back renewed paper that its sender cleared']).sort()
    );
    expect(await fileOf(c, 'ID_CARD')).toEqual(old);
    expect(await clear(w.salesman, r)).toEqual({ ok: true, data: { editId: r.editId } });
    expect(await standing(r)).toEqual(cleared);
  });

  it('a Manager’s own that was sent back is his to clear', async () => {
    const r = await send(await customer(), { TAX_CARD: 2 }, { id: w.manager, role: 'MANAGER' });
    expect((await reject(who.accountant, r)).ok).toBe(true);
    expect(await stateOf(r)).toMatchObject({ state: 'NEEDS_CORRECTION' });
    expect((await clear(w.manager, r)).ok).toBe(true);
    expect((await rowsOf(r.pageIds)).every((p) => p.deletedAt !== null)).toBe(true);
  });

  it('Clear of a paper that was sent again leaves the pages alone', async () => {
    const c = await customer();
    const r = await send(c, { ID_CARD: 2 }, undefined, {
      state: 'NEEDS_CORRECTION',
      pendingRole: null,
      submittedAt: new Date(Date.now() - 120_000),
      reviewedAt: new Date(Date.now() - 60_000),
    });
    // The later request took one page with it.
    const again = await send(c, { ID_CARD: 1 });
    await prisma.attachment.update({ where: { id: r.pageIds[0]! }, data: { editId: again.editId } });
    const before = await rowsOf([...r.pageIds, ...again.pageIds]);
    expect((await clear(w.salesman, r)).ok).toBe(true);
    expect(await rowsOf([...r.pageIds, ...again.pageIds])).toEqual(before);
  });

  it('a merge that closes the request releases its new pages, and the pages on file go to the winner', async () => {
    const { mergeCustomersAction } = await import('@/services/duplicates');
    const [winner, loser] = [await customer(), await customer()];
    const old = await onFile(loser, 'ID_CARD', 2);
    const r = await atTheAccountant(loser, { ID_CARD: 2 });
    const seen = await opened(r);
    const merged = await as(w.steward, () =>
      mergeCustomersAction(form({ winnerId: winner.id, loserId: loser.id, reason: 'Same shop registered twice' }))
    );
    expect(merged.ok, JSON.stringify(merged)).toBe(true);
    expect(await stateOf(r)).toMatchObject({ state: 'REJECTED', pendingRole: null });
    expect((await rowsOf(r.pageIds)).every((p) => p.deletedAt !== null && p.customerId === null)).toBe(true);
    const released = await trailOf({ action: 'SOFT_DELETE', entityId: { in: r.pageIds } });
    expect(released.map((a) => [a.entityId, a.actorId, a.reason]).sort()).toEqual(
      r.pageIds.map((id) => [id, w.steward, `page of a renewed paper closed by a merge: ${loser.code} into ${winner.code}`]).sort()
    );
    expect((await fileOf(winner, 'ID_CARD')).sort()).toEqual([...old].sort());
    expect(await approve(who.accountant, r, seen)).toMatchObject({ ok: false, code: 'NOT_PENDING' });
    const note = await prisma.notification.findFirstOrThrow({ where: { editId: r.editId, userId: w.salesman } });
    expect(note).toMatchObject({ kind: 'EDIT_NEEDS_CORRECTION', title: 'Request closed by a merge', customerId: winner.id });
  });

  describe('Remove of a page', () => {
    it('nobody’s while its request waits, at either step; as before once it is sent back', async () => {
      const r = await send(await customer(), { ID_CARD: 2 });
      const why = { code: 'FORBIDDEN', message: papersLib.RENEWED_PAPER_IN_REVIEW_MESSAGE };
      const everyone = [w.salesman, w.manager, who.manager2, w.steward];
      for (const id of everyone) await refused(r, () => remove(id, r.pageIds[0]!), why);
      expect((await approve(w.manager, r)).ok).toBe(true);
      for (const id of everyone) await refused(r, () => remove(id, r.pageIds[0]!), why);
      expect((await reject(who.accountant, r)).ok).toBe(true);
      for (const id of everyone) await refused(r, () => remove(id, r.pageIds[0]!), why);
      expect((await reject(w.manager, r)).ok).toBe(true);
      expect((await remove(w.salesman, r.pageIds[0]!)).ok).toBe(true);
      expect((await remove(w.steward, r.pageIds[1]!)).ok).toBe(true);
    });

    it('a credit document of a new-customer request that waits: a Manager’s or the Steward’s, as before, and not the salesman’s', async () => {
      const c = await customer();
      const r = await send(c, { ID_CARD: 2 }, undefined, {
        process: 'CREATE',
        customerId: null,
        attachmentChanges: [],
        submitGate: undefined,
        approvalChain: chains.freezeChain(chains.resolveChain('CREATE', 'CREDIT')) as unknown as Prisma.InputJsonValue,
        branchDrafts: {
          create: [{ branchName: 'ZZ draft', regionId: w.regionA, routeId: w.route, address: 'ZZ Way 2, synthetic' }],
        },
      });
      await refused(r, () => remove(w.salesman, r.pageIds[0]!), { code: 'FORBIDDEN', message: PHOTO_IN_REVIEW_MESSAGE });
      expect((await remove(w.manager, r.pageIds[0]!)).ok).toBe(true);
      expect((await remove(w.steward, r.pageIds[1]!)).ok).toBe(true);
    });

    it('a page that is on file: a Manager’s or the Steward’s, with today’s audit row, and never the salesman’s', async () => {
      const c = await customer();
      const r = await atTheAccountant(c, { ID_CARD: 2 });
      expect((await approve(who.accountant, r)).ok).toBe(true);
      expect(await remove(w.salesman, r.pageIds[0]!)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      // Also while a later renewal of it waits: only the new pages are held.
      await send(c, { ID_CARD: 1 });
      expect((await remove(w.manager, r.pageIds[0]!)).ok).toBe(true);
      expect((await remove(w.steward, r.pageIds[1]!)).ok).toBe(true);
      const rows = await trailOf({ entityType: 'Attachment', entityId: { in: r.pageIds }, reason: 'photo removed (soft-delete)' });
      expect(rows.map((a) => a.actorId).sort()).toEqual([w.manager, w.steward].sort());
    });
  });

  it('who is told what, at each point', async () => {
    const c = await customer();
    const r = await send(c, { ID_CARD: 1 });
    const about = { editId: r.editId, customerId: c.id };

    const advanced = await told(r, () => approve(w.manager, r));
    expect(to(advanced, 'Approval waiting on you')).toEqual([who.accountant, who.accountant2].sort());
    expect(to(advanced, 'Request advanced')).toEqual([w.salesman]);
    // To its sender the first step is the Manager's: there are no Supervisor accounts.
    expect(advanced.find((x) => x.title === 'Request advanced')!.body).toContain(
      'approved at the Manager step; now with the Accountant.'
    );
    expect(advanced).toHaveLength(3);
    for (const note of advanced) expect(note).toMatchObject({ kind: 'EDIT_STAGE_ADVANCED', ...about });

    // The Managers are asked again, and the sender is told it has not come back to him.
    const steppedBack = await told(r, () => reject(who.accountant, r));
    expect(to(steppedBack, 'Request returned to your step')).toEqual([w.manager, who.manager2].sort());
    expect(to(steppedBack, 'Request stepped back')).toEqual([w.salesman]);
    expect(steppedBack).toHaveLength(3);
    for (const note of steppedBack) expect(note).toMatchObject({ kind: 'EDIT_STAGE_ADVANCED', ...about });

    expect((await approve(who.manager2, r)).ok).toBe(true);
    const onFileNotes = await told(r, () => approve(who.accountant2, r));
    const body = `${c.name} (${c.code}): renewed Owner's ID card is now on file.`;
    expect(onFileNotes.filter((x) => x.title === 'Renewed paper approved')).toEqual([
      { to: w.salesman, kind: 'EDIT_APPROVED_FINAL', title: 'Renewed paper approved', body, ...about },
    ]);
    // The Data Stewards and the region's active Managers, each once. No request on it,
    // so it opens the customer, is not a thing to decide, and is not e-mailed.
    const note = { kind: 'REQUEST_FYI', title: 'Renewed paper on file', body, editId: null, customerId: c.id };
    expect(to(onFileNotes, note.title)).toEqual([...stewards, w.manager, who.manager2].sort());
    for (const x of onFileNotes.filter((y) => y.title === note.title)) expect(x).toEqual({ to: x.to, ...note });
    expect(onFileNotes).toHaveLength(1 + stewards.length + 2);
    const { hrefFor } = await import('@/lib/notification-links');
    for (const role of ['MANAGER', 'STEWARD'] as const) expect(hrefFor(note, role)).toBe(`/customers/${c.id}`);

    // Every request for a decision is answered: none still counts in a bell.
    expect(
      await prisma.notification.count({
        where: { editId: r.editId, readAt: null, userId: { in: [w.manager, who.manager2, who.accountant, who.accountant2] } },
      })
    ).toBe(0);

    // Sent back to its sender: he alone is told.
    const r2 = await send(await customer(), { TAX_CARD: 1 });
    const sentBack = await told(r2, () => reject(w.manager, r2));
    expect(sentBack.map((x) => [x.to, x.kind, x.editId])).toEqual([[w.salesman, 'EDIT_NEEDS_CORRECTION', r2.editId]]);
  });

  it('bulk approval refuses a paper at both steps and passes the rest; bulk rejection takes it', async () => {
    const bulk = async (id: string, list: Array<{ editId: string }>, how: 'approve' | 'reject') => {
      const decisions = JSON.stringify(
        await Promise.all(list.map(async (r) => ({ editId: r.editId, decisionToken: await opened(r) })))
      );
      const fd = form({ decisions, reason: 'The photo is not readable', category: 'photos' });
      const res = await as(id, () => (how === 'approve' ? edits.bulkApproveEditsAction(fd) : edits.bulkRejectEditsAction(fd)));
      return res.ok ? res.data : expect.unreachable(JSON.stringify(res));
    };
    const no = (r: Sent) => ({
      editId: r.editId,
      code: 'VALIDATION_FAILED',
      message: papersLib.RENEWED_PAPER_BULK_REFUSED_MESSAGE,
    });
    const r = await send(await customer(), { ID_CARD: 1 });
    const update = { editId: await submittedUpdate(prisma, w, '8 to 5') };
    const before = await standing(r);
    expect(await bulk(w.manager, [r, update], 'approve')).toEqual({ successes: [update.editId], failures: [no(r)], notAttempted: [] });
    expect(await standing(r)).toEqual(before);
    expect((await approve(w.manager, r)).ok).toBe(true);
    const atLast = await standing(r);
    expect(await bulk(who.accountant, [r], 'approve')).toEqual({ successes: [], failures: [no(r)], notAttempted: [] });
    expect(await standing(r)).toEqual(atLast);

    const r2 = await send(await customer(), { ID_CARD: 1 });
    expect(await bulk(who.accountant, [r], 'reject')).toEqual({ successes: [r.editId], failures: [], notAttempted: [] });
    expect(await bulk(w.manager, [r, r2], 'reject')).toEqual({ successes: [r.editId, r2.editId], failures: [], notAttempted: [] });
    for (const x of [r, r2]) {
      expect(await stateOf(x)).toMatchObject({ state: 'NEEDS_CORRECTION' });
      expect((await rowsOf(x.pageIds)).every((p) => p.deletedAt === null && p.editId === x.editId)).toBe(true);
    }
  });

  it('an ordinary update is approved as before: one note, and nothing about papers', async () => {
    const c = await customer();
    const old = await onFile(c, 'ID_CARD', 1);
    const chain = chains.resolveChain('UPDATE', 'CREDIT');
    const r = await send(c, { ID_CARD: 1 }, undefined, {
      fieldChanges: [{ field: `branch.${c.branch}.openingHours`, before: null, after: '8 to 5' }],
      attachmentChanges: [],
      submitGate: { v: 1, branchIds: [] },
      approvalChain: chains.freezeChain(chain) as unknown as Prisma.InputJsonValue,
    });
    const notes = await told(r, () => approve(w.manager, r));
    expect(notes).toEqual([
      {
        to: w.salesman,
        kind: 'EDIT_APPROVED_FINAL',
        title: 'Edit approved',
        body: `${c.name} — your changes were approved and are now live.`,
        editId: r.editId,
        customerId: c.id,
      },
    ]);
    expect((await prisma.branch.findUniqueOrThrow({ where: { id: c.branch } })).openingHours).toBe('8 to 5');
    const [approval] = await trailOf({ action: 'APPROVE', entityId: r.editId });
    expect(approval!.after).not.toHaveProperty('papers');
    // A photo its request happens to hold is not a paper: nothing is filed or replaced.
    expect(await fileOf(c, 'ID_CARD')).toEqual(old);
    expect((await rowsOf(r.pageIds))[0]).toMatchObject({ customerId: null, deletedAt: null });
  });

  describe('at the same moment', () => {
    /**
     * Run `go` while another connection holds the customer's row. `waiting(k)` returns
     * once k connections of this database wait for a lock, so the order in which they
     * go on is the order in which they came. `go` hands back what it started in a list,
     * not as a promise, or the lock would be held until the work waiting for it is done.
     */
    async function whileCustomerIsLocked<T>(
      c: Cust,
      go: (waiting: (k: number) => Promise<void>) => Promise<Array<Promise<T>>>
    ): Promise<T[]> {
      const { lockCustomerRow } = await import('@/lib/locks');
      const started = await holder.$transaction(
        async (tx) => {
          await lockCustomerRow(tx, c.id);
          return go(async (k) => {
            for (const until = Date.now() + 15_000; Date.now() < until; await new Promise((ok) => setTimeout(ok, 15))) {
              await tx.$queryRaw`SELECT 1 FROM pg_stat_clear_snapshot()`;
              const [row] = await tx.$queryRaw<Array<{ n: number }>>`
                SELECT count(*)::int AS n FROM pg_stat_activity
                 WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
              if (row!.n >= k) return;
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
    const said = (res: { ok: boolean; code?: string }) => (res.ok ? 'ok' : res.code!);

    /** Whatever happened: the whole paper is on file, or none of it is. */
    async function whole(r: Sent, old: string[], removed: string[] = []) {
      const filed = (await stateOf(r)).state === 'APPROVED';
      const kind = r.papers[0]!.kind;
      for (const p of await rowsOf(r.pageIds)) {
        expect(p).toMatchObject({ customerId: filed ? r.customer.id : null, editId: r.editId });
        if (!removed.includes(p.id)) expect(p.deletedAt).toBeNull();
      }
      const now = [...(filed ? r.pageIds : old)].filter((id) => !removed.includes(id)).sort();
      expect((await fileOf(r.customer, kind)).sort()).toEqual(now);
      const count = (action: 'APPROVE' | 'SOFT_DELETE', ids: string[]) =>
        prisma.auditLog.count({ where: { action, entityId: { in: ids }, source: `edit:${r.editId}` } });
      expect(await count('APPROVE', [r.editId])).toBe(filed ? 1 : 0);
      expect(await count('SOFT_DELETE', old)).toBe(filed ? old.length - removed.filter((id) => old.includes(id)).length : 0);
      return filed;
    }

    it('Remove of an old page is first: the approval waits for it, and is stale', async () => {
      const c = await customer();
      const old = await onFile(c, 'ID_CARD', 2);
      const r = await atTheAccountant(c, { ID_CARD: 2 });
      const seen = await opened(r);
      const both = await whileCustomerIsLocked(c, async (waiting) => {
        const removing = remove(w.steward, old[0]!);
        await waiting(1);
        const approving = approve(who.accountant, r, seen);
        await waiting(2);
        return [removing, approving];
      });
      expect(both.map(said)).toEqual(['ok', 'STALE_VIEW']);
      expect(await whole(r, old, [old[0]!])).toBe(false);
      // He reloads, sees one old page, and approves that.
      expect((await approve(who.accountant, r)).ok).toBe(true);
    });

    it('the approval is first: Remove of an old page waits for it, and finds the page gone', async () => {
      const c = await customer();
      const old = await onFile(c, 'ID_CARD', 2);
      const r = await atTheAccountant(c, { ID_CARD: 2 });
      const seen = await opened(r);
      const both = await whileCustomerIsLocked(c, async (waiting) => {
        const approving = approve(who.accountant, r, seen);
        await waiting(1);
        const removing = remove(w.steward, old[0]!);
        await waiting(2);
        return [approving, removing];
      });
      expect(both.map(said)).toEqual(['ok', 'PHOTO_GONE']);
      expect(await whole(r, old)).toBe(true);
    });

    it('Remove of a page being filed waits for the approval, and is refused', async () => {
      const c = await customer();
      const old = await onFile(c, 'ID_CARD', 1);
      const r = await atTheAccountant(c, { ID_CARD: 3 });
      const seen = await opened(r);
      const all = await whileCustomerIsLocked(c, async (waiting) => {
        const approving = approve(who.accountant, r, seen);
        await waiting(1);
        // Each waits for the request's row, which the approval holds.
        const removing = [w.salesman, w.manager, w.steward].map((id, i) => remove(id, r.pageIds[i]!));
        await waiting(4);
        return [approving, ...removing];
      });
      expect(all.map(said)).toEqual(['ok', 'PHOTO_CHANGED', 'PHOTO_CHANGED', 'PHOTO_CHANGED']);
      expect(await whole(r, old)).toBe(true);
    });

    it('two approvers: one decides, the other is told, every time', async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const c = await customer();
        const old = await onFile(c, 'ID_CARD', 1);
        const r = await atTheAccountant(c, { ID_CARD: 2 });
        const seen = await opened(r);
        const both = await together(
          lag(round, -20, 20),
          () => approve(who.accountant, r, seen),
          () => approve(who.accountant2, r, seen)
        );
        expect(both.map(said).sort(), `round ${round}`).toEqual(['NOT_PENDING', 'ok']);
        expect(await whole(r, old)).toBe(true);
        expect(await prisma.editApproval.count({ where: { editId: r.editId } })).toBe(1);
        // Told once, not twice.
        expect(to(await notesOf(r), 'Renewed paper on file')).toEqual([...stewards, w.manager, who.manager2].sort());
      }
    });

    it('Remove of an old page against the approval: one or the other, never a deadlock', async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const c = await customer();
        const old = await onFile(c, 'ID_CARD', 2);
        const r = await atTheAccountant(c, { ID_CARD: 2 });
        const seen = await opened(r);
        const [approved, removed] = (
          await together(
            lag(round, 0, 80),
            () => approve(who.accountant, r, seen),
            () => remove(round % 2 ? w.steward : w.manager, old[round % 2]!)
          )
        ).map(said);
        // DB_UNAVAILABLE is what a deadlock answers (lib/errors.ts): it is in neither pair.
        expect(['ok/PHOTO_GONE', 'STALE_VIEW/ok'], `round ${round}`).toContain(`${approved}/${removed}`);
        expect(await whole(r, old, removed === 'ok' ? [old[round % 2]!] : [])).toBe(approved === 'ok');
      }
    });

    it('Remove of a claimed page against the approval: the approval always stands', async () => {
      const removers = [w.salesman, w.manager, w.steward];
      for (let round = 0; round < ROUNDS; round++) {
        const c = await customer();
        const old = await onFile(c, 'TAX_CARD', 1);
        const r = await atTheAccountant(c, { TAX_CARD: 2 });
        const seen = await opened(r);
        const id = removers[round % 3]!;
        const [approved, removed] = (
          await together(
            lag(round, 0, 80),
            () => approve(who.accountant, r, seen),
            () => remove(id, r.pageIds[0]!)
          )
        ).map(said);
        expect(approved, `round ${round}`).toBe('ok');
        // Refused while it waited, refused as it was filed, or, once on file, what each may do today.
        expect(id === w.salesman ? ['FORBIDDEN', 'PHOTO_CHANGED'] : ['FORBIDDEN', 'PHOTO_CHANGED', 'ok'], `round ${round}`).toContain(removed);
        expect(await whole(r, old, removed === 'ok' ? [r.pageIds[0]!] : [])).toBe(true);
      }
    });

    it('everyone at once: two approvers, a Remove of an old page and one of a new page', async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const c = await customer();
        const old = await onFile(c, 'ID_CARD', 3);
        const r = await atTheAccountant(c, { ID_CARD: 2 });
        const seen = await opened(r);
        const [[one, two], [oldPage, newPage]] = await together(
          lag(round, 0, 80),
          () => Promise.all([approve(who.accountant, r, seen), approve(who.accountant2, r, seen)]),
          () => Promise.all([remove(w.steward, old[1]!), remove(w.manager, r.pageIds[1]!)])
        );
        const decided = [said(one), said(two)].sort();
        const removedOld = said(oldPage);
        const removedNew = said(newPage);
        if (removedOld === 'ok') {
          // Both approvers were shown a page that is no longer there.
          expect(decided, `round ${round}`).toEqual(['STALE_VIEW', 'STALE_VIEW']);
          expect(removedNew, `round ${round}`).toBe('FORBIDDEN');
        } else {
          expect(removedOld, `round ${round}`).toBe('PHOTO_GONE');
          expect(decided, `round ${round}`).toEqual(['NOT_PENDING', 'ok']);
          expect(['FORBIDDEN', 'PHOTO_CHANGED', 'ok'], `round ${round}`).toContain(removedNew);
        }
        const removed = [...(removedOld === 'ok' ? [old[1]!] : []), ...(removedNew === 'ok' ? [r.pageIds[1]!] : [])];
        expect(await whole(r, old, removed)).toBe(removedOld !== 'ok');
      }
    });

    it('Clear against a Remove of one of its pages: each page goes once', async () => {
      for (let round = 0; round < ROUNDS / 2; round++) {
        const r = await send(await customer(), { ID_CARD: 2 }, undefined, {
          state: 'NEEDS_CORRECTION',
          pendingRole: null,
          submittedAt: new Date(Date.now() - 120_000),
          reviewedAt: new Date(Date.now() - 60_000),
        });
        const [cleared, removed] = (
          await together(
            lag(round * 2, -20, 20),
            () => clear(w.salesman, r),
            () => remove(w.salesman, r.pageIds[0]!)
          )
        ).map(said);
        expect(cleared, `round ${round}`).toBe('ok');
        expect(['ok', 'PHOTO_GONE', 'PHOTO_CHANGED'], `round ${round}`).toContain(removed);
        expect((await rowsOf(r.pageIds)).every((p) => p.deletedAt !== null)).toBe(true);
        for (const id of r.pageIds) {
          expect(await prisma.auditLog.count({ where: { entityType: 'Attachment', entityId: id, action: { not: 'CONFLICT' } } })).toBe(1);
        }
      }
    });
  });
});
