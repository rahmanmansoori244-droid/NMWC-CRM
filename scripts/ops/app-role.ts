/**
 * B4 (enterprise assessment, 2026-09-14): least-privilege runtime role.
 *
 * The application used to connect as the database OWNER (`neondb_owner`), so a
 * leaked DATABASE_URL could run DDL, rewrite the audit trail or truncate
 * tables. The runtime now connects as `nmwc_app`, which can read and write the
 * application tables but can NOT update/delete/truncate "AuditLog" or
 * "EditApproval", touch "_prisma_migrations", or run DDL. The owner credential
 * stays in DIRECT_URL (used only by `prisma migrate deploy` in the build, the
 * nightly backup and Steward-run maintenance scripts).
 *
 *   create  — create the role (or reset its password). Needs NMWC_APP_PASSWORD.
 *   grant   — (re)apply the privilege set. Idempotent and always safe to re-run.
 *             A migration that adds an ordinary table needs no re-grant: ALTER
 *             DEFAULT PRIVILEGES gives the role SELECT/INSERT/UPDATE on it. A
 *             table in DELETABLE DOES need one, because the defaults leave DELETE
 *             out on purpose — so re-run `grant` after deploying the migration
 *             that adds it (CronRun, 2026-09-27: OPERATIONS.md §5h), unless the
 *             migration grants it itself (RoutePlan, 2026-12-27).
 *   status  — read-only: what database is this, who am I, does the role exist,
 *             and does it hold DELETE exactly where it should.
 *   verify  — connect AS the app role (NMWC_APP_URL) and prove: reads/writes work,
 *             the rate-limit upsert works, audit rows can be inserted but not
 *             changed (not even with the maintenance GUC, not even through the
 *             CustomerEdit cascade), DDL is refused. Every probe runs inside ONE
 *             transaction that is rolled back at the end, so a verification
 *             leaves no trace — safe to run against production.
 *
 * All commands use DIRECT_URL (owner) except `verify`, which uses NMWC_APP_URL.
 * Production is refused unless ALLOW_PRODUCTION=1 is set explicitly by the owner
 * AND the command line names it with `--expect-host ep-sweet-haze` (the shared
 * guard in scripts/lib/assert-not-production.ts; data audit 2026-10-10, owner
 * decision 2026-10-11). The Provision app role workflow passes both.
 *
 *   node scripts/qa/run-with-env.mjs tsx scripts/ops/app-role.ts grant
 */
import { PrismaClient } from '@prisma/client';
import { assertNotProduction, pointsAtProduction } from '../lib/assert-not-production';
import { setChangeContext, src } from '../../lib/change-context';
import {
  APPEND_ONLY_APP_TABLES,
  GUARD_FUNCTIONS,
  HISTORY_DEFINER_FUNCTIONS,
  HISTORY_TABLES,
  LEDGER_SEQUENCE_TABLES,
  LEDGER_SEQ_SEQUENCES,
  historySequence,
} from '../../lib/history-tables';
import { TEMIX_DAILY_LEDGERS, TEMIX_DAILY_STAGING } from '../../lib/temix-daily-tables';

const ROLE = 'nmwc_app';

function ownerUrl(): string {
  const url = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('DIRECT_URL (owner) is not set');
  if (pointsAtProduction(url) && process.env.ALLOW_PRODUCTION !== '1') {
    throw new Error('Refusing to run against production without ALLOW_PRODUCTION=1');
  }
  return assertNotProduction(url, process.argv.slice(2));
}

function q(sql: string, client: PrismaClient) {
  return client.$executeRawUnsafe(sql);
}

