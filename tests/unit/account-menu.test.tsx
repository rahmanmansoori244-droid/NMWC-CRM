/**
 * Launch fix (2026-10-07): every role can reach Change password from its menu,
 * and Export is offered to exactly the roles the export page admits.
 *
 * What was wrong: only the salesman's phone tab bar linked /profile ('Me').
 * Managers, approvers, Stewards and Viewers — every one of them starting on a
 * shared temporary password — could change it only by typing the address. And
 * /export admits MANAGER, VIEWER and SUPERVISOR (lib/permissions.ts canExport),
 * but only the Steward's menu linked it.
 *
 * "Admits" is not a hand-kept list here, as in audit-menu.test.tsx: the export
 * page is rendered as every role with its session and database mocked, and a
 * role it sends to /home is one it refuses. The phone drawer reads the same
 * NAV_BY_ROLE as the desktop sidebar; both are rendered.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Role } from '@prisma/client';

const h = vi.hoisted(() => ({ role: 'STEWARD' }));

vi.mock('@/lib/auth', () => ({
  auth: async () => ({ user: { id: 'u', role: h.role, username: 'u' } }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  usePathname: () => '/customers',
  useRouter: () => ({ prefetch: () => {} }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    region: { findMany: async () => [] },
    route: { findMany: async () => [] },
    user: { findMany: async () => [] },
  },
}));

import ExportPage from '@/app/(app)/export/page';
import { NAV_BY_ROLE, Sidebar, MobileNavDrawer, MobileTabBar } from '@/components/nmwc/Sidebar';

afterEach(cleanup);

const ROLES = Object.keys(NAV_BY_ROLE) as Role[];

async function exportAdmits(role: string): Promise<boolean> {
  h.role = role;
  try {
    render(await ExportPage());
  } catch (e) {
    if (String(e).includes('REDIRECT /home')) return false;
    throw e;
  }
  expect(screen.getByRole('heading', { name: 'Export to Excel' })).toBeTruthy();
  return true;
}

describe('every role reaches Change password from its menu', () => {
  it.each(ROLES)('%s: desktop sidebar', (role) => {
    render(<Sidebar role={role} />);
    expect(screen.getByRole('link', { name: 'Change password' }).getAttribute('href')).toBe('/profile/change-password');
  });

  it.each(ROLES.filter((r) => r !== 'SALESMAN'))('%s: phone drawer', (role) => {
    render(<MobileNavDrawer role={role} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const drawer = screen.getByRole('navigation');
    expect(within(drawer).getByRole('link', { name: 'Change password' }).getAttribute('href')).toBe(
      '/profile/change-password'
    );
  });

  it('SALESMAN: the phone tab bar keeps Me, the profile page with its Change password button', () => {
    render(<MobileTabBar role="SALESMAN" />);
    expect(screen.getByRole('link', { name: 'Me' }).getAttribute('href')).toBe('/profile');
  });
});

describe('the menu offers Export to exactly the roles the export page admits', () => {
  it.each(ROLES)('%s', async (role) => {
    const offered = NAV_BY_ROLE[role].some((i) => i.href === '/export');
    expect(offered).toBe(await exportAdmits(role));
  });

  it('a Manager finds it in the phone drawer', () => {
    render(<MobileNavDrawer role="MANAGER" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: 'Export' }).getAttribute('href')).toBe(
      '/export'
    );
  });
});

/**
 * Qareen (2026-12), the salesman's companion: first in his menus, and there only while its engine is
 * connected. Without the three settings (every deployment but production, and production until the
 * owner sets them) no menu of anybody differs from what it was.
 */
