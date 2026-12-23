/**
 * Launch fixes, the salesman's pages for work that came back to him:
 *
 *   - Today's "Needs correction" count, Work's sent-back rows and /rejected
 *     read the sent-back requests that still wait on him (lib/returned-work.ts),
 *     not every NEEDS_CORRECTION row: an update he has sent again stayed there
 *     for good, and the red counter never cleared.
 *   - The red tile on Today, and a line on Work, link to /rejected — on a phone
 *     a salesman had no way to it.
 *   - A sent-back update opens on the edit form with what he sent filled in
 *     (?returned=), not the profile; a close or reactivation still opens the
 *     profile, a new-customer request its create form.
 *   - /rejected lets him clear one he has nothing to send again for — not a
 *     new-customer request, which he withdraws from its own page.
 *   - Nothing says "your supervisor" where a Manager decides: /rejected's
 *     subtitle and a pending reactivation on Work.
 *   - The profile's Recent activity lists no drafts, and words a new customer,
 *     a close and a reactivation as what they are.
 *
 * Which rows are still waiting is proven against Postgres in
 * tests/integration/golive-update-flow.test.ts; here the query is mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, within } from '@testing-library/react';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({
  role: 'SALESMAN',
  openIds: [] as string[],
  openCount: 0,
  rows: [] as Array<Record<string, unknown>>,
  findManyArgs: [] as Array<{ where: Record<string, unknown> }>,
  customer: null as unknown,
  customerArgs: null as unknown,
  hardReplace: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'u-sales', role: h.role, username: 'mct01' } }) }));
vi.mock('@/lib/navigate', () => ({ hardReplace: h.hardReplace }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error('notFound');
  },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('@/app/(app)/rejected/ClearReturned', () => ({
  ClearReturned: ({ editId, then }: { editId: string; then?: string }) => (
    <button data-edit={editId} data-then={then ?? 'the list itself'}>
      Nothing to send again — clear this
    </button>
  ),
}));
vi.mock('@/lib/returned-work', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/returned-work')>()),
  openReturnedIds: vi.fn(async () => h.openIds),
  countOpenReturned: vi.fn(async () => h.openCount),
}));
vi.mock('@/lib/access', () => ({
  loadScope: async () => ({ ownedRouteId: 'r1', teamRouteIds: [], managedRegionIds: [] }),
  canSeeCustomer: () => true,
  filterBranchesByScope: (_u: unknown, b: unknown[]) => b,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUniqueOrThrow: async () => ({ id: 'u-sales', fullName: 'Said Ali', ownedRouteId: 'r1' }) },
    customerEdit: {
      count: async () => 0,
      findMany: async (args: { where: Record<string, unknown> }) => {
        h.findManyArgs.push(args);
        const w = args.where as { id?: { in: string[] }; state?: string };
        if (w.id) return h.rows.filter((r) => w.id!.in.includes(r.id as string));
        return h.rows.filter((r) => r.state === w.state && (!('process' in w) || r.process === (w as { process: string }).process));
      },
    },
    branch: { count: async () => 0, findMany: async () => [] },
    customer: {
      findFirst: async (args: unknown) => {
        h.customerArgs = args;
        return h.customer;
      },
    },
  },
}));

const returned = (over: Record<string, unknown>) => ({
  process: 'UPDATE',
  target: 'CUSTOMER',
  isReactivation: false,
  state: 'NEEDS_CORRECTION',
  customerId: 'c1',
  customer: { id: 'c1', legalName: 'Al Noor Trading', nmwcCode: 'NMWC-000001' },
  customerDraft: null,
  decisionReason: 'Contact role looks wrong.',
  reviewedAt: new Date('2026-10-04T08:00:00Z'),
  reviewedBy: { fullName: 'Manager Muna' },
  submittedAt: new Date('2026-10-03T08:00:00Z'),
  updatedAt: new Date('2026-10-04T08:00:00Z'),
  pendingRole: null,
  ...over,
});

/** One REJECTED EditApproval row (or another decision), as the pages' trail selects it. */
const decisionRow = (
  stepIndex: number,
  role: string,
  reason: string | null,
  by: string,
  min: number,
  cycle = 1,
  decision = 'REJECTED'
) => ({
  id: `d-${cycle}-${stepIndex}-${min}`,
  cycle,
  stepIndex,
  role,
  decision,
  reason,
  at: new Date(Date.UTC(2026, 10, 9, 6, min, 0)),
  actor: { fullName: by },
});

