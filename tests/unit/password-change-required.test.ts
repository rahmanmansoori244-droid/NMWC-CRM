// @vitest-environment node
/**
 * F15 / X-AUTH-1 — a session that must still change its password (AUTH-09) can
 * run nothing but the password change and sign-out.
 *
 * Before: the only enforcement was the Edge middleware's path check, which lets
 * /profile/change-password through. That page's form imported its action from
 * services/users.ts, so Next registered createUser / toggleUserActive /
 * resetPassword / updateUserRole in the page's action worker, and a flagged
 * Manager or Steward could POST them to that path. None of the actions, route
 * handlers or service guards looked at the flag.
 *
 * This file proves the fix by BEHAVIOUR: every export of every 'use server'
 * module in services/ — found by reading the directory, so a new module is
 * covered the day it is added — answers a flagged session with
 * PASSWORD_CHANGE_REQUIRED and touches the database not at all; so does every
 * route handler that acts for a user. The password change and sign-out still
 * work. tests/unit/actor-guard.test.ts pins the structure that keeps it so.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { stripComments } from '../support/strip-comments';

type StoredUser = { id: string; username?: string; passwordHash: string; mustChangePassword: boolean };

const h = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown> },
  /** Every database call, as "model.method". The flagged sweep expects none. */
  calls: [] as string[],
  users: new Map<string, StoredUser>(),
  userUpdates: [] as Array<{ where: { id: string }; data: Record<string, unknown> }>,
  audits: [] as Array<{ tx: boolean; reason?: string }>,
  signIn: vi.fn(),
  signOut: vi.fn(),
  /** bcrypt comparisons made (finding 22: candidates tested per attempt). */
  compares: 0,
  /** The durable limiter's store cannot be reached: every raw query throws. */
  limiterDown: false,
}));

vi.mock('@/lib/auth', () => ({
  auth: async () => h.session,
  signIn: h.signIn,
  signOut: h.signOut,
}));
// next-auth's own entry imports `next/server` in a form vitest's node resolver
// refuses; the two error classes it re-exports come from @auth/core/errors.
vi.mock('next-auth', async () => {
  const errors = await import('@auth/core/errors');
  return { AuthError: errors.AuthError, CredentialsSignin: errors.CredentialsSignin };
});
vi.mock('next/cache', () => ({
  revalidatePath: () => {},
  revalidateTag: () => {},
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock('bcryptjs', () => {
  const compare = async (plain: string, hash: string) => {
    h.compares += 1;
    return hash === `hash:${plain}`;
  };
  const hash = async (plain: string) => `hash:${plain}`;
  return { default: { compare, hash }, compare, hash };
});
vi.mock('@/lib/audit', () => ({
  getAuditEnvelope: async (actorId: string) => ({ actorId, ip: null, userAgent: null }),
  systemAuditEnvelope: (actorId: string) => ({ actorId, ip: null, userAgent: null }),
  writeAudit: async (tx: unknown, _env: unknown, p: { reason?: string }) => {
    h.calls.push('auditLog.create');
    h.audits.push({ tx: tx != null, reason: p.reason });
  },
}));
vi.mock('@/lib/db', () => {
  const answers: Record<string, (args: never) => unknown> = {
    'user.findUniqueOrThrow': ({ where }: { where: { id: string } }) => {
      const u = h.users.get(where.id);
      if (!u) throw new Error('not found');
      return u;
    },
    'user.update': (args: { where: { id: string }; data: Record<string, unknown> }) => {
      h.userUpdates.push(args);
      return { id: args.where.id, ...args.data };
    },
    'passwordHistory.findMany': () => [],
  };
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, method) => async (args: never) => {
          h.calls.push(`${name}.${String(method)}`);
          const answer = answers[`${name}.${String(method)}`];
          return answer ? answer(args) : null;
        },
      }
    );
  const prisma: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === 'then') return undefined;
        if (prop === '$transaction') {
          return async (arg: unknown) => {
            h.calls.push('$transaction');
            return typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]);
          };
        }
        if (typeof prop === 'string' && prop.startsWith('$')) {
          return async () => {
            h.calls.push(prop);
            if (h.limiterDown && prop === '$queryRaw') throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
            return [];
          };
        }
        return model(String(prop));
      },
    }
  );
  return { prisma, directPrisma: prisma };
});

