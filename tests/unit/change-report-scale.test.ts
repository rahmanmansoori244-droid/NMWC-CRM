// @vitest-environment node
/**
 * The field-update report at scale (benchmark item 28): its size ceiling (refuses
 * only above the measured 60,000 rows, before reading a single branch), and the
 * approved_by index that replaced a rows × changes scan, and its paging (bounded
 * pages by branch code, scoped every time, then ordered by route). The rest is
 * covered against a real database in tests/integration/golive-update-flow.test.ts
 * (section 7), which checks approved_by on a single-branch customer only.
 */
import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ count: vi.fn(), findMany: vi.fn(), edits: [] as unknown[] }));
// lib/export-scope imports the session helper; the report is called with its user.
vi.mock('@/lib/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/db', () => ({
  prisma: {
    branch: { count: h.count, findMany: h.findMany.mockResolvedValue([]) },
    channel: { findMany: async () => [] },
    subChannel: { findMany: async () => [] },
    user: { findMany: async () => [], findUnique: async () => ({ isTest: false }) },
    region: { findMany: async () => [{ id: 'reg-a' }] },
    attachment: { findMany: async () => [] },
    customerEdit: { findMany: async () => h.edits },
  },
}));

import { approvalIndex, approvedByFor, buildChangeReport, CHANGE_REPORT_ROW_CEILING } from '@/lib/change-report';
import { parseWorkbook } from '@/lib/excel';
import { renewedPaperEntries } from '@/lib/renewed-papers';
import { matchesWhere } from '../support/where-eval';

describe('approved_by — who approved changes on a row', () => {
  const row = (cust_code: string, branch_code: string, decision: string, decided_by: string) => ({
    cust_code,
    branch_code,
    decision,
    decided_by,
  });
  const index = approvalIndex([
    row('C1', '', 'APPROVED', 'mgr.a'), // customer-level: every branch of C1
    row('C1', 'C1-01', 'APPROVED', 'mgr.b'),
    row('C1', 'C1-02', 'APPROVED', 'mgr.c'),
    row('C1', 'C1-01', 'APPROVED', 'mgr.b'), // a second change by the same approver
    row('C1', 'C1-02', 'PENDING', 'mgr.d'), // not decided: nobody approved it
    row('C1', 'C1-01', 'ADDED', ''), // a photo row carries no approver
    row('C2', '', 'APPROVED', 'mgr.e'),
  ]);

  it("names the customer-level approvers and the branch's own, once each, in first-seen order", () => {
    expect(approvedByFor(index, 'C1', 'C1-01')).toBe('mgr.a, mgr.b');
    expect(approvedByFor(index, 'C1', 'C1-02')).toBe('mgr.a, mgr.c');
  });

  it("never names another customer's approver or a pending proposal's submitter", () => {
    expect(approvedByFor(index, 'C2', 'C2-01')).toBe('mgr.e');
    expect(approvedByFor(index, 'C1', 'C1-02')).not.toContain('mgr.d');
    expect(approvedByFor(index, 'C9', 'C9-01')).toBe('');
  });
});

const steward = { id: 's1', role: 'STEWARD' as const, username: 'steward.x' };

describe('buildChangeReport — ceiling', () => {
  it('is 60,000, not the old 25,000', () => {
    expect(CHANGE_REPORT_ROW_CEILING).toBe(60_000);
  });

  it('refuses one row over it, before reading any branch', async () => {
    h.findMany.mockClear();
    h.count.mockResolvedValueOnce(60_001);
    await expect(buildChangeReport(steward, {})).rejects.toThrow(/60,000 rows/);
    expect(h.findMany).not.toHaveBeenCalled();
  });

  it('builds at exactly the ceiling — and does read the branches', async () => {
    h.findMany.mockClear();
    h.count.mockResolvedValueOnce(60_000);
    await buildChangeReport(steward, {});
    expect(h.findMany).toHaveBeenCalled();
  });

  it('builds at the old cap and above it', async () => {
    h.findMany.mockClear();
    h.count.mockResolvedValueOnce(25_001);
    const out = await buildChangeReport(steward, {});
    expect(h.findMany).toHaveBeenCalled();
    // No branches in this mock, so no rows — what matters is that it was not refused.
    expect(out.rowCount).toBe(0);
    expect(out.bytes.byteLength).toBeGreaterThan(0);
  });
});

