// @vitest-environment node
/**
 * F1 (2026-10-05): the salesman-request notifications are written where they
 * commit with the request, and nowhere else.
 *
 * Structural, because the defects this guards are of the "nobody called it" and
 * "called it in the wrong place" kind (CLAUDE.md, Tests):
 *   - CREATE, CLOSE, REACTIVATION and PAPER_RENEWAL write their rows on the
 *     transaction that writes the request, so a refused insert or a lost race
 *     leaves none;
 *   - UPDATE writes them after its autocommitted insert, inside the existing
 *     best-effort try (a notify failure must never fail a committed submit), for
 *     a salesman's non-draft submit only;
 *   - no decision path (approve, reject, reactivation decisions, bulk) writes
 *     them: edit-approval-service.test.ts pins exactly one notifyUsers on an
 *     UPDATE final approval, and the owner asked for the salesman's actions only.
 * Comments are stripped first: a comment quoting a call is not a call.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { stripComments } from '../support/strip-comments';

const src = (path: string) => stripComments(readFileSync(path, 'utf8'), path);

/** The text of one top-level `async function name(` up to the next one. */
function fnBody(s: string, name: string): string {
  const start = s.indexOf(`async function ${name}(`);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  const next = s.indexOf('\nasync function ', start + 1);
  return s.slice(start, next === -1 ? undefined : next);
}

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p.replace(/\\/g, '/'));
  }
  return out;
}

