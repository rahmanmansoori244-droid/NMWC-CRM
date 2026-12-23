/**
 * Owner decisions 2026-12-19: a renewed credit paper on the pages its sender
 * already uses. It is stored as an update of the customer, so without its own
 * words each of these called it a change, sent it to the wrong form, or said
 * "Submitted to your supervisor" of a request the Accountant decides.
 *
 *   - Work: the papers named, who they wait for, and the way to their own form,
 *     for the salesman and for a Manager, whose own papers are the only requests
 *     of his that ever wait for anybody. An approver's lane names them too, and
 *     the Accountant's holds the requests he may decide (lib/accountant-queue.ts).
 *   - Needs correction, and a Manager's Work: one sent back opens its form with
 *     its pages, and can be cleared, which says that its photos are removed.
 *   - The customer's page: "Renew credit papers" for the two who may send one, of
 *     a customer on credit; and why one was sent back, for every one that waits.
 *   - On all of them one sent back names the papers he still has to send, not all
 *     that it carried: it waits until each is sent again (owner rule 12).
 *   - The edit form: somebody else's waiting paper is called what it is.
 *
 * The queries are fakes; which rows they hold is proven against Postgres
 * (tests/integration). The form: renew-papers-form.test.tsx, renew-papers-page.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  user: { id: 'u-sales', role: 'SALESMAN', username: 'mct01' },
  regions: ['g1'] as string[],
  /** Sent back and still waiting on him: the rows, as findMany and findUnique read them. */
  returned: [] as Array<Record<string, unknown>>,
  returnedAsked: [] as unknown[],
  /** The papers one of them still waits for, where that is not every paper it carries. */
  toSend: {} as Record<string, string[]>,
  toSendAsked: [] as unknown[],
  /** His own requests still waiting, and what an approver's queue holds. */
  waiting: [] as Array<Record<string, unknown>>,
  queue: [] as Array<Record<string, unknown>>,
  findMany: [] as Array<{ where: Record<string, unknown> }>,
  accountantAsked: [] as unknown[],
  customer: null as null | Record<string, unknown>,
  pending: null as null | Record<string, unknown>,
  clear: vi.fn(),
  hardReplace: vi.fn(),
}));

const ACCOUNTANT_QUEUE = { __queue: 'the Accountant’s /approvals where' };
const MANAGER_QUEUE = { __queue: 'the Manager’s /approvals where' };

vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: h.user }) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error('notFound');
  },
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/navigate', () => ({ hardReplace: h.hardReplace }));
// The real "Nothing to send again" button, with its action answered here.
vi.mock('@/services/edits', () => ({ clearReturnedEditAction: h.clear }));
vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/access')>()),
  loadScope: async () => ({ ownedRouteId: 'r1', teamRouteIds: [], managedRegionIds: h.regions }),
  canSeeCustomer: () => true,
}));
vi.mock('@/lib/manager-queue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/manager-queue')>()),
  managerQueueWhere: async () => MANAGER_QUEUE,
}));
vi.mock('@/lib/accountant-queue', () => ({
  accountantQueueWhere: async (...args: unknown[]) => {
    h.accountantAsked.push(args);
    return ACCOUNTANT_QUEUE;
  },
}));
vi.mock('@/lib/returned-work', async (importOriginal) => {
  const { carriesRenewedPaper, readRenewedPapers } = await import('@/lib/renewed-papers');
  return {
    ...(await importOriginal<typeof import('@/lib/returned-work')>()),
    openReturnedIds: async (
      _db: unknown,
      userId: string,
      f: { updatesOnly?: boolean; papersOnly?: boolean } = {}
    ) => {
      h.returnedAsked.push([userId, f]);
      return h.returned
        .filter((e) => {
          const paper = carriesRenewedPaper(e.attachmentChanges as never);
          return !(f.papersOnly && !paper) && !(f.updatesOnly && paper);
        })
        .map((e) => e.id as string);
    },
    papersStillToSend: async (_db: unknown, userId: string, ids: string[]) => {
      h.toSendAsked.push([userId, ids]);
      return new Map(
        ids.map((id) => {
          const read = readRenewedPapers(h.returned.find((e) => e.id === id) as never);
          return [
            id,
            h.toSend[id] ?? (read.state === 'papers' ? read.papers.map((p) => p.kind) : []),
          ];
        })
      );
    },
  };
});
vi.mock('@/app/(app)/customers/[id]/edit/EnrichmentForm', () => ({
  EnrichmentForm: () => <div>the edit form</div>,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    customerEdit: {
      findMany: async (args: { where: Row }) => {
        h.findMany.push(args);
        const w = args.where as {
          id?: { in?: string[] };
          submittedById?: string;
          state?: string;
          pendingRole?: string;
        };
        // Not in the list's order: each page puts them back in it.
        if (w.id?.in) return h.returned.filter((e) => w.id!.in!.includes(e.id as string)).reverse();
        if (w.submittedById) return w.state === 'SUBMITTED' ? h.waiting : [];
        return w.pendingRole === 'SALESMAN' ? [] : h.queue;
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        h.returned.find((e) => e.id === where.id) ?? null,
      findFirst: async () => h.pending,
    },
    customer: { findFirst: async () => h.customer },
    user: {
      findUniqueOrThrow: async () => ({ ownedRouteId: 'r1', ownedRoute: { isActive: true } }),
    },
    channel: { findMany: async () => [] },
  },
}));

import { prisma } from '@/lib/db';
import { renewedPaperEntries } from '@/lib/renewed-papers';
import { renewedPaperWhere } from '@/lib/renewed-papers-db';

const PAPER = renewedPaperEntries([{ kind: 'TAX_CARD', attachmentIds: ['t1'] }]);
const TWO_PAPERS = renewedPaperEntries([
  { kind: 'ID_CARD', attachmentIds: ['i1', 'i2'] },
  { kind: 'TAX_CARD', attachmentIds: ['t1'] },
]);
const THREE_PAPERS = renewedPaperEntries([
  { kind: 'ID_CARD', attachmentIds: ['i3'] },
  { kind: 'VAT_CERT', attachmentIds: ['v3'] },
  { kind: 'TAX_CARD', attachmentIds: ['t3'] },
]);

const request = (over: Row = {}): Row => ({
  id: 'e1',
  process: 'UPDATE',
  target: 'CUSTOMER',
  branchId: null,
  isReactivation: false,
  state: 'SUBMITTED',
  fieldChanges: [],
  attachmentChanges: PAPER,
  customerId: 'c1',
  customer: { id: 'c1', legalName: 'Al Noor Trading', nmwcCode: 'NMWC-000001' },
  customerDraft: null,
  submittedBy: { fullName: 'Said Ali' },
  submittedAt: new Date('2026-12-01T06:00:00Z'),
  pendingRole: 'SUPERVISOR',
  slaDueAt: null,
  cycle: 1,
  decisionReason: null,
  reviewedAt: null,
  reviewedBy: null,
  steps: [],
  ...over,
});
const change = (over: Row = {}): Row =>
  request({
    id: 'e-change',
    attachmentChanges: null,
    fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }],
    customerId: 'c2',
    customer: { id: 'c2', legalName: 'Bahja Stores', nmwcCode: 'NMWC-000002' },
    ...over,
  });
const sentBack = (over: Row = {}): Row => ({
  state: 'NEEDS_CORRECTION',
  pendingRole: null,
  decisionReason: 'The page is not readable.',
  reviewedAt: new Date('2026-12-02T06:30:00Z'),
  reviewedBy: { fullName: 'Accountant Aisha' },
  steps: [
    {
      id: 'd1',
      cycle: 1,
      stepIndex: 1,
      role: 'ACCOUNTANT',
      decision: 'REJECTED',
      reason: 'The page is not readable.',
      at: new Date('2026-12-02T06:30:00Z'),
      actor: { fullName: 'Accountant Aisha' },
    },
  ],
  ...over,
});

