// @vitest-environment node
/**
 * Whose files may the nightly photo clean-up delete (lib/photo-gc.ts)? UAT and
 * production share one photo bucket and UAT holds copies of production's rows, so
 * the answer is: production's files only on the word of production's database. A
 * mistake one way deletes a live customer's photo for good; a mistake the other
 * way leaves every removed photo in the bucket for ever, and has to be loud.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadProductionHosts } from '../../scripts/lib/production-hosts.cjs';
import { databaseIdentity, photoGcPermission, PhotoGcRefusal, type DatabaseIdentity } from '@/lib/photo-gc';
import { heartbeatReport } from '@/lib/heartbeat';
import { evaluateHealth } from '@/lib/health';

vi.mock('@/lib/db', () => ({ prisma: {} }));
afterEach(() => vi.unstubAllEnvs());

/** A made-up marker: the real one is read from its list, never written here. */
const MARKER = 'ep-some-place';
const at = (host: string, rest = '/nmwc?sslmode=require') => `postgresql://zz@${host}${rest}`;

describe('databaseIdentity', () => {
  it.each([
    ['its direct address', at('ep-some-place-zz12.example.test')],
    ['its pooled address', at('ep-some-place-zz12-pooler.example.test')],
    ['the host in capitals', at('EP-Some-Place-zz12.example.test')],
    ['a port and a schema', at('ep-some-place-zz12.example.test:5432', '/nmwc?schema=public&connection_limit=1')],
    ['a host that is the marker, and nothing else', at('ep-some-place')],
    ['the marker as the whole first label', at('ep-some-place.example.test')],
  ])('production: %s', (_label, url) => {
    expect(databaseIdentity(url, MARKER)).toBe('production');
  });

  it('a marker that itself ends with the dash or the dot is whole words already', () => {
    expect(databaseIdentity(at('ep-some-place-zz12.example.test'), 'ep-some-place-')).toBe('production');
    expect(databaseIdentity(at('ep-some-place.example.test'), 'ep-some-place.')).toBe('production');
  });

  it.each([
    ['another host', at('ep-other-place-zz12.example.test')],
    ['a local database', 'postgresql://ci@[::1]:55511/nmwc'],
    // Permission is stricter than refusal: the host must START with the marker.
    ['the marker as the database name', at('ep-other-place-zz12.example.test', '/ep-some-place')],
    ['the marker as the user name', 'postgresql://ep-some-place@ep-other-place-zz12.example.test/nmwc'],
    ['the marker inside another host', at('copy-of-ep-some-place-zz12.example.test')],
    ['a host whose last word is only longer', at('ep-some-placement-zz12.example.test')],
    ['a host whose last word has one more digit', at('ep-some-place2-zz12.example.test')],
    ['the marker in an option', at('ep-other-place-zz12.example.test', '/nmwc?application_name=ep-some-place')],
  ])('other: %s', (_label, url) => {
    expect(databaseIdentity(url, MARKER)).toBe('other');
  });

  it.each<[string, string | undefined, string | undefined]>([
    ['no address', undefined, MARKER],
    ['an empty address', '', MARKER],
    ['an address that is not one', 'ep-some-place-zz12', MARKER],
    ['an address whose host is overridden by an option', at('ep-some-place-zz12.example.test', '/nmwc?host=ep-other-place-zz12.example.test'), MARKER],
    ['an address whose host is overridden by its number', at('ep-some-place-zz12.example.test', '/nmwc?hostaddr=192.0.2.1'), MARKER],
    ['no marker', at('ep-some-place-zz12.example.test'), undefined],
    ['an empty marker', at('ep-some-place-zz12.example.test'), ''],
    ['a marker that would match half the world', at('ep-some-place-zz12.example.test'), 'ep'],
  ])('unknown: %s', (_label, url, marker) => {
    vi.stubEnv('DATABASE_URL', undefined);
    vi.stubEnv('PRODUCTION_DATABASE_HOST', undefined);
    expect(databaseIdentity(url, marker)).toBe('unknown');
  });

  it('reads the running app’s own address and the host the build wrote in', () => {
    vi.stubEnv('DATABASE_URL', at('ep-some-place-zz12.example.test'));
    vi.stubEnv('PRODUCTION_DATABASE_HOST', MARKER);
    expect(databaseIdentity()).toBe('production');
    vi.stubEnv('PRODUCTION_DATABASE_HOST', 'ep-other-place');
    expect(databaseIdentity()).toBe('other');
  });
});

describe('the build tells the app which host is production’s', () => {
  it('next.config.ts writes in the FIRST host of the list every guard reads, whatever Vercel holds', async () => {
    vi.stubEnv('PRODUCTION_DATABASE_HOST', 'ep-wrong-place');
    const { default: config } = await import('../../next.config');
    expect(config.env?.PRODUCTION_DATABASE_HOST).toBe(loadProductionHosts()[0]);
  });

  it('the first, not the last: after a restore the old host stays on the list below the new one', async () => {
    vi.resetModules();
    vi.doMock('../../scripts/lib/production-hosts.cjs', () => ({ loadProductionHosts: () => ['ep-new-place', 'ep-old-place'] }));
    try {
      const { default: config } = await import('../../next.config');
      expect(config.env?.PRODUCTION_DATABASE_HOST).toBe('ep-new-place');
    } finally {
      vi.doUnmock('../../scripts/lib/production-hosts.cjs');
      vi.resetModules();
    }
  });

  it('and the app accepts it: an address on that host is production', () => {
    const marker = loadProductionHosts()[0]!;
    expect(databaseIdentity(at(`${marker}-zz12-pooler.example.test`), marker)).toBe('production');
  });
});