async function create() {
  const password = process.env.NMWC_APP_PASSWORD;
  if (!password || password.length < 16) {
    throw new Error('NMWC_APP_PASSWORD must be set (16+ characters)');
  }
  if (password.includes("'")) throw new Error("NMWC_APP_PASSWORD must not contain a single quote");
  const owner = new PrismaClient({ datasourceUrl: ownerUrl() });
  try {
    const exists = await owner.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*)::bigint AS n FROM pg_roles WHERE rolname = '${ROLE}'`
    );
    if (Number(exists[0]?.n ?? 0) > 0) {
      await q(`ALTER ROLE "${ROLE}" WITH LOGIN PASSWORD '${password}'`, owner);
      console.log(`role ${ROLE}: exists — password reset`);
    } else {
      await q(`CREATE ROLE "${ROLE}" WITH LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`, owner);
      console.log(`role ${ROLE}: created`);
    }
  } finally {
    await owner.$disconnect();
  }
}

/**
 * Read-only. What is this database, who am I connected as, and does the role
 * exist yet? Safe to run against production at any time; changes nothing.
 */
/**
 * Every model the request path actually deletes from — verified by grepping
 * `.delete(`/`.deleteMany(` and `DELETE FROM` across app, lib and services. Add to
 * it only with the same evidence. RateLimit is here because the pg rate-limit
 * backend prunes its own rows. CronRun (item 9, 2026-09-27) because the
 * retention sweep prunes run history past 90 days
 * (app/api/cron/retention-sweep/route.ts, step 4). _ManagerRegions (2026-09-27)
 * because the account-master import replaces a manager's regions with
 * `managedRegions: { set: [...] }` (services/imports.ts), which deletes join
 * rows: a grep for `.delete(` does not find it, and the first `status` run
 * against production showed the role's old blanket DELETE was all that covered
 * it. Nested writes count as evidence too: `set`, `disconnect` on a many-to-many,
 * `deleteMany` inside `data`. RoutePlan (2026-12-27) because the morning job
 * replaces RoutePro's plan as a whole (lib/route-plan-db.ts); its shops, in
 * BranchPlan, go with it by the foreign key's cascade, so the role needs no
 * DELETE there.
 */
const DELETABLE = [
  'Attachment',
  'Notification',
  'SavedView',
  'EditBranchDraft',
  'PasswordHistory',
  'RateLimit',
  'CronRun',
  '_ManagerRegions',
  'RoutePlan',
];

async function status() {
  const owner = new PrismaClient({ datasourceUrl: ownerUrl() });
  try {
    const [{ me, db }] = await owner.$queryRawUnsafe<{ me: string; db: string }[]>(
      `SELECT current_user AS me, current_database() AS db`
    );
    const [{ n }] = await owner.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = '${ROLE}'`
    );
    console.log(`connected as ${me} on ${db}`);
    console.log(`role ${ROLE}: ${n > 0 ? 'exists' : 'does not exist yet'}`);
    if (n > 0) {
      // Every table in the schema, not a chosen few: DELETE must be held on
      // exactly DELETABLE. A table missing it breaks a sweep; a table holding it
      // that should not is the runtime credential able to empty it.
      const acl = await owner.$queryRawUnsafe<{ relname: string; can_delete: boolean }[]>(
        `SELECT relname, has_table_privilege('${ROLE}', oid, 'DELETE') AS can_delete
           FROM pg_class
          WHERE relnamespace = 'public'::regnamespace
            AND relkind IN ('r', 'p')
          ORDER BY relname`
      );
      let wrong = 0;
      for (const r of acl) {
        const want = DELETABLE.includes(r.relname);
        const note =
          want && !r.can_delete
            ? '  <-- MISSING: run `grant` (a table added since the last grant)'
            : !want && r.can_delete
              ? '  <-- UNEXPECTED: run `grant`, which takes it back'
              : '';
        if (note) wrong += 1;
        console.log(`  ${r.relname}: DELETE ${r.can_delete ? 'GRANTED' : 'refused'}${note}`);
      }
      // A default privilege would hand DELETE to the next table a migration adds.
      const [{ n: defaultDeletes }] = await owner.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n
           FROM pg_default_acl d, aclexplode(d.defaclacl) a
          WHERE d.defaclnamespace = 'public'::regnamespace
            AND d.defaclobjtype = 'r'
            AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = '${ROLE}')
            AND a.privilege_type = 'DELETE'`
      );
      if (defaultDeletes > 0) {
        wrong += 1;
        console.log('  default privileges: DELETE on future tables  <-- UNEXPECTED: run `grant`');
      }
      console.log(wrong === 0 ? 'DELETE is held exactly where it should be' : `${wrong} DELETE problem(s): run \`grant\``);

      // The dated history (gap 6): the role reads it and never writes it. Its
      // sequences are out of reach too: a setval would make every capture
      // insert collide, which fails every master write.
      const present = await historyTablesPresent(owner);
      let historyWrong = 0;
      for (const t of present) {
        const [p] = await owner.$queryRawUnsafe<
          { sel: boolean; ins: boolean; upd: boolean; seq: boolean }[]
        >(
          `SELECT has_table_privilege('${ROLE}', '"${t}"', 'SELECT') AS sel,
                  has_table_privilege('${ROLE}', '"${t}"', 'INSERT') AS ins,
                  has_table_privilege('${ROLE}', '"${t}"', 'UPDATE') AS upd,
                  has_sequence_privilege('${ROLE}', '"${historySequence(t)}"', 'USAGE,UPDATE') AS seq`
        );
        const bad = !p.sel || p.ins || p.upd || p.seq;
        if (bad) historyWrong += 1;
        console.log(
          `  ${t}: SELECT ${p.sel ? 'granted' : 'MISSING'}, INSERT ${p.ins ? 'GRANTED' : 'refused'}, UPDATE ${p.upd ? 'GRANTED' : 'refused'}, sequence ${p.seq ? 'USABLE' : 'refused'}${bad ? '  <-- run `grant`' : ''}`
        );
      }
      console.log(
        present.length === 0
          ? 'history tables: not migrated yet'
          : historyWrong === 0
            ? `history tables: read-only for ${ROLE} (${present.length})`
            : `${historyWrong} history table problem(s): run \`grant\``
      );

      // Lossless paths (gaps 12 and 14): the ledgers the application writes —
      // insert yes, update and delete never.
      const ledgers = await appendOnlyTablesPresent(owner);
      let ledgerWrong = 0;
      for (const t of ledgers) {
        const [p] = await owner.$queryRawUnsafe<{ sel: boolean; ins: boolean; upd: boolean; del: boolean }[]>(
          `SELECT has_table_privilege('${ROLE}', '"${t}"', 'SELECT') AS sel,
                  has_table_privilege('${ROLE}', '"${t}"', 'INSERT') AS ins,
                  has_table_privilege('${ROLE}', '"${t}"', 'UPDATE') AS upd,
                  has_table_privilege('${ROLE}', '"${t}"', 'DELETE') AS del`
        );
        const bad = !p.sel || !p.ins || p.upd || p.del;
        if (bad) ledgerWrong += 1;
        console.log(
          `  ${t}: SELECT ${p.sel ? 'granted' : 'MISSING'}, INSERT ${p.ins ? 'granted' : 'MISSING'}, UPDATE ${p.upd ? 'GRANTED' : 'refused'}, DELETE ${p.del ? 'GRANTED' : 'refused'}${bad ? '  <-- run `grant`' : ''}`
        );
      }
      console.log(
        ledgers.length === 0
          ? 'insert-only ledgers: not migrated yet'
          : ledgerWrong === 0
            ? `insert-only ledgers: insert-only for ${ROLE} (${ledgers.length})`
            : `${ledgerWrong} insert-only ledger problem(s): run \`grant\``
      );
    }
  } finally {
    await owner.$disconnect();
  }
}

