// @vitest-environment node
/**
 * Renewed credit papers (owner decisions 2026-12-19), structural: a renewal that
 * is not recognised is approved as an ordinary update and files nothing, so what
 * marks one is written and compared in lib/renewed-papers.ts alone. Everything
 * else asks readRenewedPapers or carriesRenewedPaper, or filters with
 * lib/renewed-papers-db.ts. Comments are stripped first.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { stripComments } from '../support/strip-comments';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name) ? [p.split(path.sep).join('/')] : [];
  });
}

/** The marker spelled out where an entry's action is written or compared, or in a SQL literal. */
const SPELLED = /\baction\b["'`\]]*\s*(?::|={2,3}|!={1,2})\s*["'`]RENEWED_PAPER["'`]/;

describe('what marks a renewed paper is in one file', () => {
  it('no other file writes or compares the action by its text', () => {
    const offenders = ['app', 'components', 'lib', 'services']
      .flatMap(walk)
      .filter((f) => SPELLED.test(stripComments(readFileSync(f, 'utf8'), f)));
    expect(offenders).toEqual([]);
  });

  it('the pattern finds each way it could be spelled', () => {
    for (const bad of [
      `{ v: 1, action: 'RENEWED_PAPER', kind }`,
      `if (entry.action === 'RENEWED_PAPER') return;`,
      `e['action'] !== "RENEWED_PAPER"`,
      `"attachmentChanges" @> '[{"action":"RENEWED_PAPER"}]'::jsonb`,
    ]) {
      expect(SPELLED.test(bad), bad).toBe(true);
    }
    expect(SPELLED.test('action: RENEWED_PAPER_ACTION')).toBe(false);
  });

  it("every gated integration suite of it runs in CI's db-tests job", () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8').replace(/\r\n/g, '\n');
    const start = ci.indexOf('\n  db-tests:\n');
    expect(start, 'the db-tests job').toBeGreaterThan(0);
    const rest = ci.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
    const job = next === -1 ? rest : rest.slice(0, next + 1);
    const gates = readdirSync('tests/integration')
      .filter((f) => /renew/.test(f))
      .flatMap((f) =>
        [...readFileSync(path.join('tests/integration', f), 'utf8').matchAll(/process\.env\.(RUN_[A-Z_]+)/g)].map((m) => m[1]!)
      );
    expect(gates).toContain('RUN_RENEWED_PAPERS');
    for (const g of new Set(gates)) expect(job, g).toMatch(new RegExp(`^\\s+${g}: '1'$`, 'm'));
  });
});
