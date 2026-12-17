import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';

/**
 * DG-06/07 — a test for the lint rule, because the build fails OPEN on a broken one.
 *
 * eslint.config.mjs bans direct `<client>.auditLog.create | createMany |
 * createManyAndReturn | upsert` outside lib/audit.ts, so every AuditLog row goes
 * through writeAudit() and carries `ip` and `userAgent`.
 *
 * Under `next lint` (Next 15), a selector that stopped parsing made ESLint throw
 * mid-lint, Next's runLintCheck caught it, logged a single `ESLint: ...` line and
 * let `next build` continue UNLINTED. Since Next 16 the build runs the ESLint CLI
 * itself (`npm run lint`), which exits non-zero on such a crash — but a rule that
 * is deleted, downgraded or re-scoped still lints green, so nothing turns red.
 * This test is what turns red instead. It lints snippets against the real
 * eslint.config.mjs, so it fails if the rule is deleted, downgraded to 'warn',
 * re-scoped away from services/, or given a selector that no longer matches the
 * shapes below. It also pins the OTHER edge of the scope: scripts/ is outside the
 * rule on purpose, and a later widening that drags operator tooling in fails here
 * rather than at a production deploy.
 *
 * It cannot see build wiring. That services/ is linted at all is package.json's
 * `lint` script (`eslint app components lib services scripts`), pinned by
 * tests/unit/csp.test.ts; `npm run lint` must report no warnings or errors.
 */

const RULE = 'no-restricted-syntax';

// Constructing ESLint loads the whole flat config (FlatCompat +
// next/core-web-vitals + next/typescript) and takes about a second, so build it
// once for the file and give each case a generous timeout.
const eslint = new ESLint({ cwd: process.cwd() });
const TIMEOUT = 30_000;

// The file paths below are virtual — ESLint uses them only to decide which config
// objects apply, and never reads them from disk.
async function guardHits(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath, warnIgnored: false });
  return (result?.messages ?? []).filter((m) => m.ruleId === RULE);
}