/** A branch as the report's page query returns it (customer, region, route included). */
const reportBranch = (branchCode: string, route: string) => ({
  id: `b-${branchCode}`,
  customerId: `c-${branchCode}`,
  branchCode,
  branchName: `Branch ${branchCode}`,
  routeId: `r-${route}`,
  address: 'Way 1',
  areaDescription: null,
  gpsLat: null,
  gpsLng: null,
  gpsAccuracy: null,
  gpsCapturedAt: null,
  dayOfVisit: 'SUN',
  openingHours: null,
  deliveryWindow: null,
  coolersCount: 0,
  standsCount: 0,
  emptyBottlesCount: 0,
  status: 'ACTIVE',
  shopPhotoId: null,
  signboardPhotoId: null,
  shopPhoto: null,
  signboardPhoto: null,
  region: { name: 'Muscat', code: 'MCT' },
  route: { id: `r-${route}`, code: route },
  customer: {
    nmwcCode: `C-${branchCode}`,
    legalName: 'Shop',
    paymentTerms: 'CASH',
    status: 'ACTIVE',
    channel: null,
    subChannel: null,
    primaryPhone: null,
    altPhone: null,
    contactPerson: null,
    contactRole: null,
    crNumber: null,
    crPhotoId: null,
    crPhoto: null,
    notes: null,
    completenessScore: 50,
  },
});

describe('buildChangeReport — reads a page at a time', () => {
  it('pages by branch code with the scope on every page, then orders by route', async () => {
    // Codes interleave the routes, as customer numbers do.
    const table = [
      reportBranch('0001-01', 'C5'),
      reportBranch('0002-01', 'C4'),
      reportBranch('0003-01', 'C5'),
      reportBranch('0004-01', 'C4'),
      reportBranch('0005-01', 'C4'),
    ];
    h.findMany.mockReset();
    h.findMany.mockImplementation(async (args: { take: number; where: { AND: Record<string, unknown>[] } }) => {
      if (h.findMany.mock.calls.length > 100) throw new Error('paging never ended');
      const after = args.where.AND[1];
      return table.filter((b) => !after || matchesWhere(b, after)).slice(0, args.take);
    });
    h.count.mockResolvedValueOnce(table.length);
    const out = await buildChangeReport(steward, {}, { pageSize: 2 });

    const calls = h.findMany.mock.calls.map((c) => c[0]);
    // Three pages of at most 2, each strictly after the last code read, each scoped.
    expect(calls).toHaveLength(3);
    for (const a of calls) {
      expect(a.take).toBe(2);
      expect(a.orderBy).toEqual({ branchCode: 'asc' });
      // Gap 30: the test customers stay out of the report.
      expect(a.where.customer).toEqual({ deletedAt: null, isTest: false });
      expect(a.where.AND[0]).toEqual(calls[0].where.AND[0]);
      expect(a.cursor).toBeUndefined();
      expect(a.skip).toBeUndefined();
    }
    expect(calls.map((a) => a.where.AND[1])).toEqual([
      undefined,
      { branchCode: { gt: '0002-01' } },
      { branchCode: { gt: '0004-01' } },
    ]);

    // Every branch once, grouped by route code, branch-code order kept within a route.
    expect(out.rowCount).toBe(5);
    const sheet = (await parseWorkbook(out.bytes)).find((s) => s.name === 'Customers')!;
    expect(sheet.rows.map((r) => `${r.route} ${r.branch_code}`)).toEqual([
      'C4 0002-01',
      'C4 0004-01',
      'C4 0005-01',
      'C5 0001-01',
      'C5 0003-01',
    ]);
  });
});

