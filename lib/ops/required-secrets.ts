/**
 * Every GitHub Actions secret and variable this repository's workflows read,
 * declared once.
 *
 * DO-16 — why this exists. `scripts/print-required-secrets.ts` was written on
 * 2026-05-10, the runbook and OPERATIONS.md both point the owner at it as "the
 * checklist", and it had not been touched since: it named seven secrets and the
 * workflows had grown to sixteen names. The one it omitted that mattered was
 * `BACKUP_AGE_RECIPIENTS`. An owner who followed the checklist and skipped the
 * age key got a nightly job that uploaded a plaintext gzip of the entire customer
 * master, plus every employee's bcrypt password hash, to R2 — printing a warning
 * inside a green Actions run, and repeating every night.
 *
 * A hand-maintained checklist drifts silently because nothing compares it to
 * anything. `tests/unit/required-secrets.test.ts` now does: it reads the workflow
 * files, extracts every `secrets.X` and `vars.X`, and fails when this list and
 * the workflows disagree in either direction. Same shape as
 * `lib/compliance/pii-classification.ts`, for the same reason.
 *
 * Pure data. No imports, no runtime consumer, no values — only names.
 */

export type RequiredSecret = {
  /** The name as the workflows reference it. */
  name: string;
  /** GitHub keeps these on two different settings pages. */
  kind: 'secret' | 'variable';
  /** True when a normal production deployment does not work without it. */
  required: boolean;
  /** Workflow file basenames that read it. Pinned by the drift test. */
  workflows: string[];
  description: string;
  /** Where the owner obtains the value. */
  source: string;
  /** Local .env name holding the same value, where one exists. */
  localEnv?: string;
  /** What breaks, in the owner's terms, when it is missing. */
  consequenceIfMissing: string;
  /** A second place the SAME value must be set, or the pair silently disagrees. */
  alsoSetOn?: string;
  /** Escape hatches are rendered apart, so nobody sets one while working a list. */
  escapeHatch?: boolean;
};

/** Provided by GitHub itself; never set by a human. Excluded from the drift test. */
export const WORKFLOW_PROVIDED = ['GITHUB_TOKEN'];

