/**
 * The document-expiry worker's command (docs/DOCUMENT-EXPIRY-WORKER.md). Not
 * deployed anywhere and not approved: off unless EXPIRY_MODE is set, and notify
 * mode refuses while policy.ts DOCUMENT_EXPIRY_NOTIFY_ENABLED is false.
 *
 *   EXPIRY_MODE=preview|notify  EXPIRY_DATABASE_URL=… EXPIRY_R2_…=… \
 *     node --import tsx scripts/document-expiry/main.ts \
 *       --expect-host <database host> --expect-bucket <photo bucket>
 *
 * Its database is EXPIRY_DATABASE_URL only, never DATABASE_URL or DIRECT_URL,
 * so an application .env cannot feed it by accident. The URL passes the
 * production guard (scripts/lib/assert-not-production.ts) before the client is
 * built, and --expect-host is ALWAYS required, so the database is named in the
 * reviewed unit file rather than next to the credentials; production is
 * reachable only when that argument names it, as for every other script. The
 * bucket is named the same way (--expect-bucket), and the production photo
 * bucket is refused with a database that is not production.
 *
 * Exit codes: 0 done (or disabled, or another run holds the lock); 1 refused or
 * failed (one line: a fixed message, or an error's class and code, never a
 * value); 2 done, but pages failed or are held, or documents were deferred or
 * changed under the run, or a recipient stopped being eligible (exitCodeFor).
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import {
  assertNotProduction,
  expectHostArg,
  pointsAtProduction,
  ProductionGuardRefusal,
} from '../lib/assert-not-production';
import {
  blankPng,
  bytesFor,
  openCache,
  readerEnv,
  scan,
  SCAN_ARGS_PREFIX,
  scanPyDigest,
  storageClient,
} from './adapter';
import {
  digest,
  DOCUMENT_EXPIRY_NOTIFY_ENABLED,
  ExpiryRefusal,
  MAX_MINUTES_DEFAULT,
  MAX_MINUTES_RANGE,
  PRODUCTION_PHOTO_BUCKET,
} from './policy';
import { run, STEWARD, takeRunLock, type Stats } from './worker';

/** The settings main.ts reads, in the order it checks them. */
export const REQUIRED_SETTINGS = [
  'EXPIRY_DATABASE_URL',
  'EXPIRY_R2_ACCOUNT_ID',
  'EXPIRY_R2_ACCESS_KEY_ID',
  'EXPIRY_R2_SECRET_ACCESS_KEY',
  'EXPIRY_R2_BUCKET',
  'EXPIRY_PYTHON',
  'EXPIRY_TESSERACT',
  'EXPIRY_STATE',
  'EXPIRY_AUDIT_ACTOR_ID',
  'EXPIRY_RECIPIENT_IDS',
] as const;

export type Settings = {
  send: boolean;
  databaseUrl: string;
  storage: { accountId: string; accessKeyId: string; secretAccessKey: string };
  bucket: string;
  python: string;
  tesseract: string;
  tessdata?: string;
  state: string;
  actorId: string;
  recipients: string[];
  limit: number;
  cap: number;
  maxMinutes: number;
};

/** The value after a flag, or null when the flag is absent or has no value. */
function flagValue(args: readonly string[], flag: string): string | null {
  const i = args.indexOf(flag);
  if (i < 0) return null;
  const value = args[i + 1] ?? '';
  return value && !value.startsWith('--') ? value : null;
}

/** An environment to read settings from (process.env, or a test's own object). */
export type Env = Readonly<Record<string, string | undefined>>;

function integer(env: Env, key: string, fallback: number, min: number, max: number) {
  const raw = env[key]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < min || value > max)
    throw new ExpiryRefusal(`Setting ${key} must be a whole number from ${min} to ${max}.`);
  return value;
}

/**
 * Read and check every setting and argument, before anything connects or starts.
 * Returns null when the worker is disabled (no EXPIRY_MODE). Throws ExpiryRefusal
 * naming the variable or argument, never a value.
 */