/** Sent back at the first step, which a Manager holds. */
const byTheManager = (over: Row = {}): Row => {
  const back = sentBack(over);
  return {
    ...back,
    reviewedBy: { fullName: 'Manager Muna' },
    steps: [
      { ...(back.steps as Row[])[0], stepIndex: 0, role: 'SUPERVISOR', actor: { fullName: 'Manager Muna' } },
    ],
  };
};

const as = (role: string, id = role === 'SALESMAN' ? 'u-sales' : 'u-mgr') => {
  h.user = { id, role, username: id };
};
async function work() {
  const { default: WorkPage } = await import('@/app/(app)/work/page');
  return render(await WorkPage());
}
async function profile(over: Row = {}) {
  h.customer = {
    id: 'c1',
    legalName: 'Al Noor Trading',
    nmwcCode: 'NMWC-000001',
    paymentTerms: 'CREDIT',
    status: 'ACTIVE',
    completenessScore: 80,
    crNumber: null,
    notes: null,
    crPhoto: null,
    channel: null,
    subChannel: null,
    primaryPhone: null,
    altPhone: null,
    contactPerson: null,
    contactRole: null,
    branches: [],
    edits: [],
    ...over,
  };
  const { default: Page } = await import('@/app/(app)/customers/[id]/page');
  return render(await Page({ params: Promise.resolve({ id: 'c1' }) }));
}
const card = (name: string) => screen.getByText(name).closest('a')!;
const CLEAR = 'Nothing to send again — clear this';
/** New pages that were taken on the form of a sent-back request, as the phone keeps them. */
const onPhone = (key: string, papers: unknown[]) =>
  window.localStorage.setItem(key, JSON.stringify({ v: 1, savedAt: Date.now(), papers }));
const phoneKeys = () => Object.keys(window.localStorage);

beforeEach(() => {
  window.localStorage.clear();
  as('SALESMAN');
  h.regions = ['g1'];
  h.returned = [];
  h.returnedAsked = [];
  h.toSend = {};
  h.toSendAsked = [];
  h.waiting = [];
  h.queue = [];
  h.findMany = [];
  h.accountantAsked = [];
  h.customer = null;
  h.pending = null;
  h.clear.mockReset();
  h.hardReplace.mockReset();
});
afterEach(cleanup);