import { PasswordChangeRequiredError } from '@/lib/errors';

const SAVED_BACKEND = process.env.RATE_LIMIT_BACKEND;
process.env.RATE_LIMIT_BACKEND = 'memory';
afterAll(() => {
  if (SAVED_BACKEND === undefined) delete process.env.RATE_LIMIT_BACKEND;
  else process.env.RATE_LIMIT_BACKEND = SAVED_BACKEND;
});

const flagged = (role: string) => ({
  user: { id: 'u-flagged', role, username: `${role.toLowerCase()}.x`, mustChangePassword: true },
});

beforeEach(() => {
  h.session = null;
  h.calls = [];
  h.users.clear();
  h.userUpdates = [];
  h.audits = [];
  h.signIn.mockReset().mockResolvedValue('/');
  h.signOut.mockReset().mockResolvedValue(undefined);
});

/** The 'use server' modules in services/, read from disk — never a hand-kept list. */
const SERVICES = path.resolve('services');
const serverModules = readdirSync(SERVICES)
  .filter((f) => f.endsWith('.ts'))
  .filter((f) => /^\s*['"]use server['"]/.test(stripComments(readFileSync(path.join(SERVICES, f), 'utf8'))));

/** The one export a flagged session may run. */
const EXEMPT = new Set(['changeOwnPasswordAction']);
/**
 * Exports that act for nobody: no session, no database. services/imports.ts
 * re-exports the pure code formatter from lib/codes.ts, which makes it callable
 * as a server action by anyone — harmless (it formats two numbers), but it is
 * held to "touches no database" below rather than skipped.
 */
const PURE = new Set(['formatCustomerCode']);

async function exportedActions(): Promise<Array<[string, (...a: unknown[]) => Promise<unknown>]>> {
  const out: Array<[string, (...a: unknown[]) => Promise<unknown>]> = [];
  for (const f of serverModules) {
    const mod = (await import(path.join(SERVICES, f))) as Record<string, unknown>;
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value === 'function') out.push([`${f}:${name}`, value as (...a: unknown[]) => Promise<unknown>]);
    }
  }
  return out;
}

/**
 * The first import of a module loads its whole import graph (every services/
 * module; the photo presign route brings the S3 SDK). Under a full parallel run
 * on Windows that alone took 3.6 s for the services and 6.5 s for the presign
 * route, and the presign case failed as a 5 s timeout. That is load time, not the
 * refusal under test, so it is paid in a beforeAll with its own budget and each
 * case below times only the calls it makes.
 */
const LOAD_TIMEOUT = 120_000;

/** Call it the way a hand-crafted POST would, and return the answer or what it threw. */
async function outcome(fn: (...a: unknown[]) => Promise<unknown>): Promise<unknown> {
  const fd = new FormData();
  fd.set('userId', 'ckabc0000000000000000000a');
  fd.set('username', 'puppet');
  try {
    return await fn(fd);
  } catch (err) {
    return err;
  }
}