export function readSettings(env: Env, args: readonly string[]): Settings | null {
  const mode = env.EXPIRY_MODE?.trim();
  if (mode !== 'preview' && mode !== 'notify') return null;
  if (mode === 'notify' && !DOCUMENT_EXPIRY_NOTIFY_ENABLED)
    throw new ExpiryRefusal(
      'EXPIRY_MODE=notify is switched off in this build (policy.ts DOCUMENT_EXPIRY_NOTIFY_ENABLED). Use preview.'
    );
  const value: Partial<Record<(typeof REQUIRED_SETTINGS)[number], string>> = {};
  for (const key of REQUIRED_SETTINGS) {
    const v = env[key]?.trim();
    if (!v) throw new ExpiryRefusal(`Setting ${key} is missing.`);
    value[key] = v;
  }
  const v = value as Record<(typeof REQUIRED_SETTINGS)[number], string>;
  if (pooledConnection(v.EXPIRY_DATABASE_URL))
    throw new ExpiryRefusal(
      'Setting EXPIRY_DATABASE_URL must be a direct connection, not a pooled one: the run lock needs one database session.'
    );
  if (!expectHostArg(args))
    throw new ExpiryRefusal('The command line must name the database: --expect-host <host>.');
  const expectBucket = flagValue(args, '--expect-bucket');
  if (!expectBucket)
    throw new ExpiryRefusal('The command line must name the photo bucket: --expect-bucket <name>.');
  if (expectBucket !== v.EXPIRY_R2_BUCKET)
    throw new ExpiryRefusal('--expect-bucket does not match EXPIRY_R2_BUCKET.');
  for (const key of ['EXPIRY_PYTHON', 'EXPIRY_TESSERACT', 'EXPIRY_STATE'] as const)
    if (!path.isAbsolute(v[key]))
      throw new ExpiryRefusal(`Setting ${key} must be an absolute path.`);
  const recipients = [
    ...new Set(
      v.EXPIRY_RECIPIENT_IDS.split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    ),
  ];
  if (!recipients.length) throw new ExpiryRefusal('Setting EXPIRY_RECIPIENT_IDS names no user.');
  const limit = integer(env, 'EXPIRY_PAGE_BUDGET', 100, 1, 5000);
  const cap = integer(env, 'EXPIRY_NOTICE_BUDGET', 100, recipients.length, 5000);
  const maxMinutes = integer(
    env,
    'EXPIRY_MAX_MINUTES',
    MAX_MINUTES_DEFAULT,
    MAX_MINUTES_RANGE[0],
    MAX_MINUTES_RANGE[1]
  );
  const tessdata = env.TESSDATA_PREFIX?.trim();
  return {
    send: mode === 'notify',
    databaseUrl: v.EXPIRY_DATABASE_URL,
    storage: {
      accountId: v.EXPIRY_R2_ACCOUNT_ID,
      accessKeyId: v.EXPIRY_R2_ACCESS_KEY_ID,
      secretAccessKey: v.EXPIRY_R2_SECRET_ACCESS_KEY,
    },
    bucket: v.EXPIRY_R2_BUCKET,
    python: v.EXPIRY_PYTHON,
    tesseract: v.EXPIRY_TESSERACT,
    ...(tessdata ? { tessdata } : {}),
    state: v.EXPIRY_STATE,
    actorId: v.EXPIRY_AUDIT_ACTOR_ID,
    recipients,
    limit,
    cap,
    maxMinutes,
  };
}

/**
 * A connection string that goes through a connection pooler: the provider's
 * pooled host (a first host label ending in "-pooler") or `pgbouncer=true`.
 * Behind a pooler each statement may run on another database session, so the
 * run lock (a session-level advisory lock) would neither hold nor be released.
 * This names the poolers the worker can recognise; any other pooler must be
 * avoided by the person who sets the worker up (docs/DOCUMENT-EXPIRY-WORKER.md).
 * A string the URL parser cannot read is left for the production guard to refuse.
 */