describe('Work, for the salesman', () => {
  it('his paper says who it waits for at each step, and opens the paper’s form', async () => {
    h.waiting = [request({ attachmentChanges: TWO_PAPERS }), change()];
    await work();
    const paper = card('Al Noor Trading');
    expect(paper.getAttribute('href')).toBe('/customers/c1/renew-papers');
    expect(within(paper).getByText('Renewed paper — in approval')).toBeTruthy();
    expect(
      within(paper).getByText("Owner's ID card and Tax card — waiting for the Manager")
    ).toBeTruthy();
    expect(paper.textContent).not.toMatch(/supervisor/i);
    // An ordinary change beside it, as it always was.
    const ordinary = card('Bahja Stores');
    expect(ordinary.getAttribute('href')).toBe('/customers/c2');
    expect(within(ordinary).getByText('Awaiting approval')).toBeTruthy();
    expect(within(ordinary).getByText('Submitted to your supervisor')).toBeTruthy();
    cleanup();

    // The Manager approved it: the Accountant has it now.
    h.waiting = [request({ pendingRole: 'ACCOUNTANT' })];
    await work();
    expect(
      within(card('Al Noor Trading')).getByText('Tax card — waiting for the Accountant')
    ).toBeTruthy();
    expect(screen.queryByText(/supervisor/i)).toBeNull();
  });

  it('one sent back names the paper and the reason, and opens the form with its pages', async () => {
    h.returned = [request(sentBack({ id: 'e-back' })), change(sentBack({ id: 'e-upd' }))];
    await work();
    const paper = card('Al Noor Trading');
    expect(paper.getAttribute('href')).toBe('/customers/c1/renew-papers?returned=e-back');
    expect(within(paper).getByText('Renewed paper — needs correction')).toBeTruthy();
    expect(
      within(paper).getByText('Still to send: Tax card · The page is not readable.')
    ).toBeTruthy();
    const ordinary = card('Bahja Stores');
    expect(ordinary.getAttribute('href')).toBe('/customers/c2/edit?returned=e-upd');
    expect(within(ordinary).getByText('The page is not readable.')).toBeTruthy();
    // Both are cleared on Needs correction, which he has and a Manager has not.
    expect(screen.getByRole('link', { name: 'Sent back to you (2) — see why' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: CLEAR })).toBeNull();
    // The papers of the papers: nothing is asked about an ordinary change.
    expect(h.toSendAsked).toEqual([['u-sales', ['e-back']]]);
  });

  it('two sent-back papers of one customer are two cards, each with the papers it still waits for', async () => {
    h.returned = [
      request(sentBack({ id: 'e-new', attachmentChanges: PAPER })),
      request(sentBack({ id: 'e-old', attachmentChanges: THREE_PAPERS })),
    ];
    h.toSend = { 'e-old': ['VAT_CERT'] };
    await work();
    const cards = screen.getAllByText('Al Noor Trading').map((t) => t.closest('a')!);
    expect(cards.map((c) => c.getAttribute('href'))).toEqual([
      '/customers/c1/renew-papers?returned=e-new',
      '/customers/c1/renew-papers?returned=e-old',
    ]);
    expect(
      within(cards[0]!).getByText('Still to send: Tax card · The page is not readable.')
    ).toBeTruthy();
    expect(
      within(cards[1]!).getByText(
        "Still to send: VAT registration certificate · Already sent again: Owner's ID card and Tax card · The page is not readable."
      )
    ).toBeTruthy();
  });
});