describe('every server action refuses a session that must change its password', () => {
  let actions: Awaited<ReturnType<typeof exportedActions>> = [];
  beforeAll(async () => {
    actions = await exportedActions();
  }, LOAD_TIMEOUT);

  it('found the modules and the actions to check — the sweep cannot pass on nothing', async () => {
    expect(serverModules).toEqual(expect.arrayContaining(['users.ts', 'routes.ts', 'edits.ts', 'password.ts']));
    const names = actions.map(([n]) => n);
    expect(names.length).toBeGreaterThan(40);
    // The four the change-password worker used to carry.
    for (const a of ['createUserAction', 'toggleUserActiveAction', 'resetPasswordAction', 'updateUserRoleAction']) {
      expect(names).toContain(`users.ts:${a}`);
    }
    expect(names).toContain('password.ts:changeOwnPasswordAction');
  });

  it.each(['MANAGER', 'STEWARD', 'SALESMAN'])(
    'a flagged %s gets PASSWORD_CHANGE_REQUIRED from every action, and nothing reaches the database',
    async (role) => {
      const checked: string[] = [];
      for (const [name, fn] of actions) {
        if (EXEMPT.has(name.split(':')[1]!)) continue;
        h.session = flagged(role);
        h.calls = [];
        const out = await outcome(fn);
        if (PURE.has(name.split(':')[1]!)) {
          expect(h.calls, `${name} touched the database`).toEqual([]);
          continue;
        }
        if (out instanceof Error) {
          // The three exports that are also read by pages throw rather than answer.
          expect(out, name).toBeInstanceOf(PasswordChangeRequiredError);
        } else {
          expect(out, name).toMatchObject({ ok: false, code: 'PASSWORD_CHANGE_REQUIRED' });
        }
        expect(h.calls, `${name} touched the database`).toEqual([]);
        checked.push(name);
      }
      expect(checked.length).toBeGreaterThan(40);
    }
  );

  it('the same admin action runs past the guard once the flag is clear (the refusal is the flag, not the role)', async () => {
    const { createUserAction } = await import('@/services/users');
    h.session = { user: { ...flagged('STEWARD').user, mustChangePassword: false } };
    const res = await createUserAction(new FormData());
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('VALIDATION_FAILED');
  });

  it('a session object without the flag at all is treated as not flagged', async () => {
    const { createUserAction } = await import('@/services/users');
    h.session = { user: { id: 'u1', role: 'STEWARD', username: 's' } };
    const res = await createUserAction(new FormData());
    if (!res.ok) expect(res.code).toBe('VALIDATION_FAILED');
  });

  it('signed out is still "Not signed in." (FORBIDDEN), as before', async () => {
    const { createUserAction } = await import('@/services/users');
    h.session = null;
    expect(await createUserAction(new FormData())).toEqual({
      ok: false,
      code: 'FORBIDDEN',
      message: 'Not signed in.',
    });
  });
});