export function pooledConnection(raw: string): boolean {
  try {
    const u = new URL(raw);
    const firstLabel = u.hostname.toLowerCase().split('.')[0] ?? '';
    return firstLabel.endsWith('-pooler') || u.searchParams.get('pgbouncer') === 'true';
  } catch {
    return false;
  }
}

/**
 * One connection: the run lock (a session-level advisory lock) lives on it, so
 * every later re-check sees the same session. A string the URL parser cannot
 * read is returned as it is, for the guard to refuse.
 */
export function oneConnection(raw: string): string {
  try {
    const u = new URL(raw);
    u.searchParams.set('connection_limit', '1');
    return u.toString();
  } catch {
    return raw;
  }
}

/**
 * The reader works before anything connects: tesseract lists English with the
 * reader's own environment, and one real scan of a blank picture through scan.py
 * gives a valid "blank" result. Returns the reader version the cache is keyed by.
 */
export async function selfTest(s: Settings): Promise<string> {
  for (const key of ['EXPIRY_PYTHON', 'EXPIRY_TESSERACT'] as const) {
    const file = key === 'EXPIRY_PYTHON' ? s.python : s.tesseract;
    if (!existsSync(file)) throw new ExpiryRefusal(`Setting ${key} names no file.`);
  }
  const env = readerEnv(s) as NodeJS.ProcessEnv;
  const langs = spawnSync(s.tesseract, ['--list-langs'], {
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (langs.status !== 0 || !/^eng$/m.test(`${langs.stdout}\n${langs.stderr}`))
    throw new ExpiryRefusal('The reader self-test failed: tesseract does not list English (eng).');
  const version = spawnSync(s.tesseract, ['--version'], { env, encoding: 'utf8', timeout: 10_000 });
  const line = /tesseract\s+v?[0-9][^\r\n]*/i.exec(`${version.stdout}\n${version.stderr}`)?.[0];
  if (version.status !== 0 || !line)
    throw new ExpiryRefusal('The reader self-test failed: tesseract --version gave no version.');
  let ok = false;
  try {
    const r = await scan(s.python, SCAN_ARGS_PREFIX, 'VAT_CERT', null, blankPng(), s);
    ok = r.blank && r.dates.length === 0 && !r.recognised;
  } catch {
    ok = false;
  }
  if (!ok)
    throw new ExpiryRefusal(
      'The reader self-test failed: scan.py gave no valid blank result for a blank picture.'
    );
  return digest(scanPyDigest(), line.trim());
}

/**
 * The start-up refusal of the database owner login: a superuser, or a role that
 * owns (or is a member of the owner of) the AuditLog table, can switch off the
 * audit trail's append-only protection and must never run this worker. Any other
 * role is accepted. Exported so the integration suite checks this same query.
 */
export async function refuseOwnerLogin(db: Pick<PrismaClient, '$queryRaw'>): Promise<void> {
  const roles = await db.$queryRaw<Array<{ superuser: boolean; owner: boolean }>>`
    SELECT r.rolsuper AS "superuser", pg_has_role(current_user, c.relowner, 'MEMBER') AS "owner"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.rolname = current_user
    WHERE c.relname = 'AuditLog' AND n.nspname = current_schema()`;
  const role = roles[0];
  if (!role) throw new ExpiryRefusal('The database has no AuditLog table in its schema.');
  if (role.superuser || role.owner)
    throw new ExpiryRefusal(
      'Refused: EXPIRY_DATABASE_URL logs in as a superuser or as the owner of the AuditLog table. ' +
        'The worker must use a role that does not own the database.'
    );
}

/** What may be printed about an error: the worker's fixed message, or a class name and a code. */
export function errorLine(e: unknown): string {
  if (e instanceof ExpiryRefusal) return e.message;
  // The production guard prints its reason itself; its own message is fixed text.
  if (e instanceof ProductionGuardRefusal) return e.message;
  if (typeof e === 'object' && e !== null) {
    const name = (e as object).constructor?.name;
    const code = (e as { code?: unknown }).code;
    const safeName =
      typeof name === 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(name) ? name : 'Error';
    const safeCode =
      typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? ` ${code}` : '';
    return safeName + safeCode;
  }
  return 'UnknownError';
}

/** The exit code a finished run ends with. */
export function exitCodeFor(stats: Stats): number {
  return stats.failed || stats.held || stats.deferred || stats.changed || stats.recipientsChanged
    ? 2
    : 0;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const s = readSettings(process.env, args);
  if (!s) {
    console.log('Document reader disabled (EXPIRY_MODE is not set). Nothing was read.');
    return 0;
  }
  const url = assertNotProduction(oneConnection(s.databaseUrl), args);
  if (s.bucket === PRODUCTION_PHOTO_BUCKET && !pointsAtProduction(url))
    throw new ExpiryRefusal(
      'The production photo bucket is refused with a database that is not production.'
    );
  // A missing folder is refused by name: statSync would only say ENOENT.
  const stateDir = path.dirname(s.state);
  if (!existsSync(stateDir))
    throw new ExpiryRefusal('The directory of EXPIRY_STATE does not exist.');
  if (process.platform !== 'win32' && (statSync(stateDir).mode & 0o077) !== 0)
    throw new ExpiryRefusal('The directory of EXPIRY_STATE must be private (mode 0700).');
  process.umask(0o077);
  const readerVersion = await selfTest(s);

  const db = new PrismaClient({ datasourceUrl: url });
  let cache: ReturnType<typeof openCache> | null = null;
  try {
    await refuseOwnerLogin(db);
    // One run at a time, decided before the recipient check and the cache prune,
    // so a second run does nothing at all. run() re-takes the same session lock.
    if (!(await takeRunLock(db))) {
      console.log('Another document expiry run holds the lock. Nothing was done.');
      return 0;
    }
    const eligible = await db.user.findMany({
      where: { id: { in: s.recipients }, ...STEWARD },
      select: { id: true },
    });
    const kept = s.recipients.filter((id) => eligible.some((u) => u.id === id));
    const dropped = s.recipients.length - kept.length;
    if (dropped) console.log(`Recipients dropped (not an eligible Data Steward): ${dropped}`);
    if (!kept.length)
      throw new ExpiryRefusal('No recipient in EXPIRY_RECIPIENT_IDS is an eligible Data Steward.');

    cache = openCache(s.state);
    const runId = randomUUID();
    console.log(`Document expiry run ${runId} (${s.send ? 'notify' : 'preview'})`);
    const storage = storageClient(s.storage);
    const stats = await run(
      {
        actorId: s.actorId,
        recipients: kept,
        send: s.send,
        limit: s.limit,
        cap: s.cap,
        namespace: digest(new URL(url).hostname, s.bucket),
        readerVersion,
        maxMinutes: s.maxMinutes,
        runId,
      },
      cache,
      {
        db,
        read: (key, size) => bytesFor(storage, s.bucket, key, size),
        scan: (slot, expected, bytes) => scan(s.python, SCAN_ARGS_PREFIX, slot, expected, bytes, s),
        now: () => new Date(),
      }
    );
    if (stats.busy) {
      console.log('Another document expiry run holds the lock. Nothing was done.');
      return 0;
    }
    console.log(JSON.stringify(stats));
    return exitCodeFor(stats);
  } finally {
    cache?.close();
    await db.$disconnect();
  }
}

/** Only as a command: a test imports this module for readSettings and friends. */
if (/document-expiry[\\/]main\.ts$/.test(process.argv[1] ?? '')) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((e: unknown) => {
      console.error(`Document expiry run failed: ${errorLine(e)}`);
      process.exitCode = 1;
    });
}
