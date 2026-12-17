// @vitest-environment node
/**
 * Structural pins on the document-expiry worker's source (comments stripped, as
 * CLAUDE.md requires for a guard on source text):
 *
 *  - storage: only GetObjectCommand appears, the worker builds its own client
 *    from its own EXPIRY_R2_* settings and never imports lib/r2.ts or reads the
 *    application's R2_* variables;
 *  - the production photo bucket constant is lib/r2.ts's default;
 *  - nothing reaches the application's database client: worker.ts, adapter.ts
 *    and policy.ts import only pure modules, and the database URL is
 *    EXPIRY_DATABASE_URL only.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { stripComments } from '../support/strip-comments';
import { PRODUCTION_PHOTO_BUCKET } from '../../scripts/document-expiry/policy';

const DIR = 'scripts/document-expiry';
const files = readdirSync(DIR)
  .filter((f) => /\.ts$/.test(f))
  .map((f) => `${DIR}/${f}`);
const code = (f: string) => stripComments(readFileSync(f, 'utf8'), f);
const imports = (f: string) =>
  [...code(f).matchAll(/(?:\bfrom\s*|\bimport\(\s*|\brequire\(\s*)['"]([^'"]+)['"]/g)].map(
    (m) => m[1]!
  );

describe('the worker reads storage and nothing else', () => {
  it('finds the worker source (the scan is not silently empty)', () => {
    expect(files.sort()).toEqual([
      `${DIR}/adapter.ts`,
      `${DIR}/main.ts`,
      `${DIR}/policy.ts`,
      `${DIR}/worker.ts`,
    ]);
  });

  it('only GetObjectCommand appears among the storage commands', () => {
    const commands = new Set(
      files.flatMap((f) => [...code(f).matchAll(/\b[A-Z][A-Za-z0-9]*Command\b/g)].map((m) => m[0]))
    );
    expect([...commands]).toEqual(['GetObjectCommand']);
    // The scan would see another one (a guard that can only pass passes for the wrong reason).
    expect('new PutObjectCommand({})'.match(/\b[A-Z][A-Za-z0-9]*Command\b/g)).toEqual([
      'PutObjectCommand',
    ]);
  });

  it('builds its own client from EXPIRY_R2_*, never lib/r2.ts or the application R2_* settings', () => {
    for (const f of files) {
      expect(imports(f), f).not.toContain('../../lib/r2');
      expect(code(f), f).not.toMatch(
        /(?<![A-Z_])R2_(?:ACCOUNT_ID|ACCESS_KEY_ID|SECRET_ACCESS_KEY|BUCKET)\b/
      );
    }
    const main = code(`${DIR}/main.ts`);
    for (const v of [
      'EXPIRY_R2_ACCOUNT_ID',
      'EXPIRY_R2_ACCESS_KEY_ID',
      'EXPIRY_R2_SECRET_ACCESS_KEY',
      'EXPIRY_R2_BUCKET',
    ])
      expect(main).toContain(`'${v}'`);
  });

  it('the production photo bucket constant is lib/r2.ts default bucket', () => {
    const r2 = code('lib/r2.ts');
    const m = /export const R2_BUCKET = process\.env\.R2_BUCKET \?\? '([^']+)'/.exec(r2);
    expect(m, 'lib/r2.ts no longer has its default bucket literal').not.toBeNull();
    expect(PRODUCTION_PHOTO_BUCKET).toBe(m![1]);
  });
});

describe('the worker opens its own database, behind the guard', () => {
  const FORBIDDEN = ['lib/db', 'lib/audit', 'lib/access', 'lib/notifications', 'lib/r2'];
  const ALLOWED = new Set([
    '../../lib/credit-documents',
    '../../lib/photo-mime',
    '../../lib/tz',
    '../../lib/cr',
    '../../lib/change-context',
  ]);

  it.each(['worker.ts', 'adapter.ts', 'policy.ts'])('%s imports only pure modules', (name) => {
    const f = `${DIR}/${name}`;
    for (const spec of imports(f)) {
      for (const bad of FORBIDDEN)
        expect(spec, `${f} imports ${spec}`).not.toMatch(new RegExp(`${bad}$`));
      if (spec.includes('lib/')) expect(ALLOWED.has(spec), `${f} imports ${spec}`).toBe(true);
      if (spec === '@prisma/client') {
        // Types only: the client is handed in by main.ts.
        expect(code(f)).toMatch(/import type \{[^}]*\} from '@prisma\/client'/);
      }
    }
  });

  it('main.ts reads its database only from EXPIRY_DATABASE_URL', () => {
    const main = code(`${DIR}/main.ts`);
    expect(main).toContain("'EXPIRY_DATABASE_URL'");
    expect(main).not.toMatch(/\b(?:DATABASE_URL|DIRECT_URL)\b(?<!EXPIRY_DATABASE_URL)/);
    for (const old of [
      'EXPIRY_PRODUCTION_APPROVED',
      'EXPIRY_EXPECTED_HOST',
      'EXPIRY_EXPECTED_BUCKET',
    ])
      for (const f of files) expect(code(f), f).not.toContain(old);
  });
});