describe('DG-06: AuditLog rows must be written through writeAudit()', () => {
  it(
    'flags every banned write shape, at error severity',
    async () => {
      const banned: Array<[string, string]> = [
        [
          'plain create',
          'export async function f(prisma: any) { await prisma.auditLog.create({ data: {} }); }',
        ],
        [
          'transaction client',
          'export async function f(tx: any) { await tx.auditLog.create({ data: {} }); }',
        ],
        [
          'createMany',
          'export async function f(prisma: any) { await prisma.auditLog.createMany({ data: [] }); }',
        ],
        [
          'createManyAndReturn',
          'export async function f(p: any) { await p.auditLog.createManyAndReturn({ data: [] }); }',
        ],
        [
          'upsert',
          'export async function f(tx: any) { await tx.auditLog.upsert({ where: {}, create: {}, update: {} }); }',
        ],
        // The shape a grep for "auditLog.create" cannot see. Prettier wraps long
        // chains like this, and four of the five wrapped sites in this repo are
        // the EXPORT audit rows.
        [
          'Prettier-wrapped chain with a swallowed rejection',
          'export async function f(prisma: any) {\n  await prisma.auditLog\n    .create({ data: {} })\n    .catch(() => undefined);\n}',
        ],
      ];

      for (const [label, code] of banned) {
        const hits = await guardHits('services/__audit-guard-fixture.ts', code);
        expect(hits.length, `${label} should be flagged once`).toBe(1);
        // 2 = error. A 'warn' guard does not guard: warnings can never fail
        // `next build` — runLintCheck defaults maxWarnings to -1 and the build
        // passes no override.
        expect(hits[0]?.severity, `${label} must be an error, not a warning`).toBe(2);
      }
    },
    TIMEOUT
  );

  it(
    'covers every directory the writes actually live in',
    async () => {
      const code = 'export async function f(tx: any) { await tx.auditLog.create({ data: {} }); }';
      for (const dir of ['app', 'components', 'lib', 'services']) {
        const hits = await guardHits(`${dir}/__audit-guard-fixture.ts`, code);
        expect(hits.length, `${dir}/ must be in the rule's files list`).toBe(1);
      }
    },
    TIMEOUT
  );

  it(
    'leaves the legitimate raw writers alone',
    async () => {
      const code = 'export async function f(tx: any) { await tx.auditLog.create({ data: {} }); }';
      // writeAudit() itself.
      expect(await guardHits('lib/audit.ts', code)).toHaveLength(0);
      // tests/ is deliberately outside the rule's files, and outside the lint script's dirs:
      // audit-immutability writes raw rows on purpose, and a lint error in a test
      // must never fail a production deploy. Same for the development seeds.
      expect(await guardHits('tests/integration/audit-immutability.test.ts', code)).toHaveLength(0);
      expect(await guardHits('prisma/seed-muscat-pilot.ts', code)).toHaveLength(0);
    },
    TIMEOUT
  );

  it(
    'stops at the request-serving tree — operator scripts are out of scope',
    async () => {
      // Not an oversight, and not a backlog item. An operator CLI runs outside any
      // request, so there are no headers to read and `ip`/`userAgent` are null
      // whichever writer fills them — converting these would change no stored row.
      // It would also couple maintenance tooling to the request runtime: lib/audit.ts
      // imports `next/headers` and constructs the pooled @/lib/db client on import,
      // while every script here deliberately builds its own PrismaClient on
      // DIRECT_URL, because maintenance runs as the owner and not as nmwc_app.
      //
      // These really do write the ledger. The blank device and network on their
      // rows is a documented class, not missing data — RECORDS-OF-PROCESSING.md §A6.
      const code = 'export async function f(tx: any) { await tx.auditLog.create({ data: {} }); }';
      // The synthetic-data wipe, its clean-up and the branch flatten wrote the ledger
      // too, until the owner deleted them on 2026-10-11 (data audit 2026-10-10, gap 3).
      const OPERATOR_WRITERS = [
        'scripts/bulk-reset-credentials.ts',
        'scripts/golive/bootstrap-accounts.ts',
        // The Temix requeue: a STARTING row before the first chunk and a COMPLETED
        // row after the last, recording that a few thousand customers changed sync
        // state, which run did it, and — if the COMPLETED row is missing — that the
        // run was interrupted and the set is partial.
        'scripts/ops/requeue-untracked.ts',
        // The credit-limit zeroing: same two-row shape, recording Finance's zero
        // being written as a zero rather than left as a blank.
        'scripts/ops/zero-credit-limits.ts',
        'scripts/ops/apply-quarantined-visit-days.ts',
        // The CR-norm recompute (item 16): same two-row shape, recording how many
        // stored normalized CRs were recomputed — counts only, never a CR value.
        'scripts/ops/recompute-cr-norm.ts',
        // The completeness rescore (auditor recheck F21): same two-row shape,
        // recording how many stored scores were rewritten — counts only.
        'scripts/ops/rescore-completeness.ts',
        // The visit-day sheet load: same two-row shape, plus one Branch row per day
        // written that carries the run id, so a run is reversible from the ledger.
        'scripts/ops/visitdays-from-sheets.ts',
        // The least-privilege role probe: its insert proves the app role may INSERT
        // but not UPDATE/DELETE the ledger, and the transaction is rolled back. Not
        // an audit record at all.
        'scripts/ops/app-role.ts',
        // Owner decision 7: customers whose status already contradicted their
        // shops, moved on the owner's word, one CLOSE / REACTIVATE row each, in
        // that customer's own transaction (no STARTING / COMPLETED pair needed).
        'scripts/ops/customer-status-drift.ts',
        // The document-expiry worker (switched off, deployed nowhere, not approved):
        // one PHOTO_VIEW row per stored picture it fetches, written before the fetch,
        // source script:document-expiry:<run id>. It may not import lib/audit, which
        // opens the app's database (docs/DOCUMENT-EXPIRY-WORKER.md). Unlike the
        // scripts above it is not run by hand and refuses the owner login: it builds
        // its own client on a non-owner role (tests/unit/scripts-production-guard).
        'scripts/document-expiry/worker.ts',
      ];
      for (const f of OPERATOR_WRITERS) {
        expect(await guardHits(f, code), `${f} must stay outside the rule`).toHaveLength(0);
      }
    },
    TIMEOUT
  );

  it(
    'knows about every operator script that writes the ledger',
    async () => {
      // The list above used to end with "listing them here means a seventh cannot
      // appear without someone reading this". It did not: the loop only asserts
      // that each NAMED file is outside the rule, so a new script writing AuditLog
      // was simply absent and nothing went red. scripts/ops/zero-credit-limits.ts
      // was added on 2026-09-23 and the suite stayed green — the guard failed OPEN,
      // which is the exact defect class the file header is about.
      //
      // So derive the truth instead of asserting a memory of it: walk scripts/ for
      // anything that writes the ledger directly and compare. A new operator writer
      // now fails HERE, where the reasoning and the compliance reference live,
      // rather than being discovered in RECORDS-OF-PROCESSING.md months later.
      const { readdirSync, readFileSync, statSync } = await import('node:fs');
      const { join } = await import('node:path');
      const walk = (dir: string): string[] =>
        readdirSync(dir).flatMap((e) => {
          const p = join(dir, e);
          if (statSync(p).isDirectory()) return walk(p);
          return /\.(ts|mts|cts)$/.test(e) ? [p.replace(/\\/g, '/')] : [];
        });

      const WRITE = /\.auditLog\s*\.\s*(create|createMany|createManyAndReturn|upsert)\b/;
      const found = walk('scripts')
        .filter((f) => {
          // Strip comments first: several of these files DISCUSS auditLog.create in
          // prose explaining why they are exempt, and a naive match would list a
          // script that never writes a row. The trap CLAUDE.md names.
          const src = readFileSync(f, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, '');
          return WRITE.test(src);
        })
        .sort();

      const listed = [
        'scripts/bulk-reset-credentials.ts',
        'scripts/golive/bootstrap-accounts.ts',
        'scripts/ops/requeue-untracked.ts',
        'scripts/ops/zero-credit-limits.ts',
        'scripts/ops/apply-quarantined-visit-days.ts',
        'scripts/ops/recompute-cr-norm.ts',
        'scripts/ops/rescore-completeness.ts',
        'scripts/ops/visitdays-from-sheets.ts',
        'scripts/ops/app-role.ts',
        'scripts/ops/customer-status-drift.ts',
        'scripts/document-expiry/worker.ts',
      ].sort();

      expect(
        found,
        'a script under scripts/ writes AuditLog directly and is not accounted for above.\n' +
          'Add it to OPERATOR_WRITERS and to this list, and update\n' +
          'docs/compliance/RECORDS-OF-PROCESSING.md §A6 with the new count.'
      ).toEqual(listed);
    },
    TIMEOUT
  );

  it(
    'does not fire on reads or on the sanctioned helper',
    async () => {
      expect(
        await guardHits(
          'services/__audit-guard-fixture.ts',
          'export async function f(p: any) { return p.auditLog.findMany({}); }'
        )
      ).toHaveLength(0);
      expect(
        await guardHits(
          'services/__audit-guard-fixture.ts',
          "import { writeAudit } from '@/lib/audit';\nexport async function f(tx: any, env: any) {\n  await writeAudit(tx, env, { action: 'CREATE', entityType: 'Customer', entityId: 'x' });\n}"
        )
      ).toHaveLength(0);
    },
    TIMEOUT
  );
});
