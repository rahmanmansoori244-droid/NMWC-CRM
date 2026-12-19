// @vitest-environment node
/**
 * scripts/document-expiry/main.ts as a command, run in a child process with a
 * hand-built environment (never this process's): every refusal happens before
 * anything connects, so no test here opens a network connection. The database
 * URLs are synthetic `.invalid` hosts built from pieces; the production one is
 * built from the shared marker list, never written out.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PRODUCTION_HOST_PREFIX } from '../../scripts/lib/assert-not-production';
import {
  errorLine,
  exitCodeFor,
  oneConnection,
  pooledConnection,
  readSettings,
} from '../../scripts/document-expiry/main';
import { ExpiryRefusal } from '../../scripts/document-expiry/policy';
import { ScanFailed } from '../../scripts/document-expiry/adapter';

// Made-up values, built from short pieces: a secrets scanner reads a long
// unbroken made-up value beside these names as a leak.
const SECRET = ['synthetic', 'pw', 'exp7'].join('-');
const SECRET_KEY = ['synthetic', 'r2', 'store', 'exp7'].join('-');
const url = (host: string) =>
  ['postgresql://', 'worker_zq', ':', SECRET, '@', host, '/db'].join('');
const HOST = 'db-expiry.invalid';
const PROD_HOST = `${PRODUCTION_HOST_PREFIX}-fake3x.region.invalid`;
const abs = (p: string) => resolve('no-such-dir', p);

const SETTINGS: Record<string, string> = {
  EXPIRY_MODE: 'preview',
  EXPIRY_DATABASE_URL: url(HOST),
  EXPIRY_R2_ACCOUNT_ID: 'acct',
  EXPIRY_R2_ACCESS_KEY_ID: 'key-id',
  EXPIRY_R2_SECRET_ACCESS_KEY: SECRET_KEY,
  EXPIRY_R2_BUCKET: 'test-bucket',
  EXPIRY_PYTHON: abs('python'),
  EXPIRY_TESSERACT: abs('tesseract'),
  EXPIRY_STATE: abs('worker.sqlite'),
  EXPIRY_AUDIT_ACTOR_ID: 'actor',
  EXPIRY_RECIPIENT_IDS: 'steward',
};
const ARGS = ['--expect-host', HOST, '--expect-bucket', 'test-bucket'];

function runMain(env: Record<string, string | undefined>, args: string[] = ARGS) {
  const base: Record<string, string> = { PATH: process.env.PATH ?? '' };
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'])
    if (process.env[k]) base[k] = process.env[k]!;
  const childEnv: Record<string, string> = { ...base };
  for (const [k, v] of Object.entries(env)) if (v !== undefined) childEnv[k] = v;
  const r = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/document-expiry/main.ts', ...args],
    {
      env: childEnv as NodeJS.ProcessEnv,
      encoding: 'utf8',
      timeout: 60_000,
    }
  );
  const out = `${r.stdout}\n${r.stderr}`;
  // Nothing printed may carry a credential, a full URL or the production endpoint id.
  expect(out).not.toContain(SECRET);
  expect(out).not.toContain(SECRET_KEY);
  expect(out).not.toMatch(/postgres(ql)?:\/\//);
  expect(out).not.toContain(`${PRODUCTION_HOST_PREFIX}-fake3x`);
  return { status: r.status, out };
}

// Each case starts a Node process: generous on a loaded Windows machine.
describe('main.ts as a command', { timeout: 60_000 }, () => {
  it('with no mode it is disabled: prints so and exits 0', () => {
    const r = runMain({}, []);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/Document reader disabled/);
  });

  it('refuses notify mode while the switch is off', () => {
    const r = runMain({ ...SETTINGS, EXPIRY_MODE: 'notify' });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/notify is switched off in this build/);
  });

  it.each(Object.keys(SETTINGS).filter((k) => k !== 'EXPIRY_MODE'))(
    'names the missing setting %s',
    (key) => {
      const r = runMain({ ...SETTINGS, [key]: undefined });
      expect(r.status).toBe(1);
      expect(r.out).toContain(`Setting ${key} is missing.`);
    }
  );

  it('refuses a pooled database connection, before anything connects', () => {
    // The run lock is a session-level advisory lock: behind a pooler it neither
    // holds nor is released. Both shapes the worker can recognise are refused.
    for (const pooled of [url('db-expiry-pooler.region.invalid'), `${url(HOST)}?pgbouncer=true`]) {
      const r = runMain({ ...SETTINGS, EXPIRY_DATABASE_URL: pooled });
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/EXPIRY_DATABASE_URL must be a direct connection, not a pooled one/);
    }
  });

  it('refuses without --expect-host, or with the flag but no value', () => {
    for (const args of [
      ['--expect-bucket', 'test-bucket'],
      ['--expect-host', '--expect-bucket', 'test-bucket'],
    ]) {
      const r = runMain(SETTINGS, args);
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/must name the database: --expect-host/);
    }
  });

  it('refuses without --expect-bucket, or with a bucket that is not EXPIRY_R2_BUCKET', () => {
    const none = runMain(SETTINGS, ['--expect-host', HOST]);
    expect(none.status).toBe(1);
    expect(none.out).toMatch(/must name the photo bucket: --expect-bucket/);
    const other = runMain(SETTINGS, ['--expect-host', HOST, '--expect-bucket', 'other']);
    expect(other.status).toBe(1);
    expect(other.out).toMatch(/--expect-bucket does not match EXPIRY_R2_BUCKET/);
  });

  it('refuses a production database unless --expect-host names production', () => {
    const r = runMain({ ...SETTINGS, EXPIRY_DATABASE_URL: url(PROD_HOST) });
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/refused by the production guard/);
    expect(r.out).toMatch(/\[db-guard\] refusing/);
    // A part of the production host that is not the production marker matches the
    // host, but does not name production: still refused, by the second rule.
    const part = runMain({ ...SETTINGS, EXPIRY_DATABASE_URL: url(PROD_HOST) }, [
      '--expect-host',
      'region.invalid',
      '--expect-bucket',
      'test-bucket',
    ]);
    expect(part.status).toBe(1);
    expect(part.out).toMatch(/\[db-guard\] refusing: this connection points at PRODUCTION/);
  });

  it('refuses the production photo bucket with a database that is not production', () => {
    const r = runMain({ ...SETTINGS, EXPIRY_R2_BUCKET: 'nmwc-photos' }, [
      '--expect-host',
      HOST,
      '--expect-bucket',
      'nmwc-photos',
    ]);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/production photo bucket is refused/);
  });

  it('refuses a reader that is not there, before it connects', () => {
    // The cache folder exists and is private (mkdtemp makes it 0700), so the run
    // gets as far as the reader check on Linux as well as on Windows.
    const dir = mkdtempSync(join(tmpdir(), 'expiry-state-'));
    try {
      const r = runMain({ ...SETTINGS, EXPIRY_STATE: join(dir, 'worker.sqlite') });
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/\[db-guard\] database host: db-expiry\.invalid/);
      expect(r.out).toMatch(/Setting EXPIRY_PYTHON names no file/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a cache folder that does not exist, by name', () => {
    const r = runMain(SETTINGS);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/The directory of EXPIRY_STATE does not exist/);
    expect(r.out).not.toMatch(/ENOENT/);
  });

  // File modes mean nothing on Windows, where the worker skips this check.
  it.skipIf(process.platform === 'win32')(
    'refuses a cache folder that others can read (Linux)',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'expiry-state-'));
      try {
        chmodSync(dir, 0o755);
        const r = runMain({ ...SETTINGS, EXPIRY_STATE: join(dir, 'worker.sqlite') });
        expect(r.status).toBe(1);
        expect(r.out).toMatch(/The directory of EXPIRY_STATE must be private \(mode 0700\)/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it('refuses relative paths and out-of-range numbers, naming the variable', () => {
    expect(runMain({ ...SETTINGS, EXPIRY_STATE: 'worker.sqlite' }).out).toMatch(
      /Setting EXPIRY_STATE must be an absolute path/
    );
    for (const [key, value] of [
      ['EXPIRY_MAX_MINUTES', '46'],
      ['EXPIRY_MAX_MINUTES', '0'],
      ['EXPIRY_PAGE_BUDGET', '1.5'],
    ]) {
      const r = runMain({ ...SETTINGS, [key!]: value });
      expect(r.status).toBe(1);
      expect(r.out).toContain(`Setting ${key} must be a whole number`);
    }
  });
});

describe('main.ts helpers', () => {
  it('reads the settings with their defaults', () => {
    const s = readSettings(SETTINGS, ARGS)!;
    expect(s).toMatchObject({
      send: false,
      limit: 100,
      cap: 100,
      maxMinutes: 40,
      recipients: ['steward'],
    });
    expect(readSettings({ ...SETTINGS, EXPIRY_RECIPIENT_IDS: 'a, b,a' }, ARGS)!.recipients).toEqual(
      ['a', 'b']
    );
    expect(() =>
      readSettings({ ...SETTINGS, EXPIRY_RECIPIENT_IDS: 'a,b', EXPIRY_NOTICE_BUDGET: '1' }, ARGS)
    ).toThrow(/EXPIRY_NOTICE_BUDGET/);
  });

  it('asks the client for one connection, so the run lock stays on one session', () => {
    expect(new URL(oneConnection(url(HOST))).searchParams.get('connection_limit')).toBe('1');
    expect(new URL(oneConnection(`${url(HOST)}?sslmode=require`)).searchParams.get('sslmode')).toBe(
      'require'
    );
    expect(oneConnection('not a url')).toBe('not a url');
  });

  it('knows a pooled connection by its host or its pgbouncer flag, and nothing else', () => {
    expect(pooledConnection(url('db-expiry-pooler.region.invalid'))).toBe(true);
    expect(pooledConnection(url('DB-EXPIRY-POOLER.region.invalid'))).toBe(true);
    expect(pooledConnection(`${url(HOST)}?pgbouncer=true`)).toBe(true);
    expect(pooledConnection(url(HOST))).toBe(false);
    // Only the first host label counts, and only as an ending.
    expect(pooledConnection(url('db.my-pooler.invalid'))).toBe(false);
    expect(pooledConnection(url('pooler-db.region.invalid'))).toBe(false);
    expect(pooledConnection(`${url(HOST)}?pgbouncer=false`)).toBe(false);
    expect(pooledConnection('not a url')).toBe(false);
  });

  it('prints a refusal as it is, and anything else as its class and code only', () => {
    expect(errorLine(new ExpiryRefusal('Setting X is missing.'))).toBe('Setting X is missing.');
    const prisma = Object.assign(
      new (class PrismaClientKnownRequestError extends Error {})('secret text'),
      {
        code: 'P2034',
      }
    );
    expect(errorLine(prisma)).toBe('PrismaClientKnownRequestError P2034');
    expect(errorLine(Object.assign(new Error('/var/lib/x'), { code: 'ENOENT' }))).toBe(
      'Error ENOENT'
    );
    expect(errorLine(new ScanFailed('TIMEOUT'))).toBe('ScanFailed TIMEOUT');
    expect(errorLine(Object.assign(new Error('x'), { code: 'has a value: secret' }))).toBe('Error');
  });

  it('exits 2 when pages failed or are held, documents were deferred or changed, or a recipient left', () => {
    const clean = {
      busy: false,
      customers: 1,
      scans: 1,
      cached: 0,
      failed: 0,
      held: 0,
      refused: 1,
      changed: 0,
      recipientsChanged: 0,
      candidates: 1,
      inserted: 1,
      deferred: 0,
    };
    expect(exitCodeFor(clean)).toBe(0);
    for (const k of ['failed', 'held', 'deferred', 'changed', 'recipientsChanged'] as const)
      expect(exitCodeFor({ ...clean, [k]: 1 }), k).toBe(2);
  });
});
