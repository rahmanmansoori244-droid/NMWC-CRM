// @vitest-environment node
/**
 * Owner decisions 2026-12-19 — SENDING a renewed credit paper
 * (services/paper-renewals.ts), the real service with the database answered from
 * memory:
 *   - only the customer's salesman or a Manager of its region, only a live
 *     customer on credit terms, one request at a time; a salesman first has the
 *     customer's own details complete, a Manager does not need them;
 *   - every page is his own capture, live, taken as that paper, and on nothing,
 *     or on the sent-back request he corrects;
 *   - what is stored, claimed, released, written to the ledger and told, all in
 *     one transaction under the customer's lock, where his authority and the
 *     customer's terms are asked again;
 *   - a sent-back paper he does not send keeps its pages and its place on his list
 *     (owner rule 12), and the ledger says which papers were sent again;
 *   - a retry of a send that landed is answered, never sent twice.
 * The same against Postgres: tests/integration/renewed-papers-submit.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Role } from '@prisma/client';
import { freezePaperChain, renewedPaperChain, stepDeadline } from '@/lib/approval-chains';
import { ROUTE_INACTIVE_MESSAGE, registerConflictRecorder } from '@/lib/errors';
import { CUSTOMER_ARCHIVED_MESSAGE } from '@/lib/locks';
import { RENEWED_PAPER_NOT_CREDIT_MESSAGE, readRenewedPapers } from '@/lib/renewed-papers';
import { NO_PAPER_CHOSEN_MESSAGE, PAPER_RENEWAL_UNREADABLE_MESSAGE } from '@/lib/validation/paper-renewal';

type Page = {
  id: string;
  kind: string;
  deletedAt: Date | null;
  capturedById: string;
  capturedAt: Date;
  hash: string | null;
  customerId: string | null;
  branchId: string | null;
  branchExtraId: string | null;
  editId: string | null;
};
type Person = { id: string; role: string; isActive: boolean; regions: string[] };
/** A request of somebody's that pages went with. */
type SentBefore = {
  id: string;
  submittedById: string;
  customerId: string;
  state: string;
  target: string;
  isReactivation: boolean;
  attachmentChanges: Array<{ v: number; action: string; kind: string; attachmentId: string }>;
  submittedAt: Date;
};
type FindFirstWhere = {
  id?: { in: string[] };
  submittedById?: string;
  customerId?: string;
  attachmentChanges?: { array_contains: Array<{ action: string }> };
};

const h = vi.hoisted(() => ({
  session: null as { id: string; role: string; username: string; mustChangePassword?: boolean } | null,
  limited: false,
  customer: null as Record<string, unknown> | null,
  /** What else the customer is by the time its lock is held. */
  meanwhile: {} as Record<string, unknown>,
  archived: false,
  me: {} as Record<string, unknown>,
  managedRegions: [] as string[],
  people: [] as Person[],
  open: null as Record<string, unknown> | null,
  sentBefore: [] as SentBefore[],
  receipt: null as Record<string, unknown> | null,
  pages: [] as Page[],
  /** His sent-back requests of this customer still waiting on him, before and under the lock. */
  returned: [] as string[],
  returnedUnderLock: null as string[] | null,
  /** The papers each of them still waited for when this send began. */
  toSend: {} as Record<string, string[]>,
  /** Runs as the transaction takes the customer's lock: what others did while this waited. */
  onLock: null as null | (() => void),
  insertError: null as unknown,
  calls: [] as Array<[string, unknown]>,
  rolledBack: false,
  txOptions: null as unknown,
}));

vi.mock('@/lib/auth', () => ({ auth: async () => (h.session ? { user: h.session } : null) }));
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => h.calls.push(['revalidate', p]) }));
vi.mock('@/lib/rate-limit', () => ({
  checkLimit: async (key: string) => {
    h.calls.push(['limit', key]);
    return h.limited ? { ok: false, retryAfterSec: 7 } : { ok: true, retryAfterSec: 0 };
  },
  FORM_LIMIT: { capacity: 60, refillPerSec: 1 },
}));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@/lib/logger', () => ({ logger: log }));

const live = (p: Page) => !p.deletedAt && !p.customerId && !p.branchId && !p.branchExtraId;

const tx = vi.hoisted(() => ({
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn(),
  customer: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
  customerEdit: { create: vi.fn(), findMany: vi.fn() },
  attachment: { updateMany: vi.fn(), updateManyAndReturn: vi.fn() },
  auditLog: { create: vi.fn() },
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  notification: { createMany: vi.fn() },
}));
const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
  customer: { findFirst: vi.fn() },
  customerEdit: { findUnique: vi.fn(), findFirst: vi.fn() },
  user: { findUniqueOrThrow: vi.fn() },
  attachment: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));

import { submitPaperRenewalAction } from '@/services/paper-renewals';

const CUST = 'ckcust000000000000000000001';
const EDIT = 'ckedit000000000000000000new';
const BACK = 'ckedit00000000000000000back';
const SEND = '3f1c1d2e-7a4b-4c5d-9e8f-0a1b2c3d4e5f';
const ID1 = 'ckpage0000000000000000id001';
const ID2 = 'ckpage0000000000000000id002';
const TAX1 = 'ckpage000000000000000tax001';
const KEPT = 'ckpage000000000000000kept01';
const LEFT = 'ckpage000000000000000left01';
const VAT1 = 'ckpage000000000000000vat001';
const TAKEN_AT = new Date('2026-12-19T06:00:00.000Z');

const page = (id: string, kind: string, over: Partial<Page> = {}): Page => ({
  id,
  kind,
  deletedAt: null,
  capturedById: 'u-sales',
  capturedAt: TAKEN_AT,
  hash: `hash-${id}`,
  customerId: null,
  branchId: null,
  branchExtraId: null,
  editId: null,
  ...over,
});
const branch = (id: string, routeId: string, regionId: string) => ({ id, routeId, regionId, deletedAt: null });