describe('Work, for a Manager who sent a paper himself', () => {
  beforeEach(() => as('MANAGER'));

  it('lists his own, sent back or waiting, also when he has no regions now', async () => {
    h.regions = [];
    h.returned = [request(sentBack({ id: 'e-back', attachmentChanges: TWO_PAPERS }))];
    h.toSend = { 'e-back': ['TAX_CARD'] };
    h.waiting = [
      request({
        id: 'e-wait',
        pendingRole: 'ACCOUNTANT',
        customerId: 'c2',
        customer: { id: 'c2', legalName: 'Bahja Stores', nmwcCode: 'NMWC-000002' },
      }),
    ];
    await work();
    const back = card('Al Noor Trading');
    expect(back.getAttribute('href')).toBe('/customers/c1/renew-papers?returned=e-back');
    expect(within(back).getByText('Renewed paper — needs correction')).toBeTruthy();
    expect(
      within(back).getByText(
        "Still to send: Tax card · Already sent again: Owner's ID card · The page is not readable."
      )
    ).toBeTruthy();
    expect(h.toSendAsked).toEqual([['u-mgr', ['e-back']]]);
    const waiting = card('Bahja Stores');
    expect(waiting.getAttribute('href')).toBe('/customers/c2/renew-papers');
    expect(within(waiting).getByText('Tax card — waiting for the Accountant')).toBeTruthy();
    // Sent back first: it waits on him.
    expect(screen.getAllByRole('listitem').map((li) => li.contains(back))).toEqual([true, false]);
    // His own renewed papers, and no other request of his.
    expect(h.returnedAsked).toEqual([['u-mgr', { papersOnly: true, take: 50 }]]);
    expect(h.findMany.map((q) => q.where)).toContainEqual({
      submittedById: 'u-mgr',
      state: 'SUBMITTED',
      ...renewedPaperWhere,
    });
  });

  it('one he will not send again is cleared there: he has no Needs correction page', async () => {
    h.clear.mockResolvedValue({ ok: true, data: undefined });
    h.returned = [request(sentBack({ id: 'e-back' }))];
    h.waiting = [request({ id: 'e-wait', pendingRole: 'ACCOUNTANT' })];
    onPhone('nmwc:create:u-mgr:papers:c1:e-back', [
      { kind: 'TAX_CARD', chosen: true, ids: ['t-new'] },
    ]);
    onPhone('nmwc:create:u-mgr:papers:c1:new', [{ kind: 'VAT_CERT', chosen: true, ids: ['v-new'] }]);
    await work();
    // Only the one that was sent back, beside its card and not inside its link.
    const button = screen.getByRole('button', { name: CLEAR });
    expect(button.closest('a')).toBeNull();
    fireEvent.click(button);
    const asked = screen.getByRole('dialog');
    expect(asked.textContent).toContain('Clear this renewed paper?');
    expect(asked.textContent).toContain('Tax card will not be sent again, and the photos of this request are removed');
    expect(asked.textContent).toContain('Other photos that you have not sent yet stay on this phone.');
    fireEvent.click(within(asked).getByRole('button', { name: 'Clear it' }));
    await screen.findByRole('button', { name: 'Cleared' }, { timeout: 10_000 });
    expect(h.hardReplace, 'the answer has drawn the list anew').not.toHaveBeenCalled();
    expect(h.clear).toHaveBeenCalledWith({ editId: 'e-back' });
    // What his phone had of it went too; another paper is not its own.
    expect(phoneKeys()).toEqual(['nmwc:create:u-mgr:papers:c1:new']);
    expect(window.localStorage.getItem(phoneKeys()[0]!)).toContain('v-new');
  });

  it('a salesman’s paper that waited over three days on him is named among his stale approvals', async () => {
    h.queue = [request({ id: 'e-old' }), change({ id: 'e-old-change' })];
    await work();
    const paper = card('Al Noor Trading');
    expect(paper.getAttribute('href')).toBe('/approvals/e-old');
    expect(within(paper).getByText('Stale approval (>3 days)')).toBeTruthy();
    expect(within(paper).getByText('Renewed paper: Tax card')).toBeTruthy();
    expect(card('Bahja Stores').textContent).not.toContain('Renewed paper');
  });

  it('one he sent as a salesman, waiting since, stands in both lists', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.queue = [request({ id: 'e-same' })];
    h.waiting = [request({ id: 'e-same' })];
    await work();
    expect(screen.getAllByText('Al Noor Trading')).toHaveLength(2);
    // React says so when two rows of a list have one key.
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('nothing of his: nothing is listed', async () => {
    await work();
    expect(screen.getByText('All clear')).toBeTruthy();
  });
});

describe('Work, for the one who decides it', () => {
  it('the Accountant: the requests he may decide, each paper named, with who sent it', async () => {
    as('ACCOUNTANT');
    h.queue = [request({ attachmentChanges: TWO_PAPERS, pendingRole: 'ACCOUNTANT' })];
    await work();
    expect(h.accountantAsked).toEqual([[prisma, ['g1']]]);
    expect(h.findMany.map((q) => q.where)).toEqual([ACCOUNTANT_QUEUE]);
    const paper = card('Al Noor Trading');
    expect(paper.getAttribute('href')).toBe('/approvals/e1');
    expect(within(paper).getByText('Renewed paper to review')).toBeTruthy();
    expect(within(paper).getByText("Owner's ID card and Tax card · From Said Ali")).toBeTruthy();
  });

  it('a Supervisor, if there ever is one: the same words', async () => {
    as('SUPERVISOR');
    h.queue = [request(), change()];
    await work();
    expect(within(card('Al Noor Trading')).getByText('Renewed paper to review')).toBeTruthy();
    expect(within(card('Al Noor Trading')).getByText('Tax card · From Said Ali')).toBeTruthy();
    expect(within(card('Bahja Stores')).getByText('Pending approval')).toBeTruthy();
    expect(within(card('Bahja Stores')).getByText('From Said Ali')).toBeTruthy();
  });

  it('the org-wide approvers read their own step, as before', async () => {
    as('FINANCE_MANAGER');
    h.queue = [change({ pendingRole: 'FINANCE_MANAGER' })];
    await work();
    expect(h.accountantAsked).toEqual([]);
    expect(h.findMany.map((q) => q.where)).toEqual([
      { state: 'SUBMITTED', pendingRole: 'FINANCE_MANAGER' },
    ]);
    expect(within(card('Bahja Stores')).getByText('Pending approval')).toBeTruthy();
  });
});

describe('Needs correction', () => {
  async function rejected() {
    const { default: RejectedPage } = await import('@/app/(app)/rejected/page');
    return render(await RejectedPage());
  }

  it('a paper is named and opens its own form; clearing it says its photos go', async () => {
    h.clear.mockResolvedValue({ ok: true, data: undefined });
    h.returned = [
      request(sentBack({ id: 'e-back', attachmentChanges: TWO_PAPERS })),
      change(sentBack({ id: 'e-upd' })),
    ];
    onPhone('nmwc:create:u-sales:papers:c1:e-back', [{ kind: 'ID_CARD', chosen: true, ids: ['i-new'] }]);
    onPhone('nmwc:create:u-sales:papers:c1:new', [
      { kind: 'VAT_CERT', chosen: true, ids: ['v-new'] },
      // Went with the request, and no answer came: the request's, not a new one.
      { kind: 'TAX_CARD', chosen: true, ids: ['t1'] },
    ]);
    await rejected();
    const paper = card('Al Noor Trading');
    expect(paper.getAttribute('href')).toBe('/customers/c1/renew-papers?returned=e-back');
    expect(
      within(paper).getByText("Renewed paper · Still to send: Owner's ID card and Tax card")
    ).toBeTruthy();
    expect(within(paper).getByText('The page is not readable.')).toBeTruthy();
    const ordinary = card('Bahja Stores');
    expect(ordinary.getAttribute('href')).toBe('/customers/c2/edit?returned=e-upd');
    expect(ordinary.textContent).not.toMatch(/Renewed paper|Still to send/);
    expect(h.toSendAsked).toEqual([['u-sales', ['e-back']]]);

    const [clearPaper, clearChange] = screen.getAllByRole('button', { name: CLEAR });
    fireEvent.click(clearChange!);
    const ofChange = screen.getByRole('dialog');
    expect(ofChange.textContent).toContain('Clear this from Needs correction?');
    expect(ofChange.textContent).not.toMatch(/photos/);
    fireEvent.click(within(ofChange).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(clearPaper!);
    const ofPaper = screen.getByRole('dialog');
    expect(ofPaper.textContent).toContain('Clear these 2 renewed papers?');
    expect(ofPaper.textContent).toContain(
      "Owner's ID card and Tax card will not be sent again, and the photos of this request are removed"
    );
    expect(ofPaper.textContent).toContain('Other photos that you have not sent yet stay on this phone.');
    fireEvent.click(within(ofPaper).getByRole('button', { name: 'Clear it' }));
    await screen.findByRole('button', { name: 'Cleared' }, { timeout: 10_000 });
    expect(h.hardReplace, 'the answer has drawn the list anew').not.toHaveBeenCalled();
    expect(h.clear).toHaveBeenCalledWith({ editId: 'e-back' });
    expect(phoneKeys()).toEqual(['nmwc:create:u-sales:papers:c1:new']);
    expect(window.localStorage.getItem(phoneKeys()[0]!)).toContain('v-new');
    expect(window.localStorage.getItem(phoneKeys()[0]!)).not.toContain('TAX_CARD');
  });

  it('sent back at the first step: the Manager’s to the sender of a paper, the Supervisor’s as ever on a change', async () => {
    h.returned = [
      request(byTheManager({ id: 'e-back', attachmentChanges: TWO_PAPERS })),
      change(byTheManager({ id: 'e-upd' })),
    ];
    await rejected();
    expect(within(card('Al Noor Trading')).getByText('At the Manager step')).toBeTruthy();
    expect(card('Al Noor Trading').textContent).not.toMatch(/Supervisor/);
    expect(within(card('Bahja Stores')).getByText('At the Supervisor step')).toBeTruthy();
  });

  it('one that was sent again in part says what is left of it, and what is on its way', async () => {
    h.returned = [request(sentBack({ id: 'e-back', attachmentChanges: THREE_PAPERS }))];
    h.toSend = { 'e-back': ['ID_CARD', 'TAX_CARD'] };
    await rejected();
    expect(
      within(card('Al Noor Trading')).getByText(
        "Renewed paper · Still to send: Owner's ID card and Tax card · Already sent again: VAT registration certificate"
      )
    ).toBeTruthy();
  });
});

describe('the customer’s page', () => {
  const RENEW = 'Renew credit papers';

  it.each(['SALESMAN', 'MANAGER'])(
    'a %s finds the way to renew a paper of a credit customer',
    async (role) => {
      as(role);
      const { container } = await profile();
      expect(screen.getByRole('link', { name: RENEW }).getAttribute('href')).toBe(
        '/customers/c1/renew-papers'
      );
      // The way there and nothing about the papers themselves: showing them is not decided.
      expect(screen.getByText('Credit papers').closest('div')!.textContent).toBe(
        `Credit papers${RENEW}`
      );
      expect(container.textContent).not.toMatch(
        /ID card|Tax card|VAT registration|Membership|On file/
      );
      expect(container.querySelector('img')).toBeNull();
    }
  );

  it.each(['SALESMAN', 'MANAGER'])('never of a cash customer (%s)', async (role) => {
    as(role);
    await profile({ paymentTerms: 'CASH' });
    expect(screen.queryByText(/credit papers/i)).toBeNull();
  });

  it.each([
    'STEWARD',
    'SUPERVISOR',
    'VIEWER',
    'ACCOUNTANT',
    'FINANCE_MANAGER',
    'GM',
    'SALES_DIRECTOR',
  ])('not for a %s, who may not send one', async (role) => {
    as(role);
    await profile();
    expect(screen.queryByText(/credit papers/i)).toBeNull();
    // Nor is a list of sent-back papers asked for.
    expect(h.returnedAsked).toEqual([]);
  });

  it.each(['SALESMAN', 'MANAGER'])(
    'his own paper that was sent back (%s): why, and the form with its pages',
    async (role) => {
      as(role);
      h.returned = [request(sentBack({ id: 'e-back' }))];
      await profile();
      const said = screen
        .getByText(/^Your renewed paper was sent back by Accountant Aisha, /)
        .closest('div')!;
      expect(said.textContent).toContain('The page is not readable.');
      expect(said.textContent).toContain('At the Accountant step.');
      expect(within(said).getByText('Still to send: Tax card.')).toBeTruthy();
      expect(
        within(said).getByRole('link', { name: 'Open the form to fix it' }).getAttribute('href')
      ).toBe('/customers/c1/renew-papers?returned=e-back');
      expect(screen.queryByText(/Your changes were sent back/)).toBeNull();
    }
  );

  it('sent back by the Manager: his step is called so', async () => {
    as('SALESMAN');
    h.returned = [request(byTheManager({ id: 'e-back' }))];
    await profile();
    const said = screen.getByText(/^Your renewed paper was sent back by Manager Muna, /).closest('div')!;
    expect(said.textContent).toContain('At the Manager step.');
    expect(said.textContent).not.toMatch(/Supervisor/);
  });

  it('several papers sent back: a banner for each, latest first, with what each still waits for', async () => {
    h.returned = [
      request(sentBack({ id: 'e-new', decisionReason: null, steps: [], attachmentChanges: PAPER })),
      request(sentBack({ id: 'e-old', attachmentChanges: THREE_PAPERS })),
    ];
    h.toSend = { 'e-old': ['VAT_CERT'] };
    await profile();
    const banners = screen
      .getAllByText(/^Your renewed paper was sent back/)
      .map((t) => t.closest('div')!);
    expect(
      banners.map((b) => [
        within(b).getByRole('link', { name: 'Open the form to fix it' }).getAttribute('href'),
        within(b).getByText(/^Still to send/).textContent,
      ])
    ).toEqual([
      ['/customers/c1/renew-papers?returned=e-new', 'Still to send: Tax card.'],
      [
        '/customers/c1/renew-papers?returned=e-old',
        "Still to send: VAT registration certificate. Already sent again: Owner's ID card and Tax card.",
      ],
    ]);
  });

  it('a change and a paper both sent back: each banner opens its own form', async () => {
    h.returned = [
      change(sentBack({ id: 'e-upd', customerId: 'c1' })),
      request(sentBack({ id: 'e-back' })),
    ];
    await profile();
    // Of his changes the latest alone, as before; of his papers every one that waits.
    expect(h.returnedAsked).toEqual([
      ['u-sales', { customerId: 'c1', updatesOnly: true, take: 1 }],
      ['u-sales', { customerId: 'c1', papersOnly: true }],
    ]);
    const hrefIn = (text: RegExp) =>
      within(screen.getByText(text).closest('div')!)
        .getByRole('link', { name: 'Open the form to fix it' })
        .getAttribute('href');
    expect(hrefIn(/^Your changes were sent back/)).toBe('/customers/c1/edit?returned=e-upd');
    expect(hrefIn(/^Your renewed paper was sent back/)).toBe(
      '/customers/c1/renew-papers?returned=e-back'
    );
  });
});

describe('the edit form, beside a waiting paper', () => {
  async function edit() {
    h.customer = {
      id: 'c1',
      legalName: 'Al Noor Trading',
      nmwcCode: 'NMWC-000001',
      paymentTerms: 'CREDIT',
      status: 'ACTIVE',
      branches: [{ id: 'b1', routeId: 'r1', regionId: 'g1', deletedAt: null }],
    };
    const { default: Page } = await import('@/app/(app)/customers/[id]/edit/page');
    render(
      await Page({ params: Promise.resolve({ id: 'c1' }), searchParams: Promise.resolve({}) })
    );
  }

  it('somebody else’s is called a renewed paper, and no supervisor is named', async () => {
    h.pending = request({ submittedById: 'u-other', submittedBy: { fullName: 'Salim Al Harthy' } });
    await edit();
    expect(
      screen.getByText(
        'A renewed credit paper of this customer, sent by Salim Al Harthy, is waiting for approval. You can save drafts but cannot submit until it is decided.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/supervisor/i)).toBeNull();
  });

  it('his own too', async () => {
    h.pending = request({ submittedById: 'u-sales' });
    await edit();
    expect(
      screen.getByText(/is waiting for review\. You cannot submit changes until it is decided\.$/)
        .textContent
    ).toMatch(/^Your renewed.paper request/);
    expect(screen.queryByText(/supervisor/i)).toBeNull();
  });

  it('an ordinary change of somebody else’s says what it always said', async () => {
    h.pending = change({ submittedById: 'u-other', submittedBy: { fullName: 'Salim Al Harthy' } });
    await edit();
    expect(
      screen.getByText(/^A submission is already pending review \(by Salim Al Harthy\)\./)
    ).toBeTruthy();
  });
});
