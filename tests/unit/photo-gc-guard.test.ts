// @vitest-environment node
/**
 * Ways the nightly photo clean-up could lose a protection with every one of its own
 * tests still green (it deletes files for good, owner decision 2026-12-19):
 *
 *  - The schema gains a column that can name a photo. lib/photo-gc.ts slotsHolding
 *    lists the columns it reads by hand; a photo shown only in a column it does not
 *    know would be deleted while somebody still sees it. So every such column of
 *    prisma/schema.prisma must be read there, or be listed in NOT_SLOTS below with
 *    the reason it shows nobody a removed photo.
 *  - Its database suite is skipped. tests/integration/photo-gc.test.ts runs only with
 *    RUN_PHOTO_GC=1, and a skipped suite is green. So is the one for the pages of a
 *    renewed paper that was sent back, and the two suites that hold what the audit page
 *    still says of a deleted photo to Postgres: they waited for RUN_AUDIT_SCOPE, which
 *    CI never set until 2026-12-19.
 *  - Nothing runs it any more. Its one line in vercel.json is the whole "every night".
 *  - Something else deletes the bucket's files: a rule on the bucket looks at no row
 *    and takes no lock.
 *  - The texts promise more than it does. What they say is what the owner acts on.
 *
 * The limit of the first: a column is found by its foreign key to Attachment or by its name
 * (PHOTO_NAME). A photo id kept inside a JSON column with another name is not seen.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import type { Prisma } from '@prisma/client';
import { slotsHolding } from '@/lib/photo-gc';
import { stripComments } from '../support/strip-comments';

/** Why a new-customer request's draft is no slot: a removed photo is lost to it already. */
const DRAFT = 'what was on the request; a removed photo cannot be shown, sent or approved from it, and the owner’s 30 days are for every removed photo (2026-12-19)';

/** Columns that name a photo and show it to nobody once it is removed: `Model.column` → why. */
const NOT_SLOTS: Record<string, string> = {
  'EditCustomerDraft.crPhotoAttachmentId': DRAFT,
  'EditBranchDraft.shopPhotoAttachmentId': DRAFT,
  'EditBranchDraft.signboardPhotoAttachmentId': DRAFT,
  'EditBranchDraft.extraPhotoAttachmentIds': DRAFT,
  'CustomerEdit.attachmentChanges':
    'a record of what was sent, the pages of a renewed credit paper included; no approval can put a removed photo back (lib/photo-attach.ts, lib/renewed-papers-apply.ts)',
  'CustomerHistory.crPhotoId': 'dated history: what was shown then',
  'BranchHistory.shopPhotoId': 'dated history: what was shown then',
  'BranchHistory.signboardPhotoId': 'dated history: what was shown then',
  'AttachmentHistory.attachmentId': 'the photo’s own history, which outlives it on purpose',
};

const PHOTO_NAME = /photo|attachment|signboard|evidence|document|picture|image|scan/i;

/** Every `Model.column` of a Prisma schema that can name a photo. */
function photoColumns(schema: string): string[] {
  const found = new Set<string>();
  for (const [, model, body] of schema.replace(/\r\n/g, '\n').matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) {
    for (const line of body!.split('\n').map((l) => l.replace(/\/\/.*$/, '').trim())) {
      const key = /^\w+\s+Attachment\??\s.*\bfields:\s*\[([^\]]+)\]/.exec(line)?.[1];
      for (const column of key?.split(',') ?? []) found.add(`${model}.${column.trim()}`);
      const scalar = /^(\w+)\s+(?:String|Json)(?:\?|\[\])?(?:\s|$)/.exec(line)?.[1];
      if (scalar && PHOTO_NAME.test(scalar)) found.add(`${model}.${scalar}`);
    }
  }
  return [...found].sort();
}

/** The columns slotsHolding really compares with a photo's id, read from the statement it sends. */
async function columnsRead(): Promise<string[]> {
  let sql = '';
  const tx = {
    $queryRaw: async (q: Prisma.Sql) => {
      sql = q.sql;
      return [];
    },
  };
  await slotsHolding(tx as unknown as Parameters<typeof slotsHolding>[0], 'att1');
  return sql
    .split('UNION ALL')
    .flatMap((arm) => {
      const [, table, alias] = /FROM "(\w+)" (\w+)/.exec(arm)!;
      return [...arm.matchAll(new RegExp(`\\b${alias}\\."(\\w+)"\\s*(?:=\\s*\\?|@>)`, 'g'))].map((m) => `${table}.${m[1]}`);
    })
    .sort();
}