beforeEach(() => {
  h.role = 'SALESMAN';
  h.openIds = [];
  h.openCount = 0;
  h.rows = [];
  h.findManyArgs = [];
  h.customer = null;
  h.customerArgs = null;
  h.hardReplace.mockReset();
});
afterEach(cleanup);

describe('Today', () => {
  it('counts only what still waits on him, and the red tile opens Needs correction', async () => {
    h.openCount = 2;
    const { default: TodayPage } = await import('@/app/(app)/today/page');
    render(await TodayPage({}));
    const tile = screen.getByText('Needs correction').closest('a')!;
    expect(tile.getAttribute('href')).toBe('/rejected');
    expect(within(tile).getByText('2')).toBeTruthy();
    const { countOpenReturned } = await import('@/lib/returned-work');
    expect(countOpenReturned).toHaveBeenCalledWith(expect.anything(), 'u-sales');
  });
});

// He submits a customer and does not wait: Work was drawn before the answer, and went on saying
// "Unfinished create request - tap to continue" of one that was in review.
describe('Work and Today have themselves loaded again when something of his has arrived since', () => {
  it.each([
    ['Work', async () => (await import('@/app/(app)/work/page')).default()],
    ['Today', async () => (await import('@/app/(app)/today/page')).default({})],
  ])('%s', async (_name, page) => {
    const { forgetLateArrival, noteLateArrival } = await import('@/lib/saved-since-load');
    const view = render(await page());
    expect(h.hardReplace).not.toHaveBeenCalled();
    act(() => noteLateArrival());
    expect(h.hardReplace.mock.calls).toEqual([['/']]);
    view.unmount();
    render(await page());
    expect(h.hardReplace, 'or when he comes to it').toHaveBeenCalledTimes(2);
    forgetLateArrival();
  });
});

// Next keeps the page when only the list on it changes. He tapped "Next" while Today was loading:
// that ended the load, and the note stood there unread.
it('Today has itself loaded again for each list of it', async () => {
  const { forgetLateArrival, noteLateArrival } = await import('@/lib/saved-since-load');
  const { default: TodayPage } = await import('@/app/(app)/today/page');
  const view = render(await TodayPage({}));
  act(() => noteLateArrival());
  expect(h.hardReplace).toHaveBeenCalledTimes(1);
  view.rerender(await TodayPage({ searchParams: Promise.resolve({ view: 'no-day' }) }));
  expect(h.hardReplace).toHaveBeenCalledTimes(2);
  forgetLateArrival();
});