describe('buildChangeReport — a point change (phase-2 review, finding 2)', () => {
  it('the unmoved coordinate recorded beside the moved one is no row and no field changed', async () => {
    const branch = { ...reportBranch('0001-01', 'C5'), gpsLat: 23.7, gpsLng: 58.4 };
    h.findMany.mockReset().mockResolvedValueOnce([branch]).mockResolvedValue([]);
    h.count.mockResolvedValueOnce(1);
    const at = new Date('2026-09-28T08:00:00.000Z');
    h.edits = [
      {
        id: 'e1',
        customerId: branch.customerId,
        state: 'APPROVED',
        fieldChanges: [
          { field: `branch.${branch.id}.gpsLat`, before: 23.6, after: 23.7 },
          { field: `branch.${branch.id}.gpsLng`, before: 58.4, after: 58.4 },
        ],
        submittedAt: at,
        reviewedAt: at,
        submittedBy: { id: 'u1', username: 'salesman.one', fullName: 'Salesman One' },
        reviewedBy: { username: 'sup.one', fullName: 'Supervisor One' },
      },
    ];
    try {
      const out = await buildChangeReport(steward, {});
      const sheets = await parseWorkbook(out.bytes);
      const changes = sheets.find((s) => s.name === 'Changes')!;
      expect(changes.rows.map((r) => r.field)).toEqual(['gps_lat']);
      const bySalesman = sheets.find((s) => s.name === 'By salesman')!;
      expect(bySalesman.rows).toHaveLength(1);
      expect(Number(bySalesman.rows[0]!.fields_changed)).toBe(1);
      expect(Number(bySalesman.rows[0]!.gps_captured)).toBe(1);
    } finally {
      h.edits = [];
    }
  });
});

describe('buildChangeReport — a renewed credit paper is not an update (owner decisions 2026-12-19)', () => {
  const branch = reportBranch('0001-01', 'C5');
  const at = new Date('2026-12-19T08:00:00.000Z');
  const edit = (id: string, who: string, over: Record<string, unknown>) => ({
    id,
    customerId: branch.customerId,
    state: 'APPROVED',
    fieldChanges: [],
    attachmentChanges: [],
    submittedAt: at,
    reviewedAt: at,
    submittedBy: { id: `u-${who}`, username: who, fullName: who },
    reviewedBy: { username: 'accountant.one', fullName: 'Accountant One' },
    ...over,
  });
  const paper = { attachmentChanges: renewedPaperEntries([{ kind: 'ID_CARD', attachmentIds: ['p1', 'p2'] }]) };
  const phone = { fieldChanges: [{ field: 'customer.primaryPhone', before: '91111111', after: '92222222' }] };
  const report = async (edits: unknown[], filters: Parameters<typeof buildChangeReport>[1] = {}) => {
    h.findMany.mockReset().mockResolvedValueOnce([branch]).mockResolvedValue([]);
    h.count.mockResolvedValueOnce(1);
    h.edits = edits;
    try {
      const out = await buildChangeReport(steward, filters);
      const sheets = await parseWorkbook(out.bytes);
      const rows = (name: string) => sheets.find((s) => s.name === name)!.rows;
      return { out, changes: rows('Changes'), bySalesman: rows('By salesman') };
    } finally {
      h.edits = [];
    }
  };

  it('approved or waiting, it is no row, no changed customer and no edit of its salesman', async () => {
    const papers = [
      edit('e1', 'salesman.paper', paper),
      edit('e2', 'salesman.paper', { ...paper, state: 'SUBMITTED', reviewedAt: null, reviewedBy: null }),
    ];
    const { out, changes, bySalesman } = await report(papers, { includePending: true });
    expect(changes).toEqual([]);
    expect(bySalesman).toEqual([]);
    expect(out.changedRows).toBe(0);
    // Nothing at all in a file of changed customers only.
    expect((await report(papers, { includePending: true, onlyChanged: true })).out.rowCount).toBe(0);
  });

  it('beside a real update of the same salesman, only the update counts', async () => {
    const { out, changes, bySalesman } = await report([edit('e1', 'salesman.one', paper), edit('e2', 'salesman.one', phone)]);
    expect(changes.map((r) => r.field)).toEqual(['phone']);
    expect(bySalesman).toHaveLength(1);
    expect(Number(bySalesman[0]!.edits_approved)).toBe(1);
    expect(Number(bySalesman[0]!.fields_changed)).toBe(1);
    expect(out.changedRows).toBe(1);
  });
});