describe('every column that can name a photo is looked at before a photo is deleted', () => {
  const columns = photoColumns(readFileSync('prisma/schema.prisma', 'utf8'));

  it('slotsHolding reads each one, or it is listed above with the reason it is not a slot', async () => {
    const slots = columns.filter((c) => !(c in NOT_SLOTS));
    expect(slots.length).toBeGreaterThan(0);
    expect(await columnsRead()).toEqual(slots);
  });

  it('the list above names no column that is gone', () => {
    for (const c of Object.keys(NOT_SLOTS)) expect(columns, c).toContain(c);
  });

  it('the check can fail: a new foreign key to a photo, whatever its name, and a new photo id in plain text', () => {
    const later = `model Paper {
  id        String      @id
  frontId   String?     @unique
  front     Attachment? @relation("PaperFront", fields: [frontId], references: [id])
  // oldPhotoId String? (a comment is not a column)
  backPhotoIds String[]
  pages     Attachment[] @relation("PaperPages")
  imageNote Int
}
`;
    expect(photoColumns(later)).toEqual(['Paper.backPhotoIds', 'Paper.frontId']);
  });
});

describe('its database suites run in CI', () => {
  type Step = { run?: string; env?: Record<string, string>; if?: unknown; 'continue-on-error'?: unknown };

  it.each([
    ['RUN_PHOTO_GC', 'photo-gc'],
    ['RUN_RENEWED_PAPERS', 'renewed-papers-30-days'],
    ['RUN_AUDIT_SCOPE', 'audit-customer-filter'],
    ['RUN_AUDIT_SCOPE', 'audit-manager-scope'],
  ])('%s is on for the step that runs tests/integration, in the db-tests job: %s', (flag, suite) => {
    expect(readFileSync(`tests/integration/${suite}.test.ts`, 'utf8')).toContain(`process.env.${flag} === '1'`);
    const ci = load(readFileSync('.github/workflows/ci.yml', 'utf8')) as { jobs: Record<string, { if?: unknown; steps: Step[] }> };
    const job = ci.jobs['db-tests']!;
    expect(job.if).toBeUndefined();
    const step = job.steps.find((s) => /^npx vitest run tests\/integration$/m.test(String(s.run ?? '').trim()));
    expect(step, 'the step that runs the database suites').toBeDefined();
    expect(step!.env?.[flag]).toBe('1');
    expect(step!.if).toBeUndefined();
    expect(step!['continue-on-error']).toBeUndefined();
  });
});

describe('it runs every night', () => {
  it('vercel.json calls it once a day, at 03:00 UTC', () => {
    const { crons } = JSON.parse(readFileSync('vercel.json', 'utf8')) as { crons: Array<{ path: string; schedule: string }> };
    expect(crons.filter((c) => c.path.includes('photo-gc'))).toEqual([{ path: '/api/cron/photo-gc', schedule: '0 3 * * *' }]);
    // The address it calls is there.
    expect(readFileSync('app/api/cron/photo-gc/route.ts', 'utf8')).toMatch(/export (?:async function|const) GET\b/);
  });
});

describe('no script sets a rule on the photo bucket', () => {
  // scripts/r2-setup-lifecycle.ts did until 2026-12-19, and advised a rule by tag when
  // it could not. R2 has no tags, so such a rule could delete every photo and seal.
  it('only the backups’ script sends bucket rules; the old set-up script sends nothing', () => {
    const scripts = readdirSync('scripts', { recursive: true, encoding: 'utf8' })
      .map((f) => `scripts/${f.replaceAll('\\', '/')}`)
      .filter((f) => /\.[cm]?[jt]s$/.test(f));
    const code = (f: string) => stripComments(readFileSync(f, 'utf8'), f);
    expect(scripts.filter((f) => /\bPutBucket\w+Command\b/.test(code(f)))).toEqual(['scripts/ops/r2-backups-lifecycle.ts']);
    expect(code('scripts/ops/r2-backups-lifecycle.ts')).toMatch(/BUCKET = process\.env\.BACKUP_R2_BUCKET/);
    expect(code('scripts/r2-setup-lifecycle.ts')).not.toMatch(/@aws-sdk|\bfetch\b|\bimport\b/);
  });
});

describe('the texts claim no more than the job does', () => {
  // Every one of these was written with this change and was not so (independent check,
  // 2026-12-19): until 2026-09-14 rows were dropped while their files stayed, a photo
  // removed in the last 30 days is not due, and R2 has no versioning to turn on. The
  // first three were so until the row was put before the file, the same day.
  const UNTRUE = [
    /(?:object|file) first, (?:and )?(?:the )?row second/i,
    /with the file already gone/,
    /file went on the first night/,
    /every row was kept/,
    /since go-live is due/,
    /backlog since go-live/,
    /nothing (?:was|had) ever (?:been )?deleted/,
    /tags, so nothing was deleted/,
    /an upload nobody attached/,
    /token to remove the warnings/,
    /Turn Object Versioning on/,
    /at its first step/,
  ];
  it.each([
    'app/api/cron/photo-gc/route.ts',
    'next.config.ts',
    'scripts/ops/r2-photos-versioning.ts',
    'CHANGELOG.md',
    'AUDITOR-BRIEF.md',
    'docs/OPERATIONS.md',
    'docs/compliance/DATA-RETENTION-SCHEDULE.md',
    'docs/handover/04-PENDING-WORK.md',
  ])('%s', (file) => {
    const words = readFileSync(file, 'utf8').replace(/\s+(?:\*|\/\/)?\s*/g, ' ');
    expect(UNTRUE.filter((claim) => claim.test(words)).map(String)).toEqual([]);
  });
});