/** The two papers of most tests: both pages of the ID card, one of the tax card. */
const PAPERS = [
  { kind: 'ID_CARD', attachmentIds: [ID1, ID2] },
  { kind: 'TAX_CARD', attachmentIds: [TAX1] },
];
const send = (over: Record<string, unknown> = {}) =>
  submitPaperRenewalAction({ customerId: CUST, papers: PAPERS, submissionId: SEND, ...over } as never);

const called = (name: string) => h.calls.filter(([n]) => n === name).map(([, a]) => a);
const names = () => h.calls.map(([n]) => n);
/** Nothing at all was written: no transaction began. */
const nothingWritten = () => expect(db.$transaction).not.toHaveBeenCalled();
const sentRow = () => {
  expect(tx.customerEdit.create).toHaveBeenCalledTimes(1);
  return tx.customerEdit.create.mock.calls[0]![0].data as Record<string, unknown>;
};
const asManager = () => {
  h.session = { id: 'u-mgr', role: 'MANAGER', username: 'mct-mgr' };
  h.me = { id: 'u-mgr', role: 'MANAGER', supervisorId: null, ownedRouteId: null, ownedRoute: null };
  h.managedRegions = ['g1'];
  for (const p of h.pages) p.capturedById = 'u-mgr';
};

beforeEach(() => {
  vi.clearAllMocks();
  h.session = { id: 'u-sales', role: 'SALESMAN', username: 'mct01' };
  h.limited = false;
  h.customer = {
    id: CUST,
    nmwcCode: 'NMWC-000001',
    legalName: 'Al Noor Grocery',
    paymentTerms: 'CREDIT',
    channelId: 'ch1',
    subChannelId: null,
    primaryPhone: '+96890000001',
    contactPerson: 'Contact',
    crNumber: null,
    crPhotoId: null,
    branches: [branch('b1', 'r1', 'g1'), branch('b2', 'r2', 'g2')],
  };
  h.meanwhile = {};
  h.archived = false;
  h.me = {
    id: 'u-sales',
    role: 'SALESMAN',
    supervisorId: 'u-mgr',
    ownedRouteId: 'r1',
    ownedRoute: { isActive: true, regionId: 'g1' },
  };
  h.managedRegions = [];
  h.people = [
    { id: 'u-mgr', role: 'MANAGER', isActive: true, regions: ['g1'] },
    { id: 'u-mgr2', role: 'MANAGER', isActive: true, regions: ['g1'] },
    { id: 'u-acc', role: 'ACCOUNTANT', isActive: true, regions: ['g1'] },
    { id: 'u-acc2', role: 'ACCOUNTANT', isActive: true, regions: ['g2'] },
    { id: 'u-stw', role: 'STEWARD', isActive: true, regions: ['g1', 'g2'] },
  ];
  h.open = null;
  h.sentBefore = [];
  h.receipt = null;
  h.pages = [page(ID1, 'ID_CARD'), page(ID2, 'ID_CARD'), page(TAX1, 'TAX_CARD')];
  h.returned = [];
  h.returnedUnderLock = null;
  h.toSend = {};
  h.onLock = null;
  h.insertError = null;
  h.calls = [];
  h.rolledBack = false;
  h.txOptions = null;

  db.customer.findFirst.mockImplementation(async () => h.customer);
  db.customerEdit.findUnique.mockImplementation(async () => h.receipt);
  // The customer's open request; or, asked by ids, the request his pages went with.
  db.customerEdit.findFirst.mockImplementation(async ({ where }: { where: FindFirstWhere }) =>
    where.id
      ? (h.sentBefore.find(
          (e) =>
            where.id!.in.includes(e.id) &&
            e.submittedById === where.submittedById &&
            e.customerId === where.customerId &&
            e.attachmentChanges.some((c) => c.action === where.attachmentChanges!.array_contains[0]!.action)
        ) ?? null)
      : h.open
  );
  // loadScope (lib/access.ts) asks for the same person's regions.
  db.user.findUniqueOrThrow.mockImplementation(async () => ({
    ...h.me,
    reports: [],
    managedRegions: h.managedRegions.map((id) => ({ id })),
  }));
  db.attachment.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
    h.pages.filter((p) => where.id.in.includes(p.id)).map((p) => ({ ...p }))
  );
  db.$queryRaw.mockImplementation(async () => h.returned.map((id) => ({ id })));
  db.$transaction.mockImplementation(async (fn: (t: typeof tx) => Promise<unknown>, options: unknown) => {
    h.txOptions = options;
    try {
      return await fn(tx);
    } catch (err) {
      h.rolledBack = true;
      throw err;
    }
  });

  tx.$executeRaw.mockImplementation(async (_sql: unknown, actor: string, source: string) => {
    h.calls.push(['context', { actor, source }]);
    return 1;
  });
  tx.$queryRaw.mockImplementation(async (sql: readonly string[]) => {
    const text = sql.join('?');
    if (text.includes('FOR UPDATE')) {
      h.calls.push(['lock', null]);
      h.onLock?.();
      return [];
    }
    const waiting = h.returnedUnderLock ?? h.returned;
    if (!text.includes('AS "kinds"')) {
      h.calls.push(['readReturned', null]);
      return waiting.map((id) => ({ id }));
    }
    // Once the new request exists, its papers are sent again (lib/returned-work.ts, on
    // Postgres: tests/integration/renewed-papers-rule12.test.ts).
    const row = tx.customerEdit.create.mock.calls.at(-1)?.[0].data;
    const sent = ((row?.attachmentChanges ?? []) as Array<{ kind: string }>).map((x) => x.kind);
    const rows = waiting
      .map((id) => ({ id, kinds: h.toSend[id]!.filter((kind) => !sent.includes(kind)) }))
      .filter((r) => r.kinds.length > 0);
    h.calls.push(['readToSend', rows]);
    return rows;
  });
  tx.customer.findUnique.mockImplementation(async () => ({ deletedAt: h.archived ? new Date() : null }));
  tx.customer.findUniqueOrThrow.mockImplementation(async () => ({ ...h.customer, ...h.meanwhile }));
  // The row comes back as the database would return it: what was written, plus its defaults.
  tx.customerEdit.create.mockImplementation(async (args: { data: Record<string, unknown> }) => {
    h.calls.push(['create', args]);
    if (h.insertError) throw h.insertError;
    return { id: EDIT, branchId: null, isReactivation: false, requestReason: null, ...args.data };
  });
  // The requests that still hold live, unfiled pages of those papers.
  tx.customerEdit.findMany.mockImplementation(
    async (args: { where: { attachments: { some: { kind: { in: string[] } } } } }) => {
      h.calls.push(['readLeftBehind', args]);
      const kinds = args.where.attachments.some.kind.in;
      const held = h.pages.filter((p) => live(p) && p.editId && p.editId !== EDIT && kinds.includes(p.kind));
      return [...new Set(held.map((p) => p.editId!))].sort().map((id) => ({ id }));
    }
  );
  tx.attachment.updateMany.mockImplementation(
    async (args: {
      where: { editId: string | null; capturedById: string; OR: Array<{ kind: string; id: { in: string[] } }> };
      data: { editId: string };
    }) => {
      h.calls.push(['claim', args]);
      const { editId, capturedById, OR } = args.where;
      const hit = h.pages.filter(
        (p) =>
          live(p) &&
          p.editId === editId &&
          p.capturedById === capturedById &&
          OR.some((o) => o.kind === p.kind && o.id.in.includes(p.id))
      );
      for (const p of hit) p.editId = args.data.editId;
      return { count: hit.length };
    }
  );
  tx.attachment.updateManyAndReturn.mockImplementation(
    async (args: { where: { editId: string; kind?: { in: string[] } }; data: { deletedAt: Date } }) => {
      h.calls.push(['release', args]);
      const { editId, kind } = args.where;
      const hit = h.pages.filter((p) => live(p) && p.editId === editId && (!kind || kind.in.includes(p.kind)));
      for (const p of hit) p.deletedAt = args.data.deletedAt;
      return hit.map((p) => ({ ...p }));
    }
  );
  tx.auditLog.create.mockImplementation(async (args: { data: unknown }) => {
    h.calls.push(['audit', args.data]);
    return {};
  });
  tx.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    const p = h.people.find((x) => x.id === where.id);
    return p ? { ...p, managedRegions: p.regions.map((id) => ({ id })) } : null;
  });
  tx.user.findMany.mockImplementation(
    async ({ where }: { where: { role: string; managedRegions?: { some: { id: string | { in: string[] } } } } }) => {
      const id = where.managedRegions?.some.id;
      const regions = typeof id === 'string' ? [id] : (id?.in ?? []);
      return h.people
        .filter((p) => p.role === where.role && p.isActive && p.regions.some((r) => regions.includes(r)))
        .map((p) => ({ id: p.id }));
    }
  );
  tx.notification.createMany.mockImplementation(async (args: { data: unknown[] }) => {
    for (const row of args.data) h.calls.push(['note', row]);
    return { count: args.data.length };
  });
});

