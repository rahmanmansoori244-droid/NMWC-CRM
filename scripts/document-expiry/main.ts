import { createRequire } from 'node:module';
import path from 'node:path';
import { statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { prisma } from '../../lib/db';
import { openCache } from './adapter';
import { run } from './worker';
import { digest, DOCUMENT_EXPIRY_NOTIFY_ENABLED } from './policy';

async function main() {
  const env = process.env;
  if (env.EXPIRY_MODE !== 'preview' && env.EXPIRY_MODE !== 'notify') {
    console.log('Document reader disabled');
    return;
  }
  if (env.EXPIRY_MODE === 'notify' && !DOCUMENT_EXPIRY_NOTIFY_ENABLED)
    throw new Error('Notify mode is switched off in this build');
  function required(key: string) {
    const value = env[key]?.trim();
    if (!value) throw new Error('Configuration missing');
    return value;
  }
  const guard = createRequire(path.resolve('package.json'))('./scripts/lib/production-hosts.cjs');
  const markers = guard.loadProductionHosts();
  if (!markers.length) throw new Error('Production marker configuration missing');
  const production = guard.productionMarkerIn(required('DATABASE_URL'), markers);
  if (production && env.EXPIRY_PRODUCTION_APPROVED !== 'yes')
    throw new Error('Production worker disabled');
  const host = new URL(required('DATABASE_URL')).hostname;
  if (
    host !== required('EXPIRY_EXPECTED_HOST') ||
    required('R2_BUCKET') !== required('EXPIRY_EXPECTED_BUCKET')
  )
    throw new Error('Environment mismatch');
  const binary = required('EXPIRY_PYTHON'),
    file = required('EXPIRY_STATE');
  const recipients = [
    ...new Set(
      required('EXPIRY_RECIPIENT_IDS')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    ),
  ];
  const actorId = required('EXPIRY_AUDIT_ACTOR_ID');
  const limit = Number(env.EXPIRY_PAGE_BUDGET ?? 100),
    cap = Number(env.EXPIRY_NOTICE_BUDGET ?? 100);
  if (
    !path.isAbsolute(file) ||
    !path.isAbsolute(binary) ||
    !recipients.length ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 5000 ||
    !Number.isInteger(cap) ||
    cap < recipients.length ||
    cap > 5000
  )
    throw new Error('Invalid settings');
  if ((statSync(path.dirname(file)).mode & 0o077) !== 0)
    throw new Error('Private state directory required');
  process.umask(0o077);
  const langs = execFileSync('tesseract', ['--list-langs'], { encoding: 'utf8', timeout: 10000 });
  if (!/^eng$/m.test(langs)) throw new Error('English OCR required');
  execFileSync(binary, ['-I', '-B', '-c', 'import PIL, numpy'], {
    timeout: 15000,
    stdio: 'ignore',
    env: { NODE_ENV: 'production', PATH: env.PATH },
  });
  const ids = [...new Set([...recipients, actorId])];
  if (
    (await prisma.user.count({
      where: {
        id: { in: ids },
        isActive: true,
        isTest: false,
        mustChangePassword: false,
        role: 'STEWARD',
      },
    })) !== ids.length
  )
    throw new Error('Steward configuration');
  const cache = openCache(file);
  try {
    const stats = await run(
      {
        actorId,
        binary,
        recipients,
        send: env.EXPIRY_MODE === 'notify',
        limit,
        cap,
        namespace: digest(host, env.R2_BUCKET),
      },
      cache
    );
    console.log(JSON.stringify(stats));
    if (stats.failed || stats.deferred || stats.changed) process.exitCode = 2;
  } finally {
    cache.close();
  }
}
main()
  .catch(() => {
    console.error(
      'Document expiry run failed. Check worker settings, dependencies and connectivity.'
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
