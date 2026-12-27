import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { loadScope } from '@/lib/access';
import { PageHeader } from '@/components/nmwc/PageHeader';
import { getAllActiveRegions, getAllActiveRoutes, type RegionLite, type RouteLite } from '@/lib/reference-data';
import { omanWhen } from '@/lib/submission';
import { omanDateISO } from '@/lib/tz';
import { HISTORY_BASELINE_DAY, isDashboardRole, PERIOD_PRESETS } from '@/lib/insights/policy';
import { dayLabel, parsePeriod, type InsightPeriod } from '@/lib/insights/period';
import {
  parseInsightFilters,
  resolveInsightScope,
  roleScopeIsOrgWide,
  singleRegionInView,
  type InsightScope,
  type RoleScope,
} from '@/lib/insights/scope';
import { loadCleanStart, loadInsights, loadViewerIsTest } from '@/lib/insights/load';
import { comparisonFor, type Comparison } from '@/lib/insights/compare';
import { highlights, highlightsCoverage } from '@/lib/insights/highlights';
import { insightsDashboardDisabled, WAVE_DEADLINE_MS, withinDeadline } from '@/lib/insights/rollout';
import type { DashboardQuery } from '@/lib/insights/url';
import { qareenConfigured } from '@/lib/qareen/config';
import { STATUS_ROLES } from '@/lib/service-levels';
import { InsightFilters, type RouteOption } from './InsightFilters';
import {
  ActivityByAreaCard,
  ClosuresCard,
  CompletenessCard,
  GapsCard,
  HighlightsCard,
  KpiRow,
  MapCard,
  NewCustomersCard,
  PipelineCard,
  RouteActivityCard,
  UpdatedCustomersCard,
  type CardContext,
} from './cards';

export const metadata = { title: 'Dashboard · NMWC' };
// Region-scoped per viewer: rendered per request, never cached. A shared cache
// entry would serve one Manager another's figures (lib/insights/load.ts).
export const dynamic = 'force-dynamic';

type Search = {
  period?: string | string[];
  from?: string | string[];
  to?: string | string[];
  region?: string | string[];
  route?: string | string[];
};