describe('Work, for a salesman', () => {
  async function renderWork() {
    const { default: WorkPage } = await import('@/app/(app)/work/page');
    render(await WorkPage());
  }

  it('lists only the sent-back requests still waiting, each opening where it is corrected', async () => {
    h.rows = [
      returned({ id: 'e-upd' }),
      returned({ id: 'e-new', process: 'CREATE', customerId: null, customer: null, customerDraft: { legalName: 'New Shop' } }),
      returned({ id: 'e-close', target: 'BRANCH', customer: { id: 'c2', legalName: 'Closed Shop', nmwcCode: 'N2' }, customerId: 'c2' }),
      // Sent back, but answered since: not among the ids the query returns.
      returned({ id: 'e-answered', customer: { id: 'c3', legalName: 'Answered Shop', nmwcCode: 'N3' }, customerId: 'c3' }),
    ];
    h.openIds = ['e-upd', 'e-new', 'e-close'];
    await renderWork();
    const link = (name: string) => screen.getByText(name).closest('a')!.getAttribute('href');
    expect(link('Al Noor Trading')).toBe('/customers/c1/edit?returned=e-upd');
    expect(link('New Shop')).toBe('/customers/new?edit=e-new');
    expect(link('Closed Shop')).toBe('/customers/c2');
    expect(screen.queryByText('Answered Shop')).toBeNull();
    // No list of every NEEDS_CORRECTION row of his any more.
    expect(h.findManyArgs.some((a) => a.where.state === 'NEEDS_CORRECTION')).toBe(false);
    // "Needs correction", not "Rejected": it was sent back to be fixed.
    expect(screen.queryByText('Rejected')).toBeNull();
    expect(screen.getAllByText('Needs correction').length).toBeGreaterThan(0);
    // And the way to the full list, with why each came back.
    expect(screen.getByRole('link', { name: 'Sent back to you (3) — see why' }).getAttribute('href')).toBe('/rejected');
  });

  // Code review 2026-11-10, finding 18: the row said only the LAST approver's
  // words. It is read from the decisions now: the latest reason of the round,
  // and how many came before it (the list itself is on /rejected).
  it('finding 18: a relayed send-back shows the latest reason and counts the earlier ones; the queries carry the decisions', async () => {
    h.rows = [
      returned({
        id: 'e-new',
        process: 'CREATE',
        customerId: null,
        customer: null,
        customerDraft: { legalName: 'New Shop' },
        cycle: 1,
        decisionReason: 'Please re-verify and resubmit',
        steps: [
          decisionRow(1, 'ACCOUNTANT', 'CR number does not match the photo', 'Accountant Aisha', 20),
          decisionRow(0, 'SUPERVISOR', 'Please re-verify and resubmit', 'Manager Muna', 30),
        ],
      }),
      returned({
        id: 'e-three',
        process: 'CREATE',
        customerId: null,
        customer: null,
        customerDraft: { legalName: 'Thrice Shop' },
        cycle: 2,
        decisionReason: 'Third reason',
        steps: [
          decisionRow(0, 'SUPERVISOR', 'from round 1', 'Manager Muna', 5, 1),
          decisionRow(4, 'GM', 'First reason', 'GM Ghalib', 10, 2),
          decisionRow(3, 'FINANCE_MANAGER', 'Second reason', 'Finance Faisal', 20, 2),
          decisionRow(3, 'FINANCE_MANAGER', 'Third reason', 'Finance Faisal', 40, 2),
        ],
      }),
      // One send-back: the reason alone, from its decision row.
      returned({ id: 'e-upd', cycle: 1, steps: [decisionRow(0, 'SUPERVISOR', 'Contact role looks wrong.', 'Manager Muna', 30)] }),
    ];
    h.openIds = ['e-new', 'e-three', 'e-upd'];
    await renderWork();
    const card = (name: string) => screen.getByText(name).closest('a')!;
    expect(within(card('New Shop')).getByText('Please re-verify and resubmit · and 1 earlier reason in this round')).toBeTruthy();
    expect(within(card('Thrice Shop')).getByText('Third reason · and 2 earlier reasons in this round')).toBeTruthy();
    expect(within(card('Al Noor Trading')).getByText('Contact role looks wrong.')).toBeTruthy();
    // The sent-back rows are read with their decisions, oldest first; his other lists are not.
    const byId = h.findManyArgs.filter((a) => (a.where as { id?: unknown }).id);
    expect(byId).toHaveLength(1);
    expect((byId[0] as unknown as { include: { steps: unknown } }).include.steps).toMatchObject({
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
    });
    for (const a of h.findManyArgs.filter((x) => !(x.where as { id?: unknown }).id)) {
      expect((a as unknown as { include: Record<string, unknown> }).include).not.toHaveProperty('steps');
    }
  });

  it('a pending reactivation is with a Manager, not "your supervisor"', async () => {
    h.rows = [
      returned({ id: 'e-react', state: 'SUBMITTED', target: 'BRANCH', isReactivation: true }),
      returned({ id: 'e-upd', state: 'SUBMITTED' }),
    ];
    await renderWork();
    const card = (id: string) => screen.getAllByText('Al Noor Trading').map((t) => t.closest('a')!)[id === 'e-react' ? 0 : 1]!;
    expect(within(card('e-react')).getByText('Sent to a Manager')).toBeTruthy();
    expect(within(card('e-upd')).getByText('Submitted to your supervisor')).toBeTruthy();
    expect(screen.queryByText(/Sent back to you/)).toBeNull();
  });
});

