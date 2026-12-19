// @vitest-environment node
/**
 * Renewed credit papers (owner decisions 2026-12-19) on Postgres: what the
 * approvers are shown, and what the records say afterwards. The pages are the real
 * server components on real rows; the decisions are the real actions, given the
 * very token the page handed its buttons.
 *
 *   - /approvals and the request's own page show the pages on file beside the new
 *     ones, and hand out one and the same token. The actions take it at both
 *     steps, and refuse it once a page is not what was shown;
 *   - a customer with shops in two regions: the request is in the queue of the
 *     region it was sent from, the Manager's and then the Accountant's, not in the
 *     other region's;
 *   - once on file, the printed customer form says under each new page when it was
 *     renewed, who added it and who approved it; the customer's history and
 *     Recent activity name the request; the field-update report counts nothing;
 *     an e-mail about it says what it is, and whose region it waits in.
 *
 *   RUN_RENEWED_PAPERS=1 node scripts/qa/run-with-env.mjs vitest run tests/integration/renewed-papers-records.test.tsx
 *
 * Synthetic rows only (the accountability world), removed again, history included.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AttachmentKind, Prisma, PrismaClient, Role } from '@prisma/client';
import type { RenewedPaper } from '@/lib/renewed-papers';
import { assertNotProductionEnv, buildWorld, tearDownWorld, type World } from '../support/accountability-fixture';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });
const ENABLED = process.env.RUN_RENEWED_PAPERS === '1' && !!process.env.DATABASE_URL;

type Viewer = { id: string; role: Role; username: string };
type Card = { id: string; decisionToken: string; renewedPaper: string | null };
type Actions = { decisionToken: string; outcome: Record<string, unknown> };
/** Who is signed in; what the page gave its buttons, if it has any; and the queue its cards. */
const h = vi.hoisted((): { me: Viewer | null; actions: Actions[]; cards: Card[] } => ({ me: null, actions: [], cards: [] }));
vi.mock('@/lib/auth', () => ({ auth: async () => (h.me ? { user: h.me } : null) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound');
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock('@/app/(app)/approvals/[id]/ApproveRejectActions', () => ({
  ApproveRejectActions: (props: Actions) => {
    h.actions.push(props);
    return null;
  },
}));
vi.mock('@/app/(app)/approvals/BulkApprovalQueue', () => ({
  BulkApprovalQueue: ({ items }: { items: Card[] }) => {
    h.cards = items;
    return null;
  },
}));

describe.skipIf(!ENABLED)('renewed credit papers: the approver’s screens and the records', () => {
  let prisma: PrismaClient;
  let w: World;
  const who = {} as Record<'salesman' | 'managerA' | 'managerB' | 'accountantA' | 'accountantB' | 'steward', Viewer>;
  let editId = '';
  let papers: RenewedPaper[] = [];
  const old = { id1: '', id2: '' };
  let n = 0;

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

  beforeAll(async () => {
    assertNotProductionEnv();
    ({ prisma } = await import('@/lib/db'));
    const { freezePaperChain, renewedPaperChain, stepDeadline } = await import('@/lib/approval-chains');
    const { renewedPaperEntries, renewedPaperIds } = await import('@/lib/renewed-papers');
    w = await buildWorld(prisma, 'records');
    const user = async (name: string, role: Role, regionId: string): Promise<Viewer> => {
      const u = await prisma.user.create({
        data: { username: `${w.sfx}.${name}`, fullName: `ZZ ${name}`, role, passwordHash: 'x', managedRegions: { connect: { id: regionId } } },
        select: { id: true, role: true, username: true },
      });
      w.users.push(u.id);
      return u;
    };
    who.salesman = { id: w.salesman, role: 'SALESMAN', username: `${w.sfx}.s` };
    who.managerA = { id: w.manager, role: 'MANAGER', username: `${w.sfx}.m` };
    who.steward = { id: w.steward, role: 'STEWARD', username: `${w.sfx}.stw` };
    who.managerB = await user('manager b', 'MANAGER', w.regionB);
    who.accountantA = await user('accountant a', 'ACCOUNTANT', w.regionA);
    who.accountantB = await user('accountant b', 'ACCOUNTANT', w.regionB);
    // A credit customer with a second shop, in the other region.
    await prisma.customer.update({ where: { id: w.customer }, data: { paymentTerms: 'CREDIT', creditLimit: 500, paymentTermDays: 30 } });
    const routeB = await prisma.route.create({
      data: { code: `${w.sfx.toUpperCase()}RB`, name: `Records route ${w.sfx}`, regionId: w.regionB },
      select: { id: true },
    });
    w.routes.push(routeB.id);
    const shopB = await prisma.branch.create({
      data: {
        customerId: w.customer,
        branchCode: `${w.sfx.toUpperCase()}-C-02`,
        branchName: 'ZZ second shop',
        routeId: routeB.id,
        regionId: w.regionB,
        address: 'ZZ Way 2, synthetic',
        status: 'ACTIVE',
      },
      select: { id: true },
    });
    w.branches.push(shopB.id);

    // On file: an ID card of two pages. Sent by the salesman of region A: two new
    // pages of it, and a tax card, of which the customer has none.
    old.id1 = await page('ID_CARD', { customerId: w.customer });
    old.id2 = await page('ID_CARD', { customerId: w.customer });
    papers = [
      { kind: 'ID_CARD', attachmentIds: [await page('ID_CARD'), await page('ID_CARD')].reverse() },
      { kind: 'TAX_CARD', attachmentIds: [await page('TAX_CARD')] },
    ];
    const chain = renewedPaperChain('SALESMAN');
    const now = new Date();
    const edit = await prisma.customerEdit.create({
      data: {
        process: 'UPDATE',
        target: 'CUSTOMER',
        customerId: w.customer,
        state: 'SUBMITTED',
        submittedById: w.salesman,
        submittedAt: now,
        fieldChanges: [],
        attachmentChanges: renewedPaperEntries(papers) as unknown as Prisma.InputJsonValue,
        paymentTermsAtSubmit: 'CREDIT',
        submitGate: { v: 1, branchIds: [w.branch] },
        approvalChain: freezePaperChain(chain) as unknown as Prisma.InputJsonValue,
        currentStepIndex: 0,
        pendingRole: chain[0]!.role,
        stageEnteredAt: now,
        slaDueAt: stepDeadline(now, chain[0]!.slaHours),
      },
      select: { id: true },
    });
    editId = edit.id;
    await prisma.attachment.updateMany({ where: { id: { in: renewedPaperIds(papers) } }, data: { editId } });
  });

  afterAll(async () => {
    if (!prisma || !w) return;
    await tearDownWorld(prisma, w);
    await prisma.$disconnect();
  });

  /** His queue: the cards of this suite's customer. */
  async function queueOf(me: Viewer): Promise<Card[]> {
    h.me = me;
    h.cards = [];
    const { default: ApprovalsPage } = await import('@/app/(app)/approvals/page');
    renderToStaticMarkup(await ApprovalsPage());
    return h.cards;
  }
  /** The request's page as he sees it: its pictures in the paper section, its words, and what its buttons got. */
  async function open(me: Viewer) {
    h.me = me;
    h.actions = [];
    const { default: ApprovalDetailPage } = await import('@/app/(app)/approvals/[id]/page');
    const html = renderToStaticMarkup(await ApprovalDetailPage({ params: Promise.resolve({ id: editId }) }));
    const part = html.slice(html.indexOf('Renewed paper: '));
    return {
      pictures: [...part.slice(0, part.indexOf('</section>')).matchAll(/src="\/api\/photos\/([^"]+)"/g)].map((m) => m[1]!),
      text: html.replace(/<[^>]+>/g, '|').replace(/&#x27;/g, "'"),
      actions: h.actions[0],
    };
  }
  async function approve(me: Viewer, decisionToken: string) {
    h.me = me;
    const { approveEditAction } = await import('@/services/edits');
    const fd = new FormData();
    fd.set('editId', editId);
    fd.set('decisionToken', decisionToken);
    return approveEditAction(fd);
  }
  const [idCard, taxCard] = [0, 1] as const;
  /** Old beside new, paper by paper, as the page draws them. */
  const shown = () => [old.id1, old.id2, ...papers[idCard]!.attachmentIds, ...papers[taxCard]!.attachmentIds];
  const LABEL = "Owner's ID card and Tax card";

  it('the region it was sent from has it, the Manager first: both sets of pages, and a token good only for those', async () => {
    expect(await queueOf(who.managerB)).toEqual([]);
    expect(await queueOf(who.accountantA)).toEqual([]);
    const [card, ...more] = await queueOf(who.managerA);
    expect(more).toEqual([]);
    expect([card!.id, card!.renewedPaper]).toEqual([editId, LABEL]);

    const first = await open(who.managerA);
    expect(first.pictures).toEqual(shown());
    for (const words of ['|On file now (2)|', '|New (2)|', '|None on file|', '|New (1)|']) expect(first.text).toContain(words);
    expect(first.text).not.toContain('No field changes');
    expect(first.actions!.outcome).toEqual({ kind: 'ADVANCE', nextRole: 'ACCOUNTANT', paper: true });
    expect(first.actions!.decisionToken).toBe(card!.decisionToken);

    // A page goes on file after he opened it: he is sent back to look again.
    const late = await page('TAX_CARD', { customerId: w.customer });
    expect(await approve(who.managerA, first.actions!.decisionToken)).toMatchObject({ ok: false, code: 'STALE_VIEW' });
    expect((await open(who.managerA)).pictures).toContain(late);
    await prisma.attachment.update({ where: { id: late }, data: { deletedAt: new Date() } });

    const again = await open(who.managerA);
    expect(again.pictures).toEqual(shown());
    const ok = await approve(who.managerA, again.actions!.decisionToken);
    expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true });
  });

  it('then the Accountant of that region, not the other’s: the same pages, and what his approval does', async () => {
    expect(await queueOf(who.accountantB)).toEqual([]);
    const other = await open(who.accountantB);
    expect(other.text).toContain('which you cannot decide');
    expect(await approve(who.accountantB, other.actions!.decisionToken)).toMatchObject({ ok: false });

    const [card] = await queueOf(who.accountantA);
    expect([card!.id, card!.renewedPaper]).toEqual([editId, LABEL]);
    const seen = await open(who.accountantA);
    expect(seen.pictures).toEqual(shown());
    expect(seen.actions!.outcome).toEqual({ kind: 'FILE_PAPER', papers: LABEL, replaces: true });
    expect(seen.actions!.decisionToken).toBe(card!.decisionToken);

    const ok = await approve(who.accountantA, seen.actions!.decisionToken);
    expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true });
    const done = await open(who.accountantA);
    expect(done.actions).toBeUndefined();
    expect(done.pictures).toEqual(shown().slice(2));
    expect(done.text).toContain('|Put on file (2)|');
    expect(done.text).not.toContain('On file now');
  });

  it('the printed customer form says it under each new page, and only there', async () => {
    const { loadCustomerFormPrint } = await import('@/lib/print-load');
    const { omanDate } = await import('@/lib/tz');
    const final = await prisma.editApproval.findFirstOrThrow({
      where: { editId, decision: 'APPROVED', stepIndex: 1 },
      select: { at: true },
    });
    const line = `Renewed ${omanDate(final.at)}. Added by ZZ Salesman, approved by ZZ accountant a.`;
    // Another document of his, on no request: no line.
    const vat = await page('VAT_CERT', { customerId: w.customer });
    const form = await loadCustomerFormPrint(who.steward, w.customer);
    const captions = new Map(form!.figures.map((f) => [f.id, f.caption]));
    // Page order on the print is the order they were taken in.
    const [second, firstTaken] = papers[idCard]!.attachmentIds as [string, string];
    expect([...captions]).toEqual([
      [firstTaken, `Owner's ID card — page 1 of 2. ${line}`],
      [second, `Owner's ID card — page 2 of 2. ${line}`],
      [vat, 'VAT registration certificate'],
      [papers[taxCard]!.attachmentIds[0]!, `Tax card. ${line}`],
    ]);
    // The trail is of how the customer was created, and no renewal is in it.
    expect(form!.trail).toEqual({ kind: 'none' });
    await prisma.attachment.update({ where: { id: vat }, data: { deletedAt: new Date() } });
  });

  it('history and Recent activity name the request', async () => {
    const { loadCustomerHistory } = await import('@/lib/customer-history-load');
    const view = await loadCustomerHistory(who.steward, w.customer, { shopId: null, page: 1 });
    const causes = view!.timeline.items.map((e) => e.cause);
    expect(causes).toContainEqual({
      label: 'Renewed-paper request sent by ZZ Salesman',
      href: `/audit?entityType=CustomerEdit&q=${editId}`,
      raw: false,
    });
    expect(causes.map((c) => c.label).join()).not.toContain('Update request');

    const { activityLine } = await import('@/app/(app)/customers/[id]/activity');
    const row = await prisma.customerEdit.findUniqueOrThrow({
      where: { id: editId },
      include: { submittedBy: { select: { fullName: true } } },
    });
    expect(activityLine(row)).toBe(`ZZ Salesman sent a renewed-paper request: ${LABEL}`);
  });

  it('the field-update report holds the customer and counts no update', async () => {
    const { buildChangeReport } = await import('@/lib/change-report');
    const { parseWorkbook } = await import('@/lib/excel');
    const out = await buildChangeReport(who.managerA, {});
    const rows = async (name: string) => (await parseWorkbook(out.bytes)).find((s) => s.name === name)!.rows;
    // His region's shop of it, unmarked; the request is no change and no edit of the salesman's.
    expect((await rows('Customers')).map((r) => r.branch_code)).toEqual([`${w.sfx.toUpperCase()}-C-01`]);
    expect(await rows('Changes')).toEqual([]);
    expect(await rows('By salesman')).toEqual([]);
    expect(out.changedRows).toBe(0);
  });

  it('an e-mail about it says what it is, to the region it was sent from', async () => {
    const { prismaOutboxStore } = await import('@/lib/email/outbox-store');
    const { requestTypeOf } = await import('@/lib/email/eligibility');
    const [now] = await prismaOutboxStore(prisma, { userIds: w.users }).loadRequests([editId]);
    expect(requestTypeOf(now!)).toBe('PAPER');
    expect(now!.scopeRegionIds).toEqual([w.regionA]);
  });
});
