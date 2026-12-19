/**
 * Owner decisions 2026-12-19: the page where new pages of a credit customer's ID
 * card, membership certificate, VAT certificate or tax card are sent
 * (app/(app)/customers/[id]/renew-papers/page.tsx).
 *
 *   - For the route's salesman and the region's Manager, of a CREDIT customer.
 *     Anybody else lands on the customer's page, as from the edit form.
 *   - What is on file is "On file" or "Not on file", and nothing more: no picture,
 *     no date, no number of pages. Showing the papers is not decided.
 *   - Words and no form where nothing he took would be accepted: his route is off,
 *     the customer has a request waiting, or (a salesman) the customer's own
 *     details are not complete.
 *   - One that was sent back: why, what he had sent, its pages when he asks for
 *     them, and that they are deleted 30 days after the send-back.
 *
 * The real form is rendered, and the real access rule and reader of a request's
 * pages are asked; the rows are fakes that answer each query's own `where` and
 * `select`. The form's behaviour: renew-papers-form.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { matchesWhere } from '../support/where-eval';

type Row = Record<string, unknown>;
type Query = { where: Row; select: Record<string, unknown> };

const h = vi.hoisted(() => ({
  user: null as null | { id: string; role: string; username: string },
  scope: {
    ownedRouteId: null as string | null,
    teamRouteIds: [] as string[],
    managedRegionIds: [] as string[],
  },
  customers: [] as Array<Record<string, unknown>>,
  edits: [] as Array<Record<string, unknown>>,
  files: [] as Array<Record<string, unknown>>,
  routeActive: true,
  returnedIds: [] as string[],
  returnedAsked: [] as unknown[],
  fileQueries: [] as Array<{ where: Record<string, unknown>; select: Record<string, unknown> }>,
  cleared: [] as Array<{ editId: string; then: string; paper?: boolean }>,
}));

vi.mock('@/lib/auth', () => ({ auth: async () => (h.user ? { user: h.user } : null) }));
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
vi.mock('@/lib/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/access')>()),
  loadScope: async () => h.scope,
}));
vi.mock('@/lib/returned-work', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/returned-work')>()),
  openReturnedIds: async (_db: unknown, userId: string, filter: unknown) => {
    h.returnedAsked.push([userId, filter]);
    return h.returnedIds;
  },
}));
vi.mock('@/app/(app)/rejected/ClearReturned', () => ({
  ClearReturned: (p: (typeof h.cleared)[number]) => {
    h.cleared.push(p);
    return <button>Nothing to send again — clear this</button>;
  },
}));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({
  PhotoCaptureSlot: (p: { initial?: { attachmentId: string } | null }) => (
    <span data-testid="slot">{p.initial?.attachmentId ?? 'empty'}</span>
  ),
}));

/** A row as a `select` reads it: what was not asked for is not there to show. */
function selected(row: Row, select: Record<string, unknown>): Row {
  return Object.fromEntries(
    Object.entries(select).map(([key, want]) => {
      if (want === true) return [key, row[key]];
      const { where = {}, select: inner } = want as {
        where?: Row;
        select: Record<string, unknown>;
      };
      const value = row[key] as Row | Row[] | null;
      if (!value) return [key, value];
      return [
        key,
        Array.isArray(value)
          ? value.filter((v) => matchesWhere(v, where)).map((v) => selected(v, inner))
          : selected(value, inner),
      ];
    })
  );
}
const find = (rows: Row[], { where, select }: Query) =>
  rows.filter((r) => matchesWhere(r, where)).map((r) => selected(r, select));

vi.mock('@/lib/db', () => ({
  prisma: {
    customer: { findFirst: async (q: Query) => find(h.customers, q)[0] ?? null },
    customerEdit: {
      findFirst: async (q: Query) => find(h.edits, q)[0] ?? null,
      findUnique: async (q: Query) => find(h.edits, q)[0] ?? null,
    },
    attachment: {
      findMany: async (q: Query) => {
        h.fileQueries.push(q);
        return find(h.files, q);
      },
    },
    route: { findUnique: async () => ({ isActive: h.routeActive }) },
  },
}));

