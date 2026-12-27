-- Qareen (2026-12): the CRM's copy of RoutePro's plan of visits (owner decision
-- 2026-12-26: RoutePro is the master of the visit day, and Today lists its shops).
--
-- Additive: two new tables, their indexes, foreign keys and one CHECK, and the
-- runtime role's privileges on them. No existing table, column, trigger or
-- function is changed, and no row is written. Nothing reads or fills the tables
-- before the code that comes with this migration does, and that only while Qareen
-- is connected (docs/OPERATIONS.md section 5o).
--
--   RoutePlan    one row for each route that has a plan: the plan's version, the
--                day RoutePro was read, and when the CRM took it.
--   BranchPlan   this shop is visited on these days, says the plan of its route, or
--                it is parked: RoutePro keeps it as closed, and nobody visits it.
--
-- A copy of what another system says: the morning job replaces it as a whole
-- (lib/route-plan-db.ts). So there is no history, seal or trigger on it, and no
-- retention rule: the next plan takes the place of this one. The visit day of the
-- CRM's own, Branch.dayOfVisit, stays as it is.
--
-- Locks: a foreign key takes SHARE ROW EXCLUSIVE on the table it points at, so a
-- write to Branch or Route waits for the moment this takes. The new tables are
-- empty: nothing is scanned. After 10 seconds of waiting for a long write it gives
-- up and nothing is changed. Prisma then refuses the next deploy until this one is
-- marked rolled back (docs/OPERATIONS.md §5, "A migration refused by a lock").
--
-- Going back: an older build does not know the tables and runs as before; leave
-- them there. Taking them away is a migration of its own (DROP TABLE "BranchPlan";
-- DROP TABLE "RoutePlan";) and loses nothing: the CRM's own days were never
-- touched, and the plan can be fetched again.

SET lock_timeout = '10s';

-- ── 1. The tables (Prisma's own DDL, so the CI drift gate matches) ─────────

-- CreateTable
CREATE TABLE "RoutePlan" (
    "id" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "planDate" DATE,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoutePlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BranchPlan" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "days" "DayOfWeek"[],
    "parked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "BranchPlan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RoutePlan_routeId_key" ON "RoutePlan"("routeId");

-- CreateIndex
CREATE UNIQUE INDEX "BranchPlan_branchId_key" ON "BranchPlan"("branchId");

-- CreateIndex
CREATE INDEX "BranchPlan_routeId_idx" ON "BranchPlan"("routeId");

-- AddForeignKey
ALTER TABLE "RoutePlan" ADD CONSTRAINT "RoutePlan_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchPlan" ADD CONSTRAINT "BranchPlan_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchPlan" ADD CONSTRAINT "BranchPlan_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "RoutePlan"("routeId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── 2. A CHECK (Prisma ignores it, as PurgeSummary_rule_check) ─────────────

-- A shop with neither a day nor the mark would be on no list of Today, and nothing
-- would say so: not on that of a day, not among those without a day, not among the
-- parked ones. And one that is visited is not parked.
ALTER TABLE "BranchPlan" ADD CONSTRAINT "BranchPlan_days_check"
  CHECK ((COALESCE(cardinality("days"), 0) > 0) <> "parked");

-- ── 3. The runtime role, where it exists ───────────────────────────────────

-- Read and insert on both, and DELETE on RoutePlan alone: a plan is replaced by
-- deleting its RoutePlan rows, and the BranchPlan rows go with them (ON DELETE
-- CASCADE, which is the owner's right, not this role's). scripts/ops/app-role.ts
-- `grant` gives the same (DELETABLE), so no operator has to run it after this.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'nmwc_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "RoutePlan", "BranchPlan" TO nmwc_app;
    REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON "RoutePlan", "BranchPlan" FROM nmwc_app;
    GRANT DELETE ON "RoutePlan" TO nmwc_app;
  END IF;
END;
$$;

RESET lock_timeout;