describe('the two ways out still work for a flagged session', () => {
  it('changeOwnPasswordAction changes the password and clears the flag', async () => {
    const { changeOwnPasswordAction } = await import('@/services/password');
    h.session = flagged('MANAGER');
    h.users.set('u-flagged', { id: 'u-flagged', passwordHash: 'hash:Initial-Shared-1', mustChangePassword: true });
    const fd = new FormData();
    fd.set('currentPassword', 'Initial-Shared-1');
    fd.set('newPassword', 'A-new-password-2026');
    const res = await changeOwnPasswordAction(fd);
    expect(res).toEqual({ ok: true, data: { renewed: true } });
    expect(h.userUpdates).toHaveLength(1);
    expect(h.userUpdates[0]!.data).toMatchObject({
      passwordHash: 'hash:A-new-password-2026',
      mustChangePassword: false,
    });
    expect(h.audits).toEqual([{ tx: true, reason: 'self_password_change' }]);
  });

  it('changeOwnPasswordAction refuses a confirmation that differs, before reading anything', async () => {
    // The form compares the two before posting; this is the server's own check
    // for a post that skipped it. A typo saved here locks the user out.
    const { changeOwnPasswordAction } = await import('@/services/password');
    h.session = flagged('SALESMAN');
    h.users.set('u-flagged', { id: 'u-flagged', passwordHash: 'hash:Initial-Shared-1', mustChangePassword: true });
    const fd = new FormData();
    fd.set('currentPassword', 'Initial-Shared-1');
    fd.set('newPassword', 'A-new-password-2026');
    fd.set('confirmNewPassword', 'A-new-pasword-2026');
    const res = await changeOwnPasswordAction(fd);
    expect(res).toMatchObject({
      ok: false,
      code: 'VALIDATION_FAILED',
      fields: { confirmNewPassword: 'The two new passwords do not match.' },
    });
    expect(h.calls).toEqual([]);
    expect(h.userUpdates).toEqual([]);
  });

  it('changeOwnPasswordAction with a matching confirmation changes the password as before', async () => {
    const { changeOwnPasswordAction } = await import('@/services/password');
    h.session = flagged('SALESMAN');
    h.users.set('u-flagged', { id: 'u-flagged', passwordHash: 'hash:Initial-Shared-1', mustChangePassword: true });
    const fd = new FormData();
    fd.set('currentPassword', 'Initial-Shared-1');
    fd.set('newPassword', 'A-new-password-2026');
    fd.set('confirmNewPassword', 'A-new-password-2026');
    expect(await changeOwnPasswordAction(fd)).toEqual({ ok: true, data: { renewed: true } });
    expect(h.userUpdates).toHaveLength(1);
    expect(h.userUpdates[0]!.data).toMatchObject({
      passwordHash: 'hash:A-new-password-2026',
      mustChangePassword: false,
    });
  });

  it('changeOwnPasswordAction gives this browser a new session, signed in with the new password, after the commit', async () => {
    // Launch review: the cookie that made the change kept mustChangePassword, and
    // an iat older than the revocation, until the 5-minute freshness check, so
    // every tap went back to the forced page. It is replaced in the same response.
    const { changeOwnPasswordAction } = await import('@/services/password');
    h.session = flagged('SALESMAN');
    h.users.set('u-flagged', {
      id: 'u-flagged',
      username: 'c4',
      passwordHash: 'hash:Initial-Shared-1',
      mustChangePassword: true,
    });
    let committedFirst = false;
    h.signIn.mockImplementation(async () => {
      committedFirst = h.userUpdates.length === 1 && h.audits.length === 1;
      return '/';
    });
    const fd = new FormData();
    fd.set('currentPassword', 'Initial-Shared-1');
    fd.set('newPassword', 'A-new-password-2026');
    fd.set('confirmNewPassword', 'A-new-password-2026');
    expect(await changeOwnPasswordAction(fd)).toEqual({ ok: true, data: { renewed: true } });
    expect(h.signIn).toHaveBeenCalledTimes(1);
    expect(h.signIn).toHaveBeenCalledWith('credentials', {
      username: 'c4',
      password: 'A-new-password-2026',
      redirect: false,
    });
    expect(committedFirst).toBe(true);
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it('a renewal that is refused clears the cookie instead and says so (renewed: false); the change still stands', async () => {
    const { changeOwnPasswordAction } = await import('@/services/password');
    h.session = flagged('MANAGER');
    h.users.set('u-flagged', {
      id: 'u-flagged',
      username: 'manager.x',
      passwordHash: 'hash:Initial-Shared-1',
      mustChangePassword: true,
    });
    h.signIn.mockRejectedValue(new Error('throttled'));
    const fd = new FormData();
    fd.set('currentPassword', 'Initial-Shared-1');
    fd.set('newPassword', 'A-new-password-2026');
    expect(await changeOwnPasswordAction(fd)).toEqual({ ok: true, data: { renewed: false } });
    expect(h.userUpdates[0]!.data).toMatchObject({ mustChangePassword: false });
    expect(h.signOut).toHaveBeenCalledWith({ redirect: false });

    // Neither could be done: still the change's answer, not an error.
    h.userUpdates = [];
    h.users.set('u-flagged', {
      id: 'u-flagged',
      username: 'manager.x',
      passwordHash: 'hash:A-new-password-2026',
      mustChangePassword: false,
    });
    h.signOut.mockRejectedValue(new Error('no cookies here'));
    const again = new FormData();
    again.set('currentPassword', 'A-new-password-2026');
    again.set('newPassword', 'Another-new-password-2026');
    expect(await changeOwnPasswordAction(again)).toEqual({ ok: true, data: { renewed: false } });
    expect(h.userUpdates).toHaveLength(1);
  });

  it('a refused change neither renews nor clears the session', async () => {
    const { changeOwnPasswordAction } = await import('@/services/password');
    h.session = flagged('SALESMAN');
    h.users.set('u-flagged', { id: 'u-flagged', username: 'c4', passwordHash: 'hash:Initial-Shared-1', mustChangePassword: true });
    const fd = new FormData();
    fd.set('currentPassword', 'not-the-password');
    fd.set('newPassword', 'A-new-password-2026');
    expect(await changeOwnPasswordAction(fd)).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    expect(h.signIn).not.toHaveBeenCalled();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it('changeOwnPasswordAction still refuses when signed out', async () => {
    const { changeOwnPasswordAction } = await import('@/services/password');
    h.session = null;
    const res = await changeOwnPasswordAction(new FormData());
    expect(res).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(h.calls).toEqual([]);
  });

  it('logoutAction revokes the session and signs out', async () => {
    const { logoutAction } = await import('@/app/actions/auth');
    h.session = flagged('STEWARD');
    await logoutAction();
    expect(h.userUpdates).toHaveLength(1);
    expect(h.userUpdates[0]!.where).toEqual({ id: 'u-flagged' });
    expect(h.userUpdates[0]!.data.sessionsRevokedAt).toBeInstanceOf(Date);
    expect(h.signOut).toHaveBeenCalledWith({ redirectTo: '/login' });
  });
});

describe('every route handler that acts for a user refuses a flagged session with 403', () => {
  const HOST = 'nmwc.example';
  const req = (url: string, init: { method?: string; body?: unknown } = {}) =>
    new NextRequest(`https://${HOST}${url}`, {
      method: init.method ?? 'GET',
      headers: { host: HOST, origin: `https://${HOST}`, 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const params = <T>(p: T) => ({ params: Promise.resolve(p) });

  const ROUTES: Array<[string, () => Promise<Response>]> = [
    ...(['customer-edit', 'customer-create', 'branch-close', 'branch-reactivate', 'paper-renewal'] as const).map(
      (form) =>
        [
          `POST /api/forms/${form}`,
          async () => (await import('@/app/api/forms/[form]/route')).POST(req(`/api/forms/${form}`, { method: 'POST', body: {} }), params({ form })),
        ] as [string, () => Promise<Response>]
    ),
    [
      'GET /api/forms/customer-create',
      async () =>
        (await import('@/app/api/forms/[form]/route')).GET(
          req('/api/forms/customer-create?submissionId=x'),
          params({ form: 'customer-create' })
        ),
    ],
    ['POST /api/photos/attach', async () => (await import('@/app/api/photos/attach/route')).POST(req('/api/photos/attach', { method: 'POST', body: {} }))],
    ['POST /api/photos/detach', async () => (await import('@/app/api/photos/detach/route')).POST(req('/api/photos/detach', { method: 'POST', body: {} }))],
    ['POST /api/photos/presign', async () => (await import('@/app/api/photos/presign/route')).POST(req('/api/photos/presign', { method: 'POST', body: {} }))],
    ['POST /api/photos/finalize', async () => (await import('@/app/api/photos/finalize/route')).POST(req('/api/photos/finalize', { method: 'POST', body: {} }))],
    ['GET /api/photos/[id]', async () => (await import('@/app/api/photos/[id]/route')).GET(req('/api/photos/a1'), params({ id: 'a1' }))],
    ['GET /api/exports/customers', async () => (await import('@/app/api/exports/customers/route')).GET(req('/api/exports/customers'))],
    ['GET /api/exports/changes', async () => (await import('@/app/api/exports/changes/route')).GET(req('/api/exports/changes'))],
    ['GET /api/perf-probe', async () => (await import('@/app/api/perf-probe/route')).GET()],
    ['POST /api/qareen/[op]', async () => (await import('@/app/api/qareen/[op]/route')).POST(req('/api/qareen/ask', { method: 'POST', body: {} }), params({ op: 'ask' }))],
  ];

  beforeAll(async () => {
    await Promise.all([
      import('@/app/api/forms/[form]/route'),
      import('@/app/api/photos/attach/route'),
      import('@/app/api/photos/detach/route'),
      import('@/app/api/photos/presign/route'),
      import('@/app/api/photos/finalize/route'),
      import('@/app/api/photos/[id]/route'),
      import('@/app/api/exports/customers/route'),
      import('@/app/api/exports/changes/route'),
      import('@/app/api/perf-probe/route'),
      import('@/app/api/qareen/[op]/route'),
    ]);
  }, LOAD_TIMEOUT);

  it.each(ROUTES)('%s', async (_name, call) => {
    h.session = flagged('STEWARD');
    const res = await call();
    expect(res.status).toBe(403);
    expect(h.calls).toEqual([]);
  });

  it('the fetch routes answer in the action shape, so the phone shows it as an answer', async () => {
    h.session = flagged('SALESMAN');
    const { POST } = await import('@/app/api/forms/[form]/route');
    const res = await POST(req('/api/forms/customer-edit', { method: 'POST', body: {} }), params({ form: 'customer-edit' }));
    expect(await res.json()).toEqual({
      ok: false,
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'You must change your password before continuing.',
    });
  });

  it('signed out is still 401 on the fetch routes', async () => {
    h.session = null;
    const { POST } = await import('@/app/api/forms/[form]/route');
    const res = await POST(req('/api/forms/customer-edit', { method: 'POST', body: {} }), params({ form: 'customer-edit' }));
    expect(res.status).toBe(401);
  });
});

// Code review 2026-11-10, finding 22: the change was saved but its answer was
// lost on a weak signal. Every retry compared the OLD password (typed again as
// "current") with the NEW stored hash and said "Current password incorrect".
describe('finding 22: a password change whose answer was lost', () => {
  let n = 0;
  /** A fresh account per case: the in-memory limiter keeps its buckets for the whole file. */
  const fresh = (stored: string, mustChangePassword: boolean) => {
    n += 1;
    const id = `u-lost-${n}-${Date.now().toString(36)}`;
    h.session = { user: { id, role: 'SALESMAN', username: `c${n}`, mustChangePassword } };
    h.users.set(id, { id, username: `c${n}`, passwordHash: `hash:${stored}`, mustChangePassword });
    return id;
  };
  const attempt = async (current: string, next: string) => {
    const { changeOwnPasswordAction } = await import('@/services/password');
    const fd = new FormData();
    fd.set('currentPassword', current);
    fd.set('newPassword', next);
    fd.set('confirmNewPassword', next);
    return changeOwnPasswordAction(fd);
  };

  it('the retry with the old password as "current" is answered as changed, the session renewed, and nothing written again', async () => {
    // The first try committed: the new hash is stored and the flag is clear.
    fresh('A-new-password-2026', false);
    expect(await attempt('Initial-Shared-1', 'A-new-password-2026')).toEqual({ ok: true, data: { renewed: true } });
    expect(h.signIn).toHaveBeenCalledWith('credentials', expect.objectContaining({ password: 'A-new-password-2026', redirect: false }));
    expect(h.userUpdates).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.calls).not.toContain('$transaction');
    expect(h.calls.filter((c) => c.startsWith('passwordHistory.'))).toEqual([]);
  });

  it('a renewal that cannot be made still answers changed, and says to sign in again', async () => {
    fresh('A-new-password-2026', false);
    h.signIn.mockRejectedValue(new Error('throttled'));
    expect(await attempt('Initial-Shared-1', 'A-new-password-2026')).toEqual({ ok: true, data: { renewed: false } });
    expect(h.signOut).toHaveBeenCalledWith({ redirect: false });
    expect(h.userUpdates).toEqual([]);
  });

  it('not while a forced change is pending: a password an administrator set is never taken as already chosen', async () => {
    fresh('A-new-password-2026', true);
    expect(await attempt('something-else-1', 'A-new-password-2026')).toMatchObject({
      ok: false,
      code: 'VALIDATION_FAILED',
      fields: { currentPassword: 'Current password incorrect.' },
    });
    expect(h.signIn).not.toHaveBeenCalled();
  });

  it('a wrong current password with a different new one is still "Current password incorrect"', async () => {
    fresh('Stored-password-2026', false);
    expect(await attempt('wrong-one-123', 'A-new-password-2026')).toMatchObject({
      ok: false,
      fields: { currentPassword: 'Current password incorrect.' },
    });
    expect(h.signIn).not.toHaveBeenCalled();
    expect(h.userUpdates).toEqual([]);
  });

  it('guesses are limited: after five wrong attempts the sixth is refused before anything is read, with the wait', async () => {
    fresh('Stored-password-2026', false);
    for (let i = 0; i < 5; i += 1) {
      expect(await attempt(`guess-${i}-xxxxxxx`, `guess-${i}-yyyyyyyy`)).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    }
    h.calls = [];
    const refused = await attempt('Stored-password-2026', 'A-new-password-2026');
    expect(refused).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    if (!refused.ok) expect(refused.message).toMatch(/^Too many attempts\. Try again in \d+s\.$/);
    expect(h.calls).toEqual([]);
  });

  it('a right current password gives its token back: a reused new password costs nothing towards the limit', async () => {
    fresh('Stored-password-2026', false);
    for (let i = 0; i < 8; i += 1) {
      // Same as current: refused after the current password was found right.
      expect(await attempt('Stored-password-2026', 'Stored-password-2026')).toMatchObject({
        ok: false,
        fields: { newPassword: 'New password must differ from current.' },
      });
    }
    expect(await attempt('Stored-password-2026', 'A-new-password-2026')).toEqual({ ok: true, data: { renewed: true } });
  });

  // Second round of the review: the limiter fails closed when its store cannot be
  // reached, and used to answer "Too many attempts" — false, and on hand-out day
  // a salesman retrying a lost reply would think he had been locked out.
  it('a limiter store that cannot be reached still refuses, before anything is read, and says so plainly; it is logged as a warning', async () => {
    fresh('Stored-password-2026', false);
    const { logger } = await import('@/lib/logger');
    const { PASSWORD_CHANGE_CHECK_UNAVAILABLE } = await import('@/lib/rate-limit');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    const savedUrl = process.env.DATABASE_URL;
    delete process.env.RATE_LIMIT_BACKEND;
    process.env.DATABASE_URL = 'postgresql://unit:unit@localhost:5432/unit';
    h.limiterDown = true;
    try {
      h.calls = [];
      // The right current password: still refused (fail closed), never checked.
      const res = await attempt('Stored-password-2026', 'A-new-password-2026');
      expect(res).toEqual({ ok: false, code: 'DB_UNAVAILABLE', message: PASSWORD_CHANGE_CHECK_UNAVAILABLE });
      expect(PASSWORD_CHANGE_CHECK_UNAVAILABLE).toBe(
        'Your password could not be checked just now, so nothing was changed. Please try again in a minute.'
      );
      expect(PASSWORD_CHANGE_CHECK_UNAVAILABLE).not.toMatch(/too many/i);
      expect(h.calls.filter((c) => !c.startsWith('$'))).toEqual([]);
      expect(h.userUpdates).toEqual([]);
      expect(h.signIn).not.toHaveBeenCalled();
      // At the level the limiter's other store failure (a refund) is logged.
      // Third round: the kind of key, never the key itself.
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ keyKind: 'pwchange:user', err: expect.stringContaining('ECONNREFUSED') }),
        'rate-limit.store.unavailable'
      );
      expect(warn.mock.calls.find((c) => c[1] === 'rate-limit.store.unavailable')![0]).not.toHaveProperty('key');
    } finally {
      h.limiterDown = false;
      process.env.RATE_LIMIT_BACKEND = 'memory';
      if (savedUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = savedUrl;
      warn.mockRestore();
    }
  });

  it('the guard is not weaker than before: over ten minutes, at most 2 x (5 + 5 a minute) candidates are ever compared', async () => {
    fresh('Stored-password-2026', false);
    vi.useFakeTimers({ toFake: ['Date'] });
    const T0 = Date.UTC(2020, 0, 1);
    try {
      h.compares = 0;
      for (let sec = 0; sec <= 600; sec += 1) {
        vi.setSystemTime(new Date(T0 + sec * 1000));
        await attempt(`guess-${sec}-aaaaaaa`, `guess-${sec}-bbbbbbbbbbbb`);
      }
      // Before finding 22 this form had no limit at all: 601 attempts, 601 compares.
      expect(h.compares).toBeLessThanOrEqual(2 * (5 + 50));
    } finally {
      vi.useRealTimers();
    }
  });
});