describe('buildChangeReport — Oman days (process in UTC, as on Vercel)', () => {
  it('names the file by the Oman day and stamps times as the master export does', async () => {
    // 21:30 UTC on the 7th is 01:30 on the 8th in Oman.
    const late = new Date('2026-10-07T21:30:00.000Z');
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(late);
    const branch = { ...reportBranch('0001-01', 'C5'), gpsLat: 23.7, gpsLng: 58.4, gpsCapturedAt: late };
    h.findMany.mockReset().mockResolvedValueOnce([branch]).mockResolvedValue([]);
    h.count.mockResolvedValueOnce(1);
    try {
      const out = await buildChangeReport(steward, {});
      expect(out.filename).toBe('nmwc-field-updates-2026-10-08.xlsx');
      const sheet = (await parseWorkbook(out.bytes)).find((s) => s.name === 'Customers')!;
      expect(sheet.rows[0]!.gps_captured_at).toBe('2026-10-08 01:30');
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });
});

describe('buildChangeReport — a chain customer with shops in two regions (bug hunt round 1, finding 2)', () => {
  // Shop S1 is on a region-A route (the Manager's), shop S2 on a region-B route.
  // The page query is scoped, so only S1 comes back for the region-A Manager.
  const s1 = { ...reportBranch('0007-01', 'A1'), customerId: 'c-chain', regionId: 'reg-a' };
  const s2Id = 'b-0007-02';
  const at = new Date('2026-09-28T08:00:00.000Z');
  const edit = (id: string, fieldChanges: unknown[], who: string) => ({
    id,
    customerId: 'c-chain',
    state: 'APPROVED',
    fieldChanges,
    submittedAt: at,
    reviewedAt: at,
    submittedBy: { id: `u-${who}`, username: who, fullName: who },
    reviewedBy: { username: 'mgr.b', fullName: 'Manager B' },
  });
  const edits = [
    // The region-B salesman moves S2's address and point only.
    edit('e-b', [
      { field: `branch.${s2Id}.address`, before: 'Old B street', after: 'New B street' },
      { field: `branch.${s2Id}.gpsLat`, before: 23.1, after: 23.2 },
    ], 'salesman.b'),
    // The region-A salesman changes the customer's phone and S1's hours, and the
    // same edit also touched S2's visit day.
    edit('e-a', [
      { field: 'customer.primaryPhone', before: '91111111', after: '92222222' },
      { field: `branch.${s1.id}.openingHours`, before: '8-5', after: '9-6' },
      { field: `branch.${s2Id}.dayOfVisit`, before: 'SUN', after: 'MON' },
    ], 'salesman.a'),
  ];

  it("a region-A Manager sees no field, value or salesman of the region-B shop", async () => {
    h.findMany.mockReset().mockResolvedValueOnce([s1]).mockResolvedValue([]);
    h.count.mockResolvedValueOnce(1);
    h.edits = edits;
    try {
      const out = await buildChangeReport({ id: 'm1', role: 'MANAGER' as const, username: 'mgr.a' }, {});
      const sheets = await parseWorkbook(out.bytes);
      const changes = sheets.find((s) => s.name === 'Changes')!;
      expect(changes.rows.map((r) => `${r.branch_code ?? ''}|${r.field}`).sort()).toEqual(
        ['|phone', '0007-01|opening_hours'].sort()
      );
      const text = JSON.stringify(changes.rows);
      expect(text).not.toContain('New B street');
      expect(text).not.toContain('MON');
      expect(text).not.toContain('no longer in scope');
      const bySalesman = sheets.find((s) => s.name === 'By salesman')!;
      expect(bySalesman.rows.map((r) => r.salesman)).toEqual(['salesman.a']);
      expect(Number(bySalesman.rows[0]!.fields_changed)).toBe(2);
      expect(Number(bySalesman.rows[0]!.edits_approved)).toBe(1);
    } finally {
      h.edits = [];
    }
  });

  it('the Steward (org-wide) still sees every change of the customer, as before', async () => {
    h.findMany.mockReset().mockResolvedValueOnce([s1]).mockResolvedValue([]);
    h.count.mockResolvedValueOnce(1);
    h.edits = edits;
    try {
      const out = await buildChangeReport(steward, {});
      const sheets = await parseWorkbook(out.bytes);
      expect(sheets.find((s) => s.name === 'Changes')!.rows).toHaveLength(5);
      const names = sheets.find((s) => s.name === 'By salesman')!.rows.map((r) => r.salesman);
      expect(names).toEqual(['salesman.a', 'salesman.b']);
    } finally {
      h.edits = [];
    }
  });
});