/**
 * F2 (2026-10-05): the insights dashboard — the landing page of every Manager and
 * Viewer, and the Steward's from the menu.
 *
 * Who sees what: DASHBOARD_ROLES (lib/insights/policy.ts). A Manager sees his
 * managed regions only — no national total, no company average — and a Manager
 * with no regions sees the "no regions" notice and nothing else; the Viewer and
 * the Steward see the whole organisation. URL filters narrow that and never widen
 * it (lib/insights/scope.ts). Every figure is an aggregate computed on the server
 * (lib/insights/load.ts); the only client component is the filter bar, which gets
 * option lists already cut to the viewer's scope.
 *
 * Levers (lib/insights/rollout.ts): INSIGHTS_DASHBOARD_DISABLED=true shows a short
 * notice with the viewer's working links and runs no dashboard query; and every
 * statement, and the filter lists, have a deadline, so a slow one fails its own
 * cards instead of holding the landing page.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await auth();
  if (!session?.user) redirect('/login');
  const role = session.user.role;
  if (!isDashboardRole(role)) redirect('/home');
  if (insightsDashboardDisabled()) return <SwitchedOff role={role} />;

  const sp = await searchParams;
  // The clock is read once; every window and label below derives from it.
  const now = new Date();
  const period = parsePeriod(sp, now);
  const filters = parseInsightFilters(sp);

  // Org-wide roles need no scope read; anyone else's scope comes from the database.
  let roleScope: RoleScope = { ownedRouteId: null, teamRouteIds: [], managedRegionIds: [] };
  if (!roleScopeIsOrgWide(role)) {
    try {
      roleScope = await loadScope(session.user.id);
    } catch {
      return (
        <main>
          <PageHeader title="Dashboard" subtitle="Your regions could not be read" />
          <div className="m-4 rounded-md bg-amber-50 p-4 text-sm text-amber-800 ring-1 ring-amber-200 sm:m-6">
            The dashboard could not read which regions you manage just now, so it shows nothing rather than the wrong
            figures. Reload the page to try again.
          </div>
        </main>
      );
    }
  }

  // Gap 30 (lib/test-records.ts): the test records are left out of every figure,
  // except on a test account's own dashboard (a production walk sees its records).
  // Unreadable is read as "not a test account": the figures without them.
  const testViewer = await loadViewerIsTest(session.user.id);
  const scope = resolveInsightScope(role, roleScope, filters, { includeTest: testViewer });
  if (scope.kind === 'none') {
    // RBAC-05-012: a Manager with no managed regions sees nothing, not the company.
    return (
      <main className="p-6">
        <PageHeader title="Dashboard" subtitle="No regions assigned" />
        <div className="rounded-md bg-amber-50 p-4 text-sm text-amber-800 ring-1 ring-amber-200">
          You have no managed regions. Ask a Steward to assign your regions; you will not see any data on the dashboard
          until then.
        </div>
      </main>
    );
  }

  const [insights, options, cleanStart] = await Promise.all([
    loadInsights(scope, period),
    filterOptions(scope),
    loadCleanStart(),
  ]);
  // Follow-up 1 (F2): no comparison with a period that starts before the clean start.
  const comparison = comparisonFor(period, cleanStart);

  const scoped = scope.kind !== 'company';
  const applied: DashboardQuery = {
    period: period.key,
    from: period.key === 'custom' ? period.fromDay : undefined,
    to: period.key === 'custom' ? period.toDay : undefined,
    region: filters.regionIds,
    route: filters.routeIds,
  };
  const ctx: CardContext = {
    scoped,
    scope,
    period,
    periodPhrase: periodPhrase(period),
    against: againstPhrase(period),
    comparison,
    applied,
    canOpenApprovals: role === 'MANAGER',
    canOpenStatus: STATUS_ROLES.includes(role),
  };
  const items = highlights(insights, ctx.periodPhrase, comparison.kind, qareenConfigured());
  const baselineNotes = historyNotes(period, comparison);
  const viewName = describeView(scope, options.regions);

  return (
    <main>
      <PageHeader
        title="Dashboard"
        subtitle={`${viewName} · ${dayLabel(period.fromDay)} – ${dayLabel(period.toDay)}, Oman days`}
        actions={
          <p className="text-xs text-slate-500">
            Figures as of <span className="font-medium tabular-nums">{omanWhen(now, now)}</span> Oman time
          </p>
        }
      />
      <InsightFilters
        key={`${period.key}|${period.fromDay}|${period.toDay}|${filters.regionIds.join(',')}|${filters.routeIds.join(',')}`}
        applied={{ ...applied, fromDay: period.fromDay, toDay: period.toDay }}
        regions={options.regions.map((r) => ({ value: r.id, label: r.name }))}
        routes={options.routes}
        today={omanDateISO(now)}
        showRegion={!(scope.roleRegionIds && scope.roleRegionIds.length === 1)}
      />
      {(period.note || baselineNotes.length > 0 || filters.rejected || options.failed) && (
        <div className="mx-4 mt-4 space-y-1 rounded-md bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200 sm:mx-6">
          {period.note && <p>{period.note}</p>}
          {baselineNotes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          {filters.rejected && <p>A filter in the address was too long to read, so it matches nothing. Clear the filters.</p>}
          {options.failed && <p>The region and route lists could not be loaded just now; the figures below are unaffected.</p>}
        </div>
      )}

      <div className="space-y-4 p-4 sm:p-6">
        <KpiRow data={insights} ctx={ctx} />
        <div className="grid gap-4 lg:grid-cols-2">
          <HighlightsCard items={items} coverage={highlightsCoverage(insights)} />
          <NewCustomersCard data={insights} ctx={ctx} />
          <UpdatedCustomersCard data={insights} ctx={ctx} />
          <ActivityByAreaCard data={insights} ctx={ctx} />
          <RouteActivityCard data={insights} ctx={ctx} />
          <MapCard data={insights} zoom={singleRegionInView(scope) !== null} />
          <GapsCard data={insights} ctx={ctx} />
          <CompletenessCard data={insights} ctx={ctx} />
          <ClosuresCard data={insights} ctx={ctx} />
          <PipelineCard data={insights} ctx={ctx} />
        </div>
        <p className="text-[11px] text-slate-500">
          Attribution is by each branch&apos;s current route and region: a route handed over or moved takes its history
          with it. Dates and buckets are Oman calendar days.
          {!scoped && ' Regions that are switched off are left out of these figures.'}
        </p>
      </div>
    </main>
  );
}

/**
 * The caveats above the cards: a window, or its comparison window, reaching back
 * before the go-live clean start (follow-up 1, F2: its records were removed, so
 * there is nothing to compare with) or, on a database that never had one, before
 * go-live (HISTORY_BASELINE_DAY); and a comparison that could not be checked.
 */
function historyNotes(p: InsightPeriod, c: Comparison): string[] {
  if (c.kind === 'no-earlier-data') {
    const day = dayLabel(omanDateISO(c.cleanStartAt));
    return [
      p.from.getTime() < c.cleanStartAt.getTime()
        ? `This period starts before the clean start on ${day}. The records from before it were removed, so the figures count from that day, and there is no earlier data yet to compare with.`
        : `The period before this one starts before the clean start on ${day}, so there is no earlier data yet to compare with.`,
    ];
  }
  const out: string[] = [];
  const day = dayLabel(HISTORY_BASELINE_DAY);
  if (p.fromDay < HISTORY_BASELINE_DAY) {
    out.push(
      `This period starts before go-live (${day}). Activity before then is the pilot and test runs, and some of it was deleted since, so read those weeks with care.`
    );
  } else if (c.kind === 'compare' && p.prevFromDay < HISTORY_BASELINE_DAY) {
    out.push(
      `The comparison with the period before reaches back before go-live (${day}), when activity was the pilot and test runs, so read the up and down arrows with care.`
    );
  }
  if (c.kind === 'unchecked') {
    out.push('Whether the period before can be compared could not be checked just now, so no comparison is shown. Reload the page to try again.');
  }
  return out;
}