/**
 * Those of DELETABLE that this database has. One that is not migrated to the
 * newest of them (a restored older backup) must not lose the whole `grant` to it.
 */
async function deletablePresent(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ relname: string }[]>(
    `SELECT relname FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
        AND relname IN (${DELETABLE.map((t) => `'${t}'`).join(', ')})
      ORDER BY relname`
  );
  return rows.map((r) => r.relname);
}

/** The insert-only ledgers the application writes (none before migration 20261014100000). */
async function appendOnlyTablesPresent(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ relname: string }[]>(
    `SELECT c.relname FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND c.relname IN (${APPEND_ONLY_APP_TABLES.map((t) => `'${t}'`).join(', ')})
        AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND t.tgname = lower(c.relname) || '_append_only')
      ORDER BY c.relname`
  );
  return rows.map((r) => r.relname);
}

/**
 * The daily Temix import's ledgers (migration 20261114100000_temix_daily_tables),
 * as this database has them: insert-only for the role like the ledgers above,
 * but listed apart (lib/temix-daily-tables.ts), as they are not sealed yet.
 */
async function temixLedgersPresent(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ relname: string }[]>(
    `SELECT c.relname FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND c.relname IN (${TEMIX_DAILY_LEDGERS.map((t) => `'${t}'`).join(', ')})
      ORDER BY c.relname`
  );
  return rows.map((r) => r.relname);
}

/**
 * Gap 28: the seq-key sequences of AuditLog, EditApproval and ExportJob, as this
 * database has them (none before migration 20261024120200_ledger_seals).
 */
async function ledgerKeySequencesPresent(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ relname: string }[]>(
    `SELECT c.relname FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
        AND c.relname IN (${LEDGER_SEQ_SEQUENCES.map((t) => `'${t}'`).join(', ')})
      ORDER BY c.relname`
  );
  return rows.map((r) => r.relname);
}

/** The history's trigger functions EXECUTE is revoked on, as this database has them. */
async function historyFunctionsPresent(client: PrismaClient): Promise<string[]> {
  const names = [...HISTORY_DEFINER_FUNCTIONS, ...GUARD_FUNCTIONS];
  const rows = await client.$queryRawUnsafe<{ proname: string }[]>(
    `SELECT proname FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace AND proname IN (${names.map((f) => `'${f}'`).join(', ')})
      ORDER BY proname`
  );
  return rows.map((r) => r.proname);
}

/** The history tables this database has (none before migration 20261013100100). */
async function historyTablesPresent(client: PrismaClient): Promise<string[]> {
  const rows = await client.$queryRawUnsafe<{ relname: string }[]>(
    `SELECT relname FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
        AND relname IN (${HISTORY_TABLES.map((t) => `'${t}'`).join(', ')})
      ORDER BY relname`
  );
  return rows.map((r) => r.relname);
}

