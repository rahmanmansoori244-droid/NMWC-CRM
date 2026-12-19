/**
 * Item 9: the Service status page — who gets in, that the menu offers it to
 * exactly those people, and that it states its verdicts in words.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { stripComments } from '../support/strip-comments';
import { withoutErrorText, type ServiceStatus } from '@/lib/service-status';

const h = vi.hoisted(() => ({
  user: { id: 'u', role: 'STEWARD', username: 'u' } as { id: string; role: string; username: string } | null,
  load: vi.fn(),
  regions: ['r-north', 'r-south'] as string[],
  scopeFor: vi.fn(),
  history: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => (h.user ? { user: h.user } : null) }));
vi.mock('@/lib/access', () => ({
  loadScope: async (userId: string) => {
    h.scopeFor(userId);
    return { ownedRouteId: null, teamRouteIds: [], managedRegionIds: h.regions };
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  usePathname: () => '/status',
}));
vi.mock('@/lib/service-status', async (orig) => ({
  ...(await orig<typeof import('@/lib/service-status')>()),
  loadServiceStatus: h.load,
}));
// Gap 24: the record-keeping card's reader; never a real database in a unit test.
vi.mock('@/lib/history-report', async (orig) => ({
  ...(await orig<typeof import('@/lib/history-report')>()),
  loadHistoryReport: h.history,
}));

import StatusPage from '@/app/(app)/status/page';
import { NAV_BY_ROLE } from '@/components/nmwc/Sidebar';
import { STATUS_ROLES } from '@/lib/service-levels';

const NOW = new Date('2026-10-05T08:00:00Z');

function status(over: Partial<ServiceStatus> = {}): ServiceStatus {
  const slot = { okSlots: 0, failedSlots: 0, silentSlots: 0 };
  return {
    now: NOW,
    availability: {
      good: 995, total: 1000, ratio: 0.995, budgetLeft: 0, status: 'at-risk',
      ...slot, okSlots: 995, silentSlots: 5, since: new Date('2026-09-28T03:00:00Z'), p95DbMs: 12,
    },
    slaSweep: { good: 0, total: 0, ratio: null, budgetLeft: null, status: 'no-data', ...slot, since: null },
    backup: { good: 7, total: 7, ratio: 1, budgetLeft: 1, status: 'met', since: null, missedDays: 0 },
    approvals: {
      good: 63, total: 80, ratio: 63 / 80, budgetLeft: -1.125, status: 'breached', since: null, untracked: 3,
      tiers: [
        { role: 'SUPERVISOR', decided: 43, tracked: 40, within: 30, p50Minutes: 95, p90Minutes: 610 },
        { role: 'GM', decided: 5, tracked: 5, within: 3, p50Minutes: 360, p90Minutes: 840 },
        { role: 'ACCOUNTANT', decided: 35, tracked: 35, within: 30, p50Minutes: 120, p90Minutes: 700 },
      ],
    },
    openApprovals: [
      { role: 'SUPERVISOR', open: 4, pastDue: 2, oldestWorkingMinutes: 700 },
      { role: 'ACCOUNTANT', open: 0, pastDue: 0, oldestWorkingMinutes: null },
      { role: 'FINANCE_MANAGER', open: 0, pastDue: 0, oldestWorkingMinutes: null },
      { role: 'GM', open: 2, pastDue: 1, oldestWorkingMinutes: 660 },
      { role: 'MANAGER', open: 0, pastDue: 0, oldestWorkingMinutes: null },
    ],
    temix: { status: 'met', waiting: 0, oldestWaitingSince: null, uploadedAwaitingTemix: 0 },
    imports: { status: 'breached', stuckPromotes: 1, stuckUploads: 0, stuckDailyLoads: 0, dailyLoadsHeldByPilot: 0 },
    jobs: [
      {
        key: 'keep-warm', label: 'Keep-warm ping', severity: 'warning', state: 'failed', alarm: true,
        lastRunAt: '2026-10-05T07:56:00.000Z', lastOk: false, ageMinutes: 4,
        expectedEveryMinutes: 4, runs: 10, failures: 1, lastVercelRunAt: '2026-10-05T07:52:00.000Z',
      },
    ],
    ...over,
  };
}

beforeEach(() => {
  h.load.mockReset().mockResolvedValue(status());
  h.history.mockReset().mockResolvedValue({ since: NOW, rows: [], appRole: 'nmwc_app', fromApp: 0, fromOther: 0 });
  h.scopeFor.mockReset();
  h.regions = ['r-north', 'r-south'];
});
afterEach(() => cleanup());

describe('who gets in', () => {
  it.each(['SALESMAN', 'SUPERVISOR', 'ACCOUNTANT', 'FINANCE_MANAGER', 'GM', 'VIEWER'])(
    '%s is sent home without anything being loaded',
    async (role) => {
      h.user = { id: 'x', role, username: 'x' };
      await expect(StatusPage()).rejects.toThrow('REDIRECT /home');
      expect(h.load).not.toHaveBeenCalled();
    }
  );

  it('signed out goes to /login', async () => {
    h.user = null;
    await expect(StatusPage()).rejects.toThrow('REDIRECT /login');
  });

  it.each(['STEWARD', 'MANAGER'])('%s sees the page', async (role) => {
    h.user = { id: 'x', role, username: 'x' };
    render(await StatusPage());
    expect(screen.getByRole('heading', { name: 'Service status' })).toBeTruthy();
  });
});

describe('the menu offers the page to exactly the roles the page admits', () => {
  it.each(Object.keys(NAV_BY_ROLE))('%s', (role) => {
    const offered = NAV_BY_ROLE[role as keyof typeof NAV_BY_ROLE].some((i) => i.href === '/status');
    expect(offered).toBe(STATUS_ROLES.includes(role));
  });
});

describe('what it says', () => {
  beforeEach(() => {
    h.user = { id: 'x', role: 'MANAGER', username: 'x' };
  });

  it('states every objective with its verdict in words', async () => {
    render(await StatusPage());
    for (const title of [
      'The app answers',
      'Approvals decided within their SLA',
      'The SLA escalation sweep runs',
      'A backup every night',
      'The ERP hand-off is current',
      'No import is stuck',
    ]) {
      expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    }
    expect(screen.getAllByText('Missed').length).toBe(2); // approvals, imports
    expect(screen.getByText('At risk')).toBeTruthy();
    expect(screen.getByText('Not measured yet')).toBeTruthy();
  });

  it('says what it could not count instead of guessing', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    render(await StatusPage());
    expect(screen.getByText(/3 decisions made before the SLA was recorded/)).toBeTruthy();
    expect(screen.getByText(/5 with no probe at all/)).toBeTruthy();
    expect(screen.getByText(/Measuring since/)).toBeTruthy();
  });

  it('shows the open queue in working time', async () => {
    // A Manager: the Supervisor queue only; the GM's queue is not theirs.
    const { container } = render(await StatusPage());
    expect(screen.getByText(/2 past due · oldest waiting 11 h 40 m of working time/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/11 h 0 m/);
  });

  it('the Data Steward sees each queue on its own', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    render(await StatusPage());
    expect(screen.getByText(/2 past due · oldest waiting 11 h 40 m of working time/)).toBeTruthy();
    expect(screen.getByText(/1 past due · oldest waiting 11 h 0 m of working time/)).toBeTruthy();
  });

  it('a daily load held by the pilot rule is said so, and not counted as stuck (review 2026-11-15, finding 3)', async () => {
    h.load.mockResolvedValue(status({ imports: { status: 'met', stuckPromotes: 0, stuckUploads: 0, stuckDailyLoads: 0, dailyLoadsHeldByPilot: 1 } }));
    render(await StatusPage());
    expect(screen.getByText(/1 daily Temix load held by the pilot rule — a\s+new-customer request waits at the Accountant/)).toBeTruthy();
    expect(screen.getByText('None stuck')).toBeTruthy();
    expect(screen.queryByText(/daily Temix load interrupted/)).toBeNull();
  });

  it('a warning-tier alarm says it leaves the health check green, and Vercel’s last run is shown', async () => {
    render(await StatusPage());
    expect(screen.getByText('reported only: the health check stays green')).toBeTruthy();
    // The owner retires cron-job.org once Vercel is seen calling (OPERATIONS §5d).
    expect(screen.getByText(/Vercel last ran it 11:52/)).toBeTruthy();
  });

  it('a sliver over budget reads "Error budget spent", never "0% left" beside Missed', async () => {
    h.load.mockResolvedValue(
      status({
        approvals: {
          good: 188, total: 209, ratio: 188 / 209, budgetLeft: -0.0047, status: 'breached', since: null, untracked: 0,
          tiers: [{ role: 'SUPERVISOR', decided: 209, tracked: 209, within: 188, p50Minutes: 90, p90Minutes: 480 }],
        },
      })
    );
    render(await StatusPage());
    const card = screen.getByRole('heading', { name: 'Approvals decided within their SLA' }).closest('article')!;
    expect(card.textContent).toContain('Error budget spent');
    expect(card.textContent).not.toContain('0% of the error budget left');
  });
});

describe('a Manager’s approval figures are their own regions’ requests, never the company’s', () => {
  const card = () => screen.getByRole('heading', { name: 'Approvals decided within their SLA' }).closest('article')!;

  it('the loader is asked for the Manager’s own regions, and for the whole company only by the Data Steward', async () => {
    // Company-wide approval figures leaked the GM’s and the Finance Manager’s
    // records by subtraction under four different rules (lib/service-levels.ts).
    h.user = { id: 'mgr-1', role: 'MANAGER', username: 'x' };
    render(await StatusPage());
    expect(h.scopeFor).toHaveBeenCalledWith('mgr-1');
    expect(h.load).toHaveBeenCalledTimes(1);
    expect(h.load.mock.calls[0]![0]).toEqual({ regionIds: ['r-north', 'r-south'] });
    expect(card().textContent).toContain('The Supervisor step, on requests in your regions.');
    expect(screen.getByRole('heading', { name: 'Approvals waiting in your regions' })).toBeTruthy();
    cleanup();

    h.user = { id: 'st-1', role: 'STEWARD', username: 'x' };
    h.load.mockClear();
    h.scopeFor.mockClear();
    render(await StatusPage());
    expect(h.load.mock.calls[0]![0]).toBe('company');
    expect(h.scopeFor).not.toHaveBeenCalled();
    expect(card().textContent).not.toContain('your regions');
  });

  it('a Manager with no regions counts nothing, and is told why', async () => {
    h.user = { id: 'mgr-2', role: 'MANAGER', username: 'x' };
    h.regions = [];
    h.load.mockResolvedValue(
      status({
        approvals: { good: 0, total: 0, ratio: null, budgetLeft: null, status: 'no-data', since: null, untracked: 0, tiers: [] },
        openApprovals: [],
      })
    );
    render(await StatusPage());
    expect(h.load.mock.calls[0]![0]).toEqual({ regionIds: [] });
    expect(card().textContent).toContain('You manage no regions, so no approvals are counted for you.');
  });

  it('no step but the Supervisor step has a line on a Manager’s page', async () => {
    // No Manager screen shows the other steps' due times (lib/service-levels.ts).
    // The loader drops them for a Manager (tests/integration/service-levels.test.ts);
    // this fixture passes them anyway, and the page still prints no line for them.
    h.user = { id: 'x', role: 'MANAGER', username: 'x' };
    const { container } = render(await StatusPage());
    expect(card().textContent).toContain('Supervisor step: 30/40 on time');
    expect(card().textContent).toContain(
      'The Sales Director, signed application, Accountant, Finance Manager and GM steps and reactivations are reported to the Data Steward.'
    );
    expect(container.textContent).not.toMatch(/3\/5|30\/35|33\/40/);
    expect(container.textContent).not.toContain('General manager');
    expect(container.textContent).not.toContain('Accountant step');
    expect(container.textContent).not.toMatch(/Accountant, Finance Manager and GM steps:/);
    expect(container.textContent).not.toMatch(/Manager \(reactivations\):/);
  });

  it('the same line whatever the data: a GM decision adds no line and removes none', async () => {
    h.user = { id: 'x', role: 'MANAGER', username: 'x' };
    const lines = () =>
      [...card().querySelectorAll('p')]
        .map((p) => p.textContent!.split(':')[0]!)
        .filter((l) => /step$|\(reactivations\)$/.test(l));
    const before = status();
    before.approvals.tiers = before.approvals.tiers.filter((t) => t.role !== 'GM');
    h.load.mockResolvedValue(before);
    render(await StatusPage());
    const a = lines();
    cleanup();
    h.load.mockResolvedValue(status());
    render(await StatusPage());
    expect(lines()).toEqual(a);
    expect(a).toEqual(['Supervisor step']);
  });

  it('the waiting queue: the Supervisor step only, shown every time', async () => {
    h.user = { id: 'x', role: 'MANAGER', username: 'x' };
    h.load.mockResolvedValue(
      status({
        openApprovals: [
          { role: 'SUPERVISOR', open: 0, pastDue: 0, oldestWorkingMinutes: null },
          { role: 'FINANCE_MANAGER', open: 1, pastDue: 1, oldestWorkingMinutes: 550 },
          { role: 'MANAGER', open: 2, pastDue: 0, oldestWorkingMinutes: 100 },
        ],
      })
    );
    const { container } = render(await StatusPage());
    expect(container.textContent).not.toContain('Nothing is waiting for an approver');
    const cards = [...container.querySelectorAll('section[aria-labelledby="queue-heading"] article')];
    expect(cards.map((c) => c.querySelector('h3')!.textContent)).toEqual(['Supervisor']);
    expect(cards[0]!.textContent).toContain('none past due');
    // The Finance Manager's late request and the reactivations are nowhere on it.
    expect(container.textContent).not.toMatch(/9 h 10 m|1 h 40 m/);
  });

  it('the loader copies the request page’s MANAGER gate, and that gate is still the one it copies', () => {
    // lib/service-status.ts openableInRegions / openableInRegionsSql and the
    // integration test's re-implementation mirror these two expressions.
    const src = stripComments(readFileSync('app/(app)/approvals/[id]/page.tsx', 'utf8'));
    expect(src).toContain('edit.branchDrafts.map((b) => b.route.regionId)');
    expect(src).toContain(".filter((b) => !b.deletedAt).map((b) => b.regionId)");
    expect(src).toContain('scope.managedRegionIds.includes(r)');
  });

  it('the Data Steward sees every step, and "nothing is waiting" when nothing is', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    const { container } = render(await StatusPage());
    expect(container.textContent).toContain('General manager step: 3/5 on time');
    expect(container.textContent).toContain('Accountant step: 30/35 on time');
    cleanup();
    h.load.mockResolvedValue(status({ openApprovals: [] }));
    const again = render(await StatusPage());
    expect(again.container.textContent).toContain('Nothing is waiting for an approver');
  });

  it('the Data Steward reads the credit chain’s new steps by name (owner decisions 2026-10-11)', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    h.load.mockResolvedValue(
      status({
        approvals: {
          ...status().approvals,
          tiers: [
            { role: 'SALES_DIRECTOR', decided: 4, tracked: 4, within: 4, p50Minutes: 60, p90Minutes: 90 },
            { role: 'SALESMAN', decided: 3, tracked: 3, within: 1, p50Minutes: 900, p90Minutes: 1500 },
          ],
        },
        openApprovals: [{ role: 'SALESMAN', open: 2, pastDue: 1, oldestWorkingMinutes: 1700 }],
      })
    );
    const { container } = render(await StatusPage());
    expect(container.textContent).toContain('Sales director step: 4/4 on time');
    expect(container.textContent).toContain('Signed application (salesman): 1/3 on time');
    expect(container.textContent).not.toMatch(/\bSALES_DIRECTOR\b|\bSALESMAN\b/);
  });
});

describe('a job’s error text never reaches the page — it stays behind the monitor bearer', () => {
  it('the loader drops it', () => {
    const job = {
      key: 'photo-gc' as const,
      label: 'Photo garbage collection',
      severity: 'warning' as const,
      state: 'failed' as const,
      alarm: true,
      lastRunAt: null,
      lastOk: false,
      lastError: 'a scrubbed error',
      counts: { deleted: 3, stillUsed: 1 },
      lookAt: ['stillUsed'],
      ageMinutes: null,
      expectedEveryMinutes: 1440,
      runs: 1,
      failures: 1,
    };
    expect(withoutErrorText(job)).not.toHaveProperty('lastError');
    // And the run's counts, which nothing on the page reads.
    expect(withoutErrorText(job)).not.toHaveProperty('counts');
    expect(withoutErrorText(job)).not.toHaveProperty('lookAt');
    expect(withoutErrorText(job)).toMatchObject({ key: 'photo-gc', state: 'failed', runs: 1, failures: 1 });
  });

  it('every job the loader returns goes through it, and nothing reads lastDetail', () => {
    const src = stripComments(readFileSync('lib/service-status.ts', 'utf8'), 'service-status.ts');
    expect(src).toMatch(/jobs: jobs\.map\(\(j\) => withoutErrorText\(j,/);
    expect(src).not.toMatch(/lastDetail/);
  });
});

describe('gap 24: changes with no recorded cause (the Data Steward only)', () => {
  const card = () =>
    screen.getByRole('heading', { name: 'Changes with no recorded cause (30 days)' }).closest('article')!;

  it('a Manager neither sees the card nor causes the history to be read', async () => {
    h.user = { id: 'x', role: 'MANAGER', username: 'x' };
    render(await StatusPage());
    expect(screen.queryByRole('heading', { name: 'Record keeping' })).toBeNull();
    expect(h.history).not.toHaveBeenCalled();
  });

  it('the Steward sees zero, said to be what is expected', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    render(await StatusPage());
    expect(card().textContent).toContain('0');
    expect(card().textContent).toContain('Zero is expected');
  });

  it('separates the application’s from a hand-typed change, and names tables, days and row ids only', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    h.history.mockResolvedValue({
      since: NOW,
      rows: [
        { table: 'BranchHistory', day: '2026-10-04', dbUser: 'nmwc_app', n: 2, sampleIds: ['41', '42'] },
        { table: 'CustomerHistory', day: '2026-10-03', dbUser: 'neondb_owner', n: 7, sampleIds: ['1', '2', '3', '4', '5'] },
      ],
      appRole: 'nmwc_app',
      fromApp: 2,
      fromOther: 7,
    });
    render(await StatusPage());
    const text = card().textContent!;
    expect(text).toContain('9');
    expect(text).toContain('2 by the application (nmwc_app)');
    expect(text).toMatch(/7 by another database login/);
    expect(text).toContain('2026-10-03 · CustomerHistory · neondb_owner · 7 (rows 1, 2, 3, 4, 5, …)');
  });

  it('while the application still connects as the owner, its login is named and the doubt said', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    h.history.mockResolvedValue({
      since: NOW,
      rows: [{ table: 'AuthEvent', day: '2026-10-04', dbUser: 'neondb_owner', n: 3, sampleIds: ['8', '9', '10'] }],
      appRole: 'neondb_owner',
      fromApp: 3,
      fromOther: 0,
    });
    render(await StatusPage());
    const text = card().textContent!;
    expect(text).toContain("3 by the application's login (neondb_owner)");
    expect(text).toContain('still connects as the owner');
    expect(text).not.toMatch(/by another database login/);
    expect(text).toContain('2026-10-04 · AuthEvent · neondb_owner · 3 (rows 8, 9, 10)');
  });

  it('an unreadable history says so instead of showing zero', async () => {
    h.user = { id: 'x', role: 'STEWARD', username: 'x' };
    h.history.mockResolvedValue(null);
    render(await StatusPage());
    expect(screen.getByText(/the history could not be read just now/)).toBeTruthy();
  });
});
