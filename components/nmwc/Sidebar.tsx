'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { cn } from '@/lib/utils';
import type { Role } from '@prisma/client';
import {
  LayoutDashboard,
  Users,
  Map,
  Upload,
  Download,
  ListChecks,
  AlertTriangle,
  Inbox,
  ScrollText,
  CalendarCheck,
  Search,
  Home as HomeIcon,
  UserPlus,
  RefreshCw,
  Menu,
  X,
  Activity,
  KeyRound,
  FileSpreadsheet,
  Compass,
} from 'lucide-react';

type NavItem = {
  // `Route`, not `string`: every entry below is checked against the app's pages,
  // so a renamed or mistyped page fails the typecheck instead of 404ing a menu.
  href: Route;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
};

/**
 * Launch fix (2026-10-07): every account starts on a shared temporary password,
 * but only the salesman's phone tab bar linked /profile ('Me'). Every other role
 * could change his password only by typing the address. Last in every menu, so
 * the phone drawer (which reads the same lists) offers it too.
 */
const CHANGE_PASSWORD: NavItem = { href: '/profile/change-password', label: 'Change password', icon: KeyRound };

/**
 * /export admits MANAGER, VIEWER and SUPERVISOR as well as the Steward
 * (lib/permissions.ts canExport), but only the Steward's menu linked it
 * (tests/unit/account-menu.test.tsx).
 */
const EXPORT: NavItem = { href: '/export', label: 'Export', icon: Download };

/**
 * Qareen (2026-12), the salesman's companion: first in his menu, and there only while its engine
 * is connected (app/(app)/layout.tsx passes `qareen`). The app still opens on Today.
 */
const QAREEN: NavItem = { href: '/qareen', label: 'Qareen', icon: Compass };