describe('Qareen in the menus', () => {
  const linksOf = (root: ParentNode) =>
    [...root.querySelectorAll('a')].map((a) => `${a.textContent} ${a.getAttribute('href')}`);
  const drawn = (screenOf: React.ReactElement) => {
    const { container } = render(screenOf);
    const links = linksOf(container);
    const classes = container.querySelector('nav')?.className.split(/\s+/) ?? [];
    cleanup();
    return { links, classes };
  };
  const OTHERS = ROLES.filter((r) => r !== 'SALESMAN');

  it('the side menu of a salesman begins with it while it is connected; the rest of the menu is the same without it', () => {
    const [first, ...rest] = drawn(<Sidebar role="SALESMAN" qareen />).links;
    expect(first).toBe('Qareen /qareen');
    expect(rest[0]).toBe('Today /today');
    expect(rest.length).toBeGreaterThan(4);
    expect(drawn(<Sidebar role="SALESMAN" qareen={false} />).links).toEqual(rest);
    expect(drawn(<Sidebar role="SALESMAN" />).links).toEqual(rest);
  });

  it('his phone bar has five tabs in five columns with it, four in four without it, and the same height', () => {
    const four = ['Today /today', 'Customers /customers', 'Work /work', 'Me /profile'];
    const withIt = drawn(<MobileTabBar role="SALESMAN" qareen />);
    expect(withIt.links).toEqual(['Qareen /qareen', ...four]);
    expect(withIt.classes).toEqual(expect.arrayContaining(['grid', 'grid-cols-5', 'h-14']));
    expect(withIt.classes).not.toContain('grid-cols-4');
    for (const without of [drawn(<MobileTabBar role="SALESMAN" qareen={false} />), drawn(<MobileTabBar role="SALESMAN" />)]) {
      expect(without.links).toEqual(four);
      expect(without.classes).toEqual(expect.arrayContaining(['grid', 'grid-cols-4', 'h-14']));
      expect(without.classes).not.toContain('grid-cols-5');
    }
  });

  it.each(OTHERS)('%s never has it: not in his list, not in his side menu, not on his phone', (role) => {
    expect(NAV_BY_ROLE[role].filter((i) => i.href.startsWith('/qareen'))).toEqual([]);
    expect(drawn(<Sidebar role={role} qareen />).links.filter((l) => /qareen/i.test(l))).toEqual([]);
    expect(drawn(<MobileTabBar role={role} qareen />).links).toEqual([]);
    render(<MobileNavDrawer role={role} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(linksOf(document).filter((l) => /qareen/i.test(l))).toEqual([]);
  });

  describe('the page around every page', () => {
    const SET = {
      NMWC_ENGINE_URL: 'https://engine.example.test',
      NMWC_ENGINE_KEY_ID: 'made-up',
      NMWC_ENGINE_KEY: 'k'.repeat(43),
      VERCEL_ENV: '',
    };
    const network = vi.fn();
    /** The real layout, for this role and with these settings. */
    async function around(role: string, settings: Record<string, string>) {
      h.role = role;
      for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
      vi.stubGlobal('fetch', network);
      vi.doMock('@/app/actions/auth', () => ({ logoutAction: async () => {} }));
      const { prisma } = await import('@/lib/db');
      Object.assign(prisma, { notification: { groupBy: async () => [] } });
      const { default: AppLayout } = await import('@/app/(app)/layout');
      return render(await AppLayout({ children: <p>The page itself</p> })).container;
    }
    afterEach(() => {
      network.mockReset();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.doUnmock('@/app/actions/auth');
    });

    it.each<[string, string, Record<string, string>, string[]]>([
      // The side menu and the phone bar: both, or neither.
      ['a salesman, connected', 'SALESMAN', SET, ['Qareen /qareen', 'Qareen /qareen']],
      ['a salesman, not connected', 'SALESMAN', { ...SET, NMWC_ENGINE_KEY: '' }, []],
      ['a salesman, on a preview', 'SALESMAN', { ...SET, VERCEL_ENV: 'preview' }, []],
      ['a Manager, connected', 'MANAGER', SET, []],
      ['a Manager, not connected', 'MANAGER', { ...SET, NMWC_ENGINE_KEY: '' }, []],
    ])(
      '%s: it reads the settings and asks no engine',
      async (_name, role, settings, want) => {
        const root = await around(role, settings);
        expect(screen.getByText('The page itself')).toBeTruthy();
        expect(linksOf(root).filter((l) => /qareen/i.test(l))).toEqual(want);
        expect(network).not.toHaveBeenCalled();
      },
      30_000 // the first one loads the layout
    );
  });
});
