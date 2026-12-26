import 'server-only';

/** Qareen (2026-12): who is asking. */
import { cache } from 'react';
import { Role, type Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError } from '@/lib/errors';
import { requireActor } from '@/lib/session';

/**
 * Who is asking, as the engine reads it. Only `id` and `role` decide anything there; the rest is
 * shown to its administrator, who links a salesman to his CRM account.
 */
export type QareenActor = {
  v: 1;
  id: string;
  username: string;
  role: 'SALESMAN';
  routeCode: string | null;
  fullName: string | null;
  isTest: boolean;
};

const NAME_MAX = 100;
/** The engine takes 100 letters, /users takes 200: cut, never through the middle of one. */
function shortName(raw: string | null): string | null {
  let cut = '';
  for (const letter of (raw ?? '').trim()) {
    if (cut.length + letter.length > NAME_MAX) break;
    cut += letter;
  }
  return cut === '' ? null : cut;
}

/** What is read of an account, for a call and for the morning's list (./accounts.ts). */
export const ACTOR_COLUMNS = {
  username: true,
  fullName: true,
  role: true,
  isActive: true,
  isTest: true,
  ownedRoute: { select: { code: true } },
} as const satisfies Prisma.UserSelect;

/**
 * One salesman's account as the engine reads it. The one place that says it, for a call and for
 * the morning's list: the two can never disagree on his name, his route or the test mark.
 */
export function actorOf(
  id: string,
  u: Prisma.UserGetPayload<{ select: typeof ACTOR_COLUMNS }>
): QareenActor {
  const code = u.ownedRoute?.code.trim() ?? '';
  return {
    v: 1,
    id,
    // What the CRM allows and the engine refuses is tidied: otherwise that man would read
    // "cannot be reached" for ever. None of the three selects anything.
    username: u.username.replace(/[^\w.@-]/g, '_').slice(0, 64),
    role: 'SALESMAN',
    routeCode: /^[A-Za-z0-9 _-]{1,20}$/.test(code) ? code : null,
    fullName: shortName(u.fullName),
    isTest: u.isTest,
  };
}

/**
 * The signed-in salesman. No parameter, on purpose: there is no way to ask for anybody else.
 * The id is User.id, never the sign-in name: a route hand-over gives the leaver's name to the
 * joiner (lib/account-edit.ts), and a link by name would show one man the other's page.
 */
export const qareenIdentity = cache(async (): Promise<QareenActor> => {
  const me = await requireActor();
  if (me.role !== Role.SALESMAN) throw new ForbiddenError('Qareen is for salesmen.');
  // Read again: the session can be up to five minutes behind (lib/auth.ts).
  const u = await prisma.user.findUnique({ where: { id: me.id }, select: ACTOR_COLUMNS });
  if (!u || !u.isActive || u.role !== Role.SALESMAN) {
    throw new ForbiddenError('Qareen is for active salesmen.');
  }
  return actorOf(me.id, u);
});