function periodPhrase(p: InsightPeriod): string {
  if (p.key !== 'custom') return `in the last ${PERIOD_PRESETS[p.key].label}`;
  return p.fromDay === p.toDay ? `on ${dayLabel(p.fromDay)}` : `from ${dayLabel(p.fromDay)} to ${dayLabel(p.toDay)}`;
}

/**
 * The comparison window runs as long as this one has (period.ts prevTo): while
 * today is under way, "the 7 days before" ends at the same time of day, and the
 * phrase says so.
 */
function againstPhrase(p: InsightPeriod): string {
  const span = p.days === 1 ? 'day' : `${p.days.toLocaleString('en-GB')} days`;
  return p.running ? `vs the ${span} before, to the same time of day` : `vs the ${span} before`;
}

function describeView(scope: Exclude<InsightScope, { kind: 'none' }>, regions: RegionLite[]): string {
  const names = (ids: string[] | null) =>
    (ids ?? [])
      .map((id) => regions.find((r) => r.id === id)?.name)
      .filter((n): n is string => !!n);
  if (scope.kind === 'company') {
    if (!scope.filtered) return 'Whole organisation';
    const picked = names(scope.regionIds);
    return picked.length ? `Filtered: ${picked.join(', ')}` : 'Filtered view';
  }
  const own = names(scope.roleRegionIds);
  const label = own.length ? `Your regions: ${own.join(', ')}` : 'Your regions';
  return scope.filtered ? `${label} (filtered)` : label;
}

/**
 * The region and route choices, cut to the viewer's ROLE scope (not to the URL
 * filters, so a pick can be undone). The lists are the cached, unscoped
 * reference lists (lib/reference-data.ts), filtered here per viewer — the one
 * safe way to cache scoped data. A route moved out of a Manager's regions whose
 * branches stayed behind (F14) is not offered, though its branches still count.
 */
async function filterOptions(
  scope: Exclude<InsightScope, { kind: 'none' }>
): Promise<{ regions: RegionLite[]; routes: RouteOption[]; failed: boolean }> {
  try {
    const [regions, routes] = await withinDeadline(
      Promise.all([getAllActiveRegions(), getAllActiveRoutes()]),
      WAVE_DEADLINE_MS
    );
    const regionOk = (id: string) => !scope.roleRegionIds || scope.roleRegionIds.includes(id);
    // Launch fix: an organisation-wide view counts active regions only
    // (lib/insights/sql.ts), so it offers no route of an inactive region either.
    const activeRegion = new Set(regions.map((r) => r.id));
    const routeOk = (r: RouteLite) =>
      regionOk(r.regionId) &&
      (!scope.roleRouteIds || scope.roleRouteIds.includes(r.id)) &&
      (scope.kind !== 'company' || activeRegion.has(r.regionId));
    return {
      regions: regions.filter((r) => regionOk(r.id)),
      routes: routes
        .filter(routeOk)
        .map((r) => ({ value: r.id, label: r.name && r.name !== r.code ? `${r.code} · ${r.name}` : r.code, regionId: r.regionId })),
      failed: false,
    };
  } catch {
    return { regions: [], routes: [], failed: true };
  }
}

/**
 * The kill switch's page (lib/insights/rollout.ts): no dashboard query and no scope
 * read — only links to where each role works, so a broken dashboard never stands
 * between a Manager or a Viewer and their work.
 */
function SwitchedOff({ role }: { role: string }) {
  const link = 'font-medium text-brand-700 hover:underline';
  return (
    <main>
      <PageHeader title="Dashboard" subtitle="Switched off for now" />
      <div className="m-4 space-y-3 rounded-md bg-slate-50 p-4 text-sm text-slate-700 ring-1 ring-slate-200 sm:m-6">
        <p>The dashboard is switched off for now. Nothing else is affected, and no data has changed.</p>
        <ul className="list-disc space-y-1 pl-5">
          {role === 'MANAGER' && (
            <>
              <li>
                <Link href="/approvals" className={link}>
                  Open the approval queue
                </Link>
              </li>
              <li>
                <Link href="/reactivations" className={link}>
                  Open the reactivation requests
                </Link>
              </li>
            </>
          )}
          <li>
            <Link href="/customers" className={link}>
              Open the customer list
            </Link>
          </li>
          {STATUS_ROLES.includes(role) && (
            <li>
              <Link href="/status" className={link}>
                Service status
              </Link>
            </li>
          )}
        </ul>
      </div>
    </main>
  );
}