describe('/rejected', () => {
  it('lists what still waits, says who sent each back, and names no supervisor in the header', async () => {
    h.rows = [returned({ id: 'e-upd' }), returned({ id: 'e-gone', customer: { id: 'c9', legalName: 'Gone', nmwcCode: 'N9' } })];
    h.openIds = ['e-upd'];
    const { default: RejectedPage } = await import('@/app/(app)/rejected/page');
    render(await RejectedPage());
    expect(screen.getByText('1 submission(s) sent back to you')).toBeTruthy();
    expect(screen.queryByText(/supervisor/i)).toBeNull();
    expect(screen.queryByText('Gone')).toBeNull();
    const card = screen.getByText('Al Noor Trading').closest('a')!;
    expect(card.getAttribute('href')).toBe('/customers/c1/edit?returned=e-upd');
    expect(within(card).getByText(/^Sent back by Manager Muna/)).toBeTruthy();
    expect(within(card).queryByText(/Rejected by/)).toBeNull();
  });

  // Finding 18: he cannot open the approver's page, so this card is where he
  // reads an Accountant's reason that a Manager relayed as "Please re-verify".
  it('finding 18: a relayed send-back lists the round’s earlier reasons, and says at which step it was sent back', async () => {
    h.rows = [
      returned({
        id: 'e-new',
        process: 'CREATE',
        customerId: null,
        customer: null,
        customerDraft: { legalName: 'New Shop' },
        cycle: 1,
        decisionReason: 'Please re-verify and resubmit',
        // On the row: whoever decided last. The card reads the decision row itself.
        reviewedBy: { fullName: 'Manager Muna' },
        reviewedAt: new Date('2026-11-09T06:30:00Z'),
        steps: [
          decisionRow(0, 'SUPERVISOR', null, 'Manager Muna', 10, 1, 'APPROVED'),
          decisionRow(1, 'ACCOUNTANT', 'CR number does not match the photo', 'Accountant Aisha', 20),
          decisionRow(0, 'SUPERVISOR', 'Please re-verify and resubmit', 'Manager Muna', 30),
        ],
      }),
    ];
    h.openIds = ['e-new'];
    const { default: RejectedPage } = await import('@/app/(app)/rejected/page');
    render(await RejectedPage());
    const card = screen.getByText('New Shop').closest('a')!;
    // The latest reason in its own element, as before.
    expect(within(card).getByText('Please re-verify and resubmit')).toBeTruthy();
    expect(within(card).getByText('Earlier in this round:')).toBeTruthy();
    expect(within(card).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Accountant step — Accountant Aisha, 09/11/2026: CR number does not match the photo',
    ]);
    // The line he already knows, unchanged, and the step on a line of its own.
    expect(within(card).getByText('Sent back by Manager Muna · 09/11/2026')).toBeTruthy();
    expect(within(card).getByText('At the Supervisor step')).toBeTruthy();
  });

  it('finding 18: one send-back shows no "Earlier" list; a row with no decision rows shows no step', async () => {
    h.rows = [
      returned({ id: 'e-upd', cycle: 1, steps: [decisionRow(0, 'SUPERVISOR', 'Contact role looks wrong.', 'Manager Muna', 30)] }),
      // The step-less fixture every other test here uses: an older row.
      returned({ id: 'e-old', customer: { id: 'c5', legalName: 'Older Shop', nmwcCode: 'N5' }, customerId: 'c5' }),
    ];
    h.openIds = ['e-upd', 'e-old'];
    const { default: RejectedPage } = await import('@/app/(app)/rejected/page');
    render(await RejectedPage());
    expect(screen.queryByText('Earlier in this round:')).toBeNull();
    const fresh = screen.getByText('Al Noor Trading').closest('a')!;
    expect(within(fresh).getByText('Contact role looks wrong.')).toBeTruthy();
    expect(within(fresh).getByText('At the Supervisor step')).toBeTruthy();
    const older = screen.getByText('Older Shop').closest('a')!;
    expect(within(older).getByText('Contact role looks wrong.')).toBeTruthy();
    expect(within(older).getByText(/^Sent back by Manager Muna · 04\/10\/2026$/)).toBeTruthy();
    expect(within(older).queryByText(/^At the /)).toBeNull();
  });

  it('each one he can clear is cleared beside its card, not inside its link; a new-customer request is not', async () => {
    h.rows = [
      returned({ id: 'e-upd' }),
      returned({ id: 'e-close', target: 'BRANCH', customer: { id: 'c2', legalName: 'Closed Shop', nmwcCode: 'N2' }, customerId: 'c2' }),
      returned({ id: 'e-new', process: 'CREATE', customerId: null, customer: null, customerDraft: { legalName: 'New Shop' } }),
    ];
    h.openIds = ['e-upd', 'e-close', 'e-new'];
    const { default: RejectedPage } = await import('@/app/(app)/rejected/page');
    render(await RejectedPage());
    const clears = screen.getAllByRole('button', { name: 'Nothing to send again — clear this' });
    expect(clears.map((b) => b.getAttribute('data-edit'))).toEqual(['e-upd', 'e-close']);
    for (const b of clears) {
      expect(b.closest('a')).toBeNull();
      expect(b.getAttribute('data-then')).toBe('the list itself');
    }
  });
});