import RenewPapersPage from '@/app/(app)/customers/[id]/renew-papers/page';
import {
  openRequestText,
  paperWaitsFor,
  papersOf,
} from '@/app/(app)/customers/[id]/renew-papers/words';
import { ROUTE_INACTIVE_MESSAGE } from '@/lib/errors';
import { RENEWED_PAPER_NOT_CREDIT_MESSAGE, renewedPaperEntries } from '@/lib/renewed-papers';

const ID = "Owner's ID card";
const MEMBERSHIP = 'Membership certificate';
const VAT = 'VAT registration certificate';
const TAX = 'Tax card';

const customer = (over: Row = {}): Row => ({
  id: 'c1',
  deletedAt: null,
  nmwcCode: 'NMWC-000001',
  legalName: 'Al Noor Trading',
  paymentTerms: 'CREDIT',
  status: 'ACTIVE',
  channelId: 'ch1',
  subChannelId: null,
  primaryPhone: '+96891234567',
  contactPerson: 'Said',
  crNumber: null,
  crPhotoId: null,
  branches: [
    { routeId: 'r1', regionId: 'g1', deletedAt: null },
    { routeId: 'r2', regionId: 'g2', deletedAt: null },
    // A shop that is gone gives nobody a say.
    { routeId: 'r9', regionId: 'g9', deletedAt: new Date('2026-01-01T00:00:00Z') },
  ],
  ...over,
});

const file = (id: string, kind: string, over: Row = {}): Row => ({
  id,
  kind,
  customerId: 'c1',
  editId: null,
  deletedAt: null,
  createdAt: new Date('2026-03-05T08:00:00Z'),
  ...over,
});

const request = (over: Row = {}): Row => ({
  id: 'e1',
  customerId: 'c1',
  process: 'UPDATE',
  target: 'CUSTOMER',
  branchId: null,
  isReactivation: false,
  state: 'SUBMITTED',
  fieldChanges: [],
  attachmentChanges: renewedPaperEntries([{ kind: 'TAX_CARD', attachmentIds: ['t1'] }]),
  pendingRole: 'SUPERVISOR',
  submittedAt: new Date('2026-12-01T06:00:00Z'),
  submittedById: 'u-other',
  submittedBy: { fullName: 'Salim Al Harthy' },
  cycle: 1,
  decisionReason: null,
  reviewedAt: null,
  reviewedBy: null,
  steps: [],
  ...over,
});

const decision = (over: Row = {}): Row => ({
  id: 'd1',
  cycle: 1,
  stepIndex: 0,
  role: 'SUPERVISOR',
  decision: 'REJECTED',
  reason: 'The second page is not readable.',
  at: new Date('2026-12-02T06:30:00Z'),
  actor: { fullName: 'Manager Muna' },
  ...over,
});

/** A request of his that came back, with both its papers' photos still on it. */
const sentBack = (over: Row = {}): Row =>
  request({
    id: 'e-back',
    state: 'NEEDS_CORRECTION',
    submittedById: 'u-sales',
    submittedBy: { fullName: 'Said Ali' },
    pendingRole: null,
    attachmentChanges: renewedPaperEntries([
      { kind: 'ID_CARD', attachmentIds: ['i1', 'i2'] },
      { kind: 'TAX_CARD', attachmentIds: ['t1'] },
    ]),
    steps: [decision()],
    ...over,
  });
const itsPages = () => [
  file('i1', 'ID_CARD', { customerId: null, editId: 'e-back' }),
  file('i2', 'ID_CARD', { customerId: null, editId: 'e-back' }),
  file('t1', 'TAX_CARD', { customerId: null, editId: 'e-back' }),
];

function asSalesman(routeId: string | null = 'r1') {
  h.user = { id: 'u-sales', role: 'SALESMAN', username: 'mct01' };
  h.scope = { ownedRouteId: routeId, teamRouteIds: [], managedRegionIds: [] };
}
function asManager(regions = ['g1']) {
  h.user = { id: 'u-mgr', role: 'MANAGER', username: 'mgr' };
  h.scope = { ownedRouteId: null, teamRouteIds: [], managedRegionIds: regions };
}

const open = async (returned?: string, id = 'c1') =>
  render(
    await RenewPapersPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve(returned ? { returned } : {}),
    })
  );