describe('which bucket is production’s', () => {
  // The name the two suites of the clean-up use for their double is their own copy:
  // were the real constant changed, a UAT app would be let into the shared bucket
  // with every other test green.
  it('lib/r2.ts names the shared bucket, and an app with no R2_BUCKET of its own uses it', async () => {
    vi.stubEnv('R2_BUCKET', undefined);
    vi.resetModules();
    const { PRODUCTION_PHOTO_BUCKET, R2_BUCKET } = await import('@/lib/r2');
    expect(PRODUCTION_PHOTO_BUCKET).toBe('nmwc-photos');
    expect(
      photoGcPermission({ database: 'other', bucket: R2_BUCKET, productionBucket: PRODUCTION_PHOTO_BUCKET, productionDeployment: false })
    ).toEqual({ delete: false, reason: 'not-production' });
  });
});

describe('photoGcPermission: every combination', () => {
  const ask = (database: DatabaseIdentity, bucket: 'shared' | 'own', productionDeployment: boolean) => {
    try {
      const p = photoGcPermission({
        database,
        bucket: bucket === 'shared' ? 'nmwc-photos' : 'nmwc-photos-uat',
        productionBucket: 'nmwc-photos',
        productionDeployment,
      });
      return p.delete ? 'deletes' : `skipped: ${p.reason}`;
    } catch (err) {
      expect(err).toBeInstanceOf(PhotoGcRefusal);
      return 'fails';
    }
  };

  it.each<[DatabaseIdentity, 'shared' | 'own', boolean, string]>([
    ['production', 'shared', true, 'deletes'],
    ['production', 'shared', false, 'deletes'],
    ['other', 'shared', false, 'skipped: not-production'],
    ['other', 'own', false, 'deletes'],
    // Nothing below is a set-up anybody chose: red, not a quiet skip.
    ['other', 'shared', true, 'fails'],
    ['other', 'own', true, 'fails'],
    ['production', 'own', true, 'fails'],
    ['production', 'own', false, 'fails'],
    ['unknown', 'shared', true, 'fails'],
    ['unknown', 'shared', false, 'fails'],
    ['unknown', 'own', true, 'fails'],
    ['unknown', 'own', false, 'fails'],
  ])('%s database, %s bucket, production deployment %s: %s', (database, bucket, productionDeployment, want) => {
    expect(ask(database, bucket, productionDeployment)).toBe(want);
  });

  it('only production’s database ever deletes from production’s bucket', () => {
    for (const database of ['production', 'other', 'unknown'] as const) {
      for (const deployment of [true, false]) {
        if (ask(database, 'shared', deployment) === 'deletes') expect(database).toBe('production');
      }
    }
  });

  it('a refusal says what to look at, and names no host', () => {
    const why = (database: DatabaseIdentity) => {
      try {
        photoGcPermission({ database, bucket: 'nmwc-photos', productionBucket: 'nmwc-photos', productionDeployment: true });
        return '';
      } catch (err) {
        return (err as Error).message;
      }
    };
    for (const database of ['other', 'unknown'] as const) {
      expect(why(database)).toContain('nothing was deleted');
      expect(why(database)).toContain('config/production-hosts.txt');
      expect(why(database)).not.toContain(loadProductionHosts()[0]);
    }
  });
});

describe('what /api/health says about the run', () => {
  const now = new Date('2026-12-20T04:00:00.000Z');
  const health = (lastOk: boolean, lastError: string | null, lastDetail?: unknown) => {
    const others = ['sla-escalate', 'keep-warm', 'retention-sweep', 'email-drain', 'db-backup', 'integrity-watch', 'qareen-morning'];
    const row = (key: string, ok: boolean) => ({ key, lastRunAt: new Date(now.getTime() - 60_000), lastOk: ok, lastError, runs: 1, failures: ok ? 0 : 1 });
    const jobs = heartbeatReport([...others.map((k) => row(k, true)), { ...row('photo-gc', lastOk), lastDetail }], now);
    return evaluateHealth({ checks: { db: 'ok' }, jobs, production: false });
  };

  it('skipped because the database is not production’s: an ordinary finished run, no warning', () => {
    expect(health(true, null)).toMatchObject({ status: 'ok', httpStatus: 200, warnings: [] });
  });

  it('a photo kept because a live customer or shop still shows it: a warning that names the count, and no page', () => {
    const kept = { deleted: 12, stillUsed: 1, notPhotoKeys: 0, behind: false };
    expect(health(true, null, kept)).toMatchObject({ status: 'warn', httpStatus: 200, warnings: ['photo-gc:stillUsed'] });
    expect(health(true, null, { ...kept, stillUsed: 0 })).toMatchObject({ status: 'ok', warnings: [] });
  });

  it('refused because something does not add up: a warning that names the job, and no page', () => {
    expect(health(false, 'photo clean-up refused')).toMatchObject({ status: 'warn', httpStatus: 200, warnings: ['photo-gc:failed'] });
  });
});