describe('where the hierarchy is told of a salesman request', () => {
  // The fifth, owner decisions 2026-12-19: a salesman's renewed credit paper.
  it('exactly five call sites, all in the salesman submit paths', () => {
    const sites = ['app', 'lib', 'services', 'components']
      .flatMap(files)
      .flatMap((f) => (src(f).match(/\bnotifySalesmanRequest\(/g) ?? []).map(() => f))
      .filter((f) => f !== 'lib/notify-hierarchy.ts');
    expect(sites.sort()).toEqual([
      'services/creates.ts',
      'services/edits.ts',
      'services/paper-renewals.ts',
      'services/reactivations.ts',
      'services/reactivations.ts',
    ]);
  });

  it('CREATE: on the submit transaction, after the existing first-step row', () => {
    const s = fnBody(src('services/creates.ts'), 'submitCreateOnce');
    // Gap 24: the transaction opens through withChangeContext (lib/change-context.ts).
    const tx = s.indexOf('withChangeContext(prisma,');
    const firstStep = s.indexOf("kind: 'EDIT_SUBMITTED'");
    const call = s.indexOf('notifySalesmanRequest(tx, {');
    const txEnd = s.indexOf('}, { timeout: 20_000');
    expect(tx).toBeGreaterThan(-1);
    expect(firstStep).toBeGreaterThan(tx);
    expect(call).toBeGreaterThan(firstStep);
    expect(txEnd).toBeGreaterThan(call);
    expect(s.slice(call, call + 300)).toMatch(/event: 'CREATE'/);
    expect(s.slice(call, call + 400)).toMatch(/alreadyTold: audience/);
  });

  it.each([
    ['requestReactivationOnce', 'REACTIVATION', 'reactivate'],
    ['markBranchClosedOnce', 'CLOSE', 'close'],
  ])('%s: the insert and its rows in one transaction; the P2002 translated outside it', (fn, event, kind) => {
    const s = fnBody(src('services/reactivations.ts'), fn);
    // Gap 24: the transaction opens through withChangeContext (lib/change-context.ts).
    const tx = s.indexOf('withChangeContext(prisma,');
    const insert = s.indexOf('tx.customerEdit.create(');
    const call = s.indexOf('notifySalesmanRequest(tx, {');
    // Gap 37: the transaction waits on the customer lock with the direct write's budget.
    const conflict = s.indexOf(`}, LOCKED_SUBMIT_TX).catch((err: unknown) =>`);
    expect(tx, 'transaction').toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(tx);
    expect(call).toBeGreaterThan(insert);
    expect(conflict).toBeGreaterThan(call);
    expect(s.slice(conflict, conflict + 200)).toContain(`openEditConflict(err, me.id, branch.customerId, { kind: '${kind}'`);
    expect(s.slice(call, call + 300)).toContain(`event: '${event}'`);
    // The pooled client never writes this request: everything goes through tx.
    expect(s).not.toMatch(/\bprisma\.customerEdit\.create\(/);
    // The salesman's free-text reason is the request's, never a notification's.
    expect(s.slice(call, s.indexOf('return e;', call))).not.toMatch(/\breason\b/);
  });

  it('PAPER_RENEWAL: the insert, its pages and its rows in one transaction, for a salesman only', () => {
    const s = fnBody(src('services/paper-renewals.ts'), 'submitPaperRenewalOnce');
    const tx = s.indexOf('withChangeContext(prisma,');
    const insert = s.indexOf('tx.customerEdit.create(');
    const claim = s.indexOf('tx.attachment.updateMany(');
    const salesman = s.indexOf('if (role === Role.SALESMAN) {', claim);
    const call = s.indexOf('notifySalesmanRequest(tx, {', salesman);
    // A Manager's own is no salesman request: the step it starts at is told.
    const manager = s.indexOf('resolveStepAudience(', call);
    const told = s.indexOf('notifyUsers(tx, audience, {', manager);
    // The P2002 is translated outside the transaction it refused.
    const conflict = s.indexOf('}, LOCKED_SUBMIT_TX).catch(async (err: unknown) =>', told);
    expect(tx, 'transaction').toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(tx);
    expect(claim).toBeGreaterThan(insert);
    expect(salesman).toBeGreaterThan(claim);
    expect(call).toBeGreaterThan(salesman);
    expect(manager).toBeGreaterThan(call);
    expect(told).toBeGreaterThan(manager);
    expect(conflict).toBeGreaterThan(told);
    expect(s.slice(conflict)).toContain('if (!isUniqueViolation(err)) throw err;');
    expect(s.slice(call, call + 100)).toContain("event: 'PAPER_RENEWAL'");
    // The pooled client never writes this request: everything goes through tx.
    expect(s).not.toMatch(/\bprisma\.(customerEdit|attachment|notification)\.(create|createMany|update|updateMany)\(/);
  });

  it('UPDATE: after the insert has committed, inside the best-effort try, for a salesman only', () => {
    const s = fnBody(src('services/edits.ts'), 'submitEditOnce');
    // Gap 19 (lossless paths): the insert commits with its evidence row, in its
    // own transaction; the notification still comes after, never inside it.
    const insert = s.indexOf('edit = await withChangeContext(prisma, cause, async (tx) => {');
    const committed = s.indexOf('const e = await tx.customerEdit.create({ data: submitted });', insert);
    expect(committed, 'the insert, inside that transaction').toBeGreaterThan(insert);
    const guard = s.indexOf('if (!isDraft) {', insert);
    const tryAt = s.indexOf('try {', guard);
    const salesman = s.indexOf('if (me.role === Role.SALESMAN) {', tryAt);
    const call = s.indexOf('notifySalesmanRequest(prisma, {', salesman);
    const caught = s.indexOf("'edit.submit.notify_failed'", call);
    for (const [name, at] of Object.entries({ insert, guard, tryAt, salesman, call, caught })) {
      expect(at, name).toBeGreaterThan(-1);
    }
    expect(s.slice(call, call + 300)).toContain("event: 'UPDATE'");
    expect(s.slice(call, call + 600)).toContain('alreadyTold: firstAudience');
  });

  it('no decision path writes them', () => {
    const edits = src('services/edits.ts');
    for (const fn of ['approveEditCore', 'rejectEditCore']) {
      expect(fnBody(edits, fn), fn).not.toContain('notifySalesmanRequest');
    }
    const reacts = src('services/reactivations.ts');
    for (const fn of ['approveReactivationCore', 'rejectReactivationCore']) {
      expect(fnBody(reacts, fn), fn).not.toContain('notifySalesmanRequest');
    }
  });

  it('the hierarchy module writes only through notifyUsers, and never imports the e-mail code', () => {
    const s = src('lib/notify-hierarchy.ts');
    expect(s).not.toMatch(/\.notification\.(create|createMany|update|updateMany)\(/);
    expect(s).toMatch(/\bnotifyUsers\(db, audience\.mustAct,/);
    expect(s).toMatch(/\bnotifyUsers\(db, audience\.fyi,/);
    expect(s).not.toMatch(/from '\.\/email|from '@\/lib\/email/);
  });
});