/** One paper's own part of the form. */
const paper = (name: string) => screen.getByRole('region', { name });
const pagesOf = (name: string) =>
  within(paper(name))
    .queryAllByTestId('slot')
    .map((s) => s.textContent);
const theForm = () => screen.queryByRole('button', { name: /Submit for approval/ });
const link = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

beforeEach(() => {
  asSalesman();
  h.customers = [customer()];
  h.edits = [];
  h.files = [];
  h.routeActive = true;
  h.returnedIds = [];
  h.returnedAsked = [];
  h.fileQueries = [];
  h.cleared = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  document.documentElement.className = '';
});

describe('who it is for', () => {
  it('the salesman with a branch of the customer on his route', async () => {
    await open();
    expect(screen.getByRole('heading', { level: 1, name: 'Al Noor Trading' })).toBeTruthy();
    expect(screen.getByText('NMWC-000001 · Renew credit papers')).toBeTruthy();
    expect(theForm()).toBeTruthy();
    expect(screen.getByText(/It goes to the Manager first, then to the Accountant\./)).toBeTruthy();
  });

  it('a Manager of its region, whose own goes straight to the Accountant', async () => {
    asManager();
    await open();
    expect(theForm()).toBeTruthy();
    expect(screen.getByText(/It goes straight to the Accountant\./)).toBeTruthy();
  });

  it.each([
    ['a salesman of another route', () => asSalesman('r3')],
    ['a salesman whose shop there is deleted', () => asSalesman('r9')],
    ['a salesman with no route', () => asSalesman(null)],
    ['a Manager of another region', () => asManager(['g3'])],
    ['a Manager with no regions', () => asManager([])],
  ])('not %s', async (_who, as) => {
    as();
    await expect(open()).rejects.toThrow('REDIRECT /customers/c1');
  });

  // Owner rule 1: nobody else, whatever else he may do to the customer.
  it.each([
    'STEWARD',
    'SUPERVISOR',
    'VIEWER',
    'ACCOUNTANT',
    'FINANCE_MANAGER',
    'GM',
    'SALES_DIRECTOR',
  ])('not a %s', async (role) => {
    h.user = { id: 'u-x', role, username: 'x' };
    h.scope = { ownedRouteId: 'r1', teamRouteIds: ['r1'], managedRegionIds: ['g1', 'g2'] };
    await expect(open()).rejects.toThrow('REDIRECT /customers/c1');
  });

  it('nobody signed out, and no customer that is not there', async () => {
    await expect(open(undefined, 'c-none')).rejects.toThrow('notFound');
    h.customers = [customer({ deletedAt: new Date() })];
    await expect(open()).rejects.toThrow('notFound');
    h.user = null;
    await expect(open()).rejects.toThrow('REDIRECT /login');
  });

  // Owner rule 4.
  it.each([asSalesman, asManager])('never of a cash customer', async (as) => {
    as();
    h.customers = [customer({ paymentTerms: 'CASH' })];
    await expect(open()).rejects.toThrow('REDIRECT /customers/c1');
  });

  it('a closed or suspended customer too, as for any update', async () => {
    for (const status of ['CLOSED', 'SUSPENDED']) {
      h.customers = [customer({ status })];
      await open();
      expect(theForm(), status).toBeTruthy();
      cleanup();
    }
  });
});

describe('what is on file', () => {
  it('is said per paper and nothing more: no picture, no date, no number of pages', async () => {
    h.files = [
      file('on-file-1', 'ID_CARD'),
      file('on-file-2', 'ID_CARD'),
      file('on-file-3', 'VAT_CERT'),
      // Not the customer's: removed, on another customer, or taken for a request.
      file('gone', 'TAX_CARD', { deletedAt: new Date('2026-04-01T00:00:00Z') }),
      file('anothers', 'TAX_CARD', { customerId: 'c2' }),
      file('in-flight', 'MEMBERSHIP_CERT', { customerId: null, editId: 'e9' }),
    ];
    const { container } = await open();
    expect(paper(ID).textContent).toBe(`${ID}On fileRenew`);
    expect(paper(VAT).textContent).toBe(`${VAT}On fileRenew`);
    expect(paper(MEMBERSHIP).textContent).toBe(`${MEMBERSHIP}Not on fileRenew`);
    expect(paper(TAX).textContent).toBe(`${TAX}Not on fileRenew`);

    expect(container.querySelector('img, picture, canvas, video')).toBeNull();
    expect(container.innerHTML).not.toMatch(/on-file-|\/api\/photos/);
    expect(container.textContent).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{2,4}|\b20\d\d\b/);
    // And nothing more of them is read to show.
    expect(h.fileQueries.map((q) => q.select)).toEqual([{ kind: true }]);
  });
});

