/**
 * Renewed credit papers (owner decisions 2026-12-19) on the approver's screens:
 * the request's own page (/approvals/[id]) and the queue (/approvals), rendered
 * with their real client components. The session, the actions and the database
 * are fakes; the fake tables read a query's WHOLE `where`, and throw on a part
 * they do not model, so a page that asks for too little or too much shows it.
 *
 * The rule under test: an approver never decides on pages other than those he
 * was shown. `shownPages` reads the pictures off the screen, and the decision
 * token the buttons send is compared with exactly those, then put through the
 * server's own check (lib/decision-token.ts) before and after a page changes.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  user: { id: 'm1', role: 'MANAGER', username: 'm1' },
  regions: ['g1'] as string[],
  edits: [] as Record<string, unknown>[],
  attachments: [] as Record<string, unknown>[],
  attachmentFindMany: vi.fn(),
  /** What the stale-field check of an ordinary update reads. */
  staleReads: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
  bulkApprove: vi.fn(),
  bulkReject: vi.fn(),
  queueItems: [] as Array<{ id: string; decisionToken: string; renewedPaper: string | null }>,
}));

const OPERATORS = ['in', 'notIn', 'some', 'none', 'every'];
/**
 * Prisma's `where` over plain rows, relations included, which the queues ask for
 * (tests/support/where-eval.ts reads flat ones). Anything it does not model throws.
 */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Row[]).every((w) => matches(row, w));
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (!(key in row)) throw new Error(`fake table: a row has no "${key}"`);
    const value = row[key];
    if (cond === null || typeof cond !== 'object') return value === cond;
    const ops = Object.entries(cond as Row);
    if (!ops.every(([op]) => OPERATORS.includes(op))) return value != null && matches(value as Row, cond as Row);
    return ops.every(([op, arg]) => {
      if (op === 'in') return (arg as unknown[]).includes(value);
      if (op === 'notIn') return !(arg as unknown[]).includes(value);
      const list = value as Row[];
      if (op === 'some') return list.some((r) => matches(r, arg as Row));
      if (op === 'none') return !list.some((r) => matches(r, arg as Row));
      return list.every((r) => matches(r, arg as Row));
    });
  });
}
/** Prisma's `select`: a column the page forgot comes back undefined, as from the database. */
function project(row: Row, select: Row | undefined): Row {
  if (!select) return row;
  return Object.fromEntries(
    Object.entries(select).map(([k, v]) => {
      const nested = row[k];
      const inner = v && typeof v === 'object' ? (v as { select?: Row }).select : undefined;
      if (v === true || nested == null) return [k, nested];
      return [k, Array.isArray(nested) ? nested.map((r) => project(r as Row, inner)) : project(nested as Row, inner)];
    })
  );
}

vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: h.user }) }));
vi.mock('@/lib/access', () => ({
  loadScope: async () => ({ ownedRouteId: null, teamRouteIds: [], managedRegionIds: h.regions }),
  canSeeCustomer: () => true,
  // As lib/access.ts for a region approver: the shops of his regions.
  filterBranchesByScope: (_u: unknown, branches: Array<{ regionId: string; deletedAt: Date | null }>) =>
    branches.filter((b) => !b.deletedAt && h.regions.includes(b.regionId)),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    customerEdit: {
      findUnique: async ({ where }: { where: { id: string } }) => h.edits.find((e) => e.id === where.id) ?? null,
      findMany: async (args: { where: Row; select?: Row }) =>
        h.edits.filter((e) => matches(e, args.where)).map((e) => project(e, args.select)),
      count: async (args: { where: Row }) => h.edits.filter((e) => matches(e, args.where)).length,
    },
    attachment: { findMany: h.attachmentFindMany },
    branch: { findMany: async () => [] },
    channel: { findMany: async () => [] },
    subChannel: { findMany: async () => [] },
    customer: {
      findUnique: async (...a: unknown[]) => {
        h.staleReads(...a);
        return null;
      },
      findMany: async () => [],
    },
    user: {
      findUnique: async (...a: unknown[]) => {
        h.staleReads(...a);
        return null;
      },
    },
  },
}));
vi.mock('@/services/edits', () => ({
  approveEditAction: vi.fn(),
  approveEditAndGoAction: h.approve,
  rejectEditAndGoAction: h.reject,
  bulkApproveEditsAction: h.bulkApprove,
  bulkRejectEditsAction: h.bulkReject,
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound');
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  unstable_rethrow: () => {},
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
// The real queue, with the cards it was given kept for the tests that read a token.
vi.mock('@/app/(app)/approvals/BulkApprovalQueue', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/app/(app)/approvals/BulkApprovalQueue')>();
  return {
    ...real,
    BulkApprovalQueue: (props: Parameters<typeof real.BulkApprovalQueue>[0]) => {
      h.queueItems = props.items;
      return <real.BulkApprovalQueue {...props} />;
    },
  };
});

import ApprovalDetailPage from '@/app/(app)/approvals/[id]/page';
import ApprovalsPage from '@/app/(app)/approvals/page';
import { DECISION_APPROVED, DECISION_REJECTED, freezeChain, freezePaperChain, renewedPaperChain } from '@/lib/approval-chains';
import {
  STALE_VIEW_CODE,
  assertDecisionView,
  assertGuaranteesAsViewed,
  guaranteeDigest,
  parseDecisionToken,
  type DecidedRow,
  type DecisionRow,
} from '@/lib/decision-token';
import {
  RENEWED_PAPER_ACTION,
  RENEWED_PAPER_BULK_REFUSED_MESSAGE,
  RENEWED_PAPER_UNREADABLE_MESSAGE,
  renewedPaperEntries,
  renewedPaperTokenIds,
  type RenewedPaper,
} from '@/lib/renewed-papers';

const MUSCAT = { id: 'm1', role: 'MANAGER', username: 'm1' };
const ACCOUNTANT = { id: 'a1', role: 'ACCOUNTANT', username: 'a1' };
const as = (user: typeof h.user, regions: string[] = ['g1']) => {
  h.user = user;
  h.regions = regions;
};

const shop = (id: string, regionId: string, routeId: string) => ({
  id,
  branchName: `Shop ${id}`,
  branchCode: `NMWC-000123-${id}`,
  address: 'Way 1',
  gpsLat: null,
  gpsLng: null,
  gpsAccuracy: null,
  gpsCapturedAt: null,
  shopPhotoId: null as string | null,
  signboardPhotoId: null as string | null,
  routeId,
  regionId,
  deletedAt: null,
  route: { code: routeId.toUpperCase() },
});
/** A credit customer with a shop in each of two regions. */
const CUSTOMER = {
  id: 'c1',
  legalName: 'Muscat Pearl',
  nmwcCode: 'NMWC-000123',
  temixCode: null,
  deletedAt: null,
  crPhotoId: null,
  completenessScore: 80,
  paymentTerms: 'CREDIT',
  branches: [shop('b1', 'g1', 't1'), shop('b2', 'g2', 't2')],
};
const SALESMAN = {
  id: 's1',
  fullName: 'Salesman One',
  username: 's1',
  supervisorId: null,
  role: 'SALESMAN',
  ownedRouteId: 't1',
  ownedRoute: { regionId: 'g1' },
};
const MANAGER = { ...SALESMAN, id: 'm9', fullName: 'Manager Nine', username: 'm9', role: 'MANAGER', ownedRouteId: null, ownedRoute: null };

const STAGE = new Date('2026-12-19T09:15:00.789Z');
const ID_CARD: RenewedPaper = { kind: 'ID_CARD', attachmentIds: ['new-1', 'new-2'] };
const TAX_CARD: RenewedPaper = { kind: 'TAX_CARD', attachmentIds: ['tax-1'] };

/** A request row, at the Manager's step of a salesman's paper unless said otherwise. */
function request(papers: RenewedPaper[], over: Row = {}): Row {
  return {
    id: 'e1',
    process: 'UPDATE',
    target: 'CUSTOMER',
    isReactivation: false,
    branchId: null,
    customerId: 'c1',
    customer: CUSTOMER,
    state: 'SUBMITTED',
    cycle: 1,
    currentStepIndex: 0,
    pendingRole: 'SUPERVISOR',
    approvalChain: freezePaperChain(renewedPaperChain('SALESMAN')),
    stageEnteredAt: STAGE,
    submittedAt: new Date('2026-12-19T07:00:00Z'),
    slaDueAt: null,
    escalationLevel: 0,
    fieldChanges: [],
    attachmentChanges: renewedPaperEntries(papers),
    submitGate: { v: 1, branchIds: ['b1'] },
    requestedCreditLimit: null,
    requestedPaymentTermDays: null,
    decisionReason: null,
    reviewedAt: null,
    reviewedBy: null,
    submittedBy: SALESMAN,
    customerDraft: null,
    branchDrafts: [],
    steps: [],
    ...over,
  };
}
const decided = (stepIndex: number, decision: string, at: string, over: Row = {}) => ({
  id: `s-${stepIndex}-${at}`,
  stepIndex,
  cycle: 1,
  role: stepIndex === 0 ? 'SUPERVISOR' : 'ACCOUNTANT',
  decision,
  reason: null,
  at: new Date(at),
  actorId: stepIndex === 0 ? 'm1' : 'a1',
  actor: { fullName: stepIndex === 0 ? 'Manager One' : 'Accountant One' },
  ...over,
});
const CHECKED = decided(0, DECISION_APPROVED, '2026-12-19T08:00:00Z');
/** The same request once the Manager has sent it on. */
const atAccountant = (over: Row = {}): Row => ({
  currentStepIndex: 1,
  pendingRole: 'ACCOUNTANT',
  steps: [CHECKED],
  ...over,
});

let clock = 0;
/** A live page; `over` says whose it is: the request's, or on the customer's file. */
const page = (id: string, kind: string, over: Row): Row => ({
  id,
  kind,
  editId: null,
  customerId: null,
  branchExtraId: null,
  deletedAt: null,
  createdAt: new Date(Date.UTC(2026, 0, 1) + clock++ * 1000),
  ...over,
});
const sent = (id: string, kind: string, over: Row = {}) => page(id, kind, { editId: 'e1', ...over });
const onFile = (id: string, kind: string, over: Row = {}) => page(id, kind, { customerId: 'c1', ...over });
/** Two pages on file and two new ones; a tax card that nothing is sent for. */
const idCardPages = () => [
  onFile('old-1', 'ID_CARD'),
  onFile('old-2', 'ID_CARD', { editId: 'e-onboarding' }),
  onFile('old-tax', 'TAX_CARD'),
  onFile('old-gone', 'ID_CARD', { deletedAt: new Date() }),
  onFile('other-customer', 'ID_CARD', { customerId: 'c2' }),
  sent('new-1', 'ID_CARD'),
  sent('new-2', 'ID_CARD'),
];

beforeEach(() => {
  clock = 0;
  as(MUSCAT);
  h.edits = [];
  h.attachments = [];
  h.queueItems = [];
  h.staleReads.mockReset();
  h.approve.mockReset().mockResolvedValue(undefined);
  h.reject.mockReset().mockResolvedValue(undefined);
  h.bulkApprove.mockReset();
  h.bulkReject.mockReset();
  h.attachmentFindMany.mockReset().mockImplementation(async (args: { where: Row; select?: Row }) =>
    h.attachments
      .filter((a) => matches(a, args.where))
      .sort((a, b) => Number(a.createdAt) - Number(b.createdAt))
      .map((a) => project(a, args.select))
  );
});
afterEach(cleanup);

async function open(edit: Row) {
  h.edits = [edit];
  render(await ApprovalDetailPage({ params: Promise.resolve({ id: edit.id as string }) }));
}
const section = () => screen.getByRole('heading', { level: 2, name: /^Renewed paper: / }).closest('section')!;
const srcIds = (el: HTMLElement) =>
  within(el)
    .queryAllByRole('img')
    .map((i) => i.getAttribute('src')!.replace('/api/photos/', ''));
/** One paper's two sides, as they are on the screen. */
function shownPaper(name: string) {
  const block = within(section()).getByRole('heading', { level: 3, name }).parentElement!;
  const side = (heading: RegExp) => {
    const title = within(block).queryByText(heading);
    return title ? { title: title.textContent!, ids: srcIds(title.parentElement!) } : null;
  };
  return { block, current: side(/^On file now /), next: side(/^New /) };
}
/** Every page of the request on the screen, new and on file, paper by paper. */
function shownPages() {
  const papers = within(section())
    .getAllByRole('heading', { level: 3 })
    .map((el) => shownPaper(el.textContent!));
  return {
    next: papers.flatMap((p) => p.next?.ids ?? []),
    current: papers.flatMap((p) => p.current?.ids ?? []),
  };
}
const dialog = () => screen.getByRole('dialog');
async function approve(): Promise<string> {
  const { title, button } = openApprove();
  expect(title).not.toBe('');
  fireEvent.click(button);
  await waitFor(() => expect(h.approve).toHaveBeenCalledTimes(1));
  const form = Object.fromEntries((h.approve.mock.calls[0]![0] as FormData).entries());
  expect(Object.keys(form).sort()).toEqual(['decisionToken', 'editId']);
  return form.decisionToken as string;
}
function openApprove() {
  fireEvent.click(screen.getByRole('button', { name: '✓ Approve' }));
  const buttons = within(dialog()).getAllByRole('button');
  return {
    title: within(dialog()).getByRole('heading').textContent,
    text: dialog().textContent!,
    button: buttons[buttons.length - 1]!,
  };
}
/** The server's two checks of a decision (services/edits.ts calls both), on the tables as they are now. */
async function serverAnswer(edit: Row, token: string): Promise<string> {
  const view = parseDecisionToken(token)!;
  const tx = { attachment: { findMany: h.attachmentFindMany }, $queryRaw: vi.fn() };
  try {
    assertDecisionView(view, edit as unknown as DecisionRow & DecidedRow);
    await assertGuaranteesAsViewed(
      tx as unknown as Parameters<typeof assertGuaranteesAsViewed>[0],
      edit as unknown as Parameters<typeof assertGuaranteesAsViewed>[1],
      view
    );
    return 'accepted';
  } catch (err) {
    return (err as { code: string }).code;
  }
}

describe('the request’s page: the old and the new pages side by side', () => {
  it('one paper: its pages on file now beside the new ones, in order, each opening the photo itself', async () => {
    h.attachments = idCardPages();
    await open(request([ID_CARD]));
    expect(section().querySelector('h2')!.textContent).toBe("Renewed paper: Owner's ID card");
    const { current, next, block } = shownPaper("Owner's ID card");
    expect(current).toEqual({ title: 'On file now (2)', ids: ['old-1', 'old-2'] });
    expect(next).toEqual({ title: 'New (2)', ids: ['new-1', 'new-2'] });
    // Each picture says which it is, and opens through the photo route, in a tab of its own.
    expect(within(block).getByAltText("Owner's ID card, on file now, page 2").getAttribute('src')).toBe('/api/photos/old-2');
    const link = within(block).getByAltText("Owner's ID card, new, page 1").closest('a')!;
    expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual(['/api/photos/new-1', '_blank']);
    // Nothing of another customer, another kind, or one removed earlier.
    expect(shownPages()).toEqual({ next: ['new-1', 'new-2'], current: ['old-1', 'old-2'] });
    expect(screen.queryByText(/No field changes/)).toBeNull();
    expect(screen.queryByText(/approved or sent back together/)).toBeNull();
  });

  it('is the same at both steps', async () => {
    h.attachments = idCardPages();
    await open(request([ID_CARD]));
    const atManager = section().innerHTML;
    cleanup();
    as(ACCOUNTANT);
    await open(request([ID_CARD], atAccountant()));
    expect(section().innerHTML).toBe(atManager);
    expect(screen.queryByText(/No field changes/)).toBeNull();
  });

  it('none on file: says so, and shows the new pages', async () => {
    h.attachments = [sent('new-1', 'ID_CARD'), sent('new-2', 'ID_CARD')];
    await open(request([ID_CARD]));
    const { block, current, next } = shownPaper("Owner's ID card");
    expect(current).toBeNull();
    expect(within(block).getByText('None on file')).toBeTruthy();
    expect(next).toEqual({ title: 'New (2)', ids: ['new-1', 'new-2'] });
  });

  it('two papers: each on its own, decided together', async () => {
    h.attachments = [...idCardPages().filter((a) => a.id !== 'old-tax'), sent('tax-1', 'TAX_CARD')];
    await open(request([TAX_CARD, ID_CARD]));
    expect(section().querySelector('h2')!.textContent).toBe("Renewed paper: Owner's ID card and Tax card");
    expect(within(section()).getByText('These 2 papers are approved or sent back together.')).toBeTruthy();
    expect(within(section()).getAllByRole('heading', { level: 3 }).map((el) => el.textContent)).toEqual([
      "Owner's ID card",
      'Tax card',
    ]);
    const tax = shownPaper('Tax card');
    expect(tax.current).toBeNull();
    expect(within(tax.block).getByText('None on file')).toBeTruthy();
    expect(tax.next).toEqual({ title: 'New (1)', ids: ['tax-1'] });
    expect(shownPages()).toEqual({ next: ['new-1', 'new-2', 'tax-1'], current: ['old-1', 'old-2'] });
  });

  it('a page removed since it was sent is said to be missing, and what that means at this step', async () => {
    h.attachments = [onFile('old-1', 'ID_CARD'), sent('new-1', 'ID_CARD'), sent('new-2', 'ID_CARD', { deletedAt: new Date() })];
    await open(request([ID_CARD]));
    expect(shownPaper("Owner's ID card").next).toEqual({ title: 'New (1)', ids: ['new-1'] });
    const missing = '1 page was removed since the request was sent — ';
    expect(section().textContent).toContain(
      `${missing}it will be refused at the last step; reject it and say which page is missing.`
    );
    cleanup();
    as(ACCOUNTANT);
    await open(request([ID_CARD], atAccountant()));
    expect(section().textContent).toContain(`${missing}it cannot be approved; reject it and say which page is missing.`);
  });

  it('a customer’s shop photos and its new pages count together towards the slow loading of a large page', async () => {
    const shops = Array.from({ length: 20 }, (_, i) => ({
      ...shop(`s${i}`, 'g1', 't1'),
      shopPhotoId: `front-${i}`,
      signboardPhotoId: `sign-${i}`,
    }));
    const big = { ...CUSTOMER, branches: shops };
    const states = () => [...document.querySelectorAll('[data-photo-state]')].map((el) => el.getAttribute('data-photo-state'));
    // 40 shop photos: as ever. With one new page, 41: every picture waits its turn.
    await open(request([], { customer: big, attachmentChanges: [], submitGate: null }));
    expect(states()).toEqual([]);
    cleanup();
    h.attachments = [sent('tax-1', 'TAX_CARD')];
    await open(request([TAX_CARD], { customer: big }));
    expect(states()).toHaveLength(41);
    cleanup();
    // Approved, and renewed again since: the later page is not shown here, so it is not counted.
    h.attachments = [onFile('later-1', 'TAX_CARD', { editId: 'e2' })];
    await open(request([TAX_CARD], { customer: big, state: 'APPROVED', pendingRole: null }));
    expect(srcIds(section())).toEqual([]);
    expect(states()).toEqual([]);
  });
});

describe('an approver never decides on pages other than those shown', () => {
  it.each([
    ['one paper', [ID_CARD], idCardPages],
    ['two papers', [ID_CARD, TAX_CARD], () => [...idCardPages(), sent('tax-1', 'TAX_CARD')]],
    ['none on file', [ID_CARD], () => [sent('new-1', 'ID_CARD'), sent('new-2', 'ID_CARD')]],
    // A live page the request claims beyond its list: shown, and bound.
    ['a page more than was sent', [ID_CARD], () => [...idCardPages(), sent('new-extra', 'ID_CARD')]],
  ] as Array<[string, RenewedPaper[], () => Row[]]>)(
    '%s: the decision names exactly the pictures on the screen, and the server takes it, at both steps',
    async (_name, papers, pages) => {
      for (const [user, over] of [
        [MUSCAT, {}],
        [ACCOUNTANT, atAccountant()],
      ] as Array<[typeof h.user, Row]>) {
        as(user);
        h.approve.mockClear();
        clock = 0;
        h.attachments = pages();
        const edit = request(papers, over);
        await open(edit);
        const shown = shownPages();
        expect(shown.next.length).toBeGreaterThan(0);
        const token = await approve();
        expect(parseDecisionToken(token)!.guarantees).toBe(guaranteeDigest(renewedPaperTokenIds(shown.next, shown.current)));
        expect(await serverAnswer(edit, token)).toBe('accepted');
        cleanup();
      }
    }
  );

  it('a page that changes after he opened it, on either side, makes the decision stale', async () => {
    const change: Array<[string, () => void]> = [
      ['a page goes on file', () => h.attachments.push(onFile('old-3', 'ID_CARD'))],
      ['a page on file is removed', () => (h.attachments[0]!.deletedAt = new Date())],
      ['a new page is removed', () => (h.attachments.find((a) => a.id === 'new-2')!.deletedAt = new Date())],
      ['a new page is added', () => h.attachments.push(sent('new-3', 'ID_CARD'))],
    ];
    for (const [what, happens] of change) {
      h.approve.mockClear();
      h.attachments = idCardPages();
      const edit = request([ID_CARD]);
      await open(edit);
      const token = await approve();
      expect(await serverAnswer(edit, token)).toBe('accepted');
      happens();
      expect(await serverAnswer(edit, token), what).toBe(STALE_VIEW_CODE);
      cleanup();
    }
  });

  it('the stale-field check of an ordinary update is not asked: a paper changes no field', async () => {
    as(ACCOUNTANT);
    h.attachments = idCardPages();
    await open(request([ID_CARD], atAccountant()));
    expect(h.staleReads).not.toHaveBeenCalled();
    expect(screen.queryByText(/previous version of the form|changed after/i)).toBeNull();
  });
});

describe('the words say what the decision does', () => {
  it('the Manager’s step: it goes to the Accountant, and nothing on file changes yet', async () => {
    h.attachments = idCardPages();
    await open(request([ID_CARD]));
    const { title, text } = openApprove();
    expect(title).toBe('Send on to Accountant?');
    expect(text).toContain('the new pages go to the Accountant');
    expect(text).toContain('The pages on the customer’s file do not change until the Accountant approves.');
    expect(within(dialog()).getByRole('button', { name: 'Approve and send on' })).toBeTruthy();
  });

  it('the Accountant’s step: the pages on file now are replaced', async () => {
    as(ACCOUNTANT);
    h.attachments = [...idCardPages(), sent('tax-1', 'TAX_CARD')];
    await open(request([ID_CARD, TAX_CARD], atAccountant()));
    const { title, text } = openApprove();
    expect(title).toBe('Replace the pages on file?');
    expect(text).toContain(
      "Owner's ID card and Tax card: the new pages go on the customer’s file now, and the pages on file now are replaced."
    );
    expect(text).not.toMatch(/delete|for good|No field|go live/i);
    expect(within(dialog()).getByRole('button', { name: 'Approve and replace' })).toBeTruthy();
  });

  it('the Accountant’s step with none on file: they go on file, and nothing is said to be replaced', async () => {
    as(ACCOUNTANT);
    h.attachments = [sent('new-1', 'ID_CARD'), sent('new-2', 'ID_CARD')];
    await open(request([ID_CARD], atAccountant()));
    const { title, text } = openApprove();
    expect(title).toBe('Put the new pages on file?');
    expect(text).toContain('There are none on file to replace.');
    expect(text).not.toMatch(/are replaced/);
    expect(within(dialog()).getByRole('button', { name: 'Approve and put on file' })).toBeTruthy();
  });

  it('a refusal says who gets it back: the salesman, the Manager’s step, or the Manager who sent it', async () => {
    const refuse = async (user: typeof h.user, edit: Row) => {
      as(user);
      h.attachments = idCardPages();
      await open(edit);
      fireEvent.click(screen.getByRole('button', { name: '✗ Reject' }));
      const form = screen.getByRole('textbox').closest('form')!;
      const words = [
        form.querySelector('textarea')!.parentElement!.querySelector('label')!.textContent,
        within(form).getByRole('button', { name: /^✗ Send back/ }).textContent,
      ];
      cleanup();
      return words;
    };
    expect(await refuse(MUSCAT, request([ID_CARD]))).toEqual(['Reason for the salesman *', '✗ Send back to salesman']);
    expect(await refuse(ACCOUNTANT, request([ID_CARD], atAccountant()))).toEqual([
      'Reason for the Supervisor *',
      '✗ Send back to Supervisor',
    ]);
    const own = {
      submittedBy: MANAGER,
      approvalChain: freezePaperChain(renewedPaperChain('MANAGER')),
      pendingRole: 'ACCOUNTANT',
    };
    expect(await refuse(ACCOUNTANT, request([ID_CARD], own))).toEqual(['Reason for the Manager *', '✗ Send back to Manager']);
  });
});

describe('a request that cannot be read', () => {
  const entry = (over: Row) => ({ v: 1, action: RENEWED_PAPER_ACTION, kind: 'ID_CARD', attachmentId: 'new-1', ...over });
  it.each([
    ['a kind that is none of the four papers', { attachmentChanges: [entry({ kind: 'GUARANTEE' })] }],
    ['a later shape', { attachmentChanges: [entry({ v: 2 })] }],
    ['a page beside something else', { attachmentChanges: [entry({}), { v: 1, action: 'EVIDENCE', attachmentId: 'x' }] }],
    ['a field change beside the pages', { fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] }],
    ['changes that are not a list', { fieldChanges: { field: 'customer.notes' } }],
    ['a shop', { branchId: 'b1', target: 'BRANCH' }],
    ['no customer', { customerId: null }],
  ] as Array<[string, Row]>)('%s: a plain message, and neither Approve nor Reject', async (_what, over) => {
    h.attachments = idCardPages();
    for (const [user, step] of [
      [MUSCAT, {}],
      [ACCOUNTANT, atAccountant()],
    ] as Array<[typeof h.user, Row]>) {
      as(user);
      await open(request([ID_CARD], { ...step, ...over }));
      expect(screen.getByText(RENEWED_PAPER_UNREADABLE_MESSAGE)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull();
      expect(screen.queryByRole('heading', { name: /^Renewed paper: / })).toBeNull();
      expect(screen.queryByText(/No field changes/)).toBeNull();
      cleanup();
    }
  });

  it('whoever only reads it is not told that the step’s approver can decide it: nobody can', async () => {
    h.attachments = idCardPages();
    as(ACCOUNTANT, ['g2']);
    await open(request([ID_CARD], atAccountant({ attachmentChanges: [entry({ v: 2 })] })));
    expect(screen.getByText(RENEWED_PAPER_UNREADABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('an ordinary update with nothing in it keeps its own line, and is not taken for a paper', async () => {
    await open(request([], { attachmentChanges: [], approvalChain: freezeChain([renewedPaperChain('SALESMAN')[0]!]) }));
    expect(screen.getByText('No field changes were captured on this edit.')).toBeTruthy();
    expect(screen.queryByText(RENEWED_PAPER_UNREADABLE_MESSAGE)).toBeNull();
  });
});

describe('once decided', () => {
  it('approved: its pages are the ones on file, and nothing is said to be beside them', async () => {
    as(ACCOUNTANT);
    h.attachments = [
      sent('new-1', 'ID_CARD', { customerId: 'c1' }),
      sent('new-2', 'ID_CARD', { customerId: 'c1' }),
      onFile('old-1', 'ID_CARD', { deletedAt: new Date() }),
    ];
    const approved = {
      state: 'APPROVED',
      pendingRole: null,
      reviewedAt: new Date('2026-12-19T10:00:00Z'),
      reviewedBy: { fullName: 'Accountant One' },
      steps: [CHECKED, decided(1, DECISION_APPROVED, '2026-12-19T10:00:00Z')],
    };
    await open(request([ID_CARD], atAccountant(approved)));
    expect(within(section()).getByText('Put on file (2)')).toBeTruthy();
    expect(within(section()).queryByText(/On file now|None on file|New \(/)).toBeNull();
    expect(srcIds(section())).toEqual(['new-1', 'new-2']);
    expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull();
    cleanup();

    // Renewed again since: its pages have left the file, and it does not claim otherwise.
    h.attachments = [
      sent('new-1', 'ID_CARD', { customerId: 'c1', deletedAt: new Date() }),
      sent('new-2', 'ID_CARD', { customerId: 'c1', deletedAt: new Date() }),
      onFile('later-1', 'ID_CARD', { editId: 'e2' }),
    ];
    await open(request([ID_CARD], atAccountant(approved)));
    expect(within(section()).getByText('Put on file (2)')).toBeTruthy();
    expect(section().textContent).toContain('2 pages are no longer on file: replaced or removed since.');
    expect(srcIds(section())).toEqual([]);
  });

  it('sent back: what was sent, beside what is on file', async () => {
    h.attachments = idCardPages();
    await open(
      request([ID_CARD], {
        state: 'NEEDS_CORRECTION',
        pendingRole: null,
        reviewedAt: new Date('2026-12-19T10:00:00Z'),
        reviewedBy: { fullName: 'Manager One' },
        steps: [decided(0, DECISION_REJECTED, '2026-12-19T10:00:00Z', { reason: 'Page 2 is blurred.' })],
      })
    );
    expect(within(section()).getByText('On file now (2)')).toBeTruthy();
    expect(within(section()).getByText('Sent (2)')).toBeTruthy();
    // In the decision at the top, and in the chain's history.
    expect(screen.getAllByText(/Page 2 is blurred\./)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull();
  });

  it('sent back, and sent again since in a newer request: it still says how many pages it was sent with', async () => {
    h.attachments = idCardPages().filter((a) => a.id !== 'new-2');
    await open(
      request([ID_CARD], {
        state: 'NEEDS_CORRECTION',
        pendingRole: null,
        reviewedAt: new Date('2026-12-19T10:00:00Z'),
        reviewedBy: { fullName: 'Manager One' },
        steps: [decided(0, DECISION_REJECTED, '2026-12-19T10:00:00Z', { reason: 'Page 2 is blurred.' })],
      })
    );
    expect(within(section()).getByText('Sent (2)')).toBeTruthy();
    expect(section().textContent).toContain('1 page is no longer with this request.');
  });
});

describe('a customer with shops in two regions', () => {
  it('its request is decided by the Accountant of the sender’s region; the other one is told he cannot', async () => {
    h.attachments = idCardPages();
    const note = 'For your information: this request is waiting at the Accountant step, which you cannot decide.';
    as(ACCOUNTANT, ['g1']);
    await open(request([ID_CARD], atAccountant()));
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    as({ ...ACCOUNTANT, id: 'a2', username: 'a2' }, ['g2']);
    await open(request([ID_CARD], atAccountant()));
    expect(screen.getByRole('note').textContent).toContain(note);
    // What he reads is the same: the papers are the customer's, not a shop's.
    expect(shownPages()).toEqual({ next: ['new-1', 'new-2'], current: ['old-1', 'old-2'] });
  });

  it('and only that Accountant has it in his queue', async () => {
    h.attachments = idCardPages();
    h.edits = [
      request([ID_CARD], atAccountant()),
      // Sent by the other region's Manager for the same customer.
      request([TAX_CARD], {
        id: 'e2',
        submittedBy: MANAGER,
        approvalChain: freezePaperChain(renewedPaperChain('MANAGER')),
        pendingRole: 'ACCOUNTANT',
        submitGate: { v: 1, branchIds: ['b2'] },
      }),
    ];
    for (const [region, id] of [
      ['g1', 'e1'],
      ['g2', 'e2'],
    ]) {
      as(ACCOUNTANT, [region!]);
      render(await ApprovalsPage());
      expect(h.queueItems.map((i) => i.id), region).toEqual([id]);
      expect(screen.getByText('1 pending')).toBeTruthy();
      cleanup();
    }
    as(ACCOUNTANT, ['g3']);
    render(await ApprovalsPage());
    expect(screen.getByText('Nothing pending')).toBeTruthy();
  });
});

describe('the queue', () => {
  const update = (id: string): Row =>
    request([], {
      id,
      attachmentChanges: [],
      fieldChanges: [{ field: 'customer.contactPerson', before: null, after: 'Ali' }],
      approvalChain: freezeChain([renewedPaperChain('SALESMAN')[0]!]),
      customer: { ...CUSTOMER, legalName: `Shop of ${id}`, branches: [shop('b1', 'g1', 't1')] },
    });
  const single = (over: Row = {}): Row => ({ customer: { ...CUSTOMER, branches: [shop('b1', 'g1', 't1')] }, ...over });

  it('the card names the papers, and is locked: no tick box, the shared message, left out of Select all', async () => {
    h.attachments = [...idCardPages(), sent('tax-1', 'TAX_CARD')];
    h.edits = [request([ID_CARD, TAX_CARD], single()), update('u1'), update('u2')];
    render(await ApprovalsPage());
    const card = screen.getByRole('link', { name: /Muscat Pearl/ }).closest('li')!;
    expect(card.textContent).toContain("NMWC-000123 · Renewed paper: Owner's ID card and Tax card");
    expect(card.textContent).not.toMatch(/\d change/);
    expect(within(card).getByRole('link').getAttribute('href')).toBe('/approvals/e1');
    expect(within(card).queryByRole('checkbox')).toBeNull();
    const lock = within(card).getByRole('img', { name: 'Renewed paper: open it to decide' });
    expect(lock.getAttribute('title')).toBe(RENEWED_PAPER_BULK_REFUSED_MESSAGE);
    // Said in words as well: a title is not read on a phone.
    expect(
      screen.getByText(
        'Renewed papers are approved one at a time: open each card marked with a lock to see the old and the new pages.'
      )
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByRole('button', { name: '✓ Approve 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reject 2/ })).toBeTruthy();
  });

  it('a queue of renewed papers only shows no dead Select all; one without any says nothing about them', async () => {
    h.attachments = idCardPages();
    h.edits = [request([ID_CARD], single())];
    render(await ApprovalsPage());
    expect(screen.queryByRole('checkbox')).toBeNull();
    cleanup();
    h.edits = [update('u1')];
    render(await ApprovalsPage());
    expect(screen.queryByText(/Renewed paper/)).toBeNull();
    expect(screen.getByText('NMWC-000123 · 1 change')).toBeTruthy();
    // And no page of any customer is read for it.
    expect(h.attachmentFindMany).toHaveBeenCalledTimes(1);
  });

  it('each card carries the token its own page would: the server takes it for a rejection in bulk', async () => {
    h.attachments = [
      ...idCardPages(),
      sent('tax-1', 'TAX_CARD', { editId: 'e2' }),
      onFile('old-tax-2', 'TAX_CARD', { customerId: 'c2' }),
    ];
    const second = single({ customer: { ...CUSTOMER, id: 'c2', branches: [shop('b3', 'g1', 't1')] }, customerId: 'c2', id: 'e2' });
    h.edits = [request([ID_CARD], single()), request([TAX_CARD], second), update('u1')];
    render(await ApprovalsPage());
    // One read for every paper on the page, whatever their number.
    expect(h.attachmentFindMany).toHaveBeenCalledTimes(1);
    const tokenOf = (id: string) => h.queueItems.find((i) => i.id === id)!.decisionToken;
    const bound = (id: string) => parseDecisionToken(tokenOf(id))!.guarantees;
    expect(bound('e1')).toBe(guaranteeDigest(renewedPaperTokenIds(['new-1', 'new-2'], ['old-1', 'old-2'])));
    expect(bound('e2')).toBe(guaranteeDigest(renewedPaperTokenIds(['tax-1'], ['old-tax-2'])));
    expect(bound('u1')).toBeNull();
    for (const edit of h.edits) expect(await serverAnswer(edit, tokenOf(edit.id as string)), String(edit.id)).toBe('accepted');
    // The very token of the request's own page.
    cleanup();
    await open(request([ID_CARD], single()));
    expect(await approve()).toBe(tokenOf('e1'));
  });

  it('one that cannot be read says so on its card, and is locked', async () => {
    h.attachments = idCardPages();
    h.edits = [request([ID_CARD], single({ fieldChanges: [{ field: 'customer.notes', before: null, after: 'x' }] })), update('u1')];
    render(await ApprovalsPage());
    const card = screen.getByRole('link', { name: /Muscat Pearl/ }).closest('li')!;
    expect(card.textContent).toContain('Renewed paper: cannot be read');
    expect(within(card).queryByRole('checkbox')).toBeNull();
    expect(within(card).getByRole('img', { name: 'Renewed paper: open it to decide' })).toBeTruthy();
    expect(await serverAnswer(h.edits[0]!, h.queueItems[0]!.decisionToken)).toBe('RENEWED_PAPER_UNREADABLE');
  });
});