export const REQUIRED_SECRETS: RequiredSecret[] = [
  // ---- secrets ----
  {
    name: 'DIRECT_URL',
    kind: 'secret',
    required: true,
    workflows: ['db-backup.yml', 'provision-app-role.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'Direct (non-pooled) Postgres connection string, as the owner role.',
    source: 'Neon console → Project → Connection details → "Direct" mode.',
    localEnv: 'DIRECT_URL',
    consequenceIfMissing:
      'The nightly backup fails at its Validate step. No dump is taken, and the dead-man probe reports a stale heartbeat.',
  },
  {
    name: 'BACKUP_R2_ACCOUNT_ID',
    kind: 'secret',
    required: true,
    workflows: ['db-backup.yml', 'restore-drill.yml', 'r2-config.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'Cloudflare account hosting the backups bucket.',
    source: 'Cloudflare dashboard → R2 → bucket settings.',
    localEnv: 'R2_ACCOUNT_ID',
    consequenceIfMissing: 'The dump is taken and then cannot be uploaded. Nothing is retained.',
  },
  {
    name: 'BACKUP_R2_BUCKET',
    kind: 'secret',
    required: true,
    workflows: ['db-backup.yml', 'restore-drill.yml', 'r2-config.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'Bucket name. Keep it separate from the photographs bucket.',
    source: 'Create it in the Cloudflare dashboard if it does not exist.',
    consequenceIfMissing: 'Same as BACKUP_R2_ACCOUNT_ID: the dump is taken and discarded.',
  },
  {
    name: 'BACKUP_R2_ACCESS_KEY_ID',
    kind: 'secret',
    required: true,
    workflows: ['db-backup.yml', 'restore-drill.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'Object Read & Write token scoped to the backups bucket ONLY.',
    source: 'Cloudflare R2 → API tokens → Create token → Object Read & Write.',
    consequenceIfMissing: 'Upload is refused. Nothing is retained.',
  },
  {
    name: 'BACKUP_R2_SECRET_ACCESS_KEY',
    kind: 'secret',
    required: true,
    workflows: ['db-backup.yml', 'restore-drill.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'The pair of BACKUP_R2_ACCESS_KEY_ID. Shown once, at creation.',
    source: 'Same flow. Save it before closing the dialog.',
    consequenceIfMissing: 'Upload is refused. Nothing is retained.',
  },
  // The two ADMIN tokens. An object-scoped token cannot read a bucket's own
  // configuration, so verifying the settings a recovery depends on needs a stronger
  // credential — and therefore two of them, one per bucket. An account-wide admin
  // token would hand whoever holds the photographs' token the backups as well, which
  // is the separation the whole backup design rests on.
  {
    name: 'BACKUP_R2_ADMIN_ACCESS_KEY_ID',
    kind: 'secret',
    required: true,
    workflows: ['r2-config.yml'],
    description:
      "Admin Read & Write token scoped to the BACKUPS bucket only. It reads that bucket's lifecycle configuration, which the object-scoped token the nightly upload uses cannot.",
    source:
      'Cloudflare R2 → API tokens → Create token → permission "Admin Read & Write", then "Apply to specific buckets only" → the backups bucket. Not account-wide, and not the same token as the photographs bucket.',
    consequenceIfMissing:
      'The daily R2 bucket settings workflow fails, and nothing verifies that dumps still expire after 30 days — the retention four compliance documents cite as evidence. The nightly dump itself is unaffected.',
  },
  {
    name: 'BACKUP_R2_ADMIN_SECRET_ACCESS_KEY',
    kind: 'secret',
    required: true,
    workflows: ['r2-config.yml'],
    description: 'The pair of BACKUP_R2_ADMIN_ACCESS_KEY_ID. Shown once, at creation.',
    source: 'Same flow. Save it before closing the dialog.',
    consequenceIfMissing: 'Same as BACKUP_R2_ADMIN_ACCESS_KEY_ID: the 30-day dump retention goes unverified.',
  },
  {
    name: 'R2_ADMIN_ACCESS_KEY_ID',
    kind: 'secret',
    required: true,
    workflows: ['r2-config.yml'],
    description:
      "Admin Read & Write token scoped to the PHOTOGRAPHS bucket only. It reads that bucket's versioning state and lifecycle rules; the object-scoped token the app uploads with cannot.",
    source:
      'Cloudflare R2 → API tokens → Create token → permission "Admin Read & Write", then "Apply to specific buckets only" → the photographs bucket. A SECOND token, separate from the backups one.',
    consequenceIfMissing:
      'The daily R2 bucket settings workflow cannot read the photo bucket. Its photo half fails with the token too: R2 has no object versioning, so each photo has one copy until the owner decides where a second one goes (docs/OPERATIONS.md §6.13).',
  },
  {
    name: 'R2_ADMIN_SECRET_ACCESS_KEY',
    kind: 'secret',
    required: true,
    workflows: ['r2-config.yml'],
    description: 'The pair of R2_ADMIN_ACCESS_KEY_ID. Shown once, at creation.',
    source: 'Same flow. Save it before closing the dialog.',
    consequenceIfMissing: 'Same as R2_ADMIN_ACCESS_KEY_ID: the photo bucket cannot be read.',
  },
  {
    name: 'R2_ACCOUNT_ID',
    kind: 'secret',
    required: false,
    workflows: ['r2-config.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description:
      'Cloudflare account hosting the PHOTOGRAPHS bucket. Needed only when that is a different account from the one holding the backups.',
    source:
      'Cloudflare dashboard → R2 → bucket settings. Leave it unset while both buckets share one account: the check falls back to BACKUP_R2_ACCOUNT_ID.',
    localEnv: 'R2_ACCOUNT_ID',
    consequenceIfMissing:
      'Nothing, while both buckets are in one Cloudflare account. When they are not, the photo check looks for the photographs bucket inside the backup account and fails with "no bucket" — a finding, not a false pass.',
  },
  {
    name: 'PROD_CRON_SECRET',
    kind: 'secret',
    required: true,
    workflows: ['cron-scheduler.yml', 'db-backup.yml', 'keep-warm.yml', 'sla-escalate.yml', 'clean-start.yml'],
    description: 'Bearer token the scheduled jobs present to the production endpoints.',
    source: 'Generate one value (32+ random characters) and use it in BOTH places below.',
    alsoSetOn:
      'Vercel → Production → Environment Variables → CRON_SECRET (the SAME value), then redeploy: Vercel\'s own cron (the scheduler since the Pro plan, 2026-09-27) sends the value of the latest deployment. Only while the cron-job.org jobs still exist, also re-run Actions → External cron scheduler → apply, which rewrites the bearer they send; once they are retired (OPERATIONS.md §5d) do NOT run it — it would re-create them.',
    consequenceIfMissing:
      'Every scheduled call is refused with 401. The SLA sweep stops escalating and the backup report never reaches the dead-man probe — which then alarms, correctly.',
  },
  {
    name: 'CRONJOB_API_KEY',
    kind: 'secret',
    required: false,
    workflows: ['cron-scheduler.yml'],
    description:
      'API key for cron-job.org, the external scheduler of decision D3. The External cron scheduler workflow uses it to create, fix and check the keep-warm and SLA-sweep jobs, with PROD_CRON_SECRET as their bearer.',
    source:
      'cron-job.org → Settings → API → create an API key. Leave its IP restriction OFF: GitHub runners use changing addresses, and a restricted key answers 403.',
    consequenceIfMissing:
      'The External cron scheduler workflow fails red and nothing is created. Since the Vercel Pro upgrade (2026-09-27) this is the expected state: Vercel runs keep-warm and the SLA sweep itself, and cron-job.org is being retired (OPERATIONS.md §5d). Delete this secret once its jobs are deleted.',
  },
  {
    name: 'HEALTH_BEARER',
    kind: 'secret',
    required: true,
    workflows: ['ci.yml', 'clean-start.yml'],
    description:
      'Monitor bearer for the detailed /api/health payload. CI presents it after a deploy to main, because the commit production is running is only readable with it.',
    source:
      'The value already set as HEALTH_BEARER in Vercel → Production → Environment Variables. Copy it, do not generate a new one.',
    localEnv: 'HEALTH_BEARER',
    alsoSetOn:
      'Vercel → Production → Environment Variables → HEALTH_BEARER (the SAME value, or the two disagree and the check cannot run)',
    consequenceIfMissing:
      'The post-deploy smoke job fails on every push to main. Nothing then asserts that the deploy which just happened is the commit you pushed — the check that exists because production served a four-month-old build for weeks.',
  },
  {
    name: 'BACKUP_AGE_IDENTITY',
    kind: 'secret',
    required: false,
    workflows: ['restore-drill.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'The age PRIVATE key, used only by the monthly restore drill to decrypt.',
    source: 'The private half of the key pair whose public half is BACKUP_AGE_RECIPIENTS.',
    consequenceIfMissing:
      'The restore drill cannot decrypt and fails red. That is the intended signal until the key exists: it means no backup of this system has ever been proven restorable.',
  },
  {
    name: 'NEON_API_KEY',
    kind: 'secret',
    required: false,
    workflows: ['restore-drill.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'Lets the drill create and drop a throw-away branch to restore into.',
    source: 'Neon console → Settings → API keys.',
    consequenceIfMissing: 'The monthly restore drill cannot run.',
  },
  {
    name: 'NEON_PROJECT_ID',
    kind: 'secret',
    required: false,
    workflows: ['restore-drill.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description: 'The Neon project the drill restores into.',
    source: 'Neon console → Project → Settings → Project ID.',
    consequenceIfMissing: 'The monthly restore drill cannot run.',
  },
  {
    name: 'NMWC_APP_PASSWORD',
    kind: 'secret',
    required: false,
    workflows: ['provision-app-role.yml'],
    description: 'Password for the least-privilege runtime role nmwc_app.',
    source: 'Generate 40 random characters. Used when creating or resetting the role.',
    consequenceIfMissing:
      'The role-provisioning workflow cannot create or reset the role. It is dispatch-only, so nothing scheduled breaks.',
  },
  // ---- the go-live clean start (scripts/ops/clean-start; delete after it) ----
  {
    name: 'CLEANSTART_ACTOR_USERNAME',
    kind: 'secret',
    required: false,
    workflows: ['clean-start.yml', 'clean-start-photos.yml'],
    description:
      'The login name of the owner\'s own CRM account, recorded as the person who performed the go-live clean start and the photo deletion.',
    source: 'Your own CRM login name. A secret only so it never appears in the public run log.',
    consequenceIfMissing: 'The clean-start workflows refuse at their first step. Nothing else uses it.',
  },
  {
    name: 'CLEANSTART_R2_RO_ACCESS_KEY_ID',
    kind: 'secret',
    required: false,
    workflows: ['clean-start.yml'],
    description: 'A READ-ONLY R2 token for the photos bucket: the clean start lists and reads the old seal copies with it.',
    source: 'Cloudflare → R2 → Manage R2 API Tokens → "Object Read only", nmwc-photos only, 60-day TTL.',
    consequenceIfMissing: 'The clean-start dry run refuses. Delete the token and this secret after the clean start.',
  },
  {
    name: 'CLEANSTART_R2_RO_SECRET_ACCESS_KEY',
    kind: 'secret',
    required: false,
    workflows: ['clean-start.yml'],
    description: 'The secret half of CLEANSTART_R2_RO_ACCESS_KEY_ID.',
    source: 'Shown once when the read-only token is created.',
    consequenceIfMissing: 'Same as CLEANSTART_R2_RO_ACCESS_KEY_ID.',
  },
  {
    name: 'CLEANSTART_R2_RW_ACCESS_KEY_ID',
    kind: 'secret',
    required: false,
    workflows: ['clean-start.yml', 'clean-start-photos.yml'],
    description:
      'A READ-WRITE R2 token for the photos bucket, as an ENVIRONMENT secret of production-reset: it removes the archived old seal files and, at day 7, the test photos.',
    source: 'Cloudflare → R2 → Manage R2 API Tokens → "Object Read & Write", nmwc-photos only, 60-day TTL. Settings → Environments → production-reset → Add environment secret.',
    consequenceIfMissing: 'The clean-start apply and photo runs refuse at their first step. Delete it after the photo step.',
  },
  {
    name: 'CLEANSTART_R2_RW_SECRET_ACCESS_KEY',
    kind: 'secret',
    required: false,
    workflows: ['clean-start.yml', 'clean-start-photos.yml'],
    description: 'The secret half of CLEANSTART_R2_RW_ACCESS_KEY_ID (environment secret of production-reset).',
    source: 'Shown once when the read-write token is created.',
    consequenceIfMissing: 'Same as CLEANSTART_R2_RW_ACCESS_KEY_ID.',
  },
  {
    name: 'UAT_DATABASE_URL_RO',
    kind: 'secret',
    required: false,
    workflows: ['clean-start-photos.yml'],
    description:
      'Optional, environment secret of production-reset: a READ-ONLY connection to the test environment, so the photo deletion keeps any photo UAT also uses.',
    source: 'A read-only role on the UAT branch in Neon. Never a production connection string (the workflow refuses one).',
    consequenceIfMissing: 'The photo deletion cannot tell whether UAT shares a photo and deletes every listed one; its summary says so.',
  },

  // ---- variables ----
  {
    name: 'BACKUP_AGE_RECIPIENTS',
    kind: 'variable',
    required: true,
    // restore-drill.yml seals its full restore log to the same keys (N08): the log
    // can quote customer rows, and without a recipient it is discarded.
    workflows: ['db-backup.yml', 'restore-drill.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description:
      'Age PUBLIC key(s), comma separated, that the nightly dump is encrypted to. Two is the right number: one working key and one escrowed.',
    source: 'Generate with `age-keygen`. Escrow the private half OFF this machine.',
    consequenceIfMissing:
      'The nightly dump is now REFUSED. Before 2026-09-15 it was uploaded in plaintext under a green run — a full copy of the customer master and every password hash, every night. This is the omission that motivated this list.',
  },
  {
    name: 'APP_BASE_URL',
    kind: 'variable',
    required: true,
    workflows: ['cron-scheduler.yml', 'db-backup.yml', 'clean-start.yml'],
    description: 'Production origin the backup job posts its completion report to.',
    source: 'The production URL, with no trailing slash.',
    consequenceIfMissing:
      'The backup runs but files no report, so the dead-man health probe sees a stale heartbeat and alarms even though the backup succeeded.',
  },
  {
    name: 'KEEP_WARM_PREVIEW_URL',
    kind: 'variable',
    required: false,
    workflows: ['keep-warm.yml'],
    description: 'Optional second origin to keep warm, normally the UAT preview.',
    source: 'The preview alias URL.',
    consequenceIfMissing: 'Only production is kept warm. Harmless.',
  },
  {
    name: 'R2_BUCKET',
    kind: 'variable',
    required: false,
    workflows: ['r2-config.yml', 'clean-start.yml', 'clean-start-photos.yml'],
    description:
      "Name of the photographs bucket, mirroring lib/r2.ts's own R2_BUCKET contract so a bucket renamed in Vercel and not here cannot be checked silently.",
    source: 'The bucket name in the Cloudflare dashboard. Leave it unset while it is the default, nmwc-photos.',
    localEnv: 'R2_BUCKET',
    consequenceIfMissing:
      'The built-in default nmwc-photos applies, which is right today. If the bucket is ever renamed and this is not set, the daily check fails with "no bucket" rather than passing against nothing.',
  },
  {
    name: 'MIN_DUMP_BYTES',
    kind: 'variable',
    required: false,
    workflows: ['db-backup.yml'],
    description: 'Floor below which a dump is treated as truncated and the run fails.',
    source: 'Set it from a known-good run, not from a guess.',
    consequenceIfMissing: 'The built-in default applies.',
  },
  {
    name: 'ALLOW_PLAINTEXT_BACKUP',
    kind: 'variable',
    required: false,
    escapeHatch: true,
    workflows: ['db-backup.yml'],
    description:
      'Set to the exact string "true" to let the nightly job upload an UNENCRYPTED dump.',
    source: 'Do not set this. It exists so that an emergency is possible, not easy.',
    consequenceIfMissing: 'Nothing. Its absence is the correct state.',
  },
];