// Exported for tests/unit/status-page.test.tsx: a page is only reachable if the
// menu offers it, and nothing else ties the two together.
export const NAV_BY_ROLE: Record<Role, NavItem[]> = {
  SALESMAN: [
    QAREEN,
    { href: '/today', label: 'Today', icon: CalendarCheck },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/customers/new', label: 'New customer', icon: UserPlus },
    { href: '/work', label: 'Work items', icon: Inbox },
    { href: '/rejected', label: 'Needs correction', icon: AlertTriangle },
    CHANGE_PASSWORD,
  ],
  SUPERVISOR: [
    { href: '/approvals', label: 'Approvals', icon: ListChecks },
    { href: '/team', label: 'My team', icon: Users },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/work', label: 'Work items', icon: Inbox },
    EXPORT,
    CHANGE_PASSWORD,
  ],
  MANAGER: [
    { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    // Go-live org model: regional managers supervise salesmen DIRECTLY (no
    // SUPERVISOR-role users), so the Manager is the day-to-day approver of every
    // enrichment edit. /approvals already served Managers (region-scoped
    // Supervisor-step fallback) but was reachable only via the dashboard KPI.
    { href: '/approvals', label: 'Approvals', icon: ListChecks },
    { href: '/users', label: 'Users', icon: Users },
    { href: '/routes', label: 'Routes & regions', icon: Map },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/reactivations', label: 'Reactivations', icon: AlertTriangle },
    { href: '/audit', label: 'Audit log', icon: ScrollText },
    { href: '/work', label: 'Work items', icon: Inbox },
    // Item 9: service levels; a Manager sees the Supervisor step in their regions (lib/service-levels.ts STATUS_ROLES).
    { href: '/status', label: 'Service status', icon: Activity },
    EXPORT,
    CHANGE_PASSWORD,
  ],
  STEWARD: [
    { href: '/import', label: 'Import', icon: Upload },
    // F2: the dashboard admits the Steward (RBAC-05-013) but no menu offered it.
    // lib/insights/policy.ts DASHBOARD_ROLES; pinned by tests/unit/dashboard-page.test.tsx.
    { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    EXPORT,
    { href: '/temix', label: 'Temix sync', icon: RefreshCw },
    // The daily Temix import (stage 3): the Steward's daily file list and upload.
    { href: '/temix-daily', label: 'Temix daily file', icon: FileSpreadsheet },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/duplicates', label: 'Duplicates', icon: AlertTriangle },
    // SEC-10: regions are Steward-created (a Manager only works inside theirs).
    { href: '/routes', label: 'Routes & regions', icon: Map },
    { href: '/users', label: 'Users', icon: Users },
    // RBAC-05-007: the Steward's audit log is the global one (app/(app)/audit/page.tsx
    // admits MANAGER and STEWARD), but only the Manager's menu offered it
    // (tests/unit/audit-menu.test.tsx).
    { href: '/audit', label: 'Audit log', icon: ScrollText },
    { href: '/work', label: 'Work items', icon: Inbox },
    { href: '/status', label: 'Service status', icon: Activity },
    CHANGE_PASSWORD,
  ],
  VIEWER: [
    { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { href: '/customers', label: 'Customers', icon: Search },
    EXPORT,
    CHANGE_PASSWORD,
  ],
  ACCOUNTANT: [
    { href: '/approvals', label: 'Approvals', icon: ListChecks },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/work', label: 'Work items', icon: Inbox },
    CHANGE_PASSWORD,
  ],
  FINANCE_MANAGER: [
    { href: '/approvals', label: 'Approvals', icon: ListChecks },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/work', label: 'Work items', icon: Inbox },
    CHANGE_PASSWORD,
  ],
  GM: [
    { href: '/approvals', label: 'Approvals', icon: ListChecks },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/work', label: 'Work items', icon: Inbox },
    CHANGE_PASSWORD,
  ],
  // Owner decisions 2026-10-11: the Sales Director has the GM's access everywhere,
  // so the GM's menu exactly.
  SALES_DIRECTOR: [
    { href: '/approvals', label: 'Approvals', icon: ListChecks },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/work', label: 'Work items', icon: Inbox },
    CHANGE_PASSWORD,
  ],
};

export function Sidebar({ role, qareen = false }: { role: Role; qareen?: boolean }) {
  const pathname = usePathname();
  const items = (NAV_BY_ROLE[role] ?? []).filter((i) => qareen || i !== QAREEN);
  return (
    <nav className="hidden w-56 shrink-0 border-r border-slate-200 bg-white py-4 md:block">
      <ul className="flex flex-col gap-1 px-2">
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(item.href + '/');
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition',
                  active
                    ? 'bg-brand-50 text-brand-700'
                    : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                )}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function MobileTabBar({ role, qareen = false }: { role: Role; qareen?: boolean }) {
  const pathname = usePathname();
  // Salesman gets the bottom tab bar; other roles use the desktop sidebar (and hamburger TBD)
  if (role !== 'SALESMAN') return null;
  const items: NavItem[] = [
    ...(qareen ? [QAREEN] : []),
    { href: '/today', label: 'Today', icon: CalendarCheck },
    { href: '/customers', label: 'Customers', icon: Search },
    { href: '/work', label: 'Work', icon: Inbox },
    { href: '/profile', label: 'Me', icon: HomeIcon },
  ];
  // h-14 is a contract, not a look: app/(app)/layout.tsx sets
  // --nmwc-tabbar-h to 3.5rem for this bar, and the forms' sticky Submit bars
  // stand on it (tests/unit/mobile-submit-bar.test.ts).
  return (
    <nav
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 grid h-14 border-t border-slate-200 bg-white md:hidden',
        // Both written out: Tailwind makes no class that is built from pieces.
        qareen ? 'grid-cols-5' : 'grid-cols-4'
      )}
    >
      {items.map((item) => {
        const active = pathname === item.href || pathname.startsWith(item.href + '/');
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              'flex flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium',
              active ? 'text-brand-700' : 'text-slate-600'
            )}
          >
            <Icon className="h-5 w-5" />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * UAT-02: navigation on a phone for everyone who is not a salesman.
 *
 * The sidebar is `hidden … md:block` and MobileTabBar returns null for every
 * role except SALESMAN, whose comment admitted it: "other roles use the desktop
 * sidebar (and hamburger TBD)". So a manager opening the app on a phone — and
 * managers are the approvers in the go-live org chart — had no way to reach
 * Approvals, Customers or anything else. They could only follow a link from a
 * notification and then had nowhere to go.
 *
 * A drawer rather than a second tab bar: these roles have five to nine
 * destinations, which does not fit a tab bar, and the set differs per role.
 *
 * Launch browser suite (2026-10-07): the open drawer is a modal dialog, as a
 * screen reader must be told. It was a bare <nav> over the page: nothing said
 * the page behind was out of reach, focus stayed on the Open menu button and Tab
 * walked on into the page underneath, and tapping the page you were already on
 * left it open, because only a change of address closed it. Now focus moves in
 * on open, Tab stays inside, Escape or any link closes it, and focus goes back
 * to the Open menu button. It also closes when the screen grows past phone width
 * (where md:hidden hides it), and the page behind does not scroll while it is open.
 */
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function MobileNavDrawer({ role }: { role: Role }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const items = NAV_BY_ROLE[role] ?? [];
  const titleId = useId();
  const openButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  // Close on navigation: without this the drawer stays open over the new page.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Next 16 upgrade (2026-11-21): each menu page's loading skeleton is fetched
  // when the drawer opens, as before, but through the router as well as the
  // links. Next 16 drops a link's prefetch once the link leaves the screen, and
  // a tap closes the drawer, so on a slow phone link the other pages' skeletons
  // were thrown away and the next quick tap kept the old page up until the
  // server answered (launch suite, platform.spec.ts: drawer skeletons). The
  // router's prefetch is the same request (layout to the loading.tsx boundary,
  // no page data) and is kept. Nothing is fetched before the drawer opens.
  useEffect(() => {
    if (!open) return;
    for (const item of NAV_BY_ROLE[role] ?? []) router.prefetch(item.href);
  }, [open, role, router]);

  // Into the drawer on open; back to the button that opened it on close.
  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    else if (wasOpen.current) openButton.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // Escape closes it, as every dialog should; Tab and Shift+Tab go round inside it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        return;
      }
      if (e.key !== 'Tab' || !panel.current) return;
      const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      const inside = active instanceof Node && panel.current.contains(active);
      if (e.shiftKey && (!inside || active === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || active === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // Widened past phone width (a phone turned to landscape, a wider window),
  // md:hidden hides the drawer while it is still open: close it, or the Tab trap
  // above would hold the keyboard on a page that shows no dialog. 768px is md.
  useEffect(() => {
    if (!open || typeof window.matchMedia !== 'function') return;
    const wide = window.matchMedia('(min-width: 768px)');
    const onChange = (e: { matches: boolean }) => {
      if (e.matches) setOpen(false);
    };
    onChange(wide);
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, [open]);

  // The page behind does not scroll under the backdrop while the drawer is open.
  useEffect(() => {
    if (!open) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
    };
  }, [open]);

  // The salesman already has the bottom tab bar; two navigations is worse than one.
  if (role === 'SALESMAN' || items.length === 0) return null;

  return (
    <>
      <button
        ref={openButton}
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
        aria-expanded={open}
        aria-controls="mobile-nav-drawer"
        className="-ml-1 rounded-md p-2 hover:bg-blue-800 md:hidden"
      >
        <Menu className="h-5 w-5" />
      </button>

      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          {/* The tap-outside target. Outside the dialog, so neither Tab nor a
              screen reader reaches it: they have the Close button and Escape. */}
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="absolute inset-0 bg-slate-900/50"
          />
          <div
            ref={panel}
            id="mobile-nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="absolute inset-y-0 left-0 flex w-64 max-w-[80%] flex-col bg-white shadow-xl"
          >
            <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4">
              <span id={titleId} className="text-sm font-semibold text-slate-900">
                Menu
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close menu"
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex min-h-0 flex-1 flex-col">
              <ul className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
                {items.map((item) => {
                  const active = pathname === item.href || pathname.startsWith(item.href + '/');
                  const Icon = item.icon;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        // The current page too: it does not change the address,
                        // so the close-on-navigation above never sees it.
                        onClick={() => setOpen(false)}
                        className={cn(
                          'flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition',
                          active
                            ? 'bg-brand-50 text-brand-700'
                            : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                        )}
                      >
                        <Icon className="h-4 w-4" />
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </div>
        </div>
      )}
    </>
  );
}