describe("the customer profile's Recent activity", () => {
  it('lists no drafts, and says what a new customer, a close and a reactivation were', async () => {
    const edit = (over: Record<string, unknown>) => ({
      id: Math.random().toString(36).slice(2),
      process: 'UPDATE',
      target: 'CUSTOMER',
      isReactivation: false,
      state: 'APPROVED',
      fieldChanges: [],
      submittedAt: new Date('2026-10-01T08:00:00Z'),
      submittedBy: { fullName: 'Said Ali', username: 'mct01' },
      reviewedBy: null,
      ...over,
    });
    h.customer = {
      id: 'c1', legalName: 'Al Noor Trading', nmwcCode: 'NMWC-2026-000001', paymentTerms: 'CASH', status: 'ACTIVE',
      completenessScore: 80, crNumber: null, notes: null, crPhoto: null, channel: null, subChannel: null,
      primaryPhone: null, altPhone: null, contactPerson: null, contactRole: null, branches: [],
      edits: [
        // A customer created by the approval chain: fieldChanges holds only a GPS marker.
        edit({ process: 'CREATE', fieldChanges: [{ field: 'draft.0.gps', before: null, after: { lat: 1, lng: 2 } }] }),
        edit({ target: 'BRANCH', state: 'NEEDS_CORRECTION' }),
        edit({ target: 'BRANCH', isReactivation: true, state: 'SUBMITTED' }),
        edit({ fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] }),
      ],
    };
    const { default: Page } = await import('@/app/(app)/customers/[id]/page');
    render(await Page({ params: Promise.resolve({ id: 'c1' }) }));
    // Drafts are left out by the query itself.
    expect((h.customerArgs as { include: { edits: { where: unknown } } }).include.edits.where).toEqual({
      state: { not: 'DRAFT' },
    });
    expect(screen.getByText('Said Ali requested this new customer')).toBeTruthy();
    expect(screen.getByText('Said Ali asked to mark a branch closed')).toBeTruthy();
    expect(screen.getByText('Said Ali asked to reactivate a branch')).toBeTruthy();
    expect(screen.getByText('Said Ali submitted 1 change(s)')).toBeTruthy();
    expect(screen.queryByText(/submitted 0 change/)).toBeNull();
    expect(screen.queryByText('draft')).toBeNull();
  });
});