async function grant() {
  const owner = new PrismaClient({ datasourceUrl: ownerUrl() });
  try {
    const [{ db, me }] = await owner.$queryRawUnsafe<{ db: string; me: string }[]>(
      `SELECT current_database() AS db, current_user AS me`
    );
    // DELETE is granted per table, not across the schema.
    //
    // It used to be `GRANT ... DELETE ON ALL TABLES`, with TRUNCATE revoked on the
    // ledgers — which reads like "bulk destruction is prevented" and is not. The
    // whole customer master, ~20,000 rows after the load, could be emptied row by
    // row by the runtime credential, with no audit row and no DDL. Deleting a
    // Branch additionally succeeded silently, because CustomerEdit.branchId is
    // nullable and the FK is ON DELETE SET NULL, quietly severing edit history
    // from the branch it was about.
    //
    // DELETE is granted per table from DELETABLE (above `status`), which says
    // what earns a table its place there.
    const deletable = await deletablePresent(owner);
    // The dated history (gap 6) is read-only for the role: its rows are written
    // only by the database's SECURITY DEFINER capture triggers. The blanket GRANT
    // below would hand back INSERT/UPDATE on those tables and UPDATE (setval) on
    // their sequences, so both are taken back right after it, in the same
    // transaction. Only the tables this database has: a database not yet
    // migrated to 20261013100100 has none, and naming a missing table would
    // abort the whole grant.
    const history = await historyTablesPresent(owner);
    // The history's definer-rights trigger functions and its guards: no role but
    // their owner may attach them to a table. The migration revokes EXECUTE from
    // PUBLIC, but a restore made with --no-privileges brings the default back.
    const guarded = await historyFunctionsPresent(owner);
    // Lossless paths (gaps 12 and 14) and part C (gaps 21 and 23): EditRevision,
    // ExportJob, JobRunDay and AuthEvent are insert-only for the role. The blanket
    // GRANT below would hand UPDATE back, so it is taken back after it; the
    // BIGSERIAL ids' sequences stay usable (nextval on insert) but not settable.
    const ledgers = await appendOnlyTablesPresent(owner);
    const ledgerSequences = LEDGER_SEQUENCE_TABLES.filter((t) => (ledgers as string[]).includes(t));
    // Gap 28: the seq keys the seal ranges are read by. nextval on every ledger
    // insert, so USAGE is needed; setval would move a sealed range, so no UPDATE.
    const keySequences = await ledgerKeySequencesPresent(owner);
    // The daily Temix import's ledgers: the same, after the blanket GRANT.
    const temixLedgers = await temixLedgersPresent(owner);
    const stmts = [
      `GRANT CONNECT ON DATABASE "${db}" TO "${ROLE}"`,
      `GRANT USAGE ON SCHEMA public TO "${ROLE}"`,
      `GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO "${ROLE}"`,
      // An earlier version of this set granted DELETE on ALL tables and in the
      // default privileges, and a GRANT never takes anything away, so a role
      // first provisioned then (production, 2026-09-15) kept DELETE everywhere
      // through every later `grant` (review of f05752e). Take it all back first,
      // then give it to exactly DELETABLE; same transaction, so there is no moment
      // in between.
      `REVOKE DELETE ON ALL TABLES IN SCHEMA public FROM "${ROLE}"`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${me}" IN SCHEMA public REVOKE DELETE ON TABLES FROM "${ROLE}"`,
      ...deletable.map((t) => `GRANT DELETE ON "${t}" TO "${ROLE}"`),
      `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO "${ROLE}"`,
      // append-only ledgers: insert only
      `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "AuditLog" FROM "${ROLE}"`,
      `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "EditApproval" FROM "${ROLE}"`,
      // the app never deletes edits; without DELETE here the ON DELETE CASCADE into
      // "EditApproval" cannot be reached from the runtime credential at all
      `REVOKE DELETE, TRUNCATE ON "CustomerEdit" FROM "${ROLE}"`,
      // migrations are the owner's business
      `REVOKE ALL ON "_prisma_migrations" FROM "${ROLE}"`,
      // the dated history: read, never write (see above)
      ...history.map((t) => `REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "${t}" FROM "${ROLE}"`),
      ...history.map((t) => `REVOKE ALL ON SEQUENCE "${historySequence(t)}" FROM "${ROLE}"`),
      ...guarded.map((f) => `REVOKE EXECUTE ON FUNCTION ${f}() FROM PUBLIC`),
      // the insert-only ledgers the application writes (see above)
      ...ledgers.map((t) => `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "${t}" FROM "${ROLE}"`),
      ...ledgerSequences.map((t) => `REVOKE UPDATE ON SEQUENCE "${historySequence(t)}" FROM "${ROLE}"`),
      ...keySequences.map((q) => `GRANT USAGE, SELECT ON SEQUENCE "${q}" TO "${ROLE}"`),
      ...keySequences.map((q) => `REVOKE UPDATE ON SEQUENCE "${q}" FROM "${ROLE}"`),
      // the daily Temix import's ledgers: insert only, ids drawn but never set
      ...temixLedgers.map((t) => `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON "${t}" FROM "${ROLE}"`),
      ...temixLedgers.map((t) => `REVOKE UPDATE ON SEQUENCE "${t}_id_seq" FROM "${ROLE}"`),
      // tables and sequences created by FUTURE migrations (run by the owner) inherit the grants
      // No DELETE here on purpose: a table added by a future migration must not
      // become deletable by the runtime credential without somebody deciding so.
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${me}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO "${ROLE}"`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${me}" IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO "${ROLE}"`,
    ];
    // ONE transaction. These were ten separate autocommitted statements, and the
    // GRANT that opens the set is schema-wide while the REVOKEs that narrow it
    // come after — so a dropped connection, a Neon cold start, the job timeout or
    // a cancelled workflow anywhere between them left nmwc_app holding UPDATE,
    // DELETE and TRUNCATE on both ledgers. The application works perfectly in that
    // state, so nothing surfaces it; the docstring's promise that re-running is
    // always safe made it likelier, not less. GRANT and REVOKE are transactional
    // DDL in PostgreSQL, so this costs nothing.
    // An explicit budget: Prisma's 5 s default is one round trip per statement too
    // short once the set grew past twenty statements over a slow link — run from an
    // operator's machine on 2026-09-27 it timed out and rolled back (whole, so
    // harmlessly). CI and GitHub-hosted runs sit next to the database.
    await owner.$transaction(
      async (tx) => {
        for (const s of stmts) await tx.$executeRawUnsafe(s);
      },
      { maxWait: 10_000, timeout: 120_000 }
    );
    console.log(`role ${ROLE}: grants applied by ${me} on ${db} (${stmts.length} statements, one transaction)`);
  } finally {
    await owner.$disconnect();
  }
}

// The last alternative: the route rule's own words (gap 16, lib/route-region.ts).
const REFUSAL = /permission denied|append-only|must be owner|insufficient_privilege|never move to another region/i;