describe('the customer’s own details (owner rule 7)', () => {
  const incomplete = customer({ channelId: null, primaryPhone: null, contactPerson: ' ' });

  it('incomplete: which ones, the way to them, and that the change must be approved first', async () => {
    h.customers = [incomplete];
    const { container } = await open();
    expect(theForm()).toBeNull();
    const said = screen.getByText("Complete the customer's details first.").parentElement!;
    expect(said.textContent).toBe(
      "Complete the customer's details first. Missing: Channel, Primary phone, Contact person."
    );
    expect(
      screen.getByText(
        'Send the missing details for approval. Once that change is approved, you can send the renewed paper.'
      )
    ).toBeTruthy();
    expect(link("Complete the customer's details")).toBe('/customers/c1/edit');
    expect(link('Back to the customer')).toBe('/customers/c1');
    // The shops are not asked about, whatever they lack.
    expect(container.textContent).not.toMatch(/GPS|Address|Shop photo|branch/i);
  });

  it('names only what is missing', async () => {
    h.customers = [customer({ primaryPhone: null })];
    await open();
    expect(screen.getByText(/Missing:/).textContent).toContain('Missing: Primary phone.');
  });

  it('a Manager is not held to it', async () => {
    asManager();
    h.customers = [incomplete];
    await open();
    expect(theForm()).toBeTruthy();
    expect(screen.queryByText(/Complete the customer/)).toBeNull();
  });

  it('the CR number is the Data Steward’s on a credit customer, so it is never asked for here', async () => {
    vi.stubEnv('SALESMAN_SUBMIT_GATE', 'FULL');
    h.customers = [customer({ subChannelId: 'sc1' })];
    await open();
    expect(theForm()).toBeTruthy();
  });
});

describe('when nothing can be sent now', () => {
  it('his route is switched off: told so, with no form', async () => {
    h.routeActive = false;
    await open();
    expect(theForm()).toBeNull();
    expect(
      screen.getByText(
        `${ROUTE_INACTIVE_MESSAGE} You cannot send a renewed paper until the route is active again.`
      )
    ).toBeTruthy();
    expect(link('Back to the customer')).toBe('/customers/c1');
    cleanup();
    // A Manager has no route.
    asManager();
    await open();
    expect(theForm()).toBeTruthy();
  });

  it('his own paper is waiting: which, and for whom', async () => {
    h.edits = [request({ submittedById: 'u-sales', pendingRole: 'ACCOUNTANT' })];
    await open();
    expect(theForm()).toBeNull();
    const said = screen.getByText(
      /^Your renewed paper \(Tax card\), sent at .* is waiting for the Accountant\./
    );
    expect(said.textContent).toMatch(/You can send another one once it is decided\.$/);
    expect(screen.queryByText(/supervisor/i)).toBeNull();
  });

  it('another request of the customer is waiting: what it is and whose', async () => {
    h.edits = [
      request({
        attachmentChanges: null,
        fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }],
      }),
    ];
    await open();
    expect(theForm()).toBeNull();
    expect(
      screen.getByText(
        /^A change to this customer, sent by Salim Al Harthy at .* is waiting for approval\. You can send a renewed paper once it is decided\.$/
      )
    ).toBeTruthy();
    cleanup();
    // A Manager meets the same: one open request per customer, whoever sends.
    asManager();
    await open();
    expect(theForm()).toBeNull();
  });

  it('a decided request, or one on another customer, holds nothing back', async () => {
    h.edits = [request({ state: 'APPROVED' }), request({ id: 'e2', customerId: 'c2' })];
    await open();
    expect(theForm()).toBeTruthy();
  });
});

