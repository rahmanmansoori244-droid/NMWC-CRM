/**
 * Qareen (2026-12; owner decision 2026-12-26): RoutePro is the master of the visit day. The update
 * form still asks for the CRM's own day, which approvals, reports and scores read; on a route with a
 * plan it says that Today does not come from it. Through the real page and the real form.
 *
 * All data is made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  role: 'SALESMAN',
  /** The routes with a plan, and how often they were asked for. */
  planned: [] as string[],
  asked: [] as unknown[],
}));
vi.mock('@/lib/auth', () => ({
  auth: async () => ({ user: { id: 'u1', role: h.role, username: 'somebody' } }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error('notFound');
  },
  useRouter: () => ({ replace: () => {}, refresh: () => {}, push: () => {} }),
}));
vi.mock('@/lib/navigate', () => ({ hardReplace: () => {} }));
vi.mock('@/lib/returned-work', async (original) => ({
  ...(await original<typeof import('@/lib/returned-work')>()),
  openReturnedIds: async () => [],
}));
vi.mock('@/lib/access', () => ({
  loadScope: async () => ({}),
  canEditCustomer: () => true,
  filterBranchesByScope: (_user: unknown, branches: { routeId: string }[]) =>
    h.role === 'SALESMAN' ? branches.filter((b) => b.routeId === 'route-1') : branches,
}));
vi.mock('@/components/nmwc/PhotoCaptureSlot', () => ({ PhotoCaptureSlot: () => <i>photo</i> }));
vi.mock('@/lib/db', () => {
  const branch = (id: string, branchName: string, routeId: string) => ({
    id,
    branchName,
    address: 'Way 1',
    areaDescription: null,
    gpsLat: 20.5,
    gpsLng: 57.5,
    gpsAccuracy: 5,
    gpsCapturedAt: null,
    dayOfVisit: 'SUN',
    openingHours: null,
    deliveryWindow: null,
    coolersCount: 0,
    standsCount: 0,
    emptyBottlesCount: 0,
    equipmentConfirmed: false,
    status: 'ACTIVE',
    shopPhotoId: 'photo-1',
    signboardPhotoId: 'photo-2',
    routeId,
    regionId: 'region-1',
    deletedAt: null,
    region: { name: 'Fixture Region' },
    route: { code: 'E2X-9' },
  });
  const customer = {
    id: 'c1',
    nmwcCode: 'ZZ4401',
    legalName: 'Fixture Customer',
    paymentTerms: 'CASH',
    crNumber: '0000001',
    crPhotoId: null,
    channelId: null,
    subChannelId: null,
    primaryPhone: '+96800000000',
    altPhone: null,
    contactPerson: 'Somebody Made Up',
    contactRole: null,
    status: 'ACTIVE',
    notes: null,
    branches: [branch('b1', 'First', 'route-1'), branch('b2', 'Second', 'route-2')],
  };
  return {
    prisma: {
      customer: { findFirst: async () => structuredClone(customer) },
      user: { findUniqueOrThrow: async () => ({ ownedRouteId: 'route-1' }) },
      channel: { findMany: async () => [] },
      customerEdit: { findFirst: async () => null },
      routePlan: {
        findMany: async (q: { where: { routeId: { in: string[] } } }) => {
          h.asked.push(q);
          const asked = q.where.routeId.in;
          return h.planned.filter((r) => asked.includes(r)).map((routeId) => ({ routeId }));
        },
      },
    },
  };
});

import EditCustomerPage from '@/app/(app)/customers/[id]/edit/page';

const open = async () => render(await EditCustomerPage({ params: Promise.resolve({ id: 'c1' }) }));
/** Each branch's own day, with what stands under it. */
const days = () =>
  (screen.getAllByLabelText(/^Day of visit/) as HTMLSelectElement[]).map((select) => {
    const hint = select.getAttribute('aria-describedby');
    return { select, says: hint === null ? null : document.getElementById(hint)!.textContent };
  });

beforeEach(() => {
  Object.assign(h, { role: 'SALESMAN', planned: ['route-1'] });
  h.asked.length = 0;
  window.localStorage.clear();
  vi.stubEnv('VERCEL_ENV', '');
  vi.stubEnv('NMWC_ENGINE_URL', 'https://engine.example.test');
  vi.stubEnv('NMWC_ENGINE_KEY_ID', 'made-up');
  vi.stubEnv('NMWC_ENGINE_KEY', 'z'.repeat(43));
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('the day of visit in the update form', () => {
  it('a salesman whose route has a plan reads where his visit day comes from', async () => {
    await open();
    const [first, ...more] = days();
    expect(more).toEqual([]);
    expect(first!.says).toBe('On your route the visit day comes from RoutePro.');
    // The field works as before: the CRM still keeps a day of its own.
    expect(first!.select.value).toBe('SUN');
    expect(first!.select.disabled).toBe(false);
    fireEvent.change(first!.select, { target: { value: 'TUE' } });
    expect(days()[0]!.select.value).toBe('TUE');
  });

  it('somebody else reads it at the shops of such a route, and at no other', async () => {
    h.role = 'STEWARD';
    await open();
    expect(days().map((d) => d.says)).toEqual([
      'On this route the visit day comes from RoutePro.',
      null,
    ]);
    expect(h.asked).toHaveLength(1);
  });

  it('without a plan, and while Qareen is not connected, the form is as it was', async () => {
    h.planned = [];
    await open();
    expect(days().map((d) => d.says)).toEqual([null]);
    expect(document.body.textContent).not.toContain('RoutePro');
    cleanup();
    h.planned = ['route-1'];
    h.asked.length = 0;
    vi.stubEnv('NMWC_ENGINE_URL', '');
    await open();
    expect(days().map((d) => d.says)).toEqual([null]);
    expect(h.asked).toEqual([]);
  });
});