class Rollback extends Error {}

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

/**
 * Run one probe under a savepoint so a refused statement does not poison the
 * surrounding transaction, and the probe's own side effects (locks, SET LOCAL)
 * are undone either way.
 */
async function expectRefused(tx: Tx, label: string, fn: () => Promise<unknown>) {
  await tx.$executeRawUnsafe('SAVEPOINT probe');
  let refused: string | null = null;
  try {
    await fn();
  } catch (err) {
    refused = (err as Error).message;
  }
  await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT probe');
  if (refused === null) throw new Error(`${label}: was ALLOWED — the role is over-privileged`);
  if (!REFUSAL.test(refused)) {
    throw new Error(`${label}: failed for an unexpected reason: ${refused.slice(0, 200)}`);
  }
  console.log(`  ✓ refused: ${label}`);
}

async function verify() {
  const url = process.env.NMWC_APP_URL;
  if (!url) throw new Error('NMWC_APP_URL (the nmwc_app connection string) is not set');
  if (pointsAtProduction(url) && process.env.ALLOW_PRODUCTION !== '1') {
    throw new Error('Refusing to run against production without ALLOW_PRODUCTION=1');
  }
  const app = new PrismaClient({ datasourceUrl: assertNotProduction(url, process.argv.slice(2)) });
  let auditRowId = '';
  try {
    const [{ me }] = await app.$queryRawUnsafe<{ me: string }[]>(`SELECT current_user AS me`);
    if (me !== ROLE) throw new Error(`connected as ${me}, expected ${ROLE}`);
    console.log(`connected as ${me}`);

    // reads + the fast count the customers page uses
    const users = await app.user.count();
    await app.$queryRawUnsafe(`SELECT reltuples FROM pg_class WHERE relname = 'Customer'`);
    console.log(`  ✓ reads (users=${users}, pg_class visible)`);

    const actor = await app.user.findFirst({ select: { id: true }, orderBy: { createdAt: 'asc' } });
    if (!actor) throw new Error('no user rows to attribute a verification audit row to');

    // Everything below happens in one transaction that is rolled back: the
    // verification writes nothing permanent, and a refused TRUNCATE cannot sit
    // on the ACCESS EXCLUSIVE lock queue for longer than lock_timeout.
    try {
      await app.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '2000ms'`);
          // Gap 24: the runtime role may name the cause of its writes (and this probe's).
          await setChangeContext(tx, { actorId: null, source: src.verify('app-role') });
          console.log('  ✓ change context set');

          // the durable rate limiter's single-statement upsert
          const key = `verify:${ROLE}:${Date.now()}`;
          await tx.$executeRaw`INSERT INTO "RateLimit" ("key", "tokens", "lastRefill", "updatedAt") VALUES (${key}, 4, NOW(), NOW())
            ON CONFLICT ("key") DO UPDATE SET "tokens" = "RateLimit"."tokens" - 1, "updatedAt" = NOW()`;
          console.log('  ✓ rate-limit upsert');

          // advisory locks — the app uses transaction-scoped ones (lib/create-guards.ts)
          const lock = await tx.$queryRawUnsafe<{ ok: boolean }[]>(`SELECT pg_try_advisory_xact_lock(424242) AS ok`);
          if (!lock[0]?.ok) throw new Error('advisory lock not granted');
          console.log('  ✓ advisory xact lock');

          // audit: insert yes, change no
          const row = await tx.auditLog.create({
            data: { actorId: actor.id, action: 'UPDATE', entityType: 'System', entityId: 'app-role-verify', reason: `${ROLE} verification (rolled back)` },
          });
          auditRowId = row.id;
          console.log('  ✓ audit insert');
          await expectRefused(tx, 'audit UPDATE', () => tx.$executeRaw`UPDATE "AuditLog" SET "reason" = 'tampered' WHERE "id" = ${row.id}`);
          await expectRefused(tx, 'audit DELETE', () => tx.$executeRaw`DELETE FROM "AuditLog" WHERE "id" = ${row.id}`);
          await expectRefused(tx, 'audit DELETE with the maintenance GUC set', async () => {
            await tx.$executeRawUnsafe(`SET LOCAL nmwc.audit_maintenance = 'on'`);
            await tx.$executeRaw`DELETE FROM "AuditLog" WHERE "id" = ${row.id}`;
          });
          await expectRefused(tx, 'audit TRUNCATE', () => tx.$executeRawUnsafe(`TRUNCATE "AuditLog"`));
          // The three probes above all match a real row, so the append-only
          // TRIGGER refuses them — and would refuse them just as loudly with the
          // ledger REVOKEs missing entirely. They prove layer 1 and say nothing
          // about layer 2, which is the half B4 is actually about and the half a
          // half-applied grant leaves off.
          //
          // A zero-row statement never reaches a row trigger, so only the ACL can
          // refuse these.
          await expectRefused(tx, 'audit UPDATE by ACL (zero rows, trigger cannot fire)', () =>
            tx.$executeRawUnsafe(`UPDATE "AuditLog" SET "reason" = "reason" WHERE false`)
          );
          await expectRefused(tx, 'audit DELETE by ACL (zero rows, trigger cannot fire)', () =>
            tx.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE false`)
          );
          await expectRefused(tx, 'EditApproval UPDATE by ACL (zero rows)', () =>
            tx.$executeRawUnsafe(`UPDATE "EditApproval" SET "reason" = "reason" WHERE false`)
          );
          // Not a ledger, but the same class of promise: the role must not be able
          // to empty the customer master row by row. TRUNCATE being refused reads
          // like bulk destruction is prevented; DELETE is what would do it.
          await expectRefused(tx, 'Customer DELETE by ACL (the 20,000-row path)', () =>
            tx.$executeRawUnsafe(`DELETE FROM "Customer" WHERE false`)
          );
          await expectRefused(tx, 'EditApproval DELETE', () => tx.$executeRawUnsafe(`DELETE FROM "EditApproval" WHERE false`));
          await expectRefused(tx, 'CustomerEdit DELETE (cascade path into the ledger)', () =>
            tx.$executeRawUnsafe(`DELETE FROM "CustomerEdit" WHERE false`)
          );
          // Item 9: the role can write run history and the retention sweep can
          // prune it. This runs after `grant`, so it proves the grant covers
          // CronRun (DELETABLE included); it does not test the default privileges
          // on their own — `status` shows whether a table added since the last
          // grant is missing DELETE.
          await tx.$executeRaw`INSERT INTO "CronRun" ("id", "key", "at", "ok", "durationMs") VALUES (${`verify-${Date.now()}`}, 'verify', NOW(), true, 0)`;
          await tx.$executeRawUnsafe(`DELETE FROM "CronRun" WHERE "key" = 'verify'`);
          console.log('  ✓ CronRun insert + delete (run history, pruned by the retention sweep)');
          // The account-master import replaces a manager's regions with `set`,
          // which deletes join rows.
          await tx.$executeRawUnsafe(`DELETE FROM "_ManagerRegions" WHERE false`);
          console.log('  ✓ _ManagerRegions delete (a manager\'s regions re-set by the account import)');
          // The morning job replaces RoutePro's plan; the shops go by the cascade, never by the role.
          if ((await deletablePresent(app)).includes('RoutePlan')) {
            await tx.$executeRawUnsafe(`DELETE FROM "RoutePlan" WHERE false`);
            console.log('  ✓ RoutePlan delete (the plan replaced by the morning job)');
            await expectRefused(tx, 'BranchPlan DELETE by ACL', () =>
              tx.$executeRawUnsafe(`DELETE FROM "BranchPlan" WHERE false`)
            );
          }
          // And a table the runtime has no business deleting from: the blanket
          // DELETE an earlier grant left behind must be gone.
          await expectRefused(tx, 'Branch DELETE by ACL', () => tx.$executeRawUnsafe(`DELETE FROM "Branch" WHERE false`));

          // Gap 6: the dated history. The role reads it and never writes it — not
          // even a zero-row statement passes the ACL — and its sequences are out
          // of reach. Then the capture itself: a branch this probe creates and
          // changes (all rolled back) is recorded by the database, under the
          // context set above and the role's own login.
          const history = await historyTablesPresent(app);
          if (history.length === 0) {
            console.log('  - history tables not migrated yet: probes skipped');
          } else {
            for (const t of history) {
              await expectRefused(tx, `${t} INSERT by ACL`, () =>
                tx.$executeRawUnsafe(`INSERT INTO "${t}" SELECT * FROM "${t}" WHERE false`)
              );
              await expectRefused(tx, `${t} UPDATE by ACL (zero rows)`, () =>
                tx.$executeRawUnsafe(`UPDATE "${t}" SET "source" = "source" WHERE false`)
              );
              await expectRefused(tx, `${t} DELETE by ACL (zero rows)`, () =>
                tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE false`)
              );
            }
            // A definer-rights capture function attached to a table of the role's own
            // would write the history with the owner's rights.
            await expectRefused(tx, 'attaching a history capture function to a table of its own', async () => {
              await tx.$executeRawUnsafe(`CREATE TEMP TABLE verify_history_probe (x int) ON COMMIT DROP`);
              await tx.$executeRawUnsafe(
                `CREATE TRIGGER verify_history_probe AFTER INSERT ON verify_history_probe FOR EACH ROW EXECUTE FUNCTION nmwc_history_branch()`
              );
            });
            await expectRefused(tx, 'history sequence setval (would make every capture collide)', () =>
              tx.$queryRawUnsafe(`SELECT setval('"BranchHistory_id_seq"', 1)::text AS v`)
            );
            const sfx = `vr${Date.now().toString(36)}`;
            await tx.$executeRawUnsafe(
              `INSERT INTO "Region" ("id","name","code","updatedAt") VALUES ('${sfx}-g','Verify ${sfx}','V${sfx}',now())`
            );
            await tx.$executeRawUnsafe(
              `INSERT INTO "Route" ("id","name","code","regionId","updatedAt") VALUES ('${sfx}-r','Verify route','V${sfx}','${sfx}-g',now())`
            );
            await tx.$executeRawUnsafe(
              `INSERT INTO "Customer" ("id","nmwcCode","legalName","updatedAt") VALUES ('${sfx}-c','V${sfx}','Verify customer',now())`
            );
            await tx.$executeRawUnsafe(
              `INSERT INTO "Branch" ("id","branchCode","branchName","customerId","routeId","regionId","address","updatedAt")
               VALUES ('${sfx}-b','V${sfx}-01','Verify shop','${sfx}-c','${sfx}-r','${sfx}-g','Verify probe address',now())`
            );
            await tx.$executeRawUnsafe(`UPDATE "Branch" SET "dayOfVisit" = 'SUN' WHERE "id" = '${sfx}-b'`);
            // A score-only change is no change of a watched column: nothing more.
            await tx.$executeRawUnsafe(`UPDATE "Branch" SET "completenessScore" = 7 WHERE "id" = '${sfx}-b'`);
            const rows = await tx.$queryRawUnsafe<{ kind: string; source: string; db_user: string; fields: string }[]>(
              `SELECT "changeKind"::text AS kind, "source", "dbUser" AS db_user, array_to_string("changedFields", ',') AS fields
                 FROM "BranchHistory" WHERE "branchId" = '${sfx}-b' ORDER BY "id"`
            );
            const want = [
              { kind: 'CREATE', source: 'verify:app-role', db_user: ROLE, fields: '' },
              { kind: 'UPDATE', source: 'verify:app-role', db_user: ROLE, fields: 'dayOfVisit' },
            ];
            if (JSON.stringify(rows) !== JSON.stringify(want)) {
              throw new Error(`history capture: expected ${JSON.stringify(want)}, got ${JSON.stringify(rows)}`);
            }
            // A new route's holder chain starts with it: held by nobody until a
            // salesman takes it (so a shop moved onto it first keeps its stretch).
            const holders = await tx.$queryRawUnsafe<{ kind: string; owner: string | null; source: string; db_user: string }[]>(
              `SELECT "changeKind"::text AS kind, "ownerId" AS owner, "source", "dbUser" AS db_user
                 FROM "RouteOwnerHistory" WHERE "routeId" = '${sfx}-r' ORDER BY "id"`
            );
            const wantHolders = [{ kind: 'CREATE', owner: null, source: 'verify:app-role', db_user: ROLE }];
            if (JSON.stringify(holders) !== JSON.stringify(wantHolders)) {
              throw new Error(`route holder chain: expected ${JSON.stringify(wantHolders)}, got ${JSON.stringify(holders)}`);
            }
            console.log(`  ✓ history: ${history.length} tables read-only; a branch's create and visit-day change recorded by the database, once each; a new route held by nobody from its creation`);
          }

          // Lossless paths (gaps 12, 14 and 19): the ledgers the application
          // writes take an insert and refuse every change, and a request once sent
          // keeps what it asked for. All rolled back with the rest.
          const ledgers = await appendOnlyTablesPresent(app);
          if (ledgers.length === 0) {
            console.log('  - insert-only ledgers not migrated yet: probes skipped');
          } else {
            for (const t of ledgers) {
              await expectRefused(tx, `${t} UPDATE by ACL (zero rows)`, () =>
                tx.$executeRawUnsafe(`UPDATE "${t}" SET "id" = "id" WHERE false`)
              );
              await expectRefused(tx, `${t} DELETE by ACL (zero rows)`, () =>
                tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE false`)
              );
            }
            const editId = `verify-edit-${Date.now()}`;
            await tx.$executeRaw`INSERT INTO "CustomerEdit" ("id","target","state","submittedById","submittedAt","fieldChanges","attachmentChanges","process","updatedAt")
              VALUES (${editId}, 'CUSTOMER', 'SUBMITTED', ${actor.id}, now(), '[]', '[]', 'CREATE', now())`;
            if (ledgers.includes('EditRevision')) {
              await tx.$executeRaw`INSERT INTO "EditRevision" ("editId","cycle","process","submittedAt","submittedById","payload","payloadSha256")
                VALUES (${editId}, 1, 'CREATE', now(), ${actor.id}, '{}', 'verify')`;
            }
            await expectRefused(tx, 'a sent request: rewriting what it asked for', () =>
              tx.$executeRaw`UPDATE "CustomerEdit" SET "fieldChanges" = '[{"field":"customer.notes"}]' WHERE "id" = ${editId}`
            );
            await tx.$executeRaw`UPDATE "CustomerEdit" SET "state" = 'REJECTED', "reviewedById" = ${actor.id}, "reviewedAt" = now() WHERE "id" = ${editId}`;
            // ... but only forward: a decided request is never reopened (or the
            // freeze could be stepped around by reopening, rewriting, closing).
            await expectRefused(tx, 'a decided request: reopening it', () =>
              tx.$executeRaw`UPDATE "CustomerEdit" SET "state" = 'SUBMITTED' WHERE "id" = ${editId}`
            );
            console.log(`  ✓ insert-only ledgers (${ledgers.join(', ')}): insert yes, change no; a sent request keeps what it asked for and still moves state`);

            // Part C (gaps 21 and 23): the sweep's day summary and a failed sign-in
            // are plain inserts; a session cut-off is written by the database,
            // once, under the context set above; the id sequences cannot be set.
            if (ledgers.includes('JobRunDay')) {
              await tx.$executeRaw`INSERT INTO "JobRunDay" ("key","day","runs","failures","firstAt","lastAt","maxDurationMs","sources")
                VALUES ('verify', DATE '2000-01-01', 1, 0, now(), now(), 0, '{}') ON CONFLICT ("key","day") DO NOTHING`;
              await expectRefused(tx, 'JobRunDay sequence setval', () =>
                tx.$queryRawUnsafe(`SELECT setval('"JobRunDay_id_seq"', 1)::text AS v`)
              );
            }
            if (ledgers.includes('AuthEvent')) {
              await tx.$executeRaw`INSERT INTO "AuthEvent" ("kind","usernameHmac","keyId","reason") VALUES ('LOGIN_FAIL_UNKNOWN', 'verify', 'verify', 'not_found')`;
              await tx.$executeRaw`UPDATE "User" SET "sessionsRevokedAt" = now() WHERE "id" = ${actor.id}`;
              const revokes = await tx.$queryRaw<{ source: string | null; reason: string | null; db_user: string | null }[]>`
                SELECT "source", "reason", "dbUser" AS db_user FROM "AuthEvent" WHERE "kind" = 'SESSION_REVOKE' AND "userId" = ${actor.id} AND "txId" = txid_current()`;
              if (revokes.length !== 1 || revokes[0]!.source !== 'verify:app-role' || revokes[0]!.db_user !== ROLE) {
                throw new Error(`session cut-off capture: expected one SESSION_REVOKE under verify:app-role, got ${JSON.stringify(revokes)}`);
              }
              await expectRefused(tx, 'AuthEvent sequence setval', () =>
                tx.$queryRawUnsafe(`SELECT setval('"AuthEvent_id_seq"', 1)::text AS v`)
              );
              console.log('  ✓ part C: a job-day summary and a failed sign-in insert; a session cut-off recorded by the database, once');
            }
          }
          // The daily Temix import (20261114100000_temix_daily_tables): its ledgers
          // take no UPDATE or DELETE and their id sequences cannot be set; its
          // files and rows are never deleted. By ACL, on zero rows, so the trigger
          // cannot be what refuses. `grant` takes these back after its blanket GRANT.
          const temixLedgers = await temixLedgersPresent(app);
          if (temixLedgers.length === 0) {
            console.log('  - daily Temix tables not migrated yet: probes skipped');
          } else {
            for (const t of temixLedgers) {
              await expectRefused(tx, `${t} UPDATE by ACL (zero rows)`, () =>
                tx.$executeRawUnsafe(`UPDATE "${t}" SET "id" = "id" WHERE false`)
              );
              await expectRefused(tx, `${t} DELETE by ACL (zero rows)`, () =>
                tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE false`)
              );
              await expectRefused(tx, `${t} sequence setval`, () =>
                tx.$queryRawUnsafe(`SELECT setval('"${t}_id_seq"', 1)::text AS v`)
              );
            }
            for (const t of TEMIX_DAILY_STAGING) {
              await expectRefused(tx, `${t} DELETE by ACL (zero rows)`, () =>
                tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE false`)
              );
            }
            console.log(`  ✓ daily Temix ledgers (${temixLedgers.join(', ')}): change no, sequences not settable; files and rows never deleted`);
          }
          // Gap 16: a route never changes region, for this role as for any other.
          const routeRule = await app.$queryRawUnsafe<{ n: number }[]>(
            `SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'route_region_fixed' AND NOT tgisinternal`
          );
          if ((routeRule[0]?.n ?? 0) > 0) {
            const rsfx = `vrr${Date.now().toString(36)}`;
            await tx.$executeRawUnsafe(
              `INSERT INTO "Region" ("id","name","code","updatedAt") VALUES ('${rsfx}-a','Verify A ${rsfx}','VA${rsfx}',now()), ('${rsfx}-b','Verify B ${rsfx}','VB${rsfx}',now())`
            );
            await tx.$executeRawUnsafe(
              `INSERT INTO "Route" ("id","name","code","regionId","updatedAt") VALUES ('${rsfx}-r','Verify route','VR${rsfx}','${rsfx}-a',now())`
            );
            await expectRefused(tx, 'moving a route to another region (gap 16)', () =>
              tx.$executeRawUnsafe(`UPDATE "Route" SET "regionId" = '${rsfx}-b' WHERE "id" = '${rsfx}-r'`)
            );
          }
          await expectRefused(tx, 'DDL (ALTER TABLE)', () => tx.$executeRawUnsafe(`ALTER TABLE "RateLimit" ADD COLUMN "x" INTEGER`));
          await expectRefused(tx, 'read _prisma_migrations', () => tx.$queryRawUnsafe(`SELECT count(*) FROM "_prisma_migrations"`));
          throw new Rollback();
        },
        { maxWait: 10_000, timeout: 60_000 }
      );
    } catch (err) {
      if (!(err instanceof Rollback)) throw err;
    }
    const leftover = auditRowId ? await app.auditLog.findUnique({ where: { id: auditRowId } }) : null;
    if (leftover) throw new Error('verification audit row survived the rollback');
    console.log('  ✓ rolled back — no rows left behind');
    console.log(`role ${ROLE}: verified`);
  } finally {
    await app.$disconnect();
  }
}

const cmd = process.argv[2];
const run = { create, grant, verify, status }[cmd as 'create' | 'grant' | 'verify' | 'status'];
if (!run) {
  console.error('usage: app-role.ts create|grant|verify|status');
  process.exit(2);
}
run().catch((err) => {
  console.error(`app-role ${cmd} failed:`, (err as Error).message);
  process.exit(1);
});