describe('who may send one (owner rule 1)', () => {
  const OTHERS = Object.values(Role).filter((r) => r !== 'SALESMAN' && r !== 'MANAGER');

  it('nobody but a salesman or a Manager, not even the Data Steward or the Accountant; nothing is read for them', async () => {
    expect(OTHERS).toEqual(expect.arrayContaining(['STEWARD', 'ACCOUNTANT', 'SUPERVISOR', 'VIEWER', 'GM']));
    for (const role of OTHERS) {
      h.session = { id: 'x', role, username: 'x' };
      expect(await send(), role).toMatchObject({
        ok: false,
        code: 'FORBIDDEN',
        message: "Only the customer's salesman or a Manager of its region can send a renewed paper.",
      });
    }
    expect(h.calls).toEqual([]);
    expect(db.customerEdit.findUnique).not.toHaveBeenCalled();
    expect(db.customer.findFirst).not.toHaveBeenCalled();
  });

  it('not signed out, and not before a forced password change', async () => {
    h.session = null;
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN', message: 'Not signed in.' });
    h.session = { id: 'u-sales', role: 'SALESMAN', username: 'mct01', mustChangePassword: true };
    expect(await send()).toMatchObject({ ok: false, code: 'PASSWORD_CHANGE_REQUIRED' });
    expect(h.calls).toEqual([]);
  });

  it('his role is the database’s: an older session cannot choose the shorter chain, or send at all', async () => {
    // Signed in as a Manager, made a salesman since: his Manager checks it.
    h.session = { id: 'u-sales', role: 'MANAGER', username: 'mct01' };
    expect((await send()).ok).toBe(true);
    expect(sentRow()).toMatchObject({ pendingRole: 'SUPERVISOR' });
    tx.customerEdit.create.mockClear();
    h.session = { id: 'u-sales', role: 'SALESMAN', username: 'mct01' };
    h.me = { ...h.me, role: 'VIEWER' };
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(tx.customerEdit.create).not.toHaveBeenCalled();
  });

  it('a salesman: a customer with a branch on his route, and only while the route is on', async () => {
    h.me = { ...h.me, ownedRouteId: 'r9', ownedRoute: { isActive: true, regionId: 'g1' } };
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN', message: 'This customer is not on your route.' });
    h.me = { ...h.me, ownedRouteId: null, ownedRoute: null };
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN', message: 'This customer is not on your route.' });
    h.me = { ...h.me, ownedRouteId: 'r1', ownedRoute: { isActive: false, regionId: 'g1' } };
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN', message: ROUTE_INACTIVE_MESSAGE });
    nothingWritten();
  });

  it('a Manager: a customer with a branch in his regions, as for his edits', async () => {
    asManager();
    h.managedRegions = ['g7'];
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN', message: 'Edit not allowed.' });
    h.managedRegions = [];
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    nothingWritten();
    h.managedRegions = ['g2'];
    expect((await send()).ok).toBe(true);
  });
});