describe('a paper that was sent back', () => {
  beforeEach(() => {
    h.edits = [sentBack()];
    h.files = itsPages();
    h.returnedIds = ['e-back'];
  });
  const THIRTY_DAYS =
    'If you do not send it again, its photos are deleted 30 days after it was sent back.';

  it('opened from Work: why, at which step, what he had sent, and its pages on the form', async () => {
    await open('e-back');
    expect(h.returnedAsked).toEqual([['u-sales', { customerId: 'c1', papersOnly: true, take: 1 }]]);
    const said = screen.getByText(/^Sent back to you by Manager Muna, /).parentElement!;
    expect(said.textContent).toContain('The second page is not readable.');
    expect(screen.getByText('At the Supervisor step.')).toBeTruthy();
    expect(screen.getByText("You had sent: Owner's ID card and Tax card.")).toBeTruthy();
    expect(
      screen.getByText(
        'The pages you sent are below. Remove or retake the ones that were not good, then submit again.'
      )
    ).toBeTruthy();
    expect(screen.getByText(THIRTY_DAYS)).toBeTruthy();
    expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
    expect(pagesOf(TAX)).toEqual(['t1', 'empty']);
    expect(pagesOf(VAT)).toEqual([]);
    // The photos go with it when he clears it, so it says so (ClearReturned `paper`).
    expect(h.cleared).toEqual([{ paper: true, editId: 'e-back', then: '/customers/c1' }]);
  });

  it('the Accountant’s words when the Manager only passed them on', async () => {
    h.edits = [
      sentBack({
        steps: [
          decision({
            id: 'd0',
            decision: 'APPROVED',
            reason: null,
            at: new Date('2026-12-02T05:00:00Z'),
          }),
          decision({
            id: 'd1',
            stepIndex: 1,
            role: 'ACCOUNTANT',
            reason: 'The ID card has expired.',
            at: new Date('2026-12-02T06:00:00Z'),
            actor: { fullName: 'Accountant Aisha' },
          }),
          decision({
            id: 'd2',
            reason: 'Please take it again',
            at: new Date('2026-12-02T07:00:00Z'),
          }),
        ],
      }),
    ];
    await open('e-back');
    expect(
      screen.getByText(/^Sent back to you by Manager Muna/).parentElement!.textContent
    ).toContain('Please take it again');
    expect(screen.getByText(/The ID card has expired\./).textContent).toContain('Accountant Aisha');
  });

  it('a plain visit says why but starts empty: a month later the old photos must not go along', async () => {
    await open();
    expect(screen.getByText(/^Sent back to you by Manager Muna/)).toBeTruthy();
    expect(screen.getByText(/The form below starts empty\./).textContent).toBe(
      'The form below starts empty. If you send it without them, the photos you sent before are removed.'
    );
    expect(link('Use the pages I sent')).toBe('/customers/c1/renew-papers?returned=e-back');
    expect(theForm()).toBeTruthy();
    expect(screen.queryAllByTestId('slot')).toEqual([]);
    expect(screen.getByText(THIRTY_DAYS)).toBeTruthy();
  });

  it('?returned= anything else fills nothing in', async () => {
    await open('e-old');
    expect(screen.queryAllByTestId('slot')).toEqual([]);
    cleanup();
    // Answered or cleared since: his link is old.
    h.returnedIds = [];
    await open('e-back');
    expect(screen.queryByText(/Sent back to you/)).toBeNull();
    expect(screen.queryAllByTestId('slot')).toEqual([]);
    expect(theForm()).toBeTruthy();
  });

  it('pages that are no longer there are not offered, and he is told', async () => {
    h.files = itsPages().filter((f) => f.id !== 'i2');
    await open('e-back');
    expect(pagesOf(ID)).toEqual(['i1', 'empty']);
    expect(screen.getByText(/^Some of the pages you sent are no longer there\./)).toBeTruthy();
    cleanup();
    h.files = [];
    await open('e-back');
    expect(pagesOf(ID)).toEqual(['empty']);
    expect(pagesOf(TAX)).toEqual(['empty']);
    expect(
      screen.getByText(
        'The pages you sent are no longer there. Take them again, then submit again.'
      )
    ).toBeTruthy();
    // Nothing is left to delete.
    expect(screen.queryByText(THIRTY_DAYS)).toBeNull();
  });

  it('a Manager’s own, the same', async () => {
    asManager();
    h.edits = [
      sentBack({
        submittedById: 'u-mgr',
        steps: [decision({ role: 'ACCOUNTANT', actor: { fullName: 'Accountant Aisha' } })],
      }),
    ];
    await open('e-back');
    expect(h.returnedAsked).toEqual([['u-mgr', { customerId: 'c1', papersOnly: true, take: 1 }]]);
    expect(screen.getByText(/^Sent back to you by Accountant Aisha/)).toBeTruthy();
    expect(screen.getByText('At the Accountant step.')).toBeTruthy();
    expect(pagesOf(ID)).toEqual(['i1', 'i2', 'empty']);
  });

  it('with something in the way there is no form, so no page of his is offered or loaded', async () => {
    h.edits = [sentBack(), request()];
    await open('e-back');
    expect(theForm()).toBeNull();
    expect(screen.getByText(/^Sent back to you by Manager Muna/)).toBeTruthy();
    expect(
      screen.getByText(/^A renewed paper of this customer \(Tax card\), sent by Salim Al Harthy/)
    ).toBeTruthy();
    expect(screen.queryByText(/The form below|are below/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Use the pages I sent' })).toBeNull();
    expect(h.fileQueries.map((q) => q.select)).toEqual([{ kind: true }]);
  });

  it('the customer went to cash terms: told why nothing can be sent, and he can clear it', async () => {
    h.customers = [customer({ paymentTerms: 'CASH' })];
    await open('e-back');
    expect(theForm()).toBeNull();
    expect(screen.getByText(/^Sent back to you by Manager Muna/)).toBeTruthy();
    expect(screen.getByText(RENEWED_PAPER_NOT_CREDIT_MESSAGE)).toBeTruthy();
    expect(h.cleared).toHaveLength(1);
  });
});

describe('the words for a request', () => {
  const papers = (attachmentChanges: unknown) =>
    papersOf(request({ attachmentChanges }) as unknown as Parameters<typeof papersOf>[0]);

  it('names its papers; one that cannot be read is still said to be about papers', () => {
    expect(papers(renewedPaperEntries([{ kind: 'VAT_CERT', attachmentIds: ['v1', 'v2'] }]))).toBe(
      VAT
    );
    const [entry] = renewedPaperEntries([{ kind: 'VAT_CERT', attachmentIds: ['v1'] }]);
    expect(papers([{ ...entry, kind: 'OTHER' }])).toBe('Credit papers');
  });

  it('never says a paper waits for "your supervisor"', () => {
    expect(paperWaitsFor('SUPERVISOR')).toBe('the Manager');
    expect(paperWaitsFor(null)).toBe('the Manager');
    expect(paperWaitsFor('ACCOUNTANT')).toBe('the Accountant');
  });

  it('what holds a renewed paper back, his or another’s', () => {
    const now = new Date('2026-12-19T09:00:00Z');
    const say = (over: Row, his: boolean) =>
      openRequestText(
        request({
          submittedAt: new Date('2026-12-19T06:42:00Z'),
          ...over,
        }) as unknown as Parameters<typeof openRequestText>[0],
        his,
        now
      );
    const change = {
      attachmentChanges: null,
      fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }],
    };
    const branch = { ...change, target: 'BRANCH', branchId: 'b1' };
    expect(say({}, true)).toBe(
      'Your renewed paper (Tax card), sent at 10:42, is waiting for the Manager. You can send another one once it is decided.'
    );
    expect(say({}, false)).toBe(
      'A renewed paper of this customer (Tax card), sent by Salim Al Harthy at 10:42, is waiting for the Manager. You can send another one once it is decided.'
    );
    expect(say(change, true)).toBe(
      'Your change to this customer, sent at 10:42, is waiting for approval. You can send a renewed paper once it is decided.'
    );
    expect(say(branch, true)).toMatch(
      /^Your request to mark a branch closed, sent at 10:42, is waiting for approval\./
    );
    expect(say({ ...branch, isReactivation: true }, false)).toMatch(
      /^A request to reactivate a branch, sent by Salim Al Harthy at 10:42, is waiting for approval\./
    );
  });
});