describe('what it may be sent for', () => {
  it('a live customer', async () => {
    h.customer = null;
    expect(await send()).toMatchObject({ ok: false, code: 'NOT_FOUND', message: 'Customer not found.' });
    expect(db.customer.findFirst.mock.calls[0]![0].where).toEqual({ id: CUST, deletedAt: null });
    nothingWritten();
  });

  it('never a customer on cash terms; that is said only to somebody the customer is open to', async () => {
    h.customer = { ...h.customer, paymentTerms: 'CASH' };
    expect(await send()).toEqual({
      ok: false,
      code: 'VALIDATION_FAILED',
      message: RENEWED_PAPER_NOT_CREDIT_MESSAGE,
      fields: { _form: RENEWED_PAPER_NOT_CREDIT_MESSAGE },
    });
    h.me = { ...h.me, ownedRouteId: 'r9' };
    expect(await send()).toMatchObject({ ok: false, code: 'FORBIDDEN', message: 'This customer is not on your route.' });
    nothingWritten();
  });

  it('a closed or suspended customer too: its status is not asked about', async () => {
    expect((await send()).ok).toBe(true);
    const read = Object.keys(db.customer.findFirst.mock.calls[0]![0].select);
    expect(read).toContain('paymentTerms');
    expect(read).not.toContain('status');
  });

  it('one request at a time: whose it is and what it is, in words', async () => {
    const waiting = {
      submittedById: 'u-sales',
      target: 'CUSTOMER',
      isReactivation: false,
      branchId: null,
      attachmentChanges: [],
      submittedAt: new Date('2026-12-18T06:00:00.000Z'),
      submittedBy: { fullName: 'Person One' },
    };
    h.open = waiting;
    const own = await send();
    expect(own).toMatchObject({ ok: false, code: 'OPEN_EDIT_EXISTS' });
    expect(!own.ok && own.message).toMatch(
      /^Your changes to this customer, sent at .+, are still waiting for approval, so this renewed paper was NOT sent\. Send it once that is decided\.$/
    );
    h.open = { ...waiting, submittedById: 'u-other' };
    expect(await send()).toMatchObject({
      ok: false,
      code: 'OPEN_EDIT_EXISTS',
      message:
        'A change to this customer, sent by Person One, is waiting for approval, so this renewed paper was NOT sent. Send it once that is decided.',
    });
    h.open = {
      ...waiting,
      attachmentChanges: [{ v: 1, action: 'RENEWED_PAPER', kind: 'VAT_CERT', attachmentId: 'x' }],
    };
    const paper = await send();
    expect(!paper.ok && paper.message).toMatch(
      /^Your renewed-paper request \(VAT registration certificate\), sent at .+, already arrived and is waiting for review\./
    );
    expect(db.customerEdit.findFirst.mock.calls[0]![0].where).toEqual({ customerId: CUST, state: 'SUBMITTED' });
    nothingWritten();
  });

  it('a salesman first has channel, phone and contact person complete; the shops are not asked about', async () => {
    h.customer = { ...h.customer, channelId: null, primaryPhone: ' ', contactPerson: null };
    expect(await send()).toEqual({
      ok: false,
      code: 'VALIDATION_FAILED',
      message: "The customer's own details must be complete before a renewed paper can be sent.",
      fields: {
        'customer.channelId': 'Channel is required.',
        'customer.primaryPhone': 'Primary phone is required.',
        'customer.contactPerson': 'Contact person is required.',
      },
    });
    nothingWritten();
    // Nothing of a shop is even read: no GPS, no visit day, no shop photo.
    expect(Object.keys(db.customer.findFirst.mock.calls[0]![0].select.branches.select).sort()).toEqual([
      'deletedAt',
      'id',
      'regionId',
      'routeId',
    ]);
  });

  it('a Manager is not held to it', async () => {
    asManager();
    h.customer = { ...h.customer, channelId: null, primaryPhone: null, contactPerson: null };
    expect((await send()).ok).toBe(true);
  });

  it('the configured gate decides, as for his edits', async () => {
    vi.stubEnv('SALESMAN_SUBMIT_GATE', 'FULL');
    try {
      expect(await send()).toMatchObject({ fields: { 'customer.subChannelId': 'Sub-channel is required.' } });
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await send()).ok).toBe(true);
  });
});

describe('the body and the pages', () => {
  it('a body that is refused is answered under its paper, before anything is read', async () => {
    expect(await send({ papers: [] })).toMatchObject({ code: 'VALIDATION_FAILED', fields: { _form: NO_PAPER_CHOSEN_MESSAGE } });
    expect(await send({ papers: [{ kind: 'TAX_CARD', attachmentIds: [] }] })).toMatchObject({
      fields: { 'creditDoc.TAX_CARD': 'Tax card: add at least one page.' },
    });
    for (const bad of [undefined, null, 7, 'x']) {
      expect(await submitPaperRenewalAction(bad as never)).toMatchObject({
        ok: false,
        code: 'VALIDATION_FAILED',
        fields: { _form: PAPER_RENEWAL_UNREADABLE_MESSAGE },
      });
    }
    expect(db.customer.findFirst).not.toHaveBeenCalled();
    nothingWritten();
  });

  it('each tries counts against his own submit limit', async () => {
    h.limited = true;
    expect(await send()).toMatchObject({ ok: false, code: 'RATE_LIMITED', message: 'Slow down — try again in 7s.' });
    expect(called('limit')).toEqual(['edit:u-sales']);
    expect(db.customer.findFirst).not.toHaveBeenCalled();
  });

  it('every page is live, his own capture, of that paper, and on nothing else', async () => {
    const refusals: Array<[Partial<Page> | null, Record<string, unknown>]> = [
      [{ deletedAt: new Date() }, { fields: { 'creditDoc.TAX_CARD': 'Tax card: a page was removed. Take it again.' } }],
      [null, { fields: { 'creditDoc.TAX_CARD': 'Tax card: a page was removed. Take it again.' } }],
      [{ capturedById: 'u-other' }, { code: 'FORBIDDEN', message: 'You can only use photos you captured yourself.' }],
      [
        { kind: 'VAT_CERT' },
        { fields: { 'creditDoc.TAX_CARD': 'Tax card: a page was taken for another paper. Take it again here.' } },
      ],
      ...[{ customerId: CUST }, { branchId: 'b1' }, { branchExtraId: 'b1' }, { editId: 'ckedit00000000000000other' }].map(
        (over): [Partial<Page>, Record<string, unknown>] => [
          over,
          { fields: { 'creditDoc.TAX_CARD': 'Tax card: a page is already on another record. Take it again.' } },
        ]
      ),
    ];
    for (const [over, expected] of refusals) {
      h.pages = [page(ID1, 'ID_CARD'), page(ID2, 'ID_CARD'), ...(over ? [page(TAX1, 'TAX_CARD', over)] : [])];
      expect(await send(), JSON.stringify(over)).toMatchObject({ ok: false, ...expected });
    }
    nothingWritten();
  });
});

describe('what a send writes', () => {
  it('a salesman’s: an update that changes no field, carrying its pages, waiting on his Manager', async () => {
    const before = Date.now();
    // Sent in another order than the papers are stored in.
    const res = await send({ papers: [...PAPERS].reverse() });
    const data = sentRow();
    const submittedAt = data.submittedAt as Date;
    expect(submittedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(res).toEqual({
      ok: true,
      data: { editId: EDIT, state: 'SUBMITTED', submittedAt: submittedAt.toISOString(), replayed: false },
    });
    const chain = renewedPaperChain('SALESMAN');
    expect(chain.map((s) => s.role)).toEqual(['SUPERVISOR', 'ACCOUNTANT']);
    expect(data).toEqual({
      process: 'UPDATE',
      target: 'CUSTOMER',
      customerId: CUST,
      state: 'SUBMITTED',
      submittedById: 'u-sales',
      submittedAt,
      submissionId: SEND,
      fieldChanges: [],
      attachmentChanges: [
        { v: 1, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: ID1 },
        { v: 1, action: 'RENEWED_PAPER', kind: 'ID_CARD', attachmentId: ID2 },
        { v: 1, action: 'RENEWED_PAPER', kind: 'TAX_CARD', attachmentId: TAX1 },
      ],
      paymentTermsAtSubmit: 'CREDIT',
      // His branch of this customer, not the other route's.
      submitGate: { v: 1, branchIds: ['b1'] },
      routeIdAtSubmit: 'r1',
      regionIdsAtSubmit: ['g1'],
      approvalChain: freezePaperChain(chain),
      currentStepIndex: 0,
      cycle: 1,
      pendingRole: 'SUPERVISOR',
      stageEnteredAt: submittedAt,
      slaDueAt: stepDeadline(submittedAt, chain[0]!.slaHours),
    });
    // The one reader of a renewed paper reads it as it was sent.
    expect(readRenewedPapers({ branchId: null, isReactivation: false, ...data } as never)).toEqual({
      state: 'papers',
      papers: PAPERS,
    });
    expect(h.txOptions).toEqual({ timeout: 30_000, maxWait: 10_000 });
  });

  it('a Manager’s: straight to the Accountant of the region that makes the customer his', async () => {
    asManager();
    h.managedRegions = ['g2', 'g7'];
    const res = await send();
    expect(res.ok).toBe(true);
    const chain = renewedPaperChain('MANAGER');
    expect(chain.map((s) => s.role)).toEqual(['ACCOUNTANT']);
    expect(sentRow()).toMatchObject({
      submittedById: 'u-mgr',
      pendingRole: 'ACCOUNTANT',
      approvalChain: freezePaperChain(chain),
      submitGate: { v: 1, branchIds: ['b2'] },
      routeIdAtSubmit: null,
      regionIdsAtSubmit: ['g2'],
    });
  });

  it('in this order, in one transaction: the lock, the request, its ledger row, its pages, what it answers, the notes', async () => {
    h.returned = [BACK];
    h.toSend = { [BACK]: ['ID_CARD', 'TAX_CARD'] };
    h.pages.push(page(KEPT, 'TAX_CARD', { editId: BACK }), page(LEFT, 'ID_CARD', { editId: BACK }));
    const res = await send({
      papers: [PAPERS[0]!, { kind: 'TAX_CARD', attachmentIds: [TAX1, KEPT] }],
      returnedEditId: BACK,
    });
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
    expect(names()).toEqual([
      'limit',
      'context', // withChangeContext: 'edit:new'
      'lock',
      'readReturned',
      'readToSend', // what he had to send, before this request exists
      'create',
      'context', // the request's own id names the cause from here on
      'audit', // CREATE, the request as sent
      'claim', // the new pages
      'claim', // the kept ones
      'readLeftBehind',
      'release',
      'audit', // SOFT_DELETE of the page left behind
      'readToSend', // what he still has to send, now that it does
      'audit', // the answered request
      'note', // his Manager must act
      'note', // the Accountant, for information
      'revalidate',
      'revalidate',
      'revalidate',
      'revalidate',
      'revalidate',
    ]);
    expect(called('context')).toEqual([
      { actor: 'u-sales', source: 'edit:new' },
      { actor: 'u-sales', source: `edit:${EDIT}` },
    ]);
    expect(called('revalidate')).toEqual([`/customers/${CUST}`, '/work', '/today', '/rejected', '/approvals']);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('the ledger keeps the request as it was sent', async () => {
    await send();
    const data = sentRow();
    expect(called('audit')).toEqual([
      {
        actorId: 'u-sales',
        action: 'CREATE',
        entityType: 'CustomerEdit',
        entityId: EDIT,
        before: undefined,
        after: {
          process: 'UPDATE',
          target: 'CUSTOMER',
          state: 'SUBMITTED',
          customerId: CUST,
          branchId: null,
          isReactivation: false,
          fieldChanges: [],
          attachmentChanges: data.attachmentChanges,
          submitGate: { v: 1, branchIds: ['b1'] },
          submittedAt: (data.submittedAt as Date).toISOString(),
          approvalChain: data.approvalChain,
          pendingRole: 'SUPERVISOR',
          cycle: 1,
          submissionId: SEND,
          routeIdAtSubmit: 'r1',
          regionIdsAtSubmit: ['g1'],
        },
        reason: 'renewed paper sent',
        ip: null,
        userAgent: null,
      },
    ]);
  });

  it('each page is claimed by a write that asks again what was checked', async () => {
    await send();
    expect(called('claim')).toEqual([
      {
        where: {
          deletedAt: null,
          customerId: null,
          branchId: null,
          branchExtraId: null,
          editId: null,
          capturedById: 'u-sales',
          OR: [
            { kind: 'ID_CARD', id: { in: [ID1, ID2] } },
            { kind: 'TAX_CARD', id: { in: [TAX1] } },
          ],
        },
        data: { editId: EDIT },
      },
    ]);
    expect(h.pages.map((p) => p.editId)).toEqual([EDIT, EDIT, EDIT]);
  });
});

describe('what changed between the check and the lock', () => {
  const refusedUnderLock = async (expected: Record<string, unknown>) => {
    expect(await send()).toMatchObject({ ok: false, ...expected });
    expect(h.rolledBack).toBe(true);
    expect(called('note')).toEqual([]);
    expect(called('revalidate')).toEqual([]);
  };

  it('the customer turned to cash terms: refused, no request', async () => {
    h.meanwhile = { paymentTerms: 'CASH' };
    await refusedUnderLock({ code: 'VALIDATION_FAILED', message: RENEWED_PAPER_NOT_CREDIT_MESSAGE });
    expect(called('create')).toEqual([]);
  });

  it('the branch that made it his moved to another route: refused, no request', async () => {
    h.meanwhile = { branches: [branch('b1', 'r8', 'g1')] };
    await refusedUnderLock({ code: 'FORBIDDEN', message: 'This customer is not on your route.' });
    expect(called('create')).toEqual([]);
  });

  it('the customer was archived: refused, no request', async () => {
    h.archived = true;
    await refusedUnderLock({ code: 'NOT_FOUND', message: CUSTOMER_ARCHIVED_MESSAGE });
    expect(called('create')).toEqual([]);
  });

  it('a page was removed, or used elsewhere: nothing is sent', async () => {
    h.onLock = () => {
      h.pages[2]!.deletedAt = new Date();
    };
    await refusedUnderLock({
      code: 'PHOTO_CONFLICT',
      message: 'A page was just used or removed elsewhere, so nothing was sent. Submit again to see which paper needs a new page.',
    });
  });

  it('somebody else’s request landed first: the database refuses the second, in the same words', async () => {
    h.insertError = Object.assign(new Error('Unique constraint failed on the fields: (`customerId`)'), { code: 'P2002' });
    h.onLock = () => {
      h.open = {
        submittedById: 'u-other',
        target: 'BRANCH',
        isReactivation: false,
        branchId: 'b1',
        attachmentChanges: [],
        submittedAt: new Date(),
        submittedBy: { fullName: 'Person One' },
      };
    };
    await refusedUnderLock({
      code: 'OPEN_EDIT_EXISTS',
      message:
        'A request to mark a branch closed, sent by Person One, is waiting for approval, so this renewed paper was NOT sent. Send it once that is decided.',
    });
  });

  it('any other database failure is not called a waiting request', async () => {
    h.insertError = new Error('something else');
    await expect(send()).rejects.toThrow('something else');
    expect(h.rolledBack).toBe(true);
    // Asked once, before the transaction, and not again to explain this.
    expect(db.customerEdit.findFirst).toHaveBeenCalledTimes(1);
  });
});

describe('one that was sent back, sent again', () => {
  /** Sent back with two papers: two pages of the tax card, one of the VAT certificate. */
  beforeEach(() => {
    h.returned = [BACK];
    h.toSend = { [BACK]: ['VAT_CERT', 'TAX_CARD'] };
    h.pages.push(
      page(KEPT, 'TAX_CARD', { editId: BACK }),
      page(LEFT, 'TAX_CARD', { editId: BACK }),
      page(VAT1, 'VAT_CERT', { editId: BACK })
    );
  });
  const again = (over: Record<string, unknown> = {}) =>
    send({ papers: [{ kind: 'TAX_CARD', attachmentIds: [KEPT, TAX1] }], returnedEditId: BACK, ...over });
  const at = (id: string) => h.pages.find((p) => p.id === id);
  const trail = () => called('audit') as Array<{ entityId: string; reason: string; after?: unknown }>;

  it('a page he kept moves to the new request; the one he left out of that paper is released, with its own ledger row', async () => {
    const res = await again();
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
    const sent = sentRow();
    expect(sent.attachmentChanges).toEqual([
      { v: 1, action: 'RENEWED_PAPER', kind: 'TAX_CARD', attachmentId: KEPT },
      { v: 1, action: 'RENEWED_PAPER', kind: 'TAX_CARD', attachmentId: TAX1 },
    ]);
    // One guarded statement per origin.
    expect((called('claim') as Array<{ where: { editId: string | null } }>).map((c) => c.where.editId)).toEqual([null, BACK]);
    expect(at(KEPT)).toMatchObject({ editId: EDIT, deletedAt: null });
    expect(at(LEFT)).toMatchObject({ editId: BACK, deletedAt: sent.submittedAt, hash: `hash-${LEFT}` });
    expect(trail()[1]).toMatchObject({
      action: 'SOFT_DELETE',
      entityType: 'Attachment',
      entityId: LEFT,
      reason: 'released: not among the pages when the renewed paper was sent again',
      before: { kind: 'TAX_CARD', editId: BACK, capturedById: 'u-sales', hash: `hash-${LEFT}` },
    });
  });

  it('owner rule 12: the paper he did not send keeps its page and waits on, and the ledger says what was sent of the request', async () => {
    await again();
    expect(at(VAT1)).toMatchObject({ editId: BACK, deletedAt: null });
    expect((called('release') as Array<{ where: { kind: unknown } }>).map((r) => r.where.kind)).toEqual([{ in: ['TAX_CARD'] }]);
    expect(trail()).toHaveLength(3);
    expect(trail()[2]).toEqual({
      actorId: 'u-sales',
      action: 'UPDATE',
      entityType: 'CustomerEdit',
      entityId: BACK,
      before: undefined,
      after: {
        state: 'NEEDS_CORRECTION',
        answeredBy: EDIT,
        papersSentAgain: ['TAX_CARD'],
        papersStillToSend: ['VAT_CERT'],
      },
      reason: 'resubmitted in part: Tax card sent again in a new request',
      ip: null,
      userAgent: null,
    });
  });

  it('with its last paper sent, the request is answered', async () => {
    h.toSend = { [BACK]: ['TAX_CARD'] };
    await again();
    expect(trail()).toHaveLength(3);
    expect(trail()[2]).toMatchObject({
      action: 'UPDATE',
      entityType: 'CustomerEdit',
      entityId: BACK,
      reason: 'resubmitted: answered by a new request',
    });
    expect(trail()[2]!.after).toEqual({ state: 'NEEDS_CORRECTION', answeredBy: EDIT });
  });

  it('taken afresh, without naming the sent-back request: the pages it still held of those papers go, and it counts all the same', async () => {
    h.pages.push(page('ckpage000000000000000vat002', 'VAT_CERT'));
    const papers = [...PAPERS, { kind: 'VAT_CERT', attachmentIds: ['ckpage000000000000000vat002'] }];
    expect((await send({ papers })).ok).toBe(true);
    expect((called('claim') as Array<{ where: { editId: string | null } }>).map((c) => c.where.editId)).toEqual([null]);
    expect(trail().map((a) => a.entityId)).toEqual([EDIT, KEPT, LEFT, VAT1, BACK]);
    expect(trail().at(-1)!.reason).toBe('resubmitted: answered by a new request');
  });

  it('only another paper: nothing of the sent-back request is touched, and nothing is said on it, named or not', async () => {
    const papers = [{ kind: 'ID_CARD', attachmentIds: [ID1, ID2] }];
    for (const returnedEditId of [undefined, BACK]) {
      h.calls = [];
      h.pages = h.pages.map((p) => ([ID1, ID2].includes(p.id) ? { ...p, editId: null } : p));
      expect((await send({ papers, returnedEditId })).ok).toBe(true);
      expect(called('release')).toEqual([]);
      expect(trail().map((a) => a.entityId)).toEqual([EDIT]);
      for (const id of [KEPT, LEFT, VAT1]) expect(at(id)).toMatchObject({ editId: BACK, deletedAt: null });
    }
  });

  it('several that wait: each is told what was sent of it', async () => {
    const [THIRD, OTHER] = ['ckedit000000000000000third', 'ckedit000000000000000other'];
    h.returned = [THIRD, BACK, OTHER];
    h.toSend = { [THIRD]: ['TAX_CARD'], [BACK]: ['VAT_CERT', 'TAX_CARD'], [OTHER]: ['MEMBERSHIP_CERT'] };
    h.pages.push(page('ckpage00000000000000third1', 'TAX_CARD', { editId: THIRD }));
    await again();
    expect(trail().map((a) => [a.entityId, a.reason]).slice(1)).toEqual([
      [LEFT, 'released: not among the pages when the renewed paper was sent again'],
      ['ckpage00000000000000third1', 'released: not among the pages when the renewed paper was sent again'],
      [THIRD, 'resubmitted: answered by a new request'],
      [BACK, 'resubmitted in part: Tax card sent again in a new request'],
    ]);
  });

  // No answer came, he changed something, and it was decided before he tried again from the
  // same screen. "Take it again" had him photograph a paper that was on file (2026-12-20).
  it('pages that went with another request of his: it arrived, and what became of it', async () => {
    const lost: unknown[] = [];
    registerConflictRecorder(async (err) => void lost.push(err.conflict));
    const arrived = (over: Partial<SentBefore> = {}) => {
      h.sentBefore = [
        {
          id: BACK,
          submittedById: 'u-sales',
          customerId: CUST,
          state: 'APPROVED',
          target: 'CUSTOMER',
          isReactivation: false,
          attachmentChanges: [{ v: 1, action: 'RENEWED_PAPER', kind: 'TAX_CARD', attachmentId: KEPT }],
          submittedAt: TAKEN_AT,
          ...over,
        },
      ];
    };
    const onFile = {
      ok: false,
      code: 'EDIT_LOCKED',
      message: expect.stringMatching(
        /^Your renewed-paper request \(Tax card\), sent at [^.]+, already arrived and was approved\. Anything you added or changed since was NOT sent\./
      ),
    };
    arrived();
    h.pages = h.pages.map((p) => (p.id === KEPT ? { ...p, customerId: CUST } : p));
    expect(await again({ returnedEditId: undefined })).toEqual(onFile);
    // Corrected from a request that this one answered: more than "no longer waiting".
    h.returned = [];
    expect(await again({ returnedEditId: 'ckedit000000000000000first' })).toEqual(onFile);
    const race = { actorId: 'u-sales', entityType: 'Customer', entityId: CUST, path: 'paper.submit' };
    expect(lost).toEqual([race, race]);
    nothingWritten();

    // Somebody else's, another customer's, or a request that is no renewed paper: not his to hear of.
    for (const over of [{ submittedById: 'u-mgr' }, { customerId: 'c-other' }, { attachmentChanges: [] }]) {
      arrived(over);
      expect(await again({ returnedEditId: undefined }), JSON.stringify(over)).toMatchObject({
        ok: false,
        fields: { 'creditDoc.TAX_CARD': 'Tax card: a page is already on another record. Take it again.' },
      });
    }
  });

  it('the pages looked for are those of the papers he sends, on his sent-back papers of this customer', async () => {
    await again();
    expect(called('readLeftBehind')).toEqual([
      {
        where: {
          customerId: CUST,
          submittedById: 'u-sales',
          state: 'NEEDS_CORRECTION',
          attachments: {
            some: { deletedAt: null, customerId: null, branchId: null, branchExtraId: null, kind: { in: ['TAX_CARD'] } },
          },
          attachmentChanges: { array_contains: [{ action: 'RENEWED_PAPER' }] },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      },
    ]);
  });

  it('a request that does not wait on him (answered, cleared, another’s, another kind) cannot be answered', async () => {
    const lost: unknown[] = [];
    registerConflictRecorder(async (err) => void lost.push(err.conflict));
    h.returned = [];
    const gone = {
      ok: false,
      code: 'EDIT_LOCKED',
      message:
        'The request that was sent back is no longer waiting for you, so nothing was sent. Open the customer again and start from there.',
    };
    expect(await again()).toEqual(gone);
    nothingWritten();
    // The same when it was cleared or answered while this waited for the lock.
    h.returned = [BACK];
    h.returnedUnderLock = [];
    expect(await again()).toEqual(gone);
    expect(h.rolledBack).toBe(true);
    expect(called('create')).toEqual([]);
    // Gap 22: both refusals are kept as lost races.
    const race = { actorId: 'u-sales', entityType: 'Customer', entityId: CUST, path: 'paper.submit' };
    expect(lost).toEqual([race, race]);

    // Cleared on his other phone while this was checked, before either of the two reads:
    // its pages went with it, and he is not asked to take one again for a request that is gone.
    h.returnedUnderLock = null;
    for (const read of [db.attachment.findMany, db.$queryRaw]) {
      h.returned = [BACK];
      h.pages = h.pages.map((p) => ({ ...p, deletedAt: null }));
      const answer = read.getMockImplementation()!;
      read.mockImplementationOnce(async (q: never) => {
        h.returned = [];
        for (const p of h.pages) if (p.editId === BACK) p.deletedAt = new Date();
        return answer(q);
      });
      expect(await again()).toEqual(gone);
    }
    expect(called('create')).toEqual([]);
  });
  afterEach(() => registerConflictRecorder(null));
});

describe('who is told', () => {
  const WORDS = {
    title: 'Renewed paper awaiting your review',
    body: "Al Noor Grocery (NMWC-000001): renewed Owner's ID card and Tax card sent for approval.",
  };

  it('a salesman’s: his supervisor must act, his region’s Accountant is told for information', async () => {
    await send();
    expect(called('note')).toEqual([
      { userId: 'u-mgr', kind: 'EDIT_SUBMITTED', ...WORDS, editId: EDIT, customerId: CUST },
      {
        userId: 'u-acc',
        kind: 'REQUEST_FYI',
        title: 'For your information: a salesman request',
        body: WORDS.body,
        editId: EDIT,
        customerId: CUST,
      },
    ]);
  });

  it('without a supervisor who can act: every Manager of the region', async () => {
    h.me = { ...h.me, supervisorId: null };
    await send();
    const act = (called('note') as Array<{ userId: string; kind: string }>).filter((n) => n.kind === 'EDIT_SUBMITTED');
    expect(act.map((n) => n.userId).sort()).toEqual(['u-mgr', 'u-mgr2']);
  });

  it('a Manager’s: the Accountant must act, and nobody else is told', async () => {
    asManager();
    await send();
    expect(called('note')).toEqual([
      { userId: 'u-acc', kind: 'EDIT_SUBMITTED', ...WORDS, editId: EDIT, customerId: CUST },
    ]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('a region without an Accountant: the request is still sent, and the gap is logged by ids', async () => {
    asManager();
    h.people = h.people.filter((p) => p.role !== 'ACCOUNTANT');
    expect((await send()).ok).toBe(true);
    expect(called('note')).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith({ editId: EDIT, role: 'ACCOUNTANT' }, 'paper.submit.nobody_told');
  });

  it('a note that cannot be written takes the request with it', async () => {
    tx.notification.createMany.mockRejectedValueOnce(new Error('no'));
    await expect(send()).rejects.toThrow('no');
    expect(h.rolledBack).toBe(true);
    expect(called('revalidate')).toEqual([]);
  });
});

describe('a retry (item 22)', () => {
  const landed = () => {
    h.receipt = {
      id: EDIT,
      state: 'SUBMITTED',
      process: 'UPDATE',
      target: 'CUSTOMER',
      customerId: CUST,
      branchId: null,
      isReactivation: false,
      attachmentChanges: [{ v: 1, action: 'RENEWED_PAPER', kind: 'TAX_CARD', attachmentId: TAX1 }],
      submittedAt: TAKEN_AT,
      updatedAt: TAKEN_AT,
    };
  };
  const RECEIPT = { editId: EDIT, state: 'SUBMITTED', submittedAt: TAKEN_AT.toISOString(), replayed: true };

  it('of a send that landed is answered before any check, and costs him no try', async () => {
    landed();
    h.customer = { ...h.customer, paymentTerms: 'CASH' };
    h.limited = true;
    expect(await send()).toEqual({ ok: true, data: RECEIPT });
    expect(h.calls).toEqual([]);
    nothingWritten();
  });

  it('that overlapped its first try: whatever refused it, the first try is the answer', async () => {
    h.insertError = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    h.onLock = landed;
    expect(await send()).toEqual({ ok: true, data: RECEIPT });
    expect(called('note')).toEqual([]);
  });

  it('the same id for another request is never answered with that request', async () => {
    landed();
    h.receipt!.attachmentChanges = []; // his own update of this customer
    expect(await send()).toMatchObject({ ok: false, code: 'SUBMISSION_ID_REUSED' });
    landed();
    h.receipt!.customerId = 'ckcust00000000000000other';
    expect(await send()).toMatchObject({ ok: false, code: 'SUBMISSION_ID_REUSED' });
    nothingWritten();
  });
});
